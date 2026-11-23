import AdmZip from 'adm-zip';

const SIZE_TO_PT: Record<string, number> = {
  '初号': 42, '小初': 36, '一号': 26, '小一': 24, '二号': 22, '小二': 18,
  '三号': 16, '小三': 15, '四号': 14, '小四': 12, '五号': 10.5, '小五': 9,
  '六号': 7.5, '小六': 6.5,
};

function attr(xml: string, name: string): string {
  const match = new RegExp(`(?:w:)?${name}=["']([^"']+)["']`).exec(xml);
  return match?.[1] || '';
}

function sizeName(raw: string, fallback: string): string {
  const points = Number(raw) / 2;
  if (!Number.isFinite(points) || points <= 0) return fallback;
  return Object.entries(SIZE_TO_PT).sort((a, b) => Math.abs(a[1] - points) - Math.abs(b[1] - points))[0]?.[0] || fallback;
}

function styleBlock(stylesXml: string, styleId: string): string {
  const escaped = styleId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`<w:style\\b[^>]*w:styleId=["']${escaped}["'][\\s\\S]*?<\\/w:style>`).exec(stylesXml)?.[0] || '';
}

function mergeStyle(target: Record<string, unknown>, block: string, fallbackSize: string): Record<string, unknown> {
  if (!block) return target;
  const rPr = /<w:rPr[\s\S]*?<\/w:rPr>/.exec(block)?.[0] || block;
  const font = attr(/<w:rFonts\b[^>]*>/.exec(rPr)?.[0] || '', 'eastAsia') || attr(/<w:rFonts\b[^>]*>/.exec(rPr)?.[0] || '', 'ascii');
  const size = attr(/<w:sz\b[^>]*>/.exec(rPr)?.[0] || '', 'val');
  const color = attr(/<w:color\b[^>]*>/.exec(rPr)?.[0] || '', 'val');
  return {
    ...target,
    ...(font ? { font } : {}),
    ...(size ? { size: sizeName(size, fallbackSize) } : {}),
    ...(color && color !== 'auto' ? { text_color: `#${color}` } : {}),
    ...(/<w:b(?:\s|\/|>)/.test(rPr) ? { bold: true } : {}),
  };
}

function twipsToCm(raw: string, fallback: number): number {
  const twips = Number(raw);
  return Number.isFinite(twips) && twips >= 0 ? Math.round((twips / 1440 * 2.54) * 10) / 10 : fallback;
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function paragraphText(paragraphXml: string): string {
  const parts: string[] = [];
  for (const token of paragraphXml.matchAll(/<w:(t|tab|br)\b[^>]*>([\s\S]*?)<\/w:\1>|<w:(tab|br)\b[^>]*\/>/g)) {
    const kind = token[1] || token[3];
    if (kind === 'tab') parts.push('\t');
    else if (kind === 'br') parts.push('\n');
    else parts.push(decodeXmlText(token[2] || ''));
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function extractTableRows(tableXml: string): string[][] {
  return Array.from(tableXml.matchAll(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g))
    .slice(0, 20)
    .map((rowMatch) => Array.from(rowMatch[0].matchAll(/<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g))
      .slice(0, 12)
      .map((cellMatch) => paragraphText(cellMatch[0])))
    .filter((row) => row.some(Boolean));
}

function extractPreviewBlocks(documentXml: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const body = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(documentXml)?.[1] || documentXml;
  const childPattern = /<w:(p|tbl)\b[^>]*>/g;
  for (let match = childPattern.exec(body); match && blocks.length < 80; match = childPattern.exec(body)) {
    const kind = match[1];
    const closeTag = `</w:${kind}>`;
    const closeIndex = body.indexOf(closeTag, childPattern.lastIndex);
    if (closeIndex < 0) break;
    const blockXml = body.slice(match.index, closeIndex + closeTag.length);
    childPattern.lastIndex = closeIndex + closeTag.length;
    if (kind === 'tbl') {
      const rows = extractTableRows(blockXml);
      if (rows.length) blocks.push({ kind: 'table', rows });
      continue;
    }
    const text = paragraphText(blockXml);
    if (!text) continue;
    const styleId = /<w:pStyle\b[^>]*w:val=["']([^"']+)["'][^>]*\/>/.exec(blockXml)?.[1] || '';
    const headingLevel = /^Heading([1-6])$/i.exec(styleId)?.[1];
    blocks.push(headingLevel
      ? { kind: 'heading', level: Number(headingLevel), text }
      : { kind: 'paragraph', text });
  }
  return blocks;
}

/** Import the portable style subset of a .docx template into the platform format config. */
export function importDocxStyleConfig(buffer: Buffer, source: Record<string, unknown>): Record<string, unknown> {
  const zip = new AdmZip(buffer);
  const stylesXml = zip.getEntry('word/styles.xml')?.getData().toString('utf8') || '';
  const documentXml = zip.getEntry('word/document.xml')?.getData().toString('utf8') || '';
  if (!stylesXml && !documentXml) throw new Error('文件不是有效的 Word .docx 模板');

  const next = JSON.parse(JSON.stringify(source || {})) as Record<string, any>;
  const body = { ...(next.body_text || {}) };
  next.body_text = mergeStyle(body, styleBlock(stylesXml, 'Normal'), body.size || '小四');
  const headings = Array.isArray(next.headings) ? next.headings.map((item: Record<string, unknown>) => ({ ...item })) : [];
  while (headings.length < 6) headings.push({ ...(headings[headings.length - 1] || {}) });
  headings.slice(0, 6).forEach((item: Record<string, unknown>, index: number) => {
    headings[index] = mergeStyle(item, styleBlock(stylesXml, `Heading${index + 1}`), String(item.size || '小四'));
  });
  next.headings = headings;

  const page = { ...(next.page || {}) };
  const section = /<w:sectPr[\s\S]*?<\/w:sectPr>/.exec(documentXml)?.[0] || '';
  const pageSize = /<w:pgSz\b[^>]*>/.exec(section)?.[0] || '';
  const pageMargin = /<w:pgMar\b[^>]*>/.exec(section)?.[0] || '';
  const width = Number(attr(pageSize, 'w'));
  const height = Number(attr(pageSize, 'h'));
  if (width > 0 && height > 0) {
    page.orientation = width > height ? 'landscape' : 'portrait';
  }
  if (pageMargin) {
    page.margin_top_cm = twipsToCm(attr(pageMargin, 'top'), Number(page.margin_top_cm || 2));
    page.margin_bottom_cm = twipsToCm(attr(pageMargin, 'bottom'), Number(page.margin_bottom_cm || 2));
    page.margin_left_cm = twipsToCm(attr(pageMargin, 'left'), Number(page.margin_left_cm || 2));
    page.margin_right_cm = twipsToCm(attr(pageMargin, 'right'), Number(page.margin_right_cm || 2));
  }
  next.page = page;
  next.template_preview = { blocks: extractPreviewBlocks(documentXml) };
  return next;
}
