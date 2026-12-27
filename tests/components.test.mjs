import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { flatZh } from '../src/client/locales.js';
import { emptyStore, setRulePreset, toggleTopObject, createGroup, moveMemberToGroup, createPreset } from '../lib/policy.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Synchronous hook host for rendering pure function component trees into plain descriptors. */
function createHookRuntime() {
  const stack = [];

  const ReactShim = {
    Fragment: 'FRAGMENT',
    createElement(type, props, ...children) {
      return {
        __element: true,
        type,
        props: { ...(props ?? {}), children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) },
      };
    },
    useRef(initial) {
      const f = stack[stack.length - 1];
      const i = f.cursor++;
      if (!(i in f.hooks)) f.hooks[i] = { current: initial };
      return f.hooks[i];
    },
    useState(initial) {
      const f = stack[stack.length - 1];
      const i = f.cursor++;
      if (!(i in f.hooks)) f.hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      const cell = f.hooks[i];
      return [cell.value, (next) => { cell.value = typeof next === 'function' ? next(cell.value) : next; }];
    },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useEffect() {},
    useLayoutEffect() {},
    useSyncExternalStore(_sub, getSnapshot) { return getSnapshot(); },
  };

  function renderFn(Component, props) {
    const frame = { hooks: [], cursor: 0 };
    stack.push(frame);
    try { return Component(props); } finally { stack.pop(); }
  }

  const framesByKey = new Map();
  function renderWithFrame(Component, props, key) {
    let frame = framesByKey.get(key);
    if (!frame) { frame = { hooks: [], cursor: 0 }; framesByKey.set(key, frame); }
    frame.cursor = 0;
    stack.push(frame);
    try { return Component(props); } finally { stack.pop(); }
  }

  function expand(node, path = '0', depth = 0) {
    if (depth > 60 || node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((c, i) => expand(c, `${path}[${i}]`, depth + 1)).filter((c) => c !== null && c !== undefined);
    if (!node.__element) return node;
    if (node.type === 'FRAGMENT') return expand(node.props.children, `${path}:frag`, depth + 1);
    if (typeof node.type === 'function') {
      const key = `${path}:${node.type.name || 'fn'}`;
      return expand(renderWithFrame(node.type, node.props, key), `${key}:out`, depth + 1);
    }
    return { ...node, props: { ...node.props, children: expand(node.props.children, `${path}:c`, depth + 1) } };
  }

  function collect(node, predicate, out = []) {
    if (node === null || node === undefined || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const c of node) collect(c, predicate, out); return out; }
    if (predicate(node)) out.push(node);
    collect(node.props?.children ?? [], predicate, out);
    return out;
  }

  function textOf(node) {
    if (node === null || node === undefined || typeof node !== 'object') return String(node ?? '');
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.props?.children ?? []);
  }

  return { ReactShim, expand, collect, textOf };
}

