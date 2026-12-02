import { inferSectionType, type SectionType } from '../../../../shared/outlineContract.mjs';
import {
  extractProjectIdentifierLines,
  splitTenderIntoFillChunks,
  type FillCorpusChunk,
  type FillSourceKind,
} from './contentFillRetrieval';
import {
  extractOfficialBidFormatHeadings,
  hasLockableOfficialFormat,
  normalizeOutlineTitle,
  type OfficialFormatHeading,
} from './outlineFormatLock';

export type TenderChunkKind = '须知' | '需求' | '评分' | '格式';

export interface TenderCitableChunk {
  id: string;
  heading: string;
  titlePath: string[];
  kind: TenderChunkKind;
  quote: string;
  source: 'tender' | 'tender-original' | 'word';
}

export type RequirementItemKind = 'scoring' | 'mandatory' | 'tech-spec' | 'business' | 'criterion';

export interface TenderRequirementItem {
  id: string;
  title: string;
  kind: RequirementItemKind;
  weight?: string;
  criteria?: string;
  quote: string;
  sourceHeading: string;
  chunkId?: string;
  linkedSectionTitles: string[];
}

export interface OfficialFormatTreeNode {
  title: string;
  number?: string;
  depth: number;
  sectionType?: SectionType;
  fillable?: boolean;
  sourceMarkdown?: string;
  children: OfficialFormatTreeNode[];
}

export interface TenderStructuredExtract {
  officialFormatTree: OfficialFormatTreeNode[];
  officialFormatSource: 'word' | 'tender-original' | 'tender' | 'hint' | 'none';
  officialHeadingCount: number;
  requirements: TenderRequirementItem[];
  chunks: TenderCitableChunk[];
  identifiers: string[];
  extractedAt: string;
}

const CHUNK_KIND_MAP: Record<FillSourceKind, TenderChunkKind | null> = {
  'project-info': '须知',
  instructions: '须知',
  requirements: '需求',
  contract: '需求',
  scoring: '评分',
  format: '格式',
  enterprise: null,
  generated: null,
  other: null,
};

export function fillKindToChunkKind(kind: FillSourceKind, heading = ''): TenderChunkKind {
  const mapped = CHUNK_KIND_MAP[kind];
  if (mapped) return mapped;
  const text = `${kind} ${heading}`;
  if (/评标|评分/u.test(text)) return '评分';
  if (/技术要求|采购需求|商务要求|规格/u.test(text)) return '需求';
  if (/(?:投标|响应)文件格式/u.test(text)) return '格式';
  return '须知';
}

export function chunksFromMarkdown(markdown: string, source: TenderCitableChunk['source'] = 'tender'): TenderCitableChunk[] {
  return splitTenderIntoFillChunks(markdown).map((chunk: FillCorpusChunk) => ({
    id: chunk.id,
    heading: chunk.heading,
    titlePath: chunk.titlePath,
    kind: fillKindToChunkKind(chunk.kind, chunk.heading),
    quote: chunk.text,
    source,
  }));
}

function headingToTreeNode(heading: OfficialFormatHeading): OfficialFormatTreeNode {
  const title = heading.title || '';
  const synthetic = {
    title,
    contentMode: /技术方案|实施方案|服务方案|响应方案|技术规格/u.test(title) ? 'ai-generate' : undefined,
    templateFillKind: /表$|一览表|索引表/u.test(title) ? 'table' : /函|证明|委托|声明|承诺/u.test(title) ? 'form' : undefined,
  };
  const sectionType = inferSectionType(synthetic) || (
    /技术方案|实施方案|服务方案|响应方案/u.test(title) ? 'expandable-prose' : undefined
  );
  return {
    title,
    number: heading.number || undefined,
    depth: heading.depth,
    sectionType,
    fillable: sectionType === 'fixed-table' || sectionType === 'short-field',
    sourceMarkdown: heading.sourceMarkdown,
    children: (heading.children || []).map(headingToTreeNode),
  };
}

