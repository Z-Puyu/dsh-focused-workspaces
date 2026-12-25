import React from 'react';
import { h, Switch, Section, Badge, SearchBar, SkillItemsList } from './common.js';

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

function ObjectDetail({ obj, t, query = '' }) {
  const blocks = [];
  const addBlock = (label, names, kind) => {
    if (!names?.length) return;
    blocks.push(h('div', { key: `${kind}-block` },
      h('div', { className: 'fw-muted', style: { marginBottom: 4 } }, `${label} (${names.length})`),
      h(ChipList, { items: names }),
    ));
  };
  addBlock(t('detail.tools'), obj.tools, 'tool');
  addBlock(t('detail.sections'), obj.sections, 'section');
  addBlock(t('detail.contexts'), obj.contexts, 'context');
  if (obj.skillItems?.length) {
    blocks.push(h('div', { key: 'skill-items-block' },
      h('div', { className: 'fw-muted', style: { marginBottom: 4 } }, `${t('detail.skills')} (${obj.skillItems.length})`),
      h(SkillItemsList, { items: obj.skillItems, query, t }),
    ));
  } else {
    addBlock(t('detail.skills'), obj.skills, 'skill');
  }

  if (obj.mcpServers?.length || obj.kind === 'mcp') {
    blocks.push(h('div', { key: 'mcp-block' },
      h('div', { className: 'fw-muted', style: { marginBottom: 4 } }, `${t('detail.mcp')} (${obj.mcpServers?.length ?? 0})`),
      h(ChipList, { items: obj.mcpServers }),
    ));
  }
  if (obj.globalNote) blocks.push(h('div', { key: 'note', className: 'fw-warn-text' }, obj.globalNote));
  if (obj.skillMeta?.description) {
    blocks.push(h('div', { key: 'desc' }, h('span', { className: 'fw-muted' }, `${t('detail.skillDesc')}：`), obj.skillMeta.description));
  }
  return h('div', { className: 'fw-item-detail' }, blocks.length ? blocks : h('div', { className: 'fw-muted' }, t('empty.summary')));
}

export function ObjectRow({ obj, disabledHere, onToggle, groupTag, t, query = '', lockGlobalOff = true }) {
  const [manualExpanded, setManualExpanded] = React.useState(null);
  const q = query.trim().toLowerCase();
  const skillHit = Boolean(q) && (obj.skillItems ?? []).some((it) =>
    it.name.toLowerCase().includes(q) || String(it.description ?? '').toLowerCase().includes(q));
  const expanded = manualExpanded === null ? skillHit : manualExpanded;
  // Live mode mirrors effective state; draft mode edits the draft disabledIds list directly so global-off items can be removed.
  const switchChecked = lockGlobalOff ? (obj.globalEnabled !== false && !disabledHere) : !disabledHere;
  const approxTokens = obj.chars > 0 ? Math.round(obj.chars / 4) : 0;
  const globalOffHint = lockGlobalOff && obj.globalEnabled === false
    ? (!disabledHere ? t('switch.ruleKeptGlobalOff') : (obj.globalNote || t('badge.sourceOff')))
    : '';

  return h('div', { className: `fw-item${switchChecked ? '' : ' fw-item-off'}`, 'data-object-id': obj.id },
    h('div', { className: 'fw-item-main' },
      h(Switch, {
        checked: switchChecked,
        disabled: lockGlobalOff && obj.globalEnabled === false,
        label: `${t('switch.label')}${obj.title}`,
        title: globalOffHint || (switchChecked ? t('switch.enabled') : t('switch.disabled')),
        onChange: (next) => onToggle(obj.id, next),
      }),
      h('div', { className: 'fw-item-text' },
        h('div', { className: 'fw-item-title' },
          obj.title,
          obj.kind !== 'bundle' ? h(Badge, { tone: 'muted', style: { marginLeft: 6 } }, t(`kind.${obj.kind}`)) : null,
          groupTag ? h(Badge, { tone: 'muted', title: groupTag }, groupTag) : null,
          obj.globalEnabled === false ? h(Badge, { tone: 'warn', title: globalOffHint || obj.globalNote }, t('badge.sourceOff')) : null,
          obj.missing ? h(Badge, { tone: 'warn' }, t('badge.missing')) : null,
        ),
        h('div', { className: 'fw-item-sub' },
          countSummary(obj, t),
          approxTokens ? ` · ≈ ${approxTokens} tokens` : '',
          lockGlobalOff && obj.globalEnabled === false && !disabledHere ? ` · ${t('switch.resumeAfterGlobal')}` : '',
        ),
      ),
      h('div', { className: 'fw-item-right' },
        h('button', {
          type: 'button', className: 'fw-btn fw-btn-sm', 'aria-expanded': expanded ? 'true' : 'false',
          onClick: () => setManualExpanded(!expanded),
        }, expanded ? t('detail.hide') : t('detail.show')),
      ),
    ),
    expanded ? h(ObjectDetail, { obj, t, query: skillHit ? q : '' }) : null,
  );
}

