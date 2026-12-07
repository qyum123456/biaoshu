import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatRequestBodyForTest } from './service.ts';
import { createAiHttpErrorFromResponse } from './httpError.ts';

test('chat 请求体即使调用方声明 disable_tools / tool_choice 也不会发给网关', () => {
  const body = createChatRequestBodyForTest(
    { model_name: 'gpt-6-luna' },
    {
      messages: [{ role: 'user', content: '提取投标文件格式' }],
      disable_tools: true,
      tool_choice: 'none',
      response_format: { type: 'json_object' },
    },
    { stream: true },
  );
  assert.equal(body.model, 'gpt-6-luna');
  assert.equal(body.stream, true);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(Object.prototype.hasOwnProperty.call(body, 'tool_choice'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(body, 'disable_tools'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(body, 'tools'), false);
});

test('上游 temporarily unavailable 原文透传，不改写成笼统的 AI 请求失败', async () => {
  const message = 'Upstream service temporarily unavailable（上游服务暂时不可用，请稍后重试；request_id: 888a6d67b2679e7c77e9948bcb34dd09）';
  const response = new Response(JSON.stringify({ error: { message } }), {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'content-type': 'application/json' },
  });
  const error = await createAiHttpErrorFromResponse(response, 'AI 请求失败');
  assert.equal(error.message, message);
  assert.equal(error.status, 503);
  assert.equal(error.statusCode, 503);
  assert.equal(error.aiRequestRetryable, true);
  assert.match(String(error.raw_response_body), /888a6d67b2679e7c77e9948bcb34dd09/);
});

test('4xx 参数错误保持原留言，不会被标成上游暂时不可用', async () => {
  const message = "Unknown parameter: 'tool_choice'";
  const response = new Response(JSON.stringify({ error: { message } }), {
    status: 400,
    statusText: 'Bad Request',
    headers: { 'content-type': 'application/json' },
  });
  const error = await createAiHttpErrorFromResponse(response, 'AI 请求失败');
  assert.equal(error.message, message);
  assert.equal(error.status, 400);
  assert.equal(error.aiRequestRetryable, false);
  assert.equal(/temporarily unavailable/i.test(error.message), false);
});
