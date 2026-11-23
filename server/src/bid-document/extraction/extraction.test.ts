import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { normalizeAndValidateBidDocumentIR } from '../ir';
import { BidDocumentRepository, BidDocumentRepositoryError, type BidDocumentStorage, type StoredBidDocument, type StoredBidDocumentVersion } from '../repository';
import { adaptBidAnalysisStructure } from './bidAnalysisAdapter';
import { mapBidStructureToIR } from './mapper';
import { mergeBidStructureResults } from './normalizer';
import { extractAndSaveBidDocumentDraft, extractBidStructure, type BidStructureAiService } from './service';
import { validateBidStructureExtractionResult } from './resultValidator';
import type { BidStructureExtractionResult, TenderMarkdownSource } from './types';

const sourceText = await readFile(fileURLToPath(new URL('./fixtures/tender-structure-synthetic.md', import.meta.url)), 'utf8');
const source: TenderMarkdownSource = { sourceId: 'src-tender-001', fileName: 'synthetic-tender.md', content: sourceText, contentHash: 'sha256-test', parserLabel: 'local' };

const quote = {
  split: '商务响应文件与技术响应文件应分别上传；报价文件应作为独立文件上传。',
  business: '商务响应文件必须包含投标函。',
  signature: '投标函应由法定代表人或授权代表签字，并加盖投标人公章。',
  license: '资格证明材料应附营业执照复印件。',
  license2: '还应提交项目负责人资格证书复印件。',
  technical: '技术响应文件应包含项目实施方案。',
  price: '报价文件应包含分项报价表，列明名称、数量、单价和总价。',
};

function evidence(text: string) { return { sourceId: source.sourceId, quote: text, certainty: 'explicit' as const }; }

function extractionResult(): BidStructureExtractionResult {
  return {
    outputMode: 'multiple_documents',
    outputs: [
      { order: 0, label: '商务响应文件', requiredness: 'required', splitRequirement: 'separate', formats: ['docx', 'pdf'], partTitles: ['商务标'], evidence: [evidence(quote.split)] },
      { order: 1, label: '技术响应文件', requiredness: 'required', splitRequirement: 'separate', formats: ['docx', 'pdf'], partTitles: ['技术标'], evidence: [evidence(quote.split)] },
      { order: 2, label: '报价文件', requiredness: 'required', splitRequirement: 'separate', formats: ['docx', 'pdf'], partTitles: ['报价文件'], evidence: [evidence(quote.split)] },
    ],
    parts: [
      { order: 0, title: '商务标', kind: 'business', requiredness: 'required', instructions: '', evidence: [evidence(quote.business)], nodes: [
        { order: 0, title: '投标函', kind: 'fixed_form', requiredness: 'required', instructions: '签字并盖章', evidence: [evidence(quote.business)], fields: [
          { name: '法定代表人或授权代表签字', dataType: 'signature', requiredness: 'required', evidence: [evidence(quote.signature)] },
          { name: '投标人公章', dataType: 'seal', requiredness: 'required', evidence: [evidence(quote.signature)] },
        ], tables: [], children: [] },
        { order: 1, title: '营业执照复印件', kind: 'attachment', requiredness: 'required', instructions: '', evidence: [evidence(quote.license)], fields: [], tables: [], children: [] },
        { order: 2, title: '项目负责人资格证书复印件', kind: 'attachment', requiredness: 'required', instructions: '', evidence: [evidence(quote.license2)], fields: [], tables: [], children: [] },
      ] },
      { order: 1, title: '技术标', kind: 'technical', requiredness: 'required', instructions: '', evidence: [evidence(quote.technical)], nodes: [
        { order: 0, title: '项目实施方案', kind: 'generated_content', requiredness: 'required', instructions: '', evidence: [evidence(quote.technical)], fields: [], tables: [], children: [] },
      ] },
      { order: 2, title: '报价文件', kind: 'price', requiredness: 'required', instructions: '', evidence: [evidence(quote.price)], nodes: [
        { order: 0, title: '分项报价表', kind: 'fixed_table', requiredness: 'required', instructions: '', evidence: [evidence(quote.price)], fields: [], tables: [{ title: '分项报价表', columns: ['名称', '数量', '单价', '总价'], rowRequirement: '列明名称、数量、单价和总价', requiredness: 'required', evidence: [evidence(quote.price)] }], children: [] },
      ] },
    ],
    conflicts: [], unresolvedItems: [],
  };
}

