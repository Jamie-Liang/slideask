// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { Fragment, useEffect, useRef, h } = require('./react.cjs')
const { ErrorNote, SideAskMark, SmallIcon, fitTextarea, useSideAsk } = require('./ui-kit.cjs')
const { formatModelEffort } = require('./model-info.cjs')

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

module.exports = { DraftPanel, GuidePanel, ModelInline }
