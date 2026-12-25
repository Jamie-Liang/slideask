const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient, createMemoryStorage } = require('./load-client.cjs')
const plugin = loadClient()

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function modelCatalog(overrides = {}) {
  return {
    default: { provider: 'test-provider', model: 'flash-1', reasoningEffort: 'high' },
    routableProviders: ['test-provider'],
    groups: [{ id: 'test-provider', name: 'Test Provider', models: [{
      id: 'flash-1', name: 'Test Flash',
      reasoning: { defaultEffort: 'low', efforts: [
        { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' },
      ] },
    }, {
      id: 'plain-1', name: 'Plain Model',
    }] }],
    failures: [],
    ...overrides,
  }
}

/** A small public-API fixture. No Harness Client package is imported or emulated. */
function harness({
  stored = {}, storage = createMemoryStorage(stored), failSource = false, failCreate = false,
  failPrompt = false, running = false, sourcePages = {}, catalog = modelCatalog(),
  failCatalog = false, overrideCatalog = null,
  workspace = { workspaceId: 'ws-sideask', path: 'D:\\Users\\test\\.dsh\\dsh-sideask-workspace', title: '摘问' },
  timers = { setTimeout, clearTimeout },
} = {}) {
  const plugin = loadClient({ window: { localStorage: storage, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout } })
  const state = {
    calls: [], creates: [], prompts: [], cancels: [], renames: [], releases: [], sourceHistory: [],
    next: 0, refs: [], rows: null, running, answer: deferred(), promptGate: null,
    modelCalls: 0, catalog, workspace: JSON.parse(JSON.stringify(workspace)),
    workspaceListeners: new Set(),
  }
  state.emitWorkspace = () => { for (const listener of [...state.workspaceListeners]) listener() }
  const row = (sessionId, title, cwd = 'D:\\work') => ({ id: sessionId, title, displayTitle: title, cwd, running: false, removed: false, retainedBy: {}, blank: false })
  state.rows = {
    'source-A': row('source-A', '原对话 A'),
    'source-B': row('source-B', '原对话 B'),
    'saved-side': row('saved-side', '保存的旧侧问'),
  }
  state.listeners = new Set()
  state.emitList = () => { for (const listener of [...state.listeners]) listener() }
  let failPromptNow = failPrompt
  let failCatalogNow = failCatalog
  const bindings = new Map()
  const snapshots = new Map()
  const faceFor = (sessionId) => {
    if (!bindings.has(sessionId)) {
      let snapshot = { sessionId, running: state.running, removed: false }
      snapshots.set(sessionId, snapshot)
      bindings.set(sessionId, {
        sessionId,
        session: {
          getSnapshot: () => snapshots.get(sessionId),
          rename: async (title) => {
            state.renames.push([sessionId, title])
            if (state.rows[sessionId]) state.rows[sessionId].title = title
            return { ok: true, value: { title } }
          },
          prompt: async (content, mode) => {
            state.prompts.push({ sessionId, content, mode })
            if (state.promptGate) await state.promptGate.promise
            if (failPromptNow) return { ok: false, error: { rpcError: { message: 'provider refused prompt' } } }
            return { ok: true, value: { accepted: true } }
          },
          cancel: async () => { state.cancels.push(sessionId); return { ok: true, value: { accepted: true } } },
        },
      })
    }
    return bindings.get(sessionId)
  }
  const ctx = {
    locale: {
      bind: () => (key, params = {}) => {
        const copy = plugin.__internals.zh
        return (copy[key] || key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
      },
    },
    sessions: {
      list: {
        getSnapshot: () => ({ ids: Object.keys(state.rows), byId: state.rows, phase: 'ready' }),
        subscribe: (listener) => { state.listeners.add(listener); return () => { state.listeners.delete(listener) } },
      },
      retain: (id, options) => {
        state.calls.push(['retain', id, options])
        const ref = { sessionId: id, ready: Promise.resolve(faceFor(id)), release: () => { state.releases.push(id) } }
        state.refs.push(ref)
        return ref
      },
      binding: (id) => (state.refs.some(ref => ref.sessionId === id) ? faceFor(id) : undefined),
      create: async (options) => {
        state.creates.push(options)
        if (failCreate) throw new Error('create endpoint unreachable')
        const id = `side-${++state.next}`
        state.rows[id] = row(id, '摘问 · 新会话', options.cwd)
        if (options.workspaceId && options.workspaceId === state.workspace?.workspaceId) state.rows[id].workspaceId = options.workspaceId
        return id
      },
    },
    workspaces: {
      list: {
        getSnapshot: () => ({ items: state.workspace && state.workspace.visible !== false ? [state.workspace] : [], phase: 'ready', state: 'idle', error: null }),
        subscribe: (listener) => { state.workspaceListeners.add(listener); return () => { state.workspaceListeners.delete(listener) } },
      },
    },
    remote: {
      models: {
        catalog: async () => {
          state.modelCalls += 1
          if (state.overrideCatalog) return state.overrideCatalog()
          if (overrideCatalog) return overrideCatalog()
          return failCatalogNow ? { ok: false, error: { message: 'provider list failed' } } : { ok: true, value: state.catalog }
        },
      },
      session: {
        events: async (request) => {
          state.sourceHistory.push(request)
          if (failSource) return { ok: false, error: { rpcError: { message: 'source read denied' } } }
          const page = sourcePages[request.beforeSeq]
          return page ? { ok: true, value: { records: page.records, hasMore: page.hasMore, cursor: 4 } } : { ok: true, value: { records: [], hasMore: false, cursor: 0 } }
        },
      },
    },
  }
  const controller = plugin.__internals.createController(ctx)
  controller.start()
  return {
    controller, state, ctx, storage,
    setFailPrompt(value) { failPromptNow = value },
    setFailCatalog(value) { failCatalogNow = value },
  }
}

function text(controller) { return controller.getSnapshot().view.draft }
const flush = () => new Promise(resolve => setImmediate(resolve))
const plain = value => JSON.parse(JSON.stringify(value))

test('default first ask sends only excerpt and question into a fresh session, never touching source', async () => {
  const { controller, state } = harness()
  assert.equal(controller.getSnapshot().open, false)
  controller.openWithQuote('source-A', '第一行\n第二行')
  let snap = controller.getSnapshot()
  assert.equal(snap.open, true)
  assert.equal(snap.view.quote, '第一行\n第二行')
  assert.equal(snap.view.includeHistory, false)
  assert.equal(snap.view.sourceTitle, '原对话 A')
  assert.equal(snap.view.sessionId, null)
  assert.equal(state.creates.length, 0, 'opening a draft must not create a blank Session')
  assert.equal(state.prompts.length, 0)
  assert.equal(state.sourceHistory.length, 0, 'default off does not read source history')
  controller.setDraft('为什么这样写？')
  await controller.sendDraft()
  snap = controller.getSnapshot()
  assert.equal(snap.view.firstSent, true)
  assert.equal(snap.view.sessionId, 'side-1')
  assert.equal(snap.view.draft, '')
  assert.deepEqual(JSON.parse(JSON.stringify(state.creates)), [{ workspaceId: 'ws-sideask' }])
  assert.deepEqual(JSON.parse(JSON.stringify(state.sourceHistory)), [])
  assert.equal(state.prompts.length, 1)
  assert.equal(state.prompts[0].sessionId, 'side-1')
  assert.equal(state.prompts[0].mode, 'queue')
  assert.equal(state.prompts[0].content[0].text, '> 第一行\n> 第二行\n\n为什么这样写？')
  assert.equal(state.renames[0][1], '摘问 · 为什么这样写？')
  assert.equal(state.calls.some(call => call[1] === 'source-A'), false, 'source is never retained or opened')
  assert.equal(state.prompts.some(p => p.sessionId === 'source-A'), false)
  assert.equal(snap.pendingAsk, null)
})

test('the accepted first turn owns a retained side session and closing/reopening keeps it', async () => {
  const { controller, state } = harness()
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('首问')
  await controller.sendDraft()
  assert.equal(state.prompts.length, 1)
  assert.equal(controller.getSnapshot().view.firstSent, true)
  assert.equal(controller.getSnapshot().view.submitting, false)
  assert.equal(controller.getReference().sessionId, 'side-1')
  // Follow-up composition and prompting belong to the embedded native
  // Conversation: its bound Session is the newly created one, never source-A.
  assert.equal(state.prompts.every(p => p.sessionId === 'side-1'), true)
  assert.equal(state.prompts.some(p => p.sessionId === 'source-A'), false)
  assert.equal(state.creates.length, 1)
  assert.equal(state.renames.length, 1, 'a follow-up must not rename or recreate the session')
  controller.close()
  assert.equal(controller.getSnapshot().open, false)
  assert.equal(state.releases.length, 1)
  assert.equal(state.prompts.length, 1)
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true)
  assert.equal(state.calls.filter(c => c[0] === 'retain').at(-1)[1], 'side-1')
  controller.close()
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true)
  controller.toggle()
  assert.equal(controller.getSnapshot().open, false)
})

