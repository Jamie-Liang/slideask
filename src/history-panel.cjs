// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { Fragment, h } = require('./react.cjs')
const { SideAskMark, SmallIcon, useSideAsk } = require('./ui-kit.cjs')
const { formatModelEffort } = require('./model-info.cjs')

function HistorySidebar({ controller, t }) {
  const snap = useSideAsk(controller)
  const rows = snap.historyRows ?? []
  const loading = rows.length === 0 && snap.historyPhase === 'pending'
  const activeId = snap.view?.firstSent ? snap.view.sessionId : null
  return h('aside', {
    className: 'sa-sidebar', id: 'sideask-history-sidebar', 'aria-label': t('historyPanel.title'), 'data-sideask-history': '',
  },
    h('div', { className: 'sa-sidebarHead' },
      h('h2', { className: 'sa-sidebarTitle' }, t('historyPanel.title')),
      !loading ? h('span', { className: 'sa-historyCount', 'aria-label': t('historyPanel.count', { count: rows.length }) }, t('historyPanel.count', { count: rows.length })) : null,
      h('button', {
        type: 'button', className: 'sa-iconBtn', 'aria-label': t('historyPanel.close'), title: t('historyPanel.close'),
        onClick: () => controller.toggleHistory(),
      }, h(SmallIcon, { kind: 'close', size: 13 })),
    ),
    loading ? h('div', { className: 'sa-historyLoading', role: 'status' }, t('historyPanel.loading')) : null,
    !loading && rows.length === 0 ? h('div', { className: 'sa-historyEmpty' },
      h('span', { className: 'sa-historyEmptyMark' }, h(SideAskMark, { size: 26 })),
      h('h3', { className: 'sa-historyEmptyTitle' }, t('historyPanel.emptyTitle')),
      h('p', { className: 'sa-historyEmptyBody' }, t('historyPanel.emptyBody')),
    ) : null,
    rows.length > 0 ? h('div', { className: 'sa-historyList', role: 'list', 'aria-label': t('historyPanel.title') },
      rows.map(row => {
        const current = row.sessionId === activeId
        return h('div', { key: row.sessionId, role: 'listitem', className: 'sa-historyEntry' },
          h('button', {
            type: 'button', className: 'sa-historyItem', 'data-sideask-history-row': row.sessionId,
            'data-current': current ? 'true' : undefined, 'aria-current': current ? 'true' : undefined,
            title: row.title, onClick: () => controller.openRecord(row.sessionId),
          },
          h('span', { className: 'sa-historyItemTitle' }, row.shortTitle),
          row.model ? h('span', { className: 'sa-historyMeta' },
            h('span', { className: 'sa-historyChip', 'data-kind': 'model', title: row.model.providerName || row.model.providerId }, row.model.modelName),
            h('span', { className: 'sa-historyChip', 'data-kind': 'effort' }, formatModelEffort(row.model, t)),
          ) : h('span', { className: 'sa-historyMeta' }, t('historyPanel.modelUnknown')),
          current ? h('span', { className: 'sa-historyCurrent' }, t('historyPanel.current')) : null,
          )
        )
      }),
    ) : null,
  )
}

module.exports = { HistorySidebar }
