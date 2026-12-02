// 本项目招标文件知识库：锁定「投标文件格式」后，将其余章节切入现有知识库
// （切条、入库、自动向量索引）链路，并与企业知识库分开检索。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { createRawBlocks, filterBlocks, type KnowledgeBlock } from './blocks';
import { ingestUpload, prepareDocument } from './pipeline';
import { createKnowledgeBaseStore, type KnowledgeBaseStore } from './store';
import { splitTenderMarkdownByOfficialFormat } from '../tasks/utils/outlineFormatLock';
import type { FillRetrievalMaterial } from '../tasks/utils/contentFillRetrieval';
import { normalizeCompositeKnowledgeItemId } from '../tasks/utils/contentKnowledgeReference';

export const COMPANY_FOLDER_KIND = 'company';
export const PROJECT_TENDER_FOLDER_KIND = 'project_tender';

export interface OfficialFormatRange {
  startLineIndex: number;
  endLineIndex: number;
}

export interface NonFormatTenderMarkdown {
  markdown: string;
  excludedFormat: boolean;
  formatRange: OfficialFormatRange | null;
}

export type TenderKnowledgeSyncAction = 'create' | 'update' | 'reuse' | 'skip';

export interface TenderKnowledgeSyncPlan {
  action: TenderKnowledgeSyncAction;
  reason: string;
  sourceHash: string;
  existingFolderId?: string;
  existingDocumentId?: string;
}

export interface TenderKnowledgeSyncResult extends TenderKnowledgeSyncPlan {
  folderId?: string;
  documentId?: string;
  itemCount?: number;
  vectorIndexed?: boolean;
  vectorError?: string;
}

export interface ProjectTenderKnowledgeMaterials {
  available: boolean;
  folderId?: string;
  documentIds: string[];
  materials: FillRetrievalMaterial[];
}

export function isProjectTenderFolder(folder: { kind?: string | null } | null | undefined): boolean {
  return String(folder?.kind || '') === PROJECT_TENDER_FOLDER_KIND;
}

export function isCompanyKnowledgeFolder(folder: { kind?: string | null } | null | undefined): boolean {
  return !isProjectTenderFolder(folder);
}

export function formatProjectTenderFolderName(options?: {
  projectName?: string | null;
  projectCode?: string | null;
}): string {
  const name = String(options?.projectName || '').trim();
  const code = String(options?.projectCode || '').trim();
  const label = [code, name].filter(Boolean).join(' ');
  return label ? `本项目招标文件知识库（${label}）` : '本项目招标文件知识库';
}

export function formatTenderKnowledgeDocumentName(tenderFileName?: string | null): string {
  const fileName = String(tenderFileName || '').trim() || '招标文件';
  const base = fileName.replace(/\.(md|markdown|docx?|pdf|wps)$/i, '');
  return `${base || '招标文件'}（不含投标文件格式）.md`;
}

export function canonicalTenderKnowledgeMarkdown(markdown: string): string {
  return String(markdown || '').replace(/\r\n/g, '\n').trim();
}

export function hashTenderKnowledgeSource(markdown: string): string {
  return crypto.createHash('sha256').update(canonicalTenderKnowledgeMarkdown(markdown), 'utf8').digest('hex');
}

export function subtractTenderKnowledgeReferences(
  documentIds: string[] | null | undefined,
  itemIds: string[] | null | undefined,
  tenderDocumentIds: string[] | null | undefined,
): { documentIds: string[]; itemIds: string[] } {
  const blocked = new Set((tenderDocumentIds || []).map((id) => String(id || '').trim()).filter(Boolean));
  const nextDocumentIds = [...new Set((documentIds || []).map((id) => String(id || '').trim()).filter((id) => id && !blocked.has(id)))];
  const nextItemIds = [...new Set((itemIds || []).map((id) => String(id || '').trim()).filter((id) => {
    if (!id) return false;
    const separator = id.indexOf('::');
    const documentId = separator >= 0 ? id.slice(0, separator) : id;
    return !blocked.has(id) && !blocked.has(documentId);
  }))];
  return { documentIds: nextDocumentIds, itemIds: nextItemIds };
}

