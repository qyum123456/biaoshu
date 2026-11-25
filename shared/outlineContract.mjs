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
export function isContentGenerationTarget(item, includeTemplateFill = true) {
  if (!item) return false;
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
