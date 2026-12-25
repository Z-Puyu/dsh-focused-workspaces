import React from 'react';
import { h, Switch, Section, Badge, LoadingBlock, ConfirmBanner } from './common.js';
import { ObjectEditor } from './object-editor.js';

export function MainPanel({ controller, t }) {
  const view = React.useSyncExternalStore(controller.state.subscribe, controller.state.getSnapshot);
  React.useEffect(() => {
    if (!view.data && view.status === 'idle') controller.load(false).catch(() => {});
  }, [controller, view.data, view.status]);

  const tabs = [
    ['presets', t('presets.title')],
    ['groups', t('groupsPage.title')],
    ['diag', t('diag.title')],
  ];

  const onTabKeyDown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const idx = tabs.findIndex(([k]) => k === view.mainTab);
    const next = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    switchTab(tabs[next][0]);
  };

  const switchTab = (key) => {
    controller.state.set({ ...controller.state.getSnapshot(), mainTab: key });
    if (key === 'diag') controller.load(true).catch(() => {});
  };

  return h('div', { className: 'fw-page fw-root' },
    h('div', { className: 'fw-page-head' },
      h('h1', null, t('panel')),
      view.toast ? h('div', { className: `fw-banner ${view.toast.tone === 'error' ? 'fw-banner-error' : 'fw-banner-info'}`, style: { marginTop: 8 }, role: 'status' }, view.toast.text) : null,
      view.saveError ? h('div', { className: 'fw-banner fw-banner-error', style: { marginTop: 8, display: 'flex', justifyContent: 'space-between', gap: 10 } },
        h('span', null, `${t('saveFailed')}：${view.saveError.message}`),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: controller.retryLast }, t('retryAction')),
      ) : null,
    ),
    h('div', { className: 'fw-tabs fw-page-tabs', role: 'tablist', 'aria-label': t('panel'), onKeyDown: onTabKeyDown },
      tabs.map(([key, label]) => h('button', {
        key, id: `fw-tab-${key}`, type: 'button', role: 'tab', 'aria-selected': view.mainTab === key ? 'true' : 'false',
        'aria-controls': `fw-panel-${key}`, tabIndex: view.mainTab === key ? 0 : -1,
        className: `fw-tab${view.mainTab === key ? ' fw-tab-active' : ''}`,
        onClick: () => switchTab(key),
      }, label)),
    ),
    h('div', { className: 'fw-page-body', role: 'tabpanel', id: `fw-panel-${view.mainTab}`, 'aria-labelledby': `fw-tab-${view.mainTab}` },
      !view.data ? h(LoadingBlock, { text: t('loading'), error: view.status === 'error' ? view.error : null, onRetry: () => controller.load(true), retryLabel: t('retry') }) : null,
      view.data && view.mainTab === 'presets' ? h(PresetsTab, { data: view.data, controller, t }) : null,
      view.data && view.mainTab === 'groups' ? h(GroupsTab, { data: view.data, controller, t }) : null,
      view.data && view.mainTab === 'diag' ? h(DiagnosticsTab, { data: view.data, controller, t }) : null,
    ),
  );
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

