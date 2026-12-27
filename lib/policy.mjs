/**
 * Pure policy and state-transition core for dsh-focused-workspaces.
 *
 * No Cordis, no Node fs, no clock: runs identically in the Host process, in
 * unit tests, and inlined inside the browser bundle. Custom identifiers use
 * British spelling (normalise*, serialise*) per workspace rules.
 */

export const STORE_VERSION = 1;

/** User-supplied input failed validation (HTTP 400), distinct from unexpected runtime faults (500). */
function inputError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

/** Tools that must never be hidden by workspace rules. */
export const RESERVED_TOOLS = new Set(['run_code', 'focused_workspaces']);

/** Shared prompt sections that must never be switched or blanked as a whole. */
export const PROTECTED_SECTION_NAMES = new Set(['mcp-resource-servers']);

/** Contexts whose required runtime facts DSH itself restores on admission. */
export const PROTECTED_CONTEXTS = new Set([
  'working-directory:current',
  'tool-exec-host:current',
  'subagent:identity',
  'timeline:state',
  'timeline:maintenance',
]);

/** Required runtime contexts (including per-integration `<name>:cli`) are never filterable. */
export function isProtectedContext(name) {
  return PROTECTED_CONTEXTS.has(name) || (typeof name === 'string' && name.endsWith(':cli'));
}

const TOP_ID_RE = /^(?:bundle|builtin|row|mcp|skill):.+$|^item:(?:tool|section|context):.+$/;
const ITEM_ID_RE = /^item:(?:tool|section|context):.+$/;
const OWNER_ID_RE = /^(?:bundle|builtin|row):.+$/;
const PROTECTED_ITEM_IDS = new Set(['item:section:mcp-resource-servers']);

function isStorableTopId(value) {
  return isTopId(value) && !PROTECTED_ITEM_IDS.has(value);
}

export function isTopId(value) {
  return typeof value === 'string' && TOP_ID_RE.test(value);
}

export function isItemId(value) {
  return typeof value === 'string' && ITEM_ID_RE.test(value);
}

/** Only plugin-like top objects (bundles, built-in modules, loose plugin rows) own tools/sections/contexts. */
export function isOwnerTopId(value) {
  return typeof value === 'string' && OWNER_ID_RE.test(value);
}

export function itemIdOf(kind, name) {
  return `item:${kind}:${name}`;
}

export function parseItemId(id) {
  const match = /^item:(tool|section|context):(.+)$/.exec(String(id ?? ''));
  return match ? { kind: match[1], name: match[2] } : null;
}

const normalisedDirCache = new Map();

/** Canonical directory key: forward slashes, collapsed, no trailing slash, lowercase. */
export function normaliseDir(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return '';
  const hit = normalisedDirCache.get(raw);
  if (hit !== undefined) return hit;
  let value = raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (value.length > 1) value = value.replace(/\/+$/, '');
  if (/^[a-z]:$/i.test(value)) value = value + '/';
  value = value.toLowerCase();
  if (normalisedDirCache.size >= 1024) normalisedDirCache.clear();
  normalisedDirCache.set(raw, value);
  return value;
}

export function isAncestorDir(ancestor, target) {
  const a = normaliseDir(ancestor);
  const b = normaliseDir(target);
  if (!a || !b) return false;
  if (a === b) return true;
  const prefix = a.endsWith('/') ? a : `${a}/`;
  return b.startsWith(prefix);
}

/** Deepest configured directory key that is an ancestor of (or equal to) cwd. */
export function pickDir(cwd, keys) {
  const target = normaliseDir(cwd);
  if (!target) return '';
  let best = '';
  for (const raw of keys ?? []) {
    const key = normaliseDir(raw);
    if (!key || !isAncestorDir(key, target)) continue;
    if (key.length > best.length || (key.length === best.length && key < best)) best = key;
  }
  return best;
}

function uniqueSorted(list, predicate = () => true) {
  const out = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item === 'string' && item.trim() && predicate(item.trim())) out.add(item.trim());
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

