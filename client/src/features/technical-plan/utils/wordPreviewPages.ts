import type { WordPreviewBlock } from '../../../shared/api/export';

export type PreviewGroup = { type: 'paragraph'; block: WordPreviewBlock }
  | { type: 'table'; tableId: string; rows: WordPreviewBlock[][] };

// Bound mounted textareas: measuring thousands of them forces repeated full-page layout.
// These are content segments, not Word's physical pages. All edits remain in the parent draft map.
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
