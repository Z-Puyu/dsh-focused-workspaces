/**
 * Pure inventory attribution and top-level object assembly.
 *
 * Input is plain data collected by the Host (or fixtures in tests). Output plan
 * drives BOTH runtime narrowing and UI rendering so they never drift apart.
 */
import {
  isOwnerTopId,
  itemIdOf,
  parseItemId,
  normaliseDir,
  isProtectedContext,
  RESERVED_TOOLS,
} from './policy.mjs';

/** Core composition bundles split into built-in capability modules instead of one mega-switch. */
export const CORE_BUNDLES = new Set([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-desktop-host',
  '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-sdk-minimal',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-acp-app',
]);

const SELF_PACKAGES = new Set(['dsh-focused-workspaces']);
const SELF_ROWS = new Set(['focused-workspaces']);
const MCP_CLIENT_PKG = '@deepseek-ai/dsh-mcp-client';
const GENERIC_SKILL_PROVIDERS = new Set([
  'filesystem', 'dsh-skill-filesystem', 'runtime', 'bundled',
  'skills-manager', 'dsh-skills-manager', 'dsh-skills-manager-external',
]);
const GENERIC_ONE_TOKEN = new Set(['tool', 'app', 'ui', 'dsh', 'plugin', 'cordis', 'client', 'host', 'server']);
const BROAD_FIRST_TOKENS = new Set([...GENERIC_ONE_TOKEN, 'code', 'file', 'data', 'user', 'task', 'agent', 'skill', 'prompt', 'work', 'test']);

/**
 * Curated built-in tool-to-row mapping (like capabilities' SYSTEM_TOOLS list):
 * tool prefixes do not name these modules (`read` lives in `tool-fs`), and static
 * source regex matches OpenAPI/test `name:` literals across packages. Keys match
 * row patchId or moduleName.
 */
