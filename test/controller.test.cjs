const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient, createMemoryStorage } = require('./load-client.cjs')
const plugin = loadClient()

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** A small public-API fixture. No Harness Client package is imported or emulated. */
function harness({ stored = {}, failSource = false, failCreate = false, failPrompt = false, running = false, sourcePages = {} } = {}) {
  const plugin = loadClient({ window: { localStorage: createMemoryStorage(stored), setTimeout, clearTimeout } })
  const state = {
    calls: [], creates: [], prompts: [], cancels: [], renames: [], releases: [], sourceHistory: [],
    next: 0, refs: [], rows: null, running, answer: deferred(), promptGate: null,
  }
  const row = (sessionId, title, cwd = 'D:\\work') => ({ id: sessionId, title, displayTitle: title, cwd, running: false, removed: false, retainedBy: {}, blank: false })
  state.rows = {
    'source-A': row('source-A', '原对话 A'),
    'source-B': row('source-B', '原对话 B'),
    'saved-side': row('saved-side', '保存的旧侧问'),
  }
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
          rename: async (title) => { state.renames.push([sessionId, title]); return { ok: true, value: { title } } },
          prompt: async (content, mode) => {
            state.prompts.push({ sessionId, content, mode })
            if (state.promptGate) await state.promptGate.promise
            if (failPrompt) return { ok: false, error: { rpcError: { message: 'provider refused prompt' } } }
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
        const copy = {
          'action.label': '摘问', 'error.empty': '请先输入问题。', 'error.busy': '正在准备本次摘问，请稍候。',
          'error.send': '发送失败：{message}', 'error.create': '无法创建独立会话：{message}。你的问题仍保留，可重试。',
          'error.history': '没能读取原对话正文：{message}。未发送任何内容，可关闭此开关后重试。',
          'error.open': '无法打开侧问会话：{message}', 'error.cancel': '停止失败：{message}',
          'notice.readSelection': '没能读取所选文字，请重新选择。',
          'confirm.title': '当前摘问还没发送', 'session.titlePrefix': '摘问 · ', 'history.user': '用户', 'history.assistant': '助手',
        }
        return (copy[key] || key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
      },
    },
    sessions: {
      list: { getSnapshot: () => ({ ids: Object.keys(state.rows), byId: state.rows }) },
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
        return id
      },
    },
    remote: {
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
  return { controller, state, ctx }
}

function text(controller) { return controller.getSnapshot().view.draft }
const flush = () => new Promise(resolve => setImmediate(resolve))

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
  assert.deepEqual(JSON.parse(JSON.stringify(state.creates)), [{ cwd: 'D:\\work' }])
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
  assert.match(c.getSnapshot().view.error, /history pagination ended early/u)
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
