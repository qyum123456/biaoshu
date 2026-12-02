// Pure browser/server contract. IDs bind saved content; the tree defines headings.
export function isOutlineDisplayTarget(item) {
  return !!item && (item.hiddenFromOutline !== true
    || (/^format-part-\d+-node-\d+$/u.test(String(item.id || '')) && !!item.children?.length));
}
export function visibleOutlineItems(items = []) {
  return (items || []).flatMap(item => {
    const children = visibleOutlineItems(item.children);
    return isOutlineDisplayTarget(item) ? [{ ...item, children: children.length ? children : undefined }] : children;
  });
}
export function outlineDisplayIds(items) {
  const ids = new Map();
  const visit = (nodes, prefix = '') => nodes.forEach((node, i) => {
    const path = prefix ? `${prefix}.${i + 1}` : String(i + 1);
    // Preserve explicit numeric IDs in legacy free-form outlines, not opaque IDs.
    ids.set(node.id, /^\d+(?:\.\d+)*$/u.test(String(node.id)) ? node.id : path);
    visit(node.children || [], path);
  });
  visit(visibleOutlineItems(items));
  return ids;
}
export function sourceHeadingTitle(item) {
  return typeof item?.sourceNumber === 'string' ? `${item.sourceNumber}${item.sourceNumber ? ' ' : ''}${item.title || ''}` : undefined;
}
export function isTemplateFillNode(item) {
  if (!item) return false;
  const id = String(item.id || '');
  const note = String(item.contentModeNote || '');
  return item.contentMode === 'template-fill'
    || ['field', 'form', 'table', 'attachment'].includes(item.templateFillKind)
    || /^format-part-\d+-(?:field|table)-\d+$/u.test(id)
    || (item.contentMode === 'other' && (/^format-part-\d+-node-\d+(?:-node-\d+)*$/u.test(id) || /^format-(?:part-\d+-)?attachment-\d+$/u.test(id)))
    || (/固定格式/u.test(note) && /只填对应位置|仅填写对应空白项/u.test(note));
}
export function officialShortTitle(value) {
  let title = String(value || '').replace(/\s+/g, ' ').trim();
  title = title.replace(/^(?:商务|技术|价格)评审相关附件\s*\d+\s+/u, '');
  title = title.replace(/^附件\s*\d+\s+/u, '');
  title = title.replace(/填写栏$/u, '');
  return title.trim();
}

export function collectVisibleOfficialShortTitles(items = []) {
  const titles = new Set();
  const visit = (nodes) => {
    for (const item of nodes || []) {
      if (item && item.hiddenFromOutline !== true) {
        const short = officialShortTitle(item.title);
        if (short) titles.add(short);
      }
      if (item?.children) visit(item.children);
    }
  };
  visit(items);
  return titles;
}

export function isHiddenDuplicateOfVisibleSection(item, visibleShortTitles) {
  if (!item || item.hiddenFromOutline !== true) return false;
  if (item.isMirror === true) return true;
  const short = officialShortTitle(item.title);
  return Boolean(short && visibleShortTitles && visibleShortTitles.has(short));
}

export function markHiddenDuplicatesAsMirrors(items = []) {
  const visible = collectVisibleOfficialShortTitles(items);
  const visit = (nodes) => {
    for (const item of nodes || []) {
      if (isHiddenDuplicateOfVisibleSection(item, visible)) item.isMirror = true;
      if (item?.children) visit(item.children);
    }
  };
  visit(items);
  return items;
}

