// 招标文件解析的产品口径：必须项、展示合并、排序。
// 前端目录和后端就绪校验共用，避免只改提示词库或只改页面导致不一致。
import {
  hasValidBidAnalysisTaskContent,
  unwrapBidAnalysisContent,
  validateBidAnalysisStoredContent,
} from './bidAnalysisContent.mjs';


export const BID_ANALYSIS_PRODUCT_REQUIRED_IDS = Object.freeze([
  'fixedBidDocumentFormat',
  'qualificationAndCompliance',
  'businessScoring',
  'techRequirements',
  'priceScoring',
  'technicalRequirements',
]);

/** 界面上的一项对应哪些存储/解析任务 id（含历史分项）。 */
export const BID_ANALYSIS_ITEM_UNDERLYING_IDS = Object.freeze({
  projectOverview: Object.freeze(['projectOverview', 'projectInfo']),
  qualificationAndCompliance: Object.freeze(['qualificationReview', 'complianceCheck']),
});

/** 不再单独展示的历史分项，归并到可见项。 */
export const BID_ANALYSIS_HIDDEN_ALIAS_IDS = Object.freeze({
  projectInfo: 'projectOverview',
  qualificationReview: 'qualificationAndCompliance',
  complianceCheck: 'qualificationAndCompliance',
});

export const BID_ANALYSIS_DISPLAY_LABELS = Object.freeze({
  fixedBidDocumentFormat: '投标文件格式',
  qualificationAndCompliance: '资格性和符合性审查表',
  businessScoring: '商务评分标准',
  techRequirements: '技术评分标准',
  priceScoring: '价格评分标准',
  technicalRequirements: '技术要求',
  projectOverview: '项目概述',
  projectInfo: '项目概述',
  qualificationReview: '资格性和符合性审查表',
  complianceCheck: '资格性和符合性审查表',
  deliveryAndServiceRequirements: '交货服务要求',
});

export const BID_ANALYSIS_DISPLAY_DESCRIPTIONS = Object.freeze({
  fixedBidDocumentFormat: '提取投标文件组成、章节顺序、附件模板、表格字段和填写说明，供导出套版使用。',
  qualificationAndCompliance: '合并提取资格性审查与符合性审查，包括投标人资格条件、文件完整性和偏差处理。',
  businessScoring: '提取商务评分因素、权重分值和评分标准。',
  techRequirements: '提取技术评分项、权重分值和评分标准，不是技术参数或规格要求本身。',
  priceScoring: '提取价格分构成、权重、计算公式和评标基准价。',
  technicalRequirements: '提取技术要求、技术参数和规格指标，包含单独成册的技术要求文件。',
  projectOverview: '提取项目背景、范围、规模、时间和实施内容。',
  deliveryAndServiceRequirements: '提取交货、验收、质保和售后等服务要求。此项不是必须项。',
  responseFormatRules: '从格式章节提取可自动应用到 Word 的纸张、页边距、字体、字号和行距规则。',
});

export function visibleBidAnalysisId(taskId) {
  const id = String(taskId || '');
  return BID_ANALYSIS_HIDDEN_ALIAS_IDS[id] || id;
}

export function underlyingBidAnalysisIds(taskId) {
  const visible = visibleBidAnalysisId(taskId);
  return [...(BID_ANALYSIS_ITEM_UNDERLYING_IDS[visible] || [visible])];
}

export function isBidAnalysisProductRequired(taskId, enabled = true) {
  if (enabled === false) return false;
  return BID_ANALYSIS_PRODUCT_REQUIRED_IDS.includes(visibleBidAnalysisId(taskId));
}

export function displayBidAnalysisLabel(taskId, fallback = '') {
  const id = String(taskId || '');
  return BID_ANALYSIS_DISPLAY_LABELS[id] || BID_ANALYSIS_DISPLAY_LABELS[visibleBidAnalysisId(id)] || fallback || id;
}

export function applyBidAnalysisProductPolicy(task) {
  if (!task || typeof task !== 'object') return task;
  const id = String(task.id || task.itemKey || '');
  const enabled = task.enabled !== false;
  const visibleId = visibleBidAnalysisId(id);
  const required = isBidAnalysisProductRequired(visibleId, enabled);
  const label = displayBidAnalysisLabel(id, task.label || '');
  const description = BID_ANALYSIS_DISPLAY_DESCRIPTIONS[visibleId] || BID_ANALYSIS_DISPLAY_DESCRIPTIONS[id] || task.description || '';
  return { ...task, id: task.id || id, label, required, description };
}

function hasTaskContent(item, taskId) {
  return hasValidBidAnalysisTaskContent(item, taskId);
}

