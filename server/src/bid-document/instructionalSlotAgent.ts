import { getLiveAgentAiConfig } from '../config/store';
import { isAgentBusyResult, type AgentService } from '../agent/types';
import {
  agentEligibleSlots,
  buildEvidenceCorpus,
  collectOfficialSlots,
  groundAgentSlotFills,
  toInstructionalFills,
  type AgentSlotFillProposal,
  type CollectedOfficialSlot,
  type CollectedOfficialSlotSet,
  type GroundedSlotFill,
} from './instructionalSlots';
import type { FormatScopeCandidate, OfficialInstructionalFill } from './docxCompiler';

export const AGENT_MODEL_UNCONFIGURED_MESSAGE = '尚未配置 Pi Agent 可用的文本模型或 API Key，无法判断填写要求槽位。请先在系统设置中配置文本模型后再试。';
export const AGENT_BUSY_MESSAGE = 'Pi Agent 正在处理其他任务，请稍后再试填写要求槽位。';
export const INSTRUCTIONAL_SLOT_OUTPUT_FILE = 'instructional-slot-fills.json';

export class InstructionalSlotAgentError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'InstructionalSlotAgentError';
    this.code = code;
  }
}

export interface InstructionalSlotContext {
  tenderMarkdown?: string;
  tenderOriginalMarkdown?: string;
  outlineJson?: string;
  sectionMarkdown?: string;
  knowledgeMarkdown?: string;
}

export interface InstructionalSlotAgentInput {
  slots: CollectedOfficialSlot[];
  context: InstructionalSlotContext;
}

export interface InstructionalSlotFillOptions {
  source: Buffer;
  formatHeadings?: FormatScopeCandidate[];
  collected?: CollectedOfficialSlotSet;
  onlyAnchorIds?: Iterable<string>;
  context?: InstructionalSlotContext;
  projectId?: number;
  agentService?: AgentService;
  isModelConfigured?: () => boolean;
  runAgent?: (input: InstructionalSlotAgentInput) => Promise<AgentSlotFillProposal[]>;
  onProgress?: (message: string) => void;
}

export interface InstructionalSlotFillResult {
  ok: true;
  collected: CollectedOfficialSlotSet;
  fills: OfficialInstructionalFill[];
  grounded: GroundedSlotFill[];
  skippedBlankCount: number;
  agentInvoked: boolean;
}

export const INSTRUCTIONAL_SLOT_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['fills'],
  additionalProperties: false,
  properties: {
    fills: {
      type: 'array',
      items: {
        type: 'object',
        required: ['anchorId', 'value', 'status'],
        additionalProperties: false,
        properties: {
          anchorId: { type: 'string', minLength: 1 },
          value: { type: 'string' },
          evidence: { type: 'string' },
          status: { type: 'string', enum: ['filled', 'insufficient_evidence'] },
        },
      },
    },
  },
} as const;

export function isPiTextModelConfigured(config: { api_key?: string; model_name?: string; base_url?: string } | null | undefined): boolean {
  if (!config) return false;
  return Boolean(String(config.api_key || '').trim() && String(config.model_name || '').trim());
}

function defaultModelConfigured(): boolean {
  try {
    return isPiTextModelConfigured(getLiveAgentAiConfig());
  } catch {
    return false;
  }
}

function parseAgentProposals(raw: string): AgentSlotFillProposal[] {
  const text = String(raw || '').trim();
  if (!text) return [];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonText = fence ? fence[1] : text;
  const start = jsonText.indexOf('{');
  const end = jsonText.lastIndexOf('}');
  if (start < 0 || end < start) throw new InstructionalSlotAgentError('AGENT_OUTPUT_INVALID', 'Pi Agent 未返回有效的槽位填写 JSON。');
  const parsed = JSON.parse(jsonText.slice(start, end + 1)) as { fills?: AgentSlotFillProposal[] };
  if (!Array.isArray(parsed.fills)) throw new InstructionalSlotAgentError('AGENT_OUTPUT_INVALID', 'Pi Agent 返回的 JSON 缺少 fills 数组。');
  return parsed.fills.map((item) => ({
    anchorId: String(item?.anchorId || '').trim(),
    value: String(item?.value || '').trim(),
    evidence: item?.evidence,
    status: item?.status === 'insufficient_evidence' ? ('insufficient_evidence' as const) : ('filled' as const),
  })).filter((item) => item.anchorId);
}

export function buildInstructionalSlotPrompt(input: InstructionalSlotAgentInput): string {
  return [
    '你是投标文件格式填写助手。只判断「待判断槽位 / 需要判断的官方表格单元格」该填什么，不要改版式，不要生成整份 Word。',
    '只读工作区里的 tender.md、tender-original.md、outline.json、sections.md、knowledge.md 和 slots.json。',
    '必须遵守：',
    '1. 只能依据这些只读材料填写；没有依据就把 status 设为 insufficient_evidence，value 设为「待补充」。',
    '2. 不得编造授权代表、地址、开户行、法人、金额、签署月日等没有依据的事实。',
    '3. 每个填写结果都要给出 evidence，且必须是材料中的原文摘录。',
    '4. 不要填写 slots.json 以外的位置，不要输出槽位原文要求之外的排版说明。',
    `请把结果写入 ${INSTRUCTIONAL_SLOT_OUTPUT_FILE}，JSON 形状为 {"fills":[{"anchorId":"p:1","value":"...","evidence":"...","status":"filled"}]}。`,
    `当前需要判断的槽位如下：\n${JSON.stringify(input.slots.map((slot) => ({
      anchorId: slot.anchorId,
      text: slot.text,
      location: slot.location,
      header: slot.header,
      tableHeaders: slot.tableHeaders,
      nearbyText: slot.nearbyText,
      reason: slot.reason,
    })), null, 2)}`,
  ].join('\n');
}

