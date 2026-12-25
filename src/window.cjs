// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { useEffect, useRef, useState, h } = require('./react.cjs')
const { ErrorNote, SmallIcon, SideAskMark, useSideAsk } = require('./ui-kit.cjs')
const { DraftPanel, GuidePanel } = require('./draft.cjs')
const { HistorySidebar } = require('./history-panel.cjs')
const { measureLauncher } = require('./launcher.cjs')
const { desktopTopInset, followDesktopTopInset } = require('./desktop-inset.cjs')
const { closeWithCue } = require('./ui-motion.cjs')
const {
  RESIZE_DIRECTIONS, defaultWindowBounds, fitWindowBounds, moveWindowBounds, resizeWindowBounds,
  maximizedWindowBounds, closeTransform,
} = require('./window-geometry.cjs')

/** Normal rectangle is user-owned; maximize fills the usable DSH page viewport below Desktop chrome. */
function useWindowFrame(viewport, controller, historyOpen, maximized) {
  const [preview, setPreview] = useState(null)
  const saved = controller.getWindowState()
  const normal = saved.bounds ? fitWindowBounds(saved.bounds, viewport) : defaultWindowBounds(viewport, historyOpen, saved.position)
  const actual = maximized ? maximizedWindowBounds(viewport) : preview?.bounds ?? normal
  return { actual, normal, preview, setPreview }
}

/** Subscribe to the root markers DSH Desktop changes on caption/fullscreen updates. */
function useDesktopTopInset() {
  const read = () => desktopTopInset(typeof document === 'undefined' ? null : document)
  const [top, setTop] = useState(read)
  useEffect(() => followDesktopTopInset(typeof document === 'undefined' ? null : document, setTop), [])
  return top
}

