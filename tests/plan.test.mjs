import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan } from '../lib/plan.mjs';
import { emptyStore, setStandaloneItem, assignItem, setLink, itemIdOf } from '../lib/policy.mjs';

const baseInput = () => ({
  bundles: [
    {
      name: '@wenaixi/dsh-ponytail',
      meta: { title: { zh: '懒人模式' } },
      availability: 'profile',
      enabled: true,
      rows: [{ rowId: 'ponytail', moduleName: '@wenaixi/dsh-ponytail', entryId: 'include:ponytail' }],
    },
    {
      name: '@next-ai-drawio/dsh',
      meta: { title: 'Draw.io' },
      availability: 'profile',
      enabled: true,
      rows: [
        { rowId: 'drawio-live-canvas', moduleName: '@next-ai-drawio/dsh', entryId: 'include:drawio-live-canvas' },
        { rowId: 'mcp-drawio', moduleName: '@deepseek-ai/dsh-mcp-client', entryId: 'include:mcp-drawio' },
      ],
    },
    {
      name: '@deepseek-ai/dsh-base',
      meta: { title: 'base' },
      availability: 'installation',
      optional: false,
      rows: [
        { rowId: 'subagent', moduleName: '@deepseek-ai/dsh-subagent', entryId: 'include:subagent' },
        { rowId: 'tool-web', moduleName: '@deepseek-ai/dsh-tool-web', entryId: 'include:tool-web' },
        { rowId: 'ui-theme', moduleName: '@deepseek-ai/dsh-client-ui-theme', entryId: 'include:ui-theme' },
      ],
    },
    {
      name: 'dsh-subagent-codex',
      availability: 'profile',
      official: true,
      enabled: true,
      rows: [
        { rowId: 'subagent-codex', moduleName: '@deepseek-ai/dsh-subagent-codex', entryId: 'include:subagent-codex' },
        { rowId: 'tool-subagent-codex', moduleName: '@deepseek-ai/dsh-tool-subagent', entryId: 'include:tool-subagent-codex' },
      ],
    },
  ],
  rows: [
    { rowId: 'ponytail', moduleName: '@wenaixi/dsh-ponytail', globalEnabled: true },
    { rowId: 'drawio-live-canvas', moduleName: '@next-ai-drawio/dsh', globalEnabled: true },
    { rowId: 'mcp-drawio', moduleName: '@deepseek-ai/dsh-mcp-client', serverName: 'drawio', globalEnabled: true },
    { rowId: 'mcp-photoshop', moduleName: '@deepseek-ai/dsh-mcp-client', serverName: 'photoshop', globalEnabled: true },
    { rowId: 'mcp-comfy', moduleName: '@deepseek-ai/dsh-mcp-client', serverName: 'comfy', globalEnabled: false, disabled: true },
    { rowId: 'subagent', moduleName: '@deepseek-ai/dsh-subagent', globalEnabled: true },
    { rowId: 'tool-web', moduleName: '@deepseek-ai/dsh-tool-web', globalEnabled: true },
    { rowId: 'ui-theme', moduleName: '@deepseek-ai/dsh-client-ui-theme', globalEnabled: true },
    { rowId: 'subagent-codex', moduleName: '@deepseek-ai/dsh-subagent-codex', globalEnabled: true },
    { rowId: 'tool-subagent-codex', moduleName: '@deepseek-ai/dsh-tool-subagent', globalEnabled: true },
  ],
  mcpServers: [
    { name: 'drawio', statusState: 'connected', configured: true },
    { name: 'photoshop', statusState: 'connected', configured: true },
    { name: 'comfy', statusState: 'disabled', configured: true },
  ],
  tools: [
    { name: 'mcp__drawio__create_new_diagram', chars: 500 },
    { name: 'mcp__photoshop__open_image', chars: 700 },
    { name: 'music_control', chars: 400, guidanceSection: 'tool:music-online' },
    { name: 'subagent_codex_run', chars: 200 },
    { name: 'web_search', chars: 300 },
    { name: 'web_fetch', chars: 300 },
    { name: 'weird_unowned_tool', chars: 100, description: 'orphan' },
  ],
  sections: [
    { name: 'ponytail', chars: 900, preview: 'lazy ladder' },
    { name: 'mcp:drawio', chars: 300 },
    { name: 'mcp:photoshop', chars: 1200 },
    { name: 'mcp-resource-servers', chars: 150 },
    { name: 'tool:music-online', chars: 600 },
    { name: 'app:identity', chars: 200 },
    { name: 'persona', chars: 400, complete: true },
  ],
  contexts: [
    { name: 'taste', chars: 800, preview: 'rules' },
    { name: 'subagent:identity', chars: 300 },
  ],
  skills: [
    { name: 'ponytail', description: 'lazy mode skill', provider: 'dsh-skill-filesystem', path: 'C:\\pkgs\\node_modules\\@wenaixi\\dsh-ponytail\\skills\\ponytail\\SKILL.md', modelInvocable: true, userInvocable: true },
    { name: 'ponytail-audit', description: 'audit skill', provider: 'dsh-skill-filesystem', path: 'C:\\pkgs\\node_modules\\@wenaixi\\dsh-ponytail\\skills\\ponytail-audit\\SKILL.md', modelInvocable: true, userInvocable: true },
    { name: 'office', description: 'office doc skill', provider: 'skill-office', path: 'F:\\dsh\\node_modules\\@deepseek-ai\\dsh-skill-office\\skills\\office\\SKILL.md', modelInvocable: true, userInvocable: true },
    { name: 'obsidian', description: 'notes', provider: 'dsh-skill-filesystem', path: 'C:\\Users\\x\\.dsh\\skills\\obsidian\\SKILL.md', modelInvocable: true, userInvocable: true },
    { name: 'disabled-skill', description: 'off at source', provider: 'skills-manager', modelInvocable: false, userInvocable: false },
  ],
  packages: [
    { name: '@wenaixi/dsh-ponytail', dir: 'C:\\pkgs\\node_modules\\@wenaixi\\dsh-ponytail' },
  ],
  rowPackages: {
    'skill-office': 'F:\\dsh\\node_modules\\@deepseek-ai\\dsh-skill-office',
  },
  staticToolHits: { music_control: 'music' },
  store: emptyStore(),
});

