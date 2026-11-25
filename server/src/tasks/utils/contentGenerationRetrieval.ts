import {
  expandFillQueryTerms,
  isRetrievalStopToken,
  retrieveFillContext,
  type FillRetrievalMaterial,
  type FillRetrievalParent,
  type RetrievedFillHit,
} from './contentFillRetrieval';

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
}

export type SectionEvidenceSource = 'tender' | 'tender-original' | 'outline' | 'knowledge' | 'generated';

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
  /** When true, the materials were explicitly item-picked and should remain evidence even if wording differs. */
  knowledgeExplicitlySelected?: boolean;
  knowledgeMaterials?: FillRetrievalMaterial[];
  generatedMaterials?: FillRetrievalMaterial[];
}

export interface SectionRetrievalResult {
  requirement: SectionFillRequirement;
  queries: string[];
  hits: SectionEvidenceHit[];
  knowledgeQueried: boolean;
  knowledgeHitCount: number;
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

function distinctiveQueryParts(requirement: Pick<SectionFillRequirement, 'title' | 'description' | 'parentTitles' | 'tableHeaders' | 'officialSlots'>): string[] {
  return uniqueStrings([
    requirement.title,
    requirement.description,
    ...requirement.parentTitles,
    ...requirement.tableHeaders,
    ...requirement.officialSlots.flatMap((slot) => [slot.header, slot.text, ...(slot.tableHeaders || [])]),
  ]);
}

export function buildSectionQueries(requirement: Pick<SectionFillRequirement, 'title' | 'description' | 'parentTitles' | 'needs' | 'tableHeaders' | 'officialSlots'>): string[] {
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
}): SectionFillRequirement {
  const item = options.item || {};
  const parents = options.parents || [];
  const parentTitles = uniqueStrings(parents.map((parent) => parent.title));
  const officialSlots = matchOfficialSlotsToSection(item, parents, options.officialSlots || []);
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
  } else if (kind === 'field') {
    needs.push('填写本节对应的空白项或固定格式字段');
  } else {
    needs.push(`撰写小节「${title}」的正文，只写有依据的内容`);
  }
  for (const slot of officialSlots) {
    const label = String(slot.header || slot.text || slot.location || slot.anchorId).trim();
    if (label) needs.push(`官方格式要求：${label}${slot.reason ? `（${slot.reason}）` : ''}`);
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
  const outlineMaterials = outlineToMaterials(sources.outlineItems, requirement.sectionId);

  const tenderResult = retrieveFillContext({
    item: queryItem,
    parents,
    tenderMarkdown: sources.tenderMarkdown || '',
    generatedMaterials: outlineMaterials,
    knowledgeItems: [],
    knowledgeContents: [],
  });
  const originalResult = sources.tenderOriginalMarkdown
    ? retrieveFillContext({
      item: queryItem,
      parents,
      tenderMarkdown: sources.tenderOriginalMarkdown,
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
    if (sources.knowledgeExplicitlySelected) {
      const seen = new Set(knowledgeHits.map((hit) => hit.id));
      for (const material of knowledgeMaterials) {
        const id = String(material.id || '').trim();
        const quote = String(material.content || material.resume || '').trim();
        if (!id || !quote || seen.has(id)) continue;
        knowledgeHits.push({
          source: 'knowledge',
          id,
          heading: String(material.title || '').trim() || id,
          quote,
          score: 4,
          role: 'enterprise',
        });
        seen.add(id);
        if (knowledgeHits.length >= 8) break;
      }
    }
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

  const hits = mergeHits([tenderHits, originalHits, outlineTreeHits, outlineHits, knowledgeHits, generatedHits]);
  return {
    requirement,
    queries: requirement.queries,
    hits,
    knowledgeQueried: knowledgeSelected,
    knowledgeHitCount: knowledgeHits.length,
  };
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
    requirement.officialSlots.length ? `## 官方格式槽位\n${requirement.officialSlots.map((slot) => `- ${slot.anchorId}: ${slot.header || slot.text || slot.location || ''}`).join('\n')}` : '',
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
      result.knowledgeQueried ? '已检索用户选择的知识库文档。' : '本次未选择知识库，没有检索知识库。',
    ].join('\n');
  }
  const labels: Record<SectionEvidenceSource, string> = {
    tender: '招标解析稿',
    'tender-original': '招标原稿解析',
    outline: '已锁定目录',
    knowledge: '知识库',
    generated: '已生成小节',
  };
  const groups = new Map<SectionEvidenceSource, SectionEvidenceHit[]>();
  for (const hit of result.hits) {
    const list = groups.get(hit.source) || [];
    list.push(hit);
    groups.set(hit.source, list);
  }
  const parts = ['# 检索结果', '下列摘录是填写本节的唯一事实依据。只能引用这里出现的内容，没有依据就标「待补充」。'];
  if (result.knowledgeQueried) parts.push(`已检索知识库，命中 ${result.knowledgeHitCount} 条。`);
  else parts.push('本次未选择知识库，没有检索知识库。');
  for (const source of ['tender', 'tender-original', 'outline', 'knowledge', 'generated'] as SectionEvidenceSource[]) {
    const hits = groups.get(source);
    if (!hits?.length) continue;
    parts.push(`## ${labels[source]}`);
    for (const hit of hits) {
      parts.push(`### ${hit.heading || hit.id}\n来源: ${source} / ${hit.id}\n${hit.quote}`);
    }
  }
  return parts.join('\n\n');
}

export function buildEvidenceCorpusFromHits(hits: SectionEvidenceHit[]): string {
  return hits.map((hit) => `${hit.heading}\n${hit.quote}`).join('\n\n');
}