const BUILTIN_MODULE_TOOLS = [
  { keys: ['tool-fs'], tools: ['read', 'write', 'edit', 'read_image'] },
  { keys: ['tool-fs-search'], tools: ['glob', 'grep'] },
  { keys: ['apply-patch'], tools: ['apply_patch'] },
  { keys: ['tool-bash'], tools: ['bash'] },
  { keys: ['tool-pwsh'], tools: ['pwsh'] },
  { keys: ['tool-web'], tools: ['web_search', 'web_fetch'] },
  { keys: ['tool-plugin-manager', 'plugin-manager', 'tools'], tools: ['plugin_manager'] },
  { keys: ['plugin-market'], tools: ['plugin_market'] },
  { keys: ['mcp-resources'], tools: ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] },
  { keys: ['tool-goal'], tools: ['get_goal', 'create_goal', 'update_goal'] },
  { keys: ['tool-jobs'], tools: ['job_list', 'job_output', 'job_kill'] },
  { keys: ['tool-schedule', 'schedule'], tools: ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'] },
  { keys: ['tool-ask-user', 'user-questions'], tools: ['ask_user_question'] },
  { keys: ['tool-present', 'present'], tools: ['present'] },
  { keys: ['tool-workflow'], tools: ['workflow'] },
  { keys: ['workspace-dependencies'], tools: ['load_workspace_dependencies'] },
  { keys: ['tool-subagent'], tools: ['subagent', 'list_subagent_models'] },
  { keys: ['tool-subagent-control'], tools: ['send_message', 'list_agents', 'wait_agent', 'interrupt_agent'] },
  { keys: ['tool-subagent-fork'], tools: ['subagent_fork'] },
  { keys: ['tool-agent-team'], tools: ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'] },
  { keys: ['tool-cordis', 'cordis-host-runner'], tools: ['cordis_inspect'] },
  { keys: ['worktree'], tools: ['enter_worktree', 'exit_worktree'] },
];

function toolTokensOf(name) {
  return tokensOf(String(name ?? '').replace(/^dsh_/i, ''));
}

export function stripInclude(id) {
  const s = String(id ?? '');
  return s.startsWith('include:') ? s.slice('include:'.length) : s;
}

export function tokensOf(name) {
  const s = String(name ?? '')
    .trim()
    .replace(/^@[^/]+\//, '')
    .replace(/^include[:-]/i, '')
    .replace(/^dsh[:-]/i, '');
  return s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function slugOf(name) {
  return tokensOf(name).join('-');
}

export function mcpServerOfTool(toolName) {
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return undefined;
  const rest = toolName.slice(5);
  const at = rest.indexOf('__');
  return at > 0 ? rest.slice(0, at) : undefined;
}

export function textOfMeta(meta, locale = 'zh') {
  const t = meta?.title;
  if (typeof t === 'string') return t;
  if (t && typeof t === 'object') return t[locale] || t.zh || t.en || '';
  return '';
}

function prefixMatchScore(valueTokens, aliasTokens) {
  if (!aliasTokens.length) return 0;
  if (aliasTokens.length === 1 && (BROAD_FIRST_TOKENS.has(aliasTokens[0]) || aliasTokens[0] === 'mcp')) return 0;
  for (let i = 0; i < aliasTokens.length; i += 1) {
    if (valueTokens[i] !== aliasTokens[i]) return 0;
  }
  return aliasTokens.length;
}

/** Unique longest leading-token match; ties between different owners return null (conservative unassigned). */
function pickByTokens(tokens, candidates) {
  let bestScore = 0;
  const winners = new Set();
  for (const candidate of candidates) {
    let score = 0;
    for (const alias of candidate.aliases) score = Math.max(score, prefixMatchScore(tokens, alias));
    if (score > bestScore) {
      bestScore = score;
      winners.clear();
      winners.add(candidate.id);
    } else if (score > 0 && score === bestScore) {
      winners.add(candidate.id);
    }
  }
  return winners.size === 1 ? [...winners][0] : null;
}

function makeObject(fields) {
  return {
    id: fields.id,
    kind: fields.kind,
    category: fields.category ?? 'plugin',
    title: fields.title ?? fields.id,
    subtitle: fields.subtitle ?? '',
    origin: fields.origin ?? 'user',
    globalEnabled: fields.globalEnabled !== false,
    globalNote: fields.globalNote ?? '',
    missing: fields.missing ?? false,
    tools: new Set(fields.tools ?? []),
    sections: new Set(fields.sections ?? []),
    contexts: new Set(fields.contexts ?? []),
    skills: new Set(fields.skills ?? []),
    skillItems: [],
    mcpServers: new Set(fields.mcpServers ?? []),
    aliases: [...new Set(fields.aliases ?? [])],
    extraChars: fields.extraChars ?? 0,
    rowIds: fields.rowIds ?? [],
    rowModules: fields.rowModules ?? [],
    skillMeta: fields.skillMeta,
  };
}

/**
 * `input`:
 * - bundles: [{ name, title, meta, availability, optional, official, enabled, rows: [{ rowId, moduleName, entryId }] }]
 * - rows: [{ rowId, moduleName, entryId, serverName?, config?, disabled, globalEnabled, title }]
 * - mcpServers: [{ name, statusState, configured }]
 * - tools: [{ name, chars, guidanceSection?, description? }]
 * - sections: [{ name, chars, preview?, complete? }]
 * - contexts: [{ name, chars, preview? }]
 * - skills: [{ name, description, provider, path?, resourceBasePath?, modelInvocable, userInvocable, source }]
 * - packages: [{ name, dir }]
 * - rowPackages: { [rowId]: dir }
 * - staticToolHits: { [toolName]: rowId | topId }
 * - store: normalised store
 */
export function buildPlan(input) {
  const store = input.store ?? { assignments: {}, links: {}, standaloneItems: [] };
  const assignments = store.assignments ?? {};
  const links = store.links ?? {};
  const standalone = new Set(store.standaloneItems ?? []);

  const objects = new Map();
  const bundleByRowId = new Map(); // non-core bundle rows -> bundle top id
  const allBundleRows = new Set();
  const bundlePackageDirs = [];

  for (const bundle of input.bundles ?? []) {
    for (const row of bundle.rows ?? []) {
      for (const rid of [row.rowId, stripInclude(row.entryId)].filter(Boolean)) allBundleRows.add(rid);
    }
    if (SELF_PACKAGES.has(bundle.name) || CORE_BUNDLES.has(bundle.name)) continue;
    if (bundle.availability !== 'profile' && bundle.optional !== true) continue;

    const id = `bundle:${bundle.name}`;
    const rowIds = [];
    for (const row of bundle.rows ?? []) {
      for (const rid of [row.rowId, stripInclude(row.entryId)].filter(Boolean)) {
        bundleByRowId.set(rid, id);
        if (!rowIds.includes(rid)) rowIds.push(rid);
      }
    }
    const title = bundle.title || textOfMeta(bundle.meta) || bundle.name;
    objects.set(id, makeObject({
      id,
      kind: 'bundle',
      category: 'plugin',
      title,
      subtitle: bundle.name,
      origin: bundle.availability === 'profile' ? 'user' : 'official',
      globalEnabled: bundle.enabled !== false,
      aliases: [...new Set([bundle.name, ...rowIds])],
      rowIds,
    }));
    const pkgDir = (input.packages ?? []).find((p) => p.name === bundle.name)?.dir;
    if (pkgDir) bundlePackageDirs.push({ topId: id, dir: pkgDir });
  }

  // Non-bundle rows become built-in capability modules (inside core bundles) or loose profile plugin rows.
  for (const row of input.rows ?? []) {
    const rowId = row.rowId;
    if (!rowId || row.moduleName === MCP_CLIENT_PKG || SELF_ROWS.has(rowId)) continue;
    const bundleId = bundleByRowId.get(rowId);
    if (bundleId) {
      const obj = objects.get(bundleId);
      if (!obj.rowIds.includes(rowId)) obj.rowIds.push(rowId);
      if (!obj.aliases.includes(rowId)) obj.aliases.push(rowId);
      if (row.moduleName && !obj.rowModules.includes(row.moduleName)) obj.rowModules.push(row.moduleName);
      continue;
    }

    const kind = allBundleRows.has(rowId) ? 'builtin' : 'row';
    const id = `${kind}:${rowId}`;
    if (!objects.has(id)) {
      objects.set(id, makeObject({
        id,
        kind,
        category: 'builtin',
        title: row.title || builtinTitle(rowId) || rowId,
        subtitle: row.moduleName && row.moduleName !== rowId ? row.moduleName : rowId,
        origin: 'builtin',
        globalEnabled: row.globalEnabled !== false && !row.disabled,
        aliases: [rowId, row.moduleName].filter(Boolean),
        rowIds: [rowId],
        rowModules: row.moduleName ? [row.moduleName] : [],
      }));
    }
  }

  // --- MCP servers ---
  const mcpByName = new Map();
  const addMcpName = (name, extra = {}) => {
    if (!name) return null;
    if (!mcpByName.has(name)) {
      mcpByName.set(name, { name, tools: new Set(), statusState: 'unknown', globalEnabled: true, configRowIds: [], chars: 0 });
    }
    const entry = mcpByName.get(name);
    if (extra.statusState) entry.statusState = extra.statusState;
    if (extra.globalEnabled === false) entry.globalEnabled = false;
    if (extra.rowId && !entry.configRowIds.includes(extra.rowId)) entry.configRowIds.push(extra.rowId);
    return entry;
  };

  for (const mcp of input.mcpServers ?? []) {
    addMcpName(mcp.name, { statusState: mcp.statusState, globalEnabled: mcp.statusState !== 'disabled' });
  }
  for (const row of input.rows ?? []) {
    if (row.moduleName !== MCP_CLIENT_PKG && !row.serverName) continue;
    const serverName = row.serverName || row.config?.serverName;
    if (!serverName) continue;
    addMcpName(serverName, { rowId: row.rowId, globalEnabled: row.globalEnabled !== false && !row.disabled });
  }
  for (const tool of input.tools ?? []) {
    const server = mcpServerOfTool(tool.name);
    if (!server) continue;
    addMcpName(server).tools.add(tool.name);
  }

  const mcpSectionNames = new Set();
  for (const server of mcpByName.values()) {
    const manual = links[`mcp:${server.name}`];
    let ownerBundleId = manual && manual.startsWith('bundle:') && objects.has(manual) ? manual : null;
    if (!manual) {
      for (const rowId of server.configRowIds) {
        const bundleId = bundleByRowId.get(rowId);
        if (bundleId) {
          ownerBundleId = bundleId;
          break;
        }
      }
    }
    const ownSections = [`mcp:${server.name}`, `mcp:${server.name}:tools`];
    for (const s of ownSections) mcpSectionNames.add(s);
    server.tools.add(`mcp__${server.name}__load_tools`);

    if (ownerBundleId && objects.has(ownerBundleId)) {
      const bundle = objects.get(ownerBundleId);
      for (const t of server.tools) bundle.tools.add(t);
      for (const s of ownSections) bundle.sections.add(s);
      bundle.mcpServers.add(server.name);
      for (const rid of server.configRowIds) bundle.aliases.push(rid);
      bundle.aliases.push(server.name, `mcp-${server.name}`);
      continue;
    }

    const id = `mcp:${server.name}`;
    const disabledAtSource = !server.globalEnabled || server.statusState === 'disabled';
    objects.set(id, makeObject({
      id,
      kind: 'mcp',
      category: 'mcp',
      title: server.name,
      subtitle: `MCP 服务器 · ${statusLabel(server.statusState)}`,
      origin: 'mcp',
      globalEnabled: !disabledAtSource,
      globalNote: disabledAtSource ? '来源全局已停用，当前暂不生效；全局恢复后按本地开关状态生效' : '',
      tools: [...server.tools],
      sections: ownSections,
      mcpServers: [server.name],
      aliases: [server.name, `mcp-${server.name}`, ...server.configRowIds],
    }));
  }

  // --- Skills ---
  const ownerLookup = createSkillOwnerLookup(objects, bundlePackageDirs, input.rowPackages ?? {});
  const skillSummaries = new Map();
  const skillOwnerByName = {};
  for (const skill of input.skills ?? []) {
    if (!skill?.name || skillSummaries.has(skill.name)) continue;
    skillSummaries.set(skill.name, skill);
  }

  for (const skill of skillSummaries.values()) {
    const manual = links[`skill:${skill.name}`];
    let ownerId = null;
    const autoOwnerId = findSkillOwner(skill, ownerLookup);
    skillOwnerByName[skill.name] = manual && manual.startsWith('bundle:') ? manual : autoOwnerId;
    if (manual && manual.startsWith('bundle:') && objects.has(manual)) ownerId = manual;
    else if (manual !== 'independent') ownerId = autoOwnerId;

    const sourceDisabled = skill.modelInvocable === false && skill.userInvocable === false;
    const skillChars = (skill.description?.length ?? 0) + skill.name.length + 30;
    if (ownerId && objects.has(ownerId)) {
      const owner = objects.get(ownerId);
      owner.skills.add(skill.name);
      owner.extraChars += skillChars;
      owner.skillItems.push({
        name: skill.name,
        description: skill.description ?? '',
        chars: skillChars,
        globalEnabled: !sourceDisabled,
        globalNote: sourceDisabled ? '已在技能来源（如技能管理器）中全局停用' : '',
      });
      continue;
    }

    const id = `skill:${skill.name}`;
    objects.set(id, makeObject({
      id,
      kind: 'skill',
      category: 'skill',
      title: skill.name,
      subtitle: skill.description || skill.source || '',
      origin: 'skill',
      globalEnabled: !sourceDisabled,
      globalNote: sourceDisabled ? '已在技能来源（如技能管理器）中全局停用' : '',
      skills: [skill.name],
      extraChars: skillChars,
      skillMeta: {
        provider: skill.provider ?? '',
        description: skill.description ?? '',
        path: skill.path ?? skill.resourceBasePath ?? '',
        modelInvocable: skill.modelInvocable !== false,
        userInvocable: skill.userInvocable !== false,
      },
    }));
  }

  // --- Tools, sections, contexts attribution ---
  const pluginOwners = [...objects.values()].filter((o) => isOwnerTopId(o.id));
  const aliasCandidates = pluginOwners.map((obj) => ({ id: obj.id, aliases: buildAliases(obj) }));
  const toolMap = new Map((input.tools ?? []).map((t) => [t.name, t]));
  const toolOwnerByName = new Map();

  // Explicit built-in module ownership first (only targets modules actually present in `objects`).
  const rowList = input.rows ?? [];
  for (const rule of BUILTIN_MODULE_TOOLS) {
    for (const toolName of rule.tools) {
      if (toolOwnerByName.has(toolName) || assignments[itemIdOf('tool', toolName)] || standalone.has(itemIdOf('tool', toolName))) continue;
      for (const key of rule.keys) {
        const matchingRow = rowList.find((r) => r.rowId === key)
          ?? rowList.find((r) => String(r.moduleName ?? '') === key || String(r.moduleName ?? '') === `@deepseek-ai/dsh-${key}`);
        if (!matchingRow) continue;
        const candidateIds = [`builtin:${matchingRow.rowId}`, `row:${matchingRow.rowId}`];
        const foundId = candidateIds.find((id) => objects.has(id));
        if (foundId) {
          toolOwnerByName.set(toolName, foundId);
          break;
        }
      }
    }
  }

  for (const tool of input.tools ?? []) {
    if (!tool?.name || mcpServerOfTool(tool.name) || standalone.has(itemIdOf('tool', tool.name))) continue;
    const manual = assignments[itemIdOf('tool', tool.name)];
    if (manual) {
      if (manual !== 'none' && objects.has(manual) && isOwnerTopId(manual)) toolOwnerByName.set(tool.name, manual);
      continue;
    }
    if (toolOwnerByName.has(tool.name)) continue;
    const byName = pickByTokens(toolTokensOf(tool.name), aliasCandidates);
    if (byName) toolOwnerByName.set(tool.name, byName);
  }

  for (const [name, hit] of Object.entries(input.staticToolHits ?? {})) {
    if (toolOwnerByName.has(name) || assignments[itemIdOf('tool', name)] || standalone.has(itemIdOf('tool', name))) continue;
    const ownerId = resolveStaticHit(hit, objects, input.rows ?? []);
    if (ownerId) toolOwnerByName.set(name, ownerId);
  }

  const sectionMap = new Map((input.sections ?? []).map((s) => [s.name, s]));
  const sectionOwnerByName = new Map();
  const protectedSections = [];
  const guidanceToTools = new Map();
  for (const tool of input.tools ?? []) {
    if (!tool.guidanceSection) continue;
    if (!guidanceToTools.has(tool.guidanceSection)) guidanceToTools.set(tool.guidanceSection, new Set());
    guidanceToTools.get(tool.guidanceSection).add(tool.name);
  }

  const nsOwners = buildNamespaceOwners(pluginOwners);

  for (const section of input.sections ?? []) {
    if (!section?.name || mcpSectionNames.has(section.name)) continue;
    if (section.name === 'mcp-resource-servers' || section.complete === true) {
      protectedSections.push(section.name);
      continue;
    }
    if (standalone.has(itemIdOf('section', section.name))) continue;
    const manual = assignments[itemIdOf('section', section.name)];
    if (manual) {
      if (manual !== 'none' && objects.has(manual) && isOwnerTopId(manual)) sectionOwnerByName.set(section.name, manual);
      continue;
    }

    let ownerId = null;
    const viaGuidanceTools = guidanceToTools.get(section.name);
    if (viaGuidanceTools) {
      const owners = new Set();
      for (const t of viaGuidanceTools) if (toolOwnerByName.has(t)) owners.add(toolOwnerByName.get(t));
      if (owners.size === 1) ownerId = [...owners][0];
    }
    if (!ownerId && section.name.startsWith('tool:')) {
      const suffix = section.name.slice(5);
      if (toolOwnerByName.has(suffix)) ownerId = toolOwnerByName.get(suffix);
      if (!ownerId) ownerId = pickByTokens(toolTokensOf(suffix), aliasCandidates);
    }
    if (!ownerId) {
      const colon = section.name.indexOf(':');
      if (colon > 0) {
        const ns = section.name.slice(0, colon);
        ownerId = nsOwners.get(ns) ?? nsOwners.get(slugOf(ns)) ?? null;
      }
    }
    if (!ownerId) ownerId = pickByTokens(tokensOf(section.name), aliasCandidates);
    if (ownerId) sectionOwnerByName.set(section.name, ownerId);
  }

  // Unowned tools with custom guidance section inherit that section's owner.
  for (const tool of input.tools ?? []) {
    if (!tool?.name || mcpServerOfTool(tool.name) || toolOwnerByName.has(tool.name)) continue;
    if (assignments[itemIdOf('tool', tool.name)] || standalone.has(itemIdOf('tool', tool.name))) continue;
    const secOwner = tool.guidanceSection ? sectionOwnerByName.get(tool.guidanceSection) : null;
    if (secOwner) toolOwnerByName.set(tool.name, secOwner);
  }

  const contextMap = new Map((input.contexts ?? []).map((c) => [c.name, c]));
  const contextOwnerByName = new Map();
  for (const context of input.contexts ?? []) {
    if (!context?.name || isProtectedContext(context.name) || standalone.has(itemIdOf('context', context.name))) continue;
    const manual = assignments[itemIdOf('context', context.name)];
    if (manual) {
      if (manual !== 'none' && objects.has(manual) && isOwnerTopId(manual)) contextOwnerByName.set(context.name, manual);
      continue;
    }
    let ownerId = null;
    const colon = context.name.indexOf(':');
    if (colon > 0) {
      const ns = context.name.slice(0, colon);
      ownerId = nsOwners.get(ns) ?? nsOwners.get(slugOf(ns)) ?? null;
    }
    if (!ownerId) ownerId = pickByTokens(tokensOf(context.name), aliasCandidates);
    if (ownerId) contextOwnerByName.set(context.name, ownerId);
  }

  for (const [name, ownerId] of toolOwnerByName) objects.get(ownerId)?.tools.add(name);
  for (const [name, ownerId] of sectionOwnerByName) objects.get(ownerId)?.sections.add(name);
  for (const [name, ownerId] of contextOwnerByName) objects.get(ownerId)?.contexts.add(name);

  // Standalone context items are top-level objects; synthesise into map before serialising counts/chars.
  const protectedSectionSet = new Set(protectedSections);
  for (const id of standalone) {
    const parsed = parseItemId(id);
    if (!parsed) continue;
    if (parsed.kind === 'section' && (protectedSectionSet.has(parsed.name) || sectionMap.get(parsed.name)?.complete === true)) continue;
    if (parsed.kind === 'context' && isProtectedContext(parsed.name)) continue;
    if (parsed.kind === 'tool' && (RESERVED_TOOLS.has(parsed.name) || mcpServerOfTool(parsed.name))) continue;
    objects.set(id, makeObject({
      id,
      kind: 'item',
      category: 'other',
      title: parsed.name,
      subtitle: `独立${parsed.kind === 'tool' ? '工具' : parsed.kind === 'section' ? '提示词段' : '上下文'}`,
      origin: 'standalone',
      globalEnabled: true,
      tools: parsed.kind === 'tool' ? [parsed.name] : [],
      sections: parsed.kind === 'section' ? [parsed.name] : [],
      contexts: parsed.kind === 'context' ? [parsed.name] : [],
    }));
  }

  const list = [];
  const unassigned = { tools: [], sections: [], contexts: [] };

  for (const obj of objects.values()) {
    const tools = [...obj.tools].sort();
    const sections = [...obj.sections].sort();
    const contexts = [...obj.contexts].sort();
    const skills = [...obj.skills].sort();
    const mcpServers = [...obj.mcpServers].sort();

    const hasAssignmentTarget = Object.values(assignments).some((target) => target === obj.id);
    if (isOwnerTopId(obj.id) && tools.length + sections.length + contexts.length + skills.length + mcpServers.length === 0 && !hasAssignmentTarget) {
      continue;
    }

    let chars = obj.extraChars;
    for (const t of tools) chars += toolMap.get(t)?.chars ?? 0;
    for (const s of sections) chars += sectionMap.get(s)?.chars ?? 0;
    for (const c of contexts) chars += contextMap.get(c)?.chars ?? 0;

    const entry = {
      id: obj.id,
      kind: obj.kind,
      category: obj.category,
      title: obj.title,
      subtitle: obj.subtitle,
      origin: obj.origin,
      globalEnabled: obj.globalEnabled,
      globalNote: obj.globalNote || (obj.globalEnabled ? '' : '来源全局已停用，当前暂不生效；全局恢复后按本地开关状态生效'),
      missing: false,
      tools,
      sections,
      contexts,
      skills,
      mcpServers,
      aliases: [...new Set(obj.aliases)],
      counts: { tools: tools.length, sections: sections.length, contexts: contexts.length, skills: skills.length, mcpServers: mcpServers.length },
      chars,
    };
    if (obj.skillMeta) entry.skillMeta = obj.skillMeta;
    if (obj.skillItems.length) entry.skillItems = [...obj.skillItems].sort((a, b) => a.name.localeCompare(b.name));
    list.push(entry);
  }

  for (const tool of input.tools ?? []) {
    if (!tool?.name || RESERVED_TOOLS.has(tool.name) || mcpServerOfTool(tool.name) || toolOwnerByName.has(tool.name) || standalone.has(itemIdOf('tool', tool.name)) || assignments[itemIdOf('tool', tool.name)]) continue;
    unassigned.tools.push({ id: itemIdOf('tool', tool.name), name: tool.name, chars: tool.chars ?? 0, preview: tool.description ?? '' });
  }
  for (const section of input.sections ?? []) {
    if (!section?.name || sectionOwnerByName.has(section.name) || mcpSectionNames.has(section.name) || section.name === 'mcp-resource-servers' || section.complete === true || assignments[itemIdOf('section', section.name)]) continue;
    if (!standalone.has(itemIdOf('section', section.name))) {
      unassigned.sections.push({ id: itemIdOf('section', section.name), name: section.name, chars: section.chars ?? 0, preview: section.preview ?? '' });
    }
  }
  for (const context of input.contexts ?? []) {
    if (!context?.name || contextOwnerByName.has(context.name) || isProtectedContext(context.name) || standalone.has(itemIdOf('context', context.name)) || assignments[itemIdOf('context', context.name)]) continue;
    unassigned.contexts.push({ id: itemIdOf('context', context.name), name: context.name, chars: context.chars ?? 0, preview: context.preview ?? '' });
  }

  list.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  unassigned.tools.sort((a, b) => a.name.localeCompare(b.name));
  unassigned.sections.sort((a, b) => a.name.localeCompare(b.name));
  unassigned.contexts.sort((a, b) => a.name.localeCompare(b.name));

  return {
    objects: list,
    unassigned,
    protectedSections,
    mcpAllServers: [...mcpByName.keys()].sort(),
    toolChars: Object.fromEntries([...toolMap.entries()].map(([k, v]) => [k, v.chars ?? 0])),
    skillOwnerByName,
  };
}

function buildAliases(obj) {
  const raw = [...obj.aliases, ...(obj.rowIds ?? [])];
  const aliases = [];
  for (const entry of raw) {
    const t = tokensOf(entry);
    if (t.length) aliases.push(t);
    if (t[0] === 'tool' && t.length > 1 && !BROAD_FIRST_TOKENS.has(t[1])) aliases.push(t.slice(1));
    if (t.length >= 2) {
      const last = t[t.length - 1];
      if (last.length >= 4 && !BROAD_FIRST_TOKENS.has(last)) aliases.push([last]);
    }
    if (t.length >= 2 && t[0].length >= 4 && !BROAD_FIRST_TOKENS.has(t[0])) aliases.push([t[0]]);
  }
  return aliases;
}

function buildNamespaceOwners(pluginOwners) {
  const map = new Map();
  const ambiguous = new Set();
  const add = (key, id) => {
    if (!key || GENERIC_ONE_TOKEN.has(key)) return;
    if (ambiguous.has(key)) return;
    if (map.has(key) && map.get(key) !== id) {
      map.delete(key);
      ambiguous.add(key);
      return;
    }
    map.set(key, id);
  };

  for (const obj of pluginOwners) {
    for (const legacy of obj.aliases) {
      add(slugOf(legacy), obj.id);
      const t = tokensOf(legacy);
      if (t[0] && t[0].length >= 4) add(t[0], obj.id);
    }
  }
  return map;
}

function createSkillOwnerLookup(objects, bundlePackageDirs, rowPackages) {
  const prepareDirs = (list) => list.filter((d) => d.dir).map(({ topId, dir }) => {
    const norm = normaliseDir(dir);
    return { topId, norm, len: norm.length };
  });
  const rowDirs = [];
  for (const obj of objects.values()) {
    if (!isOwnerTopId(obj.id)) continue;
    for (const rid of obj.rowIds) {
      if (rowPackages[rid]) rowDirs.push({ topId: obj.id, dir: rowPackages[rid] });
    }
  }

  const exactByProvider = new Map();
  const addExact = (prov, id) => {
    if (!prov) return;
    if (!exactByProvider.has(prov)) exactByProvider.set(prov, new Set());
    exactByProvider.get(prov).add(id);
  };
  const bundles = [];
  for (const obj of objects.values()) {
    if (obj.kind === 'bundle') {
      const shortPkg = shortPackageName(obj.id.slice('bundle:'.length));
      bundles.push({ id: obj.id, shortPkg, basePkg: shortPkg.replace(/^dsh-/, ''), safe: isSafeSkillPrefix(shortPkg) });
    }
    if (!isOwnerTopId(obj.id)) continue;
    for (const r of obj.rowIds) {
      const key = String(r).toLowerCase();
      addExact(key, obj.id);
    }
    for (const m of obj.rowModules) {
      const shortMod = shortPackageName(m);
      const baseMod = shortMod.replace(/^dsh-/, '');
      // Official skill packages named dsh-skill-X register provider dsh-X (e.g. dsh-skill-office -> dsh-office).
      const skillAlias = shortMod.startsWith('dsh-skill-') ? `dsh-${shortMod.slice('dsh-skill-'.length)}` : '';
      if (isSafeSkillPrefix(shortMod)) addExact(shortMod, obj.id);
      if (isSafeSkillPrefix(baseMod)) addExact(baseMod, obj.id);
      if (skillAlias) addExact(skillAlias, obj.id);
    }
  }
  return {
    bundleDirs: prepareDirs(bundlePackageDirs),
    rowDirs: prepareDirs(rowDirs),
    exactByProvider,
    bundles,
  };
}

function findSkillOwner(skill, lookup) {
  const paths = [skill.path, skill.resourceBasePath].filter(Boolean).map((p) => normaliseDir(p));
  // Different owners sharing one package directory (e.g. preset rows pointing at
  // the same module) cannot be told apart by path; ties stay unowned.
  const deepestOwners = (candidates) => {
    let bestLen = -1;
    const owners = new Set();
    for (const { topId, norm, len } of candidates) {
      if (len < bestLen || !paths.some((p) => p && (p === norm || p.startsWith(norm.endsWith('/') ? norm : `${norm}/`)))) continue;
      if (len > bestLen) {
        bestLen = len;
        owners.clear();
      }
      owners.add(topId);
    }
    return owners;
  };
  const byBundleDir = deepestOwners(lookup.bundleDirs);
  if (byBundleDir.size === 1) return [...byBundleDir][0];
  const byRowDir = deepestOwners(lookup.rowDirs);
  if (byRowDir.size === 1) return [...byRowDir][0];
  if (byBundleDir.size > 1 || byRowDir.size > 1) return null;

  const prov = String(skill.provider ?? '').trim().toLowerCase();
  if (!prov || prov === 'dsh' || GENERIC_SKILL_PROVIDERS.has(prov)) return null;

  const exactIds = lookup.exactByProvider.get(prov);
  if (exactIds?.size > 1) return null;
  if (exactIds?.size === 1) return [...exactIds][0];

  // Provider prefix against bundle short names (e.g. unity-plugin-upstream -> @opdsh/unity-plugin).
  // Never prefix-match bare 'dsh' (package '@next-ai-drawio/dsh' would otherwise swallow all dsh-* built-in providers).
  const prefixIds = new Set();
  for (const b of lookup.bundles) {
    if (
      (prov === b.shortPkg && b.safe)
      || (prov === b.basePkg && isSafeSkillPrefix(b.basePkg))
      || (b.safe && prov.startsWith(`${b.shortPkg}-`))
    ) {
      prefixIds.add(b.id);
    }
  }
  if (prefixIds.size === 1) return [...prefixIds][0];
  return null;
}

function isSafeSkillPrefix(value) {
  return typeof value === 'string' && value.length >= 4 && !BROAD_FIRST_TOKENS.has(value) && value !== 'mcp' && value !== 'model';
}

function shortPackageName(name) {
  return String(name ?? '').replace(/^@[^/]+\//, '').toLowerCase();
}

function resolveStaticHit(hit, objects, rows) {
  if (!hit) return null;
  if (objects.has(hit)) return hit;
  for (const obj of objects.values()) {
    if (obj.aliases.includes(hit) || (obj.rowIds && obj.rowIds.includes(hit))) return obj.id;
  }
  for (const row of rows) {
    if (row.rowId === hit || row.moduleName === hit) {
      for (const obj of objects.values()) if (obj.aliases.includes(row.rowId)) return obj.id;
    }
  }
  return null;
}

function builtinTitle(rowId) {
  const known = {
    'tool-web': '网页搜索与抓取',
    web: '网页搜索与抓取',
    'tool-bash': 'Bash 终端工具',
    'tool-pwsh': 'PowerShell 终端工具',
    'tool-fs': '文件读写工具',
    'tool-fs-search': '文件搜索工具',
    subagent: '子代理基础',
    'tool-subagent': '子代理调用工具',
    'tool-subagent-fork': '子代理分叉工具',
    'tool-subagent-control': '子代理通信控制',
    'agent-team': '智能体团队',
    'tool-agent-team': '智能体团队工具',
    'skill-office': 'Office 文档技能',
    'office-kit': 'Office 文档工具',
    'skill-badge': 'DSH 徽章技能',
  };
  return known[rowId] ?? '';
}

function statusLabel(state) {
  const map = {
    connected: '已连接',
    connecting: '连接中',
    reconnecting: '重连中',
    failed: '连接失败',
    closed: '未连接',
    disabled: '全局已停用',
    'waiting-authorization': '待授权',
    'waiting-credentials': '待凭证',
    unknown: '状态未知',
  };
  return map[state] ?? state;
}