test('mixed granularity bundles, linked MCP/skills, independent items and unassigned buckets', () => {
  // Make music row exist on a profile bundle.
  const input = baseInput();
  input.bundles.push({ name: 'dsh-music-panel', availability: 'profile', enabled: true, rows: [{ rowId: 'music', moduleName: 'dsh-music-panel', entryId: 'include:music' }] });
  input.rows.push({ rowId: 'music', moduleName: 'dsh-music-panel', globalEnabled: true });
  input.rowPackages['music'] = 'C:\\pkgs\\node_modules\\dsh-music-panel';
  input.rows.push({ rowId: 'skill-office', moduleName: '@deepseek-ai/dsh-skill-office', globalEnabled: true });
  input.rows.push({ rowId: 'dsh-focus-row', moduleName: 'some-unbundled-plugin', globalEnabled: true });
  input.bundles[2].rows.push({ rowId: 'skill-office', moduleName: '@deepseek-ai/dsh-skill-office', entryId: 'include:skill-office' });

  const plan = buildPlan(input);
  const byId = new Map(plan.objects.map((o) => [o.id, o]));

  // 1. ponytail bundle has section + its two skills, NOT standalone skills.
  const pony = byId.get('bundle:@wenaixi/dsh-ponytail');
  assert.ok(pony.sections.includes('ponytail'));
  assert.deepEqual(pony.skills.sort(), ['ponytail', 'ponytail-audit']);
  assert.equal(byId.get('skill:ponytail'), undefined);

  // 2. drawio bundle links its MCP server (tools + mcp:drawio section), no standalone mcp:drawio object.
  const drawio = byId.get('bundle:@next-ai-drawio/dsh');
  assert.ok(drawio.tools.includes('mcp__drawio__create_new_diagram'));
  assert.ok(drawio.tools.includes('mcp__drawio__load_tools'));
  assert.ok(drawio.sections.includes('mcp:drawio'));
  assert.deepEqual(drawio.mcpServers, ['drawio']);
  assert.equal(byId.get('mcp:drawio'), undefined);

  // 3. photoshop is standalone MCP; comfy is global-disabled and greyed.
  const ps = byId.get('mcp:photoshop');
  assert.ok(ps.tools.includes('mcp__photoshop__open_image'));
  assert.ok(ps.globalEnabled);
  assert.equal(byId.get('mcp:comfy').globalEnabled, false);

  // 4. core bundle rows become built-in modules; shared moduleName tool-subagent does not steal from another bundle.
  assert.ok(byId.get('builtin:tool-web')?.tools.includes('web_search'));
  assert.ok(byId.get('builtin:tool-web')?.tools.includes('web_fetch'));
  assert.equal(byId.get('builtin:ui-theme'), undefined, 'pure UI row with zero model context is omitted');
  const codex = byId.get('bundle:dsh-subagent-codex');
  assert.ok(codex.aliases.includes('tool-subagent-codex'), 'shared moduleName row stays in codex bundle');

  // 5. skill-office linked its office skill to the builtin module.
  assert.ok(byId.get('builtin:skill-office')?.skills.includes('office'));
  assert.ok(byId.get('skill:obsidian'));
  assert.equal(byId.get('skill:disabled-skill').globalEnabled, false);

  // 6. tool:music-online guidance section follows music_control's owner (music bundle via static scan).
  assert.ok(byId.get('bundle:dsh-music-panel')?.sections.includes('tool:music-online'));

  // 7. protected mcp-resource-servers and complete section are never in switchable lists.
  assert.ok(!byId.get('mcp:photoshop').sections.includes('mcp-resource-servers'));
  assert.ok(plan.protectedSections.includes('persona'));
  assert.ok(!plan.unassigned.sections.some((s) => s.name === 'mcp-resource-servers' || s.name === 'persona'));

  // 8. orphan tool/section/context land in unassigned; subagent:identity protected context not listed as gateable.
  assert.deepEqual(plan.unassigned.tools.map((t) => t.name), ['weird_unowned_tool']);
  assert.ok(plan.unassigned.contexts.some((c) => c.name === 'taste'));
  assert.ok(plan.unassigned.contexts.some((c) => c.name === 'subagent:identity') === false);
});

