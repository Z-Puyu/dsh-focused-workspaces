import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { createRuntime } from '../lib/runtime.mjs';
import { createCollector } from '../lib/collector.mjs';
import { toggleTopObject, expandDisabled, isProtectedContext } from '../lib/policy.mjs';
import { buildPlan } from '../lib/plan.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

function makeTestAgent(id, cwd) {
  const listeners = new Map();
  let activeDeny = [];
  let restrictCalls = 0;
  return {
    id,
    session: { id, header: { cwd } },
    ctx: {
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
        return () => listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== fn));
      },
      effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {}; },
      get(name) { return name === 'tools' ? this.tools : undefined; },
      tools: {
        restrict(filter) {
          restrictCalls += 1;
          activeDeny = [...(filter.deny ?? [])];
          let disposed = false;
          return () => { if (!disposed) { disposed = true; activeDeny = []; } };
        },
        guard() { return () => {}; },
        getAll() { return []; },
      },
    },
    _deny: () => activeDeny,
    _restrictCalls: () => restrictCalls,
  };
}

const fullPlan = {
  objects: [{
    id: 'bundle:alpha', tools: ['alpha_tool'], sections: [], contexts: [], skills: ['alpha-skill'], mcpServers: [], chars: 100,
  }],
  unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [],
};

test('runtime keeps previous plan and active deny when inventory refresh is incomplete; skills/change debounces without loop', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'rt-hard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'bundle:alpha', false));

  const agent = makeTestAgent('s-1', 'D:\\Foo');
  const handlers = new Map();
  const fakeSkills = {
    async snapshot() { return { skills: [{ name: 'alpha-skill' }], complete: true }; },
    async get(name) { return { name, content: 'body' }; },
    invalidateCache() { throw new Error('must never invalidate host skill cache from skills/change'); },
  };
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'skills') return fakeSkills;
      if (name === 'workingDirectory') return { get: (s) => s.header.cwd };
      if (name === 'agents') return { list: () => [agent] };
      return undefined;
    },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
      return () => {};
    },
    skills: fakeSkills,
  };

  let nextResult = { plan: fullPlan, warnings: [], incomplete: false };
  let getPlanCalls = 0;
  const collector = {
    getPlan: async () => { getPlanCalls += 1; return nextResult; },
    invalidate() {},
  };
  const runtime = createRuntime(ctx, { store, collector });
  await runtime.start();
  t.after(() => runtime.dispose());
  assert.deepEqual(agent._deny(), ['alpha_tool'], 'initial rule active');

  // Incomplete refresh (bundle or surface read failed) must not wipe active restrictions.
  nextResult = { plan: { ...fullPlan, objects: [] }, warnings: ['boom'], incomplete: true };
  const refreshBefore = agent._restrictCalls();
  await runtime.refreshPlanAndReconcile({ force: true });
  assert.equal(runtime.getPlanCached(), fullPlan, 'incomplete refresh keeps old plan reference');
  assert.deepEqual(agent._deny(), ['alpha_tool'], 'deny list unchanged and never lifted');

  // skills/change schedules one debounced forced refresh without touching host invalidateCache.
  const beforeChangeCalls = getPlanCalls;
  for (const fn of handlers.get('skills/change') ?? []) fn();
  assert.equal(getPlanCalls, beforeChangeCalls, 'refresh is debounced, not synchronous');
  await new Promise((r) => setTimeout(r, 950));
  assert.equal(getPlanCalls, beforeChangeCalls + 1, 'one debounced refresh executed');
});

