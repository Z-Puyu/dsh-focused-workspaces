import React from 'react';
import { h, Modal, Badge, LoadingBlock, Dropdown, ConfirmDialog, InventoryNotice } from './common.js';
import { ObjectSwitches } from './object-editor.js';
import { PresetCreateModal } from './preset-modal.js';
import { resolveDirPolicy, normaliseDir, isAncestorDir } from '../../lib/policy.mjs';

export function WorkspaceModal({ store: dialogStore, controller, t, selectPanel }) {
  const request = React.useSyncExternalStore(dialogStore.subscribe, dialogStore.getSnapshot);
  if (!request) return null;
  return h(ModalContent, { key: `${request.workspaceId}|${request.path || ''}`, request, controller, t, selectPanel });
}

function ModalContent({ request, controller, t, selectPanel }) {
  const view = React.useSyncExternalStore(controller.state.subscribe, controller.state.getSnapshot);
  const data = view.data;
  const close = controller.closeDialog;
  const modalTitle = `${t('modalTitle')} · ${request.label || ''}`;
  React.useEffect(() => controller.watchInventory(), [controller]);
  const [confirmPresetId, setConfirmPresetId] = React.useState(null);
  const [createOpen, setCreateOpen] = React.useState(false);

  if (!data) {
    return h(Modal, { title: modalTitle, closeLabel: t('close'), onClose: close },
      h(LoadingBlock, {
        text: t('loading'), hint: t('loadingHint'),
        error: view.status === 'error' ? view.error : null,
        onRetry: () => controller.load(false).catch(() => {}), retryLabel: t('retry'),
      }),
    );
  }
  if (!data.plan) {
    return h(Modal, { title: modalTitle, closeLabel: t('close'), onClose: close },
      h(InventoryNotice, { data, controller, t, busy: view.refreshing, error: view.error }),
    );
  }

  const workspaceEntry = (data.dirs ?? []).find((d) => d.id && d.id === request.workspaceId);
  const dir = workspaceEntry?.path || request.path || '';
  if (!dir) {
    return h(Modal, { title: modalTitle, closeLabel: t('close'), onClose: close },
      h('div', { className: 'fw-banner fw-banner-error' }, t('loading')),
      h('button', { type: 'button', className: 'fw-btn', onClick: () => controller.load(true).catch(() => {}) }, t('refresh')),
    );
  }

  const policy = resolveDirPolicy(data, dir);
  const targetKey = normaliseDir(dir);
  const ownRuleEntry = data.rules?.[targetKey] ?? null;
  const hasOwnRule = Boolean(policy.key && policy.key === targetKey);
  const hasAncestorRule = Object.keys(data.rules ?? {}).some((k) => k !== targetKey && isAncestorDir(k, targetKey));
  const disabledSet = new Set(policy.disabledIds);
  const approxTokens = Math.round((data.plan.objects ?? []).filter((o) => disabledSet.has(o.id) && o.globalEnabled !== false).reduce((sum, o) => sum + (o.chars || 0), 0) / 4);

  const ruleBadge = h(Badge, {
    tone: policy.source === 'preset' ? '' : 'muted', title: policy.key,
  }, ruleBadgeText(policy, t));

  const resetOptionLabel = hasAncestorRule ? t('inheritParent') : t('defaultAllEnabled');
  // Only an own binding preselects its preset id; inherited presets show as inherited text and can be clicked to bind explicitly.
  const presetValue = policy.source === 'preset' && policy.presetId ? policy.presetId : '__custom__';
  const presetPlaceholder = policy.kind === 'preset'
    ? (policy.source === 'preset-inherited' ? `${t('ruleSourcePresetInh')}${policy.presetName}` : (policy.presetName || t('presetBind')))
    : (hasOwnRule ? t('ruleSourceCustom') : resetOptionLabel);

  const snapshotRule = () => {
    if (ownRuleEntry) return { ...ownRuleEntry, ...(ownRuleEntry.disabledIds ? { disabledIds: [...ownRuleEntry.disabledIds] } : {}) };
    if (policy.key === targetKey && policy.kind === 'preset') return { kind: 'preset', presetId: policy.presetId };
    return { kind: 'custom', disabledIds: [...policy.disabledIds] };
  };

  const runResetRule = () => {
    const snap = snapshotRule();
    void controller.actions.clearRule(dir).then((res) => {
      if (res !== undefined) {
        controller.showToast(resetOptionLabel, 'info', { label: t('undo'), run: () => controller.actions.restoreRule(dir, snap) });
      }
    });
  };

  const applyPreset = (presetId) => {
    controller.actions.setRulePreset(dir, presetId);
  };

  const notifyDetached = (presetId) => {
    controller.showToast(t('detachedToCustom'), 'info', { label: t('rebindPreset'), run: () => controller.actions.setRulePreset(dir, presetId) });
  };

  const onToggleObject = (topId, enabled) => {
    const prevPresetId = policy.source === 'preset' ? policy.presetId : null;
    controller.actions.toggleObject(dir, topId, enabled);
    if (prevPresetId) notifyDetached(prevPresetId);
  };

  const onGroupBatch = (memberIds, enabled) => {
    const prevPresetId = policy.source === 'preset' ? policy.presetId : null;
    controller.actions.groupBatch(dir, memberIds, enabled);
    if (prevPresetId) notifyDetached(prevPresetId);
  };

  const footer = h(React.Fragment, null,
    h('div', { className: 'fw-row-inline' },
      view.saveError
        ? h('span', { className: 'fw-error-text' }, `${t('saveFailed')}`)
        : h('span', null, view.pending > 0 ? t('saving') : t('saveStatus')),
      view.saveError ? h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => { void controller.retryLast(); } }, t('retryAction')) : null,
    ),
    h('div', { className: 'fw-row-inline' },
      h('button', { type: 'button', className: 'fw-btn', onClick: () => { controller.openMainPanel(); selectPanel(); } }, t('openPanel')),
      h('button', { type: 'button', className: 'fw-btn fw-btn-primary', onClick: close }, t('close')),
    ),
  );

  return h(React.Fragment, null,
    h(Modal, { title: modalTitle, subtitle: dir, closeLabel: t('close'), onClose: close, footer },
      h(InventoryNotice, { data, controller, t, busy: view.refreshing, error: view.error }),
      h('div', { className: 'fw-toolbar' },
        ruleBadge,
        approxTokens > 0 ? h('span', { className: 'fw-muted', style: { fontSize: 12 } }, `${t('approxSave')} ≈ ${approxTokens} tokens/轮`) : null,
        h('span', { className: 'fw-spacer' }),
        h(Dropdown, {
          value: presetValue,
          options: [
            { value: '__reset__', label: resetOptionLabel },
            ...(data.presets ?? []).map((p) => ({ value: p.id, label: p.name })),
          ],
          placeholder: presetPlaceholder,
          ariaLabel: t('presetBind'),
          onChange: (v) => {
            if (v === '__reset__') { runResetRule(); return; }
            if (policy.kind === 'custom' && policy.disabledIds.length > 0 && v !== presetValue) {
              setConfirmPresetId(v);
            } else if (v !== presetValue) {
              applyPreset(v);
            }
          },
        }),
        h('button', {
          type: 'button', className: 'fw-btn',
          onClick: () => setCreateOpen(true),
        }, t('presetFromCurrent')),
      ),

      view.error ? h('div', { className: 'fw-banner fw-banner-error', role: 'alert' }, view.error) : null,
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('policyDetourHint')),

      h(ObjectSwitches, {
        data,
        disabledIds: policy.disabledIds,
        onToggleObject,
        onGroupBatch,
        showGroupSwitch: true,
        groupSwitchTitle: t('groupBatchHint'),
        initialView: 'group',
        filterLabelKey: 'filter.onlyDisabled',
        t,
      }),

      h('div', { className: 'fw-row-inline fw-muted', style: { fontSize: 12, justifyContent: 'space-between' } },
        h('span', null, t('ownershipInDiag')),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-ghost', onClick: () => { controller.openMainPanel('diag'); selectPanel(); } }, t('goDiagBtn')),
      ),
    ),

    confirmPresetId ? h(ConfirmDialog, {
      title: t('presets.bindOverwriteTitle'),
      body: `${t('presets.bindOverwriteBody')} (${policy.disabledIds.length} ${t('itemsUnit')})`,
      confirmLabel: t('confirm'), cancelLabel: t('cancel'), t,
      onCancel: () => setConfirmPresetId(null),
      onConfirm: () => { const id = confirmPresetId; setConfirmPresetId(null); applyPreset(id); },
    }) : null,

    createOpen ? h(PresetCreateModal, {
      data, initialSource: 'current', currentIds: policy.disabledIds,
      defaultName: request.label || '', sourceTitle: t('presets.sourceCurrent'),
      controller, t,
      onClose: () => setCreateOpen(false),
    }) : null,
  );
}

function ruleBadgeText(policy, t) {
  if (policy.source === 'preset') return `${t('ruleSourcePreset')}${policy.presetName}`;
  if (policy.source === 'preset-inherited') return `${t('ruleSourcePresetInh')}${policy.presetName}`;
  if (policy.source === 'custom') return t('ruleSourceCustom');
  if (policy.source === 'custom-inherited') return t('ruleSourceCustomInh');
  return t('ruleSourceNone');
}
