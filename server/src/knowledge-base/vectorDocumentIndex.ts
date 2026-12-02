// 每份知识库文档的向量索引状态。解析成功与向量是否建好相互独立；失败只记录原因，不阻断入库。
import type { PrismaClient } from '@prisma/client';

export interface VectorIndexReportLike {
  ok: boolean;
  indexed: number;
  skipped: number;
  failed: number;
  deleted?: number;
  modelName?: string;
  message?: string;
}

export type DocumentVectorIndexStatus = 'idle' | 'success' | 'partial' | 'failed' | 'skipped';

export interface KnowledgeDocumentVectorIndex {
  documentId: string;
  status: DocumentVectorIndexStatus;
  indexedCount: number;
  skippedCount: number;
  failedCount: number;
  deletedCount: number;
  modelName: string;
  lastSuccessAt: string | null;
  lastFailedAt: string | null;
  lastAttemptAt: string | null;
  error: string;
  message: string;
}

export interface KnowledgeDocumentVectorIndexRow extends KnowledgeDocumentVectorIndex {
  folderId: string;
  folderName: string;
  folderKind?: string;
  fileName: string;
  parseStatus: string;
  itemCount: number;
}

export interface DocumentVectorIndexPatch {
  status: DocumentVectorIndexStatus;
  indexedCount: number;
  skippedCount: number;
  failedCount: number;
  deletedCount: number;
  modelName: string;
  lastSuccessAt: Date | null;
  lastFailedAt: Date | null;
  lastAttemptAt: Date;
  error: string;
  message: string;
}

const KNOWN_MISSING_CODES = new Set(['42P01', '0A000', '58P01', '42704']);

function prismaCode(error: unknown): string {
  const anyErr = error as { code?: string; meta?: { code?: string }; message?: string };
  const fromMeta = String(anyErr?.meta?.code || anyErr?.code || '');
  if (fromMeta) return fromMeta;
  const message = String(anyErr?.message || error || '');
  const match = message.match(/Code:\s*`?([0-9A-Z]+)`?/i);
  return match?.[1] || '';
}