function PresetsTab({ data, controller, t }) {
  // Lift drafts per preset id so switching left/right never discards unsaved draft edits.
  const [drafts, setDrafts] = React.useState({});
  const [selectedId, setSelectedId] = React.useState(data.presets[0]?.id ?? null);
  const selected = data.presets.find((p) => p.id === selectedId) ?? data.presets[0] ?? null;

  const draftFor = (p) => drafts[p.id] ?? p.disabledIds;
  const dirtyFor = (p) => !sameSet(new Set(draftFor(p)), new Set(p.disabledIds));

  return h('div', { className: 'fw-split' },
    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' },
        h('span', null, t('presets.title')),
        h('button', {
          type: 'button', className: 'fw-btn fw-btn-sm fw-btn-primary',
          onClick: () => {
            void controller.mutate({ action: 'createPreset', name: t('presets.newDefaultName'), disabledIds: [] })
              .then((r) => { if (r?.preset?.id) setSelectedId(r.preset.id); });
          },
        }, t('presets.create')),
      ),
      data.presets.length === 0 ? h('div', { className: 'fw-card-body fw-muted' }, t('presets.selectHint')) : null,
      data.presets.map((p) => {
        const boundCount = Object.values(data.rules).filter((r) => r.kind === 'preset' && r.presetId === p.id).length;
        const active = selected?.id === p.id;
        return h('button', {
          key: p.id, type: 'button', 'aria-pressed': active ? 'true' : 'false',
          className: `fw-list-btn fw-list-row${active ? ' fw-list-row-active' : ''}`,
          onClick: () => setSelectedId(p.id),
        },
          h('div', { style: { textAlign: 'left' } },
            h('div', { style: { fontWeight: 500 } }, p.name, dirtyFor(p) ? h('span', { className: 'fw-badge fw-badge-warn', style: { marginLeft: 6 } }, '•') : null),
            h('div', { className: 'fw-muted', style: { fontSize: 12 } }, `${p.disabledIds.length} ${t('itemsUnit')}`),
          ),
          h('span', { className: 'fw-badge fw-badge-muted', title: t('presets.boundDirs') }, `${boundCount}`),
        );
      }),
    ),
    selected ? h(PresetEditor, {
      preset: selected,
      draftIds: draftFor(selected),
      dirty: dirtyFor(selected),
      onDraftChange: (ids) => setDrafts((prev) => ({ ...prev, [selected.id]: ids })),
      onSaved: () => setDrafts((prev) => { const next = { ...prev }; delete next[selected.id]; return next; }),
      data, controller, t,
    }) : h('div', { className: 'fw-card fw-card-body fw-muted' }, t('presets.selectHint')),
  );
}

