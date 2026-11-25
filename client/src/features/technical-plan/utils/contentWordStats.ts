import { countVisibleAnalysisChars } from '../../../shared/utils/visibleTextCount';

/** 正文「字」口径：可见字符（中文、标点、拉丁字母数字），不含空白。 */
export function countContentVisibleWords(content: string): number {
  return countVisibleAnalysisChars(content);
}

/**
 * 右侧总字数荣：只把可见目录最外层各章的展示字数加总。
 * 父节点字数已是子节之和，因此不会把章与子节重复计算。
 */
export function sumVisibleOutlineWords(
  items: Array<{ id: string }>,
  meta: Map<string, { words?: number }>,
): number {
  return items.reduce((sum, item) => sum + Math.max(0, Number(meta.get(item.id)?.words) || 0), 0);
}

/**
 * 可扩写的正文字数：只加生成叶子，排除固定格式填写节点。
 * 只用于扩写是否达到配置目标，不用于右上角总「字数」荣。
 */
export function sumExpandableLeafWords<T extends { id: string }>(
  leaves: T[],
  meta: Map<string, { words?: number }>,
  isExcluded: (item: T) => boolean,
): number {
  return leaves.reduce((sum, item) => (
    isExcluded(item) ? sum : sum + Math.max(0, Number(meta.get(item.id)?.words) || 0)
  ), 0);
}

/**
 * 扩写用的实时字数优先用任务统计里的 current_words；
 * 若统计尚未送达或仍是占位 0，则回退到本地可扩写合计。
 */
export function resolveDisplayWordCount(statsCurrentWords: number | undefined, localTotalWords: number): number {
  const local = Math.max(0, Number(localTotalWords) || 0);
  if (typeof statsCurrentWords === 'number' && Number.isFinite(statsCurrentWords)) {
    if (statsCurrentWords > 0 || local <= 0) return Math.max(0, Math.round(statsCurrentWords));
  }
  return local;
}

/** 目录生成配置里的「万字」换算为字数。 */
export function wordsFromWan(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 10000) : 0;
}

function positiveInt(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/**
 * 字数目标优先用当前任务已上报的区间，其次用目录生成时锁定的快照，最后用 STEP 03 配置。
 */
export function resolveWordControlTargets(input: {
  statsMinimumWords?: number;
  statsMaximumWords?: number;
  minWordsWan?: number;
  maxWordsWan?: number;
  snapshot?: Record<string, unknown> | null;
} = {}): { minimumWords: number; maximumWords: number } {
  const snapshot = input.snapshot && typeof input.snapshot === 'object' ? input.snapshot : {};
  const snapshotMin = positiveInt(snapshot.minimumWords ?? snapshot.minWords ?? snapshot.minimum_words)
    || wordsFromWan(snapshot.minWordsWan);
  const snapshotMax = positiveInt(snapshot.maximumWords ?? snapshot.maxWords ?? snapshot.maximum_words)
    || wordsFromWan(snapshot.maxWordsWan);
  return {
    minimumWords: positiveInt(input.statsMinimumWords) || snapshotMin || wordsFromWan(input.minWordsWan),
    maximumWords: positiveInt(input.statsMaximumWords) || snapshotMax || wordsFromWan(input.maxWordsWan),
  };
}

/** 右上角「字数目标」标签，例如 30000-40000；没有配置时返回 null。 */
export function formatWordControlTargetLabel(minimumWords: number, maximumWords: number): string | null {
  if (minimumWords > 0 && maximumWords > 0) return `${minimumWords}-${maximumWords}`;
  if (minimumWords > 0) return `${minimumWords}+`;
  if (maximumWords > 0) return `≤${maximumWords}`;
  return null;
}

/** 扩写进度按「可扩写当前字数 / 最低字数」计算，不做 5% 起步占位。 */
export function wordExpansionProgressPercent(currentWords: number, minimumWords: number, running = false): number {
  if (!(minimumWords > 0)) return 0;
  const percent = Math.round((Math.max(0, currentWords) / minimumWords) * 100);
  if (running && percent >= 100) return 99;
  return Math.min(100, Math.max(0, percent));
}
