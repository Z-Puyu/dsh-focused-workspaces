import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlan } from '../lib/plan.mjs';
import { emptyStore, toggleTopObject } from '../lib/policy.mjs';
import { createCollector } from '../lib/collector.mjs';
import { createRuntime, RAW_SKILLS } from '../lib/runtime.mjs';
import { Store } from '../lib/store.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

test('skills under a package directory shared by several preset rows stay independent', () => {
  const presetDir = 'F:\\DSH\\resources\\app\\dsh\\node_modules\\@deepseek-ai\\dsh-agent-preset';
  const officeDir = 'F:\\DSH\\resources\\app\\dsh\\node_modules\\@deepseek-ai\\dsh-skill-office';
  const skill = (name, file, extra = {}) => ({
    name, description: name, provider: 'filesystem', path: file, modelInvocable: true, userInvocable: true, ...extra,
  });
  const input = {
    bundles: [],
    rows: [
      { rowId: 'preset-standard', moduleName: '@deepseek-ai/dsh-agent-preset', globalEnabled: true },
      { rowId: 'preset-cordis', moduleName: '@deepseek-ai/dsh-agent-preset', globalEnabled: true },
      { rowId: 'skill-office', moduleName: '@deepseek-ai/dsh-skill-office', globalEnabled: true },
    ],
    rowPackages: {
      'preset-standard': presetDir,
      'preset-cordis': presetDir,
      'skill-office': officeDir,
    },
    packages: [],
    skills: [
      skill('dsh-doc', `${presetDir}\\skills\\dsh-doc\\SKILL.md`, { resourceBasePath: `${presetDir}\\skills\\dsh-doc` }),
      skill('dsh-upgrade-plugin', `${presetDir}\\skills\\dsh-upgrade-plugin\\SKILL.md`),
      skill('office', `${officeDir}\\assets\\office`, { provider: 'dsh-office', resourceBasePath: `${officeDir}\\assets\\office` }),
    ],
    mcpServers: [], tools: [], sections: [], contexts: [], staticToolHits: {},
    store: emptyStore(),
  };
  const plan = buildPlan(input);
  const byId = new Map(plan.objects.map((o) => [o.id, o]));
  assert.ok(byId.get('skill:dsh-doc'), 'dsh-doc becomes independent when two rows share its package dir');
  assert.ok(byId.get('skill:dsh-upgrade-plugin'), 'dsh-upgrade-plugin becomes independent too');
  for (const id of ['row:preset-standard', 'row:preset-cordis']) {
    assert.equal(byId.get(id)?.skills.includes('dsh-doc') ?? false, false, `${id} does not claim ambiguous skills`);
  }
  assert.ok(byId.get('row:skill-office')?.skills.includes('office'), 'uniquely owned directory still folds into its row');
});

