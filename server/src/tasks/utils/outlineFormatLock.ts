import type { BidAnalysisStructureHint } from '../../bid-document/extraction/bidAnalysisAdapter';
import { inferSectionType, markHiddenDuplicatesAsMirrors, visibleOutlineItems } from '../../../../shared/outlineContract.mjs';
import { sourceFormSlots } from '../../technical-plan/sourceForm';

type OutlineContentMode = 'ai-generate' | 'template-fill' | 'other';

export interface OfficialFormatHeading {
  title: string;
  number: string;
  numberParts: number[];
  depth: number;
  procedural: boolean;
  children: OfficialFormatHeading[];
  sourceMarkdown?: string;
}

interface FormatRef {
  parts: number[];
  remainder: string;
}

interface HintPart {
  order: number;
  title: string;
  kind: string;
  requiredness: string;
  sourceHint?: string;
  instructions?: string;
  fields: unknown[];
  tables: unknown[];
  nodes?: unknown[];
}

const FORMAT_SECTION_CORE = /^(?:投标文件格式|响应文件格式|响应文件组成及格式|投标文件组成及格式)(?:\s*[（(][^)）]{0,20}[）)])?(?:\s*(?:及附件|部分))?$/u;
const FORMAT_SECTION_TITLE = /(?:第[零〇一二三四五六七八九十百千\d]+[章节篇]\s*)?(?:投标文件格式|响应文件格式|响应文件组成及格式|投标文件组成及格式)/u;
const LAYOUT_NODE_KINDS = new Set(['cover', 'toc', 'signature', 'seal', 'page_break', 'section_break']);

function cleanString(value: unknown): string {
  return String(value || '').trim();
}

export function normalizeOutlineTitle(value: unknown): string {
  return cleanString(value)
    .replace(/^[（(\[]\s*[零〇一二三四五六七八九十百千万\d]+\s*[）)\]]\s*/u, '')
    .replace(/^第?\s*[零〇一二三四五六七八九十百千万\d]+\s*(?:章|节|部分)?\s*[、.．:：)）]?\s*/u, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLocaleLowerCase();
}

function titlesMatch(left: unknown, right: unknown): boolean {
  const a = normalizeOutlineTitle(left);
  const b = normalizeOutlineTitle(right);
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function normalizeSiblingTitle(value: unknown): string {
  return normalizeOutlineTitle(value);
}

function deduplicateSiblingOutlineItems(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const unique: Array<Record<string, unknown>> = [];
  const byTitle = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    const key = normalizeSiblingTitle(item.title);
    const existing = key ? byTitle.get(key) : undefined;
    const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
    if (!existing) {
      if (key) byTitle.set(key, item);
      item.children = deduplicateSiblingOutlineItems(children);
      unique.push(item);
      continue;
    }
    const existingChildren = Array.isArray(existing.children) ? existing.children as Array<Record<string, unknown>> : [];
    existing.children = deduplicateSiblingOutlineItems([...existingChildren, ...children]);
  }
  return unique;
}

export function chineseNumeralToNumber(value: string): number {
  const digits: Record<string, number> = {
    零: 0, 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  };
  const text = String(value || '').trim();
  if (!text) return 0;
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '十') return 10;
  if (text.startsWith('十')) return 10 + (digits[text.slice(1)] || 0);
  if (text.endsWith('十')) return (digits[text.slice(0, -1)] || 0) * 10;
  if (text.includes('十')) {
    const [high, low] = text.split('十');
    return (digits[high] || 0) * 10 + (digits[low] || 0);
  }
  return digits[text] || 0;
}

export function isProceduralFormatTitle(title: string): boolean {
  return /封装标记|密封和标记|投标文件的密封|质疑相关|投诉相关|质疑书|投诉书|撤回质疑|撤回投诉/u.test(cleanString(title));
}

function isLayoutOnlyKind(kind: unknown): boolean {
  return LAYOUT_NODE_KINDS.has(cleanString(kind).toLocaleLowerCase());
}

function formatNodeKind(kind: string, title = ''): OutlineContentMode {
  const normalized = `${kind} ${title}`;
  if (/generated_content|技术方案|实施方案|服务方案|响应方案/u.test(normalized)) return 'ai-generate';
  if (/fixed_form|fixed_table|response_table|attachment|投标函|偏离表|响应表|报价表|索引表|一览表|证明书|委托书|声明函|承诺书|协议/u.test(normalized)) {
    return 'template-fill';
  }
  return 'other';
}

function inferKindFromTitle(title: string): string {
  if (/技术方案|实施方案|服务方案|响应方案|支撑材料/u.test(title)) return 'generated_content';
  if (/表$|一览表|索引表/u.test(title)) return 'fixed_table';
  if (/附件/u.test(title)) return 'attachment';
  if (/函|证明|委托|协议|声明|承诺/u.test(title)) return 'fixed_form';
  return 'composite';
}

function contentModeNote(mode: OutlineContentMode): string {
  if (mode === 'ai-generate') return '目录节点来自招标文件指定的投标文件格式；AI 只生成该节点要求的正文内容。';
  if (mode === 'template-fill') return '目录节点来自招标文件指定的投标文件格式；保留原始结构和位置，由 AI 依据已确认资料填写对应内容。';
  return '目录节点来自招标文件指定的投标文件格式；保留原始结构和位置，不新增或改写目录。';
}

function outlineItem(
  title: string,
  kind: string,
  instructions: string,
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const contentMode = formatNodeKind(kind, title);
  const nodeKind = cleanString(kind).toLocaleLowerCase();
  const item: Record<string, unknown> = {
    id,
    title,
    description: instructions || title,
    contentMode,
    contentModeNote: contentModeNote(contentMode),
    hiddenFromOutline: false,
    children: [],
    ...extra,
    templateFillKind: extra.templateFillKind
      ?? (nodeKind === 'fixed_form' ? 'form'
        : ['fixed_table', 'response_table'].includes(nodeKind) ? 'table'
          : nodeKind === 'attachment' ? 'attachment'
            : undefined),
  };
  if (extra.sectionType == null) item.sectionType = inferSectionType(item);
  return item;
}

export function parseFormatRef(value: unknown): FormatRef | null {
  const text = cleanString(value);
  if (!text) return null;
  const lead = /^(\d+(?:\.\d+)*)(?:\s+|(?=\/)|$)/u.exec(text);
  if (!lead) return null;
  const parts = lead[1].split('.').map(Number);
  const remainder = text.slice(lead[0].length).replace(/^[/\u3001,，\s]+/u, '').trim();
  return { parts, remainder };
}

