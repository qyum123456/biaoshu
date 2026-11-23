import type { OutlineItem } from '../../../shared/types';

/**
 * A fixed Word node can still be an AI fill target. The layout is protected
 * by the template; `template-fill` only controls the content that goes into
 * the protected position.
 */
export function isContentGenerationTarget(item: OutlineItem | null | undefined): boolean {
  const id = String(item?.id || '').trim();
  const mode = String(item?.contentMode || '').trim();
  const modeNote = String(item?.contentModeNote || '');
  const fixedFillTarget = /^format-part-\d+-(?:field|table)-\d+$/u.test(id)
    || (mode === 'template-fill' && /^format-part-\d+-node-\d+(?:-node-\d+)*$/u.test(id))
    || (/固定格式/u.test(modeNote) && /只填对应位置|仅填写对应空白项/u.test(modeNote));
  if (item?.hiddenFromOutline === true && !fixedFillTarget) return false;
  if (mode === 'ai-generate' || mode === 'point-to-point' || mode === 'template-fill') return true;
  if (mode && mode !== 'other') return true;
  // Compatibility with outlines saved before template-fill was introduced.
  if (/^format-part-\d+-(?:field|table)-\d+$/u.test(id) || /^format-part-\d+-node-\d+(?:-node-\d+)*$/u.test(id) || /^format-attachment-\d+$/u.test(id)) return true;
  return /固定格式/u.test(modeNote) && /只填对应位置|仅填写对应空白项|对应说明和可由现有资料支持/u.test(modeNote);
}

export function collectLeafItems(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap((item) => item.children?.length ? collectLeafItems(item.children) : [item]);
}

export function collectContentGenerationLeaves(items: OutlineItem[]): OutlineItem[] {
  const allLeaves = collectLeafItems(items);
  const eligible = allLeaves.filter(isContentGenerationTarget);
  // Legacy AI-generated outlines sometimes omitted contentMode entirely.
  // Keep those projects usable instead of showing a permanently empty page.
  return eligible.length
    ? eligible
    : allLeaves.some((item) => item.contentMode === undefined || item.contentMode === null)
      ? allLeaves
      : [];
}

export function isOutlineDisplayTarget(item: OutlineItem | null | undefined): boolean {
  const id = String(item?.id || '').trim();
  const isFixedFillNode = /^format-part-\d+-(?:field|table)-\d+$/u.test(id)
    || (item?.contentMode === 'template-fill' && /^format-part-\d+-node-\d+(?:-node-\d+)*$/u.test(id));
  if (item?.hiddenFromOutline === true && !isFixedFillNode) return false;
  return true;
}
