import React from 'react';
import { h, Section, Badge, Dropdown, Switch, InventoryNotice, ConfirmDialog } from './common.js';
import { parseItemId, isOwnerTopId } from '../../lib/policy.mjs';

function ownerOptions(objects, t, { includeAuto = false } = {}) {
  const opts = [];
  if (includeAuto) opts.push({ value: '__auto__', label: t('diag.restoreAuto') });
  for (const o of objects.filter((o) => o.kind === 'bundle' && !o.missing)) {
    opts.push({ value: o.id, label: o.title, hint: o.subtitle, group: t('part.plugins') });
  }
  for (const o of objects.filter((o) => /^(builtin|row):/.test(o.id) && !o.missing)) {
    opts.push({ value: o.id, label: o.title, hint: o.subtitle || o.id, group: t('part.builtins') });
  }
  return opts;
}

function OwnerDropdown({ data, value, onChange, placeholder, allowAuto = false, ariaLabel, t }) {
  const options = ownerOptions(data.plan?.objects ?? [], t, { includeAuto: allowAuto });
  return h(Dropdown, {
    value: value ?? '',
    options,
    onChange,
    placeholder,
    ariaLabel: ariaLabel || placeholder,
    searchable: true,
    searchPlaceholder: t('diag.ownerSearchPlaceholder'),
    small: true,
    menuWidth: 320,
  });
}

export function ruleSourceLabel(policy, t) {
  if (!policy) return '—';
  if (policy.source === 'preset') return `${t('ruleSourcePreset')}${policy.presetName}`;
  if (policy.source === 'preset-inherited') return `${t('ruleSourcePresetInh')}${policy.presetName}`;
  if (policy.source === 'custom') return t('ruleSourceCustom');
  if (policy.source === 'custom-inherited') return t('ruleSourceCustomInh');
  return t('ruleSourceNone');
}

export function DiagnosticsTab({ data, controller, t, busy = false, error = null }) {
  const manualCount = Object.keys(data.assignments ?? {}).length + (data.standaloneItems ?? []).length;
  const hasPlan = Boolean(data.plan);

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
    data.recovery ? h(RecoveryCard, { data, controller, t }) : null,
    !data.recovery && data.loadBackupPath ? h('div', { className: 'fw-banner fw-banner-error', role: 'alert' }, `${t('diag.loadBackup')}：${data.loadBackupPath}`) : null,
    h('div', { className: 'fw-banner fw-banner-info' }, t('diag.globalScopeHint')),
    hasPlan ? h(React.Fragment, null,
      h(UnassignedCard, { data, controller, t }),
      h(ManualCorrectionsCard, { data, controller, t, manualCount }),
      h(LinksCard, { data, controller, t }),
    ) : h(InventoryNotice, { data, controller, t, busy, error }),
    h('div', { className: 'fw-card' },
      h('div', { style: { padding: '4px 12px 12px' } },
        h(Section, {
          title: t('diag.techTitle'), defaultOpen: false,
        },
          h(TechDetails, { data, controller, t }),
        ),
      ),
    ),
  );
}