function chunkResponse(stage: string): BidStructureExtractionResult {
  const full = extractionResult();
  if (stage === 'composition') return { ...full, parts: full.parts.map(part => ({ ...part, nodes: [] })) };
  return { outputMode: 'unknown', outputs: [], parts: full.parts, conflicts: [], unresolvedItems: [] };
}

function fakeAi(): BidStructureAiService & { calls: number } {
  return {
    calls: 0,
    getConfig: () => ({ context_length_limit: 10_000 }),
    async collectJsonResponse(request) {
      this.calls += 1;
      const messages = request.messages as Array<{ role: string; content: string }>;
      const user = JSON.parse(messages[1].content) as { stage: string };
      return chunkResponse(user.stage);
    },
  };
}

class MemoryStorage implements BidDocumentStorage {
  documents = new Map<string, StoredBidDocument>();
  versions = new Map<string, StoredBidDocumentVersion[]>();
  private key(projectId: number, documentId: string) { return `${projectId}/${documentId}`; }
  async create(document: StoredBidDocument, version: StoredBidDocumentVersion) {
    const key = this.key(document.projectId, document.documentId);
    if (this.documents.has(key)) throw new Error('duplicate');
    this.documents.set(key, structuredClone(document));
    this.versions.set(key, [structuredClone(version)]);
  }
  async list(projectId: number) { return structuredClone([...this.documents.values()].filter(document => document.projectId === projectId)); }
  async find(projectId: number, documentId: string) {
    const key = this.key(projectId, documentId);
    const document = this.documents.get(key);
    const version = this.versions.get(key)?.find(item => item.version === document?.currentVersion);
    return document && version ? { document: structuredClone(document), current: structuredClone(version) } : null;
  }
  async appendVersion(projectId: number, documentId: string, expectedVersion: number, status: StoredBidDocument['status'], version: StoredBidDocumentVersion, updatedAt: Date) {
    const key = this.key(projectId, documentId);
    const document = this.documents.get(key);
    if (!document || document.currentVersion !== expectedVersion) return false;
    this.versions.get(key)!.push(structuredClone(version));
    document.currentVersion = version.version;
    document.status = status;
    document.updatedAt = updatedAt;
    return true;
  }
  async listVersions(projectId: number, documentId: string) {
    return structuredClone(this.versions.get(this.key(projectId, documentId)) || []);
  }
}

test('bid-analysis adapter reuses fixed-format parts and response requirements without trusting them as citations', () => {
  const tasks = {
    fixedBidDocumentFormat: { status: 'success', content: JSON.stringify({ document_parts: [{ order: 1, title: '投标函', kind: 'authorization', required: 'required', source: '第七章 投标函', fields: [], tables: [] }], attachments: [], global_requirements: ['分册上传'], unresolved_items: [] }) },
    responseFileRequirements: { status: 'success', content: '应分册上传商务文件与技术文件。' },
  };
  const adapted = adaptBidAnalysisStructure(tasks);
  assert.equal(adapted.fixedBidDocumentFormatStatus, 'success');
  assert.equal(adapted.structureHint?.documentParts[0].title, '投标函');
  assert.equal(adapted.responseFileRequirements, '应分册上传商务文件与技术文件。');
  assert.equal(adapted.structureHint?.documentParts[0].sourceHint, '第七章 投标函');
});

test('validates structured model results and rejects malformed or unknown fields', () => {
  const result = extractionResult();
  assert.equal(validateBidStructureExtractionResult(result).ok, true);
  const malformed = structuredClone(result) as any;
  delete malformed.parts[0].title;
  assert.equal(validateBidStructureExtractionResult(malformed).ok, false);
});

test('normalizes out-of-vocabulary node kinds and short quotes into explicit human-review blockers', () => {
  const malformed = extractionResult() as any;
  malformed.parts[0].nodes[0].kind = 'scoring_attachment';
  malformed.parts[0].nodes[0].evidence = [{ ...evidence(quote.business), quote: '表' }];
  const result = validateBidStructureExtractionResult(malformed);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.parts[0].nodes[0].kind, 'unknown');
  assert.equal(result.value.parts[0].nodes[0].evidence.length, 0);
  assert.ok(result.value.unresolvedItems.some(item => item.message.includes('超出支持枚举')));
  assert.ok(result.value.unresolvedItems.some(item => item.message.includes('少于 4 个字符')));
});