function PresetEditor({ preset, draftIds, dirty, onDraftChange, onSaved, data, controller, t }) {
  const [name, setName] = React.useState(preset.name);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [bindDir, setBindDir] = React.useState('');

  React.useEffect(() => { setName(preset.name); }, [preset.id, preset.name]);

  const draftSet = new Set(draftIds);
  const boundRules = Object.entries(data.rules).filter(([, r]) => r.kind === 'preset' && r.presetId === preset.id);
  const dirTitle = (key) => data.dirs.find((d) => d.key === key)?.title || key;

  const toggleDraft = (topId, enabled) => {
    const next = new Set(draftIds);
    if (enabled) next.delete(topId);
    else next.add(topId);
    onDraftChange([...next]);
  };

  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== preset.name) controller.mutate({ action: 'renamePreset', presetId: preset.id, name: trimmed });
    else setName(preset.name);
  };

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
    h('div', { className: 'fw-banner fw-banner-warn' },
      `${t('presets.liveBanner')}：${preset.name} · ${boundRules.length} ${t('presets.syncCount')}。${t('presets.editHint')}`),
    h('div', { className: 'fw-toolbar' },
      h('input', { className: 'fw-input', value: name, 'aria-label': t('presets.nameLabel'), style: { width: 220 }, onChange: (e) => setName(e.target.value), onBlur: commitName, onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); } }),
      dirty ? h('span', { className: 'fw-badge fw-badge-warn' }, t('presets.dirty')) : h('span', { className: 'fw-badge' }, t('savedShort')),
      h('button', {
        type: 'button', className: 'fw-btn fw-btn-primary', disabled: !dirty,
        onClick: () => {
          void controller.mutate({ action: 'updatePresetDisabled', presetId: preset.id, disabledIds: draftIds }).then((res) => {
            if (res !== undefined) {
              onSaved();
              controller.showToast(t('presets.savedPreset'));
            }
          });
        },
      }, `${t('presets.saveDraft')}${boundRules.length ? ` (${boundRules.length})` : ''}`),
      dirty ? h('button', { type: 'button', className: 'fw-btn', onClick: () => onDraftChange(preset.disabledIds) }, t('presets.discard')) : null,
      h('span', { className: 'fw-spacer' }),
      h('button', { type: 'button', className: 'fw-btn', onClick: () => controller.mutate({ action: 'copyPreset', presetId: preset.id, newName: `${preset.name} ${t('presets.copySuffix')}` }) }, t('presets.copy')),
      h('button', { type: 'button', className: 'fw-btn fw-btn-danger', onClick: () => setConfirmDelete(true) }, t('presets.delete')),
    ),

    confirmDelete ? h(ConfirmBanner, {
      title: t('presets.deleteConfirmTitle'),
      body: `${t('presets.deleteConfirmBody')}${boundRules.length ? ` (${boundRules.map(([k]) => dirTitle(k)).join(', ')})` : ''}`,
      confirmLabel: t('presets.confirmDelete'),
      cancelLabel: t('presets.cancel'),
      onCancel: () => setConfirmDelete(false),
      onConfirm: () => { setConfirmDelete(false); controller.mutate({ action: 'deletePreset', presetId: preset.id }); },
    }) : null,

    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' }, t('presets.boundDirs')),
      h('div', { className: 'fw-card-body' },
        boundRules.length === 0 ? h('div', { className: 'fw-muted' }, t('presets.noneBound')) : boundRules.map(([key]) => h('div', { key, className: 'fw-row-inline', style: { justifyContent: 'space-between' } },
          h('span', { className: 'fw-mono' }, dirTitle(key)),
          h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => controller.mutate({ action: 'setCustomDisabled', dir: key, disabledIds: preset.disabledIds }) }, t('presets.keepCustom')),
        )),
        h('div', { className: 'fw-row-inline' },
          h('select', { className: 'fw-select', style: { flex: 1, minWidth: 180 }, value: bindDir, onChange: (e) => setBindDir(e.target.value), 'aria-label': t('presets.bindPlaceholder') },
            h('option', { value: '' }, t('presets.bindPlaceholder')),
            (data.dirs ?? []).map((d) => h('option', { key: d.key, value: d.path }, d.title || d.path)),
          ),
          h('button', { type: 'button', className: 'fw-btn', disabled: !bindDir, onClick: () => { controller.mutate({ action: 'setRulePreset', dir: bindDir, presetId: preset.id }); setBindDir(''); } }, t('presets.bindAction')),
        ),
      ),
    ),

    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-body' },
        h(ObjectEditor, { data, disabledIds: draftIds, onToggleObject: toggleDraft, t, showToolTransfer: false }),
      ),
    ),
  );
}

