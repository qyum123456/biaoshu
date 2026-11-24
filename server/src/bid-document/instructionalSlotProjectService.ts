import fs from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type { AgentService } from '../agent/types';
import { createWorkspacePaths } from '../document/paths';
import { createKnowledgeBaseStore } from '../knowledge-base/store';
import { detectFormatScopeCandidates, formatHeadingTitlesEquivalent, inspectDocxTemplate, normalizeTemplateTitle, type FormatScopeCandidate, type OfficialInstructionalFill } from './docxCompiler';
import { InstructionalSlotAgentError, fillInstructionalSlots, type InstructionalSlotContext, type InstructionalSlotFillOptions, type InstructionalSlotFillResult } from './instructionalSlotAgent';
import type { GroundedSlotFill } from './instructionalSlots';

const FILLS_FILE = 'instructional-slot-fills.json';
const MAX_CONTEXT_CHARS = 180_000;

export interface InstructionalSlotArtifact {
  updatedAt: string;
  fills: OfficialInstructionalFill[];
  grounded: InstructionalSlotFillResult['grounded'];
  skippedBlankCount: number;
  agentInvoked: boolean;
  instructionalCount: number;
  judgementTableCellCount: number;
  scopeEndReason?: string;
  scopeEndHeading?: string;
}

export type InstructionalSlotFillSkipReason = 'FORMAT_SOURCE_MISSING' | 'NO_ELIGIBLE_SLOTS';

export interface InstructionalSlotFillOutcome {
  skipped: boolean;
  reason?: InstructionalSlotFillSkipReason;
  message: string;
  result?: InstructionalSlotFillResult;
  artifact?: InstructionalSlotArtifact;
}

function fillsPath(projectId: number, dataDir?: string): string {
  return path.join(createWorkspacePaths(projectId, dataDir).technicalPlanDir, FILLS_FILE);
}

