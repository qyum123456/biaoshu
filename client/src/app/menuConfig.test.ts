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

test('投标计算器与响应偏离表工作台不再出现在菜单中', () => {
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  assert.equal(ids.includes('business-bid'), false);
  assert.equal(ids.includes('response-deviation-table'), false);
});

test('技术方案入口页不显示投标文件结构审核', () => {
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  assert.equal(ids.includes('bid-document-review'), false);
});
