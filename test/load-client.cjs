/**
 * Load the generated SideAsk browser package in Node without a DOM or renderer.
 *
 * This is a deliberately small in-process model of DSH's module table. The
 * real runtime downloads package-local chunks with script tags when a bundle
 * calls require.async; here we read the generated files from disk instead.
 * Modules still register through __ModuleLoader__.load and execute only when
 * materialized, so the thin-entry/lazy-chunk contract is exercised rather than
 * importing src/*.cjs directly.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const PACKAGE_ID = 'dsh-sideask'
const CHUNK_NAME = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/
const CHUNK_SPECIFIER = /^\.\/client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/

function loadClient(options = {}) {
  const root = options.root ?? ROOT
  const file = options.file ?? path.join(root, 'client.js')
  const source = fs.readFileSync(file, 'utf8')
  const sandboxWindow = { setTimeout, clearTimeout, ...options.window }
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    Element: class Element {},
    document: options.document,
    window: sandboxWindow,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  const react = options.react ?? {
    Fragment: Symbol('Fragment'),
    useCallback() {}, useEffect() {}, useLayoutEffect() {}, useMemo() {}, useRef() {}, useState() {},
    useSyncExternalStore() {}, createElement() { return null },
  }

  const factories = new Map()
  const records = new Map()
  const materializing = new Set()
  const registry = {
    load(definition) {
      if (!definition || definition.id !== PACKAGE_ID) throw new Error('unexpected module registration')
      let id
      if (definition.chunk === undefined) id = definition.id
      else {
        if (!CHUNK_NAME.test(definition.chunk)) throw new Error(`invalid package-local chunk: ${definition.chunk}`)
        id = `${definition.id}/${definition.chunk}`
      }
      if (factories.has(id) || records.has(id)) throw new Error(`duplicate module registration: ${id}`)
      if (definition.deps !== undefined) {
        if (!Array.isArray(definition.deps) || definition.deps.some(dep => typeof dep !== 'string' || !CHUNK_SPECIFIER.test(dep))) {
          throw new Error(`invalid chunk dependencies: ${id}`)
        }
      }
      factories.set(id, definition)
      return definition
    },
  }
  sandbox.window.__ModuleLoader__ = registry

  const installFile = name => {
    if (!CHUNK_NAME.test(name)) throw new Error(`not a package-local client chunk: ${name}`)
    const target = path.resolve(root, name)
    if (path.dirname(target) !== path.resolve(root)) throw new Error(`chunk escapes package root: ${name}`)
    if (!fs.existsSync(target)) throw new Error(`missing browser chunk: ${name}`)
    vm.runInContext(fs.readFileSync(target, 'utf8'), sandbox, { filename: name })
    if (!factories.has(`${PACKAGE_ID}/${name}`)) throw new Error(`chunk did not register: ${name}`)
  }

  // Install a chunk and its declared direct dependencies, as arriveChunk does.
  // Throws on missing scripts or absent dependency registrations.
  const installChunk = (name, visiting = new Set()) => {
    if (records.has(`${PACKAGE_ID}/${name}`)) return
    if (visiting.has(name)) throw new Error(`chunk dependency cycle or duplicate: ${name}`)
    visiting.add(name)
    if (!factories.has(`${PACKAGE_ID}/${name}`)) installFile(name)
    const registration = factories.get(`${PACKAGE_ID}/${name}`)
    for (const dependency of registration.deps ?? []) installChunk(dependency.slice(2), visiting)
    visiting.delete(name)
  }

  const externalRequire = id => {
    if (id === 'react') return react
    throw new Error(`unexpected external require: ${id}`)
  }
  // DSH attaches require.async to every factory's require, including the
  // package entry. The entry uses it to fetch its implementation on apply.
  externalRequire.async = async (specifier, settings = {}) => {
    if (!CHUNK_SPECIFIER.test(specifier)) throw new Error(`bad package-local async require: ${specifier}`)
    // The runtime's hints preload the dependency group; they register scripts
    // without materializing their bodies. The requested implementation is
    // then materialized and its synchronous require resolves the registered
    // local chunks by the names declared in its own registration's deps.
    for (const hint of settings.deps ?? []) installChunk(hint.slice(2))
    installChunk(specifier.slice(2))
    return materialize(`${PACKAGE_ID}/${specifier.slice(2)}`)
  }

  const materialize = id => {
    if (records.has(id)) return records.get(id).exports
    const registration = factories.get(id)
    if (!registration) throw new Error(`module not registered or not preloaded: ${id}`)
    if (materializing.has(id)) throw new Error(`factory require cycle: ${id}`)
    materializing.add(id)
    try {
      const require = specifier => {
        if (CHUNK_SPECIFIER.test(specifier)) {
          const targetId = `${PACKAGE_ID}/${specifier.slice(2)}`
          if (!factories.has(targetId) && !records.has(targetId)) {
            throw new Error(`package-local chunk required before it was preloaded: ${specifier}`)
          }
          return materialize(targetId)
        }
        return externalRequire(specifier)
      }
      // Async chunk requests do not materialize dependencies; they only arrive
      // (register) scripts. The requested module is then materialized.
      require.async = async (specifier, settings = {}) => {
        if (!CHUNK_SPECIFIER.test(specifier)) throw new Error(`bad package-local async require: ${specifier}`)
        // The runtime preloads hint groups with `deps`, arriving each script.
        for (const hint of settings.deps ?? []) installChunk(hint.slice(2))
        installChunk(specifier.slice(2))
        return materialize(`${PACKAGE_ID}/${specifier.slice(2)}`)
      }
      records.set(id, { exports: registration.factory(require) })
      return records.get(id).exports
    } finally { materializing.delete(id) }
  }

  vm.runInContext(source, sandbox, { filename: path.basename(file) })
  const definition = factories.get(PACKAGE_ID)
  if (!definition || definition.chunk !== undefined) throw new Error('browser entry did not register')
  const entry = definition.factory(externalRequire)

  // Helpers are for offline checks only. The production entry returned by
  // DSH has just inject + apply; feature code still lives in lazy chunks.
  Object.defineProperty(entry, '__internals', {
    enumerable: false,
    get() { installChunk('client.plugin.js'); return materialize(`${PACKAGE_ID}/client.plugin.js`).__internals },
  })
  Object.defineProperty(entry, '__sandbox', { value: sandbox, enumerable: false })
  Object.defineProperty(entry, '__loadedChunks', { value: () => [...records.keys()].map(id => id.slice(PACKAGE_ID.length + 1)), enumerable: false })
  Object.defineProperty(entry, '__installChunk', { value: installChunk, enumerable: false })
  Object.defineProperty(entry, '__installChunkFile', { value: installFile, enumerable: false })
  Object.defineProperty(entry, '__materializeChunk', { value: name => materialize(`${PACKAGE_ID}/${name}`), enumerable: false })
  return entry
}

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null },
    setItem(key, value) { data.set(key, String(value)) },
    removeItem(key) { data.delete(key) },
  }
}

module.exports = { loadClient, createMemoryStorage }
