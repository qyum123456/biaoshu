import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSectionKnowledgeReferenceAsync } from './contentKnowledgeReference';
import { deriveSectionFillRequirements, retrieveSectionEvidenceAsync } from './contentGenerationRetrieval';
import { retrieveSharedSectionKnowledge } from './sectionKnowledgeRetrieval';
import type { FillRetrievalMaterial } from './contentFillRetrieval';

function createVectorProbe() {
  let embeddingCalls = 0;
  let rerankCalls = 0;
  let searchCalls = 0;
  const prisma = {
    $queryRawUnsafe: async (sql: string) => {
      if (String(sql).includes('pg_extension')) return [{ extname: 'vector', extversion: '0.8.0' }];
      if (String(sql).includes('SELECT 1 FROM knowledge_item_embeddings')) return [{ '?column?': 1 }];
      if (String(sql).includes('vector_index_meta')) {
        return [{ model_name: 'bge', dimension: 3, status: 'ready', message: '' }];
      }
      if (String(sql).includes('<=>')) {
        searchCalls += 1;
        return [
          { document_id: 'doc-a', item_id: 'vec', composite_id: 'doc-a::vec', score: 0.91 },
          { document_id: 'doc-a', item_id: 'lex', composite_id: 'doc-a::lex', score: 0.4 },
        ];
      }
      return [];
    },
    $executeRawUnsafe: async () => 0,
  } as any;
  const fetchImpl = (async (url: any, init?: any) => {
    const href = String(url);
    if (href.includes('/embeddings')) {
      embeddingCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          model: 'bge',
          data: [{ index: 0, embedding: [1, 0, 0] }],
        }),
      } as Response;
    }
    if (href.includes('/rerank')) {
      rerankCalls += 1;
      const body = JSON.parse(String(init?.body || '{}'));
      const scores = (body.documents || []).map((text: string) => (String(text).includes('技术实现路径') ? 0.99 : 0.2));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          results: scores.map((score: number, index: number) => ({ index, relevance_score: score })),
        }),
      } as Response;
    }
    throw new Error(`unexpected url ${href}`);
  }) as typeof fetch;
  return {
    prisma,
    fetchImpl,
    counts: () => ({ embeddingCalls, rerankCalls, searchCalls }),
  };
}

test('同一节正文和插图共用一次向量搜索与重排，usedItems 与正文知识库命中一致', async () => {
  const materials: FillRetrievalMaterial[] = [
    { id: 'doc-a::lex', title: '字面条目', content: '与标题完全相同的实施方案说明' },
    { id: 'doc-a::vec', title: '同义条目', content: '本项目的技术实现路径与部署方式' },
    { id: 'doc-a::other', title: '无关条目', content: '商务报价与付款条款' },
  ];
  const knowledgeContentMap = new Map(materials.map((item) => [item.id, { content: item.content }]));
  const knowledgeItems = materials.map((item) => ({ id: item.id, title: item.title, content: item.content }));
  const probe = createVectorProbe();
  const previous = process.env.YIBIAO_EMBEDDINGS_URL;
  const previousRerank = process.env.YIBIAO_RERANK_URL;
  process.env.YIBIAO_EMBEDDINGS_URL = 'http://vector.test/v1/embeddings';
  process.env.YIBIAO_RERANK_URL = 'http://vector.test/v1/rerank';
  try {
    const shared = await retrieveSharedSectionKnowledge({
      chapter: { id: 'sec-1', title: '技术方案实施方案' },
      knowledgeItems,
      knowledgeContentMap,
      prisma: probe.prisma,
      fetchImpl: probe.fetchImpl,
      documentIds: ['doc-a'],
    });
    const reference = await buildSectionKnowledgeReferenceAsync({
      chapter: { id: 'sec-1', title: '技术方案实施方案' },
      knowledgeItems,
      knowledgeContentMap,
      prisma: probe.prisma,
      fetchImpl: probe.fetchImpl,
      sharedKnowledge: shared,
    });
    const requirement = deriveSectionFillRequirements({
      item: { id: 'sec-1', title: '技术方案实施方案' },
    });
    const retrieval = await retrieveSectionEvidenceAsync(requirement, {
      tenderMarkdown: '# 技术要求\n投标人应提供实施方案。\n',
      knowledgeSelected: true,
      knowledgeMaterials: materials,
    }, {
      prisma: probe.prisma,
      fetchImpl: probe.fetchImpl,
      sharedKnowledge: shared,
    });

    const counts = probe.counts();
    assert.equal(counts.embeddingCalls, 1);
    assert.equal(counts.rerankCalls, 1);
    assert.equal(counts.searchCalls, 1);

    const writeIds = retrieval.hits.filter((hit) => hit.source === 'knowledge').map((hit) => hit.id).sort();
    const imageIds = reference.usedItems.map((item) => item.id).sort();
    assert.deepEqual(imageIds, writeIds);
    assert.deepEqual(imageIds, shared.usedItems.map((item) => item.id).sort());
    assert.ok(writeIds.includes('doc-a::vec'));
    assert.equal(writeIds.includes('doc-a::other'), false);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_EMBEDDINGS_URL;
    else process.env.YIBIAO_EMBEDDINGS_URL = previous;
    if (previousRerank === undefined) delete process.env.YIBIAO_RERANK_URL;
    else process.env.YIBIAO_RERANK_URL = previousRerank;
  }
});
