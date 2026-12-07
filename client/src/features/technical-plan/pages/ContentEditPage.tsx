import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import * as Switch from '@radix-ui/react-switch';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { MarkdownEditor, MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import type { ClientConfig, OutlineData, OutlineItem, OutlineWordControlOptions } from '../../../shared/types';
import { countVisibleAnalysisChars } from '../../../shared/utils/visibleTextCount';
import { formatWordControlTargetLabel, hasWordControlSettings, resolveDisplayWordCount, resolveWordControlTargets, sumExpandableLeafWords, sumOfficialSlotWords, sumVisibleOutlineWords, wordExpansionProgressPercent } from '../utils/contentWordStats';
import { formatWordWanInput, normalizeOutlineWordControlOptions, normalizeWordWan, resolvePrefillWordControlOptions, sanitizeWordWanInput, stepWordWanInput, WORD_WAN_INPUT_STEP, wordWanInputsFromOptions, type OutlineWordWanField } from '../utils/outlineWordControl';
import type { BackgroundTaskState, ConsistencyRepairMode, ContentGenerationOptions, ContentGenerationSectionStatus, ContentGenerationSections, ContentIllustrationKind, ContentIllustrationPlanState, ContentTableRequirement, OriginalPlanCoverageRepairMode, TechnicalPlanWorkflowKind } from '../types';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import { formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import ContentKnowledgePicker from '../components/ContentKnowledgePicker';
import WorkflowRefreshButton from '../components/WorkflowRefreshButton';
import { collectContentGenerationLeaves, visibleOutlineItems, outlineDisplayIds, isTemplateFillNode, nodeContent, outlineBody, stripInternalOfficialLocationDecorations, isWholeForm, sourceHeadingTitle, buildSectionTitleMap, humanizeContentTaskLog, resolveContentProgressView, displayContentSectionStatus, rollupContentTreeStatus, collectContentInventoryLeaves, countContentInventoryLeaves, isInventorySectionComplete, hasSubstantiveSectionBody } from '../utils/contentGenerationTargets';
import { CONTENT_LAUNCH_PENDING_DESCRIPTION, isContentLaunchInFlight, resolveContentGenerationLaunchAction, resolveContentLaunchPendingLabel, shouldClearContentLaunchPending, shouldRegenerateBodyOnLaunch } from '../utils/contentGenerationLaunch';
import { collectVisibleLeaves, resolveOutlineSelection } from '../utils/contentOutlineSelection';
import SubjectReplacementCard from './SubjectReplacementCard';
import type { SubjectReplacement } from '../../../shared/api/projects';
import { exportSectionDiagnosticBundle, exportSectionDiagnosticMarkdown, exportSectionDiagnosticWord } from '../../../shared/api/export';
import { sseManager } from '../../../shared/api/sse';
import {
  analyzeSubjectIdentity,
  buildSubjectIdentityReplacements,
  shouldBlockSubjectIdentityBeforeNext,
  shouldPromptSubjectIdentityConfirmation,
  type SubjectAliasCandidate,
} from '../utils/subjectIdentity';

interface ContentEditPageProps {
  onRefresh?: () => void | Promise<void>;
  workflowKind: TechnicalPlanWorkflowKind;
  outlineData: OutlineData | null;
  task?: BackgroundTaskState;
  contentGenerationOptions?: ContentGenerationOptions;
  contentIllustrationPlan?: ContentIllustrationPlanState;
  sections: ContentGenerationSections;
  onContentGenerationOptionsChange: (options: ContentGenerationOptions) => Promise<void> | void;
  referenceKnowledgeDocumentIds?: string[];
  referenceKnowledgeItemIds?: string[];
  onReferenceKnowledgeChange?: (documentIds: string[], itemIds: string[]) => Promise<void> | void;
  bidderName?: string;
  buyerName?: string;
  tenderMarkdown?: string;
  subjectIdentityPromptKey?: string;
  subjectReplacements?: SubjectReplacement[];
  onBidderNameChange?: (value: string) => Promise<void> | void;
  onSubjectReplacementsChange?: (value: SubjectReplacement[]) => Promise<void> | void;
  onContentSaved: (item: OutlineItem, content: string) => Promise<void> | void;
  onTaskStarted?: (task: BackgroundTaskState) => void;
  outlineWordControlOptions?: OutlineWordControlOptions;
  outlineWordControlSnapshot?: Record<string, unknown>;
}

type TreeStatus = ContentGenerationSectionStatus | 'partial' | 'planning' | 'skipped';

interface OutlineNodeMeta {
  status: TreeStatus;
  leafCount: number;
  words: number;
}

type ContentGenerationAction = 'start' | 'continue' | 'retry_minimum_words' | 'regenerate' | 'regenerate_section';

interface PendingMinimumWordsChoice {
  options: ContentGenerationOptions;
  config: ClientConfig | null;
  currentWords: number;
  minimumWords: number;
}

type DraftContentGenerationOptions = ContentGenerationOptions;

const statusLabels: Record<TreeStatus, string> = {
  idle: '待生成',
  running: '生成中',
  success: '已生成',
  error: '失败',
  partial: '部分生成',
  planning: '编排中',
  skipped: '跳过',
};

const tableRequirementOptions: Array<{ value: ContentTableRequirement; label: string }> = [
  { value: 'none', label: '不要' },
  { value: 'light', label: '少量' },
  { value: 'moderate', label: '适中' },
  { value: 'heavy', label: '大量' },
];

const consistencyRepairModeOptions: Array<{ value: ConsistencyRepairMode; label: string }> = [
  { value: 'agent', label: 'Agent 修复（推荐）' },
  { value: 'normal', label: '普通修复' },
];

const originalPlanCoverageRepairModeOptions: Array<{ value: OriginalPlanCoverageRepairMode; label: string }> = [
  { value: 'agent', label: 'Agent 修复（推荐）' },
  { value: 'normal', label: '普通修复' },
];

const illustrationKindLabels: Record<ContentIllustrationKind, string> = {
  html: 'HTML 图片',
  mermaid: 'Mermaid 图片',
  ai: 'AI 图片',
};

const illustrationKinds: ContentIllustrationKind[] = ['html', 'mermaid'];

const DEFAULT_HTML_IMAGE_TYPES = '甘特图、进度网络图、组织架构图、泳道图、RACI 职责矩阵、风险矩阵、系统架构与拓扑图、WBS 工作分解结构图、鱼骨图、柱状图、折线图、饼图';

const defaultContentGenerationOptions: ContentGenerationOptions = {
  useMermaidImages: true,
  maxMermaidImages: 5,
  useHtmlImages: true,
  maxHtmlImages: 10,
  htmlImageTypes: DEFAULT_HTML_IMAGE_TYPES,
  tableRequirement: 'heavy',
  fillFixedFormatNodes: true,
  enableConsistencyAudit: true,
  consistencyRepairMode: 'agent',
  enableOriginalPlanCoverageAudit: false,
  originalPlanCoverageRepairMode: 'agent',
};

function isContentTableRequirement(value: unknown): value is ContentTableRequirement {
  return tableRequirementOptions.some((option) => option.value === value);
}

function isConsistencyRepairMode(value: unknown): value is ConsistencyRepairMode {
  return consistencyRepairModeOptions.some((option) => option.value === value);
}

function isOriginalPlanCoverageRepairMode(value: unknown): value is OriginalPlanCoverageRepairMode {
  return originalPlanCoverageRepairModeOptions.some((option) => option.value === value);
}

function buildDefaultGenerationOptions(leafCount: number): ContentGenerationOptions {
  const imageLimit = Math.max(1, leafCount);
  return {
    ...defaultContentGenerationOptions,
    maxMermaidImages: Math.min(defaultContentGenerationOptions.maxMermaidImages, imageLimit),
    maxHtmlImages: Math.min(defaultContentGenerationOptions.maxHtmlImages, imageLimit),
  };
}

function normalizeGenerationOptions(options: ContentGenerationOptions | DraftContentGenerationOptions | undefined, leafCount: number, isExpansionWorkflow = false): ContentGenerationOptions {
  const fallback = buildDefaultGenerationOptions(leafCount);
  const maxImageLimit = Math.max(1, leafCount);
  const requestedMaxMermaidImages = Number(options?.maxMermaidImages ?? fallback.maxMermaidImages);
  const requestedMaxHtmlImages = Number(options?.maxHtmlImages ?? fallback.maxHtmlImages);
  const tableRequirement = options?.tableRequirement;

  return {
    useMermaidImages: Boolean(options?.useMermaidImages ?? fallback.useMermaidImages),
    maxMermaidImages: Math.max(0, Math.min(Number.isFinite(requestedMaxMermaidImages) ? Math.round(requestedMaxMermaidImages) : fallback.maxMermaidImages, maxImageLimit)),
    useHtmlImages: Boolean(options?.useHtmlImages ?? fallback.useHtmlImages),
    maxHtmlImages: Math.max(0, Math.min(Number.isFinite(requestedMaxHtmlImages) ? Math.round(requestedMaxHtmlImages) : fallback.maxHtmlImages, maxImageLimit)),
    htmlImageTypes: String(options?.htmlImageTypes ?? fallback.htmlImageTypes),
    tableRequirement: isContentTableRequirement(tableRequirement) ? tableRequirement : fallback.tableRequirement,
    fillFixedFormatNodes: options?.fillFixedFormatNodes !== false,
    enableConsistencyAudit: Boolean(options?.enableConsistencyAudit ?? fallback.enableConsistencyAudit),
    consistencyRepairMode: isConsistencyRepairMode(options?.consistencyRepairMode) ? options.consistencyRepairMode : fallback.consistencyRepairMode,
    enableOriginalPlanCoverageAudit: isExpansionWorkflow ? Boolean(options?.enableOriginalPlanCoverageAudit ?? fallback.enableOriginalPlanCoverageAudit) : false,
    originalPlanCoverageRepairMode: isExpansionWorkflow && isOriginalPlanCoverageRepairMode(options?.originalPlanCoverageRepairMode) ? options.originalPlanCoverageRepairMode : fallback.originalPlanCoverageRepairMode,
    ...(hasWordControlSettings(options) ? normalizeOutlineWordControlOptions(options) : {}),
  };
}

function findItem(items: OutlineItem[], id: string): OutlineItem | null {
  for (const item of items) {
    if (item.id === id) {
      return item;
    }

    if (item.children?.length) {
      const found = findItem(item.children, id);
      if (found) {
        return found;
      }
    }
  }

  return null;
}

function countWords(content: string) {
  return countVisibleAnalysisChars(content);
}

function countSubstantiveSectionWords(item: OutlineItem, sections: ContentGenerationSections) {
  if (!hasSubstantiveSectionBody(item, sections)) return 0;
  return countWords(outlineBody(item, sections));
}

function getLeafContent(item: OutlineItem, sections: ContentGenerationSections) {
  return nodeContent(item, sections);
}

function getLeafStatus(item: OutlineItem, sections: ContentGenerationSections): TreeStatus {
  return displayContentSectionStatus(item, sections);
}

function getTreeStatus(item: OutlineItem, sections: ContentGenerationSections): TreeStatus {
  const visibleChildren = visibleOutlineItems(item.children || []);
  if (!visibleChildren.length || isWholeForm(item)) {
    return getLeafStatus(item, sections);
  }
  return getParentStatus(visibleChildren.map((child) => getTreeStatus(child, sections)));
}

function getParentStatus(childStatuses: TreeStatus[]): TreeStatus {
  return rollupContentTreeStatus(childStatuses);
}

function buildOutlineMeta(items: OutlineItem[], sections: ContentGenerationSections, planning: boolean) {
  const meta = new Map<string, OutlineNodeMeta>();

  function visit(item: OutlineItem): OutlineNodeMeta {
    if (!visibleOutlineItems(item.children || []).length || isWholeForm(item)) {
      const baseStatus = getLeafStatus(item, sections);
      const status: TreeStatus = planning && baseStatus === 'idle' ? 'planning' : baseStatus;
      const nodeMeta: OutlineNodeMeta = { status, leafCount: 1, words: countSubstantiveSectionWords(item, sections) };
      meta.set(item.id, nodeMeta);
      return nodeMeta;
    }

    (item.children || []).forEach(visit);
    const visibleChildren = visibleOutlineItems(item.children || []);
    const nodeMeta = {
      status: getParentStatus(visibleChildren.map((child) => meta.get(child.id)?.status || 'idle')),
      leafCount: countContentInventoryLeaves(item.children || [], sections),
      words: visibleChildren.reduce((sum, child) => sum + (meta.get(child.id)?.words || 0), 0),
    };
    meta.set(item.id, nodeMeta);
    return nodeMeta;
  }

  items.forEach(visit);
  return meta;
}

const MarkdownContent = memo(function MarkdownContent({ content, onPreviewImage }: { content: string; onPreviewImage: (src: string, alt: string) => void }) {
  return (
    <MarkdownRenderer
      imageMode="preview"
      imageClassName="markdown-clickable-image"
      renderMermaid
      onPreviewImage={onPreviewImage}
    >
      {stripInternalOfficialLocationDecorations(content)}
    </MarkdownRenderer>
  );
});

function ContentEditPage({
  workflowKind,
  outlineData,
  task,
  contentGenerationOptions,
  contentIllustrationPlan,
  sections,
  onRefresh,
  onContentGenerationOptionsChange,
  referenceKnowledgeDocumentIds = [],
  referenceKnowledgeItemIds = [],
  onReferenceKnowledgeChange,
  bidderName = '',
  buyerName = '',
  tenderMarkdown = '',
  subjectIdentityPromptKey,
  subjectReplacements = [],
  onBidderNameChange,
  onSubjectReplacementsChange,
  onContentSaved,
  onTaskStarted,
  outlineWordControlOptions,
  outlineWordControlSnapshot,
}: ContentEditPageProps) {
  const { showToast } = useToast();
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';
  const leaves = useMemo(() => outlineData?.outline ? collectContentGenerationLeaves(outlineData.outline) : [], [outlineData]);
  const visibleOutline = useMemo(() => outlineData?.outline ? visibleOutlineItems(outlineData.outline) : [], [outlineData]);
  const displayIds = useMemo(() => outlineDisplayIds(outlineData?.outline), [outlineData]);
  const visibleLeaves = useMemo(() => collectVisibleLeaves(visibleOutline), [visibleOutline]);
  const titleById = useMemo(() => buildSectionTitleMap(outlineData?.outline || []), [outlineData]);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [expandedItems, setExpandedItems] = useState<Set<string>>(() => new Set());
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [workspaceFullscreen, setWorkspaceFullscreen] = useState(false);

  useEffect(() => {
    if (!workspaceFullscreen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"]')) return;
      setWorkspaceFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [workspaceFullscreen]);
  const [draftContent, setDraftContent] = useState('');
  const [confirmRegenerateItem, setConfirmRegenerateItem] = useState<OutlineItem | null>(null);
  const [requirementItem, setRequirementItem] = useState<OutlineItem | null>(null);
  const [regenerateRequirement, setRegenerateRequirement] = useState('');
  const [statsCollapsed, setStatsCollapsed] = useState(false);
  const [generationDialogOpen, setGenerationDialogOpen] = useState(false);
  const [knowledgePickerOpen, setKnowledgePickerOpen] = useState(false);
  const [draftGenerationOptions, setDraftGenerationOptions] = useState<DraftContentGenerationOptions>(defaultContentGenerationOptions);
  const [draftWordWanInputs, setDraftWordWanInputs] = useState(() => wordWanInputsFromOptions(normalizeOutlineWordControlOptions(undefined)));
  const [pendingMinimumWordsChoice, setPendingMinimumWordsChoice] = useState<PendingMinimumWordsChoice | null>(null);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);
  const [pausePending, setPausePending] = useState(false);
  const [launchPending, setLaunchPending] = useState(false);
  const [bidderNameDraft, setBidderNameDraft] = useState(bidderName || '');
  const [buyerNameDraft, setBuyerNameDraft] = useState(buyerName || '');
  const [identityDialogOpen, setIdentityDialogOpen] = useState(false);
  const [identitySaving, setIdentitySaving] = useState(false);
  const seedAttemptedRef = useRef(false);
  const [exportFormat, setExportFormat] = useState<ExportFormatConfig>(DEFAULT_EXPORT_FORMAT);
  const [diagnosticExporting, setDiagnosticExporting] = useState<'markdown' | 'word' | 'bundle' | null>(null);
  const [developerMode, setDeveloperMode] = useState(false);
  const firstLeafId = visibleLeaves[0]?.id || '';
  const selected = outlineData?.outline && selectedItemId
    ? resolveOutlineSelection(outlineData.outline, selectedItemId, sections)
    : null;
  const selectedItem = selected?.item || null;
  const selectedIsLeaf = selected?.isLeaf || false;
  const selectedContent = selected?.content || '';
  const selectedCanEdit = selectedIsLeaf && !selected?.isComposite && Boolean(selectedItem && (leaves.some((item) => item.id === selectedItem.id) || visibleLeaves.some((item) => item.id === selectedItem.id)));
  const inventoryLeaves = useMemo(
    () => (outlineData?.outline ? collectContentInventoryLeaves(outlineData.outline, sections) : []),
    [outlineData, sections],
  );
  const visibleSectionCount = inventoryLeaves.length;
  const exportableLeafCount = useMemo(() => leaves.filter((item) => getLeafContent(item, sections).trim()).length, [leaves, sections]);
  const canExportSelectedSection = Boolean(selectedItem && selectedCanEdit && selectedContent.trim());
  const exportFormatPreviewStyle = useMemo<CSSProperties>(() => buildExportFormatCssVars(exportFormat), [exportFormat]);
  const running = task?.status === 'running';
  const pausing = task?.status === 'pausing' || pausePending;
  const paused = task?.status === 'paused';
  const taskFailed = task?.status === 'error';
  const taskIncomplete = task?.status === 'incomplete';
  const taskInFlight = running || pausing;
  const launchStarting = isContentLaunchInFlight({ launchPending, taskStatus: task?.status });
  const phaseVisible = taskInFlight || paused || taskFailed || taskIncomplete || launchStarting;
  // displayTaskIncomplete also covers legacy success tasks with unfinished inventory; wired below after counts.
  const taskBlocksGeneration = taskInFlight || paused || launchPending;
  const generationStrategyLocked = paused;
  const contentStats = task?.stats?.content;
  const illustrationStats = useMemo(() => {
    const stats: Record<ContentIllustrationKind, { planned: number; success: number }> = {
      html: { planned: 0, success: 0 },
      mermaid: { planned: 0, success: 0 },
      ai: { planned: 0, success: 0 },
    };

    contentIllustrationPlan?.items.forEach((item) => {
      stats[item.kind].planned += 1;
      if (item.generation?.status === 'success') {
        stats[item.kind].success += 1;
      }
    });

    return stats;
  }, [contentIllustrationPlan]);
  const illustrationPlannedTotal = illustrationKinds.reduce((sum, kind) => sum + illustrationStats[kind].planned, 0);
  const illustrationSuccessTotal = illustrationKinds.reduce((sum, kind) => sum + illustrationStats[kind].success, 0);
  const showIllustrationStats = developerMode && Boolean(contentIllustrationPlan);
  const planning = phaseVisible && contentStats?.phase === 'planning';
  const restoring = phaseVisible && contentStats?.phase === 'restoring';
  const filling = phaseVisible && contentStats?.phase === 'filling';
  const writing = phaseVisible && (contentStats?.phase === 'writing' || contentStats?.phase === 'generating');
  const outlineExpanding = phaseVisible && contentStats?.phase === 'outline-expanding';
  const expanding = phaseVisible && contentStats?.phase === 'expanding';
  const originalAuditing = phaseVisible && contentStats?.phase === 'original-auditing';
  const auditing = phaseVisible && contentStats?.phase === 'auditing';
  const checking = phaseVisible && (contentStats?.phase === 'checking' || originalAuditing || auditing);
  const tableCleaning = phaseVisible && contentStats?.phase === 'table-cleaning';
  const contentCorrecting = checking || originalAuditing || auditing || tableCleaning;
  const illustrationPlanning = phaseVisible && contentStats?.phase === 'illustration-planning';
  const illustrationGenerating = phaseVisible && contentStats?.phase === 'illustration-generating';
  // Hidden fill fields still contribute to their visible form's status, but shared official slots are not double-counted in words.
  const outlineMeta = useMemo(() => buildOutlineMeta(outlineData?.outline || [], sections, planning), [outlineData, planning, sections]);
  const completedVisibleSectionCount = useMemo(
    () => inventoryLeaves.filter((item) => isInventorySectionComplete(item, sections)).length,
    [inventoryLeaves, sections],
  );
  const contentSummary = useMemo(() => inventoryLeaves.reduce((summary, item) => {
    const status = getLeafStatus(item, sections);
    return {
      completedCount: summary.completedCount + (isInventorySectionComplete(item, sections) ? 1 : 0),
      failedCount: summary.failedCount + (status === 'error' ? 1 : 0),
    };
  }, { completedCount: 0, failedCount: 0 }), [inventoryLeaves, sections]);
  const { failedCount } = contentSummary;
  const completedCount = completedVisibleSectionCount;
  const displayedTotalWords = useMemo(
    () => sumOfficialSlotWords(outlineData?.outline || [], (item) => (hasSubstantiveSectionBody(item, sections) ? getLeafContent(item, sections) : ''), (item) => !item.children?.length || isWholeForm(item)),
    [outlineData, sections],
  );
  const localExpandableWords = useMemo(
    () => sumExpandableLeafWords(leaves, outlineMeta, isTemplateFillNode),
    [leaves, outlineMeta],
  );
  const progress = leaves.length ? Math.round((completedCount / leaves.length) * 100) : 0;
  const planningTotal = contentStats?.planning_total || leaves.length;
  const planningCompleted = contentStats?.planning_completed || 0;
  const planningProgress = planningTotal ? Math.round((planningCompleted / planningTotal) * 100) : 0;
  const outlineExpansionTotal = contentStats?.outline_expansion_total || 3;
  const outlineExpansionCompleted = contentStats?.outline_expansion_completed || 0;
  const outlineExpansionStepTotal = contentStats?.outline_expansion_step_total || outlineExpansionTotal;
  const outlineExpansionStepCompleted = contentStats?.outline_expansion_step_total
    ? contentStats?.outline_expansion_step_completed || 0
    : outlineExpansionCompleted;
  const outlineExpansionRound = contentStats?.outline_expansion_round || Math.min(outlineExpansionCompleted + 1, outlineExpansionTotal);
  const outlineExpansionRoundTotal = contentStats?.outline_expansion_round_total || outlineExpansionTotal;
  const outlineExpansionStepLabel = contentStats?.outline_expansion_step_label || '';
  const outlineExpansionProgress = outlineExpansionStepTotal ? Math.round((outlineExpansionStepCompleted / outlineExpansionStepTotal) * 100) : 0;
  const wordControlTargets = useMemo(() => resolveWordControlTargets({
    statsMinimumWords: contentStats?.minimum_words,
    statsMaximumWords: contentStats?.maximum_words,
    currentSettings: contentGenerationOptions as Record<string, unknown> | undefined,
    snapshot: outlineWordControlSnapshot || outlineData?.word_control_snapshot,
    fallbackMinWordsWan: outlineWordControlOptions?.minWordsWan ?? outlineData?.word_control_options?.minWordsWan,
    fallbackMaxWordsWan: outlineWordControlOptions?.maxWordsWan ?? outlineData?.word_control_options?.maxWordsWan,
  }), [contentGenerationOptions, contentStats?.maximum_words, contentStats?.minimum_words, outlineData, outlineWordControlOptions, outlineWordControlSnapshot]);
  const minimumWords = wordControlTargets.minimumWords;
  const wordControlTargetLabel = formatWordControlTargetLabel(wordControlTargets.minimumWords, wordControlTargets.maximumWords);
  const expandableWords = resolveDisplayWordCount(contentStats?.current_words, localExpandableWords);
  const minimumWordsUnmet = minimumWords > 0 && expandableWords < minimumWords;
  const canRetryMinimumWords = taskFailed && minimumWordsUnmet && completedCount === leaves.length;
  const canRetryContentCorrection = taskFailed
    && leaves.length > 0
    && completedCount === leaves.length
    && ['checking', 'original-auditing', 'auditing', 'table-cleaning', 'illustration-planning', 'illustration-generating'].includes(String(contentStats?.phase || ''));
  const retryingIllustrationPlanning = canRetryContentCorrection && contentStats?.phase === 'illustration-planning';
  const retryingIllustrationGeneration = canRetryContentCorrection && contentStats?.phase === 'illustration-generating';
  const contentRetryTargetLabel = retryingIllustrationGeneration
    ? '图片生成'
    : retryingIllustrationPlanning
      ? '全文图片编排'
      : '检查';
  const latestTaskLog = task?.logs?.[task.logs.length - 1] || '';
  const taskErrorMessage = task?.error || latestTaskLog || '正文生成任务失败';
  const wordExpansionProgress = wordExpansionProgressPercent(expandableWords, minimumWords, expanding);
  const auditGroupTotal = contentStats?.audit_group_total || 0;
  const auditGroupCompleted = contentStats?.audit_group_completed || 0;
  const auditConflictTotal = contentStats?.audit_conflict_total || 0;
  const auditFixTotal = contentStats?.audit_fix_total || 0;
  const auditFixCompleted = contentStats?.audit_fix_completed || 0;
  const auditFixFailed = contentStats?.audit_fix_failed || 0;
  const auditAgentMode = contentStats?.audit_repair_mode === 'agent';
  const auditAgentStepTotal = contentStats?.audit_agent_step_total || 0;
  const auditAgentStepCompleted = contentStats?.audit_agent_step_completed || 0;
  const auditAgentStepLabel = contentStats?.audit_agent_step_label || '';
  const auditAgentChangedSections = contentStats?.audit_agent_changed_sections || 0;
  const auditAgentFailedSections = contentStats?.audit_agent_failed_sections || 0;
  const auditProgress = auditAgentMode && auditAgentStepTotal
    ? Math.round((auditAgentStepCompleted / auditAgentStepTotal) * 100)
    : auditFixTotal
    ? Math.round((auditFixCompleted / auditFixTotal) * 100)
    : auditGroupTotal
      ? Math.round((auditGroupCompleted / auditGroupTotal) * 100)
      : 0;
  const tableCleanupTotal = contentStats?.table_cleanup_total || 0;
  const tableCleanupCompleted = contentStats?.table_cleanup_completed || 0;
  const tableCleanupRewritten = contentStats?.table_cleanup_rewritten || 0;
  const tableCleanupSkipped = contentStats?.table_cleanup_skipped || 0;
  const tableCleanupProgress = tableCleanupTotal ? Math.round((tableCleanupCompleted / tableCleanupTotal) * 100) : 0;
  const auditCorrectionCount = auditFixTotal
    ? `${auditFixCompleted}/${auditFixTotal}`
    : auditAgentMode && auditAgentStepTotal
      ? `${auditAgentStepCompleted}/${auditAgentStepTotal}`
      : auditGroupTotal
        ? `${auditGroupCompleted}/${auditGroupTotal}`
        : '检查中';
  const contentCorrectionProgress = tableCleaning ? tableCleanupProgress : auditProgress;
  const contentCorrectionCount = tableCleaning
    ? tableCleanupTotal ? `${tableCleanupCompleted}/${tableCleanupTotal}` : '检查中'
    : auditCorrectionCount;
  const illustrationPlanningStepTotal = contentStats?.illustration_planning_step_total || 3;
  const illustrationPlanningStepCompleted = contentStats?.illustration_planning_step_completed || 0;
  const illustrationPlanningStepLabel = contentStats?.illustration_planning_step_label || '';
  const illustrationCandidateTotal = (contentStats?.illustration_candidate_html || 0)
    + (contentStats?.illustration_candidate_mermaid || 0)
    + (contentStats?.illustration_candidate_ai || 0);
  const illustrationSelectedTotal = (contentStats?.illustration_selected_html || 0)
    + (contentStats?.illustration_selected_mermaid || 0)
    + (contentStats?.illustration_selected_ai || 0);
  const illustrationPlanningProgress = Math.round((illustrationPlanningStepCompleted / illustrationPlanningStepTotal) * 100);
  const illustrationGenerationTotal = contentStats?.illustration_generation_total || 0;
  const illustrationGenerationCompleted = contentStats?.illustration_generation_completed || 0;
  const illustrationGenerationProgress = illustrationGenerationTotal ? Math.round((illustrationGenerationCompleted / illustrationGenerationTotal) * 100) : 0;
  const illustrationGenerationStepLabel = contentStats?.illustration_generation_step_label || '';
  const illustrationGenerationCount = `HTML ${contentStats?.illustration_generation_html_completed || 0}/${contentStats?.illustration_generation_html_total || 0}，Mermaid ${contentStats?.illustration_generation_mermaid_completed || 0}/${contentStats?.illustration_generation_mermaid_total || 0}，AI ${contentStats?.illustration_generation_ai_completed || 0}/${contentStats?.illustration_generation_ai_total || 0}`;
  const specializedProgressPhase = restoring || outlineExpanding || expanding || contentCorrecting || illustrationPlanning || illustrationGenerating;
  const displayTaskIncomplete = taskIncomplete || (task?.status === 'success' && completedVisibleSectionCount < visibleSectionCount);
  const contentProgressView = resolveContentProgressView({
    active: (taskInFlight || paused) && !specializedProgressPhase,
    paused,
    pausing,
    failed: taskFailed,
    incomplete: displayTaskIncomplete,
    phase: contentStats?.phase,
    runCurrent: contentStats?.run_current,
    runTotal: contentStats?.run_total,
    runCompleted: contentStats?.run_completed,
    runCurrentTitle: contentStats?.run_current_title,
    planningCompleted,
    planningTotal,
    completedVisible: completedVisibleSectionCount,
    visibleTotal: visibleSectionCount,
    latestLog: latestTaskLog,
    titleById,
    totalWords: displayedTotalWords,
    errorMessage: humanizeContentTaskLog(String(taskErrorMessage || ''), titleById),
  });
  const displayProgress = specializedProgressPhase
    ? (outlineExpanding ? outlineExpansionProgress : expanding ? wordExpansionProgress : contentCorrecting ? contentCorrectionProgress : illustrationPlanning ? illustrationPlanningProgress : illustrationGenerating ? illustrationGenerationProgress : progress)
    : contentProgressView.percent;
  const displayProgressLabel = specializedProgressPhase
    ? (restoring ? '原方案还原' : outlineExpanding ? '补目录' : expanding ? '扩写进度' : contentCorrecting ? '检查进度' : illustrationPlanning ? '图片编排' : illustrationGenerating ? '图片生成' : '生成统计')
    : contentProgressView.label;
  const specializedDisplayProgressCount = planning
    ? `${planningCompleted}/${planningTotal}`
    : outlineExpanding
      ? `${outlineExpansionStepCompleted}/${outlineExpansionStepTotal}`
      : expanding
        ? `${wordExpansionProgress}%`
        : contentCorrecting
          ? contentCorrectionCount
          : illustrationPlanning
            ? `${illustrationPlanningStepCompleted}/${illustrationPlanningStepTotal}`
            : illustrationGenerating
              ? `${illustrationGenerationCompleted}/${illustrationGenerationTotal}`
            : `${completedVisibleSectionCount}/${visibleSectionCount}`;
  const displayProgressCount = specializedProgressPhase ? specializedDisplayProgressCount : contentProgressView.count;
  const progressPhaseLabel = planning ? '正文编排' : restoring ? '原方案还原' : filling ? '填空' : writing ? '撰写' : outlineExpanding ? '正文补目录' : expanding ? '有限扩写' : contentCorrecting ? '检查' : illustrationPlanning ? '全文图片编排' : illustrationGenerating ? '全文图片生成' : '正文生成';
  const progressTrackClass = `content-generation-progress-track${planning ? ' is-planning' : ''}${outlineExpanding ? ' is-outline-expanding' : ''}${contentCorrecting ? ' is-auditing' : ''}${illustrationPlanning || illustrationGenerating ? ' is-illustration-planning' : ''}${taskInFlight && (planning || outlineExpanding || expanding || contentCorrecting || illustrationPlanning || illustrationGenerating) ? ' is-active' : ''}`;
  const generationIncomplete = completedCount < visibleSectionCount
    || /没有成功正文|正文生成未完成|已跳过字数扩写/.test(String(taskErrorMessage || ''));
  const specializedProgressDescription = taskFailed
    ? generationIncomplete
      ? taskErrorMessage
      : minimumWordsUnmet
        ? `正文扩写失败：${taskErrorMessage}`
        : taskErrorMessage
    : planning
    ? paused ? `正文生成已暂停在编排阶段，已完成 ${planningCompleted}/${planningTotal} 个小节。` : `正在编排正文结构，已完成 ${planningCompleted}/${planningTotal} 个小节。`
    : outlineExpanding
      ? paused
        ? `正文生成已暂停在补目录阶段，第 ${outlineExpansionRound}/${outlineExpansionRoundTotal} 轮，已完成 ${outlineExpansionStepCompleted}/${outlineExpansionStepTotal} 步。${outlineExpansionStepLabel}`
        : `正在补目录，第 ${outlineExpansionRound}/${outlineExpansionRoundTotal} 轮：${outlineExpansionStepLabel || `已完成 ${outlineExpansionCompleted}/${outlineExpansionTotal} 轮`}`
      : expanding
        ? paused ? `正文生成已暂停在扩写阶段，最低字数达成 ${wordExpansionProgress}%。` : `正在扩写正文，最低字数达成 ${wordExpansionProgress}%。`
        : originalAuditing
            ? paused
              ? auditAgentMode
                ? `内容矫正已暂停在原方案覆盖 Agent 修复阶段，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal}。${auditAgentStepLabel}`
                : `内容矫正已暂停在原方案覆盖检查阶段，审计 ${auditGroupCompleted}/${auditGroupTotal} 个小节，修复 ${auditFixCompleted}/${auditFixTotal} 个小节。`
              : auditAgentMode
                ? auditAgentFailedSections
                  ? `原方案覆盖 Agent 修复未完成：${auditAgentFailedSections} 个小节需人工核对，任务将继续进入后续流程。`
                  : auditAgentStepCompleted >= auditAgentStepTotal && auditAgentChangedSections
                    ? `原方案覆盖 Agent 修复完成：已回写 ${auditAgentChangedSections} 个小节。`
                    : `正在内容矫正：${auditAgentStepLabel || 'Agent 正在检查并补回原方案内容'}，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal || 5}。`
                : auditFixTotal
                ? `正在内容矫正：补写原方案缺失内容，已完成 ${auditFixCompleted}/${auditFixTotal} 个小节${auditFixFailed ? `，${auditFixFailed} 个需人工核对` : ''}。`
                : `正在内容矫正：检查原方案覆盖情况，已完成 ${auditGroupCompleted}/${auditGroupTotal} 个小节${auditConflictTotal ? `，发现 ${auditConflictTotal} 个需核对来源段` : ''}。`
          : auditing
            ? paused
              ? auditAgentMode
                ? `内容矫正已暂停在 Agent 全文一致性修复阶段，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal}。${auditAgentStepLabel}`
                : `内容矫正已暂停在全文一致性检查阶段，审计 ${auditGroupCompleted}/${auditGroupTotal} 组，修复 ${auditFixCompleted}/${auditFixTotal} 个小节。`
              : auditAgentMode
                ? auditAgentStepCompleted >= auditAgentStepTotal && auditAgentChangedSections
                  ? `Agent 一致性修复完成：已回写 ${auditAgentChangedSections} 个小节。`
                  : `正在内容矫正：${auditAgentStepLabel || 'Agent 正在审计并修复全文'}，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal || 5}。`
                : auditFixTotal
                ? `正在内容矫正：修复一致性冲突，已完成 ${auditFixCompleted}/${auditFixTotal} 个小节${auditFixFailed ? `，${auditFixFailed} 个需人工核对` : ''}。`
                : `正在内容矫正：检查全文一致性，已完成 ${auditGroupCompleted}/${auditGroupTotal} 组${auditConflictTotal ? `，发现 ${auditConflictTotal} 个冲突小节` : ''}。`
            : tableCleaning
              ? paused
                ? `内容矫正已暂停在表格清理阶段，已处理 ${tableCleanupCompleted}/${tableCleanupTotal} 个表格。`
                : tableCleanupTotal
                  ? `正在内容矫正：将表格转换为普通文字描述，已处理 ${tableCleanupCompleted}/${tableCleanupTotal} 个表格，已转换 ${tableCleanupRewritten} 个${tableCleanupSkipped ? `，跳过 ${tableCleanupSkipped} 个` : ''}。`
                  : '正在内容矫正：检查正文中是否存在需要转换的表格。'
              : illustrationPlanning
                ? paused
                  ? `正文生成已暂停在全文图片编排阶段，步骤 ${illustrationPlanningStepCompleted}/${illustrationPlanningStepTotal}。${illustrationPlanningStepLabel}`
                  : `${illustrationPlanningStepLabel || 'Agent 正在阅读全文并编排图片'}，步骤 ${illustrationPlanningStepCompleted}/${illustrationPlanningStepTotal}${illustrationCandidateTotal ? `，候选 ${illustrationCandidateTotal} 项，保留 ${illustrationSelectedTotal} 项` : ''}。`
                : illustrationGenerating
                  ? paused
                    ? `正文生成已暂停在图片生成阶段，已完成 ${illustrationGenerationCompleted}/${illustrationGenerationTotal} 项。${illustrationGenerationCount}`
                    : `${illustrationGenerationStepLabel || '正在根据最终正文生成图片'}，已完成 ${illustrationGenerationCompleted}/${illustrationGenerationTotal} 项。${illustrationGenerationCount}`
                : pausing
                  ? '正在暂停正文生成，已发出的 AI 请求完成后会停止调度新任务。'
                  : running
                    ? latestTaskLog || '正文生成任务正在运行。'
                    : paused
                      ? '正文生成已暂停，可导出当前已完成内容或点击继续。'
                      : completedCount
                        ? `已完成 ${completedVisibleSectionCount}/${visibleSectionCount} 个小节，正文 ${displayedTotalWords} 字。`
                        : '点击生成正文后，目录会实时显示每个小节状态。';
  const progressDescription = launchStarting
    ? CONTENT_LAUNCH_PENDING_DESCRIPTION
    : specializedProgressPhase
      ? humanizeContentTaskLog(String(specializedProgressDescription || ''), titleById)
      : contentProgressView.description;
  const selectedStatus = selectedItem ? outlineMeta.get(selectedItem.id)?.status || 'idle' : 'idle';
  const generationButtonLabel = resolveContentLaunchPendingLabel({
    launchPending,
    taskStatus: task?.status,
    fallbackLabel: pausing
      ? '正在暂停中...'
      : running
        ? '暂停'
        : paused
          ? '继续'
          : canRetryContentCorrection
            ? `重试${contentRetryTargetLabel}`
            : canRetryMinimumWords
              ? '继续补足字数'
              : completedCount === visibleSectionCount && visibleSectionCount
                ? '重新生成正文'
                : completedCount > 0
                  ? '继续生成正文'
                  : '生成正文',
  });
  const editing = Boolean(selectedItem && selectedCanEdit && editingItemId === selectedItem.id);

  const handlePreviewImage = useCallback((src: string, alt: string) => setPreviewImage({ src, alt }), []);

  useEffect(() => {
    if (!outlineData?.outline?.length) {
      setSelectedItemId('');
      return;
    }

    if (!selectedItemId || !visibleLeaves.some((item) => item.id === selectedItemId)) {
      setSelectedItemId(firstLeafId || outlineData.outline[0].id);
    }
  }, [firstLeafId, visibleLeaves, outlineData, selectedItemId]);

  useEffect(() => {
    window.yibiao?.config.load()
      .then((config) => {
        setDeveloperMode(Boolean(config.developer_mode));
        if (config.export_format) {
          setExportFormat(config.export_format);
        }
      })
      .catch((error) => console.warn('读取开发者模式失败', error));
  }, []);

  useEffect(() => {
    if (task?.status !== 'running') {
      setPausePending(false);
    }
  }, [task?.status]);

  useEffect(() => {
    if (shouldClearContentLaunchPending(task?.status)) {
      setLaunchPending(false);
    }
  }, [task?.status]);

  useEffect(() => {
    if (!selectedItem || selectedItem.id === editingItemId) {
      return;
    }
    setEditingItemId(null);
    setIsPreviewing(false);
    setDraftContent('');
  }, [editingItemId, selectedItem]);


  useEffect(() => {
    setBidderNameDraft(bidderName || '');
  }, [bidderName]);

  useEffect(() => {
    setBuyerNameDraft((prev) => prev || buyerName || '');
  }, [buyerName]);

  const subjectIdentity = useMemo(() => analyzeSubjectIdentity({
    bidderName: bidderNameDraft || bidderName,
    buyerName: buyerNameDraft || buyerName,
    tenderMarkdown,
    existingReplacements: subjectReplacements,
  }), [bidderName, bidderNameDraft, buyerName, buyerNameDraft, subjectReplacements, tenderMarkdown]);

  const detectedAliases = useMemo(() => [
    ...subjectIdentity.bidder.aliases,
    ...subjectIdentity.buyer.aliases,
  ].filter((item) => item.evidence || item.confidence !== 'default' || item.needsReview), [subjectIdentity]);

  const readPromptStatus = () => {
    if (!subjectIdentityPromptKey) return null;
    const status = window.localStorage.getItem(subjectIdentityPromptKey);
    return status === 'confirmed' || status === 'dismissed' ? status : null;
  };

  useEffect(() => {
    if (seedAttemptedRef.current) return;
    if (!shouldPromptSubjectIdentityConfirmation({
      bidderName,
      buyerName,
      tenderMarkdown,
      existingReplacements: subjectReplacements,
      promptStatus: readPromptStatus(),
    })) return;
    seedAttemptedRef.current = true;
    setIdentityDialogOpen(true);
  }, [subjectReplacements, bidderName, buyerName, tenderMarkdown, subjectIdentityPromptKey]);

  const confirmSubjectIdentity = async () => {
    const bidder = bidderNameDraft.trim();
    const buyer = buyerNameDraft.trim();
    if (!bidder) {
      showToast('请先填写我方公司全称', 'info');
      return;
    }
    if (!onBidderNameChange || !onSubjectReplacementsChange) {
      showToast('当前项目无法保存投标主体', 'info');
      return;
    }
    try {
      setIdentitySaving(true);
      await onBidderNameChange(bidder);
      const replacements = buildSubjectIdentityReplacements({
        bidderName: bidder,
        buyerName: buyer,
        tenderMarkdown,
        existingReplacements: subjectReplacements,
      });
      await onSubjectReplacementsChange(replacements);
      if (subjectIdentityPromptKey) window.localStorage.setItem(subjectIdentityPromptKey, 'confirmed');
      setIdentityDialogOpen(false);
      showToast('投标主体身份与代称替换表已确认', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存投标主体身份失败', 'error');
    } finally {
      setIdentitySaving(false);
    }
  };

  const openIdentityDialog = () => {
    setBidderNameDraft(bidderNameDraft || bidderName || '');
    setBuyerNameDraft(buyerNameDraft || buyerName || '');
    setIdentityDialogOpen(true);
  };

  const ensureSubjectIdentityConfirmed = () => {
    if (!shouldBlockSubjectIdentityBeforeNext(readPromptStatus())) return true;
    openIdentityDialog();
    showToast('请先确认投标主体后再生成正文', 'info');
    return false;
  };

  const commitBidderName = async (value: string) => {
    const name = value.trim();
    setBidderNameDraft(name);
    if (!onBidderNameChange) return;
    try {
      if (name !== bidderName) {
        await onBidderNameChange(name);
      }
      if (name && onSubjectReplacementsChange && subjectReplacements.length === 0) {
        await onSubjectReplacementsChange(buildSubjectIdentityReplacements({
          bidderName: name,
          buyerName: buyerNameDraft || buyerName,
          tenderMarkdown,
        }));
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存我方公司全称失败', 'error');
    }
  };

  const renderAliasCandidates = (title: string, aliases: SubjectAliasCandidate[]) => (
    <div className="subject-identity-alias-panel">
      <strong>{title}</strong>
      <div className="subject-identity-alias-list">
        {aliases.map((item) => (
          <span className={`subject-identity-alias-chip${item.needsReview ? ' needs-review' : ''}`} key={`${item.group}-${item.alias}`}>
            {item.alias}
            {item.needsReview && <em>需确认</em>}
          </span>
        ))}
      </div>
    </div>
  );

  const applyDraftWordControl = (options: ContentGenerationOptions) => {
    const prefill = resolvePrefillWordControlOptions(
      options,
      outlineWordControlOptions || outlineData?.word_control_options,
      outlineWordControlSnapshot || outlineData?.word_control_snapshot,
    );
    const next = { ...options, ...prefill };
    setDraftGenerationOptions(next);
    setDraftWordWanInputs(wordWanInputsFromOptions(prefill));
    return next;
  };

  const updateWordWanInput = (field: OutlineWordWanField, raw: string) => {
    const next = sanitizeWordWanInput(raw);
    setDraftWordWanInputs((prev) => ({ ...prev, [field]: next }));
    setDraftGenerationOptions((prev) => ({ ...prev, [field]: normalizeWordWan(next) }));
  };

  const commitWordWanInput = (field: OutlineWordWanField) => {
    setDraftWordWanInputs((prev) => {
      const formatted = formatWordWanInput(prev[field]);
      setDraftGenerationOptions((current) => ({ ...current, [field]: normalizeWordWan(formatted) }));
      return { ...prev, [field]: formatted };
    });
  };

  const stepWordWanField = (field: OutlineWordWanField, delta: number) => {
    const next = stepWordWanInput(draftWordWanInputs[field], delta);
    setDraftWordWanInputs((prev) => ({ ...prev, [field]: next }));
    setDraftGenerationOptions((prev) => ({ ...prev, [field]: normalizeWordWan(next) }));
  };

  const renderWordWanStepper = (field: OutlineWordWanField, label: string) => (
    <label>
      <span>{label}</span>
      <div className="outline-v2-word-stepper">
        <button
          type="button"
          aria-label={`减少${label}`}
          disabled={generationStrategyLocked || normalizeWordWan(draftWordWanInputs[field]) <= 0}
          onClick={() => stepWordWanField(field, -WORD_WAN_INPUT_STEP)}
        >
          −
        </button>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={draftWordWanInputs[field]}
          disabled={generationStrategyLocked}
          onChange={(event) => updateWordWanInput(field, event.target.value)}
          onBlur={() => commitWordWanInput(field)}
        />
        <button
          type="button"
          aria-label={`增加${label}`}
          disabled={generationStrategyLocked}
          onClick={() => stepWordWanField(field, WORD_WAN_INPUT_STEP)}
        >
          +
        </button>
      </div>
    </label>
  );

  const openGenerationDialog = () => {
    if (!ensureSubjectIdentityConfirmed()) return;
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    if (taskInFlight || launchPending) {
      showToast('正文生成任务进行中，请暂停后再修改配置', 'info');
      return;
    }

    applyDraftWordControl(normalizeGenerationOptions(contentGenerationOptions, leaves.length, isExpansionWorkflow));
    setGenerationDialogOpen(true);
  };

  const saveDraftGenerationOptions = async (showSuccess: boolean) => {
    const normalizedDraftOptions = {
      ...normalizeGenerationOptions(draftGenerationOptions, leaves.length, isExpansionWorkflow),
      ...normalizeOutlineWordControlOptions(draftGenerationOptions),
    };
    const currentOptions = contentGenerationOptions
      ? { ...defaultContentGenerationOptions, ...contentGenerationOptions }
      : normalizeGenerationOptions(undefined, leaves.length, isExpansionWorkflow);
    const nextOptions = paused ? currentOptions : normalizedDraftOptions;
    await onContentGenerationOptionsChange(nextOptions);
    applyDraftWordControl(normalizeGenerationOptions(nextOptions, leaves.length, isExpansionWorkflow));

    if (showSuccess) {
      setGenerationDialogOpen(false);
      showToast('正文生成配置已保存', 'success');
    }

    return nextOptions;
  };

  const saveGenerationOptions = async () => {
    try {
      await saveDraftGenerationOptions(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '正文生成配置保存失败', 'error');
    }
  };

  const shouldAskMinimumWordsChoice = () => leaves.length > 0
    && completedCount === leaves.length
    && !canRetryMinimumWords
    && minimumWords > 0
    && expandableWords < minimumWords;

  const openGenerationChoiceOrDialog = () => {
    if (!ensureSubjectIdentityConfirmed()) return;
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    if (taskInFlight || launchPending) {
      showToast('正文生成任务进行中，请暂停后再修改配置', 'info');
      return;
    }

    const savedOptions = normalizeGenerationOptions(contentGenerationOptions, leaves.length, isExpansionWorkflow);
    if (shouldAskMinimumWordsChoice()) {
      setPendingMinimumWordsChoice({
        options: savedOptions,
        config: null,
        currentWords: expandableWords,
        minimumWords,
      });
      return;
    }

    applyDraftWordControl(savedOptions);
    setGenerationDialogOpen(true);
  };

  const pauseGeneration = async () => {
    if (!running) {
      return;
    }

    setPausePending(true);
    try {
      await window.yibiao?.tasks.pauseContentGeneration();
      showToast('正在暂停正文生成，当前 AI 请求完成后会停止调度新任务', 'info');
    } catch (error) {
      setPausePending(false);
      showToast(error instanceof Error ? error.message : '暂停正文生成失败', 'error');
    }
  };

  const startContentTask = async (payload: Record<string, unknown>) => {
    if (launchPending || running || pausing) {
      return;
    }
    setLaunchPending(true);
    try {
      const started = await window.yibiao?.tasks.startContentGeneration(payload);
      if (started && typeof started === 'object' && 'task_id' in started) {
        onTaskStarted?.(started as BackgroundTaskState);
        if (shouldClearContentLaunchPending((started as BackgroundTaskState).status)) {
          setLaunchPending(false);
        }
        return;
      }
      setLaunchPending(false);
      throw new Error('启动正文生成任务失败');
    } catch (error) {
      setLaunchPending(false);
      throw error;
    }
  };

  const resumeGeneration = async () => {
    if (!paused) {
      return;
    }

    try {
      await startContentTask({ resume: true });
      showToast('已继续正文生成任务', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '继续正文生成失败', 'error');
    }
  };

  const retryContentCorrection = async () => {
    if (!canRetryContentCorrection) {
      return;
    }

    try {
      await startContentTask({ retryContentCorrection: true });
      showToast(`${contentRetryTargetLabel}重试任务已在后台启动`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : `重试${contentRetryTargetLabel}失败`, 'error');
    }
  };

  const rerunIllustrations = async () => {
    if (!contentIllustrationPlan || taskBlocksGeneration) {
      return;
    }

    try {
      await startContentTask({ rerunIllustrations: true });
      showToast('仅重新配图任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动仅重新配图任务失败', 'error');
    }
  };

  const handleGenerationButtonClick = () => {
    if (launchPending) {
      return;
    }
    if (running) {
      void pauseGeneration();
      return;
    }
    if (paused) {
      void resumeGeneration();
      return;
    }
    if (canRetryContentCorrection) {
      void retryContentCorrection();
      return;
    }
    if (completedCount === leaves.length && leaves.length) {
      void openGenerationChoiceOrDialog();
      return;
    }
    void openGenerationDialog();
  };

  const launchContentGeneration = async ({
    savedGenerationOptions,
    regenerate,
    contentGenerationAction,
  }: {
    savedGenerationOptions: ContentGenerationOptions;
    regenerate: boolean;
    contentGenerationAction: ContentGenerationAction;
  }) => {
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }

    if (regenerate) {
      setEditingItemId(null);
      setIsPreviewing(false);
      setDraftContent('');
    }

    await startContentTask({
      regenerate,
      referenceKnowledgeDocumentIds,
      referenceKnowledgeItemIds,
      generationOptions: {
        useMermaidImages: savedGenerationOptions.useMermaidImages,
        maxMermaidImages: savedGenerationOptions.maxMermaidImages,
        useHtmlImages: savedGenerationOptions.useHtmlImages,
        maxHtmlImages: savedGenerationOptions.maxHtmlImages,
        htmlImageTypes: savedGenerationOptions.htmlImageTypes,
        tableRequirement: savedGenerationOptions.tableRequirement,
        fillFixedFormatNodes: savedGenerationOptions.fillFixedFormatNodes !== false,
        enableConsistencyAudit: savedGenerationOptions.enableConsistencyAudit,
        consistencyRepairMode: savedGenerationOptions.consistencyRepairMode,
        enableOriginalPlanCoverageAudit: isExpansionWorkflow && savedGenerationOptions.enableOriginalPlanCoverageAudit,
        originalPlanCoverageRepairMode: isExpansionWorkflow ? savedGenerationOptions.originalPlanCoverageRepairMode : undefined,
        minWordsWan: savedGenerationOptions.minWordsWan ?? 0,
        maxWordsWan: savedGenerationOptions.maxWordsWan ?? 0,
        wordsPerSectionWan: savedGenerationOptions.wordsPerSectionWan ?? 0,
        forceSectionWords: savedGenerationOptions.forceSectionWords === true,
      },
    });
    setGenerationDialogOpen(false);
    setPendingMinimumWordsChoice(null);
    showToast(contentGenerationAction === 'retry_minimum_words' ? '正文补足字数任务已在后台启动' : regenerate ? '正文重新生成任务已在后台启动' : '正文生成任务已在后台启动', 'success');
  };

  const startGeneration = async () => {
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }

    try {
      const savedGenerationOptions = await saveDraftGenerationOptions(false);
      if (shouldAskMinimumWordsChoice()) {
        setPendingMinimumWordsChoice({
          options: savedGenerationOptions,
          config: null,
          currentWords: expandableWords,
          minimumWords,
        });
        setGenerationDialogOpen(false);
        return;
      }

      const launchDecision = {
        visibleCompletedCount: completedCount,
        visibleSectionCount,
        canRetryMinimumWords,
        canRetryContentCorrection,
      };
      const regenerate = shouldRegenerateBodyOnLaunch(launchDecision);
      const contentGenerationAction: ContentGenerationAction = resolveContentGenerationLaunchAction(launchDecision);
      await launchContentGeneration({ savedGenerationOptions, regenerate, contentGenerationAction });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文生成任务失败', 'error');
    }
  };

  const continueMinimumWordsExpansion = async () => {
    if (!pendingMinimumWordsChoice) {
      return;
    }

    try {
      await launchContentGeneration({
        savedGenerationOptions: pendingMinimumWordsChoice.options,
        regenerate: false,
        contentGenerationAction: 'retry_minimum_words',
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文补足字数任务失败', 'error');
    }
  };

  const regenerateAfterMinimumWordsChoice = async () => {
    if (!pendingMinimumWordsChoice) {
      return;
    }

    try {
      await launchContentGeneration({
        savedGenerationOptions: pendingMinimumWordsChoice.options,
        regenerate: true,
        contentGenerationAction: 'regenerate',
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文重新生成任务失败', 'error');
    }
  };

  const startSectionRegeneration = async () => {
    if (!outlineData?.outline?.length || !requirementItem) {
      return;
    }

    try {
      const savedGenerationOptions = normalizeGenerationOptions(contentGenerationOptions, leaves.length, isExpansionWorkflow);
      await startContentTask({
        regenerate: true,
        targetItemId: requirementItem.id,
        requirement: regenerateRequirement,
        generationOptions: {
          useMermaidImages: savedGenerationOptions.useMermaidImages,
          maxMermaidImages: savedGenerationOptions.maxMermaidImages,
          useHtmlImages: savedGenerationOptions.useHtmlImages,
          maxHtmlImages: savedGenerationOptions.maxHtmlImages,
          htmlImageTypes: savedGenerationOptions.htmlImageTypes,
          tableRequirement: savedGenerationOptions.tableRequirement,
          fillFixedFormatNodes: savedGenerationOptions.fillFixedFormatNodes !== false,
          enableConsistencyAudit: savedGenerationOptions.enableConsistencyAudit,
          consistencyRepairMode: savedGenerationOptions.consistencyRepairMode,
          enableOriginalPlanCoverageAudit: isExpansionWorkflow && savedGenerationOptions.enableOriginalPlanCoverageAudit,
          originalPlanCoverageRepairMode: isExpansionWorkflow ? 'normal' : undefined,
        },
      });
      setSelectedItemId(requirementItem.id);
      setRequirementItem(null);
      setRegenerateRequirement('');
      showToast('小节重新生成任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动小节重新生成失败', 'error');
    }
  };


  const runDiagnosticExport = async (kind: 'markdown' | 'word' | 'bundle') => {
    if (diagnosticExporting) return;
    try {
      setDiagnosticExporting(kind);
      if (kind === 'bundle') {
        await exportSectionDiagnosticBundle();
        showToast('已下载全部已生成小节的 Markdown 和 Word', 'success');
        return;
      }
    if (!selectedItem || !selectedCanEdit || !selectedContent.trim()) {
        showToast('请先选择一个已生成正文的叶子小节', 'info');
        return;
      }
      if (kind === 'markdown') {
        await exportSectionDiagnosticMarkdown(selectedItem.id);
        showToast('已下载当前小节 Markdown', 'success');
        return;
      }
      await exportSectionDiagnosticWord(selectedItem.id);
      showToast('已下载当前小节 Word', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '诊断导出失败', 'error');
    } finally {
      setDiagnosticExporting(null);
    }
  };


  const startEditingContent = () => {
    if (taskBlocksGeneration) {
      showToast('请先完成当前正文生成任务，再编辑正文', 'info');
      return;
    }

    if (!selectedItem || !selectedCanEdit) {
      showToast('请选择一个叶子小节后再编辑正文', 'info');
      return;
    }

    setEditingItemId(selectedItem.id);
    setIsPreviewing(false);
    setDraftContent(stripInternalOfficialLocationDecorations(selectedContent));
  };

  const togglePreview = () => {
    setIsPreviewing((prev) => !prev);
  };

  const toggleWorkspaceFullscreen = () => {
    setWorkspaceFullscreen((prev) => !prev);
  };

  const cancelEditingContent = () => {
    setEditingItemId(null);
    setIsPreviewing(false);
    setDraftContent('');
  };

  const saveEditingContent = async () => {
    if (taskBlocksGeneration) {
      showToast('当前正文生成任务正在运行或已暂停，暂不能保存正文', 'info');
      return;
    }

    if (!selectedItem || !selectedIsLeaf || !outlineData?.outline?.length) {
      return;
    }

    try {
      await onContentSaved(selectedItem, draftContent);
      setEditingItemId(null);
      setIsPreviewing(false);
      showToast('正文已保存', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '正文保存失败', 'error');
    }
  };

  const renderTree = (items: OutlineItem[], level = 0): ReactNode => items.map((item) => {
    const meta = outlineMeta.get(item.id);
    const status = meta?.status || 'idle';
    const isLeaf = !item.children?.length;
    const leafCount = countContentInventoryLeaves(item.children || [], sections);
    const words = meta?.words || 0;
    const hasChildren = Boolean(item.children?.length);
    const isExpanded = expandedItems.has(item.id);

    return (
      <div
        className="content-outline-node"
        key={item.id}
        style={{ '--content-level': Math.min(level, 4) } as CSSProperties}
      >
        <div className={`content-outline-item is-${status}${selectedItemId === item.id ? ' is-active' : ''}`}>
          {hasChildren ? (
            <button
              type="button"
              className="content-outline-group-toggle"
              aria-label={`${isExpanded ? '折叠' : '展开'} ${item.title}`}
              aria-expanded={isExpanded}
              onClick={() => setExpandedItems((previous) => {
                const next = new Set(previous);
                if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                return next;
              })}
            >{isExpanded ? '⌄' : '›'}</button>
          ) : <span className="content-outline-dot" aria-hidden="true" />}
          <button type="button" className="content-outline-select" onClick={() => setSelectedItemId(item.id)}>
            <span className="content-outline-text">
              <strong>{sourceHeadingTitle(item) ?? formatOutlineTitle(displayIds.get(item.id) || item.id, item.title, exportFormat.headings[Math.min(level, 5)])}</strong>
              <small>{isLeaf ? `${statusLabels[status]} · ${words} 字` : `${statusLabels[status]} · ${leafCount} 个小节 · ${words} 字`}</small>
            </span>
          </button>
          {isLeaf && (status === 'success' || status === 'error') ? (
            <Popover.Root
              open={confirmRegenerateItem?.id === item.id}
              onOpenChange={(open) => setConfirmRegenerateItem(open ? item : null)}
            >
              <Popover.Trigger asChild>
                <em
                  className="is-clickable"
                  onClick={(event) => {
                    event.stopPropagation();
                  }}
                >{statusLabels[status]}</em>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content className="content-regenerate-popover" side="top" align="end" sideOffset={8}>
                  <strong>重新生成此小节？</strong>
                  <span>{status === 'error' ? '将重新尝试生成失败的小节。' : '将覆盖当前正文内容。'}</span>
                  <div>
                    <button
                      type="button"
                      className="primary-action"
                      disabled={taskBlocksGeneration}
                      onClick={() => {
                        setRequirementItem(item);
                        setRegenerateRequirement('');
                        setConfirmRegenerateItem(null);
                      }}
                    >是</button>
                    <Popover.Close className="secondary-action" type="button">否</Popover.Close>
                  </div>
                  <Popover.Arrow className="content-regenerate-popover-arrow" />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          ) : (
            <em>{statusLabels[status]}</em>
          )}
        </div>
        {hasChildren && isExpanded ? renderTree(item.children!, level + 1) : null}
      </div>
    );
  });

  if (!outlineData?.outline?.length) {
    return (
      <div className="plan-step-body content-generation-page">
        <section className="markdown-empty-state content-generation-empty">
          <strong>暂无目录</strong>
          <p>请先在目录生成步骤完成来自招标文件的目录结构，再进入正文生成。</p>
        </section>
      </div>
    );
  }

  return (
    <div className={`plan-step-body content-generation-page${showIllustrationStats ? ' has-dev-stats' : ''}`}>
      <section className="content-generation-command-bar">
        <div>
          <span className="section-kicker">STEP 04</span>
          <strong>正文生成</strong>
          <p>按锁定的正式目录分阶段进行：先填空，再撰写技术方案，只扩写可扩写章节一次，最后做覆盖与一致性检查。</p>
        </div>
        <div className="content-generation-stats" aria-label="正文生成统计">
          <span><strong>{visibleSectionCount}</strong> 个小节</span>
          <span><strong>{completedVisibleSectionCount}</strong> 已完成</span>
          <span><strong>{displayedTotalWords}</strong> 字数</span>
          {wordControlTargetLabel ? (
            <span>
              <strong>{wordControlTargetLabel}</strong>
              字数目标
            </span>
          ) : null}
        </div>
        <div className="content-generation-actions">
          {onRefresh ? <WorkflowRefreshButton onClick={onRefresh} /> : null}
          <button
            type="button"
            className="outline-config-action"
            onClick={openGenerationDialog}
            disabled={taskInFlight || launchPending || !leaves.length}
            aria-label="打开正文生成配置"
            title="正文生成配置"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 15.5A3.5 3.5 0 1 0 12 8a3.5 3.5 0 0 0 0 7.5Z" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.05.05a2 2 0 0 1-2.83 2.83l-.05-.05a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.04 1.56V21a2 2 0 0 1-4 0v-.08a1.7 1.7 0 0 0-1.04-1.56 1.7 1.7 0 0 0-1.87.34l-.05.05a2 2 0 0 1-2.83-2.83l.05-.05A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.04H3a2 2 0 0 1 0-4h.08A1.7 1.7 0 0 0 4.6 8.93a1.7 1.7 0 0 0-.34-1.87l-.05-.05a2 2 0 0 1 2.83-2.83l.05.05a1.7 1.7 0 0 0 1.87.34A1.7 1.7 0 0 0 10 3.01V3a2 2 0 0 1 4 0v.08a1.7 1.7 0 0 0 1.04 1.56 1.7 1.7 0 0 0 1.87-.34l.05-.05a2 2 0 0 1 2.83 2.83l-.05.05a1.7 1.7 0 0 0-.34 1.87 1.7 1.7 0 0 0 1.56 1.04H21a2 2 0 0 1 0 4h-.08A1.7 1.7 0 0 0 19.4 15Z" />
            </svg>
          </button>
          <button type="button" className="primary-action" onClick={handleGenerationButtonClick} disabled={pausing || launchPending || !leaves.length}>
            {generationButtonLabel}
          </button>
        </div>
      </section>

      {(onBidderNameChange || onSubjectReplacementsChange) && (
        <details className="content-generation-project-context">
          <summary>项目上下文与投标主体</summary>
          <div className="content-generation-project-context-body">
            {onBidderNameChange && (
              <label className="content-generation-config-row">
                <span><strong>投标人法定全称</strong></span>
                <input
                  type="text"
                  value={bidderNameDraft}
                  onChange={(event) => setBidderNameDraft(event.target.value)}
                  onBlur={(event) => { void commitBidderName(event.target.value); }}
                  placeholder="请填写营业执照上的企业全称"
                />
              </label>
            )}
            {onSubjectReplacementsChange && (
              <SubjectReplacementCard value={subjectReplacements} onChange={onSubjectReplacementsChange} onConfirmIdentity={openIdentityDialog} />
            )}
          </div>
        </details>
      )}

      {showIllustrationStats && (
        <aside className="content-dev-stats-panel" aria-label="开发者配图统计">
          <div className="content-dev-stats-summary">
            <strong>配图统计</strong>
            <span>共编排 <b>{illustrationPlannedTotal}</b>，成功 <b>{illustrationSuccessTotal}</b></span>
          </div>
          {illustrationKinds.map((kind) => (
            <span className="content-dev-image-stat" key={kind}>
              <strong>{illustrationKindLabels[kind]}</strong>
              编排 <b>{illustrationStats[kind].planned}</b>
              成功 <b>{illustrationStats[kind].success}</b>
            </span>
          ))}
          <button
            type="button"
            className="secondary-action content-dev-stats-action"
            disabled={taskBlocksGeneration}
            onClick={() => void rerunIllustrations()}
          >仅重新配图</button>
        </aside>
      )}

      <section className={`content-generation-workspace${workspaceFullscreen ? ' is-fullscreen' : ''}`}>
        <aside className="content-outline-panel">
          <div className="analysis-result-head">
            <strong>标书目录</strong>
            <span>{visibleSectionCount} 个小节</span>
          </div>
          <div className={`content-outline-stats${statsCollapsed ? ' is-collapsed' : ''}`}>
            <button type="button" onClick={() => setStatsCollapsed((prev) => !prev)} aria-expanded={!statsCollapsed}>
              <span>{displayProgressLabel}</span>
              <strong>{displayProgressCount}</strong>
              <em>{statsCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!statsCollapsed && (
              <div className="content-outline-stats-body">
                <div className={progressTrackClass} aria-label={`${progressPhaseLabel}进度 ${displayProgress}%`}>
                  <span style={{ width: `${displayProgress}%` }} />
                </div>
                <p>{progressDescription}</p>
                {failedCount > 0 && <small>失败 {failedCount} 项生成任务</small>}
              </div>
            )}
          </div>
          <div className="content-outline-list">
            {renderTree(visibleOutline)}
          </div>
        </aside>

        <article className="content-reader-panel">
          <div className="content-reader-head">
            <div>
              <span className="section-kicker">正文内容</span>
              <strong>{selectedItem?.title || '选择小节'}</strong>
              <p>{selectedItem?.description || '选择左侧目录项查看生成正文。'}</p>
            </div>
            <div className="content-reader-actions">
              <span className={`content-status-badge is-${selectedStatus}`}>{statusLabels[selectedStatus]}</span>
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className="secondary-action"
                    disabled={Boolean(diagnosticExporting) || (!canExportSelectedSection && exportableLeafCount === 0)}
                  >
                    {diagnosticExporting ? '导出中...' : '诊断导出'}
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content className="content-diagnostic-export-popover" side="bottom" align="end" sideOffset={8}>
                    <strong>诊断导出</strong>
                    <span>对照已保存的小节 Markdown 和按同样规则编译的单节 Word，判断排版问题出在正文生成还是正式套版导出。</span>
                    <button
                      type="button"
                      className="secondary-action"
                      disabled={Boolean(diagnosticExporting) || !canExportSelectedSection}
                      onClick={() => { void runDiagnosticExport('markdown'); }}
                    >导出当前小节 Markdown</button>
                    <button
                      type="button"
                      className="secondary-action"
                      disabled={Boolean(diagnosticExporting) || !canExportSelectedSection}
                      onClick={() => { void runDiagnosticExport('word'); }}
                    >导出当前小节 Word</button>
                    <button
                      type="button"
                      className="secondary-action"
                      disabled={Boolean(diagnosticExporting) || exportableLeafCount === 0}
                      onClick={() => { void runDiagnosticExport('bundle'); }}
                    >导出全部已生成小节</button>
                    <Popover.Arrow className="content-diagnostic-export-popover-arrow" />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              {editing ? (
                <>
                  <button type="button" className={isPreviewing ? 'secondary-action' : 'primary-action'} onClick={togglePreview}>
                    {isPreviewing ? '编辑' : '预览'}
                  </button>
                  <button type="button" className="primary-action" onClick={saveEditingContent} disabled={taskBlocksGeneration}>保存</button>
                  <button type="button" className="secondary-action" onClick={cancelEditingContent}>取消</button>
                </>
              ) : (
                <button type="button" className="secondary-action" onClick={startEditingContent} disabled={!selectedItem || !selectedCanEdit || taskBlocksGeneration}>编辑</button>
              )}
              <button
                type="button"
                className={workspaceFullscreen ? 'primary-action' : 'secondary-action'}
                onClick={toggleWorkspaceFullscreen}
                aria-label={workspaceFullscreen ? '退出全屏' : '全屏查看目录和正文'}
                title={workspaceFullscreen ? '退出全屏（Esc）' : '全屏查看目录和正文'}
              >
                {workspaceFullscreen ? '退出全屏' : '全屏'}
              </button>
            </div>
          </div>

          {selectedItem && selectedIsLeaf && editing && !isPreviewing ? (
            <MarkdownEditor
              value={draftContent}
              onChange={setDraftContent}
              placeholder="输入 Markdown 正文..."
              disabled={taskBlocksGeneration}
              showFullscreen={false}
            />
          ) : selectedItem && selectedIsLeaf && editing && isPreviewing ? (
            <MarkdownFullscreenViewer className="markdown-viewer content-generation-output export-format-preview" style={exportFormatPreviewStyle} title="正文预览全屏查看" showFullscreen={false}>
              {draftContent.trim() ? (
                <MarkdownContent content={draftContent} onPreviewImage={handlePreviewImage} />
              ) : (
                <p className="content-editor-empty">暂无预览内容</p>
              )}
            </MarkdownFullscreenViewer>
          ) : selectedItem && selectedContent.trim() ? (
            <MarkdownFullscreenViewer key={selectedItem.id} className="markdown-viewer content-generation-output export-format-preview" style={exportFormatPreviewStyle} title={`${selectedItem.title}全屏查看`} showFullscreen={false}>
              <MarkdownContent content={selectedContent} onPreviewImage={handlePreviewImage} />
            </MarkdownFullscreenViewer>
          ) : selectedItem && selectedIsLeaf ? (
            <div className="markdown-empty-state content-generation-empty">
              <strong>{getLeafStatus(selectedItem, sections) === 'error' ? sections[selectedItem.id]?.error || '正文生成失败' : '正文待生成'}</strong>
              <p>{taskInFlight ? '如果该小节正在生成，模型返回内容后会实时显示在这里。' : paused ? '任务已暂停，可先导出当前内容或点击继续。' : '点击生成正文后，后台会按目录小节生成内容。'}</p>
            </div>
          ) : (
            <div className="markdown-empty-state content-generation-empty">
              <strong>当前是目录分组</strong>
              <p>该目录下包含 {selected?.sectionCount || 0} 个小节，请选择叶子小节查看具体正文。</p>
            </div>
          )}
        </article>
      </section>


      <Dialog.Root open={identityDialogOpen} onOpenChange={(open) => !identitySaving && setIdentityDialogOpen(open)}>
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="subject-identity-dialog" aria-describedby={undefined}>
            <div className="content-regenerate-card-head">
              <div>
                <Dialog.Title>确认投标主体与代称替换</Dialog.Title>
                <Dialog.Description>
                  系统会基于招标文件自动建议代称，确认后用于正文落库前的确定性替换。
                </Dialog.Description>
              </div>
              <Dialog.Close className="detail-help-close" type="button" aria-label="关闭主体确认弹窗" disabled={identitySaving}>×</Dialog.Close>
            </div>

            <div className="subject-identity-form-grid">
              <label>
                <span>我方公司全称</span>
                <input
                  value={bidderNameDraft}
                  onChange={(event) => setBidderNameDraft(event.target.value)}
                  placeholder="请填写营业执照上的企业全称"
                  autoComplete="off"
                />
              </label>
              <label>
                <span>采购人/招标人全称</span>
                <input
                  value={buyerNameDraft}
                  onChange={(event) => setBuyerNameDraft(event.target.value)}
                  placeholder="系统会优先从招标解析的甲方信息带出"
                  autoComplete="off"
                />
              </label>
            </div>

            <div className="subject-identity-preview">
              {renderAliasCandidates('我方代称', subjectIdentity.bidder.aliases)}
              {renderAliasCandidates('采购人代称', subjectIdentity.buyer.aliases)}
            </div>

            {detectedAliases.length > 0 && (
              <div className="subject-identity-evidence-card">
                <span className="section-kicker">自动识别证据</span>
                <div className="subject-identity-evidence-list">
                  {detectedAliases.map((item) => (
                    <div className={`subject-identity-evidence-item${item.needsReview ? ' needs-review' : ''}`} key={`evidence-${item.group}-${item.alias}`}>
                      <div>
                        <strong>{item.alias}</strong>
                        <span>{item.group === 'bidder' ? '我方组' : '采购人组'} · {item.reason}</span>
                      </div>
                      {item.evidence && <p>{item.evidence}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="subject-identity-dialog-actions">
              <Dialog.Close
                className="secondary-action"
                type="button"
                disabled={identitySaving}
                onClick={() => {
                  if (subjectIdentityPromptKey) window.localStorage.setItem(subjectIdentityPromptKey, 'dismissed');
                }}
              >
                稍后处理
              </Dialog.Close>
              <button type="button" className="primary-action" onClick={() => void confirmSubjectIdentity()} disabled={identitySaving}>
                {identitySaving ? '保存中...' : '确认使用'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={generationDialogOpen}
        onOpenChange={(open) => {
          setGenerationDialogOpen(open);
          if (!open) {
            setKnowledgePickerOpen(false);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content
            className="content-generation-config-card"
            aria-describedby={undefined}
            onInteractOutside={(event) => { if (knowledgePickerOpen) event.preventDefault(); }}
            onEscapeKeyDown={(event) => { if (knowledgePickerOpen) event.preventDefault(); }}
          >
            <div className="content-regenerate-card-head">
              <Dialog.Title>正文生成配置</Dialog.Title>
            </div>
            <div className="content-generation-config-list">
              <div className="content-generation-config-row content-generation-knowledge-row">
                <div>
                  <strong>参考知识库</strong>
                </div>
                <div className="content-generation-knowledge-control">
                  <span>{referenceKnowledgeDocumentIds.length ? `已选择 ${referenceKnowledgeDocumentIds.length} 个企业知识库文档` : '未选择企业知识库'}</span>
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => setKnowledgePickerOpen(true)}
                    disabled={generationStrategyLocked || taskInFlight}
                  >
                    选择
                  </button>
                </div>
              </div>
              <section className="outline-v2-word-control">
                <div className="outline-generation-config-head">
                  <strong>全文字数预设</strong>
                  <span>空或 0 表示不控制</span>
                </div>
                <div className="outline-v2-word-control-grid">
                  {renderWordWanStepper('minWordsWan', '最少字数（万）')}
                  {renderWordWanStepper('maxWordsWan', '最多字数（万）')}
                  {renderWordWanStepper('wordsPerSectionWan', '每小节字数（万）')}
                </div>
                <label className="outline-v2-force-section-words">
                  <span>
                    <strong>强控小节字数</strong>
                    <small>开启后优先控制每小节字数；未开启时仅控制总字数。</small>
                  </span>
                  <span className="yb-switch-control">
                    <input
                      type="checkbox"
                      checked={draftGenerationOptions.forceSectionWords === true}
                      disabled={generationStrategyLocked}
                      onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, forceSectionWords: event.target.checked }))}
                    />
                    <span className="yb-switch-track" aria-hidden="true">
                      <span className="yb-switch-thumb" />
                    </span>
                  </span>
                </label>
              </section>
              <label className="content-generation-config-row">
                <span>
                  <strong>表格需求</strong>
                </span>
                <select
                  value={draftGenerationOptions.tableRequirement}
                  disabled={generationStrategyLocked}
                  onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, tableRequirement: event.target.value as ContentTableRequirement }))}
                >
                  {tableRequirementOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="content-generation-config-row">
                <span>
                  <strong>全文一致性审计</strong>
                </span>
                <Switch.Root
                  className="content-generation-switch"
                  checked={draftGenerationOptions.enableConsistencyAudit}
                  disabled={generationStrategyLocked}
                  onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, enableConsistencyAudit: checked }))}
                  aria-label="是否启用全文一致性审计"
                >
                  <Switch.Thumb className="content-generation-switch-thumb" />
                </Switch.Root>
              </label>
              <label className="content-generation-config-row">
                <span>
                  <strong>填充固定格式节点</strong>
                  <small>保留招标文件的目录、表格和版式，只填写有依据的内容；资料不足处标记待补充。</small>
                </span>
                <Switch.Root
                  className="content-generation-switch"
                  checked={draftGenerationOptions.fillFixedFormatNodes !== false}
                  disabled={generationStrategyLocked}
                  onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, fillFixedFormatNodes: checked }))}
                  aria-label="是否填充固定格式节点"
                >
                  <Switch.Thumb className="content-generation-switch-thumb" />
                </Switch.Root>
              </label>
              {draftGenerationOptions.enableConsistencyAudit && (
                <label className="content-generation-config-row">
                  <span>
                    <strong>一致性修复方式</strong>
                  </span>
                  <select
                    value={draftGenerationOptions.consistencyRepairMode}
                    disabled={generationStrategyLocked}
                    onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, consistencyRepairMode: event.target.value as ConsistencyRepairMode }))}
                  >
                    {consistencyRepairModeOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                  </select>
                </label>
              )}
              {isExpansionWorkflow && (
                <>
                  <label className="content-generation-config-row">
                    <span>
                      <strong>原方案覆盖审计</strong>
                    </span>
                    <Switch.Root
                      className="content-generation-switch"
                      checked={draftGenerationOptions.enableOriginalPlanCoverageAudit}
                      disabled={generationStrategyLocked}
                      onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, enableOriginalPlanCoverageAudit: checked }))}
                      aria-label="是否启用原方案覆盖审计"
                    >
                      <Switch.Thumb className="content-generation-switch-thumb" />
                    </Switch.Root>
                  </label>
                  {draftGenerationOptions.enableOriginalPlanCoverageAudit && (
                    <label className="content-generation-config-row">
                      <span>
                        <strong>原方案覆盖修复方式</strong>
                      </span>
                      <select
                        value={draftGenerationOptions.originalPlanCoverageRepairMode}
                        disabled={generationStrategyLocked}
                        onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, originalPlanCoverageRepairMode: event.target.value as OriginalPlanCoverageRepairMode }))}
                      >
                        {originalPlanCoverageRepairModeOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                  )}
                </>
              )}
            </div>
            <ContentKnowledgePicker
              open={knowledgePickerOpen}
              selectedIds={referenceKnowledgeDocumentIds}
              selectedItemIds={referenceKnowledgeItemIds}
              disabled={generationStrategyLocked || taskInFlight}
              onOpenChange={setKnowledgePickerOpen}
              onSave={async (documentIds, itemIds) => {
                await onReferenceKnowledgeChange?.(documentIds, itemIds);
              }}
            />
            <div className="content-regenerate-actions">
              <Dialog.Close className="secondary-action" type="button">取消</Dialog.Close>
              <button type="button" className="secondary-action" onClick={saveGenerationOptions} disabled={taskInFlight || paused}>
                保存配置
              </button>
              {!paused && <button type="button" className="primary-action" onClick={startGeneration} disabled={taskBlocksGeneration}>{canRetryMinimumWords ? '继续补足字数' : '开始生成'}</button>}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={Boolean(pendingMinimumWordsChoice)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingMinimumWordsChoice(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="content-generation-config-card">
            <div className="content-regenerate-card-head">
              <span className="section-kicker">补齐字数</span>
              <Dialog.Title>正文已生成，是否继续补齐字数？</Dialog.Title>
              <Dialog.Description>
                当前全文 {displayedTotalWords} 字。可以保留现有正文继续补齐，也可以清空后重新生成。
              </Dialog.Description>
            </div>
            <div className="content-generation-config-note">
              选择“继续补齐字数”会保留已生成正文，仅执行补目录和正文扩写；选择“清空重新生成”会覆盖当前全部正文。
            </div>
            <div className="content-regenerate-actions">
              <Dialog.Close className="secondary-action" type="button">取消</Dialog.Close>
              <button type="button" className="secondary-action" onClick={regenerateAfterMinimumWordsChoice} disabled={taskBlocksGeneration}>清空重新生成</button>
              <button type="button" className="primary-action" onClick={continueMinimumWordsExpansion} disabled={taskBlocksGeneration}>继续补齐字数</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={Boolean(requirementItem)}
        onOpenChange={(open) => {
          if (!open) {
            setRequirementItem(null);
            setRegenerateRequirement('');
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="content-regenerate-card">
            <div className="content-regenerate-card-head">
              <span className="section-kicker">重新生成</span>
              <Dialog.Title>{requirementItem?.id} {requirementItem?.title}</Dialog.Title>
              <Dialog.Description>输入本次重新生成的具体要求，AI 会只覆盖当前小节正文。</Dialog.Description>
            </div>
            <textarea
              value={regenerateRequirement}
              onChange={(event) => setRegenerateRequirement(event.target.value)}
              placeholder="例如：强化实施步骤，减少背景描述，突出设备配置与运维响应。"
            />
            <div className="content-regenerate-actions">
              <Dialog.Close className="secondary-action" type="button">取消</Dialog.Close>
              <button type="button" className="primary-action" onClick={startSectionRegeneration} disabled={taskBlocksGeneration}>开始重新生成</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={Boolean(previewImage)} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="image-preview-modal" />
          <Dialog.Content className="image-preview-card">
            <Dialog.Close className="image-preview-close" type="button" aria-label="关闭图片预览">×</Dialog.Close>
            <Dialog.Title>{previewImage?.alt || '图片预览'}</Dialog.Title>
            {previewImage && <img src={previewImage.src} alt={previewImage.alt} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export default ContentEditPage;
