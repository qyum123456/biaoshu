import AdmZip from 'adm-zip';
import type { ResolvedKnowledgeImage } from '../export/kbImages';

export interface OfficialFillImage {
  buffer: Buffer;
  extension: 'png' | 'jpg' | 'gif' | 'bmp' | 'webp';
  alt?: string;
  widthEmu: number;
  heightEmu: number;
  fileName?: string;
  documentId?: string;
  uri?: string;
}

export interface RegisteredOfficialImage extends OfficialFillImage {
  rId: string;
  docPrId: number;
  mediaName: string;
}

function encodeXml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function contentTypeFor(extension: OfficialFillImage['extension']): string {
  if (extension === 'jpg') return 'image/jpeg';
  if (extension === 'gif') return 'image/gif';
  if (extension === 'bmp') return 'image/bmp';
  if (extension === 'webp') return 'image/webp';
  return 'image/png';
}

function defaultExtension(extension: OfficialFillImage['extension']): string {
  return extension === 'jpg' ? 'jpeg' : extension;
}

function nextNumericId(xml: string, pattern: RegExp, prefixLength = 0): number {
  let max = 0;
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  for (const match of xml.matchAll(re)) {
    const raw = match[1] || '';
    const value = Number(raw);
    if (Number.isFinite(value)) max = Math.max(max, value);
  }
  return max + 1;
  void prefixLength;
}

export function officialFillImagesFromResolved(images: ResolvedKnowledgeImage[]): OfficialFillImage[] {
  return images
    .filter((image) => image.extension !== 'webp' && image.buffer?.length)
    .map((image) => ({
      buffer: image.buffer,
      extension: image.extension === 'webp' ? 'png' : image.extension,
      alt: image.alt,
      widthEmu: image.widthEmu,
      heightEmu: image.heightEmu,
      fileName: image.fileName,
      documentId: image.documentId,
      uri: image.uri,
    }));
}


export function officialImageKey(image: Pick<OfficialFillImage, 'documentId' | 'fileName' | 'uri'>): string {
  if (image.documentId && image.fileName) return `${image.documentId}/${image.fileName}`;
  if (image.fileName) return image.fileName;
  return String(image.uri || '');
}

