/**
 * dsh-focused-workspaces — Host entry.
 *
 * Per-directory context focus across plugins, MCP servers and skills. Plugins
 * still load globally; per agent we narrow only the model-visible footprint for
 * the directory rules matching that agent's current working directory.
 */
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Store } from './lib/store.mjs';
import { createCollector } from './lib/collector.mjs';
import { createRuntime } from './lib/runtime.mjs';
import { createHttpApi } from './lib/routes.mjs';
import { createFocusedWorkspacesTool, TOOL_NAME } from './lib/tool.mjs';

export const name = 'dsh-focused-workspaces';
export const inject = ['tools', 'webServer'];

function storeFilePath() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return join(home, 'data', 'focused-workspaces.json');
}

export function apply(ctx, config = {}) {
  let runtime = null;
  let toolDisposer = null;

  const syncAgentTool = (enabled) => {
    if (config?.agentTool === false) enabled = false;
    if (!enabled && toolDisposer) {
      try { toolDisposer(); } catch { /* already gone */ }
      toolDisposer = null;
      return;
    }
    if (enabled && !toolDisposer) {
      try {
        toolDisposer = ctx.tools.register(createFocusedWorkspacesTool(runtime));
      } catch (error) {
        ctx.logger?.warn?.(`[focused-workspaces] 只读工具 ${TOOL_NAME} 注册失败：${error?.message ?? error}`);
      }
    }
  };

  const store = new Store({
    file: storeFilePath(),
    logger: ctx.logger,
    onExternalChange: () => {
      void runtime?.refreshPlanAndReconcile({ force: false }).then(() => syncAgentTool(store.snapshot.settings.agentTool));
    },
  });

  const collector = createCollector(ctx);
  collector.bindStoreGetter(() => store.snapshot);
  runtime = createRuntime(ctx, { store, collector, config });
  const api = createHttpApi(ctx, {
    store,
    runtime,
    collector,
    config,
    onAgentToolToggle: (enabled) => syncAgentTool(enabled),
  });

  ctx.effect(() => api.registerRoutes(), 'focused-workspaces: http routes');

  ctx.effect(() => {
    store.startWatching();
    syncAgentTool(store.snapshot.settings.agentTool);
    void runtime.start();
    return () => {
      runtime.dispose();
      store.dispose();
      if (toolDisposer) {
        try { toolDisposer(); } catch { /* ignore */ }
        toolDisposer = null;
      }
    };
  }, 'dsh-focused-workspaces: lifecycle');
}
