import { inferSectionType, isExpandableSection, isFillOnlySection, isOfficialCrossReferenceOnly, isOfficialFixedTableBodyComplete, isProseWriteSection, isTemplateFillNode, isWholeForm, markHiddenDuplicatesAsMirrors } from '../../../../shared/outlineContract.mjs';
import { displaySectionTitle } from '../../../../shared/contentProgressView.mjs';
import { fillSourceForm, sourceFormSlots, sourceFormMessages, normalizeFormFills, validateFormFills } from '../../technical-plan/sourceForm';
import {
  OFFICIAL_SECTION_FILLS_FILE,
  SECTION_EXPLANATION_FILE,
  applyOfficialSkeletonFills,
  buildOfficialSectionFillFiles,
  buildOfficialSectionFillPrompt,
  buildOfficialSectionSkeleton,
  buildSectionExplanationPrompt,
  composeOfficialSectionContent,
  leftoverAgentEligibleAnchorIds,
  hasFillableOfficialSkeleton,
  matchOfficialFormSlotsToSection,
  needsSeparateExplanation,
  officialSectionFillMessages,
  normalizeOfficialFills,
  renderOfficialFormatExcerpt,
  renderOfficialSkeletonMarkdown,
  validateOfficialFills,
} from '../utils/officialSectionFill';
// L4 runner: content-generation（技术方案正文生成）编排入口。
// 移植自 client/electron/services/contentGenerationTask.cjs:2946-6515（runContentGenerationTask）。
//
// 降级说明（web 版与桌面端的差异）：
//  - 插图阶段（插图规划/插图生成）已整体裁剪。
//  - Agent 路径（runAgentTaskWithRecoveredOutput / runContentAgentTask）已移植：直调注入的
//    agentService.runTask。sidecar 不可用时（agentService 为 no-op 或 boot 失败）走既有 self-guard：
//    runAgentOriginalCoverageRepairIfEnabled 的 guard 优雅 return；consistencyRepairMode==='agent'
//    时抛清晰错误（默认 'normal'）；原方案还原/扩写 Agent 经 runContentAgentTask 守卫抛错。
//  - happy LLM 路径（填空→撰写→有限扩写→检查/覆盖与一致性审计→finalize）完整可用；检查后不再扩写，也不去表格。
//
// 适配点（桌面→web）：
//  - workspaceStore.loadTechnicalPlan/updateTechnicalPlan/readOriginalPlanMarkdown 均 async。
//    用 Rule 0 缓存 technicalPlan + Rule 1-8 重写所有 sync 读写。
//  - updateTask 第 2 参被引擎忽略（仅 truthiness 触发 persist），故 technicalPlan as unknown as boolean。
//  - pauseIfRequested 变 async，所有调用点 await。
//  - agentService 由 web engine 注入（M1-P7 sidecar）；不可用时各 agent 守卫据此降级，不崩主流程。

import type { TaskRunner } from '../types';
import { expansionConcurrency, validateIncrementalExpansion, insertExpansion, assertExpansionBounds } from '../utils/incrementalExpansion';
import { getLiveAgentAiConfig } from '../../config/store';
import { detectFormatScopeCandidates } from '../../bid-document/docxCompiler';
import { collectOfficialSlots } from '../../bid-document/instructionalSlots';
import { runInstructionalSlotsWithPiAgent } from '../../bid-document/instructionalSlotAgent';
import { buildInstructionalSlotContext, fillInstructionalSlotsForGeneratedContent, loadSavedInstructionalArtifact, persistInstructionalSlotFillResult, resolveTenderFormatSource } from '../../bid-document/instructionalSlotProjectService';
import { createLegacyInstructionalSlotRunner } from '../../bid-document/legacyInstructionalSlotRunner';
import { composeKnowledgeMaterials } from '../utils/contentKnowledgeReference';
import { extractFormatSectionMarkdown, listProjectTenderDocumentIds, loadProjectTenderKnowledgeMaterials, subtractTenderKnowledgeReferences } from '../../knowledge-base/tenderProjectKnowledge';
import { promptMarkdownFromTenderBlockIndex } from '../../technical-plan/tenderBlockIndex';
import { readTenderBlockIndexFile, resolveWorkspaceTenderMarkdownPath } from '../../technical-plan/tenderBlockIndexPersistence';
import {
  CONTENT_GENERATION_AGENT_OUTPUT_FILE,
  CONTENT_GENERATION_AGENT_UNAVAILABLE_MESSAGE,
  CONTENT_GENERATION_MODEL_UNCONFIGURED_MESSAGE,
  buildContentGenerationAgentFiles,
  buildContentGenerationAgentPrompt,
  formatContentAgentProgressMessage,
  createSerializedTaskQueue,
  formatIncompleteSectionsError,
  groundGeneratedSectionContent,
  isContentAgentBusyMessage,
  isPiContentGenerationEnabled,
  resolveContentAgentModelConfigured,
} from '../utils/contentGenerationPiAgent';
import {
  deriveSectionFillRequirements,
  renderSectionEvidenceMarkdown,
  renderSectionRequirementMarkdown,
  retrieveSectionEvidenceAsync,
} from '../utils/contentGenerationRetrieval';
import { requirementsForSection, type TenderRequirementItem, type TenderStructuredExtract } from '../utils/tenderStructuredExtract';
import { areFillOnlySectionsComplete, canEnterBodyExpansion, canProceedToNextOutlineChapter, classifyBodyTargets, COMPILER_DEFERRED_OFFICIAL_REASON, groupBodyTargetsByOutlineChapter, hasReusableOfficialSectionBody, isGeneratedSectionComplete, containsInternalOfficialLocationLabel, isOfficialSectionDeferredToCompiler, isUnfilledOfficialPlaceholder, isVisibleOfficialFillStillIncomplete, listIncompleteBodySections, listIncompleteFillSections, nextContentPhaseAfterFillWithoutWriteWork, resolveContentGenerationFinalStatus, shouldRunPostGenerationCheck, stagesToRun, shouldRunTableCleanup } from '../utils/bodyGenerationPhases';
import { filterSelectedKnowledgeItems } from '../utils/outlineGenerationHelpers';
import {
  isAiQueueScopePausedError,
  isContentGenerationPausedError,
  isPauseLikeError,
  createContentGenerationPausedError,
  shouldUseAgentForMessages,
  normalizeContentGenerationRuntime,
  now,
  withSection,
  progressFor,
  expansionWordProgress,
  taskStatusFor,
  createInitialSections,
  collectLeafContexts,
  isContentGenerationTarget,
  countContentWords,
  singleLine,
  textHash,
  textMetrics,
  formatGlobalFactsForPrompt,
  formatGlobalFactTitlesForPrompt,
  formatBidAnalysisFactsForPrompt,
  formatBidAnalysisFillEvidence,
  splitOriginalPlanSegments,
  normalizeTableRequirement,
  normalizeConsistencyRepairMode,
  normalizeOriginalPlanCoverageRepairMode,
  normalizeOutlineWordControlSnapshot,
  resolveContentGenerationWordControl,
  computeGenerationWordTarget,
  normalizeContentConcurrency,
  isDeveloperModeEnabled,
  maxTablesForRequirement,
  pruneContentGenerationPlans,
  clearOutlineContent,
  countRetainedTablePlans,
  createContentDeveloperLogger,
  createStoredContentPlan,
  normalizeStoredContentPlan,
  normalizeContentPlan,
  isStoredContentPlanReusableForTableRequirement,
  clearContentPlanTable,
  normalizeOriginalMaterial,
  normalizeContentExpansionPatch,
  validateContentExpansionPatch,
  buildContentExpansionMessages,
  buildContentExpansionRepairMessages,
  applyContentExpansionPatch,
  buildChapterContentPlanMessages,
  validateContentPlan,
  buildChapterContentMessages,
  buildRestoredChapterContentMessages,
  stripRepeatedChapterTitle,
  normalizeGeneratedMarkdown,
  resolveSelectedFactsText,
  updateOutlineItemContent,
  normalizeLeafContentForSave,
  getMessagesContentLength,
  getTextContextLengthLimit,
  parseAgentJsonContent,
  buildOriginalMaterialRestoreMessages,
  normalizeOriginalRestoreAssignments,
  validateOriginalRestoreAssignments,
  buildOriginalRestoreRepairMessages,
  buildAgentOriginalMaterialRestorePrompt,
  buildAgentOriginalMaterialRestoreFiles,
  buildAgentRestoredChapterContentPrompt,
  buildAgentRestoredChapterContentFiles,
  buildOriginalCoverageAuditMessages,
  normalizeOriginalCoverageAuditResponse,
  validateOriginalCoverageAuditResponse,
  buildOriginalCoverageAuditJsonRepairMessages,
  buildOriginalCoverageRepairMessages,
  buildConsistencyAuditMessages,
  normalizeConsistencyAuditResponse,
  validateConsistencyAuditResponse,
  buildConsistencyAuditRepairMessages,
  buildConsistencyRepairMessages,
  normalizeConsistencyRepairResponse,
  validateConsistencyRepairResponse,
  buildConsistencyRepairJsonRepairMessages,
  applyConsistencyRepairPatches,
  extractContentTableBlocks,
  createTableCleanupBatches,
  buildTableCleanupMessages,
  normalizeTableCleanupResponse,
  validateTableCleanupResponse,
  containsContentTable,
  loadContentKnowledgeItems,
  loadContentKnowledgeContentMap,
  formatChapterPath,
  formatOriginalCoverageSources,
  escapeSectionAttribute,
  parseAgentSectionMarkdown,
  normalizeNewlines,
  compactError,
  pickDistributedTableTargets,
  orderExpansionCandidates,
  type ContentAiService,
  type LeafContext,
  type ContentSectionMap,
  type ContentPlan,
  type ChatMessage,
  type OutlineWordControlSnapshot,
} from '../utils/contentGenerationHelpers';
import { applySubjectReplacement, normalizeSubjectReplacements } from '../utils/subjectReplacement';
import { sanitizeUngroundedExampleIdentities } from '../utils/ungroundedExampleSanitize';
import { buildRetrievedFillContext } from '../utils/contentFillRetrieval';
import {
  createSectionRetrievalCache,
  resolveContentFillCurrentTitle,
  selectRetrievalPrefetchTargets,
  shouldMarkContentSectionRunning,
} from '../utils/contentGenerationPrefetch';
import { buildSectionKnowledgeReferenceAsync, collectTenderRequirementParts, resolveReferenceDocumentIds, resolveReferenceItemIds, restrictKnowledgeContentMap } from '../utils/contentKnowledgeReference';
import { attachRetrievedKnowledgeImagesToSection } from '../utils/knowledgeImageAttach';
import { retrieveSharedSectionKnowledge } from '../utils/sectionKnowledgeRetrieval';
import { describeKnowledgeImagesForPrompt } from '../../export/kbImages';
import { getSharedKnowledgeBaseDir } from '../../document/paths';
import { applyMirrorToneRewrite, normalizeMirrorTextForCarry } from '../utils/mirrorProcurement';

// ---- 本地常量（helpers 中为 module-private，entry 自带同值副本） ----

const EARLY_CONTENT_PROBE_COUNT = 3;
const MIN_SECTION_EXPANSION_INCREMENT = 800;
const MAX_SECTION_EXPANSION_INCREMENT = 2000;
const MAX_WORD_ADJUSTMENT_ROUNDS = 3;
const DEFAULT_SECTION_WORD_GUIDANCE = 3000;
const CONSISTENCY_AUDIT_GROUP_WORD_LIMIT = 300000;
const CONSISTENCY_REPAIR_MAX_ATTEMPTS = 2;
const ORIGINAL_COVERAGE_REPAIR_MAX_ATTEMPTS = 2;
// 本地模型首 token 和工具调用通常明显慢于云端；5 分钟会把正常的 Base 审计误判为失败。
const AGENT_AUDIT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const AGENT_CONTEXT_THRESHOLD_RATIO = 0.7;
const TABLE_REQUIREMENT_LABELS: Record<string, string> = {
  none: '不要',
  light: '少量',
  moderate: '适中',
  heavy: '大量',
};

// ---- 本地 applyRangeEdits（桌面 textEdit.cjs:439-465，web 未移植该工具） ----

function applyRangeEdits(
  content: string,
  edits: Array<{ start: number; end: number; newText: string }>,
): { content: string; edits: unknown[]; errors: string[] } {
  const source = String(content || '');
  const planned: Array<{ index: number; start: number; end: number; newText: string }> = [];
  const errors: string[] = [];
  for (const [index, edit] of edits.entries()) {
    const start = Number(edit?.start);
    const end = Number(edit?.end);
    const newText = String(edit?.newText ?? '');
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      errors.push(`rangeEdit[${index}] start/end 必须是整数`);
      continue;
    }
    if (start < 0 || end < start || end > source.length) {
      errors.push(`rangeEdit[${index}] range 越界或无效：${start}-${end}`);
      continue;
    }
    if (source.slice(start, end) === newText) {
      errors.push(`rangeEdit[${index}] 替换内容没有变化`);
      continue;
    }
    planned.push({ index, start, end, newText });
  }
  const ordered = [...planned].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i].start < ordered[i - 1].end) {
      errors.push(`edit ranges overlap: ${ordered[i - 1].start}-${ordered[i - 1].end} and ${ordered[i].start}-${ordered[i].end}`);
      break;
    }
  }
  if (errors.length) {
    return { content: source, edits: [], errors };
  }
  if (!planned.length) {
    return { content: source, edits: [], errors: [] };
  }
  let nextContent = source;
  const applied: unknown[] = [];
  const sorted = [...planned].sort((a, b) => b.start - a.start || b.end - a.end);
  for (const item of sorted) {
    nextContent = `${nextContent.slice(0, item.start)}${item.newText}${nextContent.slice(item.end)}`;
    applied.unshift({ status: 'applied', index: item.index, strategy: 'range', start: item.start, end: item.end });
  }
  return { content: nextContent, edits: applied, errors: [] };
}

// ---- 模块级 worker pool（cjs:2826-2880） ----

async function runWorkerPool(options: {
  limit: number;
  getNextItem: () => unknown;
  worker: (item: unknown) => Promise<unknown>;
  shouldStop?: () => boolean;
  onItemStart?: (item: unknown, activeCount: number) => void;
  onItemComplete?: (item: unknown, result: unknown, activeCount: number) => Promise<void> | void;
}): Promise<void> {
  const workerCount = Math.max(1, Math.floor(Number(options.limit) || 1));
  let activeCount = 0;
  let firstError: unknown = null;

  async function runWorker(): Promise<void> {
    while (true) {
      if (firstError || options.shouldStop?.()) {
        return;
      }
      const item = options.getNextItem();
      if (!item) {
        return;
      }
      activeCount += 1;
      options.onItemStart?.(item, activeCount);
      try {
        const result = await options.worker(item);
        activeCount -= 1;
        await options.onItemComplete?.(item, result, activeCount);
      } catch (error) {
        activeCount -= 1;
        if (!firstError) {
          firstError = error;
        }
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, runWorker));
  if (firstError) {
    throw firstError;
  }
}

async function runItemsWithWorkerPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<unknown>,
  shouldStop?: () => boolean,
): Promise<void> {
  const workerCount = Math.min(Math.max(1, Math.floor(Number(limit) || 1)), Math.max(1, items.length));
  let nextIndex = 0;
  await runWorkerPool({
    limit: workerCount,
    shouldStop,
    getNextItem() {
      if (nextIndex >= items.length) {
        return null;
      }
      const item = items[nextIndex];
      nextIndex += 1;
      return item;
    },
    worker: worker as (item: unknown) => Promise<unknown>,
  });
  if (shouldStop?.()) {
    throw createContentGenerationPausedError();
  }
}

// ---- workspaceStore 接口（Rule 12） ----

interface ContentWorkspaceStore {
  loadTechnicalPlan(): Promise<Record<string, unknown>>;
  updateTechnicalPlan(partial: Record<string, unknown>): Promise<Record<string, unknown>>;
  persistContentGenerationSnapshot?(snapshot: { sections: Record<string, any>; plans: Record<string, any>; runtime: unknown }): Promise<void>;
  readOriginalPlanMarkdown(): Promise<string>;
  readTenderMarkdown?(): Promise<string>;
  readOriginalTenderMarkdown?(): Promise<string>;
  readTenderSourceDocx?(projectIdOrSourceId: number | string, sourceId?: string): Promise<Buffer | null | undefined>;
  clearMermaidCache?(): void;
}

// ---- 入口 runner ----

