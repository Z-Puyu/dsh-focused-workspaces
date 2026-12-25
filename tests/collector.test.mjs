import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCollector } from '../lib/collector.mjs';
import { emptyStore } from '../lib/policy.mjs';

const workspaceTmp = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp-tests');

function writePkg(root, name, sourceLines) {
  const dir = join(root, 'node_modules', ...name.split('/'));
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, main: './lib/index.js' }), 'utf8');
  writeFileSync(join(dir, 'lib', 'index.js'), sourceLines, 'utf8');
  return dir;
}

test('collector static fallback covers pass-1 empty bundles and groups all terminal tools; caches across force and single-flights', async (t) => {
  const root = mkdtempSync(join(workspaceTmp, 'collector-'));
  const prevProfile = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = root;
  t.after(() => {
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = prevProfile;
    rmSync(root, { recursive: true, force: true });
  });

  const terminalPkg = '@deepseek-ai/dsh-experimental-terminal-bundle';
  writePkg(root, terminalPkg, 'export {};\n');
  writePkg(root, '@deepseek-ai/dsh-tool-terminal', 'const a = { name: "terminal_open", parameters: {} }; const b = { name: "terminal_close", parameters: {} };\n');
  writePkg(root, '@deepseek-ai/dsh-terminal-panel', 'const c = { name: "user_terminal_read", execute: async () => {} };\n');
  writePkg(root, '@deepseek-ai/dsh-terminal', 'export {};\n');
  writePkg(root, '@deepseek-ai/dsh-web-app', 'export {};\n');
  writePkg(root, '@deepseek-ai/dsh-api-terminal-controller', 'export const controller = true;\n');
  writePkg(root, '@deepseek-ai/dsh-client-ui-sidebar-terminal', 'export const view = true;\n');

  const bundles = [
    {
      name: terminalPkg, availability: 'profile', enabled: true,
      rows: [
        { rowId: 'optional-terminal-registry', moduleName: '@deepseek-ai/dsh-terminal', entryId: 'include:optional-terminal-registry' },
        { rowId: 'optional-terminal-panel', moduleName: '@deepseek-ai/dsh-terminal-panel', entryId: 'include:optional-terminal-panel' },
        { rowId: 'optional-tool-terminal', moduleName: '@deepseek-ai/dsh-tool-terminal', entryId: 'include:optional-tool-terminal' },
      ],
    },
    {
      name: '@deepseek-ai/dsh-web-app', availability: 'installation', enabled: true,
      rows: [
        { rowId: 'terminal-controller', moduleName: '@deepseek-ai/dsh-api-terminal-controller', entryId: 'include:terminal-controller' },
        { rowId: 'ui-sidebar-terminal', moduleName: '@deepseek-ai/dsh-client-ui-sidebar-terminal', entryId: 'include:ui-sidebar-terminal' },
      ],
    },
  ];
  const plugins = bundles.flatMap((b) => b.rows.map((r) => ({ entryId: `include:${r.rowId}`, patchId: r.rowId, moduleName: r.moduleName, enabled: true })));
  const loaderEntries = plugins.map((p) => ({ id: p.entryId, options: { id: p.patchId, name: p.moduleName } }));

  let assembleCalls = 0;
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const ctx = {
    get(service) {
      if (service === 'pluginManager') return { listBundles: async () => bundles, listPlugins: async () => plugins };
      if (service === 'loader') return { entries: () => loaderEntries };
      if (service === 'systemPrompt') {
        return {
          assemble: async () => {
            assembleCalls += 1;
            if (assembleCalls === 1) await gate;
            return {
              tools: ['terminal_open', 'terminal_close', 'user_terminal_read'].map((name) => ({ name, description: '' })),
              sections: [],
              contexts: [],
            };
          },
        };
      }
      if (service === 'skills') return { list: async () => [] };
      return undefined;
    },
  };

  const collector = createCollector(ctx);
  collector.bindStoreGetter(() => emptyStore());
  const first = collector.getPlan(false);
  // A concurrent force request joins the in-flight scan instead of starting a parallel scan.
  const concurrent = collector.getPlan(true);
  releaseFirst();
  const [a, b] = await Promise.all([first, concurrent]);
  assert.equal(assembleCalls, 1, 'single-flight avoided duplicate full scans');

  const bundleId = `bundle:${terminalPkg}`;
  for (const result of [a, b]) {
    const term = result.plan.objects.find((o) => o.id === bundleId);
    assert.ok(term, 'terminal bundle survives in final plan');
    assert.deepEqual(term.tools, ['terminal_close', 'terminal_open', 'user_terminal_read']);
    assert.ok(!result.plan.objects.some((o) => o.id === 'builtin:terminal-controller'), 'competing alias row has no tools');
    assert.equal(result.plan.unassigned.tools.length, 0, 'no terminal tools left unassigned');
  }

  // Force refresh uses cached static literals and cached inventory freshness rules without losing attribution.
  const forced = await collector.getPlan(true);
  assert.equal(forced.plan.objects.find((o) => o.id === bundleId)?.tools.length, 3);
  assert.equal(assembleCalls, 2, 'force refreshed prompt surfaces once, static scan reused cache');
});

