import { randomUUID } from 'node:crypto';
import { splitUserTextByContextLimit } from '../../document/userTextSplitter';
import { adaptBidAnalysisStructure } from './bidAnalysisAdapter';
import { normalizeAndValidateBidDocumentIR } from '../ir';
import { BidDocumentRepository, BidDocumentRepositoryError, type StoredBidDocumentVersion } from '../repository';
import { mapBidStructureToIR } from './mapper';
import { mergeBidStructureResults } from './normalizer';
import { buildCompositionPrompt, buildNodeDetailPrompt } from './prompts';
import { validateBidStructureExtractionResult } from './resultValidator';
import type { BidStructureExtractionResult, TenderMarkdownSource } from './types';

export interface BidStructureAiService {
  collectJsonResponse(request: Record<string, unknown>): Promise<unknown>;
  getConfig?(): Record<string, unknown>;
}

export interface BidStructureExtractionInput {
  projectId: number;
  createdBy?: number;
  sources: TenderMarkdownSource[];
  bidAnalysisTasks?: Record<string, unknown>;
  aiService: BidStructureAiService;
  repository: BidDocumentRepository;
  createSeparateDraft?: boolean;
  onProgress?: (message: string, progress: number) => void | Promise<void>;
  clock?: () => Date;
}

export class BidStructureExtractionError extends Error {
  constructor(message: string, readonly code: 'no_source' | 'existing_document' | 'ai_schema_invalid' | 'evidence_scope_invalid' | 'ir_invalid') {
    super(message);
    this.name = 'BidStructureExtractionError';
  }
}

function priorText(tasks: Record<string, unknown> | undefined, taskId: string): string | undefined {
  const item = tasks?.[taskId];
  if (!item || typeof item !== 'object') return undefined;
  const row = item as Record<string, unknown>;
  if (row.status !== 'success' || typeof row.content !== 'string') return undefined;
  return row.content.slice(0, 16_000);
}

function ensureEvidenceScope(result: BidStructureExtractionResult, sourceId: string): void {
  const evidenceIds: string[] = [];
  for (const output of result.outputs) evidenceIds.push(...output.evidence.map(item => item.sourceId));
  for (const part of result.parts) {
    evidenceIds.push(...part.evidence.map(item => item.sourceId));
    for (const node of part.nodes) collectNodeEvidenceIds(node, evidenceIds);
  }
  for (const conflict of result.conflicts) evidenceIds.push(...conflict.statements.map(item => item.sourceId));
  for (const unresolved of result.unresolvedItems) if (unresolved.evidence) evidenceIds.push(unresolved.evidence.sourceId);
  if (evidenceIds.some(id => id !== sourceId)) {
    throw new BidStructureExtractionError(`模型返回了当前文件片段之外的 sourceId (${sourceId})`, 'evidence_scope_invalid');
  }
}

function collectNodeEvidenceIds(node: import('./types').ExtractedNode, into: string[]): void {
  into.push(...node.evidence.map(item => item.sourceId));
  for (const field of node.fields) into.push(...field.evidence.map(item => item.sourceId));
  for (const table of node.tables) into.push(...table.evidence.map(item => item.sourceId));
  for (const child of node.children) collectNodeEvidenceIds(child, into);
}

async function extractChunk(
  aiService: BidStructureAiService,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  label: string,
): Promise<BidStructureExtractionResult> {
  const response = await aiService.collectJsonResponse({
    messages,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    logTitle: label,
    progressLabel: label,
  });
  const parsed = typeof response === 'string'
    ? (() => { try { return JSON.parse(response) as unknown; } catch { return null; } })()
    : response;
  const validated = validateBidStructureExtractionResult(parsed);
  if (!validated.ok) {
    throw new BidStructureExtractionError(`${label} 结果不符合结构提取 Schema：${validated.issues.map(item => `${item.path} ${item.message}`).join('; ')}`, 'ai_schema_invalid');
  }
  return validated.value;
}

