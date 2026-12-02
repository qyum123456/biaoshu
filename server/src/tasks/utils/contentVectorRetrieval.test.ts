import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildVectorQueryText,
  formatVectorRetrievalLog,
  supplementKnowledgeHitsWithVector,
} from './contentVectorRetrieval';
import type { FillRetrievalMaterial, RetrievedFillHit } from './contentFillRetrieval';

test('buildVectorQueryText joins distinctive title, requirements and aliases', () => {
  const text = buildVectorQueryText(['实施方案', '实施方案', '评分要点：技术方案', '施工组织']);
  assert.equal(text, '实施方案；评分要点：技术方案；施工组织');
});

test('supplementKnowledgeHitsWithVector keeps lexical hits when prisma is missing', async () => {
  const lexical: RetrievedFillHit[] = [
    { id: 'doc-a::item-1', heading: '方案', kind: 'enterprise', role: 'enterprise', quote: '字面命中', score: 12 },
  ];
  const result = await supplementKnowledgeHitsWithVector({
    queryText: '实施方案',
    lexicalHits: lexical,
    materials: [{ id: 'doc-a::item-1', title: '方案', content: '字面命中' }],
    limit: 8,
  });
  assert.equal(result.hits.length, 1);
  assert.equal(result.stats.fallbackReason, 'no-prisma');
  assert.equal(result.stats.usedLexicalCount, 1);
  assert.equal(result.stats.usedVectorCount, 0);
});

test('unions lexical and vector hits, then reranks with a mocked HTTP client', async () => {
  const materials: FillRetrievalMaterial[] = [
    { id: 'doc-a::lex', title: '字面条目', content: '与标题完全相同的实施方案说明' },
    { id: 'doc-a::vec', title: '同义条目', content: '本项目的技术实现路径与部署方式' },
    { id: 'doc-a::other', title: '无关条目', content: '商务报价与付款条款' },
  ];
  const lexical: RetrievedFillHit[] = [
    { id: 'doc-a::lex', heading: '字面条目', kind: 'enterprise', role: 'enterprise', quote: '与标题完全相同的实施方案说明', score: 20 },
  ];
  const prisma = {
    $queryRawUnsafe: async (sql: string) => {
      if (String(sql).includes('pg_extension')) return [{ extname: 'vector', extversion: '0.8.0' }];
      if (String(sql).includes('SELECT 1 FROM knowledge_item_embeddings')) return [{ '?column?': 1 }];
      if (String(sql).includes('vector_index_meta')) {
        return [{ model_name: 'bge', dimension: 3, status: 'ready', message: '' }];
      }
      if (String(sql).includes('<=>')) {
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
    const body = JSON.parse(String(init.body));
    if (href.includes('/embeddings')) {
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
      assert.equal(body.query, '技术方案实施方案');
      assert.ok(Array.isArray(body.documents));
      // Prefer the synonym item over the lexical title match.
      const scores = body.documents.map((text: string) => (String(text).includes('技术实现路径') ? 0.99 : 0.1));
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

  const previous = process.env.YIBIAO_EMBEDDINGS_URL;
  const previousRerank = process.env.YIBIAO_RERANK_URL;
  process.env.YIBIAO_EMBEDDINGS_URL = 'http://vector.test/v1/embeddings';
  process.env.YIBIAO_RERANK_URL = 'http://vector.test/v1/rerank';
  try {
    const result = await supplementKnowledgeHitsWithVector({
      queryText: '技术方案实施方案',
      lexicalHits: lexical,
      materials,
      limit: 8,
      prisma,
      documentIds: ['doc-a'],
      fetchImpl,
    });
    assert.equal(result.stats.lexicalCount, 1);
    assert.equal(result.stats.vectorCount, 2);
    assert.equal(result.stats.reranked, true);
    assert.equal(result.hits[0].id, 'doc-a::vec');
    assert.ok(result.hits.some((hit) => hit.id === 'doc-a::lex'));
    assert.equal(result.stats.usedVectorCount, 1);
    assert.equal(result.stats.usedLexicalCount, 1);
    assert.match(formatVectorRetrievalLog(result.stats), /字面 1\/1/);
    assert.match(formatVectorRetrievalLog(result.stats), /向量 1\/2/);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_EMBEDDINGS_URL;
    else process.env.YIBIAO_EMBEDDINGS_URL = previous;
    if (previousRerank === undefined) delete process.env.YIBIAO_RERANK_URL;
    else process.env.YIBIAO_RERANK_URL = previousRerank;
  }
});

test('falls back to lexical hits when the embedding service is unavailable', async () => {
  const lexical: RetrievedFillHit[] = [
    { id: 'doc-a::lex', heading: '字面条目', kind: 'enterprise', role: 'enterprise', quote: '字面', score: 20 },
  ];
  const prisma = {
    $queryRawUnsafe: async (sql: string) => {
      if (String(sql).includes('pg_extension')) return [{ extname: 'vector' }];
      if (String(sql).includes('SELECT 1 FROM knowledge_item_embeddings')) return [{ '?column?': 1 }];
      if (String(sql).includes('vector_index_meta')) return [{ model_name: 'bge', dimension: 3, status: 'ready', message: '' }];
      return [];
    },
    $executeRawUnsafe: async () => 0,
  } as any;
  const fetchImpl = (async () => {
    throw new Error('connect timeout');
  }) as typeof fetch;
  const result = await supplementKnowledgeHitsWithVector({
    queryText: '实施方案',
    lexicalHits: lexical,
    materials: [{ id: 'doc-a::lex', title: '字面条目', content: '字面' }],
    limit: 6,
    prisma,
    fetchImpl,
  });
  assert.equal(result.hits[0].id, 'doc-a::lex');
  assert.ok(result.stats.fallbackReason);
  assert.equal(result.stats.usedLexicalCount, 1);
});
