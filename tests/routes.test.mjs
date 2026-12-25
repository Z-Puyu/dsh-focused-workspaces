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

  for (const sub of ['/state', '/mutate', '/export']) {
    const entry = registered.get(`exact:${ROUTE_BASE}${sub}`);
    assert.ok(entry, `exact route ${ROUTE_BASE}${sub} registered`);
    assert.equal(entry.auth, 'required');
  }
  assert.equal(registered.size, 3, 'only state, mutate and export routes registered');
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
