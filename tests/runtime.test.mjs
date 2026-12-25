import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { createRuntime, stripMcpResourceServerNames } from '../lib/runtime.mjs';
import { toggleTopObject, emptyStore } from '../lib/policy.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

function makeAgent(id, cwd) {
  const listeners = new Map();
  const guards = [];
  const calls = { restricts: [], disposers: 0 };
  let activeDeny = [];
  const agent = {
    id,
    session: { id, header: { cwd } },
    ctx: {
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
        return () => listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== fn));
      },
      effect(fn) {
        const dispose = fn();
        return typeof dispose === 'function' ? dispose : () => {};
      },
      get(name) {
        if (name === 'tools') return this.tools;
        return undefined;
      },
      tools: {
        restrict(filter) {
          calls.restricts.push(filter);
          activeDeny = [...(filter.deny ?? [])];
          const entry = { filter, disposed: false };
          return () => {
            if (!entry.disposed) {
              entry.disposed = true;
              calls.disposers += 1;
            }
          };
        },
        guard(fn) {
          guards.push(fn);
          return () => {
            const i = guards.indexOf(fn);
            if (i >= 0) guards.splice(i, 1);
          };
        },
        getAll() {
          return [
            { name: 'mcp__photoshop__open', description: '' },
            { name: 'read', description: '' },
          ];
        },
      },
    },
    _guards: guards,
    _calls: calls,
    _deny: () => activeDeny,
    async assemble(inputAssembly) {
      let current = inputAssembly;
      for (const fn of listeners.get('system-prompt/assemble') ?? []) {
        const incoming = current;
        current = await fn(incoming, {}, async () => incoming);
      }
      return current;
    },
    checkGuard(exec) {
      for (const g of guards) {
        const r = g(exec);
        if (typeof r === 'string') return r;
      }
      return undefined;
    },
  };
  return agent;
}

test('stripMcpResourceServerNames edits trailing JSON array cleanly', () => {
  const original = '## MCP resource servers\n\nUse list_mcp_resources as the server argument: ["drawio","photoshop","rider"].';
  const cleaned = stripMcpResourceServerNames(original, new Set(['photoshop']));
  assert.ok(cleaned.includes('["drawio","rider"]'));
  assert.ok(!cleaned.includes('photoshop'));
  const allOff = stripMcpResourceServerNames(original, new Set(['drawio', 'photoshop', 'rider']));
  assert.ok(allOff.startsWith('## MCP resource servers'), 'protected section header preserved');
  assert.ok(allOff.includes('[]'), 'empty server list kept as [] rather than blanking section');
  assert.ok(!/drawio|photoshop|rider/.test(allOff));
  assert.equal(stripMcpResourceServerNames(original, new Set(['other'])), original);
});

