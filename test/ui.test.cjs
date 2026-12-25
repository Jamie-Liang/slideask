/**
 * Structural UI contract using a tiny element-tree renderer, not a DOM/browser.
 * It checks the actual registered overlay and real controller state. Native DSH
 * composer internals, CSS pixels and browser rendering are external to this test.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient, createMemoryStorage } = require('./load-client.cjs')

/**
 * Tiny persistent hook runtime for tree tests. State/preview/refs survive
 * explicitly requested rerenders and event handlers can mutate those previews.
 * No DOM is mounted; useEffects run inline with dependency cleanup for event
 * listener bookkeeping.
 */
function createTreeReact() {
  const Fragment = Symbol('Fragment')
  const nodes = new Map()
  let current = null
  let cursor = 0
  const flatten = nodes => nodes.flat(Infinity).filter(node => node !== null && node !== undefined && node !== false && node !== true)
  const next = (kind, initial) => {
    const position = cursor++
    let hook = current.hooks[position]
    if (!hook) {
      hook = { kind, value: typeof initial === 'function' ? initial() : initial }
      current.hooks[position] = hook
    }
    if (hook.kind !== kind) throw new Error(`hook order changed at ${position}: ${hook.kind} -> ${kind}`)
    return hook
  }
  const react = {
    Fragment,
    createElement(type, props, ...children) {
      const next = { ...(props || {}) }
      if (children.length) next.children = children.length === 1 ? children[0] : children
      return { type, props: next }
    },
    useCallback(fn) { next('callback'); return fn },
    useEffect(fn, deps) {
      const hook = next('effect', () => ({ deps: undefined, cleanup: null }))
      const changed = hook.deps === undefined || deps === undefined || deps.length !== hook.deps.length || deps.some((value, index) => !Object.is(value, hook.deps[index]))
      if (!changed) return
      if (typeof hook.cleanup === 'function') hook.cleanup()
      hook.deps = deps
      hook.cleanup = fn() ?? null
    },
    useLayoutEffect(fn, deps) { return react.useEffect(fn, deps) },
    useMemo(fn) { next('memo'); return fn() },
    useRef(initial) { return next('ref', () => ({ current: initial })) },
    useState(initial) {
      const hook = next('state', initial)
      return [hook.value, update => { hook.value = typeof update === 'function' ? update(hook.value) : update }]
    },
    useSyncExternalStore(subscribe, getSnapshot) { next('sync'); return getSnapshot() },
  }
  react.expand = function expand(node, path = 'root') {
    if (node === null || node === undefined || node === false || node === true) return null
    if (Array.isArray(node)) return node.map((child, index) => expand(child, `${path}.${index}`)).filter(n => n !== null)
    if (typeof node !== 'object') return String(node)
    if (node.type === Fragment) return expand(node.props.children, `${path}.fragment`)
    if (typeof node.type === 'function') {
      const previous = current
      const parentCursor = cursor
      current = { hooks: nodes.get(path) || [] }
      nodes.set(path, current.hooks)
      cursor = 0
      let rendered
      try { rendered = node.type(node.props) } finally { current = previous; cursor = parentCursor }
      return expand(rendered, path)
    }
    const { children, ...props } = node.props
    return { type: node.type, props, children: flatten([children]).map((child, index) => expand(child, `${path}.${index}`)).filter(n => n !== null) }
  }
  // Unmount is normally driven by React when the owning slot entry goes away.
  // This lightweight renderer runs the effect cleanups explicitly for teardown tests.
  react.unmount = () => {
    for (const hooks of nodes.values()) {
      for (const hook of hooks) {
        if (typeof hook.cleanup === 'function') { hook.cleanup(); hook.cleanup = null }
      }
    }
    nodes.clear()
  }
  return react
}

