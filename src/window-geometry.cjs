// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
// Window geometry uses DSH's document viewport in CSS pixels. A Desktop page
// may reserve a top strip for the native caption (published by the root as
// `top`); normal and maximized bounds both stay below it. We never change the
// Host Desktop's native window bounds or inspect another component's DOM.
const WINDOW_MARGIN = 8
const MIN_WINDOW_WIDTH = 300
const MIN_WINDOW_HEIGHT = 300
const DEFAULT_WIDTH_WITH_HISTORY = 800
const DEFAULT_WIDTH_WITHOUT_HISTORY = 640
const DEFAULT_MAX_HEIGHT = 760
const DEFAULT_MIN_HEIGHT = 360
// Clockwise from the top edge; combinations are diagonal corners.
const RESIZE_DIRECTIONS = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw']
const LAUNCHER_FALLBACK_INSET = 24

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A saved normal-window rectangle, validated without requiring a live viewport. */
function validWindowBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return false
  return ['x', 'y', 'width', 'height'].every(key => finiteNumber(bounds[key]))
    && bounds.width > 0 && bounds.height > 0
}

function viewportBounds(viewport) {
  const height = finiteNumber(viewport?.height) && viewport.height > 0 ? viewport.height : 800
  return {
    width: finiteNumber(viewport?.width) && viewport.width > 0 ? viewport.width : 1280,
    height,
    top: finiteNumber(viewport?.top) ? Math.min(Math.max(viewport.top, 0), Math.max(0, height - 1)) : 0,
  }
}

/**
 * Default normal window, retaining the v0.3 defaults when history is opened or
 * closed before the user chooses a size. Width and height never overflow the
 * viewport, including narrow/mobile layouts.
 */
function defaultWindowBounds(viewport, historyOpen = true, legacyPosition = null) {
  const { width: vw, height: vh, top } = viewportBounds(viewport)
  const topEdge = top + WINDOW_MARGIN
  const bottomEdge = Math.max(topEdge + 1, vh - WINDOW_MARGIN)
  const availableWidth = Math.max(1, vw - WINDOW_MARGIN * 2)
  const availableHeight = bottomEdge - topEdge
  const minWidth = Math.min(MIN_WINDOW_WIDTH, availableWidth)
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, availableHeight)
  const cap = historyOpen ? DEFAULT_WIDTH_WITH_HISTORY : DEFAULT_WIDTH_WITHOUT_HISTORY
  const desiredWidth = Math.min(cap, Math.max(minWidth, vw - 24))
  const width = Math.min(availableWidth, Math.max(minWidth, desiredWidth))
  const desiredHeight = Math.min(DEFAULT_MAX_HEIGHT, Math.max(DEFAULT_MIN_HEIGHT, vh - 84))
  const height = Math.min(availableHeight, Math.max(minHeight, desiredHeight))
  const maxX = Math.max(WINDOW_MARGIN, vw - width - WINDOW_MARGIN)
  const maxY = Math.max(topEdge, bottomEdge - height)
  const defaultX = vw >= 1000 ? Math.max(12, vw - width - 24) : Math.max(WINDOW_MARGIN, Math.floor((vw - width) / 2))
  const defaultY = Math.max(topEdge, Math.min(64, maxY))
  if (finiteNumber(legacyPosition?.x) && finiteNumber(legacyPosition?.y)) {
    return {
      x: Math.min(Math.max(legacyPosition.x, WINDOW_MARGIN), maxX),
      y: Math.min(Math.max(legacyPosition.y, topEdge), maxY), width, height,
    }
  }
  return { x: defaultX, y: defaultY, width, height }
}

/** Clamp a preferred normal rectangle to the current viewport without changing user state. */
function fitWindowBounds(preferred, viewport) {
  const { width: vw, height: vh, top } = viewportBounds(viewport)
  if (!validWindowBounds(preferred)) return defaultWindowBounds(viewport, true)
  const topEdge = top + WINDOW_MARGIN
  const bottomEdge = Math.max(topEdge + 1, vh - WINDOW_MARGIN)
  const availableWidth = Math.max(1, vw - WINDOW_MARGIN * 2)
  const availableHeight = bottomEdge - topEdge
  const minWidth = Math.min(MIN_WINDOW_WIDTH, availableWidth)
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, availableHeight)
  const width = Math.min(availableWidth, Math.max(minWidth, preferred.width))
  const height = Math.min(availableHeight, Math.max(minHeight, preferred.height))
  const maxX = Math.max(WINDOW_MARGIN, vw - width - WINDOW_MARGIN)
  const maxY = Math.max(topEdge, bottomEdge - height)
  return {
    x: Math.min(Math.max(preferred.x, WINDOW_MARGIN), maxX),
    y: Math.min(Math.max(preferred.y, topEdge), maxY), width, height,
  }
}

