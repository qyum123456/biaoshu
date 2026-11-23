import { Prisma, type PrismaClient } from '@prisma/client';
import { BidDocumentRepositoryError } from './repository';
import type { BidDocumentStorage, StoredBidDocument, StoredBidDocumentVersion } from './repository';

/** Prisma implementation of the project-scoped, immutable IR snapshot store. */
export class PrismaBidDocumentStorage implements BidDocumentStorage {
  constructor(private readonly prisma: PrismaClient) {}

  async create(document: StoredBidDocument, version: StoredBidDocumentVersion): Promise<void> {
    try {
      await this.prisma.$transaction(async tx => {
        await tx.bidDocument.create({
          data: {
            documentId: document.documentId,
            projectId: document.projectId,
            currentVersion: document.currentVersion,
            status: document.status,
            createdBy: document.createdBy,
            createdAt: document.createdAt,
            updatedAt: document.updatedAt,
          },
        });
        await tx.bidDocumentVersion.create({ data: this.versionData(version) });
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
        throw new BidDocumentRepositoryError('Bid document already exists', 'already_exists');
      }
      throw error;
    }
  }

  async find(projectId: number, documentId: string) {
    const document = await this.prisma.bidDocument.findFirst({ where: { projectId, documentId } });
    if (!document) return null;
    const current = await this.prisma.bidDocumentVersion.findUnique({
      where: { documentId_version: { documentId, version: document.currentVersion } },
    });
    if (!current) return null;
    return { document: this.mapDocument(document), current: this.mapVersion(current) };
  }

  async list(projectId: number): Promise<StoredBidDocument[]> {
    const rows = await this.prisma.bidDocument.findMany({ where: { projectId }, orderBy: { updatedAt: 'desc' } });
    return rows.map(row => this.mapDocument(row));
  }

  async appendVersion(
    projectId: number,
    documentId: string,
    expectedCurrentVersion: number,
    documentStatus: StoredBidDocument['status'],
    version: StoredBidDocumentVersion,
    updatedAt: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async tx => {
      const updated = await tx.bidDocument.updateMany({
        where: { projectId, documentId, currentVersion: expectedCurrentVersion },
        data: { currentVersion: version.version, status: documentStatus, updatedAt },
      });
      if (updated.count !== 1) return false;
      await tx.bidDocumentVersion.create({ data: this.versionData(version) });
      return true;
    });
  }

  async listVersions(projectId: number, documentId: string): Promise<StoredBidDocumentVersion[] | null> {
    const document = await this.prisma.bidDocument.findFirst({ where: { projectId, documentId }, select: { documentId: true } });
    if (!document) return null;
    const versions = await this.prisma.bidDocumentVersion.findMany({ where: { documentId }, orderBy: { version: 'asc' } });
    return versions.map(version => this.mapVersion(version));
  }

  private versionData(version: StoredBidDocumentVersion): Prisma.BidDocumentVersionUncheckedCreateInput {
    return {
      id: `bdv_${version.documentId}_${version.version}`,
      documentId: version.documentId,
      version: version.version,
      schemaVersion: version.schemaVersion,
      status: version.status,
      snapshot: version.snapshot as unknown as Prisma.InputJsonValue,
      createdBy: version.createdBy,
      createdAt: version.createdAt,
    };
  }

  private mapDocument(row: { documentId: string; projectId: number; currentVersion: number; status: string; createdBy: number | null; createdAt: Date; updatedAt: Date }): StoredBidDocument {
    return {
      documentId: row.documentId,
      projectId: row.projectId,
      currentVersion: row.currentVersion,
      status: row.status as StoredBidDocument['status'],
      createdBy: row.createdBy ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapVersion(row: { documentId: string; version: number; schemaVersion: string; status: string; snapshot: Prisma.JsonValue; createdBy: number | null; createdAt: Date }): StoredBidDocumentVersion {
    return {
      documentId: row.documentId,
      version: row.version,
      schemaVersion: row.schemaVersion,
      status: row.status as StoredBidDocumentVersion['status'],
      snapshot: row.snapshot as unknown as StoredBidDocumentVersion['snapshot'],
      createdBy: row.createdBy ?? undefined,
      createdAt: row.createdAt,
    };
  }
}