/**
 * Shared switch tree/list used by WorkspaceModal (live switches, group batch) and PresetEditor (draft switches).
 * In group view, group headers separate expand/collapse (left button) from tri-state switch (right Switch).
 * The ungrouped section never has a bulk switch.
 */
export function ObjectSwitches({
  data, disabledIds, onToggleObject, onGroupBatch, showGroupSwitch = false,
  initialView = 'group', filterLabelKey = 'filter.onlyDisabled', t, mode = 'live',
}) {
  const lockGlobalOff = mode !== 'draft';
  const [query, setQuery] = React.useState('');
  const [onlyOff, setOnlyOff] = React.useState(false);
  const [viewMode, setViewMode] = React.useState(initialView);
  const [openMap, setOpenMap] = React.useState({});

  const disabled = new Set(disabledIds ?? []);
  const allObjects = (data?.plan?.objects ?? []).filter((o) => !o.missing);
  const byId = new Map(allObjects.map((o) => [o.id, o]));
  const groups = data?.groups ?? [];
  const memberGroup = new Map();
  for (const g of groups) for (const id of g.memberIds ?? []) if (!memberGroup.has(id)) memberGroup.set(id, g);

  const matches = (obj) => {
    if (onlyOff && !disabled.has(obj.id) && !(lockGlobalOff && obj.globalEnabled === false)) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [
      obj.title, obj.subtitle, obj.id, obj.skillMeta?.description ?? '',
      ...(obj.skills ?? []), ...(obj.skillItems ?? []).flatMap((it) => [it.name, it.description ?? '']),
    ].some((s) => String(s ?? '').toLowerCase().includes(q));
  };

  const renderRows = (items, showGroupTag = false) => items.map((obj) => h(ObjectRow, {
    key: obj.id,
    obj,
    disabledHere: disabled.has(obj.id),
    onToggle: onToggleObject,
    groupTag: showGroupTag ? (memberGroup.get(obj.id)?.name ?? null) : null,
    query,
    lockGlobalOff,
    t,
  }));

  const isOpen = (key, fallback) => openMap[key] ?? fallback;
  const setOpen = (key, next, fallback) => setOpenMap((prev) => ({ ...prev, [key]: next ?? !(prev[key] ?? fallback) }));

  const renderGroupNode = (key, title, members, openFallback, bulk, emptyText) => {
    const isFiltering = Boolean(query.trim()) || onlyOff;
    const open = isFiltering ? true : isOpen(key, openFallback);
    const filteredMembers = members.filter(matches);
    if (isFiltering && filteredMembers.length === 0) return null;
    const switchable = lockGlobalOff ? members.filter((m) => m.globalEnabled !== false) : members;
    const enabledInSwitchable = switchable.filter((m) => !disabled.has(m.id)).length;
    const enabledCount = members.filter((m) => !disabled.has(m.id) && (lockGlobalOff ? m.globalEnabled !== false : true)).length;
    // Tri-state tracks only switchable members so a globally-disabled member never traps the group in partial (enable-only) state.
    const tri = switchable.length === 0 ? 'off' : (enabledInSwitchable === switchable.length ? 'on' : enabledInSwitchable === 0 ? 'off' : 'partial');
    const triLabel = tri === 'on' ? t('groupTriAll') : tri === 'partial' ? t('groupTriPartial') : t('groupTriNone');
    const nextEnable = tri !== 'on';
    const groupOffCount = members.filter((m) => m.globalEnabled === false).length;

    return h('div', {
      key, className: `fw-group-node${open ? '' : ' fw-group-node-closed'}`, 'data-group-key': key,
    },
      h('div', { className: 'fw-group-node-head' },
        h('button', {
          type: 'button', className: 'fw-group-toggle', 'aria-expanded': open ? 'true' : 'false',
          onClick: () => setOpen(key, !open, openFallback),
        },
          h('span', { className: `fw-caret${open ? ' fw-caret-open' : ''}`, 'aria-hidden': 'true' }, '▸'),
          showGroupSwitch && bulk ? h('span', { className: `fw-dot fw-dot-${tri}`, 'aria-hidden': 'true' }) : null,
          h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' } }, title),
          h('span', { className: 'fw-muted', style: { fontSize: 12, fontWeight: 400 } },
            bulk && showGroupSwitch
              ? (members.length ? `${triLabel} · ${enabledCount}/${members.length}` : `${members.length} ${t('itemsUnit')}`)
              : `${members.length} ${t('itemsUnit')}`),
          groupOffCount ? h('span', { className: 'fw-muted', style: { fontSize: 11, fontWeight: 400 } }, `· ${groupOffCount} ${t('globalOffSuffix')}`) : null,
        ),
        bulk && showGroupSwitch && onGroupBatch ? h(Switch, {
          checked: tri === 'on',
          indeterminate: tri === 'partial',
          disabled: switchable.length === 0,
          label: `${title} ${nextEnable ? t('groupEnable') : t('groupDisable')}`,
          title: nextEnable ? t('groupEnable') : t('groupDisable'),
          onChange: (next) => onGroupBatch(
            (next ? members : switchable).map((m) => m.id),
            next,
          ),
        }) : null,
      ),
      open ? h('div', { className: 'fw-group-body' },
        filteredMembers.length ? renderRows(filteredMembers, false)
          : h('div', { className: 'fw-muted', style: { padding: '8px 10px', fontSize: 12 } }, emptyText || t('empty.group')),
      ) : null,
    );
  };

  const groupedIds = new Set(groups.flatMap((g) => g.memberIds ?? []));
  const ungroupedItems = allObjects.filter((o) => !groupedIds.has(o.id)).sort((a, b) => a.title.localeCompare(b.title));

  const isFiltering = Boolean(query.trim()) || onlyOff;
  const matchedTotal = isFiltering ? allObjects.filter(matches).length : undefined;
  const hasAnyMatch = !isFiltering || matchedTotal > 0;

  const listBody = viewMode === 'group'
    ? h('div', { style: { flexShrink: 0 } },
      groups.map((g) => renderGroupNode(
        g.id,
        g.name,
        (g.memberIds ?? []).map((id) => byId.get(id)).filter(Boolean),
        true,
        true,
        t('empty.group'),
      )),
      renderGroupNode('__ungrouped__', t('ungrouped'), ungroupedItems, true, false, t('empty.section')),
      groups.length === 0 && !isFiltering ? h('div', { className: 'fw-muted', style: { fontSize: 12, padding: '0 2px 6px' } }, t('noGroups')) : null,
    )
    : h('div', { style: { flexShrink: 0 } },
      renderTypePartitions(allObjects, matches, renderRows, openMap, setOpenMap, t, isFiltering),
    );

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 } },
    h(SearchBar, {
      value: query,
      onChange: setQuery,
      placeholder: t('search.placeholder'),
      matchCount: matchedTotal,
      totalCount: allObjects.length,
      variant: 'float',
      t,
      extra: h('label', { className: 'fw-row-inline', style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', flexWrap: 'nowrap', whiteSpace: 'nowrap' } },
        h('input', { type: 'checkbox', checked: onlyOff, onChange: (e) => setOnlyOff(e.target.checked) }),
        t(filterLabelKey),
      ),
    }),
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '0 2px' } },
      h('div', { className: 'fw-seg', role: 'group', 'aria-label': t('groupsPage.title') },
        h('button', {
          type: 'button', className: `fw-seg-btn${viewMode === 'group' ? ' fw-seg-btn-active' : ''}`,
          'aria-pressed': viewMode === 'group' ? 'true' : 'false', onClick: () => setViewMode('group'),
        }, t('viewGroup')),
        h('button', {
          type: 'button', className: `fw-seg-btn${viewMode === 'type' ? ' fw-seg-btn-active' : ''}`,
          'aria-pressed': viewMode === 'type' ? 'true' : 'false', onClick: () => setViewMode('type'),
        }, t('viewType')),
      ),
    ),
    !hasAnyMatch ? h('div', { className: 'fw-muted', style: { padding: '16px 10px', textAlign: 'center', fontSize: 12 } }, t('search.noResults')) : listBody,
  );
}

