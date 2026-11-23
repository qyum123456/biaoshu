import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { Document, Paragraph, Table, TableCell, TableRow, Packer } from 'docx';
import AdmZip from 'adm-zip';
import { BidDocumentRepository } from '../bid-document/repository';
import { inspectDocxTemplate } from '../bid-document/docxCompiler';
import type { BidDocumentStorage, StoredBidDocument, StoredBidDocumentVersion } from '../bid-document/repository';
import { bidDocumentRoutes } from './bid-documents';

function validIr(projectId: number, overrides: Record<string, unknown> = {}) {
  return {
    schema: 'bid-document-ir', schemaVersion: '1.0.0', documentId: `doc-${projectId}`, projectId, version: 1, status: 'draft',
    metadata: { createdAt: '2026-11-10T10:00:00.000Z', updatedAt: '2026-11-10T10:00:00.000Z' },
    sourceDocuments: [],
    outputPolicy: { outputMode: 'single_document', outputs: [{ outputId: 'out-1', fileNamePattern: 'bid.docx', label: 'Bid', partIds: ['part-1'], formats: ['docx'], required: true, order: 0, status: 'pending' }], packagingRules: {}, evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, unresolved: [] },
    parts: [{ partId: 'part-1', type: 'custom', name: 'Bid', order: 0, required: true, nodeIds: ['root'], styleProfileId: 'style-1', outputIds: ['out-1'], evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }],
    nodes: [{ nodeId: 'root', type: 'composite', name: 'Bid', order: 0, childIds: [], partId: 'part-1', generationMode: 'fixed', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'unreviewed', status: 'draft' }],
    forms: [], tables: [], fields: [],
    styleProfiles: [{ styleProfileId: 'style-1', name: 'Default', page: { paperSize: 'a4', orientation: 'portrait', marginsCm: { top: 2, right: 2, bottom: 2, left: 2 }, sectionStart: 'next_page' }, font: { name: 'Arial', sizeHalfPt: 24, color: '000000' }, paragraph: { alignment: 'both' } }],
    assets: [], validationRules: [], unresolvedItems: [], provenance: {}, ...overrides,
  };
}

class MemoryStorage implements BidDocumentStorage {
  private readonly documents = new Map<string, StoredBidDocument>();
  private readonly versions = new Map<string, StoredBidDocumentVersion[]>();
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
    const versions = this.versions.get(key);
    const current = versions?.find(version => version.version === document?.currentVersion);
    return document && current ? { document: structuredClone(document), current: structuredClone(current) } : null;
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
    const versions = this.versions.get(this.key(projectId, documentId));
    return versions ? structuredClone(versions) : null;
  }
}

async function appWithRepository() {
  const app = Fastify();
  const repository = new BidDocumentRepository(new MemoryStorage(), () => new Date('2026-11-10T11:00:00.000Z'));
  app.addHook('onRequest', async request => {
    Object.assign(request, { projectId: Number(request.headers['x-project-id']), user: { id: 12 } });
  });
  await app.register(bidDocumentRoutes, { prefix: '/api', repository });
  return { app, repository };
}

test('project-scoped API creates, reads, edits, versions, and confirms IR snapshots', async t => {
  const { app } = await appWithRepository();
  t.after(() => app.close());
  const headers = { 'x-project-id': '7' };
  const created = await app.inject({ method: 'POST', url: '/api/bid-documents', headers, payload: { ir: validIr(7) } });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().version, 1);

  const editedIr = structuredClone(created.json().snapshot) as any;
  editedIr.metadata.tenderTitle = 'Edited title';
  const edited = await app.inject({ method: 'PUT', url: '/api/bid-documents/doc-7', headers, payload: { expectedVersion: 1, ir: editedIr } });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().version, 2);

  const stale = await app.inject({ method: 'PUT', url: '/api/bid-documents/doc-7', headers, payload: { expectedVersion: 1, ir: editedIr } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, 'version_conflict');

  const confirmed = await app.inject({ method: 'POST', url: '/api/bid-documents/doc-7/confirm', headers, payload: { expectedVersion: 2 } });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json().status, 'confirmed');
  assert.equal(confirmed.json().version, 3);

  const history = await app.inject({ method: 'GET', url: '/api/bid-documents/doc-7/versions', headers });
  assert.deepEqual(history.json().map((version: StoredBidDocumentVersion) => version.version), [1, 2, 3]);
  assert.equal(history.json()[0].snapshot.status, 'draft');
});

