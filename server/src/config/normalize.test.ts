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

test('migrates removed image providers to custom and keeps profile credentials', () => {
  const normalized = normalizeConfig({
    text_model_provider: 'deepseek',
    image_model: {
      provider: 'google-ai-studio',
      api_key: '',
      base_url: '',
      model_name: '',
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

  assert.equal(normalized.image_model.provider, 'custom');
  assert.equal(normalized.image_model.api_key, 'image-key');
  assert.equal(normalized.image_model.base_url, 'https://image.example/v1');
  assert.equal(normalized.image_model.model_name, 'image-model');
});
