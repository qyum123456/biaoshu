import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mergeGlobalFactGroupsDeterministically,
  validateGlobalFactsMinimumQuality,
  validateGlobalFactsSegmentResponse,
  buildGlobalFactsFromAnalysisContext,
  ensureGlobalFactsDuration,
  normalizeGlobalFactsResponse,
  sourceRequiresDurationFact,
} from './globalFactsHelpers';
import * as globalFactsHelpers from './globalFactsHelpers';

test('merges duplicate groups and bullets without inventing values', () => {
  const result = mergeGlobalFactGroupsDeterministically([
    { index: 1, total: 2, groups: [{ id: 'service_term', title: '服务期限', content: '- 服务期限：二年。' }] },
    { index: 2, total: 2, groups: [{ id: 'service_term', title: '服务期限', content: '- 服务期限：二年。\n- 服务地点：甲方指定地点。' }] },
  ]);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].content.match(/服务期限：二年/g)?.length, 1);
  assert.match(result.groups[0].content, /服务地点：甲方指定地点/);
});

test('builds a non-inventive fallback from existing Step02 analysis', () => {
  const source = '### 项目概述\n- 服务期限：二年。\n- 服务地点：甲方指定地点。';
  const result = buildGlobalFactsFromAnalysisContext({ projectOverview: source });
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].content, source);
  assert.match(result.groups[0].content, /服务期限：二年/);
});

test('merges equal normalized titles with different ids in stable order', () => {
  const result = mergeGlobalFactGroupsDeterministically([
    { index: 1, total: 2, groups: [{ id: 'term_a', title: ' 服务期限 ', content: '- 服务期限：二年。' }] },
    { index: 2, total: 2, groups: [{ id: 'term_b', title: '服务期限', content: '- 服务地点：甲方指定地点。' }] },
  ]);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].id, 'term_a');
});

test('minimum quality requires a duration fact', () => {
  assert.doesNotThrow(() => validateGlobalFactsMinimumQuality([{ id: 'term', title: '服务期限', content: '- 服务期限：二年。' }]));
  assert.throws(() => validateGlobalFactsMinimumQuality([{ id: 'place', title: '地点', content: '- 地点：武汉。' }]), /工期、服务期或交付时间/);
});

test('rejects an empty segment result so collectJson can retry', () => {
  assert.throws(
    () => validateGlobalFactsSegmentResponse({ groups: [] }),
    /groups 为空/,
  );
});

test('builds Step02 fallback without inventing an overall duration when the source has none', () => {
  const source = '# 项目概述\n- 项目名称：测试项目\n- 现场验证：中标后三个工作日内完成。';
  const result = buildGlobalFactsFromAnalysisContext({ projectOverview: source });
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].content, source);
  assert.match(result.warnings.join('\n'), /未补造期限值/);
});

test('detects only explicit overall duration labels', () => {
  const sourceRequiresDurationFact = (globalFactsHelpers as Record<string, unknown>).sourceRequiresDurationFact;
  assert.equal(typeof sourceRequiresDurationFact, 'function');
  const detect = sourceRequiresDurationFact as (source: unknown) => boolean;
  assert.equal(detect('服务期限：二年'), true);
  assert.equal(detect('项目工期：合同签订后 30 日历天'), true);
  assert.equal(detect('资产及业务梳理一年内按需提供'), false);
  assert.equal(detect('中标之后三个工作日内到现场验证'), false);
});

test('adds a non-inventive duration fact when the tender requires one but the model omits it', () => {
  const result = ensureGlobalFactsDuration(
    [{ id: 'place', title: '项目地点', content: '- 地点：武汉。' }],
    '项目名称：测试项目\n工期要求：合同签订后 30 日历天完成。',
  );
  assert.equal(result.added, true);
  assert.equal(result.groups.length, 2);
  assert.match(result.groups[1].content, /工期要求/);
  assert.match(result.groups[1].content, /30 日历天/);
});

test('评分表中的交货时间不会被识别为期限事实', () => {
  const source = '<table><tr><td>交货时间</td><td>满足招标文件要求的基础上每提前5天加1分，最多加2分。</td></tr></table>';
  assert.equal(sourceRequiresDurationFact(source), false);
  assert.equal(ensureGlobalFactsDuration([], source).added, false);
});

test('HTML交付时间表格只提取事实证据，不保留表格和评分规则', () => {
  const source = '<table><tr><td>交货时间</td><td>合同签订后30个工作日交付。</td></tr></table>';
  const result = ensureGlobalFactsDuration([], source);
  assert.equal(result.added, true);
  assert.match(result.groups[0].content, /合同签订后30个工作日交付/);
  assert.doesNotMatch(result.groups[0].content, /<table|评分|加分/);
});

test('事实响应中的评分HTML会被清洗', () => {
  const result = normalizeGlobalFactsResponse({
    groups: [{
      id: 'delivery',
      title: '期限与服务安排',
      content: '<table><tr><td>交货时间</td><td>合同签订后30个工作日交付。</td></tr><tr><td>评分标准</td><td>每提前5天加1分。</td></tr></table>',
    }],
  });
  assert.equal(result.groups.length, 1);
  assert.match(result.groups[0].content, /合同签订后30个工作日交付/);
  assert.doesNotMatch(result.groups[0].content, /<table|评分标准|每提前/);
});
