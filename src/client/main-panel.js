import React from 'react';
import { h, Switch, Badge, LoadingBlock, ConfirmDialog, Dropdown, InventoryNotice } from './common.js';
import { ObjectSwitches } from './object-editor.js';
import { PresetCreateModal } from './preset-modal.js';
import { GroupsTab } from './groups-panel.js';
import { DiagnosticsTab } from './diag-panel.js';
import { uniquePresetName } from '../../lib/policy.mjs';

export function MainPanel({ controller, t }) {
  const view = React.useSyncExternalStore(controller.state.subscribe, controller.state.getSnapshot);
  React.useEffect(() => controller.watchInventory(), [controller]);
  React.useEffect(() => {
    if (!view.data && view.status === 'idle') controller.load(false).catch(() => {});
  }, [controller, view.data, view.status]);
  const inventory = view.data?.inventory;
  const hasPlanNotice = Boolean(view.data?.plan) && (view.refreshing || inventory?.status === 'refreshing' || inventory?.stale);

  const tabs = [
    ['presets', t('presets.title')],
    ['groups', t('groupsPage.title')],
    ['diag', t('diag.title')],
  ];

  const switchTab = (key) => {
    controller.state.set({ ...controller.state.getSnapshot(), mainTab: key });
  };

  const onTabKeyDown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const idx = tabs.findIndex(([k]) => k === view.mainTab);
    const next = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    switchTab(tabs[next][0]);
  };

  return h('div', { className: 'fw-page fw-root' },
    h('div', { className: 'fw-page-head' },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } },
        h('h1', { style: { margin: 0 } }, t('panel')),
        h('div', { className: 'fw-row-inline', style: { fontSize: 12 } },
          view.data && view.lastLoadedAt ? h('span', { className: 'fw-muted' }, `${t('updatedAt')} ${new Date(view.lastLoadedAt).toLocaleTimeString()}`) : null,
          h('span', { className: 'fw-muted', role: 'status' }, view.pending > 0 ? t('saving') : (view.data ? t('savedShort') : '')),
          h('button', {
            type: 'button', className: 'fw-btn fw-btn-sm', disabled: view.refreshing,
            onClick: () => controller.load(true).catch(() => {}),
          }, view.refreshing ? t('inventory.refreshingShort') : t('refresh')),
        ),
      ),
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
      hasPlanNotice ? h('div', { style: { marginBottom: 10 } }, h(InventoryNotice, { data: view.data, controller, t, busy: view.refreshing })) : null,
      view.error && view.data?.plan ? h('div', { className: 'fw-banner fw-banner-error', role: 'alert', style: { marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 } },
        h('span', null, view.error),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => controller.load(true).catch(() => {}) }, t('retry')),
      ) : null,
      view.saveError ? h('div', { className: 'fw-banner fw-banner-error', role: 'alert', style: { marginBottom: 10, display: 'flex', justifyContent: 'space-between', gap: 10 } },
        h('span', null, `${t('saveFailed')}（${view.saveError.message}）`),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => { void controller.retryLast(); } }, t('retryAction')),
      ) : null,
      !view.data ? h(LoadingBlock, {
        text: t('loading'), hint: t('loadingHint'),
        error: view.status === 'error' ? view.error : null,
        onRetry: () => controller.load(false).catch(() => {}), retryLabel: t('retry'),
      }) : null,
      view.data && view.mainTab === 'presets' ? h(PresetsTab, { data: view.data, view, controller, t }) : null,
      view.data && view.mainTab === 'groups' ? h(GroupsTab, { data: view.data, controller, t, busy: view.refreshing, error: view.error }) : null,
      view.data && view.mainTab === 'diag' ? h(DiagnosticsTab, { data: view.data, controller, t, busy: view.refreshing, error: view.error }) : null,
    ),
  );
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export function isDraftDirty(draft, preset) {
  return draft.name !== preset.name || !sameSet(new Set(draft.disabledIds), new Set(preset.disabledIds));
}

