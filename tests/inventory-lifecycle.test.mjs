import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { createRuntime } from '../lib/runtime.mjs';
import { createHttpApi } from '../lib/routes.mjs';
import { createGroup, emptyStore, moveMemberToGroup, toggleTopObject } from '../lib/policy.mjs';
import { createController } from '../src/client/controller.js';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

function uiObject(id, extra = {}) {
  const scheme = id.split(':')[0];
  return {
    id,
    kind: scheme === 'mcp' ? 'mcp' : (scheme === 'bundle' ? 'bundle' : 'skill'),
    category: scheme === 'mcp' ? 'mcp' : (scheme === 'bundle' ? 'plugin' : 'skill'),
    title: id.split(':').slice(1).join(':'),
    subtitle: '',
    origin: 'test',
    globalEnabled: true,
    globalNote: '',
    missing: false,
    tools: [],
    sections: [],
    contexts: [],
    skills: [],
    mcpServers: [],
    aliases: [],
    counts: { tools: 0, sections: 0, contexts: 0, skills: 0, mcpServers: 0 },
    chars: 0,
    ...extra,
  };
}

function makePlan(objects, extra = {}) {
  return {
    objects,
    unassigned: { tools: [], sections: [], contexts: [] },
    protectedSections: [],
    mcpAllServers: [],
    ...extra,
  };
}

function makeCtx() {
  return {
    logger: { error() {}, warn() {} },
    get() { return undefined; },
    on() { return () => {}; },
  };
}

test('incomplete inventory never publishes an empty plan or migrates ownership until a complete scan is backed up', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'inventory-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'skill:alpha-skill', false));
  const legacyRevision = store.snapshot.revision;

  const owner = uiObject('bundle:alpha', { kind: 'bundle', title: 'Alpha', skills: ['alpha-skill'] });
  const partialPlan = makePlan([owner], { skillOwnerByName: { 'alpha-skill': 'bundle:alpha' } });
  let nextResult = { plan: partialPlan, warnings: ['skills source failed'], incomplete: true };
  const collector = { getPlan: async () => nextResult, invalidate() {} };
  const runtime = createRuntime(makeCtx(), { store, collector });
  t.after(() => runtime.dispose());

  const runtimeRefresh = await runtime.refreshPlanAndReconcile({ force: true });
  assert.equal(runtimeRefresh.incomplete, true);
  assert.equal(runtime.getPlanCached(), partialPlan, 'runtime narrowing may still use the partial runtime plan');

  const incomplete = await runtime.getPlan(false);
  assert.equal(incomplete.plan, null, 'first incomplete management inventory is not published as a plan');
  assert.equal(runtime.getInventoryPlanCached(), null);
  assert.equal(runtime.getInventoryStatus().status, 'error');
  assert.equal(runtime.getInventoryStatus().error, '管理清单采集不完整');
  assert.deepEqual(Object.values(store.snapshot.rules)[0].disabledIds, ['skill:alpha-skill']);
  assert.equal(store.snapshot.revision, legacyRevision, 'incomplete scans never write the store');
  assert.deepEqual(readdirSync(dir), ['focused-workspaces.json'], 'no migration backup or temp file is created');

  nextResult = { plan: partialPlan, warnings: [], incomplete: false };
  const complete = await runtime.getPlan(true);
  assert.equal(complete.plan, partialPlan);
  assert.equal(runtime.getInventoryStatus().status, 'ready');
  assert.equal(runtime.getInventoryPlanCached(), partialPlan);
  assert.deepEqual(Object.values(store.snapshot.rules)[0].disabledIds, [], 'complete inventory still runs the ownership migration');
  assert.equal(store.snapshot.revision, legacyRevision + 1);

  const backups = readdirSync(dir).filter((name) => name.startsWith('focused-workspaces.before-migration-') && name.endsWith('.bak'));
  assert.equal(backups.length, 1, 'migration writes once after creating an independent backup');
  const backup = JSON.parse(readFileSync(join(dir, backups[0]), 'utf8'));
  assert.deepEqual(Object.values(backup.rules)[0].disabledIds, ['skill:alpha-skill']);

  await runtime.getPlan(true);
  assert.equal(store.snapshot.revision, legacyRevision + 1, 'second complete inventory does not write again');
  assert.equal(readdirSync(dir).filter((name) => name.startsWith('focused-workspaces.before-migration-')).length, 1, 'second migration is idempotent and creates no backup');
});

