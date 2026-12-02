// MinerU 精准解析（https://mineru.net/apiManage/docs）。
// 本地文件不能直接 POST，流程是：申请上传地址 → PUT 文件 → 轮询 batch 结果 → 下载 zip 中的 full.md。
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

const MINERU_API = 'https://mineru.net';
const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 8 * 60 * 1000;

const MINERU_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.ppt', '.pptx', '.html',
  '.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp',
]);

export function mineruSupportsExtension(ext: string): boolean {
  return MINERU_EXTENSIONS.has(ext.toLowerCase());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mineruJson(method: 'GET' | 'POST', pathname: string, token: string, body?: unknown): Promise<any> {
  const response = await fetch(`${MINERU_API}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: '*/*',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || payload?.code !== 0) {
    const message = payload?.msg || `MinerU 请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return payload;
}

function safeUploadName(fileName: string): string {
  const base = path.basename(fileName || 'upload');
  const cleaned = base.replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').replace(/^\.+/, '');
  return cleaned || `upload${path.extname(base) || '.pdf'}`;
}

export interface MineruImageAsset {
  name: string;
  data: Buffer;
}

export interface MineruJsonAsset {
  name: string;
  entryName: string;
  json: unknown;
}

export interface MineruPackage {
  markdown: string;
  images: MineruImageAsset[];
  zipBuffer?: Buffer;
  layoutFiles: MineruJsonAsset[];
  contentListFiles: MineruJsonAsset[];
}

function ignoredZipEntry(entryName: string): boolean {
  const normalized = String(entryName || '').replace(/\\/g, '/');
  return !normalized || /(^|\/)__MACOSX\//i.test(normalized) || /(^|\/)\.DS_Store$/i.test(normalized);
}

function parseZipJson(data: Buffer): unknown | undefined {
  try {
    return JSON.parse(data.toString('utf-8'));
  } catch {
    return undefined;
  }
}

function looksLikeContentList(json: unknown): boolean {
  const rows = Array.isArray(json)
    ? json
    : (json && typeof json === 'object' && Array.isArray((json as { content_list?: unknown }).content_list)
      ? (json as { content_list: unknown[] }).content_list
      : null);
  if (!rows?.length || !rows[0] || typeof rows[0] !== 'object') return false;
  const row = rows[0] as Record<string, unknown>;
  return 'type' in row || 'page_idx' in row || 'bbox' in row || 'text' in row || 'table_body' in row;
}

function looksLikeLayout(json: unknown): boolean {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  const row = json as Record<string, unknown>;
  return Array.isArray(row.pdf_info) || Array.isArray(row.layout_dets) || Array.isArray(row.para_blocks);
}

function classifyMineruJson(entryName: string, json: unknown): 'content_list' | 'layout' | 'other' {
  const base = entryName.replace(/\\/g, '/').toLowerCase();
  if (/(^|\/)content[_-]?list\.json$/.test(base) || /_content[_-]?list\.json$/.test(base)) return 'content_list';
  if (/(^|\/)layout\.json$/.test(base) || /_layout\.json$/.test(base) || /(^|\/)middle\.json$/.test(base) || /_middle\.json$/.test(base)) {
    return 'layout';
  }
  if (looksLikeContentList(json)) return 'content_list';
  if (looksLikeLayout(json)) return 'layout';
  return 'other';
}

export function packageFromMineruZip(buffer: Buffer): MineruPackage {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries().filter((item: any) => !item.isDirectory && !ignoredZipEntry(String(item.entryName || '')));
  const markdownEntry = entries.find((item: any) => /(^|\/)full\.md$/i.test(item.entryName))
    || entries.find((item: any) => /(^|\/)[^/]+\.md$/i.test(item.entryName));
  if (!markdownEntry) {
    throw new Error('MinerU 结果中没有 full.md');
  }
  const images: MineruImageAsset[] = [];
  const seen = new Set<string>();
  const layoutFiles: MineruJsonAsset[] = [];
  const contentListFiles: MineruJsonAsset[] = [];
  for (const entry of entries) {
    const entryName = String(entry.entryName || '');
    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(entryName)) {
      const name = path.basename(entryName);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      images.push({ name, data: entry.getData() });
      continue;
    }
    if (!/\.json$/i.test(entryName)) continue;
    const json = parseZipJson(entry.getData());
    if (json === undefined) continue;
    const kind = classifyMineruJson(entryName, json);
    if (kind === 'other') continue;
    const asset = { name: path.basename(entryName), entryName, json };
    if (kind === 'content_list') contentListFiles.push(asset);
    else layoutFiles.push(asset);
  }
  let markdown = markdownEntry.getData().toString('utf-8').trim();
  const toKnowledgeImage = (target: string) => {
    const raw = target.trim().replace(/^<|>$/g, '').split(/\s+"/)[0].trim();
    const base = path.basename(raw.split('?')[0].split('#')[0]);
    return seen.has(base) ? `kb-image:${base}` : '';
  };
  markdown = markdown.replace(/!\[[^\]]*]\(([^)]+)\)/g, (match: string, target: string) => {
    const next = toKnowledgeImage(target);
    return next ? match.replace(target, next) : match;
  });
  markdown = markdown.replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (match: string, prefix: string, src: string, suffix: string) => {
    const next = toKnowledgeImage(src);
    return next ? `${prefix}${next}${suffix}` : match;
  });
  return { markdown, images, layoutFiles, contentListFiles };
}

