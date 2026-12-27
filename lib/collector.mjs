/**
 * Host-side collector of runtime inventory for dsh-focused-workspaces.
 *
 * Gathers bundles, loader/plugin rows, MCP servers, preset-scope tool schemas,
 * prompt sections/contexts and skills across registered workspaces, then feeds
 * pure `buildPlan`. Package scanning and scope leases are bounded and isolated so
 * one failing provider never blanks the whole inventory.
 */
import { createRequire } from 'node:module';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, readdirSync, statSync, realpathSync, promises as fsp } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { buildPlan, mcpServerOfTool, stripInclude, textOfMeta, CORE_BUNDLES } from './plan.mjs';
import { normaliseDir } from './policy.mjs';
import { RAW_SKILLS } from './runtime.mjs';
import { readWorkspaceDirectories } from './workspaces.mjs';

const MCP_CLIENT_PKG = '@deepseek-ai/dsh-mcp-client';
const NAME_DEF = /name\s*:\s*['"]([a-z][a-z0-9_.-]{1,120})['"]/g;
const TOOL_DEF_HINT = /(?:parameters|inputSchema|execute)\b/;
const SCAN_MAX_FILE_BYTES = 2 * 1024 * 1024;
const INVENTORY_TTL_MS = 120_000;
const SELF_PKG = 'dsh-focused-workspaces';
const SELF_ROW = 'focused-workspaces';
const SCOPE_ASSEMBLE_TIMEOUT_MS = 20_000;
const PRESET_ACQUIRE_TIMEOUT_MS = 20_000;
const SKILL_QUERY_TIMEOUT_MS = 30_000;

const inventoryReadScope = new AsyncLocalStorage();

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/** Acquire a preset lease with a timeout; a lease arriving after timeout is disposed immediately. */
async function acquireLeaseBounded(presetsService, presetId) {
  let timedOut = false;
  const rawPromise = Promise.resolve().then(() => presetsService.acquireScope(presetId));
  rawPromise.then((lease) => {
    if (timedOut && lease) void lease[Symbol.asyncDispose]?.();
  }, () => {});
  let timer = null;
  try {
    return await Promise.race([
      rawPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`获取预设“${presetId}”作用域超时（${PRESET_ACQUIRE_TIMEOUT_MS}ms）`));
        }, PRESET_ACQUIRE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const realpathNative = realpathSync.native ?? realpathSync;

function realPathOrSelf(target) {
  if (!target) return target;
  try { return realpathNative(target); } catch { return target; }
}

/** Bounded-concurrency map that preserves input order in its result array. */
async function mapWithConcurrency(items, limit, fn) {
  const list = [...(items ?? [])];
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      results[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, () => worker()));
  return results;
}

function localRowIdFromRow(row) {
  return row.rowId || stripInclude(row.entryId || '').split(':').pop() || '';
}

export function createCollector(ctx) {
  const requireFromHere = createRequire(import.meta.url);
  let cache = null;
  let cacheAt = 0;
  let inFlight = null;
  let runtimeCache = null;
  let runtimeCacheAt = 0;
  let runtimeInFlight = null;
  const staticScanCache = new Map(); // pkgKey -> Set<string> literals
  const mcpToolMemory = new Map(); // serverName -> Set<toolName>
  const rowPackageCache = new Map(); // moduleName -> dir
  const pkgDirCache = new Map(); // packageName -> dir
  const wrappedWatchManagers = new WeakSet();
  const metrics = {
    buildCount: 0,
    cacheHits: 0,
    lastBuildMs: 0,
    lastBuildAt: 0,
    lastSkillReads: 0,
    lastCwdCount: 0,
    lastPresetCount: 0,
    lastSurfaceMs: 0,
    lastSkillMs: 0,
    lastStaticScanMs: 0,
    lastBuildMode: '',
  };

  /**
   * Inventory reads run through collectFresh (never touching the shared session collectCache)
   * and inside an AsyncLocalStorage scope that skips filesystem watcher observation, so scanning
   * many cold workspaces never evicts session cache entries or registers 100ms poll watchers.
   * Concurrent real user/session queries run outside this ALS scope and keep normal watching.
   */
  function suppressProviderWatches(skillsService) {
    const layers = skillsService?.layers;
    if (!layers) return;
    const scoped = layers.scoped?.values ? [...layers.scoped.values()] : [];
    for (const layer of [layers.global, ...scoped]) {
      for (const entry of layer?.providers?.values?.() ?? []) {
        const provider = entry?.provider ?? entry;
        const wm = provider?.watchManager;
        if (!wm || typeof wm.observeRoots !== 'function' || wrappedWatchManagers.has(wm)) continue;
        const original = wm.observeRoots.bind(wm);
        wm.observeRoots = (roots) => (
          inventoryReadScope.getStore()?.skipWatch ? Promise.resolve() : original(roots)
        );
        wrappedWatchManagers.add(wm);
      }
    }
  }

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
    if (pkgDirCache.has(packageName)) return pkgDirCache.get(packageName);
    const dir = resolvePackageDirUncached(packageName);
    if (dir) pkgDirCache.set(packageName, dir);
    return dir;
  }

  function resolvePackageDirUncached(packageName) {
    const anchors = anchorPaths();
    for (const anchor of anchors) {
      try {
        const req = createRequire(join(anchor, 'package.json'));
        return realPathOrSelf(dirname(req.resolve(`${packageName}/package.json`)));
      } catch { /* try next anchor */ }
    }
    try {
      return realPathOrSelf(dirname(requireFromHere.resolve(`${packageName}/package.json`)));
    } catch {
      // Direct fallback into profile node_modules for link: packages whose package.json exports omit it.
      for (const anchor of anchors) {
        const candidate = join(anchor, 'node_modules', ...packageName.split('/'));
        try {
          if (statSync(join(candidate, 'package.json')).isFile()) return realPathOrSelf(candidate);
        } catch { /* next */ }
      }
      return '';
    }
  }

  function resolveRowPackageDir(moduleName, loaderEntries) {
    if (!moduleName || moduleName === 'cordis:include') return '';
    if (rowPackageCache.has(moduleName)) return rowPackageCache.get(moduleName);
    let dir = '';
    // Prefer host's profile package lookup with the loader tree baseUrl (handles pnpm transitive/bundle sub-packages).
    const pluginPackages = get('pluginPackages');
    if (pluginPackages?.packageOf && loaderEntries?.length) {
      for (const entry of loaderEntries) {
        if (entry.options?.name !== moduleName) continue;
        try {
          const baseUrl = entry.parent?.tree?.ctx?.baseUrl;
          const found = baseUrl ? pluginPackages.packageOf(moduleName, baseUrl)?.dir : undefined;
          if (found) { dir = found; break; }
        } catch { /* try fallback */ }
      }
    }
    if (!dir) dir = resolvePackageDir(moduleName);
    if (dir) rowPackageCache.set(moduleName, realPathOrSelf(dir));
    return rowPackageCache.get(moduleName) || '';
  }

  /**
   * Read prompt surfaces and skill catalogs together so preset list and scope
   * leases (and their loader diagnostics) are fetched once per preset per build
   * instead of once for surfaces and a second time for skills.
   */
  async function collectScopesAndSkills(workspacePaths, warn, options = {}) {
    const { mode = 'inventory', agents = [] } = options;
    const toolMap = new Map();
    const sectionMap = new Map();
    const contextMap = new Map();
    const skillMap = new Map();
    let fatal = false;
    let skillFailed = false;
    let surfaceMs = 0;
    let skillMs = 0;
    let skillReads = 0;
    const yieldHost = () => new Promise((resolve) => setImmediate(resolve));

    const skillsService = get('skills') ?? ctx.skills;
    const raw = skillsService?.[RAW_SKILLS];
    suppressProviderWatches(skillsService);

    const readScope = async (scope) => {
      const started = Date.now();
      try {
        const localTools = new Map();
        const localSections = new Map();
        const localContexts = new Map();
        const prompt = get('systemPrompt') ?? ctx.systemPrompt;
        const assembly = await withTimeout(
          prompt.assemble(scope === undefined ? {} : { scope }),
          SCOPE_ASSEMBLE_TIMEOUT_MS,
          '提示词可见面读取',
        );
        for (const schema of assembly.tools ?? []) {
          if (!schema?.name || localTools.has(schema.name)) continue;
          let chars = 0;
          try { chars = JSON.stringify(schema).length; } catch { /* ignore */ }
          localTools.set(schema.name, { name: schema.name, chars, description: String(schema.description ?? '').slice(0, 240), guidanceSection: '' });
        }
        try {
          const toolsService = get('tools') ?? ctx.tools;
          const defs = scope === undefined ? toolsService.getAll() : toolsService.getAll(scope);
          for (const def of defs ?? []) {
            if (!def?.name) continue;
            const section = def.guidance?.section;
            if (section) {
              if (localTools.has(def.name)) localTools.get(def.name).guidanceSection = section;
              else localTools.set(def.name, { name: def.name, chars: 0, description: String(def.description ?? '').slice(0, 240), guidanceSection: section });
            } else if (!localTools.has(def.name)) {
              let chars = 0;
              try { chars = JSON.stringify({ name: def.name, description: def.description, parameters: def.parameters }).length; } catch { /* ignore */ }
              localTools.set(def.name, { name: def.name, chars, description: String(def.description ?? '').slice(0, 240), guidanceSection: '' });
            }
          }
        } catch (error) {
          warn(`读取作用域工具定义失败：${error?.message ?? error}`);
        }

        for (const section of assembly.sections ?? []) {
          if (!section?.name || localSections.has(section.name)) continue;
          const text = String(section.text ?? '');
          localSections.set(section.name, { name: section.name, chars: text.length, preview: text.slice(0, 260), complete: section.complete === true });
        }
        for (const context of assembly.contexts ?? []) {
          if (!context?.name || localContexts.has(context.name)) continue;
          const text = String(context.text ?? '');
          localContexts.set(context.name, { name: context.name, chars: text.length, preview: text.slice(0, 260) });
        }
        return { tools: [...localTools.values()], sections: [...localSections.values()], contexts: [...localContexts.values()] };
      } finally {
        surfaceMs += Date.now() - started;
      }
    };

    // Use uncached collectFresh when present so cross-cwd/preset inventory never
    // overwrites the 128-entry session collectCache. Fallback covers minimal test mocks.
    const listSkills = async (options, cached = false) => {
      if (!skillsService) return [];
      const started = Date.now();
      skillReads += 1;
      try {
        let list;
        if (cached) {
          // Runtime narrowing reads the live session's own catalog. Going through the
          // host snapshot reuses its collectCache and normal watcher observation, so
          // startup does not add a cold provider scan per workspace or preset.
          const snapshot = raw?.snapshot ?? (
            typeof skillsService.snapshot === 'function' ? skillsService.snapshot.bind(skillsService) : null
          );
          if (snapshot) {
            const observed = await withTimeout(snapshot(options), SKILL_QUERY_TIMEOUT_MS, '技能目录读取');
            if (observed?.complete === false) {
              skillFailed = true;
              warn('技能目录读取不完整，禁止触发配置迁移');
            }
            list = observed?.skills ?? [];
          } else {
            list = await withTimeout(Promise.resolve(skillsService.list(options)), SKILL_QUERY_TIMEOUT_MS, '技能目录读取');
          }
        } else {
          list = await withTimeout(inventoryReadScope.run({ skipWatch: true }, async () => {
            if (typeof skillsService.collectFresh === 'function') {
              const collected = await skillsService.collectFresh(options);
              if (collected?.cacheable === false || collected?.complete === false) {
                skillFailed = true;
                warn('技能目录结果不可缓存或不完整，禁止触发配置迁移');
              }
              return [...(collected?.entries?.values?.() ?? [])].map((entry) => entry.candidate);
            }
            if (raw?.snapshot) {
              const observed = await raw.snapshot(options);
              if (observed?.complete === false) {
                skillFailed = true;
                warn('技能目录读取不完整，禁止触发配置迁移');
              }
              return observed?.skills ?? [];
            }
            return (await skillsService.list(options)) ?? [];
          }), SKILL_QUERY_TIMEOUT_MS, '技能目录读取');
        }
        return list ?? [];
      } finally {
        skillMs += Date.now() - started;
      }
    };

    const absorbSurface = (part) => {
      for (const t of part?.tools ?? []) if (!toolMap.has(t.name)) toolMap.set(t.name, t);
      for (const s of part?.sections ?? []) if (!sectionMap.has(s.name)) sectionMap.set(s.name, s);
      for (const c of part?.contexts ?? []) if (!contextMap.has(c.name)) contextMap.set(c.name, c);
    };
    const absorbSkills = (list) => {
      for (const skill of list ?? []) {
        if (!skill?.name || skillMap.has(skill.name)) continue;
        skillMap.set(skill.name, {
          name: skill.name,
          description: String(skill.description ?? ''),
          provider: String(skill.provider ?? ''),
          path: realPathOrSelf(skill.path),
          resourceBasePath: realPathOrSelf(skill.resourceBase?.kind === 'directory' ? skill.resourceBase.path : undefined),
          modelInvocable: skill.invocation?.modelInvocable !== false,
          userInvocable: skill.invocation?.userInvocable !== false,
          source: skill.source,
        });
      }
    };

    const cwds = [...new Set((workspacePaths ?? []).filter(Boolean).map((p) => String(p)))].slice(0, 60);
    const liveAgents = [];
    const seenAgents = new Set();
    const seenCombos = new Set();
    const cwdOfAgent = (agent) => {
      try { return get('workingDirectory')?.get?.(agent.session) ?? agent.session?.header?.cwd ?? ''; } catch { return agent.session?.header?.cwd ?? ''; }
    };
    // Runtime narrowing only needs the catalogs of sessions that are actually live.
    // Inventory still samples live agents plus every workspace and preset for the UI.
    const sampledAgents = mode === 'runtime' ? agents : ((get('agents') ?? ctx.agents)?.list?.() ?? []);
    for (const agent of sampledAgents.slice(0, 40)) {
      if (!agent || seenAgents.has(agent.id)) continue;
      seenAgents.add(agent.id);
      if (mode !== 'runtime') {
        // Inventory sampling only needs one representative per preset and cwd.
        const combo = `${agent.session?.header?.agentPreset ?? ''}|${normaliseDir(cwdOfAgent(agent))}`;
        if (seenCombos.has(combo)) continue;
        seenCombos.add(combo);
      }
      liveAgents.push(agent);
    }

    if (mode === 'runtime') {
      try {
        absorbSurface(await readScope(undefined));
      } catch (error) {
        fatal = true;
        warn(`读取全局提示词可见面失败：${error?.message ?? error}`);
      }
      if (liveAgents.length === 0) {
        try {
          // Global queries still need the rule mapping before the first agent exists.
          absorbSkills(await listSkills({}, true));
        } catch (error) {
          skillFailed = true;
          warn(`读取全局技能列表失败：${error?.message ?? error}`);
        }
      }
      for (const agent of liveAgents) {
        try {
          await yieldHost();
          const cwd = cwdOfAgent(agent);
          absorbSkills(await listSkills({ ...(cwd ? { cwd } : {}), scope: agent }, true));
        } catch (error) {
          warn(`读取会话“${agent.id}”技能失败：${error?.message ?? error}`);
        }
      }

      const presetsService = get('agentPresets');
      const presetIds = [...new Set(liveAgents
        .map((agent) => agent.session?.header?.agentPreset ?? agent.agentPreset)
        .filter(Boolean))];
      for (const presetId of presetIds) {
        if (typeof presetsService?.acquireScope !== 'function') break;
        let lease = null;
        try {
          lease = await acquireLeaseBounded(presetsService, presetId);
        } catch (error) {
          warn(`获取预设“${presetId}”作用域失败：${error?.message ?? error}`);
          continue;
        }
        try {
          await yieldHost();
          absorbSurface(await readScope(lease.key));
        } catch (error) {
          warn(`读取预设“${presetId}”可见面失败：${error?.message ?? error}`);
        } finally {
          try { await lease[Symbol.asyncDispose]?.(); } catch { /* disposal best-effort */ }
        }
      }
      return {
        surfaces: { tools: [...toolMap.values()], sections: [...sectionMap.values()], contexts: [...contextMap.values()] },
        skills: [...skillMap.values()],
        fatal,
        skillFailed,
        surfaceMs,
        skillMs,
        skillReads,
        cwdCount: new Set(liveAgents.map(cwdOfAgent).filter(Boolean)).size,
        presetCount: presetIds.length,
      };
    }

    try {
      absorbSurface(await readScope(undefined));
    } catch (error) {
      fatal = true;
      warn(`读取全局提示词可见面失败：${error?.message ?? error}`);
    }
    try {
      absorbSkills(await listSkills({}));
    } catch (error) {
      skillFailed = true;
      warn(`读取全局技能列表失败：${error?.message ?? error}`);
    }

    const cwdLists = await mapWithConcurrency(cwds, 4, async (cwd) => {
      try {
        await yieldHost();
        return await listSkills({ cwd });
      } catch (error) {
        warn(`读取目录“${cwd}”技能失败：${error?.message ?? error}`);
        return [];
      }
    });
    for (const list of cwdLists) absorbSkills(list);

    const agentLists = await mapWithConcurrency(liveAgents, 4, async (agent) => {
      try {
        await yieldHost();
        const cwd = cwdOfAgent(agent);
        return await listSkills({ ...(cwd ? { cwd } : {}), scope: agent });
      } catch { return []; }
    });
    for (const list of agentLists) absorbSkills(list);

    const presetsService = get('agentPresets');
    let presets = [];
    if (typeof presetsService?.list === 'function') {
      try {
        presets = (await withTimeout(presetsService.list(), PRESET_ACQUIRE_TIMEOUT_MS, '枚举 Agent 预设')) ?? [];
      } catch (error) {
        warn(`枚举 Agent 预设失败：${error?.message ?? error}`);
      }
    }

    if (typeof presetsService?.acquireScope === 'function' && presets.length) {
      await mapWithConcurrency(presets, 3, async (preset) => {
        if (!preset?.id) return;
        let lease = null;
        try {
          lease = await acquireLeaseBounded(presetsService, preset.id);
          suppressProviderWatches(skillsService);
        } catch (error) {
          warn(`获取预设“${preset.id}”作用域失败：${error?.message ?? error}`);
          return;
        }
        try {
          try {
            await yieldHost();
            absorbSurface(await readScope(lease.key));
          } catch (error) {
            warn(`读取预设“${preset.id}”可见面失败：${error?.message ?? error}`);
          }
          try {
            await yieldHost();
            absorbSkills(await listSkills({ scope: lease.key }));
          } catch (error) {
            warn(`读取预设“${preset.id}”技能失败：${error?.message ?? error}`);
          }
          // Preset-scoped skills are read once per preset. Project skills come from
          // each registered cwd above and from live agents' own catalog views, so a
          // preset lease is never crossed with every workspace folder.
        } finally {
          if (lease) {
            try { await lease[Symbol.asyncDispose]?.(); } catch { /* disposal best-effort */ }
          }
        }
      });
    }

    return {
      surfaces: { tools: [...toolMap.values()], sections: [...sectionMap.values()], contexts: [...contextMap.values()] },
      skills: [...skillMap.values()],
      fatal,
      skillFailed,
      surfaceMs,
      skillMs,
      skillReads,
      cwdCount: cwds.length,
      presetCount: presets.length,
    };
  }

  async function collectStaticToolHits(candidates, pendingNames, deadlineMs) {
    const hits = {};
    const claims = new Map(); // literal -> Set<candidateTopId>
    const startedAt = Date.now();
    const wanted = pendingNames instanceof Set ? pendingNames : null;
    let readsSinceYield = 0;

    for (const { id, dirs } of candidates) {
      if (Date.now() - startedAt > deadlineMs) break;
      const literals = new Set();
      for (const dir of dirs) {
        if (!dir) continue;
        const cacheKey = dir;
        if (staticScanCache.has(cacheKey)) {
          for (const lit of staticScanCache.get(cacheKey)) if (!wanted || wanted.has(lit)) literals.add(lit);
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
            const source = await fsp.readFile(file, 'utf8');
            budget -= source.length;
            for (const match of source.matchAll(NAME_DEF)) {
              // Require a tool-definition shape nearby so random name: literals (events/configs) are not misclaimed.
              if (TOOL_DEF_HINT.test(source.slice(match.index, match.index + 600))) found.add(match[1]);
            }
            readsSinceYield += 1;
            if (readsSinceYield >= 4) {
              readsSinceYield = 0;
              await new Promise((resolve) => setImmediate(resolve));
            }
          } catch { /* unreadable file skipped */ }
        }
        staticScanCache.set(cacheKey, found);
        for (const lit of found) if (!wanted || wanted.has(lit)) literals.add(lit);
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

  async function buildFresh({ force = false, warn, mode = 'inventory', agents = [] }) {
    const buildStartedAt = Date.now();
    const pluginManager = get('pluginManager');
    let bundles = [];
    let pluginList = [];
    let incomplete = false;
    try {
      if (pluginManager) {
        bundles = (await pluginManager.listBundles()) ?? [];
        pluginList = (await pluginManager.listPlugins()) ?? [];
      }
    } catch (error) {
      incomplete = true;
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
    const workspaceResult = readWorkspaceDirectories(workspaceRegistry, warn);
    const workspaces = workspaceResult.workspaces;
    if (!workspaceResult.complete) incomplete = true;

    const collected = await collectScopesAndSkills(workspaces.map((w) => w.path), warn, { mode, agents });
    const surfaces = collected.surfaces;
    const skills = collected.skills;
    if (collected.fatal || collected.skillFailed) incomplete = true;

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
    const baseInput = {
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
    };

    const packages = [];
    for (const b of bundles) {
      const dir = resolvePackageDir(b.name);
      if (dir) packages.push({ name: b.name, dir });
    }
    const loaderEntries = [...loaderRows.values()];
    const rowPackages = {};
    for (const row of rows) {
      const dir = resolveRowPackageDir(row.moduleName, loaderEntries);
      if (dir) rowPackages[row.rowId] = dir;
    }

    // Pass 1 finds which tools still need static source fallback.
    const staticStartedAt = Date.now();
    const plan1 = buildPlan({ ...baseInput, packages, rowPackages, staticToolHits: {}, store: getStore() });
    const candidates = buildStaticCandidates(bundles, rows, packages, rowPackages);
    const pendingNames = new Set(plan1.unassigned.tools.map((t) => t.name));
    const staticToolHits = pendingNames.size ? await collectStaticToolHits(candidates, pendingNames, 1000) : {};

    metrics.buildCount += 1;
    metrics.lastBuildMs = Date.now() - buildStartedAt;
    metrics.lastBuildAt = Date.now();
    metrics.lastSkillReads = collected.skillReads;
    metrics.lastCwdCount = collected.cwdCount;
    metrics.lastPresetCount = collected.presetCount;
    metrics.lastSurfaceMs = collected.surfaceMs;
    metrics.lastSkillMs = collected.skillMs;
    metrics.lastStaticScanMs = Date.now() - staticStartedAt;
    metrics.lastBuildMode = mode;

    return { baseInput, packages, rowPackages, staticToolHits, workspaces, incomplete };
  }

  let lastCompose = null;
  function composeResult(entry) {
    const storeRef = getStore();
    // Inventory entry and immutable store snapshot unchanged -> reuse identical plan reference.
    if (lastCompose && lastCompose.entry === entry && lastCompose.storeRef === storeRef) return lastCompose.value;
    const plan = buildPlan({
      ...entry.baseInput,
      store: storeRef,
      packages: entry.packages,
      rowPackages: entry.rowPackages,
      staticToolHits: entry.staticToolHits,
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

    const value = { plan, workspaces: entry.workspaces, warnings: [...(entry.warnings ?? [])], incomplete: Boolean(entry.incomplete) };
    lastCompose = { entry, storeRef, value };
    return value;
  }

  // Injected by createRuntime so store is always current.
  let getStore = () => ({ assignments: {}, links: {}, standaloneItems: [] });
  function bindStoreGetter(fn) { getStore = fn; }
  let epoch = 0;

  function runtimeSignature(agents) {
    return agents.map((agent) => {
      let cwd = '';
      try { cwd = get('workingDirectory')?.get?.(agent.session) ?? agent.session?.header?.cwd ?? ''; } catch { /* header fallback */ }
      const preset = agent.session?.header?.agentPreset ?? agent.agentPreset ?? '';
      return `${agent.id}\u0001${normaliseDir(cwd)}\u0001${preset}`;
    }).sort().join('\u0002');
  }

  /**
   * Runtime narrowing plan: only skills visible to live agents (through the host's
   * cached snapshot) and prompt surfaces for their presets. Full cross-workspace
   * inventory is built separately by getPlan() when the management UI asks for it.
   */
  async function getRuntimePlan({ force = false, agents = [] } = {}) {
    const list = [];
    const seen = new Set();
    for (const agent of agents ?? []) {
      if (!agent || seen.has(agent.id)) continue;
      seen.add(agent.id);
      list.push(agent);
    }
    const signature = runtimeSignature(list);
    if (!force && runtimeCache && runtimeCache.signature === signature && Date.now() - runtimeCacheAt < INVENTORY_TTL_MS) {
      metrics.cacheHits += 1;
      return composeResult(runtimeCache);
    }
    if (runtimeInFlight && runtimeInFlight.epoch === epoch && runtimeInFlight.signature === signature) {
      return runtimeInFlight.promise.then(composeResult);
    }
    const entry = { promise: null, epoch, signature, agents: list };
    entry.promise = buildFresh({ force, warn: (msg) => (entry.logs ??= []).push(msg), mode: 'runtime', agents: list })
      .then((result) => {
        entry.result = { ...result, warnings: entry.logs ?? [] };
        if (entry.epoch === epoch && (!runtimeInFlight || runtimeInFlight === entry)) {
          runtimeCache = entry.result;
          runtimeCacheAt = Date.now();
        }
        return entry.result;
      })
      .finally(() => {
        if (runtimeInFlight === entry) runtimeInFlight = null;
      });
    runtimeInFlight = entry;
    return entry.promise.then(composeResult);
  }

  async function getPlan(force = false) {
    if (!force && cache && Date.now() - cacheAt < INVENTORY_TTL_MS) {
      metrics.cacheHits += 1;
      return composeResult(cache);
    }
    if (inFlight && inFlight.epoch === epoch) return inFlight.promise.then(composeResult);
    const entry = { promise: null, epoch };
    entry.promise = buildFresh({ force, warn: (msg) => (entry.logs ??= []).push(msg) })
      .then((result) => {
        entry.result = { ...result, warnings: entry.logs ?? [] };
        if (entry.epoch === epoch) {
          cache = entry.result;
          cacheAt = Date.now();
        }
        return entry.result;
      })
      .finally(() => {
        if (inFlight === entry) inFlight = null;
      });
    inFlight = entry;
    return entry.promise.then(composeResult);
  }

  function invalidate(options = {}) {
    cacheAt = 0;
    runtimeCacheAt = 0;
    epoch += 1;
    if (!options.keepPackageInfo) {
      staticScanCache.clear();
      pkgDirCache.clear();
      rowPackageCache.clear();
    }
  }

  return { getPlan, getRuntimePlan, invalidate, bindStoreGetter, getMcpToolMemory: () => mcpToolMemory, getPerformance: () => ({ ...metrics }) };
}

/** All owner top ids and their sub-package source dirs, independent of pass-1 non-empty filtering. */
function buildStaticCandidates(bundles, rows, packages, rowPackages) {
  const bundleByRowId = new Map();
  const allBundleRows = new Set();
  const out = new Map();
  const addDir = (topId, dir) => {
    if (!dir) return;
    if (!out.has(topId)) out.set(topId, { id: topId, dirs: [] });
    const dirs = out.get(topId).dirs;
    if (!dirs.includes(dir)) dirs.push(dir);
  };

  for (const bundle of bundles) {
    for (const row of bundle.rows ?? []) {
      for (const rid of [row.rowId, stripInclude(row.entryId)].filter(Boolean)) allBundleRows.add(rid);
    }
    if (SELF_PKG === bundle.name || CORE_BUNDLES.has(bundle.name)) continue;
    if (bundle.availability !== 'profile' && bundle.optional !== true) continue;
    const topId = `bundle:${bundle.name}`;
    addDir(topId, packages.find((p) => p.name === bundle.name)?.dir);
    for (const row of bundle.rows ?? []) {
      for (const rid of [row.rowId, stripInclude(row.entryId)].filter(Boolean)) bundleByRowId.set(rid, topId);
    }
  }

  for (const row of rows) {
    if (!row?.rowId || row.moduleName === MCP_CLIENT_PKG || SELF_ROW === row.rowId) continue;
    const bundleTopId = bundleByRowId.get(row.rowId);
    if (bundleTopId) addDir(bundleTopId, rowPackages[row.rowId]);
    else {
      const kind = allBundleRows.has(row.rowId) ? 'builtin' : 'row';
      addDir(`${kind}:${row.rowId}`, rowPackages[row.rowId]);
    }
  }
  return [...out.values()];
}
