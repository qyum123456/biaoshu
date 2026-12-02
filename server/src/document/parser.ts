// 文档解析：本地转换，或在设置选择 MinerU 时走 mineru.net 精准解析 API。
// 默认剥离图片。知识库传入 keepImages 时，把图片存成独立文件，Markdown 里改写为 kb-image:文件名。
// Excel 与纯文本始终本地解析。
import path from 'node:path';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mineruSupportsExtension, parseFileWithMineru } from './mineru';

const requireCjs = createRequire(import.meta.url);
const {
  normalizeDocumentParseError,
  isLibreOfficeMissingError,
  isLegacyOfficeFile,
} = requireCjs('./documentParseErrors.cjs') as {
  normalizeDocumentParseError: (error: unknown, filePath: string) => Error;
  isLibreOfficeMissingError: (error: unknown) => boolean;
  isLegacyOfficeFile: (filePath: string) => boolean;
};

const markdownImagePattern = /!\[(?<alt>[^\]]*)\]\((?<target><[^>]+>|[^)\s]+)(?<title>\s+"[^"]*")?\)/gi;

export function stripMarkdownImages(text: string): string {
  return String(text || '')
    .replace(markdownImagePattern, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n');
}

function stripLooseImages(text: string): string {
  return String(text || '')
    .replace(markdownImagePattern, (match) => (match.includes('(kb-image:') ? match : ''))
    .replace(/<img\b(?![^>]*kb-image:)[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n');
}

export const LOCAL_SUPPORTED_EXTENSIONS = [
  '.txt', '.md', '.markdown', '.docx', '.pdf', '.doc', '.wps', '.xls', '.xlsx',
] as const;
const LOCAL_SUPPORTED_SET = new Set<string>(LOCAL_SUPPORTED_EXTENSIONS);

export function isLocallySupported(filePath: string): boolean {
  return LOCAL_SUPPORTED_SET.has(path.extname(filePath).toLowerCase());
}

export interface MineruArtifactSet {
  zipBuffer?: Buffer;
  layoutFiles: Array<{ name: string; entryName: string; json: unknown }>;
  contentListFiles: Array<{ name: string; entryName: string; json: unknown }>;
}

export interface ParseDocumentResult {
  markdown: string;
  parserLabel: string;
  chars: number;
  hash: string;
  fallbackToLocal: boolean;
  images?: Array<{ name: string; data: Buffer }>;
  mineruArtifacts?: MineruArtifactSet;
}

// 多文件导入场景下带原始文件名的解析结果（multipart 收集层产出，各域 import 方法消费）。
export interface ParsedImport extends ParseDocumentResult {
  fileName: string;
  /** Original DOCX bytes retained for bid-format-preserving compilation. */
  sourceFileBuffer?: Buffer;
}

async function computeHashAndChars(markdown: string): Promise<{ hash: string; chars: number }> {
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(markdown, 'utf-8').digest('hex');
  const chars = markdown.replace(/\s+/g, '').length;
  return { hash, chars };
}

type FileParserSettings = {
  provider: string;
  mineruToken: string;
  model: 'vlm' | 'pipeline';
  ocr: boolean;
  formula: boolean;
  table: boolean;
  language: string;
};
let loadFileParserSettings: (() => Promise<FileParserSettings>) | null = null;

export function setFileParserSettingsLoader(loader: () => Promise<FileParserSettings>): void {
  loadFileParserSettings = loader;
}

async function currentFileParserSettings(): Promise<FileParserSettings> {
  if (!loadFileParserSettings) {
    return { provider: 'local', mineruToken: '', model: 'vlm', ocr: true, formula: true, table: true, language: 'ch' };
  }
  try {
    return await loadFileParserSettings();
  } catch {
    return { provider: 'local', mineruToken: '', model: 'vlm', ocr: true, formula: true, table: true, language: 'ch' };
  }
}

function imageExtension(mime: string): string {
  const normalized = mime.toLowerCase().split(';')[0].trim();
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return '.jpg';
  if (normalized === 'image/gif') return '.gif';
  if (normalized === 'image/webp') return '.webp';
  if (normalized === 'image/bmp') return '.bmp';
  return '.png';
}

async function parseLocally(
  filePath: string,
  ext: string,
  keepImages: boolean,
): Promise<{ markdown: string; images: Array<{ name: string; data: Buffer }> }> {
  if (!keepImages || ext === '.txt') {
    const raw = ext === '.txt'
      ? await fs.readFile(filePath, 'utf-8')
      : await (await import('./doc2markdown/convert.mjs')).convertPathToMarkdown(filePath, { includeImages: false, imageResolver: null });
    return { markdown: stripMarkdownImages(raw), images: [] };
  }

  const images: Array<{ name: string; data: Buffer }> = [];
  const { convertPathToMarkdown } = await import('./doc2markdown/convert.mjs');
  const raw = await convertPathToMarkdown(filePath, {
    includeImages: true,
    imageResolver: async (image: { buffer: Buffer; mime?: string }) => {
      const name = `img-${String(images.length + 1).padStart(4, '0')}${imageExtension(image.mime || '')}`;
      const data = Buffer.isBuffer(image.buffer) ? image.buffer : Buffer.from(image.buffer);
      images.push({ name, data });
      return `kb-image:${name}`;
    },
  });
  return { markdown: stripLooseImages(raw), images };
}

export async function parseDocument(filePath: string, options: { keepImages?: boolean; preferMineru?: boolean; retainMineruArtifacts?: boolean } = {}): Promise<ParseDocumentResult> {
  const retainMineruArtifacts = options.retainMineruArtifacts === true;
  const keepImages = options.keepImages === true || retainMineruArtifacts;
  const ext = path.extname(filePath).toLowerCase();
  const settings = await currentFileParserSettings();
  const token = settings.mineruToken.trim();
  if (settings.provider === 'mineru' && mineruSupportsExtension(ext) && !token) {
    throw new Error('已选择 MinerU，但未配置 Token');
  }
  const useMineru = Boolean(token) && mineruSupportsExtension(ext) && (settings.provider === 'mineru' || options.preferMineru === true);

  if (useMineru) {
    try {
      const parsed = await parseFileWithMineru(filePath, path.basename(filePath), settings.mineruToken, {
        model: settings.model,
        ocr: settings.ocr,
        formula: settings.formula,
        table: settings.table,
        language: settings.language,
        retainZip: retainMineruArtifacts,
      });
      const markdown = keepImages ? stripLooseImages(parsed.markdown) : stripMarkdownImages(parsed.markdown);
      const { hash, chars } = await computeHashAndChars(markdown);
      return {
        markdown,
        parserLabel: 'MinerU',
        chars,
        hash,
        fallbackToLocal: false,
        images: keepImages ? parsed.images : undefined,
        mineruArtifacts: retainMineruArtifacts
          ? { zipBuffer: parsed.zipBuffer, layoutFiles: parsed.layoutFiles || [], contentListFiles: parsed.contentListFiles || [] }
          : undefined,
      };
    } catch (error) {
      if (!LOCAL_SUPPORTED_SET.has(ext)) throw error;
      try {
        const local = await parseLocally(filePath, ext, keepImages);
        const { hash, chars } = await computeHashAndChars(local.markdown);
        const reason = error instanceof Error ? error.message : String(error);
        return {
          markdown: local.markdown,
          parserLabel: `MinerU 失败后本地解析（${reason}）`,
          chars,
          hash,
          fallbackToLocal: true,
          images: keepImages ? local.images : undefined,
        };
      } catch {
        throw error;
      }
    }
  }

  if (!LOCAL_SUPPORTED_SET.has(ext)) {
    const err = new Error(`本地解析不支持该文件格式（${ext || '无扩展名'}），支持：${LOCAL_SUPPORTED_EXTENSIONS.join(' ')}`);
    err.name = 'DocumentParseError';
    (err as Error & { code?: string }).code = 'unsupported_format';
    throw err;
  }

  try {
    const local = await parseLocally(filePath, ext, keepImages);
    const { hash, chars } = await computeHashAndChars(local.markdown);
    return {
      markdown: local.markdown,
      parserLabel: '本地解析',
      chars,
      hash,
      fallbackToLocal: true,
      images: keepImages ? local.images : undefined,
    };
  } catch (error) {
    throw normalizeDocumentParseError(error, filePath);
  }
}

export { isLibreOfficeMissingError, isLegacyOfficeFile };
