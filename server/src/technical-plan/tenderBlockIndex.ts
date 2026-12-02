import {
  isProceduralFormatTitle,
  locateOfficialBidFormatSection,
  normalizeOutlineTitle,
  splitTenderMarkdownByOfficialFormat,
  type OfficialFormatHeading,
} from '../tasks/utils/outlineFormatLock';
import {
  buildTenderStructuredExtract,
  officialFormatTreeFromHeadings,
  officialFormatTreeFromMarkdown,
  type OfficialFormatTreeNode,
  type TenderRequirementItem,
  type TenderStructuredExtract,
  type TenderCitableChunk,
} from '../tasks/utils/tenderStructuredExtract';
import {
  extractProjectIdentifierLines,
  type FillCorpusChunk,
} from '../tasks/utils/contentFillRetrieval';
import { buildTenderKnowledgeItemsFromMarkdown } from '../knowledge-base/tenderProjectKnowledge';

export const TENDER_BLOCK_INDEX_VERSION = 1;
export const TENDER_BLOCK_INDEX_FILE = 'tender-block-index.json';
export const TENDER_IMPORT_MANIFEST_FILE = 'import-manifest.json';

export type TenderLayoutBlockType = 'title' | 'text' | 'table' | 'image' | 'equation' | 'list' | 'other';

export interface TenderLayoutBBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TenderLayoutBlock {
  id: string;
  type: TenderLayoutBlockType;
  text: string;
  page?: number;
  bbox?: TenderLayoutBBox;
  heading?: string;
  headingPath?: string[];
  headingLevel?: number;
  imageName?: string;
  tableCells?: string[][];
  tableHtml?: string;
  source: 'content_list' | 'layout' | 'markdown';
}

export interface OfficialFormatTitleMapEntry {
  indexTitle: string;
  exportTitle: string;
  type: 'chapter' | 'table';
}

export interface OfficialFormatLock {
  locked: boolean;
  title: string;
  startBlockId?: string;
  endBlockId?: string;
  startIndex?: number;
  endIndex?: number;
  startPage?: number;
  endPage?: number;
  tree: OfficialFormatTreeNode[];
  source: 'layout' | 'markdown' | 'none';
  titleMap: OfficialFormatTitleMapEntry[];
}

export interface TenderIndexKnowledgeItem {
  id: string;
  title: string;
  resume: string;
  content: string;
}

export interface TenderBlockIndexArtifacts {
  zipPath?: string;
  layoutJsonPath?: string;
  contentListPath?: string;
  imagesDir?: string;
  markdownPath?: string;
}

export interface TenderBlockIndex {
  version: number;
  builtAt: string;
  source: 'mineru-content-list' | 'mineru-layout' | 'markdown';
  blocks: TenderLayoutBlock[];
  officialFormat: OfficialFormatLock;
  knowledgeItems: TenderIndexKnowledgeItem[];
  requirements: TenderRequirementItem[];
  chunks: TenderCitableChunk[];
  identifiers: string[];
  images: Array<{ name: string; path: string }>;
  artifacts: TenderBlockIndexArtifacts;
}

export interface TenderImportManifestFile {
  id: string;
  fileName: string;
  markdownPath?: string;
  sourceFilePath?: string;
  mineruZipPath?: string;
  layoutJsonPath?: string;
  contentListPath?: string;
  imagesDir?: string;
}

export interface TenderImportManifest {
  builtAt: string;
  files: TenderImportManifestFile[];
  combined: {
    tenderMarkdownPath?: string;
    tenderOriginalMarkdownPath?: string;
    blockIndexPath?: string;
    structuredExtractPath?: string;
    imagesDir?: string;
    mineruZipPath?: string;
    layoutJsonPath?: string;
    contentListPath?: string;
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+\n/g, '\n').trim();
}

