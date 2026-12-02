import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeOutlineWithSectionContent, outlineTitleHasBody, resolveGeneratedAllowedTitles } from './outlineContent';

test('outlineTitleHasBody finds generated text under a nested official title', () => {
  const outline = [{
    title: '价格部分格式',
    children: [
      { title: '相关价格支撑材料', hiddenFromOutline: true, content: '' },
      { title: '价格评审相关附件', children: [{ title: '相关价格支撑材料', content: '已生成正文' }] },
    ],
  }];
  assert.equal(outlineTitleHasBody(outline, '相关价格支撑材料'), true);
  assert.equal(outlineTitleHasBody(outline, '不存在的章节'), false);
});

test('outlineTitleHasBody is false when the official title has no body yet', () => {
  const outline = [{ title: '相关价格支撑材料', hiddenFromOutline: false, content: '   ' }];
  assert.equal(outlineTitleHasBody(outline, '相关价格支撑材料'), false);
});

test('mergeOutlineWithSectionContent keeps hiddenFromOutline when overlaying bodies', () => {
  const merged = mergeOutlineWithSectionContent(
    [{ id: 'hidden-field', title: '相关价格支撑材料', hiddenFromOutline: true, content: '旧填空' }],
    { 'hidden-field': { content: '新填空' } },
  ) as Array<Record<string, unknown>>;
  assert.equal(merged[0].hiddenFromOutline, true);
  assert.equal(merged[0].content, '新填空');
});

test('resolveGeneratedAllowedTitles treats an empty set as unset', () => {
  assert.equal(resolveGeneratedAllowedTitles(new Set()), undefined);
  assert.deepEqual(resolveGeneratedAllowedTitles([' 相关价格支撑材料 ']), new Set(['相关价格支撑材料']));
});