function manualClock() {
  let nextId = 0
  const pending = new Map()
  return {
    pending,
    setTimeout(fn, ms) { const id = ++nextId; pending.set(id, { fn, ms }); return id },
    clearTimeout(id) { pending.delete(id) },
    fire(id) { const task = pending.get(id); if (!task) throw new Error(`timer is not pending: ${id}`); pending.delete(id); task.fn() },
  }
}

test('user-sized normal window persists its rectangle; maximize is viewport-only and Restore keeps the exact previous normal rectangle', () => {
  const storage = createMemoryStorage({})
  const timers = manualClock()
  const { controller } = harness({ storage, timers })
  controller.openWithQuote('source-A', '摘录')
  assert.equal(controller.getSnapshot().windowMaximized, false)
  controller.setWindowPosition({ x: 252, y: 104 })
  controller.setWindowBounds({ x: 212, y: 114, width: 690, height: 579 })
  assert.deepEqual(plain(controller.getWindowState()), { bounds: { x: 212, y: 114, width: 690, height: 579 }, position: { x: 212, y: 114 }, maximized: false })
  assert.equal(storage.getItem('dsh.sideask.history.v1'), null, 'geometry never touches conversation ownership or content')
  // Maximize has no API side effects. The browser computes the rectangle from
  // DSH's document viewport, and the controller stores only the maximized flag.
  const normalAtMaximize = { x: 212, y: 114, width: 690, height: 579 }
  controller.toggleWindowMaximized(normalAtMaximize)
  assert.equal(controller.getSnapshot().windowMaximized, true)
  assert.deepEqual(plain(controller.getWindowState().bounds), normalAtMaximize)
  controller.toggleHistory()
  assert.equal(controller.getSnapshot().windowMaximized, true, 'history layout changes do not exit maximize')
  controller.toggleHistory()
  controller.setWindowPosition({ x: 240, y: 150 })
  assert.equal(controller.getSnapshot().windowMaximized, true, 'dragging at an edge cannot silently unmaximize')
  const beforeRestore = controller.getWindowState().bounds
  controller.toggleWindowMaximized()
  assert.equal(controller.getSnapshot().windowMaximized, false)
  assert.deepEqual(plain(controller.getWindowState().bounds), plain(beforeRestore), 'Restore brings back the captured normal dimensions and position')
  const saved = JSON.parse(storage.getItem('dsh.sideask.preferences.v1'))
  assert.equal(saved.version, 1)
  assert.equal(saved.windowMaximized, false)
  assert.deepEqual(saved.windowSize, { x: 212, y: 114, width: 690, height: 579 })
  const reopened = harness({ storage, timers })
  assert.equal(reopened.controller.getSnapshot().open, false, 'geometry alone does not open or retain anything')
  assert.deepEqual(plain(reopened.controller.getWindowState().bounds), { x: 212, y: 114, width: 690, height: 579 })
  assert.equal(reopened.state.calls.length, 0)
  reopened.controller.openWithQuote('source-A', '新的问题')
  assert.equal(reopened.controller.getSnapshot().open, true)
  assert.deepEqual(plain(reopened.controller.getWindowState().bounds), { x: 212, y: 114, width: 690, height: 579 })
})

