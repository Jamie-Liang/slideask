// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { NS, STORAGE_KEY, REGISTRY_KEY, WORKSPACE_WAIT_MS, PAGE_MESSAGES, CLOSE_CUE_MS } = require('./constants.cjs')
const { makeTitle, buildFirstPrompt, extractDialogue, formatDialogueContext, errorText } = require('./format.cjs')
const { describeModel, storedModel, findSideAskWorkspace, sideAskHistory } = require('./model-info.cjs')
const { validWindowBounds } = require('./window-geometry.cjs')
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
  let closeTimer = null
  let windowPosition = null
  let windowSize = null
  let windowMaximized = false
  const plainBounds = (bounds) => ({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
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
      if (validWindowBounds(stored.windowSize)) {
        windowSize = plainBounds(stored.windowSize)
        windowPosition = { x: windowSize.x, y: windowSize.y }
      } else if (Number.isFinite(stored.windowPosition?.x) && Number.isFinite(stored.windowPosition?.y)) {
        windowPosition = { x: stored.windowPosition.x, y: stored.windowPosition.y }
      }
      windowMaximized = typeof stored.windowMaximized === 'boolean' ? stored.windowMaximized : false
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
    open: false, closing: false, closeSeq: 0, view: null, pendingAsk: null, notice: null,
    windowMaximized,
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
    if (patch.closing === false) clearCloseTimer()
    state = { ...state, ...patch }
    if ('modelStatus' in patch) modelStatus = patch.modelStatus
    emit()
  }

  function clearCloseTimer() {
    if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null }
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
      // Always write the geometry fields from controller state. The component
      // holds a gesture preview separately, so intermediate pointer moves
      // never reach this function. Keeping the loaded fields in every save
      // (including history/toggle saves) avoids erasing the user's window.
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        includeHistory: historyPref,
        current,
        windowPosition: windowPosition ? { ...windowPosition } : null,
        windowSize: windowSize ? plainBounds(windowSize) : null,
        windowMaximized,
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
    update({ open: true, closing: false, windowMaximized, view, pendingAsk: null, notice: null })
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
      update({ open: true, closing: false, windowMaximized, pendingAsk: { kind: 'quote', sourceSessionId, quote } })
      return
    }
    beginAsk({ sourceSessionId, quote })
  }

  function startFresh() {
    if (disposed) return
    if (state.view?.submitting) { showNotice(t('error.busy')); return }
    const previous = state.view
    if (isDirty(previous)) {
      update({ open: true, closing: false, windowMaximized, notice: null, pendingAsk: { kind: 'fresh', sourceSessionId: previous?.sourceSessionId ?? null } })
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

  /** Hide immediately (sidebar launcher or plain programmatic toggle); no exit cue. */
  function dismiss() {
    if (disposed) return
    clearCloseTimer()
    if (!state.open) { if (state.closing) update({ closing: false }); return }
    // An in-flight prompt owns its reference until the Host accepts or
    // rejects it; releasing mid-call could abort a send the user already
    // committed. Once accepted, the answer continues Host-side regardless.
    if (!state.view?.submitting) releaseReference()
    update({ open: false, closing: false, pendingAsk: null, notice: null })
  }

  function setHistory(next) {
    const view = state.view
    if (!view || view.submitting || !view.sourceSessionId || (view.sessionId && view.firstSent)) return
    historyPref = Boolean(next)
    update({ view: { ...view, includeHistory: historyPref, payload: null, error: null } })
    savePreferences()
  }

  function close() {
    if (disposed) return
    if (!state.open) {
      if (state.closing) update({ closing: false })
      return
    }
    // Immediate hide. The header button and closing shortcut use beginClose().
    clearCloseTimer()
    if (!state.view?.submitting) releaseReference()
    update({ open: false, closing: false, closeSeq: state.closeSeq + 1, pendingAsk: null, notice: null })
  }

  /** Close button / closing shortcut: shrink non-interactively toward the launcher, then hide. */
  function beginClose() {
    if (disposed || state.closing) return
    if (!state.open) return
    if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null }
    update({ closing: true, pendingAsk: null })
    closeTimer = window.setTimeout(() => {
      closeTimer = null
      if (disposed || !state.open || !state.closing) return
      // The cue is over. For an in-flight prompt keep its reference until the
      // Host accepts or rejects it; deliverFirst/watchReference release it.
      if (!state.view?.submitting) releaseReference()
      update({ open: false, closing: false, closeSeq: state.closeSeq + 1, pendingAsk: null, notice: null })
    }, CLOSE_CUE_MS)
  }

  /** Open without losing a pending quote/fresh confirmation or an in-flight ask. */
  function reveal() {
    clearCloseTimer()
    const view = state.view
    if (state.pendingAsk) {
      update({ open: true, closing: false, windowMaximized, notice: null })
      return
    }
    if (isDirty(view) === 'busy') { update({ open: true, closing: false, windowMaximized, notice: null }); return }
    if (!view) { update({ open: true, closing: false, windowMaximized, notice: null }); return }
    if (view.sessionId && view.firstSent) {
      try {
        ensureReference(view.sessionId)
      } catch (error) {
        update({
          open: true, closing: false, windowMaximized, pendingAsk: null, notice: null,
          view: { ...view, error: t('error.open', { message: errorText(error, t('error.unknown')) }) },
        })
        return
      }
    }
    update({ open: true, closing: false, windowMaximized, pendingAsk: null, notice: null })
  }

  function toggle() {
    if (disposed) return
    // In the middle of the header's shrink cue, a shortcut/toggle cancels that
    // exit instead of asking to hide a window that is already leaving.
    if (state.closing) { update({ closing: false }); return }
    if (state.open) { dismiss(); return }
    reveal()
  }

  /** Footer launcher keeps its toggle behavior; during a close cue it cancels the exit. */
  function showFromLauncher() {
    if (disposed) return
    if (state.open) {
      // A launcher tap during the exit cue keeps the chat open instead of
      // letting the pending timer hide it immediately afterwards.
      if (state.closing) update({ closing: false })
      else dismiss()
      return
    }
    reveal()
  }

  function retryOpen() {
    if (disposed) return
    const view = state.view
    if (!view?.sessionId || !view.firstSent || view.submitting) return
    try {
      ensureReference(view.sessionId)
      update({ open: true, closing: false, windowMaximized, view: { ...view, error: null } })
    } catch (error) {
      update({ open: true, closing: false, windowMaximized, view: { ...view, error: t('error.open', { message: errorText(error, t('error.unknown')) }) } })
    }
  }

  function getWindowPosition() { return windowPosition }

  function setWindowPosition(position) {
    if (disposed || windowMaximized || !position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return
    windowPosition = { x: position.x, y: position.y }
    if (windowSize) windowSize = plainBounds({ ...windowSize, x: position.x, y: position.y })
    savePreferences()
  }

  function getWindowState() {
    return {
      bounds: windowSize ? plainBounds(windowSize) : null,
      position: windowPosition ? { ...windowPosition } : null,
      maximized: windowMaximized,
    }
  }

  /** Persist the final rectangle after a resize gesture, not every pointer move. */
  function setWindowBounds(bounds) {
    if (disposed || windowMaximized || !validWindowBounds(bounds)) return
    windowSize = plainBounds(bounds)
    windowPosition = { x: bounds.x, y: bounds.y }
    savePreferences()
  }

  function toggleWindowMaximized(normalBounds = null) {
    if (disposed) return
    if (!windowMaximized && validWindowBounds(normalBounds)) {
      // Capture the exact rectangle being maximized so Restore is independent
      // of later history visibility or viewport changes (subject to fit).
      windowSize = plainBounds(normalBounds)
      windowPosition = { x: normalBounds.x, y: normalBounds.y }
    }
    windowMaximized = !windowMaximized
    update({ windowMaximized })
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
      open: true, closing: false, windowMaximized, pendingAsk: null, notice: null,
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
    clearCloseTimer()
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
    dismiss,
    close,
    toggle,
    beginClose,
    reveal,
    showFromLauncher,
    retryOpen,
    showNotice,
    getWindowPosition,
    setWindowPosition,
    getWindowState,
    setWindowBounds,
    toggleWindowMaximized,
    dispose,
  }
}

module.exports = { createController }