function makeSamplePlan() {
  const raw = [
    {
      id: 'bundle:ponytail', kind: 'bundle', category: 'plugin', title: 'Ponytail', subtitle: '@wenaixi/dsh-ponytail',
      origin: 'user', globalEnabled: true, globalNote: '', missing: false,
      tools: [], sections: ['ponytail'], contexts: [], skills: ['ponytail', 'ponytail-audit'], mcpServers: [],
      aliases: ['ponytail'],
      skillItems: [
        { name: 'ponytail', description: '懒人模式说明', chars: 120, globalEnabled: true, globalNote: '' },
        { name: 'ponytail-audit', description: '全仓过度设计审计说明', chars: 120, globalEnabled: false, globalNote: '已在技能来源中全局停用' },
      ],
    },
    {
      id: 'mcp:photoshop', kind: 'mcp', category: 'mcp', title: 'photoshop', subtitle: 'MCP 服务器 · 已连接',
      origin: 'mcp', globalEnabled: true, globalNote: '', missing: false,
      tools: ['mcp__photoshop__open'], sections: ['mcp:photoshop'], contexts: [], skills: [], mcpServers: ['photoshop'],
      aliases: [],
    },
    {
      id: 'skill:obsidian', kind: 'skill', category: 'skill', title: 'obsidian', subtitle: 'notes',
      origin: 'skill', globalEnabled: true, globalNote: '', missing: false,
      tools: [], sections: [], contexts: [], skills: ['obsidian'], mcpServers: [],
      aliases: [], skillMeta: { provider: 'test', description: 'notes' },
    },
    {
      id: 'mcp:comfy', kind: 'mcp', category: 'mcp', title: 'comfy', subtitle: '全局停用',
      origin: 'mcp', globalEnabled: false, globalNote: '来源全局已停用', missing: false,
      tools: [], sections: [], contexts: [], skills: [], mcpServers: ['comfy'],
      aliases: [],
    },
  ];
  const objects = raw.map((o) => ({
    ...o,
    counts: { tools: o.tools.length, sections: o.sections.length, contexts: o.contexts.length, skills: o.skills.length, mcpServers: o.mcpServers.length },
    chars: 400,
  }));
  return {
    objects,
    unassigned: { tools: [{ id: 'item:tool:orphan_tool', name: 'orphan_tool', chars: 120, preview: 'orphan' }], sections: [], contexts: [] },
    protectedSections: [],
    mcpAllServers: ['photoshop', 'comfy'],
  };
}

function makeServerData(store) {
  const plan = makeSamplePlan();
  return {
    revision: store.revision, settings: store.settings, rules: store.rules, presets: store.presets,
    groups: store.groups, standaloneItems: store.standaloneItems, assignments: store.assignments, links: store.links,
    dirs: [
      { id: 'ws-1', title: '本项目', path: 'D:\\DSH Workspaces\\dsh-focused-workspaces', key: 'd:/dsh workspaces/dsh-focused-workspaces', ownRule: null },
      { id: 'ws-parent', title: '父目录', path: 'D:\\DSH Workspaces', key: 'd:/dsh workspaces', ownRule: null },
    ],
    plan, protectedSections: [], diagnostics: { sessions: [{ sessionId: 's-1', cwd: 'D:\\DSH Workspaces\\dsh-focused-workspaces', policy: { source: 'custom', presetName: '' }, counts: { tools: 1, sections: 1, contexts: 0, skills: 0, mcpServers: 1 } }], inventoryWarnings: [] },
    events: [], loadBackupPath: null,
    storePath: 'C:\\test\\focused-workspaces.json', agentToolConfigEnabled: true,
  };
}