test('maximized preference survives hide/reopen and restore after a reopen; legacy position-only preference stays compatible', () => {
  const storage = createMemoryStorage({ 'dsh.sideask.preferences.v1': JSON.stringify({ version: 1, windowPosition: { x: 310, y: 180 } }) })
  const { controller } = harness({ storage })
  assert.deepEqual(plain(controller.getWindowState()), { bounds: null, position: { x: 310, y: 180 }, maximized: false }, 'v0.3 position-only input is migrated without inventing a user size')
  controller.openWithQuote('source-A', '摘录')
  controller.toggleWindowMaximized({ x: 300, y: 128, width: 744, height: 606 })
  controller.close()
  assert.equal(controller.getSnapshot().windowMaximized, true)
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true)
  assert.equal(controller.getSnapshot().windowMaximized, true)
  assert.deepEqual(plain(controller.getWindowState().bounds), { x: 300, y: 128, width: 744, height: 606 })
  controller.dispose()
  const reloaded = harness({ storage })
  assert.equal(reloaded.controller.getSnapshot().windowMaximized, true)
  assert.deepEqual(plain(reloaded.controller.getWindowState().bounds), { x: 300, y: 128, width: 744, height: 606 })
  reloaded.controller.toggle()
  assert.equal(reloaded.controller.getSnapshot().open, true)
  assert.equal(reloaded.controller.getSnapshot().windowMaximized, true, 'reopen preserves the maximized preference')
  reloaded.controller.toggleWindowMaximized()
  assert.equal(reloaded.controller.getSnapshot().windowMaximized, false)
  assert.deepEqual(plain(reloaded.controller.getWindowState().bounds), { x: 300, y: 128, width: 744, height: 606 })
  reloaded.controller.toggleWindowMaximized({ x: 300, y: 128, width: 744, height: 606 })
  reloaded.controller.dispose()
  const stillMax = harness({ storage })
  stillMax.controller.toggle()
  assert.equal(stillMax.controller.getSnapshot().windowMaximized, true)
  stillMax.controller.close()
  assert.equal(stillMax.controller.getSnapshot().windowMaximized, true, 'closing does not reset geometry')
})

test('the header close cue delays only the hide; final state is complete and other close paths abort cleanly', async () => {
  const timers = manualClock()
  const { controller, state } = harness({ timers })
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('发送中的草稿')
  controller.beginClose()
  assert.equal(controller.getSnapshot().open, true, 'still visible while shrinking')
  assert.equal(controller.getSnapshot().closing, true)
  assert.deepEqual(Array.from(timers.pending.values()).map(task => task.ms), [320])
  controller.beginClose()
  assert.equal(timers.pending.size, 1, 'repeat Close is inert; there is one timer')
  const hide = Array.from(timers.pending.keys())[0]
  timers.fire(hide)
  assert.equal(controller.getSnapshot().open, false)
  assert.equal(controller.getSnapshot().closing, false)
  assert.equal(controller.getSnapshot().view.draft, '发送中的草稿', 'header Close still preserves the unsent draft')
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true, 'shortcut can reopen after the completed close cue')
  // Toggle/launcher hide immediately; neither schedules the visual cue.
  controller.toggle()
  assert.equal(controller.getSnapshot().open, false)
  assert.equal(controller.getSnapshot().closing, false)
  assert.equal(timers.pending.size, 0)
  controller.openWithQuote('source-A', 'again')
  controller.dismiss()
  assert.equal(controller.getSnapshot().open, false)
  assert.equal(timers.pending.size, 0)
  // Closing during an in-flight send keeps the reference until acceptance.
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('正在发送')
  const gate = deferred()
  state.promptGate = gate
  const sending = controller.sendDraft()
  await flush()
  assert.equal(state.prompts.length, 1)
  controller.beginClose()
  timers.fire(Array.from(timers.pending.keys())[0])
  assert.equal(controller.getSnapshot().open, false)
  assert.equal(state.releases.length, 0, 'visual hide does not abort an accepted-in-flight send')
  gate.resolve()
  await sending
  assert.equal(state.releases.length, 1)
  assert.equal(controller.getSnapshot().view.firstSent, true)
})

test('reopen, launcher and dispose interrupt or finish a pending exit without a stale timer hiding the next open', () => {
  const timers = manualClock()
  const { controller } = harness({ timers })
  controller.openWithQuote('source-A', '第一问')
  controller.beginClose()
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true)
  assert.equal(controller.getSnapshot().closing, false)
  assert.equal(timers.pending.size, 0, 'toggle cancels the pending exit')
  controller.close()
  assert.equal(controller.getSnapshot().open, false, 'immediate close overrides the pending exit')
  assert.equal(timers.pending.size, 0, 'no stale tick remains after the immediate close')
  controller.toggle()
  controller.beginClose()
  controller.showFromLauncher()
  assert.equal(controller.getSnapshot().open, true)
  assert.equal(controller.getSnapshot().closing, false)
  assert.equal(timers.pending.size, 0, 'footer tap during the cue cancels instead of hiding')
  controller.showFromLauncher()
  assert.equal(controller.getSnapshot().open, false, 'footer tap otherwise keeps its existing toggle behavior')
  controller.toggle()
  controller.beginClose()
  controller.dispose()
  assert.equal(timers.pending.size, 0, 'dispose clears the visual-close timer')
})

function proseEvent(seq, kind, text, extra = {}) {
  if (kind === 'user') {
    return { type: 'event', event: { seq, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: extra.source ?? { kind: 'user' }, content: [{ type: 'text', text }] } } }
  }
  return { type: 'event', event: { seq, type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }, ...(extra.blocks ?? [])] } } } }
}