export function rollupBidAnalysisTaskState(visibleId, tasks = {}) {
  const ids = underlyingBidAnalysisIds(visibleId);
  const states = ids.map((id) => tasks?.[id]).filter(Boolean);
  if (states.some((item) => item.status === 'running')) return 'running';
  if (states.some((item) => item.status === 'error')) return 'error';
  // 状态虽是 success，但内容是工具调用泄漏或非 JSON 结构化结果时，按失败展示，避免假完成。
  if (ids.some((id) => {
    const item = tasks?.[id];
    return item?.status === 'success' && String(item.content || '').trim() && !hasTaskContent(item, id);
  })) return 'error';
  if (ids.every((id) => hasTaskContent(tasks?.[id], id))) return 'success';
  if (states.some((item) => item.status === 'success')) return 'idle';
  return states[0]?.status || 'idle';
}

export function isVisibleBidAnalysisItemComplete(visibleId, tasks = {}) {
  return underlyingBidAnalysisIds(visibleId).every((id) => hasTaskContent(tasks?.[id], id));
}

export function mergeBidAnalysisItemContent(visibleId, tasks = {}) {
  const ids = underlyingBidAnalysisIds(visibleId);
  const parts = [];
  for (const id of ids) {
    const raw = String(tasks?.[id]?.content || '').trim();
    if (!raw) continue;
    // 展示/复制时去掉 <escape> 外壳；工具调用垃圾仍去壳后保留，方便对照失败原因。
    const validated = validateBidAnalysisStoredContent(id, raw);
    const content = validated.ok ? validated.normalizedContent : unwrapBidAnalysisContent(raw);
    const label = displayBidAnalysisLabel(id, id);
    if (ids.length === 1) {
      parts.push(content);
      continue;
    }
    // 合并展示时加小标题，避免两份历史结果糊在一起；单份则不再重复包一层。
    parts.push('## ' + label + '\n\n' + content);
  }
  return parts.join('\n\n');
}

export function areRequiredBidAnalysisItemsReady(visibleTasks, tasks = {}) {
  const required = (visibleTasks || []).filter((task) => task && task.required !== false && isBidAnalysisProductRequired(task.id, task.enabled !== false));
  const requiredIds = required.length
    ? required.map((task) => task.id)
    : BID_ANALYSIS_PRODUCT_REQUIRED_IDS;
  return requiredIds.every((id) => isVisibleBidAnalysisItemComplete(id, tasks));
}