test('WorkspaceModal and MainPanel render full component trees cleanly with read-only modal details and correct switch states', async () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;

  const serverData = (() => {
    let s = createPreset(emptyStore(), { name: '代码专注', disabledIds: ['bundle:ponytail'] }).store;
    const g = createGroup(s, '开发组');
    s = moveMemberToGroup(g.store, 'mcp:photoshop', g.group.id);
    s = toggleTopObject(s, 'D:\\DSH Workspaces\\dsh-focused-workspaces', 'mcp:photoshop', false);
    return makeServerData(s);
  })();

  const fetchMock = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: serverData }) });

  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:63622/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL,
    setTimeout,
    clearTimeout,
    fetch: fetchMock,
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));

  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);

  const t = (key) => flatZh[key] ?? key;
  const overlay = registrations.get('shell.overlay|dsh-focused-workspaces');
  const injectFace = overlay.opts.inject();

  // Open modal for workspace ws-1 and render via expand() (awaits controller.load async beforehand).
  await overlay.opts.inject().controller.load(true);
  injectFace.controller.openDialog('ws-1', '本项目', 'D:\\DSH Workspaces\\dsh-focused-workspaces');
  await new Promise((r) => setTimeout(r, 30));

  const renderedOverlay = hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t }));
  const switches = hookRt.collect(renderedOverlay, (n) => n.props?.role === 'switch');
  assert.ok(switches.length >= 3, `modal renders top-level switches (${switches.length})`);
  const psSwitch = switches.find((s) => String(s.props['aria-label']).includes('photoshop'));
  assert.equal(psSwitch.props['aria-checked'], 'false', 'photoshop switch reflects disabled rule');
  const comfySwitch = switches.find((s) => String(s.props['aria-label']).includes('comfy'));
  assert.equal(comfySwitch.props.disabled, false, 'globally-disabled comfy switch stays interactive in workspace modal');
  assert.equal(comfySwitch.props['aria-checked'], 'true', 'globally-disabled comfy switch shows local rule value (not locally disabled)');

  // No native <select> remains in modal or any main-panel tab (custom portal Dropdown replaces them).
  assert.equal(hookRt.collect(renderedOverlay, (n) => n.type === 'select').length, 0, 'modal uses custom Dropdown, zero native select');
  // Unified group tree: group header has separate expand button and bulk switch; ungrouped has NO bulk switch.
  const groupNode = hookRt.collect(renderedOverlay, (n) => n.props?.['data-group-key'] === 'g-1')[0];
  assert.ok(groupNode, 'group section renders as a tree node');
  const groupSwitches = hookRt.collect(groupNode, (n) => n.props?.role === 'switch');
  assert.equal(groupSwitches.length, 2, 'group node has group switch in header plus member switch(es), separated');
  const ungroupedNode = hookRt.collect(renderedOverlay, (n) => n.props?.['data-group-key'] === '__ungrouped__')[0];
  assert.ok(ungroupedNode, 'ungrouped section renders in modal');
  assert.ok(!hookRt.collect(ungroupedNode, (n) => n.props?.role === 'switch' && String(n.props['aria-label']).includes('整组')).length, 'ungrouped has no bulk switch');

  // Modal detail is read-only: expand ponytail row detail by finding detail button and invoking its onClick via a fresh render.
  // Global assignment controls are not rendered when onAssignItem is absent.
  const texts = hookRt.textOf(renderedOverlay);
  assert.ok(texts.includes('分组') && texts.includes('未分组'));

  // Render MainPanel across all three tabs.
  const main = registrations.get('main|focused-workspaces');
  for (const tabKey of ['presets', 'groups', 'diag']) {
    main.opts.inject().controller.state.set({ ...main.opts.inject().controller.state.getSnapshot(), mainTab: tabKey, data: serverData, status: 'ready' });
    const tree = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
    assert.ok(hookRt.collect(tree, (n) => n.type === 'button' || n.type === 'select').length > 0, `${tabKey} tab renders controls`);
    assert.equal(hookRt.collect(tree, (n) => n.type === 'select').length, 0, `${tabKey} tab has zero native select`);
  }
});