test('collector keeps disabled skills in the inventory by reading the unwrapped snapshot', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'raw-skills-'));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => { store.dispose(); rmSync(dir, { recursive: true, force: true }); });
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'skill:ponytail', false));

  const skills = [
    { name: 'ponytail', description: 'lazy', provider: 'filesystem', path: 'C:\\Users\\x\\.dsh\\skills\\ponytail\\SKILL.md', invocation: { modelInvocable: true, userInvocable: true }, source: 'user-dsh' },
    { name: 'obsidian', description: 'notes', provider: 'filesystem', path: 'C:\\Users\\x\\.dsh\\skills\\obsidian\\SKILL.md', invocation: { modelInvocable: true, userInvocable: true }, source: 'user-dsh' },
  ];
  const registry = {
    async snapshot() { return { skills: skills.map((s) => ({ ...s })), complete: true }; },
    async get(name) { return skills.find((s) => s.name === name); },
    async list(options = {}) { return (await this.snapshot(options)).skills; },
    invalidateCache() {},
  };
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'skills') return registry;
      if (name === 'systemPrompt') return { assemble: async () => ({ tools: [], sections: [], contexts: [] }) };
      if (name === 'agents') return { list: () => [], get: () => undefined };
      if (name === 'workspaceRegistry') return {
        list: () => [{ id: 'w-foo', title: 'Foo', defaultEnvironmentId: 'e-foo' }],
        environments: { mainDirectory: () => 'D:\\Foo' },
      };
      return undefined;
    },
    on() { return () => {}; },
    skills: registry,
    tools: { getAll: () => [] },
  };

  const collector = createCollector(ctx);
  collector.bindStoreGetter(() => store.snapshot);
  const runtime = createRuntime(ctx, { store, collector });
  await runtime.start();

  // A rule now hides `ponytail` at D:\Foo; the wrapped view filters it…
  const wrapped = await registry.snapshot({ cwd: 'D:\\Foo' });
  assert.deepEqual(wrapped.skills.map((s) => s.name), ['obsidian']);
  // …while the raw handle the collector uses still sees everything.
  assert.equal(typeof registry[RAW_SKILLS]?.snapshot, 'function');
  assert.deepEqual((await registry[RAW_SKILLS].snapshot({ cwd: 'D:\\Foo' })).skills.map((s) => s.name).sort(), ['obsidian', 'ponytail']);

  // A forced rebuild must not let the rule eat its own inventory entry.
  const { plan } = await runtime.getPlan(true);
  assert.ok(plan.objects.some((o) => o.id === 'skill:ponytail'), 'disabled skill stays in the plan after rebuild');
  assert.ok(plan.objects.some((o) => o.id === 'skill:obsidian'));
  assert.ok(runtime.getPlanCached().objects.some((o) => o.id === 'skill:ponytail'));

  runtime.dispose();
  assert.equal(registry[RAW_SKILLS], undefined, 'raw handle removed on dispose');
  assert.deepEqual((await registry.snapshot({ cwd: 'D:\\Foo' })).skills.map((s) => s.name).sort(), ['obsidian', 'ponytail'], 'wrapper restored on dispose');
});

test('collector enumerates preset scopes even when no agent is alive', async () => {
  const disposed = [];
  const acquired = [];
  const calls = [];
  const scopedSkill = {
    name: 'dsh-doc', description: 'doc', provider: 'filesystem', path: 'F:\\DSH\\preset\\skills\\dsh-doc\\SKILL.md',
    invocation: { modelInvocable: true, userInvocable: true }, source: 'custom',
  };
  const registry = {
    async snapshot(options = {}) {
      calls.push(options);
      return { skills: options.scope === 'key-cordis' ? [scopedSkill] : [] };
    },
    async get() { return undefined; },
    async list(options = {}) { return (await this.snapshot(options)).skills; },
  };
  const ctx = {
    get(name) {
      if (name === 'skills') return registry;
      if (name === 'systemPrompt') return { assemble: async () => ({ tools: [], sections: [], contexts: [] }) };
      if (name === 'workspaceRegistry') return {
        list: () => [{ id: 'w1', title: 'W', defaultEnvironmentId: 'e1' }],
        environments: { mainDirectory: () => 'D:\\W' },
      };
      if (name === 'agentPresets') {
        return {
          list: async () => [{ id: 'standard' }, { id: 'cordis' }],
          acquireScope: async (id) => {
            acquired.push(id);
            return { key: `key-${id}`, [Symbol.asyncDispose]: async () => { disposed.push(id); } };
          },
        };
      }
      return undefined;
    },
    tools: { getAll: () => [] },
  };
  const collector = createCollector(ctx);
  const { plan } = await collector.getPlan(true);
  assert.ok(plan.objects.some((o) => o.id === 'skill:dsh-doc'), 'skill from an unused preset is collected');
  assert.ok(acquired.includes('cordis') && acquired.includes('standard'));
  assert.deepEqual(disposed.sort(), acquired.sort(), 'every acquired preset lease is disposed');
  assert.ok(calls.some((o) => o.scope === 'key-cordis'), 'user-level preset scope is read');
  assert.ok(calls.some((o) => !o.scope && o.cwd === 'D:\\W'), 'project skills are read once per workspace from the global scope');
  assert.ok(!calls.some((o) => o.scope === 'key-cordis' && o.cwd), 'preset scope is not crossed with every registered workspace');
});
