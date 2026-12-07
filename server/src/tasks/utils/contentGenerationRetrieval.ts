import {
  expandFillQueryTerms,
  isRetrievalStopToken,
  retrieveFillContext,
  type FillRetrievalMaterial,
  type FillRetrievalParent,
  type RetrievedFillHit,
} from './contentFillRetrieval';
import { resolveTenderMarkdownForRetrieval } from './contentKnowledgeReference';
import { describeKnowledgeImagesForPrompt } from '../../export/kbImages';
import type { PrismaClient } from '@prisma/client';
import { buildVectorQueryText, formatVectorRetrievalLog, supplementKnowledgeHitsWithVector, type VectorRetrievalStats } from './contentVectorRetrieval';
import { buildGuaranteedOfficialFormatHits, buildOfficialSectionSkeleton, matchOfficialFormSlotsToSection, renderOfficialSkeletonMarkdown } from './officialSectionFill';

export type SectionFillKind = 'prose' | 'field' | 'table';

export interface OfficialSlotLike {
  anchorId: string;
  text?: string;
  location?: string;
  header?: string;
  tableId?: string;
  tableHeaders?: string[];
  nearbyText?: string;
  kind?: string;
  reason?: string;
  agentEligible?: boolean;
}

export interface OutlineNodeLike {
  id?: string;
  title?: string;
  description?: string;
  content?: string;
  contentMode?: string;
  templateFillKind?: string;
  children?: OutlineNodeLike[];
}

export interface SectionFillRequirement {
  sectionId: string;
  title: string;
  description: string;
  parentTitles: string[];
  kind: SectionFillKind;
  needs: string[];
  queries: string[];
  tableHeaders: string[];
  officialSlots: OfficialSlotLike[];
  linkedRequirements: LinkedRequirementHit[];
}

export type SectionEvidenceSource = 'tender' | 'tender-original' | 'tender-knowledge' | 'outline' | 'knowledge' | 'generated';

export interface SectionEvidenceHit {
  source: SectionEvidenceSource;
  id: string;
  heading: string;
  quote: string;
  score: number;
  role?: string;
}

export interface RetrieveSectionEvidenceSources {
  tenderMarkdown?: string;
  tenderOriginalMarkdown?: string;
  outlineItems?: OutlineNodeLike[];
  /** When false, the knowledge base is not searched even if materials are present. */
  knowledgeSelected?: boolean;
  /** Kept for callers that still pass item-level selection; no longer used to pad unrelated items into evidence. */
  knowledgeExplicitlySelected?: boolean;
  knowledgeMaterials?: FillRetrievalMaterial[];
  /** Auto-attached current-project tender knowledge items; searched separately from company materials. */
  tenderKnowledgeMaterials?: FillRetrievalMaterial[];
  /** Official format chapter only, used when tender knowledge is available so requirement text is not searched twice. */
  tenderFormatMarkdown?: string;
  generatedMaterials?: FillRetrievalMaterial[];
  /** Requirements already linked to this official-format chapter. Preferred over lexical search. */
  linkedRequirements?: LinkedRequirementHit[];
  /** Requirement/scoring chunks for lexical fallback when links are missing or incomplete. */
  requirementChunks?: LinkedRequirementHit[];
}

export interface LinkedRequirementHit {
  id?: string;
  title?: string;
  quote?: string;
  kind?: string;
  weight?: string;
  sourceHeading?: string;
}

export interface SectionRetrievalResult {
  requirement: SectionFillRequirement;
  queries: string[];
  hits: SectionEvidenceHit[];
  knowledgeQueried: boolean;
  knowledgeHitCount: number;
  knowledgeEmptyLog?: string;
  tenderKnowledgeQueried?: boolean;
  tenderKnowledgeHitCount?: number;
}

