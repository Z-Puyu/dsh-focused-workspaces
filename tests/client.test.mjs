import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { flatZh, flatEn } from '../src/client/locales.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('locale dictionaries have identical key sets and cover every t() key used', () => {
  assert.deepEqual(Object.keys(flatEn).sort(), Object.keys(flatZh).sort());
  assert.ok(!/[\u4e00-\u9fff]/.test(Object.values(flatEn).join('')), 'English locale values must not contain Chinese text');

  const files = readdirSync(resolve(root, 'src/client')).filter((f) => f.endsWith('.js'));
  const missing = [];
  for (const file of files) {
    const src = readFileSync(resolve(root, 'src/client', file), 'utf8');
    if (src.includes('React.') && !/import\s+React\s+from\s+['"]react['"]/.test(src)) {
      throw new Error(`${file} uses React.* without importing React`);
    }
  }
  for (const file of files) {
    const src = readFileSync(resolve(root, 'src/client', file), 'utf8');
    for (const m of src.matchAll(/\bt\(\s*['"]([A-Za-z0-9.]+)['"]/g)) {
      const key = m[1];
      if (!(key in flatZh) || !(key in flatEn)) missing.push(`${file}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('built client.js loads via __ModuleLoader__, registers public slots and menu without forbidden APIs', () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');

  assert.ok(!code.includes('dsh-client-ui-primitives'), 'must not import host ui-primitives');
  assert.ok(!code.includes('document.body.appendChild'), 'must not mount DOM manually');
  assert.ok(!code.includes('MutationObserver'), 'must not clone menus via MutationObserver');

  let registered = null;
  const windowObj = { __ModuleLoader__: { load(def) { registered = def; } } };
  const context = vm.createContext({
    window: windowObj,
    console,
    document: { baseURI: 'http://127.0.0.1:64506/', documentElement: { lang: 'zh' }, activeElement: null },
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, data: { revision: 1, rules: {}, presets: [], groups: [], plan: { objects: [], unassigned: { tools: [], sections: [], contexts: [] } } } }) }),
  });
  vm.runInContext(code, context);
  assert.ok(registered, 'module registered with __ModuleLoader__');
  assert.equal(registered.id, 'dsh-focused-workspaces');

  const fakeReact = new Proxy({}, { get: (_t, prop) => prop === 'createElement' ? (type, props, ...children) => ({ type, props: { ...props, children } }) : prop });
  const fakeReactDom = { createPortal: (node) => node };
  const plugin = registered.factory((id) => (id === 'react' ? fakeReact : id === 'react-dom' ? fakeReactDom : {}));
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale']);

  const slotsRegistered = [];
  const effects = [];
  const localeDicts = {};
  const menuContributions = [];
  const disposers = [];
  const makeCtx = () => ({
    locale: {
      register(ns, dicts) { Object.assign(localeDicts, { ns, dicts }); return () => {}; },
      bind(ns) { return (key) => localeDicts.dicts?.zh?.[key] ?? key; },
    },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { slotsRegistered.push({ opts, comp }); return () => {}; },
    },
    effect(fn) { disposers.push(fn); const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {}; },
    inject(_deps, cb) { cb(makeCtx()); },
    contextMenus: {
      register(contrib) { menuContributions.push(contrib); return () => {}; },
    },
    get() { return undefined; },
  });

  const ctx = makeCtx();
  plugin.apply(ctx);

  assert.equal(localeDicts.ns, 'dsh-focused-workspaces');
  const slotNames = slotsRegistered.map((s) => s.opts.name);
  assert.ok(slotNames.includes('contextMenu.icon'));
  assert.ok(slotNames.includes('shell.overlay'));
  assert.ok(slotNames.includes('sidebar.panellist'));
  assert.ok(slotNames.includes('main'));

  assert.equal(menuContributions.length, 1);
  const items = menuContributions[0].resolve({ workspaceId: 'ws-1', displayTitle: 'Test WS' });
  assert.equal(items.length, 1);
  assert.equal(typeof items[0].run, 'function');
  assert.ok(items[0].label.length > 0);

  // Exercise UI components to the first render boundary using the element-descriptor stub.
  const mainEntry = slotsRegistered.find((s) => s.opts.name === 'main');
  assert.equal(mainEntry.opts.key, 'focused-workspaces');
  assert.equal(typeof mainEntry.comp, 'function');
  const overlayEntry = slotsRegistered.find((s) => s.opts.name === 'shell.overlay');
  assert.equal(overlayEntry.opts.locale, 'dsh-focused-workspaces');
  // Component functions are invoked later by the renderer with hooks; calling
  // useSyncExternalStore via our stub is not React, so we only verify signatures here.
  assert.equal(mainEntry.comp.length >= 1, true);

  for (const fn of disposers.reverse()) { if (typeof fn === 'function') fn(); }
});
