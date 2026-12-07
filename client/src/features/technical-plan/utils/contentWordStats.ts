import { countVisibleAnalysisChars } from '../../../shared/utils/visibleTextCount';

/** 正文「字」口径：可见字符（中文、标点、拉丁字母数字），不含空白。 */
export function countContentVisibleWords(content: string): number {
  return countVisibleAnalysisChars(content);
}

/**
 * Official Word usually has one slot per chapter. Prefixes such as
 *「商务评审相关附件1」are stripped so a hidden fill field and a visible
 * chapter that share that slot are counted once.
 */
export function officialSlotTitleKey(title: string): string {
  let text = String(title || '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/^第[一二三四五六七八九十百千万零〇]+[章节篇部]/u, '')
    .replace(/^[一二三四五六七八九十百千万零〇]+[、.．]/u, '')
    .replace(/^[第]?\d+(?:\.\d+)*[章节篇部、.．\s]*/u, '')
    .replace(/[：:。；;，,、（）()【】［］[\]{}]/g, '')
    .toLowerCase();
  text = text.replace(/^(?:[\u4e00-\u9fff]{1,12}相关附件)(?:格式)?[0-9一二三四五六七八九十百千万零〇]+/u, '');
  text = text.replace(/^(?:附件|附表|附录)(?:格式)?[0-9一二三四五六七八九十百千万零〇]*/u, '');
  text = text.replace(/基本情况/gu, '基本信息');
  const strippedFormat = text.replace(/(?:格式|样本|模板)$/u, '');
  if (strippedFormat !== text && /(?:表|清单|书|函|承诺|一览)$/u.test(strippedFormat)) text = strippedFormat;
  return text;
}

export function collectWordCountLeaves<T extends { children?: T[] }>(
  items: T[] | undefined,
  isLeaf: (item: T) => boolean = (item) => !item.children?.length,
): T[] {
  const leaves: T[] = [];
  const visit = (nodes: T[] | undefined) => {
    for (const item of nodes || []) {
      if (isLeaf(item)) leaves.push(item);
      else visit(item.children);
    }
  };
  visit(items);
  return leaves;
}

/**
 * 右上角总字数：按正式导出的原稿槽位去重后加总。
 * 同一官方标题下的可见章节优先于同名隐藏填空栏，避免把不会重复写入 Word 的正文计两遍。
 */
export function sumOfficialSlotWords<T extends { title?: string; hiddenFromOutline?: boolean; children?: T[] }>(
  items: T[] | undefined,
  getContent: (item: T) => string,
  isLeaf: (item: T) => boolean = (item) => !item.children?.length,
): number {
  const selected = new Map<string, { hidden: boolean; words: number }>();
  for (const item of collectWordCountLeaves(items, isLeaf)) {
    const words = countContentVisibleWords(getContent(item));
    if (!words) continue;
    const key = officialSlotTitleKey(String(item.title || ''));
    if (!key) continue;
    const hidden = item.hiddenFromOutline === true;
    const existing = selected.get(key);
    if (!existing || (existing.hidden && !hidden)) {
      selected.set(key, { hidden, words });
    }
  }
  return [...selected.values()].reduce((sum, item) => sum + item.words, 0);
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

const WORD_CONTROL_SETTING_KEYS = ['minWordsWan', 'maxWordsWan', 'wordsPerSectionWan', 'forceSectionWords'] as const;

/** 正文生成配置里是否已写入字数设置（含全部为 0 / 不控制）。 */
export function hasWordControlSettings(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  return WORD_CONTROL_SETTING_KEYS.some((key) => key in source);
}

function wordsFromSettings(source: Record<string, unknown> | null | undefined, minKey: 'minWordsWan', maxKey: 'maxWordsWan'): { minimumWords: number; maximumWords: number } {
  if (!source) return { minimumWords: 0, maximumWords: 0 };
  return {
    minimumWords: wordsFromWan(source[minKey]),
    maximumWords: wordsFromWan(source[maxKey]),
  };
}

/**
 * 字数目标优先用当前任务已上报的区间，其次用正文生成当前设置；
 * 仅当正文生成配置尚未写入字数项时，才回退到旧目录快照或历史配置。
 */
export function resolveWordControlTargets(input: {
  statsMinimumWords?: number;
  statsMaximumWords?: number;
  minWordsWan?: number;
  maxWordsWan?: number;
  currentSettings?: Record<string, unknown> | null;
  snapshot?: Record<string, unknown> | null;
  fallbackMinWordsWan?: number;
  fallbackMaxWordsWan?: number;
} = {}): { minimumWords: number; maximumWords: number } {
  const snapshot = input.snapshot && typeof input.snapshot === 'object' ? input.snapshot : {};
  const snapshotMin = positiveInt(snapshot.minimumWords ?? snapshot.minWords ?? snapshot.minimum_words)
    || wordsFromWan(snapshot.minWordsWan);
  const snapshotMax = positiveInt(snapshot.maximumWords ?? snapshot.maxWords ?? snapshot.maximum_words)
    || wordsFromWan(snapshot.maxWordsWan);
  const current = input.currentSettings && typeof input.currentSettings === 'object' ? input.currentSettings : null;
  const useCurrent = hasWordControlSettings(current);
  const currentWords = useCurrent ? wordsFromSettings(current, 'minWordsWan', 'maxWordsWan') : { minimumWords: 0, maximumWords: 0 };
  const fallbackMin = wordsFromWan(input.fallbackMinWordsWan ?? (useCurrent ? undefined : input.minWordsWan));
  const fallbackMax = wordsFromWan(input.fallbackMaxWordsWan ?? (useCurrent ? undefined : input.maxWordsWan));
  return {
    minimumWords: positiveInt(input.statsMinimumWords) || (useCurrent ? currentWords.minimumWords : (snapshotMin || fallbackMin)),
    maximumWords: positiveInt(input.statsMaximumWords) || (useCurrent ? currentWords.maximumWords : (snapshotMax || fallbackMax)),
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
