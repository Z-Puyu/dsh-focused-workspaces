import React from 'react';
import { h, Switch, Section, Badge } from './common.js';
import { itemIdOf } from '../../lib/policy.mjs';

export function countSummary(obj, t) {
  const parts = [];
  const c = obj.counts ?? {};
  if (c.tools) parts.push(`${c.tools} ${t('unit.tools')}`);
  if (c.sections) parts.push(`${c.sections} ${t('unit.sections')}`);
  if (c.contexts) parts.push(`${c.contexts} ${t('unit.contexts')}`);
  if (c.skills) parts.push(`${c.skills} ${t('unit.skills')}`);
  if (c.mcpServers) parts.push(`${c.mcpServers} ${t('unit.mcp')}`);
  return parts.length ? parts.join(' · ') : t('empty.summary');
}

export function ChipList({ items, emptyText }) {
  if (!items || !items.length) return h('span', { className: 'fw-muted' }, emptyText || '—');
  const shown = items.slice(0, 40);
  return h('div', { className: 'fw-mini-list' },
    shown.map((text) => h('span', { key: text, className: 'fw-chip', title: text }, text)),
    items.length > shown.length ? h('span', { className: 'fw-chip' }, `… +${items.length - shown.length}`) : null,
  );
}

function TransferRow({ kind, name, onAssign, t }) {
  const itemId = itemIdOf(kind, name);
  const owners = onAssign.owners ?? [];
  return h('div', { className: 'fw-row-inline', style: { justifyContent: 'space-between', padding: '2px 0' } },
    h('span', { className: 'fw-mono' }, name),
    h('select', {
      className: 'fw-select',
      style: { height: 24, minHeight: 24, fontSize: 11, maxWidth: 240 },
      value: '',
      'aria-label': `${t('transfer.label')} ${name}`,
      onChange: (e) => {
        const v = e.target.value;
        if (v === '') return;
        onAssign(itemId, v === '__auto__' ? null : v === '__none__' ? 'none' : v);
      },
    },
      h('option', { value: '' }, t('transfer.placeholder')),
      h('option', { value: '__auto__' }, t('transfer.auto')),
      h('option', { value: '__none__' }, t('transfer.unassign')),
      owners.map((o) => h('option', { key: o.id, value: o.id }, `${t(`kind.${o.kind}`)} · ${o.title}`)),
    ),
  );
}

/**
 * Top-object list shared by workspace modal (live switches, strictly read-only details)
 * and preset draft editor (draft switches, strictly draft-local switches).
 */
export function ObjectEditor({
  data, disabledIds, onToggleObject, onAssignItem, onStandalone, onUnlink, t, showToolTransfer = false, allowUnlink = false,
}) {
  const [query, setQuery] = React.useState('');
  const [onlyOff, setOnlyOff] = React.useState(false);
  const [expandedId, setExpandedId] = React.useState(null);
  const [builtinsOpen, setBuiltinsOpen] = React.useState(false);
  const disabled = new Set(disabledIds ?? []);
  const allObjects = data?.plan?.objects ?? [];
  const owners = allObjects.filter((o) => /^(bundle|builtin|row):/.test(o.id) && !o.missing);
  const ownerPicker = { owners };

  const matches = (obj) => {
    if (onlyOff && !disabled.has(obj.id)) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return [obj.title, obj.subtitle, obj.id, obj.skillMeta?.description ?? ''].some((s) => String(s).toLowerCase().includes(q));
  };

  const partitions = [
    { key: 'plugin', title: t('part.plugins'), items: allObjects.filter((o) => o.category === 'plugin'), open: true },
    { key: 'mcp', title: t('part.mcp'), items: allObjects.filter((o) => o.category === 'mcp'), open: true },
    { key: 'skill', title: t('part.skills'), items: allObjects.filter((o) => o.category === 'skill'), open: true },
    { key: 'builtin', title: t('part.builtins'), items: allObjects.filter((o) => o.category === 'builtin'), controlledOpen: builtinsOpen, setOpen: setBuiltinsOpen },
    { key: 'other', title: t('part.other'), items: allObjects.filter((o) => o.category === 'other'), open: false },
  ];

  const renderRow = (obj) => {
    const isDisabledHere = disabled.has(obj.id);
    const switchChecked = !isDisabledHere && obj.globalEnabled !== false;
    const isExpanded = expandedId === obj.id;
    const approxTokens = obj.chars > 0 ? Math.round(obj.chars / 4) : 0;

    return h('div', { key: obj.id, className: `fw-item${switchChecked ? '' : ' fw-item-off'}` },
      h('div', { className: 'fw-item-main' },
        Switch({
          checked: switchChecked,
          disabled: obj.globalEnabled === false,
          label: `${t('switch.label')}${obj.title}`,
          title: obj.globalNote || (switchChecked ? t('switch.enabled') : t('switch.disabled')),
          onChange: (next) => onToggleObject(obj.id, next),
        }),
        h('div', { className: 'fw-item-text' },
          h('div', { className: 'fw-item-title' },
            obj.title,
            obj.kind !== 'bundle' ? h('span', { className: 'fw-badge fw-badge-muted', style: { marginLeft: 6 } }, t(`kind.${obj.kind}`)) : null,
            obj.globalEnabled === false ? h('span', { className: 'fw-badge fw-badge-warn', style: { marginLeft: 6 } }, t('badge.sourceOff')) : null,
            obj.missing ? h('span', { className: 'fw-badge fw-badge-warn', style: { marginLeft: 6 } }, t('badge.missing')) : null,
          ),
          h('div', { className: 'fw-item-sub' },
            countSummary(obj, t),
            approxTokens ? ` · ≈ ${approxTokens} tokens` : '',
          ),
        ),
        h('div', { className: 'fw-item-right' },
          allowUnlink && obj.category === 'other' && onStandalone ? h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-ghost', onClick: () => onStandalone(obj.id, false), title: t('standalone.removeHint') }, t('standalone.remove')) : null,
          h('button', { type: 'button', className: 'fw-btn fw-btn-sm', 'aria-expanded': isExpanded ? 'true' : 'false', onClick: () => setExpandedId(isExpanded ? null : obj.id) }, isExpanded ? t('detail.hide') : t('detail.show')),
        ),
      ),
      isExpanded ? renderDetail(obj, { onAssignItem, onUnlink, allowUnlink, ownerPicker, showToolTransfer, t }) : null,
    );
  };

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
    h('div', { className: 'fw-row-inline' },
      h('input', { className: 'fw-input fw-search', placeholder: t('search.placeholder'), value: query, onChange: (e) => setQuery(e.target.value), 'aria-label': t('search.placeholder') }),
      h('label', { className: 'fw-row-inline', style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer' } },
        h('input', { type: 'checkbox', checked: onlyOff, onChange: (e) => setOnlyOff(e.target.checked) }),
        t('filter.onlyDisabled'),
      ),
    ),
    partitions.map((part) => {
      const items = part.items.filter(matches);
      if (part.key === 'other' && items.length === 0) return null;
      return h(Section, {
        key: part.key,
        title: part.title,
        count: `${items.length}/${part.items.length}`,
        defaultOpen: part.open,
        open: part.controlledOpen !== undefined ? part.controlledOpen : undefined,
        onToggle: part.setOpen ? (next) => part.setOpen(next) : undefined,
      }, items.length ? items.map(renderRow) : h('div', { className: 'fw-muted', style: { padding: '4px 10px' } }, t('empty.section')));
    }),
  );
}

