// Shared knowledge-base original-image helpers.
// Images are stored in a document's images/ directory and referenced as
// `kb-image:<file>` in knowledge markdown, or the qualified
// `kb-image:<documentId>/<file>` form written into generated section content.
import fs from 'node:fs';
import path from 'node:path';
import { imageSize } from 'image-size';
import { getSharedKnowledgeBaseDir } from '../document/paths';

export const KB_IMAGE_SCHEME = 'kb-image:';
export const MAX_KNOWLEDGE_IMAGES_PER_SECTION = 4;
/** 14 cm. 1 cm = 360000 EMUs. */
export const MAX_KNOWLEDGE_IMAGE_WIDTH_EMU = 14 * 360000;
/** 10 cm, so a figure cannot consume a whole official page. */
export const MAX_KNOWLEDGE_IMAGE_HEIGHT_EMU = 10 * 360000;

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|bmp|webp)$/i;
const SAFE_FILE_RE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|gif|bmp|webp)$/i;
const SAFE_ID_RE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/;

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*(kb-image:[^)\s]+)\s*\)/gi;
const HTML_IMAGE_RE = /<img\b[^>]*\b(?:src)=["'](kb-image:[^"']+)["'][^>]*>/gi;

const QUALIFICATION_CHAPTER_RE = /附件(?:材料|资料)?|资质(?:文件|材料|证明)?|资格证明|证明材料|证照(?:资料|材料|复印件)?|资格文件|商务证明/u;

const COVER_OR_FRONT_MATTER_RE = /封面|投标文件封面|响应文件封面|扉页|^(?:投标|响应)?文件?目录$|编目册/u;

export interface KnowledgeImageRef {
  documentId: string;
  fileName: string;
  alt: string;
  raw: string;
}

export interface ResolvedKnowledgeImage {
  documentId: string;
  fileName: string;
  alt: string;
  uri: string;
  filePath: string;
  buffer: Buffer;
  extension: 'png' | 'jpg' | 'gif' | 'bmp' | 'webp';
  widthPx: number;
  heightPx: number;
  widthEmu: number;
  heightEmu: number;
  sourceItemTitle?: string;
  nearbyText?: string;
}

export interface KnowledgeImageResolveContext {
  knowledgeBaseRoot?: string;
  /** Optional documentId -> absolute images directory. */
  documentImageDirs?: Map<string, string> | Record<string, string>;
}

export function qualifyKnowledgeImageUri(documentId: string, fileName: string): string {
  return `${KB_IMAGE_SCHEME}${documentId}/${fileName}`;
}

export function parseKnowledgeImageUri(raw: string, fallbackDocumentId = ''): KnowledgeImageRef | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  const stripped = value.replace(/^kb-image:\/\//i, 'kb-image:').trim();
  if (!stripped.toLowerCase().startsWith(KB_IMAGE_SCHEME)) return null;
  const rest = stripped.slice(KB_IMAGE_SCHEME.length).replace(/^\/+/, '').replace(/\\/g, '/');
  const parts = rest.split('/').filter(Boolean);
  if (!parts.length || parts.length > 2) return null;
  if (parts.some((part) => part === '.' || part === '..' || part.includes('..'))) return null;
  let documentId = fallbackDocumentId;
  let fileName = '';
  if (parts.length === 2) {
    documentId = parts[0];
    fileName = parts[1];
  } else {
    fileName = parts[0];
  }
  fileName = path.posix.basename(fileName);
  if (!SAFE_ID_RE.test(documentId) || !SAFE_FILE_RE.test(fileName)) return null;
  if (fileName !== path.posix.basename(fileName)) return null;
  return { documentId, fileName, alt: '', raw: stripped };
}