export function officialFormatTreeFromHeadings(headings: OfficialFormatHeading[]): OfficialFormatTreeNode[] {
  return headings.map(headingToTreeNode);
}

export function officialFormatTreeFromMarkdown(markdown: string): OfficialFormatTreeNode[] {
  return officialFormatTreeFromHeadings(extractOfficialBidFormatHeadings(markdown));
}

function collectTitles(nodes: OfficialFormatTreeNode[], into: string[] = []): string[] {
  for (const node of nodes) {
    if (node.title) into.push(node.title);
    collectTitles(node.children || [], into);
  }
  return into;
}

function titlesSimilar(left: string, right: string): boolean {
  const a = normalizeOutlineTitle(left);
  const b = normalizeOutlineTitle(right);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function requirementTopic(text: string): string {
  const head = String(text || '').split(/[:：]/)[0];
  return normalizeOutlineTitle(head.replace(/[（(][^）)]{0,16}[）)]/gu, ' '));
}

function linksToChapter(item: TenderRequirementItem, chapterTitle: string): boolean {
  if (titlesSimilar(item.title, chapterTitle) || titlesSimilar(item.quote.slice(0, 120), chapterTitle)) return true;
  const topic = requirementTopic(item.title) || requirementTopic(item.quote);
  const chapter = normalizeOutlineTitle(chapterTitle);
  return Boolean(topic.length >= 2 && chapter.length >= 2 && (chapter.includes(topic) || topic.includes(chapter)));
}

export function linkRequirementsToChapters(
  requirements: TenderRequirementItem[],
  officialFormatTree: OfficialFormatTreeNode[],
): TenderRequirementItem[] {
  const chapterTitles = collectTitles(officialFormatTree).filter((title) => {
    const type = inferSectionType({ title, contentMode: /技术方案|实施方案|服务方案|响应方案|技术规格/u.test(title) ? 'ai-generate' : undefined });
    return type === 'expandable-prose' || type === 'required-prose' || /技术|方案|服务|实施|响应|售后|运维|质量/u.test(title);
  });
  return requirements.map((item) => {
    const linked = chapterTitles.filter((title) => linksToChapter(item, title));
    return { ...item, linkedSectionTitles: [...new Set([...item.linkedSectionTitles, ...linked])] };
  });
}

const SCORE_LINE = /(?:评分|分值|权重)\s*[:：]?\s*(\d+(?:\.\d+)?\s*%?|\d+\s*分)/u;
const ITEM_LINE = /^\s*(?:(?:\d+(?:\.\d+)*)[、.．]|[（(][一二三四五六七八九十\d]+[)）]|[一二三四五六七八九十]+[、.])\s*(.+)$/u;

