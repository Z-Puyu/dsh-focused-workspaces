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
} from './policy.mjs';
import { mcpServerOfTool } from './plan.mjs';

export const MCP_RESOURCE_TOOLS = new Set([
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
]);

const PLAN_TIMEOUT_MS = 5000;

export function createRuntime(ctx, { store, collector, config = {} }) {
  const logger = ctx.logger ?? console;
  let plan = null; // { objects, unassigned, protectedSections, mcpAllServers }
  let latestInventoryWarnings = [];
  const expandCache = new Map(); // key -> expanded

  const entries = new Map(); // agent.id -> entry
  const wrappedSkills = new Set(); // skill service instances we patched
  const disposers = [];
  let disposed = false;
  let reconciling = false;
  let again = false;
  let toolsChangeTimer = null;

  function logError(message, error) {
    try { logger.error?.(`[focused-workspaces] ${message}: ${error?.stack ?? error?.message ?? error}`); } catch { /* noop */ }
  }

  function logWarn(message) {
    try { logger.warn?.(`[focused-workspaces] ${message}`); } catch { /* noop */ }
  }

  function setPlan(nextPlan) {
    if (plan !== nextPlan) {
      plan = nextPlan;
      expandCache.clear();
    }
  }

  function expandCached(disabledIds, usePlan = plan) {
    if (!usePlan) return { topIds: [], missing: [], tools: [], sections: [], contexts: [], skills: [], mcpServers: [], chars: 0 };
    const key = `${disabledIds.slice().sort().join('|')}::${usePlan.objects.length}`;
    const hit = expandCache.get(key);
    if (hit) return hit;
    const value = expandDisabled(disabledIds, usePlan);
    if (expandCache.size > 64) expandCache.clear();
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

  function computeAgentState(agent) {
    const cwd = sessionCwdOf(agent);
    const policy = resolveDirPolicy(store.snapshot, cwd);
    const expanded = expandCached(policy.disabledIds);
    const deny = computeDeny(agent, expanded);
    return {
      cwd,
      policy,
      disabledIds: policy.disabledIds,
      deny,
      toolSet: new Set(deny),
      sectionSet: new Set(expanded.sections),
      contextSet: new Set(expanded.contexts.filter((n) => !PROTECTED_CONTEXTS.has(n))),
      skillsSet: new Set(expanded.skills),
      mcpServers: new Set(expanded.mcpServers),
      missing: expanded.missing,
      chars: expanded.chars,
    };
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
    const previousKey = entry.restrictKey;
    entry.restrictKey = key; // set before emit so reentrant tools/change sees done
    liftRestrict(entry);
    if (!entry.state.deny.length) return;
    try {
      entry.restrictDisposer = toolsSvc.restrict({ deny: [...entry.state.deny] });
    } catch (error) {
      entry.restrictKey = previousKey;
      logError(`agent ${entry.agent.id} 工具 restrict 失败（guard 仍兜底执行拦截）`, error);
    }
  }

  function applyPromptFilter(entry, assembly) {
    if (!assembly || typeof assembly !== 'object') return assembly;
    // Refresh per-step state cheaply against current cwd and store (covers dir edits and cwd changes).
    const state = computeAgentState(entry.agent);
    entry.state = state;

    let sections = assembly.sections;
    if (state.sectionSet.size && Array.isArray(sections)) {
      const nextSections = sections.map((s) => {
        if (!s || s.retire || s.complete === true || !state.sectionSet.has(s.name)) return s;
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
      const filtered = contexts.filter((c) => !state.contextSet.has(c.name) || PROTECTED_CONTEXTS.has(c.name));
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
    const entry = { agent, state: null, restrictDisposer: null, restrictKey: null, off: null };
    entries.set(agent.id, entry);
    entry.state = computeAgentState(agent);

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
            entry.state = computeAgentState(agent);
            applyRestrict(entry);
          } catch (error) {
            logError(`对账 agent ${agent?.id} 失败`, error);
          }
        }
      } while (again);
    } finally {
      reconciling = false;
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

  async function refreshPlanAndReconcile({ force = false } = {}) {
    try {
      const result = await collector.getPlan(force);
      setPlan(result.plan);
      latestInventoryWarnings = result.warnings ?? [];
      reconcileAllSync();
      invalidateSkillsCache();
      return result;
    } catch (error) {
      logError('清单刷新失败，保留上一份清单继续运行', error);
      reconcileAllSync();
      return null;
    }
  }

  function resolveCwdFromSkillOptions(options) {
    if (typeof options?.cwd === 'string' && options.cwd.trim()) return options.cwd;
    try {
      const scope = options?.scope;
      if (!scope || typeof scope !== 'object') return '';
      // scope in tool-skill is the Agent object itself.
      if (scope.session) {
        return ctx.get('workingDirectory')?.get?.(scope.session) ?? scope.session.header?.cwd ?? '';
      }
      if (scope.id) {
        const agent = (ctx.get('agents') ?? ctx.agents)?.get?.(scope.id);
        if (agent?.session) return ctx.get('workingDirectory')?.get?.(agent.session) ?? '';
      }
    } catch { /* ignore */ }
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
      wrappedSkills.delete(registry);
      invalidateSkillsCache();
    });
  }

  function scheduleReconcile() {
    if (toolsChangeTimer || disposed) return;
    toolsChangeTimer = setTimeout(() => {
      toolsChangeTimer = null;
      reconcileAllSync();
    }, 30);
  }

  async function start() {
    const skillsService = ctx.get('skills') ?? ctx.skills;
    if (skillsService) {
      wrapSkillRegistry(skillsService);
      if (typeof skillsService.invalidateCache === 'function') invalidateSkillsCache();
    }

    // Pre-load plan with a bounded wait so the first wave of new sessions already carries rules.
    try {
      await Promise.race([
        refreshPlanAndReconcile({ force: false }),
        new Promise((resolve) => setTimeout(resolve, PLAN_TIMEOUT_MS)),
      ]);
    } catch (error) {
      logWarn(`启动期清单预载未完成：${error?.message ?? error}`);
    }
    if (disposed) return;

    const on = (event, handler, opts) => {
      const off = ctx.on(event, handler, opts);
      disposers.push(typeof off === 'function' ? off : () => {});
    };

    on('agent/created', async (payload) => {
      try {
        const agent = payload?.agent ?? payload;
        if (!agent) return;
        if (!plan) {
          try {
            const result = await Promise.race([
              collector.getPlan(false),
              new Promise((resolve) => setTimeout(() => resolve(null), PLAN_TIMEOUT_MS)),
            ]);
            if (result?.plan) setPlan(result.plan);
          } catch (error) {
            logError('新会话等待清单超时或失败，按当前缓存规则绑定', error);
          }
        }
        const entry = bindAgentSync(agent, plan);
        if (entry) {
          entry.state = computeAgentState(agent);
          applyRestrict(entry);
        }
      } catch (error) {
        // Fail-open inside agent/created: never prevent a session from starting.
        logError('agent/created 门控绑定异常，已跳过', error);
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
      scheduleReconcile();
    });

    on('session/event', (session, event) => {
      if (event?.type !== 'workspace-root/change' || !session?.id) return;
      const entry = entries.get(session.id);
      if (entry) {
        entry.state = computeAgentState(entry.agent);
        applyRestrict(entry);
      } else {
        scheduleReconcile();
      }
    });

    on('plugin-manager/changed', () => {
      collector.invalidate();
      void refreshPlanAndReconcile({ force: true });
    });

    on('skills/change', () => {
      // Skill catalog membership changes affect listing inventory lazily; no tight loop here.
    });

    // Sweep already-live agents that predate our start.
    reconcileAllSync();
  }

  function getDiagnostics() {
    const rows = [];
    for (const entry of entries.values()) {
      const s = entry.state ?? computeAgentState(entry.agent);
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
    return { sessions: rows, inventoryWarnings: [...latestInventoryWarnings], hasPlan: Boolean(plan) };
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
    getPlan: async (force) => { const r = await collector.getPlan(force); setPlan(r.plan); latestInventoryWarnings = r.warnings ?? []; return r; },
    getPlanCached: () => plan,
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
  if (remaining.length === 0) return '';
  return `${text.slice(0, open)}${JSON.stringify(remaining)}${text.slice(close + 1)}`;
}
