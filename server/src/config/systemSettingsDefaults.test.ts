import assert from 'node:assert/strict';
import test from 'node:test';

import { defaultConfig } from './normalize';

test('初次部署默认系统名称为飞侠标书通', () => {
  assert.equal(defaultConfig.system_name, '飞侠标书通');
});