const flush = () => new Promise(resolve => setImmediate(resolve))
const everyNode = (root, visit) => {
  if (!root || typeof root !== 'object') return
  if (Array.isArray(root)) { for (const child of root) everyNode(child, visit); return }
  visit(root)
  for (const child of root.children || []) everyNode(child, visit)
}
const all = (root, predicate) => {
  const found = []
  everyNode(root, node => { if (predicate(node)) found.push(node) })
  return found
}
const classes = (node, name) => typeof node?.props?.className === 'string' && node.props.className.split(/\s+/).includes(name)
const byClass = (root, name) => all(root, node => classes(node, name))
const textOf = (node) => {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

async function createView({ active = 'zh', timers = { setTimeout, clearTimeout }, reducedMotion = false, viewportState = { width: 1280, height: 800 }, desktopTop = null, platform = 'win32', catalog = () => ({ ok: true, value: {
  default: { provider: 'test-provider', model: 'flash-1', reasoningEffort: 'high' },
  groups: [{ id: 'test-provider', name: 'Test Provider', models: [{
    id: 'flash-1', name: 'Test Flash', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
  }] }],
} }) } = {}) {
  const react = createTreeReact()
  const storage = createMemoryStorage({})
  const style = { setAttribute() {}, textContent: '', remove() {} }
  // Optional Desktop root marker in the structural fixture. The production
  // reader checks only the root attributes/tokens, never another component.
  const rootAttributes = new Map()
  if (desktopTop !== null) {
    rootAttributes.set('data-platform', platform)
    if (platform === 'win32') rootAttributes.set('data-windows-titlebar', '')
  }
  const rootStyle = { getPropertyValue: name => desktopTop !== null && name === '--dsh-frame-top-clearance' ? `${desktopTop}px` : '' }
  const root = {
    style: rootStyle, hasAttribute: name => rootAttributes.has(name), getAttribute: name => rootAttributes.get(name) ?? null,
    _observers: [],
  }
  const rootObservers = []
  class RootObserver {
    constructor(callback) { this.callback = callback; this.connected = false }
    observe(target, options) {
      assert.equal(target, root, 'only the document root is observed for published chrome markers')
      assert.equal(options.attributes, true)
      this.connected = true
      rootObservers.push(this)
    }
    disconnect() { this.connected = false }
    tell() { if (this.connected) this.callback([]) }
  }
  const document = {
    documentElement: root,
    defaultView: { getComputedStyle: () => rootStyle, addEventListener() {}, removeEventListener() {} },
    addEventListener() {}, removeEventListener() {}, head: { appendChild() {} }, createElement: () => style,
  }
  const windowPort = {
    localStorage: storage, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    matchMedia: query => ({ matches: query.includes('prefers-reduced-motion') && reducedMotion }),
    MutationObserver: RootObserver,
    addEventListener() {}, removeEventListener() {},
  }
  const plugin = loadClient({ window: windowPort, document, react })
  const captures = []
  const listeners = new Set()
  const rows = {
    'source-A': { id: 'source-A', title: '原对话', cwd: 'D:\\work', blank: false, updatedAt: 10 },
  }
  const faces = new Map()
  const state = { creates: [], prompts: [], catalogs: 0, selected: 'source-A', shortcut: null, shortcutDisposed: false }
  let nextId = 0
  const faceFor = id => {
    if (!faces.has(id)) faces.set(id, {
      sessionId: id,
      session: {
        getSnapshot: () => ({ sessionId: id, running: false, removed: false }),
        rename: async title => { rows[id].title = title; return { ok: true, value: { title } } },
        prompt: async (content, mode) => { state.prompts.push({ sessionId: id, content, mode }); return { ok: true, value: { accepted: true } } },
        cancel: async () => ({ ok: true, value: { accepted: true } }),
      },
    })
    return faces.get(id)
  }
  const dictionaries = {}
  const t = (key, params = {}) => {
    const template = (dictionaries[state.locale] || {})[key] ?? key
    return template.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
  }
  const ctx = {
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') {
        state.cleanups ||= []
        state.cleanups.push(cleanup)
      }
      return cleanup
    },
    locale: { bind: () => t, register(ns, values) { Object.assign(dictionaries, values); return () => {} } },
    slots: {
      inject(name, callback) { state.injections ||= []; state.injections.push(name); return callback() },
      register(options, component) { captures.push({ options, component }); return () => {} },
    },
    shortcuts: {
      platform: 'windows',
      catalog: { getSnapshot: () => [{ id: 'sideask.toggle', keys: ['Ctrl', 'Alt', 'Q'] }], subscribe: () => () => {} },
      register(definition) {
        state.shortcut = definition
        return () => { state.shortcutDisposed = true; state.shortcut = null }
      },
    },
    sessions: {
      list: {
        getSnapshot: () => ({ ids: Object.keys(rows), byId: rows, phase: 'ready' }),
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
      },
      retain(id, options) { state.retains ||= []; state.retains.push([id, options]); return { sessionId: id, ready: Promise.resolve(faceFor(id)), release() { state.releases = (state.releases || 0) + 1 } } },
      binding: id => faces.get(id),
      async create(options) {
        state.creates.push(options)
        const id = `side-${++nextId}`
        rows[id] = { id, title: '摘问 · 新会话', blank: false, updatedAt: 100 + nextId, workspaceId: options.workspaceId }
        return id
      },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws-sideask', title: '摘问', path: 'C:\\Users\\test\\.dsh\\dsh-sideask-workspace' }], phase: 'ready' }), subscribe: () => () => {} } },
    remote: {
      models: { async catalog() { state.catalogs += 1; return catalog() } },
      session: { events: async () => ({ ok: false, error: { message: 'history is off in this UI fixture' } }) },
    },
  }
  state.locale = active
  await plugin.apply(ctx)
  // fireShortcut calls the run function registered with DSH for the selected
  // binding, then rerenders the tree as the controller state notification does.
  const fireShortcut = () => state.shortcut.resolve().run()
  const registration = name => captures.find(entry => entry.options.name === name)
  const selection = registration('conversation.chat.selection-actions').component
  const overlay = registration('shell.overlay').component
  const props = {
    t,
    SessionProvider: ({ children }) => react.createElement('div', { className: 'fake-session-provider' }, children),
    useDocumentPortal: () => ({ children }) => react.createElement('div', { className: 'fake-document-portal' }, children),
    useDocumentViewport: () => viewportState,
    useShortcutKeys: select => select('Ctrl+Alt+Q'),
    renderFactorySlot: (name, input) => react.createElement('div', {
      className: 'fake-native-factory', 'data-factory': name, 'data-variant': input.variant,
    }, 'native DSH conversation and composer'),
  }
  const render = () => {
    const tree = react.expand(overlay(props))
    assert.ok(tree, 'overlay should render the open window')
    return tree
  }
  const peek = () => react.expand(overlay(props))
  state.dispose = () => { for (const cleanup of [...(state.cleanups || [])].reverse()) cleanup() }
  const quote = (text = '被选中的原文') => selection({
    t, readText: () => text, clearSelection() {}, dismiss() {}, sessionId: 'source-A',
  }).props.onClick()
  const unmount = () => react.unmount()
  return { state, rows, storage, captures, selection, props, render, peek, quote, t, dictionaries, react, windowPort, timers, viewportState, plugin, document, rootAttributes, rootObservers, unmount, fireShortcut }
}

test('the first-ask model and reasoning summary is inline immediately left of Send, never outside the input dialog', async () => {
  const ui = await createView()
  ui.quote()
  await flush()
  let tree = ui.render()
  const window = byClass(tree, 'sa-window')[0]
  assert.ok(window, 'floating window renders')
  const input = byClass(tree, 'sa-inputCard')
  const foot = byClass(tree, 'sa-inputFoot')
  const inline = byClass(tree, 'sa-modelInline')
  assert.equal(input.length, 1)
  assert.equal(foot.length, 1)
  assert.equal(inline.length, 1, 'only one model summary, not a second card above the quote')
  assert.equal(byClass(tree, 'sa-modelCard').length, 0)
  assert.equal(textOf(input[0]).includes('Test Flash'), true)
  assert.equal(foot[0].children.some(child => child === inline[0]), true, 'summary is a child of the composer button row')
  const button = byClass(foot[0], 'sa-sendBtn')[0]
  assert.ok(button, 'Send button is in the same footer row')
  assert.equal(inline[0].props.role, 'group')
  assert.deepEqual(inline[0].children.map(child => (child.props || {}).className), ['sa-modelField', 'sa-modelField'])
  const labels = all(inline[0], node => classes(node, 'sa-modelLabel')).map(textOf)
  assert.deepEqual(labels, ['模型', '推理等级'])
  assert.equal(all(inline[0], node => 'data-sideask-model' in node.props)[0].props['data-sideask-model'], 'Test Flash')
  const effort = all(inline[0], node => 'data-sideask-effort' in node.props)[0]
  assert.equal(effort.props['data-sideask-effort'], 'high')
  assert.equal(effort.props['data-reasoning'], 'true')
  assert.equal(textOf(effort), 'High')
  assert.equal(button.children.length >= 1 && textOf(button), '发送摘问')
  // The quote area has no model markup, and the footer precedes no outside model card.
  assert.equal(textOf(byClass(tree, 'sa-draftBody')[0]).includes('High'), false)
  assert.equal(window.children.some(child => classes(child, 'sa-modelCard')), false)
  assert.equal(ui.state.injections.includes('main'), false)
  assert.equal(ui.captures.some(entry => entry.options.name === 'main'), false)
})

