import test from 'node:test';
import assert from 'node:assert/strict';
import {
  unwrapBidAnalysisContent,
  parseBidAnalysisJsonObject,
  isToolCallShapedBidAnalysisContent,
  validateBidAnalysisStoredContent,
  hasValidBidAnalysisTaskContent,
} from './bidAnalysisContent.mjs';
import {
  isVisibleBidAnalysisItemComplete,
  rollupBidAnalysisTaskState,
  mergeBidAnalysisItemContent,
  areRequiredBidAnalysisItemsReady,
  buildVisibleBidAnalysisCatalog,
} from './bidAnalysisPolicy.mjs';

test('unwraps escape-tagged JSON for display/parse', () => {
  const raw = '<escape>{"company_name":"没有提及","address":"北京市"}</escape>';
  assert.equal(unwrapBidAnalysisContent(raw), '{"company_name":"没有提及","address":"北京市"}');
  assert.deepEqual(parseBidAnalysisJsonObject(raw), { company_name: '没有提及', address: '北京市' });
  assert.equal(validateBidAnalysisStoredContent('partAInfo', raw, 'json').ok, true);
});

test('rejects files/search tool-call shaped fixedBid content', () => {
  const raw = '{"path":"/files/search","args":{"search_query":[{"q":"投标文件格式"}]}}{"api_tool_source":"files/search","results":[]}';
  assert.equal(isToolCallShapedBidAnalysisContent(raw), true);
  const result = validateBidAnalysisStoredContent('fixedBidDocumentFormat', raw, 'json');
  assert.equal(result.ok, false);
  assert.match(result.reason, /工具调用/);
  assert.equal(hasValidBidAnalysisTaskContent({ status: 'success', content: raw }, 'fixedBidDocumentFormat', 'json'), false);
  assert.equal(rollupBidAnalysisTaskState('fixedBidDocumentFormat', { fixedBidDocumentFormat: { status: 'success', content: raw } }), 'error');
  assert.equal(isVisibleBidAnalysisItemComplete('fixedBidDocumentFormat', { fixedBidDocumentFormat: { status: 'success', content: raw } }), false);
});

test('escape-wrapped JSON counts as complete after unwrap validation', () => {
  const raw = '<escape>{"document_parts":[{"title":"投标函"}],"attachments":[]}</escape>';
  assert.equal(isVisibleBidAnalysisItemComplete('fixedBidDocumentFormat', { fixedBidDocumentFormat: { status: 'success', content: raw } }), true);
  assert.equal(rollupBidAnalysisTaskState('fixedBidDocumentFormat', { fixedBidDocumentFormat: { status: 'success', content: raw } }), 'success');
  const merged = mergeBidAnalysisItemContent('fixedBidDocumentFormat', { fixedBidDocumentFormat: { status: 'success', content: raw } });
  assert.doesNotMatch(merged, /<escape>/);
  assert.match(merged, /document_parts/);
});

test('required readiness fails when fixedBid is tool garbage even if status=success', () => {
  const catalog = buildVisibleBidAnalysisCatalog([]);
  const tasks = {
    fixedBidDocumentFormat: { status: 'success', content: '{"path":"/files/search","args":{"search_query":[]}}' },
    qualificationReview: { status: 'success', content: '资格' },
    complianceCheck: { status: 'success', content: '符合' },
    businessScoring: { status: 'success', content: '商务' },
    techRequirements: { status: 'success', content: '技术分' },
    priceScoring: { status: 'success', content: '价格' },
    technicalRequirements: { status: 'success', content: '技术要求' },
  };
  assert.equal(areRequiredBidAnalysisItemsReady(catalog, tasks), false);
});
