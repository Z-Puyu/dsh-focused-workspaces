import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { Store, RecoveryRequiredError } from '../lib/store.mjs';
import { createCollector } from '../lib/collector.mjs';
import { createHttpApi, ROUTE_BASE } from '../lib/routes.mjs';
import { emptyStore, toggleTopObject } from '../lib/policy.mjs';
import { RAW_SKILLS } from '../lib/runtime.mjs';
import { readWorkspaceDirectories } from '../lib/workspaces.mjs';
import { createController } from '../src/client/controller.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceTmp = join(root, '.tmp-tests');
const fixturePath = join(root, 'tests', 'fixtures', 'focused-workspaces-v1.json');
const fixtureText = readFileSync(fixturePath, 'utf8');
const fixture = JSON.parse(fixtureText);

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(workspaceTmp, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFixture(file, text = fixtureText) {
  writeFileSync(file, text, 'utf8');
}

function makeRuntime(plan = { objects: [], unassigned: { tools: [], sections: [], contexts: [] }, protectedSections: [], mcpAllServers: [] }) {
  return {
    getPlanCached: () => plan,
    getInventoryPlanCached: () => plan,
    getPlan: async () => ({ plan, workspaces: [], warnings: [], incomplete: false }),
    getInventoryStatus: () => ({ status: 'ready', stale: false, warnings: [] }),
    getDiagnostics: () => ({ sessions: [], inventoryWarnings: [] }),
    reconcileAllSync() {},
    refreshPlanAndReconcile: async () => {},
    getMigrationNotice: () => null,
  };
}

test('DSH 0.4 workspace default-environment directories are used without undefined paths', async (t) => {
  const directories = new Map([['env-a', 'D:\\Alpha'], ['env-b', 'D:\\Beta']]);
  const registry = {
    list: () => [
      { id: 'w-a', title: 'Alpha', defaultEnvironmentId: 'env-a', path: 'D:\\legacy-ignored' },
      { id: 'w-b', title: 'Beta', defaultEnvironmentId: 'env-b' },
    ],
    environments: { mainDirectory: (id) => directories.get(id) },
  };
  const resolved = readWorkspaceDirectories(registry);
  assert.equal(resolved.complete, true);
  assert.deepEqual(resolved.workspaces, [
    { id: 'w-a', title: 'Alpha', path: 'D:\\Alpha' },
    { id: 'w-b', title: 'Beta', path: 'D:\\Beta' },
  ]);

  const errors = [];
  const partial = readWorkspaceDirectories({
    list: () => [
      { id: 'w-a', defaultEnvironmentId: 'env-a' },
      { id: 'w-missing', defaultEnvironmentId: 'missing' },
      { id: 'w-throws', defaultEnvironmentId: 'throws' },
    ],
    environments: {
      mainDirectory: (id) => {
        if (id === 'throws') throw new Error('environment unavailable');
        return directories.get(id);
      },
    },
  }, (message) => errors.push(message));
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.workspaces, [{ id: 'w-a', title: '', path: 'D:\\Alpha' }]);
  assert.equal(errors.length, 2);

  const dir = tempDir(t, 'workspace-api-');
  const store = new Store({ file: join(dir, 'focused-workspaces.json') });
  t.after(() => store.dispose());
  const ctx = {
    logger: { warn() {}, error() {} },
    get(name) {
      if (name === 'workspaceRegistry') return registry;
      return undefined;
    },
  };
  const api = createHttpApi(ctx, { store, runtime: makeRuntime(), config: {} });
  const state = await api.buildState();
  assert.deepEqual(state.dirs.map((entry) => entry.path).sort(), ['D:\\Alpha', 'D:\\Beta']);
  assert.equal(state.workspaceResolutionComplete, true);
  assert.ok(!state.dirs.some((entry) => entry.path === 'undefined'));
});

test('version 1 legacy fixture loads losslessly and repeated automatic migration is a no-op', async (t) => {
  const dir = tempDir(t, 'legacy-load-');
  const file = join(dir, 'focused-workspaces.json');
  writeFixture(file);
  const store = new Store({ file });
  t.after(() => store.dispose());
  assert.equal(store.recoveryRequired, false);
  assert.deepEqual(store.snapshot, fixture);
  assert.equal(readFileSync(file, 'utf8'), fixtureText, 'load alone never rewrites old data');

  const before = store.snapshot.revision;
  const result = await store.update((current) => current);
  assert.equal(result.store.revision, before);
  assert.equal(readdirSync(dir).length, 1, 'no-op migration creates no backup or temp file');
});

