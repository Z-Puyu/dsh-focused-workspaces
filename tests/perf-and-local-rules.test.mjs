import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { createRuntime } from '../lib/runtime.mjs';
import { createCollector } from '../lib/collector.mjs';
import { buildPlan } from '../lib/plan.mjs';
import {
  emptyStore, toggleTopObject, setGroupMembersEnabled, setRulePreset,
  createPreset, createGroup, moveMemberToGroup,
} from '../lib/policy.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

test('agent/created is synchronous and non-blocking while initial plan is still pending, then catches up on plan ready', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'nonblock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'mcp:comfy', false));

  const fakePlan = {
    objects: [{ id: 'mcp:comfy', tools: ['mcp__comfy__run'], sections: [], contexts: [], skills: [], mcpServers: ['comfy'], chars: 10 }],
    unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: ['comfy'],
  };
  let releasePlan;
  const planGate = new Promise((resolve) => { releasePlan = () => resolve({ plan: fakePlan, warnings: [], incomplete: false }); });
  let getPlanCalls = 0;
  const collector = {
    getPlan: () => { getPlanCalls += 1; return planGate; },
    invalidate() {},
  };

  const handlers = new Map();
  const liveAgents = [];
  let activeDeny = [];
  let guardsBound = 0;
  const makeAgent = (id) => ({
    id,
    session: { id, header: { cwd: 'D:\\Foo' } },
    ctx: {
      on() { return () => {}; },
      effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {}; },
      get(name) { return name === 'tools' ? this.tools : undefined; },
      tools: {
        restrict(f) { activeDeny = [...(f.deny ?? [])]; return () => { activeDeny = []; }; },
        guard() { guardsBound += 1; return () => {}; },
        getAll() { return []; },
      },
    },
  });
  const fakeSkills = { async snapshot() { return { skills: [] }; }, async get() {}, invalidateCache() { throw new Error('must not invalidate on start'); } };
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'skills') return fakeSkills;
      if (name === 'workingDirectory') return { get: (s) => s.header.cwd };
      if (name === 'agents') return { list: () => liveAgents, get: (id) => liveAgents.find((a) => a.id === id) };
      return undefined;
    },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
      return () => {};
    },
    skills: fakeSkills,
  };

  const runtime = createRuntime(ctx, { store, collector });
  t.after(() => runtime.dispose());
  const startPromise = runtime.start();
  await Promise.resolve();
  await Promise.resolve();
  const createdHandlers = handlers.get('agent/created') ?? [];
  assert.equal(createdHandlers.length, 1, 'agent/created listener registered synchronously before preload finishes');

  const agent = makeAgent('late-session');
  liveAgents.push(agent);
  const startedAt = Date.now();
  const returns = createdHandlers.map((fn) => fn({ agent }));
  const elapsed = Date.now() - startedAt;
  assert.ok(returns.every((r) => r === undefined || typeof r?.then !== 'function'), 'agent/created handler is synchronous (never awaited by host serial)');
  assert.ok(elapsed < 100, `agent/created finishes immediately instead of waiting on plan (took ${elapsed}ms)`);
  assert.ok(guardsBound > 0, 'guard hook attached immediately before plan is ready');
  assert.equal(getPlanCalls, 1, 'creating a session during preload does not start extra getPlan calls');

  releasePlan();
  await startPromise;
  assert.ok(activeDeny.includes('mcp__comfy__run'), 'pending rule is reconciled onto session once plan arrives');
  assert.ok(runtime.getDiagnostics().performance.runtime.maxAgentCreatedMs < 100);
});

test('skill inventory uses uncached collectFresh, suppresses inventory watcher observation without blocking normal calls, and shares one lease per preset', async () => {
  const freshCalls = [];
  const snapshotCalls = [];
  const watchCalls = [];
  const skillA = { name: 'skill-a', description: 'A', provider: 'filesystem', path: 'C:\\skills\\skill-a\\SKILL.md', invocation: { modelInvocable: true, userInvocable: true }, source: 'user-dsh' };
  const scopedSkill = { name: 'preset-skill', description: 'P', provider: 'filesystem', path: 'F:\\preset\\skills\\preset-skill\\SKILL.md', invocation: { modelInvocable: true, userInvocable: true }, source: 'preset' };

  const fakeProvider = {
    watchManager: { async observeRoots(roots) { watchCalls.push(roots); } },
    async list(options) {
      await this.watchManager.observeRoots([options?.cwd ?? 'global']);
      return options?.scope === 'lease-p1' ? [scopedSkill] : [skillA];
    },
  };
  const candidateWrap = (s) => ({ candidate: { ...s, rank: 100 } });
  const registry = {
    layers: {
      global: { providers: new Map([['filesystem', { provider: fakeProvider }]]) },
      scoped: new Map(),
    },
    async collectFresh(options = {}) {
      freshCalls.push(options);
      // Simulate provider discovery running inside the registry call.
      const list = await fakeProvider.list(options);
      return { entries: new Map(list.map((s) => [s.name, candidateWrap(s)])), cacheable: true };
    },
    async snapshot() { snapshotCalls.push(1); return { skills: [skillA] }; },
    async get() {},
  };
  let presetListCalls = 0;
  let acquireCalls = 0;
  const disposed = [];
  const ctx = {
    get(name) {
      if (name === 'skills') return registry;
      if (name === 'systemPrompt') return { assemble: async () => ({ tools: [], sections: [], contexts: [] }) };
      if (name === 'workspaceRegistry') return { list: () => [{ id: 'w1', path: 'D:\\W1' }, { id: 'w2', path: 'D:\\W2' }] };
      if (name === 'agentPresets') {
        return {
          list: async () => { presetListCalls += 1; return [{ id: 'p1' }, { id: 'p2' }]; },
          acquireScope: async (id) => {
            acquireCalls += 1;
            return { key: `lease-${id}`, [Symbol.asyncDispose]: async () => { disposed.push(id); } };
          },
        };
      }
      return undefined;
    },
    tools: { getAll: () => [] },
  };
  const collector = createCollector(ctx);
  collector.bindStoreGetter(() => emptyStore());
  const { plan } = await collector.getPlan(true);

  assert.ok(snapshotCalls.length === 0, 'uses collectFresh directly instead of snapshot collectCache path');
  assert.equal(watchCalls.length, 0, 'no filesystem watcher observation during all inventory reads');
  assert.equal(presetListCalls, 1, 'presets listed once for both surfaces and skills');
  assert.equal(acquireCalls, 2, 'one lease acquired per preset, shared by surface and skill collection');
  assert.deepEqual(disposed.sort(), ['p1', 'p2'], 'every lease disposed exactly once');
  assert.ok(plan.objects.some((o) => o.id === 'skill:preset-skill'), 'preset-only skill still collected in inventory');

  await fakeProvider.list({ cwd: 'D:\\NormalSession' });
  assert.equal(watchCalls.length, 1, 'normal non-inventory calls still pass through to observeRoots');
  assert.equal(typeof collector.getPerformance().lastBuildMs, 'number');
});

