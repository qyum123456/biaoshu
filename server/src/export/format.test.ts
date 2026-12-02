import assert from 'node:assert/strict';
import test from 'node:test';
import { checkExportReadiness } from './format';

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

test('导出闸门拒绝空正文和目录占位内容', () => {
  const result = checkExportReadiness(
    [{ id: '1', title: '章节', content: '目录占位文本' }],
    { '1': { status: 'success', content: '' } },
    'success',
  );
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'incomplete_content');
  assert.deepEqual(result.incompleteIds, ['1']);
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

  assert.equal(result.allowed, false);
  assert.equal(result.requiredCount, 39);
  assert.equal(result.generatedCount, 21);
  assert.deepEqual(result.incompleteIds, legacyFillOnly.map(item => item.id));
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
