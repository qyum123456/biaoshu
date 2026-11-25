export type FillSourceKind =
  | 'project-info'
  | 'instructions'
  | 'requirements'
  | 'contract'
  | 'scoring'
  | 'format'
  | 'enterprise'
  | 'generated'
  | 'other';

export type FillHitRole = 'requirement' | 'format-instruction' | 'enterprise' | 'generated';

export interface FillRetrievalQueryItem {
  id?: string;
  title?: string;
  description?: string;
  contentMode?: string;
  templateFillKind?: string;
}

export interface FillRetrievalParent {
  title?: string;
}

export interface FillRetrievalMaterial {
  id?: string;
  title?: string;
  content?: string;
  resume?: string;
}

export interface FillCorpusChunk {
  id: string;
  heading: string;
  titlePath: string[];
  text: string;
  kind: FillSourceKind;
}

export interface RetrievedFillHit {
  id: string;
  heading: string;
  kind: FillSourceKind;
  role: FillHitRole;
  quote: string;
  score: number;
}

export interface RetrieveFillContextOptions {
  item?: FillRetrievalQueryItem | null;
  parents?: FillRetrievalParent[];
  tenderMarkdown?: string;
  knowledgeItems?: FillRetrievalMaterial[];
  knowledgeContents?: FillRetrievalMaterial[];
  generatedMaterials?: FillRetrievalMaterial[];
  maxChars?: number;
  enterpriseLimit?: number;
  enterpriseMinScore?: number;
}

const DEFAULT_MAX_CHARS = 14000;
const MAX_CHUNK_CHARS = 1800;
const TOC_LEADER_RE = /\.{3,}\s*\d+\s*$/u;
const FORMAT_TITLE_RE = /(?:投标|响应|报价)?文件格式|投标文件的?组成/u;
const NOT_FORMAT_TITLE_RE = /评标办法|投标人须知/u;

function normalizeSpace(value: unknown): string {
  return String(value || '').replace(/\r\n?/g, '\n').trim();
}