test('backup is byte-verified, restore protects the current file and retry unlocks only after validation', async (t) => {
  const dir = tempDir(t, 'restore-');
  const file = join(dir, 'focused-workspaces.json');
  writeFixture(file);
  const store = new Store({ file });
  t.after(() => store.dispose());

  const backupPath = store.backup('before-migration');
  assert.ok(backupPath && existsSync(backupPath));
  assert.equal(readFileSync(backupPath, 'utf8'), fixtureText);

  writeFileSync(file, '{ broken current', 'utf8');
  store.enterRecovery('STORE_CORRUPT', '模拟迁移失败', backupPath);
  const restored = await store.restoreBackup();
  assert.ok(restored.backupPath && existsSync(restored.backupPath));
  assert.equal(readFileSync(restored.backupPath, 'utf8'), '{ broken current', 'current bytes are backed up before restore');
  assert.equal(readFileSync(file, 'utf8'), fixtureText);
  assert.equal(store.recoveryRequired, false);
  assert.deepEqual(store.snapshot, fixture);
  const updated = await store.update((current) => toggleTopObject(current, 'D:\\Extra', 'mcp:photoshop', false));
  assert.equal(updated.store.revision, fixture.revision + 1);

  const retryFile = join(dir, 'retry.json');
  writeFileSync(retryFile, '{ broken retry', 'utf8');
  const retryStore = new Store({ file: retryFile });
  t.after(() => retryStore.dispose());
  assert.equal(retryStore.recoveryRequired, true);
  const corruptBackup = retryStore.recovery.backupPath;
  assert.equal(readFileSync(corruptBackup, 'utf8'), '{ broken retry');
  writeFixture(retryFile, fixtureText.replace('"revision": 42', '"revision": 99'));
  const retried = await retryStore.retryLoad();
  assert.equal(retried.reloaded, true);
  assert.equal(retryStore.recoveryRequired, false);
  assert.equal(retryStore.snapshot.revision, 99);
  const afterRetry = await retryStore.update((current) => toggleTopObject(current, 'D:\\Retry', 'mcp:photoshop', false));
  assert.equal(afterRetry.store.revision, 100);
});

test('future versions and unknown fields remain readable but write-locked and byte-identical', (t) => {
  const dir = tempDir(t, 'future-');
  for (const [name, value] of [
    ['future.json', JSON.stringify({ ...fixture, version: 2, futureSetting: true })],
    ['unknown.json', JSON.stringify({ ...fixture, unknownField: { keep: true } })],
  ]) {
    const file = join(dir, name);
    writeFileSync(file, value, 'utf8');
    const store = new Store({ file });
    assert.equal(store.recovery?.code, 'STORE_INVALID_DATA');
    assert.ok(store.recovery.backupPath && existsSync(store.recovery.backupPath));
    assert.equal(readFileSync(file, 'utf8'), value, `${name} original is untouched`);
    store.dispose();
  }
});

test('migration backup failure and write failure enter recovery without changing old data', async (t) => {
  const dir = tempDir(t, 'failures-');
  const file = join(dir, 'focused-workspaces.json');
  writeFixture(file);
  const store = new Store({ file });
  t.after(() => store.dispose());
  const snapshot = JSON.stringify(store.snapshot);
  store.backup = () => null;
  await assert.rejects(
    store.update((current) => toggleTopObject(current, 'D:\\Migration', 'mcp:photoshop', false), { backupLabel: 'before-migration' }),
    { code: 'MIGRATION_BACKUP_FAILED' },
  );
  assert.equal(store.recovery?.code, 'MIGRATION_BACKUP_FAILED');
  assert.equal(JSON.stringify(store.snapshot), snapshot);
  assert.equal(readFileSync(file, 'utf8'), fixtureText);

  const secondFile = join(dir, 'write-failure.json');
  writeFixture(secondFile);
  const second = new Store({ file: secondFile });
  t.after(() => second.dispose());
  const secondSnapshot = JSON.stringify(second.snapshot);
  second.file = dir;
  await assert.rejects(second.update((current) => toggleTopObject(current, 'D:\\Write', 'mcp:photoshop', false)));
  assert.equal(second.recovery?.code, 'STORE_WRITE_FAILED');
  assert.equal(JSON.stringify(second.snapshot), secondSnapshot);
});

test('incomplete collectFresh and snapshot results mark collector output incomplete', async () => {
  const systemPrompt = { assemble: async () => ({ tools: [], sections: [], contexts: [] }) };
  const tools = { getAll: () => [] };
  const makeService = (overrides) => ({ ...overrides });
  const baseCtx = (skills) => ({
    logger: { warn() {}, error() {} },
    get(name) {
      if (name === 'skills') return skills;
      if (name === 'systemPrompt') return systemPrompt;
      if (name === 'tools') return tools;
      return undefined;
    },
    on() { return () => {}; },
    skills,
    tools,
  });

  const uncached = makeService({ collectFresh: async () => ({ entries: new Map(), cacheable: false }) });
  const inventory = await createCollector(baseCtx(uncached)).getPlan(true);
  assert.equal(inventory.incomplete, true);
  assert.ok(inventory.warnings.some((message) => message.includes('不可缓存或不完整')));

  const snapshotOnly = makeService({
    [RAW_SKILLS]: { snapshot: async () => ({ skills: [], complete: false }) },
  });
  const runtimePlan = await createCollector(baseCtx(snapshotOnly)).getRuntimePlan({ force: true, agents: [] });
  assert.equal(runtimePlan.incomplete, true);
  assert.ok(runtimePlan.warnings.some((message) => message.includes('技能目录读取不完整')));
});

