import { toggleTopObject, setGroupMembersEnabled, setRulePreset, clearDirRule } from '../../lib/policy.mjs';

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
  return { ...baseData, ...patch };
}

export function createController() {
  const dialog = createObservable(null);
  const state = createObservable({ status: 'idle', data: null, error: null, pending: 0, saveError: null, toast: null, mainTab: 'presets' });
  let serverRevision = 0;
  let writeChain = Promise.resolve();
  let toastTimer = null;
  let loadSeq = 0;
  let pendingOptimistic = [];

  function patchState(patch) {
    state.set({ ...state.getSnapshot(), ...patch });
  }

  function showToast(text, tone = 'ok') {
    if (toastTimer) clearTimeout(toastTimer);
    patchState({ toast: { text, tone } });
    toastTimer = setTimeout(() => patchState({ toast: null }), 3600);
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

  async function load(refresh = false) {
    const seq = ++loadSeq;
    const current = state.getSnapshot();
    if (!current.data) patchState({ status: 'loading', error: null });
    try {
      const res = await fetchJson(`/state${refresh ? '?refresh=1' : ''}`);
      if (seq < loadSeq) return;
      serverRevision = res.data.revision;
      patchState({ status: 'ready', data: applyPendingOptimistic(res.data), error: null });
    } catch (error) {
      patchState({ status: state.getSnapshot().data ? 'ready' : 'error', error: String(error?.message ?? error) });
      throw error;
    }
  }

  /** Enqueue an action strictly one at a time, replaying newer optimistic previews on responses. */
  function mutate(payload, optimistic) {
    const entry = { optimistic };
    if (optimistic) {
      pendingOptimistic.push(entry);
      const current = state.getSnapshot().data;
      if (current) {
        try { patchState({ data: mergeStoreFields(current, optimistic(current)) }); } catch { /* server is authoritative */ }
      }
    }

    const task = writeChain.then(async () => {
      patchState({ pending: state.getSnapshot().pending + 1, saveError: null });
      try {
        const res = await fetchJson('/mutate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, expectedRevision: serverRevision }),
        });
        serverRevision = res.data.revision;
        pendingOptimistic = pendingOptimistic.filter((e) => e !== entry);
        patchState({ data: applyPendingOptimistic(res.data) });
        return res.result ?? null;
      } catch (error) {
        const msg = String(error?.message ?? error);
        pendingOptimistic = pendingOptimistic.filter((e) => e !== entry);
        try {
          const fresh = await fetchJson('/state');
          serverRevision = fresh.data.revision;
          patchState({ data: applyPendingOptimistic(fresh.data) });
        } catch { /* offline host */ }
        patchState({ saveError: { message: msg, payload, optimistic } });
        throw error;
      } finally {
        patchState({ pending: Math.max(0, state.getSnapshot().pending - 1) });
      }
    });
    writeChain = task.catch(() => undefined);
    return task.catch((error) => { console.warn('[focused-workspaces] action failed:', error); return undefined; });
  }

  function exportUrl() {
    return apiUrl('/export');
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

  const actions = {
    toggleObject: (dir, topId, enabled) => mutate(
      { action: 'toggleObject', dir, topId, enabled },
      (data) => toggleTopObject(data, dir, topId, enabled),
    ),
    groupBatch: (dir, memberIds, enabled) => mutate(
      { action: 'groupBatch', dir, memberIds, enabled },
      (data) => setGroupMembersEnabled(data, dir, memberIds, enabled),
    ),
    setRulePreset: (dir, presetId) => mutate(
      { action: 'setRulePreset', dir, presetId },
      (data) => setRulePreset(data, dir, presetId),
    ),
    clearRule: (dir) => mutate({ action: 'clearRule', dir }, (data) => clearDirRule(data, dir)),
  };

  return {
    dialog, state, load, mutate, exportUrl,
    openDialog, closeDialog, openMainPanel, actions, showToast,
    retryLast: () => {
      const failed = state.getSnapshot().saveError;
      if (!failed?.payload) return Promise.resolve();
      patchState({ saveError: null });
      return mutate(failed.payload, failed.optimistic);
    },
  };
}
