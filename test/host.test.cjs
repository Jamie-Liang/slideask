const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const hostUrl = pathToFileURL(path.join(__dirname, '..', 'index.js')).href

test('workspaceDirectory resolves a dedicated directory under DSH_HOME, with a safe default', async () => {
  const host = await import(hostUrl)
  assert.equal(host.WORKSPACE_TITLE, '摘问')
  assert.equal(host.WORKSPACE_DIR_NAME, 'dsh-sideask-workspace')
  assert.equal(host.workspaceDirectory({ DSH_HOME: 'D:\\custom-dsh' }, 'C:\\unused-home'), 'D:\\custom-dsh\\dsh-sideask-workspace')
  assert.equal(host.workspaceDirectory({ DSH_HOME: '  ' }, 'C:\\Users\\sample'), 'C:\\Users\\sample\\.dsh\\dsh-sideask-workspace')
  assert.equal(host.workspaceDirectory({ DSH_HOME: '~/alternate-home' }, 'C:\\Users\\sample'), 'C:\\Users\\sample\\alternate-home\\dsh-sideask-workspace')
  assert.equal(host.workspaceDirectory({}, 'C:\\Users\\sample'), 'C:\\Users\\sample\\.dsh\\dsh-sideask-workspace')
  assert.deepEqual(Array.from(host.inject), ['workspaceRegistry'])
})

test('Host activation creates only its owned directory and registers it as the 摘问 Workspace', async () => {
  const host = await import(hostUrl)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sideask-host-'))
  try {
    const root = path.join(temp, 'custom-home')
    const expected = path.join(root, 'dsh-sideask-workspace')
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = root
    const calls = []
    try {
      await host.apply({ workspaceRegistry: { async create(directory, title) {
        calls.push([directory, title])
        assert.equal(fs.statSync(directory).isDirectory(), true, 'registry creation happens after the directory exists')
        return { id: 'ws-sideask', title, path: directory }
      } } })
      assert.deepEqual(calls, [[expected, '摘问']])
      assert.deepEqual(fs.readdirSync(root), ['dsh-sideask-workspace'], 'does not create any other file or directory')
      assert.deepEqual(fs.readdirSync(expected), [], 'the dedicated Workspace starts empty')
      // Existing directory creation is idempotent; activation does not delete it or write files inside it.
      await host.apply({ workspaceRegistry: { async create(directory, title) { calls.push([directory, title]); return { id: 'ws-sideask', title: 'User renamed it', path: directory } } } })
      assert.deepEqual(calls, [[expected, '摘问'], [expected, '摘问']])
      assert.equal(fs.statSync(expected).isDirectory(), true)
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})

test('Host activation fails loudly instead of registering a missing or unrelated directory', async () => {
  const host = await import(hostUrl)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sideask-host-bad-'))
  try {
    const notDirectory = path.join(temp, 'dsh-sideask-workspace')
    fs.writeFileSync(notDirectory, 'occupied')
    let calls = 0
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = temp
    try {
      await assert.rejects(host.apply({ workspaceRegistry: { async create() { calls += 1 } } }), error => ['ENOTDIR', 'EEXIST', 'EPERM'].includes(error.code))
      assert.equal(calls, 0, 'never calls registry.create for a directory that could not be created')
      assert.equal(fs.readFileSync(notDirectory, 'utf8'), 'occupied', 'does not clobber a file occupying the target path')
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})
