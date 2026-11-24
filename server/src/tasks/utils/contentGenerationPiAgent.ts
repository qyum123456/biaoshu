import { isPiTextModelConfigured } from '../../bid-document/instructionalSlotAgent';
import type { SectionFillRequirement, SectionRetrievalResult } from './contentGenerationRetrieval';
import { buildEvidenceCorpusFromHits, renderSectionEvidenceMarkdown, renderSectionRequirementMarkdown } from './contentGenerationRetrieval';

export type ContentGenerationMode = 'pi-agent' | 'legacy-llm';

export const CONTENT_GENERATION_AGENT_OUTPUT_FILE = 'section.md';
export const CONTENT_GENERATION_MODEL_UNCONFIGURED_MESSAGE = '尚未配置 Pi Agent 可用的文本模型或 API Key，无法生成正文。请先在系统设置中配置文本模型后再试。';
export const CONTENT_GENERATION_AGENT_UNAVAILABLE_MESSAGE = 'Pi Agent 服务尚未初始化，无法生成正文。请检查系统设置中的 Pi Agent 后再试。';

const RAW_TOOL_FAILURE = /^(?:bash|read|edit|write|find|ls|grep|json-validation|ask-user|shell|cmd|powershell)\s*执行失败/i;
const TOOL_FAILURE_LEAK = /(?:^|\s)(?:bash|read|edit|write|find|ls|grep|json-validation|ask-user|shell|cmd|powershell)\s*(执行失败|failed|error|not found|spawn)/i;
const SENSITIVE_FACT = /授权代表|法定代表人|开户行|账号|注册地址|通讯地址|统一社会信用代码|签署日期|投标保证金|报价金额|投标总价/;

export function normalizeContentGenerationMode(value: unknown): ContentGenerationMode {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'legacy-llm' || text === 'legacy' || text === 'llm' || text === 'chat') return 'legacy-llm';
  return 'pi-agent';
}

export function isPiContentGenerationEnabled(options: Record<string, unknown> | null | undefined): boolean {
  const source = options || {};
  return normalizeContentGenerationMode(source.contentGenerationMode ?? source.content_generation_mode) === 'pi-agent';
}

export function formatContentAgentProgressMessage(raw: string, fallback = 'Pi Agent 正在生成正文'): string | null {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (RAW_TOOL_FAILURE.test(text) || TOOL_FAILURE_LEAK.test(text)) return fallback;
  return text;
}

export function resolveContentAgentModelConfigured(options: {
  isModelConfigured?: () => boolean;
  aiConfig?: { api_key?: string; model_name?: string; base_url?: string } | null;
  liveConfig?: { api_key?: string; model_name?: string; base_url?: string } | null;
}): boolean {
  if (typeof options.isModelConfigured === 'function') return Boolean(options.isModelConfigured());
  return isPiTextModelConfigured(options.liveConfig) || isPiTextModelConfigured(options.aiConfig);
}

export function buildContentGenerationAgentPrompt(requirement: SectionFillRequirement): string {
  return [
    '你是投标文件正文填写助手，使用系统已配置的文本模型，通过已检索到的依据填写当前小节。',
    '先阅读 section-requirement.md，弄清这一节必须填什么（含表格要哪些列/行），再只根据 evidence.md 中的检索摘录填写。',
    '必须遵守：',
    '1. 不得把未检索到的材料当成已知事实；只能引用 evidence.md 里出现的原文依据。',
    '2. 不得编造授权代表、地址、开户行、法人、金额、签署月日等没有依据的事实。没有依据就写「待补充」。',
    '3. 产出当前小节的 Markdown 正文；若本节需要表格，用 Markdown 表格填入能对应的列和行，缺的单元格写「待补充」。',
    '4. 不要输出章节标题、过程说明或最终 Word 版式。程序会把正文写入小节存储，导出仍由编译器套招标原稿「投标文件格式」。',
    '5. 不要修改业务数据库。',
    `请把本节完整正文写入 ${CONTENT_GENERATION_AGENT_OUTPUT_FILE}。`,
    `当前小节：${requirement.title}（${requirement.sectionId || 'unknown'}），类型：${requirement.kind}。`,
  ].join('\n');
}

