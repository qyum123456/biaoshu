// 导出 Word 路由（受保护、项目作用域——requireProject preHandler 挂 req.projectId）。
// POST /api/export/word → 服务端渲染 docx 并以 attachment 流回浏览器。
// 进度经 EventBus 的 export-progress 通道推 SSE（按 projectId 路由，requestId 过滤）。
import type { FastifyInstance, FastifyPluginOptions, FastifyRequest, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { getProjectId } from '../auth/middleware';
import { exportWordToBuffer } from '../export/service';
import { checkExportReadiness, formatExportPartialContentWarning, type ExportWordPayload } from '../export/format';
import { eventBus } from '../events/bus';
import { normalizeSubjectReplacements } from '../tasks/utils/subjectReplacement';
import { BidDocumentRepository } from '../bid-document/repository';
import { PrismaBidDocumentStorage } from '../bid-document/prismaStorage';
import { compileBidDocumentTemplate } from '../bid-document/compile';
import { buildEditableWordDocument, compileAutoDocxTemplate, detectFormatScopeCandidates, extractBareFact, extractOfficialFactsFromCorpus, formatHeadingTitlesEquivalent, inspectDocxTemplate, isShortOfficialLabel, normalizeTemplateTitle, parseOfficialIndexTableSources, patchCompiledDocx, type DocxTemplateFill, type FixedFieldValueMap, type FixedTableSource } from '../bid-document/docxCompiler';
import { loadSavedInstructionalFills } from '../bid-document/instructionalSlotProjectService';
import { registerInstructionalSlotRoutes } from './instructional-slots';
import { createTechnicalPlanStore } from '../technical-plan/store';
import { parseMarkdownBlocks } from '../document/parsedBlocks';
import { isOfficialFormatTemplateCandidate } from '../document/tenderSourceClassification';
import { collectContentGenerationLeaves } from '../../../shared/outlineContract.mjs';
import { mergeOutlineWithSectionContent, outlineTitleHasBody, resolveGeneratedAllowedTitles } from '../export/outlineContent';
import { buildSectionDiagnosticBundle, chooseOfficialTypographyPalette, collectLeafSections, compileDiagnosticSectionWord, findLeafSection, officialTemplateSourceCandidates, rawSectionMarkdownBytes, sectionExportBasename } from '../export/sectionDiagnostic';
import { buildPreviewMetaFromStats, isWordPreviewCurrent, loadWordPreview, saveWordPreview } from '../export/wordPreviewStore';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function sanitizeExportName(value: string): string {
  return String(value || '投标文件').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim().slice(0, 100) || '投标文件';
}

function parseAnalysisObject(content: unknown): Record<string, unknown> {
  const raw = String(content || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/iu)?.[1]?.trim();
    if (!fenced) return {};
    try {
      const parsed = JSON.parse(fenced) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch { return {}; }
  }
}

function firstObjectValue(objects: Record<string, unknown>[], keys: string[]): string | undefined {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
  }
  return undefined;
}

function normalizeDynamicFieldKey(value: string): string {
  return String(value || '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}

function collectStringProperties(value: unknown, output: Array<{ key: string; value: string }>): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string' && raw.trim()) output.push({ key, value: raw.trim() });
    else if (typeof raw === 'number' && Number.isFinite(raw)) output.push({ key, value: String(raw) });
    else if (raw && typeof raw === 'object') collectStringProperties(raw, output);
  }
}

/**
 * Build values from the labels that actually occur in the uploaded template.
 * The template labels are the authority; source material only supplies values
 * when it contains an explicit label/value pair or an analysis fact with the
 * same semantic label. No fixed list of fields is assumed here.
 */
export function isUsableFixedEvidence(label: string, value: string): boolean {
  const normalizedLabel = normalizeDynamicFieldKey(label);
  const normalizedValue = value.replace(/\s+/gu, '');
  if (!normalizedValue || normalizedValue.length > 120 || /[:\uFF1A]$/u.test(normalizedValue)) return false;
  if (/^\u8be6\u89c1|\u683c\u5f0f\u89c1|\u6309\u62db\u6807|\u6295\u6807\u4eba\u5e94|\u8bc1\u660e\u6750\u6599|\u672c\u8868\u6309|\u76ee\u5f55\u6839\u636e|\u6295\u6807\u4eba\u8d44\u683c|\u6807\u8bb0.*\u6761\u6b3e|\u6295\u6807\u4eba\u82e5|\u636e\u5b9e\u586b\u5199|\u586b\u62a5|\u65e0\u9700\u63d0\u4f9b|\u901a\u5e38\u5e94\u5305\u542b|\u4f9d\u636e\u5355\u4f4d|\u6309\u5b9e\u9645\u60c5\u51b5|\u5fc5\u987b|\u5e94\u5f53|^\(?\u516c\u7ae0\)?$|^(?:[x\u00d7_]){2,}$/iu.test(normalizedValue)) return false;
  // Wet-ink / secret fields are never auto-filled, even when a similar fact exists.
  if (/\u7b7e\u5b57|\u7b7e\u7ae0|\u76d6\u7ae0|\u516c\u7ae0|\u8eab\u4efd\u8bc1|\u94f6\u884c\u8d26\u53f7|\u5f00\u6237\u884c/iu.test(normalizedLabel)) return false;
  if (/(?:\u8054\u7cfb\u7535\u8bdd|\u7535\u8bdd|\u624b\u673a)$/u.test(normalizedLabel) && !/^[\d\s+\-()]{8,20}$/u.test(value.trim())) return false;
  if (/(?:\u90ae\u7f16|\u90ae\u653f\u7f16\u7801)$/u.test(normalizedLabel) && !/^\d{6}$/u.test(normalizedValue)) return false;
  if (/\u65e5\u671f$/u.test(normalizedLabel) && !/\d{4}/.test(normalizedValue)) return false;
  if (isShortOfficialLabel(label) || isShortOfficialLabel(normalizedLabel)) {
    return Boolean(extractBareFact(label, value));
  }
  return true;
}

function sanitizeEvidenceValue(label: string, value: unknown): string | undefined {
  const raw = String(value ?? '').trim();
  if (!raw) return undefined;
  const bare = extractBareFact(label, raw);
  if (bare && isUsableFixedEvidence(label, bare)) return bare;
  if (!isShortOfficialLabel(label) && isUsableFixedEvidence(label, raw)) return raw;
  return undefined;
}

