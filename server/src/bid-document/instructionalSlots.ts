import {
  classifyOfficialSlot,
  inspectDocxTemplate,
  resolveFormatScopeRange,
  tableRequiresJudgement,
  type FormatScopeCandidate,
  type FormatScopeRange,
  type OfficialInstructionalFill,
  type OfficialSlotKind,
} from './docxCompiler';

export interface CollectedOfficialSlot {
  anchorId: string;
  kind: OfficialSlotKind;
  agentEligible: boolean;
  text: string;
  location: string;
  bodyBlockIndex: number;
  tableId?: string;
  header?: string;
  tableHeaders?: string[];
  nearbyText?: string;
  reason: string;
}

export interface CollectedOfficialSlotSet {
  scope?: FormatScopeRange;
  slots: CollectedOfficialSlot[];
  blankCount: number;
  instructionalCount: number;
  judgementTableCellCount: number;
}

export type AgentSlotFillStatus = 'filled' | 'insufficient_evidence';

export interface AgentSlotFillProposal {
  anchorId: string;
  value: string;
  evidence?: string;
  status?: AgentSlotFillStatus;
}

export interface GroundedSlotFill {
  anchorId: string;
  value: string;
  evidence?: string;
  status: AgentSlotFillStatus;
  reason?: string;
}

function nearbyParagraphText(
  anchors: Array<{ kind: string; bodyBlockIndex: number; text: string }>,
  bodyBlockIndex: number,
): string {
  return anchors
    .filter((item) => item.kind === 'paragraph' && item.bodyBlockIndex < bodyBlockIndex && String(item.text || '').trim())
    .sort((a, b) => b.bodyBlockIndex - a.bodyBlockIndex)[0]?.text || '';
}

function tableIdOf(anchorId: string): string | undefined {
  return anchorId.match(/^(tbl:\d+):/)?.[1];
}

function rowIndexOf(anchorId: string): number | undefined {
  const match = anchorId.match(/:r:(\d+):c:/);
  return match ? Number(match[1]) : undefined;
}

const JUDGEMENT_COLUMN_PATTERN = /报价|单价|总价|金额|投标价|偏离|偏差|响应情况|是否响应|差异/;

function isJudgementColumn(header: string): boolean {
  return JUDGEMENT_COLUMN_PATTERN.test(header) || classifyOfficialSlot(header) === 'instructional';
}

export function collectOfficialSlots(source: Buffer, formatHeadings?: FormatScopeCandidate[]): CollectedOfficialSlotSet {
  const inspection = inspectDocxTemplate(source);
  const scope = resolveFormatScopeRange(source, formatHeadings);
  const start = scope?.startBlockIndex ?? 0;
  const end = scope?.endBlockIndex ?? Number.POSITIVE_INFINITY;
  const inScope = inspection.anchors.filter((anchor) => anchor.bodyBlockIndex >= start && anchor.bodyBlockIndex <= end);

  const tableMeta = new Map<string, { headers: string[]; nearbyText: string }>();
  for (const anchor of inScope) {
    const tableId = tableIdOf(anchor.id);
    if (!tableId || tableMeta.has(tableId)) continue;
    const cells = inScope.filter((item) => item.id.startsWith(`${tableId}:`));
    const headers = cells
      .filter((item) => item.id.startsWith(`${tableId}:r:0:c:`))
      .sort((a, b) => a.id.localeCompare(b.id, 'en'))
      .map((item) => item.text);
    tableMeta.set(tableId, { headers, nearbyText: nearbyParagraphText(inScope, anchor.bodyBlockIndex) });
  }

  const slots: CollectedOfficialSlot[] = [];
  for (const anchor of inScope) {
    const kind = classifyOfficialSlot(anchor.text);
    const tableId = tableIdOf(anchor.id);
    const meta = tableId ? tableMeta.get(tableId) : undefined;
    const rowIndex = rowIndexOf(anchor.id);
    const header = meta && rowIndex != null && rowIndex > 0 ? meta.headers[Number(anchor.id.split(':c:').pop())] : undefined;
    const judgementTable = Boolean(meta && tableRequiresJudgement(meta.headers, meta.nearbyText));
    let agentEligible = kind === 'instructional';
    let reason = kind === 'instructional'
      ? '带填写要求的说明性槽位，交由 Agent 判断该填什么'
      : kind === 'blank'
        ? '纯空白槽位，继续用编译器既有规则填裸事实'
        : '不是填写槽位';
    if (!agentEligible && kind === 'blank' && judgementTable && rowIndex != null && rowIndex > 0 && isJudgementColumn(header || '')) {
      agentEligible = true;
      reason = '官方表格中需要判断才能填对的单元格';
    }
    slots.push({
      anchorId: anchor.id,
      kind,
      agentEligible,
      text: anchor.text,
      location: anchor.location,
      bodyBlockIndex: anchor.bodyBlockIndex,
      tableId,
      header,
      tableHeaders: meta?.headers,
      nearbyText: meta?.nearbyText,
      reason,
    });
  }

  return {
    scope,
    slots,
    blankCount: slots.filter((slot) => slot.kind === 'blank' && !slot.agentEligible).length,
    instructionalCount: slots.filter((slot) => slot.kind === 'instructional').length,
    judgementTableCellCount: slots.filter((slot) => slot.agentEligible && slot.kind !== 'instructional').length,
  };
}