function GroupsTab({ data, controller, t }) {
  const [selectedId, setSelectedId] = React.useState(data.groups[0]?.id ?? null);
  const selected = data.groups.find((g) => g.id === selectedId) ?? data.groups[0] ?? null;
  const [newName, setNewName] = React.useState('');
  const [renameText, setRenameText] = React.useState('');
  const [poolQuery, setPoolQuery] = React.useState('');
  const [dragOver, setDragOver] = React.useState('');
  const [confirmDeleteId, setConfirmDeleteId] = React.useState(null);

  React.useEffect(() => { if (selected) setRenameText(selected.name); }, [selected?.id, selected?.name]);

  const groupedIds = new Set(data.groups.flatMap((g) => g.memberIds));
  const poolItems = (data.plan.objects ?? []).filter((o) => !groupedIds.has(o.id) && (!poolQuery.trim() || `${o.title} ${o.subtitle}`.toLowerCase().includes(poolQuery.trim().toLowerCase())));

  const readDrag = (e) => {
    try { return JSON.parse(e.dataTransfer.getData('application/x-focused-workspaces') || e.dataTransfer.getData('text/plain')); } catch { return null; }
  };
  const writeDrag = (e, payload) => {
    e.dataTransfer.setData('application/x-focused-workspaces', JSON.stringify(payload));
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  };

  const moveMember = (memberId, groupId, index) => controller.mutate({ action: 'moveMember', memberId, groupId, index });

  const renderMemberRow = (memberId, fromGroupId) => {
    const obj = (data.plan.objects ?? []).find((o) => o.id === memberId);
    const title = obj?.title ?? memberId;
    return h('div', {
      key: `${fromGroupId || 'pool'}:${memberId}`,
      className: 'fw-item fw-item-main',
      draggable: true,
      onDragStart: (e) => writeDrag(e, { type: 'member', id: memberId }),
      style: { cursor: 'grab', borderBottom: '1px solid var(--dsw-alias-border-l1)', borderRadius: 0 },
    },
      h('span', { className: 'fw-muted', title: t('groupsPage.dragTip'), 'aria-hidden': 'true' }, '⠿'),
      h('div', { className: 'fw-item-text' },
        h('div', { className: 'fw-item-title' }, title),
        h('div', { className: 'fw-item-sub' }, obj?.subtitle || memberId),
      ),
      h('select', {
        className: 'fw-select', style: { height: 26, minHeight: 26, fontSize: 12 }, value: fromGroupId ?? '',
        'aria-label': `${t('groupsPage.moveTo')} ${title}`,
        onChange: (e) => { const v = e.target.value; moveMember(memberId, v === '' ? null : v); },
      },
        h('option', { value: '' }, t('groupsPage.ungrouped')),
        data.groups.map((g) => h('option', { key: g.id, value: g.id }, g.name)),
      ),
    );
  };

  const createGroup = () => {
    void controller.mutate({ action: 'createGroup', name: newName.trim() || t('groupsPage.newDefaultName') })
      .then((res) => { if (res?.group?.id) setSelectedId(res.group.id); });
    setNewName('');
  };

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h('div', { className: 'fw-muted' }, t('groupsPage.dragGroupReorder')),
    h('div', { className: 'fw-split' },
      h('div', { className: 'fw-card' },
        h('div', { className: 'fw-card-head' },
          h('span', null, t('groups')),
          h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-primary', onClick: createGroup }, t('groupsPage.create')),
        ),
        h('div', { style: { padding: 10, borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
          h('input', { className: 'fw-input', style: { width: '100%' }, placeholder: t('groupsPage.newName'), 'aria-label': t('groupsPage.newName'), value: newName, onChange: (e) => setNewName(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter') createGroup(); } }),
        ),
        data.groups.map((g) => {
          const active = selected?.id === g.id;
          return h('div', {
            key: g.id,
            role: 'button',
            tabIndex: 0,
            'aria-pressed': active ? 'true' : 'false',
            draggable: true,
            className: `fw-list-row${active ? ' fw-list-row-active' : ''}${dragOver === `row:${g.id}` ? ' fw-drag-over' : ''}`,
            onClick: () => setSelectedId(g.id),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedId(g.id); } },
            onDragStart: (e) => writeDrag(e, { type: 'group', id: g.id }),
            onDragOver: (e) => { e.preventDefault(); setDragOver(`row:${g.id}`); },
            onDragLeave: () => setDragOver(''),
            onDrop: (e) => {
              e.preventDefault();
              setDragOver('');
              const payload = readDrag(e);
              if (!payload) return;
              if (payload.type === 'member' && payload.id) moveMember(payload.id, g.id);
              else if (payload.type === 'group' && payload.id && payload.id !== g.id) {
                const ids = data.groups.map((x) => x.id).filter((id) => id !== payload.id);
                const at = ids.indexOf(g.id);
                ids.splice(at < 0 ? ids.length : at, 0, payload.id);
                controller.mutate({ action: 'reorderGroups', orderedIds: ids });
              }
            },
          },
            h('div', null, h('div', null, g.name), h('div', { className: 'fw-muted', style: { fontSize: 11 } }, `${g.memberIds.length}`)),
            h('span', { className: 'fw-muted', 'aria-hidden': 'true' }, '⠿'),
          );
        }),
      ),

      selected ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h('div', { className: 'fw-card' },
          h('div', { className: 'fw-card-head' },
            h('input', {
              className: 'fw-input', value: renameText, 'aria-label': t('presets.nameLabel'),
              onChange: (e) => setRenameText(e.target.value),
              onBlur: () => { if (renameText.trim() && renameText.trim() !== selected.name) controller.mutate({ action: 'renameGroup', groupId: selected.id, name: renameText.trim() }); },
              onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); },
            }),
            h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-danger', onClick: () => setConfirmDeleteId(selected.id) }, t('groupsPage.delete')),
          ),
          confirmDeleteId === selected.id ? h('div', { style: { padding: '10px 14px 0' } },
            h(ConfirmBanner, {
              title: t('groupsPage.deleteConfirmTitle'),
              body: t('groupsPage.deleteConfirmBody'),
              confirmLabel: t('groupsPage.confirmDelete'),
              cancelLabel: t('presets.cancel'),
              onCancel: () => setConfirmDeleteId(null),
              onConfirm: () => { setConfirmDeleteId(null); controller.mutate({ action: 'deleteGroup', groupId: selected.id }); },
            }),
          ) : null,
          h('div', { className: 'fw-card-body' },
            h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('groupsPage.members')),
            selected.memberIds.length ? selected.memberIds.map((id) => renderMemberRow(id, selected.id)) : h('div', { className: 'fw-muted' }, '—'),
          ),
        ),
        h(PoolCard, { poolItems, renderMemberRow, poolQuery, setPoolQuery, t }),
      ) : h('div', { className: 'fw-card' },
        h('div', { className: 'fw-card-body fw-muted' }, t('groupsPage.noGroupSelected')),
        h(PoolCard, { poolItems, renderMemberRow, poolQuery, setPoolQuery, t }),
      ),
    ),
  );
}

