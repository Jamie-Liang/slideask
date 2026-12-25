// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { MAX_ERROR_TEXT } = require('./constants.cjs')

// ---------------------------------------------------------------------
// Pure formatting and transcript helpers. No framework or DOM dependency.
// ---------------------------------------------------------------------

/** Format selected text as an ordinary Markdown blockquote. */
function formatQuote(text) {
  return String(text ?? '').replace(/\r\n?/gu, '\n').split('\n').map(line => `> ${line}`).join('\n')
}

/** Compact a question into a durable Session title without splitting code points. */
function makeTitle(question, prefix = '摘问 · ', max = 32) {
  const normalized = String(question ?? '').replace(/\s+/gu, ' ').trim()
  const points = Array.from(normalized)
  return `${prefix}${points.length > max ? `${points.slice(0, max).join('')}…` : normalized}`
}

/**
 * Assemble the one first user message. With history disabled the entire
 * message is exactly the excerpt (when present) and the typed question.
 */
function buildFirstPrompt({ quote = '', question = '', historyText = null }) {
  const parts = []
  if (String(quote).trim() !== '') parts.push(formatQuote(quote))
  const asked = String(question).trim()
  if (asked !== '') parts.push(asked)
  if (historyText !== null && String(historyText).trim() !== '') parts.push(String(historyText))
  return parts.join('\n\n')
}

function isAppendedSurface(event) {
  // DSH's isAppendSurfaceEvent contract: append-origin surface events are
  // the durable source of the human transcript; replacement copies are
  // model-only and never part of visible dialogue history.
  return event.surfaceOp === 'append'
}

function textBlocks(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

/**
 * Keep only the visible dialogue prose: user-authored user messages and
 * model-authored assistant text blocks. Tool calls/results, reasoning,
 * file/image blocks, context injections, and system messages are excluded.
 */
function extractDialogue(records) {
  const turns = []
  if (!Array.isArray(records)) return turns
  for (const record of records) {
    const event = record?.event ?? record
    if (event === null || typeof event !== 'object' || !isAppendedSurface(event)) continue
    if (event.type === 'user/message') {
      const data = event.data
      if (data === null || typeof data !== 'object') continue
      if (data.source !== undefined && data.source?.kind !== 'user') continue
      const text = textBlocks(data.content)
      if (text.trim() !== '') turns.push({ role: 'user', text })
    } else if (event.type === 'assistant/message') {
      const message = event.data?.message ?? event.data
      if (message === null || typeof message !== 'object') continue
      if (message.role !== undefined && message.role !== 'assistant') continue
      const text = textBlocks(message.content)
      if (text.trim() !== '') turns.push({ role: 'assistant', text })
    }
  }
  return turns
}

/** Label an extracted dialogue snapshot as background attached once to the first prompt. */
function formatDialogueContext(turns, labels = {}) {
  if (!Array.isArray(turns) || turns.length === 0) return null
  const userLabel = labels.user ?? '用户'
  const assistantLabel = labels.assistant ?? '助手'
  const lines = [
    labels.intro ?? '以下是原对话截至本次提问时的正文记录（仅用户与助手的文字内容，不含工具调用、思考过程或系统提示）。',
    '',
  ]
  for (const turn of turns) {
    lines.push(`【${turn.role === 'user' ? userLabel : assistantLabel}】`)
    lines.push(turn.text)
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

function errorText(error, fallback = '未知错误') {
  if (error === undefined || error === null) return ''
  let text
  if (typeof error === 'string') text = error
  else if (error.rpcError && typeof error.rpcError.message === 'string') text = error.rpcError.message
  else if (error.error && typeof error.error.message === 'string') text = error.error.message
  else if (typeof error.message === 'string') text = error.message
  else {
    try { text = JSON.stringify(error) } catch (_) { text = String(error) }
  }
  text = String(text || fallback).replace(/\s+/gu, ' ').trim()
  return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}…` : text
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

module.exports = { formatQuote, makeTitle, buildFirstPrompt, extractDialogue, formatDialogueContext, errorText, clamp }