function renderDetail(obj, { onAssignItem, onUnlink, allowUnlink, ownerPicker, showToolTransfer, t }) {
  const blocks = [];
  const addBlock = (label, names, kind) => {
    if (!names?.length) return;
    blocks.push(h('div', { key: `${kind}-block` },
      h('div', { className: 'fw-muted', style: { marginBottom: 4 } }, `${label} (${names.length})`),
      h(ChipList, { items: names }),
      onAssignItem && showToolTransfer && kind !== 'skill' && kind !== 'mcp' ? h('details', { style: { marginTop: 4 } },
        h('summary', { className: 'fw-muted', style: { cursor: 'pointer', fontSize: 12 } }, t('transfer.detailsToggle')),
        h('div', { style: { marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 } },
          names.map((n) => h(TransferRow, { key: n, kind, name: n, onAssign: (id, target) => onAssignItem({ itemId: id, target }), t })),
        ),
      ) : null,
    ));
  };

  addBlock(t('detail.tools'), obj.tools, 'tool');
  addBlock(t('detail.sections'), obj.sections, 'section');
  addBlock(t('detail.contexts'), obj.contexts, 'context');
  addBlock(t('detail.skills'), obj.skills, 'skill');

  if (obj.mcpServers?.length || obj.kind === 'mcp') {
    blocks.push(h('div', { key: 'mcp-block' },
      h('div', { className: 'fw-muted', style: { marginBottom: 4 } }, `${t('detail.mcp')} (${obj.mcpServers?.length ?? 0})`),
      obj.mcpServers?.length ? h('div', { className: 'fw-mini-list' },
        obj.mcpServers.map((srv) => h('span', { key: srv, className: 'fw-chip' },
          srv,
          allowUnlink && obj.kind === 'bundle' && onUnlink ? h('button', {
            type: 'button', style: { border: 0, background: 'none', cursor: 'pointer', padding: '0 2px', color: 'inherit', font: 'inherit' },
            title: t('unlink.mcp'), 'aria-label': `${t('unlink.mcp')} ${srv}`, onClick: () => onUnlink(`mcp:${srv}`, 'independent'),
          }, '×') : null,
        )),
      ) : h('span', { className: 'fw-muted' }, '—'),
    ));
  }

  if (obj.globalNote) blocks.push(h('div', { key: 'note', className: 'fw-warn-text' }, obj.globalNote));
  if (obj.skillMeta?.description) {
    blocks.push(h('div', { key: 'desc' }, h('span', { className: 'fw-muted' }, `${t('detail.skillDesc')}：`), obj.skillMeta.description));
  }

  return h('div', { className: 'fw-item-detail' }, blocks.length ? blocks : h('div', { className: 'fw-muted' }, t('empty.summary')));
}
