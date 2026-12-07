export const CONTENT_RETRIEVAL_PREFETCH_AHEAD = 2;

/** 预取「当前正在处理的小节」之后的 1–2 节，与队头填写重叠；不包含当前节本身。 */
export function selectRetrievalPrefetchIndexes(
  length: number,
  currentIndex: number,
  ahead = CONTENT_RETRIEVAL_PREFETCH_AHEAD,
): number[] {
  const size = Math.max(0, Math.floor(Number(length) || 0));
  const start = Math.floor(Number(currentIndex) || 0);
  const window = Math.max(0, Math.floor(Number(ahead) || 0));
  const indexes: number[] = [];
  for (let step = 1; step <= window; step += 1) {
    const index = start + step;
    if (index >= 0 && index < size) indexes.push(index);
  }
  return indexes;
}

export function selectRetrievalPrefetchTargets<T>(
  targets: T[] | null | undefined,
  currentIndex: number,
  ahead = CONTENT_RETRIEVAL_PREFETCH_AHEAD,
): T[] {
  const list = Array.isArray(targets) ? targets : [];
  return selectRetrievalPrefetchIndexes(list.length, currentIndex, ahead).map((index) => list[index]);
}

export function createSectionRetrievalCache<T>() {
  const cache = new Map<string, Promise<T>>();
  return {
    has(id: string): boolean {
      return cache.has(String(id || ''));
    },
    remember(id: string, factory: () => Promise<T>): Promise<T> {
      const key = String(id || '');
      const existing = cache.get(key);
      if (existing) return existing;
      const pending = Promise.resolve().then(factory).catch((error) => {
        cache.delete(key);
        throw error;
      });
      cache.set(key, pending);
      return pending;
    },
    delete(id: string): void {
      cache.delete(String(id || ''));
    },
    clear(): void {
      cache.clear();
    },
    get size(): number {
      return cache.size;
    },
  };
}

/** 「正在填空」必须取 Pi 队头，不能取最后入队、仅在预取检索的小节。 */
export function resolveContentFillCurrentTitle(options: {
  piHeadTitle?: string | null;
  inFlightTitles?: Iterable<string> | Map<string, string> | null;
}): string {
  const head = String(options.piHeadTitle || '').trim();
  if (head) return head;
  const titles = options.inFlightTitles instanceof Map
    ? [...options.inFlightTitles.values()]
    : [...(options.inFlightTitles || [])];
  return String(titles[0] || '').trim();
}

export function shouldMarkContentSectionRunning(options: { isPrefetchOnly?: boolean } = {}): boolean {
  return options.isPrefetchOnly !== true;
}
