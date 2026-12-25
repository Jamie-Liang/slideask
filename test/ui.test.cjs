/**
 * Structural UI contract using a tiny element-tree renderer, not a DOM/browser.
 * It checks the actual registered overlay and real controller state. Native DSH
 * composer internals, CSS pixels and browser rendering are external to this test.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient, createMemoryStorage } = require('./load-client.cjs')

function createTreeReact() {
  const Fragment = Symbol('Fragment')
  const flatten = nodes => nodes.flat(Infinity).filter(node => node !== null && node !== undefined && node !== false && node !== true)
  const react = {
    Fragment,
    createElement(type, props, ...children) {
      const next = { ...(props || {}) }
      if (children.length) next.children = children.length === 1 ? children[0] : children
      return { type, props: next }
    },
    useCallback(fn) { return fn },
    useEffect() {},
    useLayoutEffect() {},
    useMemo(fn) { return fn() },
    useRef(initial) { return { current: initial } },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot() },
  }
  react.expand = function expand(node) {
    if (node === null || node === undefined || node === false || node === true) return null
    if (Array.isArray(node)) return node.map(expand).filter(n => n !== null)
    if (typeof node !== 'object') return String(node)
    if (node.type === Fragment) return expand(node.props.children)
    if (typeof node.type === 'function') return expand(node.type(node.props))
    const { children, ...props } = node.props
    return { type: node.type, props, children: flatten([children]).map(expand).filter(n => n !== null) }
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

function createView({ active = 'zh', catalog = () => ({ ok: true, value: {
  default: { provider: 'test-provider', model: 'flash-1', reasoningEffort: 'high' },
  groups: [{ id: 'test-provider', name: 'Test Provider', models: [{
    id: 'flash-1', name: 'Test Flash', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
  }] }],
} }) } = {}) {
  const react = createTreeReact()
  const storage = createMemoryStorage({})
  const style = { setAttribute() {}, textContent: '', remove() {} }
  const document = { head: { appendChild() {} }, createElement: () => style }
  const plugin = loadClient({ window: { localStorage: storage, setTimeout, clearTimeout }, document, react })
  const captures = []
  const listeners = new Set()
  const rows = {
    'source-A': { id: 'source-A', title: '原对话', cwd: 'D:\\work', blank: false, updatedAt: 10 },
  }
  const faces = new Map()
  const state = { creates: [], prompts: [], catalogs: 0, selected: 'source-A' }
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
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') state.dispose = cleanup; return cleanup },
    locale: { bind: () => t, register(ns, values) { Object.assign(dictionaries, values); return () => {} } },
    slots: {
      inject(name, callback) { state.injections ||= []; state.injections.push(name); return callback() },
      register(options, component) { captures.push({ options, component }); return () => {} },
    },
    shortcuts: {
      platform: 'windows',
      catalog: { getSnapshot: () => [{ id: 'sideask.toggle', keys: ['Ctrl', 'Alt', 'Q'] }], subscribe: () => () => {} },
      register() { return () => {} },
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
  plugin.apply(ctx)
  const registration = name => captures.find(entry => entry.options.name === name)
  const selection = registration('conversation.chat.selection-actions').component
  const overlay = registration('shell.overlay').component
  const props = {
    t,
    SessionProvider: ({ children }) => react.createElement('div', { className: 'fake-session-provider' }, children),
    useDocumentPortal: () => ({ children }) => react.createElement('div', { className: 'fake-document-portal' }, children),
    useDocumentViewport: () => ({ width: 1280, height: 800 }),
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
  const quote = (text = '被选中的原文') => selection({
    t, readText: () => text, clearSelection() {}, dismiss() {}, sessionId: 'source-A',
  }).props.onClick()
  return { state, rows, storage, captures, selection, props, render, quote, t, dictionaries }
}

test('the first-ask model and reasoning summary is inline immediately left of Send, never outside the input dialog', async () => {
  const ui = createView()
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
  const ui = createView()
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
  const ui = createView({ active: 'en' })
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
  const ui = createView({ catalog: () => result })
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
  const ui = createView()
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
