import type { PrismaClient } from '@prisma/client';
import { expandFillQueryTerms, retrieveFillContext, type FillRetrievalMaterial, type FillRetrievalParent, type FillRetrievalQueryItem } from './contentFillRetrieval';
import { buildVectorQueryText, formatVectorRetrievalLog, supplementKnowledgeHitsWithVector, type VectorRetrievalStats } from './contentVectorRetrieval';
import {
  resolveKnowledgeContents,
  type ContentKnowledgeItem,
} from './contentGenerationHelpers';
import { filterSelectedKnowledgeItems, normalizeReferenceItemIds } from './outlineGenerationHelpers';

export function normalizeCompositeKnowledgeItemId(documentId: string, itemId: string): string {
  const document = String(documentId || '').trim();
  const item = String(itemId || '').trim();
  if (!item) return '';
  if (!document || item === document || item.startsWith(`${document}::`)) return item;
  return `${document}::${item}`;
}

export function composeKnowledgeMaterials(
  knowledgeItems: Array<{ id?: string; title?: string; resume?: string; content?: string }> | null | undefined,
  knowledgeContentMap: Map<string, { content: string }> | null | undefined,
): FillRetrievalMaterial[] {
  const map = knowledgeContentMap instanceof Map ? knowledgeContentMap : new Map<string, { content: string }>();
  const seen = new Set<string>();
  const materials: FillRetrievalMaterial[] = [];

  for (const entry of knowledgeItems || []) {
    const id = String(entry?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    materials.push({
      id,
      title: String(entry?.title || '').trim() || id,
      resume: String(entry?.resume || '').trim(),
      content: map.get(id)?.content || String(entry?.content || '').trim(),
    });
  }

  for (const [id, value] of map.entries()) {
    if (seen.has(id)) continue;
    seen.add(id);
    materials.push({
      id,
      title: id,
      content: String(value?.content || '').trim(),
    });
  }

  return materials.filter((item) => String(item.content || item.resume || '').trim());
}

export function restrictKnowledgePool<T extends { id: string }>(
  items: T[],
  selectedItemIds: unknown,
): T[] {
  return filterSelectedKnowledgeItems(items, normalizeReferenceItemIds(selectedItemIds));
}

export function restrictKnowledgeContentMap(
  knowledgeContentMap: Map<string, { content: string }>,
  selectedItemIds: unknown,
): Map<string, { content: string }> {
  const ids = normalizeReferenceItemIds(selectedItemIds);
  if (!ids.length) return knowledgeContentMap;
  return new Map(
    restrictKnowledgePool(
      [...knowledgeContentMap.entries()].map(([id, value]) => ({ id, content: value.content })),
      ids,
    ).map((item) => [item.id, { content: item.content }]),
  );
}

export function resolveReferenceDocumentIds(
  payload: Record<string, unknown> | null | undefined,
  storedPlan: Record<string, unknown> | null | undefined,
): string[] {
  const source = payload && Object.prototype.hasOwnProperty.call(payload, 'referenceKnowledgeDocumentIds')
    ? payload
    : storedPlan;
  const raw = source?.referenceKnowledgeDocumentIds ?? source?.reference_knowledge_document_ids ?? [];
  return Array.isArray(raw)
    ? [...new Set(raw.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];
}

export function resolveReferenceItemIds(
  payload: Record<string, unknown> | null | undefined,
  storedPlan: Record<string, unknown> | null | undefined,
): string[] {
  const source = payload && Object.prototype.hasOwnProperty.call(payload, 'referenceKnowledgeItemIds')
    ? payload
    : storedPlan;
  return normalizeReferenceItemIds(source?.referenceKnowledgeItemIds ?? source?.reference_knowledge_item_ids);
}

export function resolveTenderMarkdownForRetrieval(options: {
  tenderMarkdown?: string;
  tenderFormatMarkdown?: string;
  tenderKnowledgeMaterials?: FillRetrievalMaterial[];
}): string {
  return (options.tenderKnowledgeMaterials || []).length
    ? String(options.tenderFormatMarkdown || '')
    : String(options.tenderMarkdown || '');
}

export interface SectionKnowledgeEvidenceItem {
  id: string;
  title?: string;
  content: string;
  resume?: string;
}

export interface SectionKnowledgeReference {
  knowledgeContents: string[];
  tenderContextText: string;
  tenderRequirementText?: string;
  plannedCount: number;
  retrievedCount: number;
  poolSize: number;
  usedItems: SectionKnowledgeEvidenceItem[];
}

export interface SharedSectionKnowledgeInput extends SectionKnowledgeReference {
  hits?: Array<{ id: string; heading?: string; quote?: string; score?: number; role?: string; kind?: string }>;
  stats?: VectorRetrievalStats;
  vectorLog?: string;
  emptyLog?: string;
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

export function collectTenderRequirementParts(options: {
  chapter?: FillRetrievalQueryItem | null;
  parents?: FillRetrievalParent[];
  tenderMarkdown?: string;
  tenderFormatMarkdown?: string;
  tenderKnowledgeMaterials?: FillRetrievalMaterial[];
}): { tenderMarkdown: string; tenderRequirementText: string } {
  const materials = options.tenderKnowledgeMaterials || [];
  const tenderMarkdown = resolveTenderMarkdownForRetrieval(options);
  if (!materials.length) return { tenderMarkdown, tenderRequirementText: '' };
  const retrieved = retrieveFillContext({
    item: options.chapter,
    parents: options.parents,
    tenderMarkdown: '',
    knowledgeItems: materials,
    knowledgeContents: materials,
    generatedMaterials: [],
    enterpriseLimit: 6,
    enterpriseMinScore: 5,
  });
  const tenderRequirementText = retrieved.hits
    .filter((hit) => hit.role === 'enterprise' || hit.kind === 'enterprise')
    .map((hit) => ['### ' + (hit.heading || hit.id), String(hit.quote || '').trim()].filter(Boolean).join('\n'))
    .join('\n\n')
    .trim();
  return { tenderMarkdown, tenderRequirementText };
}

export function buildSectionKnowledgeReference(options: {
  chapter?: FillRetrievalQueryItem | null;
  parents?: FillRetrievalParent[];
  plannedItemIds?: unknown;
  knowledgeItems?: Array<{ id?: string; title?: string; resume?: string; content?: string }>;
  knowledgeContentMap?: Map<string, { content: string }>;
  tenderMarkdown?: string;
  tenderFormatMarkdown?: string;
  tenderKnowledgeMaterials?: FillRetrievalMaterial[];
  generatedMaterials?: FillRetrievalMaterial[];
  maxChars?: number;
}): SectionKnowledgeReference {
  const knowledgeContentMap = options.knowledgeContentMap instanceof Map
    ? options.knowledgeContentMap
    : new Map<string, { content: string }>();
  const knowledgeItems = options.knowledgeItems || [];
  const materials = composeKnowledgeMaterials(knowledgeItems, knowledgeContentMap);
  const planned = resolveKnowledgeContents(options.plannedItemIds, knowledgeContentMap);
  const tenderParts = collectTenderRequirementParts(options);
  const retrieved = retrieveFillContext({
    item: options.chapter,
    parents: options.parents,
    tenderMarkdown: tenderParts.tenderMarkdown,
    knowledgeItems,
    knowledgeContents: materials,
    generatedMaterials: options.generatedMaterials,
    maxChars: options.maxChars,
    enterpriseLimit: 8,
    enterpriseMinScore: 5,
  });

  const plannedIds = normalizeReferenceItemIds(options.plannedItemIds);
  const usedItems: SectionKnowledgeEvidenceItem[] = [];
  const seenIds = new Set<string>();
  for (const id of plannedIds) {
    const item = evidenceItemFrom(id, knowledgeItems, knowledgeContentMap);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    usedItems.push(item);
  }

  const seen = new Set(planned.map((text) => compactKnowledgeText(text)).filter(Boolean));
  const retrievedPassages: string[] = [];
  for (const hit of retrieved.hits.filter((entry) => entry.role === 'enterprise')) {
    const full = String(knowledgeContentMap.get(hit.id)?.content || hit.quote || '').trim();
    const key = compactKnowledgeText(full);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    retrievedPassages.push(full);
    if (!seenIds.has(hit.id)) {
      const item = evidenceItemFrom(hit.id, knowledgeItems, knowledgeContentMap, full);
      if (item) {
        seenIds.add(item.id);
        usedItems.push(item);
      }
    }
  }

  return {
    knowledgeContents: planned.length ? [...planned, ...retrievedPassages] : retrievedPassages,
    tenderContextText: retrieved.text,
    tenderRequirementText: tenderParts.tenderRequirementText,
    plannedCount: planned.length,
    retrievedCount: retrieved.hits.filter((entry) => entry.role === 'enterprise').length,
    poolSize: materials.length,
    usedItems,
  };
}

export type { ContentKnowledgeItem };

export async function buildSectionKnowledgeReferenceAsync(
  options: Parameters<typeof buildSectionKnowledgeReference>[0] & {
    prisma?: PrismaClient | null;
    fetchImpl?: typeof fetch;
    sharedKnowledge?: SharedSectionKnowledgeInput;
  },
): Promise<SectionKnowledgeReference & { vectorStats?: VectorRetrievalStats; vectorLog?: string; emptyLog?: string }> {
  if (options.sharedKnowledge) {
    const tenderParts = collectTenderRequirementParts(options);
    const tenderRetrieved = retrieveFillContext({
      item: options.chapter,
      parents: options.parents,
      tenderMarkdown: tenderParts.tenderMarkdown,
      knowledgeItems: [],
      knowledgeContents: [],
      generatedMaterials: options.generatedMaterials,
      maxChars: options.maxChars,
    });
    return {
      knowledgeContents: options.sharedKnowledge.knowledgeContents,
      tenderContextText: tenderRetrieved.text,
      tenderRequirementText: tenderParts.tenderRequirementText,
      plannedCount: options.sharedKnowledge.plannedCount,
      retrievedCount: options.sharedKnowledge.retrievedCount,
      poolSize: options.sharedKnowledge.poolSize,
      usedItems: options.sharedKnowledge.usedItems,
      vectorStats: options.sharedKnowledge.stats,
      vectorLog: options.sharedKnowledge.vectorLog,
      emptyLog: options.sharedKnowledge.emptyLog,
    };
  }
  const knowledgeContentMap = options.knowledgeContentMap instanceof Map
    ? options.knowledgeContentMap
    : new Map<string, { content: string }>();
  const knowledgeItems = options.knowledgeItems || [];
  const materials = composeKnowledgeMaterials(knowledgeItems, knowledgeContentMap);
  const planned = resolveKnowledgeContents(options.plannedItemIds, knowledgeContentMap);
  const tenderParts = collectTenderRequirementParts(options);
  const retrieved = retrieveFillContext({
    item: options.chapter,
    parents: options.parents,
    tenderMarkdown: tenderParts.tenderMarkdown,
    knowledgeItems,
    knowledgeContents: materials,
    generatedMaterials: options.generatedMaterials,
    maxChars: options.maxChars,
    enterpriseLimit: 8,
    enterpriseMinScore: 5,
  });
  const queryText = buildVectorQueryText([
    options.chapter?.title,
    options.chapter?.description,
    ...(options.parents || []).map((parent) => parent?.title),
    ...expandFillQueryTerms([
      options.chapter?.title,
      options.chapter?.description,
      ...(options.parents || []).map((parent) => parent?.title),
    ].filter(Boolean).join(' ')),
  ]);
  const supplemented = await supplementKnowledgeHitsWithVector({
    queryText,
    lexicalHits: retrieved.hits.filter((entry) => entry.role === 'enterprise'),
    materials,
    limit: 8,
    prisma: options.prisma,
    fetchImpl: options.fetchImpl,
  });
  const plannedIds = normalizeReferenceItemIds(options.plannedItemIds);
  const usedItems: SectionKnowledgeEvidenceItem[] = [];
  const seenIds = new Set<string>();
  for (const id of plannedIds) {
    const item = evidenceItemFrom(id, knowledgeItems, knowledgeContentMap);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    usedItems.push(item);
  }
  const seen = new Set(planned.map((text) => compactKnowledgeText(text)).filter(Boolean));
  const retrievedPassages: string[] = [];
  for (const hit of supplemented.hits) {
    const full = String(knowledgeContentMap.get(hit.id)?.content || hit.quote || '').trim();
    const key = compactKnowledgeText(full);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    retrievedPassages.push(full);
    if (!seenIds.has(hit.id)) {
      const item = evidenceItemFrom(hit.id, knowledgeItems, knowledgeContentMap, full);
      if (item) {
        seenIds.add(item.id);
        usedItems.push(item);
      }
    }
  }
  return {
    knowledgeContents: planned.length ? [...planned, ...retrievedPassages] : retrievedPassages,
    tenderContextText: retrieved.text,
    tenderRequirementText: tenderParts.tenderRequirementText,
    plannedCount: planned.length,
    retrievedCount: supplemented.hits.length,
    poolSize: materials.length,
    usedItems,
    vectorStats: supplemented.stats,
    vectorLog: formatVectorRetrievalLog(supplemented.stats),
  };
}
