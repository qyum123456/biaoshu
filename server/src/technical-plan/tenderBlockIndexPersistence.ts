import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createWorkspacePaths } from '../document/paths';
import {
  TENDER_BLOCK_INDEX_FILE,
  TENDER_IMPORT_MANIFEST_FILE,
  buildTenderBlockIndex,
  structuredExtractFromBlockIndex,
  type TenderBlockIndex,
  type TenderImportManifest,
} from './tenderBlockIndex';
import { STRUCTURED_EXTRACT_FILE, writeTenderStructuredExtractFile } from './tenderStructuredExtractPersistence';
import type { TenderStructuredExtract } from '../tasks/utils/tenderStructuredExtract';

export { TENDER_BLOCK_INDEX_FILE, TENDER_IMPORT_MANIFEST_FILE, STRUCTURED_EXTRACT_FILE };


export function resolveWorkspaceTenderMarkdownPath(projectId: number, plan: unknown): string {
  const row = plan && typeof plan === 'object' ? plan as Record<string, unknown> : {};
  const tenderFile = row.tenderFile && typeof row.tenderFile === 'object' ? row.tenderFile as Record<string, unknown> : {};
  const relative = String(tenderFile.markdownPath || row.tenderMarkdownPath || '').trim();
  if (!relative) return '';
  return path.isAbsolute(relative) ? relative : createWorkspacePaths(projectId).resolve(relative);
}

export function tenderBlockIndexPathFromTenderMarkdown(tenderMarkdownPath: string | null | undefined): string | null {
  const source = String(tenderMarkdownPath || '').trim();
  if (!source) return null;
  return path.join(path.dirname(source), TENDER_BLOCK_INDEX_FILE);
}

export function tenderImportManifestPathFromTenderMarkdown(tenderMarkdownPath: string | null | undefined): string | null {
  const source = String(tenderMarkdownPath || '').trim();
  if (!source) return null;
  return path.join(path.dirname(source), TENDER_IMPORT_MANIFEST_FILE);
}

export async function writeTenderBlockIndexFile(
  tenderMarkdownPath: string | null | undefined,
  index: TenderBlockIndex,
): Promise<string | null> {
  const filePath = tenderBlockIndexPathFromTenderMarkdown(tenderMarkdownPath);
  if (!filePath) return null;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  return filePath;
}

export async function readTenderBlockIndexFile(
  tenderMarkdownPath: string | null | undefined,
): Promise<TenderBlockIndex | null> {
  const filePath = tenderBlockIndexPathFromTenderMarkdown(tenderMarkdownPath);
  if (!filePath) return null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as TenderBlockIndex;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.blocks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function writeTenderImportManifestFile(
  tenderMarkdownPath: string | null | undefined,
  manifest: TenderImportManifest,
): Promise<string | null> {
  const filePath = tenderImportManifestPathFromTenderMarkdown(tenderMarkdownPath);
  if (!filePath) return null;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return filePath;
}

export async function readTenderImportManifestFile(
  tenderMarkdownPath: string | null | undefined,
): Promise<TenderImportManifest | null> {
  const filePath = tenderImportManifestPathFromTenderMarkdown(tenderMarkdownPath);
  if (!filePath) return null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as TenderImportManifest;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface PersistTenderBlockIndexResult {
  index: TenderBlockIndex;
  extract: TenderStructuredExtract;
  indexPath: string | null;
  extractPath: string | null;
}

export async function buildAndPersistTenderBlockIndex(options: {
  tenderMarkdownPath: string;
  markdown: string;
  contentList?: unknown;
  layoutJson?: unknown;
  contentListFiles?: Array<{ json?: unknown }>;
  layoutFiles?: Array<{ json?: unknown }>;
  images?: Array<{ name: string }>;
  artifacts?: TenderBlockIndex['artifacts'];
  now?: () => Date;
}): Promise<PersistTenderBlockIndexResult> {
  const index = buildTenderBlockIndex({
    markdown: options.markdown,
    contentList: options.contentList,
    layoutJson: options.layoutJson,
    contentListFiles: options.contentListFiles,
    layoutFiles: options.layoutFiles,
    images: options.images,
    artifacts: options.artifacts,
    now: options.now,
  });
  const extract = structuredExtractFromBlockIndex(index);
  const indexPath = await writeTenderBlockIndexFile(options.tenderMarkdownPath, index);
  const extractPath = await writeTenderStructuredExtractFile(options.tenderMarkdownPath, extract);
  return { index, extract, indexPath, extractPath };
}

export function sanitizeArtifactFileName(fileName: string, fallback = 'file'): string {
  const base = path.basename(String(fileName || fallback)).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').replace(/^\.+/, '');
  return base || fallback;
}

export async function writeBinaryIfPresent(filePath: string, data: Buffer | undefined): Promise<string | undefined> {
  if (!data?.length) return undefined;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, data);
  return filePath;
}

export async function writeJsonIfPresent(filePath: string, json: unknown): Promise<string | undefined> {
  if (json === undefined) return undefined;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  return filePath;
}

export async function writeTenderImportImages(
  imagesDir: string,
  images: Array<{ name: string; data: Buffer }>,
  namePrefix = '',
): Promise<Array<{ name: string; path: string }>> {
  if (!images.length) return [];
  await fs.mkdir(imagesDir, { recursive: true });
  const written: Array<{ name: string; path: string }> = [];
  const used = new Set<string>();
  for (const image of images) {
    const original = sanitizeArtifactFileName(image.name, 'image.png');
    const ext = path.extname(original);
    const stem = path.basename(original, ext);
    let name = `${namePrefix}${original}`;
    let index = 2;
    while (used.has(name.toLowerCase())) {
      name = `${namePrefix}${stem}-${index}${ext}`;
      index += 1;
    }
    used.add(name.toLowerCase());
    await fs.writeFile(path.join(imagesDir, name), image.data);
    written.push({ name, path: `images/${name}` });
  }
  return written;
}