test('manual links, standalone promotion and ownership reassignment drive plan top-level objects', () => {
  let store = setLink(emptyStore(), 'mcp:photoshop', 'bundle:@next-ai-drawio/dsh');
  store = setLink(store, 'skill:obsidian', 'bundle:@next-ai-drawio/dsh');
  const item = itemIdOf('section', 'app:identity');
  store = setStandaloneItem(store, item, true);

  const plan = buildPlan({ ...baseInput(), store });
  const byId = new Map(plan.objects.map((o) => [o.id, o]));
  assert.equal(byId.get('mcp:photoshop'), undefined);
  assert.ok(byId.get('bundle:@next-ai-drawio/dsh').mcpServers.includes('photoshop'));
  assert.ok(byId.get('bundle:@next-ai-drawio/dsh').skills.includes('obsidian'));
  assert.ok(byId.get(item), 'standalone section is a top-level object');
  assert.ok(!plan.unassigned.sections.some((s) => s.id === item));

  // Assign standalone section to ponytail: item disappears as top-level and its item id is not in ponytail's legacy lists.
  const reassigned = assignItem(store, item, 'bundle:@wenaixi/dsh-ponytail');
  const plan2 = buildPlan({ ...baseInput(), store: reassigned });
  const pony2 = plan2.objects.find((o) => o.id === 'bundle:@wenaixi/dsh-ponytail');
  assert.ok(pony2.sections.includes('app:identity'));
  assert.equal(plan2.objects.find((o) => o.id === item), undefined);
  assert.ok(!plan2.unassigned.sections.some((s) => s.name === 'app:identity'));
});

test('built-in module table, first/suffix alias tokens and tool: section suffix map common orphans', () => {
  const input = baseInput();
  input.bundles.push({ name: 'dsh-discussion-and-plan', availability: 'profile', enabled: true, rows: [{ rowId: 'discussion-plan', moduleName: 'dsh-discussion-and-plan', entryId: 'include:discussion-plan' }] });
  input.rows.push({ rowId: 'discussion-plan', moduleName: 'dsh-discussion-and-plan', globalEnabled: true });
  input.rows.push({ rowId: 'tool-fs', moduleName: '@deepseek-ai/dsh-tool-fs', globalEnabled: true });
  input.rows.push({ rowId: 'mcp-resources', moduleName: '@deepseek-ai/dsh-mcp-resources', globalEnabled: true });
  input.bundles[2].rows.push({ rowId: 'tool-fs', moduleName: '@deepseek-ai/dsh-tool-fs', entryId: 'include:tool-fs' });
  input.bundles[2].rows.push({ rowId: 'mcp-resources', moduleName: '@deepseek-ai/dsh-mcp-resources', entryId: 'include:mcp-resources' });
  input.rows.push({ rowId: 'dsh-purge-redteam', moduleName: 'dsh-purge-community/redteam', globalEnabled: true });
  input.tools.push(
    { name: 'discussion_create', chars: 300 },
    { name: 'read', chars: 400 },
    { name: 'write', chars: 400 },
    { name: 'list_mcp_resources', chars: 200 },
    { name: 'redteam_asset_add', chars: 500 },
  );
  input.sections.push({ name: 'tool:music-online', chars: 200 });
  input.bundles.push({ name: 'dsh-music-panel', availability: 'profile', enabled: true, rows: [{ rowId: 'music', moduleName: 'dsh-music-panel', entryId: 'include:music' }] });
  input.rows.push({ rowId: 'music', moduleName: 'dsh-music-panel', globalEnabled: true });
  input.tools.push({ name: 'music_control', chars: 200 });

  const plan = buildPlan(input);
  const byId = new Map(plan.objects.map((o) => [o.id, o]));
  assert.ok(byId.get('bundle:dsh-discussion-and-plan').tools.includes('discussion_create'));
  assert.ok(byId.get('builtin:tool-fs').tools.includes('read') && byId.get('builtin:tool-fs').tools.includes('write'));
  assert.ok(byId.get('builtin:mcp-resources').tools.includes('list_mcp_resources'));
  assert.ok(byId.get('builtin:dsh-purge-redteam')?.tools.includes('redteam_asset_add') || byId.get('row:dsh-purge-redteam')?.tools.includes('redteam_asset_add'));
  assert.ok(byId.get('bundle:dsh-music-panel').sections.includes('tool:music-online'));
});

test('protected tools never appear as claimable unassigned items', () => {
  const input = baseInput();
  input.tools.push({ name: 'run_code', chars: 1000 }, { name: 'focused_workspaces', chars: 300 });
  const plan = buildPlan(input);
  assert.ok(!plan.unassigned.tools.some((t) => t.name === 'run_code' || t.name === 'focused_workspaces'));
});