test('history is an aside in the floating window on the left of content; no plugin main panel is registered', async () => {
  const ui = await createView()
  ui.quote()
  await flush()
  const tree = ui.render()
  const aside = byClass(tree, 'sa-sidebar')[0]
  assert.ok(aside, 'embedded history aside renders inside the overlay')
  const workspace = byClass(tree, 'sa-workspace')[0]
  assert.deepEqual(workspace.children.map(node => node.props.className), ['sa-sidebar', 'sa-content'], 'history is physically to the left of the chat')
  assert.equal(workspace.children[0], aside)
  assert.equal(byClass(aside, 'sa-historyEmpty').length, 1)
  assert.equal(textOf(aside).includes('摘问历史'), true)
  assert.equal(byClass(byClass(tree, 'sa-content')[0], 'sa-sidebar').length, 0)
  assert.equal(byClass(tree, 'sa-historyPage').length, 0, 'the old main-area page is gone')
  assert.equal(ui.captures.map(entry => entry.options.name).sort().join(','), 'conversation.chat.selection-actions,shell.overlay,sidebar.footer.action')
  assert.equal(ui.state.injections.includes('main'), false)
  assert.equal(ui.state.injections.includes('sidebar.panellist'), false)
})

test('English updates plugin-owned inline summary and in-window history without a reinstall', async () => {
  const ui = await createView({ active: 'en' })
  ui.quote()
  await flush()
  const tree = ui.render()
  assert.deepEqual(all(byClass(tree, 'sa-modelInline')[0], node => classes(node, 'sa-modelLabel')).map(textOf), ['Model', 'Reasoning'])
  assert.equal(textOf(byClass(tree, 'sa-sendBtn')[0]), 'Send ask')
  assert.equal(textOf(byClass(tree, 'sa-sidebar')[0]).includes('SideAsk history'), true)
  assert.equal(textOf(byClass(tree, 'sa-sidebar')[0]).includes('No SideAsk history yet'), true)
  assert.equal(textOf(tree).includes('发送摘问') || textOf(tree).includes('推理等级') || textOf(tree).includes('摘问历史'), false)
  // A live locale change is read on the next render of the same mounted controller.
  ui.state.locale = 'zh'
  const zh = textOf(ui.render())
  assert.equal(zh.includes('推理等级'), true)
  assert.equal(zh.includes('发送摘问'), true)
})

test('catalog errors are shown inside the footer with Retry, without blocking Send', async () => {
  let result = { ok: false, error: { message: 'provider request failed' } }
  const ui = await createView({ catalog: () => result })
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  let inline = byClass(byClass(tree, 'sa-inputFoot')[0], 'sa-modelInline')[0]
  assert.equal(classes(inline, 'sa-modelError'), true)
  assert.equal(textOf(inline).includes('无法读取模型信息'), true)
  assert.equal(textOf(inline).includes('provider request failed'), false, 'raw technical error is not substituted for localized guidance')
  assert.ok(byClass(inline, 'sa-modelRetry')[0], 'Retry is offered')
  assert.ok(byClass(byClass(tree, 'sa-inputFoot')[0], 'sa-sendBtn')[0], 'Send remains alongside unavailable metadata')
  const textarea = byClass(tree, 'sa-textarea')[0]
  textarea.props.onChange({ target: { value: '目录失败也能发送' } })
  tree = ui.render()
  await byClass(tree, 'sa-sendBtn')[0].props.onClick()
  tree = ui.render()
  assert.equal(ui.state.prompts.length, 1)
  assert.equal(ui.state.prompts[0].sessionId, 'side-1')
  assert.equal(byClass(tree, 'sa-modelInline').length, 0, 'after send the native composer owns the controls')
  assert.equal(textOf(byClass(tree, 'sa-sidebar')[0]).includes('未记录模型信息'), true)
})

test('after acceptance the native composer is shown without the draft summary; history rows switch and toggle the same side window', async () => {
  const ui = await createView()
  ui.quote()
  await flush()
  let tree = ui.render()
  assert.equal(byClass(tree, 'sa-window')[0].props.style.width, '800px')
  byClass(tree, 'sa-textarea')[0].props.onChange({ target: { value: '第一条问题' } })
  tree = ui.render()
  await byClass(tree, 'sa-sendBtn')[0].props.onClick()
  tree = ui.render()
  assert.equal(ui.state.creates.length, 1)
  assert.equal(ui.state.prompts.length, 1)
  assert.equal(ui.state.creates[0].workspaceId, 'ws-sideask')
  let factory = byClass(tree, 'fake-native-factory')
  assert.equal(factory.length, 1)
  assert.equal(factory[0].props['data-factory'], 'conversation.content')
  assert.equal(factory[0].props['data-variant'], 'embedded')
  assert.ok(byClass(tree, 'fake-session-provider')[0], 'native transcript is mounted inside the retained session provider')
  assert.equal(byClass(tree, 'sa-modelInline').length, 0, 'do not place a custom model chip beside the native composer or duplicate its native selector')
  assert.equal(byClass(tree, 'sa-transcript')[0].props['data-sideask-session'], 'side-1')
  let rows = all(byClass(tree, 'sa-sidebar')[0], n => 'data-sideask-history-row' in n.props)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].props['data-sideask-history-row'], 'side-1')
  assert.equal(rows[0].props['data-current'], 'true')
  // Ask another question, then select the earlier owned Session in the sidebar.
  byClass(tree, 'sa-ghostBtn')[0].props.onClick()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-modelInline').length, 1)
  byClass(tree, 'sa-textarea')[0].props.onChange({ target: { value: '第二条问题' } })
  tree = ui.render()
  await byClass(tree, 'sa-sendBtn')[0].props.onClick()
  tree = ui.render()
  rows = all(byClass(tree, 'sa-sidebar')[0], n => 'data-sideask-history-row' in n.props)
  assert.deepEqual(rows.map(row => row.props['data-sideask-history-row']), ['side-2', 'side-1'])
  rows.find(row => row.props['data-sideask-history-row'] === 'side-1').props.onClick()
  tree = ui.render()
  assert.equal(ui.state.creates.length, 2, 'switching within history does not create another Session')
  assert.equal(ui.state.prompts.length, 2, 'switching within history does not send anything')
  assert.equal(byClass(tree, 'sa-transcript')[0].props['data-sideask-session'], 'side-1')
  rows = all(byClass(tree, 'sa-sidebar')[0], n => 'data-sideask-history-row' in n.props)
  assert.equal(rows.find(row => row.props['data-sideask-history-row'] === 'side-1').props['data-current'], 'true')
  assert.equal(rows.find(row => row.props['data-sideask-history-row'] === 'side-2').props['data-current'], undefined)
  assert.equal(textOf(rows.find(row => row.props['data-sideask-history-row'] === 'side-1')).includes('当前侧问'), true)
  // Collapsing the in-window history leaves the active conversation and shrinks only the panel pane.
  const toggle = byClass(tree, 'sa-historyToggle')[0]
  assert.equal(toggle.props['aria-expanded'], true)
  toggle.props.onClick()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-sidebar').length, 0)
  assert.equal(byClass(tree, 'sa-modelInline').length, 0)
  assert.equal(byClass(tree, 'sa-transcript')[0].props['data-sideask-session'], 'side-1')
  assert.equal(byClass(tree, 'sa-window')[0].props.style.width, '640px')
  assert.equal(byClass(tree, 'sa-historyToggle')[0].props['aria-expanded'], false)
  byClass(tree, 'sa-historyToggle')[0].props.onClick()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-sidebar').length, 1, 'header history icon reopens the panel')
  assert.equal(byClass(tree, 'sa-modelInline').length, 0)
})

