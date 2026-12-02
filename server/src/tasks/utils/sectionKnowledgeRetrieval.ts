// 每一节对知识库只做一次「字面 + 向量 + 重排」，正文与插图共用这一批结果。
import type { PrismaClient } from '@prisma/client';
import { expandFillQueryTerms, retrieveFillContext, type FillRetrievalMaterial, type FillRetrievalParent, type FillRetrievalQueryItem, type RetrievedFillHit } from './contentFillRetrieval';
import { buildVectorQueryText, formatVectorRetrievalLog, supplementKnowledgeHitsWithVector, type VectorRetrievalStats } from './contentVectorRetrieval';
import {
  composeKnowledgeMaterials,
  type SectionKnowledgeEvidenceItem,
} from './contentKnowledgeReference';

export interface SharedKnowledgeRequirement {
  title?: string;
  description?: string;
  parentTitles?: string[];
  queries?: string[];
  needs?: string[];
}
import { normalizeReferenceItemIds } from './outlineGenerationHelpers';

export interface SharedSectionKnowledge {
  hits: RetrievedFillHit[];
  usedItems: SectionKnowledgeEvidenceItem[];
  knowledgeContents: string[];
  plannedCount: number;
  retrievedCount: number;
  poolSize: number;
  queried: boolean;
  stats?: VectorRetrievalStats;
  vectorLog?: string;
  emptyLog?: string;
}

export interface RetrieveSharedSectionKnowledgeOptions {
  chapter?: FillRetrievalQueryItem | null;
  parents?: FillRetrievalParent[];
  requirement?: SharedKnowledgeRequirement | null;
  plannedItemIds?: unknown;
  knowledgeItems?: Array<{ id?: string; title?: string; resume?: string; content?: string }>;
  knowledgeContentMap?: Map<string, { content: string }>;
  knowledgeMaterials?: FillRetrievalMaterial[];
  prisma?: PrismaClient | null;
  fetchImpl?: typeof fetch;
  documentIds?: string[];
  maxChars?: number;
  limit?: number;
}

function compactKnowledgeText(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function evidenceItemFrom(
  id: string,
  knowledgeItems: Array<{ id?: string; title?: string; resume?: string; content?: string }>,
  knowledgeContentMap: Map<string, { content: string }>,
  fallbackContent = '',
): SectionKnowledgeEvidenceItem | null {
  const trimmedId = String(id || '').trim();
  if (!trimmedId) return null;
  const listed = knowledgeItems.find((item) => String(item.id || '').trim() === trimmedId);
  const content = String(knowledgeContentMap.get(trimmedId)?.content || listed?.content || fallbackContent || '').trim();
  if (!content) return null;
  return {
    id: trimmedId,
    title: listed?.title ? String(listed.title) : undefined,
    content,
    resume: listed?.resume ? String(listed.resume) : undefined,
  };
}

export function assembleSharedSectionKnowledge(options: {
  materials: FillRetrievalMaterial[];
  knowledgeItems: Array<{ id?: string; title?: string; resume?: string; content?: string }>;
  knowledgeContentMap: Map<string, { content: string }>;
  plannedItemIds?: unknown;
  hits: RetrievedFillHit[];
  stats?: VectorRetrievalStats;
}): SharedSectionKnowledge {
  const plannedIds = normalizeReferenceItemIds(options.plannedItemIds);
  const usedItems: SectionKnowledgeEvidenceItem[] = [];
  const seenIds = new Set<string>();
  const plannedTexts: string[] = [];
  for (const id of plannedIds) {
    const item = evidenceItemFrom(id, options.knowledgeItems, options.knowledgeContentMap);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    usedItems.push(item);
    plannedTexts.push(item.content);
  }

  const seen = new Set(plannedTexts.map((text) => compactKnowledgeText(text)).filter(Boolean));
  const retrievedPassages: string[] = [];
  for (const hit of options.hits) {
    const full = String(options.knowledgeContentMap.get(hit.id)?.content || hit.quote || '').trim();
    const key = compactKnowledgeText(full);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    retrievedPassages.push(full);
    if (!seenIds.has(hit.id)) {
      const item = evidenceItemFrom(hit.id, options.knowledgeItems, options.knowledgeContentMap, full);
      if (item) {
        seenIds.add(item.id);
        usedItems.push(item);
      }
    }
  }

  const knowledgeContents = plannedTexts.length ? [...plannedTexts, ...retrievedPassages] : retrievedPassages;
  const emptyLog = options.materials.length && !knowledgeContents.length
    ? `已加载 ${options.materials.length} 条素材，但未检索到与本节相关的内容，将仅依据招标文件和其他上下文生成。`
    : undefined;

  return {
    hits: options.hits,
    usedItems,
    knowledgeContents,
    plannedCount: plannedTexts.length,
    retrievedCount: options.hits.length,
    poolSize: options.materials.length,
    queried: options.materials.length > 0,
    stats: options.stats,
    vectorLog: options.stats ? formatVectorRetrievalLog(options.stats) : undefined,
    emptyLog,
  };
}

export async function retrieveSharedSectionKnowledge(
  options: RetrieveSharedSectionKnowledgeOptions,
): Promise<SharedSectionKnowledge> {
  const knowledgeContentMap = options.knowledgeContentMap instanceof Map
    ? options.knowledgeContentMap
    : new Map<string, { content: string }>();
  const knowledgeItems = options.knowledgeItems || [];
  const materials = options.knowledgeMaterials?.length
    ? options.knowledgeMaterials
    : composeKnowledgeMaterials(knowledgeItems, knowledgeContentMap);
  const limit = Math.max(1, Math.floor(Number(options.limit) || 8));
  const chapter = options.chapter || (options.requirement
    ? {
      id: '',
      title: options.requirement.title,
      description: options.requirement.description,
    }
    : null);
  const parents = options.parents?.length
    ? options.parents
    : (options.requirement?.parentTitles || []).map((title) => ({ title }));

  const lexical = materials.length
    ? retrieveFillContext({
      item: chapter,
      parents,
      tenderMarkdown: '',
      knowledgeItems,
      knowledgeContents: materials,
      generatedMaterials: [],
      maxChars: options.maxChars,
      enterpriseLimit: limit,
      enterpriseMinScore: 5,
    })
    : { hits: [] as RetrievedFillHit[] };

  const queryText = buildVectorQueryText([
    chapter?.title,
    chapter?.description,
    ...(parents || []).map((parent) => parent?.title),
    options.requirement?.title,
    options.requirement?.description,
    ...(options.requirement?.parentTitles || []),
    ...(options.requirement?.queries || []),
    ...(options.requirement?.needs || []),
    ...expandFillQueryTerms([
      chapter?.title,
      chapter?.description,
      ...(parents || []).map((parent) => parent?.title),
    ].filter(Boolean).join(' ')),
  ]);

  const supplemented = materials.length
    ? await supplementKnowledgeHitsWithVector({
      queryText,
      lexicalHits: lexical.hits.filter((entry) => entry.role === 'enterprise' || entry.kind === 'enterprise'),
      materials,
      limit,
      prisma: options.prisma,
      documentIds: options.documentIds,
      fetchImpl: options.fetchImpl,
    })
    : { hits: [] as RetrievedFillHit[], stats: undefined };

  return assembleSharedSectionKnowledge({
    materials,
    knowledgeItems,
    knowledgeContentMap,
    plannedItemIds: options.plannedItemIds,
    hits: supplemented.hits,
    stats: supplemented.stats,
  });
}