function SideAskWindow({ controller, props }) {
  const { useDocumentPortal, useDocumentViewport, useShortcutKeys, renderFactorySlot, SessionProvider, t } = props
  const snap = useSideAsk(controller)
  const viewport = useDocumentViewport()
  const topInset = useDesktopTopInset()
  // Geometry works in the DSH page area below the Desktop caption bar when one
  // is present. The shrink anchor still uses raw document coordinates.
  const area = { width: viewport.width, height: viewport.height, top: topInset }
  const keys = useShortcutKeys(value => value)
  const DocumentPortal = useDocumentPortal()
  const historyOpen = snap.historyOpen !== false
  const maximized = snap.windowMaximized === true
  const open = snap.open === true
  const closing = snap.closing === true
  const { actual, preview, setPreview } = useWindowFrame(area, controller, historyOpen, maximized)
  const drag = useRef(null)
  const resizeGesture = useRef(null)
  const view = snap.view

  useEffect(() => {
    // Pointer capture normally delivers the terminal event even outside the
    // page. Also cancel a live gesture if this browser withdraws capture or
    // the window loses focus; a cancelled drag must not commit a stale frame.
    const cancelPreviewOnLoss = () => {
      if (!drag.current && !resizeGesture.current) return
      for (const held of [drag.current, resizeGesture.current]) {
        if (held?.target) { try { held.target.releasePointerCapture?.(held.id) } catch (_) {} }
      }
      drag.current = null
      resizeGesture.current = null
      setPreview(null)
    }
    window.addEventListener?.('blur', cancelPreviewOnLoss)
    return () => window.removeEventListener?.('blur', cancelPreviewOnLoss)
  }, [])

  useEffect(() => {
    // If controller-driven close/toggle begins during a pointer gesture, drop
    // its preview and release only this component's capture handle.
    if (open && !closing) return
    for (const held of [drag.current, resizeGesture.current]) {
      if (held?.target) { try { held.target.releasePointerCapture?.(held.id) } catch (_) {} }
    }
    drag.current = null
    resizeGesture.current = null
    setPreview(null)
  }, [open, closing])

  const beginMove = (event) => {
    if (closing || maximized || event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('button,a,input,textarea')) return
    drag.current = { id: event.pointerId, sx: event.clientX, sy: event.clientY, start: actual, last: actual, target: event.currentTarget }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_) {}
    event.preventDefault()
  }
  const move = (event) => {
    const held = drag.current
    if (!held || held.id !== event.pointerId) return
    if (event.pointerType === 'mouse' && event.buttons === 0) { finishMove(event, true); return }
    const next = moveWindowBounds(held.start, event.clientX - held.sx, event.clientY - held.sy, area)
    held.last = next
    setPreview({ kind: 'move', direction: null, bounds: next })
  }
  const finishMove = (event, commit) => {
    const held = drag.current
    if (!held || held.id !== event.pointerId) return
    drag.current = null
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch (_) {}
    setPreview(null)
    if (commit) controller.setWindowPosition({ x: held.last.x, y: held.last.y })
  }

  const beginResize = (direction, event) => {
    if (closing || maximized || event.button !== 0) return
    resizeGesture.current = { id: event.pointerId, direction, sx: event.clientX, sy: event.clientY, start: actual, last: actual, target: event.currentTarget }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_) {}
    event.preventDefault()
    event.stopPropagation()
  }
  const resizeMove = (event) => {
    const held = resizeGesture.current
    if (!held || held.id !== event.pointerId) return
    // Capture keeps moves flowing outside the window. If a mouse button was
    // released without a matching pointerup, commit the last frame rather than
    // leaving a stuck preview. Touch events do not expose buttons reliably.
    if (event.pointerType === 'mouse' && event.buttons === 0) { finishResize(event, true); return }
    const next = resizeWindowBounds(held.start, held.direction, event.clientX - held.sx, event.clientY - held.sy, area)
    held.last = next
    setPreview({ kind: 'resize', direction: held.direction, bounds: next })
  }
  const finishResize = (event, commit) => {
    const held = resizeGesture.current
    if (!held || held.id !== event.pointerId) return
    resizeGesture.current = null
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch (_) {}
    setPreview(null)
    if (commit) controller.setWindowBounds(held.last)
  }

  if (!snap.open) return null
  // History uses its overlay drawer on a narrow page or once the user has
  // deliberately made the floating window itself too narrow for two columns.
  const mobile = viewport.width < 680 || actual.width < 560
  // measureLauncher reads only our footer button's rectangle and resolves it
  // to a viewport-clamped point. closeTransform aims the painted shrink there.
  const collapse = closing ? closeTransform(actual, measureLauncher(viewport), viewport) : null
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
  const style = {
    left: `${actual.x}px`, top: `${actual.y}px`, width: `${actual.width}px`, height: `${actual.height}px`,
    ...(collapse ? { '--sa-close-x': `${collapse.tx}px`, '--sa-close-y': `${collapse.ty}px`, '--sa-close-scale': String(collapse.scale) } : {}),
  }
  return h(DocumentPortal, null,
    h('section', {
      className: 'sa-window', role: 'dialog', 'aria-label': `${t('brand.name')} · ${t('brand.badge')}`, 'aria-modal': false,
      'aria-busy': closing ? 'true' : undefined,
      inert: closing ? true : undefined,
      'data-mobile': mobile ? 'true' : undefined,
      'data-history': historyOpen ? 'true' : 'false',
      'data-maximized': maximized ? 'true' : undefined,
      'data-compact': actual.width < 520 ? 'true' : undefined,
      'data-closing': closing ? 'true' : undefined,
      'data-resizing': preview?.kind === 'resize' ? preview.direction : undefined,
      'data-sideask-window': '', 'data-sideask-state': !view ? 'guide' : view.firstSent ? 'active' : 'draft',
      style,
    },
    h('header', {
      className: 'sa-head', onPointerDown: beginMove, onPointerMove: move, onPointerUp: event => finishMove(event, true), onPointerCancel: event => finishMove(event, false),
    },
    h('span', { className: 'sa-headMark' }, h(SideAskMark, { size: 26 })),
    h('div', { className: 'sa-headTitle' },
      h('div', { className: 'sa-titleRow' }, h('span', { className: 'sa-brandTitle' }, t('brand.name')), h('span', { className: 'sa-badge' }, t('brand.badge'))),
      h('div', { className: 'sa-subtitle', title: sourceLine }, sourceLine),
    ),
    h('div', { className: 'sa-headActions' },
      h('button', {
        type: 'button', className: 'sa-iconBtn sa-historyToggle', 'aria-expanded': historyOpen, disabled: closing,
        'aria-controls': 'sideask-history-sidebar', 'aria-label': t('historyPanel.toggle'), title: t('historyPanel.toggle'),
        onClick: () => controller.toggleHistory(),
      }, h(SmallIcon, { kind: 'history', size: 16 })),
      view ? h('button', {
        type: 'button', className: 'sa-ghostBtn', disabled: view.submitting || closing,
        title: t('header.newAskTitle'), onClick: () => controller.startFresh(),
      }, t('header.newAsk')) : null,
      h('button', {
        type: 'button', className: 'sa-iconBtn sa-maximizeToggle', disabled: closing,
        'aria-label': t(maximized ? 'header.restore' : 'header.maximize'), 'aria-pressed': maximized,
        title: t(maximized ? 'header.restore' : 'header.maximize'),
        'data-sideask-maximize': '', onClick: () => { if (!closing && !drag.current && !resizeGesture.current) controller.toggleWindowMaximized(actual) },
      }, h(SmallIcon, { kind: maximized ? 'restore' : 'maximize', size: 16 })),
      h('button', {
        type: 'button', className: 'sa-iconBtn sa-closeBtn', 'aria-label': t('header.close'), title: t('header.closeTitle'), disabled: closing,
        onClick: () => closeWithCue(controller),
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
    maximized ? null : RESIZE_DIRECTIONS.map(direction => h('div', {
      key: direction, role: 'presentation', 'aria-hidden': true,
      className: `sa-resize sa-resize-${direction}`, 'data-sideask-resize': direction, title: t('window.resize'),
      onPointerDown: event => beginResize(direction, event), onPointerMove: resizeMove,
      onPointerUp: event => finishResize(event, true), onPointerCancel: event => finishResize(event, false),
    })),
  ))
}

module.exports = { SideAskWindow, useWindowFrame, useDesktopTopInset }
