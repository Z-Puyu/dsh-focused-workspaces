import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { createRuntime } from '../lib/runtime.mjs';
import { createHttpApi } from '../lib/routes.mjs';
import { buildPlan } from '../lib/plan.mjs';
import { emptyStore, setStandaloneItem, assignItem, itemIdOf, setLink, toggleTopObject } from '../lib/policy.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

test('broad tool- aliases and multi-owner shared guidance sections do not steal foreign tools/sections', () => {
  const input = {
    bundles: [
      { name: 'bundle-web', title: 'Web Plugin', availability: 'profile', enabled: true, rows: [{ rowId: 'tool-web-extra', moduleName: 'pkg-web-extra', entryId: 'include:tool-web-extra' }] },
      { name: 'bundle-alpha', title: 'Alpha', availability: 'profile', enabled: true, rows: [{ rowId: 'alpha-row', moduleName: 'pkg-alpha', entryId: 'include:alpha-row' }] },
      { name: 'bundle-beta', title: 'Beta', availability: 'profile', enabled: true, rows: [{ rowId: 'beta-row', moduleName: 'pkg-beta', entryId: 'include:beta-row' }] },
    ],
    rows: [
      { rowId: 'tool-web-extra', moduleName: 'pkg-web-extra', globalEnabled: true },
      { rowId: 'alpha-row', moduleName: 'pkg-alpha', globalEnabled: true },
      { rowId: 'beta-row', moduleName: 'pkg-beta', globalEnabled: true },
    ],
    packages: [], rowPackages: {},
    tools: [
      { name: 'web_custom_unrelated', chars: 100, guidanceSection: '' },
      { name: 'alpha_do', chars: 100, guidanceSection: 'shared:guide' },
      { name: 'beta_do', chars: 100, guidanceSection: 'shared:guide' },
    ],
    sections: [{ name: 'shared:guide', chars: 200, preview: '' }],
    contexts: [], skills: [], mcpServers: [],
    store: emptyStore(),
  };
  const plan = buildPlan(input);
  const byId = new Map(plan.objects.map((o) => [o.id, o]));
  assert.ok(!byId.get('bundle:bundle-web')?.tools.includes('web_custom_unrelated'), 'broad web alias cannot claim unrelated web_* tool');
  assert.ok(plan.unassigned.tools.some((t) => t.name === 'web_custom_unrelated'));
  assert.ok(!byId.get('bundle:bundle-alpha')?.sections.includes('shared:guide'), 'shared multi-owner guidance section not stolen by alpha');
  assert.ok(!byId.get('bundle:bundle-beta')?.sections.includes('shared:guide'), 'shared multi-owner guidance section not stolen by beta');
});

test('standaloneItems take precedence over auto attribution without duplicate objects; explicit none leaves unassigned bucket', () => {
  let store = emptyStore();
  store = setStandaloneItem(store, itemIdOf('tool', 'scribe_helper'), true);
  store = assignItem(store, itemIdOf('tool', 'unclaimed_one'), 'none');
  const input = {
    bundles: [{ name: 'dsh-scribe', title: 'Scribe', availability: 'profile', enabled: true, rows: [{ rowId: 'scribe', moduleName: 'dsh-scribe', entryId: 'include:scribe' }] }],
    rows: [{ rowId: 'scribe', moduleName: 'dsh-scribe', globalEnabled: true }],
    packages: [], rowPackages: {}, sections: [], contexts: [], skills: [], mcpServers: [],
    tools: [{ name: 'scribe_helper', chars: 100 }, { name: 'unclaimed_one', chars: 50 }],
    store,
  };
  const plan = buildPlan(input);
  const holders = plan.objects.filter((o) => o.tools.includes('scribe_helper')).map((o) => o.id);
  assert.deepEqual(holders, ['item:tool:scribe_helper'], 'standalone tool appears in exactly one object');
  assert.ok(!plan.unassigned.tools.some((t) => t.name === 'scribe_helper'));
  assert.ok(!plan.unassigned.tools.some((t) => t.name === 'unclaimed_one'), 'explicitly force-unassigned item not offered for re-claiming');
});

test('scoped skill filtering uses session working directory rather than remote host options.cwd', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'rt-host-cwd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  await store.update((s) => toggleTopObject(s, 'D:\\LocalWorkspace', 'bundle:alpha', false));

  const fakePlan = {
    objects: [{ id: 'bundle:alpha', tools: [], sections: [], contexts: [], skills: ['alpha-skill'], mcpServers: [], chars: 10 }],
    unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [],
  };
  const fakeSkills = {
    async snapshot(options) { return { skills: [{ name: 'alpha-skill' }], options }; },
    async get(name) { return { name, content: 'body' }; },
    invalidateCache() {},
  };
  const agent = {
    id: 'ag-1', session: { id: 'ag-1', header: { cwd: 'D:\\LocalWorkspace' } },
    ctx: {
      on() { return () => {}; },
      effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {}; },
      get(name) {
        if (name === 'tools') return { restrict: () => () => {}, guard: () => () => {}, getAll: () => [] };
        return undefined;
      },
    },
  };
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'skills') return fakeSkills;
      if (name === 'workingDirectory') return { get: (s) => s.header.cwd };
      if (name === 'agents') return { list: () => [agent], get: (id) => (id === 'ag-1' ? agent : undefined) };
      return undefined;
    },
    on() { return () => {}; },
  };
  const runtime = createRuntime(ctx, { store, collector: { getPlan: async () => ({ plan: fakePlan, warnings: [] }), invalidate() {} } });
  await runtime.start();
  t.after(() => runtime.dispose());

  // dsh-tool-skill on a remote host passes host.cwd as options.cwd and agent as scope.
  assert.equal(await fakeSkills.get('alpha-skill', { cwd: 'D:\\remote-host-cwd', host: 'remote', scope: agent }), undefined, 'remote cwd does not bypass session workspace skill rule');
  assert.equal(await fakeSkills.get('alpha-skill', { cwd: 'D:\\LocalWorkspace' }), undefined, 'unscoped skill tool lookup with explicit cwd still works');
});