test('history switch is opt-in, reads all original pages, and attaches only on the first prompt', async () => {
  const { controller, state } = harness({
    sourcePages: {
      undefined: { records: [
        proseEvent(3, 'assistant', '这是最终解释。', { blocks: [{ type: 'reasoning', text: '不可外传的思考' }, { type: 'tool-call', callId: 'c', name: 'read', argsRaw: '{}' }] }),
        proseEvent(4, 'user', '最后一轮原始提问'),
      ], hasMore: true },
      3: { records: [
        proseEvent(0, 'user', '最早的原始问题'),
        proseEvent(1, 'assistant', '', { blocks: [{ type: 'reasoning', text: '只思考没正文' }] }),
        proseEvent(2, 'user', '注入提醒', { source: { kind: 'goal' } }),
      ], hasMore: false },
    },
  })
  // The injected context is excluded even when it shares the user/message type.
  state.sourceHistory.push('setup marker')
  const events = state.sourceHistory.length
  controller.openWithQuote('source-A', '摘录这一句')
  controller.setHistory(true)
  controller.setDraft('结合上下文解释')
  assert.equal(controller.getSnapshot().view.includeHistory, true)
  assert.equal(state.sourceHistory.length, events, 'toggling on alone does not send or read')
  await controller.sendDraft()
  assert.equal(state.sourceHistory.length, events + 2, 'both pages are read')
  assert.deepEqual(JSON.parse(JSON.stringify(state.sourceHistory[events].address)), { kind: 'session', sessionId: 'source-A' })
  assert.equal(state.sourceHistory[events].beforeSeq, undefined)
  assert.equal(state.sourceHistory[events].maxMessages, 500)
  assert.equal(state.sourceHistory[events + 1].beforeSeq, 3, 'older page continues before the first event of the newest page')
  assert.equal(state.prompts.length, 1)
  const sent = state.prompts[0].content[0].text
  assert.equal(sent, [
    '> 摘录这一句',
    '',
    '结合上下文解释',
    '',
    '以下是原对话截至本次提问时的正文记录（仅用户与助手的文字内容，不含工具调用、思考过程或系统提示）。',
    '',
    '【用户】',
    '最早的原始问题',
    '',
    '【助手】',
    '这是最终解释。',
    '',
    '【用户】',
    '最后一轮原始提问',
  ].join('\n'))
  assert.equal(sent.includes('不可外传的思考'), false)
  assert.equal(sent.includes('只思考没正文'), false)
  assert.equal(sent.includes('注入提醒'), false)
  assert.equal(state.prompts[0].sessionId, 'side-1')
  // A cleared draft cannot resubmit the already delivered first prompt.
  await controller.sendDraft()
  assert.equal(state.prompts.length, 1)
  assert.equal(state.sourceHistory.length, events + 2, 'a follow-up never re-reads or re-attaches source history')
  controller.startFresh()
  assert.equal(controller.getSnapshot().view.includeHistory, true, 'the explicit preference is remembered')
  assert.equal(controller.getSnapshot().view.quote, '')
  assert.equal(controller.getSnapshot().view.sessionId, null)
  assert.equal(controller.getSnapshot().view.sourceSessionId, 'source-A')
})

test('history failure sends nothing and keeps the draft; retry after switching off sends quote and question only', async () => {
  const { controller, state } = harness({ failSource: true })
  controller.openWithQuote('source-A', '摘录')
  controller.setHistory(true)
  controller.setDraft('问题仍在')
  await controller.sendDraft()
  let snap = controller.getSnapshot()
  assert.equal(snap.view.submitting, false)
  assert.equal(snap.view.draft, '问题仍在')
  assert.match(snap.view.error, /source read denied/u)
  assert.equal(state.creates.length, 0)
  assert.equal(state.prompts.length, 0)
  controller.setHistory(false)
  controller.setDraft(snap.view.draft)
  assert.equal(controller.getSnapshot().view.error, null)
  await controller.sendDraft()
  assert.equal(state.prompts.length, 1)
  assert.equal(state.prompts[0].content[0].text, '> 摘录\n\n问题仍在')
})

test('prompt failure keeps the same created session and payload for retry instead of creating another', async () => {
  const { controller, state } = harness({ failPrompt: true })
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('首问')
  await controller.sendDraft()
  let snap = controller.getSnapshot()
  assert.equal(state.creates.length, 1)
  assert.equal(state.prompts.length, 1)
  assert.equal(snap.view.sessionId, 'side-1')
  assert.equal(snap.view.firstSent, false)
  assert.equal(snap.view.draft, '首问')
  assert.match(snap.view.error, /provider refused prompt/u)
  await controller.sendDraft()
  assert.equal(state.creates.length, 1, 'retry reuses the existing independent session')
  assert.equal(state.prompts.length, 2)
  assert.equal(state.prompts[0].sessionId, 'side-1')
  assert.equal(state.prompts[1].sessionId, 'side-1')
  assert.equal(state.prompts[1].content[0].text, state.prompts[0].content[0].text)
})

test('editing a question after a failed prompt retries the edited text in the same Session', async () => {
  const { controller, state } = harness({ failPrompt: true })
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('旧问题')
  await controller.sendDraft()
  assert.equal(controller.getSnapshot().view.error.includes('provider refused prompt'), true)
  controller.setDraft('改过的问题')
  await controller.sendDraft()
  assert.equal(state.creates.length, 1)
  assert.equal(state.prompts.length, 2)
  assert.equal(state.prompts[0].sessionId, 'side-1')
  assert.equal(state.prompts[1].sessionId, 'side-1')
  assert.equal(state.prompts[1].content[0].text, '> 摘录\n\n改过的问题')
  assert.equal(state.renames.at(-1)[1], '摘问 · 改过的问题')
})

test('empty draft makes no call; invalid quote is rejected; new draft while dirty asks for confirmation', async () => {
  const { controller, state } = harness()
  controller.openWithQuote('source-A', '123')
  controller.setDraft('  \n ')
  await controller.sendDraft()
  assert.equal(controller.getSnapshot().view.error, '请先输入问题。')
  assert.equal(state.prompts.length, 0)
  controller.openWithQuote('source-B', '  ')
  assert.equal(controller.getSnapshot().notice.text, '没能读取所选文字，请重新选择。')
  assert.equal(controller.getSnapshot().view.sourceSessionId, 'source-A')
  controller.setDraft('未发送草稿')
  controller.openWithQuote('source-B', '新摘录')
  assert.equal(controller.getSnapshot().view.quote, '123', 'dirty draft is kept while confirming')
  assert.deepEqual(JSON.parse(JSON.stringify(controller.getSnapshot().pendingAsk)), { kind: 'quote', sourceSessionId: 'source-B', quote: '新摘录' })
  controller.cancelDiscard()
  assert.equal(controller.getSnapshot().view.draft, '未发送草稿')
  assert.equal(controller.getSnapshot().pendingAsk, null)
  controller.openWithQuote('source-B', '新摘录')
  controller.confirmDiscard()
  assert.equal(controller.getSnapshot().view.quote, '新摘录')
  assert.equal(controller.getSnapshot().view.draft, '')
  assert.equal(controller.getSnapshot().view.sourceTitle, '原对话 B')
})

test('typing dismisses an outstanding discard confirmation without losing the draft', async () => {
  const { controller } = harness()
  controller.openWithQuote('source-A', '原摘录')
  controller.setDraft('问题')
  await controller.sendDraft()
  // A new ask without a sent session is the stage where the excerpt composer
  // has a draft. After sending, the native composer owns draft state.
  controller.startFresh()
  controller.setDraft('还没发的首问')
  controller.openWithQuote('source-B', '待确认摘录')
  assert.equal(controller.getSnapshot().pendingAsk.kind, 'quote')
  controller.setDraft('继续编辑追问')
  assert.equal(controller.getSnapshot().pendingAsk, null)
  assert.equal(controller.getSnapshot().view.sessionId, null)
  assert.equal(controller.getSnapshot().view.quote, '')
  assert.equal(controller.getSnapshot().view.draft, '继续编辑追问')
})

