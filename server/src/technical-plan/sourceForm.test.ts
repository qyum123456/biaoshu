import assert from 'node:assert/strict';
import test from 'node:test';
import { fillSourceForm, sourceFormSlots } from './sourceForm';

test('只修改空位，固定承诺、跨行跨列表格、签章区逐字保留', () => {
  const body = '一、我方承担责任。\n投标人：\\_\\_\\_\\_\n<table><tr><td rowspan="2">单位名称</td><td></td></tr><tr><td>固定说明</td></tr></table>\n签字：____';
  const slots = sourceFormSlots(body);
  assert.equal(slots.length, 3);
  const result = fillSourceForm(body, { fills: [
    { slotId: 'fill-1', value: '示例公司', evidence: '投标人全称：示例公司' },
    { slotId: 'fill-2', value: '伪造公司', evidence: '伪造公司' },
    { slotId: 'invented', value: '新增章节', evidence: '新增章节' },
  ] }, '投标人全称：示例公司');
  assert.equal(result.filled, 1);
  assert.equal(result.unresolved, 2);
  assert.equal(result.content, body.replace('\\_\\_\\_\\_', '示例公司').replace('<td></td>', '<td>待补充</td>').replace('____', '待补充'));
});

test('同样的空白按位置独立填写，HTML/Markdown 不得改变模板结构', () => {
  const body = '<table><tr><td>____</td><td>____</td></tr></table>';
  const result = fillSourceForm(body, { fills: [
    { slotId: 'fill-1', value: '<script>ok</script>', evidence: '<script>ok</script>' },
    { slotId: 'fill-2', value: '第二项', evidence: '第二项' },
  ] }, '<script>ok</script> 第二项');
  assert.match(result.content, /&lt;script&gt;/);
  assert.doesNotMatch(result.content, /<script>/);
  assert.match(result.content, /<td>第二项<\/td>/);
});
