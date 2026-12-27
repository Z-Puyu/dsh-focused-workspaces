import React from 'react';
import { h, Badge, Dropdown, NamePromptModal, ConfirmDialog, SearchBar, SkillItemsList, InventoryNotice } from './common.js';
import { countSummary } from './object-editor.js';

const DRAG_MIME = 'application/x-focused-workspaces';

function readDrag(e) {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain'));
  } catch { return null; }
}

function writeDrag(e, payload) {
  const text = JSON.stringify(payload);
  e.dataTransfer.setData(DRAG_MIME, text);
  e.dataTransfer.setData('text/plain', text);
  e.dataTransfer.effectAllowed = 'move';
}

export function GroupsTab({ data, controller, t, busy = false, error = null }) {
  const [groupQuery, setGroupQuery] = React.useState('');
  const [poolQuery, setPoolQuery] = React.useState('');
  const [openMap, setOpenMap] = React.useState({});
  const [memberOpen, setMemberOpen] = React.useState({});
  const [dragTarget, setDragTarget] = React.useState(null);
  const [poolLimit, setPoolLimit] = React.useState(100);
  const [modal, setModal] = React.useState(null); // { type:'create'|'rename'|'delete', group? }

  if (!data.plan) {
    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('groupsPage.subtitle')),
      h(InventoryNotice, { data, controller, t, busy, error }),
    );
  }

  const objects = (data.plan?.objects ?? []).filter((o) => !o.missing);
  const byId = new Map(objects.map((o) => [o.id, o]));
  const groups = data.groups ?? [];
  const groupedIds = new Set(groups.flatMap((g) => g.memberIds ?? []));

  const matchesQuery = (obj, queryText) => {
    const q = String(queryText ?? '').trim().toLowerCase();
    if (!q) return true;
    return [
      obj.title, obj.subtitle, obj.id, obj.skillMeta?.description ?? '',
      ...(obj.skills ?? []), ...(obj.skillItems ?? []).flatMap((it) => [it.name, it.description ?? '']),
    ].some((s) => String(s ?? '').toLowerCase().includes(q));
  };
  const skillHitOf = (obj, queryText) => {
    const q = String(queryText ?? '').trim().toLowerCase();
    if (!q) return false;
    return (obj.skillItems ?? []).some((it) => it.name.toLowerCase().includes(q) || String(it.description ?? '').toLowerCase().includes(q));
  };
  const byTitle = (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

  const groupMembers = (g) => (g.memberIds ?? []).map((id) => byId.get(id)).filter(Boolean).sort(byTitle);
  const ungroupedAll = objects.filter((o) => !groupedIds.has(o.id)).sort(byTitle);
  const ungroupedFiltered = ungroupedAll.filter((o) => matchesQuery(o, poolQuery));
  const groupSearching = Boolean(groupQuery.trim());
  const poolSearching = Boolean(poolQuery.trim());

  const moveMember = (memberId, groupId) => controller.actions.moveMember(memberId, groupId);

  const reorderGroupBefore = (draggedId, targetId) => {
    const ids = groups.map((g) => g.id).filter((id) => id !== draggedId);
    const at = ids.indexOf(targetId);
    ids.splice(at < 0 ? ids.length : at, 0, draggedId);
    controller.actions.reorderGroups(ids);
  };

  const moveGroupBy = (groupId, delta) => {
    const ids = groups.map((g) => g.id);
    const from = ids.indexOf(groupId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(to, 0, groupId);
    controller.actions.reorderGroups(ids);
  };

  const renderMemberRow = (memberId, currentGroupId, queryText = '') => {
    const obj = byId.get(memberId);
    if (!obj) return null;
    const groupName = currentGroupId ? (groups.find((g) => g.id === currentGroupId)?.name ?? t('ungrouped')) : t('ungrouped');
    const subtitle = obj.subtitle && !obj.subtitle.startsWith('item:') ? obj.subtitle : countSummary(obj, t);
    const items = obj.skillItems ?? [];
    const detailOpen = items.length > 0 && (memberOpen[memberId] !== undefined ? Boolean(memberOpen[memberId]) : skillHitOf(obj, queryText));
    return h('div', { key: `${currentGroupId || 'ungrouped'}:${memberId}` },
      h('div', {
        className: 'fw-tree-row',
        draggable: true,
        'data-member-id': memberId,
        title: t('groupsPage.dragTip'),
        onDragStart: (e) => { e.stopPropagation(); writeDrag(e, { type: 'member', id: memberId }); },
        onDragEnd: () => setDragTarget(null),
      },
        h('span', { className: 'fw-drag-handle', 'aria-hidden': 'true' }, '⠿'),
        h('div', { className: 'fw-item-text' },
          h('div', { className: 'fw-item-title' },
            items.length ? h('button', {
              type: 'button',
              className: `fw-caret fw-caret-btn${detailOpen ? ' fw-caret-open' : ''}`,
              'aria-expanded': detailOpen ? 'true' : 'false',
              'aria-label': `${t('detail.expandSkills')} ${obj.title}`,
              title: t('detail.expandSkills'),
              onClick: (e) => { e.stopPropagation(); setMemberOpen((prev) => ({ ...prev, [memberId]: !detailOpen })); },
            }, '▸') : null,
            obj.title,
            obj.kind !== 'bundle' ? h(Badge, { tone: 'muted', style: { marginLeft: 6 } }, t(`kind.${obj.kind}`)) : null,
          ),
          subtitle !== obj.title ? h('div', { className: 'fw-item-sub fw-clamp-2', title: subtitle }, subtitle) : null,
        ),
        h(Dropdown, {
          value: currentGroupId ?? '',
          options: [
            { value: '', label: t('ungrouped') },
            ...groups.map((g) => ({ value: g.id, label: g.name })),
          ],
          onChange: (v) => moveMember(memberId, v || null),
          triggerLabel: '⋯',
          hideChevron: true,
          iconButton: true,
          ariaLabel: `${t('groupsPage.moveTo')} ${obj.title}`,
          placeholder: `${groupName}`,
        }),
      ),
      detailOpen ? h('div', { style: { margin: '0 8px 6px 28px' } },
        h(SkillItemsList, { items, query: skillHitOf(obj, queryText) ? queryText : '', t }),
      ) : null,
    );
  };

  const renderGroupNode = (g, index) => {
    const members = groupMembers(g);
    const shown = members.filter((o) => matchesQuery(o, groupQuery));
    if (groupSearching && shown.length === 0) return null;
    const isOpen = groupSearching ? true : (openMap[g.id] ?? true);
    const isDragOver = dragTarget === g.id;

    return h('div', {
      key: g.id,
      className: `fw-group-node${isOpen ? '' : ' fw-group-node-closed'}${isDragOver ? ' fw-drag-over' : ''}`,
      'data-group-id': g.id,
      onDragOver: (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (dragTarget !== g.id) setDragTarget(g.id);
      },
      onDragLeave: (e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        if (dragTarget === g.id) setDragTarget(null);
      },
      onDrop: (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragTarget(null);
        const payload = readDrag(e);
        if (!payload) return;
        if (payload.type === 'member' && payload.id) moveMember(payload.id, g.id);
        else if (payload.type === 'group' && payload.id && payload.id !== g.id) reorderGroupBefore(payload.id, g.id);
      },
    },
      h('div', { className: 'fw-group-node-head' },
        h('span', {
          className: 'fw-drag-handle', draggable: true, title: t('groupsPage.dragGroupTip'),
          onDragStart: (e) => { e.stopPropagation(); writeDrag(e, { type: 'group', id: g.id }); },
          onDragEnd: () => setDragTarget(null),
        }, '⠿'),
        h('button', {
          type: 'button', className: 'fw-group-toggle', 'aria-expanded': isOpen ? 'true' : 'false',
          onClick: () => setOpenMap((prev) => ({ ...prev, [g.id]: !isOpen })),
        },
          h('span', { className: `fw-caret${isOpen ? ' fw-caret-open' : ''}`, 'aria-hidden': 'true' }, '▸'),
          h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' } }, g.name),
          h('span', { className: 'fw-muted', style: { fontSize: 12, fontWeight: 400 } }, `${members.length} ${t('itemsUnit')}`),
        ),
        h(Dropdown, {
          mode: 'menu',
          options: [
            { value: 'rename', label: t('groupsPage.renameAction') },
            { value: 'up', label: t('groupsPage.moveUp'), disabled: index === 0 },
            { value: 'down', label: t('groupsPage.moveDown'), disabled: index === groups.length - 1 },
            { separator: true, value: `sep-${g.id}` },
            { value: 'delete', label: t('groupsPage.delete'), danger: true },
          ],
          onChange: (action) => {
            if (action === 'rename') setModal({ type: 'rename', group: g });
            else if (action === 'delete') setModal({ type: 'delete', group: g });
            else if (action === 'up') moveGroupBy(g.id, -1);
            else if (action === 'down') moveGroupBy(g.id, 1);
          },
          triggerLabel: '⋯',
          hideChevron: true,
          iconButton: true,
          ariaLabel: `${t('groupsPage.moreActions')} ${g.name}`,
        }),
      ),
      isOpen ? h('div', { className: 'fw-group-body' },
        shown.length ? shown.map((o) => renderMemberRow(o.id, g.id, groupQuery))
          : h('div', { className: 'fw-muted', style: { padding: '8px 10px', fontSize: 12 } }, members.length ? t('empty.section') : t('empty.group')),
      ) : null,
    );
  };

  const ungroupedBody = poolSearching ? true : (openMap.__ungrouped__ ?? true);
  const groupMatchCount = groups.filter((g) => groupMembers(g).some((o) => matchesQuery(o, groupQuery))).length;
  const existingNames = modal?.type === 'create'
    ? groups.map((g) => g.name)
    : modal?.type === 'rename' ? groups.filter((g) => g.id !== modal.group.id).map((g) => g.name) : null;

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('groupsPage.subtitle')),

    h('div', { className: 'fw-group-layout' },
      h('div', { className: 'fw-group-main' },
        h(SearchBar, {
          value: groupQuery,
          onChange: setGroupQuery,
          placeholder: t('search.placeholder'),
          matchCount: groupSearching ? groupMatchCount : undefined,
          totalCount: groups.length,
          variant: 'float',
          t,
          extra: h('button', {
            type: 'button', className: 'fw-btn fw-btn-sm fw-btn-primary', onClick: () => setModal({ type: 'create' }),
          }, t('groupsPage.create')),
        }),
        groupSearching && groupMatchCount === 0
          ? h('div', { className: 'fw-muted', style: { padding: '16px 10px', textAlign: 'center', fontSize: 12 } }, t('search.noResults'))
          : (groups.length ? groups.map(renderGroupNode) : h('div', { className: 'fw-card fw-card-body fw-muted' }, t('noGroups'))),
      ),
      h('div', {
        className: `fw-card fw-ungrouped-drop fw-ungrouped-card${dragTarget === '__ungrouped__' ? ' fw-drag-over' : ''}`,
        'data-ungrouped-drop': 'true',
        onDragOver: (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (dragTarget !== '__ungrouped__') setDragTarget('__ungrouped__');
        },
        onDragLeave: (e) => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          if (dragTarget === '__ungrouped__') setDragTarget(null);
        },
        onDrop: (e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragTarget(null);
          const payload = readDrag(e);
          if (payload?.type === 'member' && payload.id) moveMember(payload.id, null);
        },
      },
        h('div', { className: 'fw-card-head', style: { borderBottom: 0, flex: 'none' } },
          h('button', {
            type: 'button', className: 'fw-group-toggle', 'aria-expanded': ungroupedBody ? 'true' : 'false',
            onClick: () => setOpenMap((prev) => ({ ...prev, __ungrouped__: !ungroupedBody })),
          },
            h('span', { className: `fw-caret${ungroupedBody ? ' fw-caret-open' : ''}`, 'aria-hidden': 'true' }, '▸'),
            h('span', { style: { fontWeight: 600 } }, t('ungrouped')),
            h('span', { className: 'fw-muted', style: { fontSize: 12 } }, String(ungroupedAll.length)),
          ),
        ),
        ungroupedBody ? h(React.Fragment, null,
          h(SearchBar, {
            value: poolQuery,
            onChange: (v) => { setPoolQuery(v); setPoolLimit(100); },
            placeholder: t('search.placeholder'),
            matchCount: poolSearching ? ungroupedFiltered.length : undefined,
            totalCount: ungroupedAll.length,
            variant: 'inline',
            t,
          }),
          h('div', { className: 'fw-muted', style: { fontSize: 11, padding: '6px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)', flex: 'none' } }, t('groupsPage.poolHint')),
          h('div', { className: 'fw-ungrouped-list' },
            ungroupedFiltered.length === 0
              ? h('div', { className: 'fw-muted', style: { padding: 10, fontSize: 12 } }, poolSearching ? t('search.noResults') : t('empty.section'))
              : ungroupedFiltered.slice(0, poolLimit).map((o) => renderMemberRow(o.id, null, poolQuery)),
            ungroupedFiltered.length > poolLimit ? h('div', { style: { padding: 6 } },
              h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => setPoolLimit((n) => n + 200) }, `${t('groupsPage.showMore')} (+${ungroupedFiltered.length - poolLimit})`),
            ) : null,
          ),
        ) : null,
      ),
    ),

    modal?.type === 'create' || modal?.type === 'rename' ? h(NamePromptModal, {
      title: modal.type === 'create' ? t('groupsPage.createTitle') : t('groupsPage.renameTitle'),
      label: t('groupsPage.nameLabel'),
      initialName: modal.type === 'rename' ? modal.group.name : '',
      placeholder: t('groupsPage.namePlaceholder'),
      confirmLabel: modal.type === 'create' ? t('groupsPage.create') : t('groupsPage.renameAction'),
      existingNames,
      onClose: () => setModal(null),
      onSubmit: (name) => {
        setModal(null);
        if (modal.type === 'create') {
          void controller.actions.createGroup(name).then((res) => {
            if (res?.group) controller.showToast(`${t('groupsPage.create')}: ${res.group.name}`, 'ok');
          });
        } else {
          controller.actions.renameGroup(modal.group.id, name);
        }
      },
      t,
    }) : null,

    modal?.type === 'delete' ? h(ConfirmDialog, {
      title: t('groupsPage.deleteConfirmTitle'),
      body: `${t('groupsPage.deleteConfirmBody')} ${modal.group.memberIds?.length ?? 0}`,
      confirmLabel: t('groupsPage.confirmDelete'),
      cancelLabel: t('cancel'), danger: true, t,
      onClose: undefined,
      onCancel: () => setModal(null),
      onConfirm: () => { setModal(null); controller.actions.deleteGroup(modal.group.id); },
    }) : null,
  );
}
