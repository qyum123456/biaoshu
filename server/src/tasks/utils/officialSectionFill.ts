import { inferSectionType, isProseWriteSection, officialShortTitle, type OutlineNode } from '../../../../shared/outlineContract.mjs';
import {
  groundAgentSlotFills,
  toInstructionalFills,
  type AgentSlotFillProposal,
  type GroundedSlotFill,
} from '../../bid-document/instructionalSlots';
import type { OfficialInstructionalFill } from '../../bid-document/docxCompiler';
import type { OfficialSlotLike, OutlineNodeLike, SectionEvidenceHit, SectionFillRequirement } from './contentGenerationRetrieval';

export const OFFICIAL_SECTION_FILLS_FILE = 'official-fills.json';
export const OFFICIAL_SECTION_SKELETON_FILE = 'official-skeleton.md';
export const SECTION_EXPLANATION_FILE = 'section-notes.md';

export interface OfficialSkeletonCell {
  anchorId: string;
  header: string;
  text: string;
  fillable: boolean;
  kind?: string;
  col: number;
  row: number;
}

export interface OfficialTableSkeleton {
  tableId: string;
  nearbyText: string;
  headers: string[];
  rows: OfficialSkeletonCell[][];
}

export interface OfficialFieldSkeleton {
  anchorId: string;
  text: string;
  nearbyText: string;
  location: string;
  fillable: boolean;
  kind?: string;
}

export interface OfficialSectionSkeleton {
  title: string;
  nearbyTexts: string[];
  tables: OfficialTableSkeleton[];
  fields: OfficialFieldSkeleton[];
  fillableAnchorIds: string[];
}

function compactText(value: unknown): string {
  return String(value || '').replace(/\s+/gu, '');
}

const INTERNAL_OFFICIAL_LOCATION_RE = /^(?:正文段落\s*\d+|表格\s*\d+\s*第\s*\d+\s*行第\s*\d+\s*列)(?:[：:](.*)|（空白）)?$/u;

export function isInternalOfficialLocation(value: unknown): boolean {
  return INTERNAL_OFFICIAL_LOCATION_RE.test(String(value || '').trim());
}

export function stripInternalOfficialLocation(value: unknown): string {
  const raw = String(value || '').trim();
  const match = raw.match(INTERNAL_OFFICIAL_LOCATION_RE);
  if (!match) return raw;
  return String(match[1] || '').trim();
}

function officialFieldHumanLabel(field: OfficialFieldSkeleton): string {
  const text = String(field.text || '').trim();
  const stripped = stripInternalOfficialLocation(field.location);
  const compactTextValue = compactText(text);
  const compactStripped = compactText(stripped);
  if (stripped && text && (compactTextValue.startsWith(compactStripped) || compactStripped.startsWith(compactTextValue))) {
    const before = text.split(/[：:]/u)[0].trim();
    if (field.fillable && before && before.length <= 20) return before;
    return '';
  }
  if (stripped && !isInternalOfficialLocation(stripped)) return stripped;
  const before = text.split(/[：:]/u)[0].trim();
  if (field.fillable && before && before.length <= 20) return before;
  return '';
}

function isStructuralOfficialHeading(text: string): boolean {
  const raw = String(text || '').trim();
  const compact = compactText(raw);
  if (!compact) return true;
  if (/[。；;]|应当|应按|格式自拟|详见|填写/.test(raw)) return false;
  return compact.length <= 40;
}

