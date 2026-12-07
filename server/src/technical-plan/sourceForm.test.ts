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

test('Markdown 空表单元格也是可填空位，序号和表头不算空位', () => {
  const body = [
    '### 7.1.1 资格性和符合性审查索引表',
    '',
    '| 序号 | 资格性和符合性审查项目 | 页码 |',
    '| --- | --- | --- |',
    '| 1 |  |  |',
    '| 2 | 营业执照 |  |',
    '| 3 | ...... | ...... |',
  ].join('\n');
  const slots = sourceFormSlots(body);
  assert.equal(slots.length, 3);
  assert.equal(slots[0].nonFabricatable, false);
  assert.equal(slots[1].nonFabricatable, true);
  assert.equal(slots[2].nonFabricatable, true);
  const result = fillSourceForm(body, { fills: [
    { slotId: 'fill-1', value: '法定代表人身份证明', evidence: '法定代表人身份证明' },
    { slotId: 'fill-2', value: '5', evidence: '5' },
    { slotId: 'fill-3', value: '12', evidence: '12' },
  ] }, '法定代表人身份证明 5 12');
  assert.equal(result.filled, 1);
  assert.equal(result.unresolved, 2);
  assert.match(result.content, /\| 1 \| ?法定代表人身份证明 ?\| ?待补充 ?\|/);
  assert.match(result.content, /\| 2 \| 营业执照 ?\| ?待补充 ?\|/);
  assert.match(result.content, /\| 3 \| \.\.\.\.\.\. \| \.\.\.\.\.\. \|/);
  assert.match(result.content, /\| 序号 \| 资格性和符合性审查项目 \| 页码 \|/);
});

test('Markdown 空表与下划线空位可同时识别，且不把分隔行当成空位', () => {
  const body = '投标人：____\n\n| 项目 | 内容 |\n| --- | --- |\n| 地址 |  |\n';
  const slots = sourceFormSlots(body);
  assert.equal(slots.length, 2);
  assert.equal(body.slice(slots[0].start, slots[0].end), '____');
  assert.equal(body.slice(slots[1].start, slots[1].end).trim(), '');
});

test('招标人和甲方旁的 ××× 是可填空位，有依据则填写', () => {
  const body = '致：××××××\n招标人：××××××\n甲方：XXXXXX\n我方自愿参加本次项目投标。';
  const slots = sourceFormSlots(body);
  assert.equal(slots.length, 3);
  assert.equal(slots.every((slot) => slot.kind === 'xxx' && !slot.nonFabricatable), true);
  const result = fillSourceForm(body, { fills: [
    { slotId: 'fill-2', value: '示例招标人', evidence: '招标人：示例招标人' },
    { slotId: 'fill-3', value: '示例招标人', evidence: '招标人：示例招标人' },
  ] }, '招标人：示例招标人');
  assert.equal(result.filled, 2);
  assert.equal(result.unresolved, 1);
  assert.match(result.content, /招标人：示例招标人/);
  assert.match(result.content, /甲方：示例招标人/);
  assert.match(result.content, /致：待补充/);
});

test('书名号说明、签字、日期和页码可识别但不得编造', () => {
  const body = '表格《XXXXXXXX公司》\n签字：××××××\n日期：XXXX\n投标人：××××××';
  const slots = sourceFormSlots(body);
  const byKind = Object.fromEntries(slots.map((slot) => [body.slice(slot.start, slot.end) + '@' + (slot.nonFabricatable ? 'nf' : 'ok'), slot.id]));
  assert.ok(slots.some((slot) => slot.nonFabricatable && /X{4,8}|×{3,}/.test(body.slice(slot.start, slot.end))));
  const caption = slots.find((slot) => slot.nonFabricatable && isInsideCaptionish(body, slot.start));
  const signature = slots.find((slot) => slot.nonFabricatable && body.slice(Math.max(0, slot.start - 4), slot.start).includes('签字'));
  const date = slots.find((slot) => slot.nonFabricatable && body.slice(Math.max(0, slot.start - 4), slot.start).includes('日期'));
  const bidder = slots.find((slot) => !slot.nonFabricatable && body.slice(Math.max(0, slot.start - 4), slot.start).includes('投标人'));
  assert.ok(caption && signature && date && bidder);
  const result = fillSourceForm(body, { fills: slots.map((slot) => ({
    slotId: slot.id, value: '示例公司', evidence: '投标人名称：示例公司',
  })) }, '投标人名称：示例公司');
  assert.equal(result.filled, 1);
  assert.match(result.content, /投标人：示例公司/);
  assert.match(result.content, /签字：待补充/);
  assert.match(result.content, /日期：待补充/);
  assert.match(result.content, /表格《待补充公司》|表格《待补充》/);
});

function isInsideCaptionish(body, start) {
  return body.slice(Math.max(0, start - 8), start).includes('《') || body.slice(Math.max(0, start - 8), start).includes('表格');
}
