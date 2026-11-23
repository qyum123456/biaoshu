import assert from 'node:assert/strict';
import test from 'node:test';
import { validateInitialPassword } from './initialPassword';

test('接受简单新密码并拒绝空密码', () => {
  assert.deepEqual(validateInitialPassword('abc'), []);
  assert.match(validateInitialPassword('').join(''), /请输入/);
});

test('拒绝默认密码', () => {
  assert.match(validateInitialPassword('admin').join('；'), /默认密码/);
});
