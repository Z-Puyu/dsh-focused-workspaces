/**
 * Runtime narrowing engine: applies a directory's effective top-level rules to
 * tools, prompt sections, runtime contexts, MCP resource calls and skills.
 *
 * Four coordinated mechanisms (all subtractive, never additive):
 * 1. agent.ctx.tools.restrict({ deny }) — hides inherited tool schemas and blocks dispatch.
 * 2. agent.ctx.tools.guard — catches agent-own-layer tools and per-server MCP resource calls.
 * 3. system-prompt/assemble waterfall on agent.ctx — blanks hidden sections (`text: ''`,
 *    which triggers DSH admission to retract committed text) and filters non-required contexts.
 * 4. skills.snapshot / skills.get wrappers — filter model catalog, skill tool, /name and slash menu.
 */
import {
  RESERVED_TOOLS,
  PROTECTED_CONTEXTS,
  resolveDirPolicy,
  expandDisabled,
  isProtectedContext,
  reconcileSkillOwnership,
} from './policy.mjs';
import { mcpServerOfTool } from './plan.mjs';

export const MCP_RESOURCE_TOOLS = new Set([
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
]);

/** Private handle to the unwrapped skill snapshot, kept for inventory reads only. */
export const RAW_SKILLS = Symbol('focused-workspaces.raw-skills');

const PLAN_TIMEOUT_MS = 5000;