export function emptyStore() {
  return {
    version: STORE_VERSION,
    revision: 1,
    settings: { agentTool: true },
    rules: {},
    presets: [],
    groups: [],
    standaloneItems: [],
    assignments: {},
    links: {},
  };
}

/**
 * Field-isolated validation. When `issues` is supplied, every lossy drop or repair is
 * reported so the Host store can lock writes instead of persisting a normalised subset.
 */
export function normaliseStore(raw, issues) {
  const issue = (message) => { if (Array.isArray(issues)) issues.push(message); };
  const out = emptyStore();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    issue('配置根必须是对象');
    return out;
  }
  if (raw.version !== STORE_VERSION) issue(`不支持的配置版本：${String(raw.version)}`);
  const topKeys = new Set(['version', 'revision', 'settings', 'rules', 'presets', 'groups', 'standaloneItems', 'assignments', 'links']);
  for (const key of Object.keys(raw)) if (!topKeys.has(key)) issue(`存在未知顶层字段：${key}`);
  if (raw.revision !== undefined && !(typeof raw.revision === 'number' && Number.isSafeInteger(raw.revision) && raw.revision >= 1)) {
    issue('revision 格式不合法');
  } else if (typeof raw.revision === 'number') {
    out.revision = raw.revision;
  }
  if (raw.settings !== undefined && (!raw.settings || typeof raw.settings !== 'object' || Array.isArray(raw.settings))) {
    issue('settings 格式不合法');
  } else if (raw.settings && typeof raw.settings === 'object') {
    for (const key of Object.keys(raw.settings)) if (key !== 'agentTool') issue(`settings 中存在未知字段：${key}`);
    if (raw.settings.agentTool !== undefined && typeof raw.settings.agentTool !== 'boolean') issue('settings.agentTool 格式不合法');
    else if (typeof raw.settings.agentTool === 'boolean') out.settings.agentTool = raw.settings.agentTool;
  }

  if (raw.presets !== undefined && !Array.isArray(raw.presets)) issue('presets 格式不合法');
  if (Array.isArray(raw.presets)) {
    const seen = new Set();
    for (const entry of raw.presets) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
        issue('预设有格式不合法的条目');
        continue;
      }
      const id = entry.id.trim();
      if (seen.has(id)) {
        issue(`预设 id 重复：${id}`);
        continue;
      }
      seen.add(id);
      const presetKeys = new Set(['id', 'name', 'disabledIds']);
      for (const key of Object.keys(entry)) if (!presetKeys.has(key)) issue(`预设“${id}”存在未知字段：${key}`);
      if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name.trim())) issue(`预设“${id}”的名称不合法`);
      if (entry.disabledIds !== undefined && !Array.isArray(entry.disabledIds)) issue(`预设“${id}”的 disabledIds 格式不合法`);
      for (const item of Array.isArray(entry.disabledIds) ? entry.disabledIds : []) {
        if (typeof item !== 'string' || !isStorableTopId(item.trim())) issue(`预设“${id}”含有不合法的禁用项`);
      }
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
      out.presets.push({ id, name, disabledIds: uniqueSorted(entry.disabledIds, isStorableTopId) });
    }
  }

  const presetIds = new Set(out.presets.map((p) => p.id));
  if (raw.rules !== undefined && (!raw.rules || typeof raw.rules !== 'object' || Array.isArray(raw.rules))) issue('rules 格式不合法');
  if (raw.rules && typeof raw.rules === 'object' && !Array.isArray(raw.rules)) {
    const seenKeys = new Set();
    for (const [rawKey, entry] of Object.entries(raw.rules)) {
      const key = normaliseDir(rawKey);
      if (!key || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
        issue('工作区规则有格式不合法的条目');
        continue;
      }
      if (seenKeys.has(key)) {
        issue(`多个规则键指向同一目录：${key}`);
        continue;
      }
      seenKeys.add(key);
      if (entry.kind === 'preset' && typeof entry.presetId === 'string') {
        for (const field of Object.keys(entry)) if (field !== 'kind' && field !== 'presetId') issue(`规则“${key}”存在未知字段：${field}`);
        if (!presetIds.has(entry.presetId)) issue(`规则“${key}”引用了不存在的预设`);
        out.rules[key] = presetIds.has(entry.presetId)
          ? { kind: 'preset', presetId: entry.presetId }
          : { kind: 'custom', disabledIds: [] };
      } else if (entry.kind === 'custom') {
        for (const field of Object.keys(entry)) if (field !== 'kind' && field !== 'disabledIds') issue(`规则“${key}”存在未知字段：${field}`);
        if (!Array.isArray(entry.disabledIds)) issue(`规则“${key}”的 disabledIds 格式不合法`);
        for (const item of Array.isArray(entry.disabledIds) ? entry.disabledIds : []) {
          if (typeof item !== 'string' || !isStorableTopId(item.trim())) issue(`规则“${key}”含有不合法的禁用项`);
        }
        out.rules[key] = { kind: 'custom', disabledIds: uniqueSorted(entry.disabledIds, isStorableTopId) };
      } else {
        issue(`规则“${key}”格式不合法`);
      }
    }
  }

  if (raw.groups !== undefined && !Array.isArray(raw.groups)) issue('groups 格式不合法');
  if (Array.isArray(raw.groups)) {
    const seen = new Set();
    const memberOwner = new Set();
    raw.groups.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
        issue('分组有格式不合法的条目');
        return;
      }
      const id = entry.id.trim();
      if (seen.has(id)) {
        issue(`分组 id 重复：${id}`);
        return;
      }
      seen.add(id);
      const groupKeys = new Set(['id', 'name', 'memberIds', 'order']);
      for (const key of Object.keys(entry)) if (!groupKeys.has(key)) issue(`分组“${id}”存在未知字段：${key}`);
      if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name.trim())) issue(`分组“${id}”的名称不合法`);
      if (entry.memberIds !== undefined && !Array.isArray(entry.memberIds)) issue(`分组“${id}”的 memberIds 格式不合法`);
      for (const item of Array.isArray(entry.memberIds) ? entry.memberIds : []) {
        if (typeof item !== 'string' || !isStorableTopId(item.trim())) issue(`分组“${id}”含有不合法的成员`);
      }
      if (entry.order !== undefined && !(typeof entry.order === 'number' && Number.isFinite(entry.order))) issue(`分组“${id}”的排序值不合法`);
      const memberIds = uniqueSorted(entry.memberIds, isStorableTopId).filter((member) => {
        // Single custom-group membership per top object (first group wins on read).
        if (memberOwner.has(member)) {
          issue(`成员“${member}”同时出现在多个分组`);
          return false;
        }
        memberOwner.add(member);
        return true;
      });
      const order = typeof entry.order === 'number' && Number.isFinite(entry.order) ? entry.order : (index + 1) * 100;
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
      out.groups.push({ id, name, memberIds, order });
    });
    out.groups.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  if (raw.standaloneItems !== undefined && !Array.isArray(raw.standaloneItems)) issue('standaloneItems 格式不合法');
  for (const item of Array.isArray(raw.standaloneItems) ? raw.standaloneItems : []) {
    if (typeof item !== 'string' || !isItemId(item.trim()) || PROTECTED_ITEM_IDS.has(item.trim())) issue('standaloneItems 含有不合法的成员');
  }
  out.standaloneItems = uniqueSorted(raw.standaloneItems, isItemId).filter((id) => !PROTECTED_ITEM_IDS.has(id));

  if (raw.assignments !== undefined && (!raw.assignments || typeof raw.assignments !== 'object' || Array.isArray(raw.assignments))) issue('assignments 格式不合法');
  if (raw.assignments && typeof raw.assignments === 'object' && !Array.isArray(raw.assignments)) {
    for (const [key, value] of Object.entries(raw.assignments)) {
      if (!isItemId(key) || typeof value !== 'string' || !(value === 'none' || isOwnerTopId(value))) {
        issue('assignments 含有不合法的归属记录');
        continue;
      }
      out.assignments[key] = value;
    }
  }

  if (raw.links !== undefined && (!raw.links || typeof raw.links !== 'object' || Array.isArray(raw.links))) issue('links 格式不合法');
  if (raw.links && typeof raw.links === 'object' && !Array.isArray(raw.links)) {
    for (const [key, value] of Object.entries(raw.links)) {
      if (typeof key !== 'string' || typeof value !== 'string'
        || !/^(mcp|skill):.+$/.test(key) || !(value === 'independent' || value.startsWith('bundle:'))) {
        issue('links 含有不合法的关联记录');
        continue;
      }
      out.links[key] = value;
    }
  }

  // An item cannot be both explicitly standalone and assigned to an owner.
  const standalone = new Set(out.standaloneItems);
  for (const key of Object.keys(out.assignments)) {
    if (standalone.has(key)) {
      issue(`独立项“${key}”同时存在手动归属`);
      delete out.assignments[key];
    }
  }
  return out;
}