async function callRoute(api, { method = 'GET', url, body, headers = {} }) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  Object.assign(request, { method, url, headers });
  const chunks = [];
  let status = 0;
  let responseHeaders = {};
  const response = {
    writeHead(nextStatus, nextHeaders) { status = nextStatus; responseHeaders = nextHeaders; },
    end(data) { if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data))); },
  };
  await api.handleRequest(request, response);
  const raw = Buffer.concat(chunks);
  let json = null;
  try { json = JSON.parse(raw.toString('utf8')); } catch { /* binary or invalid JSON */ }
  return { status, headers: responseHeaders, raw, json };
}

test('recovery routes expose exact original and backup bytes, reject mutations, and unlock after verified retry', async (t) => {
  const dir = tempDir(t, 'recovery-routes-');
  const file = join(dir, 'focused-workspaces.json');
  const original = '{ broken original';
  writeFileSync(file, original, 'utf8');
  const store = new Store({ file });
  t.after(() => store.dispose());
  const ctx = {
    logger: { warn() {}, error() {} },
    get() { return undefined; },
  };
  const api = createHttpApi(ctx, { store, runtime: makeRuntime(), config: {} });

  const state = await callRoute(api, { url: `${ROUTE_BASE}/state` });
  assert.equal(state.status, 200);
  assert.equal(state.json.data.recovery.code, 'STORE_CORRUPT');

  const originalDownload = await callRoute(api, { url: `${ROUTE_BASE}/recovery/original` });
  assert.equal(originalDownload.status, 200);
  assert.equal(originalDownload.raw.toString('utf8'), original);
  const backupDownload = await callRoute(api, { url: `${ROUTE_BASE}/recovery/backup` });
  assert.equal(backupDownload.status, 200);
  assert.equal(backupDownload.raw.toString('utf8'), original);

  const mutate = await callRoute(api, {
    method: 'POST',
    url: `${ROUTE_BASE}/mutate`,
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ action: 'createPreset', name: 'Blocked', disabledIds: [] }),
  });
  assert.equal(mutate.status, 423);
  assert.equal(mutate.json.code, 'RECOVERY_REQUIRED');

  const badRestore = await callRoute(api, {
    method: 'POST',
    url: `${ROUTE_BASE}/recovery/restore`,
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: '{}',
  });
  assert.equal(badRestore.status, 409, 'invalid JSON backup is never restored');
  assert.equal(readFileSync(file, 'utf8'), original);

  writeFixture(file);
  const retried = await callRoute(api, {
    method: 'POST',
    url: `${ROUTE_BASE}/recovery/retry`,
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: '{}',
  });
  assert.equal(retried.status, 200);
  assert.equal(retried.json.data.recovery, null);
  assert.deepEqual(retried.json.data.presets, fixture.presets);
  const after = await api.handleMutate({ action: 'createPreset', name: 'Unlocked', disabledIds: [] });
  assert.equal(after.result.preset.name, 'Unlocked');
});

test('controller rejects optimistic writes during recovery and retries through the recovery endpoint', async () => {
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  globalThis.document = { baseURI: 'http://127.0.0.1:1/' };
  const recoveryState = {
    ...emptyStore(),
    dirs: [],
    plan: null,
    inventory: { status: 'ready', stale: false, warnings: [] },
    diagnostics: { sessions: [], inventoryWarnings: [] },
    events: [],
    recovery: { code: 'STORE_CORRUPT', message: '配置已锁定', storePath: 'x', backupPath: 'y', rawAvailable: true },
  };
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET' });
    if (url === '/focused-workspaces/recovery/retry') {
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { ...recoveryState, recovery: null } }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, data: recoveryState }) };
  };
  const controller = createController();
  try {
    await controller.load();
    const blocked = await controller.actions.createPreset('Blocked', []);
    assert.equal(blocked, undefined);
    assert.equal(calls.filter((call) => call.url === '/focused-workspaces/mutate').length, 0);
    assert.equal(controller.state.getSnapshot().saveError.message, '配置已锁定');
    const retried = await controller.retryLoad();
    assert.equal(retried.ok, true);
    assert.equal(controller.state.getSnapshot().data.recovery, null);
    assert.equal(calls.filter((call) => call.url === '/focused-workspaces/recovery/retry').length, 1);
  } finally {
    controller.dispose();
    globalThis.fetch = previousFetch;
    globalThis.document = previousDocument;
  }
});
