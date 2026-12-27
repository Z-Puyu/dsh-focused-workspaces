import { toggleTopObject, setGroupMembersEnabled, setRulePreset, setCustomRule, clearDirRule, createPreset, updatePreset, deletePreset, createGroup, renameGroup, deleteGroup, reorderGroups, moveMemberToGroup, setStandaloneItem, assignItem, setLink, setAgentToolSetting } from '../../lib/policy.mjs';

export const ROUTE_BASE = '/focused-workspaces';
export const PANEL_ID = 'focused-workspaces';

function apiUrl(path) {
  const url = new URL(`${ROUTE_BASE}${path}`, document.baseURI);
  return url.pathname + url.search;
}

async function fetchJson(path, init) {
  const res = await fetch(apiUrl(path), { cache: 'no-store', credentials: 'same-origin', ...init });
  let body = null;
  try { body = await res.json(); } catch { /* non-json error */ }
  if (!res.ok || !body?.ok) {
    const err = new Error(body?.message || body?.error || `HTTP ${res.status} (${path})`);
    err.status = res.status;
    err.code = body?.code;
    throw err;
  }
  return body;
}

export function createObservable(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

const STORE_FIELDS = ['rules', 'presets', 'groups', 'standaloneItems', 'assignments', 'links', 'settings'];

function mergeStoreFields(baseData, nextStore) {
  const patch = {};
  for (const key of STORE_FIELDS) if (nextStore[key] !== undefined) patch[key] = nextStore[key];
  const merged = { ...baseData, ...patch };
  const hiddenIds = new Set([
    ...Object.entries(merged.assignments ?? {}).filter(([, target]) => target !== 'none').map(([id]) => id),
    ...(merged.standaloneItems ?? []),
  ]);
  if (merged.plan?.unassigned && hiddenIds.size) {
    const u = merged.plan.unassigned;
    merged.plan = {
      ...merged.plan,
      unassigned: {
        tools: (u.tools ?? []).filter((it) => !hiddenIds.has(it.id)),
        sections: (u.sections ?? []).filter((it) => !hiddenIds.has(it.id)),
        contexts: (u.contexts ?? []).filter((it) => !hiddenIds.has(it.id)),
      },
    };
  }
  return merged;
}

const storeOf = (fn) => (data) => {
  const r = fn(data);
  return r && typeof r === 'object' && r.store ? r.store : r;
};

export function createController({ pollBaseMs = 500, pollMaxMs = 5000 } = {}) {
  const dialog = createObservable(null);
  const state = createObservable({
    status: 'idle', data: null, error: null, pending: 0, saveError: null, toast: null,
    mainTab: 'presets', presetDrafts: {}, selectedPresetId: null, lastLoadedAt: null, refreshing: false,
  });
  let serverRevision = 0;
  let writeChain = Promise.resolve();
  let toastTimer = null;
  let loadSeq = 0;
  let pendingOptimistic = [];
  let inventoryTimer = null;
  let inventoryWatchers = 0;
  let inventoryPollAttempt = 0;
  let disposed = false;

  function patchState(patch) {
    state.set({ ...state.getSnapshot(), ...patch });
  }

  function dismissToast() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    if (state.getSnapshot().toast) patchState({ toast: null });
  }

  function showToast(text, tone = 'info', action = null) {
    if (toastTimer) clearTimeout(toastTimer);
    patchState({ toast: { text, tone, action } });
    toastTimer = setTimeout(() => patchState({ toast: null }), action ? 6500 : (tone === 'error' ? 6000 : (tone === 'warn' ? 9000 : 3600)));
  }

  function applyPendingOptimistic(baseData) {
    if (!baseData || !pendingOptimistic.length) return baseData;
    let merged = baseData;
    for (const item of pendingOptimistic) {
      if (!item.optimistic) continue;
      try { merged = mergeStoreFields(merged, item.optimistic(merged)); } catch { /* keep base */ }
    }
    return merged;
  }

  function clearInventoryTimer() {
    if (inventoryTimer) {
      clearTimeout(inventoryTimer);
      inventoryTimer = null;
    }
  }

  function scheduleInventoryPoll() {
    if (disposed || inventoryWatchers === 0 || inventoryTimer) return;
    const status = state.getSnapshot().data?.inventory?.status;
    if (status !== 'pending' && status !== 'refreshing') {
      inventoryPollAttempt = 0;
      return;
    }
    const delay = Math.min(pollBaseMs * (2 ** Math.min(inventoryPollAttempt, 4)), pollMaxMs);
    inventoryPollAttempt += 1;
    inventoryTimer = setTimeout(() => {
      inventoryTimer = null;
      if (disposed || inventoryWatchers === 0) return;
      void load(false).catch(() => {});
    }, delay);
  }

  async function load(refresh = false) {
    if (disposed) return;
    const seq = ++loadSeq;
    const current = state.getSnapshot();
    if (refresh) {
      clearInventoryTimer();
      inventoryPollAttempt = 0;
    }
    if (!current.data) patchState({ status: 'loading', error: null });
    else patchState({ refreshing: true });
    try {
      const res = await fetchJson(`/state${refresh ? '?refresh=1' : ''}`);
      if (seq < loadSeq || disposed) return;
      serverRevision = Math.max(serverRevision, res.data.revision);
      if (res.data.recovery) pendingOptimistic = [];
      patchState({
        status: 'ready', data: res.data.recovery ? res.data : applyPendingOptimistic(res.data), error: null,
        lastLoadedAt: Date.now(), refreshing: false,
      });
      scheduleInventoryPoll();
    } catch (error) {
      if (seq < loadSeq || disposed) return;
      const data = state.getSnapshot().data;
      patchState({ status: data ? 'ready' : 'error', error: String(error?.message ?? error), refreshing: false });
      const status = data?.inventory?.status;
      if (status === 'pending' || status === 'refreshing') scheduleInventoryPoll();
      throw error;
    }
  }

  /** Keep polling while a mounted panel or dialog is actually watching the inventory. */
  function watchInventory() {
    if (disposed) return () => {};
    inventoryWatchers += 1;
    if (inventoryWatchers === 1) inventoryPollAttempt = 0;
    scheduleInventoryPoll();
    return () => {
      if (disposed) return;
      inventoryWatchers = Math.max(0, inventoryWatchers - 1);
      if (inventoryWatchers === 0) {
        clearInventoryTimer();
        inventoryPollAttempt = 0;
      }
    };
  }

  function dispose() {
    disposed = true;
    inventoryWatchers = 0;
    clearInventoryTimer();
    loadSeq += 1;
  }

  /** Enqueue an action strictly one at a time; counts pending from enqueue and replays optimistic previews. */
  function mutate(payload, optimistic, { quiet = false } = {}) {
    const recovery = state.getSnapshot().data?.recovery;
    if (recovery) {
      const error = new Error(recovery.message || '配置需要恢复，已停止写入');
      error.code = 'RECOVERY_REQUIRED';
      if (!quiet) patchState({ saveError: { message: error.message, payload, optimistic } });
      return Promise.resolve(undefined);
    }
    const entry = { optimistic };
    if (optimistic) pendingOptimistic.push(entry);

    const currentData = state.getSnapshot().data;
    if (optimistic && currentData) {
      try { patchState({ data: mergeStoreFields(currentData, optimistic(currentData)), saveError: quiet ? state.getSnapshot().saveError : null }); } catch { /* server authoritative */ }
    } else if (!quiet) {
      patchState({ saveError: null });
    }
    patchState({ pending: state.getSnapshot().pending + 1 });

    const task = writeChain.then(async () => {
      try {
        let res = null;
        // CAS 409 means nothing was written: refresh revision and replay the same payload once so
        // background reconciliation or another window never surfaces a spurious failure to the user.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            res = await fetchJson('/mutate', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...payload, expectedRevision: serverRevision }),
            });
            break;
          } catch (error) {
            const isConflict = error?.code === 'REVISION_CONFLICT' || error?.status === 409;
            if (!isConflict || attempt === 1) throw error;
            const fresh = await fetchJson('/state');
            serverRevision = Math.max(serverRevision, fresh.data?.revision ?? 0);
            if (fresh.data) patchState({ data: applyPendingOptimistic(fresh.data) });
          }
        }
        if (res.data?.revision) serverRevision = Math.max(serverRevision, res.data.revision);
        pendingOptimistic = pendingOptimistic.filter((e) => e !== entry);
        if (payload.action === 'updatePreset' && payload.presetId) {
          const currentDraft = state.getSnapshot().presetDrafts[payload.presetId];
          // Keep edits made while the request was in flight; clear only when draft still matches what was saved.
          const stillSubmitted = !currentDraft || (currentDraft.name === payload.name
            && [...currentDraft.disabledIds].sort().join('\n') === [...(payload.disabledIds ?? [])].sort().join('\n'));
          if (stillSubmitted) clearPresetDraft(payload.presetId);
        }
        if (res.data) {
          if (res.data.recovery) pendingOptimistic = [];
          patchState({ data: res.data.recovery ? res.data : applyPendingOptimistic(res.data) });
          scheduleInventoryPoll();
        }
        if (res.warning && !quiet) showToast(res.warning, 'warn');
        return res.result ?? null;
      } catch (error) {
        const msg = String(error?.message ?? error);
        pendingOptimistic = pendingOptimistic.filter((e) => e !== entry);
        try {
          const fresh = await fetchJson('/state');
          serverRevision = Math.max(serverRevision, fresh.data?.revision ?? 0);
          patchState({ data: applyPendingOptimistic(fresh.data) });
        } catch { /* offline host */ }
        if (!quiet) patchState({ saveError: { message: msg, payload, optimistic } });
        throw error;
      } finally {
        patchState({ pending: Math.max(0, state.getSnapshot().pending - 1) });
      }
    });
    writeChain = task.catch(() => undefined);
    return task.catch((error) => {
      console.warn('[focused-workspaces] action failed:', error);
      return undefined;
    });
  }

  function setPresetDraft(presetId, patch) {
    const view = state.getSnapshot();
    const preset = view.data?.presets?.find((p) => p.id === presetId);
    if (!preset) return;
    const prev = view.presetDrafts[presetId] ?? { name: preset.name, disabledIds: [...preset.disabledIds] };
    patchState({ presetDrafts: { ...view.presetDrafts, [presetId]: { ...prev, ...patch } } });
  }

  function clearPresetDraft(presetId) {
    const next = { ...state.getSnapshot().presetDrafts };
    delete next[presetId];
    patchState({ presetDrafts: next });
  }

  function exportUrl() {
    return apiUrl('/export');
  }

  function recoveryUrl(kind) {
    return apiUrl(`/recovery/${kind === 'backup' ? 'backup' : 'original'}`);
  }

  async function recoveryAction(action) {
    try {
      const res = await fetchJson(`/recovery/${action === 'restore' ? 'restore' : 'retry'}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      if (res.data?.revision) serverRevision = Math.max(serverRevision, res.data.revision);
      if (res.data) patchState({ data: res.data, saveError: null });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: String(error?.message ?? error) };
    }
  }

  function openDialog(workspaceId, label, path) {
    dialog.set({ workspaceId, label, path });
    void load(false).catch(() => {});
  }

  function closeDialog() {
    dialog.set(null);
  }

  function openMainPanel(tab) {
    if (tab) patchState({ mainTab: tab });
    dialog.set(null);
  }

  const runOptimistic = (payload, fn, opts) => mutate(payload, storeOf(fn), opts);

  const actions = {
    toggleObject: (dir, topId, enabled) => runOptimistic({ action: 'toggleObject', dir, topId, enabled }, (s) => toggleTopObject(s, dir, topId, enabled)),
    groupBatch: (dir, memberIds, enabled) => runOptimistic({ action: 'groupBatch', dir, memberIds, enabled }, (s) => setGroupMembersEnabled(s, dir, memberIds, enabled)),
    setRulePreset: (dir, presetId) => runOptimistic({ action: 'setRulePreset', dir, presetId }, (s) => setRulePreset(s, dir, presetId)),
    setCustomDisabled: (dir, disabledIds) => runOptimistic({ action: 'setCustomDisabled', dir, disabledIds }, (s) => setCustomRule(s, dir, disabledIds)),
    clearRule: (dir) => runOptimistic({ action: 'clearRule', dir }, (s) => clearDirRule(s, dir)),
    restoreRule: (dir, rule) => {
      if (rule?.kind === 'preset') return actions.setRulePreset(dir, rule.presetId);
      if (rule?.kind === 'custom') return actions.setCustomDisabled(dir, rule.disabledIds);
      return actions.clearRule(dir);
    },
    createPreset: (name, disabledIds) => mutate(
      { action: 'createPreset', name, disabledIds },
      (data) => createPreset(data, { name, disabledIds }).store,
    ).then((res) => {
      if (res?.preset?.id) patchState({ selectedPresetId: res.preset.id });
      return res;
    }),
    updatePreset: (presetId, name, disabledIds) => mutate(
      { action: 'updatePreset', presetId, name, disabledIds },
      (data) => updatePreset(data, presetId, { name, disabledIds }),
    ),
    deletePreset: (presetId) => runOptimistic({ action: 'deletePreset', presetId }, (s) => deletePreset(s, presetId).store),
    createGroup: (name) => mutate(
      { action: 'createGroup', name },
      (data) => createGroup(data, name).store,
    ),
    renameGroup: (groupId, name) => runOptimistic({ action: 'renameGroup', groupId, name }, (s) => renameGroup(s, groupId, name)),
    deleteGroup: (groupId) => runOptimistic({ action: 'deleteGroup', groupId }, (s) => deleteGroup(s, groupId)),
    reorderGroups: (orderedIds) => runOptimistic({ action: 'reorderGroups', orderedIds }, (s) => reorderGroups(s, orderedIds)),
    moveMember: (memberId, groupId) => runOptimistic({ action: 'moveMember', memberId, groupId }, (s) => moveMemberToGroup(s, memberId, groupId ?? null)),
    setStandalone: (itemId, standalone, opts) => runOptimistic({ action: 'setStandalone', itemId, standalone }, (s) => setStandaloneItem(s, itemId, standalone), opts),
    assignItem: (itemId, target, opts) => runOptimistic({ action: 'assignItem', itemId, target }, (s) => assignItem(s, itemId, target), opts),
    setLink: (key, value, opts) => runOptimistic({ action: 'setLink', key, value }, (s) => setLink(s, key, value), opts),
    setAgentTool: (enabled) => runOptimistic({ action: 'setAgentTool', enabled }, (s) => setAgentToolSetting(s, enabled)),
  };

  async function batchOwnership(itemIds, kind, targetOrFlag) {
    const ids = [...itemIds];
    const results = await Promise.all(ids.map((itemId) => kind === 'assign'
      ? actions.assignItem(itemId, targetOrFlag, { quiet: true })
      : actions.setStandalone(itemId, targetOrFlag, { quiet: true })));
    const failed = results.filter((r) => r === undefined).length;
    return { ok: ids.length - failed, failed };
  }

  return {
    dialog, state, load, mutate, exportUrl, recoveryUrl,
    restoreBackup: () => recoveryAction('restore'),
    retryLoad: () => recoveryAction('retry'),
    openDialog, closeDialog, openMainPanel, actions, batchOwnership,
    showToast, dismissToast, setPresetDraft, clearPresetDraft,
    watchInventory, dispose,
    retryLast: () => {
      const failed = state.getSnapshot().saveError;
      if (!failed?.payload) return Promise.resolve();
      patchState({ saveError: null });
      return mutate(failed.payload, failed.optimistic);
    },
  };
}