function PoolCard({ poolItems, renderMemberRow, poolQuery, setPoolQuery, t }) {
  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' }, t('groupsPage.pool'), h('span', { className: 'fw-badge fw-badge-muted' }, String(poolItems.length))),
    h('div', { className: 'fw-card-body' },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('groupsPage.poolHint')),
      h('input', { className: 'fw-input', placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'), value: poolQuery, onChange: (e) => setPoolQuery(e.target.value) }),
    ),
    h('div', { style: { maxHeight: 360, overflowY: 'auto' } },
      poolItems.slice(0, 150).map((o) => renderMemberRow(o.id, null)),
      poolItems.length > 150 ? h('div', { className: 'fw-muted', style: { padding: 8 } }, `… +${poolItems.length - 150}`) : null,
    ),
  );
}

function DiagnosticsTab({ data, controller, t }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
    data.loadBackupPath ? h('div', { className: 'fw-banner fw-banner-error' }, `${t('diag.loadBackup')}：${data.loadBackupPath}`) : null,
    h(UnassignedCard, { data, controller, t }),
    h(LinksCard, { data, controller, t }),
    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' },
        h('span', null, t('diag.liveTitle')),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => controller.load(true) }, t('refresh')),
      ),
      h('div', { style: { overflowX: 'auto' } },
        !data.diagnostics?.sessions?.length ? h('div', { className: 'fw-card-body fw-muted' }, t('diag.emptySessions')) : h('table', { className: 'fw-table' },
          h('thead', null, h('tr', null, h('th', null, t('diag.colSession')), h('th', null, t('diag.colCwd')), h('th', null, t('diag.colRule')), h('th', null, t('diag.colCounts')))),
          h('tbody', null, data.diagnostics.sessions.map((s) => h('tr', { key: s.sessionId },
            h('td', { className: 'fw-mono' }, s.sessionId.slice(0, 12)),
            h('td', { className: 'fw-mono' }, s.cwd),
            h('td', null, s.policy?.presetName || s.policy?.source || '—'),
            h('td', null, `${s.counts.tools} ${t('unit.tools')} · ${s.counts.sections} ${t('unit.sections')} · ${s.counts.skills} ${t('unit.skills')}`),
          ))),
        ),
      ),
    ),
    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' }, t('diag.logs')),
      h('div', { className: 'fw-card-body' },
        h('div', { className: 'fw-row-inline', style: { justifyContent: 'space-between' } },
          h('span', null, t('diag.agentTool')),
          h(Switch, { checked: data.settings?.agentTool !== false, onChange: (next) => controller.mutate({ action: 'setAgentTool', enabled: next }), label: t('diag.agentTool') }),
        ),
        h('div', { className: 'fw-muted fw-mono' }, `${t('diag.storagePath')}: ${data.storePath}`),
        h('div', null, h('a', { className: 'fw-btn fw-btn-sm', href: controller.exportUrl(), download: true }, t('diag.exportBackup'))),
        data.events?.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          data.events.map((ev, i) => h('div', { key: `${ev.at}-${i}`, className: ev.level === 'error' ? 'fw-error-text' : 'fw-warn-text', style: { fontSize: 12 } }, `[${new Date(ev.at).toLocaleTimeString()}] ${ev.message}`)),
        ) : h('div', { className: 'fw-muted' }, t('diag.noLogs')),
      ),
    ),
  );
}