function manualClock() {
  let id = 0
  const pending = new Map()
  return {
    pending,
    setTimeout(fn, ms) { const token = ++id; pending.set(token, { fn, ms }); return token },
    clearTimeout(token) { pending.delete(token) },
    fire(token) { const task = pending.get(token); if (!task) throw new Error(`timer not pending: ${token}`); pending.delete(token); task.fn() },
  }
}
const pointer = (overrides = {}) => ({
  button: 0, buttons: 1, pointerId: 3, pointerType: 'mouse', clientX: 100, clientY: 100,
  target: null, preventDefault() {}, stopPropagation() {},
  currentTarget: { setPointerCapture() {}, releasePointerCapture() {} },
  ...overrides,
})
const rect = tree => {
  const style = byClass(tree, 'sa-window')[0].props.style
  return { x: parseFloat(style.left), y: parseFloat(style.top), width: parseFloat(style.width), height: parseFloat(style.height) }
}
const resizeHandle = (tree, direction) => all(tree, n => n.props['data-sideask-resize'] === direction)[0]
const headerActions = tree => byClass(tree, 'sa-headActions')[0].children

test('both the top-right buttons are rendered with stateful tooltips; sizing handles exist only for a normal window', async () => {
  const ui = await createView({ active: 'zh' })
  ui.quote()
  await flush()
  let tree = ui.render()
  const actions = headerActions(tree)
  const maxButton = byClass(tree, 'sa-maximizeToggle')[0]
  const closeButton = byClass(tree, 'sa-closeBtn')[0]
  assert.equal(actions.at(-2), maxButton, 'maximize/restore is first of the two rightmost buttons')
  assert.equal(actions.at(-1), closeButton, 'Close is the far-right control requested by the user')
  assert.equal(maxButton.props['aria-label'], '最大化侧问窗口')
  assert.equal(maxButton.props['aria-pressed'], false)
  assert.equal(closeButton.props['aria-label'], '收起侧问窗口')
  assert.deepEqual(all(tree, n => 'data-sideask-resize' in n.props).map(n => n.props['data-sideask-resize']), ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'])
  assert.deepEqual(rect(tree), { x: 456, y: 64, width: 800, height: 716 })
  ui.state.locale = 'en'
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-maximizeToggle')[0].props['aria-label'], 'Maximize side chat window')
  assert.equal(byClass(tree, 'sa-closeBtn')[0].props['aria-label'], 'Hide side chat window')
})

test('pointer resize previews without committing; every edge and corner changes only its axes, pointerup commits once, cancel does not', async () => {
  const ui = await createView()
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  const start = rect(tree)
  assert.deepEqual(start, { x: 456, y: 64, width: 800, height: 716 })
  const begin = (handle, x, y, id = 3) => handle.props.onPointerDown(pointer({ clientX: x, clientY: y, pointerId: id, target: handle }))
  const move = (handle, x, y, id = 3) => handle.props.onPointerMove(pointer({ clientX: x, clientY: y, pointerId: id, buttons: 1, target: handle }))
  const end = (handle, x, y, id = 3, cancelled = false) => handle.props[cancelled ? 'onPointerCancel' : 'onPointerUp'](pointer({ clientX: x, clientY: y, pointerId: id, target: handle }))
  // Drag southeast from its 7px centre; the saved window has not changed yet.
  begin(resizeHandle(tree, 'se'), 100, 100)
  move(resizeHandle(tree, 'se'), 70, 73)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 456, y: 64, width: 770, height: 689 })
  assert.equal(JSON.parse(ui.storage.getItem('dsh.sideask.preferences.v1') ?? '{}').windowSize ?? null, null, 'resize preview is not persisted')
  assert.equal(byClass(tree, 'sa-window')[0].props['data-resizing'], 'se')
  // A second move always uses the pointer-down rectangle, not the increment.
  move(resizeHandle(tree, 'se'), 90, 120)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 456, y: 64, width: 790, height: 728 }, 'height caps at 8px above viewport bottom')
  end(resizeHandle(tree, 'se'), 90, 120)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 456, y: 64, width: 790, height: 728 })
  let saved = JSON.parse(ui.storage.getItem('dsh.sideask.preferences.v1'))
  assert.deepEqual(saved.windowSize, { x: 456, y: 64, width: 790, height: 728 })
  // West edge moves the left side but keeps the right side fixed.
  begin(resizeHandle(tree, 'w'), 500, 200)
  move(resizeHandle(tree, 'w'), 530, 250)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 486, y: 64, width: 760, height: 728 })
  end(resizeHandle(tree, 'w'), 530, 250)
  tree = ui.render()
  // North edge moves the top side and keeps the bottom fixed.
  begin(resizeHandle(tree, 'n'), 700, 70)
  move(resizeHandle(tree, 'n'), 740, 50)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 486, y: 44, width: 760, height: 748 })
  end(resizeHandle(tree, 'n'), 740, 50)
  tree = ui.render()
  // A cancelled resize restores the last committed size, not its discarded preview.
  const committed = ui.storage.getItem('dsh.sideask.preferences.v1')
  begin(resizeHandle(tree, 'sw'), 500, 700)
  move(resizeHandle(tree, 'sw'), 400, 720)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 386, y: 44, width: 860, height: 748 })
  end(resizeHandle(tree, 'sw'), 400, 720, 3, true)
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 486, y: 44, width: 760, height: 748 })
  assert.equal(ui.storage.getItem('dsh.sideask.preferences.v1'), committed)
  // Minimum size is reachable through UI gestures too.
  begin(resizeHandle(tree, 'ne'), 1000, 100, 6)
  move(resizeHandle(tree, 'ne'), 0, 10000, 6)
  tree = ui.render()
  assert.equal(rect(tree).width, 300)
  assert.equal(rect(tree).height, 300)
  assert.equal(rect(tree).y, 492, 'north edge stops at min height without moving the anchored bottom')
  assert.equal(byClass(tree, 'sa-window')[0].props['data-mobile'], 'true', 'a deliberately narrow window uses its embedded history drawer')
  end(resizeHandle(tree, 'ne'), 0, 10000, 6)
  tree = ui.render()
  saved = JSON.parse(ui.storage.getItem('dsh.sideask.preferences.v1'))
  assert.deepEqual(saved.windowSize, rect(tree))
  assert.deepEqual(saved.windowSize, { x: 486, y: 492, width: 300, height: 300 }, 'the north-east drag keeps its west edge at 486 and stores only the final validated geometry')
  // A fresh controller reads that persisted rectangle during its own setup.
  const savedPreferences = ui.storage.getItem('dsh.sideask.preferences.v1')
  const restoreStorage = createMemoryStorage({ 'dsh.sideask.preferences.v1': savedPreferences })
  const restoreCtx = {
    locale: { bind: () => ui.t, register: () => () => {} },
    slots: { inject(name, callback) { return callback() }, register: () => () => {} },
    shortcuts: { platform: 'windows', catalog: { getSnapshot: () => [], subscribe: () => () => {} }, register: () => () => {} },
    sessions: { list: { getSnapshot: () => ({ byId: {}, ids: [], phase: 'ready' }), subscribe: () => () => {} } },
  }
  const restorePlugin = loadClient({ window: { localStorage: restoreStorage, setTimeout, clearTimeout } })
  const restored = restorePlugin.__internals.createController(restoreCtx)
  assert.deepEqual(JSON.parse(JSON.stringify(restored.getWindowState())), { bounds: saved.windowSize, position: { x: saved.windowSize.x, y: saved.windowSize.y }, maximized: false }, 'a fresh controller reads back the final saved size from storage')
  assert.equal(restoreStorage.getItem('dsh.sideask.history.v1'), null, 'window geometry never writes history')
  const restoredView = JSON.parse(JSON.stringify(restored.getWindowState()))
  assert.deepEqual(restoredView, { bounds: saved.windowSize, position: { x: saved.windowSize.x, y: saved.windowSize.y }, maximized: false }, 'a new plugin instance reads back the final stored size without inventing a selection')
})

