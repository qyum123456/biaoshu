import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  documentVectorIndexPatchFromReport,
  formatDocumentVectorIndexLabel,
  listKnowledgeDocumentVectorIndexes,
  mergeVectorIndexWithEmbeddingCount,
  shouldBackfillVectorIndexFromEmbeddings,
  upsertKnowledgeDocumentVectorIndex,
} from './vectorDocumentIndex';
import {
  createCollapsedFolderIds,
  formatFolderVectorTitle,
  formatVectorIndexUpdatedAt,
  groupKnowledgeDocumentVectorIndexes,
  isFolderExpanded,
  needsLegacyVectorRebuildHint,
  toggleFolderExpanded,
} from '../../../client/src/features/settings/vectorIndexGroups';

test('索引失败会留下可读原因', () => {
  const patch = documentVectorIndexPatchFromReport({
    ok: false,
    indexed: 0,
    skipped: 0,
    failed: 3,
    deleted: 0,
    modelName: 'bge',
    message: 'connect timeout: embeddings 服务无响应',
  }, new Date('2026-11-30T06:20:00.000Z'));
  assert.equal(patch.status, 'failed');
  assert.match(patch.error, /embeddings 服务无响应/);
  assert.equal(patch.lastFailedAt?.toISOString(), '2026-11-30T06:20:00.000Z');
  assert.equal(patch.lastSuccessAt, null);
  assert.equal(formatDocumentVectorIndexLabel(patch.status), '失败');
});

test('成功后原因清空并标记成功', () => {
  const patch = documentVectorIndexPatchFromReport({
    ok: true,
    indexed: 4,
    skipped: 2,
    failed: 0,
    deleted: 0,
    modelName: 'bge',
    message: '已索引 4 条，跳过 2 条，删除 0 条',
  }, new Date('2026-11-30T06:21:00.000Z'));
  assert.equal(patch.status, 'success');
  assert.equal(patch.error, '');
  assert.equal(patch.lastSuccessAt?.toISOString(), '2026-11-30T06:21:00.000Z');
  assert.equal(patch.lastFailedAt, null);
  assert.equal(formatDocumentVectorIndexLabel(patch.status), '已索引');
});

test('部分成功时保留失败原因', () => {
  const patch = documentVectorIndexPatchFromReport({
    ok: false,
    indexed: 2,
    skipped: 1,
    failed: 1,
    modelName: 'bge',
    message: '第 3 条向量维度不一致',
  });
  assert.equal(patch.status, 'partial');
  assert.match(patch.error, /向量维度不一致/);
  assert.ok(patch.lastFailedAt);
});

test('upsertKnowledgeDocumentVectorIndex 失败写入可读原因，成功后清空', async () => {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const prisma = {
    $executeRawUnsafe: async (sql: string, ...values: unknown[]) => {
      statements.push({ sql, values });
      return 1;
    },
  } as any;

  const failed = await upsertKnowledgeDocumentVectorIndex(prisma, 'doc-a', {
    ok: false,
    indexed: 0,
    skipped: 0,
    failed: 0,
    deleted: 0,
    modelName: '',
    message: 'Postgres 尚未安装或启用 pgvector 扩展',
  }, new Date('2026-11-30T06:30:00.000Z'));
  assert.equal(failed?.status, 'failed');
  assert.match(String(statements[0].values[10]), /pgvector 扩展/);
  assert.equal(statements[0].values[1], 'failed');

  const ok = await upsertKnowledgeDocumentVectorIndex(prisma, 'doc-a', {
    ok: true,
    indexed: 5,
    skipped: 0,
    failed: 0,
    deleted: 0,
    modelName: 'bge',
    message: '已索引 5 条，跳过 0 条，删除 0 条',
  }, new Date('2026-11-30T06:31:00.000Z'));
  assert.equal(ok?.status, 'success');
  assert.equal(ok?.error, '');
  assert.equal(statements[1].values[1], 'success');
  assert.equal(statements[1].values[10], '');
});

test('有 embeddings 时不应显示已索引 0，空状态表按实际条数同步为已索引', () => {
  const row = {
    documentId: 'doc-a',
    status: 'idle' as const,
    indexedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    deletedCount: 0,
    modelName: '',
    lastSuccessAt: null,
    lastFailedAt: null,
    lastAttemptAt: null,
    error: '',
    message: '',
    folderId: 'folder-1',
    folderName: '1',
    fileName: '模拟测试.docx',
    parseStatus: 'success',
    itemCount: 4,
  };
  const merged = mergeVectorIndexWithEmbeddingCount(row, {
    indexedCount: 4,
    modelName: 'bge',
    lastSuccessAt: '2026-11-30T06:00:00.000Z',
  });
  assert.equal(merged.status, 'success');
  assert.equal(merged.indexedCount, 4);
  assert.notEqual(merged.indexedCount, 0);
  assert.equal(merged.modelName, 'bge');
  assert.equal(merged.error, '');
  assert.equal(shouldBackfillVectorIndexFromEmbeddings({ status: 'idle', indexedCount: 0 }, 4), true);
  assert.equal(shouldBackfillVectorIndexFromEmbeddings({ status: 'success', indexedCount: 4 }, 4), false);
});