function UnassignedCard({ data, controller, t }) {
  const [query, setQuery] = React.useState('');
  const owners = (data.plan.objects ?? []).filter((o) => /^(bundle|builtin|row):/.test(o.id) && !o.missing);
  const filter = (items) => (items ?? []).filter((it) => !query.trim() || it.name.toLowerCase().includes(query.trim().toLowerCase()));

  const renderGroup = (title, items) => {
    const list = filter(items);
    if (!list.length) return null;
    return h(Section, { key: title, title, count: list.length },
      list.slice(0, 80).map((it) => h('div', { key: it.id, className: 'fw-item fw-item-main', style: { borderBottom: '1px solid var(--dsw-alias-border-l1)', borderRadius: 0 } },
        h('div', { className: 'fw-item-text' },
          h('div', { className: 'fw-mono' }, it.name, h('span', { className: 'fw-muted' }, ` · ${it.chars} chars`)),
          it.preview ? h('div', { className: 'fw-item-sub' }, it.preview.slice(0, 120)) : null,
        ),
        h('select', { className: 'fw-select', style: { maxWidth: 200, height: 28, minHeight: 28 }, value: '', 'aria-label': `${t('diag.chooseOwner')} ${it.name}`, onChange: (e) => { if (e.target.value) controller.mutate({ action: 'assignItem', itemId: it.id, target: e.target.value }); } },
          h('option', { value: '' }, t('diag.chooseOwner')),
          owners.map((o) => h('option', { key: o.id, value: o.id }, o.title)),
        ),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => controller.mutate({ action: 'setStandalone', itemId: it.id, standalone: true }) }, t('diag.makeStandalone')),
      )),
      list.length > 80 ? h('div', { className: 'fw-muted', style: { padding: 8 } }, `… +${list.length - 80}`) : null,
    );
  };

  const total = (data.plan.unassigned?.tools?.length ?? 0) + (data.plan.unassigned?.sections?.length ?? 0) + (data.plan.unassigned?.contexts?.length ?? 0);

  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' }, t('diag.unassignedTitle')),
    h('div', { className: 'fw-card-body' },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.unassignedHint')),
      h('input', { className: 'fw-input', placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'), value: query, onChange: (e) => setQuery(e.target.value) }),
    ),
    h('div', { style: { padding: '0 12px 12px' } },
      renderGroup(t('detail.tools'), data.plan.unassigned?.tools),
      renderGroup(t('detail.sections'), data.plan.unassigned?.sections),
      renderGroup(t('detail.contexts'), data.plan.unassigned?.contexts),
      total === 0 ? h('div', { className: 'fw-muted', style: { padding: 8 } }, '✓') : null,
    ),
  );
}