test('header drag moves a user-resized window without changing size; maximize fills only the DSH viewport and Restore returns to its exact chosen rectangle', async () => {
  const ui = await createView()
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  // Resize once by its west edge to make a distinctive user rectangle.
  let handle = resizeHandle(tree, 'w')
  handle.props.onPointerDown(pointer({ clientX: 450, clientY: 250, target: handle }))
  handle.props.onPointerMove(pointer({ clientX: 380, clientY: 250, target: handle }))
  handle.props.onPointerUp(pointer({ clientX: 380, clientY: 250, target: handle }))
  tree = ui.render()
  const chosen = { x: 386, y: 64, width: 870, height: 716 }
  assert.deepEqual(rect(tree), chosen)
  // A non-button point in the header is the move grip. Size must remain fixed.
  const head = byClass(tree, 'sa-head')[0]
  head.props.onPointerDown(pointer({ clientX: 150, clientY: 90, target: null }))
  head.props.onPointerMove(pointer({ clientX: 175, clientY: 130, target: null }))
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 402, y: 76, width: 870, height: 716 })
  assert.deepEqual(JSON.parse(ui.storage.getItem('dsh.sideask.preferences.v1')).windowSize, chosen, 'drag preview is not saved before release')
  byClass(tree, 'sa-head')[0].props.onPointerUp(pointer({ clientX: 175, clientY: 130, target: null }))
  tree = ui.render()
  const normal = rect(tree)
  assert.deepEqual(normal, { x: 402, y: 76, width: 870, height: 716 })
  assert.deepEqual(all(tree, n => 'data-sideask-resize' in n.props).length, 8)
  // Maximize button uses the real controller and live viewport, not a hardcoded OS size.
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 0, width: 1280, height: 800 })
  assert.equal(byClass(tree, 'sa-window')[0].props['data-maximized'], 'true')
  assert.ok(byClass(tree, 'sa-closeBtn')[0], 'Close remains available when maximized')
  assert.equal(byClass(tree, 'sa-maximizeToggle')[0].props['aria-label'], '恢复侧问窗口')
  assert.equal(byClass(tree, 'sa-maximizeToggle')[0].props['aria-pressed'], true)
  assert.equal(all(tree, n => 'data-sideask-resize' in n.props).length, 0, 'maximized window has no active edge resize grips')
  // History state can change without losing maximize or the normal rectangle.
  byClass(tree, 'sa-historyToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 0, width: 1280, height: 800 })
  assert.equal(byClass(tree, 'sa-sidebar').length, 0)
  byClass(tree, 'sa-historyToggle')[0].props.onClick()
  tree = ui.render()
  // Restore from the top-right button returns the original left/top/width/height.
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), normal)
  assert.equal(byClass(tree, 'sa-window')[0].props['data-maximized'], undefined)
  assert.equal(byClass(tree, 'sa-maximizeToggle')[0].props['aria-pressed'], false)
  assert.equal(byClass(tree, 'sa-maximizeToggle')[0].props['aria-label'], '最大化侧问窗口')
  assert.equal(all(tree, n => 'data-sideask-resize' in n.props).length, 8)
  assert.deepEqual(JSON.parse(ui.storage.getItem('dsh.sideask.preferences.v1')).windowSize, normal)
  // Maximize stays layout-only. Closing uses the cue, tested below via the real shortcut registration.
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 0, width: 1280, height: 800 }, 're-maximizing still fills the full viewport')
  await byClass(tree, 'sa-historyToggle')[0].props.onClick()
  tree = ui.render()
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), normal, 'restore after a history preference change returns the same captured custom rectangle')
})

