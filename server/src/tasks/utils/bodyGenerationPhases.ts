import {
  containsInternalOfficialLocationLabel,
  hasOfficialTableMarkup,
  hasSubstantiveSectionBody,
  inferSectionType,
  isExpandableSection,
  isFillOnlySection,
  isOfficialCrossReferenceOnly,
  isOfficialFixedTableBodyComplete,
  isProseWriteSection,
  isUnfilledOfficialPlaceholder,
  isWholeForm,
  UNFILLED_OFFICIAL_PLACEHOLDER,
  type OutlineNode,
} from '../../../../shared/outlineContract.mjs';

export { containsInternalOfficialLocationLabel, isUnfilledOfficialPlaceholder, UNFILLED_OFFICIAL_PLACEHOLDER };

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

export function hasReusableOfficialSectionBody(content: unknown, item?: OutlineNode | null): boolean {
  const text = String(content || '').trim();
  if (!text || isUnfilledOfficialPlaceholder(text) || containsInternalOfficialLocationLabel(text)) return false;
  if (item && inferSectionType(item) === 'fixed-table') return isOfficialFixedTableBodyComplete(text);
  if (isOfficialCrossReferenceOnly(text)) return false;
  if (hasOfficialTableMarkup(text) && !isOfficialFixedTableBodyComplete(text)) return false;
  return true;
}

export function shouldRunPostGenerationCheck(params: {
  retryContentCorrection?: boolean;
  regenerate?: boolean;
  targetItemId?: string;
  bodyTaskCount?: number;
}): boolean {
  if (params.retryContentCorrection) return true;
  if (params.regenerate && !params.targetItemId && Number(params.bodyTaskCount || 0) === 0) return false;
  return true;
}

export function isGeneratedSectionComplete(
  section: { status?: unknown; content?: unknown } | null | undefined,
  item?: OutlineNode | null,
): boolean {
  if (section?.status !== 'success') return false;
  const content = String(section?.content ?? item?.content ?? '').trim();
  // A literal「待补充」stub is not a successfully filled official table.
  if (isUnfilledOfficialPlaceholder(content)) return false;
  // inspectDocxTemplate 内部定位标签不得当作已完成、可复用正文。
  if (containsInternalOfficialLocationLabel(content)) return false;
  // Hidden short fields (e.g. 公章) may stay blank for the compiler.
  // Hidden official tables must actually be filled, not just have a header or「详见」stub.
  if (item && inferSectionType(item) === 'fixed-table') {
    return isOfficialFixedTableBodyComplete(content);
  }
  if (item && (item.isMirror === true || item.hiddenFromOutline === true)) {
    return true;
  }
  if (item) {
    return hasSubstantiveSectionBody(item, item.id ? { [String(item.id)]: section } : {});
  }
  return Boolean(content);
}

function asBodyTargetLeaf<T extends OutlineNode>(leaf: BodyTargetLeaf<T> | T): BodyTargetLeaf<T> {
  return (leaf && typeof leaf === 'object' && 'item' in (leaf as BodyTargetLeaf<T>)
    ? leaf as BodyTargetLeaf<T>
    : { item: leaf as T });
}

export const COMPILER_DEFERRED_OFFICIAL_REASON = '交由编译器按原稿留白';
export const LEGACY_MISSING_OFFICIAL_SKELETON_REASON = '未找到对应的官方表骨架';

export interface OfficialFillabilityContext {
  hasOfficialSkeleton?: boolean;
  fillableSlotCount?: number;
}

export function isVisibleRequiredOfficialFill(item: OutlineNode | null | undefined): boolean {
  if (!item || !isFillOnlySection(item)) return false;
  if (item.isMirror === true || item.hiddenFromOutline === true) return false;
  return true;
}

export function isVisibleOfficialFillStillIncomplete(
  item: OutlineNode | null | undefined,
  section?: { status?: unknown; content?: unknown } | null,
): boolean {
  if (!isVisibleRequiredOfficialFill(item) || !item) return false;
  const content = String(section?.content ?? item.content ?? '').trim();
  if (!content || isUnfilledOfficialPlaceholder(content) || containsInternalOfficialLocationLabel(content)) return true;
  if (isOfficialCrossReferenceOnly(content)) return true;
  if (inferSectionType(item) === 'fixed-table') return !isOfficialFixedTableBodyComplete(content);
  return !hasSubstantiveSectionBody(item, item.id ? { [String(item.id)]: { ...(section || {}), content } } : {});
}

export function isOfficialSectionDeferredToCompiler(
  item: OutlineNode | null | undefined,
  section?: { status?: unknown; content?: unknown; error?: unknown; deferredToCompiler?: unknown } | null,
  ctx?: OfficialFillabilityContext | null,
): boolean {
  if (!item || !isFillOnlySection(item)) return false;
  // 可见官方填空节（空表、「待补充」、无实质正文或已填完）一律不得交编译器留白。
  // 未填完的必须挡住本章撰写和后章；已填完的只算完成，不算留白。
  if (isVisibleRequiredOfficialFill(item)) return false;
  if (ctx && (ctx.fillableSlotCount != null || ctx.hasOfficialSkeleton != null)) {
    if (ctx.fillableSlotCount != null) return Number(ctx.fillableSlotCount) <= 0;
    if (ctx.hasOfficialSkeleton === false) return true;
  }
  if (section?.deferredToCompiler === true) return true;
  const error = String(section?.error || '');
  if (error.includes(COMPILER_DEFERRED_OFFICIAL_REASON)) return true;
  if (error.includes(LEGACY_MISSING_OFFICIAL_SKELETON_REASON)) return true;
  return false;
}