function LinksCard({ data, controller, t }) {
  const [q, setQ] = React.useState('');
  const bundles = (data.plan.objects ?? []).filter((o) => o.kind === 'bundle');
  const linkTargetBundle = (obj) => {
    if (data.links?.[obj.key] !== undefined) return data.links[obj.key];
    return obj.currentBundleId ?? '__auto__';
  };

  // Gather MCP link rows from all known servers, and skill link rows from all skills (including bundle-linked ones).
  const mcpRows = (data.plan.mcpAllServers ?? []).map((srv) => {
    const linkKey = `mcp:${srv}`;
    const owner = (data.plan.objects ?? []).find((o) => o.mcpServers?.includes(srv));
    return { key: `mcp:${srv}`, label: srv, currentBundleId: owner?.kind === 'bundle' ? owner.id : null };
  });

  const skillNameSet = new Set();
  for (const o of data.plan.objects ?? []) for (const s of o.skills ?? []) skillNameSet.add(s);
  const skillRows = [...skillNameSet].sort().filter((n) => !q.trim() || n.toLowerCase().includes(q.trim().toLowerCase())).map((name) => {
    const linkKey = `skill:${name}`;
    const owner = (data.plan.objects ?? []).find((o) => o.skills?.includes(name) && /^(bundle|builtin):/.test(o.id));
    return { key: linkKey, label: name, currentBundleId: owner ? owner.id : null };
  });

  const linkSelect = (row) => {
    const value = data.links?.[row.key] ?? (row.currentBundleId ?? '__auto__');
    return h('select', {
      className: 'fw-select', style: { maxWidth: 260, height: 28, minHeight: 28 }, value,
      'aria-label': `${t('diag.linksTitle')} ${row.label}`,
      onChange: (e) => {
        const v = e.target.value;
        controller.mutate({ action: 'setLink', key: row.key, value: v === '__auto__' ? null : v });
      },
    },
      h('option', { value: '__auto__' }, t('diag.autoLink')),
      h('option', { value: 'independent' }, t('diag.independentOption')),
      bundles.map((b) => h('option', { key: b.id, value: b.id }, `${t('diag.linkToBundle')}：${b.title}`)),
    );
  };

  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' }, t('diag.linksTitle')),
    h('div', { className: 'fw-card-body' },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.linksHint')),
      h(Section, { title: t('diag.linkMcpTitle'), count: mcpRows.length, defaultOpen: false },
        mcpRows.map((row) => h('div', { key: row.key, className: 'fw-row-inline', style: { justifyContent: 'space-between', padding: '4px 0' } }, h('span', null, row.label), linkSelect(row))),
      ),
      h('div', { style: { marginTop: 8 } },
        h('input', { className: 'fw-input', placeholder: `${t('diag.linkSkillTitle')} · ${t('search.placeholder')}`, 'aria-label': t('search.placeholder'), value: q, onChange: (e) => setQ(e.target.value) }),
      ),
      h('div', { style: { maxHeight: 240, overflowY: 'auto' } },
        skillRows.slice(0, 40).map((row) => h('div', { key: row.key, className: 'fw-row-inline', style: { justifyContent: 'space-between', padding: '4px 0' } }, h('span', null, row.label), linkSelect(row))),
        skillRows.length > 40 ? h('div', { className: 'fw-muted', style: { fontSize: 12, padding: 4 } }, `… +${skillRows.length - 40}`) : null,
      ),
    ),
  );
}