test('maximized geometry tracks a live DSH viewport shrink and grows back to the retained normal rectangle; narrow windows remain entirely inside', async () => {
  const viewport = { width: 1280, height: 800 }
  const ui = await createView({ viewportState: viewport })
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  let handle = resizeHandle(tree, 'se')
  handle.props.onPointerDown(pointer({ clientX: 1240, clientY: 770, target: handle }))
  handle.props.onPointerMove(pointer({ clientX: 1000, clientY: 480, target: handle }))
  handle.props.onPointerUp(pointer({ clientX: 1000, clientY: 480, target: handle }))
  tree = ui.render()
  const normal = rect(tree)
  assert.deepEqual(normal, { x: 456, y: 64, width: 560, height: 426 })
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 0, width: 1280, height: 800 })
  // useDocumentViewport would rerender on DSH's real resize event. The same
  // full-viewport rule follows wide/narrow desktop layouts and a mobile width.
  viewport.width = 408; viewport.height = 1036
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 0, width: 408, height: 1036 })
  assert.equal(byClass(tree, 'sa-window')[0].props.style.width, '408px')
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 8, y: 64, width: 392, height: 426 }, 'on a still-narrow viewport the restored normal window is fitted, not drawn outside it')
  viewport.width = 900; viewport.height = 520
  tree = ui.render()
  const fitted = rect(tree)
  assert.deepEqual(fitted, { x: 332, y: 64, width: 560, height: 426 }, 'a smaller viewport fits the retained normal window and still keeps it 8px below its bottom')
  assert.ok(fitted.x >= 8 && fitted.x + fitted.width <= 900 - 8)
  viewport.width = 1280; viewport.height = 800
  tree = ui.render()
  assert.deepEqual(rect(tree), normal, 'restoring a larger DSH viewport brings back the user rectangle')
})

test('Close shrinks an inert snapshot of the window toward our real footer button, then hides without clearing draft; launcher cancels and opens', async () => {
  const timers = manualClock()
  const ui = await createView({ timers })
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  const footerRenderer = ui.captures.find(entry => entry.options.name === 'sidebar.footer.action').component
  const footer = footerRenderer({ t: ui.t, wide: true, useShortcutKeys: select => select('Ctrl+Alt+Q') })
  assert.equal(footer.type, 'button')
  assert.equal(textOf(ui.react.expand(footer)).includes('摘问'), true)
  assert.equal(typeof footer.props.onClick, 'function')
  const footerElement = { getBoundingClientRect: () => ({ left: 15, top: 744, width: 180, height: 36 }) }
  // A real React DOM mount invokes this callback ref with the button node.
  footer.props.ref(footerElement)
  const bounds = rect(tree)
  const geo = ui.plugin.__materializeChunk('client.window-geometry.js')
  const expected = geo.closeTransform(bounds, footerElement.getBoundingClientRect(), { width: 1280, height: 800 })
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  assert.equal(timers.pending.size, 1)
  assert.deepEqual(Array.from(timers.pending.values()).map(task => task.ms), [320], 'non-interactive shrink cue bounds the hide delay')
  tree = ui.render()
  let sideWindow = byClass(tree, 'sa-window')[0]
  assert.equal(sideWindow.props['data-closing'], 'true')
  assert.equal(sideWindow.props.inert, true)
  assert.equal(sideWindow.props['aria-busy'], 'true')
  assert.equal(sideWindow.props.style['--sa-close-x'], `${expected.tx}px`)
  assert.equal(sideWindow.props.style['--sa-close-y'], `${expected.ty}px`)
  assert.equal(sideWindow.props.style['--sa-close-scale'], String(expected.scale))
  assert.ok(expected.tx < 0 && expected.ty > 0, 'a right-hand window travels down-left toward the footer entry in the sidebar')
  const animatedCenter = { x: bounds.x + bounds.width / 2 + expected.tx, y: bounds.y + bounds.height / 2 + expected.ty }
  assert.ok(Math.abs(animatedCenter.x - 105) < 1e-9 && Math.abs(animatedCenter.y - 762) < 1e-9, 'shrink ends at the footer button center in this 1280x800 viewport')
  const styles = ui.plugin.__materializeChunk('client.styles.js').STYLES
  assert.match(styles, /\.sa-window\[data-closing="true"\]\{[^}]*pointer-events:none[^}]*animation:sa-leave 280ms/u)
  assert.match(styles, /@keyframes sa-leave\{[\s\S]*?100%\{transform:translate3d\(var\(--sa-close-x,0px\),var\(--sa-close-y,0px\),0\) scale\(var\(--sa-close-scale,\.08\)\);opacity:0\}\}/u)
  assert.match(styles, /@media\(prefers-reduced-motion:reduce\)\{\.sa-window\{animation:none!important\}/u)
  // Every header action is disabled on the first close; invoking one again cannot add a timer.
  for (const action of headerActions(tree)) assert.equal(action.props.disabled, true)
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  assert.equal(timers.pending.size, 1)
  // A tap on the actual footer button while leaving keeps the window open.
  footer.props.onClick()
  tree = ui.render()
  assert.equal(timers.pending.size, 0, 'launcher cancels pending exit instead of letting it close the restored window')
  assert.equal(byClass(tree, 'sa-window')[0].props['data-closing'], undefined)
  assert.equal(byClass(tree, 'sa-window')[0].props.inert, undefined)
  assert.equal(byClass(tree, 'sa-textarea')[0].props.value, '', 'no draft yet')
  // Hide with launcher is immediate (old toggle behavior) and unmounts the window.
  footer.props.onClick()
  assert.equal(ui.peek(), null)
  assert.equal(timers.pending.size, 0)
  // Reopen from that same footer, type an unsent draft, then close from the header.
  footer.props.onClick()
  tree = ui.render()
  byClass(tree, 'sa-textarea')[0].props.onChange({ target: { value: '还没发送的草稿' } })
  tree = ui.render()
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-textarea')[0].props.value, '还没发送的草稿')
  const timer = Array.from(timers.pending.keys())[0]
  timers.fire(timer)
  assert.equal(ui.peek(), null, 'window unmounts after the shrink completes')
  assert.equal(timers.pending.size, 0)
  // Reopening restores the draft safely and works from the bottom-left launcher.
  footer.props.onClick()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-textarea')[0].props.value, '还没发送的草稿')
})