function clip(text: string, max = MAX_CONTEXT_CHARS): string {
  const value = String(text || '');
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n\n[后续内容已截断以免超出模型上下文]`;
}

function flattenOutline(items: unknown, output: Array<{ id?: string; title: string; content: string; knowledgeIds?: string[] }>): void {
  if (!Array.isArray(items)) return;
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const title = String(item.title || item.name || '').trim();
    const content = String(item.content || '').trim();
    const knowledgeIds = Array.isArray(item.knowledge_item_ids)
      ? item.knowledge_item_ids.map((id) => String(id || '').trim()).filter(Boolean)
      : undefined;
    if (title || content) output.push({ id: typeof item.id === 'string' ? item.id : undefined, title, content, knowledgeIds });
    flattenOutline(item.children, output);
  }
}

export async function loadSavedInstructionalFills(projectId: number, dataDir?: string): Promise<OfficialInstructionalFill[]> {
  try {
    const raw = await fs.readFile(fillsPath(projectId, dataDir), 'utf8');
    const parsed = JSON.parse(raw) as InstructionalSlotArtifact;
    return Array.isArray(parsed.fills) ? parsed.fills.filter((item) => item?.anchorId && String(item.value || '').trim()) : [];
  } catch {
    return [];
  }
}

export async function loadSavedInstructionalArtifact(projectId: number, dataDir?: string): Promise<InstructionalSlotArtifact | null> {
  try {
    const raw = await fs.readFile(fillsPath(projectId, dataDir), 'utf8');
    const parsed = JSON.parse(raw) as InstructionalSlotArtifact;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function saveInstructionalArtifact(projectId: number, artifact: InstructionalSlotArtifact, dataDir?: string): Promise<void> {
  const file = fillsPath(projectId, dataDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
}

export function mergeInstructionalArtifacts(
  previous: InstructionalSlotArtifact | null | undefined,
  next: InstructionalSlotFillResult,
  options: { replaceAnchorIds?: Iterable<string> } = {},
): InstructionalSlotArtifact {
  const replaceIds = options.replaceAnchorIds
    ? new Set(Array.from(options.replaceAnchorIds).map((id) => String(id)))
    : null;
  const previousFills = replaceIds
    ? (previous?.fills || []).filter((item) => !replaceIds.has(item.anchorId))
    : [];
  const previousGrounded = replaceIds
    ? (previous?.grounded || []).filter((item) => !replaceIds.has(item.anchorId))
    : [];
  const nextFills = replaceIds
    ? next.fills.filter((item) => replaceIds.has(item.anchorId))
    : next.fills;
  const nextGrounded = replaceIds
    ? next.grounded.filter((item) => replaceIds.has(item.anchorId))
    : next.grounded;

  const fillMap = new Map<string, OfficialInstructionalFill>();
  for (const item of [...previousFills, ...nextFills]) {
    if (item?.anchorId && String(item.value || '').trim()) fillMap.set(item.anchorId, item);
  }
  const groundedMap = new Map<string, GroundedSlotFill>();
  for (const item of [...previousGrounded, ...nextGrounded]) {
    if (item?.anchorId) groundedMap.set(item.anchorId, item);
  }

  return {
    updatedAt: new Date().toISOString(),
    fills: [...fillMap.values()],
    grounded: [...groundedMap.values()],
    skippedBlankCount: next.skippedBlankCount,
    agentInvoked: next.agentInvoked,
    instructionalCount: next.collected.instructionalCount,
    judgementTableCellCount: next.collected.judgementTableCellCount,
    scopeEndReason: next.collected.scope?.endReason,
    scopeEndHeading: next.collected.scope?.endHeadingText,
  };
}

export function buildInstructionalSlotContext(options: {
  tenderMarkdown?: string;
  tenderOriginalMarkdown?: string;
  outline?: unknown;
  sections?: Record<string, { content?: string }>;
  knowledgeMarkdown?: string;
}): InstructionalSlotContext {
  const outlineItems: Array<{ id?: string; title: string; content: string; knowledgeIds?: string[] }> = [];
  flattenOutline(options.outline, outlineItems);
  const sections = options.sections || {};
  const sectionMarkdown = clip(outlineItems.map((item) => {
    const body = String((item.id && sections[item.id]?.content) || item.content || '').trim();
    return body ? `## ${item.title || item.id || '未命名小节'}\n${body}` : '';
  }).filter(Boolean).join('\n\n'));
  return {
    tenderMarkdown: clip(options.tenderMarkdown || ''),
    tenderOriginalMarkdown: clip(options.tenderOriginalMarkdown || ''),
    outlineJson: clip(JSON.stringify(options.outline || [], null, 2), 80_000),
    sectionMarkdown,
    knowledgeMarkdown: clip(options.knowledgeMarkdown || ''),
  };
}

export function formatInstructionalSlotFillSummary(result: InstructionalSlotFillResult): string {
  if (!result.agentInvoked) {
    return '没有需要模型判断的填写要求槽位，纯空白仍由编译器按既有规则填写。';
  }
  const pending = result.grounded.filter((item) => item.status === 'insufficient_evidence').length;
  return `已完成填写要求判断：写入 ${result.fills.length} 处，其中 ${pending} 处因缺少依据标为待补充。预览或导出时仍套招标原稿「投标文件格式」。`;
}

export async function persistInstructionalSlotFillResult(options: {
  projectId: number;
  result: InstructionalSlotFillResult;
  merge?: boolean;
  replaceAnchorIds?: Iterable<string>;
  dataDir?: string;
}): Promise<InstructionalSlotArtifact> {
  const previous = options.merge || options.replaceAnchorIds
    ? await loadSavedInstructionalArtifact(options.projectId, options.dataDir)
    : null;
  const artifact = mergeInstructionalArtifacts(previous, options.result, {
    replaceAnchorIds: options.replaceAnchorIds,
  });
  await saveInstructionalArtifact(options.projectId, artifact, options.dataDir);
  return artifact;
}