test('closing during an in-flight first send keeps the reference until acceptance, then releases it', async () => {
  const { controller, state } = harness()
  const gate = deferred()
  state.promptGate = gate
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('问题')
  const sending = controller.sendDraft()
  await flush()
  assert.equal(state.prompts.length, 1)
  assert.equal(controller.getSnapshot().view.submitting, true)
  controller.close()
  assert.equal(state.releases.length, 0, 'unmounting must not abort a committed send')
  gate.resolve()
  await sending
  assert.equal(state.releases.length, 1, 'background session is released once the prompt is accepted')
  const snap = controller.getSnapshot()
  assert.equal(snap.open, false)
  assert.equal(snap.view.firstSent, true)
  assert.equal(snap.view.sessionId, 'side-1')
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true)
})

test('restored last side session is not opened or retained on startup and can be summoned', () => {
  const saved = {
    version: 1,
    includeHistory: true,
    current: { sessionId: 'saved-side', sourceSessionId: 'source-A', sourceTitle: '原对话 A' },
    windowPosition: { x: 321, y: 123 },
  }
  const { controller, state } = harness({ stored: { 'dsh.sideask.preferences.v1': JSON.stringify(saved) } })
  assert.equal(controller.getSnapshot().open, false)
  assert.equal(controller.getSnapshot().view.sessionId, 'saved-side')
  assert.equal(state.calls.length, 0)
  assert.deepEqual(JSON.parse(JSON.stringify(controller.getWindowPosition())), { x: 321, y: 123 })
  controller.toggle()
  assert.equal(controller.getSnapshot().open, true)
  assert.equal(state.calls.length, 1)
  assert.equal(state.calls[0][1], 'saved-side')
  assert.equal(state.calls[0][2].source, 'sideask')
  assert.equal(state.calls[0][2].facets.conversation, true, 'native Conversation assembly needs the conversation facet')
  controller.dispose()
  assert.equal(state.releases.length, 1)
})

test('the last accepted v0.1 side Session is adopted into history without a fabricated model or duplicate record', () => {
  const prefs = {
    version: 1, includeHistory: false,
    current: { sessionId: 'saved-side', sourceSessionId: 'source-A', sourceTitle: '原对话 A' },
    windowPosition: null,
  }
  const storage = createMemoryStorage({ 'dsh.sideask.preferences.v1': JSON.stringify(prefs) })
  const { controller, state } = harness({ storage })
  const saved = JSON.parse(storage.getItem('dsh.sideask.history.v1'))
  assert.equal(saved.version, 1)
  assert.deepEqual(saved.items, [{ sessionId: 'saved-side' }], 'the old registry had no model metadata; do not invent one')
  assert.deepEqual(plain(controller.getSnapshot().historyRows.map(row => row.sessionId)), ['saved-side'])
  assert.equal(controller.getSnapshot().historyRows[0].model, null)
  assert.deepEqual(plain(controller.getSnapshot().historyRows.map(row => row.title)), ['保存的旧侧问'], 'the live Session title is used even without our prefix')
  assert.equal(state.calls.length, 0, 'migration does not open or retain the Session')
  // Reopening a controller against the migrated storage does not duplicate it.
  controller.dispose()
  const second = harness({ storage })
  const again = JSON.parse(storage.getItem('dsh.sideask.history.v1'))
  assert.deepEqual(again.items, [{ sessionId: 'saved-side' }])
  assert.equal(second.controller.getSnapshot().historyRows.length, 1)
  second.controller.dispose()
})

test('a sent Session cannot be silently reused or have its fields hijacked by a new excerpt', async () => {
  const { controller, state } = harness()
  controller.openWithQuote('source-A', '第一段')
  controller.setDraft('第一问')
  await controller.sendDraft()
  controller.openWithQuote('source-B', '第二段摘录')
  let snap = controller.getSnapshot()
  assert.equal(snap.view.sessionId, null, 'a later ask never resets a sent Session into a draft')
  assert.equal(snap.view.firstSent, false)
  assert.equal(snap.view.quote, '第二段摘录')
  assert.equal(snap.view.sourceSessionId, 'source-B')
  assert.equal(state.releases.at(-1), 'side-1', 'the previously displayed side Session is released')
  assert.equal(state.prompts.length, 1)
  assert.equal(state.creates.length, 1)
  controller.setDraft('第二问')
  await controller.sendDraft()
  snap = controller.getSnapshot()
  assert.equal(snap.view.sessionId, 'side-2')
  controller.startFresh()
  snap = controller.getSnapshot()
  assert.equal(snap.view.sessionId, null, 'New ask creates a fresh future Session, not reuse')
  assert.equal(snap.view.quote, '')
  assert.equal(snap.view.sourceSessionId, 'source-B')
  assert.equal(state.releases.at(-1), 'side-2', 'replaced side session reference is released')
  assert.equal(state.creates.length, 2)
})

test('a failed reopen keeps the sent Session identity and error instead of turning it into a new draft', async () => {
  // Cover the error path with a minimal context whose Session open rejects.
  const ctx = {
    locale: { bind: () => (key, params = {}) => `${key}: ${params.message ?? ''}` },
    sessions: {
      list: { getSnapshot: () => ({ byId: { saved: { id: 'saved', title: 'saved', cwd: 'D:\\work', retainedBy: {} } } }) },
      retain: () => { throw new Error('controller unavailable') },
      binding: () => undefined,
      create: async () => 'wrong',
    },
    remote: { session: {} },
  }
  const stored = JSON.stringify({ version: 1, current: { sessionId: 'saved', sourceSessionId: 'source-A', sourceTitle: '原始' } })
  const savedPlugin = loadClient({ window: { localStorage: createMemoryStorage({ 'dsh.sideask.preferences.v1': stored }), setTimeout, clearTimeout } })
  const restored = savedPlugin.__internals.createController(ctx)
  restored.toggle()
  const snap = restored.getSnapshot()
  assert.equal(snap.open, true)
  assert.equal(snap.view.sessionId, 'saved')
  assert.equal(snap.view.firstSent, true)
  assert.notEqual(snap.view.error, null)
  restored.close()
  restored.toggle()
  assert.equal(restored.getSnapshot().view.sessionId, 'saved')
  assert.equal(restored.getReference(), null)
})

