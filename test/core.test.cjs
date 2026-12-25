const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient } = require('./load-client.cjs')

const plugin = loadClient()
const api = plugin.__internals

test('module registers the expected bundle id and exported plugin face', () => {
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'sessions', 'shortcuts', 'remote', 'remote.session', 'remote.models', 'workspaces'])
  assert.equal(typeof plugin.apply, 'function')
})

test('formatQuote marks every selected line, including blank lines, and normalizes newlines', () => {
  assert.equal(api.formatQuote('第一行\r\n\r\n第三行'), '> 第一行\n> \n> 第三行')
  assert.equal(api.formatQuote('single'), '> single')
})

test('buildFirstPrompt with history off is exactly the blockquote and typed question', () => {
  const question = '  这里的成本为什么是常数？  '
  const prompt = api.buildFirstPrompt({ quote: '空间复杂度为 O(1)。\n这是第二行。', question })
  assert.equal(prompt, '> 空间复杂度为 O(1)。\n> 这是第二行。\n\n这里的成本为什么是常数？')
  assert.equal(prompt.includes('原对话'), false)
})

test('buildFirstPrompt omits an absent excerpt and trailing history is attached only when supplied', () => {
  assert.equal(api.buildFirstPrompt({ quote: '', question: '一个普通问题' }), '一个普通问题')
  const history = '以下是原对话截至本次提问时的正文记录。\n\n【用户】\n上文'
  const prompt = api.buildFirstPrompt({ quote: '摘录', question: '问题', historyText: history })
  assert.equal(prompt, '> 摘录\n\n问题\n\n' + history)
})

test('makeTitle collapses whitespace, handles surrogate pairs, and truncates by code point', () => {
  assert.equal(api.makeTitle('  为什么\n\t这样？  ', '摘问 · '), '摘问 · 为什么 这样？')
  const long = '😀'.repeat(40)
  const title = api.makeTitle(long, 'SideAsk · ', 32)
  assert.equal(Array.from(title).length, Array.from('SideAsk · ').length + 33)
  assert.equal(title.endsWith('…'), true)
  assert.equal(title.includes('\uFFFD'), false)
})

function event(seq, type, data, extra = {}) {
  return { type: 'event', event: { seq, type, data, surfaceOp: 'append', ...extra } }
}

/** VM-created arrays have another realm's prototype; compare their serialized values. */
function plain(value) { return JSON.parse(JSON.stringify(value)) }

test('extractDialogue keeps user-authored prose and assistant text blocks only', () => {
  const records = [
    event(0, 'user/message', { id: 'u1', role: 'user', source: { kind: 'user', rpcId: 'r1' }, content: [{ type: 'text', text: '原问题' }] }),
    event(1, 'assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: '隐藏思考' }, { type: 'tool-call', callId: 'c', name: 'read', argsRaw: '{}' }] } }),
    event(2, 'tool/result', { callId: 'c', content: [{ type: 'text', text: '工具机密输出' }] }),
    event(3, 'assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第一段正文' }, { type: 'image', attachment: {} }, { type: 'text', text: '第二段正文' }] } }),
    event(4, 'user/message', { role: 'user', source: { kind: 'goal', goalId: 'g' }, content: [{ type: 'text', text: '系统注入提醒' }] }),
    event(5, 'user/message', { role: 'user', source: { kind: 'user', rpcId: 'r2' }, content: [{ type: 'text', text: '被替换的表面消息' }] }, { surfaceOp: { op: 'replace', target: 0 } }),
    event(6, 'system/message', { content: [{ type: 'text', text: '系统提示' }] }),
    { type: 'event', event: { seq: 7, type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '追加正文' }] } } } },
    { type: 'event', event: { seq: 8, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '缺少 surfaceOp 的投影副本' }] } } } },
  ]
  assert.deepEqual(plain(api.extractDialogue(records)), [
    { role: 'user', text: '原问题' },
    { role: 'assistant', text: '第一段正文\n第二段正文' },
    { role: 'assistant', text: '追加正文' },
  ])
})

