import fs from 'node:fs/promises';
import path from 'node:path';
import { createWorkspacePaths } from '../document/paths';

export interface WordPreviewMeta {
  filename: string;
  hasEdits: boolean;
  compiledAt: string;
  savedAt: string;
  filledCount: number;
  filledFixedCount: number;
  filledTableCellCount: number;
  preservedFixedCount: number;
  unmatchedTitles: string[];
  unmatchedFixedTitles: string[];
  unresolvedFixedLabels: string[];
  warnings: string[];
  usedOfficialTemplate: boolean;
  sourceFingerprint?: string;
}

export interface WordPreviewRecord {
  buffer: Buffer;
  meta: WordPreviewMeta;
  docxPath: string;
  metaPath: string;
}

export interface WordPreviewStats {
  filledCount?: number;
  filledFixedCount?: number;
  filledTableCellCount?: number;
  preservedFixedCount?: number;
  unmatchedTitles?: string[];
  unmatchedFixedTitles?: string[];
  unresolvedFixedLabels?: string[];
  warnings?: string[];
  usedOfficialTemplate?: boolean;
}

const PREVIEW_REL_DIR = path.join('technical-plan', 'word-preview');
const PREVIEW_DOCX_NAME = 'official-preview.docx';
const PREVIEW_META_NAME = 'official-preview.meta.json';

export function getWordPreviewPaths(projectId: number, dataDir?: string): { dir: string; docxPath: string; metaPath: string } {
  const paths = createWorkspacePaths(Number(projectId), dataDir);
  const dir = path.join(paths.technicalPlanDir, 'word-preview');
  return {
    dir,
    docxPath: path.join(dir, PREVIEW_DOCX_NAME),
    metaPath: path.join(dir, PREVIEW_META_NAME),
  };
}

function isSafePreviewRelative(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  return normalized === `${PREVIEW_REL_DIR.replace(/\\/g, '/')}/${PREVIEW_DOCX_NAME}`
    || normalized === `${PREVIEW_REL_DIR.replace(/\\/g, '/')}/${PREVIEW_META_NAME}`;
}

function normalizeMeta(raw: unknown, fallbackFilename: string): WordPreviewMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const filename = String(value.filename || fallbackFilename).trim() || fallbackFilename;
  const asStringArray = (input: unknown): string[] =>
    Array.isArray(input) ? input.map((item) => String(item || '').trim()).filter(Boolean) : [];
  return {
    filename,
    hasEdits: value.hasEdits === true,
    compiledAt: String(value.compiledAt || '') || new Date().toISOString(),
    savedAt: String(value.savedAt || '') || new Date().toISOString(),
    filledCount: Number(value.filledCount) || 0,
    filledFixedCount: Number(value.filledFixedCount) || 0,
    filledTableCellCount: Number(value.filledTableCellCount) || 0,
    preservedFixedCount: Number(value.preservedFixedCount) || 0,
    unmatchedTitles: asStringArray(value.unmatchedTitles),
    unmatchedFixedTitles: asStringArray(value.unmatchedFixedTitles),
    unresolvedFixedLabels: asStringArray(value.unresolvedFixedLabels),
    warnings: asStringArray(value.warnings),
    usedOfficialTemplate: value.usedOfficialTemplate === true,
    sourceFingerprint: typeof value.sourceFingerprint === 'string' ? value.sourceFingerprint : undefined,
  };
}

export async function loadWordPreview(projectId: number, dataDir?: string): Promise<WordPreviewRecord | null> {
  const { docxPath, metaPath } = getWordPreviewPaths(projectId, dataDir);
  const paths = createWorkspacePaths(Number(projectId), dataDir);
  try {
    if (!isSafePreviewRelative(paths.relativize(docxPath)) || !isSafePreviewRelative(paths.relativize(metaPath))) {
      return null;
    }
  } catch {
    return null;
  }
  try {
    const buffer = await fs.readFile(docxPath);
    if (!buffer.length) return null;
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    } catch {
      parsed = {};
    }
    const meta = normalizeMeta(parsed, '投标文件.docx');
    if (!meta) return null;
    return { buffer, meta, docxPath, metaPath };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw error;
  }
}

