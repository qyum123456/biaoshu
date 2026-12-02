import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { TenderStructuredExtract } from '../tasks/utils/tenderStructuredExtract';

export const STRUCTURED_EXTRACT_FILE = 'structured-extract.json';

export function structuredExtractPathFromTenderMarkdown(tenderMarkdownPath: string | null | undefined): string | null {
  const source = String(tenderMarkdownPath || '').trim();
  if (!source) return null;
  return path.join(path.dirname(source), STRUCTURED_EXTRACT_FILE);
}

export async function writeTenderStructuredExtractFile(
  tenderMarkdownPath: string | null | undefined,
  extract: TenderStructuredExtract,
): Promise<string | null> {
  const filePath = structuredExtractPathFromTenderMarkdown(tenderMarkdownPath);
  if (!filePath) return null;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(extract, null, 2)}\n`, 'utf8');
  return filePath;
}

export async function readTenderStructuredExtractFile(
  tenderMarkdownPath: string | null | undefined,
): Promise<TenderStructuredExtract | null> {
  const filePath = structuredExtractPathFromTenderMarkdown(tenderMarkdownPath);
  if (!filePath) return null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as TenderStructuredExtract;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}
