import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferSectionType, isExpandableSection, isFillOnlySection, isProseWriteSection, sectionTypeLabel } from './outlineContract.mjs';

test('根据正式目录节点标注填空、必写和可扩写类型', () => {
  assert.equal(inferSectionType({ title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' }), 'short-field');
  assert.equal(inferSectionType({ title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' }), 'fixed-table');
  assert.equal(inferSectionType({ title: '评分响应', contentMode: 'point-to-point' }), 'required-prose');
  assert.equal(inferSectionType({ title: '技术方案', contentMode: 'ai-generate' }), 'expandable-prose');
  assert.equal(inferSectionType({ title: '服务0' }), 'expandable-prose');
  assert.equal(isFillOnlySection({ title: '投标函', contentMode: 'template-fill' }), true);
  assert.equal(isProseWriteSection({ title: '技术方案', contentMode: 'ai-generate' }), true);
  assert.equal(isExpandableSection({ title: '评分响应', contentMode: 'point-to-point' }), false);
  assert.equal(sectionTypeLabel('expandable-prose'), '可扩写技术章节');
});
