/** Read-only agent tool `focused_workspaces`: lets the model explain missing tools/skills in this workspace. */

export const TOOL_NAME = 'focused_workspaces';

export function createFocusedWorkspacesTool(runtime) {
  return {
    name: TOOL_NAME,
    description: [
      '查询当前工作区的上下文专注规则（只读，不可修改规则）。',
      'action=status（默认）：查看当前会话实时目录、命中的目录规则、预设绑定以及哪些插件/MCP/技能被工作区规则屏蔽；',
      'action=list：列出所有顶层可开关对象（插件包（含自带技能）、内置能力模块、独立 MCP、独立技能、独立项）及其在当前会话的启用状态。',
      '当用户要求使用某个工具或技能而它不可用时，用本工具确认是否被工作区规则禁用并告知用户。',
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'list'],
          description: '查询类型：status 当前会话生效明细；list 全部顶层对象摘要。',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    deferLoading: false,
    async execute(args, exec) {
      const action = args?.action ?? 'status';
      if (action === 'list') {
        const r = await runtime.getPlan(false);
        const status = await runtime.agentStatus(exec?.agent);
        const hidden = new Set(status.disabledTopLevelIds);
        return JSON.parse(JSON.stringify({
          cwd: status.cwd,
          policySource: status.source,
          inventoryReady: Boolean(r.plan),
          notice: r.plan ? undefined : '管理清单尚未就绪或采集不完整，暂时无法列出对象',
          objects: (r.plan?.objects ?? []).map((o) => ({
            id: o.id,
            title: o.title,
            kind: o.kind,
            globalEnabled: o.globalEnabled,
            disabledInThisSession: hidden.has(o.id),
            counts: o.counts,
          })),
        }));
      }
      return JSON.parse(JSON.stringify(await runtime.agentStatus(exec?.agent)));
    },
  };
}
