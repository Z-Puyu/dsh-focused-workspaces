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

  function expand(node, depth = 0) {
    if (depth > 60 || node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((c) => expand(c, depth + 1)).filter((c) => c !== null && c !== undefined);
    if (!node.__element) return node;
    if (node.type === 'FRAGMENT') return expand(node.props.children, depth + 1);
    if (typeof node.type === 'function') return expand(renderFn(node.type, node.props), depth + 1);
    return { ...node, props: { ...node.props, children: expand(node.props.children, depth + 1) } };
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
  assert.equal(comfySwitch.props.disabled, true, 'globally-disabled comfy switch is greyed/disabled');

  // Modal detail is read-only: expand ponytail row detail by finding detail button and invoking its onClick via a fresh render.
  // Global assignment controls are not rendered when onAssignItem is absent.
  const texts = hookRt.textOf(renderedOverlay);
  assert.ok(texts.includes('插件') && texts.includes('场景分组'));
  assert.ok(!hookRt.collect(renderedOverlay, (n) => n.type === 'select' && n.props?.['aria-label'] === flatZh['transfer.label']).length, 'no global ownership transfer selects inside modal');

  // Render MainPanel across all three tabs.
  const main = registrations.get('main|focused-workspaces');
  for (const tabKey of ['presets', 'groups', 'diag']) {
    main.opts.inject().controller.state.set({ ...main.opts.inject().controller.state.getSnapshot(), mainTab: tabKey, data: serverData, status: 'ready' });
    const tree = hookRt.expand(hookRt.ReactShim.createElement(main.comp, { ...main.opts.inject(), t }));
    assert.ok(hookRt.collect(tree, (n) => n.type === 'button' || n.type === 'select').length > 0, `${tabKey} tab renders controls`);
  }
});
