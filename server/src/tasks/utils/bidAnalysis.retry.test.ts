import test from 'node:test';
import assert from 'node:assert/strict';
import { getBidAnalysisTaskById, requestBidAnalysisChat, runBidAnalysisPromptTask } from './bidAnalysis.ts';

const toolGarbage = '{"path":"/files/search","args":{"search_query":[{"q":"投标文件格式"}]}}';
const validJson = JSON.stringify({
  document_format_title: '投标文件格式',
  document_parts: [{ order: 1, title: '投标函', kind: 'authorization', required: 'required', fields: [], tables: [] }],
  attachments: [],
});

test('requestBidAnalysisChat retries once when the first reply is a tool-call leak', async () => {
  const calls = [];
  const aiService = {
    chat: async (request) => {
      calls.push(request);
      if (calls.length === 1) return toolGarbage;
      return validJson;
    },
    requestJson: async () => ({}),
    collectJsonResponse: async () => ({}),
    parseJsonResponseContent: async () => ({}),
    getConfig: () => ({}),
    listModels: async () => [],
  };
  const task = getBidAnalysisTaskById('fixedBidDocumentFormat');
  const result = await requestBidAnalysisChat(aiService, [{ role: 'user', content: '提取格式' }], task, '招标解析-投标文件格式');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].disable_tools, undefined);
  assert.equal(calls[0].tool_choice, undefined);
  assert.equal(calls[1].logTitle, '招标解析-投标文件格式-纠偏');
  assert.match(calls[1].messages.at(-1).content, /不要输出 path/);
  assert.equal(result, validJson);
});

test('runBidAnalysisPromptTask returns the retried JSON instead of files/search garbage', async () => {
  const calls = [];
  const aiService = {
    chat: async (request) => {
      calls.push(request);
      return calls.length === 1 ? toolGarbage : validJson;
    },
    requestJson: async () => ({}),
    collectJsonResponse: async () => ({}),
    parseJsonResponseContent: async () => ({}),
    getConfig: () => ({ context_length_limit: 100000 }),
    listModels: async () => [],
  };
  const task = getBidAnalysisTaskById('fixedBidDocumentFormat');
  const result = await runBidAnalysisPromptTask({
    aiService,
    fileContent: '第七章 投标文件格式\n一、投标函',
    task,
  });
  assert.equal(calls.length, 2);
  assert.equal(result, validJson);
});