export interface MineruParseOptions {
  model?: 'vlm' | 'pipeline';
  ocr?: boolean;
  formula?: boolean;
  table?: boolean;
  language?: string;
  retainZip?: boolean;
}

export async function parseFileWithMineru(
  filePath: string,
  fileName: string,
  token: string,
  options: MineruParseOptions = {},
): Promise<MineruPackage> {
  const trimmedToken = token.trim();
  if (!trimmedToken) {
    throw new Error('已选择 MinerU，但未配置 Token');
  }
  const name = safeUploadName(fileName || path.basename(filePath));
  const model = options.model === 'pipeline' ? 'pipeline' : 'vlm';
  const created = await mineruJson('POST', '/api/v4/file-urls/batch', trimmedToken, {
    files: [{ name, is_ocr: options.ocr !== false }],
    model_version: model,
    language: options.language || 'ch',
    enable_formula: options.formula !== false,
    enable_table: options.table !== false,
  });
  const batchId = String(created?.data?.batch_id || '');
  const uploadUrl = Array.isArray(created?.data?.file_urls) ? String(created.data.file_urls[0] || '') : '';
  if (!batchId || !uploadUrl) {
    throw new Error('MinerU 未返回上传地址');
  }

  const bytes = await fs.readFile(filePath);
  const uploaded = await fetch(uploadUrl, { method: 'PUT', body: bytes });
  if (!uploaded.ok) {
    throw new Error(`MinerU 文件上传失败（HTTP ${uploaded.status}）`);
  }

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const result = await mineruJson('GET', `/api/v4/extract-results/batch/${encodeURIComponent(batchId)}`, trimmedToken);
    const items = Array.isArray(result?.data?.extract_result) ? result.data.extract_result : [];
    const item = items[0];
    const state = String(item?.state || '');
    if (state === 'done') {
      const zipUrl = String(item?.full_zip_url || '');
      if (!zipUrl) throw new Error('MinerU 未返回解析结果');
      const zipResponse = await fetch(zipUrl);
      if (!zipResponse.ok) throw new Error(`MinerU 结果下载失败（HTTP ${zipResponse.status}）`);
      const zipBuffer = Buffer.from(await zipResponse.arrayBuffer());
      const packaged = packageFromMineruZip(zipBuffer);
      if (options.retainZip) packaged.zipBuffer = zipBuffer;
      return packaged;
    }
    if (state === 'failed') {
      throw new Error(String(item?.err_msg || 'MinerU 解析失败'));
    }
  }
  throw new Error('MinerU 解析超时，请稍后重试或改用本地解析');
}