export async function listProjectTenderDocumentIds(prisma: PrismaClient): Promise<string[]> {
  try {
    const folders = await (prisma.knowledgeFolder as any).findMany({
      where: { kind: PROJECT_TENDER_FOLDER_KIND },
      select: { folderId: true },
    });
    const folderIds = folders.map((folder: { folderId: string }) => folder.folderId);
    if (!folderIds.length) return [];
    const documents = await prisma.knowledgeDocument.findMany({
      where: { folderId: { in: folderIds } },
      select: { documentId: true },
    });
    return documents.map((row) => row.documentId);
  } catch {
    return [];
  }
}

export function extractNonFormatTenderMarkdown(tenderMarkdown: string): NonFormatTenderMarkdown {
  const split = splitTenderMarkdownByOfficialFormat(tenderMarkdown);
  if (!split.range) {
    return { markdown: '', excludedFormat: false, formatRange: null };
  }
  return { markdown: split.remainingMarkdown, excludedFormat: true, formatRange: split.range };
}

export function extractFormatSectionMarkdown(tenderMarkdown: string): string {
  return splitTenderMarkdownByOfficialFormat(tenderMarkdown).formatMarkdown;
}

export function knowledgeBlockFromStoreRow(row: {
  id?: string;
  blockId?: string;
  type?: string;
  content?: string;
  heading_path?: unknown;
  headingPathJson?: unknown;
} | null | undefined): { id: string; type: string; heading_path: string[]; content: string } {
  const id = String(row?.blockId || row?.id || '').trim();
  const headingSource = Array.isArray(row?.heading_path)
    ? row?.heading_path
    : Array.isArray(row?.headingPathJson)
      ? row?.headingPathJson
      : [];
  const heading_path = (headingSource || [])
    .map((part) => String(part || '').trim())
    .filter(Boolean);
  return {
    id,
    type: String(row?.type || 'paragraph'),
    heading_path,
    content: String(row?.content || ''),
  };
}