export async function saveWordPreview(
  projectId: number,
  buffer: Buffer,
  meta: Partial<WordPreviewMeta> & Pick<WordPreviewMeta, 'filename'>,
  dataDir?: string,
): Promise<WordPreviewMeta> {
  if (!buffer?.length) throw new Error('预览文件为空，无法保存');
  const { dir, docxPath, metaPath } = getWordPreviewPaths(projectId, dataDir);
  await fs.mkdir(dir, { recursive: true });
  const now = new Date().toISOString();
  const next: WordPreviewMeta = {
    filename: String(meta.filename || '投标文件.docx').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim().slice(0, 120) || '投标文件.docx',
    hasEdits: meta.hasEdits === true,
    compiledAt: meta.compiledAt || now,
    savedAt: meta.savedAt || now,
    filledCount: Number(meta.filledCount) || 0,
    filledFixedCount: Number(meta.filledFixedCount) || 0,
    filledTableCellCount: Number(meta.filledTableCellCount) || 0,
    preservedFixedCount: Number(meta.preservedFixedCount) || 0,
    unmatchedTitles: [...(meta.unmatchedTitles || [])],
    unmatchedFixedTitles: [...(meta.unmatchedFixedTitles || [])],
    unresolvedFixedLabels: [...(meta.unresolvedFixedLabels || [])],
    warnings: [...(meta.warnings || [])],
    usedOfficialTemplate: meta.usedOfficialTemplate === true,
    sourceFingerprint: String(meta.sourceFingerprint || '') || undefined,
  };
  const tempDocx = `${docxPath}.${process.pid}.tmp`;
  const tempMeta = `${metaPath}.${process.pid}.tmp`;
  await fs.writeFile(tempDocx, buffer);
  await fs.writeFile(tempMeta, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await fs.rename(tempDocx, docxPath);
  await fs.rename(tempMeta, metaPath);
  return next;
}

export function resolveExportDocument(
  saved: WordPreviewRecord | null,
  compiled: { buffer: Buffer; filename: string },
): { buffer: Buffer; filename: string; usedSavedPreview: boolean } {
  if (saved?.buffer?.length) {
    return { buffer: saved.buffer, filename: saved.meta.filename || compiled.filename, usedSavedPreview: true };
  }
  return { buffer: compiled.buffer, filename: compiled.filename, usedSavedPreview: false };
}

export function isWordPreviewCurrent(saved: WordPreviewRecord | null, sourceFingerprint: string): boolean {
  return Boolean(saved?.buffer?.length && sourceFingerprint && saved.meta.sourceFingerprint === sourceFingerprint);
}

export function buildPreviewMetaFromStats(
  filename: string,
  stats: WordPreviewStats,
  options: { hasEdits?: boolean; compiledAt?: string; savedAt?: string; sourceFingerprint?: string } = {},
): WordPreviewMeta {
  const now = new Date().toISOString();
  return {
    filename,
    hasEdits: options.hasEdits === true,
    compiledAt: options.compiledAt || now,
    savedAt: options.savedAt || now,
    filledCount: Number(stats.filledCount) || 0,
    filledFixedCount: Number(stats.filledFixedCount) || 0,
    filledTableCellCount: Number(stats.filledTableCellCount) || 0,
    preservedFixedCount: Number(stats.preservedFixedCount) || 0,
    unmatchedTitles: [...(stats.unmatchedTitles || [])],
    unmatchedFixedTitles: [...(stats.unmatchedFixedTitles || [])],
    unresolvedFixedLabels: [...(stats.unresolvedFixedLabels || [])],
    warnings: [...(stats.warnings || [])],
    usedOfficialTemplate: stats.usedOfficialTemplate === true,
    sourceFingerprint: options.sourceFingerprint,
  };
}
