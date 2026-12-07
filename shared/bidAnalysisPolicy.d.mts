export const BID_ANALYSIS_PRODUCT_REQUIRED_IDS: readonly string[];
export const BID_ANALYSIS_ITEM_UNDERLYING_IDS: Readonly<Record<string, readonly string[]>>;
export const BID_ANALYSIS_HIDDEN_ALIAS_IDS: Readonly<Record<string, string>>;
export const BID_ANALYSIS_DISPLAY_LABELS: Readonly<Record<string, string>>;

export function visibleBidAnalysisId(taskId: string | null | undefined): string;
export function underlyingBidAnalysisIds(taskId: string | null | undefined): string[];
export function isBidAnalysisProductRequired(taskId: string | null | undefined, enabled?: boolean): boolean;
export function displayBidAnalysisLabel(taskId: string | null | undefined, fallback?: string): string;
export function applyBidAnalysisProductPolicy<T extends Record<string, unknown>>(task: T): T;
export function rollupBidAnalysisTaskState(visibleId: string, tasks?: Record<string, { status?: string; content?: string } | undefined>): string;
export function isVisibleBidAnalysisItemComplete(visibleId: string, tasks?: Record<string, { status?: string; content?: string } | undefined>): boolean;
export function mergeBidAnalysisItemContent(visibleId: string, tasks?: Record<string, { status?: string; content?: string } | undefined>): string;
export function areRequiredBidAnalysisItemsReady(visibleTasks: Array<{ id: string; required?: boolean; enabled?: boolean }>, tasks?: Record<string, { status?: string; content?: string } | undefined>): boolean;
export function compareBidAnalysisVisibleOrder(a: { id?: string; enabled?: boolean; sortOrder?: number }, b: { id?: string; enabled?: boolean; sortOrder?: number }): number;
export function buildVisibleBidAnalysisCatalog<T extends { id: string; enabled?: boolean; required?: boolean; label?: string; sortOrder?: number; groupName?: string; description?: string; output?: string }>(tasks?: T[]): Array<T & { id: string; required: boolean; label: string }>;
export function expandBidAnalysisTaskIds(taskIds?: string[], catalogAllIds?: string[]): string[];
export function bidAnalysisRequiredProgressMessage(ready: boolean, running?: boolean, incompleteLabels?: Array<string | null | undefined>): string;
export function bidAnalysisEmptyResultHint(status: string | null | undefined): string;
export function ensureRequiredBidAnalysisTaskIds(taskIds?: string[], catalogAllIds?: string[]): string[];
export const BID_ANALYSIS_DISPLAY_DESCRIPTIONS: Readonly<Record<string, string>>;
export function partitionBidAnalysisTasksForRun<T extends { id: string; enabled?: boolean }>(tasks?: T[]): { required: T[]; optional: T[] };
export function planBidAnalysisRunBatches<T extends { id: string; enabled?: boolean }>(tasks?: T[], options?: { scoped?: boolean }): T[][];
export function bidAnalysisNextOpensWordCountDialog(): boolean;

export {
  unwrapBidAnalysisContent,
  parseBidAnalysisJsonObject,
  validateBidAnalysisStoredContent,
  isToolCallShapedBidAnalysisContent,
  hasValidBidAnalysisTaskContent,
} from './bidAnalysisContent.mjs';
