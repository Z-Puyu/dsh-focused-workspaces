[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

# Focused Workspaces (dsh-focused-workspaces)

English | [简体中文](./README.zh.md)

Keep plugins loaded globally while removing unrelated plugins, MCP servers and skills from the model's context per folder. Operates on whole plugin bundles or whole MCP servers by default, with linked presets and cross-type scenario groups.

## Capabilities

- **Bundle-wide context narrowing**: disabling a plugin bundle also hides its tools, prompt sections, runtime contexts, linked MCP servers and bundled skills — no per-tool checklists needed.
- **Standalone MCP handling**: manage MCP servers that do not belong to a plugin bundle by `serverName`.
- **Standalone skill visibility**: choose whether a skill appears in the model skill catalog, the `skill` tool, `/skill-name` invocation and the slash menu inside a workspace.
- **Linked presets**: editing a preset syncs to every bound directory rule. Changing a switch inside a bound directory snapshots its current full list into a custom rule instead of mutating the preset.
- **Cross-type scenario groups**: mix bundles, built-in modules, standalone MCP servers and standalone skills into groups, with drag-and-drop organisation and bulk group enable/disable.

## Core concepts

- **Plugin bundle**: a bundle package. Disabling it also disables its linked MCP servers and bundled skills. Links can be corrected on the Diagnostics page.
- **Built-in capability module**: a row inside a core composition bundle (`dsh-base`, `dsh-web-app`) with its own model context contribution (such as subagents or web search). Shown under a collapsible "Built-in features" section in the workspace dialog.
- **Standalone MCP server**: an MCP server by `serverName` not linked to a bundle. Disabling it does all four of these:
  1. Hides `mcp__<server>__*` tools (including `load_tools`) and blocks their dispatch;
  2. Blanks prompt sections `mcp:<server>` and `mcp:<server>:tools`;
  3. Removes the server name from the shared `mcp-resource-servers` section;
  4. Blocks `list_mcp_resources`, `list_mcp_resource_templates` and `read_mcp_resource` calls whose `server` argument names that server — without affecting other enabled MCP servers in the same workspace.
- **Standalone skill**: controls model-facing visibility in this workspace. Skills disabled at their source are shown greyed out as globally disabled and cannot be force-enabled here.
- **Top-level object**: plugin bundles, built-in modules, standalone MCP servers, standalone skills, loose non-MCP profile plugin rows with context contributions, and unassigned context items you explicitly mark as standalone. `disabledIds` and group members reference these top-level ids.

## Install

Requires DSH `>=0.3.0-rc.5 <0.4.0-0` (APIs verified against `0.3.0-rc.5`).

Add this directory on the Plugins page (or run `plugin_manager` `install_bundle` on it). If DSH reports `restart-required` (`package-moved`) when adding a newly linked local package, restart DSH once to activate it.

Two UI entry points are available after installation:

- A workspace row's "…" menu in the left sidebar → **Focus rules…** (opens the rules dialog for that workspace);
- The **Focused workspaces** navigation entry in the left sidebar (opens the main panel for presets, groups and diagnostics).

## Usage

### Workspace dialog (current workspace only)

- Top bar shows the workspace, directory, rule source (preset, custom, inherited from parent folder, or default all-enabled) and estimated token savings.
- **Preset selector**: bind a preset in one click. Changing any switch or bulk-toggling a group snapshots the full effective list into this directory's own custom rule — the original preset or parent rule is left untouched. Re-bind via the preset selector, or clear this directory's rule (shown only when this directory has its own rule) to resume inheritance.
- **Copy as new preset**: creates a global preset named `<workspace> 专注预设` (with a numeric suffix if needed) from the full effective list without changing the current binding. Rename or edit it later on the Presets tab of the main panel.
- **Scenario groups**: each group row is a tri-state button (all / partly / none enabled). Clicking it toggles between enabling and disabling the whole group (partly enabled goes to all enabled).
- **Read-only details**: expanding a row lists its tools, sections, contexts, skills and MCP servers for reference only. Ownership changes live on the Diagnostics page.
- Changes auto-save immediately and **apply from the next model request**, including already-open sessions. Tool results or skill bodies already written into conversation history stay in history.

### Main "Focused workspaces" panel

- **Presets**: manage the global preset library (create, rename, duplicate, delete, bind/unbind directories). Editing a preset's list happens in a per-preset local draft (switching presets keeps unsaved drafts) and is applied with the explicit **Save preset** button. Deleting a preset asks for confirmation and converts bound directories to custom rules with the same list so nothing gets unblocked.
- **Groups**: manage global group definitions and membership. Each top-level object belongs to at most one custom group. Drag objects between the pool and groups, drop objects onto group rows, drag group rows to reorder, or use the keyboard-accessible native dropdown to move members. Bulk enable/disable is performed in the workspace dialog.
- **Diagnostics**:
  - Unassigned context items stay enabled and off the main list. Claim them into a plugin or module (ownership only) or mark them standalone (which then appear under "Other standalone items" in the workspace dialog). Claiming or unmarking strips old references from rules, presets and groups so no invisible disabled entries remain.
  - Link correction: review, add or undo MCP-to-bundle and skill-to-bundle links (choose auto link or keep independent).
  - Active session match table, configuration backup download, store path, warning/error logs, and a switch for the read-only model tool `focused_workspaces`.

### Directory matching

Matching uses the session's **live current working directory** (including host moves; subagents match their own directory, which defaults to the parent's). Paths are normalised (forward slashes, no trailing slash, lowercase) and matched to the **deepest configured ancestor directory**. A rule on `D:\Foo` covers all its subdirectories and in-tree worktrees; directories with no matching ancestor allow everything by default.

