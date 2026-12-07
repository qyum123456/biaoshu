import assert from 'node:assert/strict';
import test from 'node:test';
import { checkExportReadiness, formatExportPartialContentWarning, isExportPartialContentWarning } from './format';

test('导出闸门拒绝正文生成中的任务', () => {
  const result = checkExportReadiness(
    [{ id: '1', title: '正文', content: '已写入' }],
    { '1': { status: 'success', content: '已写入' } },
    'running',
  );
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'generation_in_progress');
});

test('导出闸门允许暂停任务导出已完成的小节', () => {
  const result = checkExportReadiness(
    [
      { id: '1', title: '已完成', content: '正文' },
      { id: '2', title: '未完成', content: '' },
    ],
    {
      '1': { status: 'success', content: '正文' },
      '2': { status: 'idle', content: '' },
    },
    'paused',
  );
  assert.equal(result.allowed, true);
  assert.equal(result.reason, 'paused_partial');
  assert.deepEqual(result.incompleteIds, ['2']);
});

test('导出闸门允许终态未完成任务导出已完成内容，并标出未完成小节', () => {
  const outline = [{ id: '1', title: '章节', content: '目录占位文本' }];
  const result = checkExportReadiness(
    outline,
    { '1': { status: 'success', content: '' } },
    'success',
  );
  assert.equal(result.allowed, true);
  assert.equal(result.reason, 'incomplete_content');
  assert.deepEqual(result.incompleteIds, ['1']);
  const warning = formatExportPartialContentWarning(result, outline);
  assert.match(warning, /章节/);
  assert.equal(isExportPartialContentWarning(warning), true);
});

test('导出闸门允许 idle 未完成和已结束的 incomplete 任务预览导出', () => {
  const outline = [
    { id: '1', title: '投标函', content: '已写' },
    { id: '2', title: '基本信息表', content: '' },
  ];
  const sections = {
    '1': { status: 'success', content: '已写' },
    '2': { status: 'idle', content: '' },
  };
  for (const status of ['incomplete', 'error', undefined] as const) {
    const result = checkExportReadiness(outline, sections, status);
    assert.equal(result.allowed, true, String(status));
    assert.equal(result.reason, 'incomplete_content');
    assert.deepEqual(result.incompleteIds, ['2']);
  }
});

test('固定格式节点不阻断导出', () => {
  const result = checkExportReadiness(
    [{ id: 'fixed', title: '投标函', contentMode: 'other', content: '已确认格式内容' }],
    {},
    'success',
  );
  assert.equal(result.allowed, true);
  assert.equal(result.requiredCount, 0);
});

test('导出与生成使用同一任务集合，未完成的固定字段和表格不能漏检', () => {
  const generated = Array.from({ length: 21 }, (_, index) => ({
    id: `format-part-${index + 1}-node-1`,
    title: `generated ${index + 1}`,
    contentMode: 'template-fill',
    content: `body ${index + 1}`,
  }));
  const legacyFillOnly = [
    ...Array.from({ length: 16 }, (_, index) => ({
      id: `format-part-1-field-${index + 1}`,
      title: `field ${index + 1}`,
      contentMode: 'template-fill',
    })),
    { id: 'format-part-2-table-1', title: 'fixed table', contentMode: 'template-fill' },
    { id: 'format-part-3-table-1', title: 'fixed table', contentMode: 'template-fill' },
  ];
  const outline = [...generated, ...legacyFillOnly];
  const sections = Object.fromEntries(generated.map((item) => [item.id, { status: 'success', content: item.content }]));
  const result = checkExportReadiness(outline, sections, 'success');

  assert.equal(result.allowed, true);
  assert.equal(result.reason, 'incomplete_content');
  assert.equal(result.requiredCount, 39);
  assert.equal(result.generatedCount, 21);
  assert.deepEqual(result.incompleteIds, legacyFillOnly.map(item => item.id));
  const warning = formatExportPartialContentWarning(result, outline);
  assert.match(warning, /仍有 18 个小节未完成/);
  assert.equal(isExportPartialContentWarning(warning), true);
});

test('export readiness excludes explicitly hidden generation nodes', () => {
  const result = checkExportReadiness([
    { id: '1', title: 'body', contentMode: 'ai-generate', content: 'text' },
    { id: '2', title: 'layout', contentMode: 'ai-generate', hiddenFromOutline: true, content: '' },
  ], { '1': { status: 'success', content: 'text' } }, 'success');

  assert.equal(result.allowed, true);
  assert.equal(result.requiredCount, 1);
  assert.deepEqual(result.incompleteIds, []);
});

test('已成功填写的官方空位不因没有小节正文而阻断导出', () => {
  const result = checkExportReadiness(
    [{ id: 'format-part-1-field-1', title: '投标人名称', contentMode: 'template-fill', hiddenFromOutline: true }],
    { 'format-part-1-field-1': { status: 'success', content: '' } },
    'success',
  );
  assert.equal(result.allowed, true);
  assert.deepEqual(result.incompleteIds, []);
});

test('没有目录时拒绝导出', () => {
  const result = checkExportReadiness([], {}, 'success');
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'no_outline');
});

test('导出闸门在 pausing 时仍然拒绝', () => {
  const result = checkExportReadiness(
    [{ id: '1', title: '正文', content: '已写入' }],
    { '1': { status: 'success', content: '已写入' } },
    'pausing',
  );
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'generation_in_progress');
});
