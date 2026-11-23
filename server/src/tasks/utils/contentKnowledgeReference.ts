import { retrieveFillContext, type FillRetrievalMaterial, type FillRetrievalParent, type FillRetrievalQueryItem } from './contentFillRetrieval';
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

export interface SectionKnowledgeReference {
  knowledgeContents: string[];
  tenderContextText: string;
  plannedCount: number;
  retrievedCount: number;
  poolSize: number;
}

function compactKnowledgeText(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function buildSectionKnowledgeReference(options: {
  chapter?: FillRetrievalQueryItem | null;
  parents?: FillRetrievalParent[];
  plannedItemIds?: unknown;
  knowledgeItems?: Array<{ id?: string; title?: string; resume?: string; content?: string }>;
  knowledgeContentMap?: Map<string, { content: string }>;
  tenderMarkdown?: string;
  generatedMaterials?: FillRetrievalMaterial[];
  maxChars?: number;
}): SectionKnowledgeReference {
  const knowledgeContentMap = options.knowledgeContentMap instanceof Map
    ? options.knowledgeContentMap
    : new Map<string, { content: string }>();
  const knowledgeItems = options.knowledgeItems || [];
  const materials = composeKnowledgeMaterials(knowledgeItems, knowledgeContentMap);
  const planned = resolveKnowledgeContents(options.plannedItemIds, knowledgeContentMap);
  const retrieved = retrieveFillContext({
    item: options.chapter,
    parents: options.parents,
    tenderMarkdown: options.tenderMarkdown,
    knowledgeItems,
    knowledgeContents: materials,
    generatedMaterials: options.generatedMaterials,
    maxChars: options.maxChars,
    enterpriseLimit: 8,
    enterpriseMinScore: 5,
  });

  const seen = new Set(planned.map((text) => compactKnowledgeText(text)).filter(Boolean));
  const retrievedPassages: string[] = [];
  for (const hit of retrieved.hits.filter((entry) => entry.role === 'enterprise')) {
    const full = String(knowledgeContentMap.get(hit.id)?.content || hit.quote || '').trim();
    const key = compactKnowledgeText(full);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    retrievedPassages.push(full);
  }

  return {
    knowledgeContents: planned.length ? [...planned, ...retrievedPassages] : retrievedPassages,
    tenderContextText: retrieved.text,
    plannedCount: planned.length,
    retrievedCount: retrieved.hits.filter((entry) => entry.role === 'enterprise').length,
    poolSize: materials.length,
  };
}

export type { ContentKnowledgeItem };
