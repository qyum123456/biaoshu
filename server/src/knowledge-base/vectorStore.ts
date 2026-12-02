// 知识条目向量索引：按条目粒度写入 pgvector，查询时按当前模型+维度过滤，避免混用不同维度。
// 扩展或表不存在、模型服务不可用时全部降级为空结果，不影响正文生成。
import type { PrismaClient } from '@prisma/client';
import {
  embedText,
  embedTexts,
  hashEmbeddingText,
  textForKnowledgeEmbedding,
  type EmbeddingEndpointConfig,
} from '../ai/embeddingsClient';
import { resolveVectorModelConfig, type VectorModelConfig } from '../config/normalize';
import { normalizeCompositeKnowledgeItemId } from '../tasks/utils/contentKnowledgeReference';
import { recordKnowledgeDocumentVectorIndexFailure, upsertKnowledgeDocumentVectorIndex } from './vectorDocumentIndex';

export interface KnowledgeEmbeddingItem {
  documentId: string;
  itemId: string;
  folderId?: string | null;
  title?: string;
  resume?: string;
  content?: string;
}

export interface VectorSearchHit {
  documentId: string;
  itemId: string;
  compositeId: string;
  score: number;
}

export interface VectorIndexReport {
  ok: boolean;
  indexed: number;
  skipped: number;
  deleted: number;
  failed: number;
  dimension: number;
  modelName: string;
  needsReindex: boolean;
  message: string;
}

const DEFAULT_VECTOR_LIMIT = 20;
const EMBED_BATCH_SIZE = 8;
const KNOWN_MISSING_CODES = new Set(['42P01', '0A000', '58P01', '42704']);

function prismaCode(error: unknown): string {
  const anyErr = error as { code?: string; meta?: { code?: string }; message?: string };
  const fromMeta = String(anyErr?.meta?.code || anyErr?.code || '');
  if (fromMeta) return fromMeta;
  const message = String(anyErr?.message || error || '');
  const match = message.match(/Code:\s*`?([0-9A-Z]+)`?/i);
  return match?.[1] || '';
}

function isMissingVectorInfra(error: unknown): boolean {
  const code = prismaCode(error);
  if (KNOWN_MISSING_CODES.has(code)) return true;
  const message = String((error as Error)?.message || error || '');
  return /extension ["']vector["'] is not available|relation ["']knowledge_item_embeddings["'] does not exist|type ["']vector["'] does not exist|pgvector/i.test(message);
}

function formatVectorLiteral(vector: number[]): string {
  return `[${vector.map((value) => (Number.isFinite(value) ? Number(value).toString() : '0')).join(',')}]`;
}

async function raw(prisma: PrismaClient, sql: string, ...values: unknown[]): Promise<any> {
  return (prisma as any).$queryRawUnsafe(sql, ...values);
}

async function exec(prisma: PrismaClient, sql: string, ...values: unknown[]): Promise<any> {
  return (prisma as any).$executeRawUnsafe(sql, ...values);
}

