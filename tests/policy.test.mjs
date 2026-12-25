import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyStore,
  normaliseStore,
  normaliseDir,
  resolveDirPolicy,
  expandDisabled,
  setRulePreset,
  toggleTopObject,
  setGroupMembersEnabled,
  clearDirRule,
  createPreset,
  updatePresetDisabled,
  deletePreset,
  copyDirAsPreset,
  createGroup,
  moveMemberToGroup,
  setStandaloneItem,
  assignItem,
  setLink,
  itemIdOf,
} from '../lib/policy.mjs';

const samplePlan = {
  objects: [
    { id: 'bundle:ponytail', kind: 'bundle', title: 'Ponytail', aliases: ['ponytail', '@wenaixi/dsh-ponytail'], tools: [], sections: ['ponytail'], contexts: [], skills: ['ponytail', 'ponytail-audit'], mcpServers: [], chars: 300 },
    { id: 'bundle:drawio', kind: 'bundle', title: 'Drawio', aliases: ['drawio-live-canvas', 'mcp-drawio', 'drawio'], tools: ['mcp__drawio__create_new_diagram'], sections: ['mcp:drawio'], contexts: [], skills: [], mcpServers: ['drawio'], chars: 2000 },
    { id: 'mcp:photoshop', kind: 'mcp', title: 'photoshop', aliases: ['mcp-photoshop', 'photoshop'], tools: ['mcp__photoshop__open'], sections: ['mcp:photoshop'], contexts: [], skills: [], mcpServers: ['photoshop'], chars: 800 },
    { id: 'skill:obsidian', kind: 'skill', title: 'obsidian', aliases: [], tools: [], sections: [], contexts: [], skills: ['obsidian'], mcpServers: [], chars: 120 },
    { id: 'builtin:tool-web', kind: 'builtin', title: '网页搜索', aliases: ['tool-web'], tools: ['web_search', 'web_fetch'], sections: [], contexts: [], skills: [], mcpServers: [], chars: 500 },
  ],
};

test('directory normalisation and longest-ancestor matching', () => {
  assert.equal(normaliseDir('D:\\DSH Workspaces\\Foo\\'), 'd:/dsh workspaces/foo');
  assert.equal(normaliseDir('C:\\'), 'c:/');
  const store = setRulePreset(
    createPreset(emptyStore(), { name: '基础预设', disabledIds: ['bundle:ponytail'] }).store,
    'D:\\Foo',
    'p-1',
  );
  assert.equal(resolveDirPolicy(store, 'D:\\Foo\\sub\\deep').presetId, 'p-1');
  const childCustom = toggleTopObject(store, 'D:\\Foo\\sub', 'mcp:photoshop', false);
  assert.deepEqual(childCustom.rules['d:/foo/sub'].disabledIds, ['bundle:ponytail', 'mcp:photoshop']);
  assert.equal(resolveDirPolicy(childCustom, 'D:\\Foo\\sub\\other').kind, 'custom');
  assert.deepEqual(resolveDirPolicy(childCustom, 'D:\\Foo\\sub').disabledIds, ['bundle:ponytail', 'mcp:photoshop']);
  // Sibling outside the configured tree falls back to all enabled.
  assert.equal(resolveDirPolicy(childCustom, 'D:\\Other').source, 'none');
});

test('preset binding linkage, solidify-on-manual-toggle, and safe delete', () => {
  const base = createPreset(emptyStore(), { name: '专注 A', disabledIds: ['bundle:ponytail'] });
  const store = setRulePreset(base.store, 'D:\\ProjectA', 'p-1');
  assert.deepEqual(resolveDirPolicy(store, 'D:\\ProjectA').disabledIds, ['bundle:ponytail']);

  const edited = updatePresetDisabled(store, 'p-1', ['bundle:ponytail', 'mcp:photoshop']);
  assert.deepEqual(resolveDirPolicy(edited, 'D:\\ProjectA').disabledIds, ['bundle:ponytail', 'mcp:photoshop']);

  const detached = toggleTopObject(edited, 'D:\\ProjectA', 'skill:obsidian', false);
  assert.equal(detached.rules['d:/projecta'].kind, 'custom');
  assert.deepEqual(detached.rules['d:/projecta'].disabledIds, ['bundle:ponytail', 'mcp:photoshop', 'skill:obsidian']);
  assert.equal(edited.presets[0].disabledIds.length, 2, 'original store untouched');

  const customChild = toggleTopObject(edited, 'D:\\ProjectA\\sub', 'skill:obsidian', false);
  assert.deepEqual(customChild.rules['d:/projecta/sub'].disabledIds, ['bundle:ponytail', 'mcp:photoshop', 'skill:obsidian']);

  const rebound = setRulePreset(detached, 'D:\\ProjectA', 'p-1');
  const cleared = clearDirRule(rebound, 'D:\\ProjectA');
  assert.equal(resolveDirPolicy(cleared, 'D:\\ProjectA').source, 'none');

  const reLinked = setRulePreset(customChild, 'D:\\ProjectA', 'p-1');
  const deleted = deletePreset(reLinked, 'p-1');
  assert.equal(deleted.store.presets.length, 0);
  assert.deepEqual(deleted.affectedDirs.sort(), ['d:/projecta'].sort());
  assert.deepEqual(deleted.store.rules['d:/projecta'].disabledIds, ['bundle:ponytail', 'mcp:photoshop']);
});

