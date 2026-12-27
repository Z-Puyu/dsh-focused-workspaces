/**
 * Reproducible A/B benchmark on a simulated host with a 128-entry shared skill
 * cache and filesystem watchers. Set BENCH_HEAD_LIB_DIR to a directory holding
 * HEAD's lib/*.mjs to compare against a baseline; omit it to benchmark current code.
 * Run: node scripts/bench-performance.mjs
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = join(ROOT, '.tmp-tests');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeAgent(id, cwd) {
  return {
    id,
    session: { id, header: { cwd } },
    ctx: {
      on() { return () => {}; },
      effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {}; },
      get(name) { return name === 'tools' ? this.tools : undefined; },
      tools: { restrict: () => () => {}, guard: () => () => {}, getAll: () => [] },
    },
  };
}

/** Cold-plan scenario: collector.getPlan takes 6.5s, exceeding HEAD's 5s startup preload timeout. */
async function measureColdAgentCreated({ libDir, label }) {
  const { createRuntime } = await import(pathToFileURL(join(libDir, 'runtime.mjs')).href);
  const { Store } = await import(pathToFileURL(join(libDir, 'store.mjs')).href);
  const storeDir = join(TMP_ROOT, `bench-cold-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(storeDir, { recursive: true });
  const store = new Store({ file: join(storeDir, 'focused-workspaces.json') });
  const handlers = new Map();
  const fakePlan = { objects: [], unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [] };
  const slowCollector = {
    invalidate() {},
    async getPlan() { await sleep(6500); return { plan: fakePlan, warnings: [], incomplete: false }; },
  };
  const agent = makeAgent('cold-agent', 'D:\\A');
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'agents') return { list: () => [agent], get: () => agent };
      if (name === 'workingDirectory') return { get: (s) => s.header.cwd };
      return undefined;
    },
    on(event, fn) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(fn); return () => {}; },
  };
  const runtime = createRuntime(ctx, { store, collector: slowCollector });
  const t0 = performance.now();
  const startP = runtime.start();
  while (!(handlers.get('agent/created')?.length)) await sleep(5);
  const listenerAvailableAfterMs = Math.round(performance.now() - t0);
  const emitT0 = performance.now();
  for (const fn of handlers.get('agent/created')) await Promise.resolve(fn({ agent }));
  const coldAgentCreatedWaitMs = Number((performance.now() - emitT0).toFixed(1));
  await startP;
  runtime.dispose();
  store.dispose();
  rmSync(storeDir, { recursive: true, force: true });
  return { label, listenerAvailableAfterMs, coldAgentCreatedWaitMs };
}

/** Warm-inventory scenario: realistic cache + watcher accounting and event burst behaviour. */
async function runScenario({ libDir, label }) {
  const { createRuntime } = await import(pathToFileURL(join(libDir, 'runtime.mjs')).href);
  const { createCollector } = await import(pathToFileURL(join(libDir, 'collector.mjs')).href);
  const { Store } = await import(pathToFileURL(join(libDir, 'store.mjs')).href);

  const cwds = Array.from({ length: 20 }, (_, i) => `D:\\Workspaces\\proj-${i}`);
  const presets = Array.from({ length: 6 }, (_, i) => ({ id: `preset-${i}` }));
  const agents = Array.from({ length: 6 }, (_, i) => makeAgent(`ag-${i}`, cwds[i]));
  for (const a of agents) a.session.header.agentPreset = presets[0].id;

  const collectCache = new Map();
  let cacheWrites = 0;
  let cacheEvictions = 0;
  let coldScans = 0;
  let observeRootsCalls = 0;

  const fakeProvider = {
    watchManager: { async observeRoots() { observeRootsCalls += 1; await sleep(0.5); } },
    async list(options = {}) {
      await this.watchManager.observeRoots([]);
      await sleep(2);
      const tag = typeof options.scope === 'string' ? options.scope : (options.scope?.session?.header?.agentPreset ?? 'base');
      const skill = {
        name: `sk-${tag.replace(/[^a-z0-9-]/gi, '-')}`, description: 'simulated skill', provider: 'filesystem',
        path: `C:\\skills\\${tag}\\SKILL.md`, invocation: { modelInvocable: true, userInvocable: true },
        source: 'user-dsh', rank: 600,
      };
      return [skill];
    },
  };
  const toSummary = (c) => ({ name: c.name, description: c.description, provider: c.provider, path: c.path, invocation: c.invocation, source: c.source });
  const registry = {
    layers: { global: { providers: new Map([['filesystem', { provider: fakeProvider }]]) }, scoped: new Map() },
    async collectFresh(options = {}) {
      coldScans += 1;
      const list = await fakeProvider.list(options);
      return { entries: new Map(list.map((s) => [s.name, { candidate: s }])), cacheable: true };
    },
    async snapshot(options = {}) {
      const key = JSON.stringify({ cwd: options.cwd ?? '', scope: typeof options.scope === 'string' ? options.scope : (options.scope?.tag ?? 'obj') });
      if (collectCache.has(key)) return { skills: collectCache.get(key), complete: true };
      const fresh = await this.collectFresh(options);
      collectCache.set(key, [...fresh.entries.values()].map((e) => toSummary(e.candidate)));
      cacheWrites += 1;
      while (collectCache.size > 128) {
        collectCache.delete(collectCache.keys().next().value);
        cacheEvictions += 1;
      }
      return { skills: collectCache.get(key), complete: true };
    },
    async get(name) { return { name }; },
    async list(options) { return (await this.snapshot(options)).skills; },
    invalidateCache() { collectCache.clear(); },
  };

  let listBundlesCalls = 0;
  let activeBuilds = 0;
  let maxConcurrentBuilds = 0;
  let presetsListCalls = 0;
  let acquireScopeCalls = 0;
  const handlers = new Map();
  const storeDir = join(TMP_ROOT, `bench-store-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(storeDir, { recursive: true });
  const store = new Store({ file: join(storeDir, 'focused-workspaces.json') });

  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'skills') return registry;
      if (name === 'workingDirectory') return { get: (s) => s.header.cwd };
      if (name === 'agents') return { list: () => agents, get: (id) => agents.find((a) => a.id === id) };
      if (name === 'workspaceRegistry') return {
        list: () => cwds.map((_, i) => ({ id: `w${i}`, defaultEnvironmentId: `e${i}` })),
        environments: { mainDirectory: (id) => cwds[Number(id.slice(1))] },
      };
      if (name === 'agentPresets') {
        return {
          list: async () => { presetsListCalls += 1; return presets; },
          acquireScope: async (id) => { acquireScopeCalls += 1; return { key: `lease-${id}`, [Symbol.asyncDispose]: async () => {} }; },
        };
      }
      if (name === 'pluginManager') {
        return {
          listBundles: async () => {
            listBundlesCalls += 1;
            activeBuilds += 1;
            if (activeBuilds > maxConcurrentBuilds) maxConcurrentBuilds = activeBuilds;
            await sleep(30);
            activeBuilds -= 1;
            return [];
          },
          listPlugins: async () => [],
        };
      }
      if (name === 'systemPrompt') return { assemble: async () => { await sleep(4); return { tools: [], sections: [], contexts: [] }; } };
      return undefined;
    },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
      return () => {};
    },
    skills: registry,
    tools: { getAll: () => [] },
  };

  const collector = createCollector(ctx);
  collector.bindStoreGetter(() => store.snapshot);
  const runtime = createRuntime(ctx, { store, collector });

  // 1) Measure one clean forced build's exact cache, watcher, lease and preset-list cost.
  await collector.getPlan(true); // warm static caches
  // Pre-fill 128 session hot keys so evictions are measurable.
  for (let i = 0; i < 128; i += 1) await registry.snapshot({ cwd: cwds[i % cwds.length], scope: `session-hot-${i}` });
  presetsListCalls = 0; acquireScopeCalls = 0; cacheWrites = 0; cacheEvictions = 0; coldScans = 0; observeRootsCalls = 0;
  const writesAfterWarm = cacheWrites;
  const evictionsBeforeBuild = cacheEvictions;
  const coldScansBeforeBuild = coldScans;
  await collector.getPlan(true);
  const singleBuild = {
    skillDiskScans: coldScans - coldScansBeforeBuild,
    sharedCacheWrites: cacheWrites - writesAfterWarm,
    sessionCacheEvictions: cacheEvictions - evictionsBeforeBuild,
    watcherObserveCalls: observeRootsCalls,
    presetsListCalls: presetsListCalls,
    acquireScopeCalls: acquireScopeCalls,
  };

  // 2) Runtime event burst: 6 plugin-manager/changed within 125ms.
  coldScans = 0;
  await runtime.start();
  const runtimeStartSkillScans = coldScans;
  listBundlesCalls = 0;
  maxConcurrentBuilds = 0;
  for (let i = 0; i < 6; i += 1) {
    setTimeout(() => {
      for (const fn of handlers.get('plugin-manager/changed') ?? []) void fn();
    }, i * 25);
  }
  await sleep(1300);

  store.dispose();
  runtime.dispose();
  rmSync(storeDir, { recursive: true, force: true });
  return {
    label,
    singleBuild,
    runtimeStart: { skillScans: runtimeStartSkillScans },
    eventBurst6: { fullBuildsTriggered: listBundlesCalls, maxConcurrentBuilds },
  };
}

const headLib = process.env.BENCH_HEAD_LIB_DIR;
if (headLib) {
  const current = await measureColdAgentCreated({ libDir: join(ROOT, 'lib'), label: '当前工作区' });
  const baseline = await measureColdAgentCreated({ libDir: headLib, label: 'HEAD 0.5.0' });
  const curScenario = await runScenario({ libDir: join(ROOT, 'lib'), label: '当前工作区' });
  const baseScenario = await runScenario({ libDir: headLib, label: 'HEAD 0.5.0' });
  console.log(JSON.stringify({ coldPlanScenario: [baseline, current], inventoryAndBurstScenario: [baseScenario, curScenario] }, null, 2));
} else {
  console.log(JSON.stringify(await runScenario({ libDir: join(ROOT, 'lib'), label: '当前工作区' }), null, 2));
}