test('prefers-reduced-motion closes immediately; close also targets the footer from maximized bounds; plugin teardown drops launcher ref and timer', async () => {
  const timers = manualClock()
  const ui = await createView({ timers, reducedMotion: true })
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  const footerRenderer = ui.captures.find(entry => entry.options.name === 'sidebar.footer.action').component
  const footer = footerRenderer({ t: ui.t, wide: false, useShortcutKeys: select => select('⌘⌥Q') })
  const element = { getBoundingClientRect: () => ({ left: 8, top: 930, width: 40, height: 36 }) }
  footer.props.ref(element)
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  const geo = ui.plugin.__materializeChunk('client.window-geometry.js')
  const expected = geo.closeTransform({ x: 0, y: 0, width: 1280, height: 800 }, element.getBoundingClientRect(), { width: 1280, height: 800 })
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  assert.equal(ui.peek(), null, 'reduced motion hides now without waiting for the animation duration')
  assert.equal(timers.pending.size, 0, 'reduced-motion path does not leave a delayed close timer')
  assert.ok(expected.ty > 0 && expected.ty < 800, 'maximized departure also points down toward its footer rail button')
  // Reset to normal motion, enter the cue, then dispose the actual plugin before the timer.
  const normal = await createView({ timers })
  normal.quote()
  await flush()
  tree = normal.render()
  const foot = normal.captures.find(entry => entry.options.name === 'sidebar.footer.action').component
  foot({ t: normal.t, wide: true, useShortcutKeys: select => select('Ctrl+Alt+Q') }).props.ref(element)
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  assert.equal(timers.pending.size, 1)
  normal.state.dispose()
  assert.equal(timers.pending.size, 0, 'disposing plugin clears the cue timer')
  assert.equal(normal.timers, timers)
})

test('Desktop caption clearance offsets maximize and the normal-window top edge; fullscreen releases it and close still aims at the sidebar footer', async () => {
  const timers = manualClock()
  const ui = await createView({ timers, desktopTop: 40 })
  ui.quote('摘录')
  await flush()
  let tree = ui.render()
  assert.deepEqual(rect(tree), { x: 456, y: 64, width: 800, height: 716 }, 'normal default height also stops above the bottom, with its top below the 40px caption')
  // Attempt to drag the normal window under the Desktop caption/status bar.
  const head = byClass(tree, 'sa-head')[0]
  head.props.onPointerDown(pointer({ clientX: 150, clientY: 70, target: null }))
  head.props.onPointerMove(pointer({ clientX: 150, clientY: -100, target: null }))
  tree = ui.render()
  assert.equal(rect(tree).y, 48, 'dragging is clamped at caption + 8px gutter')
  byClass(tree, 'sa-head')[0].props.onPointerUp(pointer({ clientX: 150, clientY: -100, target: null }))
  tree = ui.render()
  assert.equal(rect(tree).y, 48)
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 40, width: 1280, height: 760 }, 'maximize is below the 40px DSH caption/status strip, not under/over it')
  assert.equal(byClass(tree, 'sa-window')[0].props['data-maximized'], 'true')
  assert.equal(all(tree, n => 'data-sideask-resize' in n.props).length, 0)
  assert.equal(byClass(tree, 'sa-closeBtn')[0].props.disabled, false, 'maximized close button remains reachable under the caption')
  const geo = ui.plugin.__materializeChunk('client.window-geometry.js')
  const footerRenderer = ui.captures.find(entry => entry.options.name === 'sidebar.footer.action').component
  const foot = footerRenderer({ t: ui.t, wide: true, useShortcutKeys: select => select('Ctrl+Alt+Q') })
  const footerElement = { getBoundingClientRect: () => ({ left: 15, top: 882, width: 180, height: 36 }) }
  foot.props.ref(footerElement)
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  tree = ui.render()
  const closeStyle = byClass(tree, 'sa-window')[0].props.style
  const expected = geo.closeTransform({ x: 0, y: 40, width: 1280, height: 760 }, footerElement.getBoundingClientRect(), { width: 1280, height: 800 })
  assert.equal(closeStyle['--sa-close-x'], `${expected.tx}px`)
  assert.equal(closeStyle['--sa-close-y'], `${expected.ty}px`)
  timers.fire(Array.from(timers.pending.keys())[0])
  foot.props.onClick()
  tree = ui.render()
  // Restore after close/reopen returns to the same normal rectangle, still clamped under chrome.
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-maximizeToggle')[0].props['aria-pressed'], false)
  assert.equal(rect(tree).y, 48)
  const normal = rect(tree)
  assert.equal(normal.width, 800)
  assert.ok(normal.height >= 300)
  // Fullscreen removes the caption: maximized fills from 0 to H, not 40..H.
  ui.rootAttributes.set('data-fullscreen', '')
  ui.viewportState.height = 1036
  assert.ok(ui.rootObservers.some(observer => observer.connected), 'the mounted plugin observes the documented root-chrome attributes')
  ui.rootObservers.find(observer => observer.connected).tell()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-window')[0].props.style.top, '48px', 'leaving windowed Desktop chrome updates the layout without clicking first and keeps the chosen normal rectangle')
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 0, width: 1280, height: 1036 }, 'fullscreen can maximize to the full page')
  ui.rootAttributes.delete('data-fullscreen')
  ui.rootObservers.find(observer => observer.connected).tell()
  tree = ui.render()
  assert.deepEqual(rect(tree), { x: 0, y: 40, width: 1280, height: 996 }, 'returning to windowed Desktop updates the still-maximized chrome clearance')
  await byClass(tree, 'sa-maximizeToggle')[0].props.onClick()
  tree = ui.render()
  assert.equal(rect(tree).y, 48, 'restore returns the original normal origin and top is safe under the re-engaged caption')
  ui.rootObservers.forEach(observer => observer.tell())
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  timers.fire(Array.from(timers.pending.keys())[0])
  assert.equal(ui.peek(), null)
  ui.state.dispose()
  ui.unmount()
  assert.equal(ui.rootObservers.every(observer => !observer.connected), true, 'plugin disposal disconnects the desktop-chrome observer')
})