function PresetsTab({ data, view, controller, t }) {
  const [createModal, setCreateModal] = React.useState(null);
  const selectedId = view.selectedPresetId ?? data.presets[0]?.id ?? null;
  const selected = data.presets.find((p) => p.id === selectedId) ?? data.presets[0] ?? null;
  const drafts = view.presetDrafts ?? {};
  const hasPlan = Boolean(data.plan);

  const draftFor = (p) => drafts[p.id] ?? { name: p.name, disabledIds: p.disabledIds };
  const dirtyFor = (p) => isDraftDirty(draftFor(p), p);

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
    h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('presets.subtitle')),
    h('div', { className: 'fw-split' },
      h('div', { className: 'fw-card' },
        h('div', { className: 'fw-card-head' },
          h('span', null, t('presets.title')),
          h('button', {
            type: 'button', className: 'fw-btn fw-btn-sm fw-btn-primary',
            onClick: () => setCreateModal({ initialSource: 'blank', defaultName: '' }),
          }, t('presets.create')),
        ),
        data.presets.length === 0
          ? h('div', { className: 'fw-card-body fw-muted', style: { fontSize: 12 } }, t('presets.selectHintLeft'))
          : data.presets.map((p) => {
              const boundCount = Object.values(data.rules).filter((r) => r.kind === 'preset' && r.presetId === p.id).length;
              const active = selected?.id === p.id;
              const dirty = dirtyFor(p);
              return h('button', {
                key: p.id, type: 'button', 'aria-pressed': active ? 'true' : 'false',
                className: `fw-list-btn fw-list-row${active ? ' fw-list-row-active' : ''}`,
                onClick: () => controller.state.set({ ...controller.state.getSnapshot(), selectedPresetId: p.id }),
              },
                h('div', { style: { textAlign: 'left', minWidth: 0 } },
                  h('div', { style: { fontWeight: 500 } },
                    p.name,
                    dirty ? h(Badge, { tone: 'warn', style: { marginLeft: 6 } }, t('unsaved')) : null,
                  ),
                  h('div', { className: 'fw-muted', style: { fontSize: 12 } }, `${p.disabledIds.length} ${hasPlan ? t('itemsUnit') : t('inventory.savedRecords')}`),
                ),
                h(Badge, { tone: 'muted', title: t('presets.boundDirs') }, String(boundCount)),
              );
            }),
      ),
      selected ? h(PresetEditor, {
        key: selected.id,
        preset: selected,
        draft: draftFor(selected),
        dirty: dirtyFor(selected),
        onDraftChange: (patch) => controller.setPresetDraft(selected.id, patch),
        onDiscard: () => controller.clearPresetDraft(selected.id),
        onCopyAsNew: () => setCreateModal({
          initialSource: 'copy', initialSourceId: selected.id, defaultName: `${selected.name} ${t('presets.copySuffix')}`,
        }),
        data, controller, t, busy: view.refreshing, error: view.error,
      }) : h('div', { className: 'fw-card fw-card-body fw-muted' }, t('presets.selectHintRight')),
    ),
    createModal ? h(PresetCreateModal, {
      data, ...createModal, controller, t,
      onClose: () => setCreateModal(null),
      onCreated: (id) => controller.state.set({ ...controller.state.getSnapshot(), selectedPresetId: id }),
    }) : null,
  );
}