export function ensureDocumentDrawingNamespaces(xml: string): string {
  const match = /<w:document\b[^>]*>/.exec(xml);
  if (!match) return xml;
  const tag = match[0];
  const extras: string[] = [];
  if (!/\bxmlns:r=/.test(tag)) extras.push('xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
  if (!/\bxmlns:wp=/.test(tag)) extras.push('xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"');
  if (!/\bxmlns:a=/.test(tag)) extras.push('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"');
  if (!/\bxmlns:pic=/.test(tag)) extras.push('xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"');
  if (!extras.length) return xml;
  const nextTag = tag.endsWith('/>')
    ? `${tag.slice(0, -2)} ${extras.join(' ')}/>`
    : `${tag.slice(0, -1)} ${extras.join(' ')}>`;
  return xml.slice(0, match.index) + nextTag + xml.slice(match.index + tag.length);
}

function ensureContentTypes(zip: AdmZip, images: OfficialFillImage[]): void {
  const entry = zip.getEntry('[Content_Types].xml');
  if (!entry) return;
  let xml = entry.getData().toString('utf8');
  const needed = new Map<string, string>();
  for (const image of images) {
    const ext = defaultExtension(image.extension);
    needed.set(ext, contentTypeFor(image.extension));
  }
  for (const [ext, type] of needed.entries()) {
    const already = new RegExp(`<Default\\b[^>]*Extension="${ext}"`, 'i').test(xml);
    if (already) continue;
    xml = xml.replace(/<\/Types>/, `  <Default Extension="${ext}" ContentType="${type}"/>\n</Types>`);
  }
  zip.updateFile('[Content_Types].xml', Buffer.from(xml, 'utf8'));
}

function ensureDocumentRels(zip: AdmZip): { xml: string; path: string } {
  const relPath = 'word/_rels/document.xml.rels';
  const entry = zip.getEntry(relPath);
  if (entry) return { xml: entry.getData().toString('utf8'), path: relPath };
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  zip.addFile(relPath, Buffer.from(xml, 'utf8'));
  return { xml, path: relPath };
}

export function registerOfficialImages(zip: AdmZip, images: OfficialFillImage[]): RegisteredOfficialImage[] {
  if (!images.length) return [];
  ensureContentTypes(zip, images);
  const rels = ensureDocumentRels(zip);
  let relsXml = rels.xml;
  let nextRel = nextNumericId(relsXml, /Id="rId(\d+)"/g);
  const documentXml = zip.getEntry('word/document.xml')?.getData().toString('utf8') || '';
  let nextDocPr = nextNumericId(documentXml, /\bid="(\d+)"/g);
  const existingMedia = new Set(zip.getEntries().map((item) => item.entryName.replace(/\\/g, '/')));
  const registered: RegisteredOfficialImage[] = [];
  for (const image of images) {
    if (!image.buffer?.length) continue;
    const ext = image.extension === 'jpg' ? 'jpeg' : image.extension;
    let mediaIndex = nextRel;
    let mediaName = `image-kb-${mediaIndex}.${ext}`;
    while (existingMedia.has(`word/media/${mediaName}`)) {
      mediaIndex += 1;
      mediaName = `image-kb-${mediaIndex}.${ext}`;
    }
    existingMedia.add(`word/media/${mediaName}`);
    zip.addFile(`word/media/${mediaName}`, image.buffer);
    const rId = `rId${nextRel}`;
    nextRel += 1;
    if (!relsXml.includes(`</Relationships>`)) {
      relsXml += '</Relationships>';
    }
    relsXml = relsXml.replace(
      /<\/Relationships>/,
      `  <Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaName}"/>\n</Relationships>`,
    );
    registered.push({
      ...image,
      rId,
      docPrId: nextDocPr,
      mediaName,
    });
    nextDocPr += 1;
  }
  zip.updateFile(rels.path, Buffer.from(relsXml, 'utf8'));
  return registered;
}

export function officialImageParagraphXml(image: RegisteredOfficialImage): string {
  const alt = encodeXml(String(image.alt || '').trim());
  const name = encodeXml(image.fileName || image.mediaName || 'picture');
  const cx = Math.max(1, Math.round(image.widthEmu || 1));
  const cy = Math.max(1, Math.round(image.heightEmu || 1));
  const drawing = `<w:p><w:pPr><w:spacing w:before="160" w:after="120"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${image.docPrId}" name="${name}" descr="${alt}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${image.rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  if (!alt) return drawing;
  const caption = `<w:p><w:pPr><w:spacing w:before="0" w:after="200"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr><w:t xml:space="preserve">${alt}</w:t></w:r></w:p>`;
  return `${drawing}${caption}`;
}

export function officialImageParagraphsXml(images: RegisteredOfficialImage[]): string {
  return images.map((image) => officialImageParagraphXml(image)).join('');
}

export function appendXmlPreservingSectPr(paragraphXml: string, extraXml: string): string {
  const extra = String(extraXml || '');
  const source = String(paragraphXml || '');
  if (!extra) return source;
  const sectInParagraph = /(<w:sectPr\b[\s\S]*?<\/w:sectPr>)\s*<\/w:p>\s*$/i.exec(source);
  if (sectInParagraph) {
    const without = source.slice(0, sectInParagraph.index) + '</w:p>';
    return `${without}${extra}<w:p>${sectInParagraph[1]}</w:p>`;
  }
  return `${source}${extra}`;
}

export function listDocxMediaNames(buffer: Buffer): string[] {
  const zip = new AdmZip(buffer);
  return zip.getEntries()
    .map((entry) => entry.entryName.replace(/\\/g, '/'))
    .filter((name) => name.startsWith('word/media/'));
}
