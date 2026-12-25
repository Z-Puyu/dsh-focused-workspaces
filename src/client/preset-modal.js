import React from 'react';
import { h, NamePromptModal, Dropdown } from './common.js';

/**
 * Single unified modal for creating a preset: from scratch, a copy of another preset, or a workspace's current list.
 * Nothing is written to the store until the user confirms a non-empty name.
 */
export function PresetCreateModal({
  data, initialSource = 'blank', initialSourceId = null, defaultName = '',
  currentIds = null, sourceTitle, controller, onCreated, onClose, t,
}) {
  const sources = [
    { value: 'blank', label: t('presets.sourceBlank') },
    ...(data.presets?.length ? [{ value: 'copy', label: t('presets.sourceCopy') }] : []),
    ...(currentIds ? [{ value: 'current', label: currentLabelOrDefault(sourceTitle, t) }] : []),
  ];
  const [source, setSource] = React.useState(sources.some((s) => s.value === initialSource) ? initialSource : 'blank');
  const [sourcePresetId, setSourcePresetId] = React.useState(initialSourceId ?? data.presets?.[0]?.id ?? null);

  const selectedPreset = data.presets?.find((p) => p.id === sourcePresetId) ?? data.presets?.[0] ?? null;
  const disabledIds = source === 'current'
    ? currentIds
    : source === 'copy' ? (selectedPreset?.disabledIds ?? []) : [];

  const handleSubmit = (name) => {
    onClose();
    void controller.actions.createPreset(name, disabledIds).then((res) => {
      if (res?.preset?.id) {
        controller.showToast(t('presets.savedPreset'), 'ok');
        onCreated?.(res.preset.id);
      }
    });
  };

  return h(NamePromptModal, {
    title: t('presets.createTitle'),
    label: t('presets.nameLabel'),
    initialName: defaultName,
    placeholder: t('presets.namePlaceholder'),
    confirmLabel: t('presets.createConfirm'),
    existingNames: (data.presets ?? []).map((p) => p.name),
    onSubmit: handleSubmit,
    onClose,
    t,
  },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
      h('div', { className: 'fw-form-label' }, t('presets.sourceLabel')),
      h('div', { className: 'fw-row-inline' },
        h(Dropdown, {
          value: source,
          options: sources,
          onChange: setSource,
          ariaLabel: t('presets.sourceLabel'),
          placeholder: t('presets.sourceBlank'),
        }),
        source === 'copy' && selectedPreset ? h(Dropdown, {
          value: selectedPreset.id,
          options: (data.presets ?? []).map((p) => ({ value: p.id, label: p.name })),
          onChange: setSourcePresetId,
          ariaLabel: t('presets.sourceCopy'),
          placeholder: t('presets.sourceCopy'),
        }) : null,
      ),
    ),
  );
}

function currentLabelOrDefault(sourceTitle, t) {
  return sourceTitle || t('presets.sourceCurrent');
}