const policyCacheByStore = new WeakMap();

export function resolveDirPolicy(store, cwd) {
  const targetKey = normaliseDir(cwd);
  let byTarget = store && typeof store === 'object' ? policyCacheByStore.get(store) : null;
  const cached = byTarget?.get(targetKey);
  if (cached) return cached;

  const rules = store?.rules ?? {};
  const key = pickDir(targetKey, Object.keys(rules));
  let result;
  if (!key) {
    result = { targetKey, key: '', kind: 'custom', source: 'none', presetId: null, presetName: '', disabledIds: [] };
  } else {
    const entry = rules[key];
    const own = key === targetKey;
    if (entry?.kind === 'preset') {
      const preset = (store.presets ?? []).find((p) => p.id === entry.presetId);
      result = {
        targetKey,
        key,
        kind: 'preset',
        source: own ? 'preset' : 'preset-inherited',
        presetId: entry.presetId,
        presetName: preset?.name ?? '',
        disabledIds: preset ? [...preset.disabledIds] : [],
      };
    } else {
      result = {
        targetKey,
        key,
        kind: 'custom',
        source: own ? 'custom' : 'custom-inherited',
        presetId: null,
        presetName: '',
        disabledIds: Array.isArray(entry?.disabledIds) ? [...entry.disabledIds] : [],
      };
    }
  }
  result.disabledIds = Object.freeze(result.disabledIds);
  Object.freeze(result);
  if (store && typeof store === 'object') {
    if (!byTarget) {
      byTarget = new Map();
      policyCacheByStore.set(store, byTarget);
    }
    byTarget.set(targetKey, result);
  }
  return result;
}

