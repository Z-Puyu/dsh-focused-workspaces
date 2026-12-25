import React from 'react';
import { h, Modal, Badge, LoadingBlock, Section } from './common.js';
import { ObjectEditor } from './object-editor.js';
import { resolveDirPolicy } from '../../lib/policy.mjs';

export function GroupStrip({ data, dirKey, disabledIds, actions, onManage, t }) {
  const disabled = new Set(disabledIds);
  const byId = new Map((data.plan.objects ?? []).map((o) => [o.id, o]));
  const groups = data.groups ?? [];
  if (!groups.length) {
    return h('div', { className: 'fw-banner fw-banner-info', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
      h('span', { className: 'fw-muted' }, t('noGroups')),
      h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: onManage }, t('editGroups')),
    );
  }

  return h(Section, {
    title: t('groups'),
    count: groups.length,
    defaultOpen: true,
    right: h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-ghost', onClick: onManage }, t('editGroups')),
  },
    groups.map((g) => {
      const members = g.memberIds.map((id) => byId.get(id)).filter(Boolean);
      if (!members.length) return null;
      // Mirror row switch state (global-disabled switches are also off) so tri-state matches visible switches.
      const enabledCount = members.filter((m) => !disabled.has(m.id) && m.globalEnabled !== false).length;
      const tri = enabledCount === members.length ? 'on' : enabledCount === 0 ? 'off' : 'partial';
      const triLabel = tri === 'on' ? t('groupTriAll') : tri === 'partial' ? t('groupTriPartial') : t('groupTriNone');
      const nextEnable = tri !== 'on';
      const toggleActionLabel = nextEnable ? t('groupEnable') : t('groupDisable');
      return h('div', { key: g.id, className: 'fw-group-row' },
        h('button', {
          type: 'button',
          className: 'fw-tri-btn',
          title: toggleActionLabel,
          onClick: () => actions.groupBatch(dirKey, g.memberIds, nextEnable),
        },
          h('span', { className: `fw-dot fw-dot-${tri}`, 'aria-hidden': 'true' }),
          h('span', { style: { fontWeight: 500, flex: 1 } }, g.name),
          h('span', { className: 'fw-muted', style: { fontSize: 12 } }, `${triLabel} · ${enabledCount}/${members.length}`),
          h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-brand-primary)' } }, toggleActionLabel),
        ),
      );
    }),
  );
}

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

  if (!data || view.status === 'loading') {
    return h(Modal, { title: modalTitle, closeLabel: t('close'), onClose: close },
      view.status === 'error'
        ? h(LoadingBlock, { error: view.error, onRetry: () => controller.load(true), retryLabel: t('retry') })
        : h(LoadingBlock, { text: t('loading') }),
    );
  }

  // Directory key ALWAYS comes from workspace registry path or menu target path — never from title/label.
  const workspaceEntry = (data.dirs ?? []).find((d) => d.id && d.id === request.workspaceId);
  const dir = workspaceEntry?.path || request.path || '';
  if (!dir) {
    return h(Modal, { title: modalTitle, closeLabel: t('close'), onClose: close },
      h('div', { className: 'fw-banner fw-banner-error' }, t('loading')),
      h('button', { type: 'button', className: 'fw-btn', onClick: () => controller.load(true) }, t('refresh')),
    );
  }

  const policy = resolveDirPolicy(data, dir);
  const hasOwnRule = Boolean(policy.key && policy.key === policy.targetKey);
  const disabledSet = new Set(policy.disabledIds);
  const approxTokens = Math.round((data.plan.objects ?? []).filter((o) => disabledSet.has(o.id)).reduce((sum, o) => sum + (o.chars || 0), 0) / 4);

  const ruleBadge = (() => {
    if (policy.source === 'preset') return h(Badge, { title: policy.key }, `${t('ruleSourcePreset')}${policy.presetName}`);
    if (policy.source === 'preset-inherited') return h(Badge, { tone: 'warn', title: policy.key }, `${t('ruleSourcePresetInh')}${policy.presetName}`);
    if (policy.source === 'custom') return h(Badge, { title: policy.key }, t('ruleSourceCustom'));
    if (policy.source === 'custom-inherited') return h(Badge, { tone: 'muted', title: policy.key }, t('ruleSourceCustomInh'));
    return h(Badge, { tone: 'muted', title: dir }, t('ruleSourceNone'));
  })();

  const presetSelectValue = policy.source === 'preset' ? policy.presetId : '';
  const placeholderLabel = policy.source === 'preset-inherited' ? t('presetPlaceholderInheritedPreset')
    : policy.source === 'custom-inherited' ? t('presetPlaceholderInherited')
      : hasOwnRule && policy.kind === 'custom' ? t('presetCustom') : t('presetBind');

  const footer = h(React.Fragment, null,
    h('div', { className: 'fw-row-inline' },
      view.saveError ? h('span', { className: 'fw-error-text' }, `${t('saveFailed')}：${view.saveError.message}`) : h('span', null, view.pending > 0 ? t('saving') : t('saveStatus')),
      view.saveError ? h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: controller.retryLast }, t('retryAction')) : null,
    ),
    h('div', { className: 'fw-row-inline' },
      h('button', { type: 'button', className: 'fw-btn', onClick: () => { controller.openMainPanel('presets'); selectPanel(); } }, t('openPanel')),
      h('button', { type: 'button', className: 'fw-btn fw-btn-primary', onClick: close }, t('close')),
    ),
  );

  return h(Modal, { title: modalTitle, subtitle: dir, closeLabel: t('close'), onClose: close, footer },
    h('div', { className: 'fw-toolbar' },
      ruleBadge,
      approxTokens > 0 ? h('span', { className: 'fw-muted', style: { fontSize: 12 } }, `${t('approxSave')} ≈ ${approxTokens} tokens/轮`) : null,
      h('span', { className: 'fw-spacer' }),
      h('select', {
        className: 'fw-select',
        value: presetSelectValue,
        'aria-label': t('presetBind'),
        onChange: (e) => {
          const v = e.target.value;
          if (!v) {
            if (policy.kind === 'preset') controller.mutate({ action: 'setCustomDisabled', dir, disabledIds: policy.disabledIds });
          } else controller.actions.setRulePreset(dir, v);
        },
      },
        h('option', { value: '' }, placeholderLabel),
        (data.presets ?? []).map((p) => h('option', { key: p.id, value: p.id }, p.name)),
      ),
      h('button', {
        type: 'button',
        className: 'fw-btn',
        onClick: () => {
          controller.mutate({ action: 'copyDirPreset', dir, baseName: request.label || '工作区' }).then((res) => {
            if (res !== undefined && res !== null) controller.showToast(t('copiedPreset'));
          });
        },
      }, t('copyPreset')),
      hasOwnRule ? h('button', { type: 'button', className: 'fw-btn fw-btn-ghost', onClick: () => controller.actions.clearRule(dir), title: t('clearRule') }, t('clearRule')) : null,
    ),

    view.toast ? h('div', { className: `fw-banner ${view.toast.tone === 'error' ? 'fw-banner-error' : 'fw-banner-info'}`, role: 'status' }, view.toast.text) : null,
    view.error ? h('div', { className: 'fw-banner fw-banner-error' }, view.error) : null,

    h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('policyDetourHint')),

    h(GroupStrip, { data, dirKey: dir, disabledIds: policy.disabledIds, actions: controller.actions, onManage: () => { controller.openMainPanel('groups'); selectPanel(); }, t }),

    h(ObjectEditor, {
      data,
      disabledIds: policy.disabledIds,
      onToggleObject: (topId, enabled) => controller.actions.toggleObject(dir, topId, enabled),
      t,
      showToolTransfer: false,
    }),

    h('div', { className: 'fw-row-inline fw-muted', style: { fontSize: 12, justifyContent: 'space-between' } },
      h('span', null, t('ownershipInDiag')),
      h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-ghost', onClick: () => { controller.openMainPanel('diag'); selectPanel(); } }, t('goDiagBtn')),
    ),
  );
}
