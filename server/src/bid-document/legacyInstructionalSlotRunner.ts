import type { AgentSlotFillProposal } from './instructionalSlots';
import type { InstructionalSlotAgentInput } from './instructionalSlotAgent';

interface LegacyAiService {
  collectJsonResponse?: (options: {
    messages: Array<{ role: string; content: string }>;
    temperature?: number;
    logTitle?: string;
    progressLabel?: string;
    failureMessage?: string;
    normalizer?: (value: unknown) => unknown;
    validator?: (value: unknown) => boolean;
  }) => Promise<unknown>;
}

function normalizeProposals(value: unknown): AgentSlotFillProposal[] {
  const source = Array.isArray(value)
    ? value
    : (value && typeof value === 'object' && Array.isArray((value as { fills?: unknown }).fills)
      ? (value as { fills: unknown[] }).fills
      : []);
  return source.map((item) => {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const evidence = String(row.evidence || '').trim();
    const rawValue = String(row.value || '').trim();
    const status = String(row.status || '').trim() === 'filled' && rawValue && evidence ? 'filled' : 'insufficient_evidence';
    return {
      anchorId: String(row.anchorId || '').trim(),
      value: status === 'filled' ? rawValue : '',
      evidence,
      status,
    };
  }).filter((item) => item.anchorId);
}

export function createLegacyInstructionalSlotRunner(aiService: LegacyAiService | null | undefined) {
  return async (input: InstructionalSlotAgentInput): Promise<AgentSlotFillProposal[]> => {
    if (!aiService?.collectJsonResponse) return [];
    const slots = input.slots || [];
    if (!slots.length) return [];
    const context = input.context || {};
    const evidence = [
      context.knowledgeMarkdown,
      context.sectionMarkdown,
      context.tenderMarkdown,
      context.tenderOriginalMarkdown,
    ].filter((part) => String(part || '').trim()).join('\n\n');
    const messages = [
      {
        role: 'system',
        content: '你只根据已提供依据填写招标原稿「投标文件格式」中的官方空位。没有明确依据的栏位必须 status 为 insufficient_evidence、value 为空，不得编造法定代表人、授权代表、地址、账号、日期、金额或其他事实。',
      },
      {
        role: 'user',
        content: [
          '待填写的官方空位：',
          JSON.stringify(slots.map((slot) => ({
            anchorId: slot.anchorId,
            header: (slot as { header?: string }).header,
            text: (slot as { text?: string }).text,
            location: (slot as { location?: string }).location,
          })), null, 2),
          '',
          '填写依据（没有出现的事实视为不存在）：',
          evidence || '（无）',
        ].join('\n'),
      },
    ];
    const parsed = await aiService.collectJsonResponse({
      messages,
      temperature: 0.1,
      logTitle: '官方格式空位填写',
      progressLabel: '填写官方空位',
      failureMessage: '官方空位填写结果格式无效',
      normalizer: (value) => ({ fills: normalizeProposals(value) }),
      validator: (value) => Boolean(value && typeof value === 'object' && Array.isArray((value as { fills?: unknown }).fills)),
    });
    return normalizeProposals(parsed);
  };
}