function renderTypePartitions(allObjects, matches, renderRows, openMap, setOpenMap, t, isFiltering) {
  const partitions = [
    { key: 'part:plugin', title: t('part.plugins'), items: allObjects.filter((o) => o.category === 'plugin'), open: true },
    { key: 'part:mcp', title: t('part.mcp'), items: allObjects.filter((o) => o.category === 'mcp'), open: true },
    { key: 'part:skill', title: t('part.skills'), items: allObjects.filter((o) => o.category === 'skill'), open: true },
    { key: 'part:builtin', title: t('part.builtins'), items: allObjects.filter((o) => o.category === 'builtin'), open: false },
    { key: 'part:other', title: t('part.other'), items: allObjects.filter((o) => o.category === 'other'), open: false },
  ];
  return partitions.map((part) => {
    const items = part.items.filter(matches);
    if ((part.key === 'part:other' || isFiltering) && items.length === 0) return null;
    const open = isFiltering ? true : (openMap[part.key] ?? part.open);
    return h(Section, {
      key: part.key,
      title: part.title,
      count: `${items.length}/${part.items.length}`,
      defaultOpen: part.open,
      open,
      onToggle: (next) => setOpenMap((prev) => ({ ...prev, [part.key]: next })),
    }, items.length ? renderRows(items, true) : h('div', { className: 'fw-muted', style: { padding: '4px 10px' } }, t('empty.section')));
  });
}
