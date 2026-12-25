// Part of the SideAsk browser source. Run `node scripts/build-client.cjs` after editing.
// ---------------------------------------------------------------------
// Styles: host tokens only, scoped by the sa- prefix.
// ---------------------------------------------------------------------
const STYLES = `
.sa-selectAction{padding:5px 10px;border:0;border-left:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-state-business-primary);font:var(--dsw-font-xs-13);font-weight:500;white-space:nowrap;cursor:pointer}
.sa-selectAction:focus-visible{background:var(--dsw-alias-button-floating-hover)}
@media(hover:hover){.sa-selectAction:hover{background:var(--dsw-alias-button-floating-hover)}}
.sa-footerBtn{box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;height:36px;padding:0 12px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font-family:var(--dsw-font-family);font-size:14px;line-height:22px;text-align:left;cursor:pointer}
.sa-footerBtn[data-wide="false"]{width:40px;padding:0;justify-content:center}
.sa-footerLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-footerKeys{margin-left:auto;flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.sa-footerBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media(hover:hover){.sa-footerBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.sa-modelInline{display:flex;flex:1 1 auto;flex-wrap:wrap;align-items:center;gap:4px 12px;min-width:0;max-height:44px;overflow:auto;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px}
.sa-modelField{display:inline-flex;align-items:baseline;flex:0 1 auto;gap:5px;min-width:0;max-width:100%}
.sa-modelLabel{flex:none;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.sa-modelValue{min-width:0;max-width:min(100%,170px);font-weight:500;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-modelValue[data-effort="true"]{color:var(--dsw-alias-state-business-primary)}
.sa-modelLoading{flex:0 1 auto;display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.sa-modelError{gap:4px 6px;color:var(--dsw-alias-state-error-primary);flex:1 1 auto}
.sa-modelError .sa-modelRetry{height:24px;margin-left:0}
.sa-modelRetry{flex:none;height:24px;padding:0 8px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:22px;white-space:nowrap;cursor:pointer}
.sa-modelRetry:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.sa-workspace{display:flex;position:relative;flex:1;min-height:0;min-width:0;overflow:hidden}
.sa-sidebar{display:flex;flex-direction:column;gap:8px;flex:0 0 190px;width:190px;min-width:0;padding:12px 8px 10px;box-sizing:border-box;border-right:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.sa-sidebarHead{display:flex;align-items:center;gap:5px;flex:none;padding:0 2px 3px 8px}
.sa-sidebarTitle{margin:0;min-width:0;flex:1;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px;white-space:nowrap}
.sa-historyCount{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px;white-space:nowrap;font-variant-numeric:tabular-nums}
.sa-historyList{display:flex;flex-direction:column;gap:3px;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.sa-historyItem{display:flex;align-items:flex-start;flex-direction:column;gap:5px;box-sizing:border-box;width:100%;padding:9px 9px 9px 10px;border:1px solid transparent;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;text-align:left;cursor:pointer}
.sa-historyItem:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.sa-historyItem[data-current="true"]{border-color:var(--dsw-alias-brand-primary)}
@media(hover:hover){.sa-historyItem:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.sa-historyItemTitle{box-sizing:border-box;width:100%;font-size:13px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-historyMeta{display:flex;flex-wrap:wrap;align-items:center;gap:3px 4px;max-width:100%;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.sa-historyChip{display:inline-flex;align-items:center;max-width:100%;min-height:18px;padding:0 6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;overflow-wrap:anywhere}
.sa-historyChip[data-kind="effort"]{color:var(--dsw-alias-state-business-primary)}
.sa-historyCurrent{flex:none;display:inline-flex;align-items:center;height:19px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font-size:10px;line-height:19px}
.sa-historyEmpty{display:flex;flex-direction:column;align-items:center;gap:7px;padding:22px 12px;border:0.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);text-align:center;background:var(--dsw-alias-bg-layer-1)}
.sa-historyEmptyMark{display:grid;place-items:center;width:38px;height:38px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);margin-bottom:2px}
.sa-historyEmptyTitle{margin:0;font-size:12px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary)}
.sa-historyEmptyBody{margin:0;max-width:180px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.sa-historyLoading{font-size:13px;line-height:21px;color:var(--dsw-alias-label-tertiary);padding:12px 2px}
.sa-window{position:fixed;box-sizing:border-box;display:flex;flex-direction:column;min-height:0;overflow:hidden;pointer-events:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);box-shadow:var(--dsw-elevation-prominent);font-family:var(--dsw-font-family);z-index:60;animation:sa-enter 140ms var(--ds-ease-in-out,ease)}
.sa-window[data-maximized="true"]{border:0;border-radius:0;animation:none}
.sa-window[data-resizing]{user-select:none}
.sa-window[data-closing="true"]{pointer-events:none;user-select:none;will-change:transform,opacity;animation:sa-leave 280ms cubic-bezier(.32,.72,0,1) both}
.sa-resize{position:absolute;z-index:5;touch-action:none;background:transparent}
.sa-resize-n,.sa-resize-s{left:12px;right:12px;height:7px;cursor:ns-resize}
.sa-resize-n{top:0}
.sa-resize-s{bottom:0}
.sa-resize-w,.sa-resize-e{top:12px;bottom:12px;width:7px;cursor:ew-resize}
.sa-resize-w{left:0}
.sa-resize-e{right:0}
.sa-resize-nw,.sa-resize-ne,.sa-resize-sw,.sa-resize-se{width:12px;height:12px;z-index:6}
.sa-resize-nw{top:0;left:0;cursor:nwse-resize}
.sa-resize-se{bottom:0;right:0;cursor:nwse-resize}
.sa-resize-ne{top:0;right:0;cursor:nesw-resize}
.sa-resize-sw{bottom:0;left:0;cursor:nesw-resize}
.sa-head{display:flex;align-items:center;gap:10px;flex:none;min-height:58px;padding:8px 10px 8px 16px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);cursor:grab;user-select:none;touch-action:none}
.sa-head:active{cursor:grabbing}
.sa-headMark{display:grid;place-items:center;flex:none;width:28px;height:28px}
.sa-headTitle{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.sa-titleRow{display:flex;align-items:center;gap:8px;min-width:0}
.sa-brandTitle{font-size:15px;font-weight:600;line-height:22px;letter-spacing:.01em;color:var(--dsw-alias-label-primary);white-space:nowrap}
.sa-badge{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font-size:11px;font-weight:500;line-height:18px;white-space:nowrap}
.sa-subtitle{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-headActions{display:flex;align-items:center;gap:4px;flex:none;margin-left:auto}
.sa-headActions button:disabled{opacity:.4;cursor:not-allowed}
.sa-iconBtn{display:grid;place-items:center;width:30px;height:30px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.sa-iconBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media(hover:hover){.sa-iconBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.sa-ghostBtn{height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer}
.sa-ghostBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media(hover:hover){.sa-ghostBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.sa-ghostBtn:disabled{opacity:.4;cursor:not-allowed}
.sa-content{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;overflow:hidden;position:relative;background:var(--dsw-alias-bg-base)}
.sa-guide{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:32px 40px;text-align:center;overflow:auto}
.sa-guideMark{display:grid;place-items:center;width:68px;height:68px;margin-bottom:6px;border-radius:22px;background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l2)}
.sa-guide h2{margin:0;font-size:18px;font-weight:600;line-height:26px;color:var(--dsw-alias-label-primary)}
.sa-guide p{margin:0;max-width:400px;font-size:13px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.sa-guideHint{display:flex;align-items:center;gap:8px;margin-top:14px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.sa-kbd{display:inline-flex;align-items:center;height:22px;padding:0 7px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:20px;font-variant-numeric:tabular-nums;white-space:nowrap}
.sa-guideFoot{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-caption)}
.sa-draftBody{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;padding:16px 16px 4px;overflow:auto}
.sa-quoteCard{flex:none;padding:10px 14px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-left:2px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform)}
.sa-quoteHead{display:flex;align-items:center;gap:6px;margin-bottom:4px;color:var(--dsw-alias-state-business-primary);font-size:12px;font-weight:500;line-height:18px}
.sa-quoteCount{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-weight:400;font-variant-numeric:tabular-nums}
.sa-quoteText{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:23px}
.sa-noQuote{flex:none;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:19px}
.sa-draftFooter{display:flex;flex-direction:column;gap:10px;flex:none;padding:6px 12px 12px}
.sa-toggleRow{display:flex;align-items:center;gap:12px;padding:9px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l1)}
.sa-toggleText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sa-toggleTitle{display:flex;align-items:center;gap:7px;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:19px}
.sa-tag{display:inline-flex;align-items:center;height:17px;padding:0 5px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);font-size:10px;font-weight:400;line-height:17px;white-space:nowrap}
.sa-toggleDesc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.sa-switch{box-sizing:border-box;position:relative;flex:none;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.sa-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary)}
.sa-switch:disabled{opacity:.45;cursor:not-allowed}
.sa-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.sa-switchThumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform 120ms ease}
.sa-switch[aria-checked="false"] .sa-switchThumb{background:var(--dsw-alias-switch-thumb,var(--dsw-alias-bg-base))}
.sa-switch[aria-checked="true"] .sa-switchThumb{transform:translateX(16px)}
.sa-inputCard{position:relative;display:flex;flex-direction:column;gap:6px;box-sizing:border-box;padding:10px 10px 8px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);transition:border-color 120ms ease}
.sa-inputCard:focus-within{border-color:var(--dsw-alias-label-tertiary)}
.sa-textarea{display:block;box-sizing:border-box;width:100%;min-height:54px;max-height:150px;padding:0;border:0;outline:none;resize:none;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;overflow-y:auto}
.sa-textarea::placeholder{color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}
.sa-textarea:disabled{opacity:.6}
.sa-inputFoot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px}
.sa-hint{min-width:0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sa-inputFoot .sa-sendBtn{flex:0 0 auto;min-height:30px;height:auto;max-width:46%;padding:4px 10px;line-height:17px;text-align:center}
.sa-sendBtn{display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:none;height:30px;min-width:58px;padding:0 12px;border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-family:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer}
.sa-sendBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
@media(hover:hover){.sa-sendBtn:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}}
.sa-sendBtn:disabled{opacity:.35;cursor:not-allowed}
.sa-spinner{display:block;width:12px;height:12px;box-sizing:border-box;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:sa-spin 700ms linear infinite}
.sa-error{display:flex;align-items:flex-start;gap:8px;flex:none;padding:9px 10px 9px 12px;border-radius:var(--dsw-radius-md);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:19px;overflow-wrap:anywhere}
.sa-errorText{min-width:0;flex:1}
.sa-errorClose{flex:none;display:grid;place-items:center;width:20px;height:20px;margin:-1px -2px 0 auto;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:inherit;cursor:pointer;opacity:.75}
.sa-errorClose:hover{opacity:1}
.sa-notice{display:flex;align-items:center;gap:9px;flex:none;padding:8px 16px;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.sa-confirm{display:flex;align-items:center;gap:10px;flex:none;padding:10px 14px 10px 16px;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.sa-confirmText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.sa-confirmTitle{font-size:13px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary)}
.sa-confirmBody{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.sa-confirmActions{display:flex;gap:4px;flex:none}
.sa-dangerBtn{height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-state-error-primary);font-family:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer}
@media(hover:hover){.sa-dangerBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.sa-transcript{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;position:relative;overflow:hidden}
.sa-reconnect{display:flex;flex-direction:column;align-items:center;gap:12px;width:100%;max-width:400px;text-align:center}
.sa-reconnect .sa-error{width:100%;box-sizing:border-box;text-align:left}
.sa-window[data-mobile="true"] .sa-head{min-height:54px}
.sa-window[data-mobile="true"] .sa-guide{padding:24px 22px}
.sa-window[data-mobile="true"] .sa-confirm{flex-wrap:wrap}
.sa-window[data-mobile="true"] .sa-confirmActions{margin-left:auto}
.sa-window[data-history="true"] .sa-content{min-width:0}
.sa-window[data-mobile="true"] .sa-sidebar{position:absolute;z-index:2;left:0;top:0;bottom:0;width:min(190px,72%);flex:none;padding:10px 6px;box-shadow:var(--dsw-elevation-prominent)}
.sa-window[data-mobile="true"] .sa-sidebarHead{padding-left:5px}
.sa-window[data-mobile="true"] .sa-headActions{gap:3px}
@media(max-width:520px){.sa-head .sa-badge{display:none}.sa-subtitle{max-width:180px}}
.sa-window[data-compact="true"] .sa-badge{display:none}
@keyframes sa-spin{to{transform:rotate(360deg)}}
@keyframes sa-enter{from{opacity:0;transform:translateY(6px) scale(.992)}to{opacity:1;transform:none}}
@keyframes sa-leave{0%{transform:translate3d(0,0,0) scale(1);opacity:1}70%{opacity:.78}100%{transform:translate3d(var(--sa-close-x,0px),var(--sa-close-y,0px),0) scale(var(--sa-close-scale,.08));opacity:0}}
@media(prefers-reduced-motion:reduce){.sa-window{animation:none!important}.sa-switchThumb{transition:none}.sa-spinner{animation-duration:1.6s}}
`

function installStyles(doc) {
  if (!doc || !doc.head) return () => {}
  const style = doc.createElement('style')
  style.setAttribute('data-sideask-styles', '')
  style.textContent = STYLES
  doc.head.appendChild(style)
  return () => { style.remove() }
}

module.exports = { STYLES, installStyles }