export function extractRequirementItemsFromChunks(chunks: TenderCitableChunk[]): TenderRequirementItem[] {
  const items: TenderRequirementItem[] = [];
  for (const chunk of chunks) {
    if (chunk.kind !== '评分' && chunk.kind !== '需求') continue;
    const lines = chunk.quote.split(/\n+/);
    for (const line of lines) {
      const text = line.replace(/^\s*[-*]\s+/, '').trim();
      if (text.length < 6 || text.length > 200) continue;
      const numbered = ITEM_LINE.exec(text);
      const weightMatch = SCORE_LINE.exec(text);
      const looksLikeItem = Boolean(numbered || weightMatch || (chunk.kind === '需求' && /应当|必须|不得|需提供|响应/u.test(text) && text.length <= 160));
      if (!looksLikeItem) continue;
      const title = (numbered?.[1] || text).replace(SCORE_LINE, '').trim().slice(0, 80);
      if (!title) continue;
      const kind: RequirementItemKind = chunk.kind === '评分'
        ? (weightMatch ? 'scoring' : 'criterion')
        : (/必须|不得|应当|否决/u.test(text) ? 'mandatory' : /商务/u.test(`${chunk.heading} ${text}`) ? 'business' : 'tech-spec');
      items.push({
        id: `${chunk.id}-${items.length + 1}`,
        title,
        kind,
        weight: weightMatch?.[1]?.replace(/\s+/g, ''),
        criteria: chunk.kind === '评分' ? text : undefined,
        quote: text,
        sourceHeading: chunk.heading,
        chunkId: chunk.id,
        linkedSectionTitles: [],
      });
    }
  }
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${normalizeOutlineTitle(item.title)}:${item.kind}:${item.weight || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildTenderStructuredExtract(options: {
  tenderMarkdown?: string;
  tenderOriginalMarkdown?: string;
  wordHeadings?: OfficialFormatHeading[];
  now?: () => Date;
}): TenderStructuredExtract {
  const tenderMarkdown = String(options.tenderMarkdown || '');
  const originalMarkdown = String(options.tenderOriginalMarkdown || '');
  const identifierSource = originalMarkdown || tenderMarkdown;
  const chunkSource = originalMarkdown || tenderMarkdown;
  const chunks = chunksFromMarkdown(chunkSource, originalMarkdown ? 'tender-original' : 'tender');
  let officialFormatSource: TenderStructuredExtract['officialFormatSource'] = 'none';
  let tree: OfficialFormatTreeNode[] = [];
  if (options.wordHeadings?.length) {
    tree = officialFormatTreeFromHeadings(options.wordHeadings);
    officialFormatSource = 'word';
  } else {
    const originalTree = officialFormatTreeFromMarkdown(originalMarkdown);
    const tenderTree = officialFormatTreeFromMarkdown(tenderMarkdown);
    if (originalTree.length && (originalTree.length >= tenderTree.length || !tenderTree.length)) {
      tree = originalTree;
      officialFormatSource = 'tender-original';
    } else if (tenderTree.length) {
      tree = tenderTree;
      officialFormatSource = 'tender';
    }
  }
  const requirements = linkRequirementsToChapters(extractRequirementItemsFromChunks(chunks), tree);
  return {
    officialFormatTree: tree,
    officialFormatSource,
    officialHeadingCount: tree.length,
    requirements,
    chunks,
    identifiers: extractProjectIdentifierLines(identifierSource),
    extractedAt: (options.now?.() || new Date()).toISOString(),
  };
}

export function structuredExtractSummary(extract: TenderStructuredExtract | null | undefined): {
  formatNodes: number;
  requirementCount: number;
  scoringCount: number;
  chunkCount: number;
  linkedCount: number;
  source: string;
} {
  const treeCount = (function count(nodes: OfficialFormatTreeNode[]): number {
    return (nodes || []).reduce((sum, node) => sum + 1 + count(node.children || []), 0);
  }(extract?.officialFormatTree || []));
  const requirements = extract?.requirements || [];
  return {
    formatNodes: treeCount,
    requirementCount: requirements.length,
    scoringCount: requirements.filter((item) => item.kind === 'scoring' || item.kind === 'criterion').length,
    chunkCount: extract?.chunks.length || 0,
    linkedCount: requirements.filter((item) => item.linkedSectionTitles.length).length,
    source: extract?.officialFormatSource || 'none',
  };
}

export function hasOfficialFormatExtract(extract: TenderStructuredExtract | null | undefined): boolean {
  return hasLockableOfficialFormat({
    officialHeadingCount: extract?.officialHeadingCount || extract?.officialFormatTree?.length || 0,
    hintPartCount: 0,
    hintAttachmentCount: 0,
  }) || Boolean(extract?.officialFormatTree?.length);
}

export function requirementsForSection(
  extract: TenderStructuredExtract | null | undefined,
  sectionTitle: string,
  extraNeedles: string[] = [],
): TenderRequirementItem[] {
  if (!extract?.requirements?.length) return [];
  const needles = [sectionTitle, ...extraNeedles].filter(Boolean);
  const linked = extract.requirements.filter((item) => item.linkedSectionTitles.some((title) => needles.some((needle) => titlesSimilar(title, needle))));
  if (linked.length) return linked;
  return extract.requirements.filter((item) => needles.some((needle) => titlesSimilar(item.title, needle) || item.quote.includes(needle)));
}