export async function resolveTenderFormatSource(
  technicalPlanStore: { readTenderSourceDocx?: (projectId: number, sourceId: string) => Promise<Buffer | null | undefined> },
  technicalPlan: Record<string, unknown>,
  projectId: number,
  formatScopeCandidates: FormatScopeCandidate[],
): Promise<{ sourceFile: Buffer; formatHeadings: FormatScopeCandidate[] } | undefined> {
  const sourceFiles = Array.isArray(technicalPlan.tenderFiles)
    ? technicalPlan.tenderFiles as Array<Record<string, unknown>>
    : [];
  const legacy = technicalPlan.tenderFile && typeof technicalPlan.tenderFile === 'object'
    ? technicalPlan.tenderFile as Record<string, unknown>
    : undefined;
  const candidates = [
    ...sourceFiles,
    ...(legacy && (legacy.sourceFileHash || legacy.id) ? [legacy] : []),
  ]
    .map((file) => ({
      sourceId: String(file.id || file.sourceId || ''),
      fileName: String(file.fileName || '招标文件.docx'),
    }))
    .filter((file) => file.sourceId && file.fileName.toLowerCase().endsWith('.docx'));
  if (!technicalPlanStore.readTenderSourceDocx || !candidates.length) return undefined;
  let best: { sourceFile: Buffer; score: number } | undefined;
  for (const candidate of candidates) {
    const bytes = await technicalPlanStore.readTenderSourceDocx(projectId, candidate.sourceId);
    if (!bytes) continue;
    const inspection = inspectDocxTemplate(bytes);
    const matches = formatScopeCandidates.length
      ? inspection.anchors.filter((anchor) => anchor.kind === 'paragraph'
        && formatScopeCandidates.some((format) => formatHeadingTitlesEquivalent(format.heading, anchor.text)))
      : inspection.anchors.filter((anchor) => anchor.kind === 'paragraph' && normalizeTemplateTitle(anchor.text) === normalizeTemplateTitle('投标文件格式'));
    const score = matches.length;
    if (score > (best?.score || 0)) best = { sourceFile: bytes, score };
  }
  if (!best?.score) return undefined;
  return { sourceFile: best.sourceFile, formatHeadings: formatScopeCandidates };
}

async function loadKnowledgeMarkdown(
  prisma: PrismaClient,
  knowledgeIds: string[],
): Promise<string> {
  if (!knowledgeIds.length) return '';
  const store = createKnowledgeBaseStore(prisma);
  const chunks: string[] = [];
  for (const id of [...new Set(knowledgeIds)].slice(0, 12)) {
    try {
      const markdown = await store.readMarkdown(id);
      if (String(markdown || '').trim()) chunks.push(`# 知识库文档 ${id}\n${markdown}`);
    } catch {
      // A missing knowledge document must not abort slot filling.
    }
  }
  return clip(chunks.join('\n\n'), MAX_CONTEXT_CHARS);
}

export async function fillInstructionalSlotsForGeneratedContent(options: {
  projectId: number;
  sourceFile?: Buffer | null;
  formatHeadings?: FormatScopeCandidate[];
  context?: InstructionalSlotContext;
  tenderMarkdown?: string;
  tenderOriginalMarkdown?: string;
  outline?: unknown;
  sections?: Record<string, { content?: string }>;
  knowledgeMarkdown?: string;
  agentService?: AgentService;
  runAgent?: InstructionalSlotFillOptions['runAgent'];
  isModelConfigured?: InstructionalSlotFillOptions['isModelConfigured'];
  onProgress?: (message: string) => void;
  onlyAnchorIds?: Iterable<string>;
  merge?: boolean;
  dataDir?: string;
}): Promise<InstructionalSlotFillOutcome> {
  if (!options.sourceFile?.length) {
    return {
      skipped: true,
      reason: 'FORMAT_SOURCE_MISSING',
      message: '未找到可用的招标原稿 Word，或其中没有可识别的「投标文件格式」章节，已跳过填写要求判断。纯空白栏位仍由编译器按既有规则填写。',
    };
  }

  const context = options.context || buildInstructionalSlotContext({
    tenderMarkdown: options.tenderMarkdown,
    tenderOriginalMarkdown: options.tenderOriginalMarkdown,
    outline: options.outline,
    sections: options.sections,
    knowledgeMarkdown: options.knowledgeMarkdown,
  });
  const result = await fillInstructionalSlots({
    source: options.sourceFile,
    formatHeadings: options.formatHeadings,
    context,
    projectId: options.projectId,
    agentService: options.agentService,
    runAgent: options.runAgent,
    isModelConfigured: options.isModelConfigured,
    onProgress: options.onProgress,
    onlyAnchorIds: options.onlyAnchorIds,
  });
  const replaceAnchorIds = options.onlyAnchorIds ? Array.from(options.onlyAnchorIds).map((id) => String(id)) : undefined;
  const artifact = await persistInstructionalSlotFillResult({
    projectId: options.projectId,
    result,
    merge: options.merge || Boolean(replaceAnchorIds),
    replaceAnchorIds,
    dataDir: options.dataDir,
  });
  const skipped = !result.agentInvoked;
  return {
    skipped,
    reason: skipped ? 'NO_ELIGIBLE_SLOTS' : undefined,
    message: formatInstructionalSlotFillSummary(result),
    result,
    artifact,
  };
}