test('the registered shortcut closes with the same shrink-to-launcher cue as the header button; re-press cancels and next press reopens immediately', async () => {
  const timers = manualClock()
  const ui = await createView({ timers })
  assert.equal(typeof ui.fireShortcut, 'function', 'DSH receives the real shortcut runner')
  assert.equal(ui.state.shortcut.id, 'sideask.toggle')
  // Opening through the shortcut stays immediate and creates no animation timer.
  ui.fireShortcut()
  await flush()
  let tree = ui.render()
  assert.equal(byClass(tree, 'sa-window')[0].props['data-closing'], undefined)
  assert.equal(timers.pending.size, 0)
  assert.equal(ui.state.creates.length, 0)
  ui.quote('快捷键摘录')
  await flush()
  tree = ui.render()
  const footer = ui.captures.find(entry => entry.options.name === 'sidebar.footer.action').component({ t: ui.t, wide: true, useShortcutKeys: select => select('Ctrl+Alt+Q') })
  const footerElement = { getBoundingClientRect: () => ({ left: 15, top: 744, width: 180, height: 36 }) }
  footer.props.ref(footerElement)
  const bounds = rect(tree)
  const geo = ui.plugin.__materializeChunk('client.window-geometry.js')
  const expected = geo.closeTransform(bounds, footerElement.getBoundingClientRect(), { width: 1280, height: 800 })
  // Aggregate shortcut run on an open window enters the non-interactive cue,
  // exactly like the header Close handler at the same starting rectangle.
  ui.fireShortcut()
  assert.equal(timers.pending.size, 1)
  assert.deepEqual(Array.from(timers.pending.values()).map(task => task.ms), [320])
  tree = ui.render()
  let panel = byClass(tree, 'sa-window')[0]
  assert.equal(panel.props['data-closing'], 'true')
  assert.equal(panel.props.inert, true)
  assert.equal(panel.props['aria-busy'], 'true')
  for (const action of headerActions(tree)) assert.equal(action.props.disabled, true)
  assert.equal(panel.props.style['--sa-close-x'], `${expected.tx}px`)
  assert.equal(panel.props.style['--sa-close-y'], `${expected.ty}px`)
  assert.equal(panel.props.style['--sa-close-scale'], String(expected.scale))
  assert.equal(ui.state.shortcut.resolve().status, 'handled')
  // A second shortcut invocation during the cue cancels the departure instead
  // of scheduling another hide or hiding a window already on its way out.
  ui.fireShortcut()
  tree = ui.render()
  assert.equal(timers.pending.size, 0, 'the shortcut cancels the pending header-style exit')
  assert.equal(byClass(tree, 'sa-window')[0].props['data-closing'], undefined)
  assert.equal(byClass(tree, 'sa-window')[0].props.inert, undefined)
  assert.equal(byClass(tree, 'sa-window')[0].props['data-sideask-state'], 'draft')
  // With the window still open, the next shortcut closes with the cue. Letting
  // its timer complete hides the overlay, not just an internal flag.
  ui.fireShortcut()
  assert.equal(timers.pending.size, 1)
  timers.fire(Array.from(timers.pending.keys())[0])
  assert.equal(ui.peek(), null)
  assert.equal(timers.pending.size, 0)
  // Shortcut summons immediately; its next press uses the cue again, while
  // the own footer tile still toggles with no pending timer.
  ui.fireShortcut()
  tree = ui.render()
  assert.equal(timers.pending.size, 0)
  footer.props.onClick()
  assert.equal(ui.peek(), null)
  footer.props.onClick()
  tree = ui.render()
  ui.fireShortcut()
  assert.equal(timers.pending.size, 1)
  ui.fireShortcut()
  assert.equal(timers.pending.size, 0, 'shortcut cancels a cue started through the shortcut too')
  ui.fireShortcut()
  const realFooterClicksBefore = ui.state.prompts.length
  footer.props.onClick() // exists only while open; cancels this pending cue
  assert.equal(timers.pending.size, 0)
  assert.equal(ui.state.prompts.length, realFooterClicksBefore, 'close animation and shortcut never send text')
  assert.equal(byClass(ui.render(), 'sa-window')[0].props['data-closing'], undefined)
})

test('global shortcut honors reduced motion, retains an unsent first-ask draft, and releases timers and registration on disposal', async () => {
  const timers = manualClock()
  const ui = await createView({ timers, reducedMotion: true })
  ui.quote('首问摘录')
  await flush()
  let tree = ui.render()
  assert.equal(byClass(tree, 'sa-window')[0].props['data-sideask-state'], 'draft')
  byClass(tree, 'sa-textarea')[0].props.onChange({ target: { value: '首问草稿' } })
  tree = ui.render()
  ui.fireShortcut()
  assert.equal(ui.peek(), null, 'reduced-motion shortcut hides immediately')
  assert.equal(timers.pending.size, 0)
  ui.fireShortcut()
  tree = ui.render()
  assert.equal(byClass(tree, 'sa-textarea')[0].props.value, '首问草稿', 'shortcut toggling never discards a first-ask draft')
  assert.equal(ui.state.shortcut.regions.includes('editable'), true)
  assert.equal(ui.state.shortcut.modals.length, 0)
  ui.fireShortcut()
  assert.equal(ui.peek(), null)
  // While the cue runs, header controls are inert and a second shortcut
  // cancels; the draft is unchanged and no Session or prompt was created.
  const normal = await createView({ timers })
  await flush()
  normal.quote('短按摘录')
  await flush()
  tree = normal.render()
  await byClass(tree, 'sa-closeBtn')[0].props.onClick()
  assert.equal(timers.pending.size, 1)
  normal.fireShortcut()
  assert.equal(timers.pending.size, 0)
  await byClass(normal.render(), 'sa-closeBtn')[0].props.onClick()
  assert.equal(timers.pending.size, 1)
  normal.state.dispose()
  assert.equal(timers.pending.size, 0, 'plugin disposal cancels a pending shortcut or header exit')
  assert.equal(normal.state.shortcutDisposed, true, 'shortcut registration is disposed with the plugin')
  assert.equal(normal.state.creates.length, 0)
  assert.equal(normal.state.prompts.length, 0)
})