export function listIncompleteBodySections<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown; error?: unknown; deferredToCompiler?: unknown } | undefined> = {},
): Array<{ id: string; title: string; error?: unknown }> {
  return (leaves || []).map((leaf) => {
    const item = asBodyTargetLeaf(leaf).item;
    return { item, section: sections[String(item?.id || '')] };
  }).filter(({ item, section }) => {
    if (isOfficialSectionDeferredToCompiler(item, section)) return false;
    return !isGeneratedSectionComplete(section, item);
  }).map(({ item, section }) => ({
    id: String(item?.id || ''),
    title: String(item?.title || '未命名小节').trim() || '未命名小节',
    error: section?.error,
  }));
}

export function listIncompleteFillSections<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown; error?: unknown } | undefined> = {},
): Array<{ id: string; title: string; error?: unknown }> {
  const fillLeaves = (leaves || []).filter((leaf) => isFillOnlySection(asBodyTargetLeaf(leaf).item));
  return listIncompleteBodySections(fillLeaves, sections);
}

export function areFillOnlySectionsComplete<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown } | undefined> = {},
): boolean {
  return listIncompleteFillSections(leaves, sections).length === 0;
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

export interface OutlineChapterTargets<T extends OutlineNode = OutlineNode> {
  id: string;
  title: string;
  targets: Array<BodyTargetLeaf<T>>;
}

function leafParentChapters<T extends OutlineNode>(leaf: BodyTargetLeaf<T>): Array<{ id?: unknown; title?: unknown }> {
  const record = leaf as BodyTargetLeaf<T> & { parentChapters?: Array<{ id?: unknown; title?: unknown }> };
  const parents = record.parentChapters || record.parents || [];
  return Array.isArray(parents) ? parents as Array<{ id?: unknown; title?: unknown }> : [];
}

export function outlineChapterId<T extends OutlineNode>(leaf: BodyTargetLeaf<T> | T): string {
  const normalized = asBodyTargetLeaf(leaf);
  const parents = leafParentChapters(normalized);
  if (parents.length) return String(parents[0]?.id || parents[0]?.title || '').trim();
  return String(normalized.item?.id || normalized.item?.title || '').trim();
}

export function groupBodyTargetsByOutlineChapter<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T> = [],
): Array<OutlineChapterTargets<T>> {
  const groups: Array<OutlineChapterTargets<T>> = [];
  const index = new Map<string, OutlineChapterTargets<T>>();
  for (const leaf of leaves || []) {
    const normalized = asBodyTargetLeaf(leaf);
    const id = outlineChapterId(normalized) || `leaf:${String(normalized.item?.id || groups.length)}`;
    let group = index.get(id);
    if (!group) {
      const parents = leafParentChapters(normalized);
      const title = String(parents[0]?.title || normalized.item?.title || '').trim();
      group = { id, title, targets: [] };
      index.set(id, group);
      groups.push(group);
    }
    group.targets.push(normalized);
  }
  return groups;
}

export function areOutlineChapterFillOnlySectionsComplete<T extends OutlineNode>(
  chapterLeaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown } | undefined> = {},
): boolean {
  return areFillOnlySectionsComplete(chapterLeaves, sections);
}

export function canProceedToNextOutlineChapter<T extends OutlineNode>(
  chapterLeaves: Array<BodyTargetLeaf<T> | T>,
  sections: Record<string, { status?: unknown; content?: unknown } | undefined> = {},
): boolean {
  return listIncompleteBodySections(chapterLeaves, sections).length === 0;
}

export interface OutlineChapterSchedule<T extends OutlineNode = OutlineNode> extends OutlineChapterTargets<T> {
  run: boolean;
  canAdvance: boolean;
}

export function listOutlineChapterSchedules<T extends OutlineNode>(
  leaves: Array<BodyTargetLeaf<T> | T> = [],
  sections: Record<string, { status?: unknown; content?: unknown } | undefined> = {},
): Array<OutlineChapterSchedule<T>> {
  const groups = groupBodyTargetsByOutlineChapter(leaves);
  let blocked = false;
  return groups.map((group) => {
    const run = !blocked;
    const canAdvance = run && canProceedToNextOutlineChapter(group.targets, sections);
    if (run && !canAdvance) blocked = true;
    return { ...group, run, canAdvance };
  });
}

export function resolveContentGenerationFinalStatus(params: {
  failedCount?: number;
  incompleteRequiredCount?: number;
}): 'error' | 'incomplete' | 'success' {
  if (Number(params.failedCount || 0) > 0) return 'error';
  if (Number(params.incompleteRequiredCount || 0) > 0) return 'incomplete';
  return 'success';
}