export const runContentGenerationTask: TaskRunner = async (ctx) => {
  // aiService 使用 any：ContentAiService 不含 chat() 等桌面方法，且 collectJsonResponse
  // 返回 unknown 需大量 cast；degraded port 用 any 减少噪音。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const aiService = ctx.aiService as any;
  const agentService = ctx.agentService as any;
  const knowledgeBaseService = ctx.knowledgeBaseService as any;
  const workspaceStore = ctx.workspaceStore as unknown as ContentWorkspaceStore;
  const { updateTask, payload, taskControl, previousState } = ctx;

  const resume = Boolean(payload.resume);
  // Rule 0: entry cache
  let technicalPlan: Record<string, any> = resume ? ((previousState as Record<string, any>) || {}) : ((await workspaceStore.loadTechnicalPlan()) || {});

  // storedPlan: 初始加载快照（setup 阶段只读，等价于 cjs storedPlan）
  const storedPlan = technicalPlan;
  let outlineData: Record<string, any> = storedPlan.outlineData || {};

  if (!outlineData.outline?.length) {
    throw new Error('请先生成目录，再生成正文');
  }

  const bidAnalysisFactsText = formatBidAnalysisFactsForPrompt(storedPlan as Record<string, unknown>);
  const storedGlobalFacts = Array.isArray(storedPlan.globalFacts) ? storedPlan.globalFacts : [];
  let globalFacts = storedGlobalFacts.length > 0
    ? storedGlobalFacts
    : [
      { id: 'derived-project-overview', title: '项目概述', content: String(storedPlan.projectOverview || '') },
      { id: 'derived-bid-analysis', title: '招标文件关键事实', content: bidAnalysisFactsText },
    ].filter((group) => String(group.content || '').trim());
  // 代称替换表 + 我方公司全称：落库前对正文 content 做确定性替换（Block B），并给正文生成/审计注入投标响应语气（Block C）。旧项目列为空 → no-op，行为同现状。
  const subjectReplacementRow = await ctx.prisma.project.findUnique({
    where: { id: ctx.projectId },
    select: { subjectReplacements: true, bidderName: true },
  });
  const subjectReplacements = normalizeSubjectReplacements(subjectReplacementRow?.subjectReplacements);
  const projectBidderName = String(subjectReplacementRow?.bidderName || '').trim();
  if (projectBidderName && !globalFacts.some((group: any) => String(group?.id || '') === 'confirmed-bidder-identity' || String(group?.title || '').trim() === '投标人法定全称')) {
    globalFacts = [
      { id: 'confirmed-bidder-identity', title: '投标人法定全称', content: projectBidderName },
      ...globalFacts,
    ];
  }
  const globalFactsText = formatGlobalFactsForPrompt(globalFacts);
  const globalFactTitlesText = formatGlobalFactTitlesForPrompt(globalFacts);
  const allowedFactTitles = new Set(globalFacts.map((group: any) => singleLine(group?.title)).filter(Boolean)) as Set<string>;
  const isExpansionWorkflow = storedPlan.workflowKind === 'existing-plan-expansion';
  let originalPlanMarkdown = '';
  let originalPlanSegments: any[] = [];
  if (isExpansionWorkflow) {
    if (!storedPlan.originalPlanFile) {
      throw new Error('请先上传原方案，再生成正文');
    }
    if (!workspaceStore.readOriginalPlanMarkdown) {
      throw new Error('原方案读取服务尚未初始化');
    }
    originalPlanMarkdown = await workspaceStore.readOriginalPlanMarkdown();
    if (!String(originalPlanMarkdown || '').trim()) {
      throw new Error('请先上传原方案，再生成正文');
    }
    originalPlanSegments = splitOriginalPlanSegments(originalPlanMarkdown);
    if (!originalPlanSegments.length) {
      throw new Error('原方案正文为空，无法执行已有方案扩写');
    }
  }
  const originalPlanSegmentById = new Map(originalPlanSegments.map((segment: any) => [segment.id, segment]));

  const projectOverview = outlineData.project_overview || storedPlan.projectOverview || '';
  const techRequirements = storedPlan.techRequirements || '';
  let tenderMarkdown = '';
  let tenderOriginalMarkdown = '';
  if (typeof workspaceStore.readTenderMarkdown === 'function') {
    try { tenderMarkdown = await workspaceStore.readTenderMarkdown(); } catch { tenderMarkdown = ''; }
  }
  if (typeof workspaceStore.readOriginalTenderMarkdown === 'function') {
    try { tenderOriginalMarkdown = await workspaceStore.readOriginalTenderMarkdown(); } catch { tenderOriginalMarkdown = ''; }
  }
  let officialSlots: any[] = [];
  let officialFormatSource: Buffer | undefined;
  let officialFormatHeadings: any[] = [];
  const officialSlotLogs: string[] = [];
  const buildTenderContext = (item: any, parents: any[] = []): string => {
    const knowledgeContents = [
      ...((knowledgeItems || []).map((entry: any) => ({
        id: entry?.id,
        title: entry?.title,
        resume: entry?.resume,
        content: knowledgeContentMap.get(String(entry?.id || ''))?.content || entry?.content || '',
      }))),
      ...[...knowledgeContentMap.entries()]
        .filter(([id]) => !(knowledgeItems || []).some((entry: any) => String(entry?.id || '') === id))
        .map(([id, value]) => ({ id, title: id, content: value?.content || '' })),
    ];
    const generatedMaterials = (leaves || []).map(({ item: leaf }: any) => ({
      id: leaf?.id,
      title: leaf?.title,
      content: sections?.[leaf?.id]?.content || '',
    }));
    const tenderParts = collectTenderRequirementParts({
      chapter: item,
      parents,
      tenderMarkdown,
      tenderFormatMarkdown,
      tenderKnowledgeMaterials: tenderKnowledge.materials,
    });
    return buildRetrievedFillContext({
      item,
      parents,
      tenderMarkdown: tenderParts.tenderMarkdown,
      knowledgeItems,
      knowledgeContents,
      generatedMaterials,
    });
  };
  if (resume && !['paused', 'error'].includes(String(storedPlan.contentGenerationTask?.status || ''))) {
    throw new Error('没有可继续的正文生成任务');
  }
  let contentRuntime = normalizeContentGenerationRuntime(resume ? storedPlan.contentGenerationRuntime : {});
  const retryContentCorrection = !resume && Boolean(payload.retryContentCorrection ?? payload.retry_content_correction);
  const regenerate = !resume && !retryContentCorrection && Boolean(payload.regenerate);
  const targetItemId: string = resume ? contentRuntime.target_item_id : String(payload.targetItemId || '').trim();
  if (retryContentCorrection && targetItemId) {
    throw new Error('单小节重新生成不支持重试内容矫正');
  }
  const generationOptions = (payload.generationOptions || payload.generation_options || storedPlan.contentGenerationOptions || {}) as Record<string, unknown>;
  const usePiAgent = isPiContentGenerationEnabled(generationOptions);
  if (usePiAgent) {
    let liveConfig: { api_key?: string; model_name?: string; base_url?: string } | null = null;
    try { liveConfig = getLiveAgentAiConfig(); } catch { liveConfig = null; }
    const configured = resolveContentAgentModelConfigured({
      isModelConfigured: (ctx as any).isModelConfigured,
      aiConfig: aiService?.getConfig?.() || {},
      liveConfig,
    });
    if (!configured) {
      throw new Error(CONTENT_GENERATION_MODEL_UNCONFIGURED_MESSAGE);
    }
    if (!agentService?.runTask) {
      throw new Error(CONTENT_GENERATION_AGENT_UNAVAILABLE_MESSAGE);
    }
  }
  try {
      const evidenceText = [tenderMarkdown, tenderOriginalMarkdown].filter((value) => String(value || '').trim()).join('\n\n');
      const formatHeadings = detectFormatScopeCandidates(evidenceText);
      const resolved = await resolveTenderFormatSource({
        readTenderSourceDocx: async (projectId: number, sourceId: string) => {
          const reader = workspaceStore.readTenderSourceDocx;
          if (!reader) return null;
          try {
            return await (reader as any)(projectId, sourceId);
          } catch {
            try { return await (reader as any)(sourceId); } catch { return null; }
          }
        },
      }, technicalPlan, ctx.projectId, formatHeadings);
      if (resolved?.sourceFile) {
        officialFormatSource = resolved.sourceFile;
        officialFormatHeadings = resolved.formatHeadings || [];
        officialSlots = collectOfficialSlots(resolved.sourceFile, resolved.formatHeadings).slots;
        officialSlotLogs.push(
          officialSlots.length
            ? `已从招标原稿收集 ${officialSlots.length} 个官方表空位。`
            : '已解析招标原稿「投标文件格式」，但未收集到官方表空位。',
        );
      } else {
        officialSlotLogs.push('未找到可用的招标原稿 Word，或其中没有可识别的「投标文件格式」章节，官方表填空将没有表骨架。');
      }
    } catch (error: any) {
      officialSlots = [];
      officialFormatSource = undefined;
      officialFormatHeadings = [];
      officialSlotLogs.push(`收集官方表空位失败：${error?.message || error || '未知错误'}。官方表填空将没有表骨架。`);
    }

  const fullRegenerate = regenerate && !targetItemId;
  if (fullRegenerate) {
    // 重新生成正文只重做需要重做的小节，不能先清空全部已有正文。
    workspaceStore.clearMermaidCache?.();
  }
  const fillFixedFormatNodes = true;
  if (Array.isArray(outlineData.outline)) {
    outlineData = { ...outlineData, outline: markHiddenDuplicatesAsMirrors(outlineData.outline) };
  }
  const allOutlineLeaves = collectLeafContexts(outlineData.outline);
  let leaves = allOutlineLeaves.filter(({ item }: any) => isContentGenerationTarget(item, fillFixedFormatNodes));
  const generationLeafCount = leaves.filter(({ item }: any) => !isTemplateFillNode(item)).length;
  const expandableLeaves = leaves.filter(({ item }: any) => item?.isMirror !== true && isExpandableSection(item));
  const expandableLeafCount = expandableLeaves.length;
  if (!leaves.length) {
    throw new Error('当前目录没有需要 AI 编写的正文小节；固定表单、表格和附件位置需通过已确认资料填写。');
  }
  const regenerateRequirement = resume ? contentRuntime.regenerate_requirement : String(payload.requirement || '').trim();
  const aiConfig = aiService.getConfig ? aiService.getConfig() : {};
  const contentConcurrency = normalizeContentConcurrency(aiConfig.concurrency_limit);
  const expansionLimit = expansionConcurrency(process.env.CONTENT_EXPANSION_CONCURRENCY, contentConcurrency);
  const developerModeEnabled = isDeveloperModeEnabled(aiService);
  const tableRequirement = normalizeTableRequirement(generationOptions.tableRequirement ?? generationOptions.table_requirement);
  let maxTables = maxTablesForRequirement(tableRequirement, leaves.length);
  const storedPlanRecord = storedPlan as Record<string, unknown>;
  const wordControl: OutlineWordControlSnapshot = resolveContentGenerationWordControl({
    generationOptions,
    storedContentGenerationOptions: storedPlanRecord.contentGenerationOptions,
    outlineWordControlSnapshot: storedPlanRecord.outlineWordControlSnapshot,
    outlineWordControlOptions: storedPlanRecord.outlineWordControlOptions,
    outlineData: storedPlanRecord.outlineData as { word_control_snapshot?: unknown; word_control_options?: unknown } | null,
    disableWordControl: Boolean(targetItemId),
  });
  const hasLongFormTargets = expandableLeafCount > 0;
  const minimumWords = hasLongFormTargets ? wordControl.minimumWords : 0;
  const maximumWords = wordControl.maximumWords;
  if (maximumWords > 0 && minimumWords > maximumWords) {
    throw new Error('全文最少字数不能大于最多字数，请先调整字数目标。');
  }
  if (maximumWords > 0 && wordControl.strictSectionWords
    && expandableLeafCount * wordControl.sectionMinimumWords > maximumWords) {
    throw new Error('各小节强控最低字数之和已超过全文上限，请降低小节字数或提高全文上限。');
  }
  const referenceKnowledgeDocumentIds = resolveReferenceDocumentIds(payload as Record<string, unknown>, storedPlan as Record<string, unknown>);
  const enableConsistencyAudit = Boolean(generationOptions.enableConsistencyAudit ?? generationOptions.enable_consistency_audit ?? true);
  const requestedConsistencyRepairMode = normalizeConsistencyRepairMode(generationOptions.consistencyRepairMode ?? generationOptions.consistency_repair_mode);
  const consistencyRepairMode = targetItemId ? 'normal' : requestedConsistencyRepairMode;
  const enableOriginalPlanCoverageAudit = isExpansionWorkflow && Boolean(generationOptions.enableOriginalPlanCoverageAudit ?? generationOptions.enable_original_plan_coverage_audit ?? false);
  const requestedOriginalPlanCoverageRepairMode = isExpansionWorkflow
    ? normalizeOriginalPlanCoverageRepairMode(generationOptions.originalPlanCoverageRepairMode ?? generationOptions.original_plan_coverage_repair_mode)
    : 'agent';
  const originalPlanCoverageRepairMode = isExpansionWorkflow && !targetItemId ? requestedOriginalPlanCoverageRepairMode : 'normal';
  const contentStats: Record<string, any> = {
    phase: 'planning',
    planning_total: 0,
    planning_completed: 0,
    generation_total: 0,
    generation_completed: 0,
    run_total: 0,
    run_completed: 0,
    run_current: 0,
    run_current_title: '',
    outline_expansion_total: 0,
    outline_expansion_completed: 0,
    outline_expansion_step_total: 0,
    outline_expansion_step_completed: 0,
    outline_expansion_round: 0,
    outline_expansion_round_total: 0,
    outline_expansion_step_label: '',
    minimum_words: minimumWords,
    maximum_words: maximumWords,
    section_words: wordControl.sectionWords,
    strict_section_words: wordControl.strictSectionWords,
    current_words: 0,
    section_adjustment_total: 0,
    section_adjustment_completed: 0,
    section_adjustment_item_id: '',
    section_adjustment_round: 0,
    total_adjustment_round: 0,
    total_adjustment_mode: '',
    total_adjustment_target_words: 0,
    total_adjustment_total: 0,
    total_adjustment_completed: 0,
    total_adjustment_failed: 0,
    audit_group_total: 0,
    audit_group_completed: 0,
    audit_conflict_total: 0,
    audit_fix_total: 0,
    audit_fix_completed: 0,
    audit_fix_failed: 0,
    audit_repair_mode: enableConsistencyAudit ? consistencyRepairMode : '',
    audit_agent_step_total: 0,
    audit_agent_step_completed: 0,
    audit_agent_step_label: '',
    audit_agent_changed_sections: 0,
    audit_agent_failed_sections: 0,
    table_cleanup_total: 0,
    table_cleanup_completed: 0,
    table_cleanup_rewritten: 0,
    table_cleanup_skipped: 0,
    illustration_planning_step_total: 0,
    illustration_planning_step_completed: 0,
    illustration_planning_step_label: '',
    illustration_candidate_ai: 0,
    illustration_candidate_mermaid: 0,
    illustration_candidate_html: 0,
    illustration_selected_ai: 0,
    illustration_selected_mermaid: 0,
    illustration_selected_html: 0,
    illustration_generation_total: 0,
    illustration_generation_completed: 0,
    illustration_generation_ai_total: 0,
    illustration_generation_ai_completed: 0,
    illustration_generation_mermaid_total: 0,
    illustration_generation_mermaid_completed: 0,
    illustration_generation_html_total: 0,
    illustration_generation_html_completed: 0,
    illustration_generation_step_label: '',
  };
  contentRuntime = normalizeContentGenerationRuntime({
    ...contentRuntime,
    target_item_id: targetItemId,
    regenerate_requirement: regenerateRequirement,
  });
  const contentPlans = new Map<string, any>();
  let storedContentPlans = pruneContentGenerationPlans(storedPlan.contentGenerationPlans, leaves);
  let knowledgeItems: any[] = [];
  let allowedKnowledgeItemIds = new Set<string>();
  let knowledgeContentMap = new Map<string, { content: string }>();
  let sections = createInitialSections(leaves, storedPlan.contentGenerationSections);
  const touchedItemIds = new Set<string>(contentRuntime.touched_item_ids);
  let tasksToRun = leaves.filter(({ item }: any) => {
    const section = sections[item.id];
    const originalState = getOriginalMaterialRuntimeState(item);
    // 只有明确持久化为 success 且确有实质正文的 section 才能复用。
    // 「待补充」和未填的官方固定表即使曾被标为 success，也必须重新填写。
    // 目录节点自带的 content 可能是导入占位文本，不能让它跳过正文生成。
    return !isGeneratedSectionComplete(section, item) || originalState.needsOptimization || originalState.needsRestoreRepair;
  });
  if (targetItemId) {
    const targetSection = sections[targetItemId];
    tasksToRun = resume && targetSection?.status === 'success' && touchedItemIds.has(targetItemId)
      ? []
      : leaves.filter(({ item }: any) => item.id === targetItemId);
    if (!tasksToRun.length && (!resume || targetSection?.status !== 'success')) {
      throw new Error('未找到要重新生成的正文小节');
    }
  }

  if (retryContentCorrection) {
    const successfulIds = leaves
      .filter(({ item }: any) => {
        const section = sections[item.id] || {};
        return section.status === 'success';
      })
      .map(({ item }: any) => item.id);
    if (successfulIds.length !== leaves.length) {
      throw new Error('只有正文全部生成成功后，才能重试内容矫正');
    }
    assertAllSectionsGenerated('内容矫正');
    successfulIds.forEach((itemId: string) => touchedItemIds.add(itemId));
    tasksToRun = [];
  }

  const retryItemIds = new Set<string>(tasksToRun
    .filter(({ item }: any) => sections[item.id]?.status === 'error')
    .map(({ item }: any) => item.id));

  for (const { item } of tasksToRun) {
    const itemId = String(item.id || '');
    const existing = sections[itemId] || {};
    const content = existing.content || '';
    sections[itemId] = {
      id: itemId,
      title: item.title || '未命名章节',
      status: 'idle',
      content,
      error: undefined,
      updated_at: now(),
    };
  }

  let runLimits: { maxTablesForRun: number | null; retainedTableCount: number } = {
    maxTablesForRun: maxTables,
    retainedTableCount: 0,
  };

  function refreshRunLimits(targets = tasksToRun): { maxTablesForRun: number | null; retainedTableCount: number } {
    const taskItemIds = new Set(targets.map(({ item }: any) => item.id));
    maxTables = maxTablesForRequirement(tableRequirement, leaves.length);
    const retainedTableCount = maxTables === null ? 0 : countRetainedTablePlans(storedContentPlans, taskItemIds);
    runLimits = {
      maxTablesForRun: maxTables === null ? null : Math.max(0, maxTables - retainedTableCount),
      retainedTableCount,
    };
    return runLimits;
  }

  refreshRunLimits(tasksToRun);
  let logs = [retryContentCorrection
    ? `准备重试内容矫正，共 ${leaves.length} 个已生成小节。`
    : resume
      ? `继续已暂停的正文生成任务，共 ${leaves.length} 个小节。`
      : `准备生成正文，共 ${leaves.length} 个小节。`];
  logs = [...logs, '已按当前填写节点检索招标其他章节和企业资料，格式章节只作为填写说明。'];
  if (targetItemId) {
    logs = [`准备重新生成正文小节：${targetItemId}。`];
  }
  if (officialSlotLogs.length) {
    logs = [...logs, ...officialSlotLogs];
  }
  logs = [...logs, `文本模型并发上限：${contentConcurrency}。`];
  logs = [...logs, tableRequirement === 'heavy'
    ? '表格需求：大量，保持现有表格编排逻辑。'
    : tableRequirement === 'none'
      ? '表格需求：不要，本次正文编排不会安排表格。'
      : `表格需求：${TABLE_REQUIREMENT_LABELS[tableRequirement]}，全文最多 ${maxTables} 个表格，本轮最多新增 ${runLimits.maxTablesForRun} 个。`];
  if (wordControl.enabled) {
    logs = [...logs, `正文字数配置已生效：最少 ${minimumWords || '不限制'} 字，最多 ${maximumWords || '不限制'} 字，每小节 ${wordControl.sectionWords || '不控制'} 字${wordControl.strictSectionWords ? '（强控）' : ''}。`];
  }
  if (minimumWords > 0) {
    logs = [...logs, '最低字数来自 STEP03 目录配置；现有小节全部生成成功后，只通过扩写现有小节补足。'];
  }
  if (maximumWords > 0) {
    logs = [...logs, `最多字数来自 STEP03 目录配置，正文生成后如超过上限将尝试精简压缩。`];
  }
  if (wordControl.strictSectionWords) {
    logs = [...logs, `强控小节字数已启用：每小节目标 ${wordControl.sectionWords} 字，允许范围 ${wordControl.sectionMinimumWords}-${wordControl.sectionMaximumWords} 字。`];
  }
  logs = [...logs, enableConsistencyAudit
    ? `全文一致性审计已启用，正文扩写完成后将使用${consistencyRepairMode === 'agent' ? ' Agent 修复' : '普通修复'}检查并修复事实冲突。`
    : '全文一致性审计未启用。'];
  if (isExpansionWorkflow) {
    logs = [...logs, `已有方案扩写模式：已读取原方案并拆分为 ${originalPlanSegments.length} 个原文段。`];
    logs = [...logs, enableOriginalPlanCoverageAudit
      ? targetItemId
        ? '原方案覆盖审计已启用，本次将使用普通模式检查并修复当前小节的原文保留情况。'
        : `原方案覆盖审计已启用，本次将使用${originalPlanCoverageRepairMode === 'agent' ? ' Agent' : '普通模式'}检查并补回原文保留情况。`
      : '原方案覆盖审计未启用。'];
  }

  const developerLogger: any = createContentDeveloperLogger(aiService, {
    name: targetItemId ? `content-generation-${targetItemId}` : 'content-generation',
    meta: {
      mode: targetItemId ? 'single-section' : 'full',
      target_item_id: targetItemId || '',
      resume,
      regenerate,
      full_regenerate: fullRegenerate,
      retry_content_correction: retryContentCorrection,
      leaf_count: leaves.length,
      task_count: tasksToRun.length,
      text_concurrency_limit: contentConcurrency,
      table_requirement: tableRequirement,
      minimum_words: minimumWords,
      maximum_words: maximumWords,
      section_words: wordControl.sectionWords,
      strict_section_words: wordControl.strictSectionWords,
      word_control: wordControl,
      enable_consistency_audit: enableConsistencyAudit,
      requested_consistency_repair_mode: requestedConsistencyRepairMode,
      consistency_repair_mode: consistencyRepairMode,
      enable_original_plan_coverage_audit: enableOriginalPlanCoverageAudit,
      requested_original_plan_coverage_repair_mode: requestedOriginalPlanCoverageRepairMode,
      original_plan_coverage_repair_mode: originalPlanCoverageRepairMode,
      original_plan_segment_count: originalPlanSegments.length,
      generation_options: generationOptions,
    },
  });

  function writeDeveloperLog(event: string, payload: Record<string, unknown> = {}) {
    try {
      developerLogger.write(event, payload);
    } catch {
      // 调试日志不能影响正文生成主流程。
    }
  }

  function agentErrorDiagnostics(error: any): Record<string, unknown> {
    return {
      error: error?.message || String(error || '未知错误'),
      name: error?.name || '',
      cause: error?.cause?.message || error?.cause?.code || error?.openCodeCause || '',
      stack: error?.stack || '',
      agent_task_id: error?.agentTaskId || '',
      agent_title: error?.agentTitle || '',
      agent_workspace_dir: error?.agentWorkspaceDir || '',
      agent_runtime_root: error?.agentRuntimeRoot || '',
      agent_output_file: error?.agentOutputFile || '',
      agent_output_path: error?.agentOutputPath || '',
      agent_partial_output_chars: error?.agentPartialOutputChars || String(error?.agentPartialOutput || '').length,
      agent_validation_failed: Boolean(error?.agentValidationFailed),
      agent_retry_attempts: Array.isArray(error?.agentRetryAttempts) ? error.agentRetryAttempts : [],
      opencode_route: error?.openCodeRoute || '',
      opencode_method: error?.openCodeMethod || '',
      opencode_status: error?.openCodeStatus || 0,
      opencode_duration_ms: error?.openCodeDurationMs || 0,
      opencode_cause: error?.openCodeCause || '',
      opencode_request_log: Array.isArray(error?.openCodeRequestLog) ? error.openCodeRequestLog : [],
      opencode_stderr_tail: error?.openCodeStderrTail || '',
    };
  }

  function isAgentBusyResult(result: any): boolean {
    return result?.status === 'busy' || result?.skipped === true;
  }

  function createAgentActivityProgressHandler(updateProgress: any, step: number, fallbackLabel: string): (event: any) => void {
    let lastKey = '';
    return (event: any = {}) => {
      const message = formatContentAgentProgressMessage(String(event.message || '').trim(), fallbackLabel);
      if (!message || event.visible === false) return;
      const key = `${event.stage || ''}:${message}`;
      if (key === lastKey) return;
      lastKey = key;
      logs = [...logs, `Agent 实时进度：${message}`];
      updateProgress(step, message);
    };
  }

  // Agent 任务（移植自 contentGenerationTask.cjs:3264-3505）。
  // runAgentTaskWithRecoveredOutput：直调 agentService.runTask；busy 透传，失败时若 error 带
  // agentPartialOutput（runtimeService 在任务中途崩溃/超时时附带 output_file 已写内容）且与种子不同则兜底返回。
  // runContentAgentTask：包一层 pause 守卫（AbortController + 1s 监听暂停）+ busy/空输出校验，返回 { agentResult, outputContent }。
  async function runAgentTaskWithRecoveredOutput(payload: any, eventPrefix?: string): Promise<any> {
    function normalizeAgentFilePath(value: any): string {
      return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(\.\/)+/, '').toLowerCase();
    }
    function findSeededOutputContent(): string | null {
      const outputPath = normalizeAgentFilePath(payload.output_file || '');
      if (!outputPath) return null;
      const seededOutput = (Array.isArray(payload.files) ? payload.files : [])
        .find((file: any) => normalizeAgentFilePath(file?.path) === outputPath);
      return seededOutput ? String(seededOutput.content || '') : null;
    }

    try {
      const result = await agentService.runTask(payload);
      if (isAgentBusyResult(result)) {
        writeDeveloperLog(`${eventPrefix}.opencode.busy`, {
          message: result?.message || 'Agent 正在处理其他任务',
          active_task: result?.active_task || null,
        });
        return result;
      }
      writeDeveloperLog(`${eventPrefix}.opencode.done`, {
        agent_task_id: result?.task_id || '',
        agent_session_id: result?.session_id || '',
        agent_workspace_dir: result?.workspace_dir || '',
        agent_runtime_root: result?.runtime_root || '',
        output_file: result?.output_file || '',
        output_metrics: textMetrics(result?.output_content || ''),
        opencode_request_log: result?.opencode_request_log || [],
        opencode_stderr_tail: result?.opencode_stderr_tail || '',
      });
      return result;
    } catch (error: any) {
      if (isPauseRequested() || isPauseLikeError(error)) {
        throw error;
      }
      const diagnostics = agentErrorDiagnostics(error);
      writeDeveloperLog(`${eventPrefix}.opencode.error`, diagnostics);
      if (error?.agentValidationFailed) {
        throw error;
      }
      const recoveredOutput = String(error?.agentPartialOutput || '').trim();
      if (!recoveredOutput) {
        throw error;
      }
      const seededOutputContent = findSeededOutputContent();
      if (seededOutputContent !== null
        && normalizeNewlines(recoveredOutput).trim() === normalizeNewlines(seededOutputContent).trim()) {
        writeDeveloperLog(`${eventPrefix}.output.recovered_rejected`, {
          ...diagnostics,
          reason: 'same_as_seeded_output',
          output_metrics: textMetrics(recoveredOutput),
        });
        throw error;
      }
      writeDeveloperLog(`${eventPrefix}.output.recovered`, {
        ...diagnostics,
        output_metrics: textMetrics(recoveredOutput),
      });
      return {
        success: true,
        recovered: true,
        task_id: error?.agentTaskId || '',
        title: error?.agentTitle || payload.title || 'Agent 任务',
        workspace_dir: error?.agentWorkspaceDir || '',
        runtime_root: error?.agentRuntimeRoot || '',
        output_file: error?.agentOutputFile || payload.output_file || '',
        output_content: recoveredOutput,
        assistant_text: '',
        diff: [],
        session_id: '',
        retry_count: (diagnostics.agent_retry_attempts as any[]).length,
        retry_attempts: diagnostics.agent_retry_attempts,
        opencode_request_log: diagnostics.opencode_request_log,
        opencode_stderr_tail: diagnostics.opencode_stderr_tail,
      };
    }
  }

  async function runContentAgentTask(options: any): Promise<{ agentResult: any; outputContent: string }> {
    const { title, prompt, outputFile, files, eventPrefix, activityLabel, timeoutMs, startPauseMessage, resultPauseMessage, pausedLogMessage, validateOutput } = options;
    if (!agentService?.runTask) {
      writeDeveloperLog(`${eventPrefix}.unavailable`, { title, output_file: outputFile });
      throw new Error(`Agent 服务尚未初始化，无法执行${title}`);
    }

    function updateContentAgentProgress(_step: number, _label: string): void {
      void updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    }

    const agentAbortController = new AbortController();
    let pauseWatcher: ReturnType<typeof setInterval> | null = null;
    let pauseLogged = false;
    function abortAgentIfPauseRequested(): void {
      if (!isPauseRequested()) return;
      if (!pauseLogged) {
        pauseLogged = true;
        logs = [...logs, `已请求暂停${title}，正在取消本轮 Agent 任务。`];
        updateContentAgentProgress(0, `正在取消${title}，继续后将重新执行`);
      }
      if (!agentAbortController.signal.aborted) {
        agentAbortController.abort(createContentGenerationPausedError());
      }
    }
    pauseWatcher = setInterval(abortAgentIfPauseRequested, 1000);

    try {
      abortAgentIfPauseRequested();
      await pauseIfRequested(startPauseMessage || `正文生成已在${title}开始前暂停，本次 Agent 未启动；继续后将重新执行。`);
      const agentResult = await runAgentTaskWithRecoveredOutput({
        title,
        prompt,
        output_file: outputFile,
        files,
        timeout_ms: timeoutMs || 30 * 60 * 1000,
        max_retries: 1,
        signal: agentAbortController.signal,
        validateOutput: async (candidate: any, context: any) => {
          const outputContent = String(candidate?.output_content || '').trim();
          if (!outputContent) {
            throw new Error(`Agent 未返回 ${outputFile}`);
          }
          if (typeof validateOutput === 'function') {
            return validateOutput(candidate, context);
          }
          return null;
        },
        onActivity: createAgentActivityProgressHandler(updateContentAgentProgress, 0, activityLabel || title),
      }, eventPrefix);
      if (isAgentBusyResult(agentResult)) {
        writeDeveloperLog(`${eventPrefix}.busy`, { active_task: agentResult?.active_task || null });
        throw new Error(`Agent 正在处理其他任务，无法执行${title}`);
      }
      await pauseIfRequested(resultPauseMessage || `正文生成已在${title}结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行。`);

      const outputContent = String(agentResult?.output_content || '').trim();
      if (!outputContent) {
        writeDeveloperLog(`${eventPrefix}.empty_output`, { agent_result: agentResult, output_file: outputFile });
        throw new Error(`Agent 未返回 ${outputFile}`);
      }
      return { agentResult, outputContent };
    } catch (error: any) {
      if (isPauseRequested() || isPauseLikeError(error)) {
        logs = [...logs, pausedLogMessage || `${title}已暂停：本轮 Agent 已取消并清理，继续后将重新执行。`];
        writeDeveloperLog(`${eventPrefix}.paused`, {
          title,
          output_file: outputFile,
          error: error?.message || String(error),
        });
        updateContentAgentProgress(0, `${title}已暂停，继续后将重新执行`);
        await pauseIfRequested(`正文生成已在${title}阶段暂停，本次 Agent 已取消；继续后将重新执行。`);
      }
      throw error;
    } finally {
      if (pauseWatcher) clearInterval(pauseWatcher);
    }
  }

  const contentAgentQueue = createSerializedTaskQueue();

  async function sleepForAgentRetry(ms: number): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < ms) {
      if (isPauseRequested()) {
        await pauseIfRequested('正文生成已在等待 Pi Agent 空闲时暂停，继续后将重新执行。');
      }
      const remain = ms - (Date.now() - started);
      if (remain <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, remain)));
    }
  }

  async function runQueuedContentAgentTask(options: any): Promise<{ agentResult: any; outputContent: string }> {
    return contentAgentQueue.run(async () => {
      const headTitle = String(options.sectionTitle || runCurrentTitle || '').trim();
      if (headTitle) {
        piQueueHeadTitle = headTitle;
        runCurrentTitle = headTitle;
        syncRunStats();
      }
      try {
      const started = Date.now();
      const timeout = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 30 * 60 * 1000;
      for (;;) {
        await pauseIfRequested(options.startPauseMessage || '正文生成已在 Pi Agent 开始前暂停，本次 Agent 未启动；继续后将重新执行。');
        try {
          return await runContentAgentTask(options);
        } catch (error: any) {
          if (isPauseLikeError(error)) throw error;
          if (!isContentAgentBusyMessage(error?.message || error)) throw error;
          if (Date.now() - started > timeout) {
            throw new Error('等待 Pi Agent 空闲超时，本节未能开始生成。请稍后重试。');
          }
          logs = [...logs, 'Pi Agent 正忙，本节已排队等待空闲后继续生成。'];
          await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          await sleepForAgentRetry(1000);
        }
      }
      } finally {
        if (piQueueHeadTitle === headTitle) piQueueHeadTitle = '';
      }
    });
  }

  writeDeveloperLog('content.task.started', {
    sections: leaves.map(({ item }: any) => ({ id: item.id, title: item.title || '未命名章节' })),
    tasks_to_run: tasksToRun.map(({ item }: any) => item.id),
  });

  async function appendDeveloperLog(message: string): Promise<void> {
    if (!developerModeEnabled) {
      return;
    }
    logs = [...logs, message];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
  }

  const referenceKnowledgeItemIdsRaw = resolveReferenceItemIds(payload as Record<string, unknown>, storedPlan as Record<string, unknown>);
  const companyReferences = subtractTenderKnowledgeReferences(
    referenceKnowledgeDocumentIds,
    referenceKnowledgeItemIdsRaw,
    await listProjectTenderDocumentIds(ctx.prisma),
  );
  const referenceKnowledgeItemIds = companyReferences.itemIds;
  referenceKnowledgeDocumentIds.length = 0;
  referenceKnowledgeDocumentIds.push(...companyReferences.documentIds);
  const loadedKnowledgeItems = await loadContentKnowledgeItems(knowledgeBaseService, referenceKnowledgeDocumentIds, (message: string) => {
    logs = [...logs, message];
  });
  const loadedKnowledgeContentMap = await loadContentKnowledgeContentMap(knowledgeBaseService, referenceKnowledgeDocumentIds, (message: string) => {
    logs = [...logs, message];
  });
  // Both generation engines must honor the same document/item selection. When
  // no item is selected, the document-level pool remains intact.
  knowledgeItems = filterSelectedKnowledgeItems(loadedKnowledgeItems, referenceKnowledgeItemIds);
  allowedKnowledgeItemIds = new Set(knowledgeItems.map((item: any) => item.id));
  knowledgeContentMap = restrictKnowledgeContentMap(loadedKnowledgeContentMap, referenceKnowledgeItemIds);
  if (referenceKnowledgeDocumentIds.length) {
    logs = [...logs, knowledgeContentMap.size
      ? `正文生成将从已选 ${referenceKnowledgeDocumentIds.length} 个知识库文档中按小节检索引用（可用正文 ${knowledgeContentMap.size} 条${referenceKnowledgeItemIds.length ? `，已限定 ${referenceKnowledgeItemIds.length} 个条目` : '，未选条目时使用文档内全部条目'}）。`
      : `已选择 ${referenceKnowledgeDocumentIds.length} 个企业知识库文档，但没有读取到可用正文，本次生成不使用企业素材。`];
  }
  const tenderKnowledge = await loadProjectTenderKnowledgeMaterials(ctx.prisma, ctx.projectId);
  const tenderMarkdownAbs = resolveWorkspaceTenderMarkdownPath(ctx.projectId, storedPlan || technicalPlan);
  const tenderBlockIndex = tenderMarkdownAbs ? await readTenderBlockIndexFile(tenderMarkdownAbs) : null;
  const indexedFormatMarkdown = promptMarkdownFromTenderBlockIndex(tenderBlockIndex, { scope: 'format' });
  const tenderFormatMarkdown = indexedFormatMarkdown || extractFormatSectionMarkdown(tenderOriginalMarkdown || tenderMarkdown);
  if (tenderBlockIndex?.officialFormat.locked) {
    logs = [...logs, '正文检索将使用导入后锁定的格式说明与招标要求索引；表格按单元格结构填入提示词，不含版面坐标。'];
  }
  if (tenderKnowledge.available) {
    logs = [...logs, tenderKnowledge.materials.length
      ? `已自动带上本项目招标文件知识库，共 ${tenderKnowledge.materials.length} 条招标要求，生成正文时将与企业素材分开检索。`
      : '已绑定本项目招标文件知识库，但暂无可用条目。'];
  }

  function getLeafContentForWords(item: any): string {
    // 字数和扩写候选只使用正文 section；目录节点 content 可能是占位文本。
    return sections[item.id]?.content || '';
  }

  function countTotalContentWords(): number {
    return leaves.reduce((sum: number, { item }: any) => isExpandableSection(item)
      ? sum + countContentWords(getLeafContentForWords(item))
      : sum, 0);
  }

  let runTotal = 0;
  let runCompleted = 0;
  let runStarted = 0;
  let runCurrentTitle = '';
  let piQueueHeadTitle = '';
  const runStartedIds = new Set<string>();
  const runCompletedIds = new Set<string>();
  const runInFlightTitles = new Map<string, string>();
  const sectionRetrievalCache = createSectionRetrievalCache<any>();

  function syncRunStats(options: { paused?: boolean } = {}): void {
    contentStats.run_total = runTotal;
    contentStats.run_completed = runCompleted;
    const position = options.paused
      ? runCompleted
      : (runTotal ? Math.min(runTotal, Math.max(runStarted, runCompleted)) : 0);
    contentStats.run_current = runTotal ? Math.min(runTotal, position) : 0;
    contentStats.run_current_title = runCurrentTitle;
  }

  function refreshRunCurrentTitle(): void {
    const nextTitle = resolveContentFillCurrentTitle({
      piHeadTitle: piQueueHeadTitle,
      inFlightTitles: runInFlightTitles,
    });
    if (nextTitle) {
      runCurrentTitle = nextTitle;
      return;
    }
    // 没有仍在处理的小节时，保留最后完成的标题，避免进度条空白。
  }

  function beginRunTargets(targets: any[]): void {
    runTotal = Array.isArray(targets) ? targets.length : 0;
    runCompleted = 0;
    runStarted = 0;
    runCurrentTitle = '';
    runStartedIds.clear();
    runCompletedIds.clear();
    runInFlightTitles.clear();
    syncRunStats();
  }

  function markRunSectionStart(item: any, parents: any[] = []): void {
    const itemId = String(item?.id || '');
    runCurrentTitle = displaySectionTitle(item, parents);
    if (itemId) runInFlightTitles.set(itemId, runCurrentTitle);
    if (itemId && !runStartedIds.has(itemId)) {
      runStartedIds.add(itemId);
      runStarted += 1;
    }
    syncRunStats();
  }

  function markRunSectionDone(item?: any): void {
    const itemId = String(item?.id || '');
    if (itemId) runInFlightTitles.delete(itemId);
    refreshRunCurrentTitle();
    if (itemId && runCompletedIds.has(itemId)) {
      syncRunStats();
      return;
    }
    const written = Boolean(
      itemId
      && sections[itemId]?.status === 'success'
      && String(sections[itemId]?.content || '').trim(),
    );
    if (!written) {
      syncRunStats();
      return;
    }
    runCompletedIds.add(itemId);
    runCompleted += 1;
    syncRunStats();
  }

  function currentTaskProgress(): number {
    if (contentStats.phase === 'expanding' && minimumWords > 0) {
      return expansionWordProgress(countTotalContentWords(), minimumWords, { running: true });
    }
    if (['filling', 'writing', 'generating'].includes(String(contentStats.phase || '')) && runTotal > 0) {
      const written = Number(contentStats.run_completed || 0);
      if (written < runTotal) {
        return Math.min(99, Math.round((written / runTotal) * 100));
      }
      return 100;
    }
    return progressFor(leaves, sections);
  }

  function leafWordStats(): any[] {
    return leaves.map((context: any) => ({
      ...context,
      content: getLeafContentForWords(context.item),
      words: countContentWords(getLeafContentForWords(context.item)),
    }));
  }

  function statsSnapshot(): { content: Record<string, unknown> } {
    contentStats.generation_completed = leaves.filter(({ item }: any) => {
      const section = sections[item.id];
      return section?.status === 'success' && Boolean(String(section.content || '').trim());
    }).length;
    contentStats.current_words = countTotalContentWords();
    contentStats.minimum_words = minimumWords;
    contentStats.maximum_words = maximumWords;
    contentStats.section_words = wordControl.sectionWords;
    contentStats.strict_section_words = wordControl.strictSectionWords;
    return { content: { ...contentStats } };
  }

  function syncRuntime(partial: Record<string, unknown> = {}): any {
    contentRuntime = normalizeContentGenerationRuntime({
      ...contentRuntime,
      ...partial,
      phase: partial.phase || contentStats.phase,
      touched_item_ids: Array.from(touchedItemIds),
      updated_at: now(),
    });
    return contentRuntime;
  }

  // ---- 节流落库：运行期所有 updateTechnicalPlan 写合并为单写线程 ----
  // 原 24 worker 每节直写 updateTechnicalPlan 撑爆连接池 + 热行锁（maxWait 事务报错）且每节阻塞 1-3s。
  // 改为：热路径 schedulePersist() 只标脏+计时（fire-and-forget），timer 每 N ms 合并 flush 一次。
  // flush 快照直接取共享可变引用（sections/outlineData/storedContentPlans），天然含全部累积变更，无需合并 patch。
  // applyPartial 是字段级 merge，与低频 cold 直写唯一竞争字段 contentGenerationRuntime 会收敛；
  // sections/plans/outlineData 不会被 clobber。LLM 上下文纯内存，不受影响。
  let persistDirty = false;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let persistInFlight: Promise<void> | null = null;
  const PERSIST_FLUSH_INTERVAL_MS = 15000;

  async function runPersistFlush(): Promise<void> {
    try {
      if (workspaceStore.persistContentGenerationSnapshot) {
        await workspaceStore.persistContentGenerationSnapshot({
          sections,
          plans: storedContentPlans,
          runtime: syncRuntime(),
        });
      } else {
        const saved = await workspaceStore.updateTechnicalPlan({
          contentGenerationSections: sections,
          contentGenerationPlans: storedContentPlans,
          contentGenerationRuntime: syncRuntime(),
        });
        if (saved) technicalPlan = saved as Record<string, any>;
      }
    } catch (err: any) {
      // 落库失败不致命：UI 进度走 updateTask(SSE) 不依赖此写；下次 flush 自动重试最新快照。
      writeDeveloperLog('content.persist.error', { error: err?.message || String(err) });
    }
  }

  // 热路径：标脏 + 计时（fire-and-forget）。已计时或在飞则不重复 arm。
  function schedulePersist(): void {
    persistDirty = true;
    if (persistTimer || persistInFlight) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (!persistDirty) return;
      persistDirty = false;
      persistInFlight = runPersistFlush().finally(() => {
        persistInFlight = null;
        if (persistDirty) schedulePersist(); // flush 期间又脏 → 重排
      });
    }, PERSIST_FLUSH_INTERVAL_MS);
  }

  // 取消计时器并等在飞的 flush 完成（不额外写）。用于 cold 显式全量写之前止住后台写。
  async function drainPersist(): Promise<void> {
    // A flush can finish by arming another timer when changes arrived while it
    // was in flight. Drain until both the timer and the dirty snapshot are gone
    // so finalization cannot be followed by a stale runtime write.
    while (true) {
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
      const inFlight = persistInFlight;
      if (inFlight) {
        await inFlight;
        continue;
      }
      if (!persistDirty) return;
      persistDirty = false;
      await runPersistFlush();
    }
  }

  // 排空后立即再写一次最新快照。用于错误/暂停路径的崩溃恢复落库。
  async function flushPersistNow(): Promise<void> {
    await drainPersist();
    persistDirty = false;
    await runPersistFlush();
  }

  function isPauseRequested(): boolean {
    return Boolean(taskControl?.isPauseRequested?.());
  }

  async function persistPausedContentGeneration(message = '正文生成已暂停，可导出当前已完成内容，稍后继续。'): Promise<void> {
    if (taskControl?.isCurrent && !taskControl.isCurrent()) return;
    logs = [...logs, message];
    syncRunStats({ paused: true });
    const runtime = syncRuntime();
    // Rule 8: 3-stage
    await drainPersist(); // 止住后台节流写，避免与本次全量写交错或事后覆盖
    const task = await updateTask({ status: 'paused', progress: currentTaskProgress(), logs, stats: statsSnapshot(), pause_requested: false });
    if (taskControl?.isCurrent && !taskControl.isCurrent()) return;
    technicalPlan = await workspaceStore.updateTechnicalPlan({
      outlineData,
      contentGenerationSections: sections,
      contentGenerationPlans: storedContentPlans,
      contentGenerationRuntime: runtime,
      contentGenerationTask: task,
    });
    if (taskControl?.isCurrent && !taskControl.isCurrent()) return;
    await updateTask({ status: 'paused', progress: currentTaskProgress(), logs, stats: statsSnapshot(), pause_requested: false }, technicalPlan as unknown as boolean);
  }

  function assertAllSectionsGenerated(stage: string): void {
    if (canEnterBodyExpansion(leaves, sections)) return;
    throw new Error(formatIncompleteSectionsError(listIncompleteBodySections(leaves, sections)));
  }

  async function pauseIfRequested(message = '正文生成已暂停，可导出当前已完成内容，稍后继续。'): Promise<void> {
    if (!isPauseRequested()) {
      return;
    }
    const error = createContentGenerationPausedError();
    error.message = message;
    throw error;
  }

  // 纯函数闭包（function 声明提升，可在前方 tasksToRun 等处安全引用）

  function getOriginalMaterialRuntimeState(itemOrId: any): any {
    const itemId = typeof itemOrId === 'string' ? itemOrId : String(itemOrId?.id || '').trim();
    const item = typeof itemOrId === 'string' ? leaves.find((context: any) => context.item.id === itemId)?.item : itemOrId;
    const plan = contentPlans.get(itemId) || getStoredContentPlan(itemId)?.plan || normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
    const originalMaterial = normalizeOriginalMaterial(plan.original_material);
    const sourceSegments = originalMaterial.source_ids.map((sourceId: string) => originalPlanSegmentById.get(sourceId)).filter(Boolean);
    const allSourcesValid = Boolean(originalMaterial.source_ids.length) && sourceSegments.length === originalMaterial.source_ids.length;
    const content = sections[itemId]?.content || '';
    const hasContent = Boolean(String(content || '').trim());
    const validRestored = Boolean(originalMaterial.restored && allSourcesValid && hasContent);
    const needsRestoreRepair = Boolean(originalMaterial.restored && !validRestored);
    return {
      plan,
      originalMaterial,
      sourceSegments,
      allSourcesValid,
      content,
      hasContent,
      validRestored,
      needsRestoreRepair,
      canRebuildRestoredContent: Boolean(originalMaterial.restored && allSourcesValid && !hasContent),
      needsOptimization: Boolean(validRestored && !originalMaterial.optimized),
    };
  }

  function buildOriginalMaterialFromSegments(segments: any[], previous: Record<string, unknown> = {}): any {
    const restoredContent = segments.map((segment: any) => segment.content).join('\n\n').trim();
    return normalizeOriginalMaterial({
      restored: true,
      optimized: false,
      source_ids: segments.map((segment: any) => segment.id),
      source_titles: segments.map((segment: any) => segment.title_path?.join(' > ') || segment.id),
      source_hashes: segments.map((segment: any) => segment.hash),
      restored_chars: restoredContent.length,
      restored_at: previous.restored_at || now(),
    });
  }

  function getStoredContentPlan(itemId: string): any {
    return normalizeStoredContentPlan(storedContentPlans[itemId]);
  }

  function applyCurrentTableRequirementToPlan(plan: any): any {
    const normalizedPlan = normalizeContentPlan(plan, allowedKnowledgeItemIds, allowedFactTitles);
    return tableRequirement === 'none' ? clearContentPlanTable(normalizedPlan) : normalizedPlan;
  }

  function getReusableStoredContentPlan(itemId: string): any {
    const storedContentPlan = getStoredContentPlan(itemId);
    if (!storedContentPlan || !isStoredContentPlanReusableForTableRequirement(storedContentPlan, tableRequirement)) {
      return null;
    }
    return {
      ...storedContentPlan,
      plan: applyCurrentTableRequirementToPlan(storedContentPlan.plan),
    };
  }

  function getContentPlanForItem(itemId: string): any {
    const plan = contentPlans.get(itemId) || getReusableStoredContentPlan(itemId)?.plan || normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
    contentPlans.set(itemId, plan);
    return plan;
  }

  // 代称替换：归一化之后、落库之前，对正文 content 套一层确定性代称→全称替换。
  // 只作用于正文 content；title/description/contentPlan 不经此函数，不受影响。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const normalizeForSave = (content: any, item: any): string => isWholeForm(item)
    ? String(content || '')
    : sanitizeUngroundedExampleIdentities(
      applySubjectReplacement(normalizeLeafContentForSave(content, item), subjectReplacements),
    );

  async function saveSection(item: any, partial: any, contentForOutline: any, taskPartial: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const hasPartialContent = Object.prototype.hasOwnProperty.call(partial || {}, 'content');
    const hasOutlineContent = contentForOutline !== undefined;
    const nextPartial = { ...(partial || {}) };
    if (hasPartialContent) {
      nextPartial.content = normalizeForSave(nextPartial.content, item);
    }
    sections = withSection(sections, item, nextPartial);
    const currentOutlineData = outlineData as Record<string, unknown>;
    const outlineContent = hasOutlineContent || hasPartialContent
      ? normalizeForSave(contentForOutline ?? (sections[item.id].content || ''), item)
      : (sections[item.id].content || '');
    if (hasOutlineContent || hasPartialContent) {
      sections = {
        ...sections,
        [item.id]: {
          ...sections[item.id],
          content: outlineContent,
        },
      };
    }
    const nextOutlineData = {
      ...currentOutlineData,
      outline: updateOutlineItemContent((currentOutlineData.outline || outlineData.outline) as any[], item.id, outlineContent),
    };
    outlineData = nextOutlineData;
    const runtime = syncRuntime();
    schedulePersist();
    const saved = technicalPlan;
    if (hasOutlineContent || hasPartialContent) {
      writeDeveloperLog('content.section.saved', {
        section_id: item.id,
        title: item.title || '未命名章节',
        status: sections[item.id]?.status || 'idle',
        content_metrics: textMetrics(outlineContent),
      });
    }
    await updateTask({ status: 'running', progress: currentTaskProgress(), stats: statsSnapshot(), ...taskPartial }, saved as unknown as boolean, {
      outlineData: nextOutlineData,
      contentSection: sections[item.id],
      contentRuntime: runtime,
    });
    return saved;
  }

  async function saveContentPlanForItem(itemId: string, plan: any): Promise<Record<string, unknown>> {
    contentPlans.set(itemId, plan);
    storedContentPlans = pruneContentGenerationPlans({
      ...storedContentPlans,
      [itemId]: createStoredContentPlan(plan, tableRequirement),
    }, leaves);
    schedulePersist();
    const saved = technicalPlan;
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, saved as unknown as boolean);
    return saved;
  }

  async function saveSectionAndContentPlan(item: any, partial: any, contentForOutline: any, plan: any, taskPartial: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const hasPartialContent = Object.prototype.hasOwnProperty.call(partial || {}, 'content');
    const hasOutlineContent = contentForOutline !== undefined;
    const nextPartial = { ...(partial || {}) };
    if (hasPartialContent) {
      nextPartial.content = normalizeForSave(nextPartial.content, item);
    }
    sections = withSection(sections, item, nextPartial);
    const currentOutlineData = outlineData as Record<string, unknown>;
    const outlineContent = hasOutlineContent || hasPartialContent
      ? normalizeForSave(contentForOutline ?? (sections[item.id].content || ''), item)
      : (sections[item.id].content || '');
    if (hasOutlineContent || hasPartialContent) {
      sections = {
        ...sections,
        [item.id]: {
          ...sections[item.id],
          content: outlineContent,
        },
      };
    }
    const nextOutlineData = {
      ...currentOutlineData,
      outline: updateOutlineItemContent((currentOutlineData.outline || outlineData.outline) as any[], item.id, outlineContent),
    };
    outlineData = nextOutlineData;
    contentPlans.set(item.id, plan);
    storedContentPlans = pruneContentGenerationPlans({
      ...storedContentPlans,
      [item.id]: createStoredContentPlan(plan, tableRequirement),
    }, leaves);
    const runtime = syncRuntime();
    schedulePersist();
    const saved = technicalPlan;
    if (hasOutlineContent || hasPartialContent) {
      writeDeveloperLog('content.section.saved', {
        section_id: item.id,
        title: item.title || '未命名章节',
        status: sections[item.id]?.status || 'idle',
        content_metrics: textMetrics(outlineContent),
      });
    }
    await updateTask({ status: 'running', progress: currentTaskProgress(), stats: statsSnapshot(), ...taskPartial }, saved as unknown as boolean, {
      outlineData: nextOutlineData,
      contentSection: sections[item.id],
      contentRuntime: runtime,
      technicalPlanPatch: {
        contentGenerationPlans: storedContentPlans,
        contentGenerationRuntime: runtime,
      },
    });
    return saved;
  }

  function getRestoredNodeIds(): Set<string> {
    const restoredIds = new Set<string>();
    for (const { item } of leaves) {
      if (getOriginalMaterialRuntimeState(item).validRestored) {
        restoredIds.add(String(item.id || ''));
      }
    }
    return restoredIds;
  }

  async function persistContentPlans(targets: any[]): Promise<Record<string, unknown>> {
    const nextPlans = { ...storedContentPlans };
    for (const context of targets) {
      const contentPlan = contentPlans.get(context.item.id) || normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
      nextPlans[context.item.id] = createStoredContentPlan(contentPlan, tableRequirement);
    }
    storedContentPlans = pruneContentGenerationPlans(nextPlans, leaves);
    schedulePersist();
    const saved = technicalPlan;
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, saved as unknown as boolean);
    return saved;
  }

  async function planOne(context: any): Promise<void> {
    const { item, parentChapters, siblingChapters } = context;
    if (isWholeForm(item)) {
      contentPlans.set(item.id, normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles));
      contentStats.planning_completed += 1;
      await updateTask({ status: 'running', progress: currentTaskProgress(), stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return;
    }
    // 镜像采购需求叶子：不走 LLM 编排（正文由 runOne 逐字搬运招标原文），直接落空编排占位，
    // 让 planning 计数与 tasksToRun 对齐，避免进度卡在 <100%。
    if (item?.isMirror === true) {
      const mirrorPlan = normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
      contentPlans.set(item.id, mirrorPlan);
      storedContentPlans = pruneContentGenerationPlans({
        ...storedContentPlans,
        [item.id]: createStoredContentPlan(mirrorPlan, tableRequirement),
      }, leaves);
      schedulePersist();
      contentStats.planning_completed += 1;
      logs = [...logs, `镜像章节跳过编排（逐字搬运招标原文）：${item.id} ${item.title || '未命名章节'}`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return;
    }
    let contentPlan: any;

    try {
      contentPlan = await aiService.collectJsonResponse({
        messages: buildChapterContentPlanMessages({
          chapter: item,
          parentChapters,
          siblingChapters,
          projectOverview,
          bidAnalysisFactsText,
          globalFactTitlesText,
          regenerateRequirement,
          tableRequirement,
          maxTables,
          tableTotalSections: leaves.length,
          knowledgeItems,
          tenderContextText: buildTenderContext(item, parentChapters),
          tenderRequirementText: collectTenderRequirementParts({
            chapter: item,
            parents: parentChapters,
            tenderMarkdown,
            tenderFormatMarkdown,
            tenderKnowledgeMaterials: tenderKnowledge.materials,
          }).tenderRequirementText,
        }),
        temperature: 0.2,
        logTitle: `正文编排-${item.id}-${item.title || '未命名章节'}`,
        progressLabel: '正文编排决策',
        failureMessage: '模型返回的正文编排决策格式无效',
        normalizer: (value: any) => normalizeContentPlan(value, allowedKnowledgeItemIds, allowedFactTitles),
        validator: validateContentPlan,
      });
    } catch (error: any) {
      if (isPauseLikeError(error)) {
        throw error;
      }
      contentPlan = normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
      logs = [...logs, `编排失败：${item.id} ${item.title || '未命名章节'}，${error.message || '模型返回无效'}，将按纯正文生成。`];
    }

    if (tableRequirement === 'none') {
      contentPlan = clearContentPlanTable(contentPlan);
    }

    contentPlans.set(item.id, contentPlan);
    storedContentPlans = pruneContentGenerationPlans({
      ...storedContentPlans,
      [item.id]: createStoredContentPlan(contentPlan, tableRequirement),
    }, leaves);
    // 走节流单写线程（与 saveContentPlanForItem 一致），避免 contentConcurrency 个 planOne 并发直写
    // updateTechnicalPlan 在同一 project 行上互锁、顶破 30s 交互事务超时（"Transaction already closed"）。
    schedulePersist();
    contentStats.planning_completed += 1;
    logs = [...logs, `编排完成：${item.id} ${item.title || '未命名章节'}（知识库：${contentPlan.knowledge.item_ids.length} 条，事实变量：${contentPlan.facts.titles.length} 项，表格：${contentPlan.table.needed ? '需要' : '不需要'}）`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
  }

  async function planAll(): Promise<void> {
    refreshRunLimits(tasksToRun);
    contentStats.phase = 'planning';
    contentStats.planning_total = tasksToRun.length;
    const planningTargets: any[] = [];
    for (const context of tasksToRun) {
      const ctxItemId = String(context.item.id || '');
      const storedContentPlan = getReusableStoredContentPlan(ctxItemId);
      if (storedContentPlan?.plan) {
        contentPlans.set(ctxItemId, storedContentPlan.plan);
      } else {
        planningTargets.push(context);
      }
    }
    contentStats.planning_completed = tasksToRun.length - planningTargets.length;
    contentStats.generation_total = tasksToRun.length;
    logs = [...logs, planningTargets.length === tasksToRun.length
      ? `开始整体编排决策，共 ${tasksToRun.length} 个小节。`
      : `继续整体编排决策，共 ${tasksToRun.length} 个小节，复用 ${tasksToRun.length - planningTargets.length} 个历史编排。`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    if (planningTargets.length) {
      const [warmupTarget, ...remainingPlanningTargets] = planningTargets;
      logs = [...logs, `开始正文编排预热：${warmupTarget.item.id} ${warmupTarget.item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      await planOne(warmupTarget);
      await pauseIfRequested('正文生成已在编排预热后暂停，可导出当前已完成内容，稍后继续。');

      if (remainingPlanningTargets.length) {
        await startFanoutAfterWarmup(`正文编排预热完成，开始并发编排剩余 ${remainingPlanningTargets.length} 个小节。`);
        logs = [...logs, `开始并发编排剩余 ${remainingPlanningTargets.length} 个小节。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        await runItemsWithWorkerPool(remainingPlanningTargets, contentConcurrency, planOne, isPauseRequested);
      }
    }
    await pauseIfRequested('正文生成已在编排阶段暂停，可导出当前已完成内容，稍后继续。');

    const tableCandidates = tasksToRun.filter(({ item }: any) => contentPlans.get(item.id)?.table.needed);
    const selectedTableIds = runLimits.maxTablesForRun === null
      ? new Set(tableCandidates.map(({ item }: any) => item.id))
      : pickDistributedTableTargets(tableCandidates, runLimits.maxTablesForRun);
    if (runLimits.maxTablesForRun !== null) {
      for (const { item } of tableCandidates) {
        const tblItemId = String(item.id || '');
        if (!selectedTableIds.has(tblItemId)) {
          contentPlans.set(tblItemId, clearContentPlanTable(contentPlans.get(tblItemId)));
        }
      }
    }

    logs = [...logs, `整体编排完成：表格候选 ${tableCandidates.length} 个，${runLimits.maxTablesForRun === null ? '保持现有编排' : `入选 ${selectedTableIds.size} 个`}。`];
    await persistContentPlans(tasksToRun);
    contentStats.phase = 'generating';
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
  }

  async function startFanoutAfterWarmup(message: string): Promise<void> {
    logs = [...logs, message];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    await pauseIfRequested('正文生成已在提示词缓存预热后暂停，可导出当前已完成内容，稍后继续。');
  }

  function rememberTouchedItem(itemId: string): void {
    if (itemId) {
      touchedItemIds.add(itemId);
      syncRuntime();
    }
  }

  // Rule 0: 初始大持久化（cjs:3521-3542）
  {
    const initialRuntime = syncRuntime();
    const initialIllustrationPatch = { contentIllustrationPlan: undefined };
    technicalPlan = await workspaceStore.updateTechnicalPlan({
      outlineData,
      contentGenerationSections: sections,
      contentGenerationPlans: storedContentPlans,
      ...initialIllustrationPatch,
      contentGenerationRuntime: initialRuntime,
      referenceKnowledgeDocumentIds,
      contentGenerationTask: await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }),
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean, {
      contentRuntime: initialRuntime,
      technicalPlanPatch: {
        outlineData,
        contentGenerationSections: sections,
        contentGenerationPlans: storedContentPlans,
        ...initialIllustrationPatch,
        contentGenerationRuntime: initialRuntime,
        referenceKnowledgeDocumentIds,
      },
    });
  }

  if (!tasksToRun.length) {
    logs = [...logs, retryContentCorrection
      ? '正文已全部生成，将直接重试内容矫正和后续处理。'
      : (fullRegenerate
        ? '已有可复用正文已保留；没有需要重新生成的小节（待补充、含内部标签、失败或未完成），已跳过内容矫正。如需检查与一致性修复，请使用内容矫正入口。'
        : '正文已全部生成，将检查最低字数要求。')];
  }

  async function restoreOriginalMaterialsIfNeeded(targets: any[]): Promise<void> {
    if (!isExpansionWorkflow || !originalPlanSegments.length || !targets?.length) {
      return;
    }

    const targetStates = targets.map((context: any) => ({ context, state: getOriginalMaterialRuntimeState(context.item) }));
    const rebuildTargets = targetStates.filter(({ state }: any) => state.canRebuildRestoredContent || (targetItemId && regenerate && state.validRestored));
    const restoreTargets = targetStates
      .filter(({ state }: any) => !state.validRestored && !state.canRebuildRestoredContent)
      .map(({ context }: any) => context);
    if (!restoreTargets.length && !rebuildTargets.length) {
      logs = [...logs, '原方案还原：当前待生成小节均已完成还原，跳过还原阶段。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return;
    }

    contentStats.phase = 'restoring';
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: syncRuntime({ phase: 'restoring' }) });
    logs = [...logs, `开始原方案还原：${originalPlanSegments.length} 个原文段，${restoreTargets.length} 个候选叶子小节，${rebuildTargets.length} 个小节可直接重建原文。`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    const assignedSourceIds = new Set<string>();
    let restoredCount = 0;
    for (const { context, state } of rebuildTargets) {
      const segments = state.sourceSegments;
      segments.forEach((segment: any) => assignedSourceIds.add(segment.id));
      const restoredContent = segments.map((segment: any) => segment.content).join('\n\n').trim();
      const originalMaterial = buildOriginalMaterialFromSegments(segments, state.originalMaterial);
      await saveSectionAndContentPlan(context.item, { status: 'idle', content: restoredContent, error: undefined }, restoredContent, {
        ...state.plan,
        original_material: originalMaterial,
      }, { logs });
      restoredCount += 1;
    }

    if (restoreTargets.length) {
      const allowedNodeIds = new Set(restoreTargets.map(({ item }: any) => item.id).filter(Boolean));
      const allowedSourceIds = new Set(originalPlanSegments.map((segment: any) => segment.id));
      const restoreMessages = buildOriginalMaterialRestoreMessages({
        targets: restoreTargets,
        originalSegments: originalPlanSegments,
        projectOverview,
        bidAnalysisFactsText,
        globalFactTitlesText,
      });
      let result: any;
      if (shouldUseAgentForMessages(aiService, restoreMessages)) {
        const messagesLength = getMessagesContentLength(restoreMessages);
        const contextLengthLimit = getTextContextLengthLimit(aiService);
        logs = [...logs, `原方案还原映射提示词 ${messagesLength} 字符，超过上下文阈值 ${Math.floor(contextLengthLimit * AGENT_CONTEXT_THRESHOLD_RATIO)}，切换 Agent 文件模式。`];
        writeDeveloperLog('original_restore.agent.start', {
          message_chars: messagesLength,
          context_length_limit: contextLengthLimit,
          threshold_ratio: AGENT_CONTEXT_THRESHOLD_RATIO,
          target_count: restoreTargets.length,
          original_segment_count: originalPlanSegments.length,
        });
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        let validatedRestoreResult = null;
        const { agentResult, outputContent } = await runContentAgentTask({
          title: '原方案正文还原映射 Agent',
          prompt: buildAgentOriginalMaterialRestorePrompt(),
          outputFile: 'original-restore-result.json',
          files: buildAgentOriginalMaterialRestoreFiles({
            targets: restoreTargets,
            originalSegments: originalPlanSegments,
            projectOverview,
            bidAnalysisFactsText,
            globalFactTitlesText,
          }),
          eventPrefix: 'original_restore.agent',
          activityLabel: 'Agent 正在判断原方案段落归属',
          startPauseMessage: '正文生成已在原方案还原 Agent 映射开始前暂停，本次 Agent 未启动；继续后将重新执行。',
          resultPauseMessage: '正文生成已在原方案还原 Agent 映射回写前暂停，本次 Agent 输出未回写；继续后将重新执行。',
          pausedLogMessage: '原方案还原 Agent 映射已暂停：本轮 Agent 已取消并清理，继续后将重新执行。',
          validateOutput: (resultForValidation: any) => {
            const outputForValidation = String(resultForValidation?.output_content || '').trim();
            const parsedForValidation = parseAgentJsonContent(outputForValidation);
            validatedRestoreResult = normalizeOriginalRestoreAssignments(parsedForValidation, { allowedNodeIds, allowedSourceIds });
            validateOriginalRestoreAssignments(validatedRestoreResult);
            return validatedRestoreResult;
          },
        });
        result = validatedRestoreResult || normalizeOriginalRestoreAssignments(parseAgentJsonContent(outputContent), { allowedNodeIds, allowedSourceIds });
        await pauseIfRequested('正文生成已在原方案还原 Agent 映射回写前暂停，本次 Agent 输出未回写；继续后将重新执行。');
        writeDeveloperLog('original_restore.agent.validated', {
          assignment_count: result.assignments.length,
          agent_task_id: agentResult?.task_id || '',
          agent_session_id: agentResult?.session_id || '',
          output_metrics: textMetrics(outputContent),
        });
      } else {
        result = await aiService.collectJsonResponse({
          messages: restoreMessages,
          temperature: 0.1,
          logTitle: '原方案正文还原映射',
          progressLabel: '原方案还原',
          failureMessage: '模型返回的原方案还原映射格式无效',
          normalizer: (value: any) => normalizeOriginalRestoreAssignments(value, { allowedNodeIds, allowedSourceIds }),
          validator: validateOriginalRestoreAssignments,
          repairMessagesBuilder: (context: any) => buildOriginalRestoreRepairMessages(context, restoreTargets, originalPlanSegments),
          progressCallback: async (message: string) => {
            logs = [...logs, message || '原方案还原映射格式校验失败，正在修复'];
            await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          },
        });
      }

      const targetById = new Map(restoreTargets.map((context: any) => [context.item.id, context]));
      for (const assignment of result.assignments || []) {
        const context = targetById.get(assignment.node_id);
        if (!context) {
          continue;
        }
        const segments = (assignment.source_ids || []).map((sourceId: string) => originalPlanSegmentById.get(sourceId)).filter(Boolean);
        if (!segments.length) {
          continue;
        }
        segments.forEach((segment: any) => assignedSourceIds.add(segment.id));
        const restoredContent = segments.map((segment: any) => segment.content).join('\n\n').trim();
        const plan = getContentPlanForItem(context.item.id);
        const originalMaterial = buildOriginalMaterialFromSegments(segments);
        await saveSectionAndContentPlan(context.item, { status: 'idle', content: restoredContent, error: undefined }, restoredContent, {
          ...plan,
          original_material: originalMaterial,
        }, { logs });
        restoredCount += 1;
      }
    }

    const unassignedCount = originalPlanSegments.filter((segment: any) => !assignedSourceIds.has(segment.id)).length;
    logs = [...logs, `原方案还原完成：已还原 ${restoredCount} 个小节，未分配原文段 ${unassignedCount} 个。`];
    contentStats.phase = 'generating';
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: syncRuntime({ phase: 'generating' }) });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
  }

  async function prepareSingleSectionPlan(): Promise<void> {
    const context = tasksToRun[0];
    const singleItemId = String(context.item.id || '');
    const storedContentPlan = getReusableStoredContentPlan(singleItemId);
    contentStats.phase = 'planning';
    contentStats.planning_total = 1;
    contentStats.planning_completed = 0;
    contentStats.generation_total = 1;

    if (storedContentPlan) {
      contentPlans.set(singleItemId, storedContentPlan.plan);
      contentStats.planning_completed = 1;
      logs = [...logs, `复用历史编排：${context.item.id} ${context.item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    } else {
      logs = [...logs, `未找到可复用历史编排结果，将仅重新编排当前小节：${context.item.id} ${context.item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      await planOne(context);
      await pauseIfRequested('正文生成已在小节编排后暂停，可导出当前已完成内容，稍后继续。');
      await persistContentPlans([context]);
      logs = [...logs, `当前小节编排已保存：${context.item.id} ${context.item.title || '未命名章节'}。`];
    }

    await pauseIfRequested('正文生成已在小节编排阶段暂停，可导出当前已完成内容，稍后继续。');
    contentStats.phase = 'generating';
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
  }

  // 镜像采购需求叶子搬运：不走 LLM，逐字搬运招标原文（item.mirrorSourceText），
  // 叠加确定性语气改写（须/需→将）。全局主体替换层（供应商→我方全称、采购人→采购人全称）
  // 由 saveSection 内 applySubjectReplacement 自动叠加，与本函数正交。
  // 表格以原始 HTML <table> 保留在 mirrorSourceText 中，normalizeGeneratedMarkdown 不破坏 HTML。
  async function runMirrorLeafCarry(context: any): Promise<void> {
    const { item } = context;
    const sourceText = String(item?.mirrorSourceText || '');
    const label = `${item.id} ${item.title || '未命名章节'}`;
    if (!sourceText.trim()) {
      logs = [...logs, `镜像搬运失败（缺少招标原文）：${label}`];
      await saveSection(item, { status: 'error', content: '', error: '镜像章节缺少招标原文' }, '', { logs });
      return;
    }
    logs = [...logs, `开始镜像搬运招标原文：${label}`];
    await saveSection(item, { status: 'running', content: '', error: undefined }, '', { logs });
    const carried = applyMirrorToneRewrite(normalizeMirrorTextForCarry(sourceText));
    const content = stripRepeatedChapterTitle(normalizeGeneratedMarkdown(carried), item);
    await saveSection(item, { status: 'success', content, error: undefined }, content, {
      logs: [...logs, `镜像搬运完成：${label}`],
    });
    rememberTouchedItem(item.id);
  }


  async function loadSectionRetrieval(context: any): Promise<any> {
    const { item } = context;
    const contentPlan = getContentPlanForItem(item.id);
    const sharedKnowledge = await retrieveSharedSectionKnowledge({
      chapter: item,
      parents: context.parentChapters,
      plannedItemIds: contentPlan.knowledge?.item_ids,
      knowledgeItems,
      knowledgeContentMap,
      prisma: ctx.prisma,
    });
    const knowledgeReference = await buildSectionKnowledgeReferenceAsync({
      chapter: item,
      parents: context.parentChapters,
      plannedItemIds: contentPlan.knowledge?.item_ids,
      knowledgeItems,
      knowledgeContentMap,
      tenderMarkdown,
      tenderFormatMarkdown,
      tenderKnowledgeMaterials: tenderKnowledge.materials,
      generatedMaterials: (leaves || []).map(({ item: leaf }: any) => ({
        id: leaf?.id,
        title: leaf?.title,
        content: sections?.[leaf?.id]?.content || '',
      })),
      prisma: ctx.prisma,
      sharedKnowledge,
    });
    const knowledgeContents = knowledgeReference.knowledgeContents.map((content: string) => describeKnowledgeImagesForPrompt(content));
    const tenderContextText = knowledgeReference.tenderContextText;
    const knowledgeTenderRequirementText = knowledgeReference.tenderRequirementText || '';
    if (tenderKnowledge.materials.length) {
      logs = [...logs, knowledgeTenderRequirementText
        ? `招标要求检索：「${displaySectionTitle(item, context.parentChapters)}」已从本项目招标文件知识库写入相关摘录。`
        : `招标要求检索：「${displaySectionTitle(item, context.parentChapters)}」已自动检索本项目招标文件知识库，但未命中与本节相关的内容。`];
    }
    if (knowledgeReference.poolSize) {
      logs = [...logs, knowledgeContents.length
        ? `知识库检索：「${displaySectionTitle(item, context.parentChapters)}」从 ${knowledgeReference.poolSize} 条可用素材中写入 ${knowledgeContents.length} 条（编排指定 ${knowledgeReference.plannedCount} 条）。`
        : `知识库检索：「${displaySectionTitle(item, context.parentChapters)}」已加载 ${knowledgeReference.poolSize} 条素材，但未检索到与本节相关的内容，将仅依据招标文件和其他上下文生成。`];
      if (knowledgeReference.vectorLog) {
        logs = [...logs, knowledgeReference.vectorLog];
      }
    }
    const selectedFactsText = resolveSelectedFactsText(contentPlan, globalFacts);
    const firstPassRetrieval = await retrieveEvidenceForLeaf(item, context.parentChapters || [], sharedKnowledge);
    if ((firstPassRetrieval as any).vectorLog) {
      logs = [...logs, (firstPassRetrieval as any).vectorLog];
    }
    if ((firstPassRetrieval as any).knowledgeEmptyLog) {
      logs = [...logs, `知识库检索：「${displaySectionTitle(item, context.parentChapters)}」${(firstPassRetrieval as any).knowledgeEmptyLog}`];
    }
    const evidenceMarkdown = renderSectionEvidenceMarkdown(firstPassRetrieval);
    const tenderRequirementText = [knowledgeTenderRequirementText, evidenceMarkdown].filter(Boolean).join('\n\n');
    return {
      contentPlan,
      sharedKnowledge,
      knowledgeReference,
      knowledgeContents,
      tenderContextText,
      knowledgeTenderRequirementText,
      selectedFactsText,
      firstPassRetrieval,
      evidenceMarkdown,
      tenderRequirementText,
    };
  }

  async function ensureSectionRetrieval(context: any): Promise<any> {
    const id = String(context?.item?.id || '');
    if (!id) return loadSectionRetrieval(context);
    return sectionRetrievalCache.remember(id, () => loadSectionRetrieval(context));
  }

  function prefetchNearbySectionRetrieval(targets: any[], currentIndex: number): void {
    for (const context of selectRetrievalPrefetchTargets(targets, currentIndex)) {
      void ensureSectionRetrieval(context).catch(() => {
        // 失败不占用缓存，轮到该节时再检索。预取过程不把小节标成生成中。
      });
    }
  }

  async function runOne(context: any): Promise<void> {
    const { item, parentChapters } = context;
    markRunSectionStart(item, parentChapters);
    try {
    // 镜像采购需求叶子：不走 LLM 生成，逐字搬运招标原文 + 确定性语气改写（须/需→将）。
    // 全局主体替换层（供应商→我方全称、采购人→采购人全称）在 saveSection 内自动叠加。
    if (item?.isMirror === true) {
      await runMirrorLeafCarry(context);
      return;
    }
    const previousSection = sections[item.id] || {};
    // item.content 可能是目录解析出来的占位文本；它不是已生成正文，也不能
    // 作为失败/暂停时要保留的正文。这里只读取 section 快照中的正文。
    const previousContent = previousSection.content || '';
    const previousStatus = previousSection.status && previousSection.status !== 'running'
      ? previousSection.status
      : previousContent.trim() ? 'success' : 'idle';
    const isSingleSectionRegeneration = Boolean(targetItemId);
    let contentPlan = getContentPlanForItem(item.id);
    let originalState = getOriginalMaterialRuntimeState(item);
    let originalMaterial = originalState.originalMaterial;
    const needsRestoredOptimization = originalState.needsOptimization;
    let rawContent = needsRestoredOptimization ? previousContent : regenerate || retryItemIds.has(item.id) ? '' : previousContent;
    let content = stripRepeatedChapterTitle(normalizeGeneratedMarkdown(rawContent), item);
    logs = [...logs, needsRestoredOptimization
      ? `开始基于原方案优化扩写：「${displaySectionTitle(item, context.parentChapters)}」`
      : `开始生成：「${displaySectionTitle(item, context.parentChapters)}」`];
    // 只更新队头进度标题；检索完成并真正进入填写后再把本节标成生成中。
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    try {
      const retrieval = await ensureSectionRetrieval(context);
      contentPlan = retrieval.contentPlan;
      originalState = getOriginalMaterialRuntimeState(item);
      originalMaterial = originalState.originalMaterial;
      const {
        knowledgeContents,
        tenderContextText,
        selectedFactsText,
        tenderRequirementText,
        firstPassRetrieval,
        knowledgeReference,
      } = retrieval;
      if (shouldMarkContentSectionRunning({ isPrefetchOnly: false })) {
        await saveSection(item, {
          status: 'running',
          content: previousContent || content,
          error: undefined,
        }, previousContent || content, { logs });
      }
      const isTemplateFill = isTemplateFillNode(item);
      const generationTarget = isTemplateFill ? 0 : computeGenerationWordTarget(wordControl, generationLeafCount);
      const itemWordControl = isTemplateFill ? normalizeOutlineWordControlSnapshot(undefined) : wordControl;
      const contentMessages = needsRestoredOptimization
        ? buildRestoredChapterContentMessages({ chapter: item, projectOverview, selectedFactsText, regenerateRequirement, contentPlan, knowledgeContents, restoredContent: previousContent, bidderName: projectBidderName, wordControl: itemWordControl, generationTarget, tenderContextText, tenderRequirementText })
        : buildChapterContentMessages({ chapter: item, projectOverview, selectedFactsText, regenerateRequirement, contentPlan, knowledgeContents, bidderName: projectBidderName, wordControl: itemWordControl, generationTarget, tenderContextText, tenderRequirementText });

      const officialFormSlots = matchOfficialFormSlotsToSection(item, context.parentChapters || [], officialSlots);
      const hasReusableOfficialBody = hasReusableOfficialSectionBody(previousContent, item);
      const officialSkeleton = hasReusableOfficialBody
        ? null
        : buildOfficialSectionSkeleton(item.title || '', officialFormSlots);
      const canOfficialFill = hasFillableOfficialSkeleton(officialSkeleton);
      let deferredToCompiler = false;
      let generatedContent: string;
      if (isWholeForm(item) && sourceFormSlots(String(item.sourceTemplate.body)).length) {
        const sourceBody = String(item.sourceTemplate.body);
        const sourceSlots = sourceFormSlots(sourceBody);
        const inventableSlots = sourceSlots.filter((slot) => !slot.nonFabricatable);
        const bidAnalysisFillEvidence = formatBidAnalysisFillEvidence(storedPlan as Record<string, unknown>);
        const evidence = [
          projectBidderName ? `投标人名称：${projectBidderName}` : '',
          bidAnalysisFillEvidence ? `【招标解析】\n${bidAnalysisFillEvidence}` : '',
          tenderRequirementText ? '【招标要求】\n' + tenderRequirementText : '',
          selectedFactsText,
          tenderContextText,
          knowledgeContents.length ? '【企业素材】\n' + knowledgeContents.join('\n\n') : '',
        ].filter(Boolean).join('\n\n');
        let values: unknown = { fills: [] };
        if (!inventableSlots.length) {
          logs = [...logs, `固定表单 ${item.title}：识别到 ${sourceSlots.length} 个空位，均为签字、盖章、日期、页码或书名号说明等不可编造项，未调用模型，已标记待补充。`];
        } else if (usePiAgent) {
            const messages = sourceFormMessages(item.title || '', sourceBody, evidence);
            const result = await runQueuedContentAgentTask({
              title: `固定表单填写-${item.id}`, prompt: `${messages[0].content}\n读取 source-form.md 和 evidence.md，结果写入 form-values.json。`,
              outputFile: 'form-values.json',
              files: [{ path: 'source-form.md', content: messages[1].content.split('\n\n填写依据：')[0] }, { path: 'evidence.md', content: evidence }, { path: 'form-values.json', content: '' }],
              eventPrefix: 'content.source_form', activityLabel: '正在填写固定表单',
              startPauseMessage: '固定表单填写已暂停。', resultPauseMessage: '固定表单回写前已暂停。', pausedLogMessage: '固定表单填写已暂停，原稿未改动。',
            });
            values = JSON.parse(String(result.outputContent).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
            validateFormFills(values);
        } else {
            const messages = sourceFormMessages(item.title || '', sourceBody, evidence);
            values = await aiService.collectJsonResponse({ messages, temperature: 0.1, logTitle: `固定表单填写-${item.id}`,
              progressLabel: '固定表单填写', failureMessage: '固定表单填写结果格式无效', normalizer: normalizeFormFills, validator: validateFormFills });
        }
        const filled = fillSourceForm(sourceBody, values, evidence);
        generatedContent = filled.content;
        logs = [...logs, `固定表单 ${item.title}：原文和表格结构保持，已填 ${filled.filled} 个空位，${filled.unresolved} 个空位待补充。`];
      } else if (canOfficialFill && officialSkeleton) {
        const skeletonMarkdown = renderOfficialSkeletonMarkdown(officialSkeleton);
        const formatExcerpt = renderOfficialFormatExcerpt(item.title || '', officialFormSlots);
        const bidAnalysisFillEvidence = formatBidAnalysisFillEvidence(storedPlan as Record<string, unknown>);
        const evidence = [
          projectBidderName ? `投标人名称：${projectBidderName}` : '',
          bidAnalysisFillEvidence ? `【招标解析】\n${bidAnalysisFillEvidence}` : '',
          tenderRequirementText || '',
          selectedFactsText || '',
          formatExcerpt,
        ].filter((value) => String(value || '').trim()).join('\n\n');
        let values: unknown = { fills: [] };
        if (officialSkeleton.fillableAnchorIds.length) {
          if (usePiAgent) {
            const result = await runQueuedContentAgentTask({
              title: `官方格式空位填写-${item.id}`,
              prompt: buildOfficialSectionFillPrompt(item.title || ''),
              outputFile: OFFICIAL_SECTION_FILLS_FILE,
              files: buildOfficialSectionFillFiles({ skeletonMarkdown, evidenceMarkdown: evidence }),
              eventPrefix: 'content.official_fill',
              activityLabel: '正在按官方表骨架填写空位',
              startPauseMessage: '官方格式空位填写已暂停。',
              resultPauseMessage: '官方格式空位回写前已暂停。',
              pausedLogMessage: '官方格式空位填写已暂停，原稿骨架未改动。',
            });
            values = JSON.parse(String(result.outputContent).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '') || '{"fills":[]}');
            validateOfficialFills(values);
          } else {
            const messages = officialSectionFillMessages(item.title || '', skeletonMarkdown, evidence);
            values = await aiService.collectJsonResponse({
              messages,
              temperature: 0.1,
              logTitle: `官方格式空位填写-${item.id}`,
              progressLabel: '官方格式空位填写',
              failureMessage: '官方空位填写结果格式无效',
              normalizer: normalizeOfficialFills,
              validator: validateOfficialFills,
            });
          }
        }
        const filled = applyOfficialSkeletonFills(officialSkeleton, values, evidence);
        generatedContent = filled.content;
        logs = [...logs, `「${displaySectionTitle(item, context.parentChapters)}」已按官方表骨架填写：已填 ${filled.filled} 个空位，${filled.unresolved} 个空位待补充，未另造表格。`];
        if (officialFormatSource && filled.grounded.length) {
          try {
            await persistInstructionalSlotFillResult({
              projectId: ctx.projectId,
              merge: true,
              replaceAnchorIds: filled.grounded.map((entry) => entry.anchorId),
              result: {
                ok: true,
                collected: {
                  slots: officialFormSlots as any,
                  blankCount: officialFormSlots.filter((slot: any) => slot.kind === 'blank' && !slot.agentEligible).length,
                  instructionalCount: officialFormSlots.filter((slot: any) => slot.kind === 'instructional').length,
                  judgementTableCellCount: officialFormSlots.filter((slot: any) => slot.agentEligible && slot.kind !== 'instructional').length,
                },
                fills: filled.fills,
                grounded: filled.grounded,
                skippedBlankCount: officialFormSlots.filter((slot: any) => slot.kind === 'blank' && !slot.agentEligible).length,
                agentInvoked: officialSkeleton.fillableAnchorIds.length > 0,
              },
            });
          } catch (persistError: any) {
            logs = [...logs, `官方空位已套回本节正文，但保存填写结果文件未成功：${persistError?.message || persistError}。预览或导出时将尽量使用已有结果。`];
          }
        }
        if (needsSeparateExplanation(item, officialFormSlots)) {
          logs = [...logs, `「${displaySectionTitle(item, context.parentChapters)}」官方表已填空，开始单独撰写表外说明。`];
          await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          let explanation = '';
          if (usePiAgent) {
            const requirement = deriveSectionFillRequirements({
              item,
              parents: context.parentChapters,
              officialSlots,
              linkedRequirements: linkedRequirementsForItem(item),
            });
            const { outputContent } = await runQueuedContentAgentTask({
              title: `正文说明撰写-${item.id}`,
              prompt: buildSectionExplanationPrompt(item.title || ''),
              outputFile: SECTION_EXPLANATION_FILE,
              files: [
                { path: 'official-filled.md', content: filled.content },
                { path: 'section-requirement.md', content: renderSectionRequirementMarkdown(requirement) },
                { path: 'evidence.md', content: renderSectionEvidenceMarkdown(firstPassRetrieval) },
                { path: SECTION_EXPLANATION_FILE, content: '' },
              ],
              eventPrefix: 'content.section_notes',
              activityLabel: 'Pi Agent 正在撰写表外说明',
              startPauseMessage: '表外说明撰写已在开始前暂停，本次 Agent 未启动；继续后将重新执行。',
              resultPauseMessage: '表外说明回写前已暂停，本次 Agent 输出未回写；继续后将重新执行。',
              pausedLogMessage: '表外说明撰写已暂停：本轮 Agent 已取消并清理，继续后将重新执行。',
            });
            explanation = groundGeneratedSectionContent(outputContent, firstPassRetrieval);
          } else {
            explanation = groundGeneratedSectionContent(String(await aiService.chat({
              messages: [
                { role: 'user', content: buildSectionExplanationPrompt(item.title || '') },
                { role: 'user', content: `已填写的官方表（不要修改）：\n${filled.content}` },
                { role: 'user', content: `填写依据：\n${renderSectionEvidenceMarkdown(firstPassRetrieval)}` },
              ],
              temperature: 0.7,
              logTitle: `正文生成-${item.id}-${item.title || '未命名章节'}`,
            }) || ''), firstPassRetrieval);
          }
          generatedContent = composeOfficialSectionContent(filled.content, explanation);
        }
      } else if (isWholeForm(item)) {
        generatedContent = String(previousContent || '').trim() || String(item.sourceTemplate.body);
        const stillIncomplete = isVisibleOfficialFillStillIncomplete(item, { content: generatedContent });
        deferredToCompiler = !stillIncomplete;
        logs = [...logs, stillIncomplete
          ? `固定表单 ${item.title}：没有识别到可填空位，但本节官方表尚未填写完成，不得交由编译器留白，已保持原稿且不进入撰写。`
          : `固定表单 ${item.title}：没有可填空位，保持原稿，交由编译器按原稿留白，不标已生成。`];
      } else if (isFillOnlySection(item) && !isWholeForm(item) && (
        item.isMirror === true
        || item.hiddenFromOutline === true
        || hasReusableOfficialBody
      )) {
        const existing = String(previousContent || '').trim();
        generatedContent = existing;
        logs = [...logs, existing
          ? `「${displaySectionTitle(item, context.parentChapters)}」为官方填空栏，已保留已有正文，不另写全文；官方空位将在填写阶段套入。`
          : `「${displaySectionTitle(item, context.parentChapters)}」为官方填空栏，将根据已结构化的投标人信息和企业库填写官方空位，不另写全文。`];
      } else if (isFillOnlySection(item) && !isWholeForm(item)) {
        const existing = String(previousContent || '').trim();
        generatedContent = (
          existing
          && !isUnfilledOfficialPlaceholder(existing)
          && !containsInternalOfficialLocationLabel(existing)
          && !isOfficialCrossReferenceOnly(existing)
        ) ? existing : '';
        const stillIncomplete = isVisibleOfficialFillStillIncomplete(item, { content: generatedContent });
        deferredToCompiler = !stillIncomplete;
        logs = [...logs, stillIncomplete
          ? `「${displaySectionTitle(item, context.parentChapters)}」没有匹配到官方表空位，但本节仍须填写，不得交由编译器留白放行。`
          : `「${displaySectionTitle(item, context.parentChapters)}」没有可填的官方表空位，交由编译器按原稿留白，不写入「待补充」，不标已生成。`];
      } else if (usePiAgent) {
        const requirement = deriveSectionFillRequirements({
          item,
          parents: context.parentChapters,
          officialSlots,
          linkedRequirements: linkedRequirementsForItem(item),
        });
        logs = [...logs, `已梳理填写要求：「${displaySectionTitle(item, context.parentChapters)}」（${requirement.needs.length} 项），开始按查询词检索依据。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        const retrieval = firstPassRetrieval;
        logs = [...logs, retrieval.hits.length
          ? `已为「${displaySectionTitle(item, context.parentChapters)}」检索到 ${retrieval.hits.length} 条依据${retrieval.knowledgeQueried ? `，其中知识库 ${retrieval.knowledgeHitCount} 条` : '，未检索知识库'}。`
          : `未检索到「${displaySectionTitle(item, context.parentChapters)}」的可引用依据，将标「待补充」，不编造。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        const { outputContent } = await runQueuedContentAgentTask({
          title: `正文生成 Agent-${item.id}`,
          prompt: buildContentGenerationAgentPrompt(requirement),
          outputFile: CONTENT_GENERATION_AGENT_OUTPUT_FILE,
          files: buildContentGenerationAgentFiles({
            requirement,
            retrieval,
            outlineJson: JSON.stringify(outlineData.outline || [], null, 2).slice(0, 80_000),
          }),
          eventPrefix: 'content.pi_agent',
          activityLabel: 'Pi Agent 正在根据检索依据填写正文',
          startPauseMessage: '正文生成已在 Pi Agent 开始前暂停，本次 Agent 未启动；继续后将重新执行。',
          resultPauseMessage: '正文生成已在 Pi Agent 回写前暂停，本次 Agent 输出未回写；继续后将重新执行。',
          pausedLogMessage: '正文生成 Agent 已暂停：本轮 Agent 已取消并清理，继续后将重新执行。',
        });
        generatedContent = groundGeneratedSectionContent(outputContent, retrieval);
      } else if (needsRestoredOptimization && shouldUseAgentForMessages(aiService, contentMessages)) {
        const messagesLength = getMessagesContentLength(contentMessages);
        const contextLengthLimit = getTextContextLengthLimit(aiService);
        logs = [...logs, `已还原正文优化扩写提示词 ${messagesLength} 字符，超过上下文阈值 ${Math.floor(contextLengthLimit * AGENT_CONTEXT_THRESHOLD_RATIO)}，切换 Agent 文件模式：${item.id} ${item.title || '未命名章节'}。`];
        writeDeveloperLog('restored_optimization.agent.start', {
          section_id: item.id,
          title: item.title || '未命名章节',
          message_chars: messagesLength,
          context_length_limit: contextLengthLimit,
          threshold_ratio: AGENT_CONTEXT_THRESHOLD_RATIO,
          restored_content_metrics: textMetrics(previousContent),
          knowledge_content_count: knowledgeContents.length,
        });
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        const { agentResult, outputContent } = await runContentAgentTask({
          title: `已还原正文优化扩写 Agent-${item.id}`,
          prompt: buildAgentRestoredChapterContentPrompt(),
          outputFile: 'optimized-section.md',
          files: buildAgentRestoredChapterContentFiles({
            chapter: item,
            projectOverview,
            selectedFactsText,
            regenerateRequirement,
            contentPlan,
            knowledgeContents,
            restoredContent: previousContent,
            tenderContextText,
            tenderRequirementText,
          }),
          eventPrefix: 'restored_optimization.agent',
          activityLabel: 'Agent 正在优化扩写已还原正文',
          startPauseMessage: '正文生成已在已还原正文优化扩写 Agent 开始前暂停，本次 Agent 未启动；继续后将重新执行。',
          resultPauseMessage: '正文生成已在已还原正文优化扩写 Agent 回写前暂停，本次 Agent 输出未回写；继续后将重新执行。',
          pausedLogMessage: '已还原正文优化扩写 Agent 已暂停：本轮 Agent 已取消并清理，继续后将重新执行。',
        });
        generatedContent = outputContent;
        await pauseIfRequested('正文生成已在已还原正文优化扩写 Agent 回写前暂停，本次 Agent 输出未回写；继续后将重新执行。');
        writeDeveloperLog('restored_optimization.agent.done', {
          section_id: item.id,
          title: item.title || '未命名章节',
          agent_task_id: agentResult?.task_id || '',
          agent_session_id: agentResult?.session_id || '',
          output_metrics: textMetrics(outputContent),
        });
      } else {
        const request = {
          messages: contentMessages,
          temperature: 0.7,
          logTitle: `${needsRestoredOptimization ? '原方案优化扩写' : '正文生成'}-${item.id}-${item.title || '未命名章节'}`,
        };
        let lastError: unknown = null;
        generatedContent = '';
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          // HTTP/network retries belong to the AI service; only retry empty output here.
          await pauseIfRequested(`正文生成已在${item.id}请求前暂停，继续后将重新执行。`);
          generatedContent = await aiService.chat(request);
          if (String(generatedContent || '').trim()) break;
          lastError = new Error('文本模型返回空正文');
          if (attempt < 2) {
            logs = [...logs, `正文请求第 ${attempt} 次未得到有效内容，正在重试：${item.id} ${item.title || '未命名章节'}。`];
            await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          }
        }
        if (!String(generatedContent || '').trim()) {
          throw lastError instanceof Error ? lastError : new Error('文本模型未返回有效正文');
        }
      }

      rawContent = generatedContent || ''; // The prompt requests a complete section, not a continuation.

      content = isWholeForm(item) ? rawContent : stripRepeatedChapterTitle(normalizeGeneratedMarkdown(rawContent), item);
      if (!isWholeForm(item)) {
        const attachedImages = attachRetrievedKnowledgeImagesToSection({
          item,
          parentTitles: (context.parentChapters || []).map((parent: { title?: string }) => String(parent?.title || '')),
          content,
          usedItems: knowledgeReference.usedItems,
          context: { knowledgeBaseRoot: getSharedKnowledgeBaseDir() },
        });
        content = attachedImages.content;
        if (attachedImages.addedCount) {
          logs = [...logs, `已引用本节检索到的 ${attachedImages.addedCount} 张知识库原图：${item.id} ${item.title || '未命名章节'}`];
        }
      }
      if (!content.trim() && !(
        deferredToCompiler
        || isVisibleOfficialFillStillIncomplete(item, { content })
        || (
          isFillOnlySection(item)
          && !isWholeForm(item)
          && (item.isMirror === true || item.hiddenFromOutline === true)
        )
      )) {
        throw new Error('模型输出清理后为空，请重试该小节');
      }
      const unfilledOfficialPlaceholder = isUnfilledOfficialPlaceholder(content);
      const unfilledOfficialTable = isFillOnlySection(item)
        && inferSectionType(item) === 'fixed-table'
        && !isOfficialFixedTableBodyComplete(content);
      deferredToCompiler = isOfficialSectionDeferredToCompiler(item, { content, deferredToCompiler }, {
        hasOfficialSkeleton: canOfficialFill,
        fillableSlotCount: canOfficialFill ? officialSkeleton?.fillableAnchorIds.length : (isWholeForm(item) ? sourceFormSlots(String(item.sourceTemplate?.body || '')).length : 0),
      });
      const officialFillComplete = !deferredToCompiler && !unfilledOfficialPlaceholder && !unfilledOfficialTable;
      logs = [...logs, needsRestoredOptimization
        ? `原方案优化扩写完成：「${displaySectionTitle(item, context.parentChapters)}」`
        : officialFillComplete
          ? `生成完成：「${displaySectionTitle(item, context.parentChapters)}」`
          : deferredToCompiler
            ? `「${displaySectionTitle(item, context.parentChapters)}」交由编译器按原稿留白，不计入已生成。`
            : `「${displaySectionTitle(item, context.parentChapters)}」尚未填写完成，不计入已完成填空。`];
      rememberTouchedItem(item.id);
      const sectionStatus = officialFillComplete ? 'success' : 'idle';
      const sectionError = officialFillComplete ? undefined : (
        deferredToCompiler
          ? COMPILER_DEFERRED_OFFICIAL_REASON
          : '官方表尚未填写'
      );
      if (needsRestoredOptimization) {
        await saveSectionAndContentPlan(item, { status: sectionStatus, content, error: sectionError, deferredToCompiler }, content, {
          ...contentPlan,
          original_material: normalizeOriginalMaterial({
            ...originalMaterial,
            optimized: true,
            optimized_at: now(),
          }),
        }, { logs });
      } else {
        await saveSection(item, { status: sectionStatus, content, error: sectionError, deferredToCompiler }, content, { logs });
      }
    } catch (error: any) {
      if (isPauseLikeError(error)) {
        await saveSection(item, {
          status: previousStatus,
          content: previousContent,
          error: previousSection.error,
        }, previousContent, { logs });
        throw error;
      }
      const message = error.message || '正文生成失败';
      logs = [...logs, `生成失败：「${displaySectionTitle(item, context.parentChapters)}」，${message}${isSingleSectionRegeneration ? '。已保留原正文。' : ''}`];
      await saveSection(item, {
        status: 'error',
        content: content || previousContent,
        error: message,
      }, content || previousContent, { logs });
    }
    } finally {
      markRunSectionDone(item);
    }
  }

  function getContentPromptWarmupKey(context: any): string {
    const originalState = getOriginalMaterialRuntimeState(context.item);
    const contentPlan = getContentPlanForItem(context.item.id);
    const branch = originalState.needsOptimization ? 'restored' : 'normal';
    const tableMode = contentPlan?.table?.needed ? 'table' : 'plain';
    return `${branch}:${tableMode}`;
  }

  function formatContentPromptWarmupLabel(key: string): string {
    if (key === 'restored:table') return '已还原优化扩写/允许表格';
    if (key === 'restored:plain') return '已还原优化扩写/无表格';
    if (key === 'normal:table') return '普通正文/允许表格';
    return '普通正文/无表格';
  }

  async function runContentTargetsWithWarmup(targets: any[], label = '正文生成'): Promise<void> {
    if (!targets.length) {
      return;
    }

    const groups = new Map<string, any[]>();
    for (const context of targets) {
      const key = getContentPromptWarmupKey(context);
      const group = groups.get(key) || [];
      group.push(context);
      groups.set(key, group);
    }

    const warmupContexts = new Set<any>();
    const warmups: Array<{ key: string; context: any }> = [];
    for (const [key, groupTargets] of groups.entries()) {
      if (groupTargets.length <= 1) {
        continue;
      }
      const context = groupTargets[0];
      warmups.push({ key, context });
      warmupContexts.add(context);
    }

    const remainingTargets = targets.filter((context: any) => !warmupContexts.has(context));
    // 预热当前节时，重叠预取剩余队列队头附近 1–2 节检索；不要把整队打满，也不要等到轮到该节再检索。
    prefetchNearbySectionRetrieval(remainingTargets, -1);

    for (const { key, context } of warmups) {
      logs = [...logs, `开始${label}预热（${formatContentPromptWarmupLabel(key)}）：「${displaySectionTitle(context.item, context.parentChapters)}」。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      await runOne(context);
      await pauseIfRequested(`正文生成已在${label}预热后暂停，可导出当前已完成内容，稍后继续。`);
    }

    if (remainingTargets.length) {
      if (warmups.length) {
        await startFanoutAfterWarmup(`${label}分组预热完成，开始按队列处理剩余 ${remainingTargets.length} 个小节，并预取队头附近 1–2 节检索。`);
      }
      logs = [...logs, warmups.length
        ? `开始按队列处理剩余 ${remainingTargets.length} 个小节，并预取队头附近 1–2 节检索。`
        : `${label}无需分组预热，开始按队列处理 ${remainingTargets.length} 个小节，并预取队头附近 1–2 节检索。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      for (let index = 0; index < remainingTargets.length; index += 1) {
        if (isPauseRequested()) {
          throw createContentGenerationPausedError();
        }
        prefetchNearbySectionRetrieval(remainingTargets, index);
        await runOne(remainingTargets[index]);
        await pauseIfRequested(`正文生成已在${label}阶段暂停，可导出当前已完成内容，稍后继续。`);
      }
    }
  }

  function pruneRuntimeContentPlans(): void {
    const leafIds = new Set(leaves.map(({ item }: any) => item.id));
    for (const itemId of Array.from(contentPlans.keys())) {
      if (!leafIds.has(itemId)) {
        contentPlans.delete(itemId);
      }
    }
  }

  async function refreshOutlineState(nextOutline: any[], invalidatedItemIds: Set<string> = new Set()): Promise<Record<string, unknown>> {
    outlineData = { ...outlineData, outline: markHiddenDuplicatesAsMirrors(nextOutline) };
    for (const itemId of invalidatedItemIds) {
      delete sections[itemId];
      delete storedContentPlans[itemId];
      contentPlans.delete(itemId);
    }
    const allRestoredLeaves = collectLeafContexts(outlineData.outline as any[]);
    leaves = allRestoredLeaves.filter(({ item }: any) => isContentGenerationTarget(item, fillFixedFormatNodes));
    sections = createInitialSections(leaves, sections);
    storedContentPlans = pruneContentGenerationPlans(storedContentPlans, leaves);
    pruneRuntimeContentPlans();
    refreshRunLimits(tasksToRun);
    const runtime = syncRuntime();
    technicalPlan = await workspaceStore.updateTechnicalPlan({
      outlineData,
      contentGenerationSections: sections,
      contentGenerationPlans: storedContentPlans,
      contentGenerationRuntime: runtime,
    });
    const saved = technicalPlan;
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, saved as unknown as boolean, {
      outlineData,
      contentRuntime: runtime,
      technicalPlanPatch: {
        contentGenerationSections: sections,
        contentGenerationPlans: storedContentPlans,
        contentGenerationRuntime: runtime,
      },
    });
    return saved;
  }

  function createExpansionCycle(currentWords: number): string[] {
    const candidates = leafWordStats()
      .filter(({ item }: any) => item?.isMirror !== true && isExpandableSection(item))
      .filter(({ item, content }: any) => sections[item.id]?.status === 'success' && String(content || '').trim())
      .sort((a: any, b: any) => a.words - b.words);
    const orderedIds = orderExpansionCandidates(candidates).map(({ item }: any) => item.id);
    syncRuntime({
      expansion_cycle_item_ids: orderedIds,
      expansion_attempted_item_ids: [],
      expansion_cycle_start_words: currentWords,
    });
    return orderedIds;
  }

  function getExpansionCycle(currentWords: number): { cycleIds: string[]; attemptedIds: Set<string> } {
    const expandableIds = new Set(expandableLeaves.map(({ item }: any) => item.id));
    let cycleIds = contentRuntime.expansion_cycle_item_ids.filter((itemId: string) => expandableIds.has(itemId) && sections[itemId]?.status === 'success');
    let attemptedIds = new Set<string>(contentRuntime.expansion_attempted_item_ids);
    if (!cycleIds.length || cycleIds.every((itemId: string) => attemptedIds.has(itemId))) {
      cycleIds = createExpansionCycle(currentWords);
      attemptedIds = new Set<string>(contentRuntime.expansion_attempted_item_ids);
    }
    return { cycleIds, attemptedIds };
  }

  function persistExpansionAttempted(attemptedIds: Set<string>): void {
    syncRuntime({ expansion_attempted_item_ids: Array.from(attemptedIds) });
    schedulePersist();
  }

  function selectNextExpansionContext(cycleIds: string[], attemptedIds: Set<string>): any | null {
    const statsById = new Map(leafWordStats().map((context: any) => [context.item.id, context]));
    let changed = false;
    for (const itemId of cycleIds) {
      if (attemptedIds.has(itemId)) {
        continue;
      }
      const context = statsById.get(itemId);
      if (context && isExpandableSection(context.item) && context.item?.isMirror !== true && sections[itemId]?.status === 'success' && String(context.content || '').trim()) {
        return context;
      }
      attemptedIds.add(itemId);
      changed = true;
    }
    if (changed) {
      persistExpansionAttempted(attemptedIds);
    }
    return null;
  }

  async function runExpansionWorkerPool(startWords: number): Promise<{ currentWords: number; completesCycle: boolean; launchedCount: number }> {
    let currentWords = startWords;
    let reservedGrowth = 0;
    const { cycleIds, attemptedIds } = getExpansionCycle(currentWords);
    let launchedCount = 0;
    let minimumReachedLogged = false;
    let pauseLogged = false;

    await appendDeveloperLog(`扩写工作池启动：并发 ${expansionLimit}，候选 ${cycleIds.filter((itemId: string) => !attemptedIds.has(itemId)).length} 个，当前 ${currentWords}/${minimumWords} 字。`);

    function remainingCandidateCount(): number {
      const statsById = new Map(leafWordStats().map((context: any) => [context.item.id, context]));
      return cycleIds.filter((itemId: string) => {
        const context = statsById.get(itemId);
        return !attemptedIds.has(itemId) && context && sections[itemId]?.status === 'success' && String(context.content || '').trim();
      }).length;
    }

    function takeNextExpansionContext(): any | null {
      const remaining = Math.max(0, minimumWords - countTotalContentWords() - reservedGrowth);
      if (!remaining) return null;
      const context = selectNextExpansionContext(cycleIds, attemptedIds);
      if (!context) {
        return null;
      }
      const headroom = wordControl.strictSectionWords
        ? Math.max(0, wordControl.sectionMaximumWords - context.words) : remaining;
      const growth = Math.min(remaining, headroom, MAX_SECTION_EXPANSION_INCREMENT,
        Math.max(MIN_SECTION_EXPANSION_INCREMENT, Math.ceil(context.words * 0.5)));
      attemptedIds.add(context.item.id);
      persistExpansionAttempted(attemptedIds);
      if (!growth) return takeNextExpansionContext();
      reservedGrowth += growth;
      launchedCount += 1;
      return { ...context, reservedGrowth: growth, expansionTarget: context.words + growth };
    }

    await runWorkerPool({
      limit: expansionLimit,
      shouldStop: () => currentWords >= minimumWords || isPauseRequested(),
      getNextItem() {
        if (currentWords >= minimumWords) {
          if (!minimumReachedLogged) {
            void appendDeveloperLog('扩写已达最低字数，停止调度新请求，等待已发出的请求完成。');
            minimumReachedLogged = true;
          }
          return null;
        }
        if (isPauseRequested()) {
          if (!pauseLogged) {
            void appendDeveloperLog('扩写暂停请求已收到，停止调度新请求，等待已发出的请求完成。');
            pauseLogged = true;
          }
          return null;
        }
        const context = takeNextExpansionContext();
        if (!context) {
          return null;
        }
        return context;
      },
      onItemStart(context: any, activeCount: number) {
        void appendDeveloperLog(`扩写请求发出：${context.item.id} ${context.item.title || '未命名章节'}，在飞 ${activeCount}/${expansionLimit}。`);
      },
      async worker(context: any) {
        try {
          await expandOneSection(context);
          return context.item;
        } catch (error) {
          if (isPauseLikeError(error)) {
            attemptedIds.delete(context.item.id);
            persistExpansionAttempted(attemptedIds);
          }
          throw error;
        } finally {
          reservedGrowth -= context.reservedGrowth;
          currentWords = countTotalContentWords();
        }
      },
      async onItemComplete(_context: any, item: any, activeCount: number) {
        currentWords = countTotalContentWords();
        await appendDeveloperLog(`扩写请求完成：${item.id} ${item.title || '未命名章节'}，当前 ${currentWords}/${minimumWords} 字，在飞 ${activeCount}/${expansionLimit}。`);
        if (currentWords >= minimumWords) {
          if (!minimumReachedLogged) {
            void appendDeveloperLog('扩写已达最低字数，停止调度新请求，等待已发出的请求完成。');
            minimumReachedLogged = true;
          }
        } else if (isPauseRequested()) {
          if (!pauseLogged) {
            void appendDeveloperLog('扩写暂停请求已收到，停止调度新请求，等待已发出的请求完成。');
            pauseLogged = true;
          }
        }
      },
    });

    return {
      currentWords,
      completesCycle: cycleIds.length > 0 && cycleIds.every((itemId: string) => attemptedIds.has(itemId)),
      launchedCount,
    };
  }

  const tenderStructuredExtract = ((storedPlan as Record<string, unknown>).tenderStructuredExtract
    || (technicalPlan as Record<string, unknown>).tenderStructuredExtract) as TenderStructuredExtract | undefined;

  function linkedRequirementsForItem(item: any) {
    if (!tenderStructuredExtract) return [];
    const parents = [];
    return requirementsForSection(
      tenderStructuredExtract,
      String(item?.title || ''),
      [item?.description, ...(Array.isArray(item?.children) ? [] : [])].filter(Boolean).map((value) => String(value)),
    ).map((itemRequirement: TenderRequirementItem) => ({
      id: itemRequirement.id,
      title: itemRequirement.title,
      quote: itemRequirement.quote,
      kind: itemRequirement.kind,
      weight: itemRequirement.weight,
      sourceHeading: itemRequirement.sourceHeading,
    }));
  }

  function sectionEvidenceSources(requirement: ReturnType<typeof deriveSectionFillRequirements>) {
    const knowledgeSelected = Array.isArray(referenceKnowledgeDocumentIds) && referenceKnowledgeDocumentIds.length > 0;
    return {
      tenderMarkdown,
      tenderOriginalMarkdown,
      outlineItems: outlineData.outline,
      knowledgeSelected,
      knowledgeExplicitlySelected: Array.isArray(referenceKnowledgeItemIds) && referenceKnowledgeItemIds.length > 0,
      knowledgeMaterials: knowledgeSelected ? composeKnowledgeMaterials(knowledgeItems, knowledgeContentMap) : [],
      tenderKnowledgeMaterials: tenderKnowledge.materials,
      tenderFormatMarkdown,
      generatedMaterials: (leaves || []).map(({ item: leaf }: any) => ({
        id: leaf?.id,
        title: leaf?.title,
        content: sections?.[leaf?.id]?.content || '',
      })),
      linkedRequirements: requirement.linkedRequirements,
      requirementChunks: (tenderStructuredExtract?.chunks || [])
        .filter((chunk) => chunk.kind === '需求' || chunk.kind === '评分')
        .map((chunk) => ({
          id: chunk.id,
          title: chunk.heading,
          quote: chunk.quote,
          kind: chunk.kind,
          sourceHeading: chunk.heading,
        })),
    };
  }

  async function retrieveEvidenceForLeaf(item: any, parents: any[] = [], sharedKnowledge?: any) {
    const requirement = deriveSectionFillRequirements({
      item,
      parents,
      officialSlots,
      linkedRequirements: linkedRequirementsForItem(item),
    });
    const retrieval = await retrieveSectionEvidenceAsync(requirement, sectionEvidenceSources(requirement), { prisma: ctx.prisma, sharedKnowledge });
    if ((retrieval as any).vectorLog) {
      // 扩写路径同样记录向量/字面来源，便于对照。
    }
    return retrieval;
  }

  async function expandOneSection(context: any): Promise<void> {
    const { item, content, words } = context;
    const targetWords = context.expansionTarget ?? words + Math.min(
      MAX_SECTION_EXPANSION_INCREMENT,
      Math.max(MIN_SECTION_EXPANSION_INCREMENT, Math.ceil(words * 0.5)),
    );
    await adjustOneSectionWords(context, {
      mode: 'expand',
      targetWords,
      label: '扩写',
      enforceDirection: true,
    });
  }

  async function adjustOneSectionWords(context: any, options: {
    mode: 'expand' | 'shrink';
    targetWords: number;
    label: string;
    enforceDirection?: boolean;
    enforceSectionBounds?: boolean;
    enforceTotalBounds?: boolean;
  }): Promise<boolean> {
    const { item } = context;
    if (item?.isMirror === true) {
      logs = [...logs, `${options.label}跳过镜像章节：${item.id} ${item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return false;
    }
    const content = getLeafContentForWords(item);
    const words = countContentWords(content);
    if (!String(content || '').trim() || words <= 0) {
      return false;
    }
    const storedContentPlan = getReusableStoredContentPlan(item.id);
    const contentPlan = contentPlans.get(item.id) || storedContentPlan?.plan || normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
    const selectedFactsText = resolveSelectedFactsText(contentPlan, globalFacts);
    const retrieval = await retrieveEvidenceForLeaf(item, context.parentChapters || []);
    if ((retrieval as any).vectorLog) {
      logs = [...logs, (retrieval as any).vectorLog];
    }
    if ((retrieval as any).knowledgeEmptyLog) {
      logs = [...logs, `知识库检索：${item.id} ${item.title || '未命名章节'} ${(retrieval as any).knowledgeEmptyLog}`];
    }
    const evidenceText = renderSectionEvidenceMarkdown(retrieval);
    logs = [...logs, `开始${options.label}：${item.id} ${item.title || '未命名章节'}（当前 ${words} 字，目标 ${options.targetWords} 字）。`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    const heartbeat = setInterval(() => {
      void updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    }, 5000);
    try {
      let nextContent: string;
      if (options.mode === 'shrink') {
        const result = await aiService.chat({
          messages: [
            { role: 'user', content: `请重写整个小节，将原文压缩到指定字数以内。只返回精简后的完整小节正文，不返回 JSON、解释或章节标题。保留核心承诺、参数、时间、人员及验收要求，删除重复和空泛描述，不得编造事实；只能保留已有正文和填写依据中出现的事实。\n小节：${item.id} ${item.title || ''}\n当前字数：${words}\n字数上限：${options.targetWords}\n请尽量贴近上限，绝对不要超过上限。` },
            { role: 'user', content: `已检索到的填写依据：\n${evidenceText}` },
            { role: 'user', content: `待精简的小节全文：\n${content}` },
          ],
          temperature: 0.3,
          logTitle: `正文${options.label}-${item.id}-${item.title || '未命名章节'}`,
        });
        nextContent = stripRepeatedChapterTitle(normalizeGeneratedMarkdown(String(result || '')), item);
      } else {
        const patch = await aiService.collectJsonResponse({
          messages: buildContentExpansionMessages({
            outlineData,
            context,
            projectOverview,
            selectedFactsText,
            currentContent: content,
            currentWords: words,
            targetWords: options.targetWords,
            hardMaximumWords: Math.min(
              wordControl.strictSectionWords ? wordControl.sectionMaximumWords : Infinity,
              maximumWords > 0 ? Math.max(words, maximumWords - countTotalContentWords() + words) : Infinity,
            ),
            mode: options.mode,
            evidenceText,
          }),
          temperature: 0.7,
          logTitle: `正文${options.label}-${item.id}-${item.title || '未命名章节'}`,
          progressLabel: `正文${options.label}`,
          failureMessage: `模型返回的正文${options.label}结果格式无效`,
          normalizer: normalizeContentExpansionPatch,
          validator: (patch: any) => {
            validateIncrementalExpansion(patch, content);
            insertExpansion(content, patch);
          },
          repairMessagesBuilder: (contextForRepair: any) => [
            ...buildContentExpansionRepairMessages(contextForRepair, content),
            { role: 'user', content: '本次只允许 insert 增量补写。只返回新增段落，不返回或改写已有正文；anchor 使用完整原段落或 end。' },
          ],
        });
        validateIncrementalExpansion(patch, content);
        // Ground only the new text: an expansion must not rewrite existing commitments.
        nextContent = insertExpansion(content, { ...patch, content: groundGeneratedSectionContent(patch.content, retrieval) });
      }
      if (options.mode === 'shrink') nextContent = groundGeneratedSectionContent(nextContent, retrieval);
      await pauseIfRequested('正文生成已在字数调整回写前暂停，本轮结果未写入，继续后将重新执行。');
      nextContent = normalizeForSave(nextContent, item);
      const nextWords = countContentWords(nextContent);
      if (!nextContent.trim() || nextWords <= 0) throw new Error('字数调整不能清空小节正文');
      if (options.mode === 'shrink' && nextWords > options.targetWords) {
        throw new Error(`精简结果 ${nextWords} 字超过预算 ${options.targetWords} 字，保留原正文`);
      }
      if (options.mode === 'expand') {
        // Check live totals immediately before saveSection synchronously updates sections.
        assertExpansionBounds(nextContent,
          wordControl.strictSectionWords ? wordControl.sectionMaximumWords : 0,
          countTotalContentWords() - words,
          options.enforceTotalBounds !== false ? maximumWords : 0);
      }
      if (options.enforceDirection && options.mode === 'expand' && nextWords <= words) {
        throw new Error('字数调整后没有增加');
      }
      if (options.enforceDirection && options.mode === 'shrink' && nextWords >= words) {
        throw new Error('字数调整后没有减少');
      }
      if (options.enforceSectionBounds && wordControl.strictSectionWords && (nextWords < wordControl.sectionMinimumWords || nextWords > wordControl.sectionMaximumWords)) {
        throw new Error('本轮调整会使小节超出强控范围');
      }
      if (options.enforceTotalBounds !== false) {
        const nextTotalWords = countTotalContentWords() - words + nextWords;
        if (maximumWords > 0 && options.mode === 'expand' && nextTotalWords > maximumWords) {
          throw new Error('本轮扩写会使全文超过最多字数');
        }
        if (minimumWords > 0 && options.mode === 'shrink' && nextTotalWords < minimumWords) {
          throw new Error('本轮精简会使全文低于最少字数');
        }
      }
      logs = [...logs, `${options.label}完成：${item.id} ${item.title || '未命名章节'}（${words} -> ${nextWords} 字）。`];
      rememberTouchedItem(item.id);
      await saveSection(item, { status: 'success', content: nextContent, error: undefined }, nextContent, { logs });
      return true;
    } catch (error: any) {
      if (isPauseLikeError(error)) {
        throw error;
      }
      logs = [...logs, `${options.label}失败：${item.id} ${item.title || '未命名章节'}，${error.message || '模型返回无效'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return false;
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function ensureMinimumWords(): Promise<void> {
    if (minimumWords <= 0) {
      return;
    }
    assertAllSectionsGenerated('字数扩写');
    let currentWords = countTotalContentWords();
    logs = [...logs, `最低字数兜底检查：当前总字数 ${currentWords} 字，最低字数 ${minimumWords} 字。`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    if (currentWords >= minimumWords) {
      logs = [...logs, '当前总字数已达到最低字数要求。'];
      return;
    }
    while (currentWords < minimumWords) {
      assertAllSectionsGenerated('字数扩写');
      contentStats.phase = 'expanding';
      contentStats.total_adjustment_mode = 'expand';
      logs = [...logs, `开始正文扩写，当前 ${currentWords}/${minimumWords} 字。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      const expansionResult = await runExpansionWorkerPool(currentWords);
      currentWords = expansionResult.currentWords;
      if (!expansionResult.launchedCount) {
        await pauseIfRequested('正文生成已在扩写阶段暂停，可导出当前已完成内容，稍后继续。');
        throw new Error('没有可扩写的成功正文小节，无法补足最低字数');
      }
      if (expansionResult.completesCycle) {
        const expansionCycleStartWords = Number.isFinite(contentRuntime.expansion_cycle_start_words)
          ? contentRuntime.expansion_cycle_start_words
          : currentWords;
        if (currentWords <= expansionCycleStartWords) {
          const message = `正文扩写已覆盖一轮可选小节，但总字数没有增长，无法继续补足最低字数（当前 ${currentWords}/${minimumWords} 字）。`;
          logs = [...logs, message];
          await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          throw new Error(message);
        }
        syncRuntime({
          expansion_cycle_item_ids: [],
          expansion_attempted_item_ids: [],
          expansion_cycle_start_words: currentWords,
        });
      }
      schedulePersist();
      await pauseIfRequested('正文生成已在扩写阶段暂停，可导出当前已完成内容，稍后继续。');
    }

    logs = [...logs, `最低字数已达成：${currentWords}/${minimumWords} 字，准备进入后续阶段。`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
  }

  function sectionWordAdjustmentTargets(): any[] {
    if (!wordControl.strictSectionWords) return [];
    return leafWordStats()
      .filter(({ item, content }: any) => isExpandableSection(item) && item?.isMirror !== true && sections[item.id]?.status === 'success' && String(content || '').trim())
      .filter(({ words }: any) => words > 0 && (words < wordControl.sectionMinimumWords || words > wordControl.sectionMaximumWords));
  }

  async function runSectionWordAdjustmentsIfNeeded(): Promise<void> {
    if (!wordControl.strictSectionWords) {
      return;
    }
    let targets = sectionWordAdjustmentTargets();
    if (!targets.length) {
      return;
    }
    contentStats.phase = 'expanding';
    contentStats.section_adjustment_total = targets.length;
    contentStats.total_adjustment_mode = '';
    contentStats.section_adjustment_completed = 0;
    logs = [...logs, `开始强控小节字数检查：${targets.length} 个小节需调整，目标 ${wordControl.sectionWords} 字，范围 ${wordControl.sectionMinimumWords}-${wordControl.sectionMaximumWords} 字。`];
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    for (let round = 1; round <= MAX_WORD_ADJUSTMENT_ROUNDS; round += 1) {
      let adjustedThisRound = 0;
      await runItemsWithWorkerPool(targets, expansionLimit, async (context: any) => {
        const currentWords = countContentWords(getLeafContentForWords(context.item));
        if (currentWords <= 0 || (currentWords >= wordControl.sectionMinimumWords && currentWords <= wordControl.sectionMaximumWords)) {
          return;
        }
        const mode = currentWords < wordControl.sectionMinimumWords ? 'expand' : 'shrink';
        contentStats.section_adjustment_item_id = context.item.id;
        contentStats.section_adjustment_round = round;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        const applied = await adjustOneSectionWords(context, {
          mode,
          targetWords: wordControl.sectionWords,
          label: mode === 'expand' ? '小节字数扩写' : '小节字数精简',
          enforceDirection: true,
          enforceSectionBounds: false,
          enforceTotalBounds: !targetItemId,
        });
        if (applied) adjustedThisRound += 1;
        contentStats.section_adjustment_completed += 1;
        await pauseIfRequested('正文生成已在小节字数调整阶段暂停，可导出当前已完成内容，稍后继续。');
      }, isPauseRequested);
      targets = sectionWordAdjustmentTargets();
      if (!targets.length) {
        logs = [...logs, '强控小节字数调整完成。'];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        return;
      }
      if (!adjustedThisRound) {
        logs = [...logs, `强控小节字数仍有 ${targets.length} 个小节未达标，已达到本轮可调整边界，后续建议人工核对。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        return;
      }
    }
    targets = sectionWordAdjustmentTargets();
    if (targets.length) {
      logs = [...logs, `强控小节字数调整结束，仍有 ${targets.length} 个小节需人工核对。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    }
  }

  function totalWordDirection(): { mode: 'expand' | 'shrink'; currentWords: number; targetWords: number } | null {
    const currentWords = countTotalContentWords();
    if (minimumWords > 0 && currentWords < minimumWords) {
      return { mode: 'expand', currentWords, targetWords: minimumWords };
    }
    if (maximumWords > 0 && currentWords > maximumWords) {
      return { mode: 'shrink', currentWords, targetWords: maximumWords };
    }
    return null;
  }

  function selectTotalAdjustmentCandidates(mode: 'expand' | 'shrink'): any[] {
    const candidates = leafWordStats()
      .filter(({ item, content }: any) => isExpandableSection(item) && item?.isMirror !== true && sections[item.id]?.status === 'success' && String(content || '').trim())
      .filter(({ words }: any) => words > 0);
    return mode === 'shrink'
      ? candidates.sort((a: any, b: any) => b.words - a.words)
      : orderExpansionCandidates(candidates);
  }

  async function ensureTotalWordBounds(): Promise<void> {
    if (minimumWords > 0 && countTotalContentWords() < minimumWords) await ensureMinimumWords();
    if (maximumWords <= 0 || countTotalContentWords() <= maximumWords) return;
    contentStats.phase = 'expanding';
    for (let round = 1; round <= MAX_WORD_ADJUSTMENT_ROUNDS; round += 1) {
      const before = countTotalContentWords();
      if (before <= maximumWords) return;
      const candidates = selectTotalAdjustmentCandidates('shrink');
      const editableWords = candidates.reduce((sum: number, entry: any) => sum + entry.words, 0);
      const available = maximumWords - (before - editableWords);
      if (!candidates.length || available < candidates.length) {
        throw new Error(`全文 ${before}/${maximumWords} 字，可编辑小节的预算不足，请提高全文上限或调整保留原文。已有正文已保留。`);
      }
      const ratio = Math.min(0.95, available / editableWords);
      contentStats.total_adjustment_round = round;
      contentStats.total_adjustment_mode = 'shrink';
      contentStats.total_adjustment_target_words = maximumWords;
      contentStats.total_adjustment_total = candidates.length;
      contentStats.total_adjustment_completed = 0;
      contentStats.total_adjustment_failed = 0;
      logs = [...logs, `全文精简第 ${round} 轮：${before}/${maximumWords} 字，并发调整 ${candidates.length} 个小节。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      await runItemsWithWorkerPool(candidates, contentConcurrency, async (context: any) => {
        if (countTotalContentWords() <= maximumWords) return;
        const applied = await adjustOneSectionWords(context, {
          mode: 'shrink', targetWords: Math.max(1, Math.floor(context.words * ratio)),
          label: '全文预算精简', enforceDirection: true, enforceTotalBounds: true,
        });
        contentStats.total_adjustment_completed += 1;
        if (!applied) contentStats.total_adjustment_failed += 1;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }, isPauseRequested);
      await pauseIfRequested();
      if (countTotalContentWords() <= maximumWords) return;
      if (countTotalContentWords() >= before) break;
    }
    throw new Error(`全文精简后仍为 ${countTotalContentWords()}/${maximumWords} 字。已有正文已保留，请重试精简或调整全文上限。`);
  }

  function buildOriginalCoverageAuditTargets(auditTargetItemId = ''): any[] {
    if (!isExpansionWorkflow || !originalPlanSegments.length) {
      return [];
    }
    const normalizedTargetId = String(auditTargetItemId || '').trim();
    const segmentMap = new Map(originalPlanSegments.map((segment: any) => [segment.id, segment]));
    return leaves
      .filter(({ item }: any) => !normalizedTargetId || item.id === normalizedTargetId)
      .map((context: any) => {
        const originalState = getOriginalMaterialRuntimeState(context.item);
        const sources = originalState.originalMaterial.source_ids.map((sourceId: string) => segmentMap.get(sourceId)).filter(Boolean);
        return {
          ...context,
          content: originalState.content,
          originalMaterial: originalState.originalMaterial,
          sources,
          originalState,
        };
      })
      .filter(({ item, originalState, sources }: any) => sections[item.id]?.status === 'success' && originalState.validRestored && !originalState.needsOptimization && sources.length);
  }

  function buildAgentOriginalCoverageSourcesMarkdown(targets: any[]): string {
    const lines = ['# 原方案覆盖来源段', ''];
    for (const target of targets || []) {
      const id = target.item?.id || 'unknown';
      const title = target.item?.title || '未命名章节';
      lines.push(`## ${id} ${title}`);
      lines.push(`章节路径：${formatChapterPath(target)}`);
      lines.push('需要保留的来源段：');
      lines.push(formatOriginalCoverageSources(target.sources) || '未提供');
      lines.push('');
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function buildAgentOriginalCoverageRepairPrompt(): string {
    return `请在当前工作目录中完成原方案覆盖修复，让 technical-plan.md 成为程序可继续解析和回写的最终正文文件。

workspace 文件说明：
- original-coverage-sources.md：每个章节对应需要保留的来源段，是判断原方案核心内容是否已保留的依据。
- technical-plan.md：当前技术方案正文，包含章节标题、section id 和 yibiao-section-start / yibiao-section-end 标记。

任务目标：
检查并修复 technical-plan.md，使各章节正文尽量保留 original-coverage-sources.md 中对应来源段的实质内容。

工作方式由你自行决定。可以搜索、分段读取、建立索引、创建草稿或中间文件，并多轮编辑 technical-plan.md；不需要按固定顺序读取文件，也不需要在单次模型输出中完成全部修复。

最终 technical-plan.md 需要满足：
- 保留所有章节编号、章节标题、HTML 注释标记和 section id。
- 保留原章节结构，不新增、删除或重排章节。
- 正文修改范围限定在 yibiao-section-start 和 yibiao-section-end 标记之间。
- 补回来源段中的实质信息、技术路线、服务承诺、设备参数、人员安排、周期、验收、售后、实施方法等内容；不追求逐字一致。
- 如果来源段与当前正文存在明显冲突，可以保留当前正文，后续会由全文一致性审计或人工核对处理。
- 用户可见正文中不出现"原方案""来源段""用户原文"或类似过程性表述。`;
  }

  async function updateAgentOriginalCoverageProgress(step: number, label: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    contentStats.phase = 'original-auditing';
    contentStats.audit_repair_mode = 'agent';
    contentStats.audit_agent_step_total = 5;
    contentStats.audit_agent_step_completed = Math.max(0, Math.min(5, Number(step) || 0));
    contentStats.audit_agent_step_label = label || '';
    Object.assign(contentStats, extra || {});
    const runtime = syncRuntime({ phase: 'original-auditing' });
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: runtime });
    const saved = technicalPlan;
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, saved as unknown as boolean, { contentRuntime: runtime });
    return saved;
  }

  async function repairOriginalCoverageSection({ target, coverageItems }: any): Promise<{ appliedCount: number; failed: boolean; paused?: boolean; errors?: string[] }> {
    const { item } = target;
    let currentContent = sections[item.id]?.content || '';
    let failures: string[] = [];
    let appliedTotal = 0;
    writeDeveloperLog('original_coverage.repair.section.start', {
      section_id: item.id,
      title: item.title || '未命名章节',
      issue_count: (coverageItems || []).length,
      coverage_items: coverageItems,
      content_metrics: textMetrics(currentContent),
    });

    for (let attempt = 1; attempt <= ORIGINAL_COVERAGE_REPAIR_MAX_ATTEMPTS; attempt += 1) {
      if (isPauseRequested()) {
        writeDeveloperLog('original_coverage.repair.section.paused', {
          section_id: item.id,
          title: item.title || '未命名章节',
          applied_count: appliedTotal,
        });
        return { appliedCount: appliedTotal, failed: false, paused: true };
      }

      try {
        writeDeveloperLog('original_coverage.repair.attempt.start', {
          section_id: item.id,
          title: item.title || '未命名章节',
          attempt,
          max_attempts: ORIGINAL_COVERAGE_REPAIR_MAX_ATTEMPTS,
          previous_failures: failures,
          content_metrics: textMetrics(currentContent),
        });
        const patch = await aiService.collectJsonResponse({
          messages: buildOriginalCoverageRepairMessages({
            target,
            coverageItems,
            currentContent,
            attempt,
            failures,
            tableRequirement,
          } as any),
          temperature: 0.2,
          logTitle: `原方案覆盖修复-${item.id}-${item.title || '未命名章节'}`,
          progressLabel: '原方案覆盖修复',
          failureMessage: '模型返回的原方案覆盖修复结果格式无效',
          normalizer: normalizeContentExpansionPatch,
          validator: validateContentExpansionPatch,
          repairMessagesBuilder: (contextForRepair: any) => buildContentExpansionRepairMessages(contextForRepair, currentContent),
          max_retries: 1,
        });
        writeDeveloperLog('original_coverage.repair.response', {
          section_id: item.id,
          title: item.title || '未命名章节',
          attempt,
          patch,
        });

        const nextContent = applyContentExpansionPatch(currentContent, patch);
        if (normalizeNewlines(nextContent).trim() === normalizeNewlines(currentContent).trim()) {
          failures = ['补写 patch 应用后正文没有变化'];
          writeDeveloperLog('original_coverage.repair.no_change', {
            section_id: item.id,
            title: item.title || '未命名章节',
            attempt,
            patch,
          });
        } else {
          currentContent = nextContent;
          appliedTotal += 1;
          rememberTouchedItem(item.id);
          await saveSection(item, { status: 'success', content: currentContent, error: undefined }, currentContent, { logs });
          writeDeveloperLog('original_coverage.repair.section.saved', {
            section_id: item.id,
            title: item.title || '未命名章节',
            attempt,
            applied_total: appliedTotal,
            content_metrics: textMetrics(currentContent),
          });
          return { appliedCount: appliedTotal, failed: false, paused: false };
        }
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        failures = [error.message || '模型返回无效'];
        writeDeveloperLog('original_coverage.repair.attempt.error', {
          section_id: item.id,
          title: item.title || '未命名章节',
          attempt,
          error: error.message || '模型返回无效',
          stack: error.stack || '',
        });
      }

      logs = [...logs, `原方案覆盖修复第 ${attempt}/${ORIGINAL_COVERAGE_REPAIR_MAX_ATTEMPTS} 次未完成：${item.id} ${item.title || '未命名章节'}，${failures.join('；')}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    }

    writeDeveloperLog('original_coverage.repair.section.done', {
      section_id: item.id,
      title: item.title || '未命名章节',
      applied_count: appliedTotal,
      failed: true,
      errors: failures,
    });
    return { appliedCount: appliedTotal, failed: true, paused: false, errors: failures };
  }

  async function runAgentOriginalCoverageRepairIfEnabled(): Promise<{ ran: boolean; fixedCount: number; failedCount: number; skipped?: boolean; reason?: string }> {
    if (!isExpansionWorkflow) {
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }
    if (!enableOriginalPlanCoverageAudit) {
      writeDeveloperLog('original_coverage.agent.skipped', { reason: 'disabled' });
      logs = [...logs, '原方案覆盖审计未启用，跳过 Agent 覆盖修复阶段。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    const coverageTargets = buildOriginalCoverageAuditTargets('');
    const sectionIndex = buildAgentConsistencySectionIndex(coverageTargets);
    if (!sectionIndex.size) {
      writeDeveloperLog('original_coverage.agent.skipped', { reason: 'no_targets' });
      logs = [...logs, '原方案覆盖 Agent 修复跳过：没有可检查的已还原成功正文小节。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    contentStats.audit_group_total = 0;
    contentStats.audit_group_completed = 0;
    contentStats.audit_conflict_total = 0;
    contentStats.audit_fix_total = 0;
    contentStats.audit_fix_completed = 0;
    contentStats.audit_fix_failed = 0;
    contentStats.audit_agent_changed_sections = 0;
    contentStats.audit_agent_failed_sections = 0;
    logs = [...logs, `开始 Agent 原方案覆盖修复：共 ${sectionIndex.size} 个已还原小节。`];
    writeDeveloperLog('original_coverage.agent.start', {
      section_count: sectionIndex.size,
      sections: coverageTargets.map((target: any) => ({
        id: target.item.id,
        title: target.item.title || '未命名章节',
        source_ids: target.sources.map((segment: any) => segment.id),
        content_metrics: textMetrics(target.content),
      })),
    });

    await updateAgentOriginalCoverageProgress(1, '准备原方案覆盖 Agent 输入文件');
    const files = [
      { path: 'original-coverage-sources.md', content: buildAgentOriginalCoverageSourcesMarkdown(coverageTargets) },
      { path: 'technical-plan.md', content: buildAgentTechnicalPlanMarkdown(sectionIndex) },
    ];
    await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复开始前暂停，本次 Agent 未启动；继续后将重新执行。');

    if (!agentService?.runTask) {
      const failedCount = sectionIndex.size;
      contentStats.audit_agent_failed_sections = failedCount;
      logs = [...logs, `原方案覆盖 Agent 修复无法启动：Agent 服务尚未初始化，${failedCount} 个小节需人工核对。`];
      writeDeveloperLog('original_coverage.agent.unavailable', { failed_count: failedCount });
      await updateAgentOriginalCoverageProgress(5, '原方案覆盖 Agent 不可用', { audit_agent_failed_sections: failedCount });
      return { ran: true, fixedCount: 0, failedCount };
    }

    await updateAgentOriginalCoverageProgress(2, 'Agent 正在检查并补回原方案内容');
    const agentAbortController = new AbortController();
    let pauseWatcher: ReturnType<typeof setInterval> | null = null;
    let pauseLogged = false;
    function abortAgentIfPauseRequested(): void {
      if (!isPauseRequested()) {
        return;
      }
      if (!pauseLogged) {
        pauseLogged = true;
        logs = [...logs, '已请求暂停原方案覆盖 Agent 修复，正在取消本轮 Agent 任务。'];
        void updateAgentOriginalCoverageProgress(0, '正在取消本轮原方案覆盖 Agent 修复，继续后将重新执行');
      }
      if (!agentAbortController.signal.aborted) {
        agentAbortController.abort(createContentGenerationPausedError());
      }
    }
    pauseWatcher = setInterval(abortAgentIfPauseRequested, 1000);

    try {
      abortAgentIfPauseRequested();
      await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复开始前暂停，本次 Agent 未启动；继续后将重新执行。');
      const agentResult = await runAgentTaskWithRecoveredOutput({
        title: '原方案覆盖 Agent 修复',
        prompt: buildAgentOriginalCoverageRepairPrompt(),
        output_file: 'technical-plan.md',
        files,
        timeout_ms: AGENT_AUDIT_IDLE_TIMEOUT_MS,
        max_retries: 1,
        signal: agentAbortController.signal,
        validateOutput: (resultForValidation: any) => {
          const repairedMarkdownForValidation = String(resultForValidation?.output_content || '').trim();
          if (!repairedMarkdownForValidation) {
            throw new Error('Agent 未返回修复后的 technical-plan.md');
          }
          const parsedSectionsForValidation = parseAgentSectionMarkdown(repairedMarkdownForValidation);
          validateAgentConsistencySections(parsedSectionsForValidation, sectionIndex);
          return { section_count: parsedSectionsForValidation.size };
        },
        onActivity: createAgentActivityProgressHandler(updateAgentOriginalCoverageProgress, 2, 'Agent 正在检查并补回原方案内容'),
      }, 'original_coverage.agent');
      if (isAgentBusyResult(agentResult)) {
        logs = [...logs, 'Agent 正在处理其他任务，本轮跳过原方案覆盖 Agent 修复。'];
        writeDeveloperLog('original_coverage.agent.busy', { active_task: agentResult?.active_task || null });
        await updateAgentOriginalCoverageProgress(0, 'Agent 正忙，已跳过原方案覆盖 Agent 修复', {
          audit_agent_changed_sections: 0,
          audit_agent_failed_sections: 0,
        });
        return { ran: false, fixedCount: 0, failedCount: 0, skipped: true, reason: 'busy' };
      }
      await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行。');

      await updateAgentOriginalCoverageProgress(3, '读取 Agent 修复后的正文');
      const repairedMarkdown = String(agentResult?.output_content || '').trim();
      if (!repairedMarkdown) {
        writeDeveloperLog('original_coverage.agent.empty_output', { agent_result: agentResult });
        throw new Error('Agent 未返回修复后的 technical-plan.md');
      }

      await updateAgentOriginalCoverageProgress(4, '解析并校验 Agent 修复结果');
      const parsedSections = parseAgentSectionMarkdown(repairedMarkdown);
      validateAgentConsistencySections(parsedSections, sectionIndex);
      await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行。');

      await updateAgentOriginalCoverageProgress(5, '回写 Agent 修改的小节');
      const applyResult = await applyAgentConsistencySections(parsedSections, sectionIndex, new Set(sectionIndex.keys()));
      contentStats.audit_agent_changed_sections = applyResult.changedCount;
      logs = [...logs, applyResult.changedCount
        ? `原方案覆盖 Agent 修复完成：已回写 ${applyResult.changedCount} 个小节（${applyResult.changedIds.join('、')}）。`
        : '原方案覆盖 Agent 修复完成：未发现需要回写的小节。'];
      writeDeveloperLog('original_coverage.agent.done', {
        changed_count: applyResult.changedCount,
        skipped_count: applyResult.skippedCount,
        changed_ids: applyResult.changedIds,
        agent_task_id: agentResult?.task_id || '',
        agent_session_id: agentResult?.session_id || '',
      });
      await updateAgentOriginalCoverageProgress(5, '原方案覆盖 Agent 修复完成', { audit_agent_changed_sections: applyResult.changedCount });
      return { ran: true, fixedCount: applyResult.changedCount, failedCount: 0 };
    } catch (error: any) {
      if (isPauseRequested() || isPauseLikeError(error)) {
        contentStats.audit_agent_changed_sections = 0;
        contentStats.audit_agent_failed_sections = 0;
        logs = [...logs, '原方案覆盖 Agent 修复已暂停：本轮 Agent 已取消并清理，继续后将重新执行。'];
        writeDeveloperLog('original_coverage.agent.paused', {
          section_count: sectionIndex.size,
          error: error.message || String(error),
        });
        await updateAgentOriginalCoverageProgress(0, '原方案覆盖 Agent 修复已暂停，继续后将重新执行', {
          audit_agent_changed_sections: 0,
          audit_agent_failed_sections: 0,
        });
        await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复阶段暂停，本次 Agent 已取消；继续后将重新执行。');
      }

      const failedCount = sectionIndex.size;
      contentStats.audit_agent_failed_sections = failedCount;
      logs = [...logs, `原方案覆盖 Agent 修复失败：${error.message || '未知错误'}。已保留原正文，${failedCount} 个小节需人工核对，任务将继续进入后续流程。`];
      writeDeveloperLog('original_coverage.agent.failed', {
        failed_count: failedCount,
        ...agentErrorDiagnostics(error),
      });
      await updateAgentOriginalCoverageProgress(contentStats.audit_agent_step_completed || 2, '原方案覆盖 Agent 修复失败', {
        audit_agent_failed_sections: failedCount,
      });
      return { ran: true, fixedCount: 0, failedCount };
    } finally {
      if (pauseWatcher) clearInterval(pauseWatcher);
    }
  }

  async function runOriginalPlanCoverageAuditIfEnabled(options: { targetItemId?: string } = {}): Promise<{ ran: boolean; fixedCount: number; failedCount: number }> {
    if (!isExpansionWorkflow) {
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }
    if (!enableOriginalPlanCoverageAudit) {
      writeDeveloperLog('original_coverage.audit.skipped', { reason: 'disabled' });
      logs = [...logs, '原方案覆盖审计未启用，跳过审计阶段。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    const auditTargets = buildOriginalCoverageAuditTargets(options.targetItemId || targetItemId);
    if (!auditTargets.length) {
      writeDeveloperLog('original_coverage.audit.skipped', { reason: 'no_targets', target_item_id: options.targetItemId || targetItemId || '' });
      logs = [...logs, '原方案覆盖审计跳过：没有可审计的已还原成功正文小节。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    const coverageIssuesBySectionId = new Map<string, any>();
    let issueCount = 0;
    let conflictCount = 0;
    contentStats.phase = 'original-auditing';
    contentStats.audit_repair_mode = 'normal';
    contentStats.audit_group_total = auditTargets.length;
    contentStats.audit_group_completed = 0;
    contentStats.audit_conflict_total = 0;
    contentStats.audit_fix_total = 0;
    contentStats.audit_fix_completed = 0;
    contentStats.audit_fix_failed = 0;
    contentStats.audit_agent_step_total = 0;
    contentStats.audit_agent_step_completed = 0;
    contentStats.audit_agent_step_label = '';
    contentStats.audit_agent_changed_sections = 0;
    contentStats.audit_agent_failed_sections = 0;
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: syncRuntime({ phase: 'original-auditing' }) });
    logs = [...logs, `开始原方案覆盖审计：${auditTargets.length} 个已还原小节，并发 ${contentConcurrency}。`];
    writeDeveloperLog('original_coverage.audit.start', {
      target_item_id: options.targetItemId || targetItemId || '',
      target_count: auditTargets.length,
      concurrency: contentConcurrency,
      targets: auditTargets.map((target: any) => ({
        section_id: target.item.id,
        title: target.item.title || '未命名章节',
        source_ids: target.sources.map((segment: any) => segment.id),
        content_metrics: textMetrics(target.content),
      })),
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    async function auditOriginalCoverageTarget(target: any): Promise<void> {
      const allowedSourceIds = new Set<string>(target.sources.map((segment: any) => String(segment.id || '')).filter(Boolean));
      try {
        writeDeveloperLog('original_coverage.audit.section.start', {
          section_id: target.item.id,
          title: target.item.title || '未命名章节',
          source_ids: [...allowedSourceIds],
        });
        const response = await aiService.collectJsonResponse({
          messages: buildOriginalCoverageAuditMessages({ target }),
          temperature: 0.1,
          logTitle: `原方案覆盖审计-${target.item.id}-${target.item.title || '未命名章节'}`,
          progressLabel: '原方案覆盖审计',
          failureMessage: '模型返回的原方案覆盖审计结果格式无效',
          normalizer: (value: any) => normalizeOriginalCoverageAuditResponse(value, { allowedSourceIds, expectedNodeId: target.item.id }),
          validator: (value: any) => validateOriginalCoverageAuditResponse(value, allowedSourceIds),
          repairMessagesBuilder: (contextForRepair: any) => buildOriginalCoverageAuditJsonRepairMessages(contextForRepair, target),
          max_retries: 1,
        });
        const coverageItems = response.items || [];
        const repairItems = coverageItems.filter((item: any) => ['partial', 'missing'].includes(item.status));
        const conflictItems = coverageItems.filter((item: any) => item.status === 'conflict');
        if (repairItems.length) {
          coverageIssuesBySectionId.set(target.item.id, { target, coverageItems: repairItems });
        }
        issueCount += repairItems.length + conflictItems.length;
        conflictCount += conflictItems.length;
        contentStats.audit_conflict_total = issueCount;
        logs = [...logs, `原方案覆盖审计完成：${target.item.id} ${target.item.title || '未命名章节'}，需补写 ${repairItems.length} 段，冲突 ${conflictItems.length} 段。`];
        writeDeveloperLog('original_coverage.audit.section.success', {
          section_id: target.item.id,
          title: target.item.title || '未命名章节',
          items: coverageItems,
          repair_count: repairItems.length,
          conflict_count: conflictItems.length,
        });
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        logs = [...logs, `原方案覆盖审计失败：${target.item.id} ${target.item.title || '未命名章节'}，${error.message || '模型返回无效'}，已跳过该小节。`];
        writeDeveloperLog('original_coverage.audit.section.error', {
          section_id: target.item.id,
          title: target.item.title || '未命名章节',
          error: error.message || '模型返回无效',
          stack: error.stack || '',
        });
      } finally {
        contentStats.audit_group_completed += 1;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }
    }

    if (auditTargets.length > 1) {
      const [warmupTarget, ...remainingTargets] = auditTargets;
      logs = [...logs, `开始原方案覆盖审计预热：${warmupTarget.item.id} ${warmupTarget.item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      await auditOriginalCoverageTarget(warmupTarget);
      await pauseIfRequested('正文生成已在原方案覆盖审计预热后暂停，可导出当前已完成内容，稍后继续。');

      if (remainingTargets.length) {
        await startFanoutAfterWarmup(`原方案覆盖审计预热完成，开始并发审计剩余 ${remainingTargets.length} 个小节。`);
        logs = [...logs, `开始并发审计剩余 ${remainingTargets.length} 个小节。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        await runItemsWithWorkerPool(remainingTargets, contentConcurrency, auditOriginalCoverageTarget, isPauseRequested);
      }
    } else {
      await runItemsWithWorkerPool(auditTargets, contentConcurrency, auditOriginalCoverageTarget, isPauseRequested);
    }

    await pauseIfRequested('正文生成已在原方案覆盖审计阶段暂停，可导出当前已完成内容，稍后继续。');

    const repairTargets = Array.from(coverageIssuesBySectionId.values());
    contentStats.audit_fix_total = repairTargets.length;
    contentStats.audit_fix_completed = 0;
    contentStats.audit_fix_failed = 0;
    logs = [...logs, repairTargets.length
      ? `原方案覆盖审计发现 ${repairTargets.length} 个小节需要补写，开始局部修复。${conflictCount ? `另有 ${conflictCount} 个来源段存在冲突，保留给一致性审计或人工核对。` : ''}`
      : `原方案覆盖审计未发现需要自动补写的来源段。${conflictCount ? `发现 ${conflictCount} 个冲突来源段，保留给一致性审计或人工核对。` : ''}`];
    writeDeveloperLog('original_coverage.repair.start', {
      target_count: repairTargets.length,
      conflict_count: conflictCount,
      issue_count: issueCount,
      concurrency: contentConcurrency,
      targets: repairTargets.map(({ target, coverageItems }: any) => ({
        section_id: target.item.id,
        title: target.item.title || '未命名章节',
        coverage_items: coverageItems,
      })),
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    if (!repairTargets.length) {
      writeDeveloperLog('original_coverage.audit.done', { fixed_count: 0, failed_count: 0, repair_target_count: 0, conflict_count: conflictCount });
      return { ran: true, fixedCount: 0, failedCount: 0 };
    }

    let fixedCount = 0;
    async function repairOriginalCoverageTarget(target: any): Promise<void> {
      const item = target.target.item;
      try {
        const result = await repairOriginalCoverageSection(target);
        if (result.appliedCount > 0) {
          fixedCount += 1;
          logs = [...logs, `原方案覆盖修复完成：${item.id} ${item.title || '未命名章节'}，应用 ${result.appliedCount} 个局部补写。`];
        }
        if (result.failed) {
          contentStats.audit_fix_failed += 1;
          logs = [...logs, `原方案覆盖修复需人工核对：${item.id} ${item.title || '未命名章节'}，${(result.errors || []).join('；') || '未能应用补写 patch'}。`];
        }
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        contentStats.audit_fix_failed += 1;
        logs = [...logs, `原方案覆盖修复失败：${item.id} ${item.title || '未命名章节'}，${error.message || '模型返回无效'}。`];
      } finally {
        contentStats.audit_fix_completed += 1;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }
    }

    if (repairTargets.length > 1) {
      const [warmupTarget, ...remainingTargets] = repairTargets;
      logs = [...logs, `开始原方案覆盖修复预热：${warmupTarget.target.item.id} ${warmupTarget.target.item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      await repairOriginalCoverageTarget(warmupTarget);
      await pauseIfRequested('正文生成已在原方案覆盖修复预热后暂停，可导出当前已完成内容，稍后继续。');

      if (remainingTargets.length) {
        await startFanoutAfterWarmup(`原方案覆盖修复预热完成，开始并发修复剩余 ${remainingTargets.length} 个小节。`);
        logs = [...logs, `开始并发修复剩余 ${remainingTargets.length} 个小节。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        await runItemsWithWorkerPool(remainingTargets, contentConcurrency, repairOriginalCoverageTarget, isPauseRequested);
      }
    } else {
      await runItemsWithWorkerPool(repairTargets, contentConcurrency, repairOriginalCoverageTarget, isPauseRequested);
    }

    await pauseIfRequested('正文生成已在原方案覆盖修复阶段暂停，可导出当前已完成内容，稍后继续。');

    logs = [...logs, `原方案覆盖审计完成：发现 ${repairTargets.length} 个需补写小节，成功修复 ${fixedCount} 个，${contentStats.audit_fix_failed} 个需人工核对。`];
    writeDeveloperLog('original_coverage.audit.done', {
      repair_target_count: repairTargets.length,
      fixed_count: fixedCount,
      failed_count: contentStats.audit_fix_failed,
      conflict_count: conflictCount,
      issue_count: issueCount,
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    return { ran: true, fixedCount, failedCount: contentStats.audit_fix_failed };
  }

  function buildConsistencyAuditTargets(auditTargetItemId = ''): any[] {
    const normalizedTargetId = String(auditTargetItemId || '').trim();
    return leaves
      .filter(({ item }: any) => !isTemplateFillNode(item) && (!normalizedTargetId || item.id === normalizedTargetId))
      .map((context: any) => {
        const content = sections[context.item.id]?.content || '';
        return {
          ...context,
          content,
          words: countContentWords(content),
        };
      })
      .filter(({ item, content }: any) => sections[item.id]?.status === 'success' && String(content || '').trim());
  }

  function buildConsistencyAuditGroups(targets: any[]): any[] {
    const totalWords = (targets || []).reduce((sum: number, item: any) => sum + item.words, 0);
    if (!targets?.length) {
      return [];
    }

    let groupCount = 1;
    if (totalWords > CONSISTENCY_AUDIT_GROUP_WORD_LIMIT) {
      groupCount = 2;
      while (totalWords / groupCount > CONSISTENCY_AUDIT_GROUP_WORD_LIMIT) {
        groupCount += 1;
      }
    }
    const targetWords = Math.max(1, Math.ceil(totalWords / groupCount));
    const groups: any[] = [];
    let current = { index: 1, items: [] as any[], words: 0, targetWords };

    for (const target of targets) {
      if (current.items.length && current.words + target.words > targetWords && groups.length < groupCount - 1) {
        groups.push(current);
        current = { index: groups.length + 1, items: [], words: 0, targetWords };
      }
      current.items.push(target);
      current.words += target.words;
    }
    if (current.items.length) {
      groups.push(current);
    }
    return groups.map((group, index) => ({ ...group, index: index + 1, total: groups.length, totalWords }));
  }

  function buildAgentConsistencySectionIndex(targets: any[]): Map<string, any> {
    const index = new Map<string, any>();
    for (const context of targets || []) {
      const id = String(context.item?.id || '').trim();
      const content = String(context.content || '').trim();
      if (!id || !content) {
        continue;
      }
      index.set(id, {
        ...context,
        originalContent: content,
        originalHash: textHash(content),
      });
    }
    return index;
  }

  function renderAgentTechnicalPlanOutline(items: any[], sectionIndex: Map<string, any>, level = 1, lines: string[] = []): string[] {
    for (const item of items || []) {
      const id = String(item?.id || '').trim();
      const title = singleLine(item?.title || '未命名章节');
      const headingLevel = Math.min(level + 1, 6);
      lines.push(`${'#'.repeat(headingLevel)} ${id ? `${id} ` : ''}${title}`.trim());

      if (item?.children?.length) {
        renderAgentTechnicalPlanOutline(item.children, sectionIndex, level + 1, lines);
        continue;
      }

      const section = sectionIndex.get(id);
      if (!section) {
        continue;
      }
      lines.push(`<!-- yibiao-section-start id="${escapeSectionAttribute(id)}" title="${escapeSectionAttribute(title)}" -->`);
      lines.push(section.originalContent);
      lines.push(`<!-- yibiao-section-end id="${escapeSectionAttribute(id)}" -->`);
    }
    return lines;
  }

  function buildAgentTechnicalPlanMarkdown(sectionIndex: Map<string, any>): string {
    const lines = ['# 技术方案正文', ''];
    renderAgentTechnicalPlanOutline(outlineData.outline || [], sectionIndex, 1, lines);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function buildAgentGlobalFactsMarkdown(): string {
    return [
      '# 全局事实变量',
      globalFactsText || '未提供',
      '# Step02 关键解析结果',
      bidAnalysisFactsText || '未提供',
    ].join('\n\n');
  }

  function buildAgentConsistencyRepairPrompt(): string {
    return `请在当前工作目录中完成全文一致性修复，让 technical-plan.md 成为程序可继续解析和回写的最终正文文件。

workspace 文件说明：
- global-facts.md：全局事实变量、Step02 关键解析结果和需要保持一致的项目信息。
- technical-plan.md：当前技术方案正文全文，包含章节标题、section id 和 yibiao-section-start / yibiao-section-end 标记。

任务目标：
审计并修复 technical-plan.md，使正文不与 global-facts.md 中的全局事实变量冲突，并尽量消除正文前后矛盾。

工作方式由你自行决定。可以搜索、分段读取、建立索引、创建草稿或中间文件，并多轮编辑 technical-plan.md；不需要按固定顺序读取文件，也不需要在单次模型输出中完成全部修复。

最终 technical-plan.md 需要满足：
- 保留所有章节编号、章节标题、HTML 注释标记和 section id。
- 保留原章节结构，不新增、删除或重排章节。
- 正文修改范围限定在 yibiao-section-start 和 yibiao-section-end 标记之间。
- 修复事实冲突、前后矛盾、同一信息多处表达不一致等问题。
- 优先以 global-facts.md 中的事实变量和关键项目信息为准。`;
  }

  async function updateAgentConsistencyProgress(step: number, label: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    contentStats.phase = 'auditing';
    contentStats.audit_repair_mode = 'agent';
    contentStats.audit_agent_step_total = 5;
    contentStats.audit_agent_step_completed = Math.max(0, Math.min(5, Number(step) || 0));
    contentStats.audit_agent_step_label = label || '';
    Object.assign(contentStats, extra || {});
    const runtime = syncRuntime({ phase: 'auditing' });
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: runtime });
    const saved = technicalPlan;
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, saved as unknown as boolean, { contentRuntime: runtime });
    return saved;
  }

  function validateAgentConsistencySections(parsedSections: Map<string, string>, sectionIndex: Map<string, any>): void {
    for (const id of parsedSections.keys()) {
      if (!sectionIndex.has(id)) {
        throw new Error(`Agent 输出包含未知小节：${id}`);
      }
    }
    for (const [id, section] of sectionIndex.entries()) {
      if (!parsedSections.has(id)) {
        throw new Error(`Agent 输出缺少小节：${id}`);
      }
      const nextContent = String(parsedSections.get(id) || '').trim();
      if (String(section.originalContent || '').trim() && !nextContent) {
        throw new Error(`Agent 输出把非空小节改为空：${id}`);
      }
    }
  }

  async function applyAgentConsistencySections(parsedSections: Map<string, string>, sectionIndex: Map<string, any>, writableIds: Set<string>): Promise<{ changedCount: number; skippedCount: number; changedIds: string[] }> {
    let changedCount = 0;
    let skippedCount = 0;
    const changedIds: string[] = [];
    for (const [id, section] of sectionIndex.entries()) {
      if (writableIds instanceof Set && !writableIds.has(id)) {
        skippedCount += 1;
        continue;
      }
      const nextContent = String(parsedSections.get(id) || '').trim();
      const currentContent = String(section.originalContent || '').trim();
      if (normalizeNewlines(nextContent).trim() === normalizeNewlines(currentContent).trim()) {
        skippedCount += 1;
        continue;
      }
      changedCount += 1;
      changedIds.push(id);
      rememberTouchedItem(id);
      await saveSection(section.item, { status: 'success', content: nextContent, error: undefined }, nextContent, { logs });
    }
    return { changedCount, skippedCount, changedIds };
  }

  async function runAgentConsistencyRepairIfEnabled(options: { targetItemId?: string } = {}): Promise<{ ran: boolean; fixedCount: number; failedCount: number; skipped?: boolean; reason?: string }> {
    if (!enableConsistencyAudit) {
      writeDeveloperLog('consistency.agent.skipped', { reason: 'disabled' });
      logs = [...logs, '全文一致性审计未启用，跳过 Agent 一致性修复阶段。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }
    if (!agentService?.runTask) {
      throw new Error('Agent 服务尚未初始化，无法执行 Agent 一致性修复');
    }

    const allTargets = buildConsistencyAuditTargets('');
    const sectionIndex = buildAgentConsistencySectionIndex(allTargets);
    if (!sectionIndex.size) {
      writeDeveloperLog('consistency.agent.skipped', { reason: 'no_targets', target_item_id: options.targetItemId || targetItemId || '' });
      logs = [...logs, 'Agent 一致性修复跳过：没有可审计的成功正文小节。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    const normalizedTargetId = String(options.targetItemId || targetItemId || '').trim();
    const writableIds = normalizedTargetId ? new Set([normalizedTargetId]) : new Set(sectionIndex.keys());
    if (normalizedTargetId && !sectionIndex.has(normalizedTargetId)) {
      logs = [...logs, `Agent 一致性修复跳过：目标小节 ${normalizedTargetId} 当前没有成功正文。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    contentStats.audit_group_total = 0;
    contentStats.audit_group_completed = 0;
    contentStats.audit_conflict_total = 0;
    contentStats.audit_fix_total = 0;
    contentStats.audit_fix_completed = 0;
    contentStats.audit_fix_failed = 0;
    contentStats.audit_agent_changed_sections = 0;
    contentStats.audit_agent_failed_sections = 0;
    logs = [...logs, `开始 Agent 全文一致性修复：共 ${sectionIndex.size} 个正文小节${normalizedTargetId ? `，仅回写目标小节 ${normalizedTargetId}` : ''}。`];
    writeDeveloperLog('consistency.agent.start', {
      target_item_id: normalizedTargetId,
      section_count: sectionIndex.size,
      writable_ids: [...writableIds],
      sections: Array.from(sectionIndex.values()).map((section: any) => ({
        id: section.item.id,
        title: section.item.title || '未命名章节',
        content_metrics: textMetrics(section.originalContent),
      })),
    });

    await updateAgentConsistencyProgress(1, '准备 Agent 输入文件');
    const files = [
      { path: 'global-facts.md', content: buildAgentGlobalFactsMarkdown() },
      { path: 'technical-plan.md', content: buildAgentTechnicalPlanMarkdown(sectionIndex) },
    ];
    await pauseIfRequested('正文生成已在 Agent 全文一致性修复开始前暂停，本次 Agent 未启动；继续后将重新执行 Agent 修复。');

    await updateAgentConsistencyProgress(2, 'Agent 正在审计并修复全文');
    const agentAbortController = new AbortController();
    let pauseWatcher: ReturnType<typeof setInterval> | null = null;
    let pauseLogged = false;
    function abortAgentIfPauseRequested(): void {
      if (!isPauseRequested()) {
        return;
      }
      if (!pauseLogged) {
        pauseLogged = true;
        logs = [...logs, '已请求暂停 Agent 一致性修复，正在取消本轮 Agent 任务。'];
        void updateAgentConsistencyProgress(0, '正在取消本轮 Agent 修复，继续后将重新执行');
      }
      if (!agentAbortController.signal.aborted) {
        agentAbortController.abort(createContentGenerationPausedError());
      }
    }
    pauseWatcher = setInterval(abortAgentIfPauseRequested, 1000);

    try {
      abortAgentIfPauseRequested();
      await pauseIfRequested('正文生成已在 Agent 全文一致性修复开始前暂停，本次 Agent 未启动；继续后将重新执行 Agent 修复。');
      const agentResult = await runAgentTaskWithRecoveredOutput({
        title: '全文一致性 Agent 修复',
        prompt: buildAgentConsistencyRepairPrompt(),
        output_file: 'technical-plan.md',
        files,
        timeout_ms: AGENT_AUDIT_IDLE_TIMEOUT_MS,
        max_retries: 1,
        signal: agentAbortController.signal,
        validateOutput: (resultForValidation: any) => {
          const repairedMarkdownForValidation = String(resultForValidation?.output_content || '').trim();
          if (!repairedMarkdownForValidation) {
            throw new Error('Agent 未返回修复后的 technical-plan.md');
          }
          const parsedSectionsForValidation = parseAgentSectionMarkdown(repairedMarkdownForValidation);
          validateAgentConsistencySections(parsedSectionsForValidation, sectionIndex);
          return { section_count: parsedSectionsForValidation.size };
        },
        onActivity: createAgentActivityProgressHandler(updateAgentConsistencyProgress, 2, 'Agent 正在审计并修复全文'),
      }, 'consistency.agent');
      if (isAgentBusyResult(agentResult)) {
        logs = [...logs, 'Agent 正在处理其他任务，本轮跳过 Agent 一致性修复。'];
        writeDeveloperLog('consistency.agent.busy', { active_task: agentResult?.active_task || null });
        await updateAgentConsistencyProgress(0, 'Agent 正忙，已跳过本轮 Agent 修复', {
          audit_agent_changed_sections: 0,
          audit_agent_failed_sections: 0,
        });
        return { ran: false, fixedCount: 0, failedCount: 0, skipped: true, reason: 'busy' };
      }
      await pauseIfRequested('正文生成已在 Agent 全文一致性修复结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行 Agent 修复。');

      await updateAgentConsistencyProgress(3, '读取 Agent 修复后的全文');
      const repairedMarkdown = String(agentResult?.output_content || '').trim();
      if (!repairedMarkdown) {
        writeDeveloperLog('consistency.agent.empty_output', { agent_result: agentResult });
        throw new Error('Agent 未返回修复后的 technical-plan.md');
      }

      await updateAgentConsistencyProgress(4, '解析并校验 Agent 修复结果');
      const parsedSections = parseAgentSectionMarkdown(repairedMarkdown);
      validateAgentConsistencySections(parsedSections, sectionIndex);
      await pauseIfRequested('正文生成已在 Agent 全文一致性修复结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行 Agent 修复。');

      await updateAgentConsistencyProgress(5, '回写 Agent 修改的小节');
      const applyResult = await applyAgentConsistencySections(parsedSections, sectionIndex, writableIds);
      contentStats.audit_agent_changed_sections = applyResult.changedCount;
      logs = [...logs, applyResult.changedCount
        ? `Agent 一致性修复完成：已回写 ${applyResult.changedCount} 个小节（${applyResult.changedIds.join('、')}）。`
        : 'Agent 一致性修复完成：未发现需要回写的小节。'];
      writeDeveloperLog('consistency.agent.done', {
        changed_count: applyResult.changedCount,
        skipped_count: applyResult.skippedCount,
        changed_ids: applyResult.changedIds,
        agent_task_id: agentResult?.task_id || '',
        agent_session_id: agentResult?.session_id || '',
      });
      await updateAgentConsistencyProgress(5, 'Agent 一致性修复完成', { audit_agent_changed_sections: applyResult.changedCount });
      return { ran: true, fixedCount: applyResult.changedCount, failedCount: 0 };
    } catch (error: any) {
      if (isPauseRequested() || isPauseLikeError(error)) {
        contentStats.audit_agent_changed_sections = 0;
        contentStats.audit_agent_failed_sections = 0;
        logs = [...logs, 'Agent 一致性修复已暂停：本轮 Agent 已取消并清理，继续后将重新执行。'];
        writeDeveloperLog('consistency.agent.paused', {
          target_item_id: normalizedTargetId,
          section_count: sectionIndex.size,
          error: error.message || String(error),
        });
        await updateAgentConsistencyProgress(0, 'Agent 修复已暂停，继续后将重新执行', {
          audit_agent_changed_sections: 0,
          audit_agent_failed_sections: 0,
        });
        await pauseIfRequested('正文生成已在 Agent 全文一致性修复阶段暂停，本次 Agent 已取消；继续后将重新执行 Agent 修复。');
      }
      const failedCount = normalizedTargetId ? 1 : sectionIndex.size;
      contentStats.audit_agent_failed_sections = failedCount;
      logs = [...logs, `Agent 一致性修复失败：${error.message || '未知错误'}。已保留原正文，跳过本轮 Agent 修复并继续后续流程。`];
      writeDeveloperLog('consistency.agent.failed', {
        target_item_id: normalizedTargetId,
        failed_count: failedCount,
        ...agentErrorDiagnostics(error),
      });
      await updateAgentConsistencyProgress(contentStats.audit_agent_step_completed || 2, 'Agent 一致性修复失败', {
        audit_agent_failed_sections: failedCount,
      });
      return { ran: false, fixedCount: 0, failedCount, skipped: true, reason: 'agent-failed' };
    } finally {
      if (pauseWatcher) clearInterval(pauseWatcher);
    }
  }

  async function repairConsistencySection({ context, conflicts }: any): Promise<{ appliedCount: number; failed: boolean; paused?: boolean; errors?: string[] }> {
    const { item } = context;
    let currentContent = sections[item.id]?.content || '';
    let failures: string[] = [];
    let appliedTotal = 0;
    writeDeveloperLog('consistency.repair.section.start', {
      section_id: item.id,
      title: item.title || '未命名章节',
      conflict_count: (conflicts || []).length,
      conflicts,
      content_metrics: textMetrics(currentContent),
    });

    for (let attempt = 1; attempt <= CONSISTENCY_REPAIR_MAX_ATTEMPTS; attempt += 1) {
      if (isPauseRequested()) {
        writeDeveloperLog('consistency.repair.section.paused', {
          section_id: item.id,
          title: item.title || '未命名章节',
          applied_count: appliedTotal,
        });
        return { appliedCount: appliedTotal, failed: false, paused: true };
      }

      try {
        writeDeveloperLog('consistency.repair.attempt.start', {
          section_id: item.id,
          title: item.title || '未命名章节',
          attempt,
          max_attempts: CONSISTENCY_REPAIR_MAX_ATTEMPTS,
          previous_failures: failures,
          content_metrics: textMetrics(currentContent),
        });
        const response = await aiService.collectJsonResponse({
          messages: buildConsistencyRepairMessages({
            context,
            conflicts,
            globalFactsText,
            bidAnalysisFactsText,
            currentContent,
            attempt,
            failures,
            tableRequirement,
          }),
          temperature: 0.1,
          logTitle: `一致性修复-${item.id}-${item.title || '未命名章节'}`,
          progressLabel: '正文一致性修复',
          failureMessage: '模型返回的正文一致性修复结果格式无效',
          normalizer: (value: any) => normalizeConsistencyRepairResponse(value, item.id),
          validator: validateConsistencyRepairResponse,
          repairMessagesBuilder: (contextForRepair: any) => buildConsistencyRepairJsonRepairMessages(contextForRepair, item.id),
          max_retries: 1,
        });
        writeDeveloperLog('consistency.repair.response', {
          section_id: item.id,
          title: item.title || '未命名章节',
          attempt,
          patch_count: response.patches.length,
          patches: response.patches,
        });

        if (!response.patches.length) {
          failures = ['模型未返回可应用的 patches'];
          writeDeveloperLog('consistency.repair.no_patches', {
            section_id: item.id,
            title: item.title || '未命名章节',
            attempt,
          });
        } else {
          const result = applyConsistencyRepairPatches(currentContent, response.patches);
          writeDeveloperLog('consistency.repair.apply_result', {
            section_id: item.id,
            title: item.title || '未命名章节',
            attempt,
            applied_count: result.appliedCount,
            errors: result.errors,
            patch_results: result.patchResults,
          });
          if (result.appliedCount > 0) {
            currentContent = result.content;
            appliedTotal += result.appliedCount;
            rememberTouchedItem(item.id);
            await saveSection(item, { status: 'success', content: currentContent, error: undefined }, currentContent, { logs });
            writeDeveloperLog('consistency.repair.section.saved', {
              section_id: item.id,
              title: item.title || '未命名章节',
              attempt,
              applied_total: appliedTotal,
              content_metrics: textMetrics(currentContent),
            });
          }
          if (!result.errors.length) {
            writeDeveloperLog('consistency.repair.section.done', {
              section_id: item.id,
              title: item.title || '未命名章节',
              applied_count: appliedTotal,
              failed: false,
            });
            return { appliedCount: appliedTotal, failed: false, paused: false };
          }
          failures = result.errors;
        }
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        failures = [error.message || '模型返回无效'];
        writeDeveloperLog('consistency.repair.attempt.error', {
          section_id: item.id,
          title: item.title || '未命名章节',
          attempt,
          error: error.message || '模型返回无效',
          stack: error.stack || '',
        });
      }

      logs = [...logs, `一致性修复第 ${attempt}/${CONSISTENCY_REPAIR_MAX_ATTEMPTS} 次未完成：${item.id} ${item.title || '未命名章节'}，${failures.join('；')}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    }

    writeDeveloperLog('consistency.repair.section.done', {
      section_id: item.id,
      title: item.title || '未命名章节',
      applied_count: appliedTotal,
      failed: true,
      errors: failures,
    });
    return { appliedCount: appliedTotal, failed: true, paused: false, errors: failures };
  }

  async function runConsistencyAuditIfEnabled(options: { targetItemId?: string } = {}): Promise<{ ran: boolean; fixedCount: number; failedCount: number }> {
    if (!enableConsistencyAudit) {
      writeDeveloperLog('consistency.audit.skipped', { reason: 'disabled' });
      logs = [...logs, '全文一致性审计未启用，跳过审计阶段。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    const auditTargets = buildConsistencyAuditTargets(options.targetItemId || targetItemId);
    if (!auditTargets.length) {
      writeDeveloperLog('consistency.audit.skipped', { reason: 'no_targets', target_item_id: options.targetItemId || targetItemId || '' });
      logs = [...logs, '全文一致性审计跳过：没有可审计的成功正文小节。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: false, fixedCount: 0, failedCount: 0 };
    }

    const auditGroups = buildConsistencyAuditGroups(auditTargets);
    const targetById = new Map(auditTargets.map((context: any) => [context.item.id, context]));
    const conflictsBySectionId = new Map<string, any[]>();

    contentStats.phase = 'auditing';
    contentStats.audit_repair_mode = 'normal';
    contentStats.audit_group_total = auditGroups.length;
    contentStats.audit_group_completed = 0;
    contentStats.audit_conflict_total = 0;
    contentStats.audit_fix_total = 0;
    contentStats.audit_fix_completed = 0;
    contentStats.audit_fix_failed = 0;
    contentStats.audit_agent_step_total = 0;
    contentStats.audit_agent_step_completed = 0;
    contentStats.audit_agent_step_label = '';
    contentStats.audit_agent_changed_sections = 0;
    contentStats.audit_agent_failed_sections = 0;
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: syncRuntime({ phase: 'auditing' }) });
    logs = [...logs, `开始全文一致性审计：${auditTargets.length} 个小节，拆分为 ${auditGroups.length} 组，并发 ${contentConcurrency}。`];
    writeDeveloperLog('consistency.audit.start', {
      target_item_id: options.targetItemId || targetItemId || '',
      target_count: auditTargets.length,
      group_count: auditGroups.length,
      concurrency: contentConcurrency,
      group_word_limit: CONSISTENCY_AUDIT_GROUP_WORD_LIMIT,
      groups: auditGroups.map((group: any) => ({
        index: group.index,
        total: group.total,
        words: group.words,
        target_words: group.targetWords,
        total_words: group.totalWords,
        sections: group.items.map(({ item, words, content }: any) => ({
          id: item.id,
          title: item.title || '未命名章节',
          words,
          content_metrics: textMetrics(content),
        })),
      })),
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    async function auditConsistencyGroup(group: any): Promise<void> {
      const allowedIds = new Set<string>(group.items.map(({ item }: any) => String(item.id || '')).filter(Boolean));
      try {
        writeDeveloperLog('consistency.audit.group.start', {
          index: group.index,
          total: group.total,
          words: group.words,
          allowed_ids: [...allowedIds],
        });
        const response = await aiService.collectJsonResponse({
          messages: buildConsistencyAuditMessages({ group, globalFactsText, bidAnalysisFactsText, bidderName: projectBidderName }),
          temperature: 0.1,
          logTitle: `一致性审计-${group.index}-${group.total}`,
          progressLabel: '全文一致性审计',
          failureMessage: '模型返回的一致性审计结果格式无效',
          normalizer: (value: any) => normalizeConsistencyAuditResponse(value, allowedIds),
          validator: validateConsistencyAuditResponse,
          repairMessagesBuilder: (contextForRepair: any) => buildConsistencyAuditRepairMessages(contextForRepair, allowedIds),
          max_retries: 1,
        });

        for (const conflict of response.conflicts) {
          const list = conflictsBySectionId.get(conflict.section_id) || [];
          list.push(conflict);
          conflictsBySectionId.set(conflict.section_id, list);
        }
        contentStats.audit_conflict_total = conflictsBySectionId.size;
        logs = [...logs, `一致性审计完成：第 ${group.index}/${group.total} 组，发现 ${response.conflicts.length} 条冲突，累计 ${conflictsBySectionId.size} 个冲突小节。`];
        writeDeveloperLog('consistency.audit.group.success', {
          index: group.index,
          total: group.total,
          conflict_count: response.conflicts.length,
          conflicts: response.conflicts,
          conflict_section_count: conflictsBySectionId.size,
        });
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        logs = [...logs, `一致性审计失败：第 ${group.index}/${group.total} 组，${error.message || '模型返回无效'}，已跳过该组。`];
        writeDeveloperLog('consistency.audit.group.error', {
          index: group.index,
          total: group.total,
          error: error.message || '模型返回无效',
          stack: error.stack || '',
        });
      } finally {
        contentStats.audit_group_completed += 1;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }
    }

    if (auditGroups.length > 1) {
      const [warmupGroup, ...remainingGroups] = auditGroups;
      logs = [...logs, `开始全文一致性审计预热：第 ${warmupGroup.index}/${warmupGroup.total} 组。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      await auditConsistencyGroup(warmupGroup);
      await pauseIfRequested('正文生成已在一致性审计预热后暂停，可导出当前已完成内容，稍后继续。');

      if (remainingGroups.length) {
        await startFanoutAfterWarmup(`全文一致性审计预热完成，开始并发审计剩余 ${remainingGroups.length} 组。`);
        logs = [...logs, `开始并发审计剩余 ${remainingGroups.length} 组。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        await runItemsWithWorkerPool(remainingGroups, contentConcurrency, auditConsistencyGroup, isPauseRequested);
      }
    } else {
      await runItemsWithWorkerPool(auditGroups, contentConcurrency, auditConsistencyGroup, isPauseRequested);
    }

    await pauseIfRequested('正文生成已在一致性审计阶段暂停，可导出当前已完成内容，稍后继续。');

    const repairTargets = Array.from(conflictsBySectionId.entries())
      .map(([sectionId, conflicts]) => ({ context: targetById.get(sectionId), conflicts }))
      .filter((target: any) => target.context);
    contentStats.audit_fix_total = repairTargets.length;
    contentStats.audit_fix_completed = 0;
    contentStats.audit_fix_failed = 0;
    logs = [...logs, repairTargets.length
      ? `一致性审计发现 ${repairTargets.length} 个冲突小节，开始局部修复，并发 ${contentConcurrency}。`
      : '一致性审计未发现需要修复的事实冲突。'];
    writeDeveloperLog('consistency.repair.start', {
      target_count: repairTargets.length,
      concurrency: contentConcurrency,
      targets: repairTargets.map(({ context, conflicts }: any) => ({
        section_id: context.item.id,
        title: context.item.title || '未命名章节',
        conflict_count: conflicts.length,
        conflicts,
      })),
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    if (!repairTargets.length) {
      writeDeveloperLog('consistency.audit.done', { fixed_count: 0, failed_count: 0, repair_target_count: 0 });
      return { ran: true, fixedCount: 0, failedCount: 0 };
    }

    let fixedCount = 0;
    async function repairConsistencyTarget(target: any): Promise<void> {
      const item = target.context.item;
      try {
        const result = await repairConsistencySection(target);
        if (result.appliedCount > 0) {
          fixedCount += 1;
          logs = [...logs, `一致性修复完成：${item.id} ${item.title || '未命名章节'}，应用 ${result.appliedCount} 个局部替换。`];
        }
        if (result.failed) {
          contentStats.audit_fix_failed += 1;
          logs = [...logs, `一致性修复需人工核对：${item.id} ${item.title || '未命名章节'}，${(result.errors || []).join('；') || '未能唯一定位替换内容'}。`];
        }
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        contentStats.audit_fix_failed += 1;
        logs = [...logs, `一致性修复失败：${item.id} ${item.title || '未命名章节'}，${error.message || '模型返回无效'}。`];
      } finally {
        contentStats.audit_fix_completed += 1;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }
    }

    if (repairTargets.length > 1) {
      const [warmupTarget, ...remainingTargets] = repairTargets;
      logs = [...logs, `开始一致性修复预热：${warmupTarget.context.item.id} ${warmupTarget.context.item.title || '未命名章节'}。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

      await repairConsistencyTarget(warmupTarget);
      await pauseIfRequested('正文生成已在一致性修复预热后暂停，可导出当前已完成内容，稍后继续。');

      if (remainingTargets.length) {
        await startFanoutAfterWarmup(`一致性修复预热完成，开始并发修复剩余 ${remainingTargets.length} 个小节。`);
        logs = [...logs, `开始并发修复剩余 ${remainingTargets.length} 个小节。`];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        await runItemsWithWorkerPool(remainingTargets, contentConcurrency, repairConsistencyTarget, isPauseRequested);
      }
    } else {
      await runItemsWithWorkerPool(repairTargets, contentConcurrency, repairConsistencyTarget, isPauseRequested);
    }

    await pauseIfRequested('正文生成已在一致性修复阶段暂停，可导出当前已完成内容，稍后继续。');

    logs = [...logs, `一致性审计完成：发现 ${repairTargets.length} 个冲突小节，成功修复 ${fixedCount} 个，${contentStats.audit_fix_failed} 个需人工核对。`];
    writeDeveloperLog('consistency.audit.done', {
      repair_target_count: repairTargets.length,
      fixed_count: fixedCount,
      failed_count: contentStats.audit_fix_failed,
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    return { ran: true, fixedCount, failedCount: contentStats.audit_fix_failed };
  }

  function getCurrentSuccessfulContent(item: any): string {
    const currentSections = (technicalPlan.contentGenerationSections || sections) as ContentSectionMap;
    const section = currentSections[item.id] || {};
    return section.status === 'success' ? String(section.content || '') : '';
  }

  function buildTableCleanupTargets(cleanupTargetItemId = ''): any[] {
    const normalizedTargetId = String(cleanupTargetItemId || '').trim();
    return leaves
      .filter(({ item }: any) => !isTemplateFillNode(item) && (!normalizedTargetId || item.id === normalizedTargetId))
      .map((context: any) => {
        const content = getCurrentSuccessfulContent(context.item);
        return {
          ...context,
          content,
          tables: extractContentTableBlocks(content),
        };
      })
      .filter(({ content, tables }: any) => String(content || '').trim() && tables.length);
  }

  async function cleanupTablesForSection(target: any): Promise<{ rewrittenCount: number; skippedCount: number }> {
    const { item } = target;
    let currentContent = target.content;
    const originalTables = extractContentTableBlocks(currentContent);
    let rewrittenCount = 0;
    let skippedCount = 0;
    if (!originalTables.length) {
      return { rewrittenCount, skippedCount };
    }

    const batches = createTableCleanupBatches(originalTables).reverse();
    writeDeveloperLog('table_cleanup.section.start', {
      section_id: item.id,
      title: item.title || '未命名章节',
      table_count: originalTables.length,
      batch_count: batches.length,
      content_metrics: textMetrics(currentContent),
    });

    for (const batch of batches) {
      await pauseIfRequested('正文生成已在去表格阶段暂停，可导出当前已完成内容，稍后继续。');
      const allowedTableIds = new Set(batch.map((table: any) => table.id));
      const tableById = new Map(batch.map((table: any) => [table.id, table]));
      try {
        const response = await aiService.collectJsonResponse({
          messages: buildTableCleanupMessages({ chapter: item, tables: batch }),
          temperature: 0.2,
          logTitle: `正文去表格-${item.id}-${item.title || '未命名章节'}`,
          progressLabel: '正文去表格',
          failureMessage: '模型返回的表格转换结果格式无效',
          normalizer: (value: any) => normalizeTableCleanupResponse(value, allowedTableIds),
          validator: validateTableCleanupResponse,
          max_retries: 1,
        });
        const edits: Array<{ start: number; end: number; newText: string }> = [];
        const returnedIds = new Set<string>();
        for (const replacement of response.replacements || []) {
          const table = tableById.get(replacement.table_id);
          returnedIds.add(replacement.table_id);
          if (!table) {
            continue;
          }
          if (containsContentTable(replacement.replacement_text)) {
            skippedCount += 1;
            writeDeveloperLog('table_cleanup.replacement.skipped', {
              section_id: item.id,
              table_id: table.id,
              reason: 'replacement_still_contains_table',
              replacement_metrics: textMetrics(replacement.replacement_text),
            });
            continue;
          }
          edits.push({ start: table.start, end: table.end, newText: replacement.replacement_text });
        }

        const missingCount = batch.filter((table: any) => !returnedIds.has(table.id)).length;
        skippedCount += missingCount;
        if (!edits.length) {
          contentStats.table_cleanup_completed += batch.length;
          await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          continue;
        }

        const editResult = applyRangeEdits(currentContent, edits);
        if (editResult.errors.length) {
          skippedCount += edits.length;
          writeDeveloperLog('table_cleanup.apply.failed', {
            section_id: item.id,
            errors: editResult.errors,
            edit_count: edits.length,
          });
        } else {
          currentContent = editResult.content;
          rewrittenCount += editResult.edits.length;
          contentStats.table_cleanup_rewritten += editResult.edits.length;
          rememberTouchedItem(item.id);
          await saveSection(item, { status: 'success', content: currentContent, error: undefined }, currentContent, { logs });
          writeDeveloperLog('table_cleanup.apply.success', {
            section_id: item.id,
            applied_count: editResult.edits.length,
            edit_results: editResult.edits,
            content_metrics: textMetrics(currentContent),
          });
        }
        contentStats.table_cleanup_completed += batch.length;
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      } catch (error: any) {
        if (isPauseLikeError(error)) {
          throw error;
        }
        skippedCount += batch.length;
        contentStats.table_cleanup_completed += batch.length;
        logs = [...logs, `正文去表格跳过：${item.id} ${item.title || '未命名章节'}，${error.message || '模型返回无效'}。`];
        writeDeveloperLog('table_cleanup.batch.error', {
          section_id: item.id,
          title: item.title || '未命名章节',
          table_ids: batch.map((table: any) => table.id),
          error: error.message || '模型返回无效',
          stack: error.stack || '',
        });
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }
    }

    const remainingTables = extractContentTableBlocks(currentContent).length;
    if (remainingTables) {
      writeDeveloperLog('table_cleanup.section.remaining', {
        section_id: item.id,
        title: item.title || '未命名章节',
        remaining_tables: remainingTables,
      });
    }
    return { rewrittenCount, skippedCount: Math.max(0, originalTables.length - rewrittenCount) };
  }

  async function removeTablesBeforeIllustration(options: { targetItemId?: string } = {}): Promise<{ ran: boolean; rewrittenCount: number; skippedCount: number }> {
    if (tableRequirement !== 'none') {
      return { ran: false, rewrittenCount: 0, skippedCount: 0 };
    }

    contentStats.phase = 'table-cleaning';
    contentStats.table_cleanup_total = 0;
    contentStats.table_cleanup_completed = 0;
    contentStats.table_cleanup_rewritten = 0;
    contentStats.table_cleanup_skipped = 0;
    technicalPlan = await workspaceStore.updateTechnicalPlan({ contentGenerationRuntime: syncRuntime({ phase: 'table-cleaning' }) });
    const phaseSaved = technicalPlan;
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, phaseSaved as unknown as boolean);

    const targets = buildTableCleanupTargets(options.targetItemId || targetItemId);
    const tableTotal = targets.reduce((sum: number, target: any) => sum + target.tables.length, 0);
    contentStats.table_cleanup_total = tableTotal;

    if (!tableTotal) {
      logs = [...logs, '正文去表格检查完成：未发现需要转换的表格。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return { ran: true, rewrittenCount: 0, skippedCount: 0 };
    }

    logs = [...logs, `开始正文去表格：发现 ${targets.length} 个小节、${tableTotal} 个表格，将转换为普通文字描述。`];
    writeDeveloperLog('table_cleanup.start', {
      target_item_id: options.targetItemId || targetItemId || '',
      section_count: targets.length,
      table_count: tableTotal,
      sections: targets.map(({ item, tables }: any) => ({ id: item.id, title: item.title || '未命名章节', table_count: tables.length })),
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);

    let rewrittenCount = 0;
    let skippedCount = 0;
    await runItemsWithWorkerPool(targets, contentConcurrency, async (target: any) => {
      await pauseIfRequested('正文生成已在去表格阶段暂停，可导出当前已完成内容，稍后继续。');
      const result = await cleanupTablesForSection(target);
      rewrittenCount += result.rewrittenCount;
      skippedCount += result.skippedCount;
      contentStats.table_cleanup_skipped = skippedCount;
    }, isPauseRequested);

    await pauseIfRequested('正文生成已在去表格阶段暂停，可导出当前已完成内容，稍后继续。');
    logs = [...logs, `正文去表格完成：成功转换 ${rewrittenCount} 个表格，跳过 ${skippedCount} 个。`];
    writeDeveloperLog('table_cleanup.done', {
      table_count: tableTotal,
      rewritten_count: rewrittenCount,
      skipped_count: skippedCount,
    });
    await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    return { ran: true, rewrittenCount, skippedCount };
  }

  async function runInstructionalSlotFillPhase(): Promise<void> {
    if (!officialFormatSource) {
      logs = [...logs, '未找到可用的招标原稿 Word 或「投标文件格式」，已跳过填写要求判断。纯空白栏位仍由编译器按既有规则填写。'];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      return;
    }
    try {
      await pauseIfRequested('正文生成已在填写要求判断前暂停，本次判断未开始；继续后将重新执行。');
      const previousArtifact = await loadSavedInstructionalArtifact(ctx.projectId);
      const leftoverIds = leftoverAgentEligibleAnchorIds(officialSlots, previousArtifact?.grounded);
      if (!leftoverIds.length) {
        const hadEligible = officialSlots.some((slot: any) => slot.agentEligible);
        logs = [...logs, hadEligible
          ? '官方空位已在各节填空阶段写入，无需再对已填对的空位做填写要求判断。纯空白仍由编译器按既有规则填写。'
          : '没有需要模型判断的填写要求槽位，纯空白仍由编译器按既有规则填写。'];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
        return;
      }
      logs = [...logs, `开始判断尚未在本节填空中落位的 ${leftoverIds.length} 个填写要求槽位；已填对的空位将保留，没有依据的空位标待补充，纯空白仍由编译器按既有规则填写。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      const knowledgeSelected = Array.isArray(referenceKnowledgeDocumentIds) && referenceKnowledgeDocumentIds.length > 0;
      const knowledgeMarkdown = knowledgeSelected
        ? [...knowledgeContentMap.entries()]
          .map(([id, value]: [string, any]) => {
            const content = String(value?.content || '').trim();
            return content ? `# 知识库文档 ${id}\n${content}` : '';
          })
          .filter(Boolean)
          .join('\n\n')
        : '';
      const context = buildInstructionalSlotContext({
        tenderMarkdown,
        tenderOriginalMarkdown,
        outline: outlineData.outline,
        sections,
        knowledgeMarkdown,
      });
      const outcome = await contentAgentQueue.run(async () => fillInstructionalSlotsForGeneratedContent({
        projectId: ctx.projectId,
        sourceFile: officialFormatSource,
        formatHeadings: officialFormatHeadings,
        context,
        agentService,
        isModelConfigured: (ctx as any).isModelConfigured,
        onlyAnchorIds: leftoverIds,
        merge: true,
        runAgent: usePiAgent && agentService?.runTask
          ? (input) => runInstructionalSlotsWithPiAgent(agentService, input, { projectId: ctx.projectId })
          : createLegacyInstructionalSlotRunner(aiService),
      }));
      logs = [...logs, outcome.message];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    } catch (error: any) {
      if (isPauseLikeError(error)) throw error;
      const message = error?.message || String(error || '填写要求判断失败');
      logs = [...logs, `填写要求判断未成功：${message}。已生成的小节正文保留，预览或导出时可能仍有填写要求未套入。`];
      await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
    }
  }

  // === 主流程（cjs:6400-6514，插图分支已裁剪） ===

  try {
    const runStages = stagesToRun(payload as Record<string, unknown>);
    const fillTargets = tasksToRun.filter(({ item }: any) => isFillOnlySection(item));
    const writeTargets = tasksToRun.filter(({ item }: any) => isProseWriteSection(item));
    const leftoverTargets = tasksToRun.filter(({ item }: any) => !isFillOnlySection(item) && !isProseWriteSection(item));
    void classifyBodyTargets(leaves);

    async function runStageTargets(targets: any[], phase: string, label: string, options: { resetRunCounters?: boolean } = {}): Promise<void> {
      if (!targets.length) return;
      contentStats.phase = phase;
      if (options.resetRunCounters !== false) {
        contentStats.generation_total = targets.length;
        beginRunTargets(targets);
      }
      if (targetItemId) {
        if (!usePiAgent) {
          await prepareSingleSectionPlan();
          await pauseIfRequested(`正文生成已在${label}编排后暂停，可导出当前已完成内容，稍后继续。`);
        }
        await restoreOriginalMaterialsIfNeeded(targets);
        await pauseIfRequested('正文生成已在原方案还原阶段暂停，可导出当前已完成内容，稍后继续。');
        await runItemsWithWorkerPool(targets, contentConcurrency, runOne, isPauseRequested);
        await pauseIfRequested(`正文生成已在${label}阶段暂停，可导出当前已完成内容，稍后继续。`);
        return;
      }
      if (usePiAgent) {
        logs = [...logs, phase === 'filling'
          ? '开始填空：固定表格和短栏位只按依据填写，不写长文，不扩写，不去表格。'
          : '开始撰写：按锁定的正式目录检索招标要求、相关章节和已选知识库后撰写技术方案章节。'];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      } else if (phase === 'writing' || leftoverTargets === targets) {
        await planAll();
        await pauseIfRequested('正文生成已在正文编排后暂停，可导出当前已完成内容，稍后继续。');
      }
      await restoreOriginalMaterialsIfNeeded(targets);
      await pauseIfRequested('正文生成已在原方案还原阶段暂停，可导出当前已完成内容，稍后继续。');
      await runContentTargetsWithWarmup(targets, label);
      await pauseIfRequested(`正文生成已在${label}阶段暂停，可导出当前已完成内容，稍后继续。`);
    }

    if (runStages.includes('fill') || runStages.includes('write')) {
      if (targetItemId) {
        const targetLeaves = tasksToRun;
        const phase = targetLeaves.some(({ item }: any) => isFillOnlySection(item)) && !targetLeaves.some(({ item }: any) => isProseWriteSection(item))
          ? 'filling'
          : 'writing';
        const label = phase === 'filling' ? '填空' : '撰写';
        await runStageTargets(targetLeaves, phase, label);
      } else {
        const chapters = groupBodyTargetsByOutlineChapter(leaves);
        const stagedTargets = [
          ...(runStages.includes('fill') ? fillTargets : []),
          ...(runStages.includes('write') ? [...writeTargets, ...leftoverTargets] : []),
        ];
        const seenStagedIds = new Set<string>();
        const uniqueStagedTargets = stagedTargets.filter(({ item }: any) => {
          const id = String(item?.id || '');
          if (!id || seenStagedIds.has(id)) return false;
          seenStagedIds.add(id);
          return true;
        });
        if (uniqueStagedTargets.length) {
          beginRunTargets(uniqueStagedTargets);
          contentStats.generation_total = uniqueStagedTargets.length;
        }
        let stoppedAtIncompleteChapter = false;
        for (const chapter of chapters) {
          const chapterIds = new Set(chapter.targets.map((leaf) => String(leaf.item?.id || '')));
          const chapterFillTargets = fillTargets.filter(({ item }: any) => chapterIds.has(String(item.id)));
          const chapterWriteTargets = writeTargets.filter(({ item }: any) => chapterIds.has(String(item.id)));
          const chapterLeftoverTargets = leftoverTargets.filter(({ item }: any) => chapterIds.has(String(item.id)));
          if (runStages.includes('fill') && chapterFillTargets.length) {
            logs = [...logs, `开始按目录填写「${chapter.title || '未命名章节'}」下的官方表和短栏位。`];
            await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
            await runStageTargets(chapterFillTargets, 'filling', '填空', { resetRunCounters: false });
          }
          const chapterFillComplete = areFillOnlySectionsComplete(chapter.targets, sections);
          if (!chapterFillComplete) {
            const unfinished = listIncompleteFillSections(chapter.targets, sections);
            logs = [...logs, `「${chapter.title || '未命名章节'}」的官方表格尚未填写完成（${unfinished.length} 节仍为未完成或「待补充」），已跳过本章撰写，且不继续后面章节。`];
            await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
            stoppedAtIncompleteChapter = true;
            break;
          }
          if (runStages.includes('write')) {
            if (chapterWriteTargets.length) await runStageTargets(chapterWriteTargets, 'writing', '撰写', { resetRunCounters: false });
            if (chapterLeftoverTargets.length) await runStageTargets(chapterLeftoverTargets, 'writing', '正文生成', { resetRunCounters: false });
          }
          if (!canProceedToNextOutlineChapter(chapter.targets, sections)) {
            logs = [...logs, `「${chapter.title || '未命名章节'}」尚未全部生成完毕，不继续后面章节。`];
            await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
            stoppedAtIncompleteChapter = true;
            break;
          }
        }
        if (!stoppedAtIncompleteChapter && runStages.includes('write') && !writeTargets.length && !leftoverTargets.length && contentStats.phase === 'filling') {
          const nextPhase = nextContentPhaseAfterFillWithoutWriteWork({
            currentPhase: contentStats.phase,
            canEnterExpansion: canEnterBodyExpansion(leaves, sections),
            willRunExpand: runStages.includes('expand'),
            willRunCheck: runStages.includes('check'),
          });
          if (nextPhase) {
            contentStats.phase = nextPhase;
            await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
          }
        }
      }
    }

    const fillCompleteForLaterStages = areFillOnlySectionsComplete(leaves, sections);
    const shouldRunCheckOrExpand = shouldRunPostGenerationCheck({
      retryContentCorrection,
      regenerate,
      targetItemId,
      bodyTaskCount: tasksToRun.length,
    });
    if (!targetItemId && fillCompleteForLaterStages && shouldRunCheckOrExpand) {
      if (runStages.includes('expand')) {
        if (!canEnterBodyExpansion(leaves, sections)) {
          assertAllSectionsGenerated('字数扩写');
        }
        await runSectionWordAdjustmentsIfNeeded();
        await pauseIfRequested('正文生成已在小节字数检查后暂停，可导出当前已完成内容，稍后继续。');
        await ensureMinimumWords();
        await pauseIfRequested('正文生成已在全文最低字数检查后暂停，可导出当前已完成内容，稍后继续。');
        await ensureTotalWordBounds();
        await pauseIfRequested('正文生成已在全文字数上限检查后暂停，可导出当前已完成内容，稍后继续。');
      } else if (retryContentCorrection) {
        logs = [...logs, '本次为检查重试，跳过填空、撰写和有限扩写，直接进入覆盖与一致性检查。'];
        await updateTask({ status: 'running', progress: currentTaskProgress(), logs, stats: statsSnapshot() }, technicalPlan as unknown as boolean);
      }
      if (runStages.includes('check')) {
        assertAllSectionsGenerated('检查');
        contentStats.phase = 'checking';
        if (originalPlanCoverageRepairMode === 'agent') {
          await runAgentOriginalCoverageRepairIfEnabled();
        } else {
          await runOriginalPlanCoverageAuditIfEnabled();
        }
        await pauseIfRequested('正文生成已在原方案覆盖检查后暂停，可导出当前已完成内容，稍后继续。');
        if (consistencyRepairMode === 'agent') {
          await runAgentConsistencyRepairIfEnabled();
        } else {
          await runConsistencyAuditIfEnabled();
        }
        await pauseIfRequested('正文生成已在一致性检查后暂停，可导出当前已完成内容，稍后继续。');
        if (shouldRunTableCleanup()) {
          await removeTablesBeforeIllustration();
        }
        // 检查开始后不再回头扩写或精简，也不去表格，避免把正式格式改写成散文。
      }
    } else if (targetItemId && runStages.includes('check')) {
      contentStats.phase = 'checking';
      await runOriginalPlanCoverageAuditIfEnabled({ targetItemId });
      await pauseIfRequested('正文生成已在原方案覆盖检查后暂停，可导出当前已完成内容，稍后继续。');
      await runConsistencyAuditIfEnabled({ targetItemId });
      await pauseIfRequested('正文生成已在一致性检查后暂停，可导出当前已完成内容，稍后继续。');
      if (shouldRunTableCleanup()) {
        await removeTablesBeforeIllustration({ targetItemId });
      }
    }

    if (runStages.includes('fill') || runStages.includes('write')) {
      await runInstructionalSlotFillPhase();
      await pauseIfRequested('正文生成已在填写要求判断后暂停，可导出当前已完成内容，稍后继续。');
    }

    // finalize（Rule 8: 3-stage）
    const completedTargets = targetItemId ? leaves.filter(({ item }: any) => item.id === targetItemId) : leaves;
    const failedCount = completedTargets.filter(({ item }: any) => sections[item.id]?.status === 'error').length;
    const finalProgress = progressFor(leaves, sections);
    const fillCompleteAtEnd = areFillOnlySectionsComplete(leaves, sections);
    const incompleteRequiredCount = listIncompleteBodySections(targetItemId ? completedTargets : leaves, sections).length;
    const finalStatus = failedCount
      ? 'error'
      : resolveContentGenerationFinalStatus({ failedCount, incompleteRequiredCount });
    contentStats.phase = 'done';
    logs = [...logs, targetItemId
      ? (failedCount ? `小节重新生成结束，当前整体进度 ${finalProgress}%，${failedCount} 个小节失败。` : `小节重新生成完成，当前整体进度 ${finalProgress}%。`)
      : failedCount
        ? `正文生成完成，${failedCount} 个小节失败。`
        : (incompleteRequiredCount
          ? (fillCompleteAtEnd
            ? '本章或后续章节尚未全部生成完毕，已按目录停下，后面章节未开始。'
            : '官方表格尚未填写完成，已按目录停在未完成章节，后面章节未开始。请重新生成未完成或「待补充」的官方表后再继续。')
          : '正文生成完成。')];
    writeDeveloperLog('content.task.completed', {
      status: finalStatus,
      progress: finalProgress,
      failed_count: failedCount,
      stats: statsSnapshot(),
      touched_item_ids: [...touchedItemIds],
    });
    await drainPersist(); // 止住后台节流写，避免事后覆盖 finalize 的 runtime:undefined
    // Never broadcast success before the body and section status are durable.
    const savingTask = await updateTask({ status: 'running', progress: Math.min(finalProgress, 99), logs, stats: statsSnapshot(), pause_requested: false });
    const finalizeTask = { ...savingTask, status: finalStatus, progress: finalProgress };
    technicalPlan = await workspaceStore.updateTechnicalPlan({
      outlineData,
      contentGenerationSections: sections,
      contentGenerationPlans: storedContentPlans,
      contentGenerationRuntime: undefined,
      contentGenerationTask: finalizeTask,
    });
    await updateTask({ status: finalStatus, progress: finalProgress, logs, stats: statsSnapshot(), pause_requested: false }, technicalPlan as unknown as boolean);
  } catch (error: any) {
    if (isAiQueueScopePausedError(error)) {
      await persistPausedContentGeneration('正文生成已暂停，未发起的 AI 请求已从队列丢弃，可导出当前已完成内容，稍后继续。');
      writeDeveloperLog('content.task.paused', {
        message: error.message || 'queue paused',
        stats: statsSnapshot(),
        touched_item_ids: [...touchedItemIds],
      });
      return;
    }
    // 其余暂停 / 错误路径：先冲一次最新快照，确保崩溃恢复数据落库
    await flushPersistNow();
    if (isContentGenerationPausedError(error)) {
      await persistPausedContentGeneration();
      writeDeveloperLog('content.task.paused', {
        message: error.message || 'paused',
        stats: statsSnapshot(),
        touched_item_ids: [...touchedItemIds],
      });
      return;
    }
    writeDeveloperLog('content.task.error', {
      error: error.message || '任务执行失败',
      stack: error.stack || '',
      stats: statsSnapshot(),
    });
    throw error;
  }
};