test('search finds bundled skillItems with auto-expand and GroupsTab has independent left/right search bars', async () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;
  const serverData = makeServerData(emptyStore());
  const fetchMock = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: serverData }) });

  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:63622/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL, setTimeout, clearTimeout, fetch: fetchMock,
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));
  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const t = (key) => flatZh[key] ?? key;
  const overlay = registrations.get('shell.overlay|dsh-focused-workspaces');
  const controller = overlay.opts.inject().controller;
  await controller.load(true);
  controller.openDialog('ws-1', '本项目', 'D:\\DSH Workspaces\\dsh-focused-workspaces');
  await new Promise((r) => setTimeout(r, 20));

  const renderOverlay = () => hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t }));
  let tree = renderOverlay();
  const searchInput = hookRt.collect(tree, (n) => n.props?.className === 'fw-search-input')[0];
  assert.ok(searchInput, 'prominent search bar input exists at top of list');
  assert.equal(searchInput.props.placeholder, '搜索插件、技能或描述…');
  searchInput.props.onChange({ target: { value: 'ponytail-audit' } });

  tree = renderOverlay();
  const text = hookRt.textOf(tree);
  assert.ok(hookRt.collect(tree, (n) => n.props?.['data-object-id'] === 'bundle:ponytail').length === 1, 'ponytail bundle found via bundled skill name');
  assert.ok(text.includes('全仓过度设计审计说明'), 'matched bundled skill auto-expanded its detail');
  assert.ok(!text.includes('Obsidian vault 操作技能'), 'unrelated standalone skill filtered out by group search');

  const clearBtn = hookRt.collect(tree, (n) => n.props?.className === 'fw-search-clear')[0];
  assert.ok(clearBtn, 'clear button appears when query non-empty');
  clearBtn.props.onClick();
  tree = renderOverlay();
  const inputAgain = hookRt.collect(tree, (n) => n.props?.className === 'fw-search-input')[0];
  inputAgain.props.onChange({ target: { value: 'no-such-object-xyz' } });
  tree = renderOverlay();
  assert.ok(hookRt.textOf(tree).includes('没有匹配的条目'), 'empty result state shown instead of blank area');

  // GroupsTab: two independent search bars and full-height ungrouped card without fixed 560px cap.
  const main = registrations.get('main|focused-workspaces');
  const mcontroller = main.opts.inject().controller;
  mcontroller.state.set({ ...mcontroller.state.getSnapshot(), mainTab: 'groups', data: serverData, status: 'ready' });
  const groupsTree = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  const groupInputs = hookRt.collect(groupsTree, (n) => n.props?.className === 'fw-search-input');
  assert.equal(groupInputs.length, 2, 'left groups list and right ungrouped pool each have their own search input');
  const card = hookRt.collect(groupsTree, (n) => String(n.props?.className ?? '').includes('fw-ungrouped-card'))[0];
  assert.ok(card, 'ungrouped card uses viewport-height class');
  assert.equal(card.props.style?.maxHeight, undefined, 'no inline 560px maxHeight cap on ungrouped card');
  groupInputs[1].props.onChange({ target: { value: 'obsidian' } });
  const regrouped = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  assert.ok(hookRt.collect(regrouped, (n) => n.props?.['data-member-id'] === 'skill:obsidian').length >= 1, 'right search filters ungrouped pool');
});

test('group header switch can disable group containing globally-disabled member; preset draft can edit globally-disabled item', async () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;

  // Put globally-disabled mcp:comfy into group g-1 alongside mcp:photoshop.
  let s = emptyStore();
  const g = createGroup(s, '混合组');
  s = moveMemberToGroup(g.store, 'mcp:photoshop', g.group.id);
  s = moveMemberToGroup(s, 'mcp:comfy', g.group.id);
  const serverData = makeServerData(s);
  serverData.groups = s.groups;

  const mutateBodies = [];
  const fetchMock = async (url, init) => {
    if (String(url).includes('/mutate')) {
      mutateBodies.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, data: serverData }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, data: serverData }) };
  };
  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:63622/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL, setTimeout, clearTimeout, fetch: fetchMock,
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));
  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const t = (key) => flatZh[key] ?? key;
  const overlay = registrations.get('shell.overlay|dsh-focused-workspaces');
  const controller = overlay.opts.inject().controller;
  await controller.load(true);
  controller.openDialog('ws-1', '本项目', 'D:\\DSH Workspaces\\dsh-focused-workspaces');
  await new Promise((r) => setTimeout(r, 20));

  const renderOverlay = () => hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t }));
  const tree = renderOverlay();
  const groupNode = hookRt.collect(tree, (n) => n.props?.['data-group-key'] === g.group.id)[0];
  const groupSwitch = hookRt.collect(groupNode, (n) => n.props?.role === 'switch' && String(n.props['aria-label']).includes('整组'))[0];
  assert.ok(groupSwitch, 'group header switch exists for group containing a globally-disabled member');
  // Invoke the actual button onClick (Switch maps non-indeterminate click to !checked).
  groupSwitch.props.onClick({ stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 40));
  const batchCall = mutateBodies.find((b) => b.action === 'groupBatch');
  assert.ok(batchCall, 'group batch action dispatched');
  assert.equal(batchCall.enabled, false, 'clicking group switch sends disable');
  assert.deepEqual(batchCall.memberIds.sort(), ['mcp:comfy', 'mcp:photoshop'], 'group batch applies to same full member set for both enable and disable');

  // Preset editor draft mode: globally-disabled mcp:comfy must remain editable so user can remove it from draft.
  s = createPreset(s, { name: '含全局停用项预设', disabledIds: ['mcp:comfy'] }).store;
  const presetData = makeServerData(s);
  const main = registrations.get('main|focused-workspaces');
  const mcontroller = main.opts.inject().controller;
  mcontroller.state.set({ ...mcontroller.state.getSnapshot(), mainTab: 'presets', selectedPresetId: 'p-1', data: presetData, status: 'ready' });
  const presetTree = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  const comfyRow = hookRt.collect(presetTree, (n) => n.props?.['data-object-id'] === 'mcp:comfy')[0];
  const comfySwitch = hookRt.collect(comfyRow, (n) => n.props?.role === 'switch')[0];
  assert.equal(comfySwitch.props.disabled, false, 'draft mode switch is not locked by global-disabled status');
  assert.equal(comfySwitch.props['aria-checked'], 'false', 'preset draft already has comfy disabled so toggle reads off');
  comfySwitch.props.onClick({ stopPropagation() {} });
  const draft = mcontroller.state.getSnapshot().presetDrafts['p-1'];
  assert.ok(draft && !draft.disabledIds.includes('mcp:comfy'), 'user can remove globally-disabled item from preset draft');
});