export function extractKnowledgeImageRefs(text: string, fallbackDocumentId = ''): KnowledgeImageRef[] {
  const source = String(text || '');
  const found: KnowledgeImageRef[] = [];
  const seen = new Set<string>();
  const push = (raw: string, alt: string) => {
    const parsed = parseKnowledgeImageUri(raw, fallbackDocumentId);
    if (!parsed) return;
    const key = `${parsed.documentId}/${parsed.fileName}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ ...parsed, alt: String(alt || '').trim() });
  };
  source.replace(MARKDOWN_IMAGE_RE, (_match, alt: string, raw: string) => {
    push(raw, alt);
    return _match;
  });
  source.replace(HTML_IMAGE_RE, (_match, raw: string) => {
    const alt = /\balt=["']([^"']*)["']/i.exec(_match)?.[1] || '';
    push(raw, alt);
    return _match;
  });
  return found;
}

export function stripKnowledgeImageMarkdown(text: string): string {
  return String(text || '')
    .replace(MARKDOWN_IMAGE_RE, '')
    .replace(HTML_IMAGE_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isCoverOrFrontMatterTitle(title: string, parentTitles: string[] = []): boolean {
  const hay = [title, ...parentTitles].map((value) => String(value || '').trim()).filter(Boolean).join(' ');
  return COVER_OR_FRONT_MATTER_RE.test(hay.replace(/\s+/g, ''));
}

export function isQualificationOrAttachmentChapter(title: string, parentTitles: string[] = []): boolean {
  const hay = [title, ...parentTitles].map((value) => String(value || '').trim()).filter(Boolean).join(' ');
  return QUALIFICATION_CHAPTER_RE.test(hay);
}

export function documentIdFromKnowledgeItemId(itemId: string): string {
  const value = String(itemId || '').trim();
  const index = value.indexOf('::');
  if (index <= 0) return '';
  const documentId = value.slice(0, index).trim();
  return SAFE_ID_RE.test(documentId) ? documentId : '';
}

function imageDirMap(context: KnowledgeImageResolveContext = {}): Map<string, string> {
  const map = new Map<string, string>();
  const raw = context.documentImageDirs;
  if (!raw) return map;
  if (raw instanceof Map) {
    for (const [key, value] of raw.entries()) map.set(String(key), String(value));
  } else {
    for (const [key, value] of Object.entries(raw)) map.set(key, String(value));
  }
  return map;
}

export function resolveKnowledgeImageFile(
  ref: KnowledgeImageRef,
  context: KnowledgeImageResolveContext = {},
): string | null {
  if (!ref?.documentId || !ref?.fileName || !SAFE_FILE_RE.test(ref.fileName) || !SAFE_ID_RE.test(ref.documentId)) {
    return null;
  }
  const mapped = imageDirMap(context).get(ref.documentId);
  if (mapped) {
    const candidate = path.resolve(path.join(mapped, ref.fileName));
    const root = path.resolve(mapped);
    if (candidate.startsWith(root + path.sep) || candidate === path.join(root, ref.fileName)) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    return null;
  }
  const kbRoot = path.resolve(context.knowledgeBaseRoot || getSharedKnowledgeBaseDir());
  const foldersDir = path.join(kbRoot, 'folders');
  if (!fs.existsSync(foldersDir)) return null;
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(foldersDir);
  } catch {
    return null;
  }
  for (const folder of entries) {
    if (folder === '.' || folder === '..' || !SAFE_ID_RE.test(folder)) continue;
    const candidate = path.resolve(path.join(foldersDir, folder, 'documents', ref.documentId, 'images', ref.fileName));
    const allowedRoot = path.resolve(path.join(foldersDir, folder, 'documents', ref.documentId, 'images'));
    if (!candidate.startsWith(allowedRoot + path.sep) && candidate !== path.join(allowedRoot, ref.fileName)) continue;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function extensionFromFileName(fileName: string): ResolvedKnowledgeImage['extension'] {
  const ext = path.extname(fileName).toLowerCase().replace('.', '');
  if (ext === 'jpeg' || ext === 'jpg') return 'jpg';
  if (ext === 'gif') return 'gif';
  if (ext === 'bmp') return 'bmp';
  if (ext === 'webp') return 'webp';
  return 'png';
}

function pxToEmu(px: number): number {
  return Math.max(1, Math.round((px / 96) * 914400));
}

export function fitKnowledgeImageEmu(widthPx: number, heightPx: number): { widthEmu: number; heightEmu: number } {
  const width = Math.max(1, widthPx || 1);
  const height = Math.max(1, heightPx || 1);
  const rawWidth = pxToEmu(width);
  const rawHeight = pxToEmu(height);
  const ratio = Math.min(1, MAX_KNOWLEDGE_IMAGE_WIDTH_EMU / rawWidth, MAX_KNOWLEDGE_IMAGE_HEIGHT_EMU / rawHeight);
  return {
    widthEmu: Math.max(1, Math.round(rawWidth * ratio)),
    heightEmu: Math.max(1, Math.round(rawHeight * ratio)),
  };
}

export function measureImageBuffer(buffer: Buffer): { width: number; height: number } {
  try {
    const result = imageSize(buffer as Parameters<typeof imageSize>[0]) as { width?: number; height?: number };
    return { width: result.width || 0, height: result.height || 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

export function resolveKnowledgeImage(
  ref: KnowledgeImageRef,
  context: KnowledgeImageResolveContext = {},
): ResolvedKnowledgeImage | null {
  const filePath = resolveKnowledgeImageFile(ref, context);
  if (!filePath) return null;
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch {
    return null;
  }
  if (!buffer?.length) return null;
  const measured = measureImageBuffer(buffer);
  const fitted = fitKnowledgeImageEmu(measured.width || 96, measured.height || 96);
  return {
    documentId: ref.documentId,
    fileName: ref.fileName,
    alt: String(ref.alt || '').trim(),
    uri: qualifyKnowledgeImageUri(ref.documentId, ref.fileName),
    filePath,
    buffer,
    extension: extensionFromFileName(ref.fileName),
    widthPx: measured.width || 96,
    heightPx: measured.height || 96,
    widthEmu: fitted.widthEmu,
    heightEmu: fitted.heightEmu,
  };
}

export function knowledgeImageKey(documentId: string, fileName: string): string {
  return `${documentId}/${fileName}`;
}

function nearbyTextForRef(content: string, ref: KnowledgeImageRef, title?: string, resume?: string): string {
  const source = String(content || '');
  const needles = [
    ref.raw,
    qualifyKnowledgeImageUri(ref.documentId, ref.fileName),
    `${KB_IMAGE_SCHEME}${ref.fileName}`,
  ].filter(Boolean);
  let index = -1;
  for (const needle of needles) {
    index = source.indexOf(needle);
    if (index >= 0) break;
  }
  const start = Math.max(0, index >= 0 ? index - 240 : 0);
  const end = index >= 0 ? Math.min(source.length, index + needleLength(index, source, needles) + 240) : Math.min(source.length, 400);
  const window = index >= 0 ? source.slice(start, end) : source.slice(0, end);
  return [title, resume, ref.alt, window].filter(Boolean).join(' ');
}

function needleLength(index: number, source: string, needles: string[]): number {
  for (const needle of needles) {
    if (source.startsWith(needle, index)) return needle.length;
  }
  return 0;
}

export function collectKnowledgeImagesFromEvidence(options: {
  items: Array<{ id?: string; title?: string; content?: string; resume?: string }>;
  chapterTitle?: string;
  parentTitles?: string[];
  context?: KnowledgeImageResolveContext;
  limit?: number;
}): ResolvedKnowledgeImage[] {
  const limit = Math.max(0, options.limit ?? MAX_KNOWLEDGE_IMAGES_PER_SECTION);
  const collected: ResolvedKnowledgeImage[] = [];
  const seen = new Set<string>();
  for (const item of options.items || []) {
    const fallbackDocumentId = documentIdFromKnowledgeItemId(String(item.id || ''));
    const refs = extractKnowledgeImageRefs(String(item.content || ''), fallbackDocumentId);
    for (const ref of refs) {
      const resolved = resolveKnowledgeImage(ref, options.context);
      if (!resolved) continue;
      const key = knowledgeImageKey(resolved.documentId, resolved.fileName);
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push({
        ...resolved,
        sourceItemTitle: String(item.title || '').trim() || undefined,
        nearbyText: nearbyTextForRef(String(item.content || ''), resolved, item.title, item.resume),
      });
      if (collected.length >= limit) return collected;
    }
  }
  return collected;
}

export function knowledgeImageMarkdown(image: Pick<ResolvedKnowledgeImage, 'alt' | 'uri'>): string {
  const alt = String(image.alt || '').replace(/[\[\]]/g, '').trim();
  return `![${alt}](${image.uri})`;
}

const GENERIC_MATCH_TERMS = new Set([
  '本节', '本章', '本段', '如图', '所示', '见图', '如下', '以上', '上述', '以下', '以及', '或者', '可以', '进行', '采用',
  '包括', '相关', '内容', '说明', '要求', '提供', '根据', '招标', '投标', '文件', '项目', '系统', '技术', '方案', '图片',
  '公司', '我方', '详见', '同时', '因此', '其中', '对于', '如果', '因为', '但是', '而且', '一个', '一种', '通过', '实现',
  '支持', '功能', '设计', '结构', '架构', '部分', '工作', '建设', '实施', '服务', '产品', '设备', '单位', '材料', '证明',
  '附件', '资质', '使用', '需要', '进行', '完成', '相应', '主要', '其他', 'the', 'and', 'for', 'with', 'from', 'this',
  'that', 'image', 'figure', 'system', 'design', 'section',
]);

const PLACEMENT_SCORE_THRESHOLD = 20;

export interface KnowledgeImageContentBlock {
  kind: 'prose' | 'heading' | 'image' | 'table' | 'other';
  text: string;
  documentId?: string;
  fileName?: string;
}

export type GeneratedKnowledgeSegment =
  | { kind: 'text'; text: string }
  | { kind: 'image'; documentId: string; fileName: string; alt: string };

function parseStandaloneKnowledgeImageLine(line: string): { alt: string; raw: string } | null {
  const trimmed = String(line || '').trim();
  if (!trimmed) return null;
  const markdown = /^!\[([^\]]*)\]\(\s*(kb-image:[^)\s]+)\s*\)$/i.exec(trimmed);
  if (markdown) return { alt: markdown[1] || '', raw: markdown[2] };
  const html = /^<img\b[^>]*\b(?:src)=["'](kb-image:[^"']+)["'][^>]*>$/i.exec(trimmed);
  if (!html) return null;
  const alt = /\balt=["']([^"']*)["']/i.exec(html[0])?.[1] || '';
  return { alt, raw: html[1] };
}

export function isStandaloneKnowledgeImageLine(line: string): boolean {
  return Boolean(parseStandaloneKnowledgeImageLine(line));
}

export function splitMarkdownContentBlocks(content: string): KnowledgeImageContentBlock[] {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: KnowledgeImageContentBlock[] = [];
  let buffer: string[] = [];
  let kind: 'prose' | 'table' | null = null;
  const flush = () => {
    if (!buffer.length) return;
    const text = buffer.join('\n');
    if (text.trim() || kind === 'table') blocks.push({ kind: kind || 'prose', text });
    buffer = [];
    kind = null;
  };
  for (const line of lines) {
    const standalone = parseStandaloneKnowledgeImageLine(line);
    if (standalone) {
      flush();
      const parsed = parseKnowledgeImageUri(standalone.raw);
      blocks.push({
        kind: 'image',
        text: line.trim(),
        documentId: parsed?.documentId,
        fileName: parsed?.fileName,
      });
      continue;
    }
    if (/^\s{0,3}#{1,6}\s+\S/.test(line)) {
      flush();
      blocks.push({ kind: 'heading', text: line });
      continue;
    }
    if (/^\s*\|/.test(line) && line.includes('|')) {
      if (kind && kind !== 'table') flush();
      kind = 'table';
      buffer.push(line);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (kind === 'table') flush();
    kind = 'prose';
    buffer.push(line);
  }
  flush();
  return blocks;
}

function joinMarkdownContentBlocks(blocks: KnowledgeImageContentBlock[]): string {
  return blocks
    .map((block) => block.text)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function existingKnowledgeImageKeys(content: string, fallbackDocumentIds: string[] = []): Set<string> {
  const keys = new Set<string>();
  const refs = extractKnowledgeImageRefs(content);
  for (const ref of refs) {
    if (ref.documentId) keys.add(knowledgeImageKey(ref.documentId, ref.fileName));
  }
  for (const documentId of fallbackDocumentIds) {
    for (const ref of extractKnowledgeImageRefs(content, documentId)) {
      if (ref.documentId) keys.add(knowledgeImageKey(ref.documentId, ref.fileName));
    }
  }
  return keys;
}

function significantMatchTerms(text: string): string[] {
  const value = String(text || '');
  const terms = new Set<string>();
  for (const word of value.toLowerCase().match(/[a-z0-9]{3,}/g) || []) {
    if (!GENERIC_MATCH_TERMS.has(word)) terms.add(word);
  }
  const chunks = value.replace(/[^\u4e00-\u9fff]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  for (const chunk of chunks) {
    if (chunk.length < 2 || GENERIC_MATCH_TERMS.has(chunk)) continue;
    terms.add(chunk);
    const max = Math.min(6, chunk.length);
    for (let size = max; size >= 3; size -= 1) {
      for (let index = 0; index + size <= chunk.length; index += 1) {
        const gram = chunk.slice(index, index + size);
        if (!GENERIC_MATCH_TERMS.has(gram)) terms.add(gram);
      }
    }
  }
  return [...terms];
}

function compactText(value: string): string {
  return String(value || '').replace(/\s+/g, '');
}

export function scoreKnowledgeImagePlacement(blockText: string, image: ResolvedKnowledgeImage): number {
  const hay = String(blockText || '');
  if (!hay.trim()) return 0;
  const compact = compactText(hay);
  let score = 0;
  const alt = compactText(image.alt || '');
  const title = compactText(image.sourceItemTitle || '');
  if (alt.length >= 2 && compact.includes(alt)) score += 100;
  if (title.length >= 2 && compact.includes(title)) score += 80;
  const hints = significantMatchTerms([image.alt, image.sourceItemTitle, image.nearbyText].filter(Boolean).join(' '));
  for (const term of hints) {
    if (term.length < 2 || GENERIC_MATCH_TERMS.has(term)) continue;
    if (compact.includes(term)) score += Math.min(40, 8 + term.length * 2);
  }
  return score;
}

function isSubstantiveProseBlock(block: KnowledgeImageContentBlock): boolean {
  return block.kind === 'prose' && compactText(block.text).length >= 2;
}

function fallbackInsertionIndex(blocks: KnowledgeImageContentBlock[]): number {
  const firstProse = blocks.findIndex((block) => isSubstantiveProseBlock(block));
  if (firstProse >= 0) return firstProse;
  const firstHeading = blocks.findIndex((block) => block.kind === 'heading');
  if (firstHeading >= 0) return firstHeading;
  return blocks.length ? 0 : -1;
}

function insertBlockAfter(blocks: KnowledgeImageContentBlock[], index: number, next: KnowledgeImageContentBlock): void {
  let at = Math.max(0, index + 1);
  while (at < blocks.length && blocks[at].kind === 'image') at += 1;
  blocks.splice(at, 0, next);
}

export function placeKnowledgeImagesInMarkdown(content: string, images: ResolvedKnowledgeImage[]): { content: string; addedCount: number } {
  const current = String(content || '');
  const fallbackIds = images.map((image) => image.documentId).filter(Boolean);
  const existing = existingKnowledgeImageKeys(current, fallbackIds);
  const toAdd = images.filter((image) => !existing.has(knowledgeImageKey(image.documentId, image.fileName)));
  if (!toAdd.length) return { content: current, addedCount: 0 };

  const blocks = splitMarkdownContentBlocks(current);
  for (const image of toAdd) {
    const imageBlock: KnowledgeImageContentBlock = {
      kind: 'image',
      text: knowledgeImageMarkdown(image),
      documentId: image.documentId,
      fileName: image.fileName,
    };
    const candidates = blocks
      .map((block, index) => ({ block, index, score: (block.kind === 'prose' || block.kind === 'heading') ? scoreKnowledgeImagePlacement(block.text, image) : 0 }))
      .filter((entry) => entry.score >= PLACEMENT_SCORE_THRESHOLD);
    const best = candidates.sort((left, right) => right.score - left.score || left.index - right.index)[0];
    if (best) {
      insertBlockAfter(blocks, best.index, imageBlock);
      continue;
    }
    const fallback = fallbackInsertionIndex(blocks);
    if (fallback < 0) {
      blocks.push(imageBlock);
    } else {
      insertBlockAfter(blocks, fallback, imageBlock);
    }
  }
  const next = joinMarkdownContentBlocks(blocks);
  return { content: next ? `${next}\n` : current, addedCount: toAdd.length };
}

export function resolveKnowledgeImagesFromContent(
  content: string,
  context: KnowledgeImageResolveContext = {},
  limit = MAX_KNOWLEDGE_IMAGES_PER_SECTION,
): ResolvedKnowledgeImage[] {
  const collected: ResolvedKnowledgeImage[] = [];
  const seen = new Set<string>();
  for (const ref of extractKnowledgeImageRefs(content)) {
    const resolved = resolveKnowledgeImage(ref, context);
    if (!resolved) continue;
    const key = knowledgeImageKey(resolved.documentId, resolved.fileName);
    if (seen.has(key)) continue;
    seen.add(key);
    collected.push(resolved);
    if (collected.length >= limit) break;
  }
  return collected;
}

export function attachKnowledgeImagesToMarkdown(content: string, images: ResolvedKnowledgeImage[]): { content: string; addedCount: number } {
  return placeKnowledgeImagesInMarkdown(content, images);
}

export function splitGeneratedTextAndKnowledgeImages(text: string): GeneratedKnowledgeSegment[] {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const segments: GeneratedKnowledgeSegment[] = [];
  let textLines: string[] = [];
  const flushText = () => {
    while (textLines.length && !textLines[textLines.length - 1].trim()) textLines.pop();
    while (textLines.length && !textLines[0].trim()) textLines.shift();
    if (textLines.length) segments.push({ kind: 'text', text: textLines.join('\n') });
    textLines = [];
  };
  const pushImage = (raw: string, alt: string) => {
    const parsed = parseKnowledgeImageUri(raw);
    if (!parsed) return;
    segments.push({ kind: 'image', documentId: parsed.documentId, fileName: parsed.fileName, alt: String(alt || '').trim() });
  };
  for (const line of lines) {
    const standalone = parseStandaloneKnowledgeImageLine(line);
    if (standalone) {
      flushText();
      pushImage(standalone.raw, standalone.alt);
      continue;
    }
    const matches = [...String(line || '').matchAll(new RegExp(MARKDOWN_IMAGE_RE.source, 'gi'))];
    if (!matches.length) {
      textLines.push(line);
      continue;
    }
    let cursor = 0;
    for (const match of matches) {
      const start = match.index ?? 0;
      const before = line.slice(cursor, start);
      if (before.trim()) {
        flushText();
        textLines.push(before);
        flushText();
      } else if (before) {
        // whitespace only: ignore
      }
      flushText();
      pushImage(match[2], match[1] || '');
      cursor = start + match[0].length;
    }
    const after = line.slice(cursor);
    if (after.trim()) textLines.push(after);
  }
  flushText();
  return segments;
}

export function describeKnowledgeImagesForPrompt(text: string): string {
  return String(text || '')
    .replace(MARKDOWN_IMAGE_RE, (_match, alt: string) => {
      const label = String(alt || '').trim();
      return label ? `【图片：${label}】` : '【图片】';
    })
    .replace(HTML_IMAGE_RE, (match: string) => {
      const label = /\balt=["']([^"']*)["']/i.exec(match)?.[1]?.trim() || '';
      return label ? `【图片：${label}】` : '【图片】';
    });
}


export function isKnowledgeImageSrc(source: string): boolean {
  return /^kb-image:/i.test(String(source || '').trim());
}

/** True when a leftover kb-image reference cannot be resolved to a real file. */
export function isUnresolvedKnowledgeImageSrc(source: string, context: KnowledgeImageResolveContext = {}, fallbackDocumentId = ''): boolean {
  const parsed = parseKnowledgeImageUri(source, fallbackDocumentId);
  if (!parsed) return isKnowledgeImageSrc(source);
  return !resolveKnowledgeImageFile(parsed, context);
}

export { IMAGE_EXT_RE };