export async function runInstructionalSlotsWithPiAgent(
  agentService: AgentService,
  input: InstructionalSlotAgentInput,
  options: { projectId?: number; onProgress?: (message: string) => void } = {},
): Promise<AgentSlotFillProposal[]> {
  const files = [
    { path: 'readonly/tender.md', content: input.context.tenderMarkdown || '' },
    { path: 'readonly/tender-original.md', content: input.context.tenderOriginalMarkdown || '' },
    { path: 'readonly/outline.json', content: input.context.outlineJson || '[]' },
    { path: 'readonly/sections.md', content: input.context.sectionMarkdown || '' },
    { path: 'readonly/knowledge.md', content: input.context.knowledgeMarkdown || '' },
    { path: 'readonly/slots.json', content: JSON.stringify(input.slots, null, 2) },
  ];
  const result = await agentService.runTask({
    title: '判断投标文件格式中的填写要求槽位',
    prompt: buildInstructionalSlotPrompt(input),
    output_file: INSTRUCTIONAL_SLOT_OUTPUT_FILE,
    files,
    timeout_ms: 10 * 60 * 1000,
    max_retries: 1,
    project_id: options.projectId,
    json_validation_schemas: {
      [INSTRUCTIONAL_SLOT_OUTPUT_FILE]: INSTRUCTIONAL_SLOT_OUTPUT_SCHEMA,
    },
    onActivity: (event) => {
      if (event.visible === false) return;
      const message = String(event.message || event.stage || '').trim();
      if (message) options.onProgress?.(message);
    },
  });
  if (isAgentBusyResult(result)) {
    throw new InstructionalSlotAgentError('AGENT_BUSY', AGENT_BUSY_MESSAGE);
  }
  return parseAgentProposals(result.output_content || result.assistant_text || '');
}

export async function fillInstructionalSlots(options: InstructionalSlotFillOptions): Promise<InstructionalSlotFillResult> {
  options.onProgress?.('正在识别格式范围和填写槽位');
  const collected = options.collected || collectOfficialSlots(options.source, options.formatHeadings);
  const onlyAnchorIds = options.onlyAnchorIds
    ? new Set(Array.from(options.onlyAnchorIds).map((id) => String(id)))
    : null;
  const scopedSlots = onlyAnchorIds
    ? collected.slots.filter((slot) => onlyAnchorIds.has(slot.anchorId))
    : collected.slots;
  const eligible = agentEligibleSlots(scopedSlots);
  const skippedBlankCount = collected.blankCount;
  if (!eligible.length) {
    options.onProgress?.('没有需要模型判断的填写要求槽位，已跳过 Agent');
    return { ok: true, collected, fills: [], grounded: [], skippedBlankCount, agentInvoked: false };
  }

  const modelConfigured = options.isModelConfigured || defaultModelConfigured;
  if (!modelConfigured()) {
    throw new InstructionalSlotAgentError('AGENT_MODEL_UNCONFIGURED', AGENT_MODEL_UNCONFIGURED_MESSAGE);
  }

  const runAgent = options.runAgent || (options.agentService
    ? (input: InstructionalSlotAgentInput) => runInstructionalSlotsWithPiAgent(options.agentService!, input, {
      projectId: options.projectId,
      onProgress: options.onProgress,
    })
    : undefined);
  if (!runAgent) {
    throw new InstructionalSlotAgentError('AGENT_MODEL_UNCONFIGURED', AGENT_MODEL_UNCONFIGURED_MESSAGE);
  }

  options.onProgress?.(`正在用 Pi Agent 判断 ${eligible.length} 个填写要求槽位或表格单元格`);
  const proposals = await runAgent({ slots: eligible, context: options.context || {} });
  const allowed = new Set(eligible.map((slot) => slot.anchorId));
  const filtered = proposals.filter((proposal) => allowed.has(proposal.anchorId));
  const corpus = buildEvidenceCorpus([
    options.context?.tenderMarkdown,
    options.context?.tenderOriginalMarkdown,
    options.context?.outlineJson,
    options.context?.sectionMarkdown,
    options.context?.knowledgeMarkdown,
  ]);
  const grounded = groundAgentSlotFills(filtered, corpus);
  options.onProgress?.('已完成槽位判断，结果将交给编译器按原稿格式落位');
  return {
    ok: true,
    collected,
    fills: toInstructionalFills(grounded),
    grounded,
    skippedBlankCount,
    agentInvoked: true,
  };
}