function RecoveryCard({ data, controller, t }) {
  const recovery = data.recovery;
  const [busy, setBusy] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);

  const run = async (method, successText) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await controller[method]();
      if (res.ok) controller.showToast(successText, 'ok');
      else controller.showToast(res.message, 'error');
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return h('div', { className: 'fw-card', role: 'alert', 'data-recovery-code': recovery.code },
    h('div', { className: 'fw-card-head' }, t('diag.recoveryTitle')),
    h('div', { className: 'fw-card-body', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { className: 'fw-error-text' }, recovery.message),
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.recoveryHint')),
      h('div', { className: 'fw-muted fw-mono', style: { overflowWrap: 'anywhere', fontSize: 12 } }, `${t('diag.storagePath')}: ${recovery.storePath || data.storePath}`),
      recovery.backupPath ? h('div', { className: 'fw-muted fw-mono', style: { overflowWrap: 'anywhere', fontSize: 12 } }, `${t('diag.recoveryBackupPath')}: ${recovery.backupPath}`) : null,
      h('div', { className: 'fw-row-inline' },
        recovery.rawAvailable === false ? null : h('a', { className: 'fw-btn fw-btn-sm', href: controller.recoveryUrl('original'), download: true }, t('diag.recoveryOriginalDownload')),
        recovery.backupPath ? h('a', { className: 'fw-btn fw-btn-sm', href: controller.recoveryUrl('backup'), download: true }, t('diag.recoveryBackupDownload')) : null,
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', disabled: busy, onClick: () => { void run('retryLoad', t('diag.recoveryRetrySuccess')); } }, t('diag.recoveryRetry')),
        recovery.backupPath ? h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-danger-solid', disabled: busy, onClick: () => setConfirming(true) }, t('diag.recoveryRestore')) : null,
      ),
    ),
    confirming ? h(ConfirmDialog, {
      title: t('diag.recoveryRestoreConfirmTitle'),
      body: t('diag.recoveryRestoreConfirmBody'),
      confirmLabel: t('diag.recoveryRestore'),
      cancelLabel: t('cancel'),
      danger: true,
      onConfirm: () => { void run('restoreBackup', t('diag.recoveryRestoreSuccess')); },
      onCancel: () => setConfirming(false),
      t,
    }) : null,
  );
}

