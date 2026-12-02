import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';
import { Document, Packer, Paragraph } from 'docx';
import {
  isCoverOrFrontMatterTitle,
  isStandaloneKnowledgeImageLine,
  resolveKnowledgeImagesFromContent,
  splitGeneratedTextAndKnowledgeImages,
  stripKnowledgeImageMarkdown,
  type KnowledgeImageResolveContext,
} from '../export/kbImages';
import {
  appendXmlPreservingSectPr,
  ensureDocumentDrawingNamespaces,
  officialFillImagesFromResolved,
  officialImageKey,
  officialImageParagraphXml,
  officialImageParagraphsXml,
  registerOfficialImages,
  type OfficialFillImage,
  type RegisteredOfficialImage,
} from './officialKnowledgeImages';

export type DocxAnchorKind = 'paragraph' | 'table-cell';

export interface DocxTemplateAnchor {
  id: string;
  kind: DocxAnchorKind;
  sourceFileHash: string;
  expectedText: string;
  bodyBlockIndex: number;
  mode?: 'replace' | 'after';
  allowNonBlank?: boolean;
}

export interface DocxTemplateAnchorCandidate extends DocxTemplateAnchor {
  location: string;
  text: string;
  fillable: boolean;
  canInsertAfter: boolean;
  styleId?: string;
}

export interface DocxTemplateFill {
  anchor: DocxTemplateAnchor;
  value: string;
  images?: OfficialFillImage[];
}

export interface DocxTemplateScope {
  startBlockId: string;
  endBlockId: string;
  startBlockIndex: number;
  endBlockIndex: number;
  sourceFileHash: string;
}

export interface DocxTemplateInspection {
  sourceFileHash: string;
  anchors: DocxTemplateAnchorCandidate[];
  bodyBlockIds: string[];
}

export interface AutoDocxCompileResult {
  buffer: Buffer;
  filledCount: number;
  unmatchedTitles: string[];
  scopeFound: boolean;
  preservedFixedCount: number;
  unmatchedFixedTitles: string[];
  filledFixedCount?: number;
  filledTableCellCount?: number;
  unresolvedFixedLabels?: string[];
  scopeStartBlockIndex?: number;
  scopeEndBlockIndex?: number;
  scopeEndReason?: FormatScopeEndReason;
  scopeEndHeading?: string;
}

export type FormatScopeEndReason = 'next-same-level-heading' | 'end-of-document';

export interface FormatScopeRange {
  startBlockIndex: number;
  endBlockIndex: number;
  formatHeadingText: string;
  endReason: FormatScopeEndReason;
  endHeadingText?: string;
}

export type OfficialSlotKind = 'blank' | 'instructional' | 'none';

export interface OfficialInstructionalFill {
  anchorId: string;
  value: string;
}

/** Values that are safe to copy into a fixed template field.  The compiler
 * deliberately accepts a flat, evidence-backed map instead of asking the
 * model to edit arbitrary form text. */
export interface FixedFieldValueMap {
  [key: string]: string | undefined;
}

export interface FixedTableSource {
  title?: string;
  headers: string[];
  rows: string[][];
}

export interface FormatScopeCandidate {
  heading: string;
  normalizedHeading: string;
  evidence: string;
}

interface XmlElement {
  name: string;
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  selfClosing: boolean;
  parent: XmlElement | null;
  children: XmlElement[];
}

interface TextEdit { start: number; end: number; value: string }

function findTagEnd(xml: string, start: number): number {
  let quote = '';
  for (let index = start + 1; index < xml.length; index += 1) {
    const char = xml[index];
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return index + 1;
    }
  }
  return -1;
}

function parseXmlTree(xml: string): XmlElement {
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let cursor = 0;
  while ((cursor = xml.indexOf('<', cursor)) >= 0) {
    if (xml.startsWith('<!--', cursor)) {
      const end = xml.indexOf('-->', cursor + 4);
      if (end < 0) throw new Error('DOCX XML contains an unterminated comment');
      cursor = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', cursor)) {
      const end = xml.indexOf(']]>', cursor + 9);
      if (end < 0) throw new Error('DOCX XML contains an unterminated CDATA section');
      cursor = end + 3;
      continue;
    }
    if (xml.startsWith('<?', cursor) || xml.startsWith('<!', cursor)) {
      const end = findTagEnd(xml, cursor);
      if (end < 0) throw new Error('DOCX XML contains an unterminated declaration');
      cursor = end;
      continue;
    }
    const end = findTagEnd(xml, cursor);
    if (end < 0) throw new Error('DOCX XML contains an unterminated tag');
    const token = xml.slice(cursor, end);
    const closing = /^<\//.test(token);
    const name = /^<\/?\s*([^\s/>]+)/.exec(token)?.[1];
    if (!name) throw new Error('DOCX XML contains an invalid tag');
    if (closing) {
      const element = stack.pop();
      if (!element || element.name !== name) throw new Error(`DOCX XML closing tag mismatch at ${name}`);
      element.closeStart = cursor;
      element.end = end;
    } else {
      const selfClosing = /\/\s*>$/.test(token);
      const parent = stack[stack.length - 1] || null;
      const element: XmlElement = {
        name, start: cursor, openEnd: end, closeStart: selfClosing ? end : -1,
        end: selfClosing ? end : -1, selfClosing, parent, children: [],
      };
      if (parent) parent.children.push(element);
      else if (!root) root = element;
      else throw new Error('DOCX XML contains multiple root elements');
      if (!selfClosing) stack.push(element);
    }
    cursor = end;
  }
  if (!root || stack.length) throw new Error('DOCX XML is incomplete');
  return root;
}

function descendants(element: XmlElement, name: string): XmlElement[] {
  return element.children.flatMap(child => [
    ...(child.name === name ? [child] : []),
    ...descendants(child, name),
  ]);
}

function textOf(xml: string, element: XmlElement): string {
  return element.children.map(child => {
    if (child.name === 'w:t') return decodeXml(xml.slice(child.openEnd, child.closeStart));
    if (child.name === 'w:tab') return '\t';
    if (child.name === 'w:br' || child.name === 'w:cr') return '\n';
    return textOf(xml, child);
  }).join('');
}

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function encodeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function attr(elementXml: string, name: string): string | undefined {
  const match = new RegExp(`(?:w:)?${name}=["']([^"']*)["']`).exec(elementXml);
  return match?.[1];
}

function openTag(xml: string, element: XmlElement): string {
  const token = xml.slice(element.start, element.openEnd);
  return element.selfClosing ? token.replace(/\/\s*>$/, '>') : token;
}

function isCjkFontName(value: string | undefined): boolean {
  return /宋体|黑体|楷体|仿宋|小标宋|华文|微软雅黑|思源|方正/u.test(String(value || ''));
}

function runPropertiesXml(xml: string, run: XmlElement | undefined): string {
  const rPr = run?.children.find(child => child.name === 'w:rPr');
  return rPr ? xml.slice(rPr.start, rPr.end) : '';
}

function paragraphPropertiesXml(xml: string, paragraph: XmlElement): string {
  const pPr = paragraph.children.find(child => child.name === 'w:pPr');
  return pPr ? xml.slice(pPr.start, pPr.end) : '';
}

function typographyScore(rPrXml: string, pPrXml = ''): number {
  const blob = `${rPrXml}${pPrXml}`;
  return ( /w:rFonts\b/.test(blob) ? 4 : 0 )
    + ( /w:sz\b/.test(blob) ? 2 : 0 )
    + ( /w:eastAsia="[^"]+"/.test(blob) ? 1 : 0 )
    + ( isCjkFontName(blob) ? 1 : 0 );
}

function ensureEastAsiaFont(rPrXml: string): string {
  if (!rPrXml || /w:eastAsia="[^"]+"/.test(rPrXml)) return rPrXml;
  const ascii = rPrXml.match(/\bw:ascii="([^"]+)"/)?.[1] || rPrXml.match(/\bw:hAnsi="([^"]+)"/)?.[1];
  if (!isCjkFontName(ascii)) return rPrXml;
  if (/<w:rFonts\b/.test(rPrXml)) {
    return rPrXml.replace(/<w:rFonts\b([^>]*?)\s*(\/>|>)/, (all, attrs, close) => {
      if (/w:eastAsia=/.test(String(attrs || ''))) return all;
      return close === '/>'
        ? `<w:rFonts${attrs} w:eastAsia="${ascii}"/>`
        : `<w:rFonts${attrs} w:eastAsia="${ascii}">`;
    });
  }
  return rPrXml.replace(/<w:rPr\b([^>]*)>/, `<w:rPr$1><w:rFonts w:ascii="${ascii}" w:hAnsi="${ascii}" w:eastAsia="${ascii}"/>`);
}

function overlayPropertyXml(baseXml: string, overlayXml: string): string {
  const base = String(baseXml || '').trim();
  const overlay = String(overlayXml || '').trim();
  if (!overlay) return base;
  if (!base) return overlay;
  const tag = overlay.match(/^<w:(rPr|pPr)\b/)?.[1] || base.match(/^<w:(rPr|pPr)\b/)?.[1];
  if (!tag) return overlay || base;
  const open = overlay.match(new RegExp(`^<w:${tag}\\b[^>]*>`))?.[0]
    || base.match(new RegExp(`^<w:${tag}\\b[^>]*>`))?.[0]
    || `<w:${tag}>`;
  const strip = (value: string) => value
    .replace(new RegExp(`^<w:${tag}\\b[^>]*>`), '')
    .replace(new RegExp(`</w:${tag}>\\s*$`), '');
  let inner = strip(base);
  const overlayInner = strip(overlay);
  const childRe = /<w:([A-Za-z0-9]+)\b(?:[^>]*?\/>|[^>]*>[\s\S]*?<\/w:\1>)/g;
  for (const match of overlayInner.matchAll(childRe)) {
    const name = match[1];
    const piece = match[0];
    const existing = new RegExp(`<w:${name}\\b(?:[^>]*?\\/>|[^>]*>[\\s\\S]*?<\\/w:${name}>)`);
    if (existing.test(inner)) inner = inner.replace(existing, piece);
    else inner += piece;
  }
  return `${open}${inner}</w:${tag}>`;
}

function isOfficialDisplayFont(value: string | undefined): boolean {
  return /方正|小标宋|楷体|仿宋|华文行楷|华文中宋|黑体/u.test(String(value || ''));
}

function directTypographyXml(xml: string, paragraph: XmlElement): { pPrXml: string; rPrXml: string } {
  const pPrXml = paragraphPropertiesXml(xml, paragraph);
  const typographyRuns = descendants(paragraph, 'w:r');
  let bestRpr = typographyRuns[0] ? runPropertiesXml(xml, typographyRuns[0]) : '';
  let bestScore = typographyScore(bestRpr, pPrXml);
  for (const run of typographyRuns) {
    const rPrXml = runPropertiesXml(xml, run);
    const score = typographyScore(rPrXml, pPrXml) + (textOf(xml, run).trim() ? 0.2 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestRpr = rPrXml;
    }
  }
  return { pPrXml, rPrXml: bestRpr };
}

function styleTypographyForParagraph(
  pPrXml: string,
  styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>,
): { styleId: string; rPrXml: string; pPrXml: string } | undefined {
  const styleId = paragraphStyleId(pPrXml);
  if (!styleId || !styles?.length) return undefined;
  return styles.find((item) => item.styleId === styleId);
}

function bestTypographyXml(
  xml: string,
  paragraph: XmlElement,
  styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>,
): { pPrXml: string; rPrXml: string } {
  const direct = directTypographyXml(xml, paragraph);
  const style = styleTypographyForParagraph(direct.pPrXml, styles);
  if (!style) return direct;
  return {
    pPrXml: overlayPropertyXml(style.pPrXml, direct.pPrXml),
    rPrXml: overlayPropertyXml(style.rPrXml, direct.rPrXml),
  };
}

function preserveStructuralParagraphProperties(originalPprXml: string, nextPprXml: string): string {
  const original = String(originalPprXml || '');
  if (!original) return nextPprXml;
  let next = String(nextPprXml || '').trim() || original;
  if (!/<w:pPr\b/.test(next)) next = '<w:pPr></w:pPr>';
  if (!next.endsWith('</w:pPr>')) next = `${next.replace(/\s*$/, '')}</w:pPr>`;
  for (const tag of ['sectPr', 'pageBreakBefore', 'framePr', 'tabs']) {
    const pattern = new RegExp(`<w:${tag}\\b[^>]*?/>|<w:${tag}\\b[\\s\\S]*?</w:${tag}>`);
    const piece = original.match(pattern)?.[0];
    if (!piece) continue;
    if (pattern.test(next)) next = next.replace(pattern, piece);
    else next = next.replace(/<\/w:pPr>\s*$/, `${piece}</w:pPr>`);
  }
  return next;
}

function lockOfficialTableFixedLayout(tableXml: string): string {
  if (!/<w:gridCol\b[^>]*w:w="\d+"/.test(tableXml)) return tableXml;
  if (/<w:tblLayout\b[^>]*w:type="fixed"/.test(tableXml)) return tableXml;
  if (/<w:tblLayout\b/.test(tableXml)) {
    return tableXml.replace(/<w:tblLayout\b[^>]*?\/>|<w:tblLayout\b[\s\S]*?<\/w:tblLayout>/, '<w:tblLayout w:type="fixed"/>');
  }
  if (!/<w:tblPr\b/.test(tableXml)) return tableXml;
  return tableXml.replace(/<w:tblPr\b[^>]*>/, (open) => `${open}<w:tblLayout w:type="fixed"/>`);
}

function lockOfficialTableWidthsInXml(xml: string): string {
  const { body } = bodyBlocks(xml);
  const edits: TextEdit[] = [];
  for (const table of descendants(body, 'w:tbl')) {
    const current = xml.slice(table.start, table.end);
    const next = lockOfficialTableFixedLayout(current);
    if (next !== current) edits.push({ start: table.start, end: table.end, value: next });
  }
  if (!edits.length) return xml;
  edits.sort((a, b) => b.start - a.start);
  let output = xml;
  for (const edit of edits) output = output.slice(0, edit.start) + edit.value + output.slice(edit.end);
  return output;
}

function paragraphHasTypography(xml: string, paragraph: XmlElement): boolean {
  return typographyScore(bestTypographyXml(xml, paragraph).rPrXml) >= 4;
}

function isDisplayHeadingParagraph(xml: string, paragraph: XmlElement, styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>): boolean {
  const pPrXml = bestTypographyXml(xml, paragraph, styles).pPrXml || paragraphPropertiesXml(xml, paragraph);
  const { rPrXml } = bestTypographyXml(xml, paragraph, styles);
  const jc = (pPrXml.match(/<w:jc\b[^>]*w:val="([^"]+)"/) || [])[1] || '';
  const size = Number((rPrXml.match(/<w:sz\b[^>]*w:val="(\d+)"/) || pPrXml.match(/<w:sz\b[^>]*w:val="(\d+)"/) || [])[1] || 0);
  const font = `${rPrXml}${pPrXml}`;
  if (/方正小标宋/.test(font) && (jc === 'center' || size >= 32)) return true;
  return jc === 'center' && size >= 36;
}

function isOutlineHeadingParagraph(xml: string, paragraph: XmlElement, headingStyleIds?: Set<string>): boolean {
  const pPrXml = paragraphPropertiesXml(xml, paragraph);
  if (/<w:outlineLvl\b/.test(pPrXml)) return true;
  const styleId = paragraphStyleId(pPrXml);
  if (!styleId) return false;
  if (headingStyleIds?.has(styleId)) return true;
  return /^(?:Heading\d+|标题\d+)$/i.test(styleId);
}

function isStructuralOutlineHeading(xml: string, paragraph: XmlElement, headingStyleIds?: Set<string>, styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>): boolean {
  return isOutlineHeadingParagraph(xml, paragraph, headingStyleIds) && !isDisplayHeadingParagraph(xml, paragraph, styles);
}

function isFormatSelfDraftInstruction(text: string): boolean {
  const value = String(text || '').replace(/\s+/g, '');
  if (!value || value.length > 160) return false;
  return /格式自拟|格式自定|内容自拟|自行拟制|自行编写|请自行编写|格式由投标人自拟|投标人自拟格式/.test(value);
}

function officialSectionHasFormSlots(texts: string[]): boolean {
  const joined = texts.join('\n');
  if (/[×xX＊*]{2,}/.test(joined)) return true;
  if (/（招标人）|（采购人）|（招标代理机构）|（投标人名称）|（项目编号）|（项目名称）/.test(joined)) return true;
  if (/投标人名称（公章）|法定代表人资格|授权委托|承诺同意以下条款|声明如下/.test(joined)) return true;
  return false;
}

type OfficialSectionKind = 'form' | 'table' | 'self-draft' | 'empty' | 'instructions';

interface OfficialSectionLayout {
  visualTitleIndex?: number;
  leftoverIndexes: number[];
  instructionIndexes: number[];
  kind: OfficialSectionKind;
  bodyEndIndex: number;
  officialBodyTexts: string[];
}

function isKeepableOfficialInstruction(text: string): boolean {
  const value = String(text || '').replace(/\s+/g, '');
  if (!value || value.length > 200 || isFormatSelfDraftInstruction(text)) return false;
  return /^(?:投标人务必|（适用于|说明|注[:：]|备注[:：]?|投标人应当|投标人应根据)/.test(value)
    || (value.length <= 120 && /务必|应当根据本单位|不得虚报|按要求逐项/.test(value));
}

function looksLikeOfficialSectionBoundary(xml: string, block: XmlElement, text: string, headingText: string): boolean {
  if (!text) return false;
  const sameTitle = titlesEquivalent(text, headingText) || normalizeTemplateTitle(text) === normalizeTemplateTitle(headingText);
  if (sameTitle) return false;
  if (isOutlineHeadingParagraph(xml, block)) return true;
  return looksLikeNextSectionHeading(text, headingText);
}

function findOfficialSectionLayout(xml: string, blocks: XmlElement[], headingIndex: number, headingText: string, styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>): OfficialSectionLayout {
  const leftoverIndexes: number[] = [];
  const instructionIndexes: number[] = [];
  const officialBodyTexts: string[] = [];
  let visualTitleIndex: number | undefined;
  let hasTable = false;
  let bodyEndIndex = headingIndex;

  for (let index = headingIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name === 'w:tbl') {
      hasTable = true;
      bodyEndIndex = index;
      continue;
    }
    if (block.name !== 'w:p') {
      bodyEndIndex = index;
      continue;
    }
    const text = textOf(xml, block).trim();
    if (!text) {
      bodyEndIndex = index;
      continue;
    }
    const sameTitle = titlesEquivalent(text, headingText) || normalizeTemplateTitle(text) === normalizeTemplateTitle(headingText);
    if (sameTitle && visualTitleIndex == null && (isDisplayHeadingParagraph(xml, block, styles) || !isOutlineHeadingParagraph(xml, block))) {
      visualTitleIndex = index;
      bodyEndIndex = index;
      continue;
    }
    if (looksLikeOfficialSectionBoundary(xml, block, text, headingText)) break;
    const startedBody = hasTable || officialBodyTexts.length > 0 || leftoverIndexes.length > 0 || instructionIndexes.length > 0;
    if (!startedBody && !sameTitle && isShortOfficialLabel(text)) break;
    if (isFormatSelfDraftInstruction(text)) leftoverIndexes.push(index);
    else if (isKeepableOfficialInstruction(text)) {
      instructionIndexes.push(index);
      officialBodyTexts.push(text);
    } else officialBodyTexts.push(text);
    bodyEndIndex = index;
  }

  let kind: OfficialSectionKind = 'empty';
  if (hasTable) kind = 'table';
  else if (officialSectionHasFormSlots(officialBodyTexts)) kind = 'form';
  else if (leftoverIndexes.length && officialBodyTexts.length === 0) kind = 'self-draft';
  else if (officialBodyTexts.length === 0) kind = 'empty';
  else if (officialBodyTexts.length === instructionIndexes.length) kind = 'instructions';
  else kind = 'form';
  return { visualTitleIndex, leftoverIndexes, instructionIndexes, kind, bodyEndIndex, officialBodyTexts };
}

function generatedProseDuplicatesOfficial(generated: string, officialTexts: string[]): boolean {
  const norm = (value: string) => String(value || '').replace(/\s+/g, '').replace(/[（）()：:。；;，,、]/g, '');
  const gen = norm(generated);
  if (!gen) return true;
  return officialTexts.some((text) => {
    const official = norm(text);
    return official.length >= 10 && (gen.includes(official) || official.includes(gen));
  });
}

function knownOfficialYear(values: FixedFieldValueMap): string | undefined {
  const years = new Set<string>();
  for (const [label, raw] of Object.entries(values || {})) {
    if (!isDateLikeLabel(label)) continue;
    const year = String(raw || '').match(/(\d{4})年/)?.[1];
    if (year && year !== '20××' && !/^20[×xX]{2}$/.test(year)) years.add(year);
  }
  return years.size === 1 ? [...years][0] : undefined;
}

function pickTypographyParagraph(
  xml: string,
  blocks: XmlElement[],
  paragraph: XmlElement,
  bodyBlockIndex: number,
  mode: 'replace' | 'after',
  headingStyleIds?: Set<string>,
  styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>,
): XmlElement {
  const candidates: XmlElement[] = [];
  if (mode === 'after') {
    for (let index = bodyBlockIndex + 1; index < blocks.length && index <= bodyBlockIndex + 6; index += 1) {
      const block = blocks[index];
      if (block.name === 'w:tbl') break;
      if (block.name !== 'w:p' || !isSimpleParagraph(block)) continue;
      if (!textOf(xml, block).trim() && !hasConcreteRunTypography(xml, block)) continue;
      if (paragraphUsesHeadingStyle(xml, block, headingStyleIds, styles) || isStructuralOutlineHeading(xml, block, headingStyleIds, styles) || isDisplayHeadingParagraph(xml, block, styles)) continue;
      candidates.push(block);
      if (textOf(xml, block).trim()) break;
    }
    if (!paragraphUsesHeadingStyle(xml, paragraph, headingStyleIds, styles)
      && !isStructuralOutlineHeading(xml, paragraph, headingStyleIds, styles)
      && !isDisplayHeadingParagraph(xml, paragraph, styles)
      && (isShortOfficialLabel(textOf(xml, paragraph)) || hasConcreteRunTypography(xml, paragraph) || !paragraphStyleId(paragraphPropertiesXml(xml, paragraph)))) {
      candidates.unshift(paragraph);
    }
  } else {
    candidates.push(paragraph);
    if (!hasConcreteRunTypography(xml, paragraph)) {
      const previous = blocks[bodyBlockIndex - 1];
      if (previous?.name === 'w:p' && isSimpleParagraph(previous) && hasConcreteRunTypography(xml, previous)
        && !paragraphUsesHeadingStyle(xml, previous, headingStyleIds, styles)) {
        candidates.unshift(previous);
      }
    }
  }
  for (const candidate of candidates) {
    if (hasConcreteRunTypography(xml, candidate)) return candidate;
  }
  return candidates[0] || paragraph;
}

