// 向量召回 + 重排，作为结构化/字面检索的补充。失败时原样返回字面命中，不阻断正文生成。
import type { PrismaClient } from '@prisma/client';
import { rerankDocuments } from '../../ai/rerankClient';
import { getLiveVectorModelConfig } from '../../config/store';
import { searchKnowledgeEmbeddings } from '../../knowledge-base/vectorStore';
import type { FillRetrievalMaterial, RetrievedFillHit } from './contentFillRetrieval';
import { normalizeCompositeKnowledgeItemId } from './contentKnowledgeReference';

export interface VectorRetrievalStats {
  lexicalCount: number;
  vectorCount: number;
  unionCount: number;
  usedVectorCount: number;
  usedLexicalCount: number;
  reranked: boolean;
  fallbackReason?: string;
}

export interface SupplementKnowledgeHitsOptions {
  queryText: string;
  lexicalHits: RetrievedFillHit[];
  materials: FillRetrievalMaterial[];
  limit: number;
  prisma?: PrismaClient | null;
  documentIds?: string[];
  fetchImpl?: typeof fetch;
}

const RERANK_MAX_DOCUMENTS = 30;
const VECTOR_CANDIDATE_LIMIT = 20;
const RERANK_TEXT_CHARS = 1200;

function compact(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function materialText(material: FillRetrievalMaterial | undefined): string {
  if (!material) return '';
  return compact(material.content || material.resume || material.title || '');
}

function hitKey(id: string): string {
  return String(id || '').trim();
}

function findMaterial(
  materials: FillRetrievalMaterial[],
  id: string,
): FillRetrievalMaterial | undefined {
  const wanted = hitKey(id);
  if (!wanted) return undefined;
  return materials.find((item) => {
    const mid = hitKey(item.id);
    return mid === wanted
      || mid.endsWith(`::${wanted}`)
      || wanted.endsWith(`::${mid}`);
  });
}

function toEnterpriseHit(material: FillRetrievalMaterial, score: number): RetrievedFillHit {
  return {
    id: String(material.id || '').trim(),
    heading: String(material.title || '').trim() || String(material.id || '').trim(),
    quote: String(material.content || material.resume || '').trim(),
    score,
    role: 'enterprise',
    kind: 'enterprise',
  } as RetrievedFillHit;
}

export function buildVectorQueryText(parts: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const chunks: string[] = [];
  for (const part of parts) {
    const value = compact(part);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    chunks.push(value);
  }
  return chunks.join('；');
}

export async function supplementKnowledgeHitsWithVector(
  options: SupplementKnowledgeHitsOptions,
): Promise<{ hits: RetrievedFillHit[]; stats: VectorRetrievalStats }> {
  const limit = Math.max(1, Math.floor(Number(options.limit) || 8));
  const lexicalHits = (options.lexicalHits || []).filter((hit) => hitKey(hit.id));
  const stats: VectorRetrievalStats = {
    lexicalCount: lexicalHits.length,
    vectorCount: 0,
    unionCount: lexicalHits.length,
    usedVectorCount: 0,
    usedLexicalCount: Math.min(lexicalHits.length, limit),
    reranked: false,
  };
  if (!options.prisma) {
    return { hits: lexicalHits.slice(0, limit), stats: { ...stats, fallbackReason: 'no-prisma' } };
  }
  const queryText = compact(options.queryText);
  if (!queryText) {
    return { hits: lexicalHits.slice(0, limit), stats: { ...stats, fallbackReason: 'empty-query' } };
  }

  const materialById = new Map<string, FillRetrievalMaterial>();
  for (const material of options.materials || []) {
    const id = hitKey(material.id);
    if (id) materialById.set(id, material);
  }
  const documentIds = options.documentIds?.length
    ? options.documentIds
    : [...new Set([...materialById.keys()].map((id) => id.includes('::') ? id.split('::')[0] : '').filter(Boolean))];

  let vectorHits: Array<{ id: string; score: number }> = [];
  try {
    const searched = await searchKnowledgeEmbeddings(options.prisma, queryText, {
      limit: VECTOR_CANDIDATE_LIMIT,
      documentIds,
      config: getLiveVectorModelConfig(),
      fetchImpl: options.fetchImpl,
    });
    if (searched.reason && !searched.hits.length) {
      return { hits: lexicalHits.slice(0, limit), stats: { ...stats, fallbackReason: searched.reason } };
    }
    for (const hit of searched.hits) {
      const composite = hit.compositeId || normalizeCompositeKnowledgeItemId(hit.documentId, hit.itemId);
      const material = findMaterial(options.materials, composite) || findMaterial(options.materials, hit.itemId);
      if (!material) continue;
      vectorHits.push({ id: hitKey(material.id), score: hit.score });
    }
    stats.vectorCount = vectorHits.length;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { hits: lexicalHits.slice(0, limit), stats: { ...stats, fallbackReason: message } };
  }

  const lexicalIds = new Set(lexicalHits.map((hit) => hitKey(hit.id)));
  const union: RetrievedFillHit[] = [...lexicalHits];
  const seen = new Set(lexicalIds);
  for (const hit of vectorHits) {
    if (seen.has(hit.id)) continue;
    const material = findMaterial(options.materials, hit.id);
    if (!material) continue;
    union.push(toEnterpriseHit(material, 50 + hit.score * 20));
    seen.add(hit.id);
  }
  stats.unionCount = union.length;
  if (union.length <= 1) {
    const hits = union.slice(0, limit);
    return {
      hits,
      stats: {
        ...stats,
        usedLexicalCount: hits.filter((hit) => lexicalIds.has(hitKey(hit.id))).length,
        usedVectorCount: hits.filter((hit) => !lexicalIds.has(hitKey(hit.id))).length,
      },
    };
  }

  const rerankSlice = union.slice(0, RERANK_MAX_DOCUMENTS);
  try {
    const config = getLiveVectorModelConfig().rerank_model;
    if (!config.base_url) {
      const hits = union.slice(0, limit);
      return {
        hits,
        stats: {
          ...stats,
          fallbackReason: '未配置重排模型',
          usedLexicalCount: hits.filter((hit) => lexicalIds.has(hitKey(hit.id))).length,
          usedVectorCount: hits.filter((hit) => !lexicalIds.has(hitKey(hit.id))).length,
        },
      };
    }
    const documents = rerankSlice.map((hit) => {
      const material = findMaterial(options.materials, hit.id);
      const text = materialText(material) || compact(hit.quote || hit.heading);
      return text.slice(0, RERANK_TEXT_CHARS);
    });
    const ranked = await rerankDocuments(queryText, documents, config, options.fetchImpl);
    stats.reranked = ranked.length > 0;
    if (!ranked.length) {
      const hits = union.slice(0, limit);
      return {
        hits,
        stats: {
          ...stats,
          fallbackReason: '重排未返回结果',
          usedLexicalCount: hits.filter((hit) => lexicalIds.has(hitKey(hit.id))).length,
          usedVectorCount: hits.filter((hit) => !lexicalIds.has(hitKey(hit.id))).length,
        },
      };
    }
    const byIndex = new Map(ranked.map((row) => [row.index, row.relevanceScore]));
    const rerankedHits = rerankSlice
      .map((hit, index) => ({ hit, score: byIndex.has(index) ? byIndex.get(index)! : Number.NEGATIVE_INFINITY }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => ({ ...entry.hit, score: Number.isFinite(entry.score) ? 60 + entry.score * 40 : entry.hit.score }));
    const remainder = union.slice(rerankSlice.length);
    const hits = [...rerankedHits, ...remainder].slice(0, limit);
    return {
      hits,
      stats: {
        ...stats,
        usedLexicalCount: hits.filter((hit) => lexicalIds.has(hitKey(hit.id))).length,
        usedVectorCount: hits.filter((hit) => !lexicalIds.has(hitKey(hit.id))).length,
      },
    };
  } catch (error) {
    const hits = union.slice(0, limit);
    return {
      hits,
      stats: {
        ...stats,
        fallbackReason: error instanceof Error ? error.message : String(error),
        usedLexicalCount: hits.filter((hit) => lexicalIds.has(hitKey(hit.id))).length,
        usedVectorCount: hits.filter((hit) => !lexicalIds.has(hitKey(hit.id))).length,
      },
    };
  }
}

export function formatVectorRetrievalLog(stats: VectorRetrievalStats): string {
  const parts = [
    `字面 ${stats.usedLexicalCount}/${stats.lexicalCount}`,
    `向量 ${stats.usedVectorCount}/${stats.vectorCount}`,
  ];
  if (stats.reranked) parts.push('已重排');
  if (stats.fallbackReason) parts.push(`回退：${stats.fallbackReason}`);
  return `知识库检索来源：${parts.join('，')}`;
}
