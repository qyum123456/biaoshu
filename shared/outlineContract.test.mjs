import assert from 'node:assert/strict';
import test from 'node:test';
import { collectContentGenerationLeaves, visibleOutlineItems, outlineDisplayIds, outlineBody, validateOutlineIdentity } from './outlineContract.mjs';

test('mixed legacy and typed nodes use per-node eligibility, including opaque fixed-form IDs', () => {
  const nodes = [
    { id: 'old', title: '旧方案' },
    { id: 'new', contentMode: 'ai-generate' },
    { id: 'uuid-form', contentMode: 'template-fill', hiddenFromOutline: true },
    { id: 'hidden', hiddenFromOutline: true },
    { id: 'layout', contentMode: 'other' },
  ];
  assert.deepEqual(collectContentGenerationLeaves(nodes).map(n => n.id), ['old', 'new', 'uuid-form']);
  assert.deepEqual(collectContentGenerationLeaves(nodes, false).map(n => n.id), ['old', 'new']);
});

test('hidden containers preserve visible descendants at the same displayed depth', () => {
  const nodes = [{ id: 'root', title: '正文', content: '前言', children: [
    { id: 'wrap', hiddenFromOutline: true, content: '内部说明', children: [{ id: 'uuid', title: '方案' }] },
  ] }];
  assert.equal(visibleOutlineItems(nodes)[0].children[0].id, 'uuid');
  assert.deepEqual([...outlineDisplayIds(nodes)], [['root', '1'], ['uuid', '1.1']]);
  assert.match(outlineBody(nodes[0]), /前言/);
  assert.match(outlineBody(nodes[0]), /内部说明/);
});

test('clearing a saved body never restores a stale outline value', () => {
  assert.equal(outlineBody({ id: '1', content: '旧正文' }, { '1': { content: '' } }), '');
});

test('duplicate identities are rejected before persistence can overwrite bodies', () => {
  assert.throws(() => validateOutlineIdentity([{ id: 'a', children: [{ id: 'a' }] }]), /重复/);
});