function replaceParagraphTextInPlace(xml: string, paragraph: XmlElement, text: string): string | undefined {
  if (paragraph.selfClosing || text.includes('\n')) return undefined;
  const textNodes = descendants(paragraph, 'w:t');
  if (!textNodes.length) return undefined;
  let target = textNodes[0];
  let best = -1;
  const runs = descendants(paragraph, 'w:r');
  for (const node of textNodes) {
    const owner = runs.find(item => item.start <= node.start && item.end >= node.end);
    const score = typographyScore(runPropertiesXml(xml, owner), paragraphPropertiesXml(xml, paragraph))
      + (textOf(xml, node).trim() ? 0.2 : 0);
    if (score > best) {
      best = score;
      target = node;
    }
  }
  const replacement = `<w:t xml:space="preserve">${encodeXml(text)}</w:t>`;
  const edits: Array<{ start: number; end: number; value: string }> = [{ start: target.start, end: target.end, value: replacement }];
  for (const node of textNodes) {
    if (node === target) continue;
    edits.push({ start: node.start, end: node.end, value: '<w:t xml:space="preserve"></w:t>' });
  }
  edits.sort((a, b) => b.start - a.start);
  let slice = xml.slice(paragraph.start, paragraph.end);
  const origin = paragraph.start;
  for (const edit of edits) {
    slice = slice.slice(0, edit.start - origin) + edit.value + slice.slice(edit.end - origin);
  }
  return slice;
}

function paragraphXmlWithText(xml: string, paragraph: XmlElement, text: string, styleParagraph: XmlElement = paragraph, separateParagraphs = false, typographyPalette?: OfficialTypographyPalette, styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>): string {
  if (typographyPalette) {
    const applied = applyTypographyToParagraphXml(xml, paragraph, text, styleParagraph, separateParagraphs, typographyPalette, styles);
    if (applied) return applied;
  }
  if (!separateParagraphs && styleParagraph === paragraph) {
    const inPlace = replaceParagraphTextInPlace(xml, paragraph, text);
    if (inPlace) return inPlace;
  }
  const typography = bestTypographyXml(xml, styleParagraph, styles);
  const originalPpr = paragraphPropertiesXml(xml, paragraph);
  const pPrXml = separateParagraphs ? typography.pPrXml : preserveStructuralParagraphProperties(originalPpr, typography.pPrXml);
  const runPropertiesXmlValue = typography.rPrXml;
  const closingTag = paragraph.selfClosing ? `</${paragraph.name}>` : xml.slice(paragraph.closeStart, paragraph.end);
  const lines = text.split('\n');
  const renderLine = (line: string) => {
    const run = `<w:r>${runPropertiesXmlValue}<w:t xml:space="preserve">${encodeXml(line)}</w:t></w:r>`;
    return `${openTag(xml, paragraph)}${pPrXml}${run}${closingTag}`;
  };
  if (separateParagraphs) return lines.map(renderLine).join('');
  const inPlace = replaceParagraphTextInPlace(xml, paragraph, text);
  if (inPlace && descendants(paragraph, 'w:sectPr').length) return inPlace;
  const runs = lines.map((line, index) => {
    const breakXml = index ? '<w:br/>' : '';
    return `<w:r>${runPropertiesXmlValue}${breakXml}<w:t xml:space="preserve">${encodeXml(line)}</w:t></w:r>`;
  }).join('');
  return `${openTag(xml, paragraph)}${pPrXml}${runs}${closingTag}`;
}

export function normalizeTemplateTitle(value: string): string {
  return String(value || '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/^第[一二三四五六七八九十百千万零〇]+[章节篇部]/u, '')
    .replace(/^[一二三四五六七八九十百千万零〇]+[、.．]/u, '')
    .replace(/^[第]?\d+(?:\.\d+)*[章节篇部、.．\s]*/u, '')
    .replace(/[：:。；;，,、（）()【】［］[\]{}]/g, '')
    .toLowerCase();
}

const FIELD_COMMENTARY_PATTERN = /本编号|本名称|严格依照|依照招标|公示信息填列|作为本项目|唯一标识|已确认|应当|详见如下|说明如下|根据招标|填列/;

export function canonicalTemplateTitle(value: string): string {
  let text = normalizeTemplateTitle(value);
  // Require the trailing number so a standalone title such as「技术评审相关附件」is kept.
  text = text.replace(/^(?:[\u4e00-\u9fff]{1,12}相关附件)(?:格式)?[0-9一二三四五六七八九十百千万零〇]+/u, '');
  text = text.replace(/^(?:附件|附表|附录)(?:格式)?[0-9一二三四五六七八九十百千万零〇]*/u, '');
  text = text.replace(/基本情况/gu, '基本信息');
  const strippedFormat = text.replace(/(?:格式|样本|模板)$/u, '');
  if (strippedFormat !== text && /(?:表|清单|书|函|承诺|一览)$/u.test(strippedFormat)) text = strippedFormat;
  return text;
}

export function titlesEquivalent(left: string, right: string): boolean {
  const a = canonicalTemplateTitle(left);
  const b = canonicalTemplateTitle(right);
  return Boolean(a && b && a === b);
}

function titleKeyInSet(title: string, titles: Iterable<string> | undefined): boolean {
  const wanted = normalizeTemplateTitle(title);
  const canon = canonicalTemplateTitle(title);
  for (const candidate of titles || []) {
    const current = String(candidate || '');
    if (!current) continue;
    if (normalizeTemplateTitle(current) === wanted) return true;
    if (canon && titlesEquivalent(current, title)) return true;
  }
  return false;
}

export function isAllowedOfficialTitle(title: string, allowed?: Set<string>, fixed?: Set<string>): boolean {
  if (!allowed) return true;
  return titleKeyInSet(title, allowed) || titleKeyInSet(title, fixed);
}

/** Match common aliases used for the official bid-file-format section. */
export function formatHeadingTitlesEquivalent(left: string, right: string): boolean {
  const a = canonicalTemplateTitle(left);
  const b = canonicalTemplateTitle(right);
  if (!a || !b) return false;
  if (a === b || titlesEquivalent(left, right)) return true;
  const family = (value: string): string => {
    if (/(?:投标|响应)文件(?:组成及格式|组成|格式|编制说明|编制要求)$/.test(value)) return 'official-bid-format';
    if (/技术文件(?:组成及格式|组成|格式|编制说明|编制要求)$/.test(value)) return 'technical-bid-format';
    if (/商务文件(?:组成及格式|组成|格式|编制说明|编制要求)$/.test(value)) return 'business-bid-format';
    if (/报价文件(?:组成及格式|组成|格式|编制说明|编制要求)$/.test(value)) return 'pricing-bid-format';
    return '';
  };
  const leftFamily = family(a);
  const rightFamily = family(b);
  return Boolean(leftFamily && leftFamily === rightFamily);
}

export function isShortOfficialLabel(value: string): boolean {
  const raw = String(value || '').replace(/\s+/g, '').trim();
  if (!raw) return false;
  const stripped = raw.replace(/[：:]+$/u, '');
  const key = normalizeFieldLabel(stripped);
  if (!key || key.length < 2 || key.length > 20) return false;
  if (/[×xX＊*]{2,}/.test(raw)) return false;
  if (/(?:表|清单|目录|说明|方案|要求|承诺|投标文件|响应文件|技术标|商务标)$/u.test(stripped)) return false;
  if (/[：:]$/u.test(raw)) return true;
  return /^(?:项目名称|项目编号|投标编号|招标编号|采购编号|合同编号|份号|密级|册数|投标人|投标人名称|招标人|招标人名称|采购人|采购人名称|招标代理机构|招标代理机构名称|代理机构)$/u.test(key);
}

export interface OfficialRunTypography {
  ascii: string;
  eastAsia: string;
  hAnsi: string;
  size: number;
}

export interface OfficialParagraphLayout {
  jc?: string;
  spacing?: Record<string, string>;
  ind?: Record<string, string>;
}

export interface OfficialHeadingTypography extends OfficialRunTypography {
  level: number;
  layout: OfficialParagraphLayout;
  styleId?: string;
}

export interface OfficialTypographyPalette {
  body: OfficialRunTypography & { layout: OfficialParagraphLayout };
  headings: OfficialHeadingTypography[];
  tableHeader: OfficialRunTypography;
  tableData: OfficialRunTypography;
  bodyStyleId?: string;
}

export type OfficialTypographyRole = 'body' | 'heading' | 'field' | 'table-header' | 'table-data' | 'special';

const WESTERN_DEFAULT_FONT = /^(?:Garamond|Calibri|Cambria|Times New Roman|Arial|Courier New|Georgia|Tahoma|Verdana)$/i;

function isWesternDefaultFont(value: string | undefined): boolean {
  return WESTERN_DEFAULT_FONT.test(String(value || '').trim());
}

function typographyFontName(rPrXml: string): { ascii?: string; eastAsia?: string; hAnsi?: string } {
  return {
    ascii: rPrXml.match(/\bw:ascii="([^"]+)"/)?.[1],
    eastAsia: rPrXml.match(/\bw:eastAsia="([^"]+)"/)?.[1],
    hAnsi: rPrXml.match(/\bw:hAnsi="([^"]+)"/)?.[1],
  };
}

function typographySize(rPrXml: string, pPrXml = ''): number {
  return Number((rPrXml.match(/<w:sz\b[^>]*w:val="(\d+)"/) || pPrXml.match(/<w:sz\b[^>]*w:val="(\d+)"/) || [])[1] || 0);
}

function cjkFontFrom(rPrXml: string, fallback?: string): string | undefined {
  const fonts = typographyFontName(rPrXml);
  if (isCjkFontName(fonts.eastAsia)) return fonts.eastAsia;
  if (isCjkFontName(fonts.ascii)) return fonts.ascii;
  if (isCjkFontName(fonts.hAnsi)) return fonts.hAnsi;
  return fallback;
}

function runTypographyFromXml(rPrXml: string, pPrXml = '', fallback?: OfficialRunTypography): OfficialRunTypography | undefined {
  const font = cjkFontFrom(rPrXml) || cjkFontFrom(pPrXml) || fallback?.eastAsia;
  const size = typographySize(rPrXml, pPrXml) || fallback?.size || 0;
  if (!font && !size) return undefined;
  const names = typographyFontName(rPrXml);
  const chosen = font || '宋体';
  const ascii = (names.ascii && !isWesternDefaultFont(names.ascii)) ? names.ascii : chosen;
  return {
    ascii,
    eastAsia: font || chosen,
    hAnsi: (names.hAnsi && !isWesternDefaultFont(names.hAnsi)) ? names.hAnsi : ascii,
    size: size || fallback?.size || 24,
  };
}

function layoutFromPpr(pPrXml: string): OfficialParagraphLayout {
  const layout: OfficialParagraphLayout = {};
  const jc = pPrXml.match(/<w:jc\b[^>]*w:val="([^"]+)"/)?.[1];
  if (jc) layout.jc = jc;
  const spacing = pPrXml.match(/<w:spacing\b([^>]*?)\s*\/>|<w:spacing\b([^>]*?)>/);
  const spacingAttrs = spacing?.[1] || spacing?.[2] || '';
  if (spacingAttrs) {
    const box: Record<string, string> = {};
    for (const match of spacingAttrs.matchAll(/w:(line|lineRule|before|after|beforeLines|afterLines)="([^"]+)"/g)) {
      box[match[1]] = match[2];
    }
    if (Object.keys(box).length) layout.spacing = box;
  }
  const ind = pPrXml.match(/<w:ind\b([^>]*?)\s*\/>|<w:ind\b([^>]*?)>/);
  const indAttrs = ind?.[1] || ind?.[2] || '';
  if (indAttrs) {
    const box: Record<string, string> = {};
    for (const match of indAttrs.matchAll(/w:(firstLine|firstLineChars|left|leftChars|right|rightChars|hanging|hangingChars)="([^"]+)"/g)) {
      box[match[1]] = match[2];
    }
    if (Object.keys(box).length) layout.ind = box;
  }
  return layout;
}

function paragraphStyleId(pPrXml: string): string | undefined {
  return pPrXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1];
}

function headingStyleIdsFromPalette(palette: OfficialTypographyPalette): Set<string> {
  return new Set(palette.headings.map((item) => item.styleId).filter((item): item is string => Boolean(item)));
}

function paragraphUsesHeadingStyle(xml: string, paragraph: XmlElement, headingStyleIds?: Set<string>, styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>): boolean {
  if (isDisplayHeadingParagraph(xml, paragraph, styles)) return true;
  const styleId = paragraphStyleId(paragraphPropertiesXml(xml, paragraph));
  return Boolean(styleId && headingStyleIds?.has(styleId));
}

function hasConcreteRunTypography(xml: string, paragraph: XmlElement): boolean {
  const typography = bestTypographyXml(xml, paragraph);
  const blob = `${typography.rPrXml}${typography.pPrXml}`;
  return typographyScore(typography.rPrXml, typography.pPrXml) >= 4
    && /w:(?:ascii|hAnsi|eastAsia|cs)="[^"]+"/.test(blob);
}

function sanitizeBodyParagraphProperties(pPrXml: string, palette: OfficialTypographyPalette): string {
  const headingIds = headingStyleIdsFromPalette(palette);
  const styleId = paragraphStyleId(pPrXml);
  const headingStyle = Boolean(styleId && headingIds.has(styleId)) || /<w:outlineLvl\b/.test(pPrXml);
  if (!headingStyle) return pPrXml || (palette.bodyStyleId ? `<w:pPr><w:pStyle w:val="${encodeXml(palette.bodyStyleId)}"/></w:pPr>` : pPrXml);
  let next = pPrXml || '<w:pPr></w:pPr>';
  next = next.replace(/<w:pStyle\b[^>]*?\/>|<w:pStyle\b[\s\S]*?<\/w:pStyle>/g, '');
  next = next.replace(/<w:outlineLvl\b[^>]*?\/>|<w:outlineLvl\b[\s\S]*?<\/w:outlineLvl>/g, '');
  if (palette.bodyStyleId) {
    next = next.replace(/<w:pPr\b[^>]*>/, (open) => `${open}<w:pStyle w:val="${encodeXml(palette.bodyStyleId!)}"/>`);
  }
  return next;
}

function officialRunPropertiesXml(typo: OfficialRunTypography): string {
  const ascii = encodeXml(typo.ascii || typo.eastAsia || '宋体');
  const eastAsia = encodeXml(typo.eastAsia || typo.ascii || '宋体');
  const hAnsi = encodeXml(typo.hAnsi || typo.ascii || typo.eastAsia || '宋体');
  return `<w:rPr><w:rFonts w:ascii="${ascii}" w:hAnsi="${hAnsi}" w:eastAsia="${eastAsia}" w:hint="eastAsia"/><w:sz w:val="${typo.size}"/><w:szCs w:val="${typo.size}"/></w:rPr>`;
}

function officialParagraphPropertiesXml(layout: OfficialParagraphLayout, existingPprXml = ''): string {
  const open = existingPprXml && /<w:pPr\b/.test(existingPprXml)
    ? existingPprXml.replace(/<\/w:pPr>\s*$/, '')
    : '<w:pPr>';
  let next = open;
  const replaceOrAppend = (tag: string, xml: string) => {
    const pattern = new RegExp(`<w:${tag}\\b[^>]*?/>|<w:${tag}\\b[\\s\\S]*?</w:${tag}>`);
    if (pattern.test(next)) next = next.replace(pattern, xml);
    else next += xml;
  };
  if (layout.jc) replaceOrAppend('jc', `<w:jc w:val="${encodeXml(layout.jc)}"/>`);
  if (layout.spacing && Object.keys(layout.spacing).length) {
    const attrs = Object.entries(layout.spacing).map(([key, value]) => `w:${key}="${encodeXml(value)}"`).join(' ');
    replaceOrAppend('spacing', `<w:spacing ${attrs}/>`);
  }
  if (layout.ind && Object.keys(layout.ind).length) {
    const attrs = Object.entries(layout.ind).map(([key, value]) => `w:${key}="${encodeXml(value)}"`).join(' ');
    replaceOrAppend('ind', `<w:ind ${attrs}/>`);
  }
  return next.endsWith('</w:pPr>') ? next : `${next}</w:pPr>`;
}

function mergeRunProperties(rPrXml: string, typo: OfficialRunTypography, mode: 'lock' | 'complete'): string {
  const existing = rPrXml || '<w:rPr></w:rPr>';
  const fonts = typographyFontName(existing);
  const size = typographySize(existing);
  const existingCjk = cjkFontFrom(existing);
  const western = isWesternDefaultFont(fonts.ascii) || isWesternDefaultFont(fonts.hAnsi);
  const incomplete = !rPrXml || !existingCjk || !fonts.eastAsia || !size || western;
  if (mode === 'complete' && existingCjk && size && !western) {
    return ensureEastAsiaFont(existing);
  }
  let next = existing.includes('</w:rPr>') ? existing.replace(/<\/w:rPr>\s*$/, '') : existing.replace(/\/>\s*$/, '>');
  if (!/<w:rPr\b/.test(next)) next = '<w:rPr>';
  const shouldLockFonts = mode === 'lock' || incomplete;
  if (shouldLockFonts) {
    const fontXml = `<w:rFonts w:ascii="${encodeXml(typo.ascii)}" w:hAnsi="${encodeXml(typo.hAnsi || typo.ascii)}" w:eastAsia="${encodeXml(typo.eastAsia)}" w:hint="eastAsia"/>`;
    if (/<w:rFonts\b/.test(next)) next = next.replace(/<w:rFonts\b[^>]*?\/>|<w:rFonts\b[\s\S]*?<\/w:rFonts>/, fontXml);
    else next += fontXml;
    const sz = String(size && mode === 'complete' && !western ? size : typo.size);
    const szXml = `<w:sz w:val="${sz}"/>`;
    const szCsXml = `<w:szCs w:val="${sz}"/>`;
    if (/<w:sz\b/.test(next)) next = next.replace(/<w:sz\b[^>]*?\/>|<w:sz\b[\s\S]*?<\/w:sz>/, szXml);
    else next += szXml;
    if (/<w:szCs\b/.test(next)) next = next.replace(/<w:szCs\b[^>]*?\/>|<w:szCs\b[\s\S]*?<\/w:szCs>/, szCsXml);
    else next += szCsXml;
  }
  return next.endsWith('</w:rPr>') ? next : `${next}</w:rPr>`;
}

interface ResolvedStyleTypography {
  styleId: string;
  name: string;
  headingLevel?: number;
  rPrXml: string;
  pPrXml: string;
}

function headingLevelFromStyleName(name: string): number | undefined {
  const western = String(name || '').match(/^heading\s*(\d+)$/i);
  if (western) return Number(western[1]);
  const digit = String(name || '').match(/^标题\s*(\d+)$/u);
  if (digit) return Number(digit[1]);
  const cn = String(name || '').match(/^标题\s*([一二三四五六七八九])$/u);
  if (!cn) return undefined;
  return '一二三四五六七八九'.indexOf(cn[1]) + 1;
}

function parseDocumentStyles(stylesXml: string | undefined): ResolvedStyleTypography[] {
  if (!stylesXml) return [];
  const tree = parseXmlTree(stylesXml);
  const raw: Array<{ styleId: string; name: string; basedOn?: string; type?: string; rPrXml: string; pPrXml: string }> = [];
  for (const style of descendants(tree, 'w:style')) {
    const open = stylesXml.slice(style.start, style.openEnd);
    const type = attr(open, 'type') || '';
    if (type && type !== 'paragraph') continue;
    const styleId = attr(open, 'styleId') || '';
    if (!styleId) continue;
    const nameEl = style.children.find((child) => child.name === 'w:name');
    const name = nameEl ? (attr(stylesXml.slice(nameEl.start, nameEl.openEnd), 'val') || styleId) : styleId;
    const based = style.children.find((child) => child.name === 'w:basedOn');
    const pPr = style.children.find((child) => child.name === 'w:pPr');
    const rPr = style.children.find((child) => child.name === 'w:rPr');
    raw.push({
      styleId,
      name,
      type,
      basedOn: based ? attr(stylesXml.slice(based.start, based.openEnd), 'val') : undefined,
      pPrXml: pPr ? stylesXml.slice(pPr.start, pPr.end) : '',
      rPrXml: rPr ? stylesXml.slice(rPr.start, rPr.end) : '',
    });
  }
  const byId = new Map(raw.map((item) => [item.styleId, item]));
  const resolve = (styleId: string, seen: Set<string> = new Set()): { rPrXml: string; pPrXml: string } => {
    const item = byId.get(styleId);
    if (!item || seen.has(styleId)) return { rPrXml: '', pPrXml: '' };
    seen.add(styleId);
    const base = item.basedOn ? resolve(item.basedOn, seen) : { rPrXml: '', pPrXml: '' };
    let rPrXml = item.rPrXml || base.rPrXml;
    if (item.rPrXml && !typographySize(item.rPrXml) && typographySize(base.rPrXml)) {
      const sz = typographySize(base.rPrXml);
      rPrXml = /<\/w:rPr>\s*$/.test(item.rPrXml)
        ? item.rPrXml.replace(/<\/w:rPr>\s*$/, `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`)
        : `${item.rPrXml}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`;
    }
    return {
      rPrXml,
      pPrXml: item.pPrXml || base.pPrXml,
    };
  };
  return raw.map((item) => {
    const resolved = resolve(item.styleId);
    return {
      styleId: item.styleId,
      name: item.name,
      headingLevel: headingLevelFromStyleName(item.name),
      rPrXml: resolved.rPrXml,
      pPrXml: resolved.pPrXml,
    };
  });
}

function defaultBodyTypography(styles: ResolvedStyleTypography[]): OfficialRunTypography & { layout: OfficialParagraphLayout } {
  const normal = styles.find((item) => /^(?:Normal|正常|正文)$/i.test(item.name)) || styles.find((item) => item.styleId === '1');
  const eastAsia = cjkFontFrom(normal?.rPrXml || '') || '宋体';
  const size = typographySize(normal?.rPrXml || '') || 24;
  return {
    ascii: eastAsia,
    eastAsia,
    hAnsi: eastAsia,
    size,
    layout: {},
  };
}

function mostCommonKey<T>(items: T[], keyOf: (item: T) => string): T | undefined {
  const counts = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const key = keyOf(item);
    if (!key) continue;
    const current = counts.get(key);
    if (current) current.count += 1;
    else counts.set(key, { item, count: 1 });
  }
  let best: { item: T; count: number } | undefined;
  for (const value of counts.values()) {
    if (!best || value.count > best.count) best = value;
  }
  return best?.item;
}