function UnassignedCard({ data, controller, t }) {
  const [query, setQuery] = React.useState('');
  const [selected, setSelected] = React.useState(() => new Set());
  const [busy, setBusy] = React.useState(false);
  const [limits, setLimits] = React.useState({ tools: 50, sections: 50, contexts: 50 });

  const u = data.plan?.unassigned ?? { tools: [], sections: [], contexts: [] };
  const q = query.trim().toLowerCase();
  const filter = (items) => (items ?? []).filter((it) => !q || it.name.toLowerCase().includes(q) || String(it.preview ?? '').toLowerCase().includes(q));
  const groups = [
    { key: 'tools', title: t('diag.unassignedTools'), items: filter(u.tools) },
    { key: 'sections', title: t('diag.unassignedSections'), items: filter(u.sections) },
    { key: 'contexts', title: t('diag.unassignedContexts'), items: filter(u.contexts) },
  ];
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  const toggleOne = (id, checked) => setSelected((prev) => {
    const next = new Set(prev);
    if (checked) next.add(id);
    else next.delete(id);
    return next;
  });

  const toggleGroup = (items, checked) => setSelected((prev) => {
    const next = new Set(prev);
    for (const it of items) {
      if (checked) next.add(it.id);
      else next.delete(it.id);
    }
    return next;
  });

  const runBatch = async (kind, value) => {
    if (!selected.size || busy) return;
    setBusy(true);
    try {
      const res = await controller.batchOwnership(selected, kind, value);
      setSelected(new Set());
      controller.showToast(
        `${t('diag.batchSummaryPrefix')}${res.ok}${t('diag.batchSummaryOk')}${res.failed ? `, ${res.failed}${t('diag.batchSummaryFail')}` : ''}`,
        res.failed ? 'warn' : 'ok',
      );
    } finally {
      setBusy(false);
    }
  };

  const renderGroup = (group) => {
    if (!group.items.length) return null;
    const allChecked = group.items.every((it) => selected.has(it.id));
    const limit = limits[group.key] ?? 50;
    return h(Section, { key: group.key, title: group.title, count: group.items.length },
      h('div', { className: 'fw-row-inline', style: { padding: '2px 10px 6px', fontSize: 12 } },
        h('label', { className: 'fw-row-inline', style: { cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: allChecked, onChange: (e) => toggleGroup(group.items, e.target.checked) }),
          h('span', { className: 'fw-muted' }, t('diag.reasonNote')),
        ),
      ),
      group.items.slice(0, limit).map((it) => h('div', {
        key: it.id, className: 'fw-tree-row', 'data-unassigned-id': it.id,
        style: { borderBottom: '1px solid var(--dsw-alias-border-l1)', borderRadius: 0, padding: '8px 10px' },
      },
        h('input', { type: 'checkbox', checked: selected.has(it.id), 'aria-label': `${it.name}`, onChange: (e) => toggleOne(it.id, e.target.checked) }),
        h('div', { className: 'fw-item-text' },
          h('div', { className: 'fw-mono' },
            it.name,
            h('span', { className: 'fw-muted' }, ` · ${it.chars} ${t('diag.charsUnit')}`),
          ),
          it.preview ? h('div', { className: 'fw-item-sub' }, it.preview.slice(0, 120)) : null,
        ),
        h('div', { className: 'fw-item-right' },
          h(OwnerDropdown, {
            data, value: '',
            placeholder: t('diag.chooseOwner'),
            ariaLabel: `${t('diag.chooseOwner')} ${it.name}`,
            onChange: (ownerId) => { void controller.actions.assignItem(it.id, ownerId); },
            t,
          }),
          h('button', {
            type: 'button', className: 'fw-btn fw-btn-sm',
            onClick: () => controller.actions.setStandalone(it.id, true),
          }, t('diag.makeStandalone')),
        ),
      )),
      group.items.length > limit ? h('div', { style: { padding: '6px 10px' } },
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => setLimits((prev) => ({ ...prev, [group.key]: (prev[group.key] ?? 50) + 200 })) },
          `${t('diag.showMore')} (${group.items.length - limit})`),
      ) : null,
    );
  };

  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' },
      h('span', null, t('diag.unassignedTitle')),
      h('span', { className: 'fw-badge fw-badge-muted' }, String(total)),
    ),
    h('div', { className: 'fw-card-body', style: { borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.unassignedHint')),
      h('input', { className: 'fw-input', placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'), value: query, onChange: (e) => setQuery(e.target.value) }),
      selected.size > 0 ? h('div', { className: 'fw-toolbar', style: { padding: '8px 10px' } },
        h('span', { style: { fontSize: 12, fontWeight: 500 } }, `${t('diag.batchSelectedPrefix')}${selected.size}`),
        h(Dropdown, {
          options: ownerOptions(data.plan?.objects ?? [], t),
          value: '__none__',
          placeholder: t('diag.batchAssign'),
          onChange: (target) => { void runBatch('assign', target); },
          searchable: true,
          searchPlaceholder: t('diag.ownerSearchPlaceholder'),
          small: true,
          ariaLabel: t('diag.batchAssign'),
          menuWidth: 300,
        }),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', disabled: busy, onClick: () => { void runBatch('standalone', true); } }, t('diag.batchStandalone')),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm fw-btn-ghost', onClick: () => setSelected(new Set()) }, t('diag.batchClear')),
      ) : null,
    ),
    h('div', { style: { padding: '0 12px 12px' } },
      groups.map(renderGroup),
      total === 0 ? h('div', { className: 'fw-muted', style: { padding: 10 } }, '✓') : null,
    ),
  );
}

