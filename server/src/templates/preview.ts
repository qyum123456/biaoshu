import path from 'node:path';
import { parseDocument, type ParseDocumentResult } from '../document/parser';

export interface TemplatePreviewPayload {
  markdown: string;
  parser_label: string;
}

function imageMimeType(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.gif') return 'image/gif';
  if (extension === '.webp') return 'image/webp';
  if (extension === '.bmp') return 'image/bmp';
  return 'image/png';
}

function inlineParsedImages(markdown: string, images: ParseDocumentResult['images']): string {
  let result = markdown;
  for (const image of images || []) {
    const escapedName = image.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dataUrl = `data:${imageMimeType(image.name)};base64,${image.data.toString('base64')}`;
    result = result.replace(new RegExp(`kb-image:${escapedName}`, 'g'), dataUrl);
  }
  return result;
}

export function buildTemplatePreviewPayload(parsed: ParseDocumentResult): TemplatePreviewPayload {
  return {
    markdown: inlineParsedImages(parsed.markdown, parsed.images),
    parser_label: parsed.parserLabel,
  };
}

/** Parse a template through the same provider configured for normal document imports. */
export async function parseTemplatePreview(filePath: string): Promise<TemplatePreviewPayload> {
  const parsed = await parseDocument(filePath, { keepImages: true });
  return buildTemplatePreviewPayload(parsed);
}