export function extractOfficialTypographyPalette(
  xml: string,
  blocks: XmlElement[],
  startBlockIndex = 0,
  stylesXml?: string,
): OfficialTypographyPalette {
  const styles = parseDocumentStyles(stylesXml);
  const fallback = defaultBodyTypography(styles);
  const normalStyle = styles.find((item) => /^(?:Normal|正常|正文)$/i.test(item.name)) || styles.find((item) => item.styleId === '1');
  const bodyRuns: OfficialRunTypography[] = [];
  const bodyLayouts: OfficialParagraphLayout[] = [];
  const headingSamples: Array<{ typo: OfficialRunTypography; layout: OfficialParagraphLayout; styleId?: string; level?: number }> = [];
  const tableHeaderRuns: OfficialRunTypography[] = [];
  const tableDataRuns: OfficialRunTypography[] = [];
  const start = Math.max(0, startBlockIndex);

  const collectParagraph = (paragraph: XmlElement, inTable: boolean, tableRowIndex = 0, tableHeader = false) => {
    const typography = bestTypographyXml(xml, paragraph, styles);
    const typo = runTypographyFromXml(typography.rPrXml, typography.pPrXml, fallback);
    const layout = layoutFromPpr(typography.pPrXml);
    const text = textOf(xml, paragraph).trim();
    const styleId = paragraphStyleId(typography.pPrXml);
    const style = styles.find((item) => item.styleId === styleId);
    if (inTable && typo) {
      if (tableHeader || tableRowIndex === 0) tableHeaderRuns.push(typo);
      else tableDataRuns.push(typo);
      return;
    }
    const display = isDisplayHeadingParagraph(xml, paragraph, styles) || isOfficialDisplayFont(typo?.eastAsia || typo?.ascii) || (layout.jc === 'center' && (typo?.size || 0) >= 28);
    if (style?.headingLevel || display) {
      if (typo) headingSamples.push({ typo, layout, styleId, level: style?.headingLevel });
      return;
    }
    if (!typo || !text) return;
    if (isShortOfficialLabel(text) && typo.size >= 28) return;
    if (text.length >= 12) {
      bodyRuns.push(typo);
      if (text.length >= 20) bodyLayouts.push(layout);
    }
  };

  for (let index = start; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name === 'w:p') {
      collectParagraph(block, false);
      continue;
    }
    if (block.name !== 'w:tbl') continue;
    const rows = block.children.filter((child) => child.name === 'w:tr');
    const firstCells = rows[0]?.children.filter((child) => child.name === 'w:tc').map((cell) => textOf(xml, cell).trim()) || [];
    const officialHeader = firstCells.some((cell) => /序号|审查项目|评分项目|评分标准/.test(cell));
    rows.forEach((row, rowIndex) => {
      for (const cell of row.children.filter((child) => child.name === 'w:tc')) {
        for (const paragraph of cell.children.filter((child) => child.name === 'w:p')) {
          collectParagraph(paragraph, true, rowIndex, officialHeader && rowIndex === 0);
        }
      }
    });
  }

  const commonBody = mostCommonKey(bodyRuns, (item) => `${item.eastAsia}|${item.ascii}|${item.size}`) || fallback;
  const commonSize = mostCommonKey(bodyRuns.filter((item) => item.size), (item) => String(item.size))?.size || fallback.size;
  const bodyFont = commonBody.eastAsia || commonBody.ascii || fallback.eastAsia;
  const commonLayout = mostCommonKey(bodyLayouts, (item) => JSON.stringify({
    jc: item.jc || '',
    firstLine: item.ind?.firstLine || item.ind?.firstLineChars || '',
    line: item.spacing?.line || '',
    lineRule: item.spacing?.lineRule || '',
  })) || {};

  const headings: OfficialHeadingTypography[] = [];
  const styleHeadings = styles.filter((item) => item.headingLevel);
  for (const style of styleHeadings) {
    const typo = runTypographyFromXml(style.rPrXml, style.pPrXml, fallback);
    const samples = headingSamples.filter((item) => item.styleId === style.styleId || item.level === style.headingLevel);
    const sampled = mostCommonKey(samples.map((item) => item.typo), (item) => `${item.eastAsia}|${item.size}`);
    const layout = mostCommonKey(samples.map((item) => item.layout), (item) => JSON.stringify(item)) || layoutFromPpr(style.pPrXml);
    const resolved: OfficialHeadingTypography = {
      level: style.headingLevel!,
      ascii: sampled?.ascii || typo?.ascii || bodyFont,
      eastAsia: sampled?.eastAsia || typo?.eastAsia || bodyFont,
      hAnsi: sampled?.hAnsi || typo?.hAnsi || typo?.ascii || bodyFont,
      size: sampled?.size || typo?.size || (style.headingLevel === 1 ? 36 : commonSize),
      layout,
      styleId: style.styleId,
    };
    if (isCjkFontName(resolved.eastAsia) || resolved.size) headings.push(resolved);
  }
  const visual = headingSamples.filter((item) => !item.level && item.typo.size >= 28);
  const visualGroups = new Map<string, { typo: OfficialRunTypography; layout: OfficialParagraphLayout; count: number }>();
  for (const item of visual) {
    const key = `${item.typo.eastAsia}|${item.typo.size}`;
    const current = visualGroups.get(key);
    if (current) current.count += 1;
    else visualGroups.set(key, { typo: item.typo, layout: item.layout, count: 1 });
  }
  const used = new Set(headings.map((item) => `${item.eastAsia}|${item.size}`));
  const extra = [...visualGroups.values()].sort((a, b) => b.typo.size - a.typo.size || b.count - a.count);
  let nextLevel = (headings[headings.length - 1]?.level || 0) + 1;
  for (const group of extra) {
    const key = `${group.typo.eastAsia}|${group.typo.size}`;
    if (used.has(key)) continue;
    headings.push({
      level: nextLevel,
      ascii: group.typo.ascii,
      eastAsia: group.typo.eastAsia,
      hAnsi: group.typo.hAnsi,
      size: group.typo.size,
      layout: group.layout,
    });
    used.add(key);
    nextLevel += 1;
  }
  headings.sort((a, b) => a.level - b.level || b.size - a.size);

  const tableHeader = mostCommonKey(tableHeaderRuns, (item) => `${item.eastAsia}|${item.size}`)
    || headings.find((item) => /黑体/.test(item.eastAsia))
    || { ascii: '黑体', eastAsia: '黑体', hAnsi: '黑体', size: commonSize };
  const tableData = mostCommonKey(tableDataRuns, (item) => `${item.eastAsia}|${item.size}`)
    || { ascii: bodyFont, eastAsia: bodyFont, hAnsi: bodyFont, size: commonSize };

  return {
    body: {
      ascii: bodyFont,
      eastAsia: bodyFont,
      hAnsi: bodyFont,
      size: commonSize,
      layout: commonLayout,
    },
    bodyStyleId: normalStyle?.styleId,
    headings,
    tableHeader: {
      ascii: tableHeader.ascii || tableHeader.eastAsia,
      eastAsia: tableHeader.eastAsia,
      hAnsi: tableHeader.hAnsi || tableHeader.ascii || tableHeader.eastAsia,
      size: tableHeader.size || commonSize,
    },
    tableData: {
      ascii: tableData.ascii || tableData.eastAsia || bodyFont,
      eastAsia: tableData.eastAsia || bodyFont,
      hAnsi: tableData.hAnsi || tableData.ascii || bodyFont,
      size: tableData.size || commonSize,
    },
  };
}

export function extractOfficialTypographyPaletteFromDocx(buffer: Buffer, startBlockIndex?: number): OfficialTypographyPalette {
  const zip = new AdmZip(buffer);
  const xml = documentXml(zip);
  const { blocks } = bodyBlocks(xml);
  const styles = zip.getEntry('word/styles.xml')?.getData().toString('utf8');
  let start = startBlockIndex ?? -1;
  if (start < 0) {
    const heading = blocks.findIndex((block) => block.name === 'w:p' && normalizeTemplateTitle(textOf(xml, block)) === normalizeTemplateTitle('投标文件格式'));
    start = heading >= 0 ? heading : 0;
  }
  return extractOfficialTypographyPalette(xml, blocks, start, styles);
}

function typographyForRole(role: OfficialTypographyRole, palette: OfficialTypographyPalette, heading?: OfficialHeadingTypography): OfficialRunTypography {
  if (role === 'heading' && heading) return heading;
  if (role === 'table-header') return palette.tableHeader;
  if (role === 'table-data') return palette.tableData;
  return palette.body;
}

function matchHeadingTypography(typo: OfficialRunTypography | undefined, palette: OfficialTypographyPalette, styleId?: string): OfficialHeadingTypography | undefined {
  if (styleId) {
    const byStyle = palette.headings.find((item) => item.styleId === styleId);
    if (byStyle) return byStyle;
  }
  if (!typo) return palette.headings[0];
  const exact = palette.headings.find((item) => item.size === typo.size && item.eastAsia === typo.eastAsia);
  if (exact) return exact;
  const bySize = palette.headings.find((item) => item.size === typo.size);
  if (bySize) return bySize;
  return palette.headings.slice().sort((a, b) => Math.abs(a.size - typo.size) - Math.abs(b.size - typo.size))[0];
}

function paragraphTypographyRole(
  xml: string,
  paragraph: XmlElement,
  palette: OfficialTypographyPalette,
  options?: { inTable?: boolean; tableHeader?: boolean; insertAfter?: boolean; sourceText?: string; styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }> },
): { role: OfficialTypographyRole; typography: OfficialRunTypography; layout?: OfficialParagraphLayout; lockLayout?: boolean } {
  const current = bestTypographyXml(xml, paragraph, options?.styles);
  const typo = runTypographyFromXml(current.rPrXml, current.pPrXml, palette.body);
  const layout = layoutFromPpr(current.pPrXml);
  const text = (options?.sourceText ?? textOf(xml, paragraph)).trim();
  const styleId = paragraphStyleId(current.pPrXml);
  const heading = matchHeadingTypography(typo, palette, styleId);
  if (options?.inTable) {
    const role: OfficialTypographyRole = options.tableHeader ? 'table-header' : 'table-data';
    return { role, typography: typographyForRole(role, palette) };
  }
  const specialFont = typo && /楷体|仿宋/.test(typo.eastAsia + typo.ascii) && typo.eastAsia !== palette.body.eastAsia;
  if (specialFont && typo && typo.size && typographyFontName(current.rPrXml).eastAsia) {
    return { role: 'special', typography: typo, layout };
  }
  const display = isDisplayHeadingParagraph(xml, paragraph, options?.styles) || isOfficialDisplayFont(typo?.eastAsia || typo?.ascii) || (layout.jc === 'center' && (typo?.size || 0) >= 28);
  const headingStyle = Boolean(heading && styleId && heading.styleId === styleId);
  if (isStructuralOutlineHeading(xml, paragraph) && !options?.insertAfter) {
    // Keep official outline headings as structure; do not lock them to body 宋体 12pt.
    return { role: 'special', typography: typo || palette.body, layout };
  }
  if ((display || headingStyle) && !options?.insertAfter) {
    return { role: 'heading', typography: typographyForRole('heading', palette, heading), layout: heading?.layout || layout };
  }
  if (isShortOfficialLabel(text) || (typo && typo.eastAsia !== palette.body.eastAsia && typo.size >= 28 && typo.size !== palette.body.size && text.length <= 40)) {
    return { role: 'field', typography: typo || palette.body, layout };
  }
  if (isOfficialDisplayFont(typo?.eastAsia || typo?.ascii) && !options?.insertAfter) {
    return { role: 'special', typography: typo || palette.body, layout };
  }
  const lockLayout = Boolean(options?.insertAfter && (display || headingStyle || !layout.ind && !layout.spacing));
  return {
    role: 'body',
    typography: palette.body,
    layout: lockLayout ? palette.body.layout : (Object.keys(layout).length ? layout : palette.body.layout),
    lockLayout,
  };
}

function applyTypographyToParagraphXml(
  xml: string,
  paragraph: XmlElement,
  text: string,
  styleParagraph: XmlElement,
  separateParagraphs: boolean,
  palette?: OfficialTypographyPalette,
  styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>,
): string {
  if (!palette) {
    return '';
  }
  const roleInfo = paragraphTypographyRole(xml, styleParagraph, palette, {
    insertAfter: separateParagraphs,
    sourceText: textOf(xml, styleParagraph),
    styles,
  });
  const typography = bestTypographyXml(xml, styleParagraph, styles);
  let rPrXml = mergeRunProperties(typography.rPrXml, roleInfo.typography, roleInfo.role === 'body' || roleInfo.lockLayout ? 'lock' : 'complete');
  rPrXml = ensureEastAsiaFont(rPrXml);
  let pPrXml = typography.pPrXml;
  if (separateParagraphs) {
    // Inserted body must never inherit a visual title's 小标宋 / centering, or notes
    // after an official title get painted as headings later.
    rPrXml = officialRunPropertiesXml(palette.body);
    pPrXml = officialParagraphPropertiesXml(palette.body.layout || {}, '<w:pPr></w:pPr>');
    pPrXml = sanitizeBodyParagraphProperties(pPrXml, palette);
  } else if (roleInfo.role === 'body' && roleInfo.lockLayout && roleInfo.layout && Object.keys(roleInfo.layout).length) {
    pPrXml = officialParagraphPropertiesXml(roleInfo.layout, typography.pPrXml);
  }
  if (!separateParagraphs) {
    pPrXml = preserveStructuralParagraphProperties(paragraphPropertiesXml(xml, paragraph), pPrXml);
  }
  if (!separateParagraphs && descendants(paragraph, 'w:sectPr').length) {
    const inPlace = replaceParagraphTextInPlace(xml, paragraph, text);
    if (inPlace) return completeParagraphRunTypography(inPlace, rPrXml);
  }
  if (!separateParagraphs && styleParagraph === paragraph && !roleInfo.lockLayout && roleInfo.role !== 'body') {
    const inPlace = replaceParagraphTextInPlace(xml, paragraph, text);
    if (inPlace) return completeParagraphRunTypography(inPlace, rPrXml);
  }
  if (!separateParagraphs && styleParagraph === paragraph && roleInfo.role === 'body') {
    const inPlace = replaceParagraphTextInPlace(xml, paragraph, text);
    if (inPlace) return completeParagraphRunTypography(inPlace, rPrXml);
  }
  const closingTag = paragraph.selfClosing ? `</${paragraph.name}>` : xml.slice(paragraph.closeStart, paragraph.end);
  const lines = text.split('\n');
  const renderLine = (line: string) => {
    const run = `<w:r>${rPrXml}<w:t xml:space="preserve">${encodeXml(line)}</w:t></w:r>`;
    return `${openTag(xml, paragraph)}${pPrXml}${run}${closingTag}`;
  };
  if (separateParagraphs) return lines.map(renderLine).join('');
  const runs = lines.map((line, index) => {
    const breakXml = index ? '<w:br/>' : '';
    return `<w:r>${rPrXml}${breakXml}<w:t xml:space="preserve">${encodeXml(line)}</w:t></w:r>`;
  }).join('');
  return `${openTag(xml, paragraph)}${pPrXml}${runs}${closingTag}`;
}

function completeParagraphRunTypography(paragraphXml: string, rPrXml: string): string {
  const tree = parseXmlTree(paragraphXml);
  const runs = descendants(tree, 'w:r');
  if (!runs.length) return paragraphXml;
  const edits: Array<{ start: number; end: number; value: string }> = [];
  for (const run of runs) {
    if (!textOf(paragraphXml, run).trim() && descendants(run, 'w:t').length === 0) continue;
    const existing = runPropertiesXml(paragraphXml, run);
    const next = mergeRunProperties(existing, runTypographyFromXml(rPrXml) || {
      ascii: typographyFontName(rPrXml).ascii || '宋体',
      eastAsia: typographyFontName(rPrXml).eastAsia || typographyFontName(rPrXml).ascii || '宋体',
      hAnsi: typographyFontName(rPrXml).hAnsi || typographyFontName(rPrXml).ascii || '宋体',
      size: typographySize(rPrXml) || 24,
    }, 'lock');
    if (existing) edits.push({ start: run.children.find((child) => child.name === 'w:rPr')!.start, end: run.children.find((child) => child.name === 'w:rPr')!.end, value: next });
    else edits.push({ start: run.openEnd, end: run.openEnd, value: next });
  }
  edits.sort((a, b) => b.start - a.start);
  let slice = paragraphXml;
  for (const edit of edits) {
    slice = slice.slice(0, edit.start) + edit.value + slice.slice(edit.end);
  }
  return slice;
}

function applyOfficialTypographyToXml(
  xml: string,
  blocks: XmlElement[],
  startBlockIndex: number,
  endBlockIndex: number,
  palette: OfficialTypographyPalette,
  styles?: Array<{ styleId: string; rPrXml: string; pPrXml: string }>,
): string {
  const edits: TextEdit[] = [];
  const start = Math.max(0, startBlockIndex);
  const end = Math.min(blocks.length - 1, endBlockIndex);
  const visitParagraph = (paragraph: XmlElement, inTable: boolean, tableHeader: boolean) => {
    if (!isSimpleParagraph(paragraph) && !inTable) return;
    if (!inTable && isStructuralOutlineHeading(xml, paragraph, headingStyleIdsFromPalette(palette), styles)) return;
    const roleInfo = paragraphTypographyRole(xml, paragraph, palette, { inTable, tableHeader, styles });
    if (roleInfo.role === 'special') return;
    const typography = bestTypographyXml(xml, paragraph, styles);
    const rPrXml = mergeRunProperties(
      typography.rPrXml,
      roleInfo.typography,
      roleInfo.role === 'body' ? 'lock' : 'complete',
    );
    const runs = descendants(paragraph, 'w:r').filter((run) => textOf(xml, run).trim());
    for (const run of runs) {
      const existing = runPropertiesXml(xml, run);
      const fonts = typographyFontName(existing);
      const effectiveFont = cjkFontFrom(existing) || typographyFontName(typography.rPrXml).eastAsia || typographyFontName(typography.rPrXml).ascii;
      const runHasDirectFont = Boolean(cjkFontFrom(existing) || fonts.ascii || fonts.hAnsi);
      if (!inTable && !runHasDirectFont && isOfficialDisplayFont(effectiveFont)) continue;
      if (isOfficialDisplayFont(cjkFontFrom(existing) || fonts.eastAsia) && roleInfo.role !== 'body') continue;
      const size = typographySize(existing);
      const needs = !existing || !fonts.eastAsia || !size || isWesternDefaultFont(fonts.ascii) || isWesternDefaultFont(fonts.hAnsi)
        || (roleInfo.role === 'body' && cjkFontFrom(existing) && cjkFontFrom(existing) !== roleInfo.typography.eastAsia && isWesternDefaultFont(fonts.ascii || 'Garamond'));
      const bodyMixed = roleInfo.role === 'body' && (isWesternDefaultFont(fonts.ascii) || isWesternDefaultFont(fonts.hAnsi) || !fonts.eastAsia);
      if (!needs && !bodyMixed && roleInfo.role !== 'body') continue;
      if (roleInfo.role !== 'body' && existing && cjkFontFrom(existing) && size && !isWesternDefaultFont(fonts.ascii)) {
        if (fonts.eastAsia) continue;
        const completed = ensureEastAsiaFont(existing);
        if (completed !== existing) {
          const rPr = run.children.find((child) => child.name === 'w:rPr');
          if (rPr) edits.push({ start: rPr.start, end: rPr.end, value: completed });
        }
        continue;
      }
      const next = mergeRunProperties(existing, roleInfo.typography, roleInfo.role === 'body' ? 'lock' : 'complete');
      const rPr = run.children.find((child) => child.name === 'w:rPr');
      if (rPr) edits.push({ start: rPr.start, end: rPr.end, value: next });
      else edits.push({ start: run.openEnd, end: run.openEnd, value: next });
    }
    if (roleInfo.role === 'body' && roleInfo.lockLayout && roleInfo.layout && Object.keys(roleInfo.layout).length) {
      const pPr = paragraph.children.find((child) => child.name === 'w:pPr');
      const nextPpr = officialParagraphPropertiesXml(roleInfo.layout, typography.pPrXml);
      if (pPr) edits.push({ start: pPr.start, end: pPr.end, value: nextPpr });
      else edits.push({ start: paragraph.openEnd, end: paragraph.openEnd, value: nextPpr });
    }
  };

  for (let index = start; index <= end; index += 1) {
    const block = blocks[index];
    if (block.name === 'w:p') {
      visitParagraph(block, false, false);
      continue;
    }
    if (block.name !== 'w:tbl') continue;
    const rows = block.children.filter((child) => child.name === 'w:tr');
    const firstCells = rows[0]?.children.filter((child) => child.name === 'w:tc').map((cell) => textOf(xml, cell).trim()) || [];
    const officialHeader = firstCells.some((cell) => /序号|审查项目|评分项目|评分标准/.test(cell));
    rows.forEach((row, rowIndex) => {
      for (const cell of row.children.filter((child) => child.name === 'w:tc')) {
        for (const paragraph of cell.children.filter((child) => child.name === 'w:p')) {
          visitParagraph(paragraph, true, officialHeader && rowIndex === 0);
        }
      }
    });
  }
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = xml;
  let previousStart = Number.POSITIVE_INFINITY;
  for (const edit of edits) {
    if (edit.end > previousStart) continue;
    output = output.slice(0, edit.start) + edit.value + output.slice(edit.end);
    previousStart = edit.start;
  }
  return output;
}

export function isShortPlaceholderText(value: string): boolean {
  const normalized = String(value || '').replace(/\s+/g, '');
  if (!normalized) return false;
  if (isLabeledPlaceholderText(value)) return false;
  if (/[×xX＊*]{2,}/.test(normalized) && normalized.length <= 24) return true;
  return /^(?:第[×xX＊*]+册|共[×xX＊*]+册|20[×xX]{2}年.*)$/u.test(normalized);
}

export function isBarePlaceholderText(value: string): boolean {
  const normalized = String(value || '').replace(/\s+/g, '');
  return !normalized || /^(?:[×xX＊*＿_]{2,}|-{3,}|\.{3,}|20[×xX]{2}年[×xX]{2}月[×xX]{2}日|（(?:填写|填报|签字|盖章)[^）]*）|\((?:填写|填报|签字|盖章)[^)]*\))$/u.test(normalized);
}

function labeledPlaceholderParts(value: string): { prefix: string; label: string; rest: string } | undefined {
  const raw = String(value || '');
  const match = raw.match(/^(\s*([^：:\n]{1,40}?)[：:])([\s\S]*)$/u);
  if (!match) return undefined;
  const prefix = match[1];
  const label = String(match[2] || '').replace(/\s+/g, '');
  const rest = match[3];
  if (!label || label.length < 2 || label.length > 20) return undefined;
  if (/[。！？，,；;]/.test(prefix)) return undefined;
  if (!String(rest || '').replace(/\s+/g, '')) return undefined;
  if (!isBarePlaceholderText(rest)) return undefined;
  return { prefix, label, rest };
}

export function isLabeledPlaceholderText(value: string): boolean {
  return Boolean(labeledPlaceholderParts(value));
}

function isDatePlaceholderText(value: string): boolean {
  const normalized = String(value || '').replace(/\s+/g, '');
  return /^20[×xX]{2}年[×xX]{2}月[×xX]{2}日$/.test(normalized);
}

function isDateLikeLabel(value: string): boolean {
  const key = normalizeFieldLabel(value);
  return /(?:^日期$|签署日期|签字日期|落款日期|年月日)/u.test(key);
}

