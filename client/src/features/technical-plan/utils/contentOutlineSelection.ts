import type { ContentGenerationSections } from '../types';
import type { OutlineItem } from '../../../shared/types';
import { visibleOutlineItems, outlineBody, isWholeForm } from './contentGenerationTargets';

function findItem(items: OutlineItem[], id: string): OutlineItem | null {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.children?.length) {
      const found = findItem(item.children, id);
      if (found) return found;
    }
  }
  return null;
}

function collectLeaves(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap(item => item.children?.length ? collectLeaves(item.children) : [item]);
}

export function resolveOutlineSelection(
  outline: OutlineItem[],
  selectedId: string,
  sections: ContentGenerationSections,
) {
  const visible = visibleOutlineItems(outline);
  const item = findItem(outline, selectedId);
  const visibleItem = findItem(visible, selectedId);
  if (!item || !visibleItem) return null;

  const isLeaf = !visibleItem.children?.length;
  if (!isLeaf) return { item, visibleItem, isLeaf, content: outlineBody(item, sections), sectionCount: countVisibleLeaves(visibleItem.children || []) };

  if (!item.children?.length || isWholeForm(item)) {
    return { item, visibleItem, isLeaf, isComposite: false, content: outlineBody(item, sections), sectionCount: 1 };
  }

  // A visible form/table can contain TOC-hidden fill fields. Treat the form as
  // a selectable terminal node and combine every generated field in source order.
  const fields = collectLeaves(item.children).filter(child => child.hiddenFromOutline === true);
  return { item, visibleItem, isLeaf, isComposite: fields.length > 0, content: outlineBody(item, sections), sectionCount: 1 };
}

export function countVisibleLeaves(items: OutlineItem[]): number {
  return items.reduce((total, item) => total + (item.children?.length ? countVisibleLeaves(item.children) : 1), 0);
}

export function collectVisibleLeaves(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap(item => item.children?.length ? collectVisibleLeaves(item.children) : [item]);
}
