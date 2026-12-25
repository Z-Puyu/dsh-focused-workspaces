// All colours, surfaces and text come from host theme tokens (--dsw-alias-*).
export const CSS = `
.fw-root, .fw-modal { box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
.fw-root *, .fw-modal *, .fw-root *::before, .fw-root *::after, .fw-modal *::before, .fw-modal *::after { box-sizing: border-box; }
.fw-root button, .fw-modal button, .fw-root input, .fw-modal input, .fw-root select, .fw-modal select { font: inherit; }

.fw-modal-root { pointer-events: auto; position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px; }
.fw-modal-mask { position: absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); animation: fw-fade var(--ds-transition-duration, 160ms) ease-out; }
.fw-modal-card { position: relative; z-index: 1; display: flex; flex-direction: column; width: min(920px, 100%); max-height: 100%; overflow: hidden; border-radius: var(--dsw-radius-panel); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); animation: fw-fade var(--ds-transition-duration, 160ms) ease-out; }
.fw-modal-card:focus { outline: none; }
@keyframes fw-fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .fw-modal-mask, .fw-modal-card { animation: none; } }

.fw-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 22px 10px; }
.fw-title { margin: 0; font-size: 16px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.fw-sub { margin-top: 4px; font-size: 12px; color: var(--dsw-alias-label-tertiary); word-break: break-all; }
.fw-close { flex: none; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 18px; }
.fw-close:hover { background: var(--dsw-alias-interactive-bg-hover); }

.fw-body { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 22px 16px; display: flex; flex-direction: column; gap: 12px; }
.fw-body > * { flex-shrink: 0; }
.fw-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 22px 14px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); font-size: 12px; }

.fw-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.fw-row-inline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.fw-btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); cursor: pointer; white-space: nowrap; transition: background 120ms ease, border-color 120ms ease; }
.fw-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.fw-btn:disabled { opacity: 0.5; cursor: default; }
.fw-btn:focus-visible, .fw-tab:focus-visible, .fw-close:focus-visible, .fw-list-row[role='button']:focus-visible, .fw-list-btn:focus-visible, .fw-sec-head-btn:focus-visible, .fw-tri-btn:focus-visible, .fw-select-trigger:focus-visible, .fw-icon-btn:focus-visible, .fw-group-toggle:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.fw-list-btn { border-top: 0; border-left: 0; border-right: 0; background: transparent; font: inherit; color: inherit; text-align: left; width: 100%; }
.fw-sec-head { cursor: default; }
.fw-sec-head-btn { display: inline-flex; align-items: center; gap: 6px; padding: 4px 6px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: inherit; cursor: pointer; text-align: left; flex: 1; }
.fw-sec-head-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-tri-btn { flex: 1; display: flex; align-items: center; gap: 10px; padding: 4px 8px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; text-align: left; }
.fw-tri-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-btn-primary { background: var(--dsw-alias-brand-primary); border-color: transparent; color: var(--dsw-alias-label-primary-foreground); }
.fw-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-brand-primary-hover, var(--dsw-alias-brand-primary)); filter: brightness(1.06); }
.fw-btn-sm { height: 25px; padding: 0 8px; font-size: 12px; }
.fw-btn-ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-link, var(--dsw-alias-label-secondary)); }
.fw-btn-danger { color: var(--dsw-alias-state-error-primary); }
.fw-btn-danger-solid { background: var(--dsw-alias-state-error-primary); border-color: transparent; color: #fff; }
.fw-btn-danger-solid:hover:not(:disabled) { filter: brightness(1.08); background: var(--dsw-alias-state-error-primary); }
.fw-btn-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent); }

.fw-input { width: auto; }
.fw-form-label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.fw-select-trigger { display: inline-flex; align-items: center; justify-content: space-between; gap: 8px; height: 30px; min-height: 30px; min-width: 160px; max-width: 100%; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); cursor: pointer; text-align: left; font: inherit; transition: background 120ms ease, border-color 120ms ease; }
.fw-select-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); }
.fw-select-trigger:disabled { opacity: 0.5; cursor: default; }
.fw-select-trigger-sm { height: 26px; min-height: 26px; font-size: 12px; min-width: 120px; }
.fw-select-trigger-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.fw-select-chevron { flex: none; color: var(--dsw-alias-label-tertiary); }
.fw-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 16px; line-height: 1; }
.fw-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }

.fw-dropdown-pop { box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; font-family: inherit; display: flex; flex-direction: column; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.14)); overflow: hidden; animation: fw-fade 120ms ease-out; }
.fw-dropdown-pop *, .fw-toast { box-sizing: border-box; }
.fw-dropdown-pop button { font: inherit; }
.fw-dropdown-pop:focus { outline: none; }
.fw-dropdown-search { padding: 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); flex: none; }
.fw-dropdown-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px; }
.fw-dropdown-sep { height: 1px; background: var(--dsw-alias-border-l1); margin: 4px 6px; }
.fw-dropdown-group-label { padding: 6px 10px 3px; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-weight: 500; }
.fw-dropdown-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 9px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); text-align: left; cursor: pointer; font: inherit; }
.fw-dropdown-item:disabled { opacity: 0.45; cursor: default; }
.fw-dropdown-item-active { background: var(--dsw-alias-interactive-bg-hover); }
.fw-dropdown-item-danger { color: var(--dsw-alias-state-error-primary); }
.fw-dropdown-item-check, .fw-select-check { flex: none; width: 14px; color: var(--dsw-alias-brand-primary); font-size: 12px; }
.fw-dropdown-item-text { min-width: 0; flex: 1; }
.fw-dropdown-item-label { font-size: 12px; overflow-wrap: anywhere; }
.fw-dropdown-item-hint { font-size: 11px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; margin-top: 1px; }

.fw-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
.fw-seg-btn { height: 24px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; }
.fw-seg-btn-active { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: 0 1px 2px rgba(0,0,0,0.06); }

.fw-switch[data-mixed='true'] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 65%, var(--dsw-alias-border-l3)); }
.fw-switch[data-mixed='true'] .fw-thumb { transform: translateX(8px); }

.fw-group-node { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); margin-bottom: 8px; overflow: hidden; }
.fw-group-node-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: var(--dsw-alias-bg-layer-1); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.fw-group-node-closed .fw-group-node-head { border-bottom-color: transparent; }
.fw-group-toggle { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 4px 4px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; text-align: left; font: inherit; }
.fw-group-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-group-body { padding: 4px 6px 6px; }
.fw-tree-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: var(--dsw-radius-sm); }
.fw-tree-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-drag-handle { cursor: grab; color: var(--dsw-alias-label-tertiary); user-select: none; padding: 0 2px; }
.fw-group-layout { display: grid; grid-template-columns: minmax(0, 2fr) minmax(250px, 1fr); gap: 16px; align-items: start; }
.fw-ungrouped-drop { transition: outline-color 120ms ease, background 120ms ease; }
.fw-ungrouped-drop.fw-drag-over { outline: 2px dashed var(--dsw-alias-brand-primary); outline-offset: 2px; }

.fw-toast-host { position: fixed; top: max(14px, var(--dsh-frame-chrome-top, 14px)); right: 20px; z-index: 3200; display: flex; flex-direction: column; gap: 8px; pointer-events: none; max-width: min(440px, calc(100vw - 40px)); }
.fw-toast { pointer-events: auto; display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: var(--dsw-radius-md); border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.14)); font-size: 12px; animation: fw-fade 140ms ease-out; }
.fw-toast-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); }
.fw-toast-warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.fw-toast-ok { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary)) 40%, transparent); }
.fw-toast-text { flex: 1; line-height: 1.5; }
.fw-toast-action { border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font-weight: 600; cursor: pointer; padding: 2px 6px; border-radius: var(--dsw-radius-sm); white-space: nowrap; }
.fw-toast-action:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-toast-close { border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; padding: 0 2px; font-size: 14px; }

.fw-skeleton-wrap { display: flex; flex-direction: column; gap: 12px; }
.fw-skeleton-bar { height: 16px; border-radius: var(--dsw-radius-sm); margin-bottom: 8px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1)); animation: fw-pulse 1.2s ease-in-out infinite; }
.fw-skeleton-bar:last-child { margin-bottom: 0; }
@keyframes fw-pulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .fw-skeleton-bar { animation: none; } }

.fw-input, .fw-select { height: 30px; min-height: 30px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); outline: none; }
.fw-input:focus, .fw-select:focus { border-color: var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); }

/* Prominent list-attached search bars: magnifier icon, contrasting input fill, clear button, match count. */
.fw-search-bar { display: flex; align-items: center; gap: 10px; padding: 8px 10px; flex: none; }
.fw-search-bar-float { position: sticky; top: 0; z-index: 6; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); box-shadow: 0 3px 10px rgba(0, 0, 0, 0.08); margin-bottom: 6px; }
.fw-search-bar-inline { border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.fw-search-box { flex: 1; min-width: 100px; display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 8px 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.fw-search-box:focus-within { border-color: var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent); }
.fw-search-icon { flex: none; color: var(--dsw-alias-label-tertiary); }
.fw-search-input { flex: 1; min-width: 0; height: 100%; border: 0; background: transparent; color: var(--dsw-alias-label-primary); outline: none; font: inherit; font-size: 13px; }
.fw-search-clear { flex: none; width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 50%; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 13px; line-height: 1; padding: 0; }
.fw-search-count { flex: none; font-size: 12px; white-space: nowrap; }

.fw-clamp-2 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fw-skill-list { display: flex; flex-direction: column; gap: 6px; }
.fw-skill-item { display: flex; flex-direction: column; gap: 2px; padding: 5px 8px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }
.fw-skill-name { font-weight: 500; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.fw-caret-btn { flex: none; width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; cursor: pointer; margin-right: 2px; padding: 0; }
.fw-caret-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-ungrouped-card { display: flex; flex-direction: column; height: calc(100vh - 205px); min-height: 360px; }
.fw-ungrouped-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 6px 8px; }

.fw-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l3); cursor: pointer; transition: background 120ms ease; }
.fw-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }
.fw-switch:disabled { cursor: default; opacity: 0.5; }
.fw-switch:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.fw-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground)); transition: transform 120ms ease; }
.fw-switch[aria-checked='true'] .fw-thumb { transform: translateX(16px); background: var(--dsw-alias-label-primary-foreground); }

.fw-badge { display: inline-flex; align-items: center; gap: 4px; height: 21px; padding: 0 7px; border-radius: var(--dsw-radius-sm); font-size: 11px; line-height: 1; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color: var(--dsw-alias-brand-primary); white-space: nowrap; }
.fw-badge-muted { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l2)); color: var(--dsw-alias-label-secondary); }
.fw-badge-warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color: var(--dsw-alias-state-warn-primary); }
.fw-badge-ok { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary)) 14%, transparent); color: var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary)); }

.fw-banner { padding: 10px 12px; border-radius: var(--dsw-radius-md); border: 1px solid var(--dsw-alias-border-l2); font-size: 12px; line-height: 1.55; }
.fw-banner-warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); color: var(--dsw-alias-label-primary); }
.fw-banner-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); }
.fw-banner-info { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); }

.fw-section { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 8px; }
.fw-section:first-child { border-top: 0; padding-top: 0; }
.fw-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 2px; cursor: pointer; user-select: none; }
.fw-sec-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-secondary); display: flex; align-items: center; gap: 6px; }
.fw-caret { display: inline-block; transition: transform 120ms ease; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.fw-caret-open { transform: rotate(90deg); }

.fw-item { border-radius: var(--dsw-radius-md); transition: background 120ms ease; }
.fw-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-item-off .fw-item-title { color: var(--dsw-alias-label-secondary); }
.fw-item-main { display: flex; align-items: center; gap: 12px; padding: 9px 10px; }
.fw-item-text { flex: 1; min-width: 0; }
.fw-item-title { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.fw-item-sub { margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.fw-item-right { display: flex; align-items: center; gap: 8px; flex: none; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.fw-item-detail { margin: 0 10px 8px 58px; padding: 8px 10px; border-left: 2px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); font-size: 12px; display: flex; flex-direction: column; gap: 8px; }
.fw-mini-list { display: flex; flex-wrap: wrap; gap: 4px; }
.fw-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); font-size: 11px; color: var(--dsw-alias-label-secondary); word-break: break-all; }

.fw-group-row { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); margin-bottom: 6px; background: var(--dsw-alias-bg-layer-1); }
.fw-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; }
.fw-dot-on { background: var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary)); }
.fw-dot-partial { background: var(--dsw-alias-state-warn-primary); }
.fw-dot-off { background: var(--dsw-alias-label-tertiary); }

.fw-tabs { display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1); padding: 0 22px; }
.fw-tab { height: 36px; padding: 0 14px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-weight: 500; }
.fw-tab-active { color: var(--dsw-alias-brand-primary); border-bottom-color: var(--dsw-alias-brand-primary); }

.fw-page { height: 100%; display: flex; flex-direction: column; background: var(--dsw-alias-bg-layer-1); }
.fw-page-head { padding: 22px 28px 0; }
.fw-page-head h1 { margin: 0 0 4px; font-size: 20px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.fw-page-tabs { padding: 8px 28px 0; }
.fw-page-body { flex: 1; min-height: 0; overflow-y: auto; padding: 18px 28px 32px; }

.fw-split { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 18px; align-items: start; }
.fw-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); overflow: hidden; }
.fw-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); font-weight: 600; }
.fw-card-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.fw-list-row { padding: 9px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.fw-list-row:last-child { border-bottom: 0; }
.fw-list-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fw-list-row-active { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
.fw-drag-over { outline: 2px dashed var(--dsw-alias-brand-primary); outline-offset: -2px; }

.fw-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.fw-table th { text-align: left; font-weight: 500; color: var(--dsw-alias-label-tertiary); padding: 6px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.fw-table td { padding: 7px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); vertical-align: top; word-break: break-all; }
.fw-mono { font-family: var(--dsw-font-mono, monospace); font-size: 11px; }
.fw-muted { color: var(--dsw-alias-label-tertiary); }
.fw-warn-text { color: var(--dsw-alias-state-warn-primary); }
.fw-error-text { color: var(--dsw-alias-state-error-primary); }
.fw-spacer { flex: 1; }

@media (max-width: 860px) {
  .fw-split { grid-template-columns: 1fr; }
  .fw-group-layout { grid-template-columns: 1fr; }
  .fw-item-detail { margin-left: 14px; }
  .fw-ungrouped-card { height: auto; max-height: 560px; }
}
`;