test('没有 embeddings 时保持未索引，不把空状态写成已索引', () => {
  const row = {
    documentId: 'doc-b',
    status: 'idle' as const,
    indexedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    deletedCount: 0,
    modelName: '',
    lastSuccessAt: null,
    lastFailedAt: null,
    lastAttemptAt: null,
    error: '',
    message: '',
    folderId: 'folder-1',
    folderName: '库A',
    fileName: '旧文档.docx',
    parseStatus: 'success',
    itemCount: 8,
  };
  const merged = mergeVectorIndexWithEmbeddingCount(row, { indexedCount: 0 });
  assert.equal(merged.status, 'idle');
  assert.equal(merged.indexedCount, 0);
  assert.equal(shouldBackfillVectorIndexFromEmbeddings({ status: 'idle', indexedCount: 0 }, 0), false);
});

test('按知识库分组且默认全部收起', () => {
  const groups = groupKnowledgeDocumentVectorIndexes([
    { documentId: 'd1', folderId: 'f1', folderName: '库A', fileName: 'a.docx', status: 'success', indexedCount: 10 },
    { documentId: 'd2', folderId: 'f1', folderName: '库A', fileName: 'b.docx', status: 'idle', indexedCount: 0 },
    { documentId: 'd3', folderId: 'f2', folderName: '库B', fileName: 'c.docx', status: 'failed', indexedCount: 0 },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].folderName, '库A');
  assert.equal(groups[0].defaultExpanded, false);
  assert.equal(groups[0].indexedDocuments, 1);
  assert.equal(groups[0].unindexedDocuments, 1);
  assert.equal(groups[0].failedDocuments, 0);
  assert.equal(groups[0].documents.map((item) => item.fileName).join(','), 'a.docx,b.docx');
  assert.equal(groups[1].folderName, '库B');
  assert.equal(groups[1].failedDocuments, 1);
  assert.equal(groups[1].defaultExpanded, false);
  const collapsed = createCollapsedFolderIds();
  assert.deepEqual(collapsed, []);
  assert.equal(isFolderExpanded(collapsed, 'f1'), false);
  assert.equal(isFolderExpanded(undefined, 'f1'), false);
  const opened = toggleFolderExpanded(collapsed, 'f1');
  assert.equal(isFolderExpanded(opened, 'f1'), true);
  assert.equal(isFolderExpanded(opened, 'f2'), false);
  assert.equal(isFolderExpanded(toggleFolderExpanded(opened, 'f1'), 'f1'), false);
  assert.equal(needsLegacyVectorRebuildHint(groups[0].documents), true);
  assert.equal(needsLegacyVectorRebuildHint(groups[1].documents), false);
  assert.equal(formatFolderVectorTitle(groups[0].folderName), '知识库：库A');
  assert.equal(formatFolderVectorTitle('1'), '知识库：1');
  assert.equal(formatFolderVectorTitle('知识库：已有名称'), '知识库：已有名称');
  assert.equal(formatFolderVectorTitle(''), '未命名知识库');
  assert.equal(formatFolderVectorTitle('本项目招标文件知识库（示例项目）'), '本项目招标文件知识库（示例项目）');
  assert.equal(formatFolderVectorTitle('安全服务', 'project_tender'), '安全服务');
  const updated = formatVectorIndexUpdatedAt('2026-11-30T06:00:00.000Z');
  assert.ok(updated);
  assert.equal(updated.includes('上海时区'), false);
  assert.equal(`最近更新 ${updated}`.includes('上海时区'), false);
});

test('listKnowledgeDocumentVectorIndexes 在状态表为空时按 embeddings 回填，不显示已索引 0', async () => {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const prisma = {
    $queryRawUnsafe: async (sql: string) => {
      if (String(sql).includes('FROM knowledge_documents')) {
        return [{
          document_id: 'doc-a',
          folder_id: 'folder-1',
          folder_name: '1',
          file_name: '模拟测试.docx',
          parse_status: 'success',
          item_count: 4,
          status: null,
          indexed_count: null,
          skipped_count: null,
          failed_count: null,
          deleted_count: null,
          model_name: null,
          last_success_at: null,
          last_failed_at: null,
          last_attempt_at: null,
          error: null,
          message: null,
        }];
      }
      if (String(sql).includes('FROM knowledge_item_embeddings')) {
        return [{
          document_id: 'doc-a',
          indexed_count: 4,
          model_name: 'bge',
          last_success_at: new Date('2026-11-30T06:00:00.000Z'),
        }];
      }
      return [];
    },
    $executeRawUnsafe: async (sql: string, ...values: unknown[]) => {
      statements.push({ sql, values });
      return 1;
    },
  } as any;
  const rows = await listKnowledgeDocumentVectorIndexes(prisma);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'success');
  assert.equal(rows[0].indexedCount, 4);
  assert.equal(rows[0].modelName, 'bge');
  assert.ok(statements.length >= 1);
  assert.equal(statements[0].values[1], 'success');
  assert.equal(statements[0].values[2], 4);
});
