import {
  hasSubstantiveSectionBody,
  inferSectionType,
  isExpandableSection,
  isFillOnlySection,
  isProseWriteSection,
  isWholeForm,
  type OutlineNode,
} from '../../../../shared/outlineContract.mjs';

export type BodyGenerationStage = 'fill' | 'write' | 'expand' | 'check';

export const BODY_GENERATION_STAGES: BodyGenerationStage[] = ['fill', 'write', 'expand', 'check'];

export interface BodyTargetLeaf<T extends OutlineNode = OutlineNode> {
  item: T;
  parents?: unknown[];
}

export function resolveRetryStage(payload: Record<string, unknown> | null | undefined): BodyGenerationStage | undefined {
  if (!payload) return undefined;
  if (payload.retryContentCorrection === true || payload.retry_content_correction === true) return 'check';
  return undefined;
}

export function stagesToRun(payload: Record<string, unknown> | null | undefined): BodyGenerationStage[] {
  const retry = resolveRetryStage(payload);
  if (retry) return [retry];
  return [...BODY_GENERATION_STAGES];
}

export function classifyBodyTargets<T extends OutlineNode>(leaves: Array<BodyTargetLeaf<T> | T>): {
  fill: Array<BodyTargetLeaf<T>>;
  write: Array<BodyTargetLeaf<T>>;
  expandable: Array<BodyTargetLeaf<T>>;
  requiredProse: Array<BodyTargetLeaf<T>>;
} {
  const normalized = (leaves || []).map((leaf) => ('item' in (leaf as BodyTargetLeaf<T>) ? leaf as BodyTargetLeaf<T> : { item: leaf as T }));
  return {
    fill: normalized.filter((leaf) => isFillOnlySection(leaf.item)),
    write: normalized.filter((leaf) => isProseWriteSection(leaf.item)),
    expandable: normalized.filter((leaf) => isExpandableSection(leaf.item)),
    requiredProse: normalized.filter((leaf) => inferSectionType(leaf.item) === 'required-prose'),
  };
}

export function shouldRunTableCleanup(): false {
  return false;
}

export function isGeneratedSectionComplete(
  section: { status?: unknown; content?: unknown } | null | undefined,
  item?: OutlineNode | null,
): boolean {
  if (section?.status !== 'success') return false;
  // Hidden fill fields and mirrors are not user-visible write targets.
  if (item && (item.isMirror === true || item.hiddenFromOutline === true)) return true;
  if (item && hasSubstantiveSectionBody(item, item.id ? { [String(item.id)]: section } : {})) return true;
  return Boolean(String(section?.content || item?.content || '').trim());
}

export function listIncompleteBodySections<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown; error?: unknown } | undefined> = {},
): Array<{ id: string; title: string; error?: unknown }> {
  return (leaves || []).map((leaf) => {
    const item = (leaf && typeof leaf === 'object' && 'item' in (leaf as BodyTargetLeaf<T>)
      ? (leaf as BodyTargetLeaf<T>).item
      : leaf) as T;
    return { item, section: sections[String(item?.id || '')] };
  }).filter(({ item, section }) => !isGeneratedSectionComplete(section, item)).map(({ item, section }) => ({
    id: String(item?.id || ''),
    title: String(item?.title || '未命名小节').trim() || '未命名小节',
    error: section?.error,
  }));
}

export function canEnterBodyExpansion<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown } | undefined> = {},
): boolean {
  return listIncompleteBodySections(leaves, sections).length === 0;
}

export function nextContentPhaseAfterFillWithoutWriteWork(params: {
  currentPhase: string;
  canEnterExpansion: boolean;
  willRunExpand: boolean;
  willRunCheck: boolean;
}): 'expanding' | 'checking' | 'done' | null {
  if (params.currentPhase !== 'filling') return null;
  if (!params.canEnterExpansion) return null;
  if (params.willRunExpand) return 'expanding';
  if (params.willRunCheck) return 'checking';
  return 'done';
}

export function mayEnterExpandAfterCheck(completedStages: BodyGenerationStage[], nextStage?: string): boolean {
  if (completedStages.includes('check')) return false;
  return nextStage === 'expand';
}

export const BODY_STAGE_LABELS: Record<BodyGenerationStage, string> = {
  fill: '填空',
  write: '撰写',
  expand: '有限扩写',
  check: '检查',
};
