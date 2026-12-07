import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useState } from 'react';
import { useBidAnalysisCatalog, type BidAnalysisCatalogTask } from '../hooks/useBidAnalysisCatalog';
import {
  areRequiredBidAnalysisItemsReady,
  bidAnalysisEmptyResultHint,
  bidAnalysisRequiredProgressMessage,
  expandBidAnalysisTaskIds,
  isVisibleBidAnalysisItemComplete,
  mergeBidAnalysisItemContent,
  parseBidAnalysisJsonObject,
  rollupBidAnalysisTaskState,
  underlyingBidAnalysisIds,
  visibleBidAnalysisId,
} from '../../../../../shared/bidAnalysisPolicy.mjs';
import { MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { useConfirmAction } from '../hooks/useConfirmAction';
import BidSectionSelectorDialog from '../components/BidSectionSelectorDialog';
import type { BackgroundTaskState, BidAnalysisMode, BidAnalysisTasks, BidAnalysisTaskState, BidSectionExtractionStatus, BidSectionMode, DetectedBidSection, TechnicalPlanState, TenderStructuredExtract } from '../types';
import WorkflowRefreshButton from '../components/WorkflowRefreshButton';
import { countVisibleAnalysisChars } from '../../../shared/utils/visibleTextCount';

interface BidAnalysisPageProps {
  onRefresh: () => void;
  hasTenderFile: boolean;
  mode: BidAnalysisMode;
  selectedTaskIds: string[];
  bidSectionMode: BidSectionMode;
  bidSections: DetectedBidSection[];
  bidSectionExtractionTask?: BackgroundTaskState;
  bidSectionExtractionStatus: BidSectionExtractionStatus;
  bidSectionExtractionError?: string;
  selectedSectionTitle?: string;
  tasks: BidAnalysisTasks;
  task?: BackgroundTaskState;
  progress: number;
  hasGeneratedOutline: boolean;
  structuredExtract?: TenderStructuredExtract | null;
  onProgressChange: (progress: number) => void;
  onConfigSaved: (state: TechnicalPlanState) => void;
}

const modeOptions: Array<{ id: 'key' | 'full'; title: string; badge: string }> = [
  {
    id: 'key',
    title: '只解析必须项',
    badge: '默认',
  },
  {
    id: 'full',
    title: '完整解析',
    badge: '更多 Token',
  },
];

const taskHelp: Record<string, string> = {
  projectOverview: '提取项目背景、范围、规模和关键安排，不负责生成投标方案。',
  techRequirements: '提取技术评分项、权重分值和评分标准，不是技术参数或规格要求本身。',
  partAInfo: '提取招标人/采购人的名称、地址和联系人。',
  deliveryAndServiceRequirements: '提取交货、验收、质保和售后等服务要求。此项不是必须项。',
  procurementList: '提取采购清单、规格、数量、服务范围和报价明细。',
  responseFileRequirements: '提取投标文件组成、附件格式、签章、密封、递交和偏离表要求。',
  responseFormatRules: '从格式章节提取可自动应用到 Word 的纸张、页边距、字体、字号和行距规则。',
  fixedBidDocumentFormat: '提取投标文件组成、章节顺序、附件模板和填写说明，供导出套版使用，不负责填写投标人信息。',
  qualificationAndCompliance: '合并提取资格性审查与符合性审查，包括投标人资格条件、文件完整性和偏差处理。',
  evaluationBid: '提取评标方法、评分构成、评审原则和评标流程。',
  businessScoring: '提取商务评分因素、权重分值和评分标准。',
  priceScoring: '提取价格分构成、权重、计算公式和评标基准价。',
  technicalRequirements: '提取技术要求、技术参数和规格指标，包含单独成册的技术要求文件。',
  discardedBids: '提取否决投标、无效响应、废标和重大偏差风险。',
};

interface FixedBidFormatPart {
  order?: number;
  title?: string;
  required?: string;
  source?: string;
  instructions?: string;
  fields?: Array<{ name?: string; required?: string; placeholder?: string }>;
  tables?: Array<{ title?: string; columns?: string[]; row_requirement?: string }>;
}

function FixedBidFormatResult({ content }: { content: string }) {
  const data = parseBidAnalysisJsonObject(content);
  if (!data) return <JsonResultTable content={content} />;
  const parts = Array.isArray(data.document_parts) ? data.document_parts as FixedBidFormatPart[] : [];
  const attachments = Array.isArray(data.attachments) ? data.attachments as Array<Record<string, unknown>> : [];
  const list = (value: unknown) => Array.isArray(value) ? value.map((item) => String(item || '')).filter(Boolean) : [];
  return (
    <div className="fixed-bid-format-result">
      <div className="fixed-bid-format-summary"><strong>{String(data.document_format_title || '固定投标文件格式')}</strong><span>已提取 {parts.length} 个文件部分、{attachments.length} 个附件</span></div>
      {parts.map((part, index) => (
        <section className="fixed-bid-format-part" key={`${part.title || 'part'}-${index}`}>
          <header><strong>{part.order ? `${part.order}. ` : ''}{part.title || '未命名部分'}</strong><em>{part.required || 'unknown'}</em></header>
          {part.source ? <small>依据：{part.source}</small> : null}
          {part.instructions ? <p>{part.instructions}</p> : null}
          {part.fields?.length ? <div className="fixed-bid-format-fields"><b>字段</b>{part.fields.map((field, fieldIndex) => <span key={`${field.name || 'field'}-${fieldIndex}`}>{field.name || '未命名字段'} · {field.required || 'unknown'}{field.placeholder ? ` · 占位：${field.placeholder}` : ''}</span>)}</div> : null}
          {part.tables?.length ? <div className="fixed-bid-format-fields"><b>表格</b>{part.tables.map((table, tableIndex) => <span key={`${table.title || 'table'}-${tableIndex}`}>{table.title || '未命名表格'}：{(table.columns || []).join('、') || '未识别列名'}{table.row_requirement ? ` · ${table.row_requirement}` : ''}</span>)}</div> : null}
        </section>
      ))}
      {attachments.length ? <section className="fixed-bid-format-part"><header><strong>附件模板</strong><em>{attachments.length} 项</em></header>{attachments.map((attachment, index) => <p key={`${String(attachment.name || 'attachment')}-${index}`}><b>{String(attachment.order || index + 1)}. {String(attachment.name || '未命名附件')}</b> · {String(attachment.required || 'unknown')} {String(attachment.fill_instructions || '')}</p>)}</section> : null}
      {list(data.global_requirements).length ? <section className="fixed-bid-format-part"><header><strong>通用提交要求</strong></header>{list(data.global_requirements).map((item, index) => <p key={index}>{item}</p>)}</section> : null}
      {list(data.unresolved_items).length ? <section className="fixed-bid-format-unresolved"><strong>需要人工核对</strong>{list(data.unresolved_items).map((item, index) => <span key={index}>{item}</span>)}</section> : null}
    </div>
  );
}

interface BidTaskSelection {
  allIds: string[];
  requiredIds: string[];
  requiredIdSet: Set<string>;
}

function getModeLabel(mode: BidAnalysisMode) {
  if (mode === 'full') return '完整解析';
  if (mode === 'custom') return '自定义解析';
  return '只解析必须项';
}

const statusLabel: Record<BidAnalysisTaskState['status'], string> = {
  idle: '待解析',
  running: '解析中',
  success: '已完成',
  error: '失败',
};

const jsonFieldLabels: Record<string, string> = {
  project_name: '项目名称',
  project_number: '项目编号',
  project_type: '项目类型',
  project_budget: '项目预算',
  project_address: '项目地址',
  company_name: '公司名称',
  address: '地址',
  contact_person: '联系人',
  contact_phone: '联系电话',
  email: '联系邮箱',
  bank_account_name: '银行账户名称',
  bank_account_number: '银行账户账号',
  bank_account_address: '银行账户开户行',
  bank_account_address_detail: '银行账户开户行地址',
  bid_announcement_time: '招标公告发布日期',
  bid_file_get_way: '招标文件获取方式',
  bid_file_price: '招标文件售价',
  get_bid_file_time: '获取招标文件时间',
  bid_document_submission_location: '投标文件提交地点',
  bid_submission_deadline: '投标截止时间',
  bid_opening_time: '开标时间',
  bid_opening_address: '开标地点',
  other_notes: '其他注意事项',
  bidding_deposit: '投标保证金',
  payment_method: '缴纳方式',
  due_date: '截止日期',
  refund_conditions: '退还条件',
  non_refundable_conditions: '不予退还的情形',
  time_place: '时间地点',
  part_req: '参与要求',
  invalid_bid: '无效标认定',
  objection: '异议处理',
  bid_process: '开标流程',
  committee: '评标委员会组成',
  duties: '评标委员会职责',
  scoring: '评分构成',
  method: '评标方法类型',
  principles: '评标原则和方法细节',
  others: '其他信息',
  bid_notice: '中标公示',
  contract_sign: '合同签订',
  performance_bond: '履约保证金',
  contract_text: '合同文本',
  breach_termination: '违约解除',
  force_majeure: '不可抗力',
  contract_termination: '合同终止',
  dispute_resolution: '争议解决',
  implementation_period: '实施周期/工期/交付期限',
  delivery_scope: '交付范围',
  delivery_location: '交付/实施地点',
  acceptance_requirements: '验收要求',
  warranty_period: '质保期',
  after_sales_service: '售后服务要求',
  response_time: '响应时限',
  training_requirements: '培训要求',
  documentation_requirements: '资料/文档交付要求',
};

function tryParseJsonObject(content: string): Record<string, unknown> | null {
  return parseBidAnalysisJsonObject(content);
}

function formatJsonValue(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '没有提及';
  }

  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }

  return String(value);
}

