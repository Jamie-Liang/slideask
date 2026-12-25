// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
// DSH Desktop reserves its own caption/status strip at the top of the page.
// Read only the document-root markers and CSS variables DSH publishes for that
// reserved chrome. No component query, DOM mutation or hardcoded OS window API.
const WINDOWS_CAPTION_TOKEN = '--dsh-windows-titlebar-height'
const FRAME_CLEARANCE_TOKEN = '--dsh-frame-top-clearance'
const WINDOWS_CAPTION_FALLBACK = 40
const MACOS_CLEARANCE_FALLBACK = 48

function pixels(value) {
  if (typeof value !== 'string') return null
  const match = /^\s*(\d+(?:\.\d+)?)px\s*$/.exec(value)
  if (!match) return null
  const amount = Number(match[1])
  return Number.isFinite(amount) && amount >= 0 ? amount : null
}

/**
 * Returns the reserved top inset in CSS pixels for this rendered DSH page.
 * Web and non-Desktop hosts have no reserved root chrome and get 0.
 */
function desktopTopInset(doc) {
  const root = doc?.documentElement
  if (!root || typeof root.hasAttribute !== 'function') return 0
  let windows = false, macos = false, fullscreen = false
  try {
    fullscreen = root.hasAttribute('data-fullscreen')
    windows = !fullscreen && root.hasAttribute('data-windows-titlebar')
    macos = !fullscreen && !windows && typeof root.getAttribute === 'function' && root.getAttribute('data-platform') === 'darwin'
  } catch (_) { return 0 }
  // Desktop hides its caption in fullscreen; DSH's own overlay inset rule
  // likewise stops reserving the caption height there.
  if (!windows && !macos) return 0
  let computed = null
  try { computed = doc.defaultView?.getComputedStyle?.(root) ?? null } catch (_) { /* use the root inline variables */ }
  const read = (name) => {
    try {
      const resolved = computed?.getPropertyValue?.(name)
      if (typeof resolved === 'string' && resolved.trim() !== '') return resolved
      return root.style?.getPropertyValue?.(name)
    } catch (_) { return null }
  }
  const clearance = pixels(read(FRAME_CLEARANCE_TOKEN))
  if (clearance !== null) return clearance
  if (windows) return pixels(read(WINDOWS_CAPTION_TOKEN)) ?? WINDOWS_CAPTION_FALLBACK
  return MACOS_CLEARANCE_FALLBACK
}

/**
 * Watch the root attributes and window/viewport events that can change the
 * reserved inset. Returns a disposer. This still reads no other component or
 * page content; a resize is also a chance to resolve a stylesheet token that
 * became available after preload.
 */
function followDesktopTopInset(doc, onChange) {
  if (!doc) return () => {}
  const root = doc.documentElement
  const update = () => onChange(desktopTopInset(doc))
  update()
  const view = doc.defaultView ?? (typeof window === 'undefined' ? null : window)
  view?.addEventListener?.('resize', update)
  doc.addEventListener?.('fullscreenchange', update)
  let observer = null
  const Observer = view?.MutationObserver ?? (typeof window === 'undefined' ? null : window.MutationObserver)
  if (root && typeof Observer === 'function') {
    observer = new Observer(update)
    try { observer.observe(root, { attributes: true, attributeFilter: ['data-platform', 'data-windows-titlebar', 'data-fullscreen', 'style'] }) } catch (_) { observer = null }
  }
  return () => {
    view?.removeEventListener?.('resize', update)
    doc.removeEventListener?.('fullscreenchange', update)
    observer?.disconnect()
  }
}

module.exports = {
  WINDOWS_CAPTION_TOKEN, FRAME_CLEARANCE_TOKEN, WINDOWS_CAPTION_FALLBACK, MACOS_CLEARANCE_FALLBACK,
  desktopTopInset, followDesktopTopInset,
}