test('state reports pending on cold timeout, then exposes complete groups and retains the last complete plan on later failures', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'inventory-routes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  let initial = createGroup(emptyStore(), 'Recovered').store;
  initial = moveMemberToGroup(initial, 'mcp:comfy', initial.groups[0].id);
  await store.update(() => initial);
  const storeBefore = JSON.stringify(store.snapshot);

  const firstScan = deferred();
  const secondScan = deferred();
  const thirdScan = deferred();
  const gates = [firstScan, secondScan, thirdScan];
  let planCalls = 0;
  const collector = {
    getPlan: async () => {
      const gate = gates[planCalls];
      planCalls += 1;
      return gate.promise;
    },
    invalidate() {},
  };
  const ctx = makeCtx();
  const runtime = createRuntime(ctx, { store, collector });
  t.after(() => runtime.dispose());
  const api = createHttpApi(ctx, {
    store, runtime, config: {}, inventoryTimeoutMs: 10, inventoryRefreshTimeoutMs: 15,
  });

  const cold = await api.buildState({ refresh: false });
  assert.equal(cold.inventory.status, 'pending');
  assert.equal(cold.plan, null, 'timed-out cold scan is not rendered as a zero-object plan');
  assert.deepEqual(cold.groups[0].memberIds, ['mcp:comfy'], 'saved group data stays visible to the store layer');
  assert.deepEqual(cold.diagnostics.inventoryWarnings, []);
  assert.equal(planCalls, 1, 'the background scan keeps running after the HTTP wait times out');

  const comfy = uiObject('mcp:comfy');
  firstScan.resolve({ plan: makePlan([comfy]), workspaces: [], warnings: [], incomplete: false });
  await flush();
  const ready = await api.buildState({ refresh: false });
  assert.equal(ready.inventory.status, 'ready');
  assert.equal(ready.inventory.stale, false);
  assert.equal(ready.plan.objects.find((o) => o.id === 'mcp:comfy')?.missing, false);
  assert.equal(ready.diagnostics.hasInventoryPlan, true);
  assert.equal(planCalls, 1, 'a fresh complete plan is reused without another scan');
  assert.equal(JSON.stringify(store.snapshot), storeBefore);

  const incompleteResult = { plan: makePlan([]), warnings: ['skills source failed'], incomplete: true };
  secondScan.resolve(incompleteResult);
  const incomplete = await api.buildState({ refresh: true });
  assert.equal(incomplete.inventory.status, 'ready');
  assert.equal(incomplete.inventory.stale, true);
  assert.ok(incomplete.inventory.warnings.includes('skills source failed'));
  assert.ok(incomplete.plan.objects.some((o) => o.id === 'mcp:comfy' && !o.missing), 'incomplete refresh keeps the last complete plan');
  assert.equal(planCalls, 2);
  assert.equal(JSON.stringify(store.snapshot), storeBefore);

  const refreshing = await api.buildState({ refresh: true });
  assert.equal(refreshing.inventory.status, 'refreshing');
  assert.ok(refreshing.plan.objects.some((o) => o.id === 'mcp:comfy' && !o.missing), 'slow refresh keeps showing the last complete plan');
  assert.equal(planCalls, 3);

  const other = uiObject('mcp:other');
  thirdScan.resolve({ plan: makePlan([comfy, other]), workspaces: [], warnings: [], incomplete: false });
  await flush();
  const updated = await api.buildState({ refresh: false });
  assert.equal(updated.inventory.status, 'ready');
  assert.equal(updated.inventory.stale, false);
  assert.ok(updated.plan.objects.some((o) => o.id === 'mcp:other' && !o.missing));
  assert.equal(planCalls, 3);
});

test('first incomplete management inventory returns an explicit error state and retries only on request', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'inventory-first-error-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  let initial = createGroup(emptyStore(), 'Kept').store;
  initial = moveMemberToGroup(initial, 'mcp:comfy', initial.groups[0].id);
  await store.update(() => initial);

  let planCalls = 0;
  const completePlan = makePlan([uiObject('mcp:comfy')]);
  const collector = {
    getPlan: async () => {
      planCalls += 1;
      if (planCalls === 1) return { plan: makePlan([]), warnings: ['skills source failed'], incomplete: true };
      return { plan: completePlan, workspaces: [], warnings: [], incomplete: false };
    },
    invalidate() {},
  };
  const ctx = makeCtx();
  const runtime = createRuntime(ctx, { store, collector });
  t.after(() => runtime.dispose());
  const api = createHttpApi(ctx, { store, runtime, config: {}, inventoryTimeoutMs: 50 });

  const bad = await api.buildState({ refresh: false });
  assert.equal(bad.plan, null);
  assert.equal(bad.inventory.status, 'error');
  assert.equal(bad.inventory.error, '管理清单采集不完整');
  assert.ok(bad.inventory.warnings.includes('skills source failed'));
  assert.deepEqual(bad.groups[0].memberIds, ['mcp:comfy']);
  assert.equal(planCalls, 1);

  const passive = await api.buildState({ refresh: false });
  assert.equal(passive.inventory.status, 'error');
  assert.equal(passive.plan, null);
  assert.equal(planCalls, 1, 'passive reads do not hammer a failed first collection');

  const retried = await api.buildState({ refresh: true });
  assert.equal(retried.inventory.status, 'ready');
  assert.equal(retried.inventory.stale, false);
  assert.equal(retried.plan.objects.find((o) => o.id === 'mcp:comfy')?.missing, false);
  assert.equal(planCalls, 2);
});

