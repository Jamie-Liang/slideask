/*
 * 摘问 · SideAsk — browser half.
 *
 * Design boundaries:
 * - The original conversation is only read through the text selection handed to
 *   the selection action (and, when the user opts in, passive history pages).
 *   This plugin never writes to the original composer, Session log, or Prompt.
 * - Every ask creates a fresh ordinary Session and sends through its public
 *   SessionFace. Follow-ups go to that new Session only.
 * - Before the first send, a small excerpt and question composer gathers the
 *   user's input. After acceptance, the native Conversation view and its
 *   native composer are mounted inside the floating window. All follow-ups,
 *   queues, attachments, and Stop are ordinary DSH Session behavior.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sideask',
  factory(require) {
    const React = require('react')
    const {
      Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
    } = React
    const h = React.createElement

    const NS = 'sideask'
    const SHORTCUT_ID = 'sideask.toggle'
    const STORAGE_KEY = 'dsh.sideask.preferences.v1'
    const PAGE_MESSAGES = 500
    const MAX_ERROR_TEXT = 320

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
    function formatDialogueContext(turns, labels = { user: '用户', assistant: '助手' }) {
      if (!Array.isArray(turns) || turns.length === 0) return null
      const lines = [
        '以下是原对话截至本次提问时的正文记录（仅用户与助手的文字内容，不含工具调用、思考过程或系统提示）。',
        '',
      ]
      for (const turn of turns) {
        lines.push(`【${turn.role === 'user' ? labels.user : labels.assistant}】`)
        lines.push(turn.text)
        lines.push('')
      }
      return lines.join('\n').trimEnd()
    }

    function errorText(error) {
      if (error === undefined || error === null) return ''
      let text
      if (typeof error === 'string') text = error
      else if (error.rpcError && typeof error.rpcError.message === 'string') text = error.rpcError.message
      else if (error.error && typeof error.error.message === 'string') text = error.error.message
      else if (typeof error.message === 'string') text = error.message
      else {
        try { text = JSON.stringify(error) } catch (_) { text = String(error) }
      }
      text = String(text || '未知错误').replace(/\s+/gu, ' ').trim()
      return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}…` : text
    }

    function clamp(value, min, max) {
      return Math.min(Math.max(value, min), max)
    }

    // ---------------------------------------------------------------------
    // Copy. Chinese is the key source; English mirrors every key.
    // ---------------------------------------------------------------------
    const zh = {
      'action.label': '摘问',
      'action.aria': '摘问所选文字，在独立窗口提问',
      'shortcut.label': '摘问：收起或唤起侧问窗口',
      'brand.name': '摘问',
      'brand.badge': '独立会话',
      'brand.subtitle': '原对话不受影响',
      'header.source': '来自：{title}',
      'header.newAsk': '另起一问',
      'header.newAskTitle': '开启一个新的独立问题，不改动原对话',
      'header.close': '收起侧问窗口',
      'header.closeTitle': '收起窗口；已开始的回答会在后台继续',
      'guide.title': '从原文摘一段，单独问清楚',
      'guide.body': '在原对话中选中不明白的文案，点击浮出的「摘问」。新问题会保存在独立会话中，原对话的历史、上下文和草稿不受影响。',
      'guide.shortcut': '收起或唤起当前侧问',
      'guide.footnote': '也可以从侧边栏底部的「摘问」打开',
      'draft.quoteLabel': '摘录',
      'draft.quoteCount': '{count} 字',
      'draft.placeholderWithQuote': '关于这段摘录，你想问什么？',
      'draft.placeholderGeneral': '输入你的问题…',
      'draft.send': '发送摘问',
      'draft.sending': '正在准备…',
      'draft.noQuote': '本次未附摘录。如需引用，请回到对话选中文案，再点击「摘问」。',
      'history.toggle': '附带原对话正文',
      'history.onlyFirst': '仅首问附带',
      'history.off': '默认只发送所选摘录和你的问题。',
      'history.on': '首问将附带截至提问时原对话的用户与助手文字，不含工具调用、思考或系统提示。',
      'history.unavailable': '本次没有可附带原对话的来源。',
      'composer.hint': 'Enter 发送 · Shift+Enter 换行',
      'error.close': '关闭提示',
      'error.send': '发送失败：{message}',
      'error.history': '没能读取原对话正文：{message}。未发送任何内容，可关闭此开关后重试。',
      'error.create': '无法创建独立会话：{message}。你的问题仍保留，可重试。',
      'error.open': '无法打开侧问会话：{message}',
      'error.sessionMissing': '暂时无法显示这条侧问会话。可以重新打开，或另起一问。',
      'error.empty': '请先输入问题。',
      'error.busy': '正在准备本次摘问，请稍候。',
      'error.retry': '重新打开会话',
      'notice.readSelection': '没能读取所选文字，请重新选择。',
      'confirm.title': '当前摘问还没发送',
      'confirm.body': '开始新的提问会丢弃这里尚未发送的摘录和问题。已经发送的会话和回答仍会保留。',
      'confirm.discard': '丢弃草稿并继续',
      'confirm.keep': '继续编辑',
      'session.titlePrefix': '摘问 · ',
      'history.user': '用户',
      'history.assistant': '助手',
    }

    const en = {
      'action.label': 'Ask aside',
      'action.aria': 'Ask aside about the selected text in an independent window',
      'shortcut.label': 'SideAsk: hide or summon the side chat window',
      'brand.name': 'SideAsk',
      'brand.badge': 'Independent chat',
      'brand.subtitle': 'Original chat stays untouched',
      'header.source': 'From: {title}',
      'header.newAsk': 'New ask',
      'header.newAskTitle': 'Start a new independent question without touching the original chat',
      'header.close': 'Hide side chat window',
      'header.closeTitle': 'Hide the window; an answer already started keeps running in the background',
      'guide.title': 'Quote a passage. Ask on the side.',
      'guide.body': 'Select any unclear passage in the original chat, then click “Ask aside” in the floating text menu. Each ask opens an independent conversation without changing the original history, context, or draft.',
      'guide.shortcut': 'Hide or summon the current side chat',
      'guide.footnote': 'You can also open it from “SideAsk” at the bottom of the sidebar',
      'draft.quoteLabel': 'Excerpt',
      'draft.quoteCount': '{count} characters',
      'draft.placeholderWithQuote': 'What would you like to ask about this excerpt?',
      'draft.placeholderGeneral': 'Type your question…',
      'draft.send': 'Send ask',
      'draft.sending': 'Preparing…',
      'draft.noQuote': 'No excerpt is attached. To quote a passage, select it in the original chat and click “Ask aside”.',
      'history.toggle': 'Include original conversation text',
      'history.onlyFirst': 'First prompt only',
      'history.off': 'By default only the selected excerpt and your question are sent.',
      'history.on': 'The first prompt includes the original user and assistant text as of sending time, excluding tool calls, reasoning, and system prompts.',
      'history.unavailable': 'No original conversation is available to include for this ask.',
      'composer.hint': 'Enter to send · Shift+Enter for a new line',
      'error.close': 'Dismiss message',
      'error.send': 'Could not send: {message}',
      'error.history': 'Could not read the original conversation text: {message}. Nothing was sent; turn the switch off or try again.',
      'error.create': 'Could not create an independent conversation: {message}. Your question is kept for a retry.',
      'error.open': 'Could not open the side conversation: {message}',
      'error.sessionMissing': 'This side conversation cannot be displayed right now. Reopen it, or start a new ask.',
      'error.empty': 'Type a question first.',
      'error.busy': 'This ask is being prepared. Please wait.',
      'error.retry': 'Reopen conversation',
      'notice.readSelection': 'Could not read the selected text. Please select it again.',
      'confirm.title': 'This ask has not been sent yet',
      'confirm.body': 'Starting a new question discards the unsent excerpt and question here. Conversations and answers already sent are kept.',
      'confirm.discard': 'Discard draft and continue',
      'confirm.keep': 'Keep editing',
      'session.titlePrefix': 'SideAsk · ',
      'history.user': 'User',
      'history.assistant': 'Assistant',
    }

    // ---------------------------------------------------------------------
    // Styles: host tokens only, scoped by the sa- prefix.
    // ---------------------------------------------------------------------
    const STYLES = `
.sa-selectAction{padding:5px 10px;border:0;border-left:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-state-business-primary);font:var(--dsw-font-xs-13);font-weight:500;white-space:nowrap;cursor:pointer}
.sa-selectAction:focus-visible{background:var(--dsw-alias-button-floating-hover)}
@media(hover:hover){.sa-selectAction:hover{background:var(--dsw-alias-button-floating-hover)}}
.sa-footerBtn{box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;height:36px;padding:0 12px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font-family:var(--dsw-font-family);font-size:14px;line-height:22px;text-align:left;cursor:pointer}
.sa-footerBtn[data-wide="false"]{width:40px;padding:0;justify-content:center}
.sa-footerLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-footerKeys{margin-left:auto;flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.sa-footerBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media(hover:hover){.sa-footerBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.sa-window{position:fixed;box-sizing:border-box;display:flex;flex-direction:column;min-height:0;overflow:hidden;pointer-events:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);box-shadow:var(--dsw-elevation-prominent);font-family:var(--dsw-font-family);z-index:60;animation:sa-enter 140ms var(--ds-ease-in-out,ease)}
.sa-head{display:flex;align-items:center;gap:10px;flex:none;min-height:58px;padding:8px 10px 8px 16px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);cursor:grab;user-select:none;touch-action:none}
.sa-head:active{cursor:grabbing}
.sa-headMark{display:grid;place-items:center;flex:none;width:28px;height:28px}
.sa-headTitle{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.sa-titleRow{display:flex;align-items:center;gap:8px;min-width:0}
.sa-brandTitle{font-size:15px;font-weight:600;line-height:22px;letter-spacing:.01em;color:var(--dsw-alias-label-primary);white-space:nowrap}
.sa-badge{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font-size:11px;font-weight:500;line-height:18px;white-space:nowrap}
.sa-subtitle{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-headActions{display:flex;align-items:center;gap:4px;flex:none;margin-left:auto}
.sa-iconBtn{display:grid;place-items:center;width:30px;height:30px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.sa-iconBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media(hover:hover){.sa-iconBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.sa-ghostBtn{height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer}
.sa-ghostBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media(hover:hover){.sa-ghostBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.sa-ghostBtn:disabled{opacity:.4;cursor:not-allowed}
.sa-content{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;overflow:hidden;position:relative;background:var(--dsw-alias-bg-base)}
.sa-guide{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:32px 40px;text-align:center;overflow:auto}
.sa-guideMark{display:grid;place-items:center;width:68px;height:68px;margin-bottom:6px;border-radius:22px;background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l2)}
.sa-guide h2{margin:0;font-size:18px;font-weight:600;line-height:26px;color:var(--dsw-alias-label-primary)}
.sa-guide p{margin:0;max-width:400px;font-size:13px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.sa-guideHint{display:flex;align-items:center;gap:8px;margin-top:14px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.sa-kbd{display:inline-flex;align-items:center;height:22px;padding:0 7px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:20px;font-variant-numeric:tabular-nums;white-space:nowrap}
.sa-guideFoot{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-caption)}
.sa-draftBody{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;padding:16px 16px 4px;overflow:auto}
.sa-quoteCard{flex:none;padding:10px 14px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-left:2px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform)}
.sa-quoteHead{display:flex;align-items:center;gap:6px;margin-bottom:4px;color:var(--dsw-alias-state-business-primary);font-size:12px;font-weight:500;line-height:18px}
.sa-quoteCount{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-weight:400;font-variant-numeric:tabular-nums}
.sa-quoteText{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:23px}
.sa-noQuote{flex:none;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:19px}
.sa-draftFooter{display:flex;flex-direction:column;gap:10px;flex:none;padding:6px 12px 12px}
.sa-toggleRow{display:flex;align-items:center;gap:12px;padding:9px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l1)}
.sa-toggleText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sa-toggleTitle{display:flex;align-items:center;gap:7px;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:19px}
.sa-tag{display:inline-flex;align-items:center;height:17px;padding:0 5px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);font-size:10px;font-weight:400;line-height:17px;white-space:nowrap}
.sa-toggleDesc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.sa-switch{box-sizing:border-box;position:relative;flex:none;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.sa-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary)}
.sa-switch:disabled{opacity:.45;cursor:not-allowed}
.sa-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.sa-switchThumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform 120ms ease}
.sa-switch[aria-checked="false"] .sa-switchThumb{background:var(--dsw-alias-switch-thumb,var(--dsw-alias-bg-base))}
.sa-switch[aria-checked="true"] .sa-switchThumb{transform:translateX(16px)}
.sa-inputCard{position:relative;display:flex;flex-direction:column;gap:6px;box-sizing:border-box;padding:10px 10px 8px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);transition:border-color 120ms ease}
.sa-inputCard:focus-within{border-color:var(--dsw-alias-label-tertiary)}
.sa-textarea{display:block;box-sizing:border-box;width:100%;min-height:54px;max-height:150px;padding:0;border:0;outline:none;resize:none;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;overflow-y:auto}
.sa-textarea::placeholder{color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}
.sa-textarea:disabled{opacity:.6}
.sa-inputFoot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px}
.sa-hint{min-width:0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-sendBtn{display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:none;height:30px;min-width:58px;padding:0 12px;border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-family:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer}
.sa-sendBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
@media(hover:hover){.sa-sendBtn:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}}
.sa-sendBtn:disabled{opacity:.35;cursor:not-allowed}
.sa-spinner{display:block;width:12px;height:12px;box-sizing:border-box;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:sa-spin 700ms linear infinite}
.sa-error{display:flex;align-items:flex-start;gap:8px;flex:none;padding:9px 10px 9px 12px;border-radius:var(--dsw-radius-md);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:19px;overflow-wrap:anywhere}
.sa-errorText{min-width:0;flex:1}
.sa-errorClose{flex:none;display:grid;place-items:center;width:20px;height:20px;margin:-1px -2px 0 auto;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:inherit;cursor:pointer;opacity:.75}
.sa-errorClose:hover{opacity:1}
.sa-notice{display:flex;align-items:center;gap:9px;flex:none;padding:8px 16px;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.sa-confirm{display:flex;align-items:center;gap:10px;flex:none;padding:10px 14px 10px 16px;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.sa-confirmText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sa-confirmTitle{font-size:13px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary)}
.sa-confirmBody{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.sa-confirmActions{display:flex;gap:4px;flex:none}
.sa-dangerBtn{height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-state-error-primary);font-family:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer}
@media(hover:hover){.sa-dangerBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.sa-transcript{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;position:relative;overflow:hidden}
.sa-reconnect{display:flex;flex-direction:column;align-items:center;gap:12px;width:100%;max-width:400px;text-align:center}
.sa-reconnect .sa-error{width:100%;box-sizing:border-box;text-align:left}
.sa-window[data-mobile="true"] .sa-head{min-height:54px}
.sa-window[data-mobile="true"] .sa-guide{padding:24px 22px}
.sa-window[data-mobile="true"] .sa-confirm{flex-wrap:wrap}
.sa-window[data-mobile="true"] .sa-confirmActions{margin-left:auto}
@keyframes sa-spin{to{transform:rotate(360deg)}}
@keyframes sa-enter{from{opacity:0;transform:translateY(6px) scale(.992)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.sa-window{animation:none}.sa-switchThumb{transition:none}.sa-spinner{animation-duration:1.6s}}
`

    function installStyles(doc) {
      if (!doc || !doc.head) return () => {}
      const style = doc.createElement('style')
      style.setAttribute('data-sideask-styles', '')
      style.textContent = STYLES
      doc.head.appendChild(style)
      return () => { style.remove() }
    }

    // ---------------------------------------------------------------------
    // Source-derived state and actions. Browser memory is a derived cache;
    // committed conversation content lives only in the new Session's Host log.
    // ---------------------------------------------------------------------
    function createController(ctx) {
      const t = ctx.locale.bind(NS)
      const listeners = new Set()
      const aborts = new Set()
      let reference = null
      let askSeq = 0
      let disposed = false
      let noticeSeq = 0
      let noticeTimer = null
      let windowPosition = null
      let historyPref = false
      let restored = null

      try {
        const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null')
        if (stored && stored.version === 1) {
          historyPref = stored.includeHistory === true
          if (Number.isFinite(stored.windowPosition?.x) && Number.isFinite(stored.windowPosition?.y)) {
            windowPosition = { x: stored.windowPosition.x, y: stored.windowPosition.y }
          }
          if (typeof stored.current?.sessionId === 'string' && stored.current.sessionId !== '') {
            restored = stored.current
          }
        }
      } catch (_) { /* unavailable storage means memory-only preferences */ }

      let state = { open: false, view: null, pendingAsk: null, notice: null }
      if (restored) {
        state.view = {
          key: ++askSeq,
          sessionId: restored.sessionId,
          firstSent: true,
          sourceSessionId: typeof restored.sourceSessionId === 'string' ? restored.sourceSessionId : null,
          sourceTitle: typeof restored.sourceTitle === 'string' ? restored.sourceTitle : null,
          quote: '',
          draft: '',
          includeHistory: false,
          submitting: false,
          error: null,
          payload: null,
        }
      }

      function emit() {
        for (const listener of [...listeners]) {
          try { listener() } catch (error) { console.error('[sideask] subscriber failed', error) }
        }
      }

      function update(patch) {
        if (disposed) return
        state = { ...state, ...patch }
        emit()
      }

      function savePreferences() {
        try {
          const current = state.view && state.view.sessionId && state.view.firstSent
            ? { sessionId: state.view.sessionId, sourceSessionId: state.view.sourceSessionId ?? null, sourceTitle: state.view.sourceTitle ?? null }
            : null
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
            version: 1,
            includeHistory: historyPref,
            current,
            windowPosition,
          }))
        } catch (_) { /* storage is an optional convenience, never the source of truth */ }
      }

      function showNotice(text) {
        if (disposed) return
        const seq = ++noticeSeq
        update({ notice: { seq, text } })
        if (noticeTimer !== null) window.clearTimeout(noticeTimer)
        noticeTimer = window.setTimeout(() => {
          noticeTimer = null
          if (!disposed && state.notice?.seq === seq) update({ notice: null })
        }, 3800)
      }

      function releaseReference() {
        const held = reference
        reference = null
        if (held) {
          try { held.release() } catch (error) { console.error('[sideask] release failed', error) }
        }
      }

      function watchReference(ref, sessionId) {
        Promise.resolve(ref.ready).catch((error) => {
          if (disposed || reference !== ref) return
          releaseReference()
          const current = state.view
          if (!current || current.sessionId !== sessionId) return
          // Keep the Session identity. The native Conversation owns any
          // follow-up draft; a failed reopen must never discard it or turn a
          // sent Session into something that could be submitted a second time.
          update({
            view: { ...current, submitting: false, error: t('error.open', { message: errorText(error) }), payload: null },
            pendingAsk: null,
          })
        })
      }

      function ensureReference(sessionId) {
        if (reference && reference.sessionId === sessionId) return reference
        releaseReference()
        // Retain the Conversation facet together with the display connection;
        // the embedded native Conversation only folds and follows history while
        // this reference holds that facet. No extra facet registration is needed.
        const ref = ctx.sessions.retain(sessionId, { source: 'sideask', facets: { conversation: true } })
        reference = ref
        watchReference(ref, sessionId)
        return ref
      }

      function titleOf(sessionId) {
        if (!sessionId) return null
        try {
          const row = ctx.sessions.list.getSnapshot().byId[sessionId]
          if (typeof row?.title === 'string' && row.title.trim() !== '') return row.title
          if (typeof row?.displayTitle === 'string' && row.displayTitle.trim() !== '' && row.displayTitle !== sessionId) return row.displayTitle
          return null
        } catch (_) { return null }
      }

      function isDirty(view) {
        if (!view) return false
        if (view.submitting) return 'busy'
        if (view.sessionId && view.firstSent) return false
        return String(view.draft || '').trim() !== ''
      }

      function beginAsk({ sourceSessionId = null, quote = '' }) {
        releaseReference()
        const previous = state.view
        // Every fresh draft gets a distinct Session identity. Retrying the
        // same unsent first ask reuses the blank Session created for it, but
        // another excerpt/New ask never quietly resets or takes over that
        // Session. An unreferenced blank Session contains no user messages.
        const sameSource = Boolean(sourceSessionId) && previous?.sourceSessionId === sourceSessionId
        // Preserve only the source label carried by the same source; never
        // confuse a raw session id with a human-readable title.
        const titleNow = titleOf(sourceSessionId)
        const carriedTitle = sameSource && previous?.sourceTitle && previous.sourceTitle !== previous.sourceSessionId
          ? previous.sourceTitle : null
        const view = {
          key: ++askSeq,
          sessionId: null,
          firstSent: false,
          sourceSessionId: sourceSessionId || null,
          sourceTitle: titleNow && titleNow !== sourceSessionId ? titleNow : carriedTitle,
          quote: String(quote || ''),
          draft: '',
          includeHistory: historyPref && Boolean(sourceSessionId),
          submitting: false,
          error: null,
          payload: null,
        }
        update({ open: true, view, pendingAsk: null, notice: null })
        savePreferences()
      }

      function openWithQuote(sourceSessionId, quote) {
        if (disposed) return
        if (typeof sourceSessionId !== 'string' || sourceSessionId === '' || typeof quote !== 'string' || quote.trim() === '') {
          showNotice(t('notice.readSelection'))
          return
        }
        const dirt = isDirty(state.view)
        if (dirt === 'busy') { showNotice(t('error.busy')); return }
        if (dirt) {
          update({ open: true, pendingAsk: { kind: 'quote', sourceSessionId, quote } })
          return
        }
        beginAsk({ sourceSessionId, quote })
      }

      function startFresh() {
        if (disposed) return
        if (state.view?.submitting) { showNotice(t('error.busy')); return }
        const previous = state.view
        if (isDirty(previous)) {
          update({ open: true, notice: null, pendingAsk: { kind: 'fresh', sourceSessionId: previous?.sourceSessionId ?? null } })
          return
        }
        // A fresh question from this window keeps its source for the opt-in
        // history switch, but deliberately carries no excerpt.
        beginAsk({ sourceSessionId: previous?.sourceSessionId ?? null, quote: '' })
      }

      function confirmDiscard() {
        const pending = state.pendingAsk
        if (!pending) return
        beginAsk(pending.kind === 'fresh'
          ? { sourceSessionId: pending.sourceSessionId ?? null, quote: '' }
          : { sourceSessionId: pending.sourceSessionId, quote: pending.quote })
      }

      function cancelDiscard() { update({ pendingAsk: null }) }

      function setDraft(text) {
        const view = state.view
        if (!view || disposed) return
        update({ view: { ...view, draft: String(text), error: null }, ...(state.pendingAsk ? { pendingAsk: null } : {}) })
      }

      function clearError() {
        const view = state.view
        if (!view || !view.error) return
        update({ view: { ...view, error: null } })
      }

      function setHistory(next) {
        const view = state.view
        if (!view || view.submitting || !view.sourceSessionId || (view.sessionId && view.firstSent)) return
        historyPref = Boolean(next)
        update({ view: { ...view, includeHistory: historyPref, payload: null, error: null } })
        savePreferences()
      }

      function close() {
        if (disposed || !state.open) return
        // An in-flight prompt owns its reference until the Host accepts or
        // rejects it; releasing mid-call could abort a send the user already
        // committed. Once accepted, the answer continues Host-side regardless.
        if (!state.view?.submitting) releaseReference()
        update({ open: false, pendingAsk: null, notice: null })
      }

      function toggle() {
        if (disposed) return
        if (state.open) { close(); return }
        const view = state.view
        if (!view) { update({ open: true, notice: null }); return }
        if (view.submitting === undefined) return
        if (view.sessionId && view.firstSent) {
          try {
            ensureReference(view.sessionId)
          } catch (error) {
            update({
              open: true, pendingAsk: null, notice: null,
              view: { ...view, error: t('error.open', { message: errorText(error) }) },
            })
            return
          }
        }
        update({ open: true, pendingAsk: null, notice: null })
      }

      function retryOpen() {
        if (disposed) return
        const view = state.view
        if (!view?.sessionId || !view.firstSent || view.submitting) return
        try {
          ensureReference(view.sessionId)
          update({ open: true, view: { ...view, error: null } })
        } catch (error) {
          update({ open: true, view: { ...view, error: t('error.open', { message: errorText(error) }) } })
        }
      }

      function getWindowPosition() { return windowPosition }

      function setWindowPosition(position) {
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return
        windowPosition = { x: position.x, y: position.y }
        savePreferences()
      }

      async function fetchSourceRecords(sessionId) {
        const aborter = new AbortController()
        aborts.add(aborter)
        const bySeq = new Map()
        try {
          let beforeSeq
          let pages = 0
          while (true) {
            if (disposed || aborter.signal.aborted) throw new Error('aborted')
            const request = { address: { kind: 'session', sessionId }, maxMessages: PAGE_MESSAGES }
            if (beforeSeq !== undefined) request.beforeSeq = beforeSeq
            const response = await ctx.remote.session.events(request, aborter.signal)
            let page
            if (response && response.ok === true) page = response.value
            else if (response && response.ok === false) throw new Error(errorText(response.error))
            else if (response && Array.isArray(response.records)) page = response
            else throw new Error('unexpected history response')
            if (!page || !Array.isArray(page.records) || typeof page.hasMore !== 'boolean') {
              throw new Error('malformed history page')
            }
            const records = page.records
            for (const record of records) {
              const event = record?.event ?? record
              if (Number.isSafeInteger(event?.seq)) bySeq.set(event.seq, record)
            }
            if (!page.hasMore) break
            // A truncated read must never be mistaken for complete source
            // history. Any inability to advance an unfinished pagination is a
            // hard failure; the caller shows it and sends nothing.
            if (records.length === 0) throw new Error('history pagination ended early')
            const seqs = records.map(record => (record?.event ?? record)?.seq).filter(Number.isSafeInteger)
            if (seqs.length === 0) throw new Error('history page has no event positions')
            const next = Math.min(...seqs)
            if (next <= 0 || (beforeSeq !== undefined && next >= beforeSeq)) throw new Error('history pagination made no progress')
            beforeSeq = next
            pages += 1
            if (pages > 2000) throw new Error('history pagination did not finish')
          }
          return [...bySeq.entries()].sort((a, b) => a[0] - b[0]).map(entry => entry[1])
        } finally {
          aborts.delete(aborter)
        }
      }

      function failView(key, message, extra = {}) {
        const current = state.view
        if (disposed || !current || current.key !== key) return
        update({ view: { ...current, submitting: false, error: message, ...extra } })
        if (!state.open) releaseReference()
      }

      async function deliverFirst(key, sessionId, payload, question) {
        let binding
        try {
          const ref = ensureReference(sessionId)
          await ref.ready
          if (disposed || !state.view || state.view.key !== key) return
          binding = ctx.sessions.binding(sessionId)
          if (!binding) throw new Error(t('error.sessionMissing'))
        } catch (error) {
          failView(key, t('error.open', { message: errorText(error) }), { sessionId, payload: null })
          return
        }
        try {
          await binding.session.rename(makeTitle(question, t('session.titlePrefix')))
        } catch (_) { /* title is cosmetic; an automatic title may still arrive */ }
        let result
        try {
          result = await binding.session.prompt([{ type: 'text', text: payload }], 'queue')
        } catch (error) {
          // Keep the created Session, but discard the composed payload: if
          // the user edits the question before retrying, the retry must use
          // the edited text and a fresh history snapshot, not a stale prompt.
          failView(key, t('error.send', { message: errorText(error) }), { sessionId, payload: null })
          return
        }
        if (!result || result.ok !== true) {
          failView(key, t('error.send', { message: errorText(result?.error) }), { sessionId, payload: null })
          return
        }
        if (disposed) return
        const current = state.view
        if (current && current.key === key) {
          update({
            view: { ...current, sessionId, firstSent: true, submitting: false, draft: '', error: null, payload: null },
          })
          savePreferences()
        }
        if (!state.open) releaseReference()
      }

      async function sendDraft() {
        if (disposed) return
        const view = state.view
        if (!view || view.submitting || (view.sessionId && view.firstSent)) return
        const question = String(view.draft || '').trim()
        if (question === '') {
          update({ view: { ...view, error: t('error.empty') } })
          return
        }
        const key = view.key
        update({ pendingAsk: null })
        if (view.sessionId && view.payload) {
          update({ view: { ...view, submitting: true, error: null } })
          await deliverFirst(key, view.sessionId, view.payload, question)
          return
        }
        update({ view: { ...view, submitting: true, error: null } })
        let historyText = null
        if (view.includeHistory && view.sourceSessionId) {
          try {
            const records = await fetchSourceRecords(view.sourceSessionId)
            const turns = extractDialogue(records)
            historyText = formatDialogueContext(turns, { user: t('history.user'), assistant: t('history.assistant') })
          } catch (error) {
            failView(key, t('error.history', { message: errorText(error) }), { payload: null })
            return
          }
        }
        if (disposed || !state.view || state.view.key !== key) return
        const payload = buildFirstPrompt({ quote: view.quote, question, historyText })
        let sessionId = state.view.sessionId
        if (!sessionId) {
          try {
            const sourceCwd = view.sourceSessionId ? ctx.sessions.list.getSnapshot().byId[view.sourceSessionId]?.cwd : undefined
            sessionId = await ctx.sessions.create(typeof sourceCwd === 'string' && sourceCwd !== '' ? { cwd: sourceCwd } : {})
          } catch (error) {
            failView(key, t('error.create', { message: errorText(error) }), { payload: null })
            return
          }
          if (disposed || !state.view || state.view.key !== key) return
          update({ view: { ...state.view, sessionId, payload } })
        }
        await deliverFirst(key, sessionId, payload, question)
      }

      function dispose() {
        if (disposed) return
        disposed = true
        if (noticeTimer !== null) { window.clearTimeout(noticeTimer); noticeTimer = null }
        for (const aborter of aborts) { try { aborter.abort() } catch (_) {} }
        aborts.clear()
        releaseReference()
        listeners.clear()
      }

      return {
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        getSnapshot: () => state,
        getReference: () => reference,
        getPrefs: () => ({ includeHistory: historyPref }),
        openWithQuote,
        startFresh,
        confirmDiscard,
        cancelDiscard,
        setDraft,
        clearError,
        setHistory,
        sendDraft,
        close,
        toggle,
        retryOpen,
        showNotice,
        getWindowPosition,
        setWindowPosition,
        dispose,
      }
    }

    // ---------------------------------------------------------------------
    // React components.
    // ---------------------------------------------------------------------
    function useSideAsk(controller) {
      return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
    }

    function SideAskMark({ size = 24, mono = false }) {
      if (mono) {
        return h('svg', { width: size, height: size, viewBox: '0 0 28 28', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M5 3.5h11.4A4.1 4.1 0 0 1 20.5 7.6v6.8a4.1 4.1 0 0 1-4.1 4.1H11l-4.1 3.1a.55.55 0 0 1-.9-.45v-3A4.1 4.1 0 0 1 1.8 14.4V7.6A4.1 4.1 0 0 1 5 3.5Z', fill: 'currentColor' }),
          h('path', { d: 'M8.1 10.6v2.7h1.6V11.2c0-.9.48-1.35 1.28-1.55L10.55 8.2C9.1 8.6 8.1 9.35 8.1 10.6Zm4.4 0v2.7h1.6V11.2c0-.9.48-1.35 1.28-1.55L15 8.2c-1.45.4-2.5 1.15-2.5 2.4Z', fill: 'var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base))' }),
          h('path', { d: 'M21.1 16.4a3.8 3.8 0 0 1 3.8 3.8v1a3.8 3.8 0 0 1-3.8 3.8h-6.35l-2.65 1.75a.55.55 0 0 1-.85-.46v-1.8a3 3 0 0 1-1.55-2.6v-1.7a3.8 3.8 0 0 1 3.8-3.8h7.6Z', fill: 'currentColor', opacity: '.52' }),
        )
      }
      return h('svg', { width: size, height: size, viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M8 4.5h14a5 5 0 0 1 5 5V18a5 5 0 0 1-5 5H13.2l-4.8 3.7a.75.75 0 0 1-1.2-.6V23A5 5 0 0 1 3 18v-8.5a5 5 0 0 1 5-5Z', fill: '#4666D9' }),
        h('path', { d: 'M8.7 12.6c0-1.7 1.05-2.9 2.65-3.35l.65 1.5c-.85.3-1.3.85-1.3 1.55h1.55V15.6H8.7v-3Zm5.55 0c0-1.7 1.05-2.9 2.65-3.35l.65 1.5c-.85.3-1.3.85-1.3 1.55h1.55V15.6h-3.55v-3Z', fill: '#FFFFFF' }),
        h('path', { d: 'M26 23h1.5a4.3 4.3 0 0 1 4.3 4.3V28a4.3 4.3 0 0 1-4.3 4.3h-6.6L18.2 34a.7.7 0 0 1-1.1-.6v-2.2A3.2 3.2 0 0 1 15 28v-.7a4.3 4.3 0 0 1 4.3-4.3H26Z', fill: '#E39A2D' }),
        h('circle', { cx: 21.2, cy: 27.65, r: 1.15, fill: '#FFFFFF' }),
        h('circle', { cx: 25.35, cy: 27.65, r: 1.15, fill: '#FFFFFF' }),
        h('circle', { cx: 29.5, cy: 27.65, r: 1.15, fill: '#FFFFFF' }),
      )
    }

    function SmallIcon({ kind, size = 16 }) {
      if (kind === 'close') {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M3.8 3.8l8.4 8.4m0-8.4l-8.4 8.4', stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round' }))
      }
      if (kind === 'plus') {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M8 3v10M3 8h10', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
      }
      if (kind === 'arrow') {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M8 12.25V3.9M4.35 7.45L8 3.8l3.65 3.65', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round' }))
      }
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3.1 4.3h9.8M3.1 8h6.4M3.1 11.7h8.3', stroke: 'currentColor', strokeWidth: 1.15, strokeLinecap: 'round' }))
    }

    function ErrorNote({ text, onClose, t, className = '' }) {
      if (!text) return null
      return h('div', { className: `sa-error ${className}`.trim(), role: 'alert' },
        h('span', { className: 'sa-errorText' }, text),
        onClose ? h('button', { type: 'button', className: 'sa-errorClose', 'aria-label': t('error.close'), title: t('error.close'), onClick: onClose }, h(SmallIcon, { kind: 'close', size: 12 })) : null,
      )
    }

    /** Resize a controlled textarea to its content up to the CSS maximum. */
    function fitTextarea(element, max) {
      if (!element) return
      element.style.height = 'auto'
      element.style.height = `${Math.min(element.scrollHeight, max)}px`
    }

    function DraftPanel({ view, controller, t }) {
      const area = useRef(null)
      const key = view.key
      useEffect(() => {
        const element = area.current
        if (!element) return
        fitTextarea(element, 150)
        if (!view.submitting) element.focus({ preventScroll: true })
        // Focus once per new ask, not when the user revisits an existing draft.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [key])
      useEffect(() => { fitTextarea(area.current, 150) }, [view.draft])
      const quoteCount = Array.from(view.quote).length
      const canToggle = Boolean(view.sourceSessionId) && !view.submitting
      const checked = Boolean(canToggle && view.includeHistory)
      const onKeyDown = (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.altKey) return
        if (event.nativeEvent?.isComposing || event.keyCode === 229) return
        event.preventDefault()
        controller.sendDraft()
      }
      return h(Fragment, null,
        h('div', { className: 'sa-draftBody' },
          view.error ? h(ErrorNote, { text: view.error, onClose: controller.clearError, t }) : null,
          view.quote ? h('div', { className: 'sa-quoteCard' },
            h('div', { className: 'sa-quoteHead' }, h(SmallIcon, { kind: 'quote', size: 14 }), h('span', null, t('draft.quoteLabel')), h('span', { className: 'sa-quoteCount' }, t('draft.quoteCount', { count: quoteCount }))),
            h('blockquote', { className: 'sa-quoteText', 'data-sideask-quote': '' }, view.quote),
          ) : h('div', { className: 'sa-noQuote' }, t('draft.noQuote')),
        ),
        h('div', { className: 'sa-draftFooter' },
          h('div', { className: 'sa-toggleRow' },
            h('div', { className: 'sa-toggleText' },
              h('div', { className: 'sa-toggleTitle' }, t('history.toggle'), checked ? h('span', { className: 'sa-tag' }, t('history.onlyFirst')) : null),
              h('div', { className: 'sa-toggleDesc' }, checked ? t('history.on') : (view.sourceSessionId ? t('history.off') : t('history.unavailable'))),
            ),
            h('button', {
              type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': t('history.toggle'),
              className: 'sa-switch', disabled: !canToggle,
              onClick: () => { if (canToggle) controller.setHistory(!checked) },
            }, h('span', { className: 'sa-switchThumb' })),
          ),
          h('div', { className: 'sa-inputCard' },
            h('textarea', {
              ref: area, className: 'sa-textarea', rows: 2, value: view.draft, disabled: view.submitting,
              placeholder: view.quote ? t('draft.placeholderWithQuote') : t('draft.placeholderGeneral'),
              'aria-label': view.quote ? t('draft.placeholderWithQuote') : t('draft.placeholderGeneral'),
              onChange: (event) => controller.setDraft(event.target.value), onKeyDown, spellCheck: false,
            }),
            h('div', { className: 'sa-inputFoot' },
              h('span', { className: 'sa-hint' }, t('composer.hint')),
              h('button', {
                type: 'button', className: 'sa-sendBtn', disabled: view.submitting || view.draft.trim() === '',
                'aria-busy': view.submitting, onClick: () => controller.sendDraft(),
              }, view.submitting ? h('span', { className: 'sa-spinner' }) : null, view.submitting ? t('draft.sending') : t('draft.send')),
            ),
          ),
        ),
      )
    }

    function GuidePanel({ keys, t }) {
      return h('div', { className: 'sa-guide' },
        h('div', { className: 'sa-guideMark' }, h(SideAskMark, { size: 44 })),
        h('h2', null, t('guide.title')),
        h('p', null, t('guide.body')),
        h('div', { className: 'sa-guideHint' }, h('span', null, t('guide.shortcut')), keys ? h('kbd', { className: 'sa-kbd' }, keys) : null),
        h('div', { className: 'sa-guideFoot' }, t('guide.footnote')),
      )
    }

    function useViewportClamp(viewport, initialPos, controller) {
      const [pos, setPos] = useState(initialPos)
      const metrics = useMemo(() => {
        const vw = Math.max(320, Number.isFinite(viewport?.width) ? viewport.width : 1280)
        const vh = Math.max(320, Number.isFinite(viewport?.height) ? viewport.height : 800)
        const width = Math.min(640, Math.max(300, Math.floor(vw - 24)))
        const height = Math.min(760, Math.max(360, Math.floor(vh - 84)))
        const maxX = Math.max(8, vw - width - 8)
        const maxY = Math.max(8, vh - height - 8)
        const defaultPos = {
          x: vw >= 1000 ? Math.max(12, vw - width - 24) : Math.max(8, Math.floor((vw - width) / 2)),
          y: Math.min(64, maxY),
        }
        return { width, height, maxX, maxY, defaultPos }
      }, [viewport.width, viewport.height])
      const actual = pos ? { x: clamp(pos.x, 8, metrics.maxX), y: clamp(pos.y, 8, metrics.maxY) } : metrics.defaultPos
      return { actual, setPos, metrics }
    }

    function SideAskWindow({ controller, props }) {
      const { useDocumentPortal, useDocumentViewport, useShortcutKeys, renderFactorySlot, SessionProvider, t } = props
      const snap = useSideAsk(controller)
      const viewport = useDocumentViewport()
      const keys = useShortcutKeys(value => value)
      const DocumentPortal = useDocumentPortal()
      const { actual, setPos, metrics } = useViewportClamp(viewport, controller.getWindowPosition(), controller)
      const drag = useRef(null)
      const view = snap.view
      const onDown = useCallback((event) => {
        if (event.button !== 0) return
        if (event.target instanceof Element && event.target.closest('button,a,input,textarea')) return
        drag.current = { id: event.pointerId, sx: event.clientX, sy: event.clientY, ox: actual.x, oy: actual.y, last: actual }
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_) {}
        event.preventDefault()
      }, [actual.x, actual.y])
      const onMove = useCallback((event) => {
        const held = drag.current
        if (!held || held.id !== event.pointerId) return
        const next = {
          x: clamp(held.ox + event.clientX - held.sx, 8, metrics.maxX),
          y: clamp(held.oy + event.clientY - held.sy, 8, metrics.maxY),
        }
        held.last = next
        setPos(next)
      }, [metrics.maxX, metrics.maxY])
      const onUp = useCallback((event) => {
        const held = drag.current
        if (!held || held.id !== event.pointerId) return
        drag.current = null
        try { event.currentTarget.releasePointerCapture(event.pointerId) } catch (_) {}
        controller.setWindowPosition(held.last)
      }, [controller])
      if (!snap.open) return null
      const mobile = viewport.width < 680
      const reference = controller.getReference()
      let body
      if (!view) {
        body = h(GuidePanel, { keys, t })
      } else if (!view.firstSent) {
        body = h(DraftPanel, { view, controller, t })
      } else if (reference && reference.sessionId === view.sessionId) {
        body = h('div', { className: 'sa-transcript', 'data-sideask-session': view.sessionId },
          h(SessionProvider, { session: reference },
            renderFactorySlot('conversation.content', {
              variant: 'embedded', phase: 'active', hero: false,
              onWorkspaceSelected: () => Promise.resolve(),
            }),
          ),
        )
      } else {
        body = h('div', { className: 'sa-guide', role: 'group', 'aria-label': t('error.sessionMissing') },
          h('div', { className: 'sa-reconnect' },
            view?.error ? h(ErrorNote, { text: view.error, onClose: controller.clearError, t }) : null,
            h('p', null, t('error.sessionMissing')),
            view?.sessionId ? h('button', { type: 'button', className: 'sa-sendBtn', onClick: () => controller.retryOpen() }, t('error.retry')) : null,
          ),
        )
      }
      const sourceLine = view?.sourceTitle ? t('header.source', { title: view.sourceTitle }) : t('brand.subtitle')
      return h(DocumentPortal, null,
        h('section', {
          className: 'sa-window', role: 'dialog', 'aria-label': `${t('brand.name')} · ${t('brand.badge')}`, 'aria-modal': false,
          'data-mobile': mobile ? 'true' : undefined,
          'data-sideask-window': '', 'data-sideask-state': !view ? 'guide' : view.firstSent ? 'active' : 'draft',
          style: { left: `${actual.x}px`, top: `${actual.y}px`, width: `${metrics.width}px`, height: `${metrics.height}px` },
        },
        h('header', {
          className: 'sa-head', onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp,
        },
        h('span', { className: 'sa-headMark' }, h(SideAskMark, { size: 26 })),
        h('div', { className: 'sa-headTitle' },
          h('div', { className: 'sa-titleRow' }, h('span', { className: 'sa-brandTitle' }, t('brand.name')), h('span', { className: 'sa-badge' }, t('brand.badge'))),
          h('div', { className: 'sa-subtitle', title: sourceLine }, sourceLine),
        ),
        h('div', { className: 'sa-headActions' },
          view ? h('button', {
            type: 'button', className: 'sa-ghostBtn', disabled: view.submitting,
            title: t('header.newAskTitle'), onClick: () => controller.startFresh(),
          }, t('header.newAsk')) : null,
          h('button', {
            type: 'button', className: 'sa-iconBtn', 'aria-label': t('header.close'), title: t('header.closeTitle'),
            onClick: () => controller.close(),
          }, h(SmallIcon, { kind: 'close', size: 16 })),
        ),
        ),
        snap.notice ? h('div', { className: 'sa-notice', role: 'status' }, snap.notice.text) : null,
        snap.pendingAsk ? h('div', { className: 'sa-confirm', role: 'alert' },
          h('div', { className: 'sa-confirmText' }, h('div', { className: 'sa-confirmTitle' }, t('confirm.title')), h('div', { className: 'sa-confirmBody' }, t('confirm.body'))),
          h('div', { className: 'sa-confirmActions' },
            h('button', { type: 'button', className: 'sa-ghostBtn', autoFocus: true, onClick: controller.cancelDiscard }, t('confirm.keep')),
            h('button', { type: 'button', className: 'sa-dangerBtn', onClick: controller.confirmDiscard }, t('confirm.discard')),
          ),
        ) : null,
        h('div', { className: 'sa-content' }, body),
      ))
    }

    // ---------------------------------------------------------------------
    // Host-facing registration.
    // ---------------------------------------------------------------------
    const inject = ['slots', 'locale', 'sessions', 'shortcuts', 'remote', 'remote.session']

    function apply(ctx) {
      const controller = createController(ctx)
      const t = ctx.locale.bind(NS)
      ctx.effect(() => installStyles(document), 'sideask: styles')
      ctx.effect(() => () => controller.dispose(), 'sideask: controller')
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'sideask: dictionaries')

      const shortcutKeys = {
        getSnapshot() {
          try {
            const row = ctx.shortcuts.catalog.getSnapshot().find(entry => entry.id === SHORTCUT_ID)
            if (row) return Array.isArray(row.keys) ? row.keys.join('') : ''
          } catch (_) {}
          return ctx.shortcuts.platform === 'macos' ? '⌘⌥Q' : 'Ctrl+Alt+Q'
        },
        subscribe(listener) { return ctx.shortcuts.catalog.subscribe(listener) },
      }
      const bindings = {
        'desktop:macos': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
        'desktop:windows': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
        'web:macos': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyQ', modifiers: ['primary', 'alt'] },
      }
      ctx.effect(() => ctx.shortcuts.register({
        id: SHORTCUT_ID,
        label: () => t('shortcut.label'),
        aliases: ['sideask', '摘问', 'ask aside', 'side ask'],
        defaults: bindings,
        regions: ['page', 'editable'],
        modals: [],
        resolve: () => ({ status: 'handled', run: () => controller.toggle() }),
      }), 'sideask: shortcut')

      function SelectionAction(props) {
        const { readText, clearSelection, dismiss, sessionId } = props
        return h('button', {
          type: 'button', className: 'sa-selectAction', 'data-sideask-action': '',
          'aria-label': props.t('action.aria'), title: props.t('action.aria'),
          onPointerDown: event => { event.preventDefault() },
          onClick: () => {
            const text = readText()
            clearSelection()
            dismiss()
            if (text === null || text.trim() === '') {
              controller.showNotice(props.t('notice.readSelection'))
              return
            }
            controller.openWithQuote(sessionId, text)
          },
        }, props.t('action.label'))
      }

      ctx.slots.inject('conversation.chat.selection-actions', () => ctx.slots.register({
        name: 'conversation.chat.selection-actions', id: 'sideask.open', order: 20, locale: NS,
      }, SelectionAction))

      function OverlayEntry(props) { return h(SideAskWindow, { controller, props }) }
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'sideask.overlay', order: 20, locale: NS,
        inject: () => ({ hooks: { shortcutKeys } }),
        // A session-scoped child gives this entry the framework SessionProvider
        // seat needed to mount a native Conversation for a chosen side Session.
        children: { 'sideask.window': { kind: 'single', scope: 'session' } },
      }, OverlayEntry))

      function FooterEntry(props) {
        const keys = props.useShortcutKeys(value => value)
        const label = keys ? `${props.t('brand.name')} · ${keys}` : props.t('brand.name')
        return h('button', {
          type: 'button', className: 'sa-footerBtn', 'data-wide': props.wide ? 'true' : 'false',
          'aria-label': props.wide ? undefined : label, title: label,
          onClick: () => controller.toggle(),
        },
        h(SideAskMark, { size: props.wide ? 18 : 20, mono: true }),
        props.wide ? h(Fragment, null, h('span', { className: 'sa-footerLabel' }, props.t('brand.name')), keys ? h('span', { className: 'sa-footerKeys' }, keys) : null) : null,
        )
      }
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action', id: 'sideask.footer', order: 10, locale: NS,
        inject: () => ({ hooks: { shortcutKeys } }),
      }, FooterEntry))

    }

    return {
      inject,
      apply,
      __internals: {
        formatQuote, makeTitle, buildFirstPrompt, extractDialogue, formatDialogueContext, errorText,
        createController,
      },
    }
  },
})
