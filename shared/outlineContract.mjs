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
const INTERNAL_OFFICIAL_LOCATION_LINE_RE = /^\*\*(?:正文段落\s*\d+|表格\s*\d+\s*第\s*\d+\s*行第\s*\d+\s*列)(?:[：:][^*]*)?\*\*[：:]?\s*(.*)$/u;

export function stripInternalOfficialLocationDecorations(content) {
  const text = String(content || '');
  if (!text) return '';
  const lines = text.split(/\r?\n/u).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    const match = trimmed.match(INTERNAL_OFFICIAL_LOCATION_LINE_RE);
    if (!match) return line;
    const rest = String(match[1] || '').trim();
    if (!rest) return '';
    // 只是把标题或短标签再复述一遍的残余不要留下来破坏排版。
    if (rest.length <= 40 && !/[。；;]/.test(rest)) return '';
    return rest;
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function nodeContent(item, sections = {}) {
  return stripInternalOfficialLocationDecorations(String(sections?.[item.id]?.content ?? item.content ?? ''));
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

export function isOfficialCrossReferenceOnly(content) {
  const compact = String(stripInternalOfficialLocationDecorations(content) || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[。．.]+$/u, '');
  if (!compact) return false;
  const text = compact.replace(/^[（(【[]+/u, '').replace(/[）)】\]]+$/u, '');
  return /^(?:详见|参见)\S{1,80}$/u.test(text);
}

function decodeSimpleHtmlText(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

export const UNFILLED_OFFICIAL_PLACEHOLDER = '待补充';

/** 签字、盖章、日期、证件号、页码和书名号说明类占位可识别，但不得编造。 */
export const NON_FABRICATABLE_PLACEHOLDER_RE = /签字|签章|盖章|署名|日期|证件号|身份证|页码/u;

export function isCaptionLikeOfficialPlaceholder(value) {
  const compact = String(value || '').replace(/[\s\u3000]+/g, '');
  if (/^表格?《[^》]*[X×xｘＸ]{2,}[^》]*》$/u.test(compact)) return true;
  if (/^[X×xｘＸ]{3,}(?:公司|单位|名称)$/u.test(compact)) return true;
  return false;
}

export function isNonFabricatablePlaceholderContext(textBefore, options = {}) {
  if (options.insideCaption) return true;
  const header = String(options.columnHeader || '').replace(/[\s\u3000]+/g, '');
  if (header && NON_FABRICATABLE_PLACEHOLDER_RE.test(header)) return true;
  const lineBefore = String(textBefore || '').split(/\r?\n/).pop() || '';
  const left = lineBefore.replace(/[\s\u3000]+/g, '');
  if (/表格《[^》]*$/u.test(left) || (/《[^》]*$/u.test(left) && /(?:表格|公司|单位)/u.test(left))) return true;
  return NON_FABRICATABLE_PLACEHOLDER_RE.test(left.slice(-24));
}

function iterUnresolvedPlaceholderMatches(content) {
  const source = String(content || '');
  const matches = [];
  const re = /待补充|[X×xｘＸ]{3,}/gu;
  let match;
  while ((match = re.exec(source))) {
    matches.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
  }
  return matches;
}

/** 还有应填却未填的空位（招标人×××、地址待补充等）。书名号说明、签字/日期/页码等不可编造项不算。 */
export function hasUnresolvedFabricatablePlaceholder(content) {
  const raw = String(content || '');
  if (!raw.trim()) return false;
  const tables = [...parseHtmlOfficialTables(raw), ...parseMarkdownOfficialTables(raw)];
  for (const rows of tables) {
    if (!rows.length) continue;
    const headerRow = rows.find((row) => row.header) || (rows.length >= 2 && officialTableRowLooksLikeHeader(rows[0]) ? rows[0] : null);
    const headers = headerRow ? headerRow.cells || [] : [];
    const dataRows = headerRow && !rows.some((row) => row.header) ? rows.slice(1) : rows.filter((row) => !row.header);
    for (const row of dataRows) {
      for (const [index, cell] of (row.cells || []).entries()) {
        const text = decodeSimpleHtmlText(String(cell || '')).trim();
        if (!text || officialTableCellLooksLikeIndex(text)) continue;
        const compact = text.replace(/[\s\u3000]+/g, '');
        const isBlank = text === UNFILLED_OFFICIAL_PLACEHOLDER || isOfficialPlaceholderText(text) || /^[X×xｘＸ]{3,}$/u.test(compact);
        if (!isBlank) continue;
        if (isCaptionLikeOfficialPlaceholder(text)) continue;
        if (isNonFabricatablePlaceholderContext('', { columnHeader: headers[index] })) continue;
        return true;
      }
    }
  }
  const stripped = raw
    .replace(/<table\b[\s\S]*?<\/table>/gi, ' ')
    .replace(/^\|.*\|$/gm, ' ')
    .replace(/表格?《[^》]*》/g, ' ')
    .replace(/[X×xｘＸ]{3,}(?:公司|单位|名称)/g, ' ');
  for (const match of iterUnresolvedPlaceholderMatches(stripped)) {
    if (isCaptionLikeOfficialPlaceholder(match.text)) continue;
    const left = stripped.slice(Math.max(0, match.start - 24), match.start);
    if (isNonFabricatablePlaceholderContext(left)) continue;
    return true;
  }
  return false;
}


export function isUnfilledOfficialPlaceholder(content) {
  return String(content || '').trim() === UNFILLED_OFFICIAL_PLACEHOLDER;
}

const INTERNAL_OFFICIAL_LOCATION_LABEL_RE = /(?:正文段落\s*\d+|表格\s*\d+\s*第\s*\d+\s*行第\s*\d+\s*列)/u;

export function containsInternalOfficialLocationLabel(content) {
  return INTERNAL_OFFICIAL_LOCATION_LABEL_RE.test(String(content || ''));
}

export function isOfficialPlaceholderText(value) {
  const text = decodeSimpleHtmlText(String(value || '').replace(/<[^>]+>/g, ' ')).trim();
  if (!text) return false;
  const compact = text.replace(/[\s\u3000]+/g, '');
  if (/^表格?《[^》]*[X×xｘＸ]{2,}[^》]*》$/u.test(compact)) return true;
  if (/[X×xｘＸ]{3,}(?:公司|单位|名称)?/u.test(compact)) return true;
  if (/^（?(?:投标人名称|公司名称|单位名称|盖章处|签字处|签署处)）?$/u.test(compact)) return true;
  if (/^(?:填表说明|填写说明)[:：]?/u.test(compact)) return true;
  return false;
}

function officialTableCellLooksLikeIndex(text) {
  return /^(?:\d{1,4}|[①-⑳]|[（(]?\d{1,4}[)）]|…+|\.{2,}|……)$/u.test(String(text || '').trim());
}

function officialTableHeaderLooksLikeIndex(value) {
  const text = decodeSimpleHtmlText(String(value || '')).replace(/[\s\u3000]+/g, '');
  return /^(?:序号|编号|项次|序号列|No\.?|#)$/iu.test(text);
}

function officialTableCellIsFilled(raw) {
  const text = decodeSimpleHtmlText(String(raw || '').replace(/<[^>]+>/g, ' ')).replace(/[\s\u3000]+/g, '');
  if (!text) return false;
  if (text === '待补充' || text === '-' || text === '—' || text === '–' || text === '/' || text === '／') return false;
  if (isOfficialCrossReferenceOnly(text)) return false;
  if (isOfficialPlaceholderText(text)) return false;
  if (officialTableCellLooksLikeIndex(text)) return false;
  return true;
}

function parseHtmlOfficialTables(content) {
  const tables = [];
  const source = String(content || '');
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableMatch;
  while ((tableMatch = tableRe.exec(source))) {
    const rows = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRe.exec(tableMatch[1]))) {
      const header = /<th\b/i.test(rowMatch[1]);
      const cells = [];
      const cellRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowMatch[1]))) {
        cells.push(decodeSimpleHtmlText(cellMatch[1].replace(/<[^>]+>/g, ' ')));
      }
      if (cells.length) rows.push({ header, cells });
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

function parseMarkdownOfficialTables(content) {
  const tables = [];
  const lines = String(content || '').split(/\r?\n/u);
  let current = [];
  const flush = () => {
    if (current.length) tables.push(current);
    current = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (!/^\|.*\|$/.test(trimmed)) {
      flush();
      continue;
    }
    if (/^\|[\s:|\-\u2013\u2014]+\|$/.test(trimmed)) continue;
    current.push({ header: false, cells: trimmed.split('|').slice(1, -1).map((cell) => cell.trim()) });
  }
  flush();
  return tables;
}

function officialTableRowLooksLikeHeader(row) {
  return (row.cells || []).every((cell) => {
    const text = decodeSimpleHtmlText(cell).replace(/[\s\u3000]+/g, '');
    return Boolean(text) && text.length <= 20 && !/\d/.test(text) && text !== '待补充';
  });
}

export function hasOfficialTableMarkup(content) {
  const text = String(content || '');
  if (/<table\b/i.test(text)) return true;
  return parseMarkdownOfficialTables(text).length > 0;
}

function officialTableRowHasFilledData(row, headers = []) {
  return (row.cells || []).some((cell, index) => {
    if (officialTableHeaderLooksLikeIndex(headers[index])) return false;
    return officialTableCellIsFilled(cell);
  });
}

export function hasFilledOfficialTableData(content) {
  const tables = [...parseHtmlOfficialTables(content), ...parseMarkdownOfficialTables(content)];
  for (const rows of tables) {
    if (!rows.length) continue;
    const headerRow = rows.find((row) => row.header) || (rows.length >= 2 && officialTableRowLooksLikeHeader(rows[0]) ? rows[0] : null);
    const headers = headerRow ? headerRow.cells || [] : [];
    const bodyRows = rows.filter((row) => !row.header);
    const skippedHeaderRow = Boolean(headerRow);
    const dataRows = skippedHeaderRow && !rows.some((row) => row.header)
      ? rows.slice(1)
      : bodyRows;
    if (!dataRows.length) continue;
    if (!skippedHeaderRow && dataRows.length === 1 && officialTableRowLooksLikeHeader(dataRows[0])) continue;
    for (const row of dataRows) {
      if (officialTableRowHasFilledData(row, headers)) return true;
    }
  }
  return false;
}

export function officialFixedTableVisibleText(content) {
  return String(stripInternalOfficialLocationDecorations(content) || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[|*`>#\[\]（）()]/g, ' ')
    .replace(/待补充/g, ' ')
    .replace(/(?:详见|参见)\S*/g, ' ')
    .replace(/表格《[^》]*》/g, ' ')
    .replace(/[X×xｘＸ]{3,}(?:公司|单位|名称)?/g, ' ')
    .replace(/(?:填表说明|填写说明)[\s\S]*$/u, ' ')
    .replace(/[\s\u3000]+/g, '')
    .trim();
}

function isBlankInventableOfficialCell(text, columnHeader) {
  const raw = decodeSimpleHtmlText(String(text || '')).trim();
  if (!raw || officialTableCellLooksLikeIndex(raw)) return false;
  if (isCaptionLikeOfficialPlaceholder(raw)) return false;
  if (isNonFabricatablePlaceholderContext('', { columnHeader: columnHeader || '' })) return false;
  const compact = raw.replace(/[\s\u3000]+/g, '');
  return raw === UNFILLED_OFFICIAL_PLACEHOLDER || isOfficialPlaceholderText(raw) || /^[X×xｘＸ]{3,}$/u.test(compact);
}

function officialTableValueColumnIndexes(headers, dataRows) {
  const n = Math.max(headers.length, ...dataRows.map((row) => (row.cells || []).length), 0);
  const indexes = [];
  for (let index = 0; index < n; index += 1) {
    if (officialTableHeaderLooksLikeIndex(headers[index] || '')) continue;
    if (isNonFabricatablePlaceholderContext('', { columnHeader: headers[index] || '' })) continue;
    indexes.push(index);
  }
  // 两列「字段 / 内容」表只统计右侧填写列，避免把左侧标签算成已填。
  if (n === 2 && indexes.length === 2) return [indexes[1]];
  return indexes;
}

/** 可编造空位里未填已占多数（如基本信息表 1/25）。单个待补充或仅页码未填不算。 */
export function hasMostlyUnfilledOfficialTable(content) {
  const tables = [...parseHtmlOfficialTables(content), ...parseMarkdownOfficialTables(content)];
  let filled = 0;
  let blank = 0;
  for (const rows of tables) {
    if (!rows.length) continue;
    const headerRow = rows.find((row) => row.header) || (rows.length >= 2 && officialTableRowLooksLikeHeader(rows[0]) ? rows[0] : null);
    const headers = headerRow ? headerRow.cells || [] : [];
    const dataRows = headerRow && !rows.some((row) => row.header) ? rows.slice(1) : rows.filter((row) => !row.header);
    if (!dataRows.length) continue;
    const valueIndexes = officialTableValueColumnIndexes(headers, dataRows);
    for (const row of dataRows) {
      for (const index of valueIndexes) {
        const text = decodeSimpleHtmlText(String((row.cells || [])[index] || '')).trim();
        if (!text || officialTableCellLooksLikeIndex(text)) continue;
        if (isCaptionLikeOfficialPlaceholder(text)) continue;
        if (isNonFabricatablePlaceholderContext('', { columnHeader: headers[index] || '' })) continue;
        if (isBlankInventableOfficialCell(text, headers[index] || '')) blank += 1;
        else if (officialTableCellIsFilled(text)) filled += 1;
      }
    }
  }
  if (blank <= 0) return false;
  return blank >= filled && (filled + blank) >= 3;
}

/** 函件里还留着应填的 ×××/XXXX（如招标人×××）。待补充空单元格不在此列；书名号说明和签字日期页码除外。 */
export function hasUnresolvedFabricatableXxxPlaceholder(content) {
  const raw = String(content || '');
  if (!raw.trim()) return false;
  const stripped = raw
    .replace(/<table\b[\s\S]*?<\/table>/gi, ' ')
    .replace(/^\|.*\|$/gm, ' ')
    .replace(/表格?《[^》]*》/g, ' ')
    .replace(/[X×xｘＸ]{3,}(?:公司|单位|名称)/g, ' ');
  for (const match of iterUnresolvedPlaceholderMatches(stripped)) {
    if (match.text === UNFILLED_OFFICIAL_PLACEHOLDER || match.text === '待补充') continue;
    if (isCaptionLikeOfficialPlaceholder(match.text)) continue;
    const left = stripped.slice(Math.max(0, match.start - 24), match.start);
    if (isNonFabricatablePlaceholderContext(left)) continue;
    return true;
  }
  return false;
}

export function isOfficialFixedTableBodyComplete(content) {
  const text = String(content || '').trim();
  if (!text || isUnfilledOfficialPlaceholder(text)) return false;
  if (containsInternalOfficialLocationLabel(text)) return false;
  if (isOfficialCrossReferenceOnly(text)) return false;
  // 模板里残留的 XXXX 公司名或「表格《…》」不能单独否决整节；有表时看数据行，无表时看去掉占位后的残余正文。
  // 已有数据行但仍有大量应填「待补充」（如基本信息表只填了 1 格）不能算完成。页码/签字/日期等不可编造项除外。
  if (hasOfficialTableMarkup(text)) {
    return hasFilledOfficialTableData(text) && !hasMostlyUnfilledOfficialTable(text) && !hasUnresolvedFabricatableXxxPlaceholder(text);
  }
  // 无表骨架时，只有去掉占位、填表说明和交叉引用后仍有实质正文才算完成。
  return Boolean(officialFixedTableVisibleText(text)) && !hasUnresolvedFabricatableXxxPlaceholder(text);
}

export function hasSubstantiveSectionBody(item, sections = {}) {
  if (!item) return false;
  const raw = nodeContent(item, sections) || String(sections?.[item.id]?.content ?? item.content ?? '');
  if (inferSectionType(item) === 'fixed-table') {
    return isOfficialFixedTableBodyComplete(raw);
  }
  const body = outlineBody(item, sections).trim();
  if (!body) return false;
  if (isUnfilledOfficialPlaceholder(body) || isOfficialCrossReferenceOnly(body) || containsInternalOfficialLocationLabel(body)) return false;
  // 短栏/函件模板里残留的书名号 XXXX 公司名不能把已有实质正文判成未生成；但「招标人×××」这类应填占位仍算未完成。
  // 个别无依据的空单元格「待补充」不单独否决已有实质正文的函件；大量未填的官方表在 isOfficialFixedTableBodyComplete 里处理。
  if (hasUnresolvedFabricatableXxxPlaceholder(body)) return false;
  return Boolean(officialFixedTableVisibleText(body));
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

