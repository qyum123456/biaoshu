import test from 'node:test';
import assert from 'node:assert/strict';
import { rollupBidAnalysisTaskState, mergeBidAnalysisItemContent } from './bidAnalysisPolicy.mjs';

test('failed fixedBid with empty content still exposes error status without throwing merge/rollup', () => {
  const tasks = {
    fixedBidDocumentFormat: {
      status: 'error',
      content: '',
      error: '投标文件格式解析结果无效：JSON 解析失败。请重新解析。',
    },
  };
  assert.equal(rollupBidAnalysisTaskState('fixedBidDocumentFormat', tasks), 'error');
  assert.equal(mergeBidAnalysisItemContent('fixedBidDocumentFormat', tasks), '');
});

test('escape-wrapped responseFormatRules still counts as complete structured content', () => {
  const raw = '<escape>{"paper_size":"没有提及","orientation":"没有提及","evidence":["未明确规定"]}</escape>';
  const tasks = { responseFormatRules: { status: 'success', content: raw } };
  assert.equal(rollupBidAnalysisTaskState('responseFormatRules', tasks), 'success');
  const merged = mergeBidAnalysisItemContent('responseFormatRules', tasks);
  assert.doesNotMatch(merged, /<escape>/);
  assert.match(merged, /paper_size/);
});