export function officialSourceNumberFromHint(value: unknown): string | undefined {
  const text = cleanString(value);
  if (!text) return undefined;
  const dotted = /^(\d+(?:\.\d+)*)(?:\s+|$)/u.exec(text);
  if (dotted) return dotted[1];
  const cnMajor = /^([一二三四五六七八九十]+、)/u.exec(text);
  if (cnMajor) return cnMajor[1];
  const cnMinor = /^([（(][一二三四五六七八九十]+[)）])/u.exec(text);
  if (cnMinor) return cnMinor[1];
  const formatLabel = /^(格式\s*[一二三四五六七八九十百千\d]+)/u.exec(text);
  if (formatLabel) return formatLabel[1].replace(/\s+/gu, '');
  return undefined;
}

function isCrossReferenceRemainder(remainder: string): boolean {
  return /^\d+(?:\.\d+)*$/.test(cleanString(remainder));
}

function isNestedFormatRef(ref: FormatRef | null): boolean {
  return Boolean(ref && ref.remainder && !isCrossReferenceRemainder(ref.remainder));
}

function numberPartsEqual(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function numberPartsPrefix(prefix: number[], parts: number[]): boolean {
  return prefix.length > 0 && prefix.length <= parts.length && prefix.every((value, index) => value === parts[index]);
}

function stripHeadingMarks(line: string): string {
  return line.replace(/^\s{0,3}#{1,6}\s+/, '').trim();
}

function isTocLine(line: string): boolean {
  const text = stripHeadingMarks(line);
  if (!text || /[，。；;]/u.test(text)) return false;
  // Leadered reference TOC: 投标函........X / 投标函……12
  if (/(?:[\.．]{3,}|…{2,})\s*(?:\d+|[Xx×])\s*$/u.test(text)) return true;
  // Leaderless reference TOC: 投标函 + tab + X or 投标函    12
  if (/(?:\t|[\u3000 ]{2,})(?:\d+|[Xx×])\s*$/u.test(text)) return true;
  // Compact markdown reference: "1. 技术方案 X" / "一、投标函 X"
  if (/^(?:[（(]?[一二三四五六七八九十百千\d]+[)）]?[、.．.]?\s+)?\S(?:.*\S)?\s+[Xx×]\s*$/u.test(text)
    && !/^格式/u.test(text)) return true;
  return false;
}

function looksLikeBidFormTitle(title: string): boolean {
  return /格式|声明函|证明书|证明文件|一览表|偏离表|报价表|委托书|协议|承诺书|索引表|附件|投标函|身份证明/u.test(cleanString(title));
}

function isMarkdownHeadingLine(line: string): boolean {
  return /^\s{0,3}#{1,6}\s+\S/.test(line);
}

function isInstructionalCompileNote(title: string): boolean {
  const text = cleanString(title);
  return /^(?:投标人)?编制(?:文件)?须知$/.test(text)
    || /^(?:填写|格式|使用)说明$/.test(text)
    || /^编制要求$/.test(text);
}

function isPlaceholderHeading(title: string): boolean {
  const text = cleanString(title);
  if (/[：:]$/.test(text)) return true;
  return /^[(（][^)）]{1,40}[)）]$/.test(text) && /名称|日期|地址|电话/.test(text);
}

function stripFormatQualifier(title: string): string {
  return cleanString(title)
    .replace(/[（(]实质性格式[)）]/gu, '')
    .replace(/[（(]格式[)）]\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isReasonableTitle(title: string, options?: { allowLonger?: boolean }): boolean {
  const text = cleanString(title);
  const maxLength = options?.allowLonger ? 80 : 40;
  if (!text || text.length > maxLength) return false;
  if (/[，。；;]/u.test(text)) return false;
  if (/应当|必须|不得|承诺将|及时上报/u.test(text)) return false;
  if (/^(公开|正本|副本|特别提示)/u.test(text)) return false;
  if (isInstructionalCompileNote(text) || isPlaceholderHeading(text)) return false;
  return true;
}

type FormatNumberingStyle = 'dotted' | 'chinese' | 'plain';

function matchFormatSectionStart(line: string): { title: string; chapterParts: number[]; numbering: FormatNumberingStyle } | null {
  if (isTocLine(line)) return null;
  const text = stripHeadingMarks(line);
  if (!text || text.length > 40) return null;
  let remainder = text;
  let chapterParts: number[] = [];
  let numbering: FormatNumberingStyle = 'plain';
  const dotted = /^(\d+(?:\.\d+)*)\s+(\S.*)$/u.exec(text);
  const cnChapter = /^第([零〇一二三四五六七八九十百千\d]+)[章节篇]\s*(\S.*)$/u.exec(text);
  if (dotted) {
    chapterParts = dotted[1].split('.').map(Number);
    numbering = 'dotted';
    remainder = dotted[2].trim();
    const cnAfterDotted = /^第([零〇一二三四五六七八九十百千\d]+)[章节篇]\s*(\S.*)$/u.exec(remainder);
    if (cnAfterDotted) remainder = cnAfterDotted[2].trim();
  } else if (cnChapter) {
    const chapter = chineseNumeralToNumber(cnChapter[1]);
    if (chapter > 0) {
      chapterParts = [chapter];
      numbering = 'chinese';
      remainder = cnChapter[2].trim();
    }
  }
  if (!FORMAT_SECTION_CORE.test(remainder)) return null;
  return { title: text, chapterParts, numbering };
}

function isNextChapter(line: string, formatChapter: number[]): boolean {
  if (isTocLine(line)) return false;
  const trimmed = line.trim();
  const text = stripHeadingMarks(line);
  const cn = /^(?:#{1,6}\s+)?第([零〇一二三四五六七八九十百千\d]+)[章节篇]/u.exec(trimmed);
  if (cn) {
    const value = chineseNumeralToNumber(cn[1]);
    if (!value) return false;
    // An unnumbered official format chapter still ends at the next 第X章.
    if (!formatChapter.length) return true;
    return value !== formatChapter[0];
  }
  if (!formatChapter.length) return false;
  const dotted = /^(?:#{1,6}\s+)?(\d+)(?:\.\d+)*[、.．]?\s+(\S.*)$/u.exec(trimmed);
  if (!dotted) return false;
  const parts = (dotted[1] || '').split('.').map(Number);
  const title = cleanString(dotted[2] || text);
  // A later “1. 条目” inside the format chapter is not a new chapter.
  // Form titles such as “8 投标人……声明函” are official entries, not chapter 8.
  return parts.length === 1
    && parts[0] === formatChapter[0] + 1
    && isReasonableTitle(title, { allowLonger: isMarkdownHeadingLine(trimmed) })
    && !looksLikeBidFormTitle(title);
}

interface RawHeading {
  title: string;
  number: string;
  numberParts: number[];
  depth: number;
  procedural: boolean;
  lineIndex?: number;
  sourceMarkdown?: string;
}

function allowEnumeratedChinese(_line: string, _numbering: FormatNumberingStyle): boolean {
  // Formal 一、 / （一） entries may appear with or without markdown hashes,
  // including inside a dotted “7 投标文件格式” chapter. Body sentences are
  // rejected later by isReasonableTitle.
  return true;
}

function parseBodyHeading(line: string, chapterParts: number[], numbering: FormatNumberingStyle = 'plain'): RawHeading | null {
  if (isTocLine(line)) return null;
  const trimmed = line.trim();
  const allowLonger = isMarkdownHeadingLine(line);
  const dotted = /^(?:#{1,6}\s+)?(\d+(?:\.\d+)+)\s+(\S.*)$/u.exec(trimmed);
  if (dotted) {
    const numberParts = dotted[1].split('.').map(Number);
    const title = cleanString(dotted[2]);
    if (!isReasonableTitle(title, { allowLonger })) return null;
    if (chapterParts.length && numberParts[0] !== chapterParts[0]) return null;
    const depth = Math.max(1, numberParts.length - chapterParts.length);
    return {
      title,
      number: dotted[1],
      numberParts,
      depth,
      procedural: isProceduralFormatTitle(title) || isProceduralFormatTitle(`${dotted[1]} ${title}`),
    };
  }
  const formatLabel = /^(?:#{1,6}\s+)?格式\s*([一二三四五六七八九十百千\d]+)\s*[:：、.．]?\s*(\S.*)$/u.exec(trimmed);
  if (formatLabel) {
    const title = stripFormatQualifier(formatLabel[2]);
    if (!isReasonableTitle(title, { allowLonger: true })) return null;
    const index = chineseNumeralToNumber(formatLabel[1]);
    return {
      title,
      number: `格式${formatLabel[1]}`,
      numberParts: index > 0 ? [...chapterParts, index] : [...chapterParts],
      depth: 1,
      procedural: isProceduralFormatTitle(title),
    };
  }
  const cnMajor = allowEnumeratedChinese(trimmed, numbering)
    ? /^(?:#{1,6}\s+)?([一二三四五六七八九十]+)、\s*(\S.*)$/u.exec(trimmed)
    : null;
  if (cnMajor) {
    const title = stripFormatQualifier(cnMajor[2]);
    if (!isReasonableTitle(title, { allowLonger })) return null;
    const index = chineseNumeralToNumber(cnMajor[1]);
    return {
      title,
      number: `${cnMajor[1]}、`,
      numberParts: [...chapterParts, index],
      depth: 1,
      procedural: isProceduralFormatTitle(title),
    };
  }
  const cnMinor = allowEnumeratedChinese(trimmed, numbering)
    ? /^(?:#{1,6}\s+)?[（(]([一二三四五六七八九十]+)[)）]\s*(\S.*)$/u.exec(trimmed)
    : null;
  if (cnMinor) {
    const title = stripFormatQualifier(cnMinor[2]);
    if (!isReasonableTitle(title, { allowLonger })) return null;
    const index = chineseNumeralToNumber(cnMinor[1]);
    return {
      title,
      number: `（${cnMinor[1]}）`,
      numberParts: [...chapterParts, 0, index],
      depth: 2,
      procedural: isProceduralFormatTitle(title),
    };
  }
  const numericItem = allowEnumeratedChinese(trimmed, numbering)
    ? /^(?:#{1,6}\s+)?(\d+)\s*[、.．]\s*(\S.*)$/u.exec(trimmed)
      || (isMarkdownHeadingLine(trimmed) ? /^(?:#{1,6}\s+)?(\d+)\s+(\S.*)$/u.exec(trimmed) : null)
    : null;
  if (numericItem) {
    const title = stripFormatQualifier(numericItem[2]);
    if (!isReasonableTitle(title, { allowLonger: true })) return null;
    if (FORMAT_SECTION_TITLE.test(title)) return null;
    const index = Number(numericItem[1]);
    return {
      title,
      number: /^(?:#{1,6}\s+)?(\d+\s*[、.．]|\d+)/u.exec(trimmed)![1].replace(/\s+/gu, ''),
      numberParts: [...chapterParts, 0, index],
      depth: 3,
      procedural: isProceduralFormatTitle(title),
    };
  }
  const namedAttachment = /^(?:#{1,6}\s+)?(.{1,20}附件)\s*(\d+)\s+(\S.*)$/u.exec(trimmed);
  if (namedAttachment) {
    const title = cleanString(namedAttachment[3]);
    if (!isReasonableTitle(title, { allowLonger })) return null;
    return {
      title,
      number: `${namedAttachment[1]}${namedAttachment[2]}`,
      numberParts: [],
      depth: 3,
      procedural: false,
    };
  }
  return null;
}

function isInnerFormTitleRepeat(previous: RawHeading, current: RawHeading): boolean {
  const previousIsFormatLabel = previous.number.startsWith('格式') || /格式$/u.test(normalizeOutlineTitle(previous.title));
  if (!previousIsFormatLabel) return false;
  if (/^\d+(?:\.\d+)+$/.test(current.number) || current.number.startsWith('格式')) return false;
  const previousCore = normalizeOutlineTitle(previous.title.replace(/格式$/u, ''));
  const currentCore = normalizeOutlineTitle(current.title.replace(/格式$/u, ''));
  if (!previousCore || !currentCore) return false;
  return previousCore === currentCore || previousCore.includes(currentCore) || currentCore.includes(previousCore);
}

function dropInnerFormTitleRepeats(headings: RawHeading[]): RawHeading[] {
  const output: RawHeading[] = [];
  for (const heading of headings) {
    const previous = output[output.length - 1];
    if (previous && isInnerFormTitleRepeat(previous, heading)) continue;
    output.push(heading);
  }
  return output;
}

function headingLooksLikeOtherBucket(title: string): boolean {
  return /^(其他|其它)(格式(要求)?)?$/u.test(cleanString(title));
}

function filterProceduralTree(nodes: OfficialFormatHeading[]): OfficialFormatHeading[] {
  // Keep every official heading extracted from the 投标文件格式 chapter.
  // Do not drop “其他 / 封装 / 质疑 / 投诉” entries when the source TOC lists them.
  return nodes.map((node) => ({ ...node, procedural: false, children: filterProceduralTree(node.children) }));
}

function buildHeadingTree(rawHeadings: RawHeading[]): OfficialFormatHeading[] {
  const roots: OfficialFormatHeading[] = [];
  const stack: OfficialFormatHeading[] = [];
  for (const raw of rawHeadings) {
    const node: OfficialFormatHeading = {
      title: raw.title,
      number: raw.number,
      numberParts: raw.numberParts,
      depth: raw.depth,
      procedural: raw.procedural,
      children: [],
      sourceMarkdown: raw.sourceMarkdown,
    };
    if (raw.depth >= 3 && raw.numberParts.length === 0 && raw.number) {
      const parent = [...stack].reverse().find((item) => /附件/u.test(item.title)) || stack[stack.length - 1];
      if (parent) {
        if (parent.numberParts.length) node.numberParts = [...parent.numberParts, parent.children.length + 1];
        parent.children.push(node);
        continue;
      }
    }
    while (stack.length && stack[stack.length - 1].depth >= raw.depth) stack.pop();
    const parent = stack[stack.length - 1];
    // Chinese sub-numbering is relative to its enclosing item. [8,0,2]
    // must resolve to [8,5,2], not collide with every other chapter's （二）.
    if (parent && (raw.numberParts.includes(0) || !raw.numberParts.length)) {
      node.numberParts = [...parent.numberParts, raw.numberParts.at(-1) || parent.children.length + 1];
    }
    if (!stack.length) roots.push(node);
    else stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return filterProceduralTree(roots);
}

function countUsefulHeadings(markdownLines: string[], start: number, chapterParts: number[], numbering: FormatNumberingStyle = 'plain'): number {
  let count = 0;
  for (let index = start + 1; index < markdownLines.length; index += 1) {
    if (isNextChapter(markdownLines[index], chapterParts)) break;
    if (parseBodyHeading(markdownLines[index], chapterParts, numbering)) count += 1;
  }
  return count;
}

export interface OfficialFormatSectionRange {
  startLineIndex: number;
  endLineIndex: number;
}

function prepareOfficialFormatLines(tenderMarkdown: string): string[] {
  // PDF extraction can put a short form-title suffix on a separate line.
  // Join only a numbered heading ending in 的 with a standalone form suffix;
  // arbitrary following body paragraphs must never become part of a title.
  return String(tenderMarkdown || '').replace(
    /^((?:#{1,6}\s+)?[（(][一二三四五六七八九十]+[）)][^\r\n]+的)[ \t]*\r?\n(?:[ \t]*\r?\n)*(?:#{1,6}\s+)?(承诺书|声明函|证明材料)[ \t]*(?=\r?\n|$)/gm,
    '$1$2',
  ).split(/\r?\n/);
}

function rankFormatChapter(candidate: { numbering: FormatNumberingStyle; chapterParts: number[] }): number {
  if (candidate.numbering === 'chinese') return 3;
  if (candidate.numbering === 'dotted' && candidate.chapterParts.length === 1) return 3;
  // A bare “投标文件格式” heading can be the official chapter, but a numbered
  // 第X章 / “7 投标文件格式” title always wins over it and over 须知 subsections.
  if (candidate.numbering === 'plain') return 1;
  return 0;
}

function selectOfficialFormatSectionStart(lines: string[]): { lineIndex: number; chapterParts: number[]; numbering: FormatNumberingStyle } | null {
  const candidates: Array<{ lineIndex: number; chapterParts: number[]; numbering: FormatNumberingStyle; score: number }> = [];
  lines.forEach((line, lineIndex) => {
    const start = matchFormatSectionStart(line);
    if (!start) return;
    const score = countUsefulHeadings(lines, lineIndex, start.chapterParts, start.numbering);
    if (score > 0) candidates.push({ lineIndex, chapterParts: start.chapterParts, numbering: start.numbering, score });
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const chapterDelta = rankFormatChapter(b) - rankFormatChapter(a);
    if (chapterDelta) return chapterDelta;
    return b.score - a.score || b.lineIndex - a.lineIndex;
  });
  return candidates[0];
}

function officialFormatEndLine(lines: string[], selected: { lineIndex: number; chapterParts: number[] }): number {
  let endLine = lines.length;
  for (let index = selected.lineIndex + 1; index < lines.length; index += 1) {
    if (isNextChapter(lines[index], selected.chapterParts)) {
      endLine = index;
      break;
    }
  }
  return endLine;
}

export function locateOfficialBidFormatSection(tenderMarkdown: string): OfficialFormatSectionRange | null {
  const lines = prepareOfficialFormatLines(tenderMarkdown);
  const selected = selectOfficialFormatSectionStart(lines);
  if (!selected) return null;
  return { startLineIndex: selected.lineIndex, endLineIndex: officialFormatEndLine(lines, selected) };
}

export function splitTenderMarkdownByOfficialFormat(tenderMarkdown: string): {
  remainingMarkdown: string;
  formatMarkdown: string;
  range: OfficialFormatSectionRange | null;
} {
  const lines = prepareOfficialFormatLines(tenderMarkdown);
  const selected = selectOfficialFormatSectionStart(lines);
  if (!selected) {
    return { remainingMarkdown: '', formatMarkdown: '', range: null };
  }
  const range = { startLineIndex: selected.lineIndex, endLineIndex: officialFormatEndLine(lines, selected) };
  return {
    remainingMarkdown: [...lines.slice(0, range.startLineIndex), ...lines.slice(range.endLineIndex)].join('\n').trim(),
    formatMarkdown: lines.slice(range.startLineIndex, range.endLineIndex).join('\n').trim(),
    range,
  };
}

export function extractOfficialBidFormatHeadings(tenderMarkdown: string): OfficialFormatHeading[] {
  const lines = prepareOfficialFormatLines(tenderMarkdown);
  const selected = selectOfficialFormatSectionStart(lines);
  if (!selected) return [];
  const rawHeadings: RawHeading[] = [];
  let lastNumbered: RawHeading | undefined;
  let endLine = lines.length;
  for (let index = selected.lineIndex + 1; index < lines.length; index += 1) {
    if (isNextChapter(lines[index], selected.chapterParts)) { endLine = index; break; }
    const heading = parseBodyHeading(lines[index], selected.chapterParts, selected.numbering);
    if (heading) {
      heading.lineIndex = index;
      rawHeadings.push(heading);
      lastNumbered = heading;
    } else if (lastNumbered && isMarkdownHeadingLine(lines[index])) {
      const title = stripHeadingMarks(lines[index]);
      const previousIsFormatLabel = lastNumbered.number.startsWith('格式') || /格式$/u.test(lastNumbered.title);
      if (!previousIsFormatLabel && isReasonableTitle(title, { allowLonger: true })
        && /(?:身份证明|授权委托书|声明函|承诺书|证明书|一览表|明细表)$/u.test(title)
        && normalizeOutlineTitle(title) !== normalizeOutlineTitle(lastNumbered.title)) {
        rawHeadings.push({ title, number: '', numberParts: [], depth: lastNumbered.depth + 1, procedural: false, lineIndex: index });
      }
    }
  }
  const kept = dropInnerFormTitleRepeats(rawHeadings);
  kept.forEach((heading, index) => {
    heading.sourceMarkdown = lines.slice((heading.lineIndex ?? 0) + 1, kept[index + 1]?.lineIndex ?? endLine).join('\n').trim();
  });
  return buildHeadingTree(kept);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function fieldName(value: unknown): string {
  const row = asRecord(value);
  return row ? cleanString(row.name) : '';
}

function fieldInstruction(value: unknown): string {
  const row = asRecord(value);
  return row ? cleanString(row.instruction || row.placeholder) : '';
}

function tableTitle(value: unknown): string {
  const row = asRecord(value);
  return row ? cleanString(row.title) : '';
}

function tableRequirement(value: unknown): string {
  const row = asRecord(value);
  return row ? cleanString(row.rowRequirement || row.row_requirement) : '';
}

function tableSource(value: unknown): string {
  const row = asRecord(value);
  return row ? cleanString(row.source || row.sourceHint || row.source_hint) : '';
}

function nodeTitle(value: unknown): string {
  const row = asRecord(value);
  return row ? cleanString(row.title) : '';
}

function compareNumberParts(left: number[], right: number[]): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta) return delta;
  }
  return left.length - right.length;
}

function sourceRefFromPart(part: HintPart): FormatRef | null {
  return parseFormatRef(part.sourceHint) || parseFormatRef(part.title);
}

export function attachmentTargetPartIndex(
  attachment: { sourceHint?: string; name: string },
  parts: Array<{ title: string; kind?: string; sourceHint?: string }>,
): number {
  const source = cleanString(attachment.sourceHint);
  const sourceTail = source.split(/格式|组成|目录/u).pop() || source;
  const partNumber = /(?:^|[^第])第?([一二三四五六七八九十]+)[章节、.\s]/u.exec(sourceTail)?.[1]
    || /(?:^|[\s（(])([一二三四五六七八九十]+)[（(]/u.exec(sourceTail)?.[1];
  const numeric = chineseNumeralToNumber(partNumber || '');
  if (numeric >= 1 && numeric <= parts.length) return numeric - 1;
  const ref = parseFormatRef(source);
  if (ref) {
    const prefix = ref.parts.slice(0, Math.min(2, ref.parts.length));
    const bySource = parts.findIndex((part) => {
      const partRef = parseFormatRef(part.sourceHint) || parseFormatRef(part.title);
      return partRef ? numberPartsPrefix(partRef.parts, ref.parts) || numberPartsEqual(partRef.parts, prefix) : false;
    });
    if (bySource >= 0) return bySource;
    if (prefix.length >= 2) {
      const local = prefix[1];
      const byKind = parts.findIndex((part, index) => {
        if (part.kind === 'business' && local === 1) return true;
        if (part.kind === 'technical' && local === 2) return true;
        if (part.kind === 'price' && local === 3) return true;
        return index + 1 === local;
      });
      if (byKind >= 0) return byKind;
    }
  }
  const normalizedSource = source.replace(/[\s\p{P}\p{S}]+/gu, '').toLocaleLowerCase();
  return parts.findIndex((part) => {
    const normalizedTitle = String(part.title || '').replace(/[\s\p{P}\p{S}]+/gu, '').toLocaleLowerCase();
    return normalizedTitle && normalizedSource.includes(normalizedTitle);
  });
}

function appendChild(parent: Record<string, unknown>, child: Record<string, unknown>): void {
  const children = Array.isArray(parent.children) ? parent.children as Array<Record<string, unknown>> : [];
  children.push(child);
  parent.children = children;
}

function findByTitle(items: Array<Record<string, unknown>>, title: string): Record<string, unknown> | undefined {
  for (const item of items) {
    if (titlesMatch(item.title, title)) return item;
    const nested = Array.isArray(item.children) ? findByTitle(item.children as Array<Record<string, unknown>>, title) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

function findByNumber(items: Array<Record<string, unknown>>, parts: number[]): Record<string, unknown> | undefined {
  for (const item of items) {
    const itemParts = Array.isArray(item.numberParts) ? item.numberParts as number[] : [];
    if (numberPartsEqual(itemParts, parts)) return item;
    const nested = Array.isArray(item.children) ? findByNumber(item.children as Array<Record<string, unknown>>, parts) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

function visibleTitles(item: Record<string, unknown>): string[] {
  const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
  return [
    ...(item.hiddenFromOutline === true ? [] : [normalizeOutlineTitle(item.title)]),
    ...children.flatMap(visibleTitles),
  ].filter(Boolean);
}

function buildNode(raw: unknown, id: string): Record<string, unknown> | null {
  const node = asRecord(raw);
  const title = node ? cleanString(node.title) : '';
  if (!node || !title) return null;
  const rawChildren = Array.isArray(node.children) ? node.children : [];
  const children = rawChildren
    .map((child, index) => ({
      child,
      index,
      order: Number.isInteger(asRecord(child)?.order) ? Number(asRecord(child)?.order) : index,
    }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .flatMap(({ child, index }) => {
      const result = buildNode(child, `${id}-node-${index + 1}`);
      return result ? [result] : [];
    });
  const nodeKind = cleanString(node.kind).toLocaleLowerCase();
  const hiddenFromOutline = isLayoutOnlyKind(nodeKind);
  const item = outlineItem(title, String(node.kind || ''), cleanString(node.instructions) || title, id, {
    hiddenFromOutline,
    children,
  });
  const fields = Array.isArray(node.fields) ? node.fields : [];
  fields.forEach((field, fieldIndex) => {
    const name = fieldName(field);
    if (!name) return;
    appendChild(item, outlineItem(name, 'fixed_form', fieldInstruction(field), `${id}-field-${fieldIndex + 1}`, {
      templateFillKind: 'field',
      hiddenFromOutline: true,
    }));
  });
  const tables = Array.isArray(node.tables) ? node.tables : [];
  tables.forEach((table, tableIndex) => {
    const titleText = tableTitle(table);
    if (!titleText) return;
    if (titlesMatch(titleText, title) && !children.some((child) => titlesMatch(child.title, titleText))) return;
    appendChild(item, outlineItem(titleText, 'fixed_table', tableRequirement(table), `${id}-table-${tableIndex + 1}`, {
      templateFillKind: 'table',
      hiddenFromOutline: true,
    }));
  });
  return item;
}

function isProceduralHintPart(part: HintPart): boolean {
  // Official document-format parts stay visible even when they describe
  // packing marks, objections, or complaints. Nothing is dropped just by kind.
  return false;
}

function hiddenFieldItems(part: HintPart, partId: string): Array<Record<string, unknown>> {
  return (Array.isArray(part.fields) ? part.fields : []).flatMap((field, fieldIndex) => {
    const name = fieldName(field);
    if (!name) return [];
    return [outlineItem(name, 'fixed_form', fieldInstruction(field), `${partId}-field-${fieldIndex + 1}`, {
      templateFillKind: 'field',
      hiddenFromOutline: true,
    })];
  });
}

function classifyTables(part: HintPart): { official: unknown[]; nested: unknown[] } {
  const official: unknown[] = [];
  const nested: unknown[] = [];
  (Array.isArray(part.tables) ? part.tables : []).forEach((table) => {
    const title = tableTitle(table);
    if (!title) return;
    if (isNestedFormatRef(parseFormatRef(tableSource(table)))) nested.push(table);
    else official.push(table);
  });
  return { official, nested };
}

function assembleHintPart(part: HintPart, partIndex: number): Record<string, unknown> {
  const partId = `format-part-${partIndex + 1}`;
  const partRef = sourceRefFromPart(part);
  const sourceNumber = officialSourceNumberFromHint(part.sourceHint);
  const partItem = outlineItem(part.title, part.kind || 'composite', part.instructions || part.title, partId, {
    contentMode: 'other',
    contentModeNote: '该部分顺序和节点来自招标文件固定投标文件格式。',
    numberParts: partRef?.parts || [],
    ...(sourceNumber !== undefined ? { sourceNumber } : {}),
  });
  partItem.contentMode = 'other';
  partItem.contentModeNote = '该部分顺序和节点来自招标文件固定投标文件格式。';
  hiddenFieldItems(part, partId).forEach((item) => appendChild(partItem, item));

  const { official, nested } = classifyTables(part);
  const existingTitles = new Set<string>();
  const officialItems: Array<{ item: Record<string, unknown>; sortParts: number[]; index: number }> = [];

  official.forEach((table, tableIndex) => {
    const title = tableTitle(table);
    const ref = parseFormatRef(tableSource(table));
    const originalIndex = (Array.isArray(part.tables) ? part.tables : []).indexOf(table);
    const item = outlineItem(title, 'fixed_table', tableRequirement(table), `${partId}-table-${originalIndex + 1}`, {
      templateFillKind: 'table',
      hiddenFromOutline: false,
      numberParts: ref?.parts || [],
      ...(officialSourceNumberFromHint(tableSource(table)) !== undefined
        ? { sourceNumber: officialSourceNumberFromHint(tableSource(table)) }
        : {}),
    });
    officialItems.push({ item, sortParts: ref?.parts || [Number.MAX_SAFE_INTEGER, tableIndex], index: tableIndex });
    existingTitles.add(normalizeOutlineTitle(title));
  });

  const partNodes = Array.isArray(part.nodes) ? part.nodes : [];
  const normalizedPartTitle = normalizeOutlineTitle(part.title);
  partNodes
    .map((node, index) => ({
      node,
      index,
      order: Number.isInteger(asRecord(node)?.order) ? Number(asRecord(node)?.order) : index,
    }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .forEach(({ node, index }) => {
      const item = buildNode(node, `${partId}-node-${index + 1}`);
      if (!item) return;
      const normalizedTitle = normalizeOutlineTitle(item.title);
      if (!normalizedTitle || normalizedTitle === normalizedPartTitle) return;
      if (existingTitles.has(normalizedTitle)) {
        const existing = officialItems.find((entry) => titlesMatch(entry.item.title, item.title));
        if (existing && existing.item.hiddenFromOutline === true) existing.item.hiddenFromOutline = item.hiddenFromOutline;
        return;
      }
      existingTitles.add(normalizedTitle);
      const ref = parseFormatRef(asRecord(node)?.source || asRecord(node)?.sourceHint || asRecord(node)?.source_hint);
      officialItems.push({
        item,
        sortParts: ref?.parts || [Number.MAX_SAFE_INTEGER, 1000 + index],
        index: 1000 + index,
      });
    });

  officialItems
    .sort((a, b) => compareNumberParts(a.sortParts, b.sortParts) || a.index - b.index)
    .forEach(({ item }) => {
      if (item.hiddenFromOutline === true && isLayoutOnlyKind(String(item.templateFillKind || item.id))) {
        appendChild(partItem, item);
        return;
      }
      appendChild(partItem, item);
    });

  nested.forEach((table) => {
    const title = tableTitle(table);
    const ref = parseFormatRef(tableSource(table));
    const originalIndex = (Array.isArray(part.tables) ? part.tables : []).indexOf(table);
    const item = outlineItem(title, 'fixed_table', tableRequirement(table), `${partId}-table-${originalIndex + 1}`, {
      templateFillKind: 'table',
      hiddenFromOutline: false,
    });
    const parent = (ref && findByNumber([partItem], ref.parts))
      || (ref && findByTitle([partItem], ref.remainder.replace(/\d+$/u, '')))
      || partItem;
    if (parent !== partItem && titlesMatch(parent.title, title)) return;
    appendChild(parent, item);
  });

  return partItem;
}

function attachHintAttachments(
  outline: Array<Record<string, unknown>>,
  hint: BidAnalysisStructureHint,
  parts: HintPart[],
): void {
  const unattached: Array<Record<string, unknown>> = [];
  [...hint.attachments].sort((a, b) => a.order - b.order).forEach((attachment, index) => {
    const targetPartIndex = attachmentTargetPartIndex(attachment, parts);
    const itemId = targetPartIndex >= 0
      ? `format-part-${targetPartIndex + 1}-attachment-${index + 1}`
      : `format-attachment-${index + 1}`;
    const item = outlineItem(
      attachment.name,
      'attachment',
      attachment.fillInstructions || attachment.purpose || '',
      itemId,
      { templateFillKind: 'attachment', hiddenFromOutline: false },
    );
    const ref = parseFormatRef(attachment.sourceHint);
    if (targetPartIndex >= 0) {
      const partItem = outline[targetPartIndex];
      const parent = (ref && findByNumber([partItem], ref.parts))
        || (ref && findByTitle([partItem], ref.remainder.replace(/\d+$/u, '')))
        || findByTitle([partItem], attachment.name)
        || partItem;
      if (titlesMatch(parent.title, attachment.name) && parent !== partItem) return;
      const existing = findByTitle([parent], attachment.name);
      if (existing && existing !== parent) return;
      appendChild(parent === outline[targetPartIndex] && ref && isNestedFormatRef(ref) ? partItem : parent, item);
      return;
    }
    unattached.push(item);
  });
  if (unattached.length) {
    outline.push(outlineItem('附件', 'composite', '招标文件指定但无法归属到具体文件部分的附件顺序和填写说明。', 'format-attachments', {
      contentMode: 'other',
      contentModeNote: '附件的名称、顺序和版式来自招标文件固定格式，不由 AI 新增；对应说明和可由现有资料支持的填写内容由 AI 补充。',
      children: unattached,
    }));
    const last = outline[outline.length - 1];
    last.contentMode = 'other';
    last.contentModeNote = '附件的名称、顺序和版式来自招标文件固定格式，不由 AI 新增；对应说明和可由现有资料支持的填写内容由 AI 补充。';
    last.children = unattached;
  }
}

function headingKind(heading: OfficialFormatHeading, hintNode?: Record<string, unknown>, hintTable?: unknown): string {
  const inferred = inferKindFromTitle(heading.title);
  if (inferred !== 'composite') return inferred;
  if (hintNode) return cleanString(hintNode.kind) || inferKindFromTitle(heading.title);
  if (hintTable) return 'fixed_table';
  return inferKindFromTitle(heading.title);
}

function consumeMatch<T>(items: T[], used: Set<number>, score: (item: T) => number): { item: T; index: number } | undefined {
  let best: { item: T; index: number; score: number } | undefined;
  items.forEach((item, index) => {
    if (used.has(index)) return;
    const value = score(item);
    if (value <= 0) return;
    if (!best || value > best.score) best = { item, index, score: value };
  });
  if (!best) return undefined;
  used.add(best.index);
  return best;
}

function sourceScore(source: string, heading: OfficialFormatHeading, title: string): number {
  const ref = parseFormatRef(source);
  if (ref && heading.numberParts.length && numberPartsEqual(ref.parts, heading.numberParts)) {
    if (!ref.remainder || isCrossReferenceRemainder(ref.remainder) || titlesMatch(ref.remainder, title) || titlesMatch(ref.remainder, heading.title)) {
      return 6;
    }
    return 3;
  }
  if (titlesMatch(source, heading.title) || titlesMatch(source, title)) return 2;
  return 0;
}

function assembleFromOfficialHeadings(
  official: OfficialFormatHeading[],
  hint: BidAnalysisStructureHint,
): Array<Record<string, unknown>> {
  const parts = [...hint.documentParts].sort((a, b) => a.order - b.order);
  const usedParts = new Set<number>();
  const usedNodes = new Map<number, Set<number>>();
  const usedTables = new Map<number, Set<number>>();
  const usedAttachments = new Set<number>();

  const matchPart = (heading: OfficialFormatHeading) => consumeMatch(parts, usedParts, (part) => {
    if (titlesMatch(part.title, heading.title)) return 5;
    const ref = sourceRefFromPart(part);
    if (ref && heading.numberParts.length && (numberPartsEqual(ref.parts, heading.numberParts) || numberPartsPrefix(ref.parts, heading.numberParts))) return 4;
    if (part.kind === 'business' && /商务/u.test(heading.title)) return 2;
    if (part.kind === 'technical' && /技术/u.test(heading.title)) return 2;
    if (part.kind === 'price' && /价格/u.test(heading.title)) return 2;
    return 0;
  });

  function bindHeading(
    heading: OfficialFormatHeading,
    id: string,
    partIndex: number | undefined,
    part: HintPart | undefined,
  ): Record<string, unknown> {
    const nodes = part && Array.isArray(part.nodes) ? part.nodes : [];
    const tables = part && Array.isArray(part.tables) ? part.tables : [];
    if (part && !usedNodes.has(partIndex as number)) usedNodes.set(partIndex as number, new Set());
    if (part && !usedTables.has(partIndex as number)) usedTables.set(partIndex as number, new Set());
    const nodeMatch = part
      ? consumeMatch(nodes, usedNodes.get(partIndex as number)!, (node) => (titlesMatch(nodeTitle(node), heading.title) ? 5 : 0))
      : undefined;
    const tableMatch = part
      ? consumeMatch(tables, usedTables.get(partIndex as number)!, (table) => {
        const title = tableTitle(table);
        const byTitle = titlesMatch(title, heading.title) ? 5 : 0;
        const bySource = sourceScore(tableSource(table), heading, title);
        return Math.max(byTitle, bySource) >= 5 || (bySource >= 6 && !isNestedFormatRef(parseFormatRef(tableSource(table))))
          ? Math.max(byTitle, bySource)
          : (byTitle || (bySource >= 6 ? bySource : 0));
      })
      : undefined;
    const kind = headingKind(heading, nodeMatch ? asRecord(nodeMatch.item) || undefined : undefined, tableMatch?.item);
    const instructions = (nodeMatch && cleanString(asRecord(nodeMatch.item)?.instructions))
      || (tableMatch ? tableRequirement(tableMatch.item) : '')
      || heading.title;
    const item = outlineItem(heading.title, kind, instructions, id, {
      hiddenFromOutline: false,
      numberParts: heading.numberParts,
      sourceNumber: heading.number,
      ...(!heading.children.length && ['fixed_form', 'fixed_table'].includes(kind) && heading.sourceMarkdown
        && (sourceFormSlots(heading.sourceMarkdown).length || /我方|我单位|本公司|本单位|特此/u.test(heading.sourceMarkdown))
        ? { sourceTemplate: { kind: 'extracted-markdown', body: heading.sourceMarkdown } } : {}),
      templateFillKind: kind === 'fixed_form' ? 'form' : kind === 'fixed_table' ? 'table' : kind === 'attachment' ? 'attachment' : undefined,
    });
    heading.children.forEach((child, childIndex) => {
      const childPart = part;
      appendChild(item, bindHeading(child, `${id}-node-${childIndex + 1}`, partIndex, childPart));
    });
    if (!heading.children.length && kind === 'composite') {
      item.contentMode = 'ai-generate';
      item.contentModeNote = contentModeNote('ai-generate');
    }
    if (part && tableMatch && !titlesMatch(tableTitle(tableMatch.item), heading.title)) {
      const nestedTitle = tableTitle(tableMatch.item);
      if (nestedTitle && !findByTitle([item], nestedTitle)) {
        const originalIndex = tables.indexOf(tableMatch.item);
        appendChild(item, outlineItem(nestedTitle, 'fixed_table', tableRequirement(tableMatch.item), `format-part-${(partIndex || 0) + 1}-table-${originalIndex + 1}`, {
          templateFillKind: 'table',
          hiddenFromOutline: true,
        }));
      }
    }
    return item;
  }

  const outline = official.map((heading, headingIndex) => {
    const matched = matchPart(heading);
    const partIndex = matched?.index;
    const part = matched?.item;
    const partId = `format-part-${headingIndex + 1}`;
    const item = bindHeading(heading, partId, partIndex, part);
    if (heading.children.length) {
      item.contentMode = 'other';
      item.contentModeNote = '该部分顺序和节点来自招标文件固定投标文件格式。';
    }
    if (part) hiddenFieldItems(part, partId).forEach((field) => appendChild(item, field));
    if (part) {
      const tables = Array.isArray(part.tables) ? part.tables : [];
      const used = usedTables.get(partIndex as number) || new Set();
      tables.forEach((table, tableIndex) => {
        if (used.has(tableIndex)) return;
        const title = tableTitle(table);
        if (!title || findByTitle([item], title)) return;
        const ref = parseFormatRef(tableSource(table));
        if (!ref) return;
        const tableItem = outlineItem(title, 'fixed_table', tableRequirement(table), `${partId}-table-${tableIndex + 1}`, {
          templateFillKind: 'table',
          hiddenFromOutline: true,
        });
        const parent = (ref && findByNumber([item], ref.parts)) || (ref && findByTitle([item], ref.remainder.replace(/\d+$/u, ''))) || item;
        if (titlesMatch(parent.title, title) && parent !== item) return;
        used.add(tableIndex);
        appendChild(parent, tableItem);
      });
      // Unmatched analysis nodes remain in the analysis result, rather than
      // silently becoming additional headings in the source-locked outline.
    }
    return item;
  });

  [...hint.attachments].sort((a, b) => a.order - b.order).forEach((attachment, index) => {
    const ref = parseFormatRef(attachment.sourceHint);
    const target = (ref && findByNumber(outline, ref.parts))
      || findByTitle(outline, attachment.name)
      || (() => {
        const partIndex = attachmentTargetPartIndex(attachment, parts);
        if (partIndex < 0) return undefined;
        const hintPart = parts[partIndex];
        return outline.find((item) => titlesMatch(item.title, hintPart.title))
          || findByTitle(outline, hintPart.title);
      })();
    if (!target) return;
    usedAttachments.add(index);
    if (titlesMatch(target.title, attachment.name)) return;
    if (findByTitle([target], attachment.name)) return;
    const partIndex = Math.max(0, outline.findIndex((part) => part === target || findByTitle([part], String(target.title))));
    appendChild(target, outlineItem(
      attachment.name,
      'attachment',
      attachment.fillInstructions || attachment.purpose || '',
      `format-part-${partIndex + 1}-attachment-${index + 1}`,
      { templateFillKind: 'attachment', hiddenFromOutline: true },
    ));
  });


  return outline;
}

function assembleFromHintOnly(hint: BidAnalysisStructureHint): Array<Record<string, unknown>> {
  const parts = [...hint.documentParts].sort((a, b) => a.order - b.order);
  const outline = parts
    .map((part, partIndex) => ({ part, partIndex, item: assembleHintPart(part, partIndex) }))
    .filter(({ part }) => !isProceduralHintPart(part))
    .map(({ item }) => item);
  attachHintAttachments(outline, hint, parts.filter((part) => !isProceduralHintPart(part)));
  return outline;
}

export function hasLockableOfficialFormat(options: {
  officialHeadingCount: number;
  hintPartCount?: number;
  hintAttachmentCount?: number;
}): boolean {
  return options.officialHeadingCount > 0
    || (options.hintPartCount || 0) > 0
    || (options.hintAttachmentCount || 0) > 0;
}

export function buildOutlineFromFixedFormatHint(
  hint: BidAnalysisStructureHint,
  options?: { tenderMarkdown?: string; officialHeadings?: OfficialFormatHeading[] },
): { outline: Array<Record<string, unknown>> } {
  const official = options?.officialHeadings?.length
    ? options.officialHeadings
    : (options?.tenderMarkdown ? extractOfficialBidFormatHeadings(options.tenderMarkdown) : []);
  const outline = official.length
    ? assembleFromOfficialHeadings(official, hint)
    : assembleFromHintOnly(hint);
  return { outline: markHiddenDuplicatesAsMirrors(deduplicateSiblingOutlineItems(outline)) };
}

export function collectVisibleOutlineTitles(outline: Array<Record<string, unknown>>, depth = 1): Array<{ depth: number; title: string }> {
  const visit = (items: Array<Record<string, unknown>>, level: number): Array<{ depth: number; title: string }> => items.flatMap(item => [
    { depth: level, title: String(item.title || '') },
    ...visit((item.children || []) as Array<Record<string, unknown>>, level + 1),
  ]);
  return visit(visibleOutlineItems(outline), depth);
}