## Read-only model tool

By default a read-only `focused_workspaces` tool is registered (disable it on the Diagnostics page or with row config `agentTool: false`):

- `action: 'status'` (default): current session directory, matched rule, preset/custom source, and hidden tools, sections, contexts, skills and MCP servers.
- `action: 'list'`: summary of all top-level objects and whether each is disabled in this session.

The model **cannot** edit or relax rules with it (loosening policy stays user-only). `focused_workspaces` and `run_code` are protected and never hidden by this plugin.

## Storage and resilience

- Single JSON file at `$DSH_HOME/data/focused-workspaces.json` (`%USERPROFILE%\.dsh\data\focused-workspaces.json` on Windows).
- Atomic temp-file rename, serial write queue, and `revision` compare-and-swap so concurrent windows never blindly overwrite newer state. Use **Download configuration backup** on the Diagnostics page to export a copy of your current settings.
- Corrupt JSON is copied to `.corrupt-<timestamp>.bak` before falling back and reported on the Diagnostics page; malformed individual entries are skipped in isolation. External file edits are watched, debounced and hot-reloaded.

## Scope and known limits

- **Own rules only**: this plugin does not import or read other plugins' configuration files, and it **does not detect or handle conflicts or overlapping features with other similar gating plugins**. If multiple per-directory gating plugins run at the same time, each applies its own rules independently.
- **Subtract-only**: cannot bring back plugins, MCP rows or skills disabled globally at their source. If agent preset or other policy layers also mask an object, the effective visibility is the intersection.
- **No skill installation or global switches**: installing, uninstalling and globally enabling skills belong to skill managers or profile configuration; this plugin only controls per-workspace visibility.
- **Attribution inference**: the host does not record tool ownership. Auto-attribution combines prefixes, `guidance.section`, namespaces, built-in module mappings and bounded static scanning. Unmatched items stay enabled and can be claimed on the Diagnostics page.
- **Protected items**: `complete: true` prompt sections and required runtime contexts are never hidden. Tools registered directly on an `agent.ctx` layer are blocked from executing by guard.
- **Skill registry scope**: skill filtering wraps the root `ctx.skills` registry instance; profiles mounting completely separate per-preset skill registry instances are not guaranteed to be covered.

## Development

```bash
npm run build   # node scripts/build-client.mjs — zero external build deps, emits single-file client.js
npm test        # node scripts/run-tests.mjs — policy, store, runtime, routes and component render tests
npm run check   # node --check on index.js and client.js
```

Client sources live in `src/client/`; shared pure logic lives in `lib/policy.mjs` and `lib/plan.mjs`. Run `npm run build` after editing client sources; do not edit the generated `client.js` directly.
