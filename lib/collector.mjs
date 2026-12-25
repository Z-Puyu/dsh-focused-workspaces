/**
 * Host-side collector of runtime inventory for dsh-focused-workspaces.
 *
 * Gathers bundles, loader/plugin rows, MCP servers, preset-scope tool schemas,
 * prompt sections/contexts and skills across registered workspaces, then feeds
 * pure `buildPlan`. Package scanning and scope leases are bounded and isolated so
 * one failing provider never blanks the whole inventory.
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { buildPlan, mcpServerOfTool, stripInclude, textOfMeta } from './plan.mjs';
import { normaliseDir } from './policy.mjs';

const MCP_CLIENT_PKG = '@deepseek-ai/dsh-mcp-client';
const NAME_DEF = /name\s*:\s*['"]([a-z][a-z0-9_.-]{1,48})['"]/g;
const SCAN_MAX_FILE_BYTES = 2 * 1024 * 1024;
const INVENTORY_TTL_MS = 30_000;

function localRowIdFromRow(row) {
  return row.rowId || stripInclude(row.entryId || '').split(':').pop() || '';
}

export function createCollector(ctx) {
  const requireFromHere = createRequire(import.meta.url);
  let cache = null;
  let cacheAt = 0;
  let inFlight = null;
  const staticScanCache = new Map(); // pkgKey -> Set<string> literals
  const mcpToolMemory = new Map(); // serverName -> Set<toolName>
  const rowPackageCache = new Map(); // moduleName -> dir

  const get = (service) => {
    try { return ctx.get(service); } catch { return undefined; }
  };

  function anchorPaths() {
    const paths = [];
    if (process.env.DSH_PROFILE_DIR) paths.push(process.env.DSH_PROFILE_DIR);
    if (process.env.DSH_INSTALL_DIR) paths.push(process.env.DSH_INSTALL_DIR);
    const home = homedir();
    paths.push(join(home, '.dsh', 'profiles', 'desktop'), join(home, '.dsh'), process.cwd());
    return [...new Set(paths.filter(Boolean))];
  }

  function resolvePackageDir(packageName) {
    if (!packageName) return '';
    const anchors = anchorPaths();
    for (const anchor of anchors) {
      try {
        const req = createRequire(join(anchor, 'package.json'));
        return dirname(req.resolve(`${packageName}/package.json`));
      } catch { /* try next anchor */ }
    }
    try {
      return dirname(requireFromHere.resolve(`${packageName}/package.json`));
    } catch {
      // Direct fallback into profile node_modules for link: packages whose package.json exports omit it.
      for (const anchor of anchors) {
        const candidate = join(anchor, 'node_modules', ...packageName.split('/'));
        try {
          if (statSync(join(candidate, 'package.json')).isFile()) return candidate;
        } catch { /* next */ }
      }
      return '';
    }
  }

  function resolveRowPackageDir(moduleName) {
    if (!moduleName || moduleName === 'cordis:include') return '';
    if (rowPackageCache.has(moduleName)) return rowPackageCache.get(moduleName);
    const dir = resolvePackageDir(moduleName);
    rowPackageCache.set(moduleName, dir);
    return dir;
  }

  async function collectVisibleSurfaces(warn) {
    const toolMap = new Map();
    const sectionMap = new Map();
    const contextMap = new Map();

    const absorb = async (scope) => {
      const prompt = get('systemPrompt') ?? ctx.systemPrompt;
      const assembly = await prompt.assemble(scope === undefined ? {} : { scope });
      for (const schema of assembly.tools ?? []) {
        if (!schema?.name || toolMap.has(schema.name)) continue;
        let chars = 0;
        try { chars = JSON.stringify(schema).length; } catch { /* ignore */ }
        toolMap.set(schema.name, { name: schema.name, chars, description: String(schema.description ?? '').slice(0, 240), guidanceSection: '' });
      }
      // Tools with definitions carry guidance; attach to existing or unprojected entries.
      try {
        const toolsService = get('tools') ?? ctx.tools;
        const defs = scope === undefined ? toolsService.getAll() : toolsService.getAll(scope);
        for (const def of defs ?? []) {
          if (!def?.name) continue;
          const section = def.guidance?.section;
          if (section) {
            if (toolMap.has(def.name)) toolMap.get(def.name).guidanceSection = section;
            else toolMap.set(def.name, { name: def.name, chars: 0, description: String(def.description ?? '').slice(0, 240), guidanceSection: section });
          } else if (!toolMap.has(def.name)) {
            let chars = 0;
            try { chars = JSON.stringify({ name: def.name, description: def.description, parameters: def.parameters }).length; } catch { /* ignore */ }
            toolMap.set(def.name, { name: def.name, chars, description: String(def.description ?? '').slice(0, 240), guidanceSection: '' });
          }
        }
      } catch (error) {
        warn(`读取作用域工具定义失败：${error?.message ?? error}`);
      }

      for (const section of assembly.sections ?? []) {
        if (!section?.name || sectionMap.has(section.name)) continue;
        const text = String(section.text ?? '');
        sectionMap.set(section.name, {
          name: section.name,
          chars: text.length,
          preview: text.slice(0, 260),
          complete: section.complete === true,
        });
      }
      for (const context of assembly.contexts ?? []) {
        if (!context?.name || contextMap.has(context.name)) continue;
        const text = String(context.text ?? '');
        contextMap.set(context.name, { name: context.name, chars: text.length, preview: text.slice(0, 260) });
      }
    };

    // Global view first, then each preset scope (leases disposed in finally).
    try {
      await absorb(undefined);
    } catch (error) {
      warn(`读取全局提示词可见面失败：${error?.message ?? error}`);
    }

    const presetsService = get('agentPresets');
    if (presetsService) {
      try {
        const presets = await presetsService.list();
        for (const preset of presets ?? []) {
          let lease = null;
          try {
            lease = await presetsService.acquireScope(preset.id);
            await absorb(lease.key);
          } catch (error) {
            warn(`读取预设“${preset?.id}”可见面失败：${error?.message ?? error}`);
          } finally {
            if (lease) {
              try { await lease[Symbol.asyncDispose]?.(); } catch { /* disposal best-effort */ }
            }
          }
        }
      } catch (error) {
        warn(`枚举 Agent 预设失败：${error?.message ?? error}`);
      }
    }

    return { tools: [...toolMap.values()], sections: [...sectionMap.values()], contexts: [...contextMap.values()] };
  }

  async function collectSkills(workspacePaths, warn) {
    const skillsService = get('skills') ?? ctx.skills;
    const byName = new Map();
    const absorb = (list) => {
      for (const skill of list ?? []) {
        if (!skill?.name || byName.has(skill.name)) continue;
        byName.set(skill.name, {
          name: skill.name,
          description: String(skill.description ?? ''),
          provider: String(skill.provider ?? ''),
          path: skill.path,
          resourceBasePath: skill.resourceBase?.kind === 'directory' ? skill.resourceBase.path : undefined,
          modelInvocable: skill.invocation?.modelInvocable !== false,
          userInvocable: skill.invocation?.userInvocable !== false,
          source: skill.source,
        });
      }
    };

    if (!skillsService?.list) return [];
    try {
      absorb(await skillsService.list({}));
    } catch (error) {
      warn(`读取全局技能列表失败：${error?.message ?? error}`);
    }

    // Project skills are workspace-dependent; read each known workspace (isolated failures).
    const cwds = [...new Set(workspacePaths.filter(Boolean).map((p) => String(p)))].slice(0, 60);
    for (const cwd of cwds) {
      try {
        absorb(await skillsService.list({ cwd }));
      } catch (error) {
        warn(`读取目录“${cwd}”技能失败：${error?.message ?? error}`);
      }
    }
    // Preset-scoped skill providers: sample one live agent per workspace/preset.
    try {
      const agents = (get('agents') ?? ctx.agents)?.list?.() ?? [];
      const seenPresets = new Set();
      for (const agent of agents.slice(0, 20)) {
        try {
          const key = agent.session?.header?.agentPreset ?? '';
          if (seenPresets.has(`${key}|${normaliseDir(agent.session?.header?.cwd)}`)) continue;
          seenPresets.add(`${key}|${normaliseDir(agent.session?.header?.cwd)}`);
          const cwd = get('workingDirectory')?.get?.(agent.session) ?? agent.session?.header?.cwd;
          absorb(await skillsService.list({ cwd, scope: agent }));
        } catch { /* one agent's skill lookup must not block others */ }
      }
    } catch { /* optional */ }

    return [...byName.values()];
  }

  function collectStaticToolHits(candidates, force, deadlineMs) {
    const hits = {};
    const claims = new Map(); // literal -> Set<candidateTopId>
    const startedAt = Date.now();

    for (const { id, dirs } of candidates) {
      if (Date.now() - startedAt > deadlineMs) break;
      const literals = new Set();
      for (const dir of dirs) {
        if (!dir) continue;
        const cacheKey = dir;
        if (!force && staticScanCache.has(cacheKey)) {
          for (const lit of staticScanCache.get(cacheKey)) literals.add(lit);
          continue;
        }
        const found = new Set();
        const files = listCandidateSources(dir);
        let budget = 3 * 1024 * 1024;
        for (const file of files) {
          if (Date.now() - startedAt > deadlineMs || budget <= 0) break;
          try {
            const st = statSync(file);
            if (!st.isFile() || st.size > SCAN_MAX_FILE_BYTES || st.size > budget) continue;
            const source = readFileSync(file, 'utf8');
            budget -= source.length;
            for (const match of source.matchAll(NAME_DEF)) found.add(match[1]);
          } catch { /* unreadable file skipped */ }
        }
        staticScanCache.set(cacheKey, found);
        for (const lit of found) literals.add(lit);
      }
      for (const lit of literals) {
        let set = claims.get(lit);
        if (!set) { set = new Set(); claims.set(lit, set); }
        set.add(id);
      }
    }

    for (const [lit, ids] of claims) if (ids.size === 1) hits[lit] = [...ids][0];
    return hits;
  }

  function listCandidateSources(dir) {
    const out = [];
    const push = (f) => { if (f && !out.includes(f)) out.push(f); };
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const main = pkg.main || (typeof pkg.exports === 'string' ? pkg.exports : pkg.exports?.['.']) || 'index.js';
      const mainPath = typeof main === 'string' ? main : (main?.default ?? main?.import);
      if (typeof mainPath === 'string') push(join(dir, mainPath));
    } catch { /* fallback below */ }
    push(join(dir, 'index.js'));
    push(join(dir, 'lib', 'index.js'));
    push(join(dir, 'lib', 'index.mjs'));

    const walk = (folder, depth) => {
      if (depth > 2 || out.length >= 30) return;
      let entries;
      try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (out.length >= 30) return;
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const full = join(folder, entry.name);
        if (entry.isDirectory() && (entry.name === 'lib' || entry.name === 'dist' || entry.name === 'src' || depth > 0)) {
          walk(full, depth + 1);
        } else if (/\.(m?js|cjs)$/.test(entry.name) && entry.isFile()) {
          push(full);
        }
      }
    };
    for (const sub of ['lib', 'dist', 'src']) walk(join(dir, sub), 0);
    return out.slice(0, 30);
  }

  async function buildFresh({ force = false, warn }) {
    const pluginManager = get('pluginManager');
    let bundles = [];
    let pluginList = [];
    try {
      if (pluginManager) {
        bundles = (await pluginManager.listBundles()) ?? [];
        pluginList = (await pluginManager.listPlugins()) ?? [];
      }
    } catch (error) {
      warn(`读取插件清单失败：${error?.message ?? error}`);
    }

    const loaderRows = new Map();
    try {
      const loader = get('loader');
      for (const entry of loader?.entries?.() ?? []) {
        if (!entry?.options?.name || entry.options.group) continue;
        const localId = entry.options.id;
        const fullId = entry.id;
        loaderRows.set(fullId, entry);
        // Also index by local id when unique.
        if (localId && !loaderRows.has(`local:${localId}`)) loaderRows.set(`local:${localId}`, entry);
      }
    } catch (error) {
      warn(`读取 Loader 条目失败：${error?.message ?? error}`);
    }

    const bundleByEntry = new Map();
    for (const bundle of bundles) {
      for (const r of bundle.rows ?? []) {
        for (const key of [r.rowId, stripInclude(r.entryId)].filter(Boolean)) {
          if (!bundleByEntry.has(key)) bundleByEntry.set(key, bundle.name);
        }
      }
    }

    const rowMap = new Map();
    const absorbRow = ({ rowId, entryId, moduleName, enabled, meta, title, serverName, disabled }) => {
      if (!rowId || rowMap.has(rowId)) return;
      rowMap.set(rowId, {
        rowId,
        entryId,
        moduleName: moduleName ?? '',
        globalEnabled: enabled !== false,
        disabled: Boolean(disabled),
        title: title || textOfMeta(meta),
        serverName,
        bundleName: bundleByEntry.get(rowId) ?? null,
      });
    };

    for (const entry of pluginList) {
      const entryId = String(entry.entryId ?? '');
      if (entry.moduleName === 'cordis:include' || entry.entryId === 'include') continue;
      const patchId = entry.patchId || stripInclude(entry.entryId);
      const loaderEntry = loaderRows.get(entryId) || loaderRows.get(`local:${patchId}`);
      const serverName = loaderEntry?.options?.config?.serverName;
      absorbRow({
        rowId: patchId || entry.patchId,
        entryId,
        moduleName: entry.moduleName,
        enabled: entry.enabled,
        meta: entry.meta,
        serverName: typeof serverName === 'string' ? serverName : undefined,
        disabled: loaderEntry?.options?.disabled ?? loaderEntry?.disabled ?? false,
      });
    }

    // Ensure dsh-mcp-client rows that are disabled/inactive still register their serverName.
    for (const [fullId, entry] of loaderRows) {
      if (String(fullId).startsWith('local:')) continue;
      if (entry.options?.name !== MCP_CLIENT_PKG) continue;
      const localId = entry.options.id;
      const serverName = entry.options.config?.serverName;
      absorbRow({
        rowId: localId,
        entryId: fullId,
        moduleName: MCP_CLIENT_PKG,
        enabled: !entry.disabled && !entry.options.disabled,
        disabled: Boolean(entry.disabled || entry.options.disabled),
        serverName: typeof serverName === 'string' ? serverName : undefined,
      });
    }

    // Attach bundle name info for core-row detection.
    const rows = [...rowMap.values()].map((row) => ({
      ...row,
      coreBundle: row.bundleName,
      bundleKnown: Boolean(row.bundleName),
    }));

    // mcpManager list for live status of all servers.
    const mcpList = [];
    try {
      const mcpManager = get('mcpManager');
      for (const m of mcpManager?.list?.() ?? []) {
        mcpList.push({ name: m.name, statusState: m.status?.state ?? 'unknown', configured: m.configured !== false });
      }
    } catch (error) {
      warn(`读取 MCP 服务器状态失败：${error?.message ?? error}`);
    }

    const workspaceRegistry = get('workspaceRegistry');
    const workspaces = [];
    try {
      for (const ws of workspaceRegistry?.list?.() ?? []) {
        if (ws?.path) workspaces.push({ id: ws.id, title: String(ws.title ?? ''), path: String(ws.path) });
      }
    } catch { /* registry optional */ }

    const surfaces = await collectVisibleSurfaces(warn);
    const skills = await collectSkills(workspaces.map((w) => w.path), warn);

    // Seed MCP tool memory and include remembered tool names so pre-connection `deny` stays warm.
    for (const tool of surfaces.tools) {
      const server = mcpServerOfTool(tool.name);
      if (!server) continue;
      if (!mcpToolMemory.has(server)) mcpToolMemory.set(server, new Set());
      mcpToolMemory.get(server).add(tool.name);
    }
    for (const server of mcpList) {
      const remembered = mcpToolMemory.get(server.name);
      if (remembered) {
        for (const name of remembered) {
          if (!surfaces.tools.some((t) => t.name === name)) surfaces.tools.push({ name, chars: 0, description: '', guidanceSection: '' });
        }
      }
    }

    // Build candidate dirs for static scan after first pass without static hits.
    const draftInput = {
      bundles: bundles.map((b) => ({
        name: b.name,
        meta: b.meta,
        title: b.metaTitle || textOfMeta(b.meta),
        availability: b.availability,
        optional: b.optional,
        official: b.official,
        enabled: b.enabled,
        rows: (b.rows ?? []).map((r) => ({ rowId: r.rowId, moduleName: r.moduleName, entryId: r.entryId || `include:${r.rowId}` })),
      })),
      rows,
      mcpServers: mcpList,
      tools: surfaces.tools,
      sections: surfaces.sections,
      contexts: surfaces.contexts,
      skills,
      store: getStore(),
    };

    const packages = [];
    for (const b of bundles) {
      const dir = resolvePackageDir(b.name);
      if (dir) packages.push({ name: b.name, dir });
    }
    const rowPackages = {};
    for (const row of rows) {
      const dir = resolveRowPackageDir(row.moduleName);
      if (dir) rowPackages[row.rowId] = dir;
    }

    // Pass 1 without static scan to know which rows fold into bundles vs standalone modules.
    const plan1 = buildPlan({ ...draftInput, packages, rowPackages, staticToolHits: {} });
    const candidates = plan1.objects
      .filter((o) => /^(bundle|builtin|row):/.test(o.id))
      .map((o) => {
        const dirs = [];
        for (const legacy of o.aliases) {
          const pkgDir = packages.find((p) => p.name === legacy)?.dir;
          if (pkgDir && !dirs.includes(pkgDir)) dirs.push(pkgDir);
        }
        if (rowDirsForObject(o, rows, rowPackages)) {
          for (const d of rowDirsForObject(o, rows, rowPackages)) if (!dirs.includes(d)) dirs.push(d);
        }
        return { id: o.id, dirs };
      });

    const staticToolHits = collectStaticToolHits(candidates, force, 600);
    const store = getStore();
    const plan = buildPlan({
      ...draftInput,
      store,
      packages,
      rowPackages,
      staticToolHits,
    });

    // Carry previously known MCP tool names on top-level MCP/bundle objects too (so disconnected tools stay denied).
    const byId = new Map(plan.objects.map((o) => [o.id, o]));
    for (const [server, names] of mcpToolMemory) {
      const standaloneObj = byId.get(`mcp:${server}`);
      const owner = standaloneObj ?? plan.objects.find((o) => o.mcpServers?.includes(server));
      if (owner) {
        const merged = new Set([...owner.tools, ...names]);
        owner.tools = [...merged].sort();
        owner.counts.tools = owner.tools.length;
      }
    }

    return { plan, workspaces };
  }

  // Injected by createRuntime so store is always current.
  let getStore = () => ({ assignments: {}, links: {}, standaloneItems: [] });
  function bindStoreGetter(fn) { getStore = fn; }

  async function getPlan(force = false) {
    if (!force && cache && Date.now() - cacheAt < INVENTORY_TTL_MS) return cache;
    if (inFlight && (!force || inFlight.forced)) return inFlight.promise;
    const logs = [];
    const entry = { forced: force, promise: null };
    entry.promise = buildFresh({ force, warn: (msg) => logs.push(msg) })
      .then((result) => {
        cache = result;
        cacheAt = Date.now();
        return { ...result, warnings: logs };
      })
      .finally(() => {
        if (inFlight === entry) inFlight = null;
      });
    inFlight = entry;
    return entry.promise;
  }

  function invalidate() {
    cacheAt = 0;
  }

  return { getPlan, invalidate, bindStoreGetter, getMcpToolMemory: () => mcpToolMemory };
}

function rowDirsForObject(obj, rows, rowPackages) {
  const dirs = [];
  for (const row of rows) {
    if (obj.aliases.includes(row.rowId) && rowPackages[row.rowId]) dirs.push(rowPackages[row.rowId]);
  }
  return dirs;
}
