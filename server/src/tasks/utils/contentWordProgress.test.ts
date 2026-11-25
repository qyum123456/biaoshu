import assert from 'node:assert/strict';
import test from 'node:test';
import { countContentWords, expansionWordProgress, progressFor } from './contentGenerationHelpers';

test('countContentWords 使用可见字符口径：中文、标点、拉丁字母数字，不含空白', () => {
  assert.equal(countContentWords('投标 方案，AB-01'), Array.from('投标方案，AB-01').length);
  assert.equal(countContentWords('  \n\t  '), 0);
  assert.ok(countContentWords('正文。') > countContentWords('正文'));
  assert.equal(countContentWords('文'.repeat(121)), 121);
});

test('扩写进度按当前字数与最低字数计算，未达标时不会报 100%，也不做 5% 起步占位', () => {
  assert.equal(expansionWordProgress(121, 30000), 0);
  assert.equal(expansionWordProgress(1500, 30000), 5);
  assert.equal(expansionWordProgress(0, 30000, { running: true }), 0);
  assert.equal(Math.round((29900 / 30000) * 100), 100);
  assert.equal(expansionWordProgress(29900, 30000, { running: true }), 99);
  assert.equal(expansionWordProgress(30000, 30000, { running: true }), 99);
  assert.equal(expansionWordProgress(40000, 30000, { running: false }), 100);
  const leaves = [{ item: { id: 's1' } }, { item: { id: 's2' } }, { item: { id: 's3' } }, { item: { id: 's4' } }, { item: { id: 's5' } }, { item: { id: 's6' } }, { item: { id: 's7' } }, { item: { id: 's8' } }, { item: { id: 's9' } }, { item: { id: 's10' } }, { item: { id: 's11' } }, { item: { id: 's12' } }, { item: { id: 's13' } }, { item: { id: 's14' } }, { item: { id: 's15' } }, { item: { id: 's16' } }, { item: { id: 's17' } }, { item: { id: 's18' } }, { item: { id: 's19' } }, { item: { id: 's20' } }];
  const sections = { s1: { status: 'success', content: '已完成正文' } };
  // 小节完成度可能恰好是 5%，扩写阶段不得沿用这个值当作字数进度。
  assert.equal(progressFor(leaves as any, sections as any), 5);
  assert.notEqual(expansionWordProgress(121, 30000, { running: true }), 5);
});
