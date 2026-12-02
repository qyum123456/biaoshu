import { inferSectionType, isProseWriteSection, isWholeForm } from '../../../../shared/outlineContract.mjs';
import {
  attachKnowledgeImagesToMarkdown,
  collectKnowledgeImagesFromEvidence,
  isCoverOrFrontMatterTitle,
  isQualificationOrAttachmentChapter,
  type KnowledgeImageResolveContext,
  type ResolvedKnowledgeImage,
} from '../../export/kbImages';

export interface KnowledgeImageSectionItem {
  id?: string;
  title?: string;
  contentMode?: string;
  sectionType?: string;
  templateFillKind?: string;
  isMirror?: boolean;
}

function isAttachmentTemplateSection(item: KnowledgeImageSectionItem): boolean {
  const kind = String(item.templateFillKind || '');
  const id = String(item.id || '');
  return kind === 'attachment' || /(?:^|-)attachment-\d+$/i.test(id) || /attachment/i.test(kind);
}

export function isKnowledgeImageEligibleSection(item: KnowledgeImageSectionItem | null | undefined, parentTitles: string[] = []): boolean {
  if (!item || item.isMirror === true) return false;
  if (isWholeForm(item)) return false;
  if (isCoverOrFrontMatterTitle(String(item.title || ''), parentTitles)) return false;
  if (isProseWriteSection(item)) return true;
  const attachmentChapter = isQualificationOrAttachmentChapter(String(item.title || ''), parentTitles)
    || isAttachmentTemplateSection(item);
  if (!attachmentChapter) return false;
  const type = inferSectionType(item);
  const kind = String(item.templateFillKind || '');
  if (type === 'fixed-table' || kind === 'table' || kind === 'field' || kind === 'form') return false;
  return true;
}

export function attachRetrievedKnowledgeImagesToSection(options: {
  item: KnowledgeImageSectionItem | null | undefined;
  parentTitles?: string[];
  content: string;
  usedItems?: Array<{ id?: string; title?: string; content?: string; resume?: string }>;
  context?: KnowledgeImageResolveContext;
}): { content: string; addedCount: number; images: ResolvedKnowledgeImage[] } {
  const parentTitles = options.parentTitles || [];
  const content = String(options.content || '');
  if (!isKnowledgeImageEligibleSection(options.item, parentTitles)) {
    return { content, addedCount: 0, images: [] };
  }
  const images = collectKnowledgeImagesFromEvidence({
    items: options.usedItems || [],
    chapterTitle: String(options.item?.title || ''),
    parentTitles,
    context: options.context,
  });
  if (!images.length) return { content, addedCount: 0, images: [] };
  const attached = attachKnowledgeImagesToMarkdown(content, images);
  return { content: attached.content, addedCount: attached.addedCount, images };
}
