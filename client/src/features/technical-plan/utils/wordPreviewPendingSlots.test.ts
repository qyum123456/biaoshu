import assert from 'node:assert/strict';
import test from 'node:test';
import { unresolvedOfficialSlotsSummary } from './wordPreviewPendingSlots';

test('没有待补栏位时不生成摘要，避免在文档上方占位', () => {
  assert.equal(unresolvedOfficialSlotsSummary([]), '');
  assert.equal(unresolvedOfficialSlotsSummary(undefined), '');
});

test('待补栏位只给一句摘要，不把完整名单当作默认文案', () => {
  const labels = Array.from({ length: 107 }, (_, index) => `栏位${index + 1}`);
  const summary = unresolvedOfficialSlotsSummary(labels);
  assert.equal(summary, '另有 107 个栏位因缺少依据未自动填写，可在下方文档中手工补全');
  assert.equal(summary.includes('栏位1'), false);
  assert.ok(summary.length < 80);
});