test('one-click copy of effective inherited rule creates a preset without rebinding', () => {
  const base = createPreset(emptyStore(), { name: '父预设', disabledIds: ['bundle:ponytail'] });
  const boundParent = setRulePreset(base.store, 'D:\\Parent', 'p-1');
  const { store, preset } = copyDirAsPreset(boundParent, 'D:\\Parent\\child', '子项目');
  assert.equal(preset.name, '子项目 专注预设');
  assert.deepEqual(preset.disabledIds, ['bundle:ponytail']);
  assert.equal(resolveDirPolicy(store, 'D:\\Parent\\child').source, 'preset-inherited');
  const again = copyDirAsPreset(store, 'D:\\Parent', '子项目');
  assert.equal(again.preset.name, '子项目 专注预设 2');
});

test('expandDisabled aggregates linked bundles and skips unknown ids without dropping valid ones', () => {
  const result = expandDisabled(['bundle:drawio', 'bundle:ponytail', 'bundle:missing', 'skill:obsidian'], samplePlan);
  assert.ok(result.tools.includes('mcp__drawio__create_new_diagram'));
  assert.ok(result.sections.includes('mcp:drawio') && result.sections.includes('ponytail'));
  assert.ok(result.skills.includes('ponytail') && result.skills.includes('obsidian'));
  assert.deepEqual(result.mcpServers, ['drawio']);
  assert.deepEqual(result.missing, ['bundle:missing']);
  assert.equal(result.chars, 2420);
});

test('groups have single membership and tri-state bulk updates solidify presets', () => {
  const g1 = createGroup(emptyStore(), '开发').group;
  const g2 = createGroup(g1 && createGroup(emptyStore(), '开发').store, '写作').group;
  let store = createGroup(createGroup(emptyStore(), '开发').store, '写作').store;
  store = moveMemberToGroup(store, 'bundle:ponytail', g1.id);
  store = moveMemberToGroup(store, 'mcp:photoshop', g1.id);
  store = moveMemberToGroup(store, 'bundle:ponytail', g2.id);
  assert.deepEqual(store.groups.find((g) => g.id === g1.id).memberIds, ['mcp:photoshop']);
  assert.deepEqual(store.groups.find((g) => g.id === g2.id).memberIds, ['bundle:ponytail']);

  const { store: withPreset } = createPreset(store, { name: 'P', disabledIds: ['skill:obsidian'] });
  const bound = setRulePreset(withPreset, 'D:\\W', 'p-1');
  const bulkDisabled = setGroupMembersEnabled(bound, 'D:\\W', store.groups[0].memberIds, false);
  assert.equal(bulkDisabled.rules['d:/w'].kind, 'custom');
  assert.ok(bulkDisabled.rules['d:/w'].disabledIds.includes('skill:obsidian'), 'kept preset list when detaching');
  assert.ok(bulkDisabled.rules['d:/w'].disabledIds.includes('mcp:photoshop'));
});

test('standalone items and ownership changes never leave ghost disabled references', () => {
  const item = itemIdOf('tool', 'mystery_tool');
  let store = setStandaloneItem(emptyStore(), item, true);
  store = toggleTopObject(store, 'D:\\W', item, false);
  assert.ok(store.standaloneItems.includes(item));

  // Removing standalone status strips all custom, preset and group references.
  const p = createPreset(store, { name: 'P', disabledIds: [item] });
  const withGroup = createGroup(p.store, 'G2');
  const grouped = moveMemberToGroup(withGroup.store, item, withGroup.group.id);
  const cleaned = setStandaloneItem(grouped, item, false);
  assert.deepEqual(cleaned.rules['d:/w'].disabledIds, []);
  assert.deepEqual(cleaned.presets[0].disabledIds, []);
  assert.ok(cleaned.groups.every((g) => !g.memberIds.includes(item)));

  // Moving a standalone item into an owner strips its standalone id and records assignment.
  let s2 = setStandaloneItem(emptyStore(), item, true);
  s2 = toggleTopObject(s2, 'D:\\W', item, false);
  const assigned = assignItem(s2, item, 'bundle:ponytail');
  assert.equal(assigned.assignments[item], 'bundle:ponytail');
  assert.deepEqual(assigned.rules['d:/w'].disabledIds, []);

  // Linking an independent MCP to a bundle removes the MCP's standalone top id.
  let s3 = toggleTopObject(emptyStore(), 'D:\\W', 'mcp:photoshop', false);
  s3 = setLink(s3, 'mcp:photoshop', 'bundle:drawio');
  assert.deepEqual(s3.rules['d:/w'].disabledIds, []);
  assert.equal(s3.links['mcp:photoshop'], 'bundle:drawio');
});

test('normaliseStore isolates malformed fields and repairs dangling preset bindings', () => {
  const store = normaliseStore({
    revision: 7,
    rules: {
      'D:\\Good': { kind: 'custom', disabledIds: ['mcp:photoshop', 'bad-id', 123] },
      'D:\\Dangling': { kind: 'preset', presetId: 'p-404' },
      'D:\\Bad': { kind: 'weird' },
    },
    presets: [{ id: 'p-1', name: 'ok', disabledIds: ['bundle:ponytail'] }, 'junk'],
    groups: [{ id: 'g-1', name: 'g', memberIds: ['mcp:photoshop', 'mcp:photoshop'], order: 1 }, null],
  });
  assert.deepEqual(store.rules['d:/good'], { kind: 'custom', disabledIds: ['mcp:photoshop'] });
  assert.deepEqual(store.rules['d:/dangling'], { kind: 'custom', disabledIds: [] });
  assert.equal(store.rules['d:/bad'], undefined);
  assert.equal(store.presets.length, 1);
});
