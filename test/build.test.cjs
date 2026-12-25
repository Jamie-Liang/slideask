/**
 * Browser packaging and DSH lazy-chunk loading contract, using real generated
 * output and a small in-process model of the module table (no real browser).
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { loadClient } = require('./load-client.cjs')
const build = require('../scripts/build-client.cjs')

const entrySource = fs.readFileSync(path.join(build.ROOT, 'client.js'), 'utf8')
const manifest = JSON.parse(fs.readFileSync(path.join(build.ROOT, 'package.json'), 'utf8'))
const sources = build.sourceFiles()

test('the entry is a thin lazy door and every generated chunk is current, packaged, and registered under the DSH naming rule', () => {
  const check = build.checkBuild()
  assert.equal(check.ok, true, `stale build: ${JSON.stringify({ missing: check.missing, different: check.different, stale: check.stale })}`)
  assert.ok(entrySource.length < 1400, 'no feature implementation in the registration entry')
  assert.equal(entrySource.includes('function DraftPanel'), false)
  assert.equal(entrySource.includes('function createController'), false)
  assert.equal(entrySource.includes('React'), false, 'entry does not load React just to register')
  assert.equal(entrySource.includes('require.async("./client.plugin.js"'), true)
  assert.equal(build.CHUNK_FILE.test('client.plugin.js'), true)
  assert.equal(build.CHUNK_FILE.test('../client.plugin.js'), false)
  for (const file of check.outputs.keys()) {
    assert.ok(manifest.files.includes('client.*.js'), 'published package includes package-local chunks')
    assert.ok(fs.existsSync(path.join(build.ROOT, file)))
  }
  assert.equal(manifest.files.includes('src/*.cjs'), true, 'source modules are published alongside generated output')
  assert.equal(manifest.files.includes('scripts/build-client.cjs'), true, 'the source build is available to maintainers')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(Object.keys(manifest.exports).some(key => key.startsWith('./client.')), false, 'only ./client is a public package export; chunks are package-local browser assets')
  // Deliberately wrong edits are detected; --check never writes anything.
  const expected = fs.readFileSync(path.join(build.ROOT, 'client.draft.js'), 'utf8')
  assert.throws(() => build.renderChunk('bad', "require('./not-a-module.cjs')\n", new Set(sources.map(s => s.name))), /missing local source module/u)
  assert.throws(() => build.renderChunk('bad', "require('node:fs')\n", new Set(sources.map(s => s.name))), /unsupported require/u)
  assert.equal(fs.readFileSync(path.join(build.ROOT, 'client.draft.js'), 'utf8'), expected)
})

test('every source module has its own runtime chunk; ordinary feature loading pulls the entry group, not unrelated hidden copies', async () => {
  assert.ok(sources.length >= 10, 'implementation is actually split across source files')
  assert.ok(sources.some(entry => entry.name === 'controller'))
  assert.ok(sources.some(entry => entry.name === 'draft'))
  assert.ok(sources.some(entry => entry.name === 'history-panel'))
  assert.ok(sources.some(entry => entry.name === 'styles'))
  const ui = loadClient()
  assert.equal(typeof ui.inject, 'object')
  assert.equal(typeof ui.apply, 'function')
  assert.deepEqual(Array.from(ui.__loadedChunks()), [], 'registration of the entry alone must not download or execute its implementation')
  // Read-only tests access internals and thus intentionally load the entry group;
  // direct importing the entry in production instead loads it only on first apply.
  const api = ui.__internals
  assert.equal(typeof api.createController, 'function')
  for (const name of ['client.plugin.js', 'client.controller.js', 'client.draft.js', 'client.history-panel.js', 'client.styles.js', 'client.window.js']) {
    assert.ok(ui.__loadedChunks().includes(name), `${name} registered lazily`)
  }
  assert.ok(fs.statSync(path.join(build.ROOT, 'client.controller.js')).size > 10000)
  assert.ok(fs.statSync(path.join(build.ROOT, 'client.js')).size < 1400)
  assert.ok(fs.statSync(path.join(build.ROOT, 'src/controller.cjs')).size > 10000, 'controller implementation lives in its own source module')
})

test('a missing lazy chunk rejects apply without running a half registration or any controller code', async () => {
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sideask-client-build-'))
  try {
    for (const file of fs.readdirSync(build.ROOT)) {
      if (file === 'client.js' || /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(file)) fs.copyFileSync(path.join(build.ROOT, file), path.join(temp, file))
    }
    fs.unlinkSync(path.join(temp, 'client.draft.js'))
    const ui = loadClient({ root: temp })
    assert.deepEqual(Array.from(ui.__loadedChunks()), [], 'entry still registers lazily')
    let effects = 0
    await assert.rejects(ui.apply({ effect() { effects += 1 } }), /missing browser chunk: client\.draft\.js/u)
    assert.equal(effects, 0, 'no slots, locale, styles or controller effects before complete arrival')
    assert.deepEqual(Array.from(ui.__loadedChunks()), [], 'no chunk materialization after failed preload')
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})

test('a chunk with an unsatisfied synchronous local require cannot materialize on its own', () => {
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sideask-client-requires-'))
  try {
    for (const file of fs.readdirSync(build.ROOT)) {
      if (file === 'client.js' || /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(file)) fs.copyFileSync(path.join(build.ROOT, file), path.join(temp, file))
    }
    const ui = loadClient({ root: temp })
    // Simulate loading only the draft script, instead of entering from the
    // package's async door which preloads the implementation's declared group.
    ui.__installChunkFile('client.draft.js')
    assert.throws(() => ui.__materializeChunk('client.draft.js'), /package-local chunk required before it was preloaded: \.\/client\.react\.js/u)
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})