export function buildFixedFieldValues(
  project: { projectCode?: string | null; name?: string | null; bidderName?: string | null } | null,
  technicalPlan: Record<string, any>,
  tenderMarkdown: string,
  sourceFile: Buffer,
): FixedFieldValueMap {
  const evidence = new Map<string, string>();
  const valueToLabels = new Map<string, string[]>();
  const add = (label: string, value: unknown) => {
    const normalizedLabel = normalizeDynamicFieldKey(label);
    const normalizedValue = sanitizeEvidenceValue(label, value);
    if (!normalizedLabel || normalizedLabel.length > 40 || normalizedLabel === '说明' || normalizedLabel === '备注' || !normalizedValue) return;
    if (!evidence.has(normalizedLabel)) evidence.set(normalizedLabel, normalizedValue);
    const valueKey = normalizedValue.replace(/\s+/g, '');
    const labels = valueToLabels.get(valueKey) || [];
    if (!labels.includes(normalizedLabel)) labels.push(normalizedLabel);
    valueToLabels.set(valueKey, labels);
  };

  // Explicit label/value lines in MinerU output are the strongest evidence.
  for (const raw of String(tenderMarkdown || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*+]\s*)?/, '').trim();
    if (!line || line.length > 240 || /<\/?(?:table|tr|td|th)\b/iu.test(line)) continue;
    const match = /^([^:|]{2,80})\s*[:\uFF1A]\s*(.+?)\s*$/u.exec(line);
    if (match) add(match[1], match[2]);
  }
  const tasks = technicalPlan.bidAnalysisTasks && typeof technicalPlan.bidAnalysisTasks === 'object'
    ? technicalPlan.bidAnalysisTasks as Record<string, { content?: string }>
    : {};
  const extracted: Array<{ key: string; value: string }> = [];
  for (const task of Object.values(tasks)) {
    const parsed = parseAnalysisObject(task?.content);
    collectStringProperties(parsed, extracted);
  }
  for (const item of extracted) {
    add(item.key, item.value);
    const labels = valueToLabels.get(item.value.replace(/\s+/g, '')) || [];
    for (const label of labels) evidence.set(label, item.value);
  }
  const facts = Array.isArray(technicalPlan.globalFacts)
    ? technicalPlan.globalFacts as Array<{ title?: unknown; content?: unknown }>
    : [];
  for (const fact of facts) add(String(fact.title || ''), fact.content);
  add('\u9879\u76ee\u540d\u79f0', project?.name);
  add('\u9879\u76ee\u7f16\u53f7', project?.projectCode);
  add('\u6295\u6807\u4eba\u540d\u79f0', project?.bidderName);

  const labels = inspectDocxTemplate(sourceFile).anchors
    .filter(anchor => {
      const text = String(anchor.text || '').trim();
      if (!text) return false;
      return anchor.kind === 'table-cell' || isShortOfficialLabel(text);
    })
    .map(anchor => anchor.text);
  const result: FixedFieldValueMap = {};
  const assign = (label: string, raw: string | undefined) => {
    const key = normalizeDynamicFieldKey(label);
    const value = raw ? sanitizeEvidenceValue(label, raw) : undefined;
    if (!key || key.length > 80 || !value || result[key]) return;
    result[key] = value;
  };
  for (const label of labels) {
    const key = normalizeDynamicFieldKey(label);
    if (!key || key.length > 80 || result[key]) continue;
    const exact = evidence.get(key);
    if (exact) { assign(label, exact); continue; }
    // Only remove explicit template decorations such as 公章/全称/盖章. Do not
    // use general substring matching: it can map a contact phone or an
    // instruction sentence into an unrelated form field.
    const undecorated = key.replace(/(?:公章|全称|盖章)$/u, '');
    assign(label, evidence.get(undecorated));
  }
  assign('项目名称', evidence.get(normalizeDynamicFieldKey('项目名称')) || String(project?.name || '').trim());
  assign('项目编号', evidence.get(normalizeDynamicFieldKey('项目编号')) || String(project?.projectCode || '').trim());
  assign('投标人名称', evidence.get(normalizeDynamicFieldKey('投标人名称')) || String(project?.bidderName || '').trim());

  const analysisText = [
    tenderMarkdown,
    ...facts.map((fact) => `${String(fact.title || '')}：${String(fact.content || '')}`),
    ...extracted.map((item) => `${item.key}：${item.value}`),
  ].join('\n');
  const officialFacts = extractOfficialFactsFromCorpus(analysisText);
  for (const [label, value] of Object.entries(officialFacts)) {
    assign(label, value);
  }
  return result;
}

export function parseTenderTableSources(markdown: string): FixedTableSource[] {
  const sources: FixedTableSource[] = [];
  for (const block of parseMarkdownBlocks(markdown)) {
    if (block.blockType === 'table' && block.table && block.table.headers.length > 1 && block.table.rows.length) {
      sources.push({ headers: block.table.headers, rows: block.table.rows });
    }
  }
  const htmlTables = String(markdown || '').match(/<table[\s\S]*?<\/table>/giu) || [];
  for (const html of htmlTables) {
    const rows = [...html.matchAll(/<tr[\s\S]*?<\/tr>/giu)].map(match =>
      [...match[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/giu)].map(cell =>
        cell[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/giu, ' ').replace(/\s+/g, ' ').trim(),
      ),
    ).filter(row => row.length > 1);
    if (rows.length >= 2) sources.push({ headers: rows[0], rows: rows.slice(1) });
  }
  const lines = String(markdown || '').split(/\r?\n/);
  for (let index = 0; index + 2 < lines.length; index += 1) {
    if (!/^\s*\|/.test(lines[index]) || !/^\s*\|?\s*:?-{2,}/.test(lines[index + 1])) continue;
    const split = (line: string) => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => cell.trim());
    const headers = split(lines[index]);
    const rows: string[][] = [];
    for (let row = index + 2; row < lines.length && /^\s*\|/.test(lines[row]); row += 1) rows.push(split(lines[row]));
    if (headers.length > 1 && rows.length) sources.push({ headers, rows });
  }
  return sources;
}