export async function runProjectInstructionalSlotFill(options: {
  projectId: number;
  prisma: PrismaClient;
  technicalPlanStore: {
    loadTechnicalPlan: (projectId: number) => Promise<Record<string, unknown>>;
    readTenderMarkdown: (projectId: number) => Promise<string>;
    readOriginalTenderMarkdown?: (projectId: number) => Promise<string>;
    readTenderSourceDocx?: (projectId: number, sourceId: string) => Promise<Buffer | null | undefined>;
  };
  agentService?: AgentService;
  onProgress?: (message: string) => void;
  dataDir?: string;
}): Promise<InstructionalSlotFillResult> {
  const plan = await options.technicalPlanStore.loadTechnicalPlan(options.projectId) as Record<string, unknown>;
  const tenderMarkdown = clip(await options.technicalPlanStore.readTenderMarkdown(options.projectId).catch(() => ''));
  const tenderOriginalMarkdown = clip(await options.technicalPlanStore.readOriginalTenderMarkdown?.(options.projectId).catch(() => '') || '');
  const bidAnalysisTasks = plan.bidAnalysisTasks && typeof plan.bidAnalysisTasks === 'object'
    ? plan.bidAnalysisTasks as Record<string, { content?: string }>
    : {};
  const evidenceText = [
    tenderMarkdown,
    tenderOriginalMarkdown,
    bidAnalysisTasks.responseFileRequirements?.content,
    bidAnalysisTasks.fixedBidDocumentFormat?.content,
  ].filter(Boolean).join('\n\n');
  const formatHeadings = detectFormatScopeCandidates(evidenceText);

  const resolved = await resolveTenderFormatSource(options.technicalPlanStore, plan, options.projectId, formatHeadings);
  if (!resolved) {
    throw new InstructionalSlotAgentError('FORMAT_SOURCE_MISSING', '未找到可用的招标原稿 Word，或其中没有可识别的「投标文件格式」章节，无法判断填写要求槽位。');
  }

  const outlineData = plan.outlineData && typeof plan.outlineData === 'object'
    ? plan.outlineData as { outline?: unknown }
    : undefined;
  const outlineItems: Array<{ id?: string; title: string; content: string; knowledgeIds?: string[] }> = [];
  flattenOutline(outlineData?.outline, outlineItems);
  const knowledgeIds = outlineItems.flatMap((item) => item.knowledgeIds || []);
  const knowledgeMarkdown = await loadKnowledgeMarkdown(options.prisma, knowledgeIds);
  const outcome = await fillInstructionalSlotsForGeneratedContent({
    projectId: options.projectId,
    sourceFile: resolved.sourceFile,
    formatHeadings: resolved.formatHeadings,
    tenderMarkdown,
    tenderOriginalMarkdown,
    outline: outlineData?.outline,
    sections: (plan.contentGenerationSections || {}) as Record<string, { content?: string }>,
    knowledgeMarkdown,
    agentService: options.agentService,
    onProgress: options.onProgress,
    dataDir: options.dataDir,
  });
  if (!outcome.result) {
    throw new InstructionalSlotAgentError('FORMAT_SOURCE_MISSING', outcome.message);
  }
  return outcome.result;
}
