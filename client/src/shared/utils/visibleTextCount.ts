// 招标解析等结果的可见「字」数：统计用户实际看到的字符，
// 不含 JSON/Markdown 标记、键名或多余空白。不是存储字符串长度，也不是整份招标文件长度。

function stripFencedCodeBlocks(content: string): string {
  return content.replace(/```[\s\S]*?```/g, '\n');
}

function stripMarkdownImages(content: string): string {
  return content.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
}

function keepMarkdownLinkText(content: string): string {
  return content
    .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
}

function stripUrls(content: string): string {
  return content.replace(/\b(?:https?|file|yibiao-asset):\/\/\S+/gi, ' ');
}

function stripHtml(content: string): string {
  return content
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:p|div|section|article|tr|td|th|li|ul|ol|table|thead|tbody|blockquote|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

function normalizeMarkdownLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return '';
  if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(trimmed)) return '';

  return line
    .replace(/^\s{0,3}#{1,6}\s+/g, ' ')
    .replace(/^\s{0,3}>\s?/g, ' ')
    .replace(/^\s*[-+*]\s+(?:\[[ xX]\]\s*)?/g, ' ')
    .replace(/^\s*\d+[.)．、]\s+/g, ' ')
    .replace(/^\s*\|/, ' ')
    .replace(/\|\s*$/g, ' ')
    .replace(/\|/g, ' ');
}

function normalizeVisibleText(content: string): string {
  return stripHtml(stripUrls(keepMarkdownLinkText(stripMarkdownImages(stripFencedCodeBlocks(String(content || ''))))))
    .split(/\r?\n/)
    .map(normalizeMarkdownLine)
    .join('\n')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_]{1,3}([^*_\n]+)[*_]{1,3}/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectJsonValues(value: unknown, parts: string[]): void {
  if (value == null) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) parts.push(trimmed);
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    parts.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonValues(item, parts);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectJsonValues(item, parts);
    }
  }
}

function unwrapJsonCandidate(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();

  const start = raw.search(/[\[{]/);
  if (start < 0) return raw;
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'));
  if (end <= start) return raw;
  const sliced = raw.slice(start, end + 1);
  try {
    JSON.parse(sliced);
    return sliced;
  } catch {
    return raw;
  }
}

function tryExtractJsonValues(raw: string): string | null {
  try {
    const parsed = JSON.parse(unwrapJsonCandidate(raw));
    if (parsed && typeof parsed === 'object') {
      const parts: string[] = [];
      collectJsonValues(parsed, parts);
      return parts.join(' ');
    }
  } catch {
    // Fall through to markup-stripping for ordinary prose / markdown.
  }
  return null;
}

export function extractVisibleAnalysisText(content: string): string {
  const raw = String(content || '').trim();
  if (!raw) return '';
  const jsonValues = tryExtractJsonValues(raw);
  if (jsonValues !== null) return normalizeVisibleText(jsonValues);
  return normalizeVisibleText(raw);
}

export function countVisibleAnalysisChars(content: string): number {
  return Array.from(extractVisibleAnalysisText(content).replace(/\s+/gu, '')).length;
}
