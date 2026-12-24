const test = require('node:test')
const assert = require('node:assert/strict')
const { loadClient } = require('./load-client.cjs')

const plugin = loadClient()
const api = plugin.__internals

test('module registers the expected bundle id and exported plugin face', () => {
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'sessions', 'shortcuts', 'remote', 'remote.session'])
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