test('collector invalidate epoch prevents joining stale inFlight and prevents old scan from poisoning cache', async (t) => {
  const root = mkdtempSync(join(workspaceTmp, 'collector-epoch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.DSH_PROFILE_DIR = root;

  let releaseOld;
  const oldGate = new Promise((r) => { releaseOld = r; });
  let phase = 1;
  const bundles = [{ name: 'bundle-a', availability: 'profile', enabled: true, rows: [{ rowId: 'row-a', moduleName: 'pkg-a', entryId: 'include:row-a' }] }];
  const ctx = {
    get(service) {
      if (service === 'pluginManager') return { listBundles: async () => bundles, listPlugins: async () => [] };
      if (service === 'systemPrompt') {
        return {
          assemble: async () => {
            if (phase === 1) await oldGate;
            return { tools: [], sections: [], contexts: [] };
          },
        };
      }
      if (service === 'skills') {
        return { list: async () => [{ name: phase === 1 ? 'skill-old' : 'skill-new', description: 'd', provider: 'filesystem', path: `C:\\else\\${phase === 1 ? 'skill-old' : 'skill-new'}\\SKILL.md` }] };
      }
      return undefined;
    },
    tools: { getAll: () => [] },
  };
  const collector = createCollector(ctx);
  const p1 = collector.getPlan(true);
  // Let p1 enter its scan before invalidating.
  await new Promise((r) => setTimeout(r, 30));
  collector.invalidate();
  phase = 2;
  const p2 = collector.getPlan(true);
  const r2 = await p2;
  assert.ok(r2.plan.objects.some((o) => o.skills?.includes('skill-new')), 'post-invalidate scan reads new skills without waiting on old scan');

  releaseOld();
  await p1;
  const cached = await collector.getPlan(false);
  assert.ok(cached.plan.objects.some((o) => o.skills?.includes('skill-new')), 'stale scan finishing late never overwrites newer cache');
  assert.ok(!cached.plan.objects.some((o) => o.skills?.includes('skill-old')));
});

test('required contexts timeline:state and dynamic *:cli names are protected in plan and expandDisabled', () => {
  const input = {
    bundles: [], rows: [], tools: [], sections: [], skills: [], mcpServers: [], packages: [],
    contexts: [
      { name: 'timeline:state', chars: 100 },
      { name: 'feishu:cli', chars: 100 },
      { name: 'timeline:planning', chars: 100 },
      { name: 'taste', chars: 100 },
    ],
  };
  const plan = buildPlan(input);
  const unassignedNames = plan.unassigned.contexts.map((c) => c.name);
  assert.deepEqual(unassignedNames.sort(), ['taste', 'timeline:planning'], 'only real non-required contexts are claimable');
  assert.ok(isProtectedContext('timeline:state') && isProtectedContext('feishu:cli'));
  assert.ok(!isProtectedContext('timeline:planning'));

  const expanded = expandDisabled(['row:x'], {
    objects: [{ id: 'row:x', tools: [], sections: [], contexts: ['timeline:state', 'feishu:cli', 'taste'], skills: [], mcpServers: [], chars: 0 }],
  });
  assert.deepEqual(expanded.contexts, ['taste'], 'required contexts never expanded into narrowing');
});

test('store no-op update keeps revision; queued external reload never diverges memory from disk', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'store-queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'focused-workspaces.json');
  const store = new Store({ file });
  t.after(() => store.dispose());

  await store.update((s) => toggleTopObject(s, 'D:\\A', 'mcp:one', false));
  const revBefore = store.snapshot.revision;
  await store.update((s) => s);
  assert.equal(store.snapshot.revision, revBefore, 'no-op mutator does not bump revision or rewrite disk');

  store.startWatching();
  // Interleave local queued commits and external file writes across multiple watch debounce windows.
  for (let round = 0; round < 4; round += 1) {
    writeFileSync(file, JSON.stringify({ ...store.snapshot, presets: [{ id: 'p-ext', name: `ext-${round}`, disabledIds: [] }] }, null, 2) + '\n', 'utf8');
    await store.update((s) => toggleTopObject(s, 'D:\\A', `mcp:local-${round}`, false));
    await new Promise((r) => setTimeout(r, 80));
  }
  await new Promise((r) => setTimeout(r, 1300));
  await store.queue;
  const diskText = readFileSync(file, 'utf8');
  assert.equal(JSON.stringify(store.snapshot), JSON.stringify(JSON.parse(diskText)), 'in-memory snapshot matches on-disk store after concurrent external/local edits');
});
