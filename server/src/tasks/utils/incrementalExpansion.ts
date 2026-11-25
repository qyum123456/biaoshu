import { countContentWords, validateContentExpansionPatch, type ContentExpansionPatch } from './contentGenerationHelpers';

/** A separate expansion pool, still subject to the provider's text request limit. */
export function expansionConcurrency(value: unknown, textLimit: number): number {
  const parsed = Number(value);
  const requested = Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 3;
  return Math.max(1, Math.min(requested, textLimit));
}

export function validateIncrementalExpansion(patch: ContentExpansionPatch, original: string): void {
  validateContentExpansionPatch(patch);
  if (patch.operation !== 'insert') throw new Error('增量补写只能 insert，不能重写已有正文');
  if (/^\s{0,3}#{1,6}\s|```|!\[[^\]]*\]\(/m.test(patch.content)) {
    throw new Error('增量补写不能新增目录标题、代码块或图片');
  }
  const compact = (text: string) => text.replace(/\s+/g, '');
  if (compact(patch.content).includes(compact(original)) || compact(original).includes(compact(patch.content))) {
    throw new Error('增量补写重复已有正文');
  }
}

/** Keep the original bytes intact; insert only at an unambiguous paragraph boundary. */
export function insertExpansion(original: string, patch: ContentExpansionPatch): string {
  const anchor = String(patch.anchor || 'end').trim();
  if (anchor === 'end') return `${original}\n\n${patch.content}`;
  if (anchor === 'start') return `${patch.content}\n\n${original}`;
  const paragraphs = [...original.matchAll(/[^\r\n]+(?:\r?\n(?!\r?\n)[^\r\n]+)*/g)];
  const matches = paragraphs.filter(match => match[0].trim() === anchor);
  if (matches.length !== 1) throw new Error('增量插入位置不唯一，请使用完整原段落或 end');
  const end = matches[0].index! + matches[0][0].length;
  return `${original.slice(0, end)}\n\n${patch.content}${original.slice(end)}`;
}

export function assertExpansionBounds(content: string, sectionMaximum: number, totalWithoutSection: number, totalMaximum: number): void {
  const words = countContentWords(content);
  if (sectionMaximum > 0 && words > sectionMaximum) throw new Error('本轮扩写会使小节超过强控字数上限');
  if (totalMaximum > 0 && totalWithoutSection + words > totalMaximum) throw new Error('本轮扩写会使全文超过最多字数');
}
