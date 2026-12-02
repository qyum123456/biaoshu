// 把已抽出的格式树、要求/评分摘录编成确认项提示附录，减少只靠长 Markdown 再总结一遍的偏差。
export interface BidAnalysisStructuredSource {
  officialFormatTree?: unknown;
  requirements?: Array<{ title?: string; kind?: string; quote?: string; sourceHeading?: string }>;
  chunks?: Array<{ heading?: string; kind?: string; quote?: string }>;
}

export interface BidAnalysisIndexSource {
  officialFormat?: { locked?: boolean; tree?: unknown };
  blocks?: Array<{ type?: string; text?: string; heading_path?: string[] }>;
}

function titleOf(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  return String((node as { title?: unknown }).title || '').trim();
}

function flattenFormatTitles(tree: unknown, output: string[], depth = 0): void {
  const nodes = Array.isArray(tree)
    ? tree
    : (tree && typeof tree === 'object' && Array.isArray((tree as { children?: unknown[] }).children)
      ? (tree as { children: unknown[] }).children
      : []);
  for (const node of nodes) {
    const title = titleOf(node);
    if (title) output.push(`${'  '.repeat(depth)}${title}`);
    if (node && typeof node === 'object') {
      flattenFormatTitles((node as { children?: unknown[] }).children, output, depth + 1);
    }
  }
}

function clip(text: string, max: number): string {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…`;
}

export function buildBidAnalysisStructuredContext(options: {
  extract?: BidAnalysisStructuredSource | null;
  index?: BidAnalysisIndexSource | null;
  formatMarkdown?: string;
  maxChars?: number;
}): string {
  const maxChars = options.maxChars ?? 12000;
  const extract = options.extract || {};
  const index = options.index || {};
  const parts: string[] = [];

  const tree = extract.officialFormatTree || index.officialFormat?.tree;
  const formatTitles: string[] = [];
  flattenFormatTitles(tree, formatTitles);
  if (formatTitles.length) {
    parts.push(['【已锁定的投标文件格式树】', ...formatTitles.slice(0, 80)].join('\n'));
  } else if (String(options.formatMarkdown || '').trim()) {
    parts.push(`【已锁定的投标文件格式说明】\n${clip(String(options.formatMarkdown), 4000)}`);
  }

  const requirements = Array.isArray(extract.requirements) ? extract.requirements : [];
  const requirementLines = requirements
    .filter((item) => String(item.quote || item.title || '').trim())
    .slice(0, 60)
    .map((item) => {
      const heading = String(item.sourceHeading || item.title || item.kind || '要求').trim();
      const quote = clip(String(item.quote || item.title || ''), 400);
      return `- [${item.kind || '要求'}] ${heading}：${quote}`;
    });
  const scoreChunks = (Array.isArray(extract.chunks) ? extract.chunks : [])
    .filter((chunk) => chunk.kind === '评分' || chunk.kind === '需求')
    .filter((chunk) => String(chunk.quote || '').trim())
    .slice(0, 40)
    .map((chunk) => `- [${chunk.kind}] ${String(chunk.heading || '摘录').trim()}：${clip(String(chunk.quote || ''), 400)}`);

  if (requirementLines.length) parts.push(['【已抽出的招标要求】', ...requirementLines].join('\n'));
  if (scoreChunks.length) parts.push(['【已抽出的需求与评分摘录】', ...scoreChunks].join('\n'));

  if (!requirementLines.length && !scoreChunks.length && Array.isArray(index.blocks) && index.blocks.length) {
    const blockLines = index.blocks
      .map((block) => {
        const heading = [...(block.heading_path || [])].filter(Boolean).pop() || '';
        const quote = clip(String(block.text || ''), 280);
        return heading && quote ? `- ${heading}：${quote}` : '';
      })
      .filter(Boolean)
      .slice(0, 50);
    if (blockLines.length) parts.push(['【分块索引摘录】', ...blockLines].join('\n'));
  }

  if (!parts.length) return '';
  const header = '以下是已从招标文件抽出的结构化依据，确认项应优先引用这些原文和要求，不要仅凭下方长文重新概括。若与全文不一致，以可引用的原文摘录为准。';
  const body = [header, ...parts].join('\n\n');
  return body.length <= maxChars ? body : `${body.slice(0, maxChars)}\n\n[结构化依据已截断]`;
}