test('runtime narrows tools, sections, resource names, resources and skills per directory and live-updates', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'rt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  await store.update((s) => toggleTopObject(toggleTopObject(s, 'D:\\Foo', 'mcp:photoshop', false), 'D:\\Foo', 'bundle:ponytail', false));

  const fakePlan = {
    objects: [
      {
        id: 'bundle:ponytail',
        tools: [],
        sections: ['ponytail'],
        contexts: [],
        skills: ['ponytail', 'ponytail-audit'],
        mcpServers: [],
        chars: 100,
      },
      {
        id: 'mcp:photoshop',
        tools: ['mcp__photoshop__open'],
        sections: ['mcp:photoshop'],
        contexts: [],
        skills: [],
        mcpServers: ['photoshop'],
        chars: 200,
      },
    ],
    unassigned: { tools: [], sections: [], contexts: [] },
    protectedSections: [],
    mcpAllServers: ['photoshop', 'rider'],
  };

  const fakeSkills = {
    async snapshot(options) {
      return { skills: [{ name: 'ponytail' }, { name: 'ponytail-audit' }, { name: 'obsidian' }], complete: true };
    },
    async get(name) {
      return { name, content: 'body' };
    },
    invalidateCacheCalls: 0,
    invalidateCache() { this.invalidateCacheCalls += 1; },
  };

  const handlers = new Map();
  const liveAgents = [];
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'skills') return fakeSkills;
      if (name === 'workingDirectory') return { get: (session) => session.header.cwd };
      if (name === 'agents') return { list: () => liveAgents, get: (id) => liveAgents.find((a) => a.id === id) };
      return undefined;
    },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
      return () => handlers.set(event, (handlers.get(event) ?? []).filter((f) => f !== fn));
    },
    skills: fakeSkills,
  };

  const collector = { getPlan: async () => ({ plan: fakePlan, warnings: [] }), invalidate() {} };
  const runtime = createRuntime(ctx, { store, collector });
  liveAgents.push(makeAgent('s-foo', 'D:\\Foo'), makeAgent('s-bar', 'D:\\Bar'));
  await runtime.start();

  const foo = liveAgents[0];
  const bar = liveAgents[1];
  assert.ok(foo._deny().includes('mcp__photoshop__open'), 'Foo agent restricts photoshop tool');
  assert.equal(bar._calls.restricts.length, 0, 'Bar agent untouched');

  const assembly = await foo.assemble({
    sections: [
      { name: 'ponytail', text: 'lazy text', order: 1 },
      { name: 'mcp:photoshop', text: 'ps instructions', order: 2 },
      { name: 'mcp-resource-servers', text: '## MCP resource servers\n\nUse these names: ["photoshop","rider"].', order: 3 },
      { name: 'app:identity', text: 'keep me', order: 4 },
    ],
    contexts: [{ name: 'taste', text: 'taste rules' }, { name: 'other', text: 'keep' }],
  });
  const sectionMap = new Map(assembly.sections.map((s) => [s.name, s.text]));
  assert.equal(sectionMap.get('ponytail'), '');
  assert.equal(sectionMap.get('mcp:photoshop'), '');
  assert.equal(sectionMap.get('app:identity'), 'keep me');
  assert.ok(sectionMap.get('mcp-resource-servers').includes('["rider"]'));

  // Guard catches own-layer tool and MCP resource server parameter, leaves other servers alone.
  assert.ok(foo.checkGuard({ name: 'mcp__photoshop__open', arguments: {} }));
  assert.ok(foo.checkGuard({ name: 'list_mcp_resources', arguments: { server: 'photoshop' } }));
  assert.equal(foo.checkGuard({ name: 'list_mcp_resources', arguments: { server: 'rider' } }), undefined);
  assert.equal(foo.checkGuard({ name: 'run_code', arguments: {} }), undefined);

  // Skill snapshot/get filter by cwd only, preserving complete flag.
  const snapFoo = await fakeSkills.snapshot({ cwd: 'D:\\Foo' });
  assert.deepEqual(snapFoo.skills.map((s) => s.name), ['obsidian']);
  assert.equal(snapFoo.complete, true);
  assert.equal(await fakeSkills.get('ponytail', { cwd: 'D:\\Foo' }), undefined);
  assert.ok(await fakeSkills.get('ponytail', { cwd: 'D:\\Bar' }));
  const snapUnscoped = await fakeSkills.snapshot({});
  assert.equal(snapUnscoped.skills.length, 3, 'unscoped listing unfiltered');

  // Live rule change on Bar takes effect via reconcileAllSync without restart.
  await store.update((s) => toggleTopObject(s, 'D:\\Bar', 'mcp:photoshop', false));
  runtime.reconcileAllSync();
  assert.ok(bar._deny().includes('mcp__photoshop__open'));
  assert.equal(fakeSkills.invalidateCacheCalls, 0, 'rule changes never flush host skill cache (wrapper filters after cache)');

  // Agent status tool view reflects per-session policy.
  const status = await runtime.agentStatus(foo);
  assert.equal(status.hiddenSkills.includes('ponytail'), true);
  assert.equal(status.disabledMcpServers.includes('photoshop'), true);

  runtime.dispose();
  assert.equal(foo._calls.disposers > 0, true, 'restrict lifted on dispose');
  assert.equal(await fakeSkills.get('ponytail', { cwd: 'D:\\Foo' }).then(Boolean), true, 'skill wrapper restored on dispose');
  store.dispose();
});