/** A following paragraph may be overwritten by the previous label only when it is a bare value slot, not another labeled field. */
function isReusableValueSlot(labelText: string, slotText: string): boolean {
  if (isLabeledPlaceholderText(slotText)) return false;
  if (isDatePlaceholderText(slotText)) return isDateLikeLabel(labelText);
  return isBarePlaceholderText(slotText) || isShortPlaceholderText(slotText);
}

function sanitizeOfficialDateValue(value: string, originalRest: string): string | undefined {
  const compact = String(value || '').replace(/\s+/g, '');
  if (!compact) return undefined;
  if (/^\d{4}年\d{1,2}月\d{1,2}日/.test(compact)) return String(value).trim();
  const year = compact.match(/^(\d{4})年/)?.[1];
  const broken = /待补充：?[月日]/.test(value) || /\d{4}年[_×xX＊*\\]+月/.test(compact) || /\d{4}年_*月_*日/.test(compact);
  if ((broken || /^\d{4}年?$/.test(compact)) && year && isDatePlaceholderText(originalRest)) {
    return `${year}年××月××日`;
  }
  if (broken || /待补充/.test(value)) return undefined;
  return String(value).trim();
}

function fillLabeledPlaceholderLine(text: string, values: FixedFieldValueMap): string | undefined {
  const parts = labeledPlaceholderParts(text);
  if (!parts) return undefined;
  const value = fieldValueForLabel(parts.prefix, values) || fieldValueForLabel(parts.label, values);
  if (!value) return undefined;
  const usable = isDateLikeLabel(parts.label) || isDateLikeLabel(parts.prefix)
    ? sanitizeOfficialDateValue(value, parts.rest)
    : value;
  if (!usable) return undefined;
  const next = `${parts.prefix}${usable}`;
  return next === text ? undefined : next;
}

function isCommentaryProse(value: string): boolean {
  const text = String(value || '').replace(/\s+/g, '');
  if (!text) return false;
  if (FIELD_COMMENTARY_PATTERN.test(text)) return true;
  if (/应由|不得|不可|请填|亲笔|打印件代替|手工补全/.test(text)) return true;
  if (text.length > 80) return true;
  if ((text.match(/[。！？]/g) || []).length >= 1 && text.length > 20) return true;
  return false;
}

/** Keep only the official short fact; drop generated commentary that may follow it. */
export function extractBareFact(label: string, raw: string): string | undefined {
  const text = stripKnowledgeImageMarkdown(String(raw || '').replace(/\r\n?/g, '\n')).trim();
  if (!text) return undefined;
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return undefined;
  if (lines.length >= 2 && lines.every((line) => line === lines[0]) && !isCommentaryProse(lines[0])) {
    return lines[0];
  }
  const firstLine = lines[0];
  const labelKey = normalizeFieldLabel(label);
  if (labelKey.includes('编号') || /(?:代号|代码)$/u.test(labelKey)) {
    const match = text.match(/([A-Za-z][A-Za-z0-9._-]{3,31})/);
    if (match && text.trimStart().startsWith(match[1])) return match[1];
  }
  const cut = firstLine.match(/^(.{1,80}?)[。．](.*)$/u);
  if (cut && (FIELD_COMMENTARY_PATTERN.test(cut[2]) || isCommentaryProse(cut[2]))) {
    const head = cut[1].trim();
    if (head && !isCommentaryProse(head)) return head;
  }
  if (lines.length > 1 && firstLine.length <= 80 && !isCommentaryProse(firstLine) && isCommentaryProse(lines.slice(1).join(''))) {
    return firstLine;
  }
  if (isCommentaryProse(text) || text.length > 80) return undefined;
  return firstLine;
}

export function extractKnownTenderFact(label: string, raw: string): string | undefined {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const key = normalizeFieldLabel(label);
  if (/(?:完成时限|交货时间|交付时间|交货期|完成期限)/u.test(key) || /完成时限|交货|交付/u.test(label)) {
    const preferred = text.match(/(\d{4}年\d{1,2}月\d{1,2}日?前完成系统交付及试运行)/);
    if (preferred) return preferred[1];
    const match = text.match(/(\d{4}年\d{1,2}月\d{1,2}日?前[^。；;]{0,40}(?:完成|交付|交货|运抵)[^。；;]{0,24})/);
    if (match) return match[1].trim();
  }
  if (/(?:质量保证期|质保期)/u.test(key) || /质量保证期|质保/u.test(label)) {
    const years = text.match(/不少于\s*(\d+)\s*年质保/);
    if (years) {
      return /验收合格/.test(text) ? `验收合格后不少于${years[1]}年质保` : `不少于${years[1]}年质保`;
    }
  }
  if (/投标有效期/u.test(key) || /投标有效期/u.test(label)) {
    const match = text.match(/(\d+)\s*日(?:内有效|内)/);
    if (match) {
      return /自投标截止/.test(text) ? `自投标截止时间起${match[1]}日内有效` : `${match[1]}日内有效`;
    }
  }
  return undefined;
}

/** Pull unique official facts (buyer, agent, deadline, warranty) from tender or already-generated text. */
export function extractOfficialFactsFromCorpus(text: string): FixedFieldValueMap {
  const raw = String(text || '');
  const result: FixedFieldValueMap = {};
  const assign = (label: string, value: string | undefined) => {
    const key = normalizeFieldLabel(label);
    const cleaned = String(value || '').replace(/\s+/g, ' ').trim();
    if (!key || !cleaned || result[key]) return;
    if (isCommentaryProse(cleaned) && !extractKnownTenderFact(label, cleaned)) return;
    result[key] = extractKnownTenderFact(label, cleaned) || extractBareFact(label, cleaned) || cleaned;
  };

  const explicit = [
    ['招标人', /(?:招标人|采购人)\s*[：:]\s*([^\s，,。；;\n]{1,40})/u],
    ['采购人', /(?:招标人|采购人)\s*[：:]\s*([^\s，,。；;\n]{1,40})/u],
    ['招标代理机构', /(?:招标代理机构|代理机构)\s*[：:]\s*([^\s，,。；;\n]{2,60})/u],
  ] as const;
  for (const [label, pattern] of explicit) {
    const match = raw.match(pattern);
    if (match) assign(label, match[1]);
  }

  const addressed = raw.match(/致\s*([^及\n，,。；;]{1,30}?)\s*及\s*([^：:\n]{2,60}?(?:有限公司|公司))/u);
  if (addressed) {
    assign('招标人', addressed[1]);
    assign('采购人', addressed[1]);
    assign('招标代理机构', addressed[2]);
  }

  assign('完成时限', extractKnownTenderFact('完成时限', raw));
  assign('质量保证期', extractKnownTenderFact('质量保证期', raw));
  assign('投标有效期', extractKnownTenderFact('投标有效期', raw));
  return result;
}

const CROSS_PLACEHOLDER = '[×xX＊*Ｘｘ]{2,}';

function officialResponseFact(paragraph: string, values: FixedFieldValueMap): string | undefined {
  if (/完成时限|交货|交付/u.test(paragraph)) return fieldValueForLabel('完成时限', values);
  if (/质量保证期|质保/u.test(paragraph)) return fieldValueForLabel('质量保证期', values);
  if (/投标有效期/u.test(paragraph)) return fieldValueForLabel('投标有效期', values);
  return undefined;
}

/** In-place replacement of official crosses / （项目名称） slots. Returns undefined when unchanged. */
export function patchInlineOfficialText(text: string, values: FixedFieldValueMap): string | undefined {
  const original = String(text || '');
  let next = original;
  const buyer = fieldValueForLabel('招标人', values) || fieldValueForLabel('采购人', values);
  const agent = fieldValueForLabel('招标代理机构', values) || fieldValueForLabel('代理机构', values);
  const bidder = fieldValueForLabel('投标人名称', values) || fieldValueForLabel('投标人', values);
  const projectName = fieldValueForLabel('项目名称', values);
  const projectCode = fieldValueForLabel('项目编号', values) || fieldValueForLabel('招标编号', values);

  if (buyer) {
    next = next.replace(new RegExp(`${CROSS_PLACEHOLDER}（招标人）`, 'g'), `${buyer}（招标人）`);
    next = next.replace(new RegExp(`${CROSS_PLACEHOLDER}（采购人）`, 'g'), `${buyer}（采购人）`);
  }
  if (agent) {
    next = next.replace(new RegExp(`${CROSS_PLACEHOLDER}公司（招标代理机构）`, 'g'), `${agent}（招标代理机构）`);
    next = next.replace(new RegExp(`${CROSS_PLACEHOLDER}（招标代理机构）`, 'g'), `${agent}（招标代理机构）`);
  }
  if (bidder) {
    next = next.replace(new RegExp(`${CROSS_PLACEHOLDER}（投标人）`, 'g'), `${bidder}（投标人）`);
    next = next.replace(/（\s*投标人名称\s*）/g, bidder);
    next = next.replace(/【待补充：投标人名称】/g, bidder);
  }
  if (/响应为[：:]/u.test(next) && new RegExp(CROSS_PLACEHOLDER).test(next)) {
    const fact = officialResponseFact(next, values);
    if (fact) next = next.replace(new RegExp(`(响应为[：:])${CROSS_PLACEHOLDER}`, 'u'), `$1${fact}`);
  }
  if (projectCode) next = next.replace(/（\s*项目编号\s*）/g, projectCode);
  if (projectName) next = next.replace(/（\s*项目名称\s*）/g, projectName);
  const labeled = fillLabeledPlaceholderLine(next, values);
  if (labeled) next = labeled;
  const year = knownOfficialYear(values);
  if (year) {
    // Fill only the known year in official date blanks; never invent month/day.
    next = next.replace(/20[×xX]{2}年(?=××月××日)/g, `${year}年`);
  }
  return next === original ? undefined : next;
}

function splitIndexRow(line: string): string[] {
  const text = String(line || '').trim();
  if (text.includes('；')) return text.split('；').map((cell) => cell.trim());
  if (text.includes('|')) {
    return text.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((cell) => cell.trim());
  }
  return [text];
}

function isIndexHeaderLine(line: string): boolean {
  const normalized = String(line || '').replace(/\s+/g, '');
  return normalized.includes('序号') && /审查项目|评分项目|评分标准/.test(normalized);
}

function isIndexDataLine(line: string): boolean {
  const text = String(line || '').trim();
  if (!text || text.startsWith('备注') || isIndexHeaderLine(text)) return false;
  if (/^[…·.．]{2,}$/u.test(text.replace(/\s+/g, ''))) return false;
  return text.includes('；') || (/\|/.test(text) && splitIndexRow(text).length >= 2);
}

function inferIndexTableTitle(headers: string[]): string {
  const joined = headers.join('');
  if (/资格|符合性|审查项目/.test(joined)) return '资格性和符合性审查索引表';
  if (/商务/.test(joined) || (/评分项目/.test(joined) && /评分标准/.test(joined))) return '商务评分标准索引表';
  if (/技术/.test(joined) && /评分/.test(joined)) return '技术评分标准索引表';
  return '索引表';
}

function isIndexTableSource(source: FixedTableSource): boolean {
  const title = String(source.title || '');
  const headers = source.headers.join('');
  if (/索引表/.test(title) || /资格性和符合性审查|商务评分标准|技术评分标准/.test(title)) return true;
  return /序号/.test(headers) && /审查项目|评分项目/.test(headers);
}

function normalizeIndexHeader(value: string): string {
  return normalizeTableLabel(value)
    .replace(/投标文件应答内容所在页码|所在页码/gu, '页码')
    .replace(/评分标准要点/gu, '评分标准')
    .replace(/资格性和符合性审查项目|符合性审查项目/gu, '审查项目')
    .replace(/分值类别|分值/gu, '备注');
}

/** Parse official index tables from markdown, pipe tables, or "序号；项目；页码" generated lines. */
export function parseOfficialIndexTableSources(text: string): FixedTableSource[] {
  const sources: FixedTableSource[] = [];
  const seen = new Set<string>();
  const push = (source: FixedTableSource) => {
    if (!source.headers.length || !source.rows.length || !isIndexTableSource(source)) return;
    const key = `${normalizeTemplateTitle(source.title || '')}::${source.headers.map(normalizeIndexHeader).join('|')}::${source.rows.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push(source);
  };

  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim());
  for (let index = 0; index < lines.length; index += 1) {
    let title = '';
    if (/索引表|资格性和符合性审查|商务评分标准|技术评分标准/.test(lines[index]) && lines[index].length <= 80) {
      title = lines[index].replace(/^[#*\s]+/, '');
    }
    let headerAt = -1;
    const searchFrom = title ? index + 1 : index;
    const searchTo = title ? Math.min(lines.length, index + 8) : Math.min(lines.length, index + 1);
    for (let cursor = searchFrom; cursor < searchTo; cursor += 1) {
      if (isIndexHeaderLine(lines[cursor])) { headerAt = cursor; break; }
    }
    if (headerAt < 0) continue;
    if (!title) {
      for (let back = headerAt - 1; back >= Math.max(0, headerAt - 8); back -= 1) {
        if (/索引表|资格性和符合性审查|商务评分标准|技术评分标准/.test(lines[back]) && lines[back].length <= 80) {
          title = lines[back].replace(/^[#*\s]+/, '');
          break;
        }
      }
    }
    const headers = splitIndexRow(lines[headerAt]);
    const rows: string[][] = [];
    let rowAt = headerAt + 1;
    while (rowAt < lines.length && isIndexDataLine(lines[rowAt])) {
      rows.push(splitIndexRow(lines[rowAt]));
      rowAt += 1;
    }
    if (rows.length) push({ title: title || inferIndexTableTitle(headers), headers, rows });
    if (title) index = Math.max(index, rowAt - 1);
  }
  return sources;
}

/** Parse HTML and markdown/pipe tables from generated section content. */
export function parseGeneratedTableSources(text: string, title = ''): FixedTableSource[] {
  const sources: FixedTableSource[] = [];
  const seen = new Set<string>();
  const fallbackTitle = String(title || '').trim();
  const push = (source: FixedTableSource) => {
    if (!source.headers.length || !source.rows.length) return;
    const key = `${normalizeTemplateTitle(source.title || '')}::${source.headers.map(normalizeTableLabel).join('|')}::${source.rows.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push(source);
  };

  for (const table of collectHtmlTables(String(text || ''))) {
    const parsed = parseHtmlTableMarkup(table.html);
    if (!parsed) continue;
    push({
      title: inferGeneratedTableTitle(String(text || ''), table.start, fallbackTitle),
      headers: parsed.headers,
      rows: parsed.rows,
    });
  }

  const lines = String(text || '').split(/\r?\n/);
  let index = 0;
  while (index < lines.length) {
    const pipe = readPipeTable(lines, index);
    if (!pipe) {
      index += 1;
      continue;
    }
    // Skip pipe tables that sit inside an already-captured HTML block.
    const already = sources.some((source) => source.headers.map(normalizeTableLabel).join('|') === pipe.source.headers.map(normalizeTableLabel).join('|')
      && source.rows.length === pipe.source.rows.length);
    if (!already) {
      const titleLine = nearbyGeneratedTitle(lines, pipe.start, fallbackTitle);
      push({ ...pipe.source, title: titleLine || fallbackTitle });
    }
    index = pipe.end;
  }
  return sources;
}

/** Remove HTML/markdown tables and leftover table tags from generated prose. */
export function stripGeneratedTablesFromText(text: string): string {
  let output = String(text || '');
  const ranges = collectHtmlTables(output)
    .map((table) => ({ start: table.start, end: table.end }))
    .sort((a, b) => b.start - a.start);
  for (const range of ranges) {
    output = `${output.slice(0, range.start)}\n${output.slice(range.end)}`;
  }
  const lines = output.split(/\r?\n/);
  const kept: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const pipe = readPipeTable(lines, index);
    if (pipe) {
      index = pipe.end;
      continue;
    }
    kept.push(lines[index]);
    index += 1;
  }
  return kept.join('\n')
    .replace(/(?:<|&lt;)\/?(?:table|thead|tbody|tfoot|tr|th|td)\b[^>]*(?:>|&gt;)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeHtmlEntities(value: string): string {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&amp;/gi, '&');
}

function htmlCellText(fragment: string): string {
  return decodeHtmlEntities(String(fragment || '')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function collectHtmlTables(text: string): Array<{ start: number; end: number; html: string }> {
  const tables: Array<{ start: number; end: number; html: string }> = [];
  const pattern = /(?:<|&lt;)table\b[^>]*(?:>|&gt;)([\s\S]*?)(?:<|&lt;)\/table\s*(?:>|&gt;)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(String(text || '')))) {
    tables.push({
      start: match.index,
      end: match.index + match[0].length,
      html: decodeHtmlEntities(match[0]),
    });
  }
  return tables;
}

function parseHtmlTableMarkup(html: string): { headers: string[]; rows: string[][] } | undefined {
  const rows: string[][] = [];
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(html))) {
    const cells: string[] = [];
    const cellPattern = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1]))) {
      cells.push(htmlCellText(cellMatch[1]));
    }
    if (cells.length) rows.push(cells);
  }
  if (rows.length < 2) return undefined;
  const headers = rows[0].map((cell) => cell.trim());
  const data = rows.slice(1).filter((row) => !isMarkdownSeparatorRow(row) && row.some((cell) => String(cell || '').trim()));
  if (!headers.filter(Boolean).length || !data.length) return undefined;
  return { headers, rows: data };
}

function isPipeTableLine(line: string): boolean {
  const text = String(line || '').trim();
  if (!text) return false;
  if (/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/u.test(text)) return true;
  return text.includes('|') && splitIndexRow(text).length >= 2;
}

function cellsLookLikePipeFragments(cells: string[]): boolean {
  return cells.some((cell) => /\|/.test(String(cell || '')));
}

function isConsistentPipeTable(headers: string[], rows: string[][], hasSeparator: boolean): boolean {
  if (headers.length < 2 || !rows.length || cellsLookLikePipeFragments(headers)) return false;
  if (rows.some((row) => cellsLookLikePipeFragments(row))) return false;
  const consistent = rows.every((row) => row.length === headers.length);
  if (consistent) return true;
  // Allow a markdown separator plus rows that only differ by a trailing empty cell.
  if (!hasSeparator) return false;
  return rows.every((row) => Math.abs(row.length - headers.length) <= 1 && row.length >= 2);
}

function readPipeTable(lines: string[], start: number): { start: number; end: number; source: FixedTableSource } | undefined {
  if (!isPipeTableLine(lines[start])) return undefined;
  const header = splitIndexRow(lines[start]);
  if (header.length < 2 || isMarkdownSeparatorRow(header) || cellsLookLikePipeFragments(header)) return undefined;
  let cursor = start + 1;
  let hasSeparator = false;
  if (cursor < lines.length && isMarkdownSeparatorRow(splitIndexRow(lines[cursor]))) {
    hasSeparator = true;
    cursor += 1;
  }
  const rows: string[][] = [];
  while (cursor < lines.length && isPipeTableLine(lines[cursor])) {
    const row = splitIndexRow(lines[cursor]);
    if (isMarkdownSeparatorRow(row)) {
      hasSeparator = true;
      cursor += 1;
      continue;
    }
    if (row.length < 2 || cellsLookLikePipeFragments(row)) break;
    rows.push(row);
    cursor += 1;
  }
  if (!isConsistentPipeTable(header, rows, hasSeparator)) return undefined;
  return { start, end: cursor, source: { title: '', headers: header, rows } };
}

