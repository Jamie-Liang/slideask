// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
// Shared user-facing exit behavior for the header button and keyboard shortcut.
// Kept independent of React so shortcut registration executes the same intent.
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function prefersReducedMotion(view = typeof window === 'undefined' ? null : window) {
  try { return view?.matchMedia?.(REDUCED_MOTION_QUERY)?.matches === true } catch (_) { return false }
}

/** Header Close: play the shrink cue, or hide immediately for reduced motion. */
function closeWithCue(controller, reduce = prefersReducedMotion()) {
  const snap = controller.getSnapshot()
  if (!snap.open || snap.closing) return
  if (reduce) controller.close()
  else controller.beginClose()
}

/**
 * Shortcut toggle: open immediately, close with the same cue as the header
 * button, and keep the existing "toggle during an exit cancels it" behavior.
 */
function toggleWithCue(controller, reduce = prefersReducedMotion()) {
  const snap = controller.getSnapshot()
  if (snap.closing || !snap.open) { controller.toggle(); return }
  closeWithCue(controller, reduce)
}

module.exports = { REDUCED_MOTION_QUERY, prefersReducedMotion, closeWithCue, toggleWithCue }
