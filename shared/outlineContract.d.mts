export interface OutlineNode {
  id?: string; title?: string; content?: string; contentMode?: unknown;
  sectionType?: SectionType;
  contentModeNote?: unknown; hiddenFromOutline?: boolean; templateFillKind?: unknown;
  children?: OutlineNode[];
  sourceTemplate?: { kind: 'extracted-markdown'; body: string };
  sourceNumber?: unknown;
  isMirror?: boolean;
}
export type SectionContents = Record<string, { content?: string } | undefined>;
export function isOutlineDisplayTarget(item: OutlineNode | null | undefined): boolean;
export function visibleOutlineItems<T extends OutlineNode>(items: T[] | undefined): T[];
export function outlineDisplayIds(items: OutlineNode[] | undefined): Map<string, string>;
export function sourceHeadingTitle(item: OutlineNode): string | undefined;
export function isTemplateFillNode(item: OutlineNode | null | undefined): boolean;
export function isWholeForm(item: OutlineNode | null | undefined): boolean;
export function isContentGenerationTarget(item: OutlineNode | null | undefined, includeTemplateFill?: boolean): boolean;
export function officialShortTitle(value: unknown): string;
export function collectVisibleOfficialShortTitles(items?: OutlineNode[] | undefined): Set<string>;
export function isHiddenDuplicateOfVisibleSection(item: OutlineNode | null | undefined, visibleShortTitles?: Set<string> | null): boolean;
export function markHiddenDuplicatesAsMirrors<T extends OutlineNode>(items?: T[]): T[];
export function collectLeafItems<T extends OutlineNode>(items: T[] | undefined): T[];
export function collectContentGenerationLeaves<T extends OutlineNode>(items: T[] | undefined, includeTemplateFill?: boolean): T[];
export function nodeContent(item: OutlineNode, sections?: SectionContents): string;
export function outlineBody(item: OutlineNode, sections?: SectionContents): string;
export function outlineSignature(items: OutlineNode[] | undefined): string;
export function validateOutlineIdentity(items: OutlineNode[]): void;

export type SectionType = 'fixed-table' | 'short-field' | 'required-prose' | 'expandable-prose';
export const SECTION_TYPES: SectionType[];
export function isValidSectionType(value: unknown): value is SectionType;
export function inferSectionType(item: OutlineNode | null | undefined): SectionType | undefined;
export function isFillOnlySection(item: OutlineNode | null | undefined): boolean;
export function isProseWriteSection(item: OutlineNode | null | undefined): boolean;
export function isExpandableSection(item: OutlineNode | null | undefined): boolean;
export function sectionTypeLabel(type: SectionType | string | undefined): string;

export function hasSubstantiveSectionBody(item: OutlineNode | null | undefined, sections?: SectionContents): boolean;
export function isStructuralGroupContainer(item: OutlineNode | null | undefined): boolean;
export function isContentInventorySection(item: OutlineNode | null | undefined, sections?: SectionContents): boolean;
export function collectContentInventoryLeaves<T extends OutlineNode>(items: T[] | undefined, sections?: SectionContents): T[];
export function countContentInventoryLeaves(items?: OutlineNode[], sections?: SectionContents): number;
export function isInventorySectionComplete(item: OutlineNode | null | undefined, sections?: SectionContents): boolean;
export function countCompletedContentInventoryLeaves(items?: OutlineNode[], sections?: SectionContents): number;
export function isContentInventoryIncomplete(items?: OutlineNode[], sections?: SectionContents): boolean;
export type ContentDisplayStatus = 'idle' | 'running' | 'success' | 'error' | 'planning' | 'skipped' | 'partial';
export function displayContentSectionStatus(item: OutlineNode | null | undefined, sections?: SectionContents): ContentDisplayStatus;
export function rollupContentTreeStatus(childStatuses?: Array<ContentDisplayStatus | string>): ContentDisplayStatus;
