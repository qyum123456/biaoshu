export const BID_ANALYSIS_JSON_TASK_IDS: readonly string[];
export function unwrapBidAnalysisContent(content: string | null | undefined): string;
export function isToolCallShapedBidAnalysisContent(content: string | null | undefined): boolean;
export function parseBidAnalysisJsonObject(content: string | null | undefined): Record<string, unknown> | null;
export function isBidAnalysisJsonTaskId(taskId: string | null | undefined): boolean;
export function validateBidAnalysisStoredContent(
  taskId: string | null | undefined,
  content: string | null | undefined,
  output?: string | null,
): { ok: boolean; reason: string; normalizedContent: string };
export function hasValidBidAnalysisTaskContent(
  item: { status?: string; content?: string } | null | undefined,
  taskId: string | null | undefined,
  output?: string | null,
): boolean;