export function compareBidAnalysisVisibleOrder(a, b) {
  const aRequired = isBidAnalysisProductRequired(a?.id, a?.enabled !== false) ? 0 : 1;
  const bRequired = isBidAnalysisProductRequired(b?.id, b?.enabled !== false) ? 0 : 1;
  if (aRequired !== bRequired) return aRequired - bRequired;
  if (aRequired === 0) {
    const aVisible = visibleBidAnalysisId(a.id);
    const bVisible = visibleBidAnalysisId(b.id);
    const aIndex = BID_ANALYSIS_PRODUCT_REQUIRED_IDS.indexOf(aVisible);
    const bIndex = BID_ANALYSIS_PRODUCT_REQUIRED_IDS.indexOf(bVisible);
    if (aIndex !== bIndex) return aIndex - bIndex;
    const under = BID_ANALYSIS_ITEM_UNDERLYING_IDS[aVisible] || [];
    const au = under.indexOf(a.id);
    const bu = under.indexOf(b.id);
    if (au !== -1 && bu !== -1 && au !== bu) return au - bu;
  }
  const aOrder = Number(a?.sortOrder);
  const bOrder = Number(b?.sortOrder);
  if (Number.isFinite(aOrder) && Number.isFinite(bOrder) && aOrder !== bOrder) return aOrder - bOrder;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

export function buildVisibleBidAnalysisCatalog(tasks = []) {
  const visible = [];
  const seen = new Set();
  const sourceById = new Map((tasks || []).map((task) => [String(task.id || ''), task]));

  const ensureVirtual = (visibleId, fallback) => {
    if (seen.has(visibleId)) return;
    const underlyings = underlyingBidAnalysisIds(visibleId).map((id) => sourceById.get(id)).filter(Boolean);
    const primary = sourceById.get(visibleId) || underlyings[0] || fallback;
    if (!primary && !fallback) return;
    const enabled = (primary?.enabled !== false) && (fallback?.enabled !== false);
    const sortOrder = Math.min(...[primary, ...underlyings, fallback].map((item) => Number(item?.sortOrder)).filter((value) => Number.isFinite(value)), Number.POSITIVE_INFINITY);
    visible.push(applyBidAnalysisProductPolicy({
      ...(primary || fallback),
      id: visibleId,
      itemKey: visibleId,
      label: displayBidAnalysisLabel(visibleId, primary?.label || fallback?.label || visibleId),
      description: fallback?.description || primary?.description || '',
      groupName: visibleId === 'qualificationAndCompliance' ? '必须项' : (primary?.groupName || fallback?.groupName || '其他'),
      required: isBidAnalysisProductRequired(visibleId, enabled),
      enabled,
      sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
      output: primary?.output || fallback?.output || 'markdown',
    }));
    seen.add(visibleId);
  };

  for (const requiredId of BID_ANALYSIS_PRODUCT_REQUIRED_IDS) {
    const fallback = {
      id: requiredId,
      label: displayBidAnalysisLabel(requiredId),
      description: '',
      groupName: '必须项',
      required: true,
      enabled: true,
      output: 'markdown',
      sortOrder: BID_ANALYSIS_PRODUCT_REQUIRED_IDS.indexOf(requiredId),
    };
    if (requiredId === 'qualificationAndCompliance' || sourceById.has(requiredId) || underlyingBidAnalysisIds(requiredId).some((id) => sourceById.has(id))) {
      ensureVirtual(requiredId, fallback);
    } else {
      ensureVirtual(requiredId, fallback);
    }
  }

  for (const task of tasks || []) {
    const id = String(task.id || '');
    if (!id || task.enabled === false) continue;
    if (BID_ANALYSIS_HIDDEN_ALIAS_IDS[id]) {
      ensureVirtual(visibleBidAnalysisId(id), task);
      continue;
    }
    ensureVirtual(id, task);
  }

  return visible.sort(compareBidAnalysisVisibleOrder);
}

export function expandBidAnalysisTaskIds(taskIds = [], catalogAllIds = []) {
  const requested = new Set();
  for (const id of taskIds || []) {
    for (const underlying of underlyingBidAnalysisIds(id)) requested.add(underlying);
  }
  // 兼容旧逻辑：选中响应文件要求时，仍带上格式规范与投标文件格式。
  if (requested.has('responseFileRequirements')) {
    requested.add('responseFormatRules');
    requested.add('fixedBidDocumentFormat');
  }
  const known = Array.isArray(catalogAllIds) && catalogAllIds.length ? catalogAllIds : null;
  if (!known) return [...requested];
  return known.filter((id) => requested.has(id));
}

export function ensureRequiredBidAnalysisTaskIds(taskIds = [], catalogAllIds = []) {
  const requested = [...(taskIds || [])];
  for (const requiredId of BID_ANALYSIS_PRODUCT_REQUIRED_IDS) {
    requested.push(requiredId);
  }
  return expandBidAnalysisTaskIds(requested, catalogAllIds);
}

export function partitionBidAnalysisTasksForRun(tasks = []) {
  const required = [];
  const optional = [];
  for (const task of tasks || []) {
    if (isBidAnalysisProductRequired(task.id, task.enabled !== false)) required.push(task);
    else optional.push(task);
  }
  required.sort(compareBidAnalysisVisibleOrder);
  return { required, optional };
}

// 全量解析时必须项一批先跑完，再跑非必须项；单项重解只保留传入任务。
export function planBidAnalysisRunBatches(tasks = [], options = {}) {
  const list = [...(tasks || [])];
  if (options.scoped) return list.length ? [list] : [];
  const { required, optional } = partitionBidAnalysisTasksForRun(list);
  const batches = [];
  if (required.length) batches.push(required);
  if (optional.length) batches.push(optional);
  return batches;
}

// 解析页下一步直接进入目录生成，字数设置仍在目录页。
export function bidAnalysisNextOpensWordCountDialog() {
  return false;
}

const DEFAULT_REQUIRED_PROGRESS_LABELS = '投标文件格式、资格性和符合性审查表、商务评分标准、技术评分标准、价格评分标准、技术要求';

export function bidAnalysisRequiredProgressMessage(ready, running, incompleteLabels) {
  const labels = (Array.isArray(incompleteLabels) ? incompleteLabels : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
  const listed = labels.length ? labels.join('、') : DEFAULT_REQUIRED_PROGRESS_LABELS;
  if (ready && running) return '必须项已解析完成，正在解析其他项。完成后可进入下一步。';
  if (ready) return '必须项已解析完成，可以进入下一步。';
  if (running) return `正在优先解析必须项，完成后再解析其他项。请先完成必须项：${listed}。`;
  return `请先完成必须项：${listed}。`;
}

export function bidAnalysisEmptyResultHint(status) {
  if (status === 'error') return '请点击右上角「重新解析」后重试该项。';
  if (status === 'idle') return '点击开始解析后，会先跑必须项，再跑其他项；选择任一任务查看实时输出。';
  return '正在等待模型返回内容。';
}

export {
  unwrapBidAnalysisContent,
  parseBidAnalysisJsonObject,
  validateBidAnalysisStoredContent,
  isToolCallShapedBidAnalysisContent,
  hasValidBidAnalysisTaskContent,
} from './bidAnalysisContent.mjs';