test('normalizes string unresolved notes into typed review warnings', () => {
  const malformed = extractionResult() as any;
  malformed.unresolvedItems = ['招标文件递交格式存在一段待确认信息'];
  const result = validateBidStructureExtractionResult(malformed);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.unresolvedItems[0], { message: '招标文件递交格式存在一段待确认信息', severity: 'warning' });
});

test('drops model-only extra node properties and records a blocking review issue', () => {
  const malformed = extractionResult() as any;
  malformed.parts[0].nodes[0].extraModelField = 'untrusted';
  const result = validateBidStructureExtractionResult(malformed);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal('extraModelField' in (result.value.parts[0].nodes[0] as unknown as Record<string, unknown>), false);
  assert.ok(result.value.unresolvedItems.some(item => item.severity === 'error' && item.message.includes('未定义字段')));
});

test('merges repeated sections deterministically and preserves contradictory statements', () => {
  const first = extractionResult();
  const repeated = structuredClone(first);
  repeated.parts[0].requiredness = 'optional';
  repeated.parts[0].evidence = [evidence('商务响应文件可选择提交。')];
  const merged = mergeBidStructureResults([first, repeated]);
  assert.equal(merged.parts.filter(part => part.title === '商务标').length, 1);
  assert.equal(merged.parts[0].requiredness, 'unknown');
  assert.ok(merged.conflicts.some(conflict => conflict.topic.includes('商务标')));
  assert.equal(validateBidStructureExtractionResult(merged).ok, true);
});

test('maps explicit structure to a legal IR with source-file citations and no fabricated table geometry', () => {
  const ir = mapBidStructureToIR({ projectId: 17, result: extractionResult(), sources: [source], now: new Date('2026-11-10T10:00:00.000Z') });
  const validated = normalizeAndValidateBidDocumentIR(ir);
  assert.equal(validated.ok, true, validated.ok ? '' : JSON.stringify(validated.issues));
  assert.equal(ir.status, 'pending_review');
  assert.equal(ir.outputPolicy.outputMode, 'multiple_documents');
  assert.equal(ir.outputPolicy.outputs.length, 3);
  assert.ok(ir.forms.some(form => form.title === '投标函'));
  assert.equal(ir.assets.length, 2);
  assert.ok(ir.nodes.some(node => node.name === '项目实施方案' && node.type === 'generated_content'));
  const fixedTableNode = ir.nodes.find(node => node.name === '分项报价表');
  assert.equal(fixedTableNode?.type, 'fixed_table');
  assert.equal(fixedTableNode?.tableId, undefined);
  assert.equal(ir.tables.length, 0);
  assert.equal(ir.sourceDocuments[0].contentHash, source.contentHash);
  assert.equal(ir.sourceDocuments[0].page, undefined);
  assert.ok(ir.nodes.every(node => node.source?.refs.every(ref => sourceText.includes(ref.quote || '') && typeof ref.lineStart === 'number')));
});

test('unverified model quotes become blocking unresolved items and are not stored as evidence', () => {
  const invalidQuoteResult = extractionResult();
  invalidQuoteResult.parts[0].evidence = [evidence('企业参加常见投标时通常需要提交的投标函')];
  const ir = mapBidStructureToIR({ projectId: 17, result: invalidQuoteResult, sources: [source] });
  assert.equal(ir.parts[0].evidence.refs.length, 0);
  assert.ok(ir.unresolvedItems.some(item => item.message.includes('未能在解析文本中核实')));
});

test('does not infer a common bid letter when extraction returns no such node', () => {
  const noLetter = extractionResult();
  noLetter.parts[0].nodes = noLetter.parts[0].nodes.filter(node => node.title !== '投标函');
  const ir = mapBidStructureToIR({ projectId: 17, result: noLetter, sources: [source] });
  assert.equal(ir.nodes.some(node => node.name === '投标函'), false);
});

test('preserves a non-standard chapter title exactly as found', () => {
  const result = extractionResult();
  result.parts[1].nodes[0].title = '项目实施与保障措施';
  const ir = mapBidStructureToIR({ projectId: 17, result, sources: [source] });
  assert.ok(ir.nodes.some(node => node.name === '项目实施与保障措施'));
});

