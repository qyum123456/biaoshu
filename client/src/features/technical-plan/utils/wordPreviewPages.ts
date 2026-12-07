import type { WordPreviewBlock } from '../../../shared/api/export';

export type PreviewGroup = { type: 'paragraph'; block: WordPreviewBlock }
  | { type: 'table'; tableId: string; rows: WordPreviewBlock[][] };

export type VisiblePreviewRange = {
  start: number;
  end: number;
  offsetBefore: number;
  offsetAfter: number;
  totalHeight: number;
};

// Bound mounted textareas: measuring thousands of them forces repeated full-page layout.
// Chunks are virtualization units for continuous scrolling, not Word's physical pages.
// All edits remain in the parent draft map.
export function buildPreviewPages(blocks: WordPreviewBlock[], limit = 80): PreviewGroup[][] {
  const groups: PreviewGroup[] = [];
  const tables = new Map<string, Map<number, WordPreviewBlock[]>>();
  for (const block of blocks) {
    if (block.kind !== 'table-cell' || !block.tableId) {
      groups.push({ type: 'paragraph', block });
      continue;
    }
    let rows = tables.get(block.tableId);
    if (!rows) {
      rows = new Map();
      tables.set(block.tableId, rows);
      groups.push({ type: 'table', tableId: block.tableId, rows: [] });
    }
    const row = rows.get(block.rowIndex || 0) || [];
    row.push(block);
    rows.set(block.rowIndex || 0, row);
  }
  const pages: PreviewGroup[][] = [[]];
  let size = 0;
  const add = (group: PreviewGroup, count: number) => {
    if (size && size + count > limit) { pages.push([]); size = 0; }
    const page = pages[pages.length - 1];
    const previous = page[page.length - 1];
    if (group.type === 'table' && previous?.type === 'table' && previous.tableId === group.tableId) previous.rows.push(...group.rows);
    else page.push(group);
    size += count;
  };
  for (const group of groups) {
    if (group.type === 'paragraph') add(group, 1);
    else for (const [, row] of [...tables.get(group.tableId)!.entries()].sort((a,b)=>a[0]-b[0])) {
      add({ ...group, rows: [row.sort((a,b)=>(a.cellIndex || 0)-(b.cellIndex || 0))] }, row.length);
    }
  }
  return pages;
}

export function estimatePreviewChunkHeight(groups: PreviewGroup[]): number {
  let height = 0;
  for (const group of groups) {
    if (group.type === 'paragraph') height += 28;
    else height += 26 + group.rows.length * 36;
  }
  return Math.max(height, 48);
}

export function getVisiblePreviewRange(options: {
  chunkHeights: number[];
  scrollTop: number;
  viewportHeight: number;
  bufferPx?: number;
}): VisiblePreviewRange {
  const { chunkHeights, viewportHeight } = options;
  const bufferPx = options.bufferPx ?? 1600;
  const n = chunkHeights.length;
  if (n === 0) {
    return { start: 0, end: -1, offsetBefore: 0, offsetAfter: 0, totalHeight: 0 };
  }
  let totalHeight = 0;
  for (const height of chunkHeights) totalHeight += height;
  const scrollTop = Math.max(0, options.scrollTop);
  const viewStart = Math.max(0, scrollTop - bufferPx);
  const viewEnd = scrollTop + Math.max(viewportHeight, 1) + bufferPx;
  let acc = 0;
  let start = 0;
  let end = n - 1;
  let foundStart = false;
  for (let i = 0; i < n; i += 1) {
    const next = acc + chunkHeights[i];
    if (!foundStart && next > viewStart) {
      start = i;
      foundStart = true;
    }
    if (foundStart && acc >= viewEnd) {
      end = Math.max(start, i - 1);
      break;
    }
    end = i;
    acc = next;
  }
  if (!foundStart) start = Math.max(0, n - 1);
  let offsetBefore = 0;
  for (let i = 0; i < start; i += 1) offsetBefore += chunkHeights[i];
  let offsetAfter = 0;
  for (let i = end + 1; i < n; i += 1) offsetAfter += chunkHeights[i];
  return { start, end, offsetBefore, offsetAfter, totalHeight };
}