/**
 * Expand top-level disabledIds against a runtime plan into concrete narrowings.
 * Unknown ids are reported in `missing` (warning, kept in storage) and never cause
 * other objects in the same list to be skipped.
 */
export function expandDisabled(disabledIds, plan) {
  const byId = new Map((plan?.objects ?? []).map((obj) => [obj.id, obj]));
  const topIds = [];
  const missing = [];
  const tools = new Set();
  const sections = new Set();
  const contexts = new Set();
  const skills = new Set();
  const mcpServers = new Set();
  let chars = 0;

  for (const id of uniqueSorted(disabledIds, isTopId)) {
    const obj = byId.get(id);
    if (!obj) {
      missing.push(id);
      continue;
    }
    topIds.push(id);
    chars += Number(obj.chars ?? 0) || 0;
    for (const name of obj.tools ?? []) if (!RESERVED_TOOLS.has(name)) tools.add(name);
    for (const name of obj.sections ?? []) if (!PROTECTED_SECTION_NAMES.has(name)) sections.add(name);
    for (const name of obj.contexts ?? []) if (!isProtectedContext(name)) contexts.add(name);
    for (const name of obj.skills ?? []) skills.add(name);
    for (const name of obj.mcpServers ?? []) mcpServers.add(name);
  }

  const sort = (s) => [...s].sort((a, b) => a.localeCompare(b));
  return {
    topIds,
    missing,
    tools: sort(tools),
    sections: sort(sections),
    contexts: sort(contexts),
    skills: sort(skills),
    mcpServers: sort(mcpServers),
    chars,
  };
}

