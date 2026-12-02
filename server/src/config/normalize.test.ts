import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeConfig } from './normalize';

test('migrates removed text providers to custom without losing their active profile', () => {
  const normalized = normalizeConfig({
    text_model_provider: 'volcengine',
    api_key: 'text-key',
    base_url: 'https://text.example/v1',
    model_name: 'text-model',
    context_length_limit: 64000,
    concurrency_limit: 7,
    request_mode: 'normal',
    text_model_profiles: {
      volcengine: {
        api_key: 'profile-key',
        base_url: 'https://profile.example/v1',
        model_name: 'profile-model',
        context_length_limit: 32000,
        concurrency_limit: 5,
        request_mode: 'stream',
      },
    },
  });

  assert.equal(normalized.text_model_provider, 'custom');
  assert.equal(normalized.api_key, 'text-key');
  assert.equal(normalized.base_url, 'https://text.example/v1');
  assert.equal(normalized.model_name, 'text-model');
  assert.equal(normalized.concurrency_limit, 7);
});

test('drops legacy image model settings from normalized config', () => {
  const normalized = normalizeConfig({
    text_model_provider: 'deepseek',
    image_model: {
      provider: 'google-ai-studio',
      api_key: 'image-key',
      base_url: 'https://image.example/v1',
      model_name: 'image-model',
    },
    image_model_profiles: {
      'google-ai-studio': {
        api_key: 'image-key',
        base_url: 'https://image.example/v1',
        model_name: 'image-model',
        image_size: '1024x1024',
      },
    },
  });

  assert.equal(normalized.image_model, undefined);
  assert.equal(normalized.image_model_profiles, undefined);
});

test('keeps embedding and rerank model settings and fills defaults', () => {
  const normalized = normalizeConfig({
    embedding_model: {
      base_url: 'http://192.168.1.52:8001/v1/embeddings',
      model_name: 'bge',
      api_key: 'embed-key',
    },
    rerank_model: {
      base_url: 'http://192.168.1.52:8001/v1/rerank',
      model_name: 'bge',
    },
  });
  assert.equal(normalized.embedding_model.base_url, 'http://192.168.1.52:8001/v1/embeddings');
  assert.equal(normalized.embedding_model.model_name, 'bge');
  assert.equal(normalized.embedding_model.api_key, 'embed-key');
  assert.equal(normalized.rerank_model.base_url, 'http://192.168.1.52:8001/v1/rerank');
  assert.equal(normalized.rerank_model.model_name, 'bge');
  assert.equal(normalized.rerank_model.api_key, '');
});

test('empty embedding settings fall back to default local endpoints', () => {
  const normalized = normalizeConfig({});
  assert.equal(normalized.embedding_model.base_url.includes('/v1/embeddings'), true);
  assert.equal(normalized.rerank_model.base_url.includes('/v1/rerank'), true);
  assert.ok(normalized.embedding_model.model_name);
  assert.ok(normalized.rerank_model.model_name);
});
