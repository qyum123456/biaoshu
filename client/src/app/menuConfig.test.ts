import assert from 'node:assert/strict';
import test from 'node:test';

import { getAppMenuItems } from './menuConfig';

function flattenMenuItems() {
  return getAppMenuItems(false).flatMap((item) => [item, ...(item.children ?? [])]);
}

test('资源下载模块不再出现在主菜单或子菜单中', () => {
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  assert.equal(ids.includes('resources'), false);
});

test('商务标入口改为可用的投标计算器', () => {
  const businessBid = flattenMenuItems().find((item) => item.id === 'business-bid');

  assert.ok(businessBid);
  assert.equal(businessBid.label, '投标计算器');
  assert.equal(businessBid.description, '综合报价、技术、商务评分标准计算标书最终得分');
  assert.equal(businessBid.notice, undefined);
});

test('技术方案入口页不显示投标文件结构审核', () => {
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  assert.equal(ids.includes('bid-document-review'), false);
});