const QUERY_SPLIT = /[\s,，。；;：:、./／（）()【】\[\]"'“”《》#*+\-—_]+/u;

function compact(value: unknown): string {
  return String(value || '').replace(/[\s#*、：:（）()【】\[\]"'《》]/gu, '').toLocaleLowerCase();
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    output.push(text);
  }
  return output;
}

function tokensFrom(value: unknown): string[] {
  return String(value || '')
    .split(QUERY_SPLIT)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

export function inferSectionFillKind(item?: OutlineNodeLike | null): SectionFillKind {
  const id = String(item?.id || '');
  const mode = String(item?.contentMode || '');
  const kind = String(item?.templateFillKind || '');
  if (kind === 'table' || /table/i.test(id) || /表|一览/.test(String(item?.title || ''))) return 'table';
  if (mode === 'template-fill' || kind === 'field' || /field/i.test(id)) return 'field';
  return 'prose';
}

export function matchOfficialSlotsToSection(
  item: OutlineNodeLike,
  parents: FillRetrievalParent[] = [],
  officialSlots: OfficialSlotLike[] = [],
): OfficialSlotLike[] {
  const needles = [item.title, item.description, ...parents.map((parent) => parent.title)]
    .map((value) => compact(value))
    .filter((value) => value.length >= 2);
  if (!needles.length) return [];
  return officialSlots.filter((slot) => {
    const hay = compact([
      slot.text,
      slot.header,
      slot.location,
      slot.nearbyText,
      ...(slot.tableHeaders || []),
    ].join(' '));
    if (!hay) return false;
    return needles.some((needle) => hay.includes(needle) || needle.includes(hay) || (needle.length >= 4 && hay.includes(needle.slice(0, 4))));
  });
}

function distinctiveQueryParts(requirement: Pick<SectionFillRequirement, 'title' | 'description' | 'parentTitles' | 'tableHeaders' | 'officialSlots' | 'linkedRequirements'>): string[] {
  return uniqueStrings([
    requirement.title,
    requirement.description,
    ...requirement.parentTitles,
    ...requirement.tableHeaders,
    ...requirement.officialSlots.flatMap((slot) => [slot.header, slot.text, ...(slot.tableHeaders || [])]),
    ...(requirement.linkedRequirements || []).flatMap((item) => [item.title, item.quote, item.sourceHeading]),
  ]);
}

export function buildSectionQueries(requirement: Pick<SectionFillRequirement, 'title' | 'description' | 'parentTitles' | 'needs' | 'tableHeaders' | 'officialSlots' | 'linkedRequirements'>): string[] {
  const distinctive = distinctiveQueryParts(requirement);
  const raw = uniqueStrings([
    ...distinctive,
    ...expandFillQueryTerms(distinctive.join(' ')),
    ...distinctive.flatMap((value) => tokensFrom(value).filter((token) => !isRetrievalStopToken(token))),
  ]);
  return raw.slice(0, 40);
}

export function deriveSectionFillRequirements(options: {
  item: OutlineNodeLike;
  parents?: FillRetrievalParent[];
  officialSlots?: OfficialSlotLike[];
  linkedRequirements?: LinkedRequirementHit[];
}): SectionFillRequirement {
  const item = options.item || {};
  const parents = options.parents || [];
  const parentTitles = uniqueStrings(parents.map((parent) => parent.title));
  const officialSlots = matchOfficialFormSlotsToSection(item, parents, options.officialSlots || []);
  const linkedRequirements = options.linkedRequirements || [];
  const kind = inferSectionFillKind(item);
  const tableHeaders = uniqueStrings(officialSlots.flatMap((slot) => slot.tableHeaders || (slot.header ? [slot.header] : [])));
  const needs: string[] = [];
  const title = String(item.title || '').trim() || '未命名小节';
  const description = String(item.description || '').trim();
  if (description) needs.push(`按目录说明填写：${description}`);
  if (kind === 'table') {
    needs.push(tableHeaders.length
      ? `填写本节表格，列包括：${tableHeaders.join('、')}`
      : '填写本节表格中要求的行和列，没有依据的单元格标「待补充」');
    if (officialSlots.length) needs.push('按官方表骨架填写对应单元格，不得改列、增删行或另造替代表格；没有依据的单元格标「待补充」');
  } else if (kind === 'field') {
    needs.push(officialSlots.length
      ? '按官方栏位骨架填写对应空位，不得另写替代表格或改字段名；没有依据标「待补充」'
      : '填写本节对应的空白项或固定格式字段');
  } else if (officialSlots.some((slot) => slot.tableId)) {
    needs.push('本节官方表格按原稿骨架填空，表格之外的说明另行撰写，不要混成一次重写');
  } else {
    needs.push(`撰写小节「${title}」的正文，只写有依据的内容`);
  }
  if (!officialSlots.length || kind === 'prose') {
    for (const slot of officialSlots) {
      const label = String(slot.header || slot.text || slot.location || slot.anchorId).trim();
      if (label) needs.push(`官方格式要求：${label}${slot.reason ? `（${slot.reason}）` : ''}`);
    }
  }
  for (const itemRequirement of linkedRequirements) {
    const label = String(itemRequirement.title || itemRequirement.quote || '').trim();
    if (label) {
      const weight = itemRequirement.weight ? `，分值或权重 ${itemRequirement.weight}` : '';
      needs.push(`必须响应：${label}${weight}`);
    }
  }
  const requirement: SectionFillRequirement = {
    sectionId: String(item.id || ''),
    title,
    description,
    parentTitles,
    kind,
    needs: uniqueStrings(needs),
    queries: [],
    tableHeaders,
    officialSlots,
    linkedRequirements,
  };
  requirement.queries = buildSectionQueries(requirement);
  return requirement;
}

function renderLockedOutline(items: OutlineNodeLike[] | undefined, currentId: string): string {
  const lines: string[] = [];
  const visit = (nodes: OutlineNodeLike[] | undefined, depth: number) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      const title = String(node.title || '').trim();
      if (!title && !node.children?.length) continue;
      const current = String(node.id || '') === currentId ? '（当前小节）' : '';
      if (title) lines.push(`${'  '.repeat(depth)}- ${title}${current}`);
      visit(node.children, depth + 1);
    }
  };
  visit(items, 0);
  return lines.join('\n');
}

function outlineToMaterials(items: OutlineNodeLike[] | undefined, currentId: string): FillRetrievalMaterial[] {
  const output: FillRetrievalMaterial[] = [];
  const visit = (nodes: OutlineNodeLike[] | undefined) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      const id = String(node.id || '');
      const title = String(node.title || '').trim();
      const content = [node.description, id === currentId ? '' : node.content].filter((value) => String(value || '').trim()).join('\n');
      if (title || content) output.push({ id: id || title, title: title || id, content });
      visit(node.children);
    }
  };
  visit(items);
  return output;
}

