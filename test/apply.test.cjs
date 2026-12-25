const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient, createMemoryStorage } = require('./load-client.cjs')

function plain(value) { return JSON.parse(JSON.stringify(value)) }

/** Verify the outward registration contract against observed DSH slot/shortcut services. */
test('apply registers only the quote action, the in-window overlay, footer and shortcut; no native sidebar or main panel', async () => {
  const appended = []
  const fakeStyle = { setAttribute() {}, textContent: '', remove() { appended.pop() } }
  const document = { head: { appendChild(node) { appended.push(node) } }, createElement() { return fakeStyle } }
  const plugin = loadClient({ window: { localStorage: createMemoryStorage({}), setTimeout, clearTimeout }, document })
  assert.deepEqual(Array.from(plugin.__loadedChunks()), [], 'registering the thin browser entry does not execute feature code')
  const registrations = []
  const disposers = []
  const shortcut = { def: null }
  const ctx = {
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
    locale: { bind: () => (key, params = {}) => key, register: (ns, dicts) => { registrations.push(['locale', ns, Object.keys(dicts)]); return () => {} } },
    slots: {
      inject(name, callback) { registrations.push(['inject', name]); return callback() },
      register(options) {
        registrations.push(['register', plain({ name: options.name, id: options.id ?? null, key: options.key ?? null, order: options.order ?? null, priority: options.priority ?? null, locale: options.locale ?? null, children: options.children ?? null, selectKind: typeof options.select })])
        return () => {}
      },
    },
    shortcuts: {
      platform: 'windows',
      catalog: { getSnapshot: () => [{ id: 'sideask.toggle', keys: ['Ctrl', '+', 'Alt', '+', 'Q'] }], subscribe: () => () => {} },
      register(definition) { shortcut.def = definition; return () => { shortcut.def = null } },
    },
    sessions: {
      list: { getSnapshot: () => ({ ids: [], byId: {}, phase: 'ready' }), subscribe: () => { registrations.push(['subscribe', 'sessions']); return () => {} } },
      retain() { throw new Error('must not retain at startup') },
    },
    remote: { session: {}, models: { catalog: async () => ({ ok: true, value: { default: null, groups: [] } }) } },
    workspaces: { list: { getSnapshot: () => ({ items: [], phase: 'ready' }), subscribe: () => () => {} } },
  }
  await plugin.apply(ctx)
  assert.ok(plugin.__loadedChunks().includes('client.plugin.js'), 'the entry loads the implementation lazily on apply')
  assert.equal(plugin.__loadedChunks().includes('client.styles.js'), true)
  assert.equal(appended.length, 1)
  assert.equal(appended[0].textContent.includes('.sa-window'), true)
  assert.equal(shortcut.def.id, 'sideask.toggle')
  assert.deepEqual(plain(shortcut.def.defaults), {
    'desktop:macos': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
    'desktop:windows': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
    'web:macos': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
    'web:windows': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
  })
  // DSH validates every runtime/platform profile, not just the current OS.
  // Ctrl+Alt+Q is reserved for Desktop Linux by bindingIssue(), so that
  // profile must be omitted (the sidebar row remains available there).
  assert.equal(Object.keys(shortcut.def.defaults).includes('desktop:linux'), false)
  assert.equal(shortcut.def.label(), 'shortcut.label')
  assert.deepEqual(plain(shortcut.def.regions), ['page', 'editable'])
  assert.deepEqual(plain(shortcut.def.modals), [])
  assert.equal(shortcut.def.resolve().status, 'handled')
  assert.equal(typeof shortcut.def.resolve().run, 'function')
  assert.equal(typeof shortcut.def.label, 'function')
  const kinds = registrations.filter(x => x[0] === 'register').map(x => x[1])
  assert.equal(kinds.length, 3)
  assert.deepEqual(kinds[0], { name: 'conversation.chat.selection-actions', id: 'sideask.open', key: null, order: 20, priority: null, locale: 'sideask', children: null, selectKind: 'undefined' })
  assert.deepEqual(kinds[1], { name: 'shell.overlay', id: 'sideask.overlay', key: null, order: 20, priority: null, locale: 'sideask', children: { 'sideask.window': { kind: 'single', scope: 'session' } }, selectKind: 'undefined' })
  assert.deepEqual(kinds[2], { name: 'sidebar.footer.action', id: 'sideask.footer', key: null, order: 10, priority: null, locale: 'sideask', children: null, selectKind: 'undefined' })
  assert.deepEqual(registrations.filter(x => x[0] === 'inject').map(x => x[1]), [
    'conversation.chat.selection-actions', 'shell.overlay', 'sidebar.footer.action',
  ])
  assert.equal(registrations.some(x => x[0] === 'register' && (x[1].name === 'main' || x[1].name === 'sidebar.panellist')), false)
  assert.equal(appended[0].textContent.includes('.sa-sidebar'), true)
  assert.equal(appended[0].textContent.includes('.sa-modelInline'), true)
  assert.deepEqual(registrations.filter(x => x[0] === 'locale'), [['locale', 'sideask', ['zh', 'en']]])
  // Every callback disposer runs cleanly; the controller's in-flight abort and reference paths are covered elsewhere.
  for (const dispose of disposers) { try { dispose() } catch (error) { if (!/aborted|disposed/.test(String(error))) throw error } }
  assert.equal(shortcut.def, null)
  assert.equal(appended.length, 0)
})