function isMissingTable(error: unknown): boolean {
  const code = prismaCode(error);
  if (KNOWN_MISSING_CODES.has(code)) return true;
  const message = String((error as Error)?.message || error || '');
  return /relation ["']knowledge_document_vector_index["'] does not exist/i.test(message);
}

function isMissingFolderKindColumn(error: unknown): boolean {
  const code = prismaCode(error);
  if (code === '42703') return true;
  const message = String((error as Error)?.message || error || '');
  return /column f.kind does not exist/i.test(message) || /column "kind" does not exist/i.test(message);
}

async function raw(prisma: PrismaClient, sql: string, ...values: unknown[]): Promise<any> {
  return (prisma as any).$queryRawUnsafe(sql, ...values);
}

async function exec(prisma: PrismaClient, sql: string, ...values: unknown[]): Promise<any> {
  return (prisma as any).$executeRawUnsafe(sql, ...values);
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

export function documentVectorIndexPatchFromReport(
  report: VectorIndexReportLike,
  at: Date = new Date(),
): DocumentVectorIndexPatch {
  const indexed = Math.max(0, Number(report.indexed || 0));
  const skipped = Math.max(0, Number(report.skipped || 0));
  const failed = Math.max(0, Number(report.failed || 0));
  const deleted = Math.max(0, Number(report.deleted || 0));
  const message = String(report.message || '').trim();
  let status: DocumentVectorIndexStatus;
  let error = '';
  let lastSuccessAt: Date | null = null;
  let lastFailedAt: Date | null = null;

  if (!report.ok && indexed === 0) {
    status = 'failed';
    error = message || '向量索引失败';
    lastFailedAt = at;
  } else if (failed > 0 || !report.ok) {
    status = 'partial';
    error = message || `有 ${failed} 条索引失败`;
    lastFailedAt = at;
    if (indexed > 0 || skipped > 0) lastSuccessAt = at;
  } else if (indexed === 0 && skipped === 0) {
    status = 'skipped';
    error = '';
  } else {
    status = 'success';
    error = '';
    lastSuccessAt = at;
  }

  return {
    status,
    indexedCount: indexed,
    skippedCount: skipped,
    failedCount: failed,
    deletedCount: deleted,
    modelName: String(report.modelName || ''),
    lastSuccessAt,
    lastFailedAt,
    lastAttemptAt: at,
    error,
    message,
  };
}

export async function upsertKnowledgeDocumentVectorIndex(
  prisma: PrismaClient,
  documentId: string,
  report: VectorIndexReportLike,
  at: Date = new Date(),
): Promise<DocumentVectorIndexPatch | null> {
  const id = String(documentId || '').trim();
  if (!id) return null;
  const patch = documentVectorIndexPatchFromReport(report, at);
  try {
    await exec(
      prisma,
      `INSERT INTO knowledge_document_vector_index
        (document_id, status, indexed_count, skipped_count, failed_count, deleted_count,
         model_name, last_success_at, last_failed_at, last_attempt_at, error, message, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CURRENT_TIMESTAMP)
       ON CONFLICT (document_id) DO UPDATE SET
         status = EXCLUDED.status,
         indexed_count = EXCLUDED.indexed_count,
         skipped_count = EXCLUDED.skipped_count,
         failed_count = EXCLUDED.failed_count,
         deleted_count = EXCLUDED.deleted_count,
         model_name = EXCLUDED.model_name,
         last_success_at = COALESCE(EXCLUDED.last_success_at, knowledge_document_vector_index.last_success_at),
         last_failed_at = COALESCE(EXCLUDED.last_failed_at, knowledge_document_vector_index.last_failed_at),
         last_attempt_at = EXCLUDED.last_attempt_at,
         error = EXCLUDED.error,
         message = EXCLUDED.message,
         updated_at = CURRENT_TIMESTAMP`,
      id,
      patch.status,
      patch.indexedCount,
      patch.skippedCount,
      patch.failedCount,
      patch.deletedCount,
      patch.modelName,
      patch.lastSuccessAt,
      patch.lastFailedAt,
      patch.lastAttemptAt,
      patch.error,
      patch.message,
    );
    return patch;
  } catch (error) {
    if (isMissingTable(error)) return patch;
    throw error;
  }
}

export async function recordKnowledgeDocumentVectorIndexFailure(
  prisma: PrismaClient,
  documentId: string,
  reason: unknown,
  at: Date = new Date(),
): Promise<DocumentVectorIndexPatch | null> {
  const message = reason instanceof Error ? reason.message : String(reason || '向量索引失败');
  return upsertKnowledgeDocumentVectorIndex(prisma, documentId, {
    ok: false,
    indexed: 0,
    skipped: 0,
    failed: 0,
    deleted: 0,
    modelName: '',
    message: message || '向量索引失败',
  }, at);
}

export async function deleteKnowledgeDocumentVectorIndex(
  prisma: PrismaClient,
  documentId: string,
): Promise<void> {
  try {
    await exec(prisma, 'DELETE FROM knowledge_document_vector_index WHERE document_id = $1', documentId);
  } catch (error) {
    if (isMissingTable(error)) return;
    throw error;
  }
}

function mapIndexRow(row: any, fallbackId = ''): KnowledgeDocumentVectorIndex {
  return {
    documentId: String(row?.document_id || row?.documentId || fallbackId || ''),
    status: (String(row?.status || 'idle') as DocumentVectorIndexStatus) || 'idle',
    indexedCount: Number(row?.indexed_count || row?.indexedCount || 0),
    skippedCount: Number(row?.skipped_count || row?.skippedCount || 0),
    failedCount: Number(row?.failed_count || row?.failedCount || 0),
    deletedCount: Number(row?.deleted_count || row?.deletedCount || 0),
    modelName: String(row?.model_name || row?.modelName || ''),
    lastSuccessAt: toIso(row?.last_success_at || row?.lastSuccessAt),
    lastFailedAt: toIso(row?.last_failed_at || row?.lastFailedAt),
    lastAttemptAt: toIso(row?.last_attempt_at || row?.lastAttemptAt),
    error: String(row?.error || ''),
    message: String(row?.message || ''),
  };
}

export function mergeVectorIndexWithEmbeddingCount(
  row: KnowledgeDocumentVectorIndexRow,
  embedding?: { indexedCount?: number; modelName?: string; lastSuccessAt?: string | null } | null,
): KnowledgeDocumentVectorIndexRow {
  const embeddingCount = Math.max(0, Number(embedding?.indexedCount || 0));
  if (embeddingCount <= 0) {
    if (!row.status || row.status === 'idle') {
      return {
        ...row,
        status: 'idle',
        indexedCount: 0,
        skippedCount: row.skippedCount || 0,
        failedCount: row.failedCount || 0,
      };
    }
    return row;
  }
  const storedIndexed = Math.max(0, Number(row.indexedCount || 0));
  const stale = !row.status || row.status === 'idle' || storedIndexed <= 0;
  if (!stale && storedIndexed === embeddingCount && (row.status === 'success' || row.status === 'partial')) {
    return { ...row, indexedCount: embeddingCount, modelName: embedding?.modelName || row.modelName };
  }
  const itemCount = Math.max(0, Number(row.itemCount || 0));
  let status: DocumentVectorIndexStatus = 'success';
  if (row.status === 'failed' && Number(row.failedCount || 0) > 0 && embeddingCount > 0) {
    status = 'partial';
  } else if (itemCount > 0 && embeddingCount < itemCount) {
    status = 'partial';
  }
  return {
    ...row,
    status,
    indexedCount: embeddingCount,
    skippedCount: stale ? 0 : row.skippedCount,
    failedCount: stale ? row.failedCount : row.failedCount,
    modelName: String(embedding?.modelName || row.modelName || ''),
    lastSuccessAt: embedding?.lastSuccessAt || row.lastSuccessAt,
    error: stale ? '' : row.error,
    message: stale || !row.message ? `已有 ${embeddingCount} 条向量` : row.message,
  };
}

export function shouldBackfillVectorIndexFromEmbeddings(
  stored: { status?: string | null; indexedCount?: number | null } | null | undefined,
  embeddingCount: number,
): boolean {
  if (embeddingCount <= 0) return false;
  if (!stored) return true;
  const status = String(stored.status || '').trim();
  const indexed = Math.max(0, Number(stored.indexedCount || 0));
  return !status || status === 'idle' || indexed <= 0;
}

async function loadEmbeddingCounts(
  prisma: PrismaClient,
  documentIds?: string[],
): Promise<Map<string, { indexedCount: number; modelName: string; lastSuccessAt: string | null }>> {
  const map = new Map<string, { indexedCount: number; modelName: string; lastSuccessAt: string | null }>();
  try {
    const rows = documentIds?.length
      ? await raw(
        prisma,
        `SELECT document_id, COUNT(*)::int AS indexed_count,
                MIN(model_name) AS model_name, MAX(updated_at) AS last_success_at
         FROM knowledge_item_embeddings
         WHERE document_id = ANY($1::text[])
         GROUP BY document_id`,
        documentIds,
      )
      : await raw(
        prisma,
        `SELECT document_id, COUNT(*)::int AS indexed_count,
                MIN(model_name) AS model_name, MAX(updated_at) AS last_success_at
         FROM knowledge_item_embeddings
         GROUP BY document_id`,
      );
    for (const row of rows || []) {
      const documentId = String(row.document_id || '').trim();
      if (!documentId) continue;
      map.set(documentId, {
        indexedCount: Number(row.indexed_count || 0),
        modelName: String(row.model_name || ''),
        lastSuccessAt: toIso(row.last_success_at),
      });
    }
  } catch (error) {
    if (!isMissingTable(error) && !/relation ["']knowledge_item_embeddings["'] does not exist/i.test(String((error as Error)?.message || error || ''))) {
      throw error;
    }
  }
  return map;
}

async function backfillVectorIndexRowsFromEmbeddings(
  prisma: PrismaClient,
  rows: KnowledgeDocumentVectorIndexRow[],
  storedById: Map<string, { status?: string | null; indexedCount?: number | null }>,
): Promise<void> {
  for (const row of rows) {
    if (!shouldBackfillVectorIndexFromEmbeddings(storedById.get(row.documentId), row.indexedCount)) continue;
    if (row.indexedCount <= 0) continue;
    await upsertKnowledgeDocumentVectorIndex(prisma, row.documentId, {
      ok: true,
      indexed: row.indexedCount,
      skipped: 0,
      failed: 0,
      deleted: 0,
      modelName: row.modelName,
      message: row.message || `已有 ${row.indexedCount} 条向量`,
    }, row.lastSuccessAt ? new Date(row.lastSuccessAt) : new Date());
  }
}

export async function listKnowledgeDocumentVectorIndexes(
  prisma: PrismaClient,
): Promise<KnowledgeDocumentVectorIndexRow[]> {
  try {
    const rows = await raw(
      prisma,
      `SELECT
         d."documentId" AS document_id,
         d."folderId" AS folder_id,
         COALESCE(f.name, '') AS folder_name,
         COALESCE(f.kind, 'company') AS folder_kind,
         d."fileName" AS file_name,
         d.status AS parse_status,
         d."itemCount" AS item_count,
         v.status AS status,
         v.indexed_count,
         v.skipped_count,
         v.failed_count,
         v.deleted_count,
         v.model_name,
         v.last_success_at,
         v.last_failed_at,
         v.last_attempt_at,
         v.error,
         v.message
       FROM knowledge_documents d
       LEFT JOIN knowledge_folders f ON f."folderId" = d."folderId"
       LEFT JOIN knowledge_document_vector_index v ON v.document_id = d."documentId"
       ORDER BY f."sortOrder" ASC, f.name ASC, d."sortOrder" ASC, d."createdAt" ASC`,
    );
    const embeddings = await loadEmbeddingCounts(prisma);
    const storedById = new Map<string, { status?: string | null; indexedCount?: number | null }>();
    const documents = (rows || []).map((row: any) => {
      const base = {
        ...mapIndexRow(row),
        folderId: String(row.folder_id || ''),
        folderName: String(row.folder_name || ''),
        folderKind: String(row.folder_kind || 'company'),
        fileName: String(row.file_name || ''),
        parseStatus: String(row.parse_status || ''),
        itemCount: Number(row.item_count || 0),
      };
      storedById.set(base.documentId, { status: row.status, indexedCount: row.indexed_count });
      return mergeVectorIndexWithEmbeddingCount(base, embeddings.get(base.documentId));
    });
    await backfillVectorIndexRowsFromEmbeddings(prisma, documents, storedById);
    return documents;
  } catch (error) {
    if (isMissingFolderKindColumn(error)) {
      const rows = await raw(
        prisma,
        `SELECT
           d."documentId" AS document_id,
           d."folderId" AS folder_id,
           COALESCE(f.name, '') AS folder_name,
           'company' AS folder_kind,
           d."fileName" AS file_name,
           d.status AS parse_status,
           d."itemCount" AS item_count,
           v.status AS status,
           v.indexed_count,
           v.skipped_count,
           v.failed_count,
           v.deleted_count,
           v.model_name,
           v.last_success_at,
           v.last_failed_at,
           v.last_attempt_at,
           v.error,
           v.message
         FROM knowledge_documents d
         LEFT JOIN knowledge_folders f ON f."folderId" = d."folderId"
         LEFT JOIN knowledge_document_vector_index v ON v.document_id = d."documentId"
         ORDER BY f."sortOrder" ASC, f.name ASC, d."sortOrder" ASC, d."createdAt" ASC`,
      );
      const embeddings = await loadEmbeddingCounts(prisma);
      const storedById = new Map<string, { status?: string | null; indexedCount?: number | null }>();
      const documents = (rows || []).map((row: any) => {
        const base = {
          ...mapIndexRow(row),
          folderId: String(row.folder_id || ''),
          folderName: String(row.folder_name || ''),
          folderKind: 'company',
          fileName: String(row.file_name || ''),
          parseStatus: String(row.parse_status || ''),
          itemCount: Number(row.item_count || 0),
        };
        storedById.set(base.documentId, { status: row.status, indexedCount: row.indexed_count });
        return mergeVectorIndexWithEmbeddingCount(base, embeddings.get(base.documentId));
      });
      await backfillVectorIndexRowsFromEmbeddings(prisma, documents, storedById);
      return documents;
    }
    if (isMissingTable(error)) return [];
    throw error;
  }
}

export async function listKnowledgeDocumentVectorIndexesByIds(
  prisma: PrismaClient,
  documentIds: string[],
): Promise<Map<string, KnowledgeDocumentVectorIndex>> {
  const ids = [...new Set(documentIds.map((id) => String(id || '').trim()).filter(Boolean))];
  const map = new Map<string, KnowledgeDocumentVectorIndex>();
  if (!ids.length) return map;
  const embeddings = await loadEmbeddingCounts(prisma, ids);
  let statusRows: any[] = [];
  try {
    statusRows = await raw(
      prisma,
      'SELECT * FROM knowledge_document_vector_index WHERE document_id = ANY($1::text[])',
      ids,
    ) || [];
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
  const storedById = new Map<string, { status?: string | null; indexedCount?: number | null }>();
  const statusById = new Map<string, KnowledgeDocumentVectorIndex>();
  for (const row of statusRows) {
    const item = mapIndexRow(row);
    if (!item.documentId) continue;
    statusById.set(item.documentId, item);
    storedById.set(item.documentId, { status: item.status, indexedCount: item.indexedCount });
  }
  const mergedRows: KnowledgeDocumentVectorIndexRow[] = [];
  for (const id of ids) {
    const stored = statusById.get(id) || {
      documentId: id,
      status: 'idle' as const,
      indexedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      deletedCount: 0,
      modelName: '',
      lastSuccessAt: null,
      lastFailedAt: null,
      lastAttemptAt: null,
      error: '',
      message: '',
    };
    const merged = mergeVectorIndexWithEmbeddingCount({
      ...stored,
      folderId: '',
      folderName: '',
      fileName: '',
      parseStatus: '',
      itemCount: 0,
    }, embeddings.get(id));
    map.set(id, merged);
    mergedRows.push(merged);
  }
  await backfillVectorIndexRowsFromEmbeddings(prisma, mergedRows, storedById);
  return map;
}

export function formatDocumentVectorIndexLabel(status?: string | null): string {
  switch (String(status || '').trim()) {
    case 'success':
      return '已索引';
    case 'partial':
      return '部分成功';
    case 'failed':
      return '失败';
    case 'skipped':
      return '已跳过';
    case 'idle':
    default:
      return '未索引';
  }
}
