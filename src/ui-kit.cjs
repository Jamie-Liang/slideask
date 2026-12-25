// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { useSyncExternalStore, h } = require('./react.cjs')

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
  if (kind === 'maximize') {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
      h('rect', { x: 3.1, y: 3.1, width: 9.8, height: 9.8, rx: 1.3, stroke: 'currentColor', strokeWidth: 1.35 }))
  }
  if (kind === 'restore') {
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
      h('rect', { x: 3.1, y: 5.2, width: 7.7, height: 7.7, rx: 1.25, stroke: 'currentColor', strokeWidth: 1.3 }),
      h('path', { d: 'M5.5 5.1V3.4h7.2v7.2h-1.7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }))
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

module.exports = { useSideAsk, SideAskMark, SmallIcon, ErrorNote, fitTextarea }
