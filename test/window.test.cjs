/** Pure window geometry and viewport contracts. No DOM/browser renderer. */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const geo = require(path.join(__dirname, '..', 'src', 'window-geometry.cjs'))

test('default normal bounds keep the existing layout defaults and stay reachable on narrow or live viewport changes', () => {
  assert.deepEqual(geo.defaultWindowBounds({ width: 1280, height: 800 }, true), { x: 456, y: 64, width: 800, height: 716 })
  assert.deepEqual(geo.defaultWindowBounds({ width: 1280, height: 800 }, false), { x: 616, y: 64, width: 640, height: 716 })
  // Migration from v0.3's position-only preference: keep its x, but use the
  // full chosen-height default and clamp its y into the current viewport.
  assert.deepEqual(geo.defaultWindowBounds({ width: 1280, height: 800 }, true, { x: 321, y: 123 }), { x: 321, y: 76, width: 800, height: 716 })
  assert.deepEqual(geo.defaultWindowBounds({ width: 1280, height: 900 }, true, { x: 321, y: 123 }), { x: 321, y: 123, width: 800, height: 760 })
  const narrow = geo.defaultWindowBounds({ width: 360, height: 600 }, true)
  assert.equal(narrow.width, 336)
  assert.equal(narrow.height, 516)
  assert.equal(narrow.x, 12)
  assert.equal(narrow.y, 64)
  assert.ok(narrow.x >= 8 && narrow.x + narrow.width <= 352)
  assert.deepEqual(geo.defaultWindowBounds({ width: 280, height: 220 }, false), { x: 8, y: 8, width: 264, height: 204 })
  assert.equal(geo.validWindowBounds({ x: 0, y: 0, width: 1, height: 1 }), true)
  assert.equal(geo.validWindowBounds({ x: 0, y: 0, width: 0, height: 100 }), false)
  assert.equal(geo.validWindowBounds({ x: 0, y: Number.NaN, width: 100, height: 100 }), false)
  assert.equal(geo.validWindowBounds(null), false)
})

test('fit does not mutate the preferred saved rectangle when the viewport later shrinks and grows', () => {
  const preferred = { x: 500, y: 100, width: 740, height: 600 }
  const smaller = geo.fitWindowBounds(preferred, { width: 700, height: 500 })
  assert.deepEqual(smaller, { x: 8, y: 8, width: 684, height: 484 })
  assert.deepEqual(preferred, { x: 500, y: 100, width: 740, height: 600 })
  assert.deepEqual(geo.fitWindowBounds(preferred, { width: 1280, height: 900 }), preferred)
  assert.deepEqual(geo.maximizedWindowBounds({ width: 1280, height: 800 }), { x: 0, y: 0, width: 1280, height: 800 })
  assert.deepEqual(geo.maximizedWindowBounds({ width: 413, height: 960 }), { x: 0, y: 0, width: 413, height: 960 })
})

test('moving keeps the chosen dimensions and clamps the entire window to the viewport', () => {
  const start = { x: 70, y: 50, width: 480, height: 420 }
  assert.deepEqual(geo.moveWindowBounds(start, 33, 46, { width: 1000, height: 720 }), { x: 103, y: 96, width: 480, height: 420 })
  assert.deepEqual(geo.moveWindowBounds(start, -400, -300, { width: 1000, height: 720 }), { x: 8, y: 8, width: 480, height: 420 })
  assert.deepEqual(geo.moveWindowBounds(start, 2000, 1500, { width: 1000, height: 720 }), { x: 512, y: 292, width: 480, height: 420 })
  const small = geo.moveWindowBounds(start, 700, 500, { width: 400, height: 300 })
  assert.equal(small.x + small.width, 392)
  assert.equal(small.y + small.height, 292)
})

test('all four edges resize independently while opposing edges remain anchored', () => {
  const start = { x: 100, y: 100, width: 600, height: 500 }
  const viewport = { width: 1200, height: 850 }
  const east = geo.resizeWindowBounds(start, 'e', 100, 999, viewport)
  assert.deepEqual(east, { x: 100, y: 100, width: 700, height: 500 })
  const west = geo.resizeWindowBounds(start, 'w', 60, -999, viewport)
  assert.deepEqual(west, { x: 160, y: 100, width: 540, height: 500 })
  assert.equal(west.x + west.width, start.x + start.width)
  const south = geo.resizeWindowBounds(start, 's', 999, 65, viewport)
  assert.deepEqual(south, { x: 100, y: 100, width: 600, height: 565 })
  const north = geo.resizeWindowBounds(start, 'n', -999, -30, viewport)
  assert.deepEqual(north, { x: 100, y: 70, width: 600, height: 530 })
  assert.equal(north.y + north.height, start.y + start.height)
})

