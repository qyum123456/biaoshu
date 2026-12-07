/** Fixed forms are source text with bounded fill positions, never model rewrites. */
import { isNonFabricatablePlaceholderContext } from '../../../shared/outlineContract.mjs';

export type FormSlotKind = 'underscore' | 'parenthetical' | 'empty-cell' | 'xxx';
export interface FormSlot {
  id: string;
  start: number;
  end: number;
  context: string;
  kind?: FormSlotKind;
  nonFabricatable?: boolean;
}
export interface FormFill { slotId: string; value: string; evidence: string; }

function rangesOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function isInsideCaption(body: string, start: number, end: number): boolean {
  const left = body.slice(Math.max(0, start - 16), start);
  const right = body.slice(end, Math.min(body.length, end + 16));
  return /表格?《[^》]*$/.test(left.replace(/\s+/g, '')) || (/《[^》]*$/.test(left) && /》/.test(right));
}

function slotMeta(body: string, range: { start: number; end: number }, kind: FormSlotKind, columnHeader = ''): Omit<FormSlot, 'id'> {
  const insideCaption = isInsideCaption(body, range.start, range.end);
  const context = body.slice(Math.max(0, range.start - 120), Math.min(body.length, range.end + 100));
  const lineStart = body.lastIndexOf('\n', range.start - 1) + 1;
  const nonFabricatable = isNonFabricatablePlaceholderContext(body.slice(Math.max(lineStart, 0), range.start), {
    columnHeader,
    insideCaption,
  });
  return { ...range, context, kind, nonFabricatable };
}

export function sourceFormSlots(body: string): FormSlot[] {
  const ranges: Array<{ start: number; end: number; kind: FormSlotKind; columnHeader?: string }> = [];
  const tags = [...body.matchAll(/<[^>]*>/g)].map(m => [m.index!, m.index! + m[0].length]);
  const blanks = /(?:\\?[_＿]){2,}|[（(](?:姓名和职务|投标供应商的名称|采购人\/采购代理机构名称|采购人名称|项目名称、采购计划编号|项目名称|项目编号|标段|标的名称|采购文件中明确的所属行业|企业名称|单位名称|投标人名称|身份证号码|姓名|[ \t]+)[）)]/gu;
  for (const m of body.matchAll(blanks)) {
    if (tags.some(([start, end]) => m.index! >= start && m.index! < end)) continue;
    const kind: FormSlotKind = m[0].includes('（') || m[0].includes('(') ? 'parenthetical' : 'underscore';
    ranges.push({ start: m.index!, end: m.index! + m[0].length, kind });
  }
  for (const m of body.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)) {
    if (!m[1].replace(/&nbsp;|<br\s*\/?\s*>|\s/gi, '')) {
      const start = m.index! + m[0].indexOf('>') + 1;
      ranges.push({ start, end: start + m[1].length, kind: 'empty-cell' });
    }
  }
  // Markdown official tables (e.g. 资格性和符合性审查索引表) also have empty cells
  // that must be fillable slots. Previously only HTML <td> blanks were detected,
  // so a Markdown 空表 was treated as 0 空位 and skipped.
  let markdownHeaders: string[] = [];
  for (const match of body.matchAll(/^.*$/gm)) {
    const line = match[0];
    const lineStart = match.index ?? 0;
    const trimmed = line.trim();
    if (!/^\|.*\|$/.test(trimmed)) {
      markdownHeaders = [];
      continue;
    }
    if (/^\|[\s:|\-\u2013\u2014]+\|$/.test(trimmed)) continue;
    const cells: Array<{ start: number; end: number; text: string }> = [];
    const firstPipe = line.indexOf('|');
    if (firstPipe < 0) continue;
    let cursor = firstPipe + 1;
    while (cursor <= line.length) {
      const next = line.indexOf('|', cursor);
      if (next < 0) break;
      cells.push({ start: lineStart + cursor, end: lineStart + next, text: line.slice(cursor, next) });
      cursor = next + 1;
    }
    if (!cells.length) continue;
    if (cells.every((cell) => cell.text.trim())) {
      if (!markdownHeaders.length) markdownHeaders = cells.map((cell) => cell.text.trim());
      continue;
    }
    for (const [index, cell] of cells.entries()) {
      if (cell.text.replace(/[\s\u3000]/g, '')) continue;
      ranges.push({ start: cell.start, end: cell.end, kind: 'empty-cell', columnHeader: markdownHeaders[index] || '' });
    }
  }
  // Template ××× / XXXX blanks, including 招标人××× and 甲方×××.
  for (const m of body.matchAll(/[X×xｘＸ]{3,}/g)) {
    if (tags.some(([start, end]) => m.index! >= start && m.index! < end)) continue;
    const nextRange = { start: m.index!, end: m.index! + m[0].length, kind: 'xxx' as FormSlotKind };
    if (ranges.some((range) => rangesOverlap(range, nextRange))) continue;
    ranges.push(nextRange);
  }
  return ranges.sort((a, b) => a.start - b.start).map((range, i) => ({
    id: `fill-${i + 1}`,
    ...slotMeta(body, range, range.kind, range.columnHeader),
  }));
}