export function isContentGenerationTarget(item, includeTemplateFill = true) {
  if (!item) return false;
  if (item.isMirror === true) return false;
  const fixed = isTemplateFillNode(item);
  if (item.hiddenFromOutline === true && !fixed) return false;
  if (fixed) return includeTemplateFill;
  // Classify missing modes per node, never enable every leaf as a fallback.
  return !item.contentMode || ['ai-generate', 'point-to-point'].includes(item.contentMode);
}
export function collectLeafItems(items = []) {
  return (items || []).flatMap(item => !isWholeForm(item) && item.children?.length ? collectLeafItems(item.children) : [item]);
}
export function isWholeForm(item) {
  return !!item?.sourceTemplate?.body && isTemplateFillNode(item) && !visibleOutlineItems(item.children).length;
}
export function collectContentGenerationLeaves(items, includeTemplateFill = true) {
  return collectLeafItems(items).filter(item => isContentGenerationTarget(item, includeTemplateFill));
}
export function nodeContent(item, sections = {}) {
  return String(sections?.[item.id]?.content ?? item.content ?? '');
}
// A visible form owns its body plus hidden fields. Visible descendants own their content.
export function outlineBody(item, sections = {}) {
  if (isWholeForm(item)) return nodeContent(item, sections).trim();
  const pieces = [nodeContent(item, sections).trim()];
  const visit = children => (children || []).forEach(child => {
    if (isOutlineDisplayTarget(child)) return;
    const value = nodeContent(child, sections).trim();
    if (value) {
      const first = value.split(/\r?\n/u, 1)[0].replace(/^#{1,6}\s*/u, '').trim();
      pieces.push(first.startsWith(child.title || '\0') ? value : `**${child.title || ''}**\n\n${value}`);
    }
    visit(child.children);
  });
  visit(item.children);
  return pieces.filter(Boolean).join('\n\n');
}
export function outlineSignature(items) {
  return JSON.stringify((items || []).map(item => ({
    id: item.id, title: item.title, hidden: item.hiddenFromOutline === true,
    contentMode: item.contentMode || '', children: JSON.parse(outlineSignature(item.children)),
  })));
}
export function validateOutlineIdentity(items) {
  const ids = new Set();
  const visit = (nodes, depth) => {
    if (depth > 50) throw new Error('目录层级超过 50 层，请检查循环或重复嵌套。');
    for (const item of nodes || []) {
      const id = String(item.id || '').trim();
      if (!id || ids.has(id)) throw new Error(`目录节点 ID 为空或重复：${id || '空 ID'}。请修正目录后保存。`);
      ids.add(id);
      visit(item.children, depth + 1);
    }
  };
  visit(items, 1);
}

export const SECTION_TYPES = ['fixed-table', 'short-field', 'required-prose', 'expandable-prose'];

const SECTION_TYPE_SET = new Set(SECTION_TYPES);

export function isValidSectionType(value) {
  return SECTION_TYPE_SET.has(String(value || ''));
}

export function inferSectionType(item) {
  if (!item) return undefined;
  if (isValidSectionType(item.sectionType)) return item.sectionType;
  if (isTemplateFillNode(item)) {
    const kind = String(item.templateFillKind || '');
    const id = String(item.id || '');
    const title = String(item.title || '');
    if (kind === 'table' || /table/i.test(id) || /表$|一览表|索引表|报价表|偏离表|响应表/u.test(title)) return 'fixed-table';
    return 'short-field';
  }
  const mode = String(item.contentMode || '');
  if (mode === 'point-to-point') return 'required-prose';
  if (mode === 'other') return undefined;
  if (!mode || mode === 'ai-generate') return 'expandable-prose';
  return undefined;
}

export function isFillOnlySection(item) {
  const type = inferSectionType(item);
  return type === 'fixed-table' || type === 'short-field';
}

export function isProseWriteSection(item) {
  const type = inferSectionType(item);
  return type === 'required-prose' || type === 'expandable-prose';
}

export function isExpandableSection(item) {
  return inferSectionType(item) === 'expandable-prose';
}

export function sectionTypeLabel(type) {
  if (type === 'fixed-table') return '固定表格';
  if (type === 'short-field') return '短栏位';
  if (type === 'required-prose') return '必写正文';
  if (type === 'expandable-prose') return '可扩写技术章节';
  return '';
}

export function hasSubstantiveSectionBody(item, sections = {}) {
  if (!item) return false;
  return Boolean(outlineBody(item, sections).trim());
}

export function isStructuralGroupContainer(item) {
  if (!item || isWholeForm(item)) return false;
  return visibleOutlineItems(item.children).length > 0;
}

export function isContentInventorySection(item, sections = {}) {
  if (!item || item.isMirror === true || item.hiddenFromOutline === true) return false;
  if (isStructuralGroupContainer(item)) return false;
  if (isFillOnlySection(item) || isProseWriteSection(item)) return true;
  return hasSubstantiveSectionBody(item, sections);
}

export function collectContentInventoryLeaves(items, sections = {}) {
  const result = [];
  const visit = (nodes) => {
    for (const item of nodes || []) {
      if (!item) continue;
      if (!isOutlineDisplayTarget(item)) {
        visit(item.children);
        continue;
      }
      if (visibleOutlineItems(item.children).length && !isWholeForm(item)) {
        visit(item.children);
        continue;
      }
      if (isContentInventorySection(item, sections)) result.push(item);
    }
  };
  visit(items);
  return result;
}

export function countContentInventoryLeaves(items, sections = {}) {
  return collectContentInventoryLeaves(items, sections).length;
}

export function isInventorySectionComplete(item, sections = {}) {
  if (!isContentInventorySection(item, sections)) return false;
  const status = sections?.[item.id]?.status;
  return hasSubstantiveSectionBody(item, sections) && (!status || status === 'success');
}

export function countCompletedContentInventoryLeaves(items, sections = {}) {
  return collectContentInventoryLeaves(items, sections).filter((item) => isInventorySectionComplete(item, sections)).length;
}

export function isContentInventoryIncomplete(items = [], sections = {}) {
  return collectContentInventoryLeaves(items, sections)
    .some((item) => !isInventorySectionComplete(item, sections));
}

function hiddenDescendantStatuses(item, sections = {}) {
  const statuses = [];
  const visit = (nodes) => {
    for (const child of nodes || []) {
      if (!child) continue;
      if (child.hiddenFromOutline === true || !isOutlineDisplayTarget(child)) {
        const status = String(sections?.[child.id]?.status || '');
        if (status) statuses.push(status);
        visit(child.children);
      }
    }
  };
  visit(item?.children);
  return statuses;
}

export function displayContentSectionStatus(item, sections = {}) {
  if (!item) return 'idle';
  if (item.isMirror === true || item.hiddenFromOutline === true) return 'skipped';
  if (isStructuralGroupContainer(item)) return 'skipped';
  const status = String(sections?.[item.id]?.status || '');
  const hiddenStatuses = hiddenDescendantStatuses(item, sections);
  if (status === 'running' || hiddenStatuses.includes('running')) return 'running';
  if (status === 'error' || hiddenStatuses.includes('error')) return 'error';
  if (status === 'planning' || hiddenStatuses.includes('planning')) return 'planning';
  if (hasSubstantiveSectionBody(item, sections) && (status === 'success' || !status || hiddenStatuses.includes('success'))) return 'success';
  if (isFillOnlySection(item) || isProseWriteSection(item)) return 'idle';
  return 'skipped';
}

export function rollupContentTreeStatus(childStatuses = []) {
  const relevant = (childStatuses || []).filter((status) => status && status !== 'skipped');
  if (!relevant.length) return 'skipped';
  if (relevant.some((status) => status === 'running')) return 'running';
  if (relevant.every((status) => status === 'success')) return 'success';
  if (relevant.some((status) => status === 'error')) return 'error';
  if (relevant.some((status) => status === 'success' || status === 'partial')) return 'partial';
  if (relevant.some((status) => status === 'planning')) return 'planning';
  return 'idle';
}