test('no-op rule batch returns same store reference (no write, no revision bump, no preset detach)', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'noop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  await store.update((s) => createPreset(s, { name: 'AllOn', disabledIds: [] }).store);
  await store.update((s) => setRulePreset(s, 'D:\\W', 'p-1'));
  const revBefore = store.snapshot.revision;

  const after = await store.update((s) => setGroupMembersEnabled(s, 'D:\\W', ['mcp:comfy', 'mcp:photoshop'], true));
  assert.equal(after.store, store.snapshot, 'no-op update keeps identical store object');
  assert.equal(after.store.revision, revBefore, 'revision unchanged');
  assert.equal(after.store.rules['d:/w'].kind, 'preset', 'preset binding not detached by no-op group enable');

  await store.update((s) => toggleTopObject(s, 'D:\\W', 'mcp:comfy', false));
  const revAfterToggle = store.snapshot.revision;
  const repeat = await store.update((s) => toggleTopObject(s, 'D:\\W', 'mcp:comfy', false));
  assert.equal(repeat.store, store.snapshot);
  assert.equal(repeat.store.revision, revAfterToggle, 're-disabling an already disabled item is a storage no-op');
});

test('group membership batch is symmetric for local disabledIds regardless of globalEnabled, and bundle globalEnabled ignores single disabled row', () => {
  const created = createPreset(emptyStore(), { name: 'P', disabledIds: [] });
  let store = setRulePreset(created.store, 'D:\\W', created.preset.id);
  store = createGroup(store, 'G').store;
  store = moveMemberToGroup(store, 'mcp:comfy', 'g-1');
  store = moveMemberToGroup(store, 'mcp:photoshop', 'g-1');
  store = toggleTopObject(store, 'D:\\W', 'mcp:comfy', false);

  const offAll = setGroupMembersEnabled(store, 'D:\\W', ['mcp:comfy', 'mcp:photoshop'], false);
  assert.deepEqual([...offAll.rules['d:/w'].disabledIds].sort(), ['mcp:comfy', 'mcp:photoshop'], 'disable writes all members into local disabledIds');
  const onAll = setGroupMembersEnabled(offAll, 'D:\\W', ['mcp:comfy', 'mcp:photoshop'], true);
  assert.deepEqual(onAll.rules['d:/w'].disabledIds, [], 'enable removes all same member ids symmetrically');

  const plan = buildPlan({
    bundles: [{ name: '@acme/pack', title: 'Pack', availability: 'profile', enabled: true, rows: [{ rowId: 'row-a', moduleName: '@acme/a', entryId: 'include:row-a' }] }],
    rows: [
      { rowId: 'row-a', moduleName: '@acme/a', globalEnabled: false, disabled: true },
      { rowId: 'mcp-row', moduleName: '@deepseek-ai/dsh-mcp-client', serverName: 'comfy', globalEnabled: false, disabled: true },
    ],
    mcpServers: [{ name: 'comfy', statusState: 'disabled', configured: true }],
    tools: [{ name: 'row_a_run', chars: 20 }], sections: [], contexts: [], skills: [], packages: [], rowPackages: {}, store: emptyStore(),
  });
  const byId = new Map(plan.objects.map((o) => [o.id, o]));
  assert.equal(byId.get('bundle:@acme/pack').globalEnabled, true, 'bundle with one globally-disabled row is not marked globally off');
  assert.ok(!String(byId.get('bundle:@acme/pack').globalNote).includes('置灰'));
  assert.ok(String(byId.get('mcp:comfy').globalNote).includes('暂不生效'));
  assert.ok(!String(byId.get('mcp:comfy').globalNote).includes('置灰'));
});