test('runs composition then node-detail extraction and reuses existing bid-analysis context', async () => {
  const ai = fakeAi();
  const result = await extractBidStructure({
    sources: [source],
    aiService: ai,
    bidAnalysisTasks: {
      fixedBidDocumentFormat: { status: 'success', content: JSON.stringify({ document_parts: [{ title: '商务标' }], attachments: [], global_requirements: [], unresolved_items: [] }) },
      responseFileRequirements: { status: 'success', content: '商务响应文件与技术响应文件应分别上传。' },
    },
  });
  assert.equal(ai.calls, 2);
  assert.ok(result.parts.some(part => part.title === '技术标'));
});

test('skips node-detail extraction when composition found no explicit parts', async () => {
  const ai: BidStructureAiService & { calls: number } = {
    calls: 0,
    getConfig: () => ({ context_length_limit: 10_000 }),
    async collectJsonResponse() {
      this.calls += 1;
      return { outputMode: 'unknown', outputs: [], parts: [], conflicts: [], unresolvedItems: [{ message: '未找到明确的文件拆分要求', severity: 'error' }] };
    },
  };
  const result = await extractBidStructure({ sources: [source], aiService: ai });
  assert.equal(ai.calls, 1);
  assert.equal(result.parts.length, 0);
  assert.ok(result.unresolvedItems.some(item => item.message.includes('文件拆分')));
});

test('rejects AI output that cites a different source file instead of attaching guessed provenance', async () => {
  const result = extractionResult();
  result.outputs[0].evidence = [{ ...result.outputs[0].evidence[0], sourceId: 'another-file' }];
  const ai: BidStructureAiService = {
    getConfig: () => ({ context_length_limit: 10_000 }),
    async collectJsonResponse() { return result; },
  };
  await assert.rejects(() => extractBidStructure({ sources: [source], aiService: ai }), error => error instanceof Error && error.message.includes('sourceId'));
});

test('does not create a Draft when model JSON fails the extraction Schema', async () => {
  const repository = new BidDocumentRepository(new MemoryStorage());
  const ai: BidStructureAiService = {
    getConfig: () => ({ context_length_limit: 10_000 }),
    async collectJsonResponse() { return { outputMode: 'multiple_documents', parts: [{ kind: 'business', requiredness: 'required' }] }; },
  };
  await assert.rejects(() => extractAndSaveBidDocumentDraft({ projectId: 17, sources: [source], aiService: ai, repository }), error => error instanceof Error && error.message.includes('Schema'));
  assert.deepEqual(await repository.list(17), []);
});

test('unknown output split remains pending review and cannot be confirmed', async () => {
  const unknown = extractionResult();
  unknown.outputMode = 'unknown';
  unknown.outputs = [];
  const ir = mapBidStructureToIR({ projectId: 21, result: unknown, sources: [source] });
  assert.equal(ir.outputPolicy.outputMode, 'pending_review');
  assert.ok(ir.outputPolicy.unresolved.length > 0);
  const repository = new BidDocumentRepository(new MemoryStorage());
  const draft = await repository.createDraft({ projectId: 21, ir });
  await assert.rejects(() => repository.confirm(21, draft.documentId, draft.version), error => error instanceof BidDocumentRepositoryError && error.code === 'invalid_ir');
});

test('does not overwrite an existing draft; explicit separate-draft consent creates a new immutable IR', async () => {
  const storage = new MemoryStorage();
  const repository = new BidDocumentRepository(storage);
  const existing = mapBidStructureToIR({ projectId: 17, result: extractionResult(), sources: [source] });
  await repository.createDraft({ projectId: 17, ir: existing });
  await assert.rejects(() => extractAndSaveBidDocumentDraft({ projectId: 17, sources: [source], aiService: fakeAi(), repository }), error => error instanceof Error && error.message.includes('显式选择'));
  const saved = await extractAndSaveBidDocumentDraft({ projectId: 17, sources: [source], aiService: fakeAi(), repository, createSeparateDraft: true });
  assert.equal(saved.version.status, 'draft');
  assert.equal(saved.version.snapshot.status, 'draft');
  assert.equal((await repository.list(17)).length, 2);
  assert.equal((await repository.listVersions(17, existing.documentId)).length, 1);
  const current = await repository.getCurrent(17, saved.version.documentId);
  assert.equal(current.status, 'draft');
  const manuallyConfirmed = await repository.confirm(17, saved.version.documentId, saved.version.version);
  assert.equal(manuallyConfirmed.status, 'confirmed');
  assert.equal(manuallyConfirmed.version, saved.version.version + 1);
});
