// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
// A ref to our own sidebar footer button, deliberately not a query of DSH's
// sidebar DOM. Geometry helpers handle missing/unmounted/rail states.
const { launcherAnchor } = require('./window-geometry.cjs')

let button = null

function captureLauncher(element) {
  if (element) {
    if (typeof element.getBoundingClientRect === 'function') button = element
  } else button = null
}

function forgetLauncher(element) {
  if (element === undefined || button === element) button = null
}

/** Read just our button's current painted rectangle; return null if unavailable. */
function measureLauncher(viewport) {
  try {
    const rect = button?.getBoundingClientRect?.()
    return launcherAnchor(rect, viewport)
  } catch (_) {
    return launcherAnchor(null, viewport)
  }
}

module.exports = { captureLauncher, forgetLauncher, measureLauncher }