function stripHeadingNumber(title: string): string {
  return String(title || '')
    .replace(/^\s*(?:#{1,6}\s+)?(?:第[\d零〇一二三四五六七八九十百千万]+[章节篇部分]|[0-9]+(?:\.[0-9]+)*)\s*/u, '')
    .trim();
}

function compactText(value: unknown): string {
  return String(value || '').replace(/[\s#*、：:（）()【】\[\]"'《》]/gu, '').toLocaleLowerCase();
}

/** Boilerplate tokens that should not decide whether a chunk is relevant. */
const RETRIEVAL_STOP_TOKENS = new Set([
  '填写', '本节', '本章', '小节', '正文', '内容', '依据', '要求', '格式', '官方',
  '说明', '应当', '必须', '不得', '按照', '提供', '以及', '进行', '相关', '包括',
  '对应', '空白', '固定', '撰写', '目录', '查询', '类型', '没有', '具体', '缺失',
  '待补充', '只写', '完整', '输出', '返回', '当前', '节点', '位置', '字段', '列和',
  '行列', '标书', '文件', '投标文件', '响应文件', '招标文件',
]);

export function isRetrievalStopToken(token: string): boolean {
  const compact = compactText(token);
  if (compact.length < 2) return true;
  return RETRIEVAL_STOP_TOKENS.has(compact);
}

const QUERY_ALIAS_RULES: Array<{ pattern: RegExp; terms: string[] }> = [
  { pattern: /投标函|响应函/u, terms: ['投标有效期', '项目名称', '项目编号', '投标总价', '交货期'] },
  { pattern: /授权委托|授权书|委托书/u, terms: ['法定代表人', '授权代表', '委托代理人', '身份证', '授权'] },
  { pattern: /法定代表人(?:资格)?证明|身份证明/u, terms: ['法定代表人', '职务', '身份证'] },
  { pattern: /开标一览表|投标一览表/u, terms: ['投标总价', '交货期', '项目名称', '投标报价'] },
  { pattern: /基本(?:情况|信息)(?:表)?/u, terms: ['投标人名称', '法定代表人', '地址', '统一社会信用代码', '成立日期', '注册资本'] },
  { pattern: /分项报价|报价表/u, terms: ['单价', '合价', '投标总价', '数量'] },
  { pattern: /技术方案|技术响应|技术规格|技术标/u, terms: ['采购需求', '技术要求', '规格', '性能', '指标', '系统'] },
  { pattern: /质量保证|质保|售后服务/u, terms: ['质量保证期', '验收', '运维', '巡检', '响应时间', '故障', '服务'] },
  { pattern: /服务方案|实施方案|运维/u, terms: ['人员', '计划', '进度', '培训', '运维', '巡检', '响应'] },
  { pattern: /商务(?:偏差|响应|部分)/u, terms: ['投标人须知', '合同条款', '付款', '交货'] },
  { pattern: /项目团队|项目人员|拟派/u, terms: ['项目经理', '职称', '类似业绩', '身份证'] },
  { pattern: /业绩|类似项目/u, terms: ['合同金额', '完成时间', '采购人'] },
];

const IDENTITY_QUERY_TERMS = [
  '投标人名称', '法定代表人', '授权代表', '委托代理人', '住所', '地址',
  '开户行', '账号', '统一社会信用代码',
];

export function expandFillQueryTerms(text: string): string[] {
  const source = String(text || '');
  if (!source.trim()) return [];
  const extra: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    const value = String(term || '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    extra.push(value);
  };
  for (const rule of QUERY_ALIAS_RULES) {
    if (rule.pattern.test(source)) rule.terms.forEach(add);
  }
  if (/授权|委托|法定代表人|基本情况|基本信息|投标函|响应函|资格证明|开户|保证金|一览表|投标人名称/u.test(source)) {
    IDENTITY_QUERY_TERMS.forEach(add);
  }
  return extra;
}

function preferredRequirementKinds(queryText: string, templateFill: boolean): FillSourceKind[] {
  const kinds: FillSourceKind[] = [];
  if (/技术|方案|规格|产品|性能|系统|采购需求|指标/u.test(queryText)) kinds.push('requirements');
  if (/合同|验收|质保|交付|付款|工期|售后|运维|服务/u.test(queryText)) kinds.push('contract');
  if (/评分|偏离|资格|商务/u.test(queryText)) kinds.push('scoring');
  if (templateFill || /投标函|响应函|授权|证明|基本情况|基本信息|一览表|报价/u.test(queryText)) {
    kinds.push('project-info', 'instructions');
  }
  return [...new Set(kinds)];
}

function isProceduralBodyLine(title: string): boolean {
  const text = String(title || '').trim();
  if (text.length > 40) return true;
  if (/[，。；;]/.test(text)) return true;
  return /应当|必须|不得|承诺将|及时上报/.test(text);
}

interface ParsedHeading {
  level: number;
  title: string;
  number: string;
  raw: string;
}

function parseHeading(line: string): ParsedHeading | null {
  const trimmed = String(line || '').trim();
  if (!trimmed || TOC_LEADER_RE.test(trimmed) || isProceduralBodyLine(trimmed)) return null;

  const markdown = /^(#{1,6})\s+(.+)$/.exec(trimmed);
  if (markdown) {
    const raw = markdown[2].trim();
    const numbered = /^(\d+(?:\.\d+)*)(?:\s+|、)(\S.*)$/.exec(raw);
    return {
      level: markdown[1].length,
      title: stripHeadingNumber(raw),
      number: numbered?.[1] || '',
      raw,
    };
  }

  const numbered = /^(\d+(?:\.\d+)*)(?:\s+|、)(\S.{0,80})$/.exec(trimmed);
  if (numbered) {
    return {
      level: numbered[1].split('.').length,
      title: numbered[2].trim(),
      number: numbered[1],
      raw: trimmed,
    };
  }

  const chapter = /^(第[\d零〇一二三四五六七八九十百千万]+[章节篇部分])\s*(\S.{0,80})$/.exec(trimmed);
  if (chapter) {
    return {
      level: 1,
      title: chapter[2].trim(),
      number: chapter[1],
      raw: trimmed,
    };
  }

  return null;
}

function isFormatSectionTitle(title: string): boolean {
  const text = String(title || '');
  return FORMAT_TITLE_RE.test(text) && !NOT_FORMAT_TITLE_RE.test(text);
}

function majorChapterKey(number: string): string {
  if (!number) return '';
  if (number.startsWith('第')) return number;
  return number.split('.')[0] || '';
}

function classifyTitle(titlePath: string[], isFormat: boolean): FillSourceKind {
  if (isFormat) return 'format';
  const text = titlePath.join(' ');
  if (/项目概况|项目简介|招标公告|采购公告|投标邀请|项目基本信息/u.test(text)) return 'project-info';
  if (/投标人须知|编制要求|递交|密封|封装|偏离/u.test(text)) return 'instructions';
  if (/技术要求|采购需求|规格|性能指标|技术规格|商务要求|资格要求|符合性/u.test(text)) return 'requirements';
  if (/合同|验收|交付|质保|付款|工期|运维|售后|巡检/u.test(text)) return 'contract';
  if (/评标|评分标准|废标|否决性/u.test(text)) return 'scoring';
  return 'other';
}

function splitOversizedText(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const source = normalizeSpace(text);
  if (source.length <= maxChars) return source ? [source] : [];
  const paragraphs = source.split(/\n{2,}/);
  const parts: string[] = [];
  let buffer = '';
  const push = () => {
    const value = buffer.trim();
    if (value) parts.push(value);
    buffer = '';
  };
  for (const paragraph of paragraphs) {
    if (!buffer) {
      if (paragraph.length <= maxChars) {
        buffer = paragraph;
        continue;
      }
      for (let index = 0; index < paragraph.length; index += maxChars) {
        parts.push(paragraph.slice(index, index + maxChars));
      }
      continue;
    }
    if (`${buffer}\n\n${paragraph}`.length <= maxChars) {
      buffer = `${buffer}\n\n${paragraph}`;
      continue;
    }
    push();
    buffer = paragraph.length <= maxChars ? paragraph : '';
    if (!buffer) {
      for (let index = 0; index < paragraph.length; index += maxChars) {
        parts.push(paragraph.slice(index, index + maxChars));
      }
    }
  }
  push();
  return parts;
}

export function splitTenderIntoFillChunks(markdown: unknown): FillCorpusChunk[] {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const chunks: FillCorpusChunk[] = [];
  let titlePath: string[] = [];
  let heading = '招标文件开头';
  let number = '';
  let isFormat = false;
  let formatMajor = '';
  let formatLevel = 1;
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    buffer = [];
    if (!text) return;
    const parts = splitOversizedText(text);
    parts.forEach((part, index) => {
      chunks.push({
        id: `tender-${chunks.length + 1}`,
        heading: index ? `${heading}（续）` : heading,
        titlePath: heading === '招标文件开头' ? [] : [...titlePath],
        text: part,
        kind: classifyTitle(titlePath.length ? titlePath : [heading], isFormat),
      });
    });
  };

  for (const line of lines) {
    const parsed = parseHeading(line);
    if (!parsed) {
      buffer.push(line);
      continue;
    }

    flush();
    const nextPath = titlePath.slice(0, Math.max(0, parsed.level - 1));
    nextPath[parsed.level - 1] = parsed.title || parsed.raw;
    titlePath = nextPath.filter(Boolean);
    heading = parsed.raw || parsed.title;
    number = parsed.number;

    if (isFormatSectionTitle(parsed.title) || isFormatSectionTitle(parsed.raw)) {
      isFormat = true;
      formatMajor = majorChapterKey(parsed.number);
      formatLevel = parsed.level;
    } else if (isFormat) {
      const nextMajor = majorChapterKey(parsed.number);
      const leftFormatChapter = Boolean(formatMajor && nextMajor && nextMajor !== formatMajor && !String(parsed.number).startsWith(`${formatMajor}.`));
      const leftFormatLevel = !parsed.number && parsed.level <= formatLevel && !isFormatSectionTitle(parsed.title);
      if (leftFormatChapter || leftFormatLevel) isFormat = false;
    }

    void number;
  }

  flush();
  return chunks;
}

function tokenize(value: unknown): string[] {
  const text = stripHeadingNumber(normalizeSpace(value));
  if (!text) return [];
  const parts = text
    .split(/[\s,，。；;：:、./／（）()【】\[\]"'“”《》#*+\-—_]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  const tokens = new Set(parts);
  for (const part of parts) {
    if (!/[\u4e00-\u9fff]/.test(part) || part.length < 4) continue;
    for (let index = 0; index <= part.length - 2; index += 1) {
      tokens.add(part.slice(index, index + 2));
    }
  }
  return [...tokens];
}

function buildQuery(item?: FillRetrievalQueryItem | null, parents: FillRetrievalParent[] = []): { text: string; tokens: string[] } {
  const base = [
    item?.title,
    item?.description,
    ...parents.map((parent) => parent?.title),
  ].filter(Boolean).join(' ');
  const text = [base, ...expandFillQueryTerms(base)].filter(Boolean).join(' ');
  const tokens = tokenize(text).filter((token) => !isRetrievalStopToken(token) || compactText(token).length >= 4);
  return { text, tokens };
}

function isTemplateFillItem(item?: FillRetrievalQueryItem | null): boolean {
  const id = String(item?.id || '');
  return item?.contentMode === 'template-fill'
    || Boolean(item?.templateFillKind)
    || /^format-part-\d+-(?:field|table|node)-\d+(?:-node-\d+)*$/u.test(id)
    || /^format-attachment-\d+$/u.test(id);
}

function kindBoost(kind: FillSourceKind, queryText: string, templateFill: boolean): number {
  if (kind === 'format') return 0;
  if (kind === 'project-info') return templateFill || /项目|投标人|编号|名称/u.test(queryText) ? 10 : 4;
  if (kind === 'instructions') return 8;
  if (kind === 'requirements') return /技术|方案|规格|产品|性能|系统/u.test(queryText) ? 12 : 6;
  if (kind === 'contract') return /合同|验收|质保|交付|付款|工期/u.test(queryText) ? 12 : 4;
  if (kind === 'scoring') return /评分|响应|偏离|资格|商务/u.test(queryText) ? 10 : 3;
  if (kind === 'enterprise') return 8;
  if (kind === 'generated') return 6;
  return 2;
}

function overlapScore(chunk: FillCorpusChunk, tokens: string[], queryText: string): number {
  if (!chunk.text && !chunk.heading) return 0;
  const headingCompact = compactText(chunk.heading + chunk.titlePath.join(''));
  const bodyCompact = compactText(chunk.text);
  let score = 0;
  for (const token of tokens) {
    const compact = compactText(token);
    if (!compact || isRetrievalStopToken(token)) continue;
    if (headingCompact.includes(compact)) score += Math.min(12, compact.length * 3);
    else if (bodyCompact.includes(compact)) score += Math.min(6, compact.length);
  }
  const titleCompact = compactText(stripHeadingNumber(String(queryText || '').split(/\s+/)[0] || ''));
  if (titleCompact && !isRetrievalStopToken(titleCompact) && headingCompact.includes(titleCompact)) score += 16;
  return score;
}

function scoreChunk(chunk: FillCorpusChunk, tokens: string[], queryText: string, templateFill: boolean): number {
  const overlap = overlapScore(chunk, tokens, queryText);
  if (overlap <= 0) return 0;
  return overlap + kindBoost(chunk.kind, queryText, templateFill);
}

function materialToChunk(material: FillRetrievalMaterial, kind: FillSourceKind, index: number): FillCorpusChunk {
  const heading = normalizeSpace(material.title) || (kind === 'enterprise' ? '企业资料' : '已生成章节');
  const text = normalizeSpace(material.content || material.resume);
  return {
    id: material.id || `${kind}-${index + 1}`,
    heading,
    titlePath: [heading],
    text,
    kind,
  };
}

function trimQuote(text: string, limit = MAX_CHUNK_CHARS): string {
  const value = normalizeSpace(text);
  if (value.length <= limit) return value;
  return `${value.slice(0, limit).trim()}…`;
}

function pickHits(chunks: FillCorpusChunk[], options: {
  tokens: string[];
  queryText: string;
  templateFill: boolean;
  role: FillHitRole;
  limit: number;
  minScore?: number;
}): RetrievedFillHit[] {
  const scored = chunks
    .map((chunk) => ({
      chunk,
      score: scoreChunk(chunk, options.tokens, options.queryText, options.templateFill),
    }))
    .filter((entry) => entry.score >= (options.minScore ?? 4) && entry.chunk.text.trim())
    .sort((left, right) => right.score - left.score || left.chunk.id.localeCompare(right.chunk.id));

  const hits: RetrievedFillHit[] = [];
  const seen = new Set<string>();
  for (const entry of scored) {
    const key = compactText(entry.chunk.heading + entry.chunk.text.slice(0, 80));
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({
      id: entry.chunk.id,
      heading: entry.chunk.heading,
      kind: entry.chunk.kind,
      role: options.role,
      quote: trimQuote(entry.chunk.text),
      score: entry.score,
    });
    if (hits.length >= options.limit) break;
  }
  return hits;
}

function renderHitSection(title: string, hits: RetrievedFillHit[], note?: string): string {
  if (!hits.length) return '';
  const heading = note ? `${title}（${note}）` : title;
  return [heading, ...hits.map((hit) => `### ${hit.heading}\n${hit.quote}`)].join('\n\n');
}

const IDENTIFIER_LABEL = /^(项目名称|项目编号|招标编号|采购编号|政府采购计划编号|包号|标段(?:（包号）)?|招标人|采购人|采购单位)\s*[：:]\s*(.+)$/u;

function isBlankIdentifierValue(value: string): boolean {
  const text = String(value || '').trim();
  if (!text) return true;
  const compact = text.replace(/[\s_＿\-—．.\u3000]/g, '');
  if (!compact) return true;
  if (/^[xX×＊*ｘＸ]+$/.test(compact)) return true;
  return /^(请填写|待填|待补充)/.test(text);
}

export function extractProjectIdentifierLines(tenderMarkdown: string): string[] {
  const chunks = splitTenderIntoFillChunks(tenderMarkdown).filter((chunk) => chunk.kind !== 'format');
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    for (const raw of String(chunk.text || '').split(/\n/)) {
      const line = raw.trim();
      const match = IDENTIFIER_LABEL.exec(line);
      if (!match || isBlankIdentifierValue(match[2])) continue;
      const normalized = `${match[1]}：${String(match[2]).trim()}`;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      lines.push(normalized);
    }
  }
  return lines;
}

export function retrieveFillContext(options: RetrieveFillContextOptions): { text: string; hits: RetrievedFillHit[] } {
  const item = options.item || {};
  const parents = Array.isArray(options.parents) ? options.parents : [];
  const { text: queryText, tokens } = buildQuery(item, parents);
  const templateFill = isTemplateFillItem(item);
  const tenderChunks = splitTenderIntoFillChunks(options.tenderMarkdown);
  const requirementChunks = tenderChunks.filter((chunk) => chunk.kind !== 'format');
  const formatChunks = tenderChunks.filter((chunk) => chunk.kind === 'format');
  const knowledgeMaterials = [
    ...(options.knowledgeContents || []),
    ...(options.knowledgeItems || []).filter((item) => !options.knowledgeContents?.some((content) => content.id && content.id === item.id)),
  ];
  const enterpriseChunks = knowledgeMaterials.map((material, index) => materialToChunk(material, 'enterprise', index));
  const generatedChunks = (options.generatedMaterials || [])
    .filter((material) => material.id !== item.id && normalizeSpace(material.content))
    .map((material, index) => materialToChunk(material, 'generated', index));

  const requirementHits = pickHits(requirementChunks, {
    tokens,
    queryText,
    templateFill,
    role: 'requirement',
    limit: templateFill ? 8 : 7,
    minScore: 5,
  });

  if (requirementHits.length < 3) {
    const already = new Set(requirementHits.map((hit) => hit.id));
    const preferredKinds = preferredRequirementKinds(queryText, templateFill);
    const fallbackChunks = requirementChunks
      .filter((chunk) => preferredKinds.includes(chunk.kind) && !already.has(chunk.id) && chunk.text.trim())
      .map((chunk) => ({
        chunk,
        score: kindBoost(chunk.kind, queryText, true) + Math.min(8, Math.floor(chunk.text.length / 400)),
      }))
      .sort((left, right) => right.score - left.score || left.chunk.id.localeCompare(right.chunk.id));
    let added = 0;
    for (const entry of fallbackChunks) {
      if (entry.score < 6) continue;
      if (!compactText(entry.chunk.heading + entry.chunk.text.slice(0, 80))) continue;
      requirementHits.push({
        id: entry.chunk.id,
        heading: entry.chunk.heading,
        kind: entry.chunk.kind,
        role: 'requirement',
        quote: trimQuote(entry.chunk.text),
        score: entry.score,
      });
      already.add(entry.chunk.id);
      added += 1;
      if (added >= 3 || requirementHits.length >= 8) break;
    }
  }

  const identifierLines = extractProjectIdentifierLines(options.tenderMarkdown || '');
  if (identifierLines.length) {
    const alreadyCovered = identifierLines.every((line) => requirementHits.some((hit) => hit.quote.includes(line) || hit.quote.includes(line.split('：')[1] || '')));
    if (!alreadyCovered) {
      requirementHits.unshift({
        id: 'tender-project-identifiers',
        heading: '项目基本信息',
        kind: 'project-info',
        role: 'requirement',
        quote: identifierLines.join('\n'),
        score: 100,
      });
      if (requirementHits.length > 7) requirementHits.pop();
    }
  }

  if (templateFill || /项目|投标人|编号|名称/u.test(queryText)) {
    const projectHit = pickHits(
      requirementChunks.filter((chunk) => chunk.kind === 'project-info'),
      { tokens, queryText, templateFill: true, role: 'requirement', limit: 1, minScore: 1 },
    )[0];
    if (projectHit && !requirementHits.some((hit) => hit.id === projectHit.id)) {
      requirementHits.unshift(projectHit);
      if (requirementHits.length > 6) requirementHits.pop();
    }
  }

  const formatHits = pickHits(formatChunks, {
    tokens,
    queryText,
    templateFill,
    role: 'format-instruction',
    limit: 1,
    minScore: 8,
  });
  const enterpriseHits = pickHits(enterpriseChunks, {
    tokens,
    queryText,
    templateFill,
    role: 'enterprise',
    limit: options.enterpriseLimit ?? 6,
    minScore: options.enterpriseMinScore ?? 5,
  });
  const generatedHits = pickHits(generatedChunks, {
    tokens,
    queryText,
    templateFill,
    role: 'generated',
    limit: 3,
    minScore: 5,
  });

  const hits = [...requirementHits, ...formatHits, ...enterpriseHits, ...generatedHits];
  const parts = [
    renderHitSection('【招标要求依据】', requirementHits),
    renderHitSection('【填写格式说明】', formatHits, '只说明填写位置和格式，不是事实来源'),
    renderHitSection('【企业资料】', enterpriseHits),
    renderHitSection('【已生成章节】', generatedHits),
  ].filter(Boolean);

  let text = parts.join('\n\n').trim();
  const maxChars = options.maxChars || DEFAULT_MAX_CHARS;
  if (text.length > maxChars) text = `${text.slice(0, maxChars).trim()}…`;
  return { text, hits };
}

export function buildRetrievedFillContext(options: RetrieveFillContextOptions): string {
  return retrieveFillContext(options).text;
}