export function tableHtmlToCells(html: string): string[][] {
  const source = String(html || '');
  if (!source) return [];
  const rows: string[][] = [];
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(source))) {
    const cells: string[] = [];
    const cellPattern = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1]))) {
      cells.push(cleanText(cellMatch[1].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')));
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

export function formatTableCellsForPrompt(cells: string[][], title = ''): string {
  const table = Array.isArray(cells) ? cells.filter((row) => Array.isArray(row) && row.some((cell) => cleanText(cell))) : [];
  if (!table.length) return '';
  const width = Math.max(...table.map((row) => row.length));
  const padded = table.map((row) => Array.from({ length: width }, (_, index) => cleanText(row[index] || '') || ' '));
  const header = padded[0];
  const divider = header.map(() => '---');
  const lines = [
    title ? `表格《${title}》` : '',
    `| ${header.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...padded.slice(1).map((row) => `| ${row.join(' | ')} |`),
  ].filter(Boolean);
  return lines.join('\n');
}

function parseBbox(value: unknown): TenderLayoutBBox | undefined {
  if (Array.isArray(value) && value.length >= 4) {
    const nums = value.slice(0, 4).map((item) => Number(item));
    if (nums.every((item) => Number.isFinite(item))) {
      return { x0: nums[0], y0: nums[1], x1: nums[2], y1: nums[3] };
    }
  }
  const row = asRecord(value);
  if (!row) return undefined;
  const x0 = Number(row.x0 ?? row.x ?? row.left);
  const y0 = Number(row.y0 ?? row.y ?? row.top);
  const x1 = Number(row.x1 ?? row.right);
  const y1 = Number(row.y1 ?? row.bottom);
  if ([x0, y0, x1, y1].every((item) => Number.isFinite(item))) return { x0, y0, x1, y1 };
  return undefined;
}

function pageFromMaybeZero(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Math.floor(num) + 1;
}

function normalizeBlockType(value: unknown): TenderLayoutBlockType {
  const type = String(value || '').toLowerCase();
  if (type === 'title' || type === 'heading' || type === 'header') return 'title';
  if (type === 'table') return 'table';
  if (type === 'image' || type === 'img' || type === 'figure') return 'image';
  if (type === 'equation' || type === 'formula') return 'equation';
  if (type === 'list' || type === 'index') return 'list';
  if (type === 'text' || type === 'plain_text' || type === 'paragraph' || type === 'text_span') return 'text';
  return type ? 'other' : 'text';
}

function imageNameFrom(value: unknown): string | undefined {
  const raw = cleanText(value);
  if (!raw) return undefined;
  const base = raw.replace(/^<|>$/g, '').split(/[?#]/)[0].split(/[\\/]/).pop() || '';
  return base || undefined;
}

function textFromSpans(node: unknown): string {
  const row = asRecord(node);
  if (!row) return '';
  if (cleanText(row.text)) return cleanText(row.text);
  if (cleanText(row.content)) return cleanText(row.content);
  const lines = asArray(row.lines).map((line) => {
    const item = asRecord(line);
    if (!item) return cleanText(line);
    if (cleanText(item.text) || cleanText(item.content)) return cleanText(item.text || item.content);
    return asArray(item.spans).map((span) => {
      const piece = asRecord(span);
      return cleanText(piece?.content || piece?.text || span);
    }).join('');
  }).filter(Boolean);
  if (lines.length) return lines.join('\n');
  const blocks = [...asArray(row.blocks), ...asArray(row.para_blocks)];
  if (blocks.length) return blocks.map((block) => textFromSpans(block)).filter(Boolean).join('\n');
  return '';
}

function contentListRows(json: unknown): unknown[] {
  if (Array.isArray(json)) return json;
  const row = asRecord(json);
  if (row && Array.isArray(row.content_list)) return row.content_list;
  return [];
}

export function blocksFromContentList(json: unknown): TenderLayoutBlock[] {
  const blocks: TenderLayoutBlock[] = [];
  for (const item of contentListRows(json)) {
    const row = asRecord(item);
    if (!row) continue;
    const type = normalizeBlockType(row.type);
    const tableHtml = cleanText(row.table_body || row.html || row.table_html);
    const tableCells = Array.isArray(row.table_cells) ? row.table_cells as string[][] : tableHtmlToCells(tableHtml);
    const text = cleanText(row.text || row.content || formatTableCellsForPrompt(tableCells) || textFromSpans(row));
    const imageName = imageNameFrom(row.img_path || row.image_path || row.img_caption || row.image);
    if (!text && !imageName && !tableCells.length) continue;
    const headingLevel = Number(row.text_level || row.level || (type === 'title' ? 1 : 0)) || (type === 'title' ? 1 : undefined);
    blocks.push({
      id: `B${String(blocks.length + 1).padStart(5, '0')}`,
      type: type === 'other' && headingLevel ? 'title' : type,
      text: text || (imageName ? `图片 ${imageName}` : ''),
      page: pageFromMaybeZero(row.page_idx ?? row.page ?? row.page_no),
      bbox: parseBbox(row.bbox),
      headingLevel: type === 'title' || headingLevel ? headingLevel : undefined,
      imageName,
      tableCells: tableCells.length ? tableCells : undefined,
      tableHtml: tableHtml || undefined,
      source: 'content_list',
    });
  }
  return blocks;
}

function flattenLayoutBlocks(node: unknown, page: number | undefined, into: TenderLayoutBlock[]): void {
  const row = asRecord(node);
  if (!row) return;
  const nested = [...asArray(row.para_blocks), ...asArray(row.blocks), ...asArray(row.preproc_blocks)];
  const typeValue = row.type;
  const hasContent = row.text || row.content || row.table_body || row.lines || row.spans || row.img_path;
  if (typeValue || hasContent) {
    const type = normalizeBlockType(typeValue);
    const tableHtml = cleanText(row.table_body || row.html);
    const tableCells = tableHtmlToCells(tableHtml);
    const text = cleanText(row.text || row.content || formatTableCellsForPrompt(tableCells) || textFromSpans(row));
    const imageName = imageNameFrom(row.img_path || row.image_path);
    if (text || imageName || tableCells.length) {
      into.push({
        id: `B${String(into.length + 1).padStart(5, '0')}`,
        type,
        text: text || (imageName ? `图片 ${imageName}` : ''),
        page: pageFromMaybeZero(row.page_idx ?? row.page) ?? page,
        bbox: parseBbox(row.bbox),
        headingLevel: type === 'title' ? Number(row.text_level || row.level || 1) || 1 : undefined,
        imageName,
        tableCells: tableCells.length ? tableCells : undefined,
        tableHtml: tableHtml || undefined,
        source: 'layout',
      });
    }
  }
  for (const child of nested) flattenLayoutBlocks(child, pageFromMaybeZero(row.page_idx ?? row.page) ?? page, into);
}

export function blocksFromLayoutJson(json: unknown): TenderLayoutBlock[] {
  const blocks: TenderLayoutBlock[] = [];
  const root = asRecord(json);
  const pages = root && Array.isArray(root.pdf_info) ? root.pdf_info : (Array.isArray(json) ? json : (root ? [root] : []));
  for (const page of pages) {
    const row = asRecord(page);
    const pageNo = pageFromMaybeZero(row?.page_idx ?? row?.page ?? row?.page_no);
    flattenLayoutBlocks(page, pageNo, blocks);
  }
  return blocks.map((block, index) => ({ ...block, id: `B${String(index + 1).padStart(5, '0')}` }));
}

function headingLevelFromMarkdown(line: string): number | undefined {
  const match = /^(#{1,6})\s+/.exec(line);
  return match ? match[1].length : undefined;
}

export function blocksFromMarkdown(markdown: string): TenderLayoutBlock[] {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: TenderLayoutBlock[] = [];
  let buffer: string[] = [];
  const flush = (type: TenderLayoutBlockType = 'text') => {
    const text = buffer.join('\n').trim();
    buffer = [];
    if (!text) return;
    blocks.push({
      id: `B${String(blocks.length + 1).padStart(5, '0')}`,
      type,
      text,
      source: 'markdown',
    });
  };
  for (const line of lines) {
    const level = headingLevelFromMarkdown(line);
    if (level) {
      flush();
      blocks.push({
        id: `B${String(blocks.length + 1).padStart(5, '0')}`,
        type: 'title',
        text: line.replace(/^#{1,6}\s+/, '').trim(),
        headingLevel: level,
        source: 'markdown',
      });
      continue;
    }
    if (/^\s*\|.+\|\s*$/.test(line) || /^\s*\|?\s*:?-{3,}/.test(line)) {
      if (buffer.length && !buffer.some((item) => item.includes('|'))) flush();
      buffer.push(line);
      continue;
    }
    if (buffer.some((item) => item.includes('|')) && !/^\s*\|/.test(line)) {
      flush('table');
    }
    buffer.push(line);
  }
  flush(buffer.some((item) => item.includes('|')) ? 'table' : 'text');
  return blocks;
}

export function assignHeadingPaths(blocks: TenderLayoutBlock[]): TenderLayoutBlock[] {
  const path: string[] = [];
  return blocks.map((block) => {
    if (block.type === 'title' && cleanText(block.text)) {
      const level = Math.max(1, Math.min(6, Number(block.headingLevel || path.length + 1) || 1));
      path.splice(level - 1);
      path[level - 1] = cleanText(block.text);
      return { ...block, heading: cleanText(block.text), headingPath: path.filter(Boolean), headingLevel: level };
    }
    const heading = path.filter(Boolean);
    return { ...block, heading: heading[heading.length - 1], headingPath: heading.length ? [...heading] : undefined };
  });
}

export function promptTextFromBlock(block: TenderLayoutBlock): string {
  if (block.type === 'title') {
    const level = Math.max(1, Math.min(6, Number(block.headingLevel || 1) || 1));
    return `${'#'.repeat(level)} ${cleanText(block.text)}`.trim();
  }
  if (block.type === 'table') {
    const table = formatTableCellsForPrompt(block.tableCells || [], block.heading || '');
    return table || cleanText(block.text);
  }
  if (block.type === 'image') {
    if (block.imageName) return `![${cleanText(block.text) || block.imageName}](kb-image:${block.imageName})`;
    return cleanText(block.text);
  }
  return cleanText(block.text);
}

export function promptMarkdownFromBlocks(
  blocks: TenderLayoutBlock[],
  options: { startIndex?: number; endIndex?: number } = {},
): string {
  const start = Math.max(0, options.startIndex ?? 0);
  const end = Math.min(blocks.length, options.endIndex ?? blocks.length);
  return blocks.slice(start, end).map((block) => promptTextFromBlock(block)).filter(Boolean).join('\n\n').trim();
}

function markdownAndLineMap(blocks: TenderLayoutBlock[]): { markdown: string; lineToBlock: number[] } {
  const lines: string[] = [];
  const lineToBlock: number[] = [];
  blocks.forEach((block, index) => {
    const text = promptTextFromBlock(block);
    if (!text) return;
    const parts = text.split('\n');
    for (const part of parts) {
      lines.push(part);
      lineToBlock.push(index);
    }
    if (index < blocks.length - 1) {
      lines.push('');
      lineToBlock.push(index);
    }
  });
  return { markdown: lines.join('\n'), lineToBlock };
}

function collectTitleMap(nodes: OfficialFormatTreeNode[], into: OfficialFormatTitleMapEntry[] = []): OfficialFormatTitleMapEntry[] {
  for (const node of nodes || []) {
    if (node.title) {
      into.push({
        indexTitle: node.title,
        exportTitle: node.title,
        type: node.sectionType === 'fixed-table' || /表$|一览表|明细表|索引表/u.test(node.title) ? 'table' : 'chapter',
      });
    }
    collectTitleMap(node.children || [], into);
  }
  return into;
}

export function officialFormatTreeToHeadings(nodes: OfficialFormatTreeNode[] | undefined): OfficialFormatHeading[] {
  return (nodes || []).map((node) => ({
    title: String(node.title || ''),
    number: String(node.number || ''),
    numberParts: String(node.number || '').split('.').map((part) => Number(part)).filter((part) => Number.isFinite(part)),
    depth: Number(node.depth || 1) || 1,
    procedural: isProceduralFormatTitle(String(node.title || '')),
    children: officialFormatTreeToHeadings(node.children),
    sourceMarkdown: node.sourceMarkdown,
  }));
}

export function lockOfficialFormatFromBlocks(
  blocks: TenderLayoutBlock[],
  markdown = '',
): OfficialFormatLock {
  const empty: OfficialFormatLock = { locked: false, title: '', tree: [], source: 'none', titleMap: [] };
  if (!blocks.length && !markdown.trim()) return empty;
  const { markdown: layoutMarkdown, lineToBlock } = markdownAndLineMap(blocks);
  const layoutRange = layoutMarkdown.trim() ? locateOfficialBidFormatSection(layoutMarkdown) : null;
  const markdownRange = markdown.trim() ? locateOfficialBidFormatSection(markdown) : null;
  const layoutTree = layoutMarkdown.trim() ? officialFormatTreeFromMarkdown(layoutMarkdown) : [];
  const markdownTree = markdown.trim() ? officialFormatTreeFromMarkdown(markdown) : [];
  const useLayout = layoutTree.length >= markdownTree.length && layoutTree.length > 0;
  const tree = useLayout ? layoutTree : markdownTree;
  const source: OfficialFormatLock['source'] = tree.length ? (useLayout ? 'layout' : 'markdown') : 'none';
  let startIndex: number | undefined;
  let endIndex: number | undefined;
  if (layoutRange && lineToBlock.length) {
    startIndex = lineToBlock[layoutRange.startLineIndex] ?? 0;
    const lastLine = Math.max(layoutRange.startLineIndex, layoutRange.endLineIndex - 1);
    const lastBlock = lineToBlock[Math.min(lastLine, lineToBlock.length - 1)];
    endIndex = Math.min(blocks.length, (lastBlock ?? startIndex) + 1);
  }
  if ((startIndex === undefined || endIndex === undefined) && markdownRange && markdown.trim()) {
    const startNeedle = normalizeOutlineTitle(
      splitTenderMarkdownByOfficialFormat(markdown).formatMarkdown.split('\n')[0] || '投标文件格式',
    );
    const found = blocks.findIndex((block) => normalizeOutlineTitle(block.text).includes(startNeedle) || startNeedle.includes(normalizeOutlineTitle(block.text)));
    if (found >= 0) {
      startIndex = found;
      endIndex = blocks.length;
    }
  }
  if (!tree.length) {
    return empty;
  }
  const safeStart = startIndex ?? 0;
  const safeEnd = endIndex ?? blocks.length;
  const startBlock = blocks[safeStart];
  const lastBlock = blocks[Math.max(safeStart, safeEnd - 1)];
  const title = startBlock?.type === 'title' ? startBlock.text : (tree[0]?.title || '投标文件格式');
  return {
    locked: true,
    title,
    startBlockId: startBlock?.id,
    endBlockId: lastBlock?.id,
    startIndex: safeStart,
    endIndex: safeEnd,
    startPage: startBlock?.page,
    endPage: lastBlock?.page,
    tree,
    source,
    titleMap: collectTitleMap(tree),
  };
}

export function nonFormatMarkdownFromIndex(index: TenderBlockIndex): string {
  const lock = index?.officialFormat;
  if (!lock?.locked || lock.startIndex === undefined || lock.endIndex === undefined) {
    return promptMarkdownFromBlocks(index.blocks || []);
  }
  const before = promptMarkdownFromBlocks(index.blocks, { startIndex: 0, endIndex: lock.startIndex });
  const after = promptMarkdownFromBlocks(index.blocks, { startIndex: lock.endIndex });
  return [before, after].filter(Boolean).join('\n\n').trim();
}

export function formatMarkdownFromIndex(index: TenderBlockIndex | null | undefined): string {
  const lock = index?.officialFormat;
  if (!lock?.locked || lock.startIndex === undefined || lock.endIndex === undefined) return '';
  return promptMarkdownFromBlocks(index.blocks || [], { startIndex: lock.startIndex, endIndex: lock.endIndex });
}

export function officialExportTitlesFromIndex(index: TenderBlockIndex | null | undefined): string[] {
  return (index?.officialFormat.titleMap || []).map((item) => item.exportTitle || item.indexTitle).filter(Boolean);
}

export function promptMarkdownFromTenderBlockIndex(
  index: TenderBlockIndex | null | undefined,
  options: { scope?: 'all' | 'format' | 'non-format' } = {},
): string {
  if (!index) return '';
  const scope = options.scope || 'all';
  if (scope === 'format') return formatMarkdownFromIndex(index);
  if (scope === 'non-format') return nonFormatMarkdownFromIndex(index);
  return promptMarkdownFromBlocks(index.blocks);
}

function firstJson(files: Array<{ json?: unknown }> | undefined): unknown {
  return (files || []).find((file) => file && file.json !== undefined)?.json;
}

export function buildTenderBlockIndex(options: {
  markdown?: string;
  contentList?: unknown;
  layoutJson?: unknown;
  contentListFiles?: Array<{ json?: unknown }>;
  layoutFiles?: Array<{ json?: unknown }>;
  images?: Array<{ name: string }>;
  artifacts?: TenderBlockIndexArtifacts;
  now?: () => Date;
}): TenderBlockIndex {
  const markdown = String(options.markdown || '');
  const contentList = options.contentList ?? firstJson(options.contentListFiles);
  const layoutJson = options.layoutJson ?? firstJson(options.layoutFiles);
  let source: TenderBlockIndex['source'] = 'markdown';
  let blocks: TenderLayoutBlock[] = [];
  const contentBlocks = contentList !== undefined ? blocksFromContentList(contentList) : [];
  if (contentBlocks.length) {
    blocks = contentBlocks;
    source = 'mineru-content-list';
  } else {
    const layoutBlocks = layoutJson !== undefined ? blocksFromLayoutJson(layoutJson) : [];
    if (layoutBlocks.length) {
      blocks = layoutBlocks;
      source = 'mineru-layout';
    } else {
      blocks = blocksFromMarkdown(markdown);
    }
  }
  blocks = assignHeadingPaths(blocks);
  const officialFormat = lockOfficialFormatFromBlocks(blocks, markdown);
  const remainingMarkdown = officialFormat.locked
    ? [promptMarkdownFromBlocks(blocks, { startIndex: 0, endIndex: officialFormat.startIndex }), promptMarkdownFromBlocks(blocks, { startIndex: officialFormat.endIndex })].filter(Boolean).join('\n\n')
    : '';
  const fullPrompt = markdown.trim() || promptMarkdownFromBlocks(blocks);
  const extract = buildTenderStructuredExtract({
    tenderMarkdown: fullPrompt,
    tenderOriginalMarkdown: fullPrompt,
  });
  if (officialFormat.tree.length) {
    extract.officialFormatTree = officialFormat.tree;
    extract.officialFormatSource = officialFormat.source === 'layout' ? 'tender' : (markdown ? 'tender-original' : 'tender');
    extract.officialHeadingCount = officialFormat.tree.length;
  }
  const knowledgeSource = officialFormat.locked ? remainingMarkdown : '';
  const knowledgeItems = knowledgeSource
    ? buildTenderKnowledgeItemsFromMarkdown(knowledgeSource, '招标文件').items.map((item) => ({
      id: item.id,
      title: item.title,
      resume: item.resume,
      content: item.content,
    }))
    : [];
  const images = (options.images || []).map((image) => ({
    name: image.name,
    path: `images/${image.name}`,
  }));
  return {
    version: TENDER_BLOCK_INDEX_VERSION,
    builtAt: (options.now?.() || new Date()).toISOString(),
    source,
    blocks,
    officialFormat,
    knowledgeItems,
    requirements: extract.requirements,
    chunks: extract.chunks,
    identifiers: extract.identifiers.length ? extract.identifiers : extractProjectIdentifierLines(markdown || promptMarkdownFromBlocks(blocks)),
    images,
    artifacts: options.artifacts || {},
  };
}

export function structuredExtractFromBlockIndex(index: TenderBlockIndex): TenderStructuredExtract {
  return {
    officialFormatTree: index.officialFormat.tree,
    officialFormatSource: index.officialFormat.source === 'none' ? 'none' : (index.officialFormat.source === 'layout' ? 'tender' : 'tender-original'),
    officialHeadingCount: index.officialFormat.tree.length,
    requirements: index.requirements,
    chunks: index.chunks,
    identifiers: index.identifiers,
    extractedAt: index.builtAt,
  };
}

export function fillChunksFromBlockIndex(index: TenderBlockIndex): FillCorpusChunk[] {
  return index.chunks.map((chunk) => ({
    id: chunk.id,
    heading: chunk.heading,
    titlePath: chunk.titlePath,
    text: chunk.quote,
    kind: chunk.kind === '格式' ? 'format' : chunk.kind === '评分' ? 'scoring' : chunk.kind === '需求' ? 'requirements' : 'instructions',
  }));
}