function retagHits(hits: RetrievedFillHit[], source: SectionEvidenceSource): SectionEvidenceHit[] {
  return hits.map((hit) => ({
    source,
    id: hit.id,
    heading: hit.heading,
    quote: hit.quote,
    score: hit.score,
    role: hit.role,
  }));
}

export function knowledgeEmptyLogMessage(materialsCount: number, hitCount: number, queried: boolean): string | undefined {
  if (!queried || hitCount > 0 || materialsCount <= 0) return undefined;
  return `已加载 ${materialsCount} 条素材，但未检索到与本节相关的内容，将仅依据招标文件和其他上下文生成。`;
}

function mergeHits(groups: SectionEvidenceHit[][]): SectionEvidenceHit[] {
  const merged: SectionEvidenceHit[] = [];
  const seen = new Set<string>();
  for (const hit of groups.flat()) {
    const key = compact(`${hit.source}:${hit.heading}:${hit.quote.slice(0, 80)}`);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(hit);
  }
  return merged.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}

/**
 * Retrieve evidence for one section. Knowledge is searched only when the user
 * selected knowledge-base documents; outline-referenced item IDs are not used
 * as a filter by this function — callers should pass the selected documents'
 * full item list.
 */
export function retrieveSectionEvidence(
  requirement: SectionFillRequirement,
  sources: RetrieveSectionEvidenceSources = {},
): SectionRetrievalResult {
  const queryItem = {
    id: requirement.sectionId,
    title: requirement.title,
    description: uniqueStrings([
      requirement.description,
      ...requirement.parentTitles,
      ...requirement.tableHeaders,
      ...requirement.officialSlots.flatMap((slot) => [slot.header, slot.text, ...(slot.tableHeaders || [])]),
      ...requirement.queries,
    ]).join('；'),
    contentMode: requirement.kind === 'prose' ? 'ai-write' : 'template-fill',
    templateFillKind: requirement.kind === 'table' ? 'table' : requirement.kind === 'field' ? 'field' : undefined,
  };
  const parents: FillRetrievalParent[] = requirement.parentTitles.map((title) => ({ title }));
  const knowledgeSelected = Boolean(sources.knowledgeSelected);
  const knowledgeMaterials = knowledgeSelected ? (sources.knowledgeMaterials || []) : [];
  const tenderKnowledgeMaterials = sources.tenderKnowledgeMaterials || [];
  const useTenderKnowledge = tenderKnowledgeMaterials.length > 0;
  const outlineMaterials = outlineToMaterials(sources.outlineItems, requirement.sectionId);
  const tenderMarkdownForSearch = resolveTenderMarkdownForRetrieval({
    tenderMarkdown: sources.tenderMarkdown,
    tenderFormatMarkdown: sources.tenderFormatMarkdown,
    tenderKnowledgeMaterials,
  });
  const originalMarkdownForSearch = useTenderKnowledge ? '' : (sources.tenderOriginalMarkdown || '');

  const tenderResult = retrieveFillContext({
    item: queryItem,
    parents,
    tenderMarkdown: tenderMarkdownForSearch,
    generatedMaterials: outlineMaterials,
    knowledgeItems: [],
    knowledgeContents: [],
  });
  const originalResult = originalMarkdownForSearch
    ? retrieveFillContext({
      item: queryItem,
      parents,
      tenderMarkdown: originalMarkdownForSearch,
      generatedMaterials: [],
      knowledgeItems: [],
      knowledgeContents: [],
    })
    : { hits: [] as RetrievedFillHit[] };

  const existingResult = (sources.generatedMaterials || []).length
    ? retrieveFillContext({
      item: queryItem,
      parents,
      tenderMarkdown: '',
      generatedMaterials: sources.generatedMaterials,
      knowledgeItems: [],
      knowledgeContents: [],
    })
    : { hits: [] as RetrievedFillHit[] };

  let knowledgeHits: SectionEvidenceHit[] = [];
  if (knowledgeSelected) {
    const knowledgeResult = retrieveFillContext({
      item: queryItem,
      parents,
      tenderMarkdown: '',
      knowledgeItems: knowledgeMaterials,
      knowledgeContents: knowledgeMaterials,
      generatedMaterials: [],
      enterpriseLimit: 6,
      enterpriseMinScore: 5,
    });
    knowledgeHits = retagHits(knowledgeResult.hits.filter((hit) => hit.role === 'enterprise' || hit.kind === 'enterprise'), 'knowledge');
  }

  let tenderKnowledgeHits: SectionEvidenceHit[] = [];
  if (useTenderKnowledge) {
    const tenderKnowledgeResult = retrieveFillContext({
      item: queryItem,
      parents,
      tenderMarkdown: '',
      knowledgeItems: tenderKnowledgeMaterials,
      knowledgeContents: tenderKnowledgeMaterials,
      generatedMaterials: [],
      enterpriseLimit: 6,
      enterpriseMinScore: 5,
    });
    tenderKnowledgeHits = retagHits(
      tenderKnowledgeResult.hits.filter((hit) => hit.role === 'enterprise' || hit.kind === 'enterprise'),
      'tender-knowledge',
    ).map((hit) => ({ ...hit, role: 'requirement' }));
  }

  const tenderHits = retagHits(tenderResult.hits.filter((hit) => hit.kind !== 'enterprise' && hit.kind !== 'generated'), 'tender');
  const originalHits = retagHits(originalResult.hits.filter((hit) => hit.kind !== 'enterprise' && hit.kind !== 'generated'), 'tender-original');
  const outlineHits = retagHits(tenderResult.hits.filter((hit) => hit.kind === 'generated'), 'outline');
  const generatedHits = retagHits(existingResult.hits.filter((hit) => hit.kind === 'generated'), 'generated');

  const lockedOutline = renderLockedOutline(sources.outlineItems, requirement.sectionId);
  const outlineTreeHits: SectionEvidenceHit[] = lockedOutline
    ? [{
      source: 'outline',
      id: 'locked-outline',
      heading: '已锁定目录',
      quote: lockedOutline,
      score: 80,
      role: 'generated',
    }]
    : [];

  const linkedRequirementHits: SectionEvidenceHit[] = (sources.linkedRequirements || requirement.linkedRequirements || []).flatMap((item) => {
    const quote = String(item.quote || item.title || '').trim();
    if (!quote) return [];
    return [{
      source: 'tender' as const,
      id: String(item.id || `linked-${item.title || quote.slice(0, 12)}`),
      heading: String(item.title || item.sourceHeading || '已挂接要求'),
      quote,
      score: 100,
      role: 'requirement',
    }];
  });
  const lexicalRequirementHits: SectionEvidenceHit[] = (linkedRequirementHits.length || useTenderKnowledge)
    ? []
    : (sources.requirementChunks || []).flatMap((item) => {
      const quote = String(item.quote || '').trim();
      const heading = String(item.title || item.sourceHeading || '').trim();
      if (!quote) return [];
      const hay = `${heading} ${quote}`;
      const matched = requirement.queries.some((query) => query && hay.includes(query));
      if (!matched) return [];
      return [{
        source: 'tender' as const,
        id: String(item.id || `req-${heading || quote.slice(0, 12)}`),
        heading: heading || '招标要求',
        quote,
        score: 70,
        role: 'requirement',
      }];
    });

  const officialFormatHits = buildGuaranteedOfficialFormatHits(requirement);
  const hits = mergeHits([
    officialFormatHits,
    linkedRequirementHits,
    tenderKnowledgeHits,
    lexicalRequirementHits,
    tenderHits,
    originalHits,
    outlineTreeHits,
    outlineHits,
    knowledgeHits,
    generatedHits,
  ]).filter((hit, index, all) => {
    if (!useTenderKnowledge) return true;
    const tenderLike = hit.source === 'tender' || hit.source === 'tender-original' || hit.source === 'tender-knowledge';
    if (!tenderLike || hit.role === 'format-instruction') return true;
    const key = compact(hit.quote);
    if (!key) return true;
    return all.findIndex((other) => (other.source === 'tender' || other.source === 'tender-original' || other.source === 'tender-knowledge') && other.role !== 'format-instruction' && compact(other.quote) === key) === index;
  });
  return {
    requirement,
    queries: requirement.queries,
    hits,
    knowledgeQueried: knowledgeSelected,
    knowledgeHitCount: knowledgeHits.length,
    knowledgeEmptyLog: knowledgeEmptyLogMessage(knowledgeMaterials.length, knowledgeHits.length, knowledgeSelected),
    tenderKnowledgeQueried: useTenderKnowledge,
    tenderKnowledgeHitCount: tenderKnowledgeHits.length,
  };
}