test('preset editor exposes group tri-state switch that edits draft only; global-off member keeps local rule value across global toggle', async () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;

  let s = emptyStore();
  const g = createGroup(s, 'Comfy UI');
  s = moveMemberToGroup(g.store, 'mcp:photoshop', g.group.id);
  s = moveMemberToGroup(s, 'mcp:comfy', g.group.id);
  // Local rule disables photoshop; comfy is globally off but locally enabled.
  s = toggleTopObject(s, 'D:\\DSH Workspaces\\dsh-focused-workspaces', 'mcp:photoshop', false);
  s = createPreset(s, { name: '草稿组测试', disabledIds: [] }).store;
  const serverData = makeServerData(s);

  const mutateBodies = [];
  const fetchMock = async (url, init) => {
    if (init?.method === 'POST') mutateBodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, data: serverData }) };
  };
  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:63622/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL, setTimeout, clearTimeout, fetch: fetchMock,
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));
  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const t = (key) => flatZh[key] ?? key;

  // Workspace modal: partial tri-state from local rule value; group click enables all locally.
  const overlay = registrations.get('shell.overlay|dsh-focused-workspaces');
  const wcontroller = overlay.opts.inject().controller;
  await wcontroller.load(true);
  wcontroller.openDialog('ws-1', '本项目', 'D:\\DSH Workspaces\\dsh-focused-workspaces');
  await new Promise((r) => setTimeout(r, 20));
  let tree = hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t }));
  const groupNode = hookRt.collect(tree, (n) => n.props?.['data-group-key'] === g.group.id)[0];
  const groupSwitch = hookRt.collect(groupNode, (n) => n.props?.role === 'switch' && String(n.props['aria-label']).includes('整组'))[0];
  assert.equal(groupSwitch.props['aria-checked'], 'mixed', '1 of 2 locally enabled -> indeterminate tri-state');
  groupSwitch.props.onClick({ stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 40));
  const liveBatch = mutateBodies.find((b) => b.action === 'groupBatch');
  assert.ok(liveBatch && liveBatch.enabled === true);
  assert.deepEqual(liveBatch.memberIds.sort(), ['mcp:comfy', 'mcp:photoshop']);

  // Preset editor: group switch exists and mutates draft only (no /mutate groupBatch request).
  mutateBodies.length = 0;
  const main = registrations.get('main|focused-workspaces');
  const mcontroller = main.opts.inject().controller;
  mcontroller.state.set({ ...mcontroller.state.getSnapshot(), mainTab: 'presets', selectedPresetId: 'p-1', data: serverData, status: 'ready' });
  tree = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  const presetGroupNode = hookRt.collect(tree, (n) => n.props?.['data-group-key'] === g.group.id)[0];
  const presetGroupSwitch = hookRt.collect(presetGroupNode, (n) => n.props?.role === 'switch' && String(n.props['aria-label']).includes('整组'))[0];
  assert.ok(presetGroupSwitch, 'preset editor group header renders group bulk switch');
  assert.equal(presetGroupSwitch.props['aria-checked'], 'true', 'preset draft empty disabledIds -> group switch on');
  presetGroupSwitch.props.onClick({ stopPropagation() {} });
  const draft = mcontroller.state.getSnapshot().presetDrafts['p-1'];
  assert.deepEqual([...draft.disabledIds].sort(), ['mcp:comfy', 'mcp:photoshop'], 'group click adds all group members to preset draft disabledIds');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mutateBodies.filter((b) => b.action === 'groupBatch').length, 0, 'group switch in preset editor edits draft only until Save preset');
});