test('unfinished history pagination with no next cursor fails rather than silently sending partial history', async () => {
  const pkg = loadClient({ window: { localStorage: createMemoryStorage({}), setTimeout, clearTimeout } })
  let creates = 0
  let prompts = 0
  const ctx = {
    locale: { bind: () => (key, params = {}) => `${key}: ${params.message ?? ''}` },
    sessions: {
      list: { getSnapshot: () => ({ byId: { src: { id: 'src', title: 'source', cwd: 'D:\\work' } } }) },
      retain: () => { throw new Error('must not retain') },
      binding: () => undefined,
      create: async () => { creates++; return 'wrong' },
    },
    remote: { session: { events: async () => ({ ok: true, value: { records: [], hasMore: true, cursor: 9 } }) } },
  }
  const c = pkg.__internals.createController(ctx)
  c.openWithQuote('src', 'quote')
  c.setHistory(true)
  c.setDraft('question')
  await c.sendDraft()
  assert.match(c.getSnapshot().view.error, /history\.paginationEnded/u)
  assert.equal(c.getSnapshot().view.draft, 'question')
  assert.equal(creates, 0)
  assert.equal(prompts, 0)
})

test('dispose aborts an in-flight history read without creating a Session or sending', async () => {
  const gate = deferred()
  let signal
  // Override only the read endpoint for this test and observe its abort signal.
  const plugin = loadClient({ window: { localStorage: createMemoryStorage({}), setTimeout, clearTimeout } })
  let creates = 0
  const ctx = {
    locale: { bind: () => (key) => key },
    sessions: {
      list: { getSnapshot: () => ({ byId: { src: { id: 'src', title: 'source', cwd: 'D:\\work' } } }) },
      retain: () => { throw new Error('must not retain') },
      binding: () => undefined,
      create: async () => { creates += 1; return 'wrong' },
    },
    remote: { session: { events: (request, value) => { signal = value; return gate.promise } } },
  }
  const target = plugin.__internals.createController(ctx)
  target.openWithQuote('src', 'quote')
  target.setHistory(true)
  target.setDraft('pending question')
  const sending = target.sendDraft()
  await flush()
  assert.equal(signal.aborted, false)
  target.dispose()
  assert.equal(signal.aborted, true)
  gate.resolve({ ok: false, error: { message: 'aborted' } })
  await sending
  assert.equal(creates, 0)
})

test('draft displays the live default model and named reasoning effort without injecting it into the prompt', async () => {
  const { controller, state } = harness()
  controller.openWithQuote('source-A', '摘录原文')
  assert.equal(controller.getModelFor(controller.getSnapshot().view), null, 'not invented before the catalog arrives')
  await controller.reloadModels()
  let snap = controller.getSnapshot()
  assert.equal(snap.modelStatus, 'ready')
  assert.equal(state.modelCalls, 1)
  assert.equal(state.creates.length, 0)
  assert.equal(state.prompts.length, 0)
  const info = controller.getModelFor(snap.view)
  assert.equal(info.modelId, 'flash-1')
  assert.equal(info.modelName, 'Test Flash')
  assert.equal(info.providerName, 'Test Provider')
  assert.equal(info.effortId, 'high')
  assert.equal(info.effortName, 'High')
  assert.equal('Test Flash' in snap.view || 'High' in snap.view, false, 'model fields stay metadata, not extra text')
  controller.setDraft('只发问题和摘录')
  await controller.sendDraft()
  snap = controller.getSnapshot()
  assert.equal(snap.view.firstSent, true)
  assert.equal(state.modelCalls, 2, 'the catalog is re-read at send time to reflect a changed default')
  assert.equal(state.prompts[0].content[0].text, '> 摘录原文\n\n只发问题和摘录')
  assert.equal(snap.view.model.modelName, 'Test Flash')
  assert.equal(snap.view.model.effortName, 'High')
  assert.equal('selectModel' in state, false, 'display never changes the model')
  assert.deepEqual(plain(controller.getModelFor(snap.view)), plain(snap.view.model), 'accepted first-send display is the frozen recorded target')
})

test('accepted first send registers only the owned Session, saves model metadata, and reflects live list updates', async () => {
  const { controller, state, storage } = harness()
  controller.start()
  controller.openWithQuote('source-A', '摘录原文-不得写入历史登记的唯一标记')
  controller.setDraft('首问')
  await controller.sendDraft()
  let snap = controller.getSnapshot()
  const saved = JSON.parse(storage.getItem('dsh.sideask.history.v1'))
  assert.equal(saved.version, 1)
  assert.equal(saved.items.length, 1)
  assert.equal(saved.items[0].sessionId, 'side-1')
  assert.equal(saved.items[0].title, '摘问 · 首问')
  assert.equal(saved.items[0].model.modelName, 'Test Flash')
  assert.equal(saved.items[0].model.effortName, 'High')
  assert.equal(JSON.stringify(saved).includes('不得写入历史登记的唯一标记'), false, 'registry never stores excerpts or source history')
  assert.deepEqual(Object.keys(saved.items[0]).sort(), ['model', 'sessionId', 'title'], 'only ownership, its title, and model metadata are recorded')
  assert.deepEqual(plain(snap.historyRows.map(row => row.sessionId)), ['side-1'])
  assert.equal(snap.historyRows[0].shortTitle, '首问')
  state.rows['side-1'].updatedAt = 40
  state.rows['side-1'].title = '摘问 · 自动重命名'
  state.rows['user-x'] = { ...state.rows['source-B'], id: 'user-x', title: '摘问 · 普通用户会话', updatedAt: 500 }
  state.emitList()
  snap = controller.getSnapshot()
  assert.deepEqual(plain(snap.historyRows.map(row => row.sessionId)), ['side-1'])
  assert.equal(snap.historyRows[0].shortTitle, '自动重命名')
  delete state.rows['side-1']
  state.emitList()
  assert.equal(controller.getSnapshot().historyRows.length, 0, 'removed Host Sessions disappear without deleting registry ownership')
  assert.equal(JSON.parse(storage.getItem('dsh.sideask.history.v1')).items.length, 1)
  controller.dispose()
})

