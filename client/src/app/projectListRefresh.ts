// 项目列表刷新策略：进行中或未到 100% 时轮询；任务 SSE 到了立刻再拉一次。
export const PROJECT_LIST_POLL_MS = 4000;
export const PROJECT_LIST_SSE_DEBOUNCE_MS = 800;

export function projectListRefetchIntervalMs(
  projects: Array<{ progress?: number; status?: string }> | undefined,
): number | false {
  const list = projects ?? [];
  const inFlight = list.some((project) => (project.progress ?? 0) < 100 || project.status === 'active' || project.status === 'draft');
  return inFlight ? PROJECT_LIST_POLL_MS : false;
}