test('extractDialogue ignores empty prose, tolerates malformed pages, and formats labelled context', () => {
  assert.deepEqual(plain(api.extractDialogue(null)), [])
  assert.deepEqual(plain(api.extractDialogue([null, {}, event(0, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'only thought' }] } })])), [])
  assert.equal(api.formatDialogueContext([]), null)
  const text = api.formatDialogueContext([
    { role: 'user', text: '问题\n第二行' },
    { role: 'assistant', text: '回答' },
  ], { user: 'User', assistant: 'Assistant' })
  assert.match(text, /^以下是原对话截至本次提问时的正文记录/)
  assert.match(text, /【User】\n问题\n第二行\n\n【Assistant】\n回答$/u)
})

test('errorText extracts useful bounded messages from varied failures', () => {
  assert.equal(api.errorText({ rpcError: { message: 'rpc broke' } }), 'rpc broke')
  assert.equal(api.errorText({ error: { message: 'wrapped' } }), 'wrapped')
  assert.equal(api.errorText('direct'), 'direct')
  assert.equal(api.errorText({ message: 'x'.repeat(500) }).length, 321)
  assert.equal(api.errorText({ message: 'a\n b' }), 'a b')
})

test('describeModel resolves provider, display name, explicit and default effort; never invents reasoning', () => {
  const catalog = {
    default: { provider: 'p', model: 'm', reasoningEffort: 'deep' },
    groups: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model M', reasoning: {
      defaultEffort: 'base', efforts: [{ id: 'base', name: 'Base name' }, { id: 'deep', name: 'Deep name' }],
    } }, { id: 'plain' }, { id: 'custom', name: 'Custom', reasoning: { efforts: [{ id: 'x', name: 'Custom X' }] } }] }],
  }
  const explicit = api.describeModel(catalog)
  assert.equal(explicit.modelName, 'Model M')
  assert.equal(explicit.providerName, 'Provider')
  assert.equal(explicit.effortId, 'deep')
  assert.equal(explicit.effortName, 'Deep name')
  assert.equal(explicit.reasoningAvailable, true)
  assert.equal(api.storedModel(explicit).effortName, 'Deep name')
  const inherits = api.describeModel({ ...catalog, default: { provider: 'p', model: 'm' } })
  assert.equal(inherits.effortId, 'base')
  assert.equal(inherits.effortName, 'Base name', 'absent selection uses the model/provider default effort')
  const unspecified = api.describeModel({ ...catalog, default: { provider: 'p', model: 'custom' } })
  assert.equal(unspecified.effortId, null)
  assert.equal(api.formatModelEffort(unspecified, key => api.zh[key] ?? key), '提供方默认')
  assert.equal(api.formatModelEffort(unspecified, key => api.en[key] ?? key), 'Provider default')
  const plain = api.describeModel({ ...catalog, default: { provider: 'p', model: 'plain' } })
  assert.equal(plain.reasoningAvailable, false)
  assert.equal(api.formatModelEffort(plain, key => api.zh[key] ?? key), '不适用', 'a model without reasoning must not be shown with a made-up effort')
  const unknown = api.describeModel({ ...catalog, default: { provider: 'p', model: 'gone' } })
  assert.equal(unknown.modelName, 'gone', 'fall back to the id when the catalog cannot name the default')
  assert.equal(unknown.reasoningAvailable, null)
  assert.equal(api.formatModelEffort(unknown, key => api.en[key] ?? key), 'Unknown')
  assert.equal(api.describeModel({ ...catalog, default: { provider: 'p' } }), null)
  assert.equal(api.describeModel(null), null)
  const weird = api.describeModel({ ...catalog, default: { provider: 'p', model: 'm', reasoningEffort: 'unlisted' } })
  assert.equal(weird.effortId, 'unlisted')
  assert.equal(api.formatModelEffort(weird, key => api.en[key] ?? key), 'unlisted', 'provider ids stay opaque if no name is published')
})

