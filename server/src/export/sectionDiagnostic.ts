import AdmZip from 'adm-zip';
import {
  compileSectionMarkdownToDocx,
  extractOfficialTypographyPaletteFromDocx,
  inspectDocxTemplate,
  normalizeTemplateTitle,
  type OfficialTypographyPalette,
} from '../bid-document/docxCompiler';

export interface DiagnosticSectionInput {
  id: string;
  title: string;
  content: string;
}

export function rawSectionMarkdownBytes(content: string): Buffer {
  return Buffer.from(String(content ?? ''), 'utf8');
}

export function sectionExportBasename(id: string, title: string): string {
  const raw = `${String(id || '').trim()} ${String(title || '').trim()}`.trim() || 'section';
  const safe = raw
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return (safe || 'section').slice(0, 80);
}

export function collectLeafSections(
  outline: unknown,
  sections: Record<string, { content?: string }> | undefined,
): DiagnosticSectionInput[] {
  const output: DiagnosticSectionInput[] = [];
  const visit = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (Array.isArray(item.children) && item.children.length) {
        visit(item.children);
        continue;
      }
      const id = String(item.id || '').trim();
      if (!id) continue;
      output.push({
        id,
        title: String(item.title || '').trim(),
        content: String(sections?.[id]?.content || item.content || ''),
      });
    }
  };
  visit(outline);
  return output;
}

export function findLeafSection(
  outline: unknown,
  sections: Record<string, { content?: string }> | undefined,
  sectionId: string,
): DiagnosticSectionInput | undefined {
  const wanted = String(sectionId || '').trim();
  if (!wanted) return undefined;
  return collectLeafSections(outline, sections).find((item) => item.id === wanted);
}

export function officialTemplateSourceCandidates(technicalPlan: Record<string, unknown>): Array<{ sourceId: string }> {
  const sourceFiles = Array.isArray(technicalPlan.tenderFiles)
    ? technicalPlan.tenderFiles as Array<Record<string, unknown>>
    : [];
  const legacyTender = technicalPlan.tenderFile && typeof technicalPlan.tenderFile === 'object'
    ? technicalPlan.tenderFile as Record<string, unknown>
    : undefined;
  return [
    ...sourceFiles,
    ...(legacyTender && legacyTender.sourceFileHash ? [{
      id: 'tender-legacy-01',
      fileName: legacyTender.fileName || '招标文件.docx',
      sourceFileHash: legacyTender.sourceFileHash,
      sourceFilePath: legacyTender.sourceFilePath,
    }] : []),
  ]
    .filter((file) => file.sourceFileHash && (String(file.fileName || '').toLowerCase().endsWith('.docx') || file.sourceFilePath))
    .map((file) => ({ sourceId: String(file.id || file.sourceId || '') }))
    .filter((file) => file.sourceId);
}

export function officialTypographyScore(buffer: Buffer): number {
  const inspection = inspectDocxTemplate(buffer);
  const formatHit = inspection.anchors.some((anchor) => {
    if (anchor.kind !== 'paragraph') return false;
    const title = normalizeTemplateTitle(anchor.text);
    return /^(投标文件格式|响应文件格式)$/u.test(title);
  });
  return (formatHit ? 1000 : 0) + inspection.anchors.length;
}

export async function chooseOfficialTypographyPalette(
  sources: Array<{ sourceId: string }>,
  readDocx: (sourceId: string) => Promise<Buffer | null>,
): Promise<OfficialTypographyPalette | undefined> {
  let best: { score: number; palette: OfficialTypographyPalette } | undefined;
  for (const source of sources) {
    const bytes = await readDocx(source.sourceId);
    if (!bytes) continue;
    try {
      const score = officialTypographyScore(bytes);
      const palette = extractOfficialTypographyPaletteFromDocx(bytes);
      if (!best || score > best.score) best = { score, palette };
    } catch {
      // Skip unreadable source documents.
    }
  }
  return best?.palette;
}

export async function compileDiagnosticSectionWord(
  section: DiagnosticSectionInput,
  typography?: OfficialTypographyPalette,
): Promise<Buffer> {
  const title = `${section.id} ${section.title}`.trim();
  return compileSectionMarkdownToDocx(section.content, typography ? { title, typography } : { title });
}

export async function buildSectionDiagnosticBundle(
  sections: DiagnosticSectionInput[],
  typography?: OfficialTypographyPalette,
): Promise<Buffer> {
  const zip = new AdmZip();
  const used = new Set<string>();
  for (const section of sections) {
    const base = sectionExportBasename(section.id, section.title);
    let unique = base;
    let suffix = 2;
    while (used.has(unique)) {
      unique = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(unique);
    zip.addFile(`${unique}.md`, rawSectionMarkdownBytes(section.content));
    zip.addFile(`${unique}.docx`, await compileDiagnosticSectionWord(section, typography));
  }
  return zip.toBuffer();
}