function ManualCorrectionsCard({ data, controller, t, manualCount }) {
  const assignments = Object.entries(data.assignments ?? {});
  const standalone = data.standaloneItems ?? [];
  const byId = new Map((data.plan?.objects ?? []).map((o) => [o.id, o]));
  const itemLabel = (itemId) => parseItemId(itemId)?.name ?? itemId;

  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' },
      h('span', null, t('diag.manualTitle')),
      h('span', { className: 'fw-badge fw-badge-muted' }, String(manualCount)),
    ),
    h('div', { className: 'fw-card-body' },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.manualHint')),
      manualCount === 0 ? h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.emptyManual')) : null,
      assignments.map(([itemId, target]) => h('div', { key: `a:${itemId}`, className: 'fw-tree-row', style: { padding: '6px 4px', flexWrap: 'wrap' } },
        h('span', { className: 'fw-mono' }, itemLabel(itemId)),
        h(Badge, { tone: 'muted' }, t('diag.manualOwnerTag')),
        h('span', { className: 'fw-muted', style: { fontSize: 12 } }, target === 'none' ? t('diag.forcedUnassigned') : (byId.get(target)?.title ?? target)),
        h('span', { className: 'fw-spacer' }),
        h('div', { className: 'fw-row-inline' },
          h(OwnerDropdown, {
            data, value: target === 'none' ? '' : target,
            placeholder: t('diag.changeOwner'),
            ariaLabel: `${t('diag.changeOwner')} ${itemLabel(itemId)}`,
            onChange: (ownerId) => { void controller.actions.assignItem(itemId, ownerId); },
            t,
          }),
          h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => controller.actions.assignItem(itemId, null) }, t('diag.restoreAuto')),
        ),
      )),
      standalone.map((itemId) => h('div', { key: `s:${itemId}`, className: 'fw-tree-row', style: { padding: '6px 4px', flexWrap: 'wrap' } },
        h('span', { className: 'fw-mono' }, itemLabel(itemId)),
        h(Badge, { tone: 'muted' }, t('diag.manualStandaloneTag')),
        h('span', { className: 'fw-spacer' }),
        h('div', { className: 'fw-row-inline' },
          h(OwnerDropdown, {
            data, value: '',
            placeholder: t('diag.changeOwner'),
            ariaLabel: `${t('diag.chooseOwner')} ${itemLabel(itemId)}`,
            onChange: (ownerId) => { void controller.actions.assignItem(itemId, ownerId); },
            t,
          }),
          h('button', {
            type: 'button', className: 'fw-btn fw-btn-sm', title: t('standalone.removeHint'),
            onClick: () => controller.actions.setStandalone(itemId, false),
          }, t('standalone.remove')),
        ),
      )),
    ),
  );
}