export function buildContentGenerationAgentFiles(options: {
  requirement: SectionFillRequirement;
  retrieval: SectionRetrievalResult;
  outlineJson?: string;
}): Array<{ path: string; content: string }> {
  return [
    { path: 'section-requirement.md', content: renderSectionRequirementMarkdown(options.requirement) },
    { path: 'evidence.md', content: renderSectionEvidenceMarkdown(options.retrieval) },
    { path: 'outline.json', content: options.outlineJson || '[]' },
    { path: CONTENT_GENERATION_AGENT_OUTPUT_FILE, content: '' },
  ];
}

export function softenUngroundedSensitiveFacts(content: string, corpus: string): string {
  const source = String(content || '');
  const evidence = String(corpus || '');
  const evidenceCompact = evidence.replace(/\s+/g, '');
  if (!source.trim()) return source;
  return source.replace(/([^。；;\n]+)/g, (sentence) => {
    if (!SENSITIVE_FACT.test(sentence)) return sentence;
    const values = sentence
      .split(/[:：，,；;]/)
      .map((part) => part.replace(SENSITIVE_FACT, '').replace(/[\s《》【】\[\]"'“”]/g, '').trim())
      .filter((part) => part.length >= 2 && part !== '待补充');
    const invented = values.some((value) => {
      const compact = value.replace(/\s+/g, '');
      return !evidence.includes(value) && !evidenceCompact.includes(compact);
    });
    if (!invented) return sentence;
    return sentence.replace(/(?:[:：]\s*)([^。；;\n]+)/, '：待补充');
  });
}

export function groundGeneratedSectionContent(content: string, retrieval: SectionRetrievalResult): string {
  const corpus = buildEvidenceCorpusFromHits(retrieval.hits);
  const grounded = softenUngroundedSensitiveFacts(content, corpus);
  if (String(grounded || '').trim()) return grounded;
  return '待补充';
}

export function isContentAgentBusyMessage(message: unknown): boolean {
  return /Agent 正在处理其他任务/.test(String(message || ''));
}

export function createSerializedTaskQueue() {
  let tail: Promise<void> = Promise.resolve();
  return {
    async run<T>(work: () => Promise<T>): Promise<T> {
      const previous = tail;
      let release: () => void = () => {};
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await work();
      } finally {
        release();
      }
    },
  };
}

export interface IncompleteGeneratedSection {
  id?: string;
  title?: string;
  error?: string;
}

function normalizeSectionFailureReason(error: string): string {
  const text = String(error || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (isContentAgentBusyMessage(text)) {
    return 'Pi Agent 一次只能处理一个任务，其他并发小节需要排队等待，不能直接判失败';
  }
  return text.replace(/正文生成 Agent-[\w.-]+/g, 'Pi Agent').trim();
}

export function formatIncompleteSectionsError(incomplete: IncompleteGeneratedSection[]): string {
  const items = (incomplete || []).map((item) => ({
    id: String(item?.id || '').trim(),
    title: String(item?.title || '未命名小节').trim() || '未命名小节',
    error: normalizeSectionFailureReason(String(item?.error || '')),
  }));
  const sample = items.slice(0, 5).map((item) => `${item.id} ${item.title}`.trim()).join('；');
  const reasons = [...new Set(items.map((item) => item.error).filter(Boolean))];
  const reasonText = reasons.length ? `主要失败原因：${reasons.slice(0, 3).join('；')}${reasons.length > 3 ? ' 等' : ''}。` : '';
  return `正文生成未完成，仍有 ${items.length} 个小节没有成功正文：${sample}${items.length > 5 ? '；…' : ''}。${reasonText}已跳过字数扩写与后续矫正。请先重试这些小节。`;
}