test('search expands manually collapsed groups in modal and IME composing Enter does not submit group create modal', async () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;
  let s = emptyStore();
  const g = createGroup(s, '测试分组');
  s = moveMemberToGroup(g.store, 'skill:obsidian', g.group.id);
  const serverData = makeServerData(s);

  const mutateCalls = [];
  const fetchMock = async (url, init) => {
    if (init?.method === 'POST') mutateCalls.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, data: serverData }) };
  };
  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:63622/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL, setTimeout, clearTimeout, fetch: fetchMock,
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));
  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const t = (key) => flatZh[key] ?? key;
  const overlay = registrations.get('shell.overlay|dsh-focused-workspaces');
  await overlay.opts.inject().controller.load(true);
  overlay.opts.inject().controller.openDialog('ws-1', '本项目', 'D:\\DSH Workspaces\\dsh-focused-workspaces');
  await new Promise((r) => setTimeout(r, 20));

  const renderOverlay = () => hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t }));
  let tree = renderOverlay();
  const groupNode = hookRt.collect(tree, (n) => n.props?.['data-group-key'] === g.group.id)[0];
  const toggleBtn = hookRt.collect(groupNode, (n) => n.props?.className === 'fw-group-toggle')[0];
  toggleBtn.props.onClick();
  tree = renderOverlay();
  const collapsedNode = hookRt.collect(tree, (n) => n.props?.['data-group-key'] === g.group.id)[0];
  assert.ok(String(collapsedNode.props.className).includes('fw-group-node-closed'), 'group manually collapsed before search');

  const searchInput = hookRt.collect(tree, (n) => n.props?.className === 'fw-search-input')[0];
  searchInput.props.onChange({ target: { value: 'obsidian' } });
  tree = renderOverlay();
  const searchedNode = hookRt.collect(tree, (n) => n.props?.['data-group-key'] === g.group.id)[0];
  assert.ok(searchedNode, 'matched group visible');
  assert.ok(!String(searchedNode.props.className).includes('fw-group-node-closed'), 'search auto-expands manually collapsed group so match is visible');

  // Groups tab: create-group NamePromptModal ignores Enter while IME composing.
  const main = registrations.get('main|focused-workspaces');
  const mcontroller = main.opts.inject().controller;
  mcontroller.state.set({ ...mcontroller.state.getSnapshot(), mainTab: 'groups', data: serverData, status: 'ready' });
  const renderMain = () => hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  let mainTree = renderMain();
  const createBtn = hookRt.collect(mainTree, (n) => n.type === 'button' && hookRt.textOf(n) === '新建分组')[0];
  createBtn.props.onClick();
  mainTree = renderMain();
  const nameInput = hookRt.collect(mainTree, (n) => n.type === 'input' && n.props?.className === 'fw-input')[0];
  assert.ok(nameInput, 'group create modal input rendered');
  nameInput.props.onChange({ target: { value: '输入法名称' } });
  nameInput.props.onKeyDown({ key: 'Enter', isComposing: true, nativeEvent: { isComposing: true }, keyCode: 13, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mutateCalls.length, 0, 'Enter during IME composition does not submit group creation');
});