export async function extractBidStructure(args: {
  sources: TenderMarkdownSource[];
  bidAnalysisTasks?: Record<string, unknown>;
  aiService: BidStructureAiService;
  onProgress?: (message: string, progress: number) => void | Promise<void>;
}): Promise<BidStructureExtractionResult> {
  const sources = args.sources.filter(source => source.content.trim());
  if (!sources.length) throw new BidStructureExtractionError('没有可读取的招标文件解析文本', 'no_source');
  const aiConfig = args.aiService.getConfig?.() || {};
  const bidAnalysisContext = adaptBidAnalysisStructure(args.bidAnalysisTasks);
  const fixed = bidAnalysisContext.structureHint
    ? JSON.stringify(bidAnalysisContext.structureHint).slice(0, 16_000)
    : priorText(args.bidAnalysisTasks, 'fixedBidDocumentFormat');
  const responseRequirements = bidAnalysisContext.responseFileRequirements;

  const sourceChunks = sources.flatMap(source => {
    const chunks = splitUserTextByContextLimit(source.content, aiConfig, { limitRatio: 0.25 });
    return chunks.map((content, index) => ({ source, content, index, count: chunks.length }));
  });
  const compositionResults: BidStructureExtractionResult[] = [];
  for (let index = 0; index < sourceChunks.length; index += 1) {
    const item = sourceChunks[index];
    const result = await extractChunk(args.aiService, buildCompositionPrompt({
      source: item.source,
      chunk: item.content,
      chunkIndex: item.index,
      chunkCount: item.count,
      priorFixedFormat: fixed,
      priorResponseRequirements: responseRequirements,
    }), `投标文件组成识别 ${index + 1}/${sourceChunks.length}`);
    ensureEvidenceScope(result, item.source.sourceId);
    compositionResults.push(result);
    await args.onProgress?.(`已完成文件组成识别 ${index + 1}/${sourceChunks.length}`, 10 + Math.round((index + 1) / sourceChunks.length * 35));
  }
  const composition = mergeBidStructureResults(compositionResults);
  if (!composition.parts.length) return composition;

  const detailResults: BidStructureExtractionResult[] = [];
  const candidates = composition.parts.map(part => ({ title: part.title, kind: part.kind, requiredness: part.requiredness, order: part.order }));
  for (let index = 0; index < sourceChunks.length; index += 1) {
    const item = sourceChunks[index];
    const detail = await extractChunk(args.aiService, buildNodeDetailPrompt({
      source: item.source,
      chunk: item.content,
      chunkIndex: item.index,
      chunkCount: item.count,
      candidates,
      priorFixedFormat: fixed,
    }), `投标文件节点细化 ${index + 1}/${sourceChunks.length}`);
    ensureEvidenceScope(detail, item.source.sourceId);
    const candidateKeys = new Set(candidates.map(candidate => candidate.title.trim().toLocaleLowerCase()));
    if (detail.parts.some(part => !candidateKeys.has(part.title.trim().toLocaleLowerCase()))) {
      throw new BidStructureExtractionError('节点细化阶段返回了未在第一阶段识别的顶层部分', 'ai_schema_invalid');
    }
    detailResults.push(detail);
    await args.onProgress?.(`已完成节点细化 ${index + 1}/${sourceChunks.length}`, 45 + Math.round((index + 1) / sourceChunks.length * 45));
  }
  return mergeBidStructureResults([composition, ...detailResults]);
}

export async function extractAndSaveBidDocumentDraft(input: BidStructureExtractionInput): Promise<{
  result: BidStructureExtractionResult;
  version: StoredBidDocumentVersion;
}> {
  const active = await input.repository.list(input.projectId);
  if (active.length && !input.createSeparateDraft) {
    throw new BidStructureExtractionError('该项目已有 BidDocument 草稿或确认版本。为避免静默覆盖，请显式选择“创建独立草稿”后重试。', 'existing_document');
  }
  const result = await extractBidStructure({
    sources: input.sources,
    bidAnalysisTasks: input.bidAnalysisTasks,
    aiService: input.aiService,
    onProgress: input.onProgress,
  });
  const now = input.clock?.() || new Date();
  const ir = mapBidStructureToIR({
    projectId: input.projectId,
    documentId: `bd-${randomUUID()}`,
    result,
    sources: input.sources,
    createdBy: input.createdBy,
    extractionRunId: randomUUID(),
    now,
  });
  const validated = normalizeAndValidateBidDocumentIR(ir);
  if (!validated.ok) {
    throw new BidStructureExtractionError(`生成的 BidDocumentIR 未通过校验：${validated.issues.map(issue => `${issue.path || '/'} ${issue.message}`).join('; ')}`, 'ir_invalid');
  }
  const version = await input.repository.createDraft({ projectId: input.projectId, createdBy: input.createdBy, ir: validated.value });
  await input.onProgress?.('原始 Word 模板结构已保存，后续目录和导出将沿用该格式', 100);
  return { result, version };
}

export { BidDocumentRepositoryError };
