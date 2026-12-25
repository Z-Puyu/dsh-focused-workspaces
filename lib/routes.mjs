/**
 * HTTP JSON API between the Host policy runtime and the browser UI.
 * Uses the host's default `auth: 'required'` (never anonymous) plus same-origin
 * JSON checks on POST bodies and bounded body size.
 */
import {
  normaliseDir,
  setRulePreset,
  setCustomRule,
  toggleTopObject,
  setGroupMembersEnabled,
  clearDirRule,
  copyDirAsPreset,
  createPreset,
  renamePreset,
  updatePresetDisabled,
  copyPreset,
  deletePreset,
  createGroup,
  renameGroup,
  deleteGroup,
  reorderGroups,
  moveMemberToGroup,
  setStandaloneItem,
  assignItem,
  setLink,
  setAgentToolSetting,
} from './policy.mjs';
import { RevisionConflictError } from './store.mjs';

export const ROUTE_BASE = '/focused-workspaces';
const MAX_BODY_BYTES = 1024 * 1024;

export function planForUi(plan, store) {
  const objects = (plan?.objects ?? []).map((o) => ({ ...o, counts: { ...o.counts } }));
  const byId = new Map(objects.map((o) => [o.id, o]));
  const referenced = new Set();

  for (const rule of Object.values(store.rules ?? {})) {
    if (rule.kind === 'custom') for (const id of rule.disabledIds) referenced.add(id);
  }
  for (const preset of store.presets ?? []) for (const id of preset.disabledIds) referenced.add(id);
  for (const group of store.groups ?? []) for (const id of group.memberIds) referenced.add(id);
  for (const target of Object.values(store.assignments ?? {})) if (target !== 'none') referenced.add(target);

  for (const id of referenced) {
    if (byId.has(id)) continue;
    const placeholder = placeholderObject(id);
    byId.set(id, placeholder);
    objects.push(placeholder);
  }

  return {
    objects,
    unassigned: plan?.unassigned ?? { tools: [], sections: [], contexts: [] },
    protectedSections: plan?.protectedSections ?? [],
    mcpAllServers: plan?.mcpAllServers ?? [],
  };
}

function placeholderObject(id) {
  const rest = id.slice(id.indexOf(':') + 1);
  let kind = 'plugin';
  let category = 'plugin';
  let subtitle = '当前未发现（可能已卸载或暂未加载）';
  if (id.startsWith('mcp:')) { kind = 'mcp'; category = 'mcp'; subtitle = 'MCP 服务器 · 当前未发现'; }
  else if (id.startsWith('skill:')) { kind = 'skill'; category = 'skill'; subtitle = '技能 · 当前未发现'; }
  else if (id.startsWith('item:')) { kind = 'item'; category = 'other'; subtitle = '独立上下文项'; }
  else if (id.startsWith('builtin:')) { kind = 'builtin'; category = 'builtin'; subtitle = '内置能力模块 · 当前未发现'; }

  return {
    id,
    kind,
    category,
    title: id.startsWith('item:') ? id.split(':').slice(2).join(':') : rest,
    subtitle,
    origin: 'missing',
    globalEnabled: true,
    globalNote: '',
    missing: true,
    tools: id.startsWith('item:tool:') ? [rest] : [],
    sections: id.startsWith('item:section:') ? [rest] : [],
    contexts: id.startsWith('item:context:') ? [rest] : [],
    skills: id.startsWith('skill:') ? [rest] : [],
    mcpServers: id.startsWith('mcp:') ? [rest] : [],
    aliases: [],
    counts: { tools: 0, sections: 0, contexts: 0, skills: 0, mcpServers: 0 },
    chars: 0,
  };
}