function JsonResultTable({ content }: { content: string }) {
  const data = tryParseJsonObject(content);

  if (!data) {
    return (
      <MarkdownFullscreenViewer className="markdown-viewer bid-analysis-output" title="JSON 内容全屏预览">
        <MarkdownRenderer>
          {`\`\`\`json\n${content}\n\`\`\``}
        </MarkdownRenderer>
      </MarkdownFullscreenViewer>
    );
  }

  return (
    <div className="bid-analysis-json-table-wrap">
      <table className="bid-analysis-json-table">
        <tbody>
          {Object.entries(data).map(([key, value]) => (
            <tr key={key}>
              <th>{jsonFieldLabels[key] || key}</th>
              <td>{formatJsonValue(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


function countFormatNodes(nodes: Array<{ children?: unknown[] }> | undefined): number {
  return (nodes || []).reduce((sum, node) => sum + 1 + countFormatNodes(node.children as Array<{ children?: unknown[] }> | undefined), 0);
}

function StructuredExtractPanel({ extract }: { extract?: TenderStructuredExtract | null }) {
  if (!extract) {
    return (
      <section className="bid-analysis-structured-extract is-empty">
        <strong>结构化解析结果</strong>
        <p>完成招标文件解析后，这里会展示正式投标文件格式、评分与要求、可引用原文依据，而不只是一份 Markdown。</p>
      </section>
    );
  }
  const formatNodes = countFormatNodes(extract.officialFormatTree);
  const requirementCount = extract.requirements?.length || 0;
  const scoringCount = (extract.requirements || []).filter((item) => item.kind === 'scoring' || item.kind === 'criterion').length;
  const chunkCount = extract.chunks?.length || 0;
  const linkedCount = (extract.requirements || []).filter((item) => item.linkedSectionTitles?.length).length;
  const identifiers = (extract.identifiers || []).slice(0, 6);
  return (
    <section className="bid-analysis-structured-extract">
      <div>
        <strong>结构化解析结果</strong>
        <p>已从招标文件抽出三份带出处的结果，目录生成将确认这份正式格式骨架。</p>
      </div>
      <ul>
        <li><b>{formatNodes}</b><span>正式格式节点（来源：{extract.officialFormatSource === 'tender-original' ? '招标原稿' : extract.officialFormatSource === 'word' ? 'Word 原文' : extract.officialFormatSource === 'tender' ? '解析稿' : '待确认'}）</span></li>
        <li><b>{requirementCount}</b><span>评分与要求{scoringCount ? `，其中评分 ${scoringCount} 项` : ''}{linkedCount ? `，已挂接 ${linkedCount} 项` : ''}</span></li>
        <li><b>{chunkCount}</b><span>可引用原文块</span></li>
      </ul>
      {identifiers.length ? <p>识别信息：{identifiers.join('；')}</p> : null}
    </section>
  );
}

function BidAnalysisPage({
  onRefresh,
  hasTenderFile,
  mode,
  selectedTaskIds,
  bidSectionMode,
  bidSections,
  bidSectionExtractionTask,
  bidSectionExtractionStatus,
  bidSectionExtractionError,
  selectedSectionTitle,
  tasks,
  task,
  progress,
  hasGeneratedOutline,
  structuredExtract,
  onProgressChange,
  onConfigSaved,
}: BidAnalysisPageProps) {
  const { tasks: catalogTasks, underlyingIds } = useBidAnalysisCatalog();

  const selection = useMemo<BidTaskSelection>(() => {
    const allIds = catalogTasks.map((task) => task.id);
    const requiredIds = catalogTasks.filter((task) => task.required).map((task) => task.id);
    return { allIds, requiredIds, requiredIdSet: new Set(requiredIds) };
  }, [catalogTasks]);

  // 选中态归一/模式推导：闭包捕获 selection（DB 目录驱动），取代旧的模块级常量。
  const normalizeSelectedTaskIds = (taskIds: string[]) => {
    const requestedIds = new Set(taskIds.map((taskId) => visibleBidAnalysisId(taskId)));
    for (const taskId of taskIds) {
      requestedIds.add(taskId);
      requestedIds.add(visibleBidAnalysisId(taskId));
    }
    if (requestedIds.has('responseFileRequirements')) {
      requestedIds.add('responseFormatRules');
      requestedIds.add('fixedBidDocumentFormat');
    }
    return selection.allIds.filter((taskId) => selection.requiredIdSet.has(taskId) || requestedIds.has(taskId) || underlyingBidAnalysisIds(taskId).some((id) => requestedIds.has(id)));
  };

  const expandSelectedTaskIdsForBackend = (taskIds: string[]) => expandBidAnalysisTaskIds(normalizeSelectedTaskIds(taskIds), underlyingIds);
  const selectionContainsVisible = (taskIds: string[], visibleId: string) => {
    const selected = new Set(taskIds.map((taskId) => visibleBidAnalysisId(taskId)));
    for (const taskId of taskIds) selected.add(taskId);
    return selected.has(visibleId) || underlyingBidAnalysisIds(visibleId).some((id) => selected.has(id));
  };

  const getSelectedTaskIdsForMode = (nextMode: BidAnalysisMode, taskIds: string[]) => {
    if (nextMode === 'full') return selection.allIds;
    if (nextMode === 'custom') return normalizeSelectedTaskIds(taskIds);
    return selection.requiredIds;
  };

  const getModeForSelection = (taskIds: string[]): BidAnalysisMode => {
    const selectedIds = normalizeSelectedTaskIds(taskIds);
    if (selection.allIds.length > 0 && selectedIds.length === selection.allIds.length) return 'full';
    if (selectedIds.some((taskId) => !selection.requiredIdSet.has(taskId))) return 'custom';
    return 'key';
  };

  const [running, setRunning] = useState(false);
  const [fullRerunLocked, setFullRerunLocked] = useState(false);
  const [fullRerunSeenRunning, setFullRerunSeenRunning] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('projectOverview');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftSelectedTaskIds, setDraftSelectedTaskIds] = useState<string[]>(() => getSelectedTaskIdsForMode(mode, selectedTaskIds));
  const [draftBidSectionMode, setDraftBidSectionMode] = useState<BidSectionMode>(bidSectionMode);
  const [sectionSelectorOpen, setSectionSelectorOpen] = useState(false);
  const [selectingSection, setSelectingSection] = useState(false);
  const [pendingAnalysisAfterSection, setPendingAnalysisAfterSection] = useState<{ taskIds?: string[]; nextTaskIds: string[] } | null>(null);
  const [sectionModeWarning, setSectionModeWarning] = useState<{
    type: 'single-suspected-multiple' | 'multiple-not-detected';
    taskIds?: string[];
    nextTaskIds: string[];
  } | null>(null);
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const { showToast } = useToast();
  const { confirmAsync: confirmWipeAction, dialogElement: wipeConfirmDialog } = useConfirmAction();
  const effectiveSelectedTaskIds = useMemo(
    () => getSelectedTaskIdsForMode(mode, selectedTaskIds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, mode, selectedTaskIds],
  );
  const selectedTasks = useMemo(() => {
    return catalogTasks.filter((task) => selectionContainsVisible(effectiveSelectedTaskIds, task.id));
  }, [catalogTasks, effectiveSelectedTaskIds]);
  const requiredTasks = useMemo(() => catalogTasks.filter((task) => task.required), [catalogTasks]);
  const sidebarGroups = useMemo(() => {
    const selected = catalogTasks.filter((task) => selectionContainsVisible(effectiveSelectedTaskIds, task.id));
    const requiredItems = selected.filter((task) => task.required);
    const optionalItems = selected.filter((task) => !task.required);
    const groups = [];
    if (requiredItems.length) groups.push({ name: '必须项', items: requiredItems });
    if (optionalItems.length) groups.push({ name: '其他项', items: optionalItems });
    return groups;
  }, [catalogTasks, effectiveSelectedTaskIds]);
  const visibleSelectedTaskId = selectedTasks.some((task) => task.id === selectedTaskId)
    ? selectedTaskId
    : selectedTasks[0]?.id || 'projectOverview';
  const activeTask = selectedTasks.find((task) => task.id === visibleSelectedTaskId) || selectedTasks[0];
  const activeTaskState = activeTask
    ? (underlyingBidAnalysisIds(activeTask.id).map((id) => tasks[id]).find((item) => item?.status === 'error' && String(item?.error || '').trim())
      || underlyingBidAnalysisIds(activeTask.id).map((id) => tasks[id]).find(Boolean))
    : undefined;
  const activeTaskStatus = (activeTask ? rollupBidAnalysisTaskState(activeTask.id, tasks) : 'idle') as BidAnalysisTaskState['status'];
  const activeTaskContent = activeTask ? mergeBidAnalysisItemContent(activeTask.id, tasks) : '';
  const failedTaskCount = selectedTasks.filter((task) => rollupBidAnalysisTaskState(task.id, tasks) === 'error').length;
  const doneCount = selectedTasks.filter((task) => {
    const status = rollupBidAnalysisTaskState(task.id, tasks);
    return status === 'success' || status === 'error';
  }).length;
  const sectionTaskRunning = bidSectionExtractionTask?.status === 'running' || bidSectionExtractionTask?.status === 'pausing';
  const taskRunning = running || fullRerunLocked || sectionTaskRunning || task?.status === 'running';
  const requiredDone = areRequiredBidAnalysisItemsReady(requiredTasks, tasks);
  const incompleteRequiredLabels = requiredTasks
    .filter((task) => !isVisibleBidAnalysisItemComplete(task.id, tasks))
    .map((task) => task.label);
  const isPromptCacheOptimizing = taskRunning
    && selectedTasks.length > 1
    && selectedTasks.some((task) => task.id === 'projectOverview')
    && tasks.projectOverview?.status === 'running'
    && doneCount === 0;
  const progressMessage = isPromptCacheOptimizing
    ? '正在优化提示词缓存'
    : bidAnalysisRequiredProgressMessage(requiredDone, taskRunning, incompleteRequiredLabels);
  const bidSectionConfigLabel = bidSectionMode === 'multiple'
    ? selectedSectionTitle ? `多标段 · ${selectedSectionTitle}` : '多标段 · 待选择'
    : '单标段';
  const configLabel = `${bidSectionConfigLabel} · ${getModeLabel(mode)}`;

  const syncProgressForSelection = (nextTaskIds: string[]) => {
    const selectedIdSet = new Set(normalizeSelectedTaskIds(nextTaskIds));
    const nextTasks = catalogTasks.filter((task) => selectedIdSet.has(task.id));
    const nextDoneCount = nextTasks.filter((task) => {
      const status = tasks[task.id]?.status;
      return status === 'success' || status === 'error';
    }).length;
    onProgressChange(Math.round((nextDoneCount / nextTasks.length) * 100));
  };

  useEffect(() => {
    if (!fullRerunLocked) {
      return;
    }

    if (task?.status === 'running') {
      setFullRerunSeenRunning(true);
      return;
    }

    if (fullRerunSeenRunning && task?.status) {
      setFullRerunLocked(false);
      setFullRerunSeenRunning(false);
    }
  }, [fullRerunLocked, fullRerunSeenRunning, task?.status]);

  useEffect(() => {
    setDraftBidSectionMode(bidSectionMode);
  }, [bidSectionMode]);

  useEffect(() => {
    if (bidSectionMode === 'multiple' && bidSectionExtractionStatus === 'success' && bidSections.length >= 2 && !selectedSectionTitle && !sectionTaskRunning) {
      setSectionSelectorOpen(true);
    }
  }, [bidSectionMode, bidSectionExtractionStatus, bidSections.length, selectedSectionTitle, sectionTaskRunning]);

  useEffect(() => {
    if (pendingAnalysisAfterSection && bidSectionExtractionStatus === 'error') {
      setPendingAnalysisAfterSection(null);
      showToast(bidSectionExtractionError || '多标段识别失败，请重新识别或改用单标段解析', 'error');
    }
  }, [bidSectionExtractionError, bidSectionExtractionStatus, pendingAnalysisAfterSection, showToast]);

  useEffect(() => {
    if (!settingsOpen) {
      return;
    }

    setDraftSelectedTaskIds(effectiveSelectedTaskIds);
    setDraftBidSectionMode(bidSectionMode);
  }, [bidSectionMode, effectiveSelectedTaskIds, settingsOpen]);

  const openSettingsDialog = () => {
    if (taskRunning) {
      showToast('招标文件解析任务正在运行，请等待任务结束后再调整配置', 'info');
      return;
    }
    setDraftSelectedTaskIds(effectiveSelectedTaskIds);
    setDraftBidSectionMode(bidSectionMode);
    setSettingsOpen(true);
  };

  const saveConfig = async (nextTaskIds = draftSelectedTaskIds, closeDialog = true, nextBidSectionMode = draftBidSectionMode) => {
    const normalizedTaskIds = normalizeSelectedTaskIds(nextTaskIds);
    const nextMode = getModeForSelection(normalizedTaskIds);
    const saved = await window.yibiao?.technicalPlan.saveBidAnalysisConfig({ mode: nextMode, selectedTaskIds: expandSelectedTaskIdsForBackend(normalizedTaskIds), bidSectionMode: nextBidSectionMode });
    if (saved) {
      onConfigSaved(saved);
    }
    syncProgressForSelection(normalizedTaskIds);
    if (closeDialog) {
      setSettingsOpen(false);
      showToast('招标文件解析配置已保存', 'success');
    }
    return { mode: nextMode, selectedTaskIds: normalizedTaskIds, bidSectionMode: nextBidSectionMode };
  };

  const startBidAnalysisOnly = async (taskIds: string[] | undefined, nextTaskIds: string[], nextBidSectionMode: BidSectionMode) => {
    if (!hasTenderFile) {
      showToast('请先上传招标文件', 'info');
      return;
    }

    const normalizedTaskIds = normalizeSelectedTaskIds(nextTaskIds);
    const backendTaskIds = expandSelectedTaskIdsForBackend(normalizedTaskIds);
    const nextSelectedTasks = catalogTasks.filter((task) => selectionContainsVisible(normalizedTaskIds, task.id));
    const retryVisibleId = taskIds?.length ? visibleBidAnalysisId(taskIds[0]) : '';
    const retryTask = retryVisibleId ? nextSelectedTasks.find((task) => task.id === retryVisibleId) || catalogTasks.find((task) => task.id === retryVisibleId) : undefined;
    const scopedTaskIds = taskIds?.length ? expandBidAnalysisTaskIds(taskIds, underlyingIds) : undefined;
    const forceRerun = !scopedTaskIds?.length && nextSelectedTasks.length > 0 && nextSelectedTasks.every((task) => isVisibleBidAnalysisItemComplete(task.id, tasks));

    try {
      setRunning(true);
      if (forceRerun) {
        setFullRerunSeenRunning(false);
        setFullRerunLocked(true);
      }
      const configState = await saveConfig(normalizedTaskIds, false, nextBidSectionMode);
      const config = await window.yibiao?.config.load();
      await window.yibiao?.tasks.startBidAnalysis({
        mode: configState.mode,
        selected_task_ids: expandSelectedTaskIdsForBackend(configState.selectedTaskIds),
        task_ids: scopedTaskIds,
        force_rerun: forceRerun,
      });
      setSettingsOpen(false);
      showToast(retryTask ? `${retryTask.label}重新解析任务已在后台启动` : '招标文件解析任务已在后台启动', 'success');
    } catch (error) {
      if (forceRerun) {
        setFullRerunLocked(false);
        setFullRerunSeenRunning(false);
      }
      showToast(error instanceof Error ? error.message : '启动解析任务失败', 'error');
    } finally {
      setRunning(false);
    }
  };

  const startAnalysis = async (taskIds?: string[], nextTaskIds = draftSelectedTaskIds, options: { skipCheck?: boolean; overrideMode?: BidSectionMode } = {}) => {
    if (!hasTenderFile) {
      showToast('请先上传招标文件', 'info');
      return;
    }

    const nextBidSectionMode = options.overrideMode || draftBidSectionMode;
    const normalizedTaskIds = normalizeSelectedTaskIds(nextTaskIds);

    if (!options.skipCheck) {
      try {
        const detection = await window.yibiao?.technicalPlan.checkBidSections();
        if (nextBidSectionMode === 'single' && detection?.hasMultiple) {
          setSectionModeWarning({ type: 'single-suspected-multiple', taskIds, nextTaskIds: normalizedTaskIds });
          return;
        }
        if (nextBidSectionMode === 'multiple' && detection && !detection.hasMultiple) {
          setSectionModeWarning({ type: 'multiple-not-detected', taskIds, nextTaskIds: normalizedTaskIds });
          return;
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : '标段校验失败', 'error');
        return;
      }
    }

    if (nextBidSectionMode === 'multiple' && !selectedSectionTitle) {
      try {
        await saveConfig(normalizedTaskIds, false, 'multiple');
        setPendingAnalysisAfterSection({ taskIds, nextTaskIds: normalizedTaskIds });
        if (bidSectionExtractionStatus === 'success' && bidSections.length >= 2) {
          setSettingsOpen(false);
          setSectionSelectorOpen(true);
          return;
        }
        setSettingsOpen(false);
        await window.yibiao?.tasks.startBidSectionExtraction({});
        showToast('多标段识别任务已在后台启动', 'success');
      } catch (error) {
        setPendingAnalysisAfterSection(null);
        showToast(error instanceof Error ? error.message : '启动多标段识别失败', 'error');
      }
      return;
    }

    await startBidAnalysisOnly(taskIds, normalizedTaskIds, nextBidSectionMode);
  };

  const retryActiveTask = () => {
    if (!activeTask) {
      return;
    }
    if (taskRunning || !hasTenderFile) {
      showToast(taskRunning ? '招标文件解析任务正在运行，请等待任务结束后再重新解析' : '请先上传招标文件', 'info');
      return;
    }
    void confirmWipeAction({
      title: '重新解析此项',
      description: `将只重新解析「${activeTask.label}」，不会清空其他解析结果、目录和正文。`,
      confirmText: '重新解析',
    }).then((ok) => {
      if (ok) startAnalysis(underlyingBidAnalysisIds(activeTask.id), effectiveSelectedTaskIds);
    });
  };

  const handleStartAnalysis = () => {
    if (taskRunning) {
      showToast('招标文件解析任务正在运行，请等待当前任务结束', 'info');
      return;
    }
    if (!hasTenderFile) {
      showToast('请先上传招标文件', 'info');
      return;
    }
    void startAnalysis(undefined, effectiveSelectedTaskIds);
  };

  const continueFromSectionModeWarning = (nextBidSectionMode: BidSectionMode) => {
    if (!sectionModeWarning) return;
    const pending = sectionModeWarning;
    setSectionModeWarning(null);
    setDraftBidSectionMode(nextBidSectionMode);
    void startAnalysis(pending.taskIds, pending.nextTaskIds, { skipCheck: true, overrideMode: nextBidSectionMode });
  };

  const startSectionExtractionOnly = async () => {
    if (!hasTenderFile) {
      showToast('请先上传招标文件', 'info');
      return;
    }
    try {
      await saveConfig(draftSelectedTaskIds, false, 'multiple');
      setSettingsOpen(false);
      await window.yibiao?.tasks.startBidSectionExtraction({});
      showToast('多标段识别任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动多标段识别失败', 'error');
    }
  };

  const handleSectionSelect = async (sectionId: string) => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '切换投标范围将清空现有进度',
        description: '切换投标范围会清除已生成的目录与全部正文，并重置到招标文件解析步骤。此操作不可撤销。是否继续？',
        confirmText: '确认切换',
      });
      if (!ok) {
        return;
      }
    }
    const selectedSection = bidSections.find((section) => section.id === sectionId);
    if (!selectedSection) {
      showToast('未找到选择的投标范围', 'error');
      return;
    }
    try {
      setSelectingSection(true);
      const result = await window.yibiao?.technicalPlan.selectBidSection(selectedSection);
      if (!result?.success || !result.state) {
        showToast(result?.message || '投标范围选择失败', 'error');
        return;
      }
      onConfigSaved(result.state);
      setSectionSelectorOpen(false);
      showToast(result.message || '已选择投标范围', 'success');
      if (pendingAnalysisAfterSection) {
        const pending = pendingAnalysisAfterSection;
        setPendingAnalysisAfterSection(null);
        await startBidAnalysisOnly(pending.taskIds, pending.nextTaskIds, 'multiple');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '投标范围选择失败', 'error');
    } finally {
      setSelectingSection(false);
    }
  };

  const handleSectionCancel = () => {
    setPendingAnalysisAfterSection(null);
    setSectionSelectorOpen(false);
  };

  const toggleDraftTask = (taskId: string) => {
    if (selection.requiredIdSet.has(taskId) || taskRunning) {
      return;
    }

    setDraftSelectedTaskIds((prev) => {
      const selectedSet = new Set(normalizeSelectedTaskIds(prev));
      if (selectedSet.has(taskId)) {
        selectedSet.delete(taskId);
      } else {
        selectedSet.add(taskId);
      }
      return selection.allIds.filter((id) => selectedSet.has(id));
    });
  };

  const selectPreset = (preset: 'key' | 'full') => {
    setDraftSelectedTaskIds(preset === 'full' ? selection.allIds : selection.requiredIds);
  };

  const openSectionSelectorFromConfig = async () => {
    try {
      await saveConfig(draftSelectedTaskIds, false, 'multiple');
      setSettingsOpen(false);
      setSectionSelectorOpen(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '打开标段选择失败', 'error');
    }
  };

  const copyActiveResult = async () => {
    if (!activeTaskContent) {
      showToast('当前没有可复制的解析结果', 'info');
      return;
    }

    await navigator.clipboard.writeText(activeTaskContent);
    showToast('解析结果已复制', 'success');
  };

  const requireSectionModeChangeConfirm = async (): Promise<boolean> => {
    if (draftBidSectionMode === bidSectionMode || !hasGeneratedOutline) {
      return true;
    }
    return confirmWipeAction({
      title: '切换投标范围将清空现有进度',
      description: '切换投标范围会清除已生成的目录与全部正文，并重置到招标文件解析步骤。此操作不可撤销。是否继续？',
      confirmText: '确认切换',
    });
  };

  const renderConfigTask = (definition: BidAnalysisCatalogTask) => {
    const selected = normalizeSelectedTaskIds(draftSelectedTaskIds).includes(definition.id);
    const required = definition.required;

    return (
      <label className={`bid-analysis-config-item${selected ? ' is-selected' : ''}${required ? ' is-required' : ''}`} key={definition.id}>
        <input
          type="checkbox"
          checked={selected}
          disabled={required || taskRunning}
          onChange={() => toggleDraftTask(definition.id)}
        />
        <span>
          <strong>{definition.label}</strong>
        </span>
        {required && <em>必选</em>}
      </label>
    );
  };

  const draftMode = getModeForSelection(draftSelectedTaskIds);
  const draftSelectedCount = normalizeSelectedTaskIds(draftSelectedTaskIds).length;
  const hasExtractedBidSections = bidSectionExtractionStatus === 'success' && bidSections.length >= 2;
  const bidSectionActionLabel = sectionTaskRunning
    ? '识别中...'
    : hasExtractedBidSections
      ? selectedSectionTitle ? '更换' : '选择标段'
      : bidSectionExtractionStatus === 'error' ? '重新识别标段' : '识别标段';



  return (
    <div className="plan-step-body bid-analysis-page">
      <section className="bid-analysis-command-bar">
        <div>
          <span className="section-kicker">STEP 02</span>
          <strong>招标文件解析</strong>
          <p>先解析必须项，再解析其他项。必须项完成后可进入目录生成；字数设置仍在目录页进行。</p>
        </div>
        <div className="bid-analysis-config-chip" title="当前解析配置">
          <span>{configLabel}</span>
          <small>{selectedTasks.length} 项</small>
        </div>
        <div className="bid-analysis-command-actions">
          <WorkflowRefreshButton onClick={onRefresh} />
          <button
            type="button"
            className="outline-config-action"
            onClick={openSettingsDialog}
            disabled={taskRunning}
            aria-label="打开招标文件解析配置"
            title="招标文件解析配置"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 15.5A3.5 3.5 0 1 0 12 8a3.5 3.5 0 0 0 0 7.5Z" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.05.05a2 2 0 0 1-2.83 2.83l-.05-.05a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.04 1.56V21a2 2 0 0 1-4 0v-.08a1.7 1.7 0 0 0-1.04-1.56 1.7 1.7 0 0 0-1.87.34l-.05.05a2 2 0 0 1-2.83-2.83l.05-.05A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.04H3a2 2 0 0 1 0-4h.08A1.7 1.7 0 0 0 4.6 8.93a1.7 1.7 0 0 0-.34-1.87l-.05-.05a2 2 0 0 1 2.83-2.83l.05.05a1.7 1.7 0 0 0 1.87.34A1.7 1.7 0 0 0 10 3.01V3a2 2 0 0 1 4 0v.08a1.7 1.7 0 0 0 1.04 1.56 1.7 1.7 0 0 0 1.87-.34l.05-.05a2 2 0 0 1 2.83 2.83l-.05.05a1.7 1.7 0 0 0-.34 1.87 1.7 1.7 0 0 0 1.56 1.04H21a2 2 0 0 1 0 4h-.08A1.7 1.7 0 0 0 19.4 15Z" />
            </svg>
          </button>
          <button type="button" className="secondary-action" onClick={handleStartAnalysis} disabled={taskRunning}>
            {sectionTaskRunning ? '识别中...' : taskRunning ? '解析中...' : failedTaskCount > 0 ? `重试失败项(${failedTaskCount})` : progress > 0 ? '继续解析' : '开始解析'}
          </button>
        </div>
      </section>

      <StructuredExtractPanel extract={structuredExtract} />

      <section className="bid-analysis-workspace">
        <aside className="bid-analysis-task-pane" aria-label="解析任务列表">
          <div className="analysis-result-head bid-analysis-task-head">
            <strong>核心信息</strong>
            <span>{doneCount}/{selectedTasks.length} 项</span>
          </div>
          <div className={`content-outline-stats bid-analysis-progress-summary${progressCollapsed ? ' is-collapsed' : ''}`}>
            <button type="button" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span>解析进度</span>
              <strong>{doneCount}/{selectedTasks.length}</strong>
              <em>{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!progressCollapsed && (
              <div className="content-outline-stats-body">
                <div className="content-generation-progress-track" aria-label={`解析进度 ${progress}%`}>
                  <span style={{ width: `${progress}%` }} />
                </div>
                <p>{progressMessage}</p>
              </div>
            )}
          </div>
          <div className="bid-analysis-task-list">
            {sidebarGroups.map((group) => {
              const groupTasks = group.items;
              if (!groupTasks.length) {
                return null;
              }

              return (
                <div className="bid-analysis-task-group" key={group.name}>
                  <span>{group.name}</span>
                  {groupTasks.map((task) => {
                    const status = (rollupBidAnalysisTaskState(task.id, tasks) || 'idle') as BidAnalysisTaskState['status'];
                    const content = mergeBidAnalysisItemContent(task.id, tasks);

                    return (
                      <button
                        type="button"
                        className={`bid-analysis-task-item is-${status}${visibleSelectedTaskId === task.id ? ' is-active' : ''}`}
                        key={task.id}
                        onClick={() => setSelectedTaskId(task.id)}
                      >
                        <strong>{task.label}</strong>
                        {taskHelp[task.id] ? <span className="bid-analysis-task-help">{taskHelp[task.id]}</span> : null}
                        <small>{content ? `${countVisibleAnalysisChars(content)} 字` : task.description}</small>
                        <em>{statusLabel[status]}</em>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </aside>

        <article className="bid-analysis-reader">
          <div className="bid-analysis-reader-head">
            <div>
              <span className="section-kicker">解析结果</span>
              <strong>{activeTask?.label || '解析结果'}</strong>
              <p>{activeTask?.description || '选择左侧任务查看解析结果。'}</p>
            </div>
            <div className="bid-analysis-reader-actions">
              <span className={`bid-analysis-status is-${activeTaskStatus}`}>{statusLabel[activeTaskStatus]}</span>
              {activeTask && !taskRunning && (
                <button type="button" className="secondary-action" onClick={retryActiveTask} disabled={!hasTenderFile}>重新解析</button>
              )}
              <button type="button" className="secondary-action" onClick={copyActiveResult} disabled={!activeTaskContent}>复制</button>
            </div>
          </div>

          {activeTaskContent ? (
            activeTask?.id === 'fixedBidDocumentFormat' ? (
              <FixedBidFormatResult content={activeTaskContent} />
            ) : activeTask?.output === 'json' ? (
              <JsonResultTable content={activeTaskContent} />
            ) : (
              <MarkdownFullscreenViewer className="markdown-viewer bid-analysis-output" title={`${activeTask?.label || '解析结果'}全屏预览`}>
                <MarkdownRenderer>
                  {activeTaskContent}
                </MarkdownRenderer>
              </MarkdownFullscreenViewer>
            )
          ) : (
            <div className="markdown-empty-state bid-analysis-empty">
              <strong>{activeTaskStatus === 'error' ? activeTaskState?.error || '解析失败' : '等待解析结果'}</strong>
              <p>{bidAnalysisEmptyResultHint(activeTaskStatus)}</p>
            </div>
          )}
        </article>
      </section>

      <Dialog.Root open={settingsOpen} onOpenChange={setSettingsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="bid-analysis-config-card">
            <Dialog.Title className="sr-only">招标文件解析配置</Dialog.Title>
            <Dialog.Description className="sr-only">选择本次招标文件需要解析的项目。</Dialog.Description>

            <header className="bid-analysis-config-head">
              <div>
                <span className="section-kicker">解析配置</span>
                <strong>招标文件解析配置</strong>
              </div>
            </header>

            <div className="bid-analysis-config-body">
              <section className="bid-analysis-config-section is-compact">
                <div className="bid-analysis-config-section-head">
                  <strong>投标范围</strong>
                  <span>{draftBidSectionMode === 'multiple' ? '多标段' : '默认单标段'}</span>
                </div>
                <div className="bid-analysis-config-presets" role="group" aria-label="投标范围模式">
                  <button
                    type="button"
                    className={`bid-analysis-config-preset${draftBidSectionMode === 'single' ? ' is-active' : ''}`}
                    onClick={() => setDraftBidSectionMode('single')}
                    disabled={taskRunning}
                  >
                    <span>单标段</span>
                    <small>默认</small>
                  </button>
                  <button
                    type="button"
                    className={`bid-analysis-config-preset${draftBidSectionMode === 'multiple' ? ' is-active' : ''}`}
                    onClick={() => setDraftBidSectionMode('multiple')}
                    disabled={taskRunning}
                  >
                    <span>多标段</span>
                    <small>AI 识别</small>
                  </button>
                </div>
                {draftBidSectionMode === 'multiple' && (
                  <div className="bid-analysis-section-action">
                    {selectedSectionTitle && (
                      <>
                        <span className="bid-analysis-section-label">当前选择的标段</span>
                        <span className="bid-analysis-section-chip">{selectedSectionTitle}</span>
                      </>
                    )}
                    <button
                      type="button"
                      className="secondary-action bid-analysis-section-change"
                      onClick={() => {
                        if (hasExtractedBidSections) {
                          void openSectionSelectorFromConfig();
                          return;
                        }
                        void startSectionExtractionOnly();
                      }}
                      disabled={!hasTenderFile || taskRunning}
                    >
                      {bidSectionActionLabel}
                    </button>
                  </div>
                )}
              </section>

              <section className="bid-analysis-config-section is-compact">
                <div className="bid-analysis-config-section-head">
                  <strong>解析范围</strong>
                  <span>{getModeLabel(draftMode)}</span>
                </div>
                <div className="bid-analysis-config-presets" role="group" aria-label="快速选择解析项">
                  {modeOptions.map((option) => (
                    <button
                      type="button"
                      className={`bid-analysis-config-preset${draftMode === option.id ? ' is-active' : ''}`}
                      key={option.id}
                      onClick={() => selectPreset(option.id)}
                      disabled={taskRunning}
                    >
                      <span>{option.title}</span>
                      <small>{option.badge}</small>
                    </button>
                  ))}
                </div>
              </section>

              <section className="bid-analysis-config-section">
                <div className="bid-analysis-config-section-head">
                  <strong>必须项</strong>
                  <span>{selection.requiredIds.length} 项必选</span>
                </div>
                <div className="bid-analysis-config-grid">
                  {catalogTasks.filter((definition) => definition.required).map(renderConfigTask)}
                </div>
              </section>

              <section className="bid-analysis-config-section">
                <div className="bid-analysis-config-section-head">
                  <strong>其他项</strong>
                  <span>当前共选择 {draftSelectedCount} 项</span>
                </div>
                <div className="bid-analysis-config-grid">
                  {catalogTasks.filter((definition) => !definition.required).map(renderConfigTask)}
                </div>
              </section>
            </div>

            <div className="content-regenerate-actions bid-analysis-config-actions">
              <Dialog.Close className="secondary-action" type="button">取消</Dialog.Close>
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  void requireSectionModeChangeConfirm().then((ok) => {
                    if (!ok) return;
                    void saveConfig().catch((error) => showToast(error instanceof Error ? error.message : '保存解析配置失败', 'error'));
                  });
                }}
                disabled={taskRunning}
              >
                保存配置
              </button>
              <button
                type="button"
                className="primary-action"
                onClick={() => {
                  void requireSectionModeChangeConfirm().then((ok) => {
                    if (ok) void startAnalysis(undefined, draftSelectedTaskIds);
                  });
                }}
                disabled={taskRunning || !hasTenderFile}
              >
                开始解析
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(sectionModeWarning)} onOpenChange={(open) => { if (!open) setSectionModeWarning(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="content-regenerate-card">
            <Dialog.Title className="content-regenerate-title">投标范围确认</Dialog.Title>
            <Dialog.Description className="content-regenerate-description">
              {sectionModeWarning?.type === 'single-suspected-multiple'
                ? '系统检测到招标文件疑似包含多个标段，建议切换为多标段解析，先选择本次投标范围后再解析。'
                : '系统没有通过规则检测到明确多标段结构，是否仍继续使用 AI 识别多标段？'}
            </Dialog.Description>
            <div className="content-regenerate-actions">
              {sectionModeWarning?.type === 'single-suspected-multiple' ? (
                <>
                  <button type="button" className="secondary-action" onClick={() => continueFromSectionModeWarning('single')}>继续单标段</button>
                  <button type="button" className="primary-action" onClick={() => continueFromSectionModeWarning('multiple')}>切换多标段</button>
                </>
              ) : (
                <>
                  <button type="button" className="secondary-action" onClick={() => continueFromSectionModeWarning('single')}>改为单标段</button>
                  <button type="button" className="primary-action" onClick={() => continueFromSectionModeWarning('multiple')}>继续 AI 识别</button>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>


      <BidSectionSelectorDialog
        open={sectionSelectorOpen}
        sections={bidSections}
        onSelect={handleSectionSelect}
        onCancel={handleSectionCancel}
        busy={selectingSection}
      />

      {wipeConfirmDialog}
    </div>
  );
}

export default BidAnalysisPage;
