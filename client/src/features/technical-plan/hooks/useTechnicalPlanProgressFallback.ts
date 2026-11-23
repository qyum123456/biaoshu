import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { BackgroundTaskState, TechnicalPlanState } from '../types';
import {
  PROGRESS_FALLBACK_INTERVAL_MS,
  hasRunningTechnicalPlanTask,
  isActiveProgressStatus,
  mergePolledTechnicalPlanState,
  shouldSkipStalePoll,
} from '../utils/progressFallback';

interface UseTechnicalPlanProgressFallbackOptions {
  projectId: string | number | null | undefined;
  enabled: boolean;
  state: TechnicalPlanState;
  setState: Dispatch<SetStateAction<TechnicalPlanState>>;
  lastSseAtRef: MutableRefObject<number>;
  onContentGenerationSuccess?: () => void;
}

// 在技术方案任务运行或暂停处理中时，每 5 秒拉取一次最新状态。
// SSE 正常时若刚收到过事件则跳过本轮，避免用更旧的落库快照覆盖界面。
// Word 导出没有可轮询的进度接口，导出进度仍只走 SSE，本 hook 不虚构百分比。
export function useTechnicalPlanProgressFallback({
  projectId,
  enabled,
  state,
  setState,
  lastSseAtRef,
  onContentGenerationSuccess,
}: UseTechnicalPlanProgressFallbackOptions): void {
  const stateRef = useRef(state);
  stateRef.current = state;
  const setStateRef = useRef(setState);
  setStateRef.current = setState;
  const successRef = useRef(onContentGenerationSuccess);
  successRef.current = onContentGenerationSuccess;

  const shouldPoll = Boolean(projectId) && enabled && hasRunningTechnicalPlanTask(state);

  useEffect(() => {
    if (!shouldPoll) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(() => {
        void poll();
      }, PROGRESS_FALLBACK_INTERVAL_MS);
    };

    const poll = async () => {
      if (cancelled || inFlight) return;
      if (!hasRunningTechnicalPlanTask(stateRef.current)) return;

      if (Date.now() - lastSseAtRef.current < PROGRESS_FALLBACK_INTERVAL_MS) {
        schedule();
        return;
      }

      inFlight = true;
      const pollStartedAt = Date.now();
      try {
        const api = window.yibiao;
        if (!api?.technicalPlan?.loadState || !api.tasks?.getActiveTasks) return;

        const [loaded, activeTasks] = await Promise.all([
          api.technicalPlan.loadState(),
          api.tasks.getActiveTasks(),
        ]);
        if (cancelled) return;
        if (shouldSkipStalePoll(pollStartedAt, lastSseAtRef.current)) return;

        const prev = stateRef.current;
        const next = mergePolledTechnicalPlanState(
          prev,
          loaded as TechnicalPlanState,
          Array.isArray(activeTasks) ? (activeTasks as BackgroundTaskState[]) : [],
          { pollStartedAt, lastSseAt: lastSseAtRef.current },
        );
        if (next === prev) return;

        const wasActiveContent = isActiveProgressStatus(prev.contentGenerationTask?.status);
        setStateRef.current(next);
        stateRef.current = next;
        if (wasActiveContent && next.contentGenerationTask?.status === 'success') {
          successRef.current?.();
        }
      } catch {
        /* 兜底刷新失败时保持现有界面，下一轮再试 */
      } finally {
        inFlight = false;
        if (!cancelled && hasRunningTechnicalPlanTask(stateRef.current)) {
          schedule();
        }
      }
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [lastSseAtRef, projectId, shouldPoll]);
}
