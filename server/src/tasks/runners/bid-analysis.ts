// L4 runner #61：bid-analysis（招标文件解析，18 项抽取）。
// 移植自 client/electron/services/bidAnalysisTask.cjs:256-407（runBidAnalysisTask）。
//
// orchestration：normalizeBidAnalysisConfig → 读招标 markdown + 多标段守卫 → 切段 →
// 先单独跑 projectOverview（用于尽早提供项目概况）→ Promise.all 并发剩余项 →
// 检查必填项是否全部 success。每项结果落入 bidAnalysisTasks[id]；projectOverview/techRequirements
// 额外冗余写入顶层 projectOverview/techRequirements 字段（渲染器直接读顶层）。
//
// 降级（M1）：未移植 forceRerun 的下游清空分支在 web 端的语义差异（store 已支持，照搬）。
// 多段合并走 runBidAnalysisPromptTask（已在 utils 里实现 segments + mergeSegmentedAiResults）。
//
// 适配点（桌面→web）：
//  - 所有 workspaceStore.* / updateTask 均 async（桌面同步），逐处 await。
//  - readTenderMarkdown 在 web 是真读盘（P4-2 已接），不再是 P3 stub。
//  - 子项只持久化本次发生变化的字段，再广播增量快照，避免重复装载完整技术方案。
import type { TaskRunner, TaskRunnerContext } from '../types';
import { splitUserTextByContextLimit } from '../../document/userTextSplitter';
import {
  normalizeBidAnalysisConfig,
  buildBidSectionContextHint,
  runBidAnalysisPromptTask,
  type BidAnalysisTaskSpec,
  type BidAnalysisItem,
} from '../utils/bidAnalysis';
import { loadBidAnalysisCatalog } from '../../prompts/store';
import { expandBidAnalysisTaskIds, isBidAnalysisProductRequired, planBidAnalysisRunBatches, validateBidAnalysisStoredContent } from '../../../../shared/bidAnalysisPolicy.mjs';
import { classifyTenderSourceFile, combineTenderSourceMarkdown, orderSourcesForBidAnalysisTask } from '../../document/tenderSourceClassification';
import { BidDocumentRepository } from '../../bid-document/repository';
import { PrismaBidDocumentStorage } from '../../bid-document/prismaStorage';
import { extractAndSaveBidDocumentDraft, type BidStructureAiService } from '../../bid-document/extraction/service';
import { loadTenderMarkdownSources } from '../../bid-document/templateSources';
import { buildTenderStructuredExtract, structuredExtractSummary } from '../utils/tenderStructuredExtract';
import { describeTenderKnowledgeSync, extractFormatSectionMarkdown, syncProjectTenderKnowledgeBase } from '../../knowledge-base/tenderProjectKnowledge';
import { readTenderBlockIndexFile, resolveWorkspaceTenderMarkdownPath } from '../../technical-plan/tenderBlockIndexPersistence';
import { nonFormatMarkdownFromIndex, promptMarkdownFromTenderBlockIndex } from '../../technical-plan/tenderBlockIndex';
import { writeTenderStructuredExtractFile } from '../../technical-plan/tenderStructuredExtractPersistence';
import { buildBidAnalysisStructuredContext } from '../utils/bidAnalysisStructuredContext';

interface TechnicalPlanWorkspaceStore {
  loadTechnicalPlan(): Promise<Record<string, unknown>>;
  updateTechnicalPlan(partial: Record<string, unknown>): Promise<Record<string, unknown>>;
  persistTechnicalPlanPatch?(partial: Record<string, unknown>): Promise<void>;
  readTenderMarkdown(): Promise<string>;
  readTenderSourceMarkdown(sourceId: string): Promise<string>;
}

interface TenderFile {
  selectedSectionId?: string;
  selectedSectionTitle?: string;
}

function now(): string {
  return new Date().toISOString();
}

// 单项状态条目（bidAnalysisTasks map 的值）。
function makeItem(task: BidAnalysisTaskSpec, status: BidAnalysisItem['status'], content: string, error?: string): BidAnalysisItem {
  const item: BidAnalysisItem = { id: task.id, label: task.label, status, content };
  if (error) item.error = error;
  return item;
}

