import assert from 'node:assert/strict';
import test from 'node:test';
import { probeEmbeddingModel, probeRerankModel } from './vectorModelProbe';

test('probeEmbeddingModel reports dimension from a mocked embeddings response', async () => {
  const fetchImpl = (async (url: any, init?: any) => {
    assert.equal(String(url), 'http://192.168.1.52:8001/v1/embeddings');
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, 'bge');
    assert.ok(Array.isArray(body.input) || typeof body.input === 'string');
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'bge',
        data: [{ index: 0, embedding: Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)) }],
      }),
    } as Response;
  }) as typeof fetch;
  const result = await probeEmbeddingModel({
    base_url: 'http://192.168.1.52:8001/v1/embeddings',
    model_name: 'bge',
  }, null, fetchImpl);
  assert.equal(result.success, true);
  assert.equal(result.dimension, 1024);
  assert.match(result.message, /1024 维向量/);
  assert.match(result.message, /bge/);
});

test('probeEmbeddingModel returns a Chinese failure when the service is down', async () => {
  const fetchImpl = (async () => {
    throw new Error('connect timeout');
  }) as typeof fetch;
  const result = await probeEmbeddingModel({
    base_url: 'http://192.168.1.52:8001/v1/embeddings',
    model_name: 'bge',
  }, null, fetchImpl);
  assert.equal(result.success, false);
  assert.match(result.message, /失败|timeout|connect/i);
});

test('probeRerankModel reports relevance scores from a mocked rerank response', async () => {
  const fetchImpl = (async (url: any, init?: any) => {
    assert.equal(String(url), 'http://192.168.1.52:8001/v1/rerank');
    const body = JSON.parse(String(init.body));
    assert.equal(body.query, '向量重排连通性测试');
    assert.equal(body.documents.length, 2);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'bge',
        results: [
          { index: 0, relevance_score: 0.81 },
          { index: 1, relevance_score: 0.12 },
        ],
      }),
    } as Response;
  }) as typeof fetch;
  const result = await probeRerankModel({
    base_url: 'http://192.168.1.52:8001/v1/rerank',
    model_name: 'bge',
  }, null, fetchImpl);
  assert.equal(result.success, true);
  assert.deepEqual(result.scores, [0.81, 0.12]);
  assert.match(result.message, /相关性分数/);
});

test('probe uses stored api key when the form key is empty', async () => {
  let auth = '';
  const fetchImpl = (async (_url: any, init?: any) => {
    auth = init.headers.Authorization;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
    } as Response;
  }) as typeof fetch;
  const result = await probeEmbeddingModel(
    { base_url: 'http://example/v1/embeddings', model_name: 'bge', api_key: '' },
    { api_key: 'stored-key' },
    fetchImpl,
  );
  assert.equal(result.success, true);
  assert.equal(auth, 'Bearer stored-key');
  assert.equal(result.dimension, 2);
});
