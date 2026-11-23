import assert from 'node:assert/strict';
import test from 'node:test';
import { BidDocumentRepository, BidDocumentRepositoryError } from './repository';
import type { BidDocumentStorage, StoredBidDocument, StoredBidDocumentVersion } from './repository';

function ir(overrides: Record<string, unknown> = {}) {
  return {
    schema: 'bid-document-ir', schemaVersion: '1.0.0', documentId: 'doc-a', projectId: 7, version: 1, status: 'draft',
    metadata: { createdAt: '2026-11-10T10:00:00.000Z', updatedAt: '2026-11-10T10:00:00.000Z' },
    sourceDocuments: [],
    outputPolicy: { outputMode: 'single_document', outputs: [], packagingRules: {}, evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, unresolved: [] },
    parts: [], nodes: [], forms: [], tables: [], fields: [], styleProfiles: [], assets: [], validationRules: [], unresolvedItems: [], provenance: {},
    ...overrides,
  };
}

function confirmableIr(overrides: Record<string, unknown> = {}) {
  const source = ir();
  return {
    ...source,
    outputPolicy: { ...source.outputPolicy, outputs: [{ outputId: 'out-1', fileNamePattern: 'bid.docx', label: 'Bid', partIds: ['part-1'], formats: ['docx'], required: true, order: 0, status: 'pending' }] },
    parts: [{ partId: 'part-1', type: 'custom', name: 'Bid', order: 0, required: true, nodeIds: ['root'], styleProfileId: 'style-1', outputIds: ['out-1'], evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }],
    nodes: [{ nodeId: 'root', type: 'composite', name: 'Bid', order: 0, childIds: [], partId: 'part-1', generationMode: 'fixed', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'unreviewed', status: 'draft' }],
    styleProfiles: [{ styleProfileId: 'style-1', name: 'Default', page: { paperSize: 'a4', orientation: 'portrait', marginsCm: { top: 2, right: 2, bottom: 2, left: 2 }, sectionStart: 'next_page' }, font: { name: 'Arial', sizeHalfPt: 24, color: '000000' }, paragraph: { alignment: 'both' } }],
    ...overrides,
  };
}

class MemoryStorage implements BidDocumentStorage {
  documents = new Map<string, StoredBidDocument>();
  versions = new Map<string, StoredBidDocumentVersion[]>();
  key(projectId: number, documentId: string) { return `${projectId}/${documentId}`; }
  async create(document: StoredBidDocument, version: StoredBidDocumentVersion) {
    const key = this.key(document.projectId, document.documentId);
    if (this.documents.has(key)) throw new BidDocumentRepositoryError('exists', 'already_exists');
    this.documents.set(key, structuredClone(document));
    this.versions.set(key, [structuredClone(version)]);
  }
  async list(projectId: number) {
    return structuredClone([...this.documents.values()].filter(item => item.projectId === projectId));
  }
  async find(projectId: number, documentId: string) {
    const key = this.key(projectId, documentId);
    const document = this.documents.get(key);
    const list = this.versions.get(key);
    if (!document || !list) return null;
    const current = list.find(item => item.version === document.currentVersion);
    return current ? { document: structuredClone(document), current: structuredClone(current) } : null;
  }
  async appendVersion(projectId: number, documentId: string, expectedCurrentVersion: number, status: StoredBidDocument['status'], version: StoredBidDocumentVersion, updatedAt: Date) {
    const key = this.key(projectId, documentId);
    const document = this.documents.get(key);
    if (!document || document.currentVersion !== expectedCurrentVersion) return false;
    this.versions.get(key)!.push(structuredClone(version));
    document.currentVersion = version.version;
    document.status = status;
    document.updatedAt = updatedAt;
    return true;
  }
  async listVersions(projectId: number, documentId: string) {
    const key = this.key(projectId, documentId);
    const versions = this.versions.get(key);
    return versions ? structuredClone(versions) : null;
  }
}

test('creates immutable IR snapshots and appends edits without replacing prior versions', async () => {
  const storage = new MemoryStorage();
  const repo = new BidDocumentRepository(storage, () => new Date('2026-11-10T11:00:00.000Z'));
  const first = await repo.createDraft({ projectId: 7, createdBy: 4, ir: ir() });
  assert.equal(first.version, 1);
  const editedInput = structuredClone(first.snapshot) as any;
  editedInput.metadata.projectName = 'Edited name';
  const second = await repo.saveDraft(7, 'doc-a', 1, editedInput, 4);
  assert.equal(second.version, 2);
  assert.equal(second.snapshot.metadata.projectName, 'Edited name');
  const versions = await repo.listVersions(7, 'doc-a');
  assert.deepEqual(versions.map(item => item.version), [1, 2]);
  assert.equal(versions[0].snapshot.metadata.projectName, undefined);
});

test('requires a matching project scope for reads and writes', async () => {
  const repo = new BidDocumentRepository(new MemoryStorage());
  await repo.createDraft({ projectId: 7, ir: ir() });
  await assert.rejects(() => repo.getCurrent(8, 'doc-a'), error => error instanceof BidDocumentRepositoryError && error.code === 'not_found');
  await assert.rejects(() => repo.saveDraft(8, 'doc-a', 1, ir({ projectId: 8 })), error => error instanceof BidDocumentRepositoryError && error.code === 'not_found');
});

test('rejects stale writes with optimistic version checks', async () => {
  const repo = new BidDocumentRepository(new MemoryStorage());
  const first = await repo.createDraft({ projectId: 7, ir: ir() });
  await repo.saveDraft(7, 'doc-a', 1, first.snapshot);
  await assert.rejects(() => repo.saveDraft(7, 'doc-a', 1, first.snapshot), error => error instanceof BidDocumentRepositoryError && error.code === 'version_conflict');
});

test('confirmation appends a confirmed version and rejects unresolved blocking items', async () => {
  const repo = new BidDocumentRepository(new MemoryStorage());
  const first = await repo.createDraft({ projectId: 7, ir: confirmableIr() });
  const confirmed = await repo.confirm(7, 'doc-a', first.version, 4);
  assert.equal(confirmed.version, 2);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal((await repo.listVersions(7, 'doc-a')).length, 2);

  const blockedRepo = new BidDocumentRepository(new MemoryStorage());
  const blocked = await blockedRepo.createDraft({ projectId: 7, ir: confirmableIr({ unresolvedItems: [{ id: 'u1', message: 'Need review', severity: 'error', resolved: false }] }) });
  await assert.rejects(() => blockedRepo.confirm(7, 'doc-a', blocked.version), error => error instanceof BidDocumentRepositoryError && error.code === 'invalid_ir');
});