function officialRequirementSkeletonMarkdown(requirement: SectionFillRequirement): string {
  const skeleton = buildOfficialSectionSkeleton(requirement.title, requirement.officialSlots);
  if (!skeleton) {
    return requirement.officialSlots.length
      ? `## 官方格式槽位\n${requirement.officialSlots.map((slot) => `- ${slot.anchorId}: ${slot.header || slot.text || slot.location || ''}`).join('\n')}`
      : '';
  }
  return `## 官方表骨架（结构固定，只填空位）\n${renderOfficialSkeletonMarkdown(skeleton)}`;
}

export function renderSectionRequirementMarkdown(requirement: SectionFillRequirement): string {
  const lines = [
    `# 本节需要填写的内容`,
    `章节ID: ${requirement.sectionId || 'unknown'}`,
    `章节标题: ${requirement.title}`,
    `填写类型: ${requirement.kind}`,
    requirement.parentTitles.length ? `上级目录: ${requirement.parentTitles.join(' / ')}` : '',
    requirement.description ? `目录说明: ${requirement.description}` : '',
    '',
    '## 需要填入的要点',
    ...(requirement.needs.length ? requirement.needs.map((need, index) => `${index + 1}. ${need}`) : ['1. 撰写本节正文']),
    '',
    requirement.tableHeaders.length ? `## 表格列\n${requirement.tableHeaders.map((header) => `- ${header}`).join('\n')}` : '',
    officialRequirementSkeletonMarkdown(requirement),
    '',
    '## 检索查询词',
    requirement.queries.map((query) => `- ${query}`).join('\n') || '- （无）',
  ];
  return lines.filter((line, index, all) => line !== '' || all[index - 1] !== '').join('\n').trim();
}