test('failed creates and rejected prompts never appear as owned history; retry records once accepted', async () => {
  const { controller, state, storage, setFailPrompt } = harness({ failPrompt: true })
  controller.start()
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('失败重试')
  await controller.sendDraft()
  assert.equal(state.prompts.length, 1)
  assert.equal(controller.getSnapshot().historyRows.length, 0)
  assert.equal(storage.getItem('dsh.sideask.history.v1'), null)
  assert.equal(controller.getSnapshot().view.model.modelName, 'Test Flash')
  assert.equal(controller.getSnapshot().view.sessionId, 'side-1')
  setFailPrompt(false)
  await controller.sendDraft()
  assert.equal(state.creates.length, 1, 'retry reuses the same blank Session')
  assert.equal(state.prompts.length, 2)
  assert.equal(state.prompts[1].sessionId, 'side-1')
  assert.equal(state.prompts[1].content[0].text, state.prompts[0].content[0].text)
  assert.equal(state.renames.length, 2)
  const saved = JSON.parse(storage.getItem('dsh.sideask.history.v1'))
  assert.equal(saved.items.length, 1)
  assert.equal(saved.items[0].sessionId, 'side-1')
  assert.deepEqual(plain(controller.getSnapshot().historyRows.map(row => row.sessionId)), ['side-1'])
  // Another failed attempt against the already-owned Session never removes it or overwrites its model metadata.
  controller.startFresh()
  setFailPrompt(true)
  controller.setDraft('不相关的失败首问')
  await controller.sendDraft()
  assert.equal(JSON.parse(storage.getItem('dsh.sideask.history.v1')).items.length, 1)
  assert.deepEqual(plain(controller.getSnapshot().historyRows.map(row => row.sessionId)), ['side-1'])
})

test('model catalog failure is non-blocking for drafting and retryable; unresolved targets are shown honestly', async () => {
  const { controller, state, setFailCatalog } = harness({ failCatalog: true })
  controller.openWithQuote('source-A', '摘录')
  await controller.reloadModels()
  assert.equal(controller.getSnapshot().modelStatus, 'error')
  assert.equal(controller.getModelFor(controller.getSnapshot().view), null)
  assert.equal(controller.getSnapshot().view.error, null)
  controller.setDraft('问题仍可输入')
  assert.equal(state.prompts.length, 0)
  setFailCatalog(false)
  let retries = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  state.overrideCatalog = async () => { retries += 1; await gate; return { ok: true, value: state.catalog } }
  controller.retryModels()
  controller.retryModels()
  await flush()
  assert.equal(controller.getSnapshot().modelStatus, 'loading')
  assert.equal(retries, 1, 'a retry in progress is not duplicated')
  assert.equal(state.prompts.length, 0)
  release()
  await flush(); await flush()
  assert.equal(controller.getSnapshot().modelStatus, 'ready')
  assert.equal(controller.getModelFor(controller.getSnapshot().view).modelName, 'Test Flash')
  assert.equal(state.prompts.length, 0, 'fetching display metadata never sends')
  const healthy = harness()
  healthy.controller.openWithQuote('source-A', '摘录')
  await healthy.controller.reloadModels()
  healthy.state.catalog = modelCatalog({ default: { provider: 'r', model: 'not-listed' } })
  await healthy.controller.reloadModels()
  const unknown = healthy.controller.getModelFor(healthy.controller.getSnapshot().view)
  assert.equal(unknown.modelName, 'not-listed')
  assert.equal(unknown.reasoningAvailable, null)
  assert.equal(healthy.controller.getSnapshot().view.draft, '')
  assert.equal(healthy.state.prompts.length, 0)
})

test('a send waits for the refreshed model default before recording what the first turn targets', async () => {
  const { controller, state, storage } = harness()
  controller.openWithQuote('source-A', '摘录')
  await controller.reloadModels()
  state.catalog = modelCatalog({ default: { provider: 'test-provider', model: 'plain-1' } })
  const gate = deferred()
  state.overrideCatalog = async () => { await gate.promise; return { ok: true, value: state.catalog } }
  controller.setDraft('最新选择')
  const sending = controller.sendDraft()
  await flush()
  assert.equal(controller.getSnapshot().view.submitting, true)
  assert.equal(state.creates.length, 0, 'does not create while the default is being confirmed')
  gate.resolve()
  await sending
  assert.equal(state.creates.length, 1)
  assert.equal(state.prompts.length, 1)
  assert.equal(controller.getSnapshot().view.model.modelId, 'plain-1')
  assert.equal(controller.getSnapshot().view.model.effortId, null)
  assert.equal(controller.getSnapshot().view.firstSent, true)
  const saved = JSON.parse(storage.getItem('dsh.sideask.history.v1'))
  assert.equal(saved.items[0].model.modelId, 'plain-1')
  assert.equal(saved.items[0].model.effortId, null)
  assert.equal(controller.getSnapshot().view.model.modelName, 'Plain Model')
})

test('a rejected send cannot mark a draft accepted or register history; the actual resolved target is kept for retry', async () => {
  const { controller, state, storage, setFailPrompt, setFailCatalog } = harness({ failCatalog: true })
  controller.start()
  controller.openWithQuote('source-A', '摘录')
  await controller.reloadModels()
  assert.equal(controller.getSnapshot().modelStatus, 'error')
  assert.equal(controller.getSnapshot().view.model, undefined)
  controller.setDraft('只输入问题')
  setFailCatalog(false)
  setFailPrompt(true)
  await controller.sendDraft()
  assert.equal(state.prompts.length, 1)
  assert.equal(controller.getSnapshot().view.firstSent, false)
  assert.equal(controller.getSnapshot().view.error.includes('发送失败'), true)
  assert.equal(controller.getSnapshot().historyRows.length, 0)
  assert.equal(storage.getItem('dsh.sideask.history.v1'), null)
  assert.notEqual(controller.getSnapshot().view.model, null, 'the actual target resolved at send time is retained for the retry')
  assert.equal(controller.getModelFor({ ...controller.getSnapshot().view, firstSent: false }), controller.getSnapshot().view.model)
})

test('draft shows a provider default effort when no explicit level is set, and no reasoning level for a non-reasoning model', async () => {
  const { controller, state } = harness()
  controller.openWithQuote('source-A', '摘录')
  state.catalog = modelCatalog({ default: { provider: 'test-provider', model: 'flash-1' } })
  await controller.reloadModels()
  let info = controller.getModelFor(controller.getSnapshot().view)
  assert.equal(info.effortId, 'low')
  assert.equal(info.effortName, 'Low', 'model default is applied when the selection omits reasoningEffort')
  state.catalog = modelCatalog({ default: { provider: 'test-provider', model: 'plain-1' } })
  await controller.reloadModels()
  info = controller.getModelFor(controller.getSnapshot().view)
  assert.equal(info.modelName, 'Plain Model')
  assert.equal(info.reasoningAvailable, false)
  assert.equal(info.effortId, null)
  assert.equal(JSON.stringify(info).includes('Low'), false)
})