test('failed restrict after lifting old restrict retries and restores rules even when deny returns to previous list', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'rt-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'mcp:one', false));

  const fakePlan = {
    objects: [
      { id: 'mcp:one', tools: ['tool_one'], sections: [], contexts: [], skills: [], mcpServers: ['one'], chars: 10 },
      { id: 'mcp:two', tools: ['tool_two'], sections: [], contexts: [], skills: [], mcpServers: ['two'], chars: 10 },
    ],
    unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: ['one', 'two'],
  };
  let activeDeny = [];
  let failNext = false;
  const agent = {
    id: 'ag-1', session: { id: 'ag-1', header: { cwd: 'D:\\Foo' } },
    ctx: {
      on() { return () => {}; },
      effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {}; },
      get() { return undefined; },
      tools: {
        restrict(filter) {
          if (failNext) { failNext = false; throw new Error('transient restrict failure'); }
          activeDeny = [...filter.deny];
          return () => { activeDeny = []; };
        },
        guard: () => () => {},
        getAll: () => [],
      },
    },
  };
  const ctx = {
    logger: { error() {}, warn() {} },
    get(name) {
      if (name === 'workingDirectory') return { get: (s) => s.header.cwd };
      if (name === 'agents') return { list: () => [agent] };
      return undefined;
    },
    on() { return () => {}; },
  };
  const runtime = createRuntime(ctx, { store, collector: { getPlan: async () => ({ plan: fakePlan, warnings: [] }), invalidate() {} } });
  await runtime.start();
  t.after(() => runtime.dispose());
  assert.deepEqual(agent._deny ?? activeDeny, ['tool_one']);

  // Expand deny to two tools and force restrict() to throw after lifting the old one.
  failNext = true;
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'mcp:two', false));
  runtime.reconcileAllSync();
  assert.deepEqual(activeDeny, [], 'old restrict was lifted when new install failed');

  // Revert back to the earlier single-tool deny list: must re-install instead of skipping due to stale restrictKey.
  await store.update((s) => toggleTopObject(s, 'D:\\Foo', 'mcp:two', true));
  runtime.reconcileAllSync();
  assert.deepEqual(activeDeny, ['tool_one'], 'restrict re-installed when state returns to previous deny list');
});

function makeHttpReq(bodyText, url = '/focused-workspaces/mutate') {
  const req = new EventEmitter();
  req.method = 'POST';
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  req.destroy = () => { req.wasDestroyed = true; };
  queueMicrotask(async () => {
    const buf = Buffer.from(bodyText);
    const half = Math.ceil(buf.length / 2);
    if (buf.length > 4) { req.emit('data', buf.subarray(0, half)); req.emit('data', buf.subarray(half)); }
    else req.emit('data', buf);
    req.emit('end');
  });
  return req;
}

function makeHttpRes() {
  return {
    statusCode: 0, body: '', headers: null,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
    end(text) { this.body = String(text ?? ''); this.finished = true; },
  };
}

test('HTTP routes return 400 for policy input errors and invalid bundle link, 413 without destroy for oversized body, and 200 with warning on post-commit refresh failure', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'routes-http-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  const cachedPlan = { objects: [], unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [] };
  const runtime = {
    getPlanCached: () => cachedPlan,
    getDiagnostics: () => ({ sessions: [], inventoryWarnings: [] }),
    reconcileAllSync() {},
    refreshPlanAndReconcile: async () => { throw new Error('post-commit refresh exploded'); },
  };
  const api = createHttpApi({ get() { return undefined; }, logger: { warn() {} } }, { store, runtime, config: {} });

  const r1 = makeHttpReq(JSON.stringify({ action: 'toggleObject', dir: '', topId: 'mcp:x', enabled: false }));
  const s1 = makeHttpRes();
  await api.handleRequest(r1, s1);
  assert.equal(s1.statusCode, 400, 'empty dir policy validation returns 400 not 500');

  const r2 = makeHttpReq(JSON.stringify({ action: 'setLink', key: 'mcp:x', value: 'bundle:not-exist-pkg' }));
  const s2 = makeHttpRes();
  await api.handleRequest(r2, s2);
  assert.equal(s2.statusCode, 400, 'link to nonexistent bundle returns 400');

  const r3 = makeHttpReq('x'.repeat(1024 * 1024 + 64));
  const s3 = makeHttpRes();
  await api.handleRequest(r3, s3);
  assert.equal(s3.statusCode, 413, 'oversized body returns 413');
  assert.ok(!r3.wasDestroyed, 'request socket not destroyed before response');
  assert.ok(s3.finished && s3.body.includes('请求体过大'));

  const r4 = makeHttpReq(JSON.stringify({ action: 'assignItem', itemId: itemIdOf('tool', 'orphan_t'), target: null }));
  const s4 = makeHttpRes();
  await api.handleRequest(r4, s4);
  assert.equal(s4.statusCode, 200, 'committed structural mutation still returns 200 when post-commit refresh fails');
  const parsed = JSON.parse(s4.body);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.warning, 'warning returned to client instead of 500');
});