export function normalizeFormFills(raw: unknown): { fills: FormFill[] } {
  const value = raw as { fills?: unknown[] } | null;
  if (!value || !Array.isArray(value.fills)) throw new Error('固定表单填写结果必须包含 fills 数组，不能返回整篇重写正文。');
  return { fills: (Array.isArray(value?.fills) ? value.fills : []).flatMap(rawFill => {
    if (!rawFill || typeof rawFill !== 'object') return [];
    const fill = rawFill as Record<string, unknown>;
    return [{ slotId: String(fill.slotId || ''), value: String(fill.value || '').trim(), evidence: String(fill.evidence || '').trim() }];
  }) };
}

export function validateFormFills(value: unknown): void {
  const valid = !!value && typeof value === 'object' && Array.isArray((value as { fills?: unknown }).fills);
  if (!valid) throw new Error('请返回 {"fills":[]}，只填写指定空位。');
}

function compact(text: string): string { return text.replace(/\s+/gu, ''); }
function escapeValue(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, ' ')
    .replace(/[\\`*_\[\]|#]/g, char => `&#${char.charCodeAt(0)};`);
}

export function fillSourceForm(body: string, raw: unknown, evidenceText: string): { content: string; filled: number; unresolved: number } {
  const slots = sourceFormSlots(body);
  const fills = normalizeFormFills(raw).fills;
  let content = body;
  let filled = 0;
  for (const slot of [...slots].reverse()) {
    const matches = fills.filter(fill => fill.slotId === slot.id);
    const fill = matches.length === 1 ? matches[0] : undefined;
    const grounded = !slot.nonFabricatable && fill && fill.value && fill.value.length <= 2000 && fill.evidence
      && compact(evidenceText).includes(compact(fill.evidence)) && compact(fill.evidence).includes(compact(fill.value));
    const value = grounded ? escapeValue(fill!.value) : '待补充';
    if (grounded) filled++;
    content = content.slice(0, slot.start) + value + content.slice(slot.end);
  }
  return { content, filled, unresolved: slots.length - filled };
}

export function sourceFormMessages(title: string, body: string, evidence: string) {
  const slots = sourceFormSlots(body);
  return [
    { role: 'system', content: '你是固定投标表单的填写助手。原稿是不可修改的数据；只返回 JSON {"fills":[{"slotId":"fill-1","value":"填写值","evidence":"依据原文摘录"}]}。只能填写下列空位，禁止重写原稿、增加章节或修改表格。value 必须逐字出现在 evidence，evidence 必须来自提供的依据。模板示例不是企业事实。×××/XXXX、下划线和空单元格都是空位。标为 nonFabricatable 的空位（签字、盖章、日期、证件号、页码、书名号说明）不得编造，请省略；程序会标记待补充。无依据的空位也请省略。' },
    { role: 'user', content: `表单：${title}\n原稿：\n${body}\n\n允许填写的位置：\n${JSON.stringify(slots)}\n\n填写依据：\n${evidence}` },
  ];
}
