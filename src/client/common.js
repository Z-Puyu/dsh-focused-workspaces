import React from 'react';
import { createPortal } from 'react-dom';
import { CSS } from './styles.js';

export const h = React.createElement;

export function Styles() {
  return h('style', { 'data-owner': 'dsh-focused-workspaces' }, CSS);
}

export function Switch({ checked, onChange, label, disabled = false, title, indeterminate = false }) {
  return h('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': indeterminate ? 'mixed' : (checked ? 'true' : 'false'),
    'data-mixed': indeterminate ? 'true' : undefined,
    'aria-label': label,
    title,
    disabled,
    className: 'fw-switch',
    onClick: (e) => { e.stopPropagation(); onChange(indeterminate ? true : !checked); },
  }, h('span', { className: 'fw-thumb' }));
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';
const modalStack = [];

/** Modal dialog shell with stack-aware Escape/Tab handling (topmost dialog only). */
export function Modal({ title, subtitle, closeLabel = 'Close', onClose, children, footer, width }) {
  const dialogRef = React.useRef(null);
  const tokenRef = React.useRef({});
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;

  React.useLayoutEffect(() => {
    const token = tokenRef.current;
    modalStack.push(token);
    const el = dialogRef.current;
    const doc = el ? el.ownerDocument : (typeof document !== 'undefined' ? document : null);
    if (!el || !doc) return undefined;
    const previous = doc.activeElement;
    const initial = el.querySelector('[data-modal-autofocus]') || el;
    if (!el.contains(doc.activeElement)) initial.focus({ preventScroll: true });

    const onKeyDown = (event) => {
      if (modalStack[modalStack.length - 1] !== token) return;
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && !event.shiftKey && !event.repeat) {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = [...el.querySelectorAll(FOCUSABLE)].filter((node) => !node.closest('[inert], [hidden]'));
      const first = items[0] ?? el;
      const last = items[items.length - 1] ?? el;
      const atEdge = event.shiftKey ? doc.activeElement === first : doc.activeElement === last;
      if (doc.activeElement === el || !el.contains(doc.activeElement) || atEdge) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    doc.addEventListener('keydown', onKeyDown);
    return () => {
      const idx = modalStack.indexOf(token);
      if (idx >= 0) modalStack.splice(idx, 1);
      doc.removeEventListener('keydown', onKeyDown);
      if (previous && typeof previous.focus === 'function' && previous.isConnected !== false) previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(h('div', { className: 'fw-modal-root', role: 'presentation', style: { zIndex: 1000 + modalStack.length * 20 } },
    h('div', { className: 'fw-modal-mask', 'aria-hidden': 'true', onClick: onClose }),
    h('div', {
      ref: dialogRef, className: 'fw-modal-card fw-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title,
      tabIndex: -1, 'data-shortcut-modal': 'other', style: width ? { width } : undefined,
    },
      h('div', { className: 'fw-modal-head' },
        h('div', null,
          h('h2', { className: 'fw-title' }, title),
          subtitle ? h('div', { className: 'fw-sub' }, subtitle) : null,
        ),
        h('button', { type: 'button', className: 'fw-close', 'aria-label': closeLabel, onClick: onClose }, '×'),
      ),
      h('div', { className: 'fw-body' }, children),
      footer ? h('div', { className: 'fw-foot' }, footer) : null,
    ),
  ), document.body);
}

/** Lightweight modal prompt for creating or renaming a preset/group before committing anything. */
export function NamePromptModal({ title, label, initialName = '', placeholder = '', confirmLabel, cancelLabel, hint, existingNames, duplicateHint, children, onSubmit, onClose, t }) {
  const [name, setName] = React.useState(initialName);
  const trimmed = name.trim();
  const submit = () => { if (trimmed) onSubmit(trimmed); };
  let effectiveHint = hint;
  if (trimmed && Array.isArray(existingNames)) {
    const others = existingNames.map((n) => String(n).toLowerCase());
    if (others.includes(trimmed.toLowerCase())) {
      let n = 2;
      while (others.includes(`${trimmed} ${n}`.toLowerCase())) n += 1;
      effectiveHint = (duplicateHint || t('presets.duplicateHint')).replace('{name}', `${trimmed} ${n}`);
    }
  }

  return h(Modal, {
    title, closeLabel: t('close'), onClose,
    footer: h(React.Fragment, null,
      h('span'),
      h('div', { className: 'fw-row-inline' },
        h('button', { type: 'button', className: 'fw-btn', onClick: onClose }, cancelLabel || t('cancel')),
        h('button', { type: 'button', className: 'fw-btn fw-btn-primary', disabled: !trimmed, onClick: submit }, confirmLabel || t('confirm')),
      ),
    ),
  },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
      h('label', { className: 'fw-form-label' }, label),
      h('input', {
        className: 'fw-input', 'data-modal-autofocus': 'true', style: { width: '100%' },
        value: name, placeholder, 'aria-label': label,
        onChange: (e) => setName(e.target.value),
        onKeyDown: (e) => {
          if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter') { e.preventDefault(); submit(); }
        },
      }),
      effectiveHint && trimmed ? h('div', { className: 'fw-muted', style: { fontSize: 12 } }, effectiveHint) : null,
    ),
    children || null,
  );
}

export function ConfirmDialog({ title, body, confirmLabel, cancelLabel, danger = false, onConfirm, onCancel, t }) {
  return h(Modal, {
    title, closeLabel: cancelLabel || t('cancel'), onClose: onCancel,
    footer: h(React.Fragment, null,
      h('span'),
      h('div', { className: 'fw-row-inline' },
        h('button', { type: 'button', className: 'fw-btn', 'data-modal-autofocus': 'true', onClick: onCancel }, cancelLabel || t('cancel')),
        h('button', { type: 'button', className: `fw-btn ${danger ? 'fw-btn-danger-solid' : 'fw-btn-primary'}`, onClick: onConfirm }, confirmLabel || t('confirm')),
      ),
    ),
  }, h('div', { style: { fontSize: 13, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } }, body));
}

export function Section({ title, count, defaultOpen = true, open, onToggle, right, children }) {
  const [localOpen, setLocalOpen] = React.useState(defaultOpen);
  const isOpen = open !== undefined ? open : localOpen;
  const toggle = () => {
    if (onToggle) onToggle(!isOpen);
    else setLocalOpen(!localOpen);
  };
  return h('div', { className: 'fw-section' },
    h('div', { className: 'fw-sec-head' },
      h('button', {
        type: 'button', className: 'fw-sec-head-btn', 'aria-expanded': isOpen ? 'true' : 'false', onClick: toggle,
      },
        h('span', { className: `fw-caret${isOpen ? ' fw-caret-open' : ''}` }, '▸'),
        h('span', { className: 'fw-sec-title' }, title),
        count !== undefined ? h('span', { className: 'fw-badge fw-badge-muted' }, String(count)) : null,
      ),
      right ? h('div', { className: 'fw-row-inline' }, right) : null,
    ),
    isOpen ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } }, children) : null,
  );
}