export function renderSectionEvidenceMarkdown(result: SectionRetrievalResult): string {
  if (!result.hits.length) {
    return [
      '# 检索结果',
      '未检索到可引用的依据。没有依据的位置必须标「待补充」，不得编造。',
      result.knowledgeQueried ? '已检索用户选择的企业知识库。' : '本次未选择企业知识库，没有检索企业素材。',
      result.tenderKnowledgeQueried ? ('已自动检索本项目招标文件知识库，命中 ' + String(result.tenderKnowledgeHitCount || 0) + ' 条招标要求。') : '',
    ].join('\n');
  }
  const labels: Record<SectionEvidenceSource, string> = {
    tender: '招标要求',
    'tender-original': '招标要求',
    'tender-knowledge': '招标要求',
    outline: '已锁定目录',
    knowledge: '企业素材',
    generated: '已生成小节',
  };
  const groups = new Map<SectionEvidenceSource, SectionEvidenceHit[]>();
  for (const hit of result.hits) {
    const list = groups.get(hit.source) || [];
    list.push(hit);
    groups.set(hit.source, list);
  }
  const parts = ['# 检索结果', '下列摘录是填写本节的唯一事实依据。只能引用这里出现的内容，没有依据就标「待补充」。'];
  if (result.tenderKnowledgeQueried) {
    parts.push('已自动检索本项目招标文件知识库，命中 ' + String(result.tenderKnowledgeHitCount || 0) + ' 条招标要求。');
  }
  if (result.knowledgeQueried) {
    parts.push('已检索企业知识库，命中 ' + String(result.knowledgeHitCount) + ' 条企业素材。');
    if (result.knowledgeEmptyLog) parts.push(result.knowledgeEmptyLog);
  } else parts.push('本次未选择企业知识库，没有检索企业素材。');
  const formatHits = result.hits.filter((hit) => hit.role === 'format-instruction');
  if (formatHits.length) {
    parts.push('## 投标文件格式原文（已保证纳入）');
    for (const hit of formatHits) {
      parts.push(`### ${hit.heading || hit.id}\n来源: ${hit.source} / ${hit.id}\n${describeKnowledgeImagesForPrompt(hit.quote)}`);
    }
  }
  for (const source of ['tender-knowledge', 'tender', 'tender-original', 'outline', 'knowledge', 'generated'] as SectionEvidenceSource[]) {
    const hits = (groups.get(source) || []).filter((hit) => hit.role !== 'format-instruction');
    if (!hits.length) continue;
    parts.push(`## ${labels[source]}`);
    for (const hit of hits) {
      parts.push(`### ${hit.heading || hit.id}\n来源: ${source} / ${hit.id}\n${describeKnowledgeImagesForPrompt(hit.quote)}`);
    }
  }
  return parts.join('\n\n');
}

