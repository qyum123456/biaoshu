import assert from 'node:assert/strict';
import test from 'node:test';
import {
  embedTexts,
  hashEmbeddingText,
  replaceKnowledgeImagesForEmbedding,
  resolveEmbeddingsUrl,
  textForKnowledgeEmbedding,
} from './embeddingsClient';
import { rerankDocuments, resolveRerankUrl } from './rerankClient';

test('replaces kb-image URIs with a text placeholder and omits image bytes', () => {
  const text = textForKnowledgeEmbedding({
    title: '系统构成',
    resume: '结构说明',
    content: '见图。\n\n![结构示意](kb-image:doc-a/img-0001.png)\n\n后续说明。',
  });
  assert.match(text, /【图片：结构示意】/);
  assert.doesNotMatch(text, /kb-image:/);
  assert.equal(replaceKnowledgeImagesForEmbedding('![无标题](kb-image:x.png)'), '【图片：无标题】');
});

test('resolves embeddings and rerank URLs whether or not the path is included', () => {
  assert.equal(resolveEmbeddingsUrl('http://192.168.1.52:8001/v1/embeddings'), 'http://192.168.1.52:8001/v1/embeddings');
  assert.equal(resolveEmbeddingsUrl('http://192.168.1.52:8001'), 'http://192.168.1.52:8001/v1/embeddings');
  assert.equal(resolveRerankUrl('http://192.168.1.52:8001/v1/rerank'), 'http://192.168.1.52:8001/v1/rerank');
  assert.equal(resolveRerankUrl('http://192.168.1.52:8001/'), 'http://192.168.1.52:8001/v1/rerank');
});

test('embedTexts posts OpenAI-compatible input and reads dimension from the response', async () => {
  const calls: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: any, init?: any) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)), headers: init.headers });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'bge',
        data: [
          { index: 1, embedding: [0, 1, 0] },
          { index: 0, embedding: [1, 0, 0] },
        ],
      }),
    } as Response;
  }) as typeof fetch;
  const result = await embedTexts(['alpha', 'beta'], {
    base_url: 'http://192.168.1.52:8001/v1/embeddings',
    model_name: 'bge',
    api_key: 'secret',
  }, fetchImpl);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://192.168.1.52:8001/v1/embeddings');
  assert.deepEqual(calls[0].body, { input: ['alpha', 'beta'], model: 'bge' });
  assert.equal(calls[0].headers.Authorization, 'Bearer secret');
  assert.equal(result.model, 'bge');
  assert.equal(result.dimension, 3);
  assert.deepEqual(result.vectors, [[1, 0, 0], [0, 1, 0]]);
  assert.ok(hashEmbeddingText('bge', 'alpha'));
});

test('embedTexts omits model and Authorization when they are empty', async () => {
  let body: any;
  let headers: Record<string, string> = {};
  const fetchImpl = (async (_url: any, init?: any) => {
    body = JSON.parse(String(init.body));
    headers = init.headers;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
    } as Response;
  }) as typeof fetch;
  await embedTexts(['ping'], { base_url: 'http://example/v1/embeddings', model_name: '', api_key: '' }, fetchImpl);
  assert.deepEqual(body, { input: ['ping'] });
  assert.equal(headers.Authorization, undefined);
});

test('rerankDocuments posts query/documents and returns relevance scores', async () => {
  const fetchImpl = (async (url: any, init?: any) => {
    assert.equal(String(url), 'http://192.168.1.52:8001/v1/rerank');
    assert.deepEqual(JSON.parse(String(init.body)), { query: 'ping', documents: ['hello', 'world'], model: 'bge' });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'bge',
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.2 },
        ],
      }),
    } as Response;
  }) as typeof fetch;
  const result = await rerankDocuments('ping', ['hello', 'world'], {
    base_url: 'http://192.168.1.52:8001/v1/rerank',
    model_name: 'bge',
  }, fetchImpl);
  assert.deepEqual(result, [
    { index: 1, relevanceScore: 0.9 },
    { index: 0, relevanceScore: 0.2 },
  ]);
});