export async function isPgVectorReady(prisma: PrismaClient): Promise<{ ready: boolean; reason?: string }> {
  try {
    const ext = await raw(prisma, "SELECT extname, extversion FROM pg_extension WHERE extname = 'vector'");
    if (!Array.isArray(ext) || !ext.length) {
      return { ready: false, reason: 'Postgres 尚未安装或启用 pgvector 扩展' };
    }
    await raw(prisma, 'SELECT 1 FROM knowledge_item_embeddings LIMIT 1');
    return { ready: true };
  } catch (error) {
    if (isMissingVectorInfra(error)) {
      return { ready: false, reason: '向量表或 pgvector 扩展不可用' };
    }
    return { ready: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function getVectorIndexMeta(prisma: PrismaClient): Promise<{
  modelName: string;
  dimension: number;
  status: string;
  message: string;
} | null> {
  try {
    const rows = await raw(
      prisma,
      'SELECT model_name, dimension, status, message FROM vector_index_meta WHERE id = 1',
    );
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return { modelName: '', dimension: 0, status: 'idle', message: '' };
    return {
      modelName: String(row.model_name || ''),
      dimension: Number(row.dimension || 0),
      status: String(row.status || 'idle'),
      message: String(row.message || ''),
    };
  } catch (error) {
    if (isMissingVectorInfra(error)) return null;
    throw error;
  }
}

export async function markVectorIndexNeedsReindex(
  prisma: PrismaClient,
  message: string,
): Promise<void> {
  try {
    await exec(
      prisma,
      `INSERT INTO vector_index_meta (id, model_name, dimension, status, message, updated_at)
       VALUES (1, COALESCE((SELECT model_name FROM vector_index_meta WHERE id = 1), ''),
               COALESCE((SELECT dimension FROM vector_index_meta WHERE id = 1), 0),
               'needs_reindex', $1, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET status = 'needs_reindex', message = EXCLUDED.message, updated_at = CURRENT_TIMESTAMP`,
      message,
    );
  } catch (error) {
    if (isMissingVectorInfra(error)) return;
    throw error;
  }
}

async function upsertVectorIndexMeta(
  prisma: PrismaClient,
  patch: { modelName: string; dimension: number; status: string; message: string },
): Promise<void> {
  await exec(
    prisma,
    `INSERT INTO vector_index_meta (id, model_name, dimension, status, message, updated_at)
     VALUES (1, $1, $2, $3, $4, CURRENT_TIMESTAMP)
     ON CONFLICT (id) DO UPDATE SET
       model_name = EXCLUDED.model_name,
       dimension = EXCLUDED.dimension,
       status = EXCLUDED.status,
       message = EXCLUDED.message,
       updated_at = CURRENT_TIMESTAMP`,
    patch.modelName,
    patch.dimension,
    patch.status,
    patch.message,
  );
}

async function currentColumnDimension(prisma: PrismaClient): Promise<number | null> {
  try {
    const rows = await raw(
      prisma,
      `SELECT format_type(a.atttypid, a.atttypmod) AS typ
       FROM pg_attribute a
       WHERE a.attrelid = 'knowledge_item_embeddings'::regclass
         AND a.attname = 'embedding'
         AND a.attisdropped = false`,
    );
    const typ = String(rows?.[0]?.typ || '');
    const match = typ.match(/vector\((\d+)\)/i);
    return match ? Number(match[1]) : null;
  } catch (error) {
    if (isMissingVectorInfra(error)) return null;
    throw error;
  }
}

async function migrateVectorColumnDimension(prisma: PrismaClient, dimension: number): Promise<void> {
  const current = await currentColumnDimension(prisma);
  if (current === dimension) return;
  await exec(prisma, 'DROP INDEX IF EXISTS knowledge_item_embeddings_embedding_hnsw');
  await exec(prisma, 'DELETE FROM knowledge_item_embeddings');
  await exec(prisma, `ALTER TABLE knowledge_item_embeddings ALTER COLUMN embedding TYPE vector(${Math.floor(dimension)})`);
  await exec(
    prisma,
    'CREATE INDEX knowledge_item_embeddings_embedding_hnsw ON knowledge_item_embeddings USING hnsw (embedding vector_cosine_ops)',
  );
}

export async function deleteKnowledgeDocumentEmbeddings(
  prisma: PrismaClient,
  documentId: string,
): Promise<void> {
  try {
    await exec(prisma, 'DELETE FROM knowledge_item_embeddings WHERE document_id = $1', documentId);
  } catch (error) {
    if (isMissingVectorInfra(error)) return;
    throw error;
  }
}

function liveEmbeddingConfig(override?: VectorModelConfig | null): EmbeddingEndpointConfig {
  return (override || resolveVectorModelConfig()).embedding_model;
}

export async function indexKnowledgeItems(
  prisma: PrismaClient,
  items: KnowledgeEmbeddingItem[],
  options: { config?: VectorModelConfig | null; fetchImpl?: typeof fetch } = {},
): Promise<VectorIndexReport> {
  const empty: VectorIndexReport = {
    ok: false,
    indexed: 0,
    skipped: 0,
    deleted: 0,
    failed: 0,
    dimension: 0,
    modelName: '',
    needsReindex: false,
    message: '',
  };
  const ready = await isPgVectorReady(prisma);
  if (!ready.ready) {
    return { ...empty, message: ready.reason || '向量库不可用' };
  }
  const config = liveEmbeddingConfig(options.config);
  const modelName = String(config.model_name || '').trim();
  if (!config.base_url) {
    return { ...empty, message: '未配置向量化模型' };
  }

  const byId = new Map<string, KnowledgeEmbeddingItem>();
  for (const item of items) {
    const documentId = String(item.documentId || '').trim();
    const itemId = String(item.itemId || '').trim();
    if (!documentId || !itemId) continue;
    byId.set(`${documentId}::${itemId}`, item);
  }
  const documentIds = [...new Set([...byId.values()].map((item) => item.documentId))];
  let existing: Array<{ document_id: string; item_id: string; content_hash: string; model_name: string; dimension: number }> = [];
  if (documentIds.length) {
    existing = await raw(
      prisma,
      `SELECT document_id, item_id, content_hash, model_name, dimension
       FROM knowledge_item_embeddings
       WHERE document_id = ANY($1::text[])`,
      documentIds,
    );
  }
  const existingMap = new Map(
    (existing || []).map((row) => [`${row.document_id}::${row.item_id}`, row]),
  );

  let deleted = 0;
  for (const [key, row] of existingMap) {
    if (!byId.has(key)) {
      await exec(
        prisma,
        'DELETE FROM knowledge_item_embeddings WHERE document_id = $1 AND item_id = $2',
        row.document_id,
        row.item_id,
      );
      deleted += 1;
    }
  }

  const pending: Array<{ item: KnowledgeEmbeddingItem; text: string; hash: string; compositeId: string }> = [];
  let skipped = 0;
  for (const item of byId.values()) {
    const text = textForKnowledgeEmbedding(item);
    if (!text) continue;
    const hash = hashEmbeddingText(modelName, text);
    const key = `${item.documentId}::${item.itemId}`;
    const prev = existingMap.get(key);
    if (prev && prev.content_hash === hash && prev.model_name === modelName) {
      skipped += 1;
      continue;
    }
    pending.push({
      item,
      text,
      hash,
      compositeId: normalizeCompositeKnowledgeItemId(item.documentId, item.itemId),
    });
  }

  let indexed = 0;
  let failed = 0;
  let dimension = 0;
  let usedModel = modelName;
  if (pending.length) {
    try {
      const first = await embedTexts(
        pending.slice(0, Math.min(EMBED_BATCH_SIZE, pending.length)).map((entry) => entry.text),
        config,
        options.fetchImpl,
      );
      dimension = first.dimension;
      usedModel = first.model || modelName;
      const meta = await getVectorIndexMeta(prisma);
      const columnDim = await currentColumnDimension(prisma);
      if (columnDim && columnDim !== dimension) {
        await migrateVectorColumnDimension(prisma, dimension);
      } else if (meta && meta.dimension && meta.dimension !== dimension) {
        await migrateVectorColumnDimension(prisma, dimension);
      }
      const writeBatch = async (slice: typeof pending, vectors: number[][]) => {
        for (let i = 0; i < slice.length; i += 1) {
          const entry = slice[i];
          const vector = vectors[i];
          if (!vector || vector.length !== dimension) {
            failed += 1;
            continue;
          }
          const id = entry.compositeId || `${entry.item.documentId}::${entry.item.itemId}`;
          const vectorSql = formatVectorLiteral(vector);
          await exec(
            prisma,
            `INSERT INTO knowledge_item_embeddings
              (id, document_id, item_id, folder_id, composite_id, content_hash, model_name, dimension, embedding, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '${vectorSql}'::vector, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (document_id, item_id) DO UPDATE SET
               folder_id = EXCLUDED.folder_id,
               composite_id = EXCLUDED.composite_id,
               content_hash = EXCLUDED.content_hash,
               model_name = EXCLUDED.model_name,
               dimension = EXCLUDED.dimension,
               embedding = EXCLUDED.embedding,
               updated_at = CURRENT_TIMESTAMP`,
            id,
            entry.item.documentId,
            entry.item.itemId,
            entry.item.folderId || null,
            entry.compositeId,
            entry.hash,
            usedModel,
            dimension,
          );
          indexed += 1;
        }
      };
      await writeBatch(pending.slice(0, first.vectors.length), first.vectors);
      for (let offset = first.vectors.length; offset < pending.length; offset += EMBED_BATCH_SIZE) {
        const slice = pending.slice(offset, offset + EMBED_BATCH_SIZE);
        const batch = await embedTexts(slice.map((entry) => entry.text), config, options.fetchImpl);
        if (batch.dimension !== dimension) {
          return {
            ok: false,
            indexed,
            skipped,
            deleted,
            failed: failed + slice.length,
            dimension,
            modelName: usedModel,
            needsReindex: true,
            message: `向量维度从 ${dimension} 变为 ${batch.dimension}，已停止写入以免混用维度`,
          };
        }
        await writeBatch(slice, batch.vectors);
      }
      await upsertVectorIndexMeta(prisma, {
        modelName: usedModel,
        dimension,
        status: 'ready',
        message: '',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        indexed,
        skipped,
        deleted,
        failed: pending.length - indexed,
        dimension,
        modelName: usedModel,
        needsReindex: false,
        message,
      };
    }
  } else if (usedModel) {
    const meta = await getVectorIndexMeta(prisma);
    if (meta && meta.status === 'needs_reindex' && !pending.length) {
      await upsertVectorIndexMeta(prisma, {
        modelName: meta.modelName || usedModel,
        dimension: meta.dimension,
        status: 'ready',
        message: '',
      });
    }
  }

  return {
    ok: failed === 0,
    indexed,
    skipped,
    deleted,
    failed,
    dimension,
    modelName: usedModel,
    needsReindex: false,
    message: indexed || skipped || deleted ? `已索引 ${indexed} 条，跳过 ${skipped} 条，删除 ${deleted} 条` : '没有可索引的知识条目',
  };
}

export async function indexKnowledgeDocumentItems(
  prisma: PrismaClient,
  documentId: string,
  items: Array<{ id?: string; itemId?: string; title?: string; resume?: string; content?: string }>,
  folderId?: string | null,
  config?: VectorModelConfig | null,
): Promise<VectorIndexReport> {
  const report = await indexKnowledgeItems(
    prisma,
    items.map((item) => ({
      documentId,
      itemId: String(item.itemId || item.id || '').trim(),
      folderId,
      title: item.title,
      resume: item.resume,
      content: item.content,
    })),
    { config },
  );
  await upsertKnowledgeDocumentVectorIndex(prisma, documentId, report);
  return report;
}

export async function backfillKnowledgeEmbeddings(
  prisma: PrismaClient,
  options: { config?: VectorModelConfig | null; fetchImpl?: typeof fetch } = {},
): Promise<VectorIndexReport & { documents: number }> {
  const ready = await isPgVectorReady(prisma);
  if (!ready.ready) {
    return {
      ok: false,
      indexed: 0,
      skipped: 0,
      deleted: 0,
      failed: 0,
      dimension: 0,
      modelName: '',
      needsReindex: false,
      message: ready.reason || '向量库不可用',
      documents: 0,
    };
  }
  const documents = await (prisma as any).knowledgeDocument.findMany({
    where: { status: 'success' },
    select: { documentId: true, folderId: true },
  });
  const totals: VectorIndexReport & { documents: number } = {
    ok: true,
    indexed: 0,
    skipped: 0,
    deleted: 0,
    failed: 0,
    dimension: 0,
    modelName: '',
    needsReindex: false,
    message: '',
    documents: documents.length,
  };
  for (const document of documents) {
    const rows = await (prisma as any).knowledgeItem.findMany({
      where: { documentId: document.documentId },
      orderBy: { sortOrder: 'asc' },
    });
    let report: VectorIndexReport;
    try {
      report = await indexKnowledgeItems(
        prisma,
        rows.map((row: any) => ({
          documentId: document.documentId,
          itemId: row.itemId,
          folderId: document.folderId,
          title: row.title,
          resume: row.resume,
          content: row.content,
        })),
        options,
      );
    } catch (error) {
      await recordKnowledgeDocumentVectorIndexFailure(prisma, document.documentId, error);
      totals.ok = false;
      totals.message = error instanceof Error ? error.message : String(error);
      continue;
    }
    await upsertKnowledgeDocumentVectorIndex(prisma, document.documentId, report);
    totals.indexed += report.indexed;
    totals.skipped += report.skipped;
    totals.deleted += report.deleted;
    totals.failed += report.failed;
    totals.dimension = report.dimension || totals.dimension;
    totals.modelName = report.modelName || totals.modelName;
    totals.needsReindex = totals.needsReindex || report.needsReindex;
    if (!report.ok) {
      totals.ok = false;
      totals.message = report.message;
    }
  }
  if (totals.ok) {
    totals.message = `已处理 ${totals.documents} 份知识库文档：新索引 ${totals.indexed} 条，跳过 ${totals.skipped} 条`;
  }
  return totals;
}

export async function searchKnowledgeEmbeddings(
  prisma: PrismaClient,
  queryText: string,
  options: {
    limit?: number;
    documentIds?: string[];
    config?: VectorModelConfig | null;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ hits: VectorSearchHit[]; reason?: string; dimension: number; modelName: string }> {
  const empty = { hits: [] as VectorSearchHit[], dimension: 0, modelName: '' };
  const text = String(queryText || '').trim();
  if (!text) return { ...empty, reason: 'empty-query' };
  const ready = await isPgVectorReady(prisma);
  if (!ready.ready) return { ...empty, reason: ready.reason };
  const config = liveEmbeddingConfig(options.config);
  if (!config.base_url) return { ...empty, reason: '未配置向量化模型' };
  const meta = await getVectorIndexMeta(prisma);
  if (meta?.status === 'needs_reindex' && meta.dimension && meta.modelName) {
    // 仍可按旧模型维度检索会混用新查询向量；模型已变时跳过，等回填。
    const currentModel = String(config.model_name || '').trim();
    if (currentModel && meta.modelName && currentModel !== meta.modelName) {
      return { ...empty, reason: '向量索引需按新模型重建' };
    }
  }
  try {
    const embedded = await embedText(text, config, options.fetchImpl);
    if (meta?.dimension && meta.dimension !== embedded.dimension) {
      return {
        ...empty,
        dimension: embedded.dimension,
        modelName: embedded.model,
        reason: `查询向量维度 ${embedded.dimension} 与已存维度 ${meta.dimension} 不一致，已跳过向量召回`,
      };
    }
    const limit = Math.max(1, Math.min(50, Math.floor(Number(options.limit) || DEFAULT_VECTOR_LIMIT)));
    const documentIds = (options.documentIds || []).map((id) => String(id || '').trim()).filter(Boolean);
    const literal = formatVectorLiteral(embedded.vector);
    const rows = documentIds.length
      ? await raw(
        prisma,
        `SELECT document_id, item_id, composite_id,
                1 - (embedding <=> '${literal}'::vector) AS score
         FROM knowledge_item_embeddings
         WHERE model_name = $1 AND dimension = $2
           AND document_id = ANY($3::text[])
         ORDER BY embedding <=> '${literal}'::vector
         LIMIT $4`,
        embedded.model || config.model_name,
        embedded.dimension,
        documentIds,
        limit,
      )
      : await raw(
        prisma,
        `SELECT document_id, item_id, composite_id,
                1 - (embedding <=> '${literal}'::vector) AS score
         FROM knowledge_item_embeddings
         WHERE model_name = $1 AND dimension = $2
         ORDER BY embedding <=> '${literal}'::vector
         LIMIT $3`,
        embedded.model || config.model_name,
        embedded.dimension,
        limit,
      );
    return {
      hits: (rows || []).map((row: any) => ({
        documentId: String(row.document_id || ''),
        itemId: String(row.item_id || ''),
        compositeId: String(row.composite_id || ''),
        score: Number(row.score || 0),
      })),
      dimension: embedded.dimension,
      modelName: embedded.model || config.model_name,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...empty, reason: message };
  }
}
