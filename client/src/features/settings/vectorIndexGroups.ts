// 设置页「各知识库文档向量状态」按知识库（文件夹）分组。默认全部收起。

export interface VectorIndexDocumentLike {
  documentId: string;
  folderId?: string;
  folderName?: string;
  folderKind?: string;
  fileName?: string;
  parseStatus?: string;
  status?: string;
  indexedCount?: number;
  skippedCount?: number;
  failedCount?: number;
  error?: string;
  message?: string;
  lastSuccessAt?: string | null;
  lastFailedAt?: string | null;
  lastAttemptAt?: string | null;
  itemCount?: number;
  modelName?: string;
}

export interface KnowledgeFolderVectorIndexGroup<T extends VectorIndexDocumentLike = VectorIndexDocumentLike> {
  folderId: string;
  folderName: string;
  folderKind?: string;
  documentCount: number;
  indexedDocuments: number;
  unindexedDocuments: number;
  failedDocuments: number;
  partialDocuments: number;
  defaultExpanded: false;
  documents: T[];
}

export function createCollapsedFolderIds(): string[] {
  return [];
}

export function isFolderExpanded(expandedIds: readonly string[] | null | undefined, folderId: string): boolean {
  const id = String(folderId || '').trim();
  if (!id) return false;
  return Boolean(expandedIds && expandedIds.includes(id));
}

export function toggleFolderExpanded(expandedIds: readonly string[] | null | undefined, folderId: string): string[] {
  const id = String(folderId || '').trim();
  const current = Array.isArray(expandedIds) ? [...expandedIds] : [];
  if (!id) return current;
  const index = current.indexOf(id);
  if (index >= 0) {
    current.splice(index, 1);
    return current;
  }
  current.push(id);
  return current;
}

function documentFolderKey(document: VectorIndexDocumentLike): string {
  return String(document.folderId || document.folderName || '').trim() || '__ungrouped__';
}

function isIndexedStatus(status?: string): boolean {
  return String(status || '').trim() === 'success';
}

function isFailedStatus(status?: string): boolean {
  return String(status || '').trim() === 'failed';
}

function isPartialStatus(status?: string): boolean {
  return String(status || '').trim() === 'partial';
}

function isUnindexedStatus(status?: string, indexedCount?: number): boolean {
  if (isIndexedStatus(status) || isFailedStatus(status) || isPartialStatus(status)) return false;
  return Number(indexedCount || 0) <= 0;
}

export function groupKnowledgeDocumentVectorIndexes<T extends VectorIndexDocumentLike>(
  documents: T[] | null | undefined,
): KnowledgeFolderVectorIndexGroup<T>[] {
  const groups: KnowledgeFolderVectorIndexGroup<T>[] = [];
  const indexByKey = new Map<string, KnowledgeFolderVectorIndexGroup<T>>();
  for (const document of documents || []) {
    const key = documentFolderKey(document);
    let group = indexByKey.get(key);
    if (!group) {
      group = {
        folderId: String(document.folderId || key),
        folderName: String(document.folderName || '').trim() || '未命名知识库',
        folderKind: String(document.folderKind || '').trim() || undefined,
        documentCount: 0,
        indexedDocuments: 0,
        unindexedDocuments: 0,
        failedDocuments: 0,
        partialDocuments: 0,
        defaultExpanded: false,
        documents: [],
      };
      indexByKey.set(key, group);
      groups.push(group);
    }
    group.documents.push(document);
    group.documentCount += 1;
    if (isIndexedStatus(document.status)) group.indexedDocuments += 1;
    else if (isFailedStatus(document.status)) group.failedDocuments += 1;
    else if (isPartialStatus(document.status)) group.partialDocuments += 1;
    else if (isUnindexedStatus(document.status, document.indexedCount)) group.unindexedDocuments += 1;
    else group.unindexedDocuments += 1;
  }
  return groups;
}

export function formatFolderVectorSummary(group: KnowledgeFolderVectorIndexGroup): string {
  const parts = [
    `已索引 ${group.indexedDocuments} 份`,
    `未索引 ${group.unindexedDocuments} 份`,
    `失败 ${group.failedDocuments} 份`,
  ];
  if (group.partialDocuments) parts.push(`部分成功 ${group.partialDocuments} 份`);
  parts.push(`共 ${group.documentCount} 份`);
  return parts.join('，');
}

export function needsLegacyVectorRebuildHint(documents: VectorIndexDocumentLike[] | null | undefined): boolean {
  return (documents || []).some((document) => {
    const parseStatus = String(document.parseStatus || '').trim();
    const status = String(document.status || '').trim();
    const indexed = Number(document.indexedCount || 0);
    const parsed = !parseStatus || parseStatus === 'success';
    return parsed && indexed <= 0 && (!status || status === 'idle' || status === 'skipped');
  });
}

export const LEGACY_VECTOR_REBUILD_HINT = '这些是向量功能上线前已解析的文档，需要点一次「重建已有知识库向量索引」才会写入向量。';

export function formatFolderVectorTitle(folderName?: string | null, folderKind?: string | null): string {
  const name = String(folderName || '').trim();
  if (String(folderKind || '') === 'project_tender' || /^本项目招标文件知识库/.test(name)) {
    return name || '本项目招标文件知识库';
  }
  if (!name || name === '未命名知识库') return '未命名知识库';
  if (/^知识库\s*[:：]/.test(name)) return name;
  return `知识库：${name}`;
}

export function formatVectorIndexUpdatedAt(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
