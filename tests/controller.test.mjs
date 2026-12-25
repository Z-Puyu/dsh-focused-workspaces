import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/client/controller.js';
import { emptyStore, createGroup, moveMemberToGroup } from '../lib/policy.mjs';

function makeData(store) {
  return {
    ...store,
    dirs: [],
    plan: { objects: [], unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [] },
    diagnostics: { sessions: [], inventoryWarnings: [] },
  };
}

function installFetchMock(handler) {
  const prevFetch = globalThis.fetch;
  const prevDoc = globalThis.document;
  globalThis.document = { baseURI: 'http://127.0.0.1:1/' };
  globalThis.fetch = handler;
  return () => { globalThis.fetch = prevFetch; globalThis.document = prevDoc; };
}

test('controller applies optimistic preset/group edits immediately and keeps pending counted from enqueue', async () => {
  let store = createGroup(emptyStore(), 'A').store;
  store = createGroup(store, 'B').store;
  const gA = store.groups[0].id;
  const gB = store.groups[1].id;
  store = moveMemberToGroup(store, 'mcp:photoshop', gA);

  let releaseNext;
  let inFlightCalls = 0;
  const restore = installFetchMock(async (_url, init) => {
    inFlightCalls += 1;
    const body = JSON.parse(init.body);
    // Simulate one server round trip on the serial queue.
    await new Promise((r) => { releaseNext = r; });
    store = { ...store, revision: store.revision + 1 };
    let result = null;
    if (body.action === 'createPreset') {
      const preset = { id: `p-${store.presets.length + 1}`, name: body.name, disabledIds: body.disabledIds };
      store = { ...store, presets: [...store.presets, preset] };
      result = { preset };
    }
    return { ok: true, json: async () => ({ ok: true, data: makeData(store), result }) };
  });

  try {
    const controller = createController();
    controller.state.set({ ...controller.state.getSnapshot(), data: makeData(store), status: 'ready' });

    const p1 = controller.mutate({ action: 'createGroup', name: '新组' }, (data) => ({
      ...data, groups: [...data.groups, { id: 'tmp-g', name: '新组', memberIds: [], order: 999 }],
    }));
    assert.equal(controller.state.getSnapshot().pending, 1, 'pending increments synchronously at enqueue');
    assert.ok(controller.state.getSnapshot().data.groups.some((g) => g.name === '新组'), 'optimistic group visible before network reply');

    const p2 = controller.actions.moveMember('mcp:photoshop', gB);
    assert.equal(controller.state.getSnapshot().pending, 2, 'second queued write also counted immediately');
    assert.ok(controller.state.getSnapshot().data.groups.find((g) => g.id === gB).memberIds.includes('mcp:photoshop'), 'moveMember optimistic');
    assert.ok(!controller.state.getSnapshot().data.groups.find((g) => g.id === gA).memberIds.includes('mcp:photoshop'), 'removed from old group optimistically');

    await new Promise((r) => setTimeout(r, 0));
    releaseNext();
    await new Promise((r) => setTimeout(r, 5));
    // p1 resolved; p2 is now in flight, pending must not have flickered to 0 permanently.
    assert.ok(controller.state.getSnapshot().pending >= 1, 'pending stays > 0 while next queued write runs');
    await new Promise((r) => setTimeout(r, 0));
    releaseNext();
    await Promise.all([p1, p2]);
    assert.equal(controller.state.getSnapshot().pending, 0);
    assert.equal(inFlightCalls, 2);
  } finally {
    restore();
  }
});