function installFetchMock(handler) {
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  globalThis.document = { baseURI: 'http://127.0.0.1:1/' };
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = previousFetch;
    globalThis.document = previousDocument;
  };
}

async function waitFor(condition, timeoutMs = 500) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test('controller polls while inventory is pending, stops on ready or explicit failure, and stops when unwatched', async () => {
  const store = emptyStore();
  store.revision = 4;
  const pendingData = {
    ...store,
    dirs: [],
    plan: null,
    inventory: { status: 'pending', stale: true, warnings: [] },
    diagnostics: { sessions: [], inventoryWarnings: [] },
    events: [],
  };
  const readyData = {
    ...pendingData,
    plan: { objects: [{ id: 'mcp:comfy', missing: false }], unassigned: { tools: [], sections: [], contexts: [] } },
    inventory: { status: 'ready', stale: false, warnings: [] },
  };
  const errorData = {
    ...pendingData,
    inventory: { status: 'error', stale: true, warnings: ['boom'], error: 'boom' },
  };
  const response = (data) => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) });

  let restore = installFetchMock(async () => {
    const n = calls.length + 1;
    calls.push(n);
    return response(n === 1 ? pendingData : (n === 2 ? pendingData : readyData));
  });
  const calls = [];
  try {
    const controller = createController({ pollBaseMs: 1, pollMaxMs: 4 });
    const stop = controller.watchInventory();
    await controller.load(false);
    assert.equal(controller.state.getSnapshot().data.inventory.status, 'pending');
    await waitFor(() => controller.state.getSnapshot().data?.inventory?.status === 'ready');
    assert.equal(calls.length, 3, 'pending responses are retried automatically until ready');
    assert.equal(controller.state.getSnapshot().data.plan.objects.length, 1);
    await flush(25);
    assert.equal(calls.length, 3, 'polling stops once the inventory is ready');
    stop();
    controller.dispose();
  } finally {
    restore();
  }

  let pendingCalls = 0;
  restore = installFetchMock(async () => { pendingCalls += 1; return response(pendingData); });
  try {
    const controller = createController({ pollBaseMs: 5, pollMaxMs: 5 });
    const stop = controller.watchInventory();
    await controller.load(false);
    assert.equal(pendingCalls, 1);
    stop();
    await flush(30);
    assert.equal(pendingCalls, 1, 'unwatching a panel or closing a dialog cancels its polling timer');
    controller.dispose();
  } finally {
    restore();
  }

  let failureCalls = 0;
  restore = installFetchMock(async () => {
    failureCalls += 1;
    return response(failureCalls === 1 ? pendingData : errorData);
  });
  try {
    const controller = createController({ pollBaseMs: 1, pollMaxMs: 4 });
    controller.watchInventory();
    await controller.load(false);
    await waitFor(() => controller.state.getSnapshot().data?.inventory?.status === 'error');
    assert.equal(failureCalls, 2, 'an explicit failure is observed by the poller');
    await flush(25);
    assert.equal(failureCalls, 2, 'polling stops after an explicit failure instead of retrying forever');
    controller.dispose();
  } finally {
    restore();
  }

  let transientCalls = 0;
  restore = installFetchMock(async () => {
    transientCalls += 1;
    if (transientCalls === 1) return response(pendingData);
    if (transientCalls === 2) throw new Error('temporary network failure');
    return response(readyData);
  });
  try {
    const controller = createController({ pollBaseMs: 2, pollMaxMs: 6 });
    const stop = controller.watchInventory();
    await controller.load(false);
    await waitFor(() => controller.state.getSnapshot().data?.inventory?.status === 'ready');
    assert.equal(transientCalls, 3, 'a transient transport error while pending keeps the backoff poll alive');
    assert.equal(controller.state.getSnapshot().error, null);
    await flush(25);
    assert.equal(transientCalls, 3);
    stop();
    controller.dispose();
  } finally {
    restore();
  }
});
