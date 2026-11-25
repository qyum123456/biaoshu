export interface OutlineNode {
  id?: string; title?: string; content?: string; contentMode?: unknown;
  contentModeNote?: unknown; hiddenFromOutline?: boolean; templateFillKind?: unknown;
  children?: OutlineNode[];
  sourceTemplate?: { kind: 'extracted-markdown'; body: string };
  sourceNumber?: unknown;
}
export type SectionContents = Record<string, { content?: string } | undefined>;
export function isOutlineDisplayTarget(item: OutlineNode | null | undefined): boolean;
export function visibleOutlineItems<T extends OutlineNode>(items: T[] | undefined): T[];
export function outlineDisplayIds(items: OutlineNode[] | undefined): Map<string, string>;
export function sourceHeadingTitle(item: OutlineNode): string | undefined;
export function isTemplateFillNode(item: OutlineNode | null | undefined): boolean;
export function isWholeForm(item: OutlineNode | null | undefined): boolean;
export function isContentGenerationTarget(item: OutlineNode | null | undefined, includeTemplateFill?: boolean): boolean;
export function collectLeafItems<T extends OutlineNode>(items: T[] | undefined): T[];
export function collectContentGenerationLeaves<T extends OutlineNode>(items: T[] | undefined, includeTemplateFill?: boolean): T[];
export function nodeContent(item: OutlineNode, sections?: SectionContents): string;
export function outlineBody(item: OutlineNode, sections?: SectionContents): string;
export function outlineSignature(items: OutlineNode[] | undefined): string;
export function validateOutlineIdentity(items: OutlineNode[]): void;
