import { normalizeAndValidateBidDocumentIR } from './ir';
import type { BidDocumentIR, BidDocumentStatus, BidDocumentValidationIssue } from './types';

export interface StoredBidDocumentVersion {
  documentId: string;
  version: number;
  schemaVersion: string;
  status: BidDocumentStatus;
  snapshot: BidDocumentIR;
  createdBy?: number;
  createdAt: Date;
}

export interface StoredBidDocument {
  documentId: string;
  projectId: number;
  currentVersion: number;
  status: BidDocumentStatus;
  createdBy?: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Persistence boundary for immutable IR snapshots. appendVersion must commit
 * the new snapshot and currentVersion update atomically, with compare-and-swap
 * semantics on expectedCurrentVersion.
 */
export interface BidDocumentStorage {
  create(document: StoredBidDocument, version: StoredBidDocumentVersion): Promise<void>;
  list(projectId: number): Promise<StoredBidDocument[]>;
  find(projectId: number, documentId: string): Promise<{ document: StoredBidDocument; current: StoredBidDocumentVersion } | null>;
  appendVersion(
    projectId: number,
    documentId: string,
    expectedCurrentVersion: number,
    documentStatus: BidDocumentStatus,
    version: StoredBidDocumentVersion,
    updatedAt: Date,
  ): Promise<boolean>;
  listVersions(projectId: number, documentId: string): Promise<StoredBidDocumentVersion[] | null>;
}

export class BidDocumentRepositoryError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'already_exists' | 'version_conflict' | 'invalid_ir' | 'invalid_transition',
    readonly issues?: BidDocumentValidationIssue[],
  ) {
    super(message);
    this.name = 'BidDocumentRepositoryError';
  }
}

export interface CreateDraftInput {
  projectId: number;
  createdBy?: number;
  ir: unknown;
}

export class BidDocumentRepository {
  constructor(
    private readonly storage: BidDocumentStorage,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async createDraft(input: CreateDraftInput): Promise<StoredBidDocumentVersion> {
    const now = this.clock();
    const ir = this.prepare(input.ir, input.projectId, 1, 'draft', now);
    const document: StoredBidDocument = {
      documentId: ir.documentId,
      projectId: input.projectId,
      currentVersion: 1,
      status: 'draft',
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    const version = this.versionRecord(ir, input.createdBy, now);
    await this.storage.create(document, version);
    return version;
  }

  async getCurrent(projectId: number, documentId: string): Promise<StoredBidDocumentVersion> {
    const found = await this.storage.find(projectId, documentId);
    if (!found) throw new BidDocumentRepositoryError('Bid document not found', 'not_found');
    return found.current;
  }

  async list(projectId: number): Promise<StoredBidDocument[]> {
    return this.storage.list(projectId);
  }

  async listVersions(projectId: number, documentId: string): Promise<StoredBidDocumentVersion[]> {
    const versions = await this.storage.listVersions(projectId, documentId);
    if (!versions) throw new BidDocumentRepositoryError('Bid document not found', 'not_found');
    return versions;
  }

  async saveDraft(
    projectId: number,
    documentId: string,
    expectedCurrentVersion: number,
    input: unknown,
    updatedBy?: number,
  ): Promise<StoredBidDocumentVersion> {
    const found = await this.storage.find(projectId, documentId);
    if (!found) throw new BidDocumentRepositoryError('Bid document not found', 'not_found');
    if (found.document.currentVersion !== expectedCurrentVersion) {
      throw new BidDocumentRepositoryError('Bid document changed since it was loaded', 'version_conflict');
    }
    const now = this.clock();
    const ir = this.prepare(input, projectId, expectedCurrentVersion + 1, 'draft', now, documentId);
    return this.append(found, expectedCurrentVersion, ir, updatedBy, now, 'draft');
  }

  async confirm(
    projectId: number,
    documentId: string,
    expectedCurrentVersion: number,
    confirmedBy?: number,
  ): Promise<StoredBidDocumentVersion> {
    const found = await this.storage.find(projectId, documentId);
    if (!found) throw new BidDocumentRepositoryError('Bid document not found', 'not_found');
    if (found.document.currentVersion !== expectedCurrentVersion) {
      throw new BidDocumentRepositoryError('Bid document changed since it was loaded', 'version_conflict');
    }
    if (found.current.status === 'confirmed' || found.current.status === 'compiling' || found.current.status === 'compiled' || found.current.status === 'validating' || found.current.status === 'valid') {
      throw new BidDocumentRepositoryError(`Cannot confirm a document in ${found.current.status} state`, 'invalid_transition');
    }
    const now = this.clock();
    const ir = this.prepare(found.current.snapshot, projectId, expectedCurrentVersion + 1, 'confirmed', now, documentId);
    return this.append(found, expectedCurrentVersion, ir, confirmedBy, now, 'confirmed');
  }

  private async append(
    found: { document: StoredBidDocument; current: StoredBidDocumentVersion },
    expectedCurrentVersion: number,
    ir: BidDocumentIR,
    actorId: number | undefined,
    now: Date,
    status: BidDocumentStatus,
  ): Promise<StoredBidDocumentVersion> {
    const version = this.versionRecord(ir, actorId, now);
    const appended = await this.storage.appendVersion(
      found.document.projectId,
      found.document.documentId,
      expectedCurrentVersion,
      status,
      version,
      now,
    );
    if (!appended) throw new BidDocumentRepositoryError('Bid document changed since it was loaded', 'version_conflict');
    return version;
  }

  private prepare(
    input: unknown,
    projectId: number,
    version: number,
    status: BidDocumentStatus,
    now: Date,
    expectedDocumentId?: string,
  ): BidDocumentIR {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BidDocumentRepositoryError('BidDocumentIR must be an object', 'invalid_ir');
    }
    const candidate = structuredClone(input) as Record<string, unknown>;
    if (candidate.projectId !== projectId || (expectedDocumentId && candidate.documentId !== expectedDocumentId)) {
      throw new BidDocumentRepositoryError('BidDocumentIR identity does not match the requested project/document', 'invalid_ir');
    }
    candidate.version = version;
    candidate.status = status;
    const metadata = candidate.metadata as Record<string, unknown> | undefined;
    if (metadata) {
      if (!metadata.createdAt && version === 1) metadata.createdAt = now.toISOString();
      metadata.updatedAt = now.toISOString();
    }
    const result = normalizeAndValidateBidDocumentIR(candidate);
    if (!result.ok) throw new BidDocumentRepositoryError('BidDocumentIR failed validation', 'invalid_ir', result.issues);
    return result.value;
  }

  private versionRecord(ir: BidDocumentIR, createdBy: number | undefined, now: Date): StoredBidDocumentVersion {
    return {
      documentId: ir.documentId,
      version: ir.version,
      schemaVersion: ir.schemaVersion,
      status: ir.status,
      snapshot: structuredClone(ir),
      createdBy,
      createdAt: now,
    };
  }
}