export function collectIndexTableSources(
  tenderMarkdown: string,
  outline?: unknown,
  sections?: Record<string, { content?: string }>,
): FixedTableSource[] {
  const texts: string[] = [String(tenderMarkdown || '')];
  const visit = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const id = String(item.id || '');
      const content = String(sections?.[id]?.content || item.content || '').trim();
      if (content) texts.push(content);
      if (Array.isArray(item.children)) visit(item.children);
    }
  };
  visit(outline);
  const sources: FixedTableSource[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const source of [...parseOfficialIndexTableSources(text), ...parseTenderTableSources(text)]) {
      const title = String(source.title || '');
      const headers = source.headers.join('');
      const isIndex = /索引表|资格性和符合性审查|商务评分标准|技术评分标准/.test(title)
        || (/序号/.test(headers) && /审查项目|评分项目/.test(headers));
      if (!isIndex || !source.rows.length) continue;
      const key = `${title}::${source.headers.join('|')}::${source.rows.map((row) => row[0] || '').join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push(source);
    }
  }
  return sources;
}

export function buildGeneratedTemplateFillData(
  outline: unknown[],
  sections: Record<string, { content?: string }> | undefined,
): { fields: FixedFieldValueMap; tables: FixedTableSource[] } {
  const fields: FixedFieldValueMap = {};
  const tables: FixedTableSource[] = [];
  const visit = (items: unknown[]) => {
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const id = String(item.id || '');
      const kind = String(item.templateFillKind || '');
      const content = String(sections?.[id]?.content || item.content || '').trim();
      if (content && (/^format-part-\d+-field-\d+$/u.test(id) || kind === 'field')) {
        const labelKey = normalizeDynamicFieldKey(String(item.title || ''));
        if (labelKey) {
          const fact = extractBareFact(String(item.title || ''), content) || (isShortOfficialLabel(String(item.title || '')) ? undefined : content);
          if (fact) {
            fields[labelKey] = fact;
            fields[labelKey.replace(/公章|盖章|签字/gu, '')] = fact;
          }
        }
      }
      if (content && (/^format-part-\d+-table-\d+$/u.test(id) || kind === 'table')) {
        for (const block of parseMarkdownBlocks(content)) {
          if (block.blockType === 'table' && block.table && block.table.headers.length > 1 && block.table.rows.length) {
            tables.push({ title: String(item.title || ''), headers: block.table.headers, rows: block.table.rows });
            break;
          }
        }
      }
      if (Array.isArray(item.children)) visit(item.children);
    }
  };
  visit(outline);
  return { fields, tables };
}

// RFC 5987 编码中文文件名：filename="fallback"; filename*=UTF-8''%E6%A0%87...
function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || 'export.docx';
  const encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, '%2A');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

interface OfficialCompileSuccess {
  ok: true;
  buffer: Buffer;
  filename: string;
  warnings: string[];
  usedOfficialTemplate: boolean;
  filledCount: number;
  filledFixedCount: number;
  filledTableCellCount: number;
  preservedFixedCount: number;
  unmatchedTitles: string[];
  unmatchedFixedTitles: string[];
  unresolvedFixedLabels: string[];
}

interface OfficialCompileFailure {
  ok: false;
  status: number;
  error: string;
  code?: string;
  warnings: string[];
  incompleteSectionIds?: string[];
}

type OfficialCompileResult = OfficialCompileSuccess | OfficialCompileFailure;

interface ExportContext {
  projectId: string;
  requestId: string | undefined;
  technicalPlan: Record<string, any>;
  exportOutline: unknown[];
  projectCode: string | undefined;
  projectName: string | undefined;
  projectRecord: { projectCode?: string | null; name?: string | null; bidderName?: string | null } | null;
  tenderMarkdownEvidence: string;
  subjectReplacementCommentTerms: string[];
  formatWarnings: string[];
  sourceFingerprint: string;
  body?: ExportWordPayload;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function fingerprintExportInputs(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function sendDocx(reply: FastifyReply, buffer: Buffer, filename: string) {
  return reply
    .header('Content-Type', DOCX_MIME)
    .header('Content-Disposition', buildContentDisposition(filename))
    .header('Content-Length', String(buffer.length))
    .send(buffer);
}

function previewPayload(buffer: Buffer, meta: import('../export/wordPreviewStore').WordPreviewMeta) {
  return { meta, document: buildEditableWordDocument(buffer) };
}

async function recordLastExportedAt(prisma: import('@prisma/client').PrismaClient, projectId: string, log: { warn: Function }): Promise<void> {
  try {
    await prisma.project.update({ where: { id: Number(projectId) }, data: { lastExportedAt: new Date() } });
  } catch (err) {
    log.warn({ err, projectId }, '记录导出时间失败（不影响下载）');
  }
}

export async function exportRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: import('@prisma/client').PrismaClient }).prisma;
  const technicalPlanStore = createTechnicalPlanStore(prisma);

  const loadExportContext = async (req: FastifyRequest, body: ExportWordPayload | undefined): Promise<ExportContext | OfficialCompileFailure> => {
    const projectId = String(getProjectId(req));
    const requestId = body?.requestId;
    const formatWarnings: string[] = [];
    let technicalPlan: Record<string, any>;
    try {
      technicalPlan = await technicalPlanStore.loadTechnicalPlan(Number(projectId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, status: 503, error: message, code: 'technical_plan_unavailable', warnings: [] };
    }
    const persistedOutline = technicalPlan.outlineData && typeof technicalPlan.outlineData === 'object'
      && Array.isArray((technicalPlan.outlineData as { outline?: unknown[] }).outline)
      ? (technicalPlan.outlineData as { outline: unknown[] }).outline
      : undefined;
    const exportOutline = mergeOutlineWithSectionContent(
      persistedOutline || (Array.isArray(body?.outline) ? body.outline : []),
      technicalPlan.contentGenerationSections as Record<string, { content?: string }> | undefined,
    );
    const readiness = checkExportReadiness(
      exportOutline as ExportWordPayload['outline'],
      technicalPlan.contentGenerationSections as Record<string, { status?: string; content?: string }> | undefined,
      (technicalPlan.contentGenerationTask as { status?: string } | undefined)?.status,
    );
    if (!readiness.allowed) {
      const message = readiness.reason === 'generation_in_progress'
        ? '正文生成仍在进行中，请等待任务结束后再导出。'
        : readiness.reason === 'no_outline'
          ? '请先生成目录后再预览或导出。'
          : '当前无法预览或导出。';
      return { ok: false, status: 409, error: message, code: readiness.reason, warnings: [], incompleteSectionIds: readiness.incompleteIds };
    }
    const partialWarning = formatExportPartialContentWarning(readiness, exportOutline as ExportWordPayload['outline']);
    if (partialWarning) formatWarnings.unshift(partialWarning);

    let projectCode: string | undefined;
    let projectName: string | undefined = body?.project_name;
    let projectRecord: { projectCode?: string | null; name?: string | null; bidderName?: string | null } | null = null;
    let tenderMarkdownEvidence = '';
    let subjectReplacementCommentTerms: string[] = [];
    try {
      const project = await prisma.project.findUnique({
        where: { id: Number(projectId) },
        select: { projectCode: true, name: true, bidderName: true, subjectReplacements: true },
      });
      projectRecord = project;
      if (project?.projectCode) projectCode = project.projectCode;
      if (!projectName && project?.name) projectName = project.name;
      subjectReplacementCommentTerms = [...new Set(
        normalizeSubjectReplacements(project?.subjectReplacements)
          .map((item) => String(item.fullname || '').trim())
          .filter(Boolean),
      )];
    } catch (err) {
      req.log.warn({ err, projectId }, '读取项目编号/名称失败（不影响导出）');
    }
    try {
      tenderMarkdownEvidence = await technicalPlanStore.readTenderMarkdown(Number(projectId));
    } catch (error) {
      req.log.warn({ err: error, projectId }, '读取 MinerU 招标文本失败，无法确认招标文件指定的格式范围');
      formatWarnings.push('无法读取 MinerU 招标解析文本，无法确认招标文件指定的格式范围。');
    }
    let bidDocumentVersions: Array<{ documentId: string; currentVersion: number; status: string }> = [];
    try {
      bidDocumentVersions = (await new BidDocumentRepository(new PrismaBidDocumentStorage(prisma)).list(Number(projectId)))
        .map(({ documentId, currentVersion, status }) => ({ documentId, currentVersion, status }))
        .sort((left, right) => left.documentId.localeCompare(right.documentId));
    } catch (error) {
      req.log.warn({ err: error, projectId }, 'Could not read bid-document revisions for Word-preview validation');
    }
    const tenderFiles = Array.isArray(technicalPlan.tenderFiles) ? technicalPlan.tenderFiles : [];
    const legacyTender = technicalPlan.tenderFile && typeof technicalPlan.tenderFile === 'object' ? technicalPlan.tenderFile : null;
    const tenderSources = [...tenderFiles, ...(legacyTender ? [legacyTender] : [])];
    const tenderSourceVersions = await Promise.all(tenderSources.map(async (source: any) => {
      const id = String(source.id || source.sourceId || '');
      let actualHash = String(source.sourceFileHash || '');
      if (id) {
        try {
          const bytes = await technicalPlanStore.readTenderSourceDocx(Number(projectId), id);
          if (bytes) actualHash = createHash('sha256').update(bytes).digest('hex');
        } catch { /* The stored source hash still invalidates previews after normal replacement. */ }
      }
      return { id, hash: actualHash, fileName: String(source.fileName || '') };
    }));
    const sourceFingerprint = fingerprintExportInputs({
      compilerVersion: 'outline-contract-v2',
      outline: exportOutline,
      sections: technicalPlan.contentGenerationSections || {},
      globalFacts: technicalPlan.globalFacts || [],
      bidAnalysisTaskContent: Object.fromEntries(Object.entries(technicalPlan.bidAnalysisTasks || {}).map(([key, raw]) => [
        key,
        raw && typeof raw === 'object' ? (raw as Record<string, unknown>).content || '' : '',
      ])),
      exportFormat: body?.export_format || null,
      tenderSources: tenderSourceVersions.sort((left, right) => left.id.localeCompare(right.id)),
      bidDocumentVersions,
      project: {
        name: projectRecord?.name || projectName || '',
        projectCode: projectRecord?.projectCode || '',
        bidderName: projectRecord?.bidderName || '',
        subjectReplacements: (projectRecord as Record<string, unknown> | null)?.subjectReplacements || [],
      },
    });
    return {
      projectId, requestId, technicalPlan, exportOutline, projectCode, projectName,
      projectRecord, tenderMarkdownEvidence, subjectReplacementCommentTerms, formatWarnings, sourceFingerprint, body,
    };
  };

  const compileOfficialOrGeneric = async (req: FastifyRequest, ctx: ExportContext): Promise<OfficialCompileResult> => {
    const {
      projectId, requestId, technicalPlan, exportOutline, projectCode, projectName,
      projectRecord, tenderMarkdownEvidence, subjectReplacementCommentTerms,
    } = ctx;
    const formatWarnings = [...ctx.formatWarnings];
    const bidDocuments = new BidDocumentRepository(new PrismaBidDocumentStorage(prisma));
    let confirmedDocuments: Awaited<ReturnType<BidDocumentRepository['list']>> = [];
    const generatedTemplateTitles = new Set<string>();
    const fixedTemplateTitles = new Set<string>();
    let formatScopeCandidates: ReturnType<typeof detectFormatScopeCandidates> = [];
    {
      const bidAnalysisTasks = technicalPlan.bidAnalysisTasks && typeof technicalPlan.bidAnalysisTasks === 'object'
        ? technicalPlan.bidAnalysisTasks as Record<string, { content?: string }>
        : {};
      const evidenceText = [
        tenderMarkdownEvidence,
        bidAnalysisTasks.responseFileRequirements?.content,
        bidAnalysisTasks.fixedBidDocumentFormat?.content,
      ].filter(Boolean).join('\n\n');
      formatScopeCandidates = detectFormatScopeCandidates(evidenceText);
      if (evidenceText && !formatScopeCandidates.length) {
        formatWarnings.push('未能从 MinerU 解析文本和招标文件分析结果中识别出明确的投标文件格式入口，本次禁止猜测格式并导出。');
      }
    }
    try {
      const allBidDocuments = await bidDocuments.list(Number(projectId));
      for (const document of allBidDocuments) {
        try {
          const current = await bidDocuments.getCurrent(Number(projectId), document.documentId);
          for (const node of current.snapshot.nodes || []) {
            const normalized = normalizeTemplateTitle(node.name || '');
            if (node.type === 'generated_content') {
              if (normalized) generatedTemplateTitles.add(normalized);
            } else if (node.type !== 'composite' && normalized) {
              fixedTemplateTitles.add(normalized);
            }
          }
        } catch {
          // A stale draft must not prevent ordinary export.
        }
      }
      confirmedDocuments = allBidDocuments.filter(document => document.status === 'confirmed');
    } catch (error) {
      req.log.warn({ err: error, projectId }, '无法读取投标文件结构，将继续生成普通 Word 并提示用户自行核对');
      formatWarnings.push('无法读取投标文件结构审核结果，已生成普通 Word；请在导出文件中自行核对格式和填写位置。');
      confirmedDocuments = [];
    }
    if (confirmedDocuments.length > 1) {
      formatWarnings.push('检测到多个已确认的投标文件结构，本次未强行套用其中任何一个；请在导出文件中自行核对格式和填写位置。');
    }
    if (confirmedDocuments.length === 1) {
      const confirmed = await bidDocuments.getCurrent(Number(projectId), confirmedDocuments[0].documentId);
      if (confirmed.snapshot.status !== 'confirmed') {
        formatWarnings.push('投标文件结构状态未完全确认，已生成普通 Word；请在导出文件中自行补充不明确内容。');
      }
      const templateSourceId = confirmed.snapshot.provenance.templateScope?.sourceId;
      const templateSource = (confirmed.snapshot.provenance.sourceFiles || []).find(source => source.sourceId === templateSourceId && source.sourceFileHash);
      if (confirmed.snapshot.status === 'confirmed' && templateSource) try {
        const sourceFile = await technicalPlanStore.readTenderSourceDocx(Number(projectId), templateSource.sourceId);
        if (!sourceFile) throw new Error('原始 DOCX 文件缺失或校验失败');
        const compiled = compileBidDocumentTemplate({ ir: confirmed.snapshot, sourceFile, outline: exportOutline });
        const filename = `${sanitizeExportName(projectName || '投标文件')}-投标文件.docx`;
        return {
          ok: true, buffer: compiled.buffer, filename, warnings: formatWarnings, usedOfficialTemplate: true,
          filledCount: 0, filledFixedCount: 0, filledTableCellCount: 0, preservedFixedCount: 0,
          unmatchedTitles: [], unmatchedFixedTitles: [], unresolvedFixedLabels: [],
        };
      } catch (error) {
        formatWarnings.push(`原始 Word 模板填充未完成（${error instanceof Error ? error.message : String(error)}），已生成普通 Word；请在导出文件中自行补充不明确内容。`);
      }
      else if (!templateSource) formatWarnings.push('已确认结构没有绑定可用的原始 Word 文件，已生成普通 Word；请在导出文件中自行核对格式。');
    }

    const sourceFiles = Array.isArray(technicalPlan.tenderFiles)
      ? technicalPlan.tenderFiles as Array<Record<string, unknown>>
      : [];
    const legacyTender = technicalPlan.tenderFile && typeof technicalPlan.tenderFile === 'object'
      ? technicalPlan.tenderFile as Record<string, unknown>
      : undefined;
    const autoTemplateSources = [
      ...sourceFiles,
      ...(legacyTender && legacyTender.sourceFileHash ? [{
        id: 'tender-legacy-01',
        fileName: legacyTender.fileName || '招标文件.docx',
        sourceFileHash: legacyTender.sourceFileHash,
        sourceFilePath: legacyTender.sourceFilePath,
      }] : []),
    ]
      .filter(file => file.sourceFileHash && (String(file.fileName || '').toLowerCase().endsWith('.docx') || file.sourceFilePath))
      .map(file => ({
        sourceId: String(file.id || file.sourceId || ''),
        fileName: String(file.fileName || '招标文件.docx'),
      }))
      .filter(file => file.sourceId);
    if (autoTemplateSources.length) {
      try {
        const sourceCandidates: Array<{ sourceId: string; fileName: string; sourceFile: Buffer; score: number }> = [];
        let readableSourceCount = 0;
        for (const candidate of autoTemplateSources) {
          const bytes = await technicalPlanStore.readTenderSourceDocx(Number(projectId), candidate.sourceId);
          if (!bytes) continue;
          readableSourceCount += 1;
          const sourceMeta = sourceFiles.find((file) => String(file.id || file.sourceId || '') === candidate.sourceId)
            || (legacyTender && candidate.sourceId === 'tender-legacy-01' ? legacyTender : undefined);
          let sourceMarkdown = '';
          try {
            sourceMarkdown = await technicalPlanStore.readTenderSourceMarkdown(Number(projectId), candidate.sourceId);
          } catch {
            sourceMarkdown = '';
          }
          if (!isOfficialFormatTemplateCandidate({
            fileName: candidate.fileName,
            markdown: sourceMarkdown,
            role: String((sourceMeta as { role?: string } | undefined)?.role || ''),
          })) {
            continue;
          }
          const inspection = inspectDocxTemplate(bytes);
          const matches = inspection.anchors.filter(anchor => anchor.kind === 'paragraph'
            && formatScopeCandidates.some(format => formatHeadingTitlesEquivalent(format.heading, anchor.text)));
          const primary = matches.some(anchor => {
            const title = normalizeTemplateTitle(anchor.text);
            return title.length <= 12 && (title.includes('format') || title.includes('response'));
          }) ? 1000 : 0;
          sourceCandidates.push({ ...candidate, sourceFile: bytes, score: primary + matches.length });
        }
        const selectedSource = sourceCandidates.sort((a, b) => b.score - a.score)[0];
        if (!readableSourceCount) {
          throw new Error('原始 DOCX 文件不存在或已与项目记录不一致，请重新上传招标 DOCX');
        }
        if (!selectedSource || selectedSource.score <= 0) {
          throw new Error('原始 DOCX 中未找到可识别的投标文件格式章节；请确认 Word 中包含“投标文件格式”“响应文件格式”或“投标文件组成及格式”标题');
        }
        const sourceFile = selectedSource.sourceFile;
        if (!formatScopeCandidates.length) {
          throw new Error('招标文件未提供可核验的投标文件格式范围');
        }
        const generatedFills = buildGeneratedTemplateFillData(
          exportOutline,
          technicalPlan.contentGenerationSections as Record<string, { content?: string }> | undefined,
        );
        const outlineGeneratedTitles = collectContentGenerationLeaves(exportOutline)
          .map((item) => String((item as { title?: string }).title || '').trim())
          .filter(Boolean);
        const allowedTitles = resolveGeneratedAllowedTitles([...generatedTemplateTitles, ...outlineGeneratedTitles]);

        const sectionMap = technicalPlan.contentGenerationSections as Record<string, { content?: string }> | undefined;
        const officialFacts = extractOfficialFactsFromCorpus([
          tenderMarkdownEvidence,
          ...Object.values(sectionMap || {}).map((section) => String(section?.content || '')),
        ].join('\n'));
        const compiled = compileAutoDocxTemplate(sourceFile, exportOutline, {
          allowedTitles,
          fixedTitles: fixedTemplateTitles,
          formatHeadings: formatScopeCandidates,
          fixedFieldValues: {
            ...generatedFills.fields,
            ...officialFacts,
            ...buildFixedFieldValues(projectRecord, technicalPlan, tenderMarkdownEvidence, sourceFile),
          },
          fixedTableSources: [...generatedFills.tables, ...parseTenderTableSources(tenderMarkdownEvidence)],
          indexTableSources: collectIndexTableSources(tenderMarkdownEvidence, exportOutline, sectionMap),
          instructionalFills: await loadSavedInstructionalFills(Number(projectId)),
        });
        if (!compiled.scopeFound) {
          throw new Error('未能在原始 Word 中可靠定位“投标文件格式”章节');
        }
        const unmatchedGeneratedSections = compiled.unmatchedTitles.filter((title) => generatedTemplateTitles.has(normalizeTemplateTitle(title)));
        const unmatchedGeneratedWithBody = unmatchedGeneratedSections.filter((title) => outlineTitleHasBody(exportOutline, title));
        const unmatchedGeneratedEmpty = unmatchedGeneratedSections.filter((title) => !outlineTitleHasBody(exportOutline, title));
        if (unmatchedGeneratedEmpty.length) {
          formatWarnings.push(`有 ${unmatchedGeneratedEmpty.length} 个已确认章节尚未生成正文，已在原稿对应位置留空继续导出：${unmatchedGeneratedEmpty.slice(0, 8).join('、')}${unmatchedGeneratedEmpty.length > 8 ? '等' : ''}。`);
        }
        if (unmatchedGeneratedWithBody.length) {
          return {
            ok: false,
            status: 422,
            code: 'template_mapping_incomplete',
            error: `原稿中无法可靠定位 ${unmatchedGeneratedWithBody.length} 个已确认的正文章节：${unmatchedGeneratedWithBody.slice(0, 8).join('、')}${unmatchedGeneratedWithBody.length > 8 ? '等' : ''}。请先修正目录与原稿位置映射，再导出。`,
            warnings: formatWarnings,
          };
        }
        if (compiled.unmatchedTitles.length) {
          formatWarnings.push(`原始 Word 中未找到 ${compiled.unmatchedTitles.length} 个目录标题的明确填写位置，已保留原版式；请在导出文件中自行补充：${compiled.unmatchedTitles.slice(0, 3).join('、')}${compiled.unmatchedTitles.length > 3 ? '等' : ''}。`);
        }
        if (compiled.unmatchedFixedTitles.length) {
          formatWarnings.push(`有 ${compiled.unmatchedFixedTitles.length} 个固定格式节点未在原始 Word 中找到对应位置，已保留原始文件；请导出后人工核对：${compiled.unmatchedFixedTitles.slice(0, 3).join('、')}${compiled.unmatchedFixedTitles.length > 3 ? '等' : ''}。`);
        }
        if (compiled.unresolvedFixedLabels?.length) {
          formatWarnings.push(`仍有 ${compiled.unresolvedFixedLabels.length} 个固定栏位未自动填入，已留空供预览中手工补全：${compiled.unresolvedFixedLabels.slice(0, 8).join('、')}${compiled.unresolvedFixedLabels.length > 8 ? '等' : ''}。`);
        }
        if (!generatedTemplateTitles.size) {
          formatWarnings.push('未找到结构提取中明确标记为“生成正文”的节点，已按目录标题与原始 Word 标题对应填写；请在预览中核对填写位置。');
        }
        const filename = `${sanitizeExportName(projectName || '投标文件')}-投标文件.docx`;
        return {
          ok: true,
          buffer: compiled.buffer,
          filename,
          warnings: formatWarnings,
          usedOfficialTemplate: true,
          filledCount: compiled.filledCount || 0,
          filledFixedCount: compiled.filledFixedCount || 0,
          filledTableCellCount: compiled.filledTableCellCount || 0,
          preservedFixedCount: compiled.preservedFixedCount || 0,
          unmatchedTitles: compiled.unmatchedTitles || [],
          unmatchedFixedTitles: compiled.unmatchedFixedTitles || [],
          unresolvedFixedLabels: compiled.unresolvedFixedLabels || [],
        };
      } catch (error) {
        const message = `无法安全沿用已上传的原始 Word 模板：${error instanceof Error ? error.message : String(error)}。请检查招标文件 DOCX 后重试。`;
        return { ok: false, status: 422, error: message, code: 'original_template_unusable', warnings: formatWarnings };
      }
    }

    try {
      const hasTender = Boolean(technicalPlan.tenderFile || (Array.isArray(technicalPlan.tenderFiles) && technicalPlan.tenderFiles.length));
      if (hasTender) {
        const fixedFormatTask = (technicalPlan.bidAnalysisTasks as Record<string, { status?: string; content?: string }> | undefined)?.fixedBidDocumentFormat;
        if (fixedFormatTask?.status !== 'success' || !String(fixedFormatTask.content || '').trim()) {
          formatWarnings.push('投标文件固定格式尚未完整识别，已生成普通 Word；请在导出文件中自行补充格式和字段。');
        } else {
          let formatResult: Record<string, unknown> | null = null;
          try {
            const parsed = JSON.parse(String(fixedFormatTask.content || '')) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid format result');
            formatResult = parsed as Record<string, unknown>;
          } catch {
            formatWarnings.push('投标文件格式识别结果无法完整读取，已生成普通 Word；请在导出文件中自行核对格式。');
          }
          if (formatResult) {
            const hasFixedParts = Array.isArray(formatResult.document_parts) && formatResult.document_parts.length > 0;
            const hasFixedAttachments = Array.isArray(formatResult.attachments) && formatResult.attachments.length > 0;
            const unresolvedItems = Array.isArray(formatResult.unresolved_items)
              ? formatResult.unresolved_items.filter((item): item is string => typeof item === 'string').join('\n')
              : '';
            if (hasFixedParts || hasFixedAttachments || unresolvedItems.trim()) {
              formatWarnings.push('招标文件包含固定格式、附件或未完全明确的填写要求；已生成 Word，请打开导出文件自行补充和核对。');
            }
          }
        }
      }
    } catch (error) {
      req.log.warn({ err: error, projectId }, '无法核实招标文件格式状态，将继续生成普通 Word');
      formatWarnings.push('无法核实招标文件格式状态，已生成普通 Word；请在导出文件中自行核对。');
    }

    formatWarnings.unshift('当前为按目录和正文重新排版的 Word，未沿用原始 Word 模板；不能视为 PDF 原稿的格式还原。请核对固定函件、表格和签章区。');
    const payload: ExportWordPayload = {
      requestId,
      project_code: projectCode,
      project_name: projectName,
      outline: exportOutline as ExportWordPayload['outline'],
      export_format: ctx.body?.export_format ?? null,
      base_dir: ctx.body?.base_dir || ctx.body?.baseDir,
      subject_replacement_comment_terms: subjectReplacementCommentTerms,
    };
    try {
      const result = await exportWordToBuffer(payload, {
        onProgress: (event: { phase?: string; progress?: number; message?: string; warnings?: string[] }) => {
          eventBus.emit(projectId, 'export-progress', {
            requestId,
            phase: event.phase || 'running',
            progress: typeof event.progress === 'number' ? event.progress : 0,
            message: event.message || '',
            warnings: [...formatWarnings, ...(event.warnings || [])],
          });
        },
      });
      return {
        ok: true,
        buffer: result.buffer,
        filename: result.filename,
        warnings: formatWarnings,
        usedOfficialTemplate: false,
        filledCount: 0, filledFixedCount: 0, filledTableCellCount: 0, preservedFixedCount: 0,
        unmatchedTitles: [], unmatchedFixedTitles: [], unresolvedFixedLabels: [],
      };
    } catch (error) {
      const message = (error as Error).message || '导出失败';
      req.log.error({ err: error, projectId }, 'export/word failed');
      return { ok: false, status: 400, error: message, warnings: formatWarnings };
    }
  };

  app.post('/export/word', { bodyLimit: 50 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req as FastifyRequest & { body: unknown }).body as ExportWordPayload | undefined;
    const projectId = String(getProjectId(req));
    const requestId = body?.requestId;
    const ctx = await loadExportContext(req, body);
    if ('ok' in ctx && ctx.ok === false) {
      eventBus.emit(projectId, 'export-progress', { requestId, phase: 'error', progress: 100, message: ctx.error, warnings: ctx.warnings });
      return reply.code(ctx.status).send({ error: ctx.error, code: ctx.code, incompleteSectionIds: ctx.incompleteSectionIds });
    }
    const context = ctx as ExportContext;
    const saved = await loadWordPreview(Number(projectId));
    if (saved?.buffer?.length && isWordPreviewCurrent(saved, context.sourceFingerprint)) {
      eventBus.emit(projectId, 'export-progress', {
        requestId,
        phase: 'completed',
        progress: 100,
        message: saved.meta.hasEdits
          ? '已导出保存的 Word 预览稿（含手工修改）。'
          : '已导出保存的 Word 预览稿。',
        warnings: saved.meta.warnings,
      });
      await recordLastExportedAt(prisma, projectId, req.log);
      return sendDocx(reply, saved.buffer, saved.meta.filename);
    }
    if (saved?.meta.hasEdits) {
      return reply.code(409).send({ error: '正文、原稿或排版设置已变化，已编辑的 Word 预览已过期；请重新生成预览并重新核对修改。', code: 'preview_stale' });
    }

    const compiled = await compileOfficialOrGeneric(req, context);
    if (!compiled.ok) {
      eventBus.emit(projectId, 'export-progress', { requestId, phase: 'error', progress: 100, message: compiled.error, warnings: compiled.warnings });
      return reply.code(compiled.status).send({ error: compiled.error, code: compiled.code, incompleteSectionIds: compiled.incompleteSectionIds });
    }
    const compiledMessage = compiled.usedOfficialTemplate
      ? (compiled.filledCount || compiled.filledFixedCount || compiled.filledTableCellCount
        ? `已按原始 Word 格式完成填写：写入 ${compiled.filledCount} 个正文小节、${compiled.filledFixedCount} 个固定栏位、${compiled.filledTableCellCount} 个表格单元格。`
        : '已按原始 Word 格式生成文件；本次没有可自动填入的正文或栏位。')
      : 'Word 已导出，请打开文档核对图片、表格和版式。';
    eventBus.emit(projectId, 'export-progress', {
      requestId,
      phase: 'completed',
      progress: 100,
      message: compiledMessage,
      warnings: compiled.warnings,
    });
    await recordLastExportedAt(prisma, projectId, req.log);
    return sendDocx(reply, compiled.buffer, compiled.filename);
  });

  const lookupWordPreview = async (req: FastifyRequest, reply: FastifyReply) => {
    const projectId = String(getProjectId(req));
    const rawFormat = (req.query as { export_format?: string } | undefined)?.export_format;
    let exportFormat: Record<string, unknown> | null = (req.body as ExportWordPayload | undefined)?.export_format || null;
    if (rawFormat) {
      try { exportFormat = JSON.parse(rawFormat) as Record<string, unknown>; }
      catch { return reply.code(400).send({ error: 'Invalid export format', code: 'invalid_export_format' }); }
    }
    const ctx = await loadExportContext(req, { export_format: exportFormat || undefined });
    if ('ok' in ctx && ctx.ok === false) return reply.code(ctx.status).send({ error: ctx.error, code: ctx.code });
    const saved = await loadWordPreview(Number(projectId));
    if (!saved) return reply.code(404).send({ error: '尚未生成 Word 预览', code: 'preview_not_found' });
    if (!isWordPreviewCurrent(saved, (ctx as ExportContext).sourceFingerprint)) {
      return reply.code(409).send({ error: '正文、原稿或排版设置已变化，请重新生成 Word 预览。', code: 'preview_stale', meta: saved.meta });
    }
    return previewPayload(saved.buffer, saved.meta);
  };
  app.get('/export/word/preview', lookupWordPreview);
  app.post('/export/word/preview/lookup', { bodyLimit: 50 * 1024 * 1024 }, lookupWordPreview);

  app.post('/export/word/preview', { bodyLimit: 50 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req as FastifyRequest & { body: unknown }).body as (ExportWordPayload & { force?: boolean }) | undefined;
    const projectId = String(getProjectId(req));
    const ctx = await loadExportContext(req, body);
    if ('ok' in ctx && ctx.ok === false) {
      return reply.code(ctx.status).send({ error: ctx.error, code: ctx.code, incompleteSectionIds: ctx.incompleteSectionIds });
    }
    const existing = await loadWordPreview(Number(projectId));
    if (existing?.meta.hasEdits && !isWordPreviewCurrent(existing, (ctx as ExportContext).sourceFingerprint) && !body?.force) {
      return reply.code(409).send({
        error: '正文、原稿或排版设置已变化，已编辑的 Word 预览已过期；确认重新生成后才会覆盖这些修改。',
        code: 'preview_stale',
        meta: existing.meta,
      });
    }
    if (existing?.meta.hasEdits && isWordPreviewCurrent(existing, (ctx as ExportContext).sourceFingerprint) && !body?.force) {
      return reply.code(409).send({
        error: '已有保存过的预览修改，重新生成将覆盖这些修改。',
        code: 'preview_has_edits',
        meta: existing.meta,
      });
    }
    const compiled = await compileOfficialOrGeneric(req, ctx as ExportContext);
    if (!compiled.ok) {
      return reply.code(compiled.status).send({ error: compiled.error, code: compiled.code, incompleteSectionIds: compiled.incompleteSectionIds });
    }
    const meta = await saveWordPreview(Number(projectId), compiled.buffer, buildPreviewMetaFromStats(compiled.filename, {
      filledCount: compiled.filledCount,
      filledFixedCount: compiled.filledFixedCount,
      filledTableCellCount: compiled.filledTableCellCount,
      preservedFixedCount: compiled.preservedFixedCount,
      unmatchedTitles: compiled.unmatchedTitles,
      unmatchedFixedTitles: compiled.unmatchedFixedTitles,
      unresolvedFixedLabels: compiled.unresolvedFixedLabels,
      warnings: compiled.warnings,
      usedOfficialTemplate: compiled.usedOfficialTemplate,
    }, { hasEdits: false, sourceFingerprint: (ctx as ExportContext).sourceFingerprint }));
    return previewPayload(compiled.buffer, meta);
  });

  app.put('/export/word/preview', { bodyLimit: 20 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const projectId = String(getProjectId(req));
    const saved = await loadWordPreview(Number(projectId));
    if (!saved) return reply.code(404).send({ error: '尚未生成 Word 预览', code: 'preview_not_found' });
    const body = (req as FastifyRequest & { body: unknown }).body as { edits?: Array<Record<string, unknown>> } | undefined;
    const edits = Array.isArray(body?.edits) ? body.edits : [];
    if (!edits.length) return previewPayload(saved.buffer, saved.meta);
    const fills: DocxTemplateFill[] = [];
    for (const raw of edits) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.id || '').trim();
      const kind = raw.kind === 'table-cell' ? 'table-cell' as const : 'paragraph' as const;
      if (!id) continue;
      fills.push({
        anchor: {
          id,
          kind,
          sourceFileHash: String(raw.sourceFileHash || ''),
          expectedText: String(raw.expectedText ?? ''),
          bodyBlockIndex: Number(raw.bodyBlockIndex),
          mode: 'replace',
        },
        value: String(raw.value ?? ''),
      });
    }
    // sourceFileHash comes from the stored compiled docx, not a stale client field name.
    const hash = buildEditableWordDocument(saved.buffer).sourceFileHash;
    for (const fill of fills) {
      if (!fill.anchor.sourceFileHash) fill.anchor.sourceFileHash = hash;
    }
    try {
      const next = patchCompiledDocx(saved.buffer, fills);
      const meta = await saveWordPreview(Number(projectId), next, {
        ...saved.meta,
        hasEdits: true,
        savedAt: new Date().toISOString(),
      });
      return previewPayload(next, meta);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(409).send({ error: `无法保存预览修改：${message}`, code: 'preview_patch_conflict' });
    }
  });

  const sendAttachment = (reply: FastifyReply, buffer: Buffer, filename: string, mime: string) => reply
    .header('Content-Type', mime)
    .header('Content-Disposition', buildContentDisposition(filename))
    .header('Content-Length', String(buffer.length))
    .send(buffer);

  const outlineFromPlan = (technicalPlan: Record<string, any>): unknown[] => (
    technicalPlan.outlineData && typeof technicalPlan.outlineData === 'object'
      && Array.isArray((technicalPlan.outlineData as { outline?: unknown[] }).outline)
      ? (technicalPlan.outlineData as { outline: unknown[] }).outline
      : []
  );

  const loadSectionDiagnosticContext = async (req: FastifyRequest) => {
    const projectId = Number(getProjectId(req));
    const technicalPlan = await technicalPlanStore.loadTechnicalPlan(projectId);
    const outline = outlineFromPlan(technicalPlan as unknown as Record<string, unknown>);
    const sections = technicalPlan.contentGenerationSections as Record<string, { content?: string }> | undefined;
    let typography: import('../bid-document/docxCompiler').OfficialTypographyPalette | undefined;
    try {
      typography = await chooseOfficialTypographyPalette(
        officialTemplateSourceCandidates(technicalPlan as unknown as Record<string, unknown>),
        (sourceId) => technicalPlanStore.readTenderSourceDocx(projectId, sourceId),
      );
    } catch (error) {
      req.log.warn({ err: error, projectId }, '读取正式模板字体失败，小节 Word 将使用默认正文字体');
    }
    return { outline, sections, typography };
  };

  app.get('/export/section-diagnostic/markdown', async (req: FastifyRequest, reply: FastifyReply) => {
    const sectionId = String((req.query as { sectionId?: string } | undefined)?.sectionId || '').trim();
    if (!sectionId) return reply.code(400).send({ error: '请指定要导出的小节', code: 'section_id_required' });
    let context: Awaited<ReturnType<typeof loadSectionDiagnosticContext>>;
    try {
      context = await loadSectionDiagnosticContext(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(503).send({ error: message, code: 'technical_plan_unavailable' });
    }
    const section = findLeafSection(context.outline, context.sections, sectionId);
    if (!section) return reply.code(404).send({ error: '未找到该叶子小节', code: 'section_not_found' });
    if (!section.content.trim()) return reply.code(409).send({ error: '该小节尚无正文，无法导出', code: 'section_empty' });
    return sendAttachment(
      reply,
      rawSectionMarkdownBytes(section.content),
      `${sectionExportBasename(section.id, section.title)}.md`,
      'text/markdown; charset=utf-8',
    );
  });

  app.get('/export/section-diagnostic/word', async (req: FastifyRequest, reply: FastifyReply) => {
    const sectionId = String((req.query as { sectionId?: string } | undefined)?.sectionId || '').trim();
    if (!sectionId) return reply.code(400).send({ error: '请指定要导出的小节', code: 'section_id_required' });
    let context: Awaited<ReturnType<typeof loadSectionDiagnosticContext>>;
    try {
      context = await loadSectionDiagnosticContext(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(503).send({ error: message, code: 'technical_plan_unavailable' });
    }
    const section = findLeafSection(context.outline, context.sections, sectionId);
    if (!section) return reply.code(404).send({ error: '未找到该叶子小节', code: 'section_not_found' });
    if (!section.content.trim()) return reply.code(409).send({ error: '该小节尚无正文，无法导出', code: 'section_empty' });
    let buffer: Buffer;
    try {
      buffer = await compileDiagnosticSectionWord(section, context.typography);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      req.log.error({ err: error, sectionId }, '小节 Word 诊断导出失败');
      return reply.code(500).send({ error: `无法编译该小节 Word：${message}`, code: 'section_word_compile_failed' });
    }
    return sendAttachment(
      reply,
      buffer,
      `${sectionExportBasename(section.id, section.title)}.docx`,
      DOCX_MIME,
    );
  });

  app.get('/export/section-diagnostic/bundle', async (req: FastifyRequest, reply: FastifyReply) => {
    let context: Awaited<ReturnType<typeof loadSectionDiagnosticContext>>;
    try {
      context = await loadSectionDiagnosticContext(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(503).send({ error: message, code: 'technical_plan_unavailable' });
    }
    const generated = collectLeafSections(context.outline, context.sections)
      .filter((section) => section.content.trim());
    if (!generated.length) {
      return reply.code(409).send({ error: '当前没有已生成正文的小节可导出', code: 'no_generated_sections' });
    }
    let buffer: Buffer;
    try {
      buffer = await buildSectionDiagnosticBundle(generated, context.typography);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      req.log.error({ err: error }, '全部小节诊断导出失败');
      return reply.code(500).send({ error: `无法打包已生成小节：${message}`, code: 'section_bundle_compile_failed' });
    }
    return sendAttachment(reply, buffer, '小节诊断导出.zip', 'application/zip');
  });

  await registerInstructionalSlotRoutes(app);
}
