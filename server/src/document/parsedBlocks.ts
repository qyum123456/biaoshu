export type ParsedBlockType = 'heading' | 'paragraph' | 'table' | 'list' | 'page-break' | 'unknown';

export interface ParsedBlock {
  blockId: string;
  sourceId: string;
  page?: number;
  blockIndex: number;
  headingPath: string[];
  text: string;
  markdown: string;
  blockType: ParsedBlockType;
  table?: { headers: string[]; rows: string[][] };
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

export function parseMarkdownBlocks(markdown: string, sourceId = 'tender'): ParsedBlock[] {
  const lines = String(markdown || '').split(/\r?\n/);
  const blocks: ParsedBlock[] = [];
  const headingPath: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      headingPath.splice(level - 1);
      headingPath[level - 1] = heading[2].trim();
      blocks.push({ blockId: `${sourceId}:${blocks.length}`, sourceId, blockIndex: blocks.length, headingPath: headingPath.filter(Boolean), text: heading[2].trim(), markdown: line, blockType: 'heading' });
      index += 1;
      continue;
    }
    if (/^\s*\|/.test(line) && index + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[index + 1])) {
      const markdownLines = [line, lines[index + 1]];
      const rows = [splitTableRow(line)];
      index += 2;
      while (index < lines.length && /^\s*\|/.test(lines[index])) { markdownLines.push(lines[index]); rows.push(splitTableRow(lines[index])); index += 1; }
      const headers = rows.shift() || [];
      blocks.push({ blockId: `${sourceId}:${blocks.length}`, sourceId, blockIndex: blocks.length, headingPath: [...headingPath], text: rows.flat().join(' '), markdown: markdownLines.join('\n'), blockType: 'table', table: { headers, rows } });
      continue;
    }
    if (!line.trim()) { index += 1; continue; }
    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !/^\s{0,3}#{1,6}\s+/.test(lines[index]) && !/^\s*\|/.test(lines[index])) { paragraph.push(lines[index]); index += 1; }
    const text = paragraph.join(' ').replace(/\s+/g, ' ').trim();
    blocks.push({ blockId: `${sourceId}:${blocks.length}`, sourceId, blockIndex: blocks.length, headingPath: [...headingPath], text, markdown: paragraph.join('\n'), blockType: /^\s*[-*+]\s+/.test(line) ? 'list' : 'paragraph' });
  }
  return blocks;
}
