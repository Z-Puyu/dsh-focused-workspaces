/** Read registered workspaces through DSH 0.4's default-environment directory API. */
export function readWorkspaceDirectories(registry, onError = () => {}) {
  const workspaces = [];
  if (!registry || typeof registry.list !== 'function') return { workspaces, complete: true };
  const environments = registry.environments;
  if (typeof environments?.mainDirectory !== 'function') {
    onError('读取工作区目录失败：宿主未提供工作区环境目录接口');
    return { workspaces, complete: false };
  }

  let rows;
  try {
    rows = registry.list();
  } catch (error) {
    onError(`列出工作区失败：${error?.message ?? error}`);
    return { workspaces, complete: false };
  }

  let complete = true;
  for (const workspace of rows ?? []) {
    if (!workspace?.id) {
      complete = false;
      onError('读取工作区目录失败：工作区记录缺少 id');
      continue;
    }
    try {
      const path = environments.mainDirectory(workspace.defaultEnvironmentId);
      if (typeof path !== 'string' || !path.trim()) {
        complete = false;
        onError(`工作区“${workspace.id}”没有可用的主目录`);
        continue;
      }
      workspaces.push({ id: workspace.id, title: String(workspace.title ?? ''), path });
    } catch (error) {
      complete = false;
      onError(`读取工作区“${workspace.id}”的主目录失败：${error?.message ?? error}`);
    }
  }
  return { workspaces, complete };
}
