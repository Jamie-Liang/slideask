// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { Fragment, h } = require('./react.cjs')
const { NS, SHORTCUT_ID, CLIENT_INJECT } = require('./constants.cjs')
const { zh, en } = require('./messages.cjs')
const { installStyles } = require('./styles.cjs')
const { createController } = require('./controller.cjs')
const { SideAskMark } = require('./ui-kit.cjs')
const { SideAskWindow } = require('./window.cjs')
const { captureLauncher, forgetLauncher } = require('./launcher.cjs')
const { toggleWithCue } = require('./ui-motion.cjs')
const { formatQuote, makeTitle, buildFirstPrompt, extractDialogue, formatDialogueContext, errorText } = require('./format.cjs')
const { describeModel, storedModel, formatModelEffort, sideAskHistory, findSideAskWorkspace } = require('./model-info.cjs')

// ---------------------------------------------------------------------
// Host-facing registration.
// ---------------------------------------------------------------------
const inject = CLIENT_INJECT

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
    resolve: () => ({ status: 'handled', run: () => toggleWithCue(controller) }),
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
    const onRef = element => {
      // Register only our own rendered button. DOM refs reach the element;
      // inert tree renderers can omit getBoundingClientRect until installed.
      if (!element) { forgetLauncher(); return }
      try { captureLauncher(element) } catch (_) {}
    }
    return h('button', {
      ref: onRef,
      type: 'button', className: 'sa-footerBtn', 'data-wide': props.wide ? 'true' : 'false',
      'aria-label': props.wide ? undefined : label, title: label,
      onClick: () => controller.showFromLauncher(),
    },
    h(SideAskMark, { size: props.wide ? 18 : 20, mono: true }),
    props.wide ? h(Fragment, null, h('span', { className: 'sa-footerLabel' }, props.t('brand.name')), keys ? h('span', { className: 'sa-footerKeys' }, keys) : null) : null,
    )
  }
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'sideask.footer', order: 10, locale: NS,
    inject: () => ({ hooks: { shortcutKeys } }),
  }, FooterEntry))
  ctx.effect(() => () => { forgetLauncher() }, 'sideask: launcher reference')

}

module.exports = {
  inject,
  apply,
  // Exposed for the offline unit contracts; the browser entry itself exports only inject and apply.
  __internals: {
    formatQuote, makeTitle, buildFirstPrompt, extractDialogue, formatDialogueContext, errorText,
    describeModel, storedModel, formatModelEffort, sideAskHistory, findSideAskWorkspace, createController, zh, en,
  },
}
