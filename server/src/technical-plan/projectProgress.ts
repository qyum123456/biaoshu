// 仪表盘项目进度：与正文生成同一套叶子口径（整表单算一片叶子，隐藏的格式字段子项不单独计入）。
import { collectContentGenerationLeaves } from '../../../shared/outlineContract.mjs';

export const STEP_PROGRESS: Record<string, number> = {
  'document-analysis': 10,
  'bid-analysis': 25,
  'outline-generation': 45,
  'global-facts': 65,
  'content-edit': 85,
};

export const STEP_ORDER = [
  'document-analysis',
  'bid-analysis',
  'outline-generation',
  'global-facts',
  'content-edit',
] as const;

export const TASK_RESUME_STEP: Record<string, string> = {
  'bid-section-extraction': 'bid-analysis',
  'bid-analysis': 'bid-analysis',
  'outline-generation': 'outline-generation',
  'global-facts-generation': 'global-facts',
  'content-generation': 'content-edit',
};

const FIXED_FORMAT_CHILD_RE = /^format-part-\d+-(?:field|table)-\d+$/u;

export interface OutlineNodeForProgress {
  nodeId: string;
  parentNodeId?: string | null;
  title?: string | null;
  content?: string | null;
  contentMode?: string | null;
  contentModeNote?: string | null;
  hiddenFromOutline?: boolean | null;
  formatMetadataJson?: unknown;
}

export interface GenerationProgressSummary {
  isComplete: boolean;
  leafTotal: number;
  leafFilled: number;
}

interface FormatMetadata {
  templateFillKind?: unknown;
  sourceTemplate?: unknown;
  sourceNumber?: unknown;
}

function readFormatMetadata(value: unknown): FormatMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as FormatMetadata;
}

export function isHiddenFromOutline(node: OutlineNodeForProgress): boolean {
  if (typeof node.hiddenFromOutline === 'boolean') return node.hiddenFromOutline;
  // 旧快照没有 hidden 标记时，与 store.loadOutlineData 一样按稳定格式字段/表格 ID 隐藏。
  return FIXED_FORMAT_CHILD_RE.test(String(node.nodeId || ''));
}

export function buildOutlineItems(nodes: OutlineNodeForProgress[]): Array<Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown> & { children: Array<Record<string, unknown>> }>();
  for (const row of nodes) {
    const meta = readFormatMetadata(row.formatMetadataJson);
    map.set(row.nodeId, {
      id: row.nodeId,
      title: row.title || '',
      content: row.content || '',
      contentMode: row.contentMode || undefined,
      contentModeNote: row.contentModeNote || undefined,
      hiddenFromOutline: isHiddenFromOutline(row),
      templateFillKind: meta.templateFillKind,
      sourceTemplate: meta.sourceTemplate,
      sourceNumber: meta.sourceNumber,
      children: [],
    });
  }
  const roots: Array<Record<string, unknown>> = [];
  for (const row of nodes) {
    const item = map.get(row.nodeId);
    if (!item) continue;
    const parentId = row.parentNodeId;
    if (parentId && map.has(parentId)) {
      map.get(parentId)!.children.push(item);
    } else {
      roots.push(item);
    }
  }
  return roots;
}

export function summarizeGenerationProgress(nodes: OutlineNodeForProgress[]): GenerationProgressSummary {
  if (!nodes.length) return { isComplete: false, leafTotal: 0, leafFilled: 0 };
  const leaves = collectContentGenerationLeaves(buildOutlineItems(nodes), true) as Array<{ content?: unknown }>;
  const leafTotal = leaves.length;
  const leafFilled = leaves.filter((item) => String(item.content || '').trim().length > 0).length;
  return {
    isComplete: leafTotal > 0 && leafFilled === leafTotal,
    leafTotal,
    leafFilled,
  };
}

export function previousStepProgress(step: string): number {
  const index = STEP_ORDER.indexOf(step as (typeof STEP_ORDER)[number]);
  if (index <= 0) return 0;
  return STEP_PROGRESS[STEP_ORDER[index - 1]] ?? 0;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function effectiveProgressStep(metaStep: string | undefined, activeTaskType?: string | null): string {
  if (activeTaskType && TASK_RESUME_STEP[activeTaskType]) return TASK_RESUME_STEP[activeTaskType];
  return metaStep && Object.prototype.hasOwnProperty.call(STEP_PROGRESS, metaStep)
    ? metaStep
    : '';
}

export function computeProjectProgress(opts: {
  step?: string | null;
  summary: GenerationProgressSummary;
  taskProgress?: number | null;
}): number {
  if (opts.summary.isComplete) return 100;
  const step = String(opts.step || '');
  if (!step) return 0;
  if (step === 'content-edit' && opts.summary.leafTotal > 0) {
    const start = previousStepProgress('content-edit');
    return clampPercent(start + (100 - start) * (opts.summary.leafFilled / opts.summary.leafTotal));
  }
  const end = STEP_PROGRESS[step] ?? 5;
  if (typeof opts.taskProgress === 'number' && Number.isFinite(opts.taskProgress)) {
    const start = previousStepProgress(step);
    const ratio = Math.max(0, Math.min(100, opts.taskProgress)) / 100;
    return clampPercent(start + (end - start) * ratio);
  }
  return end;
}