export function leafSectionTitle(headingPath?: string[] | null): string {
  const parts = (headingPath || []).map((part) => String(part || '').trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

export function headingPathKeyFrom(headingPath?: string[] | null): string {
  return (headingPath || []).map((part) => String(part || '').trim()).filter(Boolean).join('\u0001');
}

const TENDER_SECTION_CHAR_BUDGET = 12000;

export function groupTenderBlocksBySection(
  blocks: Array<{ id?: string; content?: string; heading_path?: string[]; type?: string }>,
): Array<{ title: string; blocks: Array<{ id?: string; content?: string; heading_path?: string[]; type?: string }> }> {
  if (!blocks.length) return [];
  const groups: Array<{
    key: string;
    title: string;
    blocks: Array<{ id?: string; content?: string; heading_path?: string[]; type?: string }>;
  }> = [];
  for (const block of blocks) {
    const pathKey = headingPathKeyFrom(block.heading_path);
    const title = leafSectionTitle(block.heading_path);
    const last = groups[groups.length - 1];
    if (last && last.key === pathKey) last.blocks.push(block);
    else groups.push({ key: pathKey, title, blocks: [block] });
  }

  const sections: Array<{ title: string; blocks: typeof blocks }> = [];
  let untitled = 0;
  for (const group of groups) {
    const slices: Array<typeof group.blocks> = [];
    let bucket: typeof group.blocks = [];
    let chars = 0;
    for (const block of group.blocks) {
      const size = String(block.content || '').length + 80;
      if (bucket.length && chars + size > TENDER_SECTION_CHAR_BUDGET) {
        slices.push(bucket);
        bucket = [];
        chars = 0;
      }
      bucket.push(block);
      chars += size;
    }
    if (bucket.length) slices.push(bucket);
    const baseTitle = group.title || '';
    slices.forEach((slice, index) => {
      untitled += baseTitle ? 0 : 1;
      const title = baseTitle || `招标要求 ${untitled}`;
      sections.push({
        title: slices.length > 1 ? `${title}（${index + 1}/${slices.length}）` : title,
        blocks: slice,
      });
    });
  }
  return sections;
}

export function planTenderKnowledgeSync(options: {
  remainingMarkdown: string;
  excludedFormat: boolean;
  forceUpdate?: boolean;
  existing?: {
    folderId?: string;
    documentId?: string;
    sourceHash?: string | null;
    itemCount?: number;
    status?: string;
  } | null;
}): TenderKnowledgeSyncPlan {
  const remaining = canonicalTenderKnowledgeMarkdown(options.remainingMarkdown);
  const sourceHash = hashTenderKnowledgeSource(remaining);
  if (!options.excludedFormat || !remaining) {
    return {
      action: 'skip',
      reason: options.excludedFormat ? '格式章节已排除，但其余内容为空，未建立招标文件知识库。' : '尚未定位到可锁定的「投标文件格式」章节，未建立招标文件知识库，以免把格式正文入库。',
      sourceHash,
      existingFolderId: options.existing?.folderId,
      existingDocumentId: options.existing?.documentId,
    };
  }
  if (options.existing?.folderId && options.existing.documentId) {
    const sameHash = String(options.existing.sourceHash || '') === sourceHash;
    const ready = (options.existing.itemCount || 0) > 0 && options.existing.status === 'success';
    if (sameHash && ready && !options.forceUpdate) {
      return {
        action: 'reuse',
        reason: '同一份招标文件的其余部分已入库，沿用现有本项目招标文件知识库。',
        sourceHash,
        existingFolderId: options.existing.folderId,
        existingDocumentId: options.existing.documentId,
      };
    }
    return {
      action: 'update',
      reason: options.forceUpdate
        ? '按最新切条规则重建本项目招标文件知识库条目，不另建重复库，也不改动已写正文。'
        : '重新解析后更新本项目招标文件知识库，不另建重复库。',
      sourceHash,
      existingFolderId: options.existing.folderId,
      existingDocumentId: options.existing.documentId,
    };
  }
  return {
    action: 'create',
    reason: '已排除投标文件格式正文，将其余部分写入本项目招标文件知识库。',
    sourceHash,
    existingFolderId: options.existing?.folderId,
    existingDocumentId: options.existing?.documentId,
  };
}

function resumeFrom(content: string, title: string): string {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (text.length >= 12) return text.slice(0, 160);
  return String(title || '招标要求').trim().slice(0, 80);
}

function headingPathKey(block: { heading_path?: string[] }): string {
  return (block.heading_path || []).map((part) => String(part || '').trim()).filter(Boolean).join('\u0001');
}

// 招标文件其余章节已是带标题的正文，不能沿用企业资料的跨标题碎片合并，否则短章节会被合成一条。
export function mergeTenderKnowledgeBlocks(rawBlocks: KnowledgeBlock[]): KnowledgeBlock[] {
  const merged: KnowledgeBlock[] = [];
  let buffer: KnowledgeBlock[] = [];
  const flush = () => {
    if (!buffer.length) return;
    const content = buffer.map((block) => String(block.content || '').trim()).filter(Boolean).join('\n\n').trim();
    if (!content) {
      buffer = [];
      return;
    }
    merged.push({
      ...buffer[0],
      id: `R${String(merged.length + 1).padStart(6, '0')}`,
      type: buffer.some((block) => block.type === 'table') ? 'table' : buffer.some((block) => block.type === 'list') ? 'list' : 'paragraph',
      content,
    });
    buffer = [];
  };
  for (const block of rawBlocks) {
    if (buffer.length && headingPathKey(buffer[0]) !== headingPathKey(block)) {
      flush();
    }
    buffer.push(block);
  }
  flush();
  return merged;
}

export function buildTenderKnowledgeItemsFromBlocks(
  blocks: Array<{ id?: string; blockId?: string; content?: string; heading_path?: unknown; headingPathJson?: unknown; type?: string }>,
  sourceFile: string,
): Array<{ id: string; title: string; resume: string; content: string; source_file: string; source_block_ids: string[] }> {
  const normalized = blocks.map((block) => knowledgeBlockFromStoreRow(block)).filter((block) => block.id && block.content.trim());
  const sections = groupTenderBlocksBySection(normalized);
  return sections.map((section, index) => {
    const content = section.blocks.map((block) => String(block.content || '').trim()).filter(Boolean).join('\n\n').trim();
    const title = String(section.title || '').trim() || `招标要求 ${index + 1}`;
    return {
      id: `T${String(index + 1).padStart(6, '0')}`,
      title,
      resume: resumeFrom(content, title),
      content,
      source_file: sourceFile,
      source_block_ids: section.blocks.map((block) => String(block.id || '').trim()).filter(Boolean),
    };
  }).filter((item) => item.content && item.source_block_ids.length);
}

export function buildTenderKnowledgeItemsFromMarkdown(markdown: string, sourceFile: string): {
  blocks: KnowledgeBlock[];
  filteredBlocks: KnowledgeBlock[];
  items: Array<{ id: string; title: string; resume: string; content: string; source_file: string; source_block_ids: string[] }>;
} {
  const rawBlocks = createRawBlocks(markdown);
  const semanticBlocks = mergeTenderKnowledgeBlocks(rawBlocks);
  const filtered = filterBlocks(semanticBlocks);
  return {
    blocks: filtered.blocks,
    filteredBlocks: filtered.filtered_blocks,
    items: buildTenderKnowledgeItemsFromBlocks(filtered.blocks, sourceFile),
  };
}

async function loadProjectLabel(prisma: PrismaClient, projectId: number): Promise<{ projectName: string; projectCode: string }> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true, projectCode: true },
  });
  return {
    projectName: String(project?.name || '').trim(),
    projectCode: String(project?.projectCode || '').trim(),
  };
}

