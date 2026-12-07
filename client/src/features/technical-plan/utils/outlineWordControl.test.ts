import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  WORD_WAN_INPUT_STEP,
  formatWordWanInput,
  sanitizeWordWanInput,
  stepWordWanInput,
} from './outlineWordControl';

test('字数输入休息态显示 0，空或 0 仍表示不控制', () => {
  assert.equal(formatWordWanInput(0), '0');
  assert.equal(formatWordWanInput(''), '0');
  assert.equal(formatWordWanInput(undefined), '0');
  assert.equal(formatWordWanInput(0.5), '0.5');
  assert.equal(formatWordWanInput(1.25), '1.25');
});

test('字数输入可以删空，输入时不会残留前导 0', () => {
  assert.equal(sanitizeWordWanInput(''), '');
  assert.equal(sanitizeWordWanInput('05'), '5');
  assert.equal(sanitizeWordWanInput('0'), '0');
  assert.equal(sanitizeWordWanInput('0.5'), '0.5');
  assert.equal(sanitizeWordWanInput('1.25'), '1.25');
  assert.equal(sanitizeWordWanInput('abc'), '');
});

test('字数步进以 0.1 万为单位，最少为 0，支持 0.5 这类小数', () => {
  assert.equal(WORD_WAN_INPUT_STEP, 0.1);
  assert.equal(stepWordWanInput('', 0.1), '0.1');
  assert.equal(stepWordWanInput('0', 0.1), '0.1');
  assert.equal(stepWordWanInput('0.1', -0.1), '0');
  assert.equal(stepWordWanInput('0', -0.1), '0');
  assert.equal(stepWordWanInput('', -0.1), '0');
  assert.equal(stepWordWanInput('0.5', 0.1), '0.6');
  assert.equal(stepWordWanInput('1', 0.1), '1.1');
});