test('first send joins the dedicated Workspace by id, waits briefly for registration, and never creates Ungrouped fallback', async () => {
  const { controller, state, storage } = harness({ workspace: null })
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('应该进入摘问分组')
  const sending = controller.sendDraft()
  await flush()
  assert.equal(state.creates.length, 0, 'still waiting for the group projection')
  assert.equal(controller.getSnapshot().view.submitting, true)
  state.workspace = { workspaceId: 'ws-sideask', path: 'C:\\Users\\test\\.dsh\\dsh-sideask-workspace', title: '摘问' }
  state.emitWorkspace()
  await sending
  assert.deepEqual(plain(state.creates), [{ workspaceId: 'ws-sideask' }])
  assert.equal('cwd' in state.creates[0], false, 'the Host derives cwd from the actual Workspace')
  assert.equal(state.rows['side-1'].workspaceId, 'ws-sideask')
  assert.equal(state.workspaceListeners.size, 0, 'wait subscription is released')
  assert.equal(controller.getSnapshot().view.model.modelName, 'Test Flash', 'model metadata display was not broken by grouping')
  assert.equal(state.prompts.length, 1)
  assert.deepEqual(plain(controller.getSnapshot().historyRows.map(row => row.sessionId)), ['side-1'])
  assert.equal(JSON.parse(storage.getItem('dsh.sideask.preferences.v1')).historyOpen, true)
  controller.dispose()
})

test('an unresolved Workspace rejects the first send without creating an ungrouped Session, then a retry uses the resolved group', async () => {
  const pending = new Map()
  let nextTimer = 0
  const timers = {
    setTimeout(fn) { const id = ++nextTimer; pending.set(id, fn); return id },
    clearTimeout(id) { pending.delete(id) },
  }
  const { controller, state } = harness({ workspace: null, timers })
  controller.openWithQuote('source-A', '摘录')
  controller.setDraft('不要落入未分组')
  await controller.reloadModels()
  const sending = controller.sendDraft()
  await flush()
  assert.equal(state.creates.length, 0)
  assert.equal(pending.size, 1, 'one bounded Workspace registration wait is in flight')
  const [timer, fire] = pending.entries().next().value
  pending.delete(timer)
  fire()
  await sending
  assert.equal(state.creates.length, 0, 'no ungrouped fallback when the Workspace cannot be located')
  assert.equal(state.prompts.length, 0)
  assert.equal(controller.getSnapshot().view.firstSent, false)
  assert.equal(controller.getSnapshot().view.draft, '不要落入未分组')
  assert.match(controller.getSnapshot().view.error, /无法定位「摘问」分组/u)
  assert.equal(state.workspaceListeners.size, 0, 'the timed-out wait unsubscribed')
  state.workspace = { workspaceId: 'ws-sideask', path: 'D:\\renamed-root\\dsh-sideask-workspace', title: '用户重命名了它' }
  await controller.sendDraft()
  assert.equal(state.creates[0].workspaceId, 'ws-sideask')
  assert.equal(state.creates.length, 1)
  assert.equal(state.prompts.length, 1)
  assert.equal(controller.getSnapshot().view.firstSent, true)
  assert.equal(state.creates[0].cwd, undefined)
  assert.equal(pending.size, 0, 'no wait remains after retry')
})

test('in-window history navigation switches side chats, keeps ownership limited, guards dirty drafts, and preserves last view preferences', async () => {
  const { controller, state, storage } = harness()
  controller.openWithQuote('source-A', '旧摘录')
  controller.setDraft('第一条')
  await controller.sendDraft()
  await controller.reloadModels()
  state.catalog = modelCatalog({ default: { provider: 'test-provider', model: 'plain-1' } })
  assert.equal(controller.getSnapshot().view.model.modelId, 'flash-1', 'accepted metadata remains the first-send snapshot')
  controller.startFresh()
  controller.setDraft('第二条')
  await controller.sendDraft()
  assert.equal(controller.getSnapshot().view.sessionId, 'side-2')
  assert.equal(controller.getSnapshot().historyRows.length, 2)
  // History entries are in the overlay and select existing Sessions only.
  controller.openRecord('side-1')
  let snap = controller.getSnapshot()
  assert.equal(snap.open, true)
  assert.equal(snap.view.sessionId, 'side-1')
  assert.equal(snap.view.model.modelId, 'flash-1')
  assert.equal(snap.view.model.modelName, 'Test Flash', 'reopened record restores its own recorded model, not the newer one')
  assert.equal(controller.getReference().sessionId, 'side-1')
  assert.equal(state.creates.length, 2, 'opening history creates no Session')
  assert.equal(state.prompts.length, 2, 'opening history sends nothing')
  assert.equal(state.sourceHistory.length, 0)
  assert.equal(JSON.parse(storage.getItem('dsh.sideask.preferences.v1')).current.sessionId, 'side-1')
  // A fresh controller restores that last viewed Session without opening it.
  const restored = harness({ storage })
  assert.equal(restored.controller.getSnapshot().open, false)
  assert.equal(restored.controller.getSnapshot().view.sessionId, 'side-1')
  assert.equal(restored.controller.getSnapshot().view.firstSent, true)
  assert.equal(restored.state.calls.length, 0)
  restored.controller.dispose()
  // A missing or untracked id is rejected without changing the active side chat.
  controller.openRecord('user-x')
  assert.equal(controller.getSnapshot().view.sessionId, 'side-1')
  assert.match(controller.getSnapshot().notice.text, /无法显示|重新打开|另起一问/u)
  // Unsent drafts belong to the draft; history does not overwrite them.
  controller.startFresh()
  controller.setDraft('尚未发送，不能切走')
  controller.openRecord('side-2')
  snap = controller.getSnapshot()
  assert.equal(snap.view.draft, '尚未发送，不能切走')
  assert.equal(snap.view.sessionId, null)
  assert.match(snap.notice.text, /尚未发送的草稿/u)
  assert.equal(snap.pendingAsk, null)
  controller.setDraft('')
  assert.equal(controller.getSnapshot().notice !== null, true)
  controller.toggleHistory()
  assert.equal(controller.getSnapshot().historyOpen, false)
  assert.equal(JSON.parse(storage.getItem('dsh.sideask.preferences.v1')).historyOpen, false)
  controller.toggleHistory()
  assert.equal(controller.getSnapshot().historyOpen, true)
  assert.equal(controller.getSnapshot().view.draft, '')
  controller.dispose()
  assert.equal(JSON.parse(storage.getItem('dsh.sideask.preferences.v1')).historyOpen, true)
})