test('hides another project document and lists only the scoped project', async t => {
  const { app } = await appWithRepository();
  t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/bid-documents', headers: { 'x-project-id': '7' }, payload: { ir: validIr(7) } });
  const wrongProject = await app.inject({ method: 'GET', url: '/api/bid-documents/doc-7', headers: { 'x-project-id': '8' } });
  assert.equal(wrongProject.statusCode, 404);
  const list = await app.inject({ method: 'GET', url: '/api/bid-documents', headers: { 'x-project-id': '8' } });
  assert.deepEqual(list.json(), []);
});

test('does not confirm an IR with unresolved blocking items', async t => {
  const { app } = await appWithRepository();
  t.after(() => app.close());
  const created = await app.inject({ method: 'POST', url: '/api/bid-documents', headers: { 'x-project-id': '7' }, payload: { ir: validIr(7, { unresolvedItems: [{ id: 'u1', message: 'Review required', severity: 'error', resolved: false }] }) } });
  const response = await app.inject({ method: 'POST', url: '/api/bid-documents/doc-7/confirm', headers: { 'x-project-id': '7' }, payload: { expectedVersion: created.json().version } });
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().code, 'invalid_ir');
});

test('inspects source Word anchors and compiles only the confirmed output range', async t => {
  const sourceFile = await Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph('招标正文'),
    new Paragraph('投标文件格式'),
    new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('投标人名称')] }), new TableCell({ children: [new Paragraph('')] })] })] }),
    new Paragraph('格式范围结束'),
    new Paragraph('非输出内容'),
  ] }] }));
  const inspection = inspectDocxTemplate(sourceFile);
  const fillCell = inspection.anchors.find(anchor => anchor.kind === 'table-cell' && anchor.text === '')!;
  const storage = new MemoryStorage();
  const repository = new BidDocumentRepository(storage, () => new Date('2026-11-10T11:00:00.000Z'));
  const templateIr = validIr(7, {
    fields: [{ fieldId: 'bidder', label: '投标人名称', dataType: 'company', required: true, value: '甲公司', candidates: [], verificationRequired: true, reviewStatus: 'confirmed', emptyPolicy: 'error', validationRuleIds: [], templateAnchor: fillCell }],
    provenance: {
      sourceFiles: [{ sourceId: 'source-1', fileName: 'tender.docx', sourceFileHash: inspection.sourceFileHash }],
      templateScope: { sourceId: 'source-1', sourceFileHash: inspection.sourceFileHash, startBlockId: 'p:1', endBlockId: 'p:2', startBlockIndex: 1, endBlockIndex: 3 },
    },
  });
  const app = Fastify();
  app.addHook('onRequest', async request => Object.assign(request, { projectId: Number(request.headers['x-project-id']), user: { id: 12 } }));
  await app.register(bidDocumentRoutes, { prefix: '/api', repository, readTemplateSource: async () => sourceFile });
  t.after(() => app.close());
  const headers = { 'x-project-id': '7' };
  const created = await app.inject({ method: 'POST', url: '/api/bid-documents', headers, payload: { ir: templateIr } });
  const anchors = await app.inject({ method: 'GET', url: '/api/bid-documents/doc-7/template-anchors', headers });
  assert.equal(anchors.statusCode, 200);
  assert.ok(anchors.json().anchors.some((anchor: { id: string }) => anchor.id === fillCell.id));
  const confirmed = await app.inject({ method: 'POST', url: '/api/bid-documents/doc-7/confirm', headers, payload: { expectedVersion: created.json().version } });
  assert.equal(confirmed.statusCode, 200);
  const compiled = await app.inject({ method: 'POST', url: '/api/bid-documents/doc-7/compile', headers, payload: { outline: [] } });
  assert.equal(compiled.statusCode, 200, compiled.body);
  const compiledXml = new AdmZip(compiled.rawPayload).getEntry('word/document.xml')!.getData().toString('utf8');
  assert.match(compiledXml, /甲公司/);
  assert.doesNotMatch(compiledXml, /招标正文/);
  assert.doesNotMatch(compiledXml, /非输出内容/);
});