export function createRuntime(ctx, { store, collector, config = {} }) {
  const logger = ctx.logger ?? console;
  let plan = null; // runtime narrowing plan (live agents only)
  let inventoryPlan = null; // last complete management inventory
  let inventoryStale = true;
  let inventoryLoads = 0;
  let inventoryFailure = '';
  let latestInventoryWarnings = [];
  const expandCache = new Map(); // key -> expanded

  const entries = new Map(); // agent.id -> entry
  const wrappedSkills = new Set(); // skill service instances we patched
  const disposers = [];
  let disposed = false;
  let reconciling = false;
  let again = false;
  let toolsChangeTimer = null;
  let runtimeRefreshTimer = null;
  let storeReconciling = null;
  let pendingOwnerPlan = null;
  let migrationNotice = null;
  let inventoryRefreshTimer = null;
  let refreshQueue = Promise.resolve();
  let toolsRevision = 0;
  const perfCounters = { agentCreatedCount: 0, reconcileCount: 0, lastReconcileMs: 0 };

  async function syncStoreOwnership(targetPlan) {
    if (!targetPlan) return plan;
    pendingOwnerPlan = targetPlan;
    if (!storeReconciling) {
      storeReconciling = (async () => {
        try {
          while (pendingOwnerPlan && !disposed) {
            const currentTarget = pendingOwnerPlan;
            pendingOwnerPlan = null;
            if (store.recoveryRequired) continue;
            const check = reconcileSkillOwnership(store.snapshot, currentTarget);
            if (!check.changed) continue;
            const outcome = await store.update((current) => {
              const next = reconcileSkillOwnership(current, currentTarget);
              return next.changed ? { store: next.store, result: next.result } : current;
            }, { backupLabel: 'before-migration' });
            if (!outcome?.result) continue;
            const { removedCount, restoredOwners } = outcome.result;
            const message = restoredOwners.length
              ? `插件自带技能已改为随所属对象整包管理，已清理 ${removedCount} 个旧单技能条目。原先单独禁用、现随整包恢复启用的技能来自：${restoredOwners.join('、')}`
              : `插件自带技能已改为随所属对象整包管理，已清理 ${removedCount} 个旧单技能条目。`;
            store.recordEvent('warn', message);
            migrationNotice = { id: `${Date.now()}-${removedCount}`, removedCount, restoredOwners, message };
            // Rebuild from cached inventory with updated links so migrated skills fold into their owner immediately.
            const fresh = await loadRuntimePlan(false);
            if (!fresh.incomplete) setPlan(fresh.plan);
          }
        } catch (error) {
          logError('插件技能旧规则迁移失败，已停止写入并保留原配置', error);
          store.enterRecovery?.(
            error?.code === 'MIGRATION_BACKUP_FAILED' ? 'MIGRATION_BACKUP_FAILED' : 'MIGRATION_FAILED',
            `自动迁移失败，已停止写入：${error?.message ?? error}`,
          );
        } finally {
          storeReconciling = null;
        }
      })();
    }
    await storeReconciling;
    return plan;
  }

  function logError(message, error) {
    try { logger.error?.(`[focused-workspaces] ${message}: ${error?.stack ?? error?.message ?? error}`); } catch { /* noop */ }
  }

  function logWarn(message) {
    try { logger.warn?.(`[focused-workspaces] ${message}`); } catch { /* noop */ }
  }

  function liveAgents() {
    try { return (ctx.get('agents') ?? ctx.agents)?.list?.() ?? []; } catch { return []; }
  }

  /** Prefer the live-agent slice; fall back to getPlan for lightweight test doubles. */
  function loadRuntimePlan(force) {
    if (typeof collector.getRuntimePlan === 'function') {
      return collector.getRuntimePlan({ force: Boolean(force), agents: liveAgents() });
    }
    return collector.getPlan(force);
  }

  function setPlan(nextPlan) {
    if (plan !== nextPlan) {
      plan = nextPlan;
      toolsRevision += 1;
      expandCache.clear();
    }
  }

  function expandCached(disabledIds, usePlan = plan) {
    if (!usePlan) return { topIds: [], missing: [], tools: [], sections: [], contexts: [], skills: [], mcpServers: [], chars: 0 };
    const key = `${usePlan.objects.length}::${disabledIds.join('|')}`;
    const hit = expandCache.get(key);
    if (hit) return hit;
    const value = expandDisabled(disabledIds, usePlan);
    if (expandCache.size >= 128) {
      const oldest = expandCache.keys().next();
      if (!oldest.done) expandCache.delete(oldest.value);
    }
    expandCache.set(key, value);
    return value;
  }

  function sessionCwdOf(agent) {
    try {
      const session = agent?.session ?? agent?.ctx?.get?.('session');
      if (!session) return '';
      return ctx.get('workingDirectory')?.get?.(session) ?? session.header?.cwd ?? '';
    } catch {
      return agent?.session?.header?.cwd ?? '';
    }
  }

  function toolsServiceOf(agent) {
    return agent?.ctx?.get?.('tools') ?? agent?.ctx?.tools ?? null;
  }

  function computeDeny(agent, expanded) {
    const deny = new Set(expanded.tools);
    for (const name of deny) if (RESERVED_TOOLS.has(name)) deny.delete(name);
    // Include live tools belonging to disabled MCP servers so newly connected tools hide immediately.
    if (expanded.mcpServers.length) {
      const servers = new Set(expanded.mcpServers);
      try {
        const svc = toolsServiceOf(agent);
        const liveTools = svc?.getAll?.(agent) ?? ctx.tools?.getAll?.(agent) ?? [];
        for (const def of liveTools) {
          const server = mcpServerOfTool(def?.name);
          if (server && servers.has(server) && !RESERVED_TOOLS.has(def.name)) deny.add(def.name);
        }
      } catch { /* live view optional; static deny still applies */ }
    }
    return [...deny].sort((a, b) => a.localeCompare(b));
  }

  function computeAgentState(agent, entry) {
    const cwd = sessionCwdOf(agent);
    const policy = resolveDirPolicy(store.snapshot, cwd);
    const stateKey = `${store.snapshot.revision}|${toolsRevision}|${cwd}|${policy.key}|${policy.disabledIds.join('\u0001')}`;
    if (entry && entry.state && entry.stateKey === stateKey) return entry.state;
    const expanded = expandCached(policy.disabledIds);
    const deny = computeDeny(agent, expanded);
    const state = {
      cwd,
      policy,
      disabledIds: policy.disabledIds,
      deny,
      toolSet: new Set(deny),
      sectionSet: new Set(expanded.sections),
      contextSet: new Set(expanded.contexts.filter((n) => !isProtectedContext(n))),
      skillsSet: new Set(expanded.skills),
      mcpServers: new Set(expanded.mcpServers),
      missing: expanded.missing,
      chars: expanded.chars,
      stateKey,
    };
    if (entry) {
      entry.state = state;
      entry.stateKey = stateKey;
    }
    return state;
  }

  function liftRestrict(entry) {
    const dispose = entry.restrictDisposer;
    entry.restrictDisposer = null;
    if (dispose) {
      try { dispose(); } catch { /* already disposed */ }
    }
  }

  function applyRestrict(entry) {
    const key = entry.state.deny.join('\n');
    if (key === entry.restrictKey) return;
    const toolsSvc = toolsServiceOf(entry.agent);
    if (!toolsSvc) return;
    entry.restrictKey = key; // set before emit so reentrant tools/change sees done
    liftRestrict(entry);
    if (!entry.state.deny.length) return;
    try {
      entry.restrictDisposer = toolsSvc.restrict({ deny: [...entry.state.deny] });
    } catch (error) {
      // Clear key (not previousKey) so the next reconcile retries instead of skipping a now-uninstalled restrict.
      entry.restrictKey = null;
      logError(`agent ${entry.agent.id} 工具 restrict 失败（guard 仍兜底执行拦截）`, error);
    }
  }

  function applyPromptFilter(entry, assembly) {
    if (!assembly || typeof assembly !== 'object') return assembly;
    // Refresh per-step state cheaply against current cwd and store (covers dir edits and cwd changes).
    const state = computeAgentState(entry.agent, entry);

    let sections = assembly.sections;
    if (state.sectionSet.size && Array.isArray(sections)) {
      const nextSections = sections.map((s) => {
        if (!s || s.retire || s.complete === true || s.name === 'mcp-resource-servers' || !state.sectionSet.has(s.name)) return s;
        return { ...s, text: '' };
      });
      if (nextSections.some((s, i) => s !== sections[i])) sections = nextSections;
    }

    // Strip disabled MCP server names out of the shared `mcp-resource-servers` prompt section.
    if (state.mcpServers.size && Array.isArray(sections)) {
      const nextSections = sections.map((s) => {
        if (!s || s.name !== 'mcp-resource-servers' || !s.text || s.retire) return s;
        const cleaned = stripMcpResourceServerNames(s.text, state.mcpServers);
        return cleaned === s.text ? s : { ...s, text: cleaned };
      });
      if (nextSections.some((s, i) => s !== sections[i])) sections = nextSections;
    }

    let contexts = assembly.contexts;
    if (state.contextSet.size && Array.isArray(contexts)) {
      const filtered = contexts.filter((c) => !state.contextSet.has(c.name) || isProtectedContext(c.name));
      if (filtered.length !== contexts.length) contexts = filtered;
    }

    if (sections === assembly.sections && contexts === assembly.contexts) return assembly;
    return { ...assembly, sections, contexts };
  }

  function bindAgentSync(agent, currentPlan) {
    if (!agent?.id || !agent?.ctx || disposed) return null;
    const existing = entries.get(agent.id);
    if (existing?.agent === agent && existing.off) return existing;
    if (existing) unbindAgent(existing);

    if (currentPlan) setPlan(currentPlan);
    const entry = { agent, state: null, stateKey: null, restrictDisposer: null, restrictKey: null, off: null };
    entries.set(agent.id, entry);

    const toolsSvc = toolsServiceOf(agent);
    const disposersLocal = [];

    // Prompt waterfall on agent scope: transforms presentation after upstream waterfall handlers run.
    const offPrompt = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next();
      try {
        return applyPromptFilter(entry, result);
      } catch (error) {
        logError(`agent ${agent.id} 提示词过滤异常，本次放行`, error);
        return result;
      }
    });
    disposersLocal.push(offPrompt);

    if (toolsSvc?.guard) {
      const offGuard = toolsSvc.guard((execution) => {
        const current = entry.state;
        const name = execution?.name;
        if (!current || !name || RESERVED_TOOLS.has(name)) return undefined;
        if (current.toolSet.has(name)) return '该工具已被当前工作区的专注规则禁用';
        if (MCP_RESOURCE_TOOLS.has(name)) {
          const server = execution?.arguments?.server;
          if (typeof server === 'string' && current.mcpServers.has(server)) {
            return `MCP 服务器 ${server} 已被当前工作区的专注规则禁用`;
          }
        }
        return undefined;
      });
      disposersLocal.push(offGuard);
    }

    entry.off = () => {
      liftRestrict(entry);
      for (const fn of disposersLocal.splice(0).reverse()) {
        try { fn?.(); } catch { /* best-effort teardown */ }
      }
    };

    // Register cleanup in the agent's own effect so agent disposal unwinds it automatically.
    try {
      const effectDispose = agent.ctx.effect(() => () => entry.off?.(), 'focused-workspaces: agent gate');
      entry.effectDispose = effectDispose;
    } catch (error) {
      logError(`agent ${agent.id} 注册作用域 effect 失败`, error);
    }

    entry.state = computeAgentState(agent, entry);
    applyRestrict(entry);
    return entry;
  }

  function unbindAgent(entry) {
    try { entry.effectDispose?.(); } catch { /* ignore */ }
    try { entry.off?.(); } catch { /* ignore */ }
    if (entries.get(entry.agent.id) === entry) entries.delete(entry.agent.id);
  }

  function reconcileAllSync() {
    if (reconciling) {
      again = true;
      return;
    }
    const started = Date.now();
    reconciling = true;
    try {
      do {
        again = false;
        if (!plan) return;
        const agentsService = ctx.get('agents') ?? ctx.agents;
        const live = agentsService?.list?.() ?? [];
        const liveIds = new Set(live.map((a) => a?.id).filter(Boolean));
        for (const entry of [...entries.values()]) {
          if (!liveIds.has(entry.agent.id)) unbindAgent(entry);
        }
        for (const agent of live) {
          try {
            const entry = bindAgentSync(agent, plan);
            if (!entry) continue;
            entry.state = computeAgentState(agent, entry);
            applyRestrict(entry);
          } catch (error) {
            logError(`对账 agent ${agent?.id} 失败`, error);
          }
        }
      } while (again);
    } finally {
      reconciling = false;
      perfCounters.reconcileCount += 1;
      perfCounters.lastReconcileMs = Date.now() - started;
    }
  }

  function invalidateSkillsCache() {
    try {
      const skills = ctx.get('skills') ?? ctx.skills;
      skills?.invalidateCache?.();
    } catch (error) {
      logWarn(`技能缓存刷新失败：${error?.message ?? error}`);
    }
  }

  async function runRefreshPlan({ force = false } = {}) {
    try {
      const result = await loadRuntimePlan(force);
      latestInventoryWarnings = result.warnings ?? [];
      if (result.incomplete) {
        if (plan) {
          logWarn('本次清单部分来源采集失败，保留上一份完整清单继续执行现有收窄规则');
          reconcileAllSync();
          return { ...result, plan };
        }
        setPlan(result.plan);
        reconcileAllSync();
        logWarn('首次运行时清单不完整，先按现有结果收窄，不执行配置归属迁移');
        return { ...result, plan: result.plan };
      }
      setPlan(result.plan);
      reconcileAllSync();
      return { ...result, plan: result.plan };
    } catch (error) {
      logError('清单刷新失败，保留上一份清单继续运行', error);
      reconcileAllSync();
      return null;
    }
  }

  /** Serialise refreshes so a slower older scan can never overwrite a newer plan out of order. */
  function refreshPlanAndReconcile(options = {}) {
    const run = refreshQueue.then(() => runRefreshPlan(options), () => runRefreshPlan(options));
    refreshQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Full cross-workspace inventory is a management-panel operation. It is never
   * started by session creation or command paths; those use the small runtime
   * plan above. A complete inventory is also a valid widening superset for
   * narrowing, so live agents adopt it immediately.
   */
  async function getInventoryPlan(force = false) {
    inventoryLoads += 1;
    try {
      const result = await collector.getPlan(force);
      latestInventoryWarnings = result.warnings ?? [];
      if (result.incomplete) {
        inventoryFailure = '管理清单采集不完整';
        inventoryStale = true;
        logWarn(inventoryPlan ? '本次管理清单采集不完整，保留上一份完整清单显示' : '首次管理清单采集不完整，不发布空结果');
        return { ...result, plan: inventoryPlan ?? null };
      }
      inventoryPlan = result.plan;
      inventoryStale = false;
      inventoryFailure = '';
      setPlan(result.plan);
      await syncStoreOwnership(result.plan);
      reconcileAllSync();
      return result;
    } catch (error) {
      logError('管理清单刷新失败，保留上一份清单', error);
      inventoryFailure = String(error?.message ?? error);
      inventoryStale = true;
      latestInventoryWarnings = [`管理清单采集失败：${inventoryFailure}`];
      return { plan: inventoryPlan, workspaces: undefined, warnings: [...latestInventoryWarnings], incomplete: true, error: inventoryFailure };
    } finally {
      inventoryLoads -= 1;
    }
  }

  /** Read-only view of the complete-inventory lifecycle for the HTTP state API. */
  function getInventoryStatus() {
    const warnings = [...latestInventoryWarnings];
    if (inventoryPlan) {
      return {
        status: inventoryLoads > 0 ? 'refreshing' : 'ready',
        stale: inventoryStale || Boolean(inventoryFailure),
        warnings,
      };
    }
    if (inventoryLoads > 0) return { status: 'pending', stale: true, warnings };
    return inventoryFailure
      ? { status: 'error', stale: true, warnings, error: inventoryFailure }
      : { status: 'pending', stale: true, warnings };
  }

  function scheduleRuntimeRefresh() {
    if (runtimeRefreshTimer || disposed) return;
    runtimeRefreshTimer = setTimeout(() => {
      runtimeRefreshTimer = null;
      if (disposed) return;
      void refreshPlanAndReconcile({ force: false });
    }, 0);
  }

  function resolveCwdFromSkillOptions(options) {
    // Scoped calls (tool-skill passes the Agent) use the session's working directory, matching tools/sections
    // even when a remote exec host puts a different cwd in options.cwd.
    try {
      const scope = options?.scope;
      if (scope && typeof scope === 'object') {
        if (scope.session) {
          const cwd = ctx.get('workingDirectory')?.get?.(scope.session) ?? scope.session.header?.cwd ?? '';
          if (cwd) return cwd;
        }
        if (scope.id) {
          const agent = (ctx.get('agents') ?? ctx.agents)?.get?.(scope.id);
          if (agent?.session) {
            const cwd = sessionCwdOf(agent);
            if (cwd) return cwd;
          }
        }
      }
    } catch { /* fall back to options.cwd */ }
    if (typeof options?.cwd === 'string' && options.cwd.trim()) return options.cwd;
    return '';
  }

  function skillsDisabledFor(options) {
    if (!plan) return null;
    const cwd = resolveCwdFromSkillOptions(options);
    if (!cwd) return null; // unscoped queries (management UI) see the full catalog
    const policy = resolveDirPolicy(store.snapshot, cwd);
    if (!policy.disabledIds.length) return null;
    const skills = expandCached(policy.disabledIds).skills;
    return skills.length ? new Set(skills) : null;
  }

  function wrapSkillRegistry(registry) {
    if (!registry || typeof registry !== 'object' || wrappedSkills.has(registry)) return;
    const originalSnapshot = registry.snapshot;
    const originalGet = registry.get;
    if (typeof originalSnapshot !== 'function' || typeof originalGet !== 'function') return;
    wrappedSkills.add(registry);
    // Inventory reads must see skills hidden by our own rules, or a disabled skill
    // drops out of the plan and can never be re-enabled.
    try {
      Object.defineProperty(registry, RAW_SKILLS, {
        value: { snapshot: originalSnapshot.bind(registry), get: originalGet.bind(registry) },
        configurable: true,
      });
    } catch (error) {
      logWarn(`技能注册表原始访问句柄挂载失败：${error?.message ?? error}`);
    }

    registry.snapshot = async function wrappedSnapshot(options = {}) {
      const result = await originalSnapshot.call(this, options);
      try {
        const disabled = skillsDisabledFor(options);
        if (!disabled || !result?.skills?.length) return result;
        return { ...result, skills: result.skills.filter((s) => !disabled.has(s.name)) };
      } catch (error) {
        logError('技能目录过滤异常，本次返回原始目录', error);
        return result;
      }
    };

    registry.get = async function wrappedGet(name, options = {}) {
      try {
        const disabled = skillsDisabledFor(options);
        if (disabled?.has(name)) return undefined;
      } catch (error) {
        logError('技能加载过滤异常，放行原查询', error);
      }
      return originalGet.call(this, name, options);
    };

    disposers.push(() => {
      if (registry.snapshot !== originalSnapshot && registry.snapshot.name === 'wrappedSnapshot') registry.snapshot = originalSnapshot;
      if (registry.get !== originalGet && registry.get.name === 'wrappedGet') registry.get = originalGet;
      try { delete registry[RAW_SKILLS]; } catch { /* ignore */ }
      wrappedSkills.delete(registry);
    });
  }

  function scheduleReconcile() {
    if (toolsChangeTimer || disposed) return;
    toolsChangeTimer = setTimeout(() => {
      toolsChangeTimer = null;
      reconcileAllSync();
    }, 100);
  }

  /** One shared debounce timer for inventory-changing host events; invalidates our TTL cache once per run. */
  function scheduleInventoryRefresh(delayMs) {
    if (inventoryRefreshTimer || disposed) return;
    inventoryRefreshTimer = setTimeout(() => {
      inventoryRefreshTimer = null;
      if (disposed) return;
      collector.invalidate({ keepPackageInfo: true });
      inventoryStale = true;
      void refreshPlanAndReconcile({ force: true });
    }, delayMs);
  }

  function boundedWait(promise, ms) {
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    });
    return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
  }

  async function start() {
    const skillsService = ctx.get('skills') ?? ctx.skills;
    if (skillsService) {
      wrapSkillRegistry(skillsService);
    }

    const on = (event, handler, opts) => {
      const off = ctx.on(event, handler, opts);
      disposers.push(typeof off === 'function' ? off : () => {});
    };

    // Listeners are registered synchronously before any inventory wait so no session created
    // during preload misses its hooks, and agent/created never awaits inventory (host uses ctx.serial).
    on('agent/created', (payload) => {
      const started = Date.now();
      perfCounters.agentCreatedCount += 1;
      try {
        const agent = payload?.agent ?? payload;
        if (!agent) return;
        // Hooks attach immediately even before plan exists; the initial refresh's reconcile
        // fills in the concrete deny/section/skill sets as soon as the inventory lands.
        bindAgentSync(agent, plan);
        // A new session may use another cwd or preset. Refresh only the small
        // live-agent slice so its rule mapping is covered; never run full inventory here.
        if (typeof collector.getRuntimePlan === 'function') scheduleRuntimeRefresh();
      } catch (error) {
        // Fail-open inside agent/created: never prevent a session from starting.
        logError('agent/created 门控绑定异常，已跳过', error);
      } finally {
        const elapsed = Date.now() - started;
        if (perfCounters.maxAgentCreatedMs === undefined || elapsed > perfCounters.maxAgentCreatedMs) perfCounters.maxAgentCreatedMs = elapsed;
      }
    });

    on('agent/disposed', (payload) => {
      const agent = payload?.agent ?? payload;
      if (!agent?.id) return;
      const entry = entries.get(agent.id);
      if (entry?.agent === agent) unbindAgent(entry);
    });

    on('tools/change', () => {
      // Reconcile promptly so late-registered or reconnected MCP tools inherit active rules.
      toolsRevision += 1;
      scheduleReconcile();
    });

    on('session/event', (session, event) => {
      if (event?.type !== 'workspace-root/change' || !session?.id) return;
      const entry = entries.get(session.id);
      if (entry) {
        entry.state = computeAgentState(entry.agent, entry);
        applyRestrict(entry);
      } else {
        scheduleReconcile();
      }
      if (typeof collector.getRuntimePlan === 'function') scheduleRuntimeRefresh();
    });

    on('plugin-manager/changed', () => {
      scheduleInventoryRefresh(400);
    });

    on('skills/change', () => {
      // Debounce catalog membership changes and refresh our own inventory only.
      // Never call skills.invalidateCache() here: it re-emits skills/change and would loop.
      scheduleInventoryRefresh(800);
    });

    // Sweep already-live agents that predate our start.
    reconcileAllSync();

    // Bounded preload for callers awaiting start(); background build keeps running if slower,
    // and its own reconcile pass applies rules to all live agents when done.
    try {
      await boundedWait(refreshPlanAndReconcile({ force: false }), PLAN_TIMEOUT_MS);
    } catch (error) {
      logWarn(`启动期清单预载未完成：${error?.message ?? error}`);
    }
  }

  function getDiagnostics() {
    const rows = [];
    for (const entry of entries.values()) {
      const s = entry.state ?? computeAgentState(entry.agent, entry);
      rows.push({
        sessionId: String(entry.agent.id),
        cwd: s.cwd,
        policy: s.policy,
        counts: {
          tools: s.deny.length,
          sections: s.sectionSet.size,
          contexts: s.contextSet.size,
          skills: s.skillsSet.size,
          mcpServers: s.mcpServers.size,
        },
        missing: [...s.missing],
      });
    }
    return {
      sessions: rows,
      inventoryWarnings: [...latestInventoryWarnings],
      hasPlan: Boolean(plan),
      hasInventoryPlan: Boolean(inventoryPlan),
      inventoryStatus: getInventoryStatus(),
      performance: { ...(collector.getPerformance?.() ?? {}), runtime: { ...perfCounters } },
    };
  }

  /** Agent-facing read-only snapshot for the focused_workspaces tool. */
  async function agentStatus(execAgent) {
    if (!plan) await refreshPlanAndReconcile({ force: false });
    const cwd = sessionCwdOf(execAgent) || sessionCwdOf(execAgent?.agent);
    const policy = resolveDirPolicy(store.snapshot, cwd);
    const expanded = expandCached(policy.disabledIds);
    const entry = execAgent?.id ? entries.get(execAgent.id) : null;
    return {
      cwd,
      matchedRuleDir: policy.key,
      source: policy.source,
      preset: policy.presetId ? { id: policy.presetId, name: policy.presetName } : null,
      disabledTopLevelIds: policy.disabledIds,
      hiddenTools: expanded.tools.filter((t) => !RESERVED_TOOLS.has(t)),
      blankedSections: expanded.sections,
      filteredContexts: expanded.contexts,
      hiddenSkills: expanded.skills,
      disabledMcpServers: expanded.mcpServers,
      missingObjects: expanded.missing,
      protectedNote: PROTECTED_CONTEXTS.size > 0 ? 'required 运行时上下文与 complete 提示词段受保护不被屏蔽' : '',
      note: entry ? '与当前会话生效状态一致' : '按当前目录解析的规则（本会话尚未绑定门控状态）',
    };
  }

  function dispose() {
    disposed = true;
    if (toolsChangeTimer) clearTimeout(toolsChangeTimer);
    toolsChangeTimer = null;
    if (runtimeRefreshTimer) clearTimeout(runtimeRefreshTimer);
    runtimeRefreshTimer = null;
    if (inventoryRefreshTimer) clearTimeout(inventoryRefreshTimer);
    inventoryRefreshTimer = null;
    for (const entry of [...entries.values()]) unbindAgent(entry);
    entries.clear();
    for (const off of disposers.splice(0).reverse()) {
      try { off?.(); } catch { /* ignore */ }
    }
  }

  return {
    start,
    refreshPlanAndReconcile,
    reconcileAllSync,
    invalidateSkills: invalidateSkillsCache,
    getPlan: getInventoryPlan,
    syncStoreOwnership: () => syncStoreOwnership(plan),
    getMigrationNotice: () => migrationNotice,
    getPlanCached: () => plan,
    getInventoryPlanCached: () => inventoryPlan,
    getInventoryStatus,
    getDiagnostics,
    agentStatus,
    expandCached,
    dispose,
  };
}

/** Remove names from the trailing JSON array of the `mcp-resource-servers` section text. */
export function stripMcpResourceServerNames(text, hiddenServers) {
  const open = text.lastIndexOf('[');
  const close = text.lastIndexOf(']');
  if (open < 0 || close <= open) return text;
  let parsed;
  try { parsed = JSON.parse(text.slice(open, close + 1)); } catch { return text; }
  if (!Array.isArray(parsed)) return text;
  const remaining = parsed.filter((name) => typeof name === 'string' && !hiddenServers.has(name));
  if (remaining.length === parsed.length) return text;
  // Keep the protected section body non-empty (`[]`) so DSH never treats it as retracted.
  return `${text.slice(0, open)}${JSON.stringify(remaining)}${text.slice(close + 1)}`;
}