test('collector resolves junction package dirs and skill realpaths to same bundle', async (t) => {
  const root = mkdtempSync(join(workspaceTmp, 'collector-junction-'));
  const prevProfile = process.env.DSH_PROFILE_DIR;
  t.after(() => {
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = prevProfile;
    rmSync(root, { recursive: true, force: true });
  });

  // Real repo checkout outside node_modules, linked into profile node_modules via junction; package.json omits ./package.json export.
  const realPkg = join(root, 'src-checkout', 'dsh-scribe');
  mkdirSync(join(realPkg, 'skills', 'scribe-book'), { recursive: true });
  writeFileSync(join(realPkg, 'package.json'), JSON.stringify({ name: '@local/dsh-scribe', type: 'module', exports: { '.': './index.js' } }), 'utf8');
  writeFileSync(join(realPkg, 'index.js'), 'export {};', 'utf8');
  writeFileSync(join(realPkg, 'skills', 'scribe-book', 'SKILL.md'), '---\nname: scribe-book\n---\n', 'utf8');
  const linkDir = join(root, 'profile', 'node_modules', '@local', 'dsh-scribe');
  mkdirSync(dirname(linkDir), { recursive: true });
  try {
    symlinkSync(realPkg, linkDir, 'junction');
  } catch (error) {
    t.skip(`junction not permitted: ${error?.message ?? error}`);
    return;
  }
  process.env.DSH_PROFILE_DIR = join(root, 'profile');

  const bundles = [{
    name: '@local/dsh-scribe', title: 'Scribe', availability: 'profile', enabled: true,
    rows: [{ rowId: 'scribe', moduleName: '@local/dsh-scribe', entryId: 'include:scribe' }],
  }];
  const plugins = [{ entryId: 'include:scribe', patchId: 'scribe', moduleName: '@local/dsh-scribe', enabled: true }];
  const ctx = {
    get(service) {
      if (service === 'pluginManager') return { listBundles: async () => bundles, listPlugins: async () => plugins };
      if (service === 'loader') return { entries: () => [{ id: 'include:scribe', options: { id: 'scribe', name: '@local/dsh-scribe' } }] };
      if (service === 'skills') {
        return {
          list: async () => [{
            name: 'scribe-book', description: 'book skill', provider: 'scribe-files', path: join(realPkg, 'skills', 'scribe-book', 'SKILL.md'),
            invocation: { modelInvocable: true, userInvocable: true }, source: 'plugin',
          }],
        };
      }
      if (service === 'systemPrompt') return { assemble: async () => ({ tools: [], sections: [], contexts: [] }) };
      return undefined;
    },
    tools: { getAll: () => [] },
  };
  const collector = createCollector(ctx);
  const { plan } = await collector.getPlan(true);
  const bundle = plan.objects.find((o) => o.id === 'bundle:@local/dsh-scribe');
  assert.ok(bundle?.skills.includes('scribe-book'), 'skill under realpath checkout folds into junction-linked bundle');
  assert.equal(plan.objects.some((o) => o.id === 'skill:scribe-book'), false);
});