/** Move a normal-sized window by a total pointer delta, keeping it reachable. */
function moveWindowBounds(start, deltaX, deltaY, viewport) {
  return fitWindowBounds({ ...start, x: start.x + deltaX, y: start.y + deltaY }, viewport)
}

/**
 * Resize from one edge/corner using the total delta since pointer-down. The
 * opposite edge/corner stays fixed unless constrained by the viewport/minimum.
 */
function resizeWindowBounds(start, direction, deltaX, deltaY, viewport) {
  if (!validWindowBounds(start) || !RESIZE_DIRECTIONS.includes(direction)) return fitWindowBounds(start, viewport)
  const { width: vw, height: vh, top } = viewportBounds(viewport)
  const margin = WINDOW_MARGIN
  const base = fitWindowBounds(start, viewport)
  const topEdge = top + margin
  const bottomEdge = Math.max(topEdge + 1, vh - margin)
  const availableWidth = Math.max(1, vw - margin * 2)
  const availableHeight = bottomEdge - topEdge
  const minWidth = Math.min(MIN_WINDOW_WIDTH, availableWidth)
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, availableHeight)
  let left = base.x
  let upper = base.y
  let right = base.x + base.width
  let bottom = base.y + base.height
  if (direction.includes('w')) left = Math.min(Math.max(left + deltaX, margin), Math.max(margin, right - minWidth))
  if (direction.includes('e')) right = Math.max(Math.min(right + deltaX, Math.max(left + minWidth, vw - margin)), left + minWidth)
  if (direction.includes('n')) upper = Math.min(Math.max(upper + deltaY, topEdge), Math.max(topEdge, bottom - minHeight))
  if (direction.includes('s')) bottom = Math.max(Math.min(bottom + deltaY, Math.max(upper + minHeight, bottomEdge)), upper + minHeight)
  return { x: left, y: upper, width: right - left, height: bottom - upper }
}

/**
 * Maximize fills the available DSH page area below any Desktop caption/status
 * bar. Without reserved chrome (browser hosting, or Desktop fullscreen), top
 * is zero and this remains the complete rendered document viewport.
 */
function maximizedWindowBounds(viewport) {
  const { width, height, top } = viewportBounds(viewport)
  return { x: 0, y: top, width, height: height - top }
}

/**
 * A CSS rectangle only. The footer button reports its own painted bounds; we
 * never inspect or change the native sidebar DOM. Width and height can be zero
 * while a collapsed rail is fading or a display is unavailable.
 */
function launcherAnchor(rect, viewport) {
  const { width: vw, height: vh } = viewportBounds(viewport)
  const usable = rect && finiteNumber(rect.left) && finiteNumber(rect.top) && rect.width > 0 && rect.height > 0
  if (!usable) return { x: Math.min(LAUNCHER_FALLBACK_INSET, Math.max(0, vw)), y: Math.max(0, vh - LAUNCHER_FALLBACK_INSET) }
  // Keep a stale hidden/collapsed anchor from aiming outside the actual page.
  const left = clamp(rect.left, 0, vw)
  const top = clamp(rect.top, 0, vh)
  return {
    x: clamp(left + clamp(rect.width, 0, Math.max(0, vw - left)) / 2, 0, vw),
    y: clamp(top + clamp(rect.height, 0, Math.max(0, vh - top)) / 2, 0, vh),
  }
}

/** Compute a window-space shrink transform toward the footer center without depending on layout measurement. */
function closeTransform(bounds, anchor, viewport) {
  const { width: vw, height: vh } = viewportBounds(viewport)
  const width = Math.max(1, bounds.width), height = Math.max(1, bounds.height)
  // `measureLauncher` returns a page-space point ({x,y}). For convenience the
  // pure helper also accepts raw DOMRect-like bounds ({left,top,width,height}).
  const point = anchor && finiteNumber(anchor.x) && finiteNumber(anchor.y) && anchor.width === undefined
    ? { x: clamp(anchor.x, 0, vw), y: clamp(anchor.y, 0, vh) }
    : launcherAnchor(anchor, { width: vw, height: vh })
  // Finish as a roughly 18 CSS-pixel tile at the launcher's centre.
  const scale = Math.min(1, 18 / Math.max(width, height))
  const centerX = bounds.x + width / 2, centerY = bounds.y + height / 2
  return { tx: point.x - centerX, ty: point.y - centerY, scale }
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

module.exports = {
  WINDOW_MARGIN, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, RESIZE_DIRECTIONS,
  validWindowBounds, viewportBounds, defaultWindowBounds, fitWindowBounds,
  moveWindowBounds, resizeWindowBounds, maximizedWindowBounds,
  launcherAnchor, closeTransform,
}