function PresetEditor({ preset, draft, dirty, onDraftChange, onDiscard, onCopyAsNew, data, controller, t, busy = false, error = null }) {
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [bindDir, setBindDir] = React.useState('');

  const draftIds = draft.disabledIds;
  const draftSet = new Set(draftIds);
  const boundRules = Object.entries(data.rules).filter(([, r]) => r.kind === 'preset' && r.presetId === preset.id);
  const unboundDirs = (data.dirs ?? []).filter((d) => !(data.rules[d.key]?.kind === 'preset' && data.rules[d.key]?.presetId === preset.id));
  const dirPath = (key) => data.dirs.find((d) => d.key === key)?.path || key;

  const toggleDraft = (topId, enabled) => {
    const next = new Set(draftIds);
    if (enabled) next.delete(topId);
    else next.add(topId);
    onDraftChange({ disabledIds: [...next] });
  };

  const toggleGroupDraft = (memberIds, enabled) => {
    const next = new Set(draftIds);
    for (const id of memberIds ?? []) {
      if (enabled) next.delete(id);
      else next.add(id);
    }
    onDraftChange({ disabledIds: [...next] });
  };

  const cleanName = draft.name.trim();
  const otherPresets = data.presets.filter((p) => p.id !== preset.id);
  const predictedName = cleanName ? uniquePresetName(otherPresets, cleanName) : '';
  const nameClash = cleanName && predictedName.toLowerCase() !== cleanName.toLowerCase();

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
    h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('presets.editHint')),

    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-body' },
        h('div', { className: 'fw-toolbar', style: { flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('input', {
              className: 'fw-input', value: draft.name, 'aria-label': t('presets.nameLabel'),
              style: { width: 220 }, placeholder: t('presets.namePlaceholder'),
              onChange: (e) => onDraftChange({ name: e.target.value }),
            }),
            nameClash ? h('div', { className: 'fw-muted', style: { fontSize: 11 } }, t('presets.duplicateHint').replace('{name}', predictedName)) : null,
          ),
          dirty ? h(Badge, { tone: 'warn' }, t('presets.dirty')) : h(Badge, { tone: 'ok' }, t('savedShort')),
          h('button', {
            type: 'button', className: 'fw-btn fw-btn-primary', disabled: !dirty || !cleanName,
            onClick: () => {
              void controller.actions.updatePreset(preset.id, cleanName, draftIds).then((res) => {
                if (res !== undefined) controller.showToast(t('presets.savedPreset'), 'ok');
              });
            },
          }, `${t('presets.saveDraft')}${boundRules.length ? ` (${boundRules.length})` : ''}`),
          h('button', { type: 'button', className: 'fw-btn', disabled: !dirty, onClick: onDiscard }, t('presets.discard')),
          h('span', { className: 'fw-spacer' }),
          h('button', { type: 'button', className: 'fw-btn', onClick: onCopyAsNew }, t('presets.copy')),
          h('button', { type: 'button', className: 'fw-btn fw-btn-danger', onClick: () => setConfirmDelete(true) }, t('presets.delete')),
        ),

        h('div', { className: 'fw-muted', style: { fontSize: 12 } },
          `${boundRules.length} ${t('presets.directBound')}`,
        ),
      ),
    ),

    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' }, t('presets.boundDirs')),
      h('div', { className: 'fw-card-body' },
        boundRules.length === 0 ? h('div', { className: 'fw-muted' }, t('presets.noneBound')) : boundRules.map(([key]) => h('div', { key, className: 'fw-row-inline', style: { justifyContent: 'space-between' } },
          h('span', { className: 'fw-mono', style: { overflowWrap: 'anywhere' }, title: key }, dirPath(key)),
          h('button', {
            type: 'button', className: 'fw-btn fw-btn-sm', title: t('presets.keepCustom'),
            onClick: () => controller.actions.setCustomDisabled(key, preset.disabledIds),
          }, t('presets.unbind')),
        )),
        h('div', { className: 'fw-row-inline' },
          h(Dropdown, {
            value: bindDir,
            options: unboundDirs.map((d) => ({ value: d.path, label: d.title || d.path, hint: d.path })),
            onChange: setBindDir,
            ariaLabel: t('presets.bindPlaceholder'),
            placeholder: t('presets.bindPlaceholder'),
            className: 'fw-bind-dir-select',
          }),
          h('button', {
            type: 'button', className: 'fw-btn', disabled: !bindDir,
            onClick: () => { controller.actions.setRulePreset(bindDir, preset.id); setBindDir(''); },
          }, t('presets.bindAction')),
        ),
      ),
    ),

    data.plan
      ? h('div', { className: 'fw-card' },
          h('div', { className: 'fw-card-body' },
            h(ObjectSwitches, {
              data,
              disabledIds: draftIds,
              onToggleObject: toggleDraft,
              onGroupBatch: toggleGroupDraft,
              t,
              showGroupSwitch: true,
              groupSwitchTitle: t('presets.groupDraftHint'),
              initialView: 'group',
              filterLabelKey: 'filter.onlyDisabled',
            }),
          ),
        )
      : h(InventoryNotice, { data, controller, t, busy, error }),

    confirmDelete ? h(ConfirmDialog, {
      title: t('presets.deleteConfirmTitle'),
      body: `${t('presets.deleteConfirmBody')}${boundRules.length ? ` (${boundRules.map(([k]) => dirPath(k)).join(', ')})` : ''}`,
      confirmLabel: t('presets.confirmDelete'),
      cancelLabel: t('cancel'), danger: true, t,
      onCancel: () => setConfirmDelete(false),
      onConfirm: () => {
        setConfirmDelete(false);
        onDiscard();
        controller.actions.deletePreset(preset.id);
      },
    }) : null,
  );
}