function ChevronGlyph() {
  return h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', className: 'fw-select-chevron' },
    h('path', { d: 'M3 4.5 6 7.5 9 4.5' }));
}

function CheckGlyph({ on }) {
  return h('span', { className: 'fw-select-check', 'aria-hidden': 'true' }, on ? '✓' : '');
}

/**
 * Custom rounded dropdown/listbox or action menu rendered in a portal.
 * Replaces native <select> so popups follow theme tokens and never get clipped by cards.
 */
export function Dropdown({
  value, options = [], onChange, placeholder = '', ariaLabel, mode = 'select',
  triggerLabel, hideChevron = false, small = false, searchable = false, searchPlaceholder = '',
  disabled = false, className = '', menuWidth,
  iconButton = false,
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [pos, setPos] = React.useState(null);
  const triggerRef = React.useRef(null);
  const popRef = React.useRef(null);
  const searchRef = React.useRef(null);
  const latestRef = React.useRef({ selectable: [], activeIdx: 0, choose: null, computePos: null });

  const selected = options.find((o) => !o.separator && !o.labelHeader && o.value === value);
  const label = triggerLabel !== undefined ? triggerLabel : (selected?.label ?? placeholder);
  const q = query.trim().toLowerCase();
  const filtered = q
    ? options.filter((o) => o.separator || o.labelHeader ? false : `${o.label} ${o.hint ?? ''}`.toLowerCase().includes(q))
    : options;
  const selectable = filtered.filter((o) => !o.separator && !o.labelHeader && !o.disabled);

  const computePos = React.useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    const rect = el.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const width = Math.min(Math.max(menuWidth || rect.width || 180, 170), 360, vw - 24);
    const estHeight = Math.min(320, Math.max(140, selectable.length * 34 + (searchable ? 48 : 12)));
    const below = vh - rect.bottom - 8;
    const placeAbove = below < estHeight && rect.top - 8 > below;
    const maxHeight = Math.max(120, Math.min(320, placeAbove ? rect.top - 12 : below - 8));
    setPos({
      left: Math.max(12, Math.min(rect.left, vw - width - 12)),
      top: placeAbove ? Math.max(8, rect.top - maxHeight - 6) : rect.bottom + 4,
      width,
      maxHeight,
    });
  }, [menuWidth, options.length, searchable]);

  const closeMenu = React.useCallback((refocus = false) => {
    setOpen(false);
    if (refocus && triggerRef.current?.focus) triggerRef.current.focus({ preventScroll: true });
  }, []);

  const choose = React.useCallback((opt) => {
    if (!opt || opt.disabled || opt.separator || opt.labelHeader) return;
    onChange(opt.value);
    closeMenu(true);
  }, [onChange, closeMenu]);
  latestRef.current = { selectable, activeIdx, choose, computePos };

  React.useLayoutEffect(() => {
    if (!open) return undefined;
    latestRef.current.computePos?.();
    if (searchable && searchRef.current?.focus) searchRef.current.focus();
    else popRef.current?.focus?.({ preventScroll: true });

    const onDocPointerDown = (e) => {
      if (popRef.current?.contains(e.target) || triggerRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onDocKeyDown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        if (triggerRef.current?.focus) triggerRef.current.focus({ preventScroll: true });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const { selectable: list } = latestRef.current;
        if (!list.length) return;
        setActiveIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const { selectable: list, activeIdx: idx, choose: pick } = latestRef.current;
        pick(list[Math.min(idx, list.length - 1)] ?? list[0]);
      } else if (e.key === 'Tab') {
        setOpen(false);
      }
    };
    const onScrollOrResize = () => latestRef.current.computePos?.();
    document.addEventListener('mousedown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, searchable]);

  const openMenu = () => {
    if (disabled) return;
    if (open) { closeMenu(true); return; }
    setQuery('');
    const idx = selectable.findIndex((o) => o.value === value);
    setActiveIdx(idx >= 0 ? idx : 0);
    setOpen(true);
  };

  const showChevron = !hideChevron && triggerLabel === undefined;
  const triggerClass = iconButton
    ? `fw-icon-btn${className ? ` ${className}` : ''}`
    : `fw-select-trigger${small ? ' fw-select-trigger-sm' : ''}${className ? ` ${className}` : ''}`;

  let lastGroup = null;
  const popup = open && typeof document !== 'undefined' ? createPortal(
    h('div', {
      ref: popRef,
      className: 'fw-dropdown-pop',
      'data-fw-dropdown-pop': 'true',
      role: mode === 'select' ? 'listbox' : 'menu',
      'aria-label': ariaLabel || placeholder,
      tabIndex: -1,
      style: pos ? { position: 'fixed', left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.maxHeight, zIndex: 2000 } : { position: 'fixed', visibility: 'hidden', zIndex: 2000 },
      onKeyDown: (e) => { if (e.key === 'Escape') e.stopPropagation(); },
    },
      searchable ? h('div', { className: 'fw-dropdown-search' },
        h('input', {
          ref: searchRef, className: 'fw-input fw-select-trigger-sm', style: { width: '100%' },
          value: query, placeholder: searchPlaceholder || placeholder, 'aria-label': searchPlaceholder || placeholder,
          onChange: (e) => { setQuery(e.target.value); setActiveIdx(0); },
        }),
      ) : null,
      h('div', { className: 'fw-dropdown-list' },
        selectable.length === 0 && !filtered.some((o) => !o.separator && !o.labelHeader) ? h('div', { className: 'fw-muted', style: { padding: '10px 12px', fontSize: 12 } }, '—') : null,
        filtered.map((item, itemIdx) => {
          if (item.separator) return h('div', { key: `sep-${itemIdx}` , className: 'fw-dropdown-sep' });
          if (item.labelHeader) return h('div', { key: `hdr-${itemIdx}-${item.label}` , className: 'fw-dropdown-group-label' }, item.label);
          const groupHeader = item.group && item.group !== lastGroup ? h('div', { key: `grp-${item.group}` , className: 'fw-dropdown-group-label' }, item.group) : null;
          lastGroup = item.group || lastGroup;
          const flatIdx = selectable.indexOf(item);
          const isActive = flatIdx === activeIdx;
          const isSelected = mode === 'select' && item.value === value;
          return h(React.Fragment, { key: `${String(item.value)}-${item.label}` },
            groupHeader,
            h('button', {
              type: 'button',
              role: mode === 'select' ? 'option' : 'menuitem',
              'aria-selected': mode === 'select' ? (isSelected ? 'true' : 'false') : undefined,
              disabled: item.disabled,
              className: `fw-dropdown-item${item.danger ? ' fw-dropdown-item-danger' : ''}${isActive ? ' fw-dropdown-item-active' : ''}${isSelected ? ' fw-dropdown-item-selected' : ''}`,
              onMouseEnter: () => { const idx = selectable.indexOf(item); if (idx >= 0) setActiveIdx(idx); },
              onClick: () => choose(item),
            },
              mode === 'select' ? h(CheckGlyph, { on: isSelected }) : null,
              h('span', { className: 'fw-dropdown-item-text' },
                h('div', { className: 'fw-dropdown-item-label' }, item.label),
                item.hint ? h('div', { className: 'fw-dropdown-item-hint' }, item.hint) : null,
              ),
            ),
          );
        }),
      ),
    ),
    document.body,
  ) : null;

  return h(React.Fragment, null,
    h('button', {
      ref: triggerRef,
      type: 'button',
      className: triggerClass,
      disabled,
      'aria-label': ariaLabel || (typeof label === 'string' ? label : placeholder),
      'aria-haspopup': mode === 'select' ? 'listbox' : 'menu',
      'aria-expanded': open ? 'true' : 'false',
      onClick: openMenu,
    },
      h('span', { className: 'fw-select-trigger-label' }, label),
      showChevron ? h(ChevronGlyph) : null,
    ),
    popup,
  );
}

export function Badge({ children, tone = '', title, style }) {
  return h('span', { className: `fw-badge${tone ? ` fw-badge-${tone}` : ''}`, title, style }, children);
}

export function SearchBar({ value, onChange, placeholder, matchCount, totalCount, t, extra, variant = 'float' }) {
  return h('div', { className: `fw-search-bar fw-search-bar-${variant}` },
    h('div', { className: 'fw-search-box' },
      h('svg', { className: 'fw-search-icon', width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': 'true' },
        h('circle', { cx: 7, cy: 7, r: 4.5 }),
        h('path', { d: 'm10.5 10.5 3.5 3.5' }),
      ),
      h('input', {
        className: 'fw-search-input',
        type: 'text',
        value,
        placeholder,
        'aria-label': placeholder,
        onChange: (e) => onChange(e.target.value),
      }),
      value ? h('button', {
        type: 'button', className: 'fw-search-clear', onClick: () => onChange(''),
        'aria-label': t('search.clear'), title: t('search.clear'),
      }, '×') : null,
    ),
    matchCount !== undefined ? h('span', { className: 'fw-muted fw-search-count' }, `${matchCount} / ${totalCount}`) : null,
    extra || null,
  );
}

export function SkillItemsList({ items = [], query = '', t }) {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter((it) => it.name.toLowerCase().includes(q) || String(it.description ?? '').toLowerCase().includes(q))
    : items;
  const shownList = filtered.length ? filtered : items;
  const shown = shownList.slice(0, 40);
  return h('div', { className: 'fw-skill-list' },
    shown.map((it) => h('div', { key: it.name, className: 'fw-skill-item' },
      h('div', { className: 'fw-row-inline', style: { justifyContent: 'space-between', flexWrap: 'nowrap' } },
        h('span', { className: 'fw-skill-name' }, it.name),
        h('span', { className: 'fw-row-inline', style: { flexWrap: 'nowrap', gap: 6 } },
          it.globalEnabled === false ? h(Badge, { tone: 'warn', title: it.globalNote || t('badge.sourceOff') }, t('badge.sourceOff')) : null,
          it.chars > 0 ? h('span', { className: 'fw-muted', style: { fontSize: 11, whiteSpace: 'nowrap' } }, `≈ ${Math.round(it.chars / 4)} tokens`) : null,
        ),
      ),
      it.description ? h('div', { className: 'fw-muted fw-clamp-2', style: { fontSize: 12 }, title: it.description }, it.description) : null,
    )),
    shownList.length > shown.length ? h('div', { className: 'fw-muted', style: { fontSize: 11 } }, `… +${shownList.length - shown.length}`) : null,
  );
}

export function LoadingBlock({ text = 'Loading…', hint, error, onRetry, retryLabel = 'Retry' }) {
  if (error) {
    return h('div', { style: { padding: '18px 8px', display: 'flex', flexDirection: 'column', gap: 10 } },
      h('div', { className: 'fw-banner fw-banner-error', role: 'alert' }, error),
      onRetry ? h('div', null, h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: onRetry }, retryLabel)) : null,
    );
  }
  return h('div', { className: 'fw-skeleton-wrap', role: 'status', 'aria-label': text },
    h('div', { className: 'fw-skeleton-bar', style: { width: '42%', height: 30 } }),
    h('div', { className: 'fw-card', style: { padding: 14 } },
      h('div', { className: 'fw-skeleton-bar', style: { width: '28%', marginBottom: 12 } }),
      h('div', { className: 'fw-skeleton-bar', style: { width: '92%' } }),
      h('div', { className: 'fw-skeleton-bar', style: { width: '84%' } }),
      h('div', { className: 'fw-skeleton-bar', style: { width: '88%' } }),
    ),
    h('div', { className: 'fw-muted', style: { fontSize: 12 } }, hint || text),
  );
}

/** Shared inventory availability state: never present an unfinished scan as empty data. */
export function InventoryNotice({ data, controller, t, busy = false, error = null }) {
  const inventory = data?.inventory ?? {};
  const status = inventory.status ?? (data?.plan ? 'ready' : 'pending');
  const retry = () => { controller.load(true).catch(() => {}); };
  if (!data?.plan) {
    if ((status === 'error' || error) && !busy) {
      const detail = inventory.error || error;
      return h('div', { className: 'fw-card fw-card-body' },
        h('div', { className: 'fw-banner fw-banner-error', role: 'alert' }, t('inventory.failed')),
        detail ? h('div', { className: 'fw-muted fw-mono', style: { fontSize: 12, overflowWrap: 'anywhere' } }, detail) : null,
        h('div', null, h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: retry }, t('retry'))),
      );
    }
    return h('div', { className: 'fw-card fw-card-body' },
      h('div', { style: { fontSize: 13, fontWeight: 500 } }, t('inventory.loading')),
      h(LoadingBlock, { text: t('inventory.loading'), hint: t('inventory.pendingHint') }),
    );
  }
  if (busy || status === 'refreshing') {
    return h('div', { className: 'fw-banner fw-banner-info', role: 'status' }, t('inventory.updating'));
  }
  if (inventory.stale || error) {
    return h('div', { className: 'fw-banner fw-banner-warn', role: 'status', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 } },
      h('span', null, t('inventory.incomplete')),
      h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: retry }, t('retry')),
    );
  }
  return null;
}

