[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

# Focused Workspaces (dsh-focused-workspaces)

English | [简体中文](./README.zh.md)

Keep plugins loaded globally while removing unrelated plugins, MCP servers and skills from the model's context per folder. Operates on whole plugin bundles or whole MCP servers by default, with linked presets and cross-type groups.

## Capabilities

- **Bundle-wide context narrowing**: disabling a plugin bundle also hides its tools, prompt sections, runtime contexts, linked MCP servers and bundled skills — no per-tool checklists needed.
- **Standalone MCP handling**: manage MCP servers that do not belong to a plugin bundle by `serverName`.
- **Bundled vs standalone skill visibility**: skills provided by a plugin bundle are grouped inside that bundle and switch with it. Only skills that do not belong to a plugin bundle are managed as standalone skills controlling the model skill catalog, the `skill` tool, `/skill-name` invocation and the slash menu inside a workspace.
- **Linked presets**: editing a preset syncs to every bound directory rule. Changing a switch inside a bound directory snapshots its current full list into a custom rule instead of mutating the preset.
- **Cross-type groups**: mix bundles (including their bundled skills), built-in modules, standalone MCP servers and standalone skills into groups. Manage membership on the main panel and toggle groups in bulk from both the workspace dialog and the preset editor.
- **Fast, optimistic UI**: non-inventory edits reuse the collected inventory instead of rescanning or flushing the skill cache. Startup and new sessions read only the cached catalogs of live sessions and the prompt surfaces of the presets they use; they never run the cross-workspace, cross-preset management inventory. That full inventory is built only when the management panel opens or the user refreshes, and preset scopes are no longer crossed with every workspace folder. When the inventory is pending or has failed, the UI shows that state rather than zero counts, and mounted panels or dialogs refresh automatically once collection completes. Creating, moving and sorting presets/groups update the view optimistically, with skeleton placeholders on first load.

## Core concepts

- **Plugin bundle**: a bundle package. Disabling it also disables its linked MCP servers and bundled skills. Links can be corrected on the Diagnostics page.
- **Built-in capability module**: a row inside a core composition bundle (`dsh-base`, `dsh-web-app`) with its own model context contribution (such as subagents or web search). Shown under a collapsible "Built-in features" section in the workspace dialog.
- **Standalone MCP server**: an MCP server by `serverName` not linked to a bundle. Disabling it does all four of these:
  1. Hides `mcp__<server>__*` tools (including `load_tools`) and blocks their dispatch;
  2. Blanks prompt sections `mcp:<server>` and `mcp:<server>:tools`;
  3. Removes the server name from the shared `mcp-resource-servers` section;
  4. Blocks `list_mcp_resources`, `list_mcp_resource_templates` and `read_mcp_resource` calls whose `server` argument names that server — without affecting other enabled MCP servers in the same workspace.
- **Bundled skill vs standalone skill**: a skill attributed to a plugin bundle is folded into that bundle's expandable details (name, description, `≈ tokens` and status badge) and switches only with the whole bundle, never individually. Only skills from non-plugin sources are standalone switchable skills. Skills disabled at their source show a read-only "Disabled globally" badge; this plugin is subtract-only and cannot force-enable them.
- **Top-level object**: plugin bundles, built-in modules, standalone MCP servers, standalone skills, loose non-MCP profile plugin rows with context contributions, and unassigned context items you explicitly turn into standalone items ("Standalone items" section). `disabledIds` and group members reference these top-level ids; bundled skills are not standalone top-level objects.
- **Group**: a cross-type set of objects (members sorted by name, each object in at most one group) used for bulk enable/disable in the workspace dialog. Objects outside every group are "Ungrouped".
- **Local rule switch value**: a switch always shows and edits the local rule value (preset draft or folder `disabledIds`) and never gets rewritten or locked by global source state. Items disabled globally at their source keep the yellow "Disabled globally" badge: if locally enabled, a subtitle notes it is not active now and resumes automatically once enabled globally; if locally disabled, global re-enablement leaves it disabled. Group tri-state switches and group header counts also follow local rule values (`on` when all members are locally enabled, `partial` for a subset, `off` for none; clicking a partial switch enables all locally first, then disables all). Bulk enable and disable write the exact same member id set; globally disabled members are included and follow the resulting local rule once re-enabled globally.

## Install

Requires DSH `>=0.4.0-rc.1 <0.5.0-0` (APIs verified against `0.4.0-rc.1`). Workspace directories are resolved through the host's default-environment `mainDirectory()`; upgrading this plugin preserves the existing `version: 1` configuration format.

Add this directory on the Plugins page (or run `plugin_manager` `install_bundle` on it). If DSH reports `restart-required` (`package-moved`) when adding a newly linked local package, restart DSH once to activate it.

Two UI entry points are available after installation:

- A workspace row's "…" menu in the left sidebar → **Focus rules…** (opens the rules dialog for that workspace);
- The **Focused workspaces** navigation entry in the left sidebar (opens the main panel with **Presets**, **Groups** and **Diagnostics** tabs).

## Usage

### Workspace dialog (current workspace only)

- Top bar shows the rule source badge (default all enabled, inherited from parent, bound preset, or custom rule) and estimated token savings (only objects currently effective are counted; globally disabled items never inflate savings).
- **Preset selector**: fixed choices of a reset option ("Default (all enabled)" or "Inherit parent folder rule") plus preset names. An inherited preset is shown as "Inherited preset: name" and can be clicked to bind this folder explicitly to the same preset. Resetting the rule shows a toast with **Undo**. Switching from a non-empty custom list to a preset asks for confirmation first.
- **Switches and group toggles**: changing a switch or group snapshots the current effective list into a custom rule for this folder, leaving presets untouched. Detaching from a bound preset shows a toast with a **Rebind preset** shortcut. All toasts float in the top-right corner without shifting rows.
- **New preset from current list…**: opens the shared preset creation dialog with "Current workspace list" preselected as initial content; nothing is written until you confirm a name.
- **Grouped switch tree**: by default shows groups as collapsible dividers with member rows underneath (switch to **By type** to view by category with group tags).
  - Each group header separates its left expand/collapse area from its right tri-state switch. Empty groups show `0 items` with a disabled switch.
  - The **Ungrouped** node has expand/collapse only, never a bulk switch, so core tools cannot be disabled by one accidental click.
- **Switch and group convention**: switches, group tri-state and the "Only disabled or globally disabled" filter all follow [Local rule switch value](#core-concepts). When a batch edit leaves the effective local list unchanged, nothing is written to disk, `revision` stays unchanged, and a preset binding is not detached into a custom rule.
- **Search filtering**: a sticky search bar above the list (magnifier icon, contrasting input surface, match counter and clear button) searches by name, package, description and bundled skill names/descriptions. Searching a bundled skill locates and auto-expands its bundle details filtered to the match; group structure is preserved in place and collapsed groups or type sections expand automatically while filtering to reveal matches, empty groups are hidden and an explicit empty state appears when nothing matches. Items can still be collapsed manually.
- **Read-only details and one panel entry**: row details are read-only; a single **Open in full panel** button in the footer opens the main panel, and a link leads to Diagnostics for ownership corrections.
- Changes auto-save immediately and **apply from the next model request**, including already-open sessions. Tool results or skill bodies already written into conversation history stay in history.

### Main "Focused workspaces" panel


#### Presets

- Reusable block lists shared across folders (distinct from host Agent presets).
- **New preset**: opens a modal to enter a name and choose initial content (blank or copied from an existing preset) before creating anything — no default names to rename afterwards. **Save a copy** and the workspace dialog's "New preset from current list…" open the same dialog pre-filled appropriately.
- **Single draft model**: name, item switches and group bulk switches in the **By group** view share one local draft committed by **Save preset** (group switches edit the draft only and take effect on save, as noted in their tooltip); unsaved drafts survive switching tabs or presets and are kept on failed saves. Edits made while a save request is still in flight are kept for the next save rather than wiped by the previous response. Switches follow [Local rule switch value](#core-concepts). Duplicate names show the automatic name in advance. Deletion uses a danger confirmation and converts bound directories to custom rules with the same list.
- **Bound directories**: the selector excludes already-bound folders and shows full paths; unbinding keeps the list as a custom rule.

#### Groups

- Manages **membership and order only** (no enable switches here; switch rules live in the workspace dialog for live changes and in the preset editor for preset drafts). Each object belongs to at most one group; bundled skills stay inside their bundle row and cannot be grouped separately.
- **Independent per-pane search**: the left groups pane header and the right Ungrouped card header each have a list-attached search bar (the left bar includes the "New group" button). The left filters group members and the right filters the ungrouped pool independently; both locate a bundled skill on its parent plugin row and expand matching details.
- **Two-level tree**: each group name is a collapsible divider with its members underneath (sorted by name). Descriptions clamp to 2 lines with full text on hover; bundle rows expand to show bundled skill details (including read-only "Disabled globally" badges for skills disabled at source).
- **Ungrouped dock**: the ungrouped card fills the remaining viewport height and scrolls internally (no fixed 560px cap wasting space below; stacks below the left pane with a bounded height on narrow screens). Its card header and search bar stay fixed while the list scrolls, and the area accepts drops to remove items from groups.
- **Drag and menus**: drag member rows onto groups, use header handles to reorder groups, or use each row's `⋯` **Move to…** menu (checkmark on current group, keyboard accessible) instead of a native `<select>`.
- **Create and rename**: "New group" opens a name prompt before creating; rename, move up/down and delete live in the group's `⋯` menu with member counts in delete confirmations.

#### Diagnostics

- Banner clarifies that ownership changes are global (how switches are organised) and never change existing workspace enable/disable states.
- **Unassigned context items**: separate sections for tools, sections and contexts with character counts. Multi-select to **assign in batch** or **make standalone in batch** (individual failures never abort the rest; a summary toast reports counts). Each owner selector supports search and groups bundles separately from built-in modules. Standalone items appear under **Standalone items** in the workspace dialog.
- **Manual ownership & standalone items**: review, reassign, **Restore auto ownership** or unmark standalone items at any time — corrections are reversible. Leaving standalone state or changing links strips stale standalone disabled references.
- **Link correction**: one search box filters both MCP servers and skills; choose auto link or a specific bundle. Bundled skills can be relinked to a different bundle to correct attribution, but cannot be set to "Do not link to a bundle (manage separately)" (the option is disabled with an explanatory hint); only standalone skills support standalone management.
- **Configuration recovery**: when reading, parsing, version or field validation, backup or automatic migration fails, the top of Diagnostics shows a recovery card with the exact error, original file and backup paths. It offers downloads for the original and retained backup, re-reading and validation, and restore from the backup. Ordinary edits do not update the view optimistically and the server rejects writes while locked. Restoring backs up the current file again and clears the lock only after the restored file is re-read and validated.
- **Technical details & activity log**: collapsed by default, holding the live session table (localised rule labels, full counts, copyable session IDs), a timings card (last collection run, either runtime narrowing or management inventory; skill reads count/time; prompt assembly and source fallback time; runtime reconciliations and slowest `agent/created` hook; inventory cache hits), missing-reference notes, inventory warnings, backup download, store path, the `focused_workspaces` read-only tool switch and event logs. Pending, refreshing, incomplete and failed inventory states show their status and retry action on the affected views instead of presenting unresolved objects as zero counts.
- **Attribution**: combines built-in mappings, prefix aliases and bounded static source scanning. Overly broad aliases and shared multi-owner `guidance` sections never force ownership. Standalone items take precedence over auto-attribution, and items explicitly kept unassigned live only in the manual-corrections list rather than reappearing as unassigned. Static scans only accept literals with tool-definition context and read files asynchronously, cached per directory and invalidated on package changes. The link-correction card also lists stale links pointing to missing targets so you can clear them by restoring auto link.

### Directory matching

Matching uses the session's **live current working directory** (including host moves; subagents match their own directory, which defaults to the parent's). Paths are normalised (forward slashes, no trailing slash, lowercase) and matched to the **deepest configured ancestor directory**. A rule on `D:\Foo` covers all its subdirectories and in-tree worktrees; directories with no matching ancestor allow everything by default. When a remote exec host is selected, tool, section and skill visibility all still follow the session's local working-directory rule.

## Read-only model tool

By default a read-only `focused_workspaces` tool is registered (disable it on the Diagnostics page or with row config `agentTool: false`):

- `action: 'status'` (default): current session directory, matched rule, preset/custom source, and hidden tools, sections, contexts, skills and MCP servers.
- `action: 'list'`: summary of all top-level objects and whether each is disabled in this session; returns `inventoryReady: false` with a notice instead of objects while the management inventory is unavailable or incomplete.

The model **cannot** edit or relax rules with it (loosening policy stays user-only). `focused_workspaces` and `run_code` are protected and never hidden by this plugin.

## Storage and resilience

- Single JSON file at `$DSH_HOME/data/focused-workspaces.json` (`%USERPROFILE%\.dsh\data\focused-workspaces.json` on Windows). External reloads and local writes share one serial queue so concurrent edits never overwrite each other; no-op reconciliations never rewrite disk or bump `revision`.
- **Runtime-plan resilience and live skill changes**: if a refresh fails to read plugin bundles, global prompt surfaces or the global skill list, the result is marked incomplete and an already-loaded plan keeps its previous narrowing rules instead of loosening visibility. Host events refresh only the runtime narrowing plan through one shared debounce (`plugin-manager/changed` at 400ms, `skills/change` at 800ms). Each run invalidates both this plugin's runtime-plan and management-inventory caches (keeping package-directory and static-scan caches) and marks the management inventory stale so the next panel open rebuilds it on demand. Refreshes run through a serial queue so scans never overlap in parallel or overwrite newer plans out of order.
- **Non-blocking session binding and runtime narrowing**: event listeners register synchronously at startup. The `agent/created` callback returns immediately, attaches hooks with the current state, and schedules an asynchronous refresh of the runtime narrowing plan without awaiting skill discovery. That plan reads only the live sessions' catalogs through the host's cached `snapshot` (a cold miss is collected and cached by the host as usual) plus the prompt surfaces of the presets those sessions use. With no live sessions it reads just one cached global catalog. A new session using another folder or preset recomputes only this small plan, and reconciliation then fills in concrete deny sets. Cross-workspace, cross-preset management inventory never participates in startup, session creation or slash menus. Startup and disposal never call `skills.invalidateCache()`, because this plugin filters after `snapshot` returns cached results and the host cache only holds unfiltered catalog entries.
- **On-demand management inventory**: the full inventory is built by `getPlan` only when the management panel opens or the user refreshes. Its skill reads call the registry's `collectFresh` directly (bypassing the session-shared 128-entry `collectCache`) inside an `AsyncLocalStorage` scope that skips filesystem provider `observeRoots`, so they never evict session skill cache entries or register 100ms polling watchers on cold directories. Sources are the global layer, project skills for each registered workspace folder (global scope), live agent catalogs, and each agent preset scope once; preset scopes are no longer crossed with every workspace folder, and each batch read yields to the event loop between folders, agents and presets. Locally disabled standalone skills stay in the inventory; each preset is listed once via `presets.list` and gets one `acquireScope` lease (with timeout disposal fallback), and one failing source only records a warning. Runtime and inventory results are cached separately and memoised by inventory result plus store snapshot reference, and `disabledIds` expansion and directory policy resolution are cached. Filtering for the model skill catalog, the `skill` tool, `/name` and the slash menu is unchanged.
- **Pending and failed inventory**: the state API distinguishes `pending`, `ready`, `refreshing` and `error`. A panel request waits at most 8 seconds for the first inventory (15 seconds on manual refresh); a timeout ends only that request's wait while collection continues in the background and later requests share the in-flight task. Without a complete inventory `plan` is `null`, so the UI shows a loading or error state. With a complete inventory, a slow refresh keeps returning the previous result marked as refreshing, and an incomplete or failed refresh keeps that result with warnings. Manual refreshes and retries show immediate busy feedback, and the workspace dialog also explains when it is showing a previous or unfinished result. Only complete results replace the cache. Mounted pages poll automatically while the state is `pending` or `refreshing`, backing off from 0.5 seconds up to a 5-second cap; transient network errors keep the backoff retry alive, and polling stops when ready, after an explicit failure, or when panels, dialogs or the plugin unmount.
- **Write conflicts and error reporting**: input validation errors (empty directory, missing preset, link to an unloaded bundle) return HTTP 400, separate from internal faults (500). On a revision conflict (409, meaning nothing was written) the client syncs the latest revision and retries once automatically. Structural mutations are treated as saved once committed: if the background inventory refresh times out (8s) or fails afterwards, only a warning toast is shown instead of a false save failure.
- Atomic temp-file rename, serial write queue, and `revision` compare-and-swap so concurrent windows never blindly overwrite newer state. **Download configuration backup** on Diagnostics exports a copy of the current in-memory settings.
- **Configuration recovery and write locking**: the store keeps `version: 1`; existing rules, presets, group order, links, settings and `revision` keep their original meaning. Corrupt JSON, future versions, unknown fields, validation failures that would drop or repair data, and migration backup or write failures stop normal edits and background migration writes while preserving the original file. Diagnostics offers original and backup downloads, re-read validation and restore. A corrupt external edit retains the last valid memory snapshot instead of resetting or downgrading it; the file must be repaired and validated before the lock clears.
- **Bundled-skill reconciliation**: only a complete management inventory triggers reconciliation, which cleans stale per-skill `skill:` entries in `disabledIds`, group member references and `independent` links pointing to skills now owned by a bundle. A skill snapshot with `complete: false`, a non-cacheable `collectFresh()` result or incomplete workspace-directory resolution also marks inventory incomplete. Inside the migration write transaction, a `.before-migration-<timestamp>.bak` copy is checked byte-for-byte before writing; backup or write failure leaves the original unchanged, and repeated migrations write nothing and do not bump `revision`. If previously singly-disabled skills resume with their bundle, a one-time warning toast names the affected bundles and records a warning event; standalone skills' rules and groups are untouched.

## Scope and known limits

- **Own rules only**: this plugin does not import or read other plugins' configuration files, and it **does not detect or handle conflicts or overlapping features with other similar gating plugins**. If multiple per-directory gating plugins run at the same time, each applies its own rules independently.
- **Subtract-only**: cannot bring back plugins, MCP rows or skills disabled globally at their source. If agent preset or other policy layers also mask an object, the effective visibility is the intersection.
- **No skill installation or global switches**: installing, uninstalling and globally enabling skills belong to skill managers or profile configuration; this plugin only controls per-workspace visibility.
- **Attribution inference**: the host does not record tool ownership. Auto-attribution combines prefixes, `guidance.section`, namespaces, built-in module mappings and bounded static scanning. Unmatched items stay enabled and can be claimed on the Diagnostics page.
- **Protected items**: `complete: true` prompt sections, the shared `mcp-resource-servers` list section and required runtime contexts are never blanked as a whole (`mcp-resource-servers` only filters out disabled server names and cannot be made a standalone item; legacy stray references are cleaned on load). Tools registered directly on an `agent.ctx` layer are blocked by guard.
- **Skill registry scope**: skill filtering wraps the root `ctx.skills` registry instance; profiles mounting completely separate per-preset skill registry instances are not guaranteed to be covered.

## Development

```bash
npm run build   # node scripts/build-client.mjs — zero external build deps, emits single-file client.js
npm test        # node scripts/run-tests.mjs — policy, store, collector, runtime, routes, optimistic controller and component render tests
npm run bench   # node scripts/bench-performance.mjs — simulated 128-entry cache & watcher benchmark scenarios
npm run check   # node --check on index.js and client.js
```

When `BENCH_HEAD_LIB_DIR` points to a baseline `lib` folder, `npm run bench` runs both baseline and current `lib` and prints a side-by-side JSON comparison (cold-plan `agent/created` wait, skill reads per management inventory build, catalog reads on runtime start, cache writes/evictions and watcher observations per build, and full builds triggered by an event burst).

Client sources live in [src/client/](./src/client/); shared pure logic lives in [lib/policy.mjs](./lib/policy.mjs) and [lib/plan.mjs](./lib/plan.mjs). The bundler [scripts/build-client.mjs](./scripts/build-client.mjs) only accepts single-line `import`/`export` statements. Run `npm run build` after editing client sources; do not edit the generated `client.js` directly.
