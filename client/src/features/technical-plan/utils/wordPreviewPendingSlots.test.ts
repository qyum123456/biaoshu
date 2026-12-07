import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canUseWordPreviewOrExport,
  unresolvedOfficialSlotsSummary,
  wordPreviewOrExportTooltip,
  isIncompleteContentExportWarning,
  splitExportWarnings,
} from './wordPreviewPendingSlots';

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

test('终态未完成任务仍可预览导出已生成内容，仅运行或暂停处理中禁用', () => {
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'incomplete' }), true);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'success' }), true);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'error' }), true);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'paused' }), true);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: undefined }), true);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'running' }), false);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'pausing' }), false);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: true, taskStatus: 'incomplete', isExporting: true }), false);
  assert.equal(canUseWordPreviewOrExport({ hasOutline: false, taskStatus: 'incomplete' }), false);
  assert.equal(
    wordPreviewOrExportTooltip({ kind: 'preview', taskStatus: 'incomplete', inventoryIncomplete: true, hasGeneratedContent: true }),
    '正文尚未全部完成，可预览当前已完成内容',
  );
  assert.equal(
    wordPreviewOrExportTooltip({ kind: 'export', taskStatus: 'paused', inventoryIncomplete: true, hasGeneratedContent: true }),
    '正文生成已暂停，可导出当前已完成内容',
  );
  assert.equal(
    wordPreviewOrExportTooltip({ kind: 'preview', taskStatus: 'running', inventoryIncomplete: true }),
    '正文生成或暂停处理中，完成暂停后再预览',
  );
});

test('未完成预览导出警告必须写明请勿视为整份已完成，并单独抽出以便置顶展示', () => {
  const incomplete = '正文尚未全部完成，仍有 2 个小节未完成（基本信息表、投标函）。本次仅预览/导出已完成内容，请勿视为整份已完成。';
  const other = '仍有 3 个固定栏位未自动填入';
  assert.equal(isIncompleteContentExportWarning(incomplete), true);
  assert.equal(isIncompleteContentExportWarning(other), false);
  const split = splitExportWarnings([incomplete, other]);
  assert.deepEqual(split.incompleteWarnings, [incomplete]);
  assert.deepEqual(split.otherWarnings, [other]);
});
