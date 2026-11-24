import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeUngroundedExampleIdentities } from './ungroundedExampleSanitize';

test('replaces textbook names, template phones and placeholder emails when evidence is missing', () => {
  const raw = '项目组成员包括张三、李四、王五，联系电话 400-XXX-XXXX，邮箱 service@example.com。';
  const next = sanitizeUngroundedExampleIdentities(raw, '');
  assert.equal(next.includes('张三'), false, next);
  assert.equal(next.includes('李四'), false, next);
  assert.equal(next.includes('王五'), false, next);
  assert.equal(next.includes('400-XXX-XXXX'), false, next);
  assert.equal(next.includes('service@example.com'), false, next);
  assert.match(next, /待补充/);
});

test('keeps identities that already appear in retrieved evidence', () => {
  const raw = '项目负责人张三，电话 400-XXX-XXXX。';
  const evidence = '合同签署人：张三。客服电话：400-XXX-XXXX。';
  const next = sanitizeUngroundedExampleIdentities(raw, evidence);
  assert.match(next, /张三/);
  assert.match(next, /400-XXX-XXXX/);
});

test('does not invent a name to replace an already grounded fact', () => {
  const raw = '本单位将安排项目经理驻场。';
  assert.equal(sanitizeUngroundedExampleIdentities(raw, ''), raw);
});