export function createHttpApi(ctx, { store, runtime, config, onAgentToolToggle }) {
  const get = (service) => { try { return ctx.get(service); } catch { return undefined; } };

  async function buildState({ refresh = false } = {}) {
    const inventory = await runtime.getPlan(refresh);
    const plan = inventory?.plan ?? runtime.getPlanCached() ?? { objects: [], unassigned: { tools: [], sections: [], contexts: [] } };
    const currentStore = store.snapshot;

    let workspaces = inventory?.workspaces ?? [];
    if (!workspaces.length) {
      try {
        workspaces = (get('workspaceRegistry')?.list?.() ?? []).map((w) => ({ id: w.id, title: String(w.title ?? ''), path: String(w.path) }));
      } catch { /* registry optional */ }
    }

    const dirs = new Map();
    for (const ws of workspaces) {
      if (!ws.path) continue;
      const key = normaliseDir(ws.path);
      dirs.set(key, { id: ws.id, title: ws.title || ws.path, path: ws.path, key, ownRule: currentStore.rules[key] ?? null });
    }
    for (const [key, rule] of Object.entries(currentStore.rules)) {
      if (!dirs.has(key)) dirs.set(key, { id: '', title: key, path: key, key, ownRule: rule });
    }

    return {
      revision: currentStore.revision,
      settings: currentStore.settings,
      rules: currentStore.rules,
      presets: currentStore.presets,
      groups: currentStore.groups,
      standaloneItems: currentStore.standaloneItems,
      assignments: currentStore.assignments,
      links: currentStore.links,
      dirs: [...dirs.values()].sort((a, b) => (a.title || a.path).localeCompare(b.title || b.path)),
      plan: planForUi(plan, currentStore),
      protectedSections: plan.protectedSections ?? [],
      diagnostics: runtime.getDiagnostics(),
      events: store.events.slice(-30).reverse(),
      loadBackupPath: store.loadBackupPath,
      storePath: store.file,
      agentToolConfigEnabled: config?.agentTool !== false,
    };
  }

  const structuralActions = new Set(['setStandalone', 'assignItem', 'setLink']);

  const mutators = {
    setRulePreset: (s, b) => setRulePreset(s, b.dir, String(b.presetId ?? '')),
    setCustomDisabled: (s, b) => setCustomRule(s, b.dir, b.disabledIds),
    toggleObject: (s, b) => toggleTopObject(s, b.dir, String(b.topId ?? ''), b.enabled !== false),
    groupBatch: (s, b) => setGroupMembersEnabled(s, b.dir, b.memberIds, b.enabled !== false),
    clearRule: (s, b) => clearDirRule(s, b.dir),
    copyDirPreset: (s, b) => {
      const { store: next, preset } = copyDirAsPreset(s, b.dir, b.baseName);
      return { store: next, result: { preset } };
    },
    createPreset: (s, b) => {
      const { store: next, preset } = createPreset(s, { name: b.name, disabledIds: b.disabledIds });
      return { store: next, result: { preset } };
    },
    renamePreset: (s, b) => renamePreset(s, b.presetId, b.name),
    updatePresetDisabled: (s, b) => updatePresetDisabled(s, b.presetId, b.disabledIds),
    copyPreset: (s, b) => {
      const { store: next, preset } = copyPreset(s, b.presetId, b.newName);
      return { store: next, result: { preset } };
    },
    deletePreset: (s, b) => {
      const { store: next, affectedDirs } = deletePreset(s, b.presetId);
      return { store: next, result: { affectedDirs } };
    },
    createGroup: (s, b) => {
      const { store: next, group } = createGroup(s, b.name);
      return { store: next, result: { group } };
    },
    renameGroup: (s, b) => renameGroup(s, b.groupId, b.name),
    deleteGroup: (s, b) => deleteGroup(s, b.groupId),
    reorderGroups: (s, b) => reorderGroups(s, b.orderedIds),
    moveMember: (s, b) => moveMemberToGroup(s, b.memberId, b.groupId ?? null, b.index),
    setStandalone: (s, b) => setStandaloneItem(s, b.itemId, b.standalone === true),
    assignItem: (s, b) => assignItem(s, b.itemId, b.target),
    setLink: (s, b) => setLink(s, b.key, b.value),
    setAgentTool: (s, b) => setAgentToolSetting(s, b.enabled !== false),
  };

  async function handleMutate(body) {
    const action = String(body?.action ?? '');
    const fn = mutators[action];
    if (!fn) {
      const err = new Error(`未知操作：${action}`);
      err.statusCode = 400;
      throw err;
    }
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined;
    const { store: nextStore, result } = await store.update(
      (current) => fn(current, body),
      { expectedRevision },
    );

    if (action === 'setAgentTool') {
      try { onAgentToolToggle?.(nextStore.settings.agentTool); } catch { /* effect below */ }
    }

    if (structuralActions.has(action)) {
      await runtime.refreshPlanAndReconcile({ force: false });
    } else {
      runtime.reconcileAllSync();
      runtime.invalidateSkills();
    }

    return { result: result ?? null, data: await buildState() };
  }

  function sendJson(res, status, value) {
    const text = JSON.stringify(value);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(text);
  }

  async function handleRequest(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const sub = url.pathname.slice(ROUTE_BASE.length).replace(/\/+$/, '') || '/state';

      if (req.method === 'GET' && (sub === '/state' || sub === '/')) {
        const refresh = url.searchParams.get('refresh') === '1';
        return sendJson(res, 200, { ok: true, data: await buildState({ refresh }) });
      }

      if (req.method === 'GET' && sub === '/export') {
        const filename = `focused-workspaces-${new Date().toISOString().slice(0, 10)}.json`;
        const text = `${JSON.stringify(store.snapshot, null, 2)}\n`;
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="${filename}"`,
          'cache-control': 'no-store',
        });
        res.end(text);
        return;
      }

      if (req.method === 'POST' && sub === '/mutate') {
        if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: 'forbidden', message: '跨站请求被拒绝' });
        const body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
        const outcome = await handleMutate(body);
        return sendJson(res, 200, { ok: true, data: outcome.data, result: outcome.result });
      }

      return sendJson(res, 405, { ok: false, error: 'method_not_allowed', message: '请求方法不支持' });
    } catch (error) {
      if (error instanceof RevisionConflictError || error?.code === 'REVISION_CONFLICT') {
        return sendJson(res, 409, { ok: false, code: 'REVISION_CONFLICT', error: error.message });
      }
      const status = error?.statusCode ?? (error instanceof SyntaxError ? 400 : 500);
      const message = String(error?.message ?? error);
      try { ctx.logger?.warn?.(`[focused-workspaces] 请求处理失败：${message}`); } catch { /* ignore */ }
      return sendJson(res, status, { ok: false, error: message });
    }
  }

  function registerRoutes() {
    const exactPaths = [
      `${ROUTE_BASE}/state`,
      `${ROUTE_BASE}/mutate`,
      `${ROUTE_BASE}/export`,
    ];
    const offs = exactPaths.map((path) => ctx.webServer.register({
      kind: 'exact',
      path,
      auth: 'required',
      handler: (req, res) => { void handleRequest(req, res); },
    }));
    return () => {
      for (const off of offs) {
        try { off?.(); } catch { /* ignore */ }
      }
    };
  }

  return { buildState, handleRequest, registerRoutes };
}

function sameOrigin(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!String(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (origin === 'null') return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
    return url.host === request.headers.host;
  } catch {
    return false;
  }
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