export async function findProjectTenderFolder(
  prisma: PrismaClient,
  projectId: number,
): Promise<{ folderId: string; name: string; sourceHash?: string | null } | null> {
  try {
    const row = await (prisma.knowledgeFolder as any).findFirst({
      where: { kind: PROJECT_TENDER_FOLDER_KIND, projectId },
      orderBy: [{ createdAt: 'asc' }],
    });
    if (!row) return null;
    return { folderId: row.folderId, name: row.name, sourceHash: row.sourceHash ?? null };
  } catch {
    return null;
  }
}

export async function loadProjectTenderKnowledgeMaterials(
  prisma: PrismaClient,
  projectId: number,
  store?: KnowledgeBaseStore,
): Promise<ProjectTenderKnowledgeMaterials> {
  const empty: ProjectTenderKnowledgeMaterials = { available: false, documentIds: [], materials: [] };
  if (!Number.isInteger(projectId) || projectId <= 0) return empty;
  const folder = await findProjectTenderFolder(prisma, projectId);
  if (!folder) return empty;
  const documents = await prisma.knowledgeDocument.findMany({
    where: { folderId: folder.folderId, status: 'success' },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { documentId: true },
  });
  const documentIds = documents.map((row) => row.documentId);
  const kb = store || createKnowledgeBaseStore(prisma);
  const materials: FillRetrievalMaterial[] = [];
  for (const documentId of documentIds) {
    const items = await kb.readItems(documentId);
    for (const item of items) {
      const itemId = String(item?.id || '').trim();
      const content = String(item?.content || '').trim();
      if (!itemId || !content) continue;
      materials.push({
        id: normalizeCompositeKnowledgeItemId(documentId, itemId),
        title: String(item.title || '').trim() || itemId,
        resume: String(item.resume || '').trim(),
        content,
      });
    }
  }
  return {
    available: true,
    folderId: folder.folderId,
    documentIds,
    materials,
  };
}