test('diagonal corners resize both axes, respect minimum dimensions, and never escape the viewport', () => {
  const start = { x: 100, y: 100, width: 500, height: 400 }
  const viewport = { width: 1000, height: 700 }
  assert.deepEqual(geo.resizeWindowBounds(start, 'se', 90, 70, viewport), { x: 100, y: 100, width: 590, height: 470 })
  assert.deepEqual(geo.resizeWindowBounds(start, 'nw', 25, 35, viewport), { x: 125, y: 135, width: 475, height: 365 })
  assert.deepEqual(geo.resizeWindowBounds(start, 'ne', 30, 20, viewport), { x: 100, y: 120, width: 530, height: 380 })
  assert.deepEqual(geo.resizeWindowBounds(start, 'sw', 30, 20, viewport), { x: 130, y: 100, width: 470, height: 420 })
  for (const direction of geo.RESIZE_DIRECTIONS) {
    const tiny = geo.resizeWindowBounds(start, direction, direction.includes('w') ? 5000 : -5000, direction.includes('n') ? 5000 : -5000, viewport)
    assert.ok(tiny.width >= geo.MIN_WINDOW_WIDTH, `${direction} minimum width`)
    assert.ok(tiny.height >= geo.MIN_WINDOW_HEIGHT, `${direction} minimum height`)
    assert.ok(tiny.x >= 8 && tiny.y >= 8 && tiny.x + tiny.width <= 992 && tiny.y + tiny.height <= 692, `${direction} stays inside viewport`)
    const huge = geo.resizeWindowBounds(start, direction, direction.includes('w') ? -5000 : 5000, direction.includes('n') ? -5000 : 5000, viewport)
    assert.ok(huge.width >= geo.MIN_WINDOW_WIDTH && huge.height >= geo.MIN_WINDOW_HEIGHT)
    assert.ok(huge.x >= 8 && huge.y >= 8 && huge.x + huge.width <= 992 && huge.y + huge.height <= 692, `${direction} caps inside viewport`)
  }
  const unchanged = geo.resizeWindowBounds(start, 'invalid', 100, 100, viewport)
  assert.notEqual(unchanged, start, 'returns a fresh safe rectangle')
  assert.deepEqual(unchanged, start)
})

test('a narrow viewport can fit below normal minimums; restoring a saved large rectangle only clips the presentation', () => {
  const saved = { x: 400, y: 160, width: 780, height: 620 }
  const fitted = geo.fitWindowBounds(saved, { width: 300, height: 250 })
  assert.deepEqual(fitted, { x: 8, y: 8, width: 284, height: 234 })
  assert.ok(fitted.width >= 1 && fitted.height >= 1)
  assert.deepEqual(saved, { x: 400, y: 160, width: 780, height: 620 })
  const restored = geo.fitWindowBounds(saved, { width: 1280, height: 800 })
  assert.deepEqual(restored, saved)
})

test('close transform shrinks the actual painted window center precisely to the reported footer button center', () => {
  const anchor = { left: 15, top: 930, width: 180, height: 36 }
  const anchorCenter = geo.launcherAnchor(anchor, { width: 408, height: 1036 })
  assert.deepEqual(anchorCenter, { x: 105, y: 948 })
  const bounds = { x: 80, y: 60, width: 800, height: 716 }
  const motion = geo.closeTransform(bounds, anchor, { width: 408, height: 1036 })
  assert.ok(motion.tx < 0, 'moves left from a right-hand float toward the sidebar')
  assert.ok(motion.ty > 0, 'moves down toward sidebar foot')
  assert.equal(motion.scale, 0.0225)
  // CSS scales around the element's centre, then translates its origin. The
  // painted centre therefore travels by tx/ty and stays on the launcher.
  assert.ok(Math.abs(motion.tx + bounds.x + bounds.width / 2 - anchorCenter.x) < 1e-9, 'final center x is the launcher')
  assert.ok(Math.abs(motion.ty + bounds.y + bounds.height / 2 - anchorCenter.y) < 1e-9, 'final center y is the launcher')
  const railAnchor = geo.launcherAnchor({ left: 8, top: 930, width: 40, height: 36 }, { width: 408, height: 1036 })
  assert.deepEqual(railAnchor, { x: 28, y: 948 }, 'collapsed sidebar uses its smaller button bounds')
  const popupOutsideViewport = geo.closeTransform({ x: -500, y: -500, width: 800, height: 700 }, anchor, { width: 408, height: 1036 })
  assert.ok(Number.isFinite(popupOutsideViewport.tx) && Number.isFinite(popupOutsideViewport.ty))
  assert.deepEqual(geo.launcherAnchor(null, { width: 408, height: 1036 }), { x: 24, y: 1012 }, 'fallback remains inside the DSH viewport, near its lower left')
  assert.deepEqual(geo.launcherAnchor({ left: 0, top: 0, width: 0, height: 36 }, { width: 408, height: 1036 }), { x: 24, y: 1012 }, 'zero width means unavailable, not pointing to top-left')
})

