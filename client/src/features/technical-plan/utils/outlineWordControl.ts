import type { OutlineWordControlOptions } from '../../../shared/types';

export const DEFAULT_OUTLINE_WORD_CONTROL_OPTIONS: OutlineWordControlOptions = {
  minWordsWan: 0,
  maxWordsWan: 0,
  wordsPerSectionWan: 0,
  forceSectionWords: false,
};

export type OutlineWordWanField = 'minWordsWan' | 'maxWordsWan' | 'wordsPerSectionWan';

const WORD_CONTROL_SETTING_KEYS: OutlineWordWanField[] = ['minWordsWan', 'maxWordsWan', 'wordsPerSectionWan'];

/** 配置对象是否已写入字数项（含全部为 0 / 不控制）。 */
export function hasWordControlSettings(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  return WORD_CONTROL_SETTING_KEYS.some((key) => key in source) || 'forceSectionWords' in source;
}

function wanFromLegacyWords(wan: unknown, words: unknown): number {
  const direct = normalizeWordWan(wan);
  if (direct > 0) return direct;
  const number = Number(words);
  return Number.isFinite(number) && number > 0 ? Math.round((number / 10000) * 100) / 100 : 0;
}

/** 用正文当前设置、否则用旧目录配置/快照预填输入框，不改变生成算法。 */
export function resolvePrefillWordControlOptions(
  current?: unknown,
  fallbackOptions?: unknown,
  fallbackSnapshot?: unknown,
): OutlineWordControlOptions {
  if (hasWordControlSettings(current)) {
    return normalizeOutlineWordControlOptions(current as Partial<OutlineWordControlOptions>);
  }
  if (hasWordControlSettings(fallbackOptions)) {
    return normalizeOutlineWordControlOptions(fallbackOptions as Partial<OutlineWordControlOptions>);
  }
  const snapshot = fallbackSnapshot && typeof fallbackSnapshot === 'object' && !Array.isArray(fallbackSnapshot)
    ? fallbackSnapshot as Record<string, unknown>
    : {};
  return {
    minWordsWan: wanFromLegacyWords(snapshot.minWordsWan, snapshot.minWords ?? snapshot.minimumWords ?? snapshot.minimum_words),
    maxWordsWan: wanFromLegacyWords(snapshot.maxWordsWan, snapshot.maxWords ?? snapshot.maximumWords ?? snapshot.maximum_words),
    wordsPerSectionWan: wanFromLegacyWords(snapshot.wordsPerSectionWan, snapshot.wordsPerSection ?? snapshot.sectionWords ?? snapshot.section_words),
    forceSectionWords: snapshot.forceSectionWords === true || snapshot.strictSectionWords === true || snapshot.strict_section_words === true,
  };
}

export function normalizeWordWan(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 100) / 100 : 0;
}

export const WORD_WAN_INPUT_STEP = 0.1;

export function formatWordWanInput(value: unknown): string {
  const normalized = normalizeWordWan(value);
  return normalized > 0 ? String(normalized) : '0';
}

/** 在当前输入上按步长加减，结果不小于 0；空输入按 0 起算。 */
export function stepWordWanInput(raw: string, delta: number): string {
  const next = Math.max(0, Math.round((normalizeWordWan(raw) + delta) * 100) / 100);
  return formatWordWanInput(next);
}

export function sanitizeWordWanInput(raw: string): string {
  let integer = '';
  let fraction: string | null = null;
  for (const ch of raw) {
    if (ch === '.' && fraction === null) {
      fraction = '';
      continue;
    }
    if (ch < '0' || ch > '9') continue;
    if (fraction === null) integer += ch;
    else if (fraction.length < 2) fraction += ch;
  }
  integer = integer.replace(/^0+(?=\d)/, '');
  if (fraction === null) return integer;
  return `${integer || '0'}.${fraction}`;
}

export function normalizeOutlineWordControlOptions(value: Partial<OutlineWordControlOptions> | undefined): OutlineWordControlOptions {
  return {
    minWordsWan: normalizeWordWan(value?.minWordsWan),
    maxWordsWan: normalizeWordWan(value?.maxWordsWan),
    wordsPerSectionWan: normalizeWordWan(value?.wordsPerSectionWan),
    forceSectionWords: value?.forceSectionWords === true,
  };
}

export function wordWanInputsFromOptions(options: OutlineWordControlOptions): Record<OutlineWordWanField, string> {
  return {
    minWordsWan: formatWordWanInput(options.minWordsWan),
    maxWordsWan: formatWordWanInput(options.maxWordsWan),
    wordsPerSectionWan: formatWordWanInput(options.wordsPerSectionWan),
  };
}
