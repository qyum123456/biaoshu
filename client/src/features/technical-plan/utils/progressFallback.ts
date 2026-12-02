// 技术方案进度的 SSE 兜底：任务处于 running/pausing 时，按固定间隔拉取已有的
// loadState + getActiveTasks，合并进与 SSE 相同的 UI 字段。
// 若本次轮询开始后已有更新的 SSE 事件，则丢弃结果，避免用更旧的快照回退进度。

import type { OutlineItem } from '../../../shared/types';
import type {
  BackgroundTaskState,
  ContentGenerationPlans,
  ContentGenerationRuntimeState,
  ContentGenerationSections,
  ContentIllustrationPlanState,
  TechnicalPlanState,
} from '../types';

export const PROGRESS_FALLBACK_INTERVAL_MS = 5000;
export const MAX_UI_TASK_LOGS = 80;

export const TECHNICAL_PLAN_TASK_FIELDS = [
  'bidSectionExtractionTask',
  'bidAnalysisTask',
  'outlineGenerationTask',
  'globalFactsTask',
  'contentGenerationTask',
] as const;

export type TechnicalPlanTaskField = (typeof TECHNICAL_PLAN_TASK_FIELDS)[number];

export const TASK_TYPE_TO_FIELD: Record<string, TechnicalPlanTaskField> = {
  'bid-section-extraction': 'bidSectionExtractionTask',
  'bid-analysis': 'bidAnalysisTask',
  'outline-generation': 'outlineGenerationTask',
  'global-facts-generation': 'globalFactsTask',
  'content-generation': 'contentGenerationTask',
};

const SECTION_STATUS_RANK: Record<string, number> = {
  idle: 0,
  running: 1,
  error: 2,
  success: 3,
};

export function isActiveProgressStatus(status?: string): boolean {
  return status === 'running' || status === 'pausing';
}

export function isLockedAgainstRunningStatus(status?: string): boolean {
  return status === 'paused' || status === 'success' || status === 'error';
}

export function hasRunningTechnicalPlanTask(state: TechnicalPlanState): boolean {
  return TECHNICAL_PLAN_TASK_FIELDS.some((field) => isActiveProgressStatus(state[field]?.status));
}

export function mergeIncomingBackgroundTask(
  current?: BackgroundTaskState,
  incoming?: BackgroundTaskState,
): BackgroundTaskState | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  if (isLockedAgainstRunningStatus(current.status) && incoming.status === 'running') {
    return current;
  }
  if (current.status === 'pausing' && incoming.status === 'running') {
    return { ...current, logs: incoming.logs || current.logs };
  }
  return incoming;
}

export function trimTaskLogs(task?: BackgroundTaskState): BackgroundTaskState | undefined {
  if (!task?.logs || task.logs.length <= MAX_UI_TASK_LOGS) {
    return task;
  }
  return { ...task, logs: task.logs.slice(-MAX_UI_TASK_LOGS) };
}

export function shouldSkipStalePoll(pollStartedAt: number, lastSseAt: number): boolean {
  return lastSseAt >= pollStartedAt;
}

