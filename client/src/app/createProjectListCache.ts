/** 新建项目后立刻写入列表缓存，避免等慢的 GET /projects 才关弹窗。 */
export function mergeCreatedProjectIntoList<T extends { id: number }>(
  prev: T[] | undefined,
  created: T,
): T[] {
  const list = prev ?? [];
  if (list.some((p) => p.id === created.id)) {
    return list.map((p) => (p.id === created.id ? { ...p, ...created } : p));
  }
  return [created, ...list];
}
