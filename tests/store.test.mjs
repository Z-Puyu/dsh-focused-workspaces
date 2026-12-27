import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, RevisionConflictError, RecoveryRequiredError } from '../lib/store.mjs';
import { emptyStore, toggleTopObject } from '../lib/policy.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

function tempStoreDir(t) {
  const dir = mkdtempSync(join(workspaceTmp, 'store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('serialised atomic updates, CAS conflicts and write-queue resilience', async (t) => {
  const dir = tempStoreDir(t);
  const file = join(dir, 'focused-workspaces.json');
  const store = new Store({ file });

  const [a, b] = await Promise.allSettled([
    store.update((s) => toggleTopObject(s, 'D:\\A', 'mcp:photoshop', false), { expectedRevision: 1 }),
    store.update((s) => toggleTopObject(s, 'D:\\B', 'bundle:ponytail', false), { expectedRevision: 1 }),
  ]);
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.status, 'rejected');
  assert.ok(b.reason instanceof RevisionConflictError);
  assert.equal(store.snapshot.revision, 2);

  // A failing mutation does not jam the queue.
  await assert.rejects(store.update(() => { throw new Error('boom'); }), /boom/);
  const after = await store.update((s) => toggleTopObject(s, 'D:\\C', 'skill:obsidian', false));
  assert.equal(after.store.revision, 3);
  assert.deepEqual(after.store.rules['d:/c'].disabledIds, ['skill:obsidian']);

  const reread = new Store({ file });
  assert.equal(reread.snapshot.revision, 3);
  assert.ok(readFileSync(file, 'utf8').includes('d:/c'));
  store.dispose();
  reread.dispose();
});

test('corrupt JSON is backed up on load, keeps writes locked and never overwrites the original', async (t) => {
  const dir = tempStoreDir(t);
  const file = join(dir, 'focused-workspaces.json');
  writeFileSync(file, '{ broken json', 'utf8');
  const store = new Store({ file });
  assert.equal(store.snapshot.rules['d:/a'], undefined);
  assert.ok(store.loadBackupPath && existsSync(store.loadBackupPath), 'backup file created');
  assert.equal(store.recovery?.code, 'STORE_CORRUPT');
  assert.equal(store.recoveryRequired, true);
  assert.equal(readFileSync(file, 'utf8'), '{ broken json', 'corrupt original left untouched');
  assert.ok(store.events.some((e) => e.level === 'error'));
  await assert.rejects(store.update((s) => toggleTopObject(s, 'D:\\A', 'mcp:photoshop', false)), (error) => {
    assert.ok(error instanceof RecoveryRequiredError);
    assert.equal(error.code, 'RECOVERY_REQUIRED');
    return true;
  });
  assert.equal(readFileSync(file, 'utf8'), '{ broken json', 'blocked update leaves corrupt original byte-identical');
  store.dispose();
});

test('field-level corruption keeps reads available but requires recovery before any write', async (t) => {
  const dir = tempStoreDir(t);
  const file = join(dir, 'focused-workspaces.json');
  const valid = toggleTopObject(emptyStore(), 'D:\\Good', 'mcp:photoshop', false);
  valid.rules['d:/bad'] = 'not-a-rule';
  writeFileSync(file, JSON.stringify(valid), 'utf8');
  const before = readFileSync(file, 'utf8');
  const store = new Store({ file });
  assert.deepEqual(store.snapshot.rules['d:/good'].disabledIds, ['mcp:photoshop']);
  assert.equal(store.snapshot.rules['d:/bad'], undefined);
  assert.equal(store.recovery?.code, 'STORE_INVALID_DATA');
  assert.ok(store.events.some((e) => e.message.includes('配置校验失败')));
  await assert.rejects(store.update((s) => toggleTopObject(s, 'D:\\Other', 'mcp:other', false)), { code: 'RECOVERY_REQUIRED' });
  assert.equal(readFileSync(file, 'utf8'), before, 'partial validation never rewrites the original');
  store.dispose();
});

test('external file edits are picked up while self-writes are ignored', async (t) => {
  const dir = tempStoreDir(t);
  const file = join(dir, 'focused-workspaces.json');
  let externalCalls = 0;
  const store = new Store({ file, onExternalChange: () => { externalCalls += 1; } });
  store.startWatching();
  t.after(() => store.dispose());

  await store.update((s) => toggleTopObject(s, 'D:\\A', 'mcp:photoshop', false));
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(externalCalls, 0, 'self-write did not trigger external reload');

  const external = toggleTopObject(emptyStore(), 'D:\\External', 'skill:obsidian', false);
  writeFileSync(file, `${JSON.stringify(external, null, 2)}\n`, 'utf8');
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(externalCalls, 1, 'external edit reloaded once');
  assert.deepEqual(store.snapshot.rules['d:/external'].disabledIds, ['skill:obsidian']);
  assert.ok(store.snapshot.revision > external.revision);
  assert.equal(readdirSync(dir).filter((n) => n.endsWith('.tmp')).length, 0, 'no leftover temp files');
});