function officialFieldEvidenceAnnotation(field: OfficialFieldSkeleton): string {
  const label = officialFieldHumanLabel(field);
  if (!label || isInternalOfficialLocation(label)) return '';
  return `（${label}）`;
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const value = String(raw || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function rowIndexOf(anchorId: string): number {
  const match = String(anchorId || '').match(/:r:(\d+)/);
  return match ? Number(match[1]) : 0;
}

function colIndexOf(anchorId: string): number {
  const match = String(anchorId || '').match(/:c:(\d+)/);
  return match ? Number(match[1]) : 0;
}

export function isModelFillableOfficialSlot(slot: OfficialSlotLike): boolean {
  if (slot.agentEligible === true || slot.kind === 'instructional') return true;
  return false;
}

function isShortFieldSection(item: OutlineNodeLike | null | undefined): boolean {
  return inferSectionType(item as OutlineNode) === 'short-field';
}

function isSpecificOfficialScopeTitle(title: string): boolean {
  const compact = compactText(officialShortTitle(title));
  if (compact.length < 4) return false;
  if (/^(其他|附件|格式|正文|填写|商务|技术|价格)$/u.test(compact)) return false;
  return true;
}

function officialSlotFieldLabels(slot: OfficialSlotLike): string[] {
  const labels: string[] = [];
  const sources: unknown[] = [slot.header, stripInternalOfficialLocation(slot.location)];
  const nearby = officialShortTitle(slot.nearbyText);
  if (nearby && compactText(nearby).length <= 40 && !/[。；;]/.test(nearby)) {
    sources.push(nearby);
  }
  for (const source of sources) {
    const raw = officialShortTitle(source);
    const compact = compactText(raw);
    if (compact.length >= 2 && compact.length <= 40) labels.push(compact);
    const before = compactText(String(raw.split(/[：:]/u)[0] || ''));
    if (before.length >= 2 && before.length <= 20) labels.push(before);
  }
  return [...new Set(labels)];
}

function officialSlotScopeText(slot: OfficialSlotLike): string {
  return compactText([
    slot.nearbyText,
    slot.location,
    slot.header,
    ...(slot.tableHeaders || []),
  ].join(' '));
}

export function matchOfficialFormSlotsToSection(
  item: OutlineNodeLike,
  parents: Array<{ title?: string }> = [],
  officialSlots: OfficialSlotLike[] = [],
): OfficialSlotLike[] {
  const ownTitle = compactText(officialShortTitle(item.title));
  if (ownTitle.length < 2 || !officialSlots.length) return [];

  // 短栏位只匹配栏位自身的标签，不能用父级章名或正文里偶尔出现的词把整张表、整份授权书拉进来。
  if (isShortFieldSection(item)) {
    const labeled = officialSlots.filter((slot) => officialSlotFieldLabels(slot).includes(ownTitle));
    const scopeTitle = [...parents].reverse()
      .map((parent) => officialShortTitle(parent.title))
      .find((title) => isSpecificOfficialScopeTitle(title));
    if (scopeTitle) {
      const scoped = labeled.filter((slot) => officialSlotScopeText(slot).includes(compactText(scopeTitle)));
      if (scoped.length) return scoped;
    }
    return labeled;
  }

  const titles = [item.title, ...parents.map((parent) => parent.title)]
    .map((value) => compactText(officialShortTitle(value)))
    .filter((value) => value.length >= 2);
  const matched = officialSlots.filter((slot) => {
    const hay = compactText([
      slot.nearbyText,
      slot.location,
      slot.header,
      ...(slot.tableHeaders || []),
      slot.text,
    ].join(' '));
    if (!hay) return false;
    return titles.some((title) => hay.includes(title) || title.includes(hay));
  });
  const tableIds = new Set(matched.map((slot) => slot.tableId).filter(Boolean) as string[]);
  const matchedIds = new Set(matched.map((slot) => slot.anchorId));
  return officialSlots.filter((slot) => (
    matchedIds.has(slot.anchorId)
    || (Boolean(slot.tableId) && tableIds.has(String(slot.tableId)))
  ));
}

export function hasOfficialFormSkeleton(slots: OfficialSlotLike[] | undefined | null): boolean {
  return Boolean(slots && slots.length);
}

export function hasFillableOfficialSkeleton(skeleton: OfficialSectionSkeleton | null | undefined): boolean {
  return Boolean(skeleton && Array.isArray(skeleton.fillableAnchorIds) && skeleton.fillableAnchorIds.length > 0);
}

export function needsSeparateExplanation(item: OutlineNodeLike | null | undefined, slots: OfficialSlotLike[] = []): boolean {
  if (!slots.some((slot) => slot.tableId)) return false;
  return isProseWriteSection(item as OutlineNode);
}

export function leftoverAgentEligibleAnchorIds(
  slots: Array<{ anchorId: string; agentEligible?: boolean }>,
  previousGrounded: GroundedSlotFill[] | undefined = [],
): string[] {
  const filled = new Set(
    (previousGrounded || [])
      .filter((item) => item.status === 'filled' && String(item.value || '').trim() && item.value !== '待补充')
      .map((item) => item.anchorId),
  );
  return (slots || [])
    .filter((slot) => slot.agentEligible && slot.anchorId && !filled.has(slot.anchorId))
    .map((slot) => slot.anchorId);
}

export function buildOfficialSectionSkeleton(title: string, slots: OfficialSlotLike[] = []): OfficialSectionSkeleton | null {
  if (!slots.length) return null;
  const tables = new Map<string, OfficialTableSkeleton>();
  const fields: OfficialFieldSkeleton[] = [];
  const nearbyTexts = uniqueStrings(slots.map((slot) => slot.nearbyText));
  const fillableAnchorIds: string[] = [];

  for (const slot of slots) {
    if (!slot.tableId) {
      const fillable = isModelFillableOfficialSlot(slot);
      if (fillable) fillableAnchorIds.push(slot.anchorId);
      fields.push({
        anchorId: slot.anchorId,
        text: String(slot.text || '').trim(),
        nearbyText: String(slot.nearbyText || '').trim(),
        location: String(slot.location || '').trim(),
        fillable,
        kind: slot.kind,
      });
      continue;
    }
    let table = tables.get(slot.tableId);
    if (!table) {
      table = {
        tableId: slot.tableId,
        nearbyText: String(slot.nearbyText || '').trim(),
        headers: uniqueStrings(slot.tableHeaders || []),
        rows: [],
      };
      tables.set(slot.tableId, table);
    }
    if (!table.headers.length && slot.tableHeaders?.length) table.headers = uniqueStrings(slot.tableHeaders);
  }

  for (const slot of slots) {
    if (!slot.tableId) continue;
    const table = tables.get(slot.tableId);
    if (!table) continue;
    const row = rowIndexOf(slot.anchorId);
    const col = colIndexOf(slot.anchorId);
    if (row === 0 && !table.headers[col] && slot.text) {
      const width = Math.max(table.headers.length, col + 1);
      const next = Array.from({ length: width }, (_, index) => String(table.headers[index] || ''));
      next[col] = String(slot.text || '').trim();
      table.headers = next;
    }
    if (row === 0) continue;
    const fillable = isModelFillableOfficialSlot(slot);
    if (fillable) fillableAnchorIds.push(slot.anchorId);
    const cell: OfficialSkeletonCell = {
      anchorId: slot.anchorId,
      header: String(slot.header || table.headers[col] || '').trim(),
      text: String(slot.text || ''),
      fillable,
      kind: slot.kind,
      col,
      row,
    };
    if (!table.rows[row]) table.rows[row] = [];
    table.rows[row][col] = cell;
  }

  const normalizedTables = [...tables.values()].map((table) => {
    const width = Math.max(
      table.headers.length,
      ...table.rows.filter(Boolean).map((row) => row.length),
      0,
    );
    table.headers = Array.from({ length: width }, (_, index) => String(table.headers[index] || ''));
    const rows = table.rows
      .map((row, rowIndex) => {
        if (rowIndex === 0 || !row) return null;
        const cells: OfficialSkeletonCell[] = [];
        for (let col = 0; col < width; col += 1) {
          cells.push(row[col] || {
            anchorId: `${table.tableId}:r:${rowIndex}:c:${col}`,
            header: table.headers[col] || '',
            text: '',
            fillable: false,
            col,
            row: rowIndex,
          });
        }
        return cells;
      })
      .filter((row): row is OfficialSkeletonCell[] => Boolean(row));
    return { ...table, rows };
  });

  return {
    title: String(title || '').trim() || '未命名小节',
    nearbyTexts,
    tables: normalizedTables,
    fields,
    fillableAnchorIds: uniqueStrings(fillableAnchorIds),
  };
}

function escapeValue(text: unknown): string {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, ' ')
    .replace(/[\\`*_\[\]|#]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function renderCellDisplay(cell: OfficialSkeletonCell, filled?: string): string {
  if (cell.fillable) {
    if (filled == null) return `{{${cell.anchorId}}}`;
    return escapeValue(filled);
  }
  return escapeValue(String(cell.text || '').trim());
}

export function renderOfficialSkeletonMarkdown(skeleton: OfficialSectionSkeleton): string {
  const parts = [
    '# 官方表骨架（结构固定，只填空位）',
    `章节：${skeleton.title}`,
    '',
    '不得改列名、增删行或另造替代表格。带 `{{锚点}}` 的位置才允许填写；表前说明和未标记单元格必须保持原样。',
  ];
  if (skeleton.nearbyTexts.length) {
    parts.push('', '## 表前说明（保留原文，不得改写）', ...skeleton.nearbyTexts);
  }
  for (const table of skeleton.tables) {
    parts.push('', `## 表格 ${table.tableId}`);
    if (table.nearbyText && !skeleton.nearbyTexts.includes(table.nearbyText)) parts.push(table.nearbyText);
    const headers = table.headers.length ? table.headers : ['列'];
    parts.push(`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`);
    for (const row of table.rows) {
      parts.push(`| ${row.map((cell) => renderCellDisplay(cell) || ' ').join(' | ')} |`);
    }
  }
  if (skeleton.fields.length) {
    parts.push('', '## 短栏位');
    for (const field of skeleton.fields) {
      const mark = field.fillable ? `{{${field.anchorId}}}` : (field.text || '（保留原文）');
      parts.push(`- \`${field.anchorId}\`${officialFieldEvidenceAnnotation(field)}：${field.fillable ? mark : escapeValue(field.text)}`);
      if (field.nearbyText) parts.push(`  上下文：${field.nearbyText}`);
    }
  }
  if (skeleton.fillableAnchorIds.length) {
    parts.push('', '## 允许填写的锚点', skeleton.fillableAnchorIds.map((id) => `- ${id}`).join('\n'));
  }
  return parts.join('\n').trim();
}

export function renderOfficialFormatExcerpt(title: string, slots: OfficialSlotLike[] = []): string {
  const skeleton = buildOfficialSectionSkeleton(title, slots);
  if (!skeleton) return '';
  const lines = [`【投标文件格式原文·${skeleton.title}】`];
  if (skeleton.nearbyTexts.length) lines.push(`表前说明：${skeleton.nearbyTexts.join(' / ')}`);
  for (const table of skeleton.tables) {
    lines.push(`表格${table.tableId}表头：${table.headers.join('、') || '（无）'}`);
    table.rows.forEach((row, index) => {
      const cells = row.map((cell) => {
        const label = cell.header || `列${cell.col + 1}`;
        if (cell.fillable) return `${label}=（待填：${cell.text || '空'}，锚点 ${cell.anchorId}）`;
        return `${label}=${cell.text || '（空）'}`;
      });
      lines.push(`第${index + 1}行：${cells.join('；')}`);
    });
  }
  for (const field of skeleton.fields) {
    lines.push(`短栏位 ${field.anchorId}${officialFieldEvidenceAnnotation(field)}：${field.text || '（空）'}`);
  }
  return lines.join('\n');
}

export function buildGuaranteedOfficialFormatHits(
  requirement: Pick<SectionFillRequirement, 'sectionId' | 'title' | 'officialSlots'>,
): SectionEvidenceHit[] {
  const excerpt = renderOfficialFormatExcerpt(requirement.title, requirement.officialSlots || []);
  if (!excerpt) return [];
  return [{
    source: 'tender-original',
    id: `official-format:${requirement.sectionId || requirement.title || 'section'}`,
    heading: '投标文件格式（本节对应原文）',
    quote: excerpt,
    score: 100,
    role: 'format-instruction',
  }];
}

export function normalizeOfficialFills(raw: unknown): { fills: AgentSlotFillProposal[] } {
  const value = raw as { fills?: unknown[] } | null;
  if (!value || !Array.isArray(value.fills)) throw new Error('官方空位填写结果必须包含 fills 数组，不能返回整篇重写正文或另造表格。');
  return {
    fills: value.fills.flatMap((rawFill) => {
      if (!rawFill || typeof rawFill !== 'object') return [];
      const fill = rawFill as Record<string, unknown>;
      const anchorId = String(fill.anchorId || fill.slotId || '').trim();
      if (!anchorId) return [];
      return [{
        anchorId,
        value: String(fill.value || '').trim(),
        evidence: fill.evidence == null ? undefined : String(fill.evidence),
        status: fill.status === 'insufficient_evidence' ? 'insufficient_evidence' as const : 'filled' as const,
      }];
    }),
  };
}

export function validateOfficialFills(value: unknown): void {
  const valid = !!value && typeof value === 'object' && Array.isArray((value as { fills?: unknown }).fills);
  if (!valid) throw new Error('请返回 {"fills":[]}，只填写指定空位，不得重写表格或正文。');
}

export function applyOfficialSkeletonFills(
  skeleton: OfficialSectionSkeleton,
  raw: unknown,
  corpus: string,
): {
  content: string;
  filled: number;
  unresolved: number;
  grounded: GroundedSlotFill[];
  fills: OfficialInstructionalFill[];
} {
  const allowed = new Set(skeleton.fillableAnchorIds);
  const proposals = normalizeOfficialFills(raw).fills.filter((item) => allowed.has(item.anchorId));
  const proposedIds = new Set(proposals.map((item) => item.anchorId));
  const grounded = groundAgentSlotFills([
    ...proposals,
    ...skeleton.fillableAnchorIds
      .filter((id) => !proposedIds.has(id))
      .map((anchorId) => ({ anchorId, value: '待补充', status: 'insufficient_evidence' as const })),
  ], corpus);
  const valueById = new Map(grounded.map((item) => [item.anchorId, item.value]));
  const parts: string[] = [];
  if (skeleton.nearbyTexts.length) {
    parts.push(skeleton.nearbyTexts.join('\n\n'));
  }
  for (const table of skeleton.tables) {
    const headers = table.headers.length ? table.headers : ['列'];
    const body = table.rows.map((row) => {
      const tds = row.map((cell) => `<td>${renderCellDisplay(cell, cell.fillable ? (valueById.get(cell.anchorId) || '待补充') : undefined)}</td>`).join('');
      return `<tr>${tds}</tr>`;
    }).join('');
    parts.push(`<table><tr>${headers.map((header) => `<th>${escapeValue(header)}</th>`).join('')}</tr>${body}</table>`);
  }
  for (const field of skeleton.fields) {
    if (field.fillable) {
      const value = valueById.get(field.anchorId) || '待补充';
      const label = officialFieldHumanLabel(field);
      parts.push(label ? `**${escapeValue(label)}**：${escapeValue(value)}` : escapeValue(value));
      continue;
    }
    const text = String(field.text || '').trim();
    if (!text || isStructuralOfficialHeading(text)) continue;
    parts.push(text);
  }
  const filled = grounded.filter((item) => item.status === 'filled' && item.value && item.value !== '待补充').length;
  return {
    content: parts.filter(Boolean).join('\n\n').trim() || '待补充',
    filled,
    unresolved: skeleton.fillableAnchorIds.length - filled,
    grounded,
    fills: toInstructionalFills(grounded),
  };
}

export function officialSectionFillMessages(title: string, skeletonMarkdown: string, evidence: string) {
  return [
    {
      role: 'system',
      content: '你是固定投标格式的填写助手。骨架是不可修改的数据；只返回 JSON {"fills":[{"anchorId":"...","value":"填写值","evidence":"依据原文摘录","status":"filled"}]}。只能填写标出的空位，禁止重写原稿、改列、增删行或另造替代表格。不得编造授权代表、地址、开户行、法人、金额、签署月日等没有依据的事实。无依据则 status 设为 insufficient_evidence，value 设为「待补充」。',
    },
    { role: 'user', content: `小节：${title}\n骨架：\n${skeletonMarkdown}\n\n填写依据：\n${evidence}` },
  ];
}

export function buildOfficialSectionFillPrompt(title: string): string {
  return [
    '你是固定投标格式的填写助手。原稿骨架不可修改，只填写指定空位。',
    `先阅读 ${OFFICIAL_SECTION_SKELETON_FILE} 和 evidence.md，再把填写结果写入 ${OFFICIAL_SECTION_FILLS_FILE}。`,
    `JSON 形状为 {"fills":[{"anchorId":"tbl:1:r:1:c:1","value":"...","evidence":"...","status":"filled"}]}。`,
    '必须遵守：',
    '1. 只能填写骨架中用 {{锚点}} 标出的单元格或短栏位；不得改列、增删行、另造替代表格或重写表前说明。',
    '2. evidence 必须是 evidence.md 中的原文摘录；value 必须能在依据中找到。',
    '3. 不得编造授权代表、地址、开户行、法人、金额、签署月日等没有依据的事实。没有依据则 status 设为 insufficient_evidence，value 设为「待补充」。',
    '4. 不要输出 Markdown 正文、章节标题或新的表格。',
    `当前小节：${title}`,
  ].join('\n');
}

export function buildOfficialSectionFillFiles(options: {
  skeletonMarkdown: string;
  evidenceMarkdown: string;
}): Array<{ path: string; content: string }> {
  return [
    { path: OFFICIAL_SECTION_SKELETON_FILE, content: options.skeletonMarkdown },
    { path: 'evidence.md', content: options.evidenceMarkdown },
    { path: OFFICIAL_SECTION_FILLS_FILE, content: '' },
  ];
}

export function buildSectionExplanationPrompt(title: string): string {
  return [
    '你是投标文件说明撰写助手。本节官方表格已由程序按原稿骨架填写，不要再写或修改表格。',
    `只根据 evidence.md 撰写表格之外需要写的说明，写入 ${SECTION_EXPLANATION_FILE}。`,
    '只能引用 evidence.md 中的依据；不得编造授权代表、地址、开户行、法人、金额、签署月日等没有依据的事实。没有依据就写「待补充」。',
    '不要输出章节标题、过程说明或整份投标文件，不要另造替代表格。',
    `当前小节：${title}`,
  ].join('\n');
}

export function composeOfficialSectionContent(filledTable: string, explanation: string): string {
  const table = String(filledTable || '').trim();
  const notes = String(explanation || '').trim();
  if (table && notes) return `${table}\n\n${notes}`;
  return table || notes || '待补充';
}