// ---------------------------------------------------------------------------
// Mutable draft helpers. Public functions clone once and bump revision once.
// ---------------------------------------------------------------------------

function cloneStore(store) {
  return {
    version: STORE_VERSION,
    revision: store.revision,
    settings: { ...store.settings },
    rules: Object.fromEntries(Object.entries(store.rules).map(([k, v]) => [
      k,
      v.kind === 'preset' ? { kind: 'preset', presetId: v.presetId } : { kind: 'custom', disabledIds: [...v.disabledIds] },
    ])),
    presets: store.presets.map((p) => ({ id: p.id, name: p.name, disabledIds: [...p.disabledIds] })),
    groups: store.groups.map((g) => ({ id: g.id, name: g.name, memberIds: [...g.memberIds], order: g.order })),
    standaloneItems: [...store.standaloneItems],
    assignments: { ...store.assignments },
    links: { ...store.links },
  };
}

function commit(draft) {
  const next = cloneStore(draft);
  next.revision = draft.revision + 1;
  return next;
}

function requireDir(dir) {
  const key = normaliseDir(dir);
  if (!key) throw inputError('目录路径不能为空');
  return key;
}

function requireText(text, label) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) throw inputError(`${label}不能为空`);
  return value;
}

function nextSequentialId(prefix, ids) {
  const used = new Set(ids);
  let n = 1;
  while (used.has(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

/** Remove a top-level id from every custom rule, preset list and group membership. */
function stripTopIdInPlace(draft, idsToRemove) {
  const remove = new Set(idsToRemove);
  if (remove.size === 0) return;
  for (const [key, rule] of Object.entries(draft.rules)) {
    if (rule.kind === 'custom') {
      const filtered = rule.disabledIds.filter((id) => !remove.has(id));
      if (filtered.length !== rule.disabledIds.length) draft.rules[key] = { kind: 'custom', disabledIds: filtered };
    }
  }
  for (const preset of draft.presets) {
    const filtered = preset.disabledIds.filter((id) => !remove.has(id));
    if (filtered.length !== preset.disabledIds.length) preset.disabledIds = filtered;
  }
  for (const group of draft.groups) {
    const filtered = group.memberIds.filter((id) => !remove.has(id));
    if (filtered.length !== group.memberIds.length) group.memberIds = filtered;
  }
}

// --- Rules ---

export function setRulePreset(store, dir, presetId) {
  const key = requireDir(dir);
  if (!store.presets.some((p) => p.id === presetId)) throw inputError(`预设不存在：${presetId}`);
  const draft = cloneStore(store);
  draft.rules[key] = { kind: 'preset', presetId };
  return commit(draft);
}

export function setCustomRule(store, dir, disabledIds) {
  const key = requireDir(dir);
  const draft = cloneStore(store);
  draft.rules[key] = { kind: 'custom', disabledIds: uniqueSorted(disabledIds, isStorableTopId) };
  return commit(draft);
}

/**
 * Solidify-then-mutate in one pure transition: computes current effective list
 * (preset, inherited or own custom), lets `mutate` edit the Set, and stores the
 * result under the exact directory's own rule key.
 */
export function mutateRuleDisabled(store, dir, mutate) {
  const key = requireDir(dir);
  const before = uniqueSorted(resolveDirPolicy(store, key).disabledIds, isStorableTopId);
  const current = new Set(before);
  mutate(current);
  const nextIds = uniqueSorted([...current], isStorableTopId);
  // Effective local list unchanged: keep the store reference so no write, revision bump or preset detach happens.
  if (nextIds.length === before.length && nextIds.every((id, i) => id === before[i])) return store;
  const draft = cloneStore(store);
  draft.rules[key] = { kind: 'custom', disabledIds: nextIds };
  return commit(draft);
}

export function toggleTopObject(store, dir, topId, enabled) {
  if (!isTopId(topId)) throw inputError(`非法顶层对象 id：${topId}`);
  return mutateRuleDisabled(store, dir, (set) => {
    if (enabled) set.delete(topId);
    else set.add(topId);
  });
}

export function setGroupMembersEnabled(store, dir, memberIds, enabled) {
  const ids = uniqueSorted(memberIds, isTopId);
  return mutateRuleDisabled(store, dir, (set) => {
    for (const id of ids) {
      if (enabled) set.delete(id);
      else set.add(id);
    }
  });
}

export function clearDirRule(store, dir) {
  const key = requireDir(dir);
  const draft = cloneStore(store);
  delete draft.rules[key];
  return commit(draft);
}

// --- Presets ---

export function uniquePresetName(presets, desired) {
  const base = desired.trim() || '专注预设';
  const used = new Set(presets.map((p) => p.name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let n = 2;
  while (used.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}

export function createPreset(store, { name, disabledIds = [] }) {
  const cleanName = requireText(name, '预设名称');
  const draft = cloneStore(store);
  const id = nextSequentialId('p', draft.presets.map((p) => p.id));
  const preset = { id, name: uniquePresetName(draft.presets, cleanName), disabledIds: uniqueSorted(disabledIds, isTopId) };
  draft.presets.push(preset);
  return { store: commit(draft), preset: { ...preset, disabledIds: [...preset.disabledIds] } };
}

export function renamePreset(store, presetId, name) {
  const cleanName = requireText(name, '预设名称');
  if (!store.presets.some((p) => p.id === presetId)) throw inputError('预设不存在');
  const draft = cloneStore(store);
  const target = draft.presets.find((p) => p.id === presetId);
  target.name = uniquePresetName(draft.presets.filter((p) => p.id !== presetId), cleanName);
  return commit(draft);
}

export function updatePresetDisabled(store, presetId, disabledIds) {
  if (!store.presets.some((p) => p.id === presetId)) throw inputError('预设不存在');
  const draft = cloneStore(store);
  const target = draft.presets.find((p) => p.id === presetId);
  target.disabledIds = uniqueSorted(disabledIds, isStorableTopId);
  return commit(draft);
}

/** Update preset name and disabled list in a single draft commit. */
export function updatePreset(store, presetId, { name, disabledIds }) {
  if (!store.presets.some((p) => p.id === presetId)) throw inputError('预设不存在');
  const cleanName = requireText(name, '预设名称');
  const draft = cloneStore(store);
  const target = draft.presets.find((p) => p.id === presetId);
  target.name = uniquePresetName(draft.presets.filter((p) => p.id !== presetId), cleanName);
  target.disabledIds = uniqueSorted(disabledIds, isStorableTopId);
  return commit(draft);
}

export function copyPreset(store, presetId, newName) {
  const source = store.presets.find((p) => p.id === presetId);
  if (!source) throw inputError('预设不存在');
  return createPreset(store, { name: newName ?? `${source.name} 副本`, disabledIds: source.disabledIds });
}

/** One-click copy of a directory's full effective list into a new global preset (does not rebind the dir). */
export function copyDirAsPreset(store, dir, baseName) {
  const effective = resolveDirPolicy(store, dir).disabledIds;
  return createPreset(store, { name: `${String(baseName ?? '').trim() || '工作区'} 专注预设`, disabledIds: effective });
}

export function deletePreset(store, presetId) {
  const preset = store.presets.find((p) => p.id === presetId);
  if (!preset) throw inputError('预设不存在');
  const draft = cloneStore(store);
  const affectedDirs = [];
  for (const [key, rule] of Object.entries(draft.rules)) {
    if (rule.kind === 'preset' && rule.presetId === presetId) {
      draft.rules[key] = { kind: 'custom', disabledIds: [...preset.disabledIds] };
      affectedDirs.push(key);
    }
  }
  draft.presets = draft.presets.filter((p) => p.id !== presetId);
  return { store: commit(draft), affectedDirs };
}

// --- Groups (single membership per top object) ---

export function createGroup(store, name) {
  const cleanName = requireText(name, '分组名称');
  const draft = cloneStore(store);
  const id = nextSequentialId('g', draft.groups.map((g) => g.id));
  const order = draft.groups.reduce((max, g) => Math.max(max, g.order), 0) + 100;
  const group = { id, name: uniqueGroupName(draft.groups, cleanName), memberIds: [], order };
  draft.groups.push(group);
  return { store: commit(draft), group: { ...group, memberIds: [] } };
}

export function uniqueGroupName(groups, desired) {
  const base = desired.trim() || '场景分组';
  const used = new Set(groups.map((g) => g.name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let n = 2;
  while (used.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}

export function renameGroup(store, groupId, name) {
  const cleanName = requireText(name, '分组名称');
  if (!store.groups.some((g) => g.id === groupId)) throw inputError('分组不存在');
  const draft = cloneStore(store);
  const target = draft.groups.find((g) => g.id === groupId);
  target.name = uniqueGroupName(draft.groups.filter((g) => g.id !== groupId), cleanName);
  return commit(draft);
}

export function deleteGroup(store, groupId) {
  const draft = cloneStore(store);
  draft.groups = draft.groups.filter((g) => g.id !== groupId);
  return commit(draft);
}

export function reorderGroups(store, orderedIds) {
  const rank = new Map((orderedIds ?? []).map((id, index) => [id, (index + 1) * 100]));
  const draft = cloneStore(store);
  draft.groups.forEach((g, index) => {
    g.order = rank.has(g.id) ? rank.get(g.id) : 100000 + index * 100;
  });
  draft.groups.sort((a, b) => a.order - b.order);
  return commit(draft);
}

/** Move a top object into a group (or pool when groupId is null); removes from its previous group. */
export function moveMemberToGroup(store, memberId, groupId = null, index) {
  if (!isTopId(memberId)) throw inputError(`非法顶层对象 id：${memberId}`);
  if (groupId !== null && !store.groups.some((g) => g.id === groupId)) throw inputError('目标分组不存在');
  const draft = cloneStore(store);
  for (const group of draft.groups) {
    group.memberIds = group.memberIds.filter((id) => id !== memberId);
  }
  if (groupId !== null) {
    const group = draft.groups.find((g) => g.id === groupId);
    const at = Number.isInteger(index) && index >= 0 && index <= group.memberIds.length ? index : group.memberIds.length;
    group.memberIds.splice(at, 0, memberId);
  }
  return commit(draft);
}

// --- Standalone items, ownership assignments and links ---

export function setStandaloneItem(store, itemId, standalone) {
  if (!isItemId(itemId)) throw inputError(`非法上下文项 id：${itemId}`);
  if (standalone && PROTECTED_ITEM_IDS.has(itemId)) throw inputError('受保护的共享提示词段不能单独成项');
  const draft = cloneStore(store);
  if (standalone) {
    if (!draft.standaloneItems.includes(itemId)) draft.standaloneItems = uniqueSorted([...draft.standaloneItems, itemId], isItemId);
    delete draft.assignments[itemId];
  } else {
    draft.standaloneItems = draft.standaloneItems.filter((id) => id !== itemId);
    delete draft.assignments[itemId];
    stripTopIdInPlace(draft, [itemId]);
  }
  return commit(draft);
}

/**
 * target: an owner top id (bundle/builtin/row), 'none' (force unassigned),
 * or null (return to automatic inference). Any transition out of standalone
 * strips top-level references so no hidden disabled id survives.
 */
export function assignItem(store, itemId, target) {
  if (!isItemId(itemId)) throw inputError(`非法上下文项 id：${itemId}`);
  if (target !== null && target !== 'none' && !isOwnerTopId(target)) {
    throw inputError('归属目标必须是插件、内置能力模块或插件行 id');
  }
  const draft = cloneStore(store);
  const wasStandalone = draft.standaloneItems.includes(itemId);
  draft.standaloneItems = draft.standaloneItems.filter((id) => id !== itemId);
  if (target === null) delete draft.assignments[itemId];
  else draft.assignments[itemId] = target;
  if (wasStandalone || target === 'none') stripTopIdInPlace(draft, [itemId]);
  return commit(draft);
}

/** key: 'mcp:<server>' or 'skill:<name>'; value: 'bundle:<pkg>', 'independent', or null (auto). */
export function setLink(store, key, value) {
  if (!/^(mcp|skill):.+$/.test(String(key ?? ''))) throw inputError(`非法关联键：${key}`);
  if (value !== null && value !== 'independent' && !(typeof value === 'string' && value.startsWith('bundle:'))) {
    throw inputError('关联目标必须是某个插件包或 independent');
  }
  const draft = cloneStore(store);
  if (value === null) delete draft.links[key];
  else draft.links[key] = value;

  // When a formerly independent top-level MCP/skill becomes linked to a bundle,
  // its standalone top-level id disappears; strip old references to it.
  if (typeof value === 'string' && value.startsWith('bundle:')) {
    stripTopIdInPlace(draft, [key]);
  }
  return commit(draft);
}

export function setAgentToolSetting(store, enabled) {
  const draft = cloneStore(store);
  draft.settings.agentTool = Boolean(enabled);
  return commit(draft);
}

/**
 * One-shot Host-side migration once skills are folded into their owner bundles:
 * strips legacy `skill:<name>` references (now hidden inside the bundle) from
 * disabledIds and group memberIds, and drops `independent` links on bundled skills.
 * Pure and idempotent: returns `changed: false` without touching revision once clean.
 */
export function reconcileSkillOwnership(store, plan) {
  const ownerById = new Map();
  for (const obj of plan?.objects ?? []) {
    if (isOwnerTopId(obj.id)) ownerById.set(obj.id, obj);
  }
  const skillToOwner = new Map();
  // Prefer intended ownership (computed ignoring `independent` links) so legacy independent links cannot self-lock migration.
  for (const [name, ownerId] of Object.entries(plan?.skillOwnerByName ?? {})) {
    if (ownerId && ownerById.has(ownerId)) skillToOwner.set(`skill:${name}`, ownerById.get(ownerId));
  }
  for (const obj of ownerById.values()) {
    for (const name of obj.skills ?? []) {
      const key = `skill:${name}`;
      if (!skillToOwner.has(key)) skillToOwner.set(key, obj);
    }
  }
  if (skillToOwner.size === 0) return { store, changed: false, result: null };

  const candidateIds = new Set(skillToOwner.keys());
  const foundIds = new Set();
  const scanRefs = (list) => {
    for (const id of list ?? []) if (candidateIds.has(id)) foundIds.add(id);
  };
  for (const rule of Object.values(store.rules ?? {})) if (rule.kind === 'custom') scanRefs(rule.disabledIds);
  for (const preset of store.presets ?? []) scanRefs(preset.disabledIds);
  for (const group of store.groups ?? []) scanRefs(group.memberIds);
  for (const [key, value] of Object.entries(store.links ?? {})) {
    if (value === 'independent' && candidateIds.has(key)) foundIds.add(key);
  }
  if (foundIds.size === 0) return { store, changed: false, result: null };

  // Bundles that release previously singly-disabled skills (bundle itself stays enabled in that list).
  const restored = new Set();
  const scanRestored = (ids) => {
    const set = new Set(ids ?? []);
    for (const id of set) {
      if (!foundIds.has(id)) continue;
      const owner = skillToOwner.get(id);
      if (owner && !set.has(owner.id)) restored.add(owner.title || owner.subtitle || owner.id);
    }
  };
  for (const rule of Object.values(store.rules ?? {})) if (rule.kind === 'custom') scanRestored(rule.disabledIds);
  for (const preset of store.presets ?? []) scanRestored(preset.disabledIds);

  const draft = cloneStore(store);
  stripTopIdInPlace(draft, foundIds);
  for (const key of Object.keys(draft.links)) {
    if (foundIds.has(key) && draft.links[key] === 'independent') delete draft.links[key];
  }
  return {
    store: commit(draft),
    changed: true,
    result: { removedCount: foundIds.size, restoredOwners: [...restored].sort((a, b) => a.localeCompare(b)) },
  };
}
