// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
const { WORKSPACE_DIR } = require('./constants.cjs')

const TITLE_PREFIXES = ['摘问 · ', 'SideAsk · ']

function shortHistoryTitle(title) {
  const value = typeof title === 'string' ? title : ''
  const prefix = TITLE_PREFIXES.find(candidate => value.startsWith(candidate))
  const trimmed = prefix ? value.slice(prefix.length) : value
  return trimmed.trim() || value
}

/**
 * Describe the route the next ordinary Session will use from the shared
 * model catalog. The catalog supplies provider-authored effort names;
 * only our labels are translated.
 */
function describeModel(catalog) {
  const selection = catalog?.default
  if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return null
  const provider = Array.isArray(catalog.groups)
    ? catalog.groups.find(group => group && group.id === selection.provider) : undefined
  const model = Array.isArray(provider?.models)
    ? provider.models.find(candidate => candidate && candidate.id === selection.model) : undefined
  const reasoning = model?.reasoning && Array.isArray(model.reasoning.efforts) ? model.reasoning : null
  const effortId = selection.reasoningEffort ?? reasoning?.defaultEffort ?? null
  // Only provider-authored names are stored here. Localized fallbacks
  // ("provider default" / "not available") depend on the active locale
  // and are resolved at render time by formatModelEffort.
  const effortName = effortId === null ? null
    : String(reasoning?.efforts.find(level => level && level.id === effortId)?.name ?? effortId)
  return {
    providerId: selection.provider,
    providerName: typeof provider?.name === 'string' && provider.name.trim() !== '' ? provider.name : selection.provider,
    modelId: selection.model,
    modelName: typeof model?.name === 'string' && model.name.trim() !== '' ? model.name : selection.model,
    effortId: effortId === null ? null : String(effortId),
    effortName,
    reasoningAvailable: reasoning ? true : model ? false : null,
    inCatalog: Boolean(model),
  }
}

function storedModel(info) {
  if (!info || typeof info.modelName !== 'string') return null
  return {
    providerId: typeof info.providerId === 'string' ? info.providerId : '',
    providerName: typeof info.providerName === 'string' ? info.providerName : '',
    modelId: typeof info.modelId === 'string' ? info.modelId : '',
    modelName: info.modelName,
    effortId: typeof info.effortId === 'string' ? info.effortId : null,
    effortName: typeof info.effortName === 'string' && info.effortName !== '' ? info.effortName : null,
    reasoningAvailable: typeof info.reasoningAvailable === 'boolean' ? info.reasoningAvailable : null,
  }
}

function formatModelEffort(model, t) {
  if (!model) return t('model.notAvailable')
  if (model.effortName) return model.effortName
  if (model.reasoningAvailable === true) return t('model.providerDefault')
  if (model.effortId) return model.effortId
  if (model.reasoningAvailable === null) return t('model.unknownEffort')
  return t('model.notAvailable')
}

/** Find the dedicated Host-registered Workspace without relying on its editable title. */
function findSideAskWorkspace(snapshot) {
  const items = Array.isArray(snapshot?.items) ? snapshot.items : []
  return items.find((item) => {
    if (!item || typeof item.workspaceId !== 'string' || item.workspaceId === '') return false
    if (typeof item.path !== 'string') return false
    const base = item.path.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop()
    return typeof base === 'string' && base.toLowerCase() === WORKSPACE_DIR
  }) ?? null
}

/** Owned Sessions still present in the Host list, newest first. */
function sideAskHistory(list, registry) {
  const byId = list?.byId && typeof list.byId === 'object' ? list.byId : {}
  const rows = []
  for (const rec of Array.isArray(registry) ? registry : []) {
    if (!rec || typeof rec.sessionId !== 'string' || rec.sessionId === '') continue
    const row = byId[rec.sessionId]
    if (!row || row.blank || row.parentId || row.removed === true) continue
    const title = typeof row.title === 'string' && row.title.trim() !== '' ? row.title : rec.title ?? row.displayTitle ?? rec.sessionId
    rows.push({
      sessionId: rec.sessionId, title, shortTitle: shortHistoryTitle(title),
      model: storedModel(rec.model), updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
    })
  }
  return rows.sort((a, b) => b.updatedAt - a.updatedAt)
}

module.exports = { TITLE_PREFIXES, shortHistoryTitle, describeModel, storedModel, formatModelEffort, findSideAskWorkspace, sideAskHistory }
