/** Load the browser artifact in Node without executing a browser renderer. */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function loadClient(options = {}) {
  const file = path.join(__dirname, '..', 'client.js')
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
  vm.runInContext(`
    window.__ModuleLoader__ = { load(definition) { window.__definition = definition } }
  `, sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  const definition = sandbox.window.__definition
  if (!definition || definition.id !== 'dsh-sideask') throw new Error('unexpected module registration')
  const react = options.react ?? {
    Fragment: Symbol('Fragment'),
    useCallback() {}, useEffect() {}, useLayoutEffect() {}, useMemo() {}, useRef() {}, useState() {},
    useSyncExternalStore() {}, createElement() { return null },
  }
  const plugin = definition.factory((id) => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  })
  Object.defineProperty(plugin, '__sandbox', { value: sandbox })
  return plugin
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