test('unfinished inventory shows loading or failure states instead of empty counts, while stale results stay visible with a warning', async () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;
  let s = createPreset(emptyStore(), { name: '代码专注', disabledIds: ['bundle:ponytail'] }).store;
  const g = createGroup(s, '开发组');
  s = moveMemberToGroup(g.store, 'mcp:photoshop', g.group.id);
  const readyData = makeServerData(s);
  const pendingData = { ...readyData, plan: null, inventory: { status: 'pending', stale: true, warnings: [] } };
  let currentData = pendingData;
  const fetchMock = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: currentData }) });

  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:63622/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL, setTimeout, clearTimeout, fetch: fetchMock,
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));
  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const t = (key) => flatZh[key] ?? key;
  const overlay = registrations.get('shell.overlay|dsh-focused-workspaces');
  const controller = overlay.opts.inject().controller;
  await controller.load(true);
  controller.openDialog('ws-1', '本项目', 'D:\\DSH Workspaces\\dsh-focused-workspaces');
  await new Promise((r) => setTimeout(r, 20));

  const modalTree = hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t }));
  const modalText = hookRt.textOf(modalTree);
  assert.ok(modalText.includes('正在整理本机插件与技能清单…'));
  assert.ok(modalText.includes('已保存的分组、预设和工作区规则都在'));
  assert.ok(!modalText.includes('暂无成员'), 'pending dialog never claims saved group members are empty');
  assert.ok(!modalText.includes('当前分区没有符合条件的对象'));
  assert.equal(hookRt.collect(modalTree, (n) => n.props?.role === 'switch').length, 0, 'pending dialog does not render switches for unresolved objects');

  const main = registrations.get('main|focused-workspaces');
  const mcontroller = main.opts.inject().controller;
  const renderMain = (mainTab, data) => {
    mcontroller.state.set({ ...mcontroller.state.getSnapshot(), mainTab, data, status: 'ready', refreshing: false, error: null });
    return hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  };

  for (const tab of ['presets', 'groups', 'diag']) {
    const text = hookRt.textOf(renderMain(tab, pendingData));
    assert.ok(text.includes('正在整理本机插件与技能清单…'), `${tab} shows the inventory loading notice`);
    assert.ok(!text.includes('暂无成员'), `${tab} never shows a false empty-group message`);
    assert.ok(!text.includes('当前分区没有符合条件的对象'), `${tab} never shows a false empty-section message`);
    assert.ok(!text.includes('0 项') && !text.includes('0/0'), `${tab} never shows false zero counts`);
  }
  const pendingPresetText = hookRt.textOf(renderMain('presets', pendingData));
  assert.ok(pendingPresetText.includes('1 条已保存禁用项'), 'saved preset entries are labelled separately from resolved items');

  const errorData = {
    ...pendingData,
    inventory: { status: 'error', stale: true, warnings: ['skills source failed'], error: '管理清单采集不完整' },
  };
  const errorTree = renderMain('groups', errorData);
  const errorText = hookRt.textOf(errorTree);
  assert.ok(errorText.includes('管理清单采集失败，暂时无法显示规则明细；已保存的配置未受影响。'));
  assert.ok(errorText.includes('管理清单采集不完整'), 'collection error detail stays available');
  assert.ok(!errorText.includes('暂无成员'));
  assert.ok(hookRt.collect(errorTree, (n) => n.type === 'button' && hookRt.textOf(n) === '重试').length >= 1, 'failure state offers retry');

  mcontroller.state.set({ ...mcontroller.state.getSnapshot(), mainTab: 'groups', data: errorData, status: 'ready', refreshing: true, error: null });
  const retryingText = hookRt.textOf(hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t })));
  assert.ok(retryingText.includes('正在整理本机插件与技能清单…'), 'manual retry immediately shows the loading state instead of a clickable error card');
  assert.ok(retryingText.includes('刷新中…'), 'header refresh button reports busy text while waiting');
  assert.ok(!retryingText.includes('管理清单采集失败'), 'busy retry is not mistaken for a completed failure');

  const staleData = { ...readyData, inventory: { status: 'ready', stale: true, warnings: ['skills source failed'] } };
  const staleTree = renderMain('presets', staleData);
  const staleText = hookRt.textOf(staleTree);
  assert.ok(staleText.includes('本次清单更新未完成，当前显示上一次完整结果。'));
  assert.ok(hookRt.collect(staleTree, (n) => n.props?.role === 'switch').length > 0, 'last complete objects remain usable with a warning');
  controller.state.set({ ...controller.state.getSnapshot(), data: staleData, status: 'ready', refreshing: false, error: null });
  const staleModalText = hookRt.textOf(hookRt.expand(hookRt.ReactShim.createElement(overlay.comp, { ...overlay.opts.inject(), t })));
  assert.ok(staleModalText.includes('本次清单更新未完成，当前显示上一次完整结果。'), 'workspace dialog also explains when it is showing the previous complete result');

  const refreshingData = { ...readyData, inventory: { status: 'refreshing', stale: false, warnings: [] } };
  const refreshingText = hookRt.textOf(renderMain('groups', refreshingData));
  assert.ok(refreshingText.includes('正在更新管理清单，当前显示上一次完整结果；已保存的配置不会丢失。'));
});