/** Single floating toast host (rendered once on shell.overlay) so layout never shifts. */
export function ToastHost({ controller, t }) {
  const view = React.useSyncExternalStore(controller.state.subscribe, controller.state.getSnapshot);
  const migrationNotice = view.data?.migrationNotice;
  const shownNoticeRef = React.useRef(null);
  React.useEffect(() => {
    if (!migrationNotice?.id || shownNoticeRef.current === migrationNotice.id) return undefined;
    const storageKey = 'dsh-focused-workspaces:migrationNoticeId';
    try {
      if (localStorage.getItem(storageKey) === String(migrationNotice.id)) {
        shownNoticeRef.current = migrationNotice.id;
        return undefined;
      }
      localStorage.setItem(storageKey, String(migrationNotice.id));
    } catch { /* storage unavailable */ }
    shownNoticeRef.current = migrationNotice.id;
    const text = migrationNotice.restoredOwners?.length
      ? t('migration.restoredBody').replace('{names}', migrationNotice.restoredOwners.join(', '))
      : t('migration.mergedBody');
    controller.showToast(text, 'warn');
    return undefined;
  }, [migrationNotice?.id, t, controller]);
  const toast = view.toast;
  if (!toast) return null;
  return createPortal(h('div', { className: 'fw-toast-host', role: toast.tone === 'error' ? 'alert' : 'status' },
    h('div', { className: `fw-toast fw-toast-${toast.tone || 'info'}` },
      h('span', { className: 'fw-toast-text' }, toast.text),
      toast.action ? h('button', {
        type: 'button', className: 'fw-toast-action',
        onClick: () => { controller.dismissToast(); toast.action.run(); },
      }, toast.action.label) : null,
      h('button', { type: 'button', className: 'fw-toast-close', 'aria-label': t('close'), onClick: controller.dismissToast }, '×'),
    ),
  ), document.body);
}
