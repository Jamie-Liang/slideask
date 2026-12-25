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
    const REGISTRY_KEY = 'dsh.sideask.history.v1'
    // The Host half registers this existing directory as the 摘问 Workspace.
    // Workspace membership is cwd-based in DSH, so new side Sessions must run
    // here to be grouped beside ordinary project Sessions.
    const WORKSPACE_DIR = 'dsh-sideask-workspace'
    const WORKSPACE_WAIT_MS = 1600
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

    const TITLE_PREFIXES = ['摘问 · ', 'SideAsk · ']

    function shortHistoryTitle(title) {
      const value = typeof title === 'string' ? title : ''
      const prefix = TITLE_PREFIXES.find(candidate => value.startsWith(candidate))
      const trimmed = prefix ? value.slice(prefix.length) : value
      return trimmed.trim() || value
    }

    /**
     * Describe the route the next ordinary Session will use from the shared
     * model catalog. The catalog supplies provider-authored effort names;
     * only our labels are translated.
     */
    function describeModel(catalog) {
      const selection = catalog?.default
      if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return null
      const provider = Array.isArray(catalog.groups)
        ? catalog.groups.find(group => group && group.id === selection.provider) : undefined
      const model = Array.isArray(provider?.models)
        ? provider.models.find(candidate => candidate && candidate.id === selection.model) : undefined
      const reasoning = model?.reasoning && Array.isArray(model.reasoning.efforts) ? model.reasoning : null
      const effortId = selection.reasoningEffort ?? reasoning?.defaultEffort ?? null
      // Only provider-authored names are stored here. Localized fallbacks
      // ("provider default" / "not available") depend on the active locale
      // and are resolved at render time by formatModelEffort.
      const effortName = effortId === null ? null
        : String(reasoning?.efforts.find(level => level && level.id === effortId)?.name ?? effortId)
      return {
        providerId: selection.provider,
        providerName: typeof provider?.name === 'string' && provider.name.trim() !== '' ? provider.name : selection.provider,
        modelId: selection.model,
        modelName: typeof model?.name === 'string' && model.name.trim() !== '' ? model.name : selection.model,
        effortId: effortId === null ? null : String(effortId),
        effortName,
        reasoningAvailable: reasoning ? true : model ? false : null,
        inCatalog: Boolean(model),
      }
    }

    function storedModel(info) {
      if (!info || typeof info.modelName !== 'string') return null
      return {
        providerId: typeof info.providerId === 'string' ? info.providerId : '',
        providerName: typeof info.providerName === 'string' ? info.providerName : '',
        modelId: typeof info.modelId === 'string' ? info.modelId : '',
        modelName: info.modelName,
        effortId: typeof info.effortId === 'string' ? info.effortId : null,
        effortName: typeof info.effortName === 'string' && info.effortName !== '' ? info.effortName : null,
        reasoningAvailable: typeof info.reasoningAvailable === 'boolean' ? info.reasoningAvailable : null,
      }
    }

    function formatModelEffort(model, t) {
      if (!model) return t('model.notAvailable')
      if (model.effortName) return model.effortName
      if (model.reasoningAvailable === true) return t('model.providerDefault')
      if (model.effortId) return model.effortId
      if (model.reasoningAvailable === null) return t('model.unknownEffort')
      return t('model.notAvailable')
    }

    /** Find the dedicated Host-registered Workspace without relying on its editable title. */
    function findSideAskWorkspace(snapshot) {
      const items = Array.isArray(snapshot?.items) ? snapshot.items : []
      return items.find((item) => {
        if (!item || typeof item.workspaceId !== 'string' || item.workspaceId === '') return false
        if (typeof item.path !== 'string') return false
        const base = item.path.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop()
        return typeof base === 'string' && base.toLowerCase() === WORKSPACE_DIR
      }) ?? null
    }

    /** Owned Sessions still present in the Host list, newest first. */
    function sideAskHistory(list, registry) {
      const byId = list?.byId && typeof list.byId === 'object' ? list.byId : {}
      const rows = []
      for (const rec of Array.isArray(registry) ? registry : []) {
        if (!rec || typeof rec.sessionId !== 'string' || rec.sessionId === '') continue
        const row = byId[rec.sessionId]
        if (!row || row.blank || row.parentId || row.removed === true) continue
        const title = typeof row.title === 'string' && row.title.trim() !== '' ? row.title : rec.title ?? row.displayTitle ?? rec.sessionId
        rows.push({
          sessionId: rec.sessionId, title, shortTitle: shortHistoryTitle(title),
          model: storedModel(rec.model), updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
        })
      }
      return rows.sort((a, b) => b.updatedAt - a.updatedAt)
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
      'historyPanel.title': '摘问历史',
      'historyPanel.count': '会话：{count}',
      'historyPanel.loading': '正在读取会话…',
      'historyPanel.emptyTitle': '还没有摘问记录',
      'historyPanel.emptyBody': '在原对话中选中一段文案，点击浮出的「摘问」，发送首问后就会出现在这里。',
      'historyPanel.current': '当前侧问',
      'historyPanel.modelUnknown': '未记录模型信息',
      'historyPanel.draftNotice': '当前摘问还有尚未发送的草稿，请先发送或继续编辑，再切换到历史侧问。',
      'historyPanel.toggle': '显示或收起摘问历史',
      'historyPanel.close': '收起摘问历史',
      'model.currentModel': '模型',
      'model.currentEffort': '推理等级',
      'model.summaryAria': '本次摘问所用模型与推理等级',
      'model.loading': '正在读取模型…',
      'model.unavailable': '无法读取模型信息',
      'model.retry': '重试',
      'model.providerDefault': '提供方默认',
      'model.notAvailable': '不适用',
      'model.unknownEffort': '未知',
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
      'error.unknown': '未知错误',
      'error.send': '发送失败：{message}',
      'error.history': '没能读取原对话正文：{message}。未发送任何内容，可关闭此开关后重试。',
      'error.create': '无法创建独立会话：{message}。你的问题仍保留，可重试。',
      'error.group': '暂时无法定位「摘问」分组，因此没有创建或发送会话。请确认插件宿主部分已重新加载并启用后重试。',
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
      'history.intro': '以下是原对话截至本次提问时的正文记录（仅用户与助手的文字内容，不含工具调用、思考过程或系统提示）。',
      'history.badPage': '原对话历史响应格式不正确。',
      'history.paginationEnded': '原对话历史还没读完就提前结束了。',
      'history.paginationNoPositions': '原对话历史页缺少游标位置。',
      'history.paginationStalled': '读取原对话历史时游标没有前进。',
      'history.paginationTooLong': '原对话历史分页过多，已停止读取。',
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
      'historyPanel.title': 'SideAsk history',
      'historyPanel.count': 'Conversations: {count}',
      'historyPanel.loading': 'Loading conversations…',
      'historyPanel.emptyTitle': 'No SideAsk history yet',
      'historyPanel.emptyBody': 'Select a passage in a conversation, click “Ask aside”, and send your first question. It will appear here.',
      'historyPanel.current': 'Current side chat',
      'historyPanel.modelUnknown': 'Model information not recorded',
      'historyPanel.draftNotice': 'This ask still has an unsent draft. Send it or keep editing before switching to a side chat from history.',
      'historyPanel.toggle': 'Show or hide SideAsk history',
      'historyPanel.close': 'Hide SideAsk history',
      'model.currentModel': 'Model',
      'model.currentEffort': 'Reasoning',
      'model.summaryAria': 'Model and reasoning level for this SideAsk',
      'model.loading': 'Loading model…',
      'model.unavailable': 'Model info unavailable',
      'model.retry': 'Retry',
      'model.providerDefault': 'Provider default',
      'model.notAvailable': 'Not available',
      'model.unknownEffort': 'Unknown',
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
      'error.unknown': 'Unknown error',
      'error.send': 'Could not send: {message}',
      'error.history': 'Could not read the original conversation text: {message}. Nothing was sent; turn the switch off or try again.',
      'error.create': 'Could not create an independent conversation: {message}. Your question is kept for a retry.',
      'error.group': 'The SideAsk group could not be found, so no conversation was created or sent. Check that the plugin’s Host half is reloaded and enabled, then try again.',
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
      'history.intro': 'Below is the original conversation text at the time of this ask (user and assistant prose only; no tool calls, reasoning, or system prompts).',
      'history.badPage': 'The original conversation history response was malformed.',
      'history.paginationEnded': 'The original conversation history ended before pagination finished.',
      'history.paginationNoPositions': 'The original conversation history page had no cursor positions.',
      'history.paginationStalled': 'Reading the original conversation history stopped making progress.',
      'history.paginationTooLong': 'The original conversation history took too many pages to read.',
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
.sa-modelInline{display:flex;flex:1 1 auto;flex-wrap:wrap;align-items:center;gap:4px 12px;min-width:0;max-height:44px;overflow:auto;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px}
.sa-modelField{display:inline-flex;align-items:baseline;flex:0 1 auto;gap:5px;min-width:0;max-width:100%}
.sa-modelLabel{flex:none;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.sa-modelValue{min-width:0;max-width:min(100%,170px);font-weight:500;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-modelValue[data-effort="true"]{color:var(--dsw-alias-state-business-primary)}
.sa-modelLoading{flex:0 1 auto;display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.sa-modelError{gap:4px 6px;color:var(--dsw-alias-state-error-primary);flex:1 1 auto}
.sa-modelError .sa-modelRetry{height:24px;margin-left:0}
.sa-modelRetry{flex:none;height:24px;padding:0 8px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:22px;white-space:nowrap;cursor:pointer}
.sa-modelRetry:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.sa-workspace{display:flex;position:relative;flex:1;min-height:0;min-width:0;overflow:hidden}
.sa-sidebar{display:flex;flex-direction:column;gap:8px;flex:0 0 190px;width:190px;min-width:0;padding:12px 8px 10px;box-sizing:border-box;border-right:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.sa-sidebarHead{display:flex;align-items:center;gap:5px;flex:none;padding:0 2px 3px 8px}
.sa-sidebarTitle{margin:0;min-width:0;flex:1;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px;white-space:nowrap}
.sa-historyCount{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px;white-space:nowrap;font-variant-numeric:tabular-nums}
.sa-historyList{display:flex;flex-direction:column;gap:3px;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.sa-historyItem{display:flex;align-items:flex-start;flex-direction:column;gap:5px;box-sizing:border-box;width:100%;padding:9px 9px 9px 10px;border:1px solid transparent;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;text-align:left;cursor:pointer}
.sa-historyItem:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.sa-historyItem[data-current="true"]{border-color:var(--dsw-alias-brand-primary)}
@media(hover:hover){.sa-historyItem:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.sa-historyItemTitle{box-sizing:border-box;width:100%;font-size:13px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-historyMeta{display:flex;flex-wrap:wrap;align-items:center;gap:3px 4px;max-width:100%;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.sa-historyChip{display:inline-flex;align-items:center;max-width:100%;min-height:18px;padding:0 6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;overflow-wrap:anywhere}
.sa-historyChip[data-kind="effort"]{color:var(--dsw-alias-state-business-primary)}
.sa-historyCurrent{flex:none;display:inline-flex;align-items:center;height:19px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font-size:10px;line-height:19px}
.sa-historyEmpty{display:flex;flex-direction:column;align-items:center;gap:7px;padding:22px 12px;border:0.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);text-align:center;background:var(--dsw-alias-bg-layer-1)}
.sa-historyEmptyMark{display:grid;place-items:center;width:38px;height:38px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);margin-bottom:2px}
.sa-historyEmptyTitle{margin:0;font-size:12px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary)}
.sa-historyEmptyBody{margin:0;max-width:180px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.sa-historyLoading{font-size:13px;line-height:21px;color:var(--dsw-alias-label-tertiary);padding:12px 2px}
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
.sa-inputFoot .sa-sendBtn{flex:0 0 auto;min-height:30px;height:auto;max-width:46%;padding:4px 10px;line-height:17px;text-align:center}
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
.sa-window[data-history="true"] .sa-content{min-width:0}
.sa-window[data-mobile="true"] .sa-sidebar{position:absolute;z-index:2;left:0;top:0;bottom:0;width:min(190px,72%);flex:none;padding:10px 6px;box-shadow:var(--dsw-elevation-prominent)}
.sa-window[data-mobile="true"] .sa-sidebarHead{padding-left:5px}
.sa-window[data-mobile="true"] .sa-headActions{gap:3px}
@media(max-width:520px){.sa-head .sa-badge{display:none}.sa-subtitle{max-width:180px}}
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
      let records = []
      let modelCatalog = null
      let modelStatus = 'idle'
      let modelRequest = null
      let registryAvailable = false
      let listUnsubscribe = null
      let workspaceWaiting = null
      let sideHistoryOpen = true

      try {
        const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null')
        if (stored && stored.version === 1) {
          historyPref = stored.includeHistory === true
          if (Number.isFinite(stored.windowPosition?.x) && Number.isFinite(stored.windowPosition?.y)) {
            windowPosition = { x: stored.windowPosition.x, y: stored.windowPosition.y }
          }
          if (typeof stored.historyOpen === 'boolean') sideHistoryOpen = stored.historyOpen
          if (typeof stored.current?.sessionId === 'string' && stored.current.sessionId !== '') {
            restored = stored.current
          }
        }
      } catch (_) { /* unavailable storage means memory-only preferences */ }

      try {
        const rawHistory = window.localStorage.getItem(REGISTRY_KEY)
        registryAvailable = true
        const savedHistory = JSON.parse(rawHistory || 'null')
        if (savedHistory && savedHistory.version === 1 && Array.isArray(savedHistory.items)) {
          records = savedHistory.items.filter(item => item && typeof item.sessionId === 'string' && item.sessionId !== '').map(item => ({
            sessionId: item.sessionId,
            title: typeof item.title === 'string' ? item.title : undefined,
            model: storedModel(item.model),
          }))
        }
      } catch (_) { /* optional: installs with storage disabled still work for the current page */ }
      // v0.1 wrote `current` only after SideAsk's own first send was accepted.
      // That recorded identity is the ownership evidence; a title alone is
      // not. Adopt the last known v0.1 ask once, with no invented model name.
      if (restored && registryAvailable && !records.some(item => item.sessionId === restored.sessionId)) {
        records = [{ sessionId: restored.sessionId }, ...records]
        saveRegistry()
      }

      let state = {
        open: false, view: null, pendingAsk: null, notice: null,
        historyRows: sideAskHistory(ctx.sessions.list.getSnapshot(), records),
        historyPhase: ctx.sessions.list.getSnapshot()?.phase === 'pending' ? 'pending' : 'ready',
        modelStatus: 'idle', modelError: null,
        historyOpen: sideHistoryOpen,
      }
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
          model: storedModel(records.find(item => item.sessionId === restored.sessionId)?.model),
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
        if ('modelStatus' in patch) modelStatus = patch.modelStatus
        emit()
      }

      function refreshHistoryRows() {
        let list
        try { list = ctx.sessions.list.getSnapshot() ?? {} } catch (_) { list = {} }
        const next = sideAskHistory(list, records)
        const prior = state.historyRows ?? []
        const phase = list.phase === 'pending' ? 'pending' : 'ready'
        if (phase === state.historyPhase && next.length === prior.length && next.every((row, index) =>
          row.sessionId === prior[index].sessionId && row.title === prior[index].title
          && row.updatedAt === prior[index].updatedAt && row.model?.modelName === prior[index].model?.modelName
          && row.model?.effortName === prior[index].model?.effortName)) return
        update({ historyRows: next, historyPhase: phase })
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
            historyOpen: sideHistoryOpen,
          }))
        } catch (_) { /* storage is an optional convenience, never the source of truth */ }
      }

      function saveRegistry() {
        if (!registryAvailable) return
        try {
          window.localStorage.setItem(REGISTRY_KEY, JSON.stringify({ version: 1, items: records }))
        } catch (_) { /* history page still reflects Host sessions while this page is open */ }
      }

      function rememberSession(sessionId, patch = {}) {
        if (typeof sessionId !== 'string' || sessionId === '') return
        const index = records.findIndex(item => item.sessionId === sessionId)
        const current = index >= 0 ? records[index] : { sessionId }
        const next = { ...current, sessionId }
        if (typeof patch.title === 'string' && patch.title.trim() !== '') next.title = patch.title
        if (patch.model && typeof patch.model.modelName === 'string') next.model = storedModel(patch.model)
        if ('model' in patch && patch.model === null) delete next.model
        if (index >= 0) {
          // Never replace a recorded model with a later live selection.
          if (current.model && !patch.model) next.model = current.model
          records = [...records.slice(0, index), next, ...records.slice(index + 1)]
        } else {
          records = [next, ...records]
        }
        saveRegistry()
        refreshHistoryRows()
      }

      /** Reconcile ownership and titles from the live Session catalog. */
      function sessionListChanged() {
        if (disposed) return
        refreshHistoryRows()
      }

      /** Observe the public Workspace projection, never an inferred cwd group. */
      function workspaceSource() {
        try { return ctx.workspaces?.list ?? null } catch (_) { return null }
      }

      function currentWorkspace() {
        const source = workspaceSource()
        try { return source ? findSideAskWorkspace(source.getSnapshot()) : null } catch (_) { return null }
      }

      /** Resolve by Host Workspace id, waiting briefly for its startup registration. */
      function workspaceForSend() {
        if (disposed) return Promise.resolve(null)
        const found = currentWorkspace()
        if (found) return Promise.resolve(found)
        const source = workspaceSource()
        if (!source || typeof source.subscribe !== 'function') return Promise.resolve(null)
        if (workspaceWaiting) return workspaceWaiting.promise
        let resume
        const promise = new Promise(resolve => { resume = resolve })
        let timer = null
        let unsubscribe = null
        let settled = false
        const settle = (workspace) => {
          if (settled) return
          settled = true
          if (timer !== null) { window.clearTimeout(timer); timer = null }
          if (unsubscribe) { try { unsubscribe() } catch (_) {} unsubscribe = null }
          if (workspaceWaiting === waiting) workspaceWaiting = null
          resume(workspace)
        }
        const waiting = { promise, cancel: () => settle(null) }
        workspaceWaiting = waiting
        timer = window.setTimeout(() => { if (!settled) settle(null) }, WORKSPACE_WAIT_MS)
        try {
          unsubscribe = source.subscribe(() => { const found = currentWorkspace(); if (found) settle(found) }) || null
          if (settled && unsubscribe) { try { unsubscribe() } catch (_) {} unsubscribe = null }
        } catch (_) {}
        const already = currentWorkspace()
        if (already) settle(already)
        return promise
      }

      function loadModelCatalog(force = false) {
        if (modelRequest && !force) return modelRequest
        if (disposed) return Promise.resolve(undefined)
        modelStatus = 'loading'
        update({ modelStatus: 'loading', modelError: null })
        const request = Promise.resolve().then(async () => {
          if (typeof ctx.remote.models?.catalog !== 'function') throw new Error('Model catalog unavailable')
          const response = await ctx.remote.models.catalog()
          if (response && response.ok === true) {
            if (!response.value || typeof response.value !== 'object') throw new Error('Malformed model catalog')
            return response.value
          }
          // RemoteResult is normally {ok:false,error}; tolerate a direct catalog
          // returned by a test double or a newer transport without hiding errors.
          if (response && typeof response === 'object' && Array.isArray(response.groups) && response.default) return response
          throw new Error(errorText(response?.error ?? response, t('error.unknown')))
        }).then((catalog) => {
          if (disposed || modelRequest !== request) return
          modelCatalog = catalog
          modelRequest = null
          modelStatus = 'ready'
          update({ modelStatus: 'ready', modelError: null })
          return catalog
        }, (error) => {
          if (disposed || modelRequest !== request) return
          modelRequest = null
          modelStatus = 'error'
          update({ modelStatus: 'error', modelError: errorText(error, t('error.unknown')) })
          return undefined
        })
        modelRequest = request
        return request
      }

      /** The route this unsent ask will use. A recovered draft keeps its original frozen model. */
      function modelFor(view) {
        if (!view) return null
        if (view.firstSent || view.model) return view.model ?? null
        return modelStatus === 'ready' ? describeModel(modelCatalog) : null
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
            view: { ...current, submitting: false, error: t('error.open', { message: errorText(error, t('error.unknown')) }), payload: null },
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
        // The native model picker can change the default while this plugin
        // stays loaded; do not keep showing the first catalog it ever read.
        void loadModelCatalog()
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

      function retryModels() {
        if (disposed || modelStatus === 'loading') return
        modelRequest = null
        modelCatalog = null
        void loadModelCatalog()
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
              view: { ...view, error: t('error.open', { message: errorText(error, t('error.unknown')) }) },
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
          update({ open: true, view: { ...view, error: t('error.open', { message: errorText(error, t('error.unknown')) }) } })
        }
      }

      function getWindowPosition() { return windowPosition }

      function setWindowPosition(position) {
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return
        windowPosition = { x: position.x, y: position.y }
        savePreferences()
      }

      function toggleHistory() {
        if (disposed) return
        sideHistoryOpen = !sideHistoryOpen
        update({ historyOpen: sideHistoryOpen })
        savePreferences()
      }

      /** Switch the side pane to an owned, live Session without creating or sending anything. */
      function openRecord(sessionId) {
        if (disposed || typeof sessionId !== 'string' || sessionId === '') return
        const active = state.view
        if (active?.submitting) { showNotice(t('error.busy')); return }
        if (isDirty(active)) { showNotice(t('historyPanel.draftNotice')); return }
        if (active?.firstSent && active.sessionId === sessionId && reference?.sessionId === sessionId) return
        const row = ctx.sessions.list.getSnapshot().byId?.[sessionId]
        const rec = records.find(item => item.sessionId === sessionId)
        if (!row || !rec || row.blank || row.parentId || row.removed === true) {
          showNotice(t('error.sessionMissing'))
          return
        }
        const title = row.title || rec.title || row.displayTitle || sessionId
        const key = ++askSeq
        releaseReference()
        update({
          open: true, pendingAsk: null, notice: null,
          view: {
            key, sessionId, firstSent: true, sourceSessionId: null, sourceTitle: null,
            quote: '', draft: '', includeHistory: false, submitting: false, error: null, payload: null,
            model: storedModel(rec.model),
          },
        })
        try { ensureReference(sessionId) } catch (error) {
          update({ view: { ...state.view, error: t('error.open', { message: errorText(error, t('error.unknown')) }) } })
          return
        }
        rememberSession(sessionId, { title })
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
            else if (response && response.ok === false) throw new Error(errorText(response.error, t('error.unknown')))
            else if (response && Array.isArray(response.records)) page = response
            else throw new Error(t('history.badPage'))
            if (!page || !Array.isArray(page.records) || typeof page.hasMore !== 'boolean') {
              throw new Error(t('history.badPage'))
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
            if (records.length === 0) throw new Error(t('history.paginationEnded'))
            const seqs = records.map(record => (record?.event ?? record)?.seq).filter(Number.isSafeInteger)
            if (seqs.length === 0) throw new Error(t('history.paginationNoPositions'))
            const next = Math.min(...seqs)
            if (next <= 0 || (beforeSeq !== undefined && next >= beforeSeq)) throw new Error(t('history.paginationStalled'))
            beforeSeq = next
            pages += 1
            if (pages > 2000) throw new Error(t('history.paginationTooLong'))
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

      async function deliverFirst(key, sessionId, payload, question, model = null) {
        let binding
        try {
          const ref = ensureReference(sessionId)
          await ref.ready
          if (disposed || !state.view || state.view.key !== key) return
          binding = ctx.sessions.binding(sessionId)
          if (!binding) throw new Error(t('error.sessionMissing'))
        } catch (error) {
          failView(key, t('error.open', { message: errorText(error, t('error.unknown')) }), { sessionId, payload: null })
          return
        }
        let finalTitle = makeTitle(question, t('session.titlePrefix'))
        try {
          const renamed = await binding.session.rename(finalTitle)
          if (renamed && renamed.ok === true && typeof renamed.value?.title === 'string' && renamed.value.title.trim() !== '') {
            finalTitle = renamed.value.title
          }
        } catch (_) { /* title is cosmetic; an automatic title may still arrive */ }
        let result
        try {
          result = await binding.session.prompt([{ type: 'text', text: payload }], 'queue')
        } catch (error) {
          // Keep the created Session, but discard the composed payload: if
          // the user edits the question before retrying, the retry must use
          // the edited text and a fresh history snapshot, not a stale prompt.
          failView(key, t('error.send', { message: errorText(error, t('error.unknown')) }), { sessionId, payload: null })
          return
        }
        if (!result || result.ok !== true) {
          failView(key, t('error.send', { message: errorText(result?.error, t('error.unknown')) }), { sessionId, payload: null })
          return
        }
        if (disposed) return
        const current = state.view
        const selected = storedModel(model)
        // Record ownership only after Host acceptance. Before this point it
        // is an unsent draft, not a historical ask; source labels belong to
        // the opted-in prompt alone and are never part of this registry.
        rememberSession(sessionId, { title: finalTitle, ...(selected ? { model: selected } : {}) })
        if (current && current.key === key) {
          update({
            view: { ...current, sessionId, model: selected, firstSent: true, submitting: false, draft: '', error: null, payload: null },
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
        update({ view: { ...view, submitting: true, error: null } })
        // Resolve the live default again at send time, not only when the
        // draft opened. DSH resolves the new Session's unrecorded selection
        // from the same default; the displayed value is never sent as text.
        await loadModelCatalog(true)
        if (disposed || !state.view || state.view.key !== key) return
        const model = modelStatus === 'ready' ? describeModel(modelCatalog) : null
        update({ view: { ...state.view, model } })
        if (view.sessionId && view.payload) {
          await deliverFirst(key, view.sessionId, view.payload, question, model)
          return
        }
        let historyText = null
        if (view.includeHistory && view.sourceSessionId) {
          try {
            const records = await fetchSourceRecords(view.sourceSessionId)
            const turns = extractDialogue(records)
            historyText = formatDialogueContext(turns, { user: t('history.user'), assistant: t('history.assistant'), intro: t('history.intro') })
          } catch (error) {
            failView(key, t('error.history', { message: errorText(error, t('error.unknown')) }), { payload: null })
            return
          }
        }
        if (disposed || !state.view || state.view.key !== key) return
        const payload = state.view.payload || buildFirstPrompt({ quote: view.quote, question, historyText })
        let sessionId = state.view.sessionId
        if (!sessionId) {
          // Never fall back to a blank ungrouped create when the dedicated
          // Workspace is missing. The Host attaches this Session to the group.
          const workspace = await workspaceForSend()
          if (disposed || !state.view || state.view.key !== key) return
          if (!workspace) {
            failView(key, t('error.group'), { payload: null })
            return
          }
          try {
            sessionId = await ctx.sessions.create({ workspaceId: workspace.workspaceId })
          } catch (error) {
            failView(key, t('error.create', { message: errorText(error, t('error.unknown')) }), { payload: null })
            return
          }
          if (disposed || !state.view || state.view.key !== key) return
          update({ view: { ...state.view, sessionId, payload, model } })
        }
        await deliverFirst(key, sessionId, payload, question, model)
      }

      function dispose() {
        if (disposed) return
        disposed = true
        if (noticeTimer !== null) { window.clearTimeout(noticeTimer); noticeTimer = null }
        for (const aborter of aborts) { try { aborter.abort() } catch (_) {} }
        aborts.clear()
        if (listUnsubscribe) { try { listUnsubscribe() } catch (_) {} listUnsubscribe = null }
        if (workspaceWaiting) workspaceWaiting.cancel()
        releaseReference()
        listeners.clear()
      }

      return {
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        getSnapshot: () => state,
        getReference: () => reference,
        getPrefs: () => ({ includeHistory: historyPref }),
        start() {
          if (disposed || listUnsubscribe) return
          try { listUnsubscribe = ctx.sessions.list.subscribe(sessionListChanged) || null } catch (_) {}
          sessionListChanged()
        },
        reloadModels: loadModelCatalog,
        retryModels,
        getModelFor: modelFor,
        toggleHistory,
        openRecord,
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
      if (kind === 'chevron') {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M6.15 3.8L10.35 8l-4.2 4.2', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
      }
      if (kind === 'history') {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M2.6 3.3h10.8v9.4H2.6zM6.2 3.4v9.2M8.3 6.1h3.1M8.3 8.4h3.1M8.3 10.7h2.2', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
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
              title: t('composer.hint'),
              'aria-label': view.quote ? t('draft.placeholderWithQuote') : t('draft.placeholderGeneral'),
              onChange: (event) => controller.setDraft(event.target.value), onKeyDown, spellCheck: false,
            }),
            h('div', { className: 'sa-inputFoot' },
              h(ModelInline, { view, controller, t }),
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

    /**
     * Read-only target metadata beside the draft's Send button. The native
     * follow-up composer owns its own model selector; this summary is only
     * for the plugin-drawn first ask, and is never sent as part of its text.
     */
    function ModelInline({ view, controller, t }) {
      const snap = useSideAsk(controller)
      const info = controller.getModelFor(view)
      if (info) {
        return h('div', { className: 'sa-modelInline', role: 'group', 'aria-label': t('model.summaryAria') },
          h('span', { className: 'sa-modelField' },
            h('span', { className: 'sa-modelLabel' }, t('model.currentModel')),
            h('span', { className: 'sa-modelValue', 'data-sideask-model': info.modelName, title: info.providerName ? `${info.providerName} / ${info.modelName}` : info.modelName }, info.modelName),
          ),
          h('span', { className: 'sa-modelField' },
            h('span', { className: 'sa-modelLabel' }, t('model.currentEffort')),
            h('span', { className: 'sa-modelValue', 'data-effort': info.effortName ? 'true' : undefined, 'data-sideask-effort': info.effortId ?? '', 'data-reasoning': String(info.reasoningAvailable) }, formatModelEffort(info, t)),
          ),
        )
      }
      // Ready with no valid default is just as unavailable as a failed read.
      if (snap.modelStatus === 'error' || snap.modelStatus === 'ready') {
        return h('div', { className: 'sa-modelInline sa-modelError', role: 'status' },
          h('span', null, t('model.unavailable')),
          h('button', { type: 'button', className: 'sa-modelRetry', onClick: () => controller.retryModels() }, t('model.retry')),
        )
      }
      return h('div', { className: 'sa-modelInline sa-modelLoading', role: 'status', 'aria-live': 'polite' },
        snap.modelStatus === 'loading' ? h('span', { className: 'sa-spinner' }) : null, t('model.loading'),
      )
    }

    /** Plugin-owned history, physically inside the floating window, not a main-area page. */
    function HistorySidebar({ controller, t }) {
      const snap = useSideAsk(controller)
      const rows = snap.historyRows ?? []
      const loading = rows.length === 0 && snap.historyPhase === 'pending'
      const activeId = snap.view?.firstSent ? snap.view.sessionId : null
      return h('aside', {
        className: 'sa-sidebar', id: 'sideask-history-sidebar', 'aria-label': t('historyPanel.title'), 'data-sideask-history': '',
      },
        h('div', { className: 'sa-sidebarHead' },
          h('h2', { className: 'sa-sidebarTitle' }, t('historyPanel.title')),
          !loading ? h('span', { className: 'sa-historyCount', 'aria-label': t('historyPanel.count', { count: rows.length }) }, t('historyPanel.count', { count: rows.length })) : null,
          h('button', {
            type: 'button', className: 'sa-iconBtn', 'aria-label': t('historyPanel.close'), title: t('historyPanel.close'),
            onClick: () => controller.toggleHistory(),
          }, h(SmallIcon, { kind: 'close', size: 13 })),
        ),
        loading ? h('div', { className: 'sa-historyLoading', role: 'status' }, t('historyPanel.loading')) : null,
        !loading && rows.length === 0 ? h('div', { className: 'sa-historyEmpty' },
          h('span', { className: 'sa-historyEmptyMark' }, h(SideAskMark, { size: 26 })),
          h('h3', { className: 'sa-historyEmptyTitle' }, t('historyPanel.emptyTitle')),
          h('p', { className: 'sa-historyEmptyBody' }, t('historyPanel.emptyBody')),
        ) : null,
        rows.length > 0 ? h('div', { className: 'sa-historyList', role: 'list', 'aria-label': t('historyPanel.title') },
          rows.map(row => {
            const current = row.sessionId === activeId
            return h('div', { key: row.sessionId, role: 'listitem', className: 'sa-historyEntry' },
              h('button', {
                type: 'button', className: 'sa-historyItem', 'data-sideask-history-row': row.sessionId,
                'data-current': current ? 'true' : undefined, 'aria-current': current ? 'true' : undefined,
                title: row.title, onClick: () => controller.openRecord(row.sessionId),
              },
              h('span', { className: 'sa-historyItemTitle' }, row.shortTitle),
              row.model ? h('span', { className: 'sa-historyMeta' },
                h('span', { className: 'sa-historyChip', 'data-kind': 'model', title: row.model.providerName || row.model.providerId }, row.model.modelName),
                h('span', { className: 'sa-historyChip', 'data-kind': 'effort' }, formatModelEffort(row.model, t)),
              ) : h('span', { className: 'sa-historyMeta' }, t('historyPanel.modelUnknown')),
              current ? h('span', { className: 'sa-historyCurrent' }, t('historyPanel.current')) : null,
              )
            )
          }),
        ) : null,
      )
    }

    function useViewportClamp(viewport, initialPos, controller, historyOpen = false) {
      const [pos, setPos] = useState(initialPos)
      const metrics = useMemo(() => {
        const vw = Math.max(320, Number.isFinite(viewport?.width) ? viewport.width : 1280)
        const vh = Math.max(320, Number.isFinite(viewport?.height) ? viewport.height : 800)
        const width = Math.min(historyOpen ? 800 : 640, Math.max(300, Math.floor(vw - 24)))
        const height = Math.min(760, Math.max(360, Math.floor(vh - 84)))
        const maxX = Math.max(8, vw - width - 8)
        const maxY = Math.max(8, vh - height - 8)
        const defaultPos = {
          x: vw >= 1000 ? Math.max(12, vw - width - 24) : Math.max(8, Math.floor((vw - width) / 2)),
          y: Math.min(64, maxY),
        }
        return { width, height, maxX, maxY, defaultPos }
      }, [viewport.width, viewport.height, historyOpen])
      const actual = pos ? { x: clamp(pos.x, 8, metrics.maxX), y: clamp(pos.y, 8, metrics.maxY) } : metrics.defaultPos
      return { actual, setPos, metrics }
    }

    function SideAskWindow({ controller, props }) {
      const { useDocumentPortal, useDocumentViewport, useShortcutKeys, renderFactorySlot, SessionProvider, t } = props
      const snap = useSideAsk(controller)
      const viewport = useDocumentViewport()
      const keys = useShortcutKeys(value => value)
      const DocumentPortal = useDocumentPortal()
      const historyOpen = snap.historyOpen !== false
      const { actual, setPos, metrics } = useViewportClamp(viewport, controller.getWindowPosition(), controller, historyOpen)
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
          'data-history': historyOpen ? 'true' : 'false',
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
          h('button', {
            type: 'button', className: 'sa-iconBtn sa-historyToggle', 'aria-expanded': historyOpen,
            'aria-controls': 'sideask-history-sidebar', 'aria-label': t('historyPanel.toggle'), title: t('historyPanel.toggle'),
            onClick: () => controller.toggleHistory(),
          }, h(SmallIcon, { kind: 'history', size: 16 })),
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
        h('div', { className: 'sa-workspace' },
          historyOpen ? h(HistorySidebar, { controller, t }) : null,
          h('div', { className: 'sa-content' }, body),
        ),
      ))
    }

    // ---------------------------------------------------------------------
    // Host-facing registration.
    // ---------------------------------------------------------------------
    const inject = ['slots', 'locale', 'sessions', 'shortcuts', 'remote', 'remote.session', 'remote.models', 'workspaces']

    function apply(ctx) {
      const controller = createController(ctx)
      const t = ctx.locale.bind(NS)
      ctx.effect(() => installStyles(document), 'sideask: styles')
      ctx.effect(() => { controller.start(); return () => controller.dispose() }, 'sideask: controller')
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
        describeModel, storedModel, formatModelEffort, sideAskHistory, findSideAskWorkspace, createController, zh, en,
      },
    }
  },
})