export function agentEligibleSlots(slots: CollectedOfficialSlot[]): CollectedOfficialSlot[] {
  return slots.filter((slot) => slot.agentEligible);
}

function compactText(value: string): string {
  return String(value || '').replace(/\s+/g, '');
}

export function evidenceAppearsInCorpus(evidence: string, corpus: string): boolean {
  const ev = compactText(evidence);
  const co = compactText(corpus);
  if (!ev || ev.length < 2 || !co) return false;
  if (co.includes(ev)) return true;
  const window = ev.slice(0, Math.min(ev.length, 40));
  return window.length >= 8 && co.includes(window);
}

function ungroundedSensitiveTokens(value: string, corpus: string): string[] {
  const compactValue = compactText(value);
  const compactCorpus = compactText(corpus);
  const missing: string[] = [];
  const amounts = [...String(value).matchAll(/(\d+(?:\.\d+)?)\s*(?:元|万元|万|％|%)/gu)].map((match) => match[1]);
  const dates = [...String(value).matchAll(/(\d{4}年\d{1,2}月(?:\d{1,2}日)?)/gu)].map((match) => match[1]);
  for (const token of [...amounts, ...dates]) {
    if (token && !compactCorpus.includes(compactText(token))) missing.push(token);
  }
  const labeled = [
    ...String(value).matchAll(/(?:授权代表|法定代表人|法人代表|开户行|账号|银行账户|注册地址|住所|通讯地址)[：:]\s*([^\s，,。；;\n]{2,40})/gu),
  ].map((match) => match[1]);
  for (const token of labeled) {
    if (token && !/待补充/.test(token) && !compactCorpus.includes(compactText(token))) missing.push(token);
  }
  if (/授权代表|法定代表人|法人代表|开户行|账号|银行账户|注册地址|住所/.test(compactValue)) {
    // A sensitive claim without a labeled value still needs supporting evidence later.
  }
  return missing;
}

export function groundAgentSlotFill(proposal: AgentSlotFillProposal, corpus: string): GroundedSlotFill {
  const value = String(proposal.value || '').trim();
  if (!value || value === '待补充' || value.startsWith('待补充') || proposal.status === 'insufficient_evidence') {
    return {
      anchorId: proposal.anchorId,
      value: '待补充',
      evidence: proposal.evidence,
      status: 'insufficient_evidence',
      reason: '没有足够依据，保留待补充，不编造事实',
    };
  }
  if (!evidenceAppearsInCorpus(String(proposal.evidence || ''), corpus)) {
    return {
      anchorId: proposal.anchorId,
      value: '待补充',
      evidence: proposal.evidence,
      status: 'insufficient_evidence',
      reason: '依据未出现在招标解析稿、知识库或已生成正文中，已改为待补充',
    };
  }
  const missing = ungroundedSensitiveTokens(value, corpus);
  if (missing.length) {
    return {
      anchorId: proposal.anchorId,
      value: '待补充',
      evidence: proposal.evidence,
      status: 'insufficient_evidence',
      reason: `以下内容在依据中找不到，已改为待补充：${missing.join('、')}`,
    };
  }
  return {
    anchorId: proposal.anchorId,
    value,
    evidence: proposal.evidence,
    status: 'filled',
  };
}

export function groundAgentSlotFills(proposals: AgentSlotFillProposal[], corpus: string): GroundedSlotFill[] {
  return proposals.map((proposal) => groundAgentSlotFill(proposal, corpus));
}

export function toInstructionalFills(fills: GroundedSlotFill[]): OfficialInstructionalFill[] {
  return fills
    .map((fill) => ({ anchorId: fill.anchorId, value: fill.value }))
    .filter((fill) => String(fill.value || '').trim());
}

export function buildEvidenceCorpus(parts: Array<string | undefined | null>): string {
  return parts.map((part) => String(part || '').trim()).filter(Boolean).join('\n\n');
}