test('preset drafts live in controller across views and survive failed saves', async () => {
  const base = emptyStore();
  base.presets.push({ id: 'p-1', name: '原预设', disabledIds: ['mcp:photoshop'] });
  let serverStore = base;
  let failWrites = true;
  const restore = installFetchMock(async (_url, init) => {
    if (init?.method === 'POST' && failWrites) return { ok: false, status: 500, json: async () => ({ ok: false, error: 'boom' }) };
    if (init?.method === 'POST') serverStore = { ...base, revision: serverStore.revision + 1, presets: [{ id: 'p-1', name: '改后名', disabledIds: [] }] };
    return { ok: true, json: async () => ({ ok: true, data: makeData(serverStore), result: null }) };
  });

  try {
    const controller = createController();
    controller.state.set({ ...controller.state.getSnapshot(), data: makeData(base), status: 'ready' });
    controller.setPresetDraft('p-1', { name: '改后名' });
    controller.setPresetDraft('p-1', { disabledIds: [] });
    assert.deepEqual(controller.state.getSnapshot().presetDrafts['p-1'], { name: '改后名', disabledIds: [] });

    const origWarn = console.warn;
    console.warn = () => {};
    let failed;
    try { failed = await controller.actions.updatePreset('p-1', '改后名', []); } finally { console.warn = origWarn; }
    assert.equal(failed, undefined);
    assert.ok(controller.state.getSnapshot().saveError, 'saveError recorded');
    assert.ok(controller.state.getSnapshot().presetDrafts['p-1'], 'unsaved draft preserved after failed save');
    assert.deepEqual(controller.state.getSnapshot().data.presets[0].disabledIds, ['mcp:photoshop'], 'optimistic disabled edit rolled back on failure');

    failWrites = false;
    const retried = await controller.retryLast();
    assert.notEqual(retried, undefined, 'retry succeeded');
    assert.equal(controller.state.getSnapshot().presetDrafts['p-1'], undefined, 'draft cleared after successful save');
  } finally {
    restore();
  }
});

test('controller auto-retries once on 409 revision conflict and recovers without saveError', async () => {
  const base = emptyStore();
  base.revision = 5;
  let currentRev = 7;
  let postAttempts = 0;
  const bodies = [];
  const restore = installFetchMock(async (url, init) => {
    if (init?.method === 'POST') {
      postAttempts += 1;
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (postAttempts === 1) {
        return { ok: false, status: 409, json: async () => ({ ok: false, code: 'REVISION_CONFLICT', error: 'conflict' }) };
      }
      currentRev += 1;
      const next = { ...base, revision: currentRev };
      return { ok: true, json: async () => ({ ok: true, data: makeData(next) }) };
    }
    return { ok: true, json: async () => ({ ok: true, data: makeData({ ...base, revision: currentRev }) }) };
  });
  try {
    const controller = createController();
    controller.state.set({ ...controller.state.getSnapshot(), data: makeData(base), status: 'ready' });
    await controller.actions.toggleObject('D:\\Foo', 'mcp:x', false);
    assert.equal(postAttempts, 2, '409 retried once automatically');
    assert.equal(bodies[1].expectedRevision, 7, 'retry uses refreshed server revision');
    assert.equal(controller.state.getSnapshot().saveError, null, 'no saveError surfaced for recovered conflict');
  } finally {
    restore();
  }
});

test('in-flight updatePreset save does not clear edits made while request was pending', async () => {
  const base = emptyStore();
  base.presets.push({ id: 'p-1', name: '原预设', disabledIds: [] });
  const serverStore = { ...base, revision: 2, presets: [{ id: 'p-1', name: '提交名', disabledIds: [] }] };
  let releaseFirst;
  let call = 0;
  const restore = installFetchMock(async (_url, init) => {
    if (init?.method === 'POST') {
      call += 1;
      if (call === 1) await new Promise((r) => { releaseFirst = r; });
      return { ok: true, json: async () => ({ ok: true, data: makeData(serverStore), result: null }) };
    }
    return { ok: true, json: async () => ({ ok: true, data: makeData(base) }) };
  });
  try {
    const controller = createController();
    controller.state.set({ ...controller.state.getSnapshot(), data: makeData(base), status: 'ready' });
    controller.setPresetDraft('p-1', { name: '提交名' });
    const saving = controller.actions.updatePreset('p-1', '提交名', []);
    await new Promise((r) => setTimeout(r, 10));
    controller.setPresetDraft('p-1', { name: '保存途中又改的名' });
    releaseFirst();
    await saving;
    assert.equal(controller.state.getSnapshot().presetDrafts['p-1']?.name, '保存途中又改的名', 'newer edit during save survives');

    const saving2 = controller.actions.updatePreset('p-1', '保存途中又改的名', []);
    await saving2;
    assert.equal(controller.state.getSnapshot().presetDrafts['p-1'], undefined, 'clean save of latest draft clears draft');
  } finally {
    restore();
  }
});