export function timestampMs(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function contentStatSnapshot(task?: BackgroundTaskState): { phase: string; words: number } {
  const content = task?.stats && typeof task.stats === 'object' ? (task.stats as { content?: { phase?: string; current_words?: number } }).content : undefined;
  return {
    phase: String(content?.phase || ''),
    words: Number(content?.current_words) || 0,
  };
}

const CONTENT_PHASE_RANK: Record<string, number> = {
  planning: 1,
  restoring: 2,
  filling: 3,
  writing: 4,
  generating: 4,
  generation: 4,
  'outline-expanding': 5,
  expanding: 6,
  'original-auditing': 7,
  auditing: 7,
  checking: 7,
  'table-cleaning': 8,
  'illustration-planning': 9,
  'illustration-generating': 10,
  done: 11,
};

export function contentPhaseRank(phase?: string): number {
  return CONTENT_PHASE_RANK[String(phase || '')] || 0;
}

export function isPolledTaskFresher(polled?: BackgroundTaskState, current?: BackgroundTaskState): boolean {
  if (!polled) return false;
  if (!current) return true;
  if (isLockedAgainstRunningStatus(current.status) && polled.status === 'running') return false;
  const polledTs = timestampMs(polled.updated_at);
  const currentTs = timestampMs(current.updated_at);
  if (polledTs !== currentTs) return polledTs > currentTs;
  if ((polled.progress ?? 0) !== (current.progress ?? 0)) return (polled.progress ?? 0) > (current.progress ?? 0);
  const polledStats = contentStatSnapshot(polled);
  const currentStats = contentStatSnapshot(current);
  if (polledStats.phase !== currentStats.phase) {
    // 同一时间戳下只接受阶段前移。避免落库快照把已进入矫正的界面倒退回扩写。
    return contentPhaseRank(polledStats.phase) > contentPhaseRank(currentStats.phase);
  }
  if (polledStats.words !== currentStats.words) return true;
  if (polled.status !== current.status) return true;
  const polledLogs = polled.logs?.length ?? 0;
  const currentLogs = current.logs?.length ?? 0;
  if (polledLogs !== currentLogs) return polledLogs > currentLogs;
  return false;
}

function overlayActiveTasks(loaded: TechnicalPlanState, activeTasks: BackgroundTaskState[]): TechnicalPlanState {
  if (!activeTasks.length) return loaded;
  const next: TechnicalPlanState = { ...loaded };
  for (const task of activeTasks) {
    const field = TASK_TYPE_TO_FIELD[task.type];
    if (!field) continue;
    if (!loaded[field] || isPolledTaskFresher(task, loaded[field])) {
      next[field] = task;
    }
  }
  return next;
}

function isSectionFresher(
  polled: ContentGenerationSections[string],
  current?: ContentGenerationSections[string],
): boolean {
  if (!current) return true;
  const polledTs = timestampMs(polled.updated_at);
  const currentTs = timestampMs(current.updated_at);
  if (polledTs !== currentTs) return polledTs > currentTs;
  const polledRank = SECTION_STATUS_RANK[polled.status] ?? 0;
  const currentRank = SECTION_STATUS_RANK[current.status] ?? 0;
  if (polledRank !== currentRank) return polledRank > currentRank;
  if (polled.content !== current.content) {
    return (polled.content || '').length > (current.content || '').length;
  }
  return false;
}

export function mergeContentSections(
  current: ContentGenerationSections = {},
  polled: ContentGenerationSections = {},
): ContentGenerationSections {
  const next: ContentGenerationSections = { ...current };
  let changed = false;
  for (const [id, section] of Object.entries(polled)) {
    if (!isSectionFresher(section, current[id])) continue;
    next[id] = section;
    changed = true;
  }
  return changed ? next : current;
}

function isTimestampFresher(polledAt?: string, currentAt?: string): boolean {
  const polledTs = timestampMs(polledAt);
  const currentTs = timestampMs(currentAt);
  return polledTs > currentTs;
}

function mergeOutlineContentFromSections(items: OutlineItem[], sections: ContentGenerationSections): OutlineItem[] {
  return items.map((item) => {
    const section = sections[item.id];
    const nextChildren = item.children?.length
      ? mergeOutlineContentFromSections(item.children, sections)
      : item.children;
    const nextContent = section?.content !== undefined ? section.content : item.content;
    if (nextContent === item.content && nextChildren === item.children) {
      return item;
    }
    return { ...item, content: nextContent, children: nextChildren };
  });
}

export interface ProgressPollFreshness {
  pollStartedAt: number;
  lastSseAt: number;
}

export function mergePolledTechnicalPlanState(
  prev: TechnicalPlanState,
  loaded: TechnicalPlanState | null | undefined,
  activeTasks: BackgroundTaskState[] = [],
  freshness: ProgressPollFreshness,
): TechnicalPlanState {
  if (!loaded || shouldSkipStalePoll(freshness.pollStartedAt, freshness.lastSseAt)) {
    return prev;
  }

  const snapshot = overlayActiveTasks(loaded, activeTasks);
  let next: TechnicalPlanState = prev;
  let changed = false;

  const assign = (patch: Partial<TechnicalPlanState>) => {
    next = changed ? { ...next, ...patch } : { ...prev, ...patch };
    changed = true;
  };

  for (const field of TECHNICAL_PLAN_TASK_FIELDS) {
    const polledTask = trimTaskLogs(snapshot[field]);
    if (!isPolledTaskFresher(polledTask, prev[field])) continue;
    assign({ [field]: polledTask });
  }

  if (isPolledTaskFresher(snapshot.bidSectionExtractionTask, prev.bidSectionExtractionTask)) {
    assign({
      bidSectionMode: snapshot.bidSectionMode ?? next.bidSectionMode,
      bidSections: Array.isArray(snapshot.bidSections) ? snapshot.bidSections : next.bidSections,
      bidSectionExtractionStatus: snapshot.bidSectionExtractionStatus ?? next.bidSectionExtractionStatus,
      bidSectionExtractionError: snapshot.bidSectionExtractionError,
      tenderFile: snapshot.tenderFile ?? next.tenderFile,
    });
  }

  if (isPolledTaskFresher(snapshot.bidAnalysisTask, prev.bidAnalysisTask)) {
    assign({
      bidAnalysisMode: snapshot.bidAnalysisMode ?? next.bidAnalysisMode,
      bidAnalysisSelectedTaskIds: Array.isArray(snapshot.bidAnalysisSelectedTaskIds)
        ? snapshot.bidAnalysisSelectedTaskIds
        : next.bidAnalysisSelectedTaskIds,
      bidAnalysisTasks: snapshot.bidAnalysisTasks || next.bidAnalysisTasks,
      bidAnalysisProgress: snapshot.bidAnalysisProgress ?? next.bidAnalysisProgress,
      projectOverview: snapshot.projectOverview ?? next.projectOverview,
      techRequirements: snapshot.techRequirements ?? next.techRequirements,
    });
  }

  if (isPolledTaskFresher(snapshot.outlineGenerationTask, prev.outlineGenerationTask)) {
    assign({
      outlineMode: snapshot.outlineMode ?? next.outlineMode,
      outlineExpansionMode: snapshot.outlineExpansionMode ?? next.outlineExpansionMode,
      mirrorProcurementEnabled: snapshot.mirrorProcurementEnabled,
      outlineData: snapshot.outlineData ?? next.outlineData,
    });
  }

  if (isPolledTaskFresher(snapshot.globalFactsTask, prev.globalFactsTask)) {
    assign({
      globalFacts: Array.isArray(snapshot.globalFacts) ? snapshot.globalFacts : next.globalFacts,
    });
  }

  const mergedSections = mergeContentSections(next.contentGenerationSections, snapshot.contentGenerationSections);
  if (mergedSections !== next.contentGenerationSections) {
    const nextOutlineData = next.outlineData
      ? { ...next.outlineData, outline: mergeOutlineContentFromSections(next.outlineData.outline || [], mergedSections) }
      : next.outlineData;
    assign({
      contentGenerationSections: mergedSections,
      outlineData: nextOutlineData,
    });
  }

  const polledPlans = snapshot.contentGenerationPlans || {};
  const mergedPlans = mergeRecordByUpdatedAt(next.contentGenerationPlans, polledPlans);
  if (mergedPlans !== next.contentGenerationPlans) {
    assign({ contentGenerationPlans: mergedPlans });
  }

  if (
    snapshot.contentIllustrationPlan
    && (!next.contentIllustrationPlan
      || isTimestampFresher(snapshot.contentIllustrationPlan.updated_at, next.contentIllustrationPlan.updated_at))
  ) {
    assign({ contentIllustrationPlan: snapshot.contentIllustrationPlan as ContentIllustrationPlanState });
  }

  if (
    snapshot.contentGenerationRuntime
    && (!next.contentGenerationRuntime
      || isTimestampFresher(snapshot.contentGenerationRuntime.updated_at, next.contentGenerationRuntime.updated_at))
  ) {
    assign({ contentGenerationRuntime: snapshot.contentGenerationRuntime as ContentGenerationRuntimeState });
  }

  return changed ? next : prev;
}

function mergeRecordByUpdatedAt(
  current: ContentGenerationPlans = {},
  polled: ContentGenerationPlans = {},
): ContentGenerationPlans {
  const next: ContentGenerationPlans = { ...current };
  let changed = false;
  for (const [id, value] of Object.entries(polled)) {
    const prevValue = current[id];
    if (!prevValue || isTimestampFresher(value.updated_at, prevValue.updated_at)) {
      next[id] = value;
      changed = true;
    }
  }
  return changed ? next : current;
}
