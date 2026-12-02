/** Merge a background task patch without letting stale running updates rewind pause or phase. */

export const CONTENT_PHASE_RANK: Record<string, number> = {
  planning: 1,
  restoring: 2,
  filling: 3,
  writing: 4,
  generating: 4,
  'outline-expanding': 5,
  expanding: 6,
  checking: 7,
  'original-auditing': 7,
  auditing: 7,
  'table-cleaning': 8,
  'illustration-planning': 9,
  'illustration-generating': 10,
  done: 11,
};

export function isPauseLockedStatus(status: unknown): boolean {
  return status === 'pausing' || status === 'paused';
}

export function isLockedAgainstRunning(status: unknown): boolean {
  return isPauseLockedStatus(status) || status === 'success' || status === 'error';
}

function contentPhase(task: { stats?: { content?: { phase?: unknown } } } | null | undefined): string {
  return String(task?.stats?.content?.phase || '');
}

function phaseRank(phase: string): number {
  return CONTENT_PHASE_RANK[phase] || 0;
}

function resolvePauseRequested(
  current: { pause_requested?: boolean },
  partial: { pause_requested?: boolean },
  pauseRequested: boolean,
): boolean {
  if (partial.pause_requested === false) return false;
  return Boolean(pauseRequested || partial.pause_requested || current.pause_requested);
}

export function mergeBackgroundTaskUpdate<T extends Record<string, any>>(
  current: T,
  partial: Partial<T> = {},
  options: { pauseRequested?: boolean } = {},
): T {
  const currentStatus = String(current?.status || '');
  const incomingStatus = (partial as { status?: unknown }).status;

  if (isLockedAgainstRunning(currentStatus) && incomingStatus === 'running') {
    return {
      ...current,
      logs: Array.isArray((partial as { logs?: unknown }).logs)
        ? (partial as { logs: unknown }).logs
        : current.logs,
      status: currentStatus,
      pause_requested: resolvePauseRequested(current, partial as { pause_requested?: boolean }, Boolean(options.pauseRequested)),
    };
  }

  const nextStatus = (incomingStatus as string | undefined) || currentStatus;
  const currentPhase = contentPhase(current);
  const nextPhase = contentPhase(partial as { stats?: { content?: { phase?: unknown } } }) || currentPhase;
  const phaseChanged = Boolean(nextPhase && currentPhase && nextPhase !== currentPhase);
  const phaseRegressed = Boolean(currentPhase && nextPhase && phaseRank(nextPhase) < phaseRank(currentPhase));
  const nextStats = phaseRegressed && (partial as { stats?: unknown }).stats
    ? current.stats
    : ((partial as { stats?: unknown }).stats ?? current.stats);
  const rawProgress = (partial as { progress?: unknown }).progress;
  const useIncomingProgress = rawProgress !== undefined && (
    nextStatus === 'paused'
    || nextStatus === 'success'
    || nextStatus === 'error'
    || (phaseChanged && !phaseRegressed)
  );
  const progress = rawProgress === undefined
    ? current.progress
    : useIncomingProgress
      ? rawProgress
      : Math.max(Number(current.progress || 0), Number(rawProgress || 0));

  return {
    ...current,
    ...partial,
    stats: nextStats,
    progress,
    status: nextStatus,
    pause_requested: resolvePauseRequested(current, partial as { pause_requested?: boolean }, Boolean(options.pauseRequested)),
    logs: (partial as { logs?: unknown }).logs ? (partial as { logs: unknown }).logs : current.logs,
  };
}