export function buildEvidenceCorpusFromHits(hits: SectionEvidenceHit[]): string {
  return hits.map((hit) => `${hit.heading}\n${describeKnowledgeImagesForPrompt(hit.quote)}`).join('\n\n');
}

export async function retrieveSectionEvidenceAsync(
  requirement: SectionFillRequirement,
  sources: RetrieveSectionEvidenceSources = {},
  extras: {
    prisma?: PrismaClient | null;
    fetchImpl?: typeof fetch;
    sharedKnowledge?: {
      hits?: Array<{ id: string; heading?: string; quote?: string; score?: number; role?: string; kind?: string }>;
      usedItems?: Array<{ id: string; title?: string; content: string; resume?: string }>;
      stats?: VectorRetrievalStats;
      vectorLog?: string;
      emptyLog?: string;
    };
  } = {},
): Promise<SectionRetrievalResult & { vectorStats?: VectorRetrievalStats; vectorLog?: string }> {
  const result = retrieveSectionEvidence(requirement, sources);
  const tenderKnowledgeMaterials = sources.tenderKnowledgeMaterials || [];
  const useTenderKnowledge = tenderKnowledgeMaterials.length > 0;
  if (!sources.knowledgeSelected && !useTenderKnowledge) return result;
  let working = result;
  if (useTenderKnowledge) {
    const queryText = buildVectorQueryText([
      requirement.title,
      requirement.description,
      ...requirement.parentTitles,
      ...requirement.queries,
      ...requirement.needs,
    ]);
    const lexicalTender = result.hits.filter((hit) => hit.source === 'tender-knowledge');
    const notTenderKb = result.hits.filter((hit) => hit.source !== 'tender-knowledge');
    const supplementedTender = await supplementKnowledgeHitsWithVector({
      queryText,
      lexicalHits: lexicalTender.map((hit) => ({
        id: hit.id,
        heading: hit.heading,
        quote: hit.quote,
        score: hit.score,
        role: hit.role,
        kind: 'enterprise',
      })),
      materials: tenderKnowledgeMaterials,
      limit: 6,
      prisma: extras.prisma,
      fetchImpl: extras.fetchImpl,
    });
    const tenderKnowledgeHits = retagHits(supplementedTender.hits, 'tender-knowledge').map((hit) => ({ ...hit, role: 'requirement' as const }));
    working = {
      ...result,
      hits: mergeHits([notTenderKb, tenderKnowledgeHits]),
      tenderKnowledgeQueried: true,
      tenderKnowledgeHitCount: tenderKnowledgeHits.length,
      vectorStats: supplementedTender.stats,
      vectorLog: formatVectorRetrievalLog(supplementedTender.stats),
    };
  }
  if (!sources.knowledgeSelected) return working;
  if (extras.sharedKnowledge) {
    const others = working.hits.filter((hit) => hit.source !== 'knowledge');
    const usedItems = extras.sharedKnowledge.usedItems || [];
    const knowledgeHits = usedItems.length
      ? usedItems.map((item, index) => ({
        source: 'knowledge' as const,
        id: item.id,
        heading: String(item.title || '').trim() || item.id,
        quote: String(item.content || item.resume || '').trim(),
        score: Math.max(1, 80 - index),
        role: 'enterprise',
      }))
      : retagHits((extras.sharedKnowledge.hits || []).map((hit) => ({
        id: hit.id,
        heading: hit.heading || hit.id,
        quote: hit.quote || '',
        score: hit.score || 0,
        role: hit.role,
        kind: hit.kind || 'enterprise',
      })), 'knowledge');
    return {
      ...working,
      hits: mergeHits([others, knowledgeHits]),
      knowledgeHitCount: knowledgeHits.length,
      knowledgeEmptyLog: extras.sharedKnowledge.emptyLog || knowledgeEmptyLogMessage((sources.knowledgeMaterials || []).length, knowledgeHits.length, true),
      vectorStats: extras.sharedKnowledge.stats,
      vectorLog: [working.vectorLog, extras.sharedKnowledge.vectorLog].filter(Boolean).join('\n'),
    };
  }
  const knowledgeMaterials = sources.knowledgeMaterials || [];
  const lexical = working.hits.filter((hit) => hit.source === 'knowledge');
  const others = working.hits.filter((hit) => hit.source !== 'knowledge');
  const cap = sources.knowledgeExplicitlySelected ? 8 : 6;
  const supplemented = await supplementKnowledgeHitsWithVector({
    queryText: buildVectorQueryText([
      requirement.title,
      requirement.description,
      ...requirement.parentTitles,
      ...requirement.queries,
      ...requirement.needs,
    ]),
    lexicalHits: lexical.map((hit) => ({
      id: hit.id,
      heading: hit.heading,
      quote: hit.quote,
      score: hit.score,
      role: hit.role,
      kind: 'enterprise',
    })),
    materials: knowledgeMaterials,
    limit: cap,
    prisma: extras.prisma,
    fetchImpl: extras.fetchImpl,
  });
  const knowledgeHits = retagHits(supplemented.hits, 'knowledge');
  return {
    ...working,
    hits: mergeHits([others, knowledgeHits]),
    knowledgeHitCount: knowledgeHits.length,
    knowledgeEmptyLog: knowledgeEmptyLogMessage(knowledgeMaterials.length, knowledgeHits.length, true),
    vectorStats: supplemented.stats || working.vectorStats,
    vectorLog: [working.vectorLog, formatVectorRetrievalLog(supplemented.stats)].filter(Boolean).join('\n'),
  };
}
