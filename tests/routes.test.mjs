import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { createHttpApi, ROUTE_BASE, planForUi } from '../lib/routes.mjs';
import { emptyStore } from '../lib/policy.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

test('registerRoutes mounts exact auth-required routes and disposer removes all of them', (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'routes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());

  const registered = new Map();
  const ctx = {
    get() { return undefined; },
    webServer: {
      register(route) {
        registered.set(`${route.kind}:${route.path}`, route);
        return () => registered.delete(`${route.kind}:${route.path}`);
      },
    },
  };
  const runtime = { getDiagnostics: () => ({ sessions: [], inventoryWarnings: [] }), getPlanCached: () => ({ objects: [] }), reconcileAllSync() {}, invalidateSkills() {} };
  const api = createHttpApi(ctx, { store, runtime, collector: {}, config: {}, onAgentToolToggle() {} });
  const dispose = api.registerRoutes();

  const subtests = ['/state', '/mutate', '/export', '/recovery/original', '/recovery/backup', '/recovery/restore', '/recovery/retry'];
  for (const sub of subtests) {
    const entry = registered.get(`exact:${ROUTE_BASE}${sub}`);
    assert.ok(entry, `exact route ${ROUTE_BASE}${sub} registered`);
    assert.equal(entry.auth, 'required');
  }
  assert.equal(registered.size, subtests.length, 'state, mutate, export and recovery routes registered');
  assert.ok(!registered.has(`exact:${ROUTE_BASE}/migration-preview`));
  dispose();
  assert.equal(registered.size, 0, 'all routes removed on dispose');
});

test('planForUi synthesises placeholders for referenced but currently missing top-level ids', () => {
  const store = {
    ...emptyStore(),
    rules: { 'd:/w': { kind: 'custom', disabledIds: ['mcp:gone-server', 'skill:gone-skill'] } },
  };
  const ui = planForUi({ objects: [], unassigned: { tools: [], sections: [], contexts: [] } }, store);
  assert.equal(ui.objects.length, 2);
  assert.ok(ui.objects.find((o) => o.id === 'mcp:gone-server').missing);
  assert.ok(ui.objects.find((o) => o.id === 'mcp:gone-server').mcpServers.includes('gone-server'));
  assert.ok(ui.objects.find((o) => o.id === 'skill:gone-skill').skills.includes('gone-skill'));
});

test('non-structural mutate reuses cached plan and never invalidates skill cache or rescans', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'routes-mut-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  let planCalls = 0;
  let skillInvalidations = 0;
  const cachedPlan = { objects: [], unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [] };
  const runtime = {
    getPlan: async () => { planCalls += 1; return { plan: cachedPlan, workspaces: [] }; },
    getPlanCached: () => cachedPlan,
    getDiagnostics: () => ({ sessions: [], inventoryWarnings: [] }),
    reconcileAllSync() {},
    invalidateSkills() { skillInvalidations += 1; },
    refreshPlanAndReconcile: async () => { planCalls += 1; },
  };
  const api = createHttpApi({ get() { return undefined; } }, { store, runtime, config: {} });
  const r1 = await api.handleMutate({ action: 'createPreset', name: 'A', disabledIds: [] });
  const r2 = await api.handleMutate({ action: 'updatePreset', presetId: 'p-1', name: 'B', disabledIds: ['mcp:photoshop'] });
  assert.equal(r1.data.presets[0].name, 'A');
  assert.equal(r2.data.presets[0].name, 'B');
  assert.deepEqual(r2.data.presets[0].disabledIds, ['mcp:photoshop']);
  assert.equal(planCalls, 0, 'non-structural mutate never refreshes plan inventory');
  assert.equal(skillInvalidations, 0, 'non-structural mutate never clears skill cache');
});

test('setLink rejects independent for bundle-owned skills and state carries migrationNotice', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'routes-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());

  const cachedPlan = {
    objects: [
      { id: 'bundle:@local/dsh-scribe', kind: 'bundle', skills: ['scribe-book'] },
      { id: 'skill:indep-skill', kind: 'skill', skills: ['indep-skill'] },
    ],
    unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [],
  };
  const runtime = {
    getPlanCached: () => cachedPlan,
    getDiagnostics: () => ({ sessions: [], inventoryWarnings: [] }),
    reconcileAllSync() {},
    refreshPlanAndReconcile: async () => {},
    getMigrationNotice: () => ({ id: 'm-1', removedCount: 1, restoredBundles: ['Scribe'] }),
  };
  const api = createHttpApi({ get() { return undefined; } }, { store, runtime, config: {} });

  await assert.rejects(
    api.handleMutate({ action: 'setLink', key: 'skill:scribe-book', value: 'independent' }),
    /只能随整包开关/,
  );
  const ok = await api.handleMutate({ action: 'setLink', key: 'skill:indep-skill', value: 'independent' });
  assert.equal(ok.data.links['skill:indep-skill'], 'independent');
  assert.equal(ok.data.migrationNotice?.id, 'm-1');
});

test('setLink independent check covers builtin owners and cold plan cache via runtime.getPlan', async (t) => {
  const dir = mkdtempSync(join(workspaceTmp, 'routes-link-cold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());

  const coldPlan = {
    objects: [{ id: 'builtin:skill-office', kind: 'builtin', skills: ['office'] }],
    unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [],
  };
  const runtime = {
    getPlanCached: () => null,
    getPlan: async () => ({ plan: coldPlan }),
    getDiagnostics: () => ({ sessions: [], inventoryWarnings: [] }),
    reconcileAllSync() {},
    refreshPlanAndReconcile: async () => {},
  };
  const api = createHttpApi({ get() { return undefined; } }, { store, runtime, config: {} });
  await assert.rejects(
    api.handleMutate({ action: 'setLink', key: 'skill:office', value: 'independent' }),
    /只能随整包开关/,
  );
  assert.deepEqual(store.snapshot.links, {}, 'rejected link never persisted');
});