async function saveDeterministicItems(
  store: KnowledgeBaseStore,
  documentId: string,
  items: Array<{ id: string; title: string; resume: string; content: string; source_file: string; source_block_ids: string[] }>,
  blockCount: number,
  filteredBlockCount: number,
): Promise<void> {
  const matched = new Set(items.flatMap((item) => item.source_block_ids));
  await store.saveMatchResult(documentId, {
    candidateItems: items.map((item) => ({ id: item.id, title: item.title, summary: item.resume })),
    matchResult: { discarded: [], system_discarded_after_retry: [] },
    report: {
      total_blocks: blockCount,
      filtered_blocks_count: filteredBlockCount,
      candidate_items_count: items.length,
      final_items_count: items.length,
      matched_blocks_count: matched.size,
      discarded_blocks_count: 0,
      system_discarded_after_retry_count: 0,
      new_items_from_recovery_count: 0,
      recovery_attempt_count: 0,
      batch_size: items.length || 1,
      coverage_rate: blockCount ? Number((matched.size / blockCount).toFixed(4)) : 1,
      matched_rate: blockCount ? Number((matched.size / blockCount).toFixed(4)) : 1,
    } as never,
    finalItems: items,
  });
}

async function indexTenderDocument(store: KnowledgeBaseStore, documentId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await store.indexDocumentEmbeddings(documentId);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function syncProjectTenderKnowledgeBase(options: {
  prisma: PrismaClient;
  projectId: number;
  tenderMarkdown: string;
  tenderFileName?: string | null;
  store?: KnowledgeBaseStore;
  remainingMarkdown?: string;
  excludedFormat?: boolean;
  forceUpdate?: boolean;
}): Promise<TenderKnowledgeSyncResult> {
  const extracted = options.remainingMarkdown !== undefined
    ? { markdown: options.remainingMarkdown, excludedFormat: options.excludedFormat ?? true, formatRange: null }
    : extractNonFormatTenderMarkdown(options.tenderMarkdown);
  const remainingMarkdown = canonicalTenderKnowledgeMarkdown(extracted.markdown);
  const store = options.store || createKnowledgeBaseStore(options.prisma);
  const folder = await findProjectTenderFolder(options.prisma, options.projectId);
  let existingDocument: { documentId: string; markdownHash?: string | null; itemCount?: number; status?: string } | null = null;
  if (folder) {
    const docs = await options.prisma.knowledgeDocument.findMany({
      where: { folderId: folder.folderId },
      orderBy: [{ createdAt: 'asc' }],
      take: 2,
    });
    existingDocument = docs[0] ? {
      documentId: docs[0].documentId,
      markdownHash: docs[0].markdownHash,
      itemCount: docs[0].itemCount,
      status: docs[0].status,
    } : null;
    // 同一项目只保留一个招标文件库文档；多余的删除，避免重复库。
    for (const extra of docs.slice(1)) {
      await store.deleteDocument(extra.documentId);
    }
  }
  const plan = planTenderKnowledgeSync({
    remainingMarkdown,
    excludedFormat: extracted.excludedFormat,
    forceUpdate: options.forceUpdate,
    existing: folder && existingDocument ? {
      folderId: folder.folderId,
      documentId: existingDocument.documentId,
      sourceHash: existingDocument.markdownHash,
      itemCount: existingDocument.itemCount,
      status: existingDocument.status,
    } : folder ? { folderId: folder.folderId } : null,
  });
  if (plan.action === 'skip' || plan.action === 'reuse') {
    return {
      ...plan,
      folderId: plan.existingFolderId,
      documentId: plan.existingDocumentId,
      itemCount: existingDocument?.itemCount,
    };
  }

  const label = await loadProjectLabel(options.prisma, options.projectId);
  const folderName = formatProjectTenderFolderName(label);
  const fileName = formatTenderKnowledgeDocumentName(options.tenderFileName);
  const sourceBuffer = Buffer.from(`${remainingMarkdown}\n`, 'utf8');
  let folderId = folder?.folderId;
  if (!folderId) {
    const created = await (store as any).createProjectTenderFolder({
      name: folderName,
      projectId: options.projectId,
    });
    folderId = created.id;
  } else {
    await (store as any).renameFolder(folderId, folderName).catch(() => undefined);
  }

  let documentId = existingDocument?.documentId;
  if (!documentId) {
    const ingested = await ingestUpload(store, folderId, fileName, '.md', sourceBuffer);
    documentId = ingested.document.id;
    await store.updateMarkdownMetadata(documentId, remainingMarkdown);
  } else {
    const { createKnowledgeBasePaths } = await import('../document/paths');
    const kb = createKnowledgeBasePaths();
    const row = await store.getDocumentRow(documentId);
    await fs.mkdir(kb.resolve(path.dirname(row.sourcePath)), { recursive: true });
    await fs.writeFile(kb.resolve(row.sourcePath), sourceBuffer);
    await fs.writeFile(kb.resolve(row.markdownPath), `${remainingMarkdown}\n`, 'utf8');
    await store.updateMarkdownMetadata(documentId, remainingMarkdown);
    await store.updateDocument(documentId, { fileName, status: 'pending', progress: 0, message: '正在更新本项目招标文件知识库', error: null });
    await store.clearDocumentProcessingFromStep(documentId, 'build_blocks');
  }

  const prepared = await prepareDocument(store, documentId);
  if (!prepared.success) {
    throw new Error(prepared.document?.message || '本项目招标文件知识库切条失败');
  }
  const blocks = await store.readBlocks(documentId);
  const filteredBlocks = await store.readFilteredBlocks(documentId);
  const items = buildTenderKnowledgeItemsFromBlocks(blocks, fileName);
  if (!items.length) {
    await store.updateDocument(documentId, {
      status: 'error',
      progress: 100,
      message: '排除投标文件格式后没有可入库的其余内容',
      error: '排除投标文件格式后没有可入库的其余内容',
      itemCount: 0,
    });
    return { ...plan, folderId, documentId, itemCount: 0, reason: '排除投标文件格式后没有可入库的其余内容' };
  }
  await saveDeterministicItems(store, documentId, items, blocks.length, filteredBlocks.length);
  await store.updateDocument(documentId, {
    status: 'success',
    progress: 100,
    message: `已入库 ${items.length} 条招标要求（不含投标文件格式）`,
    error: null,
    itemCount: items.length,
    blockCount: blocks.length,
    filteredBlockCount: filteredBlocks.length,
    candidateItemCount: items.length,
  });
  const indexed = await indexTenderDocument(store, documentId);
  return {
    ...plan,
    folderId,
    documentId,
    itemCount: items.length,
    vectorIndexed: indexed.ok,
    vectorError: indexed.error,
  };
}

export function describeTenderKnowledgeSync(result: TenderKnowledgeSyncResult): string {
  if (result.action === 'skip') return result.reason;
  const count = result.itemCount ? `共 ${result.itemCount} 条招标要求` : '已绑定本项目招标文件知识库';
  if (result.action === 'reuse') return `${result.reason}${result.itemCount ? `（${count}）` : ''}`;
  const vector = result.vectorIndexed === false
    ? `向量索引暂不可用${result.vectorError ? `：${result.vectorError}` : ''}，正文生成将降级为字面检索。`
    : '并已进入自动向量索引。';
  return `${result.reason}${result.itemCount ? `，${count}` : ''}。${vector}`;
}
