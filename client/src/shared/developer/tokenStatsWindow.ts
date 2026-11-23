export const OPEN_TOKEN_STATS_EVENT = 'yibiao-open-token-stats';

export function requestOpenTokenStatsWindow(): void {
  window.dispatchEvent(new Event(OPEN_TOKEN_STATS_EVENT));
}