// 对齐桌面 updateTask(taskPartial, technicalPlan) 三段式持久+广播（改 async）。
async function updateBidAnalysisState(
  workspaceStore: TechnicalPlanWorkspaceStore,
  updateTask: TaskRunnerContext['updateTask'],
  taskPartial: Record<string, unknown>,
  planPartial: Record<string, unknown>,
  options: { loadState?: boolean } = {},
): Promise<Record<string, unknown>> {
  const task = await updateTask(taskPartial);
  const patch = { ...planPartial, bidAnalysisTask: task };
  if (options.loadState || !workspaceStore.persistTechnicalPlanPatch) {
    const technicalPlan = await workspaceStore.updateTechnicalPlan(patch);
    await updateTask({}, true, { skipTaskPersist: true, technicalPlanPatch: patch });
    return technicalPlan;
  }
  await workspaceStore.persistTechnicalPlanPatch(patch);
  await updateTask({}, true, { skipTaskPersist: true, technicalPlanPatch: patch });
  return patch;
}

export const runBidAnalysisTask: TaskRunner = async (ctx) => {
  const workspaceStore = ctx.workspaceStore as unknown as TechnicalPlanWorkspaceStore;
  const { updateTask } = ctx;
  const aiService = ctx.aiService;
  const payload = (ctx.payload as Record<string, unknown>) || {};

  // 提示词来源切换为 DB（runnerKey=bid-analysis），兜底硬编码常量。管线不变。
  const { systemPrompt, tasks: catalog } = await loadBidAnalysisCatalog(ctx.prisma);

  const config = normalizeBidAnalysisConfig(payload.mode, payload.selected_task_ids || payload.selectedTaskIds, catalog);
  const mode = config.mode;
  const selectedTaskIdSet = new Set(config.taskIds);
  const selectedTasks = catalog.filter((task) => selectedTaskIdSet.has(task.id));

  const storedPlanForHint = (await workspaceStore.loadTechnicalPlan()) || {};
  let fileContent = await workspaceStore.readTenderMarkdown();
  const tenderSourceParts: Array<{ fileName: string; markdown: string; role?: string }> = [];
  try {
    const loadedSources = await loadTenderMarkdownSources(storedPlanForHint, workspaceStore);
    for (const source of loadedSources) {
      const role = classifyTenderSourceFile({
        fileName: source.fileName,
        markdown: source.content,
        role: String((Array.isArray(storedPlanForHint.tenderFiles) ? storedPlanForHint.tenderFiles as Array<Record<string, unknown>> : []).find((file) => String(file.id || '') === source.sourceId)?.role || ''),
      });
      tenderSourceParts.push({ fileName: source.fileName, markdown: source.content, role });
    }
    if (tenderSourceParts.length > 1) {
      fileContent = combineTenderSourceMarkdown(tenderSourceParts);
    }
  } catch {
    // 读不到分文件时仍使用合并后的 tender.md，不中断解析。
  }
  if (!String(fileContent || '').trim()) {
    throw new Error('请先上传招标文件，再开始解析');
  }

  if (storedPlanForHint.bidSectionMode === 'multiple') {
    if (
      storedPlanForHint.bidSectionExtractionStatus !== 'success'
      || !Array.isArray(storedPlanForHint.bidSections)
      || (storedPlanForHint.bidSections as unknown[]).length < 2
    ) {
      throw new Error('请先完成多标段识别，再开始解析招标文件');
    }
    const tenderFile = (storedPlanForHint.tenderFile as TenderFile | undefined) || {};
    if (!tenderFile.selectedSectionId || !tenderFile.selectedSectionTitle) {
      throw new Error('请先选择本次投标范围，再开始解析招标文件');
    }
    const sections = (storedPlanForHint.bidSections as Array<{ id: string }>) || [];
    const selectedExists = sections.some((section) => section.id === tenderFile.selectedSectionId);
    if (!selectedExists) {
      throw new Error('当前投标范围已失效，请重新选择标段');
    }
  }

  const tenderFile = (storedPlanForHint.tenderFile as TenderFile | undefined) || {};
  const selectedSectionId = tenderFile.selectedSectionId;
  const sections = (storedPlanForHint.bidSections as Array<Record<string, unknown>> | undefined) || [];
  const selectedSection = selectedSectionId
    ? sections.find((section) => section.id === selectedSectionId) || null
    : null;
  const sectionHint = buildBidSectionContextHint(selectedSection, {
    hasSelectedSection: storedPlanForHint.bidSectionMode === 'multiple' && Boolean(selectedSectionId),
  });

  const currentConfig = typeof aiService.getConfig === 'function' ? aiService.getConfig() : {};
  const fileSegments = splitUserTextByContextLimit(String(fileContent), currentConfig);
  const tenderMarkdownAbsForContext = resolveWorkspaceTenderMarkdownPath(ctx.projectId, storedPlanForHint);
  const existingIndexForContext = tenderMarkdownAbsForContext ? await readTenderBlockIndexFile(tenderMarkdownAbsForContext) : null;
  const existingExtractForContext = storedPlanForHint.tenderStructuredExtract && typeof storedPlanForHint.tenderStructuredExtract === 'object'
    ? storedPlanForHint.tenderStructuredExtract as { officialFormatTree?: unknown; chunks?: unknown[]; requirements?: unknown[] }
    : null;
  let structuredContext = '';
  try {
    const formatMarkdown = existingIndexForContext
      ? promptMarkdownFromTenderBlockIndex(existingIndexForContext, { scope: 'format' })
      : extractFormatSectionMarkdown(String(fileContent || ''));
    structuredContext = buildBidAnalysisStructuredContext({
      extract: existingExtractForContext,
      index: existingIndexForContext,
      formatMarkdown,
    });
  } catch {
    structuredContext = '';
  }
  const forceRerun = payload.force_rerun === true || payload.forceRerun === true;
  const requestedTaskIds = Array.isArray(payload.task_ids)
    ? new Set(expandBidAnalysisTaskIds(
      (payload.task_ids as unknown[]).filter((taskId): taskId is string => typeof taskId === 'string'),
      catalog.map((task) => task.id),
    ))
    : null;
  const scopedTasks = requestedTaskIds
    ? catalog.filter((task) => requestedTaskIds.has(task.id))
    : selectedTasks;
  if (requestedTaskIds && scopedTasks.length === 0) {
    throw new Error('未找到可重新解析的招标文件解析项');
  }

  function doneProgress(nextTasks: Record<string, BidAnalysisItem>): number {
    const done = selectedTasks.filter((task) => {
      const item = nextTasks[task.id];
      return item && (item.status === 'success' || item.status === 'error');
    }).length;
    return Math.round((done / selectedTasks.length) * 100);
  }

  function getMissingRequiredTasks(nextTasks: Record<string, BidAnalysisItem>): BidAnalysisTaskSpec[] {
    return catalog.filter((task) => {
      if (!isBidAnalysisProductRequired(task.id, true)) return false;
      const item = nextTasks[task.id];
      return !(item?.status === 'success' && String(item.content || '').trim());
    });
  }

  const initialMessage = requestedTaskIds
    ? '开始重新解析选中的招标文件解析项。'
    : forceRerun
      ? '开始重新解析全部招标文件解析项。'
      : '开始解析招标文件。';
  const initialLogs = [initialMessage];

  const initialTask = await updateTask({ status: 'running', progress: 0, logs: initialLogs });
  let initialPartial: Record<string, unknown> = {
    bidAnalysisMode: mode,
    bidAnalysisSelectedTaskIds: config.taskIds,
    bidAnalysisTask: initialTask,
  };

  if (forceRerun && !requestedTaskIds) {
    const resetTasks: Record<string, BidAnalysisItem> = { ...((storedPlanForHint.bidAnalysisTasks as Record<string, BidAnalysisItem>) || {}) };
    for (const task of selectedTasks) {
      resetTasks[task.id] = makeItem(task, 'idle', '');
    }
    initialPartial = {
      ...initialPartial,
      projectOverview: '',
      techRequirements: '',
      bidAnalysisTasks: resetTasks,
      bidAnalysisProgress: 0,
      outlineGenerationTask: undefined,
      globalFactsTask: undefined,
      globalFacts: [],
      contentGenerationTask: undefined,
      contentGenerationOptions: undefined,
      contentGenerationSections: {},
      contentGenerationPlans: {},
      contentGenerationRuntime: undefined,
      outlineData: null,
    };
  }

  let technicalPlan = await updateBidAnalysisState(workspaceStore, updateTask, { status: 'running', progress: 0, logs: initialLogs }, initialPartial, { loadState: true });
  const currentTasks = { ...((technicalPlan.bidAnalysisTasks as Record<string, BidAnalysisItem>) || {}) };
  const tasksToRun = requestedTaskIds || forceRerun
    ? scopedTasks
    : scopedTasks.filter((task) => currentTasks[task.id]?.status !== 'success');

  async function runOne(task: BidAnalysisTaskSpec): Promise<void> {
    const previousContent = String(currentTasks[task.id]?.content || '');
    const runningItem = makeItem(task, 'running', previousContent);
    currentTasks[task.id] = runningItem;
    // 只落本项，避免并发子任务互相覆盖状态，也不必为每项重新读取整个项目状态。
    technicalPlan = await updateBidAnalysisState(
      workspaceStore,
      updateTask,
      { status: 'running', progress: technicalPlan.bidAnalysisProgress as number || 0 },
      { bidAnalysisTasks: { [task.id]: runningItem }, bidAnalysisProgress: doneProgress(currentTasks) },
    );

    const taskSources = orderSourcesForBidAnalysisTask(task.id, tenderSourceParts);
    const taskFileContent = taskSources.length > 1
      ? combineTenderSourceMarkdown(taskSources)
      : String(fileContent);
    const taskSegments = taskFileContent === String(fileContent)
      ? fileSegments
      : splitUserTextByContextLimit(taskFileContent, currentConfig);
    const content = await runBidAnalysisPromptTask({
      aiService,
      fileContent: taskFileContent,
      fileSegments: taskSegments,
      task,
      sectionHint,
      systemPrompt,
      structuredContext,
    });
const trimmedContent = String(content || '').trim();
    if (!trimmedContent) {
      throw new Error(`${task.label}解析结果为空，请重新解析`);
    }
    const validated = validateBidAnalysisStoredContent(task.id, trimmedContent, task.output);
    if (!validated.ok) {
      throw new Error(`${task.label}解析结果无效：${validated.reason}。请重新解析。`);
    }

    const successItem = makeItem(task, 'success', validated.normalizedContent);
    currentTasks[task.id] = successItem;
    const partial: Record<string, unknown> = {
      bidAnalysisTasks: { [task.id]: successItem },
      bidAnalysisProgress: doneProgress(currentTasks),
    };
    technicalPlan = await updateBidAnalysisState(
      workspaceStore,
      updateTask,
      { status: 'running', progress: (technicalPlan.bidAnalysisProgress as number) || 0 },
      partial,
    );
  }

  async function handleTaskError(task: BidAnalysisTaskSpec, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : '解析失败';
    const previousItem = currentTasks[task.id];
    const errorItem = makeItem(task, 'error', previousItem?.content || '', message);
    currentTasks[task.id] = errorItem;
    // 只落本项 error 态；并发子任务共享本地 map，无需重复装载整个项目状态。
    technicalPlan = await updateBidAnalysisState(
      workspaceStore,
      updateTask,
      { status: 'running', progress: (technicalPlan.bidAnalysisProgress as number) || 0, logs: [`${task.label}解析失败：${message}`] },
      { bidAnalysisTasks: { [task.id]: errorItem }, bidAnalysisProgress: doneProgress(currentTasks) },
    );
  }

  async function runOneSafely(task: BidAnalysisTaskSpec): Promise<boolean> {
    try {
      await runOne(task);
      return true;
    } catch (error) {
      await handleTaskError(task, error);
      return false;
    }
  }

  const runBatches = planBidAnalysisRunBatches(tasksToRun, { scoped: Boolean(requestedTaskIds) });
  for (let batchIndex = 0; batchIndex < runBatches.length; batchIndex += 1) {
    const batch = runBatches[batchIndex];
    if (batchIndex === 1) {
      technicalPlan = await updateBidAnalysisState(
        workspaceStore,
        updateTask,
        { status: 'running', progress: (technicalPlan.bidAnalysisProgress as number) || 0, logs: ['必须项解析完成，开始解析其他项。'] },
        {},
      );
    }
    await Promise.all(batch.map(runOneSafely));
  }

  const latestPlan = (await workspaceStore.loadTechnicalPlan()) || {};
  const missingRequiredTasks = getMissingRequiredTasks((latestPlan.bidAnalysisTasks as Record<string, BidAnalysisItem>) || {});
  if (missingRequiredTasks.length) {
    const missingLabels = missingRequiredTasks.map((task) => task.label).join('、');
    const message = `必填解析项未完成：${missingLabels}，请重新解析失败项。`;
    await updateBidAnalysisState(
      workspaceStore,
      updateTask,
      { status: 'error', progress: 100, error: message, logs: [message] },
      {},
    );
    return;
  }

  const structuredExtractLogs = ['招标文件解析完成。'];
  let tenderStructuredExtract = (latestPlan as Record<string, unknown>).tenderStructuredExtract || undefined;
  try {
    let tenderOriginalMarkdown = '';
    const readOriginal = (workspaceStore as TechnicalPlanWorkspaceStore & { readTenderOriginalMarkdown?: () => Promise<string> }).readTenderOriginalMarkdown;
    if (typeof readOriginal === 'function') {
      try { tenderOriginalMarkdown = await readOriginal(); } catch { tenderOriginalMarkdown = ''; }
    }
    const tenderMarkdownAbs = resolveWorkspaceTenderMarkdownPath(ctx.projectId, latestPlan);
    const existingIndex = tenderMarkdownAbs ? await readTenderBlockIndexFile(tenderMarkdownAbs) : null;
    const existingExtract = tenderStructuredExtract && typeof tenderStructuredExtract === 'object'
      ? tenderStructuredExtract as { officialFormatTree?: unknown[]; chunks?: unknown[]; requirements?: unknown[] }
      : null;
    const canReuseExtract = Boolean(existingExtract && ((existingExtract.officialFormatTree || []).length || (existingExtract.chunks || []).length));
    if (canReuseExtract && existingExtract) {
      const summary = structuredExtractSummary(existingExtract as never);
      structuredExtractLogs.push(`沿用导入后已建立的分块索引抽出项：正式投标文件格式 ${summary.formatNodes} 个节点、评分与要求 ${summary.requirementCount} 条、可引用原文 ${summary.chunkCount} 块。`);
    } else {
      const extract = buildTenderStructuredExtract({
        tenderMarkdown: String(fileContent || ''),
        tenderOriginalMarkdown,
      });
      const summary = structuredExtractSummary(extract);
      await writeTenderStructuredExtractFile(tenderMarkdownAbs || String((latestPlan as Record<string, unknown>).tenderMarkdownPath || ''), extract);
      tenderStructuredExtract = extract;
      structuredExtractLogs.push(`已抽出正式投标文件格式 ${summary.formatNodes} 个节点、评分与要求 ${summary.requirementCount} 条、可引用原文 ${summary.chunkCount} 块。`);
    }
    try {
      const remainingMarkdown = existingIndex?.officialFormat.locked ? nonFormatMarkdownFromIndex(existingIndex) : undefined;
      const syncResult = await syncProjectTenderKnowledgeBase({
        prisma: ctx.prisma,
        projectId: ctx.projectId,
        tenderMarkdown: tenderOriginalMarkdown || String(fileContent || ''),
        tenderFileName: String((latestPlan as { tenderFileName?: unknown; tenderFile?: { fileName?: unknown } }).tenderFileName || (latestPlan as { tenderFile?: { fileName?: unknown } }).tenderFile?.fileName || ''),
        ...(remainingMarkdown !== undefined ? { remainingMarkdown, excludedFormat: true } : {}),
      });
      structuredExtractLogs.push(describeTenderKnowledgeSync(syncResult));
    } catch (syncError) {
      structuredExtractLogs.push(`本项目招标文件知识库未建成：${syncError instanceof Error ? syncError.message : String(syncError)}。正文生成仍可使用招标原文检索，请稍后重新解析。`);
    }
  } catch (error) {
    structuredExtractLogs.push(`结构化三份结果提取未完成：${error instanceof Error ? error.message : String(error)}。Markdown 底稿仍可用，请重新解析后进入目录生成。`);
  }

  await updateBidAnalysisState(
    workspaceStore,
    updateTask,
    { status: 'success', progress: 100, error: undefined, logs: structuredExtractLogs },
    tenderStructuredExtract ? { tenderStructuredExtract } : {},
  );

  // Build the source-backed template automatically so outline generation never
  // falls back to a free-form AI directory when the user skips the review page.
  try {
    const repository = new BidDocumentRepository(new PrismaBidDocumentStorage(ctx.prisma));
    const existing = await repository.list(ctx.projectId);
    let hasSourceBackedTemplate = false;
    for (const document of existing) {
      const current = await repository.getCurrent(ctx.projectId, document.documentId);
      if (current.snapshot.provenance.sourceFiles?.length) {
        hasSourceBackedTemplate = true;
        break;
      }
    }
    if (!hasSourceBackedTemplate) {
      const sources = await loadTenderMarkdownSources(latestPlan, workspaceStore);
      if (sources.length) {
        await extractAndSaveBidDocumentDraft({
          projectId: ctx.projectId,
          createdBy: (await ctx.prisma.project.findUnique({ where: { id: ctx.projectId }, select: { ownerId: true } }))?.ownerId,
          sources,
          bidAnalysisTasks: (latestPlan.bidAnalysisTasks as Record<string, unknown>) || {},
          aiService: aiService as unknown as BidStructureAiService,
          repository,
          createSeparateDraft: false,
          onProgress: async (message, progress) => {
            await updateTask({ status: 'success', progress: Math.min(99, progress), logs: [message] }, true);
          },
        });
      }
    }
  } catch (error) {
    await updateTask({ status: 'success', progress: 100, logs: [`模板结构自动提取未完成：${error instanceof Error ? error.message : String(error)}，导出仍会保留原始 Word 格式。`] }, true);
  }
};
