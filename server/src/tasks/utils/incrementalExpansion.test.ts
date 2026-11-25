import assert from 'node:assert/strict';
import test from 'node:test';
import { assertExpansionBounds, expansionConcurrency, insertExpansion, validateIncrementalExpansion } from './incrementalExpansion';

test('expansion concurrency is independent and respects the provider limit', () => {
  assert.equal(expansionConcurrency(undefined, 8), 3);
  assert.equal(expansionConcurrency(2, 8), 2);
  assert.equal(expansionConcurrency(8, 2), 2);
  assert.equal(expansionConcurrency('invalid', 8), 3);
  assert.equal(expansionConcurrency(0, 8), 3);
});

test('insertion preserves original tables, images and paragraph bytes', () => {
  const original = '已有承诺。\r\n\r\n| 列 |\r\n| --- |\r\n| 数据 |\r\n\r\n![图](image.png)';
  const patch = { operation: 'insert', anchor: '已有承诺。', target_text: '', content: '新增实施细节。' };
  validateIncrementalExpansion(patch, original);
  assert.equal(insertExpansion(original, patch).replace('\n\n新增实施细节。', ''), original);
  assert.throws(() => insertExpansion('相同段落\n\n相同段落', { ...patch, anchor: '相同段落' }), /不唯一/);
});

test('incremental content cannot replace existing commitments, repeat the whole body or add headings', () => {
  const patch = { operation: 'insert', anchor: 'end', target_text: '', content: '新增实施细节。' };
  assert.throws(() => validateIncrementalExpansion({ ...patch, operation: 'replace', target_text: '原文' }, '原文'), /只能 insert/);
  assert.throws(() => validateIncrementalExpansion({ ...patch, content: '## 新目录' }, '原文'), /目录标题/);
  assert.throws(() => validateIncrementalExpansion({ ...patch, content: '原文\n新增' }, '原文'), /重复/);
});

test('suggested target is not a hard ceiling; actual section and total ceilings still apply', () => {
  assert.doesNotThrow(() => assertExpansionBounds('文'.repeat(110), 120, 80, 200));
  assert.throws(() => assertExpansionBounds('文'.repeat(121), 120, 0, 500), /小节/);
  assert.throws(() => assertExpansionBounds('文'.repeat(110), 120, 100, 200), /全文/);
});