test('maximize starts below the DSH Desktop caption/status bar and never overlaps its 40px or a dynamically published inset', () => {
  const desktop = { width: 1900, height: 1000, top: 40 }
  assert.deepEqual(geo.maximizedWindowBounds(desktop), { x: 0, y: 40, width: 1900, height: 960 })
  assert.deepEqual(geo.maximizedWindowBounds({ width: 1900, height: 1000, top: 52 }), { x: 0, y: 52, width: 1900, height: 948 })
  assert.deepEqual(geo.maximizedWindowBounds({ width: 1900, height: 1000, top: 0 }), { x: 0, y: 0, width: 1900, height: 1000 }, 'fullscreen/browser has no reserved inset')
  assert.deepEqual(geo.maximizedWindowBounds({ width: 408, height: 900, top: 40 }), { x: 0, y: 40, width: 408, height: 860 }, 'narrow Desktop uses the same safe top')
})

test('normal bounds, resize and movement clamp under Desktop chrome while preserving user dimensions after it shrinks or goes fullscreen', () => {
  const desktop = { width: 1900, height: 1000, top: 40 }
  const normal = geo.defaultWindowBounds(desktop, true)
  assert.equal(normal.y, 64, 'existing normal position already below the caption')
  assert.ok(normal.y >= 48 && normal.y + normal.height <= 1000 - 8)
  assert.deepEqual(geo.defaultWindowBounds(desktop, true, { x: 250, y: 12 }), { x: 250, y: 48, width: 800, height: 760 }, 'a v0.3 saved position can no longer push the normal window into Desktop chrome')
  const chosen = { x: 300, y: 160, width: 600, height: 520 }
  assert.deepEqual(geo.fitWindowBounds({ ...chosen, y: 10 }, desktop), { x: 300, y: 48, width: 600, height: 520 }, 'minimum normal top is caption + standard 8px gutter')
  assert.deepEqual(geo.moveWindowBounds(chosen, -999, -999, desktop), { x: 8, y: 48, width: 600, height: 520 })
  assert.deepEqual(geo.moveWindowBounds(chosen, 9999, 9999, desktop), { x: 1292, y: 472, width: 600, height: 520 })
  assert.deepEqual(geo.resizeWindowBounds(chosen, 'n', 0, -1000, desktop), { x: 300, y: 48, width: 600, height: 632 }, 'north resize stops below caption, bottom edge is fixed')
  assert.deepEqual(geo.resizeWindowBounds(chosen, 'nw', 1000, -1000, desktop), { x: 600, y: 48, width: 300, height: 632 })
  assert.deepEqual(geo.resizeWindowBounds(chosen, 'se', 5000, 5000, desktop), { x: 300, y: 160, width: 1592, height: 832 }, 'south-east can grow to the right and bottom viewport edges while retaining its original top/left')
  const fitted = geo.fitWindowBounds(chosen, { width: 1900, height: 600, top: 40 })
  assert.deepEqual(fitted, { x: 300, y: 72, width: 600, height: 520 }, 'fits by clamping position while it still fits below the statusbar')
  assert.deepEqual(chosen, { x: 300, y: 160, width: 600, height: 520 }, 'viewport clamping never overwrites user rectangle')
  assert.deepEqual(geo.maximizedWindowBounds({ width: 1900, height: 520, top: 40 }), { x: 0, y: 40, width: 1900, height: 480 })
  assert.deepEqual(geo.maximizedWindowBounds({ width: 288, height: 180, top: 40 }), { x: 0, y: 40, width: 288, height: 140 }, 'even an unusually short viewport keeps a positive area below chrome')
})
