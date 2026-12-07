export type ContentGenerationLaunchAction = 'start' | 'continue' | 'retry_minimum_words' | 'regenerate';

export interface ContentGenerationLaunchInput {
  visibleCompletedCount: number;
  visibleSectionCount: number;
  canRetryMinimumWords?: boolean;
  canRetryContentCorrection?: boolean;
}

/** 主按钮文案「重新生成正文」应对齐可见清单是否已全部完成，不能拿隐藏小节总数去卡 regenerate 标志。 */
export function shouldRegenerateBodyOnLaunch(input: ContentGenerationLaunchInput): boolean {
  if (input.canRetryContentCorrection || input.canRetryMinimumWords) return false;
  return input.visibleSectionCount > 0 && input.visibleCompletedCount === input.visibleSectionCount;
}

export function resolveContentGenerationLaunchAction(input: ContentGenerationLaunchInput): ContentGenerationLaunchAction {
  if (input.canRetryMinimumWords) return 'retry_minimum_words';
  if (shouldRegenerateBodyOnLaunch(input)) return 'regenerate';
  if (input.visibleCompletedCount > 0) return 'continue';
  return 'start';
}

export const CONTENT_LAUNCH_PENDING_LABEL = '正在启动...';
export const CONTENT_LAUNCH_PENDING_DESCRIPTION = '正在启动正文生成任务，请稍候。';

export function isContentLaunchInFlight(input: {
  launchPending?: boolean;
  taskStatus?: string | null;
}): boolean {
  return Boolean(input.launchPending) && input.taskStatus !== 'running' && input.taskStatus !== 'pausing';
}

/** 启动请求尚未返回或尚未收到任务事件时，禁用开始/继续，防止连点重复提交。 */
export function shouldBlockContentLaunchSubmit(input: {
  launchPending?: boolean;
  taskStatus?: string | null;
}): boolean {
  return Boolean(input.launchPending) || input.taskStatus === 'running' || input.taskStatus === 'pausing';
}

export function resolveContentLaunchPendingLabel(input: {
  launchPending?: boolean;
  taskStatus?: string | null;
  fallbackLabel: string;
}): string {
  return isContentLaunchInFlight(input) ? CONTENT_LAUNCH_PENDING_LABEL : input.fallbackLabel;
}

export function shouldClearContentLaunchPending(taskStatus?: string | null): boolean {
  return taskStatus === 'running' || taskStatus === 'pausing' || taskStatus === 'error';
}
