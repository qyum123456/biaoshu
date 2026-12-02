export interface SectionTitleLike {
  id?: string;
  title?: string;
  sourceNumber?: unknown;
  children?: SectionTitleLike[];
}

export interface EvidenceStatus {
  hitCount: number;
  knowledgeCount?: number;
}

export interface ContentProgressView {
  mode: 'running' | 'idle' | 'failed';
  label: string;
  count: string;
  percent: number;
  description: string;
}

export function displaySectionTitle(item?: SectionTitleLike | null, parents?: SectionTitleLike[]): string;
export function sectionProgressPercent(current: number, total: number): number;
export function buildSectionTitleMap(
  items?: SectionTitleLike[] | null,
  parents?: SectionTitleLike[],
  map?: Map<string, string>,
): Map<string, string>;
export function humanizeContentTaskLog(log: string, titleById?: Map<string, string> | Record<string, string>): string;
export function extractEvidenceStatus(log: string): EvidenceStatus | null;
export function formatEvidenceClause(evidence: EvidenceStatus | null | undefined): string;
export function resolveContentProgressView(input?: {
  active?: boolean;
  paused?: boolean;
  pausing?: boolean;
  failed?: boolean;
  phase?: string;
  runCurrent?: number;
  runTotal?: number;
  runCurrentTitle?: string;
  planningCompleted?: number;
  planningTotal?: number;
  completedVisible?: number;
  visibleTotal?: number;
  latestLog?: string;
  titleById?: Map<string, string> | Record<string, string>;
  totalWords?: number;
  errorMessage?: string;
}): ContentProgressView;