function LinksCard({ data, controller, t }) {
  const [q, setQ] = React.useState('');
  const [skillLimit, setSkillLimit] = React.useState(50);
  const bundles = (data.plan?.objects ?? []).filter((o) => o.kind === 'bundle' && !o.missing);
  const query = q.trim().toLowerCase();

  const allMcpRows = (data.plan?.mcpAllServers ?? []).map((srv) => ({ key: `mcp:${srv}`, label: srv }));
  for (const key of Object.keys(data.links ?? {})) {
    if (key.startsWith('mcp:') && !allMcpRows.some((r) => r.key === key)) allMcpRows.push({ key, label: key.slice('mcp:'.length) });
  }
  const skillNameSet = new Set();
  const bundledSkillNames = new Set();
  for (const o of data.plan?.objects ?? []) {
    for (const s of o.skills ?? []) {
      skillNameSet.add(s);
      if (isOwnerTopId(o.id)) bundledSkillNames.add(s);
    }
  }
  for (const key of Object.keys(data.links ?? {})) {
    if (key.startsWith('skill:')) skillNameSet.add(key.slice('skill:'.length));
  }
  const allSkillRows = [...skillNameSet].sort().map((name) => ({ key: `skill:${name}`, label: name }));

  const mcpRows = allMcpRows.filter((r) => !query || r.label.toLowerCase().includes(query));
  const skillRows = allSkillRows.filter((r) => !query || r.label.toLowerCase().includes(query));

  const linkDropdown = (row) => {
    const current = data.links?.[row.key] ?? '__auto__';
    const bundledSkill = row.key.startsWith('skill:') && bundledSkillNames.has(row.key.slice('skill:'.length));
    const isCurrentIndependent = data.links?.[row.key] === 'independent';
    const options = [
      { value: '__auto__', label: t('diag.autoLink') },
      { value: 'independent', label: t('diag.independentOption'), disabled: bundledSkill && !isCurrentIndependent, hint: bundledSkill ? t('diag.independentOwnedHint') : undefined },
      ...bundles.map((b) => ({ value: b.id, label: b.title, hint: b.subtitle, group: t('part.plugins') })),
    ];
    if (current !== '__auto__' && current !== 'independent' && !options.some((o) => o.value === current)) {
      options.splice(1, 0, { value: current, label: current, hint: t('diag.missingLinkTarget') });
    }
    return h(Dropdown, {
      value: current === '__auto__' || data.links?.[row.key] === '__auto__' ? '__auto__' : current,
      options,
      onChange: (v) => controller.actions.setLink(row.key, v === '__auto__' ? null : v),
      searchable: bundles.length > 8,
      searchPlaceholder: t('diag.ownerSearchPlaceholder'),
      small: true,
      ariaLabel: `${t('diag.linksTitle')} ${row.label}`,
      menuWidth: 300,
    });
  };

  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' }, t('diag.linksTitle')),
    h('div', { className: 'fw-card-body' },
      h('div', { className: 'fw-muted', style: { fontSize: 12 } }, t('diag.linksHint')),
      h('input', { className: 'fw-input', placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'), value: q, onChange: (e) => setQ(e.target.value) }),
      h(Section, { title: t('diag.linkMcpTitle'), count: mcpRows.length, defaultOpen: false },
        mcpRows.map((row) => h('div', { key: row.key, className: 'fw-tree-row', style: { justifyContent: 'space-between' } },
          h('span', null, row.label), linkDropdown(row))),
      ),
      h(Section, { title: t('diag.linkSkillTitle'), count: skillRows.length, defaultOpen: false },
        skillRows.slice(0, skillLimit).map((row) => h('div', { key: row.key, className: 'fw-tree-row', style: { justifyContent: 'space-between' } },
          h('span', null, row.label), linkDropdown(row))),
        skillRows.length > skillLimit ? h('div', { style: { padding: 4 } },
          h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => setSkillLimit((n) => n + 200) }, t('diag.showMore')),
        ) : null,
      ),
    ),
  );
}

function PerfCard({ perf, t }) {
  const rt = perf.runtime ?? {};
  const rows = [
    [t('diag.perfBuild'), perf.lastBuildMs ? `${perf.lastBuildMs} ms` : '—'],
    [t('diag.perfSkillReads'), `${perf.lastSkillReads ?? 0} / ${perf.lastSkillMs ?? 0} ms`],
    [t('diag.perfScopeCounts'), `${perf.lastPresetCount ?? 0} / ${perf.lastCwdCount ?? 0}`],
    [t('diag.perfSurface'), `${perf.lastSurfaceMs ?? 0} ms`],
    [t('diag.perfStaticScan'), `${perf.lastStaticScanMs ?? 0} ms`],
    [t('diag.perfReconcile'), `${rt.reconcileCount ?? 0} / ${rt.lastReconcileMs ?? 0} ms`],
    [t('diag.perfAgentCreated'), rt.maxAgentCreatedMs !== undefined ? `${rt.maxAgentCreatedMs} ms` : '—'],
    [t('diag.perfCacheHits'), String(perf.cacheHits ?? 0)],
  ];
  return h('div', { className: 'fw-card' },
    h('div', { className: 'fw-card-head' }, t('diag.perfTitle')),
    h('div', { className: 'fw-card-body' },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 } },
        rows.map(([label, value]) => h('div', { key: label, className: 'fw-row-inline', style: { justifyContent: 'space-between' } },
          h('span', { className: 'fw-muted' }, label), h('span', { className: 'fw-mono' }, value))),
      ),
      h('div', { className: 'fw-muted', style: { fontSize: 11, marginTop: 8 } }, t('diag.perfHint')),
    ),
  );
}

