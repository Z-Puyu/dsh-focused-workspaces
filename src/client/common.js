import React from 'react';
import { createPortal } from 'react-dom';
import { CSS } from './styles.js';

export const h = React.createElement;

export function Styles() {
  return h('style', { 'data-owner': 'dsh-focused-workspaces' }, CSS);
}

export function Switch({ checked, onChange, label, disabled = false, title }) {
  return h('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': checked ? 'true' : 'false',
    'aria-label': label,
    title,
    disabled,
    className: 'fw-switch',
    onClick: () => onChange(!checked),
  }, h('span', { className: 'fw-thumb' }));
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';

/** Modal dialog shell: Escape and Tab ownership, initial and return focus. */
export function Modal({ title, subtitle, closeLabel = 'Close', onClose, children, footer }) {
  const dialogRef = React.useRef(null);
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;

  React.useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return undefined;
    const doc = el.ownerDocument;
    const previous = doc.activeElement;
    const initial = el.querySelector('[data-modal-autofocus]') || el.querySelector(FOCUSABLE) || el;
    if (!el.contains(doc.activeElement)) initial.focus({ preventScroll: true });

    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (doc.activeElement?.closest?.('[role="menu"]') && event.key === 'Escape') return;
      if (event.key === 'Escape' && !event.shiftKey && !event.repeat) {
        event.preventDefault();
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
      doc.removeEventListener('keydown', onKeyDown);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(h('div', { className: 'fw-modal-root', role: 'presentation' },
    h('div', { className: 'fw-modal-mask', 'aria-hidden': 'true', onClick: onClose }),
    h('div', { ref: dialogRef, className: 'fw-modal-card fw-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1, 'data-shortcut-modal': 'other' },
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

/** Inline confirmation banner that takes focus on mount and closes on Escape. */
export function ConfirmBanner({ title, body, confirmLabel, cancelLabel, onConfirm, onCancel }) {
  const cancelRef = React.useRef(null);
  React.useEffect(() => { cancelRef.current?.focus(); }, []);
  React.useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return h('div', { className: 'fw-banner fw-banner-warn', role: 'alertdialog', 'aria-label': title },
    h('div', { style: { fontWeight: 600 } }, title),
    body ? h('div', { style: { margin: '4px 0 10px' } }, body) : null,
    h('div', { className: 'fw-row-inline' },
      h('button', { ref: cancelRef, type: 'button', className: 'fw-btn fw-btn-sm', onClick: onCancel }, cancelLabel),
      h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-primary', onClick: onConfirm }, confirmLabel),
    ),
  );
}

export function Badge({ children, tone = '', title }) {
  return h('span', { className: `fw-badge${tone ? ` fw-badge-${tone}` : ''}`, title }, children);
}

export function LoadingBlock({ text = 'Loading…', error, onRetry, retryLabel = 'Retry' }) {
  if (error) {
    return h('div', { style: { padding: '18px 8px', display: 'flex', flexDirection: 'column', gap: 10 } },
      h('div', { className: 'fw-banner fw-banner-error', role: 'alert' }, error),
      onRetry ? h('div', null, h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: onRetry }, retryLabel)) : null,
    );
  }
  return h('div', { style: { padding: '24px 8px', color: 'var(--dsw-alias-label-tertiary)' } }, text);
}