test('history is exclusively owned, live, nonblank, newest-first, and strips only our title markers', () => {
  const rows = { ids: ['a', 'b', 'c', 'd', 'e', 'src'], byId: {
    a: { id: 'a', title: '摘问 · 较旧', updatedAt: 10, blank: false, origin: 'side', parentSessionId: 'src' },
    b: { id: 'b', title: 'SideAsk · Newest', updatedAt: 50, blank: false },
    c: { id: 'c', title: '摘问 · 空白', updatedAt: 90, blank: true },
    d: { id: 'd', title: '摘问 · 已撤销', updatedAt: 95, removed: true },
    e: { id: 'e', title: '摘问 · 子代理', updatedAt: 70, parentId: 'src', origin: 'side' },
    src: { id: 'src', title: '摘问 · 用户原话', updatedAt: 100 },
  } }
  const registry = [
    { sessionId: 'a', model: { modelName: 'Model A', effortId: 'high', effortName: 'High', reasoningAvailable: true } },
    { sessionId: 'b', title: 'SideAsk · Newest' },
    { sessionId: 'c' }, { sessionId: 'd' }, { sessionId: 'e' }, { sessionId: 'deleted', model: { modelName: 'Gone' } },
    null, {}, { sessionId: '' },
  ]
  const result = api.sideAskHistory(rows, registry)
  assert.deepEqual(plain(result.map(x => x.sessionId)), ['b', 'a'], 'only live nonblank owned rows, ordered by Host activity')
  assert.equal(result[0].shortTitle, 'Newest')
  assert.equal(result[1].shortTitle, '较旧')
  assert.equal(result[1].model.modelName, 'Model A')
  assert.equal(api.sideAskHistory(rows, []).length, 0, 'title-looking user Sessions are never auto-claimed')
  assert.equal(plain(api.sideAskHistory(rows, registry)).some(x => x.sessionId === 'src'), false)
  assert.equal(api.sideAskHistory(null, registry).length, 0)
})

test('zh/en dictionaries have identical keys and interpolation placeholders', () => {
  const zh = Object.keys(api.zh).sort()
  const en = Object.keys(api.en).sort()
  assert.deepEqual(zh, en)
  for (const key of zh) {
    assert.equal(typeof api.zh[key], 'string')
    assert.equal(typeof api.en[key], 'string')
    assert.ok(api.zh[key].trim().length > 0 && api.en[key].trim().length > 0)
    assert.deepEqual([...api.zh[key].matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(), [...api.en[key].matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(), key)
  }
  for (const [lang, dict] of [['zh', api.zh], ['en', api.en]]) for (const key of ['brand.name', 'action.label', 'historyPanel.title', 'historyPanel.emptyTitle', 'model.currentModel', 'model.currentEffort', 'model.retry']) assert.deepEqual(plain(plugin.__internals[lang]), plain(dict), `${lang} is the dictionary actually registered`)
})

test('findSideAskWorkspace recognizes only the dedicated directory leaf, regardless of a renamed title', () => {
  const items = [
    { workspaceId: 'work', path: 'D:\\work', title: '摘问' },
    { workspaceId: 'similar', path: 'D:\\somewhere\\dsh-sideask-workspace-old', title: 'SideAsk' },
    { workspaceId: 'sideask', path: 'C:\\Users\\someone\\.dsh\\dsh-sideask-workspace\\', title: 'Renamed by user' },
  ]
  assert.equal(api.findSideAskWorkspace({ items }).workspaceId, 'sideask')
  assert.equal(api.findSideAskWorkspace({ items: items.slice(0, 2) }), null)
  assert.equal(api.findSideAskWorkspace({ items: [{ title: '摘问' }] }), null)
  assert.equal(api.findSideAskWorkspace(null), null)
})