function nearbyGeneratedTitle(lines: string[], tableStart: number, fallback: string): string {
  for (let index = tableStart - 1; index >= Math.max(0, tableStart - 6); index -= 1) {
    const text = String(lines[index] || '').replace(/^[#*\s]+/, '').trim();
    if (!text) continue;
    if (text.length <= 80 && /(?:表|一览表|清单|索引表)$/u.test(text.replace(/\s+/g, ''))) return text;
    break;
  }
  return fallback;
}

function inferGeneratedTableTitle(text: string, tableStart: number, fallback: string): string {
  const prefix = text.slice(0, tableStart);
  const lines = prefix.split(/\r?\n/);
  return nearbyGeneratedTitle(lines, lines.length, fallback);
}

function stripIndexTableDumpLines(text: string): string {
  return String(text || '').split(/\r?\n/).filter((line) => {
    const value = line.trim();
    if (!value) return true;
    if (isIndexHeaderLine(value) || isIndexDataLine(value)) return false;
    if (/索引表|资格性和符合性审查|商务评分标准|技术评分标准/.test(value) && value.length <= 80 && !/[。；;]/.test(value)) return false;
    return true;
  }).join('\n');
}

function headersLooselyEqual(official: string, source: string): boolean {
  if (!official || !source) return false;
  if (official === source) return true;
  // Require a substantial token before allowing containment, so short labels
  // such as "项目" do not match an unrelated "项目名称" column.
  return official.length >= 4 && source.length >= 4 && (official.includes(source) || source.includes(official));
}

function formatHeaderScore(officialHeaders: string[], sourceHeaders: string[]): number {
  const official = officialHeaders.map(normalizeTableLabel).filter(Boolean);
  const source = sourceHeaders.map(normalizeTableLabel).filter(Boolean);
  if (!official.length || !source.length) return 0;
  return official.filter((header) => source.some((item) => headersLooselyEqual(header, item))).length;
}

function formatTitleHit(title: string | undefined, nearbyTitles: string[]): boolean {
  const wanted = normalizeTemplateTitle(title || '');
  if (!wanted) return false;
  return nearbyTitles.some((item) => {
    const nearby = normalizeTemplateTitle(item);
    return nearby === wanted || nearby.includes(wanted) || wanted.includes(nearby) || titlesEquivalent(item, title || '');
  });
}

function tableSourceKey(source: FixedTableSource): string {
  return `${normalizeTemplateTitle(source.title || '')}::${source.headers.map(normalizeTableLabel).join('|')}`;
}

function markEquivalentTableSourcesUsed(usedSources: Set<FixedTableSource>, sources: FixedTableSource[], matched: FixedTableSource): void {
  const key = tableSourceKey(matched);
  usedSources.add(matched);
  for (const source of sources) {
    if (tableSourceKey(source) === key) usedSources.add(source);
  }
}

function sourceAlreadyUsed(usedSources: Set<FixedTableSource> | undefined, source: FixedTableSource): boolean {
  if (!usedSources) return false;
  if (usedSources.has(source)) return true;
  const key = tableSourceKey(source);
  for (const item of usedSources) {
    if (tableSourceKey(item) === key) return true;
  }
  return false;
}

function matchFormatTableSource(
  sources: FixedTableSource[],
  nearbyTitles: string[],
  headerCells: string[],
  usedSources?: Set<FixedTableSource>,
): FixedTableSource | undefined {
  let best: { source: FixedTableSource; score: number } | undefined;
  for (const source of sources) {
    if (sourceAlreadyUsed(usedSources, source) || isIndexTableSource(source)) continue;
    const columnScore = formatHeaderScore(headerCells, source.headers);
    const titleHit = formatTitleHit(source.title, nearbyTitles);
    if (columnScore < 2 && !(columnScore >= 1 && titleHit)) continue;
    const score = (titleHit ? 20 : 0) + columnScore * 3 + source.rows.length;
    if (!best || score > best.score) best = { source, score };
  }
  return best?.source;
}

function sourceCellForFormatHeader(header: string, source: FixedTableSource, row: string[]): string {
  const wanted = normalizeTableLabel(header);
  if (!wanted) return '';
  const sourceHeaders = source.headers.map(normalizeTableLabel);
  let column = sourceHeaders.findIndex((item) => headersLooselyEqual(item, wanted));
  const value = column >= 0 ? String(row[column] || '').trim() : '';
  if (!value || isEllipsisCell(value)) return '【待补充】';
  return value;
}

function findFormatHeaderRowIndex(cellTexts: string[][], sources: FixedTableSource[], nearbyTitles: string[]): number {
  let bestIndex = -1;
  let bestScore = 0;
  for (let index = 0; index < cellTexts.length; index += 1) {
    const labels = cellTexts[index];
    if (isOfficialIndexHeader(labels)) continue;
    if (labels.filter((cell) => normalizeTableLabel(cell)).length < 2) continue;
    for (const source of sources) {
      if (isIndexTableSource(source)) continue;
      const columnScore = formatHeaderScore(labels, source.headers);
      const titleHit = formatTitleHit(source.title, nearbyTitles);
      const score = (titleHit ? 20 : 0) + columnScore * 3;
      if (columnScore < 2 && !(columnScore >= 1 && titleHit)) continue;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
  }
  return bestIndex;
}

function rewriteOfficialFormatTable(xml: string, table: XmlElement, sources: FixedTableSource[], nearbyTitles: string[], usedSources?: Set<FixedTableSource>): { xml: string; filledRowCount: number } | undefined {
  const rows = table.children.filter((child) => child.name === 'w:tr');
  if (rows.length < 2) return undefined;
  const cellTexts = rows.map((row) => row.children.filter((child) => child.name === 'w:tc').map((cell) => textOf(xml, cell).trim()));
  const headerRowIndex = findFormatHeaderRowIndex(cellTexts, sources, nearbyTitles);
  if (headerRowIndex < 0) return undefined;
  const headerCells = cellTexts[headerRowIndex];
  const matchedSource = matchFormatTableSource(sources, nearbyTitles, headerCells, usedSources);
  if (!matchedSource || !matchedSource.rows.length) return undefined;
  const firstDataIndex = headerRowIndex + 1;
  if (firstDataIndex >= rows.length) return undefined;
  let ellipsisIndex = -1;
  for (let index = firstDataIndex; index < rows.length; index += 1) {
    if (cellTexts[index].some(isEllipsisCell) || isEllipsisCell(cellTexts[index][0] || '')) {
      ellipsisIndex = index;
      break;
    }
  }
  const lastExclusive = ellipsisIndex >= firstDataIndex ? ellipsisIndex : rows.length;
  const source = {
    ...matchedSource,
    headers: matchedSource.headers.map((cell) => String(cell || '').trim()),
    rows: matchedSource.rows
      .map((row) => row.map((cell) => String(cell || '').trim()))
      .filter((row) => row.some((cell) => cell) && !isMarkdownSeparatorRow(row)),
  };
  if (!source.rows.length) return undefined;
  const templateRow = rows[Math.min(firstDataIndex, rows.length - 1)];
  const typographyRow = templateRow || rows[headerRowIndex];
  const dataRowXml = source.rows.map((sourceRow) => {
    const values = headerCells.map((header) => sourceCellForFormatHeader(header, source, sourceRow));
    return rewriteRowCells(xml, templateRow, values, typographyRow);
  });
  const prefix = xml.slice(table.start, rows[firstDataIndex].start);
  const suffixStart = lastExclusive < rows.length ? rows[lastExclusive].start : rows[rows.length - 1].end;
  const suffix = xml.slice(suffixStart, table.end);
  if (usedSources) markEquivalentTableSourcesUsed(usedSources, sources, matchedSource);
  return { xml: prefix + dataRowXml.join('') + suffix, filledRowCount: source.rows.length };
}

function fallbackTableTypography(palette: OfficialTypographyPalette): { header: OfficialRunTypography; data: OfficialRunTypography } {
  const body = palette.body;
  const bodyFont = body.eastAsia && !isWesternDefaultFont(body.eastAsia) ? body.eastAsia : '宋体';
  const bodySize = body.size || 24;
  const header = palette.tableHeader?.eastAsia && !isWesternDefaultFont(palette.tableHeader.eastAsia)
    ? palette.tableHeader
    : { ascii: '黑体', eastAsia: '黑体', hAnsi: '黑体', size: bodySize };
  const data = palette.tableData?.eastAsia && !isWesternDefaultFont(palette.tableData.eastAsia)
    ? palette.tableData
    : { ascii: bodyFont, eastAsia: bodyFont, hAnsi: bodyFont, size: bodySize };
  return { header, data };
}

function buildGeneratedTableXml(source: FixedTableSource, palette: OfficialTypographyPalette): string {
  const typography = fallbackTableTypography(palette);
  const columnCount = Math.max(source.headers.length, ...source.rows.map((row) => row.length), 1);
  const totalWidth = 9000;
  const colWidth = Math.max(600, Math.floor(totalWidth / columnCount));
  const grid = Array.from({ length: columnCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('');
  const renderRow = (cells: string[], header: boolean) => {
    const typo = header ? typography.header : typography.data;
    const tcs = Array.from({ length: columnCount }, (_unused, index) => {
      const text = String(cells[index] ?? '').trim();
      const value = text || (header ? '' : '【待补充】');
      return `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r>${officialRunPropertiesXml(typo)}<w:t xml:space="preserve">${encodeXml(value)}</w:t></w:r></w:p></w:tc>`;
    }).join('');
    return `<w:tr>${tcs}</w:tr>`;
  };
  const body = [renderRow(source.headers, true), ...source.rows.map((row) => renderRow(row, false))].join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:top w:val="single" w:color="000000" w:sz="4" w:space="0"/><w:left w:val="single" w:color="000000" w:sz="4" w:space="0"/><w:bottom w:val="single" w:color="000000" w:sz="4" w:space="0"/><w:right w:val="single" w:color="000000" w:sz="4" w:space="0"/><w:insideH w:val="single" w:color="000000" w:sz="4" w:space="0"/><w:insideV w:val="single" w:color="000000" w:sz="4" w:space="0"/></w:tblBorders><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="0"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`;
}

function looksLikeNextSectionHeading(text: string, currentTitle: string): boolean {
  const value = String(text || '').trim();
  if (!value || value.length > 80) return false;
  if (titlesEquivalent(value, currentTitle) || normalizeTemplateTitle(value) === normalizeTemplateTitle(currentTitle)) return false;
  if (/。/.test(value)) return false;
  return /(?:部分格式|技术方案|投标函|承诺|说明|目录|附件|格式|方案)$/u.test(value.replace(/\s+/g, ''))
    || (/^第?[一二三四五六七八九十0-9]+[、.．]/u.test(value) && value.length <= 40);
}

function findGeneratedTableInsertOffset(xml: string, blocks: XmlElement[], source: FixedTableSource): number | undefined {
  const title = normalizeTemplateTitle(source.title || '');
  if (!title) return undefined;
  let headingIndex = -1;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name !== 'w:p') continue;
    const text = textOf(xml, block).trim();
    if (!text) continue;
    if (normalizeTemplateTitle(text) === title || titlesEquivalent(text, source.title || '')) {
      headingIndex = index;
      break;
    }
  }
  if (headingIndex < 0) return undefined;
  let lastEnd = blocks[headingIndex].end;
  for (let index = headingIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name === 'w:tbl') {
      // An official table already exists in this section. Fill that table later
      // when headers match; never insert a second unofficial copy beside it.
      return undefined;
    }
    if (block.name !== 'w:p') return lastEnd;
    const text = textOf(xml, block).trim();
    if (!text) {
      lastEnd = block.end;
      continue;
    }
    if (normalizeTemplateTitle(text) === title || titlesEquivalent(text, source.title || '')) {
      lastEnd = block.end;
      continue;
    }
    if (looksLikeNextSectionHeading(text, source.title || '')) return lastEnd;
    lastEnd = block.end;
  }
  return lastEnd;
}

function insertUnmatchedGeneratedTables(buffer: Buffer, sources: FixedTableSource[], usedSources: Set<FixedTableSource>, typography: OfficialTypographyPalette): { buffer: Buffer; insertedCount: number } {
  const pending = sources.filter((source) => !sourceAlreadyUsed(usedSources, source) && source.headers.length && source.rows.length);
  if (!pending.length) return { buffer, insertedCount: 0 };
  const zip = new AdmZip(buffer);
  let xml = documentXml(zip);
  const { blocks } = bodyBlocks(xml);
  const edits: TextEdit[] = [];
  let insertedCount = 0;
  for (const source of pending) {
    const offset = findGeneratedTableInsertOffset(xml, blocks, source);
    if (offset == null) continue;
    edits.push({ start: offset, end: offset, value: buildGeneratedTableXml(source, typography) });
    usedSources.add(source);
    insertedCount += 1;
  }
  if (!edits.length) return { buffer, insertedCount: 0 };
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let previousStart = Number.POSITIVE_INFINITY;
  for (const edit of edits) {
    if (edit.end > previousStart) continue;
    xml = xml.slice(0, edit.start) + edit.value + xml.slice(edit.end);
    previousStart = edit.start;
  }
  zip.updateFile('word/document.xml', Buffer.from(xml, 'utf8'));
  return { buffer: zip.toBuffer(), insertedCount };
}

function nearbyParagraphTitles(xml: string, blocks: XmlElement[], tableIndex: number): string[] {
  const titles: string[] = [];
  for (let index = tableIndex - 1; index >= 0 && titles.length < 8; index -= 1) {
    const block = blocks[index];
    if (block.name === 'w:tbl') break;
    if (block.name !== 'w:p') continue;
    const text = textOf(xml, block).trim();
    if (text) titles.push(text);
  }
  return titles;
}

function isEllipsisCell(value: string): boolean {
  const text = String(value || '').replace(/\s+/g, '');
  return /^(?:……|\.{2,}|…{2,}|………)$/u.test(text);
}

function isOfficialIndexHeader(cells: string[]): boolean {
  const joined = cells.map((cell) => normalizeTableLabel(cell)).join('|');
  return joined.includes('序号') && /审查项目|评分项目|评分标准/.test(joined);
}

function indexPageValue(value: string | undefined): string {
  const text = String(value || '').trim();
  if (!text) return '【待补充】';
  if (/待补充/.test(text) || /页码$/.test(text)) return '【待补充】';
  if (/^\d{1,4}(?:\s*[-~—至]\s*\d{1,4})?$/.test(text)) return text;
  return '【待补充】';
}

function sourceCellForHeader(header: string, source: FixedTableSource, row: string[]): string {
  const wanted = normalizeIndexHeader(header);
  if (!wanted) return '';
  const sourceHeaders = source.headers.map(normalizeIndexHeader);
  let column = sourceHeaders.findIndex((value) => value && value === wanted);
  if (column < 0 && wanted === '审查项目') {
    column = sourceHeaders.findIndex((value) => value.includes('审查项目') || value.includes('评分项目'));
  }
  if (column < 0 && wanted === '评分项目') {
    column = sourceHeaders.findIndex((value) => value.includes('评分项目') || value.includes('审查项目'));
  }
  if (column < 0 && wanted === '评分标准') {
    column = sourceHeaders.findIndex((value) => value.includes('评分标准'));
  }
  if (column < 0 && wanted === '页码') {
    column = sourceHeaders.findIndex((value) => value.includes('页码'));
  }
  if (column < 0 && wanted === '备注') {
    column = sourceHeaders.findIndex((value) => value.includes('备注') || value.includes('分值') || value.includes('类别'));
  }
  const value = column >= 0 ? String(row[column] || '').trim() : '';
  if (wanted === '页码') return indexPageValue(value);
  return value;
}

function looksLikeIndexTableContent(text: string): boolean {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const official = /序号/.test(text) && /审查项目|评分项目|评分标准|资格性和符合性审查/.test(text);
  const hasHeaderLine = lines.some(isIndexHeaderLine);
  const indexLines = lines.filter((line) => isIndexHeaderLine(line) || isIndexDataLine(line));
  if (official || hasHeaderLine) return indexLines.length >= 3;
  // Official qualification/scoring dumps often omit the header line and use
  // numbered fullwidth-semicolon rows such as "1；审查项；证明材料；【待补充】".
  // Do not treat generic markdown pipe tables as official index content.
  const semicolonRows = lines.filter((line) => (
    isIndexDataLine(line)
    && /；/.test(line)
    && /^(?:\d+(?:\.\d+)*|[一二三四五六七八九十]+)\s*；/.test(line)
  ));
  return semicolonRows.length >= 3;
}

function isMarkdownSeparatorRow(row: string[]): boolean {
  return row.length > 0 && row.every((cell) => {
    const text = String(cell || '').trim();
    return !text || /^:?-{3,}:?$/.test(text) || /^[-|:\s.]+$/.test(text);
  });
}

function explodeIndexRow(row: string[]): string[] {
  const cells = (row || []).map((cell) => String(cell || '').trim());
  if (cells.some((cell) => /\|/.test(cell))) {
    return splitIndexRow(cells.join(' | '));
  }
  if (cells.length === 1 && (cells[0].match(/；/g) || []).length >= 1) {
    return splitIndexRow(cells[0]);
  }
  return cells;
}

function mergeWrappedIndexRows(rows: string[][]): string[][] {
  const merged: string[][] = [];
  for (const row of rows) {
    const first = String(row[0] || '').trim();
    const startsItem = /^(?:\d+(?:\.\d+)*|……|[….]{2,})$/u.test(first);
    if (!startsItem && merged.length) {
      const previous = merged[merged.length - 1];
      const joined = explodeIndexRow([`${previous.join(' | ')} | ${row.join(' | ')}`]);
      if (joined.length >= previous.length) {
        merged[merged.length - 1] = joined;
        continue;
      }
    }
    merged.push(row);
  }
  return merged;
}

function sanitizeIndexTableSource(source: FixedTableSource): FixedTableSource {
  const headers = explodeIndexRow(source.headers || []);
  const rows = mergeWrappedIndexRows(
    (source.rows || [])
      .map(explodeIndexRow)
      .filter((row) => !isMarkdownSeparatorRow(row) && row.some((cell) => String(cell || '').trim())),
  );
  return { ...source, headers: headers.length ? headers : source.headers, rows };
}

function rewriteRowCells(xml: string, row: XmlElement, values: string[], typographyRow?: XmlElement): string {
  const cells = row.children.filter((child) => child.name === 'w:tc');
  const typographyCells = typographyRow?.children.filter((child) => child.name === 'w:tc') || [];
  const edits: TextEdit[] = [];
  for (let index = 0; index < cells.length; index += 1) {
    if (values[index] === undefined) continue;
    const cell = cells[index];
    const paragraphs = cell.children.filter((child) => child.name === 'w:p');
    const paragraph = paragraphs[0];
    if (!paragraph) continue;
    const typographyParagraph = typographyCells[index]?.children.filter((child) => child.name === 'w:p')[0];
    const fallbackTypography = typographyCells
      .concat(cells)
      .map((item) => item?.children.filter((child) => child.name === 'w:p')[0])
      .find((item) => item && paragraphHasTypography(xml, item));
    const styleParagraph = paragraphHasTypography(xml, paragraph)
      ? paragraph
      : (typographyParagraph && paragraphHasTypography(xml, typographyParagraph)
        ? typographyParagraph
        : (fallbackTypography || typographyParagraph || paragraph));
    edits.push({ start: paragraph.start, end: paragraph.end, value: paragraphXmlWithText(xml, paragraph, values[index], styleParagraph) });
    for (let extra = 1; extra < paragraphs.length; extra += 1) {
      edits.push({ start: paragraphs[extra].start, end: paragraphs[extra].end, value: '' });
    }
  }
  edits.sort((a, b) => b.start - a.start);
  let rowXml = xml.slice(row.start, row.end);
  const origin = row.start;
  for (const edit of edits) {
    const start = edit.start - origin;
    const end = edit.end - origin;
    rowXml = rowXml.slice(0, start) + edit.value + rowXml.slice(end);
  }
  return rowXml;
}

function indexSourceItemFillCount(source: FixedTableSource): number {
  const clean = sanitizeIndexTableSource(source);
  let filled = 0;
  for (const row of clean.rows) {
    const item = ['审查项目', '评分项目', '评分标准']
      .map((header) => sourceCellForHeader(header, clean, row))
      .find((value) => {
        const text = String(value || '').trim();
        return Boolean(text) && !isEllipsisCell(text) && !/^【待补充/.test(text);
      });
    if (item) filled += 1;
  }
  return filled;
}

function indexTableKind(headers: string[]): 'qualification' | 'scoring' | 'other' {
  const joined = headers.map(normalizeIndexHeader).join('|');
  if (/审查项目/.test(joined) && !/评分项目|评分标准/.test(joined)) return 'qualification';
  if (/评分项目|评分标准/.test(joined)) return 'scoring';
  return 'other';
}

function matchIndexTableSource(
  sources: FixedTableSource[],
  nearbyTitles: string[],
  headerCells: string[],
  usedSources?: Set<FixedTableSource>,
): FixedTableSource | undefined {
  const headerKey = headerCells.map(normalizeIndexHeader);
  const wantKind = indexTableKind(headerCells);
  let best: { source: FixedTableSource; score: number } | undefined;
  for (const source of sources) {
    if (!isIndexTableSource(source) || usedSources?.has(source)) continue;
    const sourceHeaders = sanitizeIndexTableSource(source).headers.map(normalizeIndexHeader);
    const sourceKind = indexTableKind(sourceHeaders);
    if (wantKind !== 'other' && sourceKind !== 'other' && wantKind !== sourceKind) continue;
    const title = normalizeTemplateTitle(source.title || '');
    const titleHit = Boolean(title && nearbyTitles.some((item) => {
      const nearby = normalizeTemplateTitle(item);
      return nearby === title || nearby.includes(title) || title.includes(nearby);
    }));
    const columnScore = headerKey.filter((value) => value && sourceHeaders.some((header) => header === value || header.includes(value) || value.includes(header))).length;
    const itemHeaders = ['审查项目', '评分项目', '评分标准'];
    const itemHit = headerKey.some((value) => itemHeaders.includes(value) && sourceHeaders.some((header) => header === value || header.includes(value) || value.includes(header)));
    if (!itemHit && wantKind !== 'other') continue;
    const filled = indexSourceItemFillCount(source);
    const score = (titleHit ? 20 : 0) + columnScore + filled * 10;
    if (columnScore >= 2 && (!best || score > best.score)) best = { source, score };
  }
  if (best?.source) usedSources?.add(best.source);
  return best?.source;
}

function rewriteOfficialIndexTable(xml: string, table: XmlElement, sources: FixedTableSource[], nearbyTitles: string[], usedSources?: Set<FixedTableSource>): { xml: string; filledRowCount: number } | undefined {
  const rows = table.children.filter((child) => child.name === 'w:tr');
  if (rows.length < 2) return undefined;
  const cellTexts = rows.map((row) => row.children.filter((child) => child.name === 'w:tc').map((cell) => textOf(xml, cell).trim()));
  const headerIndexes: number[] = [];
  let ellipsisIndex = -1;
  for (let index = 0; index < rows.length; index += 1) {
    if (cellTexts[index].some(isEllipsisCell) || isEllipsisCell(cellTexts[index][0] || '')) {
      ellipsisIndex = index;
      continue;
    }
    if (isOfficialIndexHeader(cellTexts[index])) {
      headerIndexes.push(index);
      continue;
    }
    if (headerIndexes.length && cellTexts[index].every((value, column) => value === cellTexts[headerIndexes[0]][column])) {
      headerIndexes.push(index);
    }
  }
  if (!headerIndexes.length) return undefined;
  const headerRowIndex = headerIndexes[headerIndexes.length - 1];
  const headerCells = cellTexts[headerRowIndex];
  if (!isOfficialIndexHeader(headerCells)) return undefined;
  const matchedSource = matchIndexTableSource(sources, nearbyTitles, headerCells, usedSources);
  if (!matchedSource || !matchedSource.rows.length) return undefined;

  const firstDataIndex = headerRowIndex + 1;
  const lastExclusive = ellipsisIndex >= firstDataIndex ? ellipsisIndex : rows.length;
  if (firstDataIndex >= rows.length) return undefined;
  const source = sanitizeIndexTableSource(matchedSource);
  if (!source.rows.length) return undefined;
  const templateRow = rows[Math.min(firstDataIndex, rows.length - 1)];
  const typographyRow = templateRow || rows[headerRowIndex];
  const dataRowXml = source.rows.map((sourceRow) => {
    const values = headerCells.map((header) => sourceCellForHeader(header, source, sourceRow));
    return rewriteRowCells(xml, templateRow, values, typographyRow);
  });
  const prefix = xml.slice(table.start, rows[firstDataIndex].start);
  const suffixStart = lastExclusive < rows.length ? rows[lastExclusive].start : rows[rows.length - 1].end;
  const suffix = xml.slice(suffixStart, table.end);
  return { xml: prefix + dataRowXml.join('') + suffix, filledRowCount: source.rows.length };
}

function fillOfficialIndexTables(buffer: Buffer, sources: FixedTableSource[]): { buffer: Buffer; filledRowCount: number; usedSources: Set<FixedTableSource> } {
  const usedSources = new Set<FixedTableSource>();
  const tableSources = sources.map(sanitizeIndexTableSource).filter((source) => source.rows.length);
  if (!tableSources.length) return { buffer, filledRowCount: 0, usedSources };
  const zip = new AdmZip(buffer);
  let xml = documentXml(zip);
  const { blocks } = bodyBlocks(xml);
  const edits: TextEdit[] = [];
  let filledRowCount = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name !== 'w:tbl') continue;
    const nearby = nearbyParagraphTitles(xml, blocks, index);
    const rewrittenIndex = rewriteOfficialIndexTable(xml, block, tableSources, nearby, usedSources);
    if (rewrittenIndex) {
      edits.push({ start: block.start, end: block.end, value: rewrittenIndex.xml });
      filledRowCount += rewrittenIndex.filledRowCount;
      continue;
    }
    const rewrittenFormat = rewriteOfficialFormatTable(xml, block, tableSources, nearby, usedSources);
    if (!rewrittenFormat) continue;
    edits.push({ start: block.start, end: block.end, value: rewrittenFormat.xml });
  }
  if (!edits.length) return { buffer, filledRowCount, usedSources };
  edits.sort((a, b) => b.start - a.start);
  for (const edit of edits) xml = xml.slice(0, edit.start) + edit.value + xml.slice(edit.end);
  zip.updateFile('word/document.xml', Buffer.from(xml, 'utf8'));
  return { buffer: zip.toBuffer(), filledRowCount, usedSources };
}

export function applyOfficialSlotPatches(buffer: Buffer, options: { fixedFieldValues?: FixedFieldValueMap; indexTableSources?: FixedTableSource[]; typography?: OfficialTypographyPalette } = {}): { buffer: Buffer; patchedInlineCount: number; filledIndexRowCount: number } {
  const values = options.fixedFieldValues || {};
  const typography = options.typography || extractOfficialTypographyPaletteFromDocx(buffer);
  const inspection = inspectDocxTemplate(buffer);
  const fills: DocxTemplateFill[] = [];
  for (const anchor of inspection.anchors) {
    if (anchor.kind !== 'paragraph') continue;
    const next = patchInlineOfficialText(anchor.text, values);
    if (!next || next === anchor.text) continue;
    fills.push({ anchor: { ...anchor, mode: 'replace', allowNonBlank: true, expectedText: anchor.text }, value: next });
  }
  const withInline = fills.length
    ? compileAnchoredDocx(buffer, fills, undefined, { allowReplaceNonBlank: true, typography })
    : buffer;
  const tables = fillOfficialIndexTables(withInline, options.indexTableSources || []);
  const inserted = insertUnmatchedGeneratedTables(tables.buffer, options.indexTableSources || [], tables.usedSources, typography);
  const zip = new AdmZip(inserted.buffer);
  let xml = documentXml(zip);
  const painted = bodyBlocks(xml);
  const stylesXml = zip.getEntry('word/styles.xml')?.getData().toString('utf8');
  xml = applyOfficialTypographyToXml(xml, painted.blocks, 0, painted.blocks.length - 1, typography, parseDocumentStyles(stylesXml));
  xml = lockOfficialTableWidthsInXml(xml);
  zip.updateFile('word/document.xml', Buffer.from(xml, 'utf8'));
  return { buffer: zip.toBuffer(), patchedInlineCount: fills.length, filledIndexRowCount: tables.filledRowCount };
}

function nextNonemptyBlock(
  blocks: XmlElement[],
  xml: string,
  startIndex: number,
): { index: number; block: XmlElement } | undefined {
  for (let index = startIndex; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name === 'w:tbl') return { index, block };
    if (block.name === 'w:p' && textOf(xml, block).trim()) return { index, block };
  }
  return undefined;
}

function cleanFormatEvidenceLine(value: string): string {
  return String(value || '')
    .replace(/^\s{0,6}(?:#{1,6}|[-*+]?)\s*/u, '')
    .replace(/(?:\.{2,}|…{2,}|。{2,})\s*\d+\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts format-entry headings from MinerU/analysis evidence, not from a fixed title. */
export function detectFormatScopeCandidates(evidenceText: string): FormatScopeCandidate[] {
  const result = new Map<string, FormatScopeCandidate>();
  const lines = String(evidenceText || '').split(/\r?\n/);
  const formatPattern = /(?:投标|响应|技术标|商务标|报价|附件|文件).{0,16}(?:格式|编制|组成|模板|填写|装订)|(?:格式|编制|组成|模板|填写|装订).{0,16}(?:投标|响应|技术标|商务标|报价|附件|文件)/iu;
  for (const raw of lines) {
    const line = cleanFormatEvidenceLine(raw);
    if (!line || line.length > 120 || !formatPattern.test(line)) continue;
    const normalizedHeading = normalizeTemplateTitle(line);
    if (!normalizedHeading || normalizedHeading.length < 3) continue;
    if (!result.has(normalizedHeading)) result.set(normalizedHeading, { heading: line, normalizedHeading, evidence: raw.trim() });
  }
  return [...result.values()];
}

interface AutoOutlineFillItem {
  title: string;
  content: string;
  hiddenFromOutline?: boolean;
}

function autoOutlineTitleKey(title: string): string {
  return canonicalTemplateTitle(title) || normalizeTemplateTitle(title);
}

function collectAutoOutlineItems(items: unknown, output: AutoOutlineFillItem[] = []): AutoOutlineFillItem[] {
  if (!Array.isArray(items)) return output;
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const title = String(item.title || '').trim();
    const content = String(item.content || '').trim();
    if (title && content) {
      output.push({
        title,
        content,
        hiddenFromOutline: item.hiddenFromOutline === true,
      });
    }
    collectAutoOutlineItems(item.children, output);
  }
  return output;
}

function uniqueAutoOutlineItems(items: AutoOutlineFillItem[]): AutoOutlineFillItem[] {
  const selected = new Map<string, AutoOutlineFillItem>();
  for (const item of items) {
    const key = autoOutlineTitleKey(item.title);
    if (!key) continue;
    const existing = selected.get(key);
    if (!existing) {
      selected.set(key, item);
      continue;
    }
    // Official Word usually has one heading per title. A hidden fill field and a
    // visible generated chapter often share that title; keep the visible body.
    if (existing.hiddenFromOutline && !item.hiddenFromOutline) {
      selected.set(key, item);
    }
  }
  return [...selected.values()];
}

function flattenAutoOutline(items: unknown, output: AutoOutlineFillItem[]): void {
  output.push(...uniqueAutoOutlineItems(collectAutoOutlineItems(items)));
}

function normalizeFieldLabel(value: string): string {
  return String(value || '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .replace(/\u516c\u7ae0|\u76d6\u7ae0|\u7b7e\u5b57/gu, '')
    .toLowerCase();
}

function normalizeTableLabel(value: string): string {
  return normalizeFieldLabel(value)
    .replace(/\u6295\u6807\u5185\u5bb9|\u62db\u6807\u5185\u5bb9|\u54cd\u5e94\u5185\u5bb9/gu, '\u5185\u5bb9')
    .replace(/\u5305\u53f7|\u5e8f\u53f7|\u7f16\u53f7/gu, '\u5e8f\u53f7')
    .replace(/\u5b8c\u6210\u65f6\u9650|\u4ea4\u8d27\u65f6\u95f4|\u4ea4\u4ed8\u65f6\u95f4|\u5b8c\u6210\u65f6\u95f4/gu, '\u65f6\u9650')
    .replace(/\u6570\u91cf|\u6570\u76ee/gu, '\u6570\u91cf')
    .replace(/\u5355\u4f4d/gu, '\u5355\u4f4d')
    .replace(/\u9879\u76ee\u540d\u79f0|\u9879\u76ee/gu, '\u9879\u76ee');
}

function fieldValueForLabel(label: string, values: FixedFieldValueMap): string | undefined {
  const key = normalizeFieldLabel(label);
  if (!key) return undefined;
  const aliases = [key];
  if (key === '招标人' || key === '采购人') aliases.push('招标人', '采购人');
  if (key === '招标代理机构' || key === '代理机构') aliases.push('招标代理机构', '代理机构');
  if (key === '投标人名称' || key === '投标人') aliases.push('投标人名称', '投标人');
  let direct = '';
  for (const alias of aliases) {
    direct = String(values[alias] || '').trim();
    if (direct) break;
  }
  if (!direct) return undefined;
  return extractKnownTenderFact(label, direct) || extractBareFact(label, direct) || (isCommentaryProse(direct) ? undefined : direct);
}

function isFieldLabelCandidate(label: string): boolean {
  const key = normalizeFieldLabel(label);
  return key.length >= 2 && key.length <= 40 && !/^\d+(?:\.\d+)*$/u.test(key) && !/^[x×…_]+$/iu.test(key);
}

function isBlockInFormatScope(index: number, startBlockIndex: number, endBlockIndex = Number.POSITIVE_INFINITY): boolean {
  return index >= startBlockIndex && index <= endBlockIndex;
}

function shortParagraphFieldFills(
  inspection: DocxTemplateInspection,
  startBlockIndex: number,
  values: FixedFieldValueMap,
  usedAnchors: Set<string>,
  endBlockIndex = Number.POSITIVE_INFINITY,
): DocxTemplateFill[] {
  if (!Object.values(values).some(value => String(value || '').trim())) return [];
  const paragraphs = inspection.anchors
    .filter(anchor => anchor.kind === 'paragraph' && isBlockInFormatScope(anchor.bodyBlockIndex, startBlockIndex, endBlockIndex))
    .sort((a, b) => a.bodyBlockIndex - b.bodyBlockIndex);
  const result: DocxTemplateFill[] = [];
  for (const label of paragraphs) {
    if (usedAnchors.has(label.id)) continue;
    if (isLabeledPlaceholderText(label.text)) {
      const filled = fillLabeledPlaceholderLine(label.text, values);
      if (filled) {
        usedAnchors.add(label.id);
        result.push({ anchor: { ...label, mode: 'replace' }, value: filled });
      }
      continue;
    }
    if (!isShortOfficialLabel(label.text)) continue;
    const value = fieldValueForLabel(label.text, values);
    if (!value) continue;
    const slot = paragraphs.find(anchor => !usedAnchors.has(anchor.id)
      && anchor.bodyBlockIndex === label.bodyBlockIndex + 1
      && anchor.canInsertAfter
      && isReusableValueSlot(label.text, anchor.text));
    if (slot) {
      usedAnchors.add(label.id);
      usedAnchors.add(slot.id);
      result.push({ anchor: { ...slot, mode: 'replace' }, value });
      continue;
    }
    // Official covers often place the next label in the immediately following
    // paragraph, with no empty slot. Insert one bare-fact paragraph after the
    // label instead of skipping or dumping generated chapter prose.
    if (label.canInsertAfter) {
      usedAnchors.add(label.id);
      result.push({ anchor: { ...label, mode: 'after' }, value });
    }
  }
  return result;
}

function fixedFieldFills(
  inspection: DocxTemplateInspection,
  startBlockIndex: number,
  values: FixedFieldValueMap,
  usedAnchors: Set<string> = new Set(),
  endBlockIndex = Number.POSITIVE_INFINITY,
): DocxTemplateFill[] {
  if (!Object.values(values).some(value => String(value || '').trim())) return [];
  const anchors = inspection.anchors.filter(anchor => isBlockInFormatScope(anchor.bodyBlockIndex, startBlockIndex, endBlockIndex));
  const byTableRow = new Map<string, DocxTemplateAnchorCandidate[]>();
  for (const anchor of anchors) {
    if (anchor.kind !== 'table-cell') continue;
    const match = /^(tbl:\d+:r:\d+):c:\d+$/.exec(anchor.id);
    if (!match) continue;
    const row = byTableRow.get(match[1]) || [];
    row.push(anchor);
    byTableRow.set(match[1], row);
  }
  const result: DocxTemplateFill[] = [];
  const used = usedAnchors;
  for (const row of byTableRow.values()) {
    const ordered = [...row].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    for (let index = 0; index < ordered.length; index += 1) {
      const label = ordered[index];
      const value = fieldValueForLabel(label.text, values);
      if (!value || !isFieldLabelCandidate(label.text)) continue;
      // A fixed form normally has a label cell followed by an empty merged
      // value cell. Only fill a truly empty/simple cell; never overwrite a
      // supplied value or a heading/header cell.
      const target = ordered.slice(index + 1).find(candidate =>
        !used.has(candidate.id) && candidate.fillable && !candidate.text.trim());
      if (!target) continue;
      used.add(target.id);
      result.push({ anchor: { ...target, mode: 'replace' }, value });
    }
  }
  return result;
}

function unresolvedFixedFieldLabels(
  inspection: DocxTemplateInspection,
  startBlockIndex: number,
  values: FixedFieldValueMap,
  endBlockIndex = Number.POSITIVE_INFINITY,
): string[] {
  const anchors = inspection.anchors.filter(anchor => isBlockInFormatScope(anchor.bodyBlockIndex, startBlockIndex, endBlockIndex) && anchor.kind === 'table-cell');
  const rows = new Map<string, DocxTemplateAnchorCandidate[]>();
  for (const anchor of anchors) {
    const match = /^(tbl:\d+:r:\d+):c:\d+$/.exec(anchor.id);
    if (!match) continue;
    const row = rows.get(match[1]) || [];
    row.push(anchor);
    rows.set(match[1], row);
  }
  const labels: string[] = [];
  for (const row of rows.values()) {
    const ordered = [...row].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    for (let index = 0; index < ordered.length; index += 1) {
      const label = ordered[index];
      const target = ordered.slice(index + 1).find(candidate => candidate.fillable && !candidate.text.trim());
      if (isFieldLabelCandidate(label.text) && target && !fieldValueForLabel(label.text, values)) labels.push(label.text.trim());
    }
  }
  return [...new Set(labels)];
}

function fixedTableFills(
  inspection: DocxTemplateInspection,
  startBlockIndex: number,
  sources: FixedTableSource[],
  endBlockIndex = Number.POSITIVE_INFINITY,
): DocxTemplateFill[] {
  if (!sources.length) return [];
  const cells = inspection.anchors.filter(anchor => anchor.kind === 'table-cell' && isBlockInFormatScope(anchor.bodyBlockIndex, startBlockIndex, endBlockIndex));
  const tableIds = [...new Set(cells.map(cell => cell.id.match(/^(tbl:\d+):/)?.[1]).filter((id): id is string => Boolean(id)))];
  const result: DocxTemplateFill[] = [];
  for (const tableId of tableIds) {
    const tableCells = cells.filter(cell => cell.id.startsWith(`${tableId}:`));
    const rows = new Map<number, DocxTemplateAnchorCandidate[]>();
    for (const cell of tableCells) {
      const match = /:r:(\d+):c:\d+$/.exec(cell.id);
      if (!match) continue;
      const row = rows.get(Number(match[1])) || [];
      row.push(cell);
      rows.set(Number(match[1]), row);
    }
    const orderedRows = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })));
    if (orderedRows.length < 2) continue;
    let source: FixedTableSource | undefined;
    let templateHeaderIndex = -1;
    let bestScore = 0;
    const normalizedTitle = (candidate: FixedTableSource) => normalizeTemplateTitle(candidate.title || '');
    for (const candidate of sources) {
      const title = normalizedTitle(candidate);
      const nearbyTitle = Boolean(title && inspection.anchors.some(anchor => anchor.kind === 'paragraph'
        && anchor.bodyBlockIndex === tableCells[0].bodyBlockIndex - 1
        && normalizeTemplateTitle(anchor.text) === title));
      const titleInTable = Boolean(title && tableCells.some(cell => normalizeTemplateTitle(cell.text) === title));
      const titleScore = nearbyTitle || titleInTable ? 100 : 0;
      const sourceHeaders = candidate.headers.map(normalizeTableLabel);
      for (const [headerIndex, row] of orderedRows.entries()) {
        const header = row.map(cell => normalizeTableLabel(cell.text));
        const score = header.filter(value => value && sourceHeaders.includes(value)).length;
        const matchesEnoughColumns = score >= (titleScore ? 1 : 2);
        if (matchesEnoughColumns && score + titleScore > bestScore) {
          bestScore = score + titleScore;
          source = candidate;
          templateHeaderIndex = headerIndex;
        }
      }
    }
    if (!source) continue;
    const header = orderedRows[templateHeaderIndex].map(cell => normalizeTableLabel(cell.text));
    const sourceHeader = source.headers.map(normalizeTableLabel);
    for (let rowIndex = 0; rowIndex < source.rows.length && templateHeaderIndex + rowIndex + 1 < orderedRows.length; rowIndex += 1) {
      const targetRow = orderedRows[templateHeaderIndex + rowIndex + 1];
      const sourceRow = source.rows[rowIndex] || [];
      for (let column = 0; column < targetRow.length; column += 1) {
        const target = targetRow[column];
        if (!target.fillable || target.text.trim()) continue;
        const key = header[column];
        const sourceColumn = sourceHeader.findIndex(value => value && value === key);
        const value = sourceColumn >= 0 ? String(sourceRow[sourceColumn] || '').trim() : '';
        if (!value) continue;
        result.push({ anchor: { ...target, mode: 'replace' }, value });
      }
    }
  }
  return result;
}

function sanitizeBrokenOfficialDateText(value: string): string {
  return String(value || '')
    .replace(/(\d{4})\s*年\s*(?:【待补充：月】|_+)\s*月\s*(?:【待补充：日】|_+)\s*日/gu, '$1年××月××日')
    .replace(/【待补充：年】\s*年\s*【待补充：月】\s*月\s*【待补充：日】\s*日/gu, '××年××月××日');
}

function normalizeGeneratedText(value: string, options: { keepKnowledgeImages?: boolean } = {}): string {
  const prepared = String(value || '').replace(/\r\n?/g, '\n');
  const strippedSource = options.keepKnowledgeImages ? prepared : stripKnowledgeImageMarkdown(prepared);
  const stripped = stripGeneratedTablesFromText(strippedSource);
  const lines = stripped.split('\n');
  const cleaned: string[] = [];
  for (const raw of lines) {
    if (options.keepKnowledgeImages && isStandaloneKnowledgeImageLine(raw)) {
      cleaned.push(raw.trim());
      continue;
    }
    let line = raw
      .replace(/^\s{0,3}#{1,6}\s+/u, '')
      .replace(/\*\*(.*?)\*\*/gu, '$1')
      .replace(/__(.*?)__/gu, '$1')
      .replace(/`([^`]*)`/gu, '$1')
      .replace(/^\s*[-*+]\s+/u, '• ')
      .trimEnd();
    if (/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/u.test(line)) continue;
    if (/^\s*\|/.test(line) && /\|\s*$/.test(line)) {
      line = line.replace(/^\s*\|\s*/u, '').replace(/\s*\|\s*$/u, '').replace(/\s*\|\s*/gu, '；');
    }
    cleaned.push(sanitizeBrokenOfficialDateText(line));
  }
  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function sourceHash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function isFillableText(value: string): boolean {
  return isBarePlaceholderText(value) || isLabeledPlaceholderText(value);
}

const INSTRUCTIONAL_SLOT_PATTERNS = [
  /此处应(?:该)?(?:写|填写|填入|填报|说明|列出)/u,
  /应(?:在此|于此处)?(?:写|填写|填入|填报).{0,24}(?:价格|报价|单价|总价|金额|偏离|偏差|响应)/u,
  /按.{0,16}要求填写/u,
  /请(?:填写|写明|列出|说明|补充)/u,
  /须(?:填写|写明|列出|注明)/u,
  /应当填写/u,
  /填写(?:本栏|下表|下列|以下)?(?:价格|报价|偏离|偏差|内容)/u,
  /（[^）]{0,40}(?:此处|应写|应该写|按.{0,8}要求填写)[^）]{0,40}）/u,
];

export function isInstructionalRequirementText(value: string): boolean {
  const raw = String(value || '').trim();
  const compact = raw.replace(/\s+/g, '');
  if (!compact || compact.length > 120) return false;
  if (isBarePlaceholderText(raw) || isShortPlaceholderText(raw) || isLabeledPlaceholderText(raw)) return false;
  return INSTRUCTIONAL_SLOT_PATTERNS.some((pattern) => pattern.test(raw) || pattern.test(compact));
}

export function classifyOfficialSlot(text: string): OfficialSlotKind {
  const raw = String(text || '');
  if (isBarePlaceholderText(raw) || isShortPlaceholderText(raw) || isLabeledPlaceholderText(raw)) return 'blank';
  const labeled = raw.match(/^(\s*([^：:\n]{1,40}?)[：:])([\s\S]*)$/u);
  if (labeled && isInstructionalRequirementText(labeled[3])) return 'instructional';
  if (isInstructionalRequirementText(raw)) return 'instructional';
  return 'none';
}

const JUDGEMENT_TABLE_HEADER_PATTERN = /报价|单价|总价|金额|投标价|偏离|偏差|响应情况|是否响应|差异/;

export function tableRequiresJudgement(headers: string[], nearbyText = ''): boolean {
  const joined = [...headers, nearbyText].join(' ');
  if (JUDGEMENT_TABLE_HEADER_PATTERN.test(joined)) return true;
  if (isInstructionalRequirementText(nearbyText)) return true;
  return headers.some((header) => isInstructionalRequirementText(header));
}

function isSimpleParagraph(paragraph: XmlElement): boolean {
  if (paragraph.name !== 'w:p') return false;
  return paragraph.children.every(child => {
    if (['w:proofErr', 'w:bookmarkStart', 'w:bookmarkEnd', 'w:commentRangeStart', 'w:commentRangeEnd'].includes(child.name)) return true;
    if (child.name === 'w:pPr') return descendants(child, 'w:sectPr').length === 0;
    if (child.name !== 'w:r') return false;
    return child.children.every(runChild => runChild.name === 'w:rPr'
      || ['w:t', 'w:tab', 'w:br', 'w:cr', 'w:lastRenderedPageBreak'].includes(runChild.name));
  });
}

function documentXml(zip: { getEntry(name: string): { getData(): Buffer } | null }): string {
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('DOCX package has no word/document.xml');
  return entry.getData().toString('utf8');
}

function bodyBlocks(xml: string): { tree: XmlElement; body: XmlElement; blocks: XmlElement[] } {
  const tree = parseXmlTree(xml);
  const body = descendants(tree, 'w:body')[0];
  if (!body) throw new Error('DOCX package has no document body');
  const unsupported = body.children.find(child => !['w:p', 'w:tbl', 'w:sectPr', 'w:bookmarkStart', 'w:bookmarkEnd'].includes(child.name));
  if (unsupported) throw new Error(`DOCX body contains an unsupported direct structure (${unsupported.name}); preserving its output range cannot be guaranteed`);
  const blocks = body.children.filter(child => child.name === 'w:p' || child.name === 'w:tbl');
  return { tree, body, blocks };
}

export function inspectDocxTemplate(buffer: Buffer): DocxTemplateInspection {
  const hash = sourceHash(buffer);
  const xml = documentXml(new AdmZip(buffer));
  const { blocks } = bodyBlocks(xml);
  const anchors: DocxTemplateAnchorCandidate[] = [];
  const bodyBlockIds: string[] = [];
  let paragraphIndex = 0;
  let tableIndex = 0;
  for (const [bodyBlockIndex, block] of blocks.entries()) {
    if (block.name === 'w:p') {
      const id = `p:${paragraphIndex++}`;
      bodyBlockIds.push(id);
      const text = textOf(xml, block);
      const style = block.children.find(child => child.name === 'w:pPr')?.children.find(child => child.name === 'w:pStyle');
      anchors.push({
        id, kind: 'paragraph', sourceFileHash: hash, expectedText: text,
        text, fillable: isFillableText(text) && isSimpleParagraph(block), canInsertAfter: isSimpleParagraph(block), bodyBlockIndex, location: `正文段落 ${paragraphIndex}${text ? `：${text.slice(0, 80)}` : '（空白）'}`,
        styleId: style ? attr(xml.slice(style.start, style.openEnd), 'val') : undefined,
      });
      continue;
    }
    const currentTableIndex = tableIndex++;
    bodyBlockIds.push(`tbl:${currentTableIndex}`);
    const rows = block.children.filter(child => child.name === 'w:tr');
    rows.forEach((row, rowIndex) => row.children.filter(cell => cell.name === 'w:tc').forEach((cell, cellIndex) => {
      const id = `tbl:${currentTableIndex}:r:${rowIndex}:c:${cellIndex}`;
      const text = textOf(xml, cell);
      const simpleParagraphs = cell.children.filter(child => child.name === 'w:p');
      const simpleCell = simpleParagraphs.length === 1 && isSimpleParagraph(simpleParagraphs[0]) && descendants(cell, 'w:tbl').length === 0;
      anchors.push({
        id, kind: 'table-cell', sourceFileHash: hash, expectedText: text, text, fillable: isFillableText(text) && simpleCell, canInsertAfter: false, bodyBlockIndex,
        location: `表格 ${currentTableIndex + 1} 第 ${rowIndex + 1} 行第 ${cellIndex + 1} 列${text ? `：${text.slice(0, 80)}` : '（空白）'}`,
      });
    }));
  }
  return { sourceFileHash: hash, anchors, bodyBlockIds };
}

function parseHeadingOrdinal(raw: string): number | undefined {
  const value = String(raw || '').trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (value in digits) return digits[value];
  const ten = value.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/u);
  if (ten) return (ten[1] ? digits[ten[1]] : 1) * 10 + (ten[2] ? digits[ten[2]] : 0);
  return undefined;
}

export function parseChapterHeading(text: string): { level: number; ordinal?: number; tag: string } | undefined {
  const compact = String(text || '').replace(/[\s\u3000]+/g, '').trim();
  if (!compact) return undefined;
  const chapter = compact.match(/^第([一二三四五六七八九十百千零〇两0-9]+)(部分|章节|章|编|篇|节|卷|部)/u);
  if (chapter) {
    const tag = chapter[2];
    const level = tag === '节' ? 2 : 1;
    return { level, ordinal: parseHeadingOrdinal(chapter[1]), tag };
  }
  const bare = compact.replace(/[：:。；;，,、（）()【】［］[\]{}]/g, '');
  if (/^(?:附件|附录)(?:目录)?$/.test(bare)) return { level: 1, tag: 'annex' };
  return undefined;
}

export function isFormatEntryTitle(text: string): boolean {
  const title = normalizeTemplateTitle(text);
  return /^(?:投标文件格式|响应文件格式|投标文件组成及格式|响应文件组成及格式|投标文件编制说明|响应文件编制说明)$/.test(title);
}

function paragraphHeadingLevel(xml: string, block: XmlElement, styles: ResolvedStyleTypography[]): number | undefined {
  if (block.name !== 'w:p') return undefined;
  const pPrXml = paragraphPropertiesXml(xml, block);
  const outline = pPrXml.match(/<w:outlineLvl\s+w:val="(\d+)"/);
  if (outline) return Number(outline[1]) + 1;
  const styleId = paragraphStyleId(pPrXml);
  const style = styles.find((item) => item.styleId === styleId);
  return style?.headingLevel;
}

function shouldSkipRepeatedFormatHeading(formatHeadingText: string, text: string): boolean {
  const current = normalizeTemplateTitle(text);
  const format = normalizeTemplateTitle(formatHeadingText);
  if (!current || !format) return false;
  if (current === format) return true;
  if (current === normalizeTemplateTitle('投标文件') || current === normalizeTemplateTitle('响应文件')) return true;
  return false;
}

function adjustFormatScopeStart(xml: string, blocks: XmlElement[], formatHeadingIndex: number): number {
  let startBlockIndex = formatHeadingIndex;
  let blankRun = 0;
  for (let index = formatHeadingIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index];
    const text = block.name === 'w:p' ? textOf(xml, block).trim() : '';
    if (block.name === 'w:p' && !text) {
      blankRun += 1;
      continue;
    }
    if (blankRun >= 2 && text) {
      startBlockIndex = index;
      break;
    }
    blankRun = 0;
  }
  return startBlockIndex;
}

function findFormatScopeEnd(xml: string, blocks: XmlElement[], formatHeading: { text: string; bodyBlockIndex: number }, stylesXml?: string): { endBlockIndex: number; endReason: FormatScopeEndReason; endHeadingText?: string } {
  const last = blocks.length - 1;
  const styles = parseDocumentStyles(stylesXml);
  const formatBlock = blocks[formatHeading.bodyBlockIndex];
  const formatStyleLevel = formatBlock ? paragraphHeadingLevel(xml, formatBlock, styles) : undefined;
  const formatChapter = parseChapterHeading(formatHeading.text);
  const formatIsChapter = Boolean(formatChapter?.level === 1 || isFormatEntryTitle(formatHeading.text) || formatStyleLevel === 1);
  const effectiveFormatLevel = formatStyleLevel || (formatIsChapter ? 1 : undefined);

  for (let index = formatHeading.bodyBlockIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.name !== 'w:p') continue;
    const text = textOf(xml, block).trim();
    if (!text || isShortOfficialLabel(text)) continue;
    if (shouldSkipRepeatedFormatHeading(formatHeading.text, text)) continue;
    if (isFormatEntryTitle(text)) continue;

    const styleLevel = paragraphHeadingLevel(xml, block, styles);
    if (effectiveFormatLevel && styleLevel && styleLevel <= effectiveFormatLevel) {
      return { endBlockIndex: Math.max(formatHeading.bodyBlockIndex, index - 1), endReason: 'next-same-level-heading', endHeadingText: text };
    }

    const chapter = parseChapterHeading(text);
    if (!chapter || !formatIsChapter || chapter.level > (formatChapter?.level || 1)) continue;
    if (formatChapter?.ordinal != null && chapter.ordinal != null && chapter.ordinal <= formatChapter.ordinal && chapter.tag === formatChapter.tag) {
      continue;
    }
    return { endBlockIndex: Math.max(formatHeading.bodyBlockIndex, index - 1), endReason: 'next-same-level-heading', endHeadingText: text };
  }
  return { endBlockIndex: last, endReason: 'end-of-document' };
}

export function selectFormatHeading(inspection: DocxTemplateInspection, formatHeadings?: FormatScopeCandidate[]): DocxTemplateAnchorCandidate | undefined {
  const formatCandidates = formatHeadings?.length
    ? formatHeadings
    : [{ heading: '投标文件格式', normalizedHeading: normalizeTemplateTitle('投标文件格式'), evidence: 'test/default candidate' }];
  return [...inspection.anchors]
    .filter((anchor) => anchor.kind === 'paragraph'
      && formatCandidates.some((candidate) => formatHeadingTitlesEquivalent(candidate.heading, anchor.text)))
    .sort((a, b) => {
      const score = (value: string): number => {
        const title = normalizeTemplateTitle(value);
        let result = 0;
        if (/^(投标文件格式|响应文件格式|投标文件编制说明|响应文件组成及格式)$/.test(title)) result += 100;
        if (/(技术文件格式|商务文件格式|报价文件格式|附件格式)$/.test(title)) result += 60;
        if (/(封装|质疑|投诉|价格评审相关附件)/.test(title)) result -= 50;
        return result;
      };
      return score(b.text) - score(a.text) || a.bodyBlockIndex - b.bodyBlockIndex;
    })[0];
}

export function resolveFormatScopeRange(source: Buffer, formatHeadings?: FormatScopeCandidate[]): FormatScopeRange | undefined {
  const inspection = inspectDocxTemplate(source);
  const zip = new AdmZip(source);
  const xml = documentXml(zip);
  const { blocks } = bodyBlocks(xml);
  const stylesXml = zip.getEntry('word/styles.xml')?.getData().toString('utf8');
  const formatHeading = selectFormatHeading(inspection, formatHeadings);
  if (!formatHeading) return undefined;
  const startBlockIndex = adjustFormatScopeStart(xml, blocks, formatHeading.bodyBlockIndex);
  const end = findFormatScopeEnd(xml, blocks, formatHeading, stylesXml);
  const endBlockIndex = Math.max(startBlockIndex, end.endBlockIndex);
  return {
    startBlockIndex,
    endBlockIndex,
    formatHeadingText: formatHeading.text,
    endReason: end.endReason,
    endHeadingText: end.endHeadingText,
  };
}

/**
 * Fill an uploaded Word template without requiring a prior structure-review
 * record. Matching is deliberately conservative: only an existing paragraph
 * whose text matches an outline title is used, and content is written into an
 * immediately following blank paragraph when one exists. The original OOXML
 * package (headers, footers, tables, images, sections and relationships) is
 * otherwise retained byte-for-byte.
 */
export function compileAutoDocxTemplate(source: Buffer, outline: unknown, options: { allowedTitles?: Set<string>; fixedTitles?: Set<string>; formatHeadings?: FormatScopeCandidate[]; fixedFieldValues?: FixedFieldValueMap; fixedTableSources?: FixedTableSource[]; indexTableSources?: FixedTableSource[]; instructionalFills?: OfficialInstructionalFill[]; knowledgeImageContext?: KnowledgeImageResolveContext } = {}): AutoDocxCompileResult {
  const inspection = inspectDocxTemplate(source);
  const sourceZip = new AdmZip(source);
  const templateXml = documentXml(sourceZip);
  const templateBlocks = bodyBlocks(templateXml).blocks;
  const stylesXml = sourceZip.getEntry('word/styles.xml')?.getData().toString('utf8');
  // A tender source DOCX normally contains both the instructions and the
  // appendixed "投标文件格式" section. The output must start at that section
  // and stop before the next same-level heading, otherwise later annexes or
  // unrelated chapters would be copied into the bid format booklet.
  const formatHeading = selectFormatHeading(inspection, options.formatHeadings);
  const formatScope = resolveFormatScopeRange(source, options.formatHeadings);
  const startBlockIndex = formatScope?.startBlockIndex ?? (formatHeading?.bodyBlockIndex ?? -1);
  const endBlockIndex = formatScope?.endBlockIndex ?? (inspection.bodyBlockIds.length - 1);
  const scopeFound = Boolean(formatHeading && formatScope && startBlockIndex >= 0 && endBlockIndex >= startBlockIndex);
  const scope: DocxTemplateScope | undefined = scopeFound ? {
    sourceFileHash: inspection.sourceFileHash,
    startBlockId: inspection.bodyBlockIds[startBlockIndex],
    endBlockId: inspection.bodyBlockIds[endBlockIndex],
    startBlockIndex,
    endBlockIndex,
  } : undefined;
  const paragraphs = inspection.anchors
    .filter(anchor => anchor.kind === 'paragraph')
    .filter(anchor => !scopeFound || isBlockInFormatScope(anchor.bodyBlockIndex, startBlockIndex, endBlockIndex))
    .sort((a, b) => a.bodyBlockIndex - b.bodyBlockIndex);
  const insertableParagraphs = paragraphs.filter(anchor => anchor.canInsertAfter);
  const fixedAnchors = new Set(
    inspection.anchors
      .map(anchor => normalizeTemplateTitle(anchor.text))
      .filter(Boolean),
  );
  const fixedTitles = options.fixedTitles || new Set<string>();
  const unmatchedFixedTitles = [...fixedTitles].filter(title => !fixedAnchors.has(title));
  const usedAnchors = new Set<string>();
  const placedTitleKeys = new Set<string>();
  const fills: DocxTemplateFill[] = [];
  const unmatchedTitles: string[] = [];
  const items: Array<{ title: string; content: string }> = [];
  flattenAutoOutline(outline, items);
  const generatedTableSources: FixedTableSource[] = [];
  for (const item of items) {
    generatedTableSources.push(...parseGeneratedTableSources(item.content, item.title));
  }

  const officialImagesForItem = (item: { title: string; content: string }): OfficialFillImage[] => {
    if (isShortOfficialLabel(item.title) || isCoverOrFrontMatterTitle(item.title)) return [];
    return officialFillImagesFromResolved(resolveKnowledgeImagesFromContent(item.content, options.knowledgeImageContext));
  };

  const generatedBodyFill = (anchor: DocxTemplateAnchor, body: string, item: { title: string; content: string }): DocxTemplateFill => {
    const images = officialImagesForItem(item);
    return { anchor, value: body, images: images.length ? images : undefined };
  };

  const markUsed = (...anchors: Array<{ id: string } | undefined>) => {
    for (const anchor of anchors) if (anchor) usedAnchors.add(anchor.id);
  };

  const markTitlePlaced = (title: string) => {
    const key = autoOutlineTitleKey(title);
    if (key) placedTitleKeys.add(key);
  };

  const titleAlreadyPlaced = (title: string): boolean => {
    const key = autoOutlineTitleKey(title);
    return Boolean(key && placedTitleKeys.has(key));
  };

  const findHeading = (title: string): DocxTemplateAnchorCandidate | undefined => {
    const unused = paragraphs.filter(anchor => !usedAnchors.has(anchor.id) && String(anchor.text || '').trim());
    const strict = unused.filter(anchor => normalizeTemplateTitle(anchor.text) === normalizeTemplateTitle(title));
    if (strict.length) return strict[0];
    const loose = unused.filter(anchor => titlesEquivalent(anchor.text, title));
    return loose.length === 1 ? loose[0] : undefined;
  };

  const headingFollowedByTable = (heading: DocxTemplateAnchorCandidate): boolean => {
    const immediate = templateBlocks[heading.bodyBlockIndex + 1];
    if (immediate?.name === 'w:tbl') return true;
    const title = String(heading.text || '').replace(/\s+/g, '');
    if (!/(?:表|一览表|清单|索引表)$/u.test(title)) return false;
    let skipped = 0;
    for (let index = heading.bodyBlockIndex + 1; index < templateBlocks.length && skipped < 6; index += 1) {
      const block = templateBlocks[index];
      if (block.name === 'w:tbl') return true;
      if (block.name !== 'w:p') return false;
      const text = textOf(templateXml, block).trim();
      if (!text) continue;
      if (text.length <= 80 && /^(?:投标人务必|（|说明|注[:：]|适用于|备注[:：]?)/u.test(text)) {
        skipped += 1;
        continue;
      }
      if (text.length <= 80 && (titlesEquivalent(text, heading.text) || normalizeTemplateTitle(text) === normalizeTemplateTitle(heading.text))) {
        skipped += 1;
        continue;
      }
      return false;
    }
    return false;
  };

  // Fill short cover/form labels from known facts first, so generated chapter
  // prose cannot occupy the same official slot twice.
  const shortFieldFills = scopeFound
    ? shortParagraphFieldFills(inspection, startBlockIndex, options.fixedFieldValues || {}, usedAnchors, endBlockIndex)
    : [];
  fills.push(...shortFieldFills);

  for (const item of items) {
    const wanted = normalizeTemplateTitle(item.title);
    if (!wanted) continue;
    if (options.allowedTitles && !isAllowedOfficialTitle(item.title, options.allowedTitles, fixedTitles)) {
      unmatchedTitles.push(item.title);
      continue;
    }
    const heading = findHeading(item.title);
    if (!heading) {
      if (titleAlreadyPlaced(item.title)) continue;
      if (!isShortOfficialLabel(item.title)) unmatchedTitles.push(item.title);
      continue;
    }
    const officialLayout = findOfficialSectionLayout(templateXml, templateBlocks, heading.bodyBlockIndex, heading.text || item.title, parseDocumentStyles(stylesXml));
    const visualTitle = officialLayout.visualTitleIndex != null
      ? paragraphs.find((anchor) => anchor.bodyBlockIndex === officialLayout.visualTitleIndex)
      : undefined;
    const leftoverAnchors = officialLayout.leftoverIndexes
      .map((index) => paragraphs.find((anchor) => anchor.bodyBlockIndex === index))
      .filter((anchor): anchor is DocxTemplateAnchorCandidate => Boolean(anchor));
    const instructionAnchors = officialLayout.instructionIndexes
      .map((index) => paragraphs.find((anchor) => anchor.bodyBlockIndex === index))
      .filter((anchor): anchor is DocxTemplateAnchorCandidate => Boolean(anchor));
    if (isShortOfficialLabel(item.title) || isShortOfficialLabel(heading.text)) {
      // Official short fields take a bare fact only, never generated commentary.
      const fact = extractBareFact(item.title, item.content)
        || extractBareFact(heading.text, item.content)
        || fieldValueForLabel(heading.text, options.fixedFieldValues || {});
      const slot = insertableParagraphs.find(anchor => !usedAnchors.has(anchor.id)
        && anchor.bodyBlockIndex === heading.bodyBlockIndex + 1
        && isReusableValueSlot(heading.text, anchor.text));
      if (fact && slot) {
        markUsed(heading, slot);
        fills.push({ anchor: { ...slot, mode: 'replace' }, value: fact });
      } else if (fact && heading.canInsertAfter) {
        markUsed(heading);
        fills.push({ anchor: { ...heading, mode: 'after' as const }, value: fact });
      } else {
        markUsed(heading, slot);
      }
      continue;
    }
    const itemTables = generatedTableSources.filter((source) => (
      normalizeTemplateTitle(source.title || '') === wanted
      || titlesEquivalent(source.title || '', item.title)
    ));
    const indexLike = looksLikeIndexTableContent(item.content);
    const stripped = stripGeneratedTablesFromText(item.content);
    const proseSource = indexLike ? stripIndexTableDumpLines(stripped) : stripped;
    const prose = normalizeGeneratedText(proseSource, { keepKnowledgeImages: true });

    const placeGeneratedAfterOfficialTitle = (value: string) => {
      const body = value || normalizeGeneratedText(item.content, { keepKnowledgeImages: true });
      const images = officialImagesForItem(item);
      if (!body && !images.length) {
        markUsed(heading, visualTitle, ...leftoverAnchors);
        markTitlePlaced(item.title);
        return true;
      }
      const leftover = leftoverAnchors.find((anchor) => !usedAnchors.has(anchor.id));
      if (leftover) {
        markUsed(heading, visualTitle, leftover, ...leftoverAnchors);
        fills.push(generatedBodyFill({ ...leftover, mode: 'replace', allowNonBlank: true, expectedText: leftover.text }, body, item));
        markTitlePlaced(item.title);
        return true;
      }
      const insertionAnchor = visualTitle || heading;
      const blankAfterTitle = insertableParagraphs.find((anchor) => !usedAnchors.has(anchor.id)
        && anchor.bodyBlockIndex === (visualTitle || heading).bodyBlockIndex + 1
        && !String(anchor.text || '').trim());
      if (blankAfterTitle) {
        markUsed(heading, visualTitle, blankAfterTitle);
        fills.push(generatedBodyFill(blankAfterTitle, body, item));
        markTitlePlaced(item.title);
        return true;
      }
      if (insertionAnchor.canInsertAfter && !usedAnchors.has(insertionAnchor.id)) {
        markUsed(heading, visualTitle, insertionAnchor);
        fills.push(generatedBodyFill({ ...insertionAnchor, mode: 'after' as const }, body, item));
        markTitlePlaced(item.title);
        return true;
      }
      return false;
    };

    if (officialLayout.kind === 'form') {
      // Official letters and forms are filled in place later. Never prepend a
      // second generated copy before the official visual title.
      markUsed(heading, visualTitle, ...leftoverAnchors);
      continue;
    }
    if (officialLayout.kind === 'table' || headingFollowedByTable(heading) || indexLike || itemTables.length) {
      // Official tables are filled later. Keep leftover-free surrounding prose
      // after the official visual title, but never dump a second unofficial table
      // or a duplicated copy of official instructions.
      if (prose && !generatedProseDuplicatesOfficial(prose, officialLayout.officialBodyTexts)) {
        if (!placeGeneratedAfterOfficialTitle(prose)) markUsed(heading, visualTitle, ...leftoverAnchors);
      } else {
        markUsed(heading, visualTitle, ...leftoverAnchors);
      }
      continue;
    }

    if (officialLayout.kind === 'self-draft' || officialLayout.kind === 'empty') {
      if (placeGeneratedAfterOfficialTitle(prose || normalizeGeneratedText(item.content, { keepKnowledgeImages: true }))) continue;
      if (titleAlreadyPlaced(item.title)) continue;
      unmatchedTitles.push(item.title);
      continue;
    }

    if (officialLayout.kind === 'instructions') {
      const body = prose || normalizeGeneratedText(item.content, { keepKnowledgeImages: true });
      if (!body || generatedProseDuplicatesOfficial(body, officialLayout.officialBodyTexts)) {
        markUsed(heading, visualTitle, ...instructionAnchors);
        continue;
      }
      const lastInstruction = [...instructionAnchors].reverse().find((anchor) => anchor.canInsertAfter && !usedAnchors.has(anchor.id));
      if (lastInstruction) {
        markUsed(heading, visualTitle, lastInstruction, ...instructionAnchors);
        fills.push(generatedBodyFill({ ...lastInstruction, mode: 'after' as const }, body, item));
        continue;
      }
      if (placeGeneratedAfterOfficialTitle(body)) continue;
      markUsed(heading, visualTitle, ...instructionAnchors);
      continue;
    }

    // Prefer the blank paragraph immediately after the official visual title
    // (or the heading when the section has no separate visual title).
    const titleAnchor = visualTitle || heading;
    const blank = insertableParagraphs.find(anchor => !usedAnchors.has(anchor.id)
      && anchor.bodyBlockIndex === titleAnchor.bodyBlockIndex + 1
      && !String(anchor.text || '').trim());
    if (blank) {
      markUsed(heading, visualTitle, blank);
      fills.push(generatedBodyFill(blank, prose || normalizeGeneratedText(item.content, { keepKnowledgeImages: true }), item));
      markTitlePlaced(item.title);
      continue;
    }
    if (titleAnchor.canInsertAfter && !usedAnchors.has(titleAnchor.id)) {
      markUsed(heading, visualTitle, titleAnchor);
      fills.push(generatedBodyFill({ ...titleAnchor, mode: 'after' as const }, prose || normalizeGeneratedText(item.content, { keepKnowledgeImages: true }), item));
      markTitlePlaced(item.title);
      continue;
    }
    if (titleAlreadyPlaced(item.title)) continue;
    unmatchedTitles.push(item.title);
  }

  const fixedFills = scopeFound
    ? fixedFieldFills(inspection, startBlockIndex, options.fixedFieldValues || {}, usedAnchors, endBlockIndex)
    : [];
  const tableFills = scopeFound
    ? fixedTableFills(inspection, startBlockIndex, options.fixedTableSources || [], endBlockIndex)
    : [];
  const generatedFillCount = fills.length - shortFieldFills.length;
  const unresolvedLabels = scopeFound
    ? unresolvedFixedFieldLabels(inspection, startBlockIndex, options.fixedFieldValues || {}, endBlockIndex)
    : [];
  fills.push(...fixedFills, ...tableFills);

  if (scopeFound && options.instructionalFills?.length) {
    const instructionalAnchors = inspection.anchors.filter((anchor) => {
      if (anchor.bodyBlockIndex < startBlockIndex || anchor.bodyBlockIndex > endBlockIndex) return false;
      if (classifyOfficialSlot(anchor.text) === 'instructional') return true;
      if (anchor.kind !== 'table-cell') return false;
      const tableMatch = /^tbl:(\d+):/.exec(anchor.id);
      if (!tableMatch) return false;
      const tableIndex = Number(tableMatch[1]);
      const tableAnchors = inspection.anchors.filter((item) => item.id.startsWith(`tbl:${tableIndex}:`));
      const headers = tableAnchors.filter((item) => /:r:0:c:/.test(item.id)).sort((a, b) => a.id.localeCompare(b.id)).map((item) => item.text);
      const nearby = inspection.anchors
        .filter((item) => item.kind === 'paragraph' && item.bodyBlockIndex < anchor.bodyBlockIndex)
        .sort((a, b) => b.bodyBlockIndex - a.bodyBlockIndex)[0]?.text || '';
      return tableRequiresJudgement(headers, nearby);
    });
    const eligible = new Set(instructionalAnchors.map((anchor) => anchor.id));
    for (const fill of options.instructionalFills) {
      const anchor = instructionalAnchors.find((item) => item.id === fill.anchorId);
      const value = String(fill.value || '').trim();
      if (!anchor || !eligible.has(anchor.id) || usedAnchors.has(anchor.id) || !value) continue;
      usedAnchors.add(anchor.id);
      fills.push({ anchor: { ...anchor, mode: 'replace', allowNonBlank: true, expectedText: anchor.text }, value });
    }
  }

  const typographyPalette = extractOfficialTypographyPalette(templateXml, templateBlocks, Math.max(0, startBlockIndex), stylesXml);
  let buffer = scope ? compileAnchoredDocx(source, fills, scope, { typography: typographyPalette }) : source;
  let patchedInlineCount = 0;
  let filledIndexRowCount = 0;
  if (scopeFound) {
    const patched = applyOfficialSlotPatches(buffer, {
      typography: typographyPalette,
      fixedFieldValues: options.fixedFieldValues || {},
      indexTableSources: [
        ...(options.indexTableSources || []),
        ...(options.fixedTableSources || []),
        ...generatedTableSources,
      ],
    });
    buffer = patched.buffer;
    patchedInlineCount = patched.patchedInlineCount;
    filledIndexRowCount = patched.filledIndexRowCount;
  }

  return {
    buffer,
    filledCount: generatedFillCount,
    unmatchedTitles,
    scopeFound,
    preservedFixedCount: fixedTitles.size - unmatchedFixedTitles.length,
    unmatchedFixedTitles,
    filledFixedCount: fixedFills.length + shortFieldFills.length + patchedInlineCount,
    filledTableCellCount: tableFills.length + filledIndexRowCount,
    unresolvedFixedLabels: unresolvedLabels,
    scopeStartBlockIndex: scopeFound ? startBlockIndex : undefined,
    scopeEndBlockIndex: scopeFound ? endBlockIndex : undefined,
    scopeEndReason: formatScope?.endReason,
    scopeEndHeading: formatScope?.endHeadingText,
  };
}

function resolveAnchor(xml: string, anchor: DocxTemplateAnchor): { element: XmlElement; paragraph: XmlElement; currentText: string; bodyBlockIndex: number } {
  const { blocks } = bodyBlocks(xml);
  if (anchor.kind === 'paragraph') {
    const match = /^p:(\d+)$/.exec(anchor.id);
    const paragraph = match ? blocks.filter(block => block.name === 'w:p')[Number(match[1])] : undefined;
    if (!paragraph) throw new Error(`Template paragraph anchor was not found: ${anchor.id}`);
    return { element: paragraph, paragraph, currentText: textOf(xml, paragraph), bodyBlockIndex: blocks.indexOf(paragraph) };
  }
  const match = /^tbl:(\d+):r:(\d+):c:(\d+)$/.exec(anchor.id);
  if (!match) throw new Error(`Invalid table-cell anchor: ${anchor.id}`);
  const tableIndex = Number(match[1]);
  const rowIndex = Number(match[2]);
  const cellIndex = Number(match[3]);
  const table = blocks.filter(block => block.name === 'w:tbl')[tableIndex];
  const bodyBlockIndex = table ? blocks.indexOf(table) : -1;
  const row = table?.children.filter(child => child.name === 'w:tr')[rowIndex];
  const cell = row?.children.filter(child => child.name === 'w:tc')[cellIndex];
  const paragraphs = cell?.children.filter(child => child.name === 'w:p') || [];
  if (!cell || paragraphs.length !== 1) throw new Error(`Table-cell anchor must resolve to a cell with exactly one paragraph: ${anchor.id}`);
  return { element: cell, paragraph: paragraphs[0], currentText: textOf(xml, cell), bodyBlockIndex };
}

export interface CompileAnchoredDocxOptions {
  allowReplaceNonBlank?: boolean;
  allowEmptyValue?: boolean;
  typography?: OfficialTypographyPalette;
}


function lookupRegisteredOfficialImage(
  registered: RegisteredOfficialImage[],
  segment: { documentId: string; fileName: string },
): RegisteredOfficialImage | undefined {
  const key = officialImageKey({ documentId: segment.documentId, fileName: segment.fileName });
  return registered.find((image) => officialImageKey(image) === key)
    || registered.find((image) => image.fileName === segment.fileName);
}

function officialGeneratedBodyXml(
  xml: string,
  paragraph: XmlElement,
  text: string,
  styleParagraph: XmlElement,
  separateParagraphs: boolean,
  typographyPalette: OfficialTypographyPalette | undefined,
  typographyStyles: Array<{ styleId: string; rPrXml: string; pPrXml: string }> | undefined,
  registeredImages: RegisteredOfficialImage[],
): string {
  const segments = splitGeneratedTextAndKnowledgeImages(text);
  const used = new Set<RegisteredOfficialImage>();
  const parts: string[] = [];
  const pushText = (value: string, alreadyEmitted: boolean) => {
    if (!String(value || '').trim()) return;
    parts.push(paragraphXmlWithText(
      xml,
      paragraph,
      value,
      styleParagraph,
      separateParagraphs || alreadyEmitted,
      typographyPalette,
      typographyStyles,
    ));
  };
  if (!segments.some((segment) => segment.kind === 'image')) {
    pushText(String(text || ''), false);
    const leftover = officialImageParagraphsXml(registeredImages);
    return appendXmlPreservingSectPr(parts.join(''), leftover);
  }
  for (const segment of segments) {
    if (segment.kind === 'text') {
      pushText(segment.text, parts.length > 0);
      continue;
    }
    const image = lookupRegisteredOfficialImage(registeredImages, segment);
    if (!image) continue;
    used.add(image);
    parts.push(officialImageParagraphXml(image));
  }
  const leftover = registeredImages.filter((image) => !used.has(image));
  return appendXmlPreservingSectPr(parts.join(''), officialImageParagraphsXml(leftover));
}

export function compileAnchoredDocx(
  source: Buffer,
  fills: DocxTemplateFill[],
  scope?: DocxTemplateScope,
  options?: CompileAnchoredDocxOptions,
): Buffer {
  const hash = sourceHash(source);
  const zip = new AdmZip(source);
  const xml = documentXml(zip);
  const { blocks } = bodyBlocks(xml);
  const used = new Set<string>();
  const edits: TextEdit[] = [];
  const typographyPalette = options?.typography || extractOfficialTypographyPaletteFromDocx(source, scope?.startBlockIndex);
  const typographyStyles = parseDocumentStyles(zip.getEntry('word/styles.xml')?.getData().toString('utf8'));

  const imagesByFill = new Map<DocxTemplateFill, ReturnType<typeof registerOfficialImages>>();
  const imagesToRegister: OfficialFillImage[] = [];
  for (const fill of fills) {
    if (fill.anchor.kind !== 'paragraph' || !fill.images?.length) continue;
    imagesToRegister.push(...fill.images);
  }
  const registeredImages = registerOfficialImages(zip, imagesToRegister);
  let registeredOffset = 0;
  for (const fill of fills) {
    if (fill.anchor.kind !== 'paragraph' || !fill.images?.length) continue;
    const count = fill.images.length;
    imagesByFill.set(fill, registeredImages.slice(registeredOffset, registeredOffset + count));
    registeredOffset += count;
  }

  for (const fill of fills) {
    const { anchor, value } = fill;
    const fillImages = anchor.kind === 'paragraph' ? (imagesByFill.get(fill) || []) : [];
    if (anchor.sourceFileHash !== hash) throw new Error(`Template hash does not match anchor ${anchor.id}`);
    if (!String(value || '').trim() && !fillImages.length && !options?.allowEmptyValue) throw new Error(`Fill value is empty for anchor ${anchor.id}`);
    if (used.has(anchor.id)) throw new Error(`Template anchor is assigned more than once: ${anchor.id}`);
    const resolved = resolveAnchor(xml, anchor);
    if (resolved.currentText !== anchor.expectedText) throw new Error(`Template anchor content changed since review: ${anchor.id}`);
    if (resolved.bodyBlockIndex !== anchor.bodyBlockIndex) throw new Error(`Template anchor path changed since review: ${anchor.id}`);
    const mode = anchor.mode || 'replace';
    if (mode === 'after' && (anchor.kind !== 'paragraph' || !isSimpleParagraph(resolved.paragraph))) {
      throw new Error(`Insertion-after anchor is unsupported at ${anchor.id}`);
    }
    if (mode === 'replace' && !options?.allowReplaceNonBlank && !anchor.allowNonBlank && !isFillableText(anchor.expectedText)) {
      // Leave a single unfillable slot unchanged instead of aborting the whole compile.
      continue;
    }
    used.add(anchor.id);
    if (scope && (resolved.bodyBlockIndex < scope.startBlockIndex || resolved.bodyBlockIndex > scope.endBlockIndex)) throw new Error(`Filled anchor lies outside the confirmed output scope: ${anchor.id}`);
    const typographyParagraph = pickTypographyParagraph(
      xml,
      blocks,
      resolved.paragraph,
      resolved.bodyBlockIndex,
      mode === 'after' ? 'after' : 'replace',
      headingStyleIdsFromPalette(typographyPalette),
      typographyStyles,
    );
    if (anchor.kind !== 'paragraph') {
      const cellText = stripKnowledgeImageMarkdown(String(value || ''));
      const cellXml = String(cellText || '').trim()
        ? paragraphXmlWithText(xml, resolved.paragraph, cellText, typographyParagraph, false, typographyPalette, typographyStyles)
        : xml.slice(resolved.paragraph.start, resolved.paragraph.end);
      edits.push({
        start: resolved.element.start,
        end: resolved.element.end,
        value: xml.slice(resolved.element.start, resolved.paragraph.start) + cellXml + xml.slice(resolved.paragraph.end, resolved.element.end),
      });
    } else {
      const bodyXml = officialGeneratedBodyXml(
        xml,
        resolved.paragraph,
        value,
        typographyParagraph,
        mode === 'after',
        typographyPalette,
        typographyStyles,
        fillImages,
      );
      if (mode === 'after') {
        edits.push({ start: resolved.element.end, end: resolved.element.end, value: bodyXml });
      } else {
        edits.push({
          start: resolved.element.start,
          end: resolved.element.end,
          value: bodyXml || xml.slice(resolved.element.start, resolved.element.end),
        });
      }
    }
  }

  if (scope) {
    if (scope.sourceFileHash !== hash) throw new Error('Template hash does not match confirmed output scope');
    const start = blocks.findIndex((_block, index) => blockIdAt(blocks, index) === scope.startBlockId);
    const end = blocks.findIndex((_block, index) => blockIdAt(blocks, index) === scope.endBlockId);
    if (start !== scope.startBlockIndex || end !== scope.endBlockIndex) throw new Error('Confirmed output scope positions changed since review');
    if (start < 0 || end < start) throw new Error('Confirmed output scope is missing or reversed');
    const body = bodyBlocks(xml).body;
    const bodySection = body.children.find(child => child.name === 'w:sectPr');
    if (!bodySection) throw new Error('DOCX package has no terminal section layout');
    let selectedSection: XmlElement | undefined;
    for (let index = end; index < blocks.length && !selectedSection; index += 1) {
      const candidate = descendants(blocks[index], 'w:sectPr')[0];
      if (candidate) selectedSection = candidate;
    }
    const sectionXml = selectedSection ? xml.slice(selectedSection.start, selectedSection.end) : xml.slice(bodySection.start, bodySection.end);
    edits.push({ start: bodySection.start, end: bodySection.end, value: sectionXml });
    const bookmarkMarkers = body.children
      .filter(child => child.name === 'w:bookmarkStart' || child.name === 'w:bookmarkEnd')
      .map(element => ({
        element,
        kind: element.name === 'w:bookmarkStart' ? 'start' as const : 'end' as const,
        id: attr(xml.slice(element.start, element.openEnd), 'id') || '',
        boundary: body.children.slice(0, body.children.indexOf(element)).filter(child => child.name === 'w:p' || child.name === 'w:tbl').length,
      }));
    const bookmarkIds = new Map<string, { start?: number; end?: number }>();
    for (const marker of bookmarkMarkers) {
      const pair = bookmarkIds.get(marker.id) || {};
      pair[marker.kind] = marker.boundary;
      bookmarkIds.set(marker.id, pair);
    }
    const retainedBookmarkIds = new Set([...bookmarkIds.entries()]
      .filter(([, pair]) => pair.start !== undefined && pair.end !== undefined
        && pair.start >= start && pair.start <= end + 1 && pair.end >= start && pair.end <= end + 1)
      .map(([id]) => id));
    for (const marker of bookmarkMarkers) {
      if (!retainedBookmarkIds.has(marker.id)) edits.push({ start: marker.element.start, end: marker.element.end, value: '' });
    }
    for (let index = 0; index < blocks.length; index += 1) {
      if (index >= start && index <= end) continue;
      const block = blocks[index];
      if (edits.some(edit => edit.start >= block.start && edit.end <= block.end)) {
        throw new Error('A filled anchor lies outside the confirmed output scope');
      }
      edits.push({ start: block.start, end: block.end, value: '' });
    }
  }

  // Equal start offsets happen when an insert-after sits at the next paragraph's
  // start. Apply the wider replace first when walking backward so the insert
  // remains a zero-width edit at that boundary instead of overlapping it.
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let outputXml = xml;
  let previousStart = Number.POSITIVE_INFINITY;
  for (const edit of edits) {
    if (edit.end > previousStart) throw new Error('Template edits overlap');
    outputXml = outputXml.slice(0, edit.start) + edit.value + outputXml.slice(edit.end);
    previousStart = edit.start;
  }
  const painted = bodyBlocks(outputXml);
  outputXml = applyOfficialTypographyToXml(outputXml, painted.blocks, 0, painted.blocks.length - 1, typographyPalette, typographyStyles);
  outputXml = lockOfficialTableWidthsInXml(outputXml);
  outputXml = ensureDocumentDrawingNamespaces(outputXml);
  zip.updateFile('word/document.xml', Buffer.from(outputXml, 'utf8'));
  return zip.toBuffer();
}

function blockIdAt(blocks: XmlElement[], targetIndex: number): string {
  const block = blocks[targetIndex];
  if (block.name === 'w:p') return `p:${blocks.slice(0, targetIndex + 1).filter(item => item.name === 'w:p').length - 1}`;
  return `tbl:${blocks.slice(0, targetIndex + 1).filter(item => item.name === 'w:tbl').length - 1}`;
}

export interface EditableWordBlock {
  id: string;
  kind: DocxAnchorKind;
  text: string;
  expectedText: string;
  sourceFileHash: string;
  bodyBlockIndex: number;
  styleId?: string;
  editable: boolean;
  blank: boolean;
  placeholder: boolean;
  location: string;
  tableId?: string;
  rowIndex?: number;
  cellIndex?: number;
}

export interface EditableWordDocument {
  sourceFileHash: string;
  blocks: EditableWordBlock[];
}

export function buildEditableWordDocument(buffer: Buffer): EditableWordDocument {
  const inspection = inspectDocxTemplate(buffer);
  return {
    sourceFileHash: inspection.sourceFileHash,
    blocks: inspection.anchors.map((anchor) => {
      const normalized = String(anchor.text || '').replace(/\s+/g, '');
      const tableMatch = /^tbl:(\d+):r:(\d+):c:(\d+)$/.exec(anchor.id);
      return {
        id: anchor.id,
        kind: anchor.kind,
        text: anchor.text,
        expectedText: anchor.expectedText,
        sourceFileHash: anchor.sourceFileHash,
        bodyBlockIndex: anchor.bodyBlockIndex,
        styleId: anchor.styleId,
        editable: anchor.kind === 'paragraph' ? anchor.canInsertAfter : anchor.fillable,
        blank: !normalized,
        placeholder: Boolean(normalized) && isFillableText(anchor.text),
        location: anchor.location,
        ...(tableMatch ? {
          tableId: `tbl:${tableMatch[1]}`,
          rowIndex: Number(tableMatch[2]),
          cellIndex: Number(tableMatch[3]),
        } : {}),
      };
    }),
  };
}

export function patchCompiledDocx(source: Buffer, fills: DocxTemplateFill[]): Buffer {
  return compileAnchoredDocx(source, fills, undefined, { allowReplaceNonBlank: true, allowEmptyValue: true });
}

export interface SectionMarkdownCompileOptions {
  title?: string;
  typography?: OfficialTypographyPalette;
}

type GeneratedContentBlock =
  | { kind: 'prose'; text: string }
  | { kind: 'table'; source: FixedTableSource };

function defaultOfficialTypographyPalette(): OfficialTypographyPalette {
  const body: OfficialRunTypography & { layout: OfficialParagraphLayout } = {
    ascii: '宋体',
    eastAsia: '宋体',
    hAnsi: '宋体',
    size: 24,
    layout: {},
  };
  return {
    body,
    headings: [{
      ascii: '黑体',
      eastAsia: '黑体',
      hAnsi: '黑体',
      size: 32,
      level: 1,
      layout: {},
    }],
    tableHeader: { ascii: '黑体', eastAsia: '黑体', hAnsi: '黑体', size: 24 },
    tableData: { ascii: '宋体', eastAsia: '宋体', hAnsi: '宋体', size: 24 },
  };
}

function typographyParagraphXml(text: string, typo: OfficialRunTypography, layout: OfficialParagraphLayout = {}): string {
  return `<w:p>${officialParagraphPropertiesXml(layout)}<w:r>${officialRunPropertiesXml(typo)}<w:t xml:space="preserve">${encodeXml(text)}</w:t></w:r></w:p>`;
}

function splitGeneratedContentBlocks(text: string, title = ''): GeneratedContentBlock[] {
  const raw = String(text || '').replace(/\r\n?/g, '\n');
  const htmlRanges = collectHtmlTables(raw).map((table) => {
    const parsed = parseHtmlTableMarkup(table.html);
    const source = parsed && parsed.headers.length && parsed.rows.length
      ? {
        title: inferGeneratedTableTitle(raw, table.start, title),
        headers: parsed.headers,
        rows: parsed.rows,
      } satisfies FixedTableSource
      : undefined;
    return { start: table.start, end: table.end, source };
  });
  const occupied = htmlRanges.map((range) => ({ start: range.start, end: range.end }));
  const isInsideHtml = (start: number, end: number) => occupied.some((range) => start >= range.start && end <= range.end);

  const lines = raw.split('\n');
  const lineStarts: number[] = [];
  let cursor = 0;
  for (let index = 0; index < lines.length; index += 1) {
    lineStarts.push(cursor);
    cursor += lines[index].length + (index === lines.length - 1 ? 0 : 1);
  }
  const lineEnd = (index: number) => lineStarts[index] + lines[index].length;

  const pipeRanges: Array<{ start: number; end: number; source: FixedTableSource }> = [];
  let index = 0;
  while (index < lines.length) {
    const pipe = readPipeTable(lines, index);
    if (!pipe) {
      index += 1;
      continue;
    }
    const start = lineStarts[pipe.start];
    const end = lineEnd(pipe.end - 1);
    if (!isInsideHtml(start, end)) {
      const already = htmlRanges.some((range) => range.source
        && range.source.headers.map(normalizeTableLabel).join('|') === pipe.source.headers.map(normalizeTableLabel).join('|')
        && range.source.rows.length === pipe.source.rows.length);
      if (!already) {
        pipeRanges.push({
          start,
          end,
          source: { ...pipe.source, title: nearbyGeneratedTitle(lines, pipe.start, title) || title },
        });
      }
    }
    index = pipe.end;
  }

  const ranges = [
    ...htmlRanges,
    ...pipeRanges,
  ].sort((left, right) => left.start - right.start);

  const blocks: GeneratedContentBlock[] = [];
  let offset = 0;
  for (const range of ranges) {
    if (range.start < offset) continue;
    const prose = raw.slice(offset, range.start);
    if (prose.trim()) blocks.push({ kind: 'prose', text: prose });
    if (range.source) blocks.push({ kind: 'table', source: range.source });
    offset = range.end;
  }
  const tail = raw.slice(offset);
  if (tail.trim()) blocks.push({ kind: 'prose', text: tail });
  return blocks;
}

function renderSectionBodyXml(markdown: string, options: SectionMarkdownCompileOptions, palette: OfficialTypographyPalette): string {
  const title = String(options.title || '').trim();
  const heading = palette.headings[0] || {
    ascii: palette.body.ascii,
    eastAsia: palette.body.eastAsia,
    hAnsi: palette.body.hAnsi,
    size: Math.max(palette.body.size, 32),
    level: 1,
    layout: {},
  };
  const parts: string[] = [];
  if (title) {
    parts.push(typographyParagraphXml(title, heading, heading.layout || {}));
  }
  const blocks = splitGeneratedContentBlocks(markdown, title);
  for (const block of blocks) {
    if (block.kind === 'table') {
      parts.push(buildGeneratedTableXml(block.source, palette));
      continue;
    }
    const prose = normalizeGeneratedText(block.text);
    if (!prose) continue;
    for (const line of prose.split('\n')) {
      parts.push(typographyParagraphXml(line, palette.body, palette.body.layout || {}));
    }
  }
  if (!parts.length) {
    parts.push(typographyParagraphXml('', palette.body, palette.body.layout || {}));
  }
  return parts.join('');
}

function writeDocumentBodyXml(shell: Buffer, innerXml: string, palette: OfficialTypographyPalette): Buffer {
  const zip = new AdmZip(shell);
  const xml = documentXml(zip);
  const { body } = bodyBlocks(xml);
  const section = body.children.find((child) => child.name === 'w:sectPr');
  const sectionXml = section
    ? xml.slice(section.start, section.end)
    : '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
  let next = `${xml.slice(0, body.openEnd)}${innerXml}${sectionXml}${xml.slice(body.closeStart)}`;
  const painted = bodyBlocks(next);
  const stylesXml = zip.getEntry('word/styles.xml')?.getData().toString('utf8');
  next = applyOfficialTypographyToXml(next, painted.blocks, 0, painted.blocks.length - 1, palette, parseDocumentStyles(stylesXml));
  next = lockOfficialTableWidthsInXml(next);
  zip.updateFile('word/document.xml', Buffer.from(next, 'utf8'));
  return zip.toBuffer();
}

/**
 * Compile one section's Markdown into a standalone diagnostic Word document.
 * Uses the official typography palette (when provided) and the same HTML/pipe
 * table conversion as the official compiler. This does not fill the tender's
 * 「投标文件格式」 template.
 */
export async function compileSectionMarkdownToDocx(
  markdown: string,
  options: SectionMarkdownCompileOptions = {},
): Promise<Buffer> {
  const palette = options.typography || defaultOfficialTypographyPalette();
  const innerXml = renderSectionBodyXml(String(markdown || ''), options, palette);
  const shell = await Packer.toBuffer(new Document({
    sections: [{
      children: [new Paragraph('')],
    }],
  }));
  return writeDocumentBodyXml(shell, innerXml, palette);
}