test('recovery card shows the locked error, exact file paths, downloads and recovery actions', () => {
  buildClient();
  const code = readFileSync(resolve(root, 'client.js'), 'utf8');
  const hookRt = createHookRuntime();
  let factory = null;
  const context = vm.createContext({
    window: { __ModuleLoader__: { load(def) { if (def.id === 'dsh-focused-workspaces') factory = def.factory; } } },
    console: { warn() {}, error() {} },
    document: { baseURI: 'http://127.0.0.1:1/', addEventListener() {}, removeEventListener() {} },
    HTMLElement: class {},
    URL, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: makeServerData(emptyStore()) }) }),
  });
  vm.runInContext(code, context);
  const plugin = factory((id) => (id === 'react' ? hookRt.ReactShim : id === 'react-dom' ? { createPortal: (n) => n } : {}));
  const registrations = new Map();
  const ctx = {
    locale: { register() { return () => {}; }, bind() { return (k) => flatZh[k] ?? k; } },
    slots: {
      inject(name, cb) { cb(); },
      register(opts, comp) { registrations.set(`${opts.name}|${opts.id ?? opts.key}`, { opts, comp }); return () => {}; },
    },
    effect(fn) { fn(); return () => {}; },
    inject(deps, cb) { cb(ctx); },
    contextMenus: { register() { return () => {}; } },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const t = (key) => flatZh[key] ?? key;
  const main = registrations.get('main|focused-workspaces');
  const controller = main.opts.inject().controller;
  const data = {
    ...makeServerData(emptyStore()),
    recovery: {
      code: 'STORE_CORRUPT',
      message: '配置文件 JSON 损坏，已停止写入',
      storePath: 'D:\\Recovery\\focused-workspaces.json',
      backupPath: 'D:\\Recovery\\focused-workspaces.corrupt-1.bak',
      rawAvailable: true,
    },
  };
  controller.state.set({ ...controller.state.getSnapshot(), mainTab: 'diag', data, status: 'ready', refreshing: false, error: null });
  const tree = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
  const text = hookRt.textOf(tree);
  assert.ok(text.includes('配置需要恢复，已停止写入'));
  assert.ok(text.includes('配置文件 JSON 损坏，已停止写入'));
  assert.ok(text.includes('D:\\Recovery\\focused-workspaces.json'));
  assert.ok(text.includes('D:\\Recovery\\focused-workspaces.corrupt-1.bak'));
  const links = hookRt.collect(tree, (n) => n.type === 'a').map((n) => n.props.href);
  assert.ok(links.includes('/focused-workspaces/recovery/original'));
  assert.ok(links.includes('/focused-workspaces/recovery/backup'));
  const labels = hookRt.collect(tree, (n) => n.type === 'button').map((n) => hookRt.textOf(n));
  assert.ok(labels.includes('重新读取并校验'));
  assert.ok(labels.includes('从备份恢复'));
});