function TechDetails({ data, controller, t }) {
  const sessions = data.diagnostics?.sessions ?? [];
  const missingIds = new Set();
  for (const s of sessions) for (const m of s.missing ?? []) missingIds.add(m);
  const warnings = data.diagnostics?.inventoryWarnings ?? [];

  const copyText = (text) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(() => controller.showToast(t('diag.copiedId'), 'ok'), () => {});
      }
    } catch { /* clipboard optional */ }
  };

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, marginTop: 8 } },
    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' },
        h('span', null, t('diag.liveTitle')),
        h('button', { type: 'button', className: 'fw-btn fw-btn-sm', onClick: () => controller.load(true).catch(() => {}) }, t('refresh')),
      ),
      h('div', { style: { overflowX: 'auto' } },
        !sessions.length ? h('div', { className: 'fw-card-body fw-muted' }, t('diag.emptySessions')) : h('table', { className: 'fw-table' },
          h('thead', null, h('tr', null, h('th', null, t('diag.colSession')), h('th', null, t('diag.colCwd')), h('th', null, t('diag.colRule')), h('th', null, t('diag.colCounts')))),
          h('tbody', null, sessions.map((s) => h('tr', { key: s.sessionId },
            h('td', { className: 'fw-mono' },
              h('span', { title: s.sessionId }, `${s.sessionId.slice(0, 12)}…`),
              h('button', { type: 'button', className: 'fw-btn fw-btn-ghost fw-btn-sm', title: `${t('diag.copyId')}: ${s.sessionId}`, onClick: () => copyText(s.sessionId) }, '⧉'),
            ),
            h('td', { className: 'fw-mono', title: s.cwd, style: { maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.cwd),
            h('td', null, ruleSourceLabel(s.policy, t)),
            h('td', null, `${s.counts.tools} ${t('unit.tools')} · ${s.counts.sections} ${t('unit.sections')} · ${s.counts.contexts} ${t('unit.contexts')} · ${s.counts.skills} ${t('unit.skills')} · ${s.counts.mcpServers} ${t('unit.mcp')}`),
          ))),
        ),
      ),
    ),
    missingIds.size ? h('div', { className: 'fw-banner fw-banner-warn' }, `${t('diag.missingRefs')}：${[...missingIds].join(', ')}`) : null,
    data.diagnostics?.performance ? h(PerfCard, { perf: data.diagnostics.performance, t }) : null,
    warnings.length ? h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' }, t('diag.inventoryWarn')),
      h('div', { className: 'fw-card-body' }, warnings.map((w, i) => h('div', { key: i, className: 'fw-warn-text', style: { fontSize: 12 } }, w))),
    ) : null,
    h('div', { className: 'fw-card' },
      h('div', { className: 'fw-card-head' }, t('diag.logs')),
      h('div', { className: 'fw-card-body' },
        h('div', { className: 'fw-row-inline', style: { justifyContent: 'space-between' } },
          h('span', { style: { fontSize: 12 } }, t('diag.agentTool')),
          h(Switch, { checked: data.settings?.agentTool !== false, onChange: (next) => controller.actions.setAgentTool(next), label: t('diag.agentTool') }),
        ),
        h('div', { className: 'fw-muted fw-mono', style: { overflowWrap: 'anywhere' } }, `${t('diag.storagePath')}: ${data.storePath}`),
        h('div', null, h('a', { className: 'fw-btn fw-btn-sm', href: controller.exportUrl(), download: true }, t('diag.exportBackup'))),
        data.events?.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          data.events.map((ev, i) => h('div', { key: `${ev.at}-${i}`, className: ev.level === 'error' ? 'fw-error-text' : (ev.level === 'warn' ? 'fw-warn-text' : 'fw-muted'), style: { fontSize: 12 } }, `[${new Date(ev.at).toLocaleTimeString()}] ${ev.message}`)),
        ) : h('div', { className: 'fw-muted' }, t('diag.noLogs')),
      ),
    ),
  );
}
