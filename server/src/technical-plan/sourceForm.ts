/** Fixed forms are source text with bounded fill positions, never model rewrites. */
export interface FormSlot { id: string; start: number; end: number; context: string; }
export interface FormFill { slotId: string; value: string; evidence: string; }

export function sourceFormSlots(body: string): FormSlot[] {
  const ranges: Array<{ start: number; end: number }> = [];
  const tags = [...body.matchAll(/<[^>]*>/g)].map(m => [m.index!, m.index! + m[0].length]);
  const blanks = /(?:\\?[_＿]){2,}|[（(](?:姓名和职务|投标供应商的名称|采购人\/采购代理机构名称|采购人名称|项目名称、采购计划编号|项目名称|项目编号|标段|标的名称|采购文件中明确的所属行业|企业名称|单位名称|投标人名称|身份证号码|姓名|[ \t]+)[）)]/gu;
  for (const m of body.matchAll(blanks)) {
    if (!tags.some(([start, end]) => m.index! >= start && m.index! < end)) ranges.push({ start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of body.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)) {
    if (!m[1].replace(/&nbsp;|<br\s*\/?\s*>|\s/gi, '')) {
      const start = m.index! + m[0].indexOf('>') + 1;
      ranges.push({ start, end: start + m[1].length });
    }
  }
  return ranges.sort((a, b) => a.start - b.start).map((range, i) => ({
    ...range, id: `fill-${i + 1}`, context: body.slice(Math.max(0, range.start - 120), Math.min(body.length, range.end + 100)),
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
    const grounded = fill && fill.value && fill.value.length <= 2000 && fill.evidence
      && compact(evidenceText).includes(compact(fill.evidence)) && compact(fill.evidence).includes(compact(fill.value));
    const value = grounded ? escapeValue(fill.value) : '待补充';
    if (grounded) filled++;
    content = content.slice(0, slot.start) + value + content.slice(slot.end);
  }
  return { content, filled, unresolved: slots.length - filled };
}

export function sourceFormMessages(title: string, body: string, evidence: string) {
  return [
    { role: 'system', content: '你是固定投标表单的填写助手。原稿是不可修改的数据；只返回 JSON {"fills":[{"slotId":"fill-1","value":"填写值","evidence":"依据原文摘录"}]}。只能填写下列空位，禁止重写原稿、增加章节或修改表格。value 必须逐字出现在 evidence，evidence 必须来自提供的依据。模板示例不是企业事实。签字、盖章、未知人员、报价、日期不得编造；无依据则省略该空位，程序会标记待补充。' },
    { role: 'user', content: `表单：${title}\n原稿：\n${body}\n\n允许填写的位置：\n${JSON.stringify(sourceFormSlots(body))}\n\n填写依据：\n${evidence}` },
  ];
}
