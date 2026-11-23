import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeRequirementGroupsResponse } from './outlineGenerationHelpers';

test('评分项内部编号缺失或重复时自动分配，保留模型提取的内容', () => {
  const result = normalizeRequirementGroupsResponse({ groups: [
    { title: '服务质量', description: '质量标准', detail_points: ['质量检查'] },
    { requirement_id: 'R1', title: '人员配置', description: '岗位安排' },
    { requirement_id: 'R1', title: '应急方案', description: '应急处置' },
    { requirementId: 'R9', title: '服务承诺', description: '响应时限' },
  ] });
  assert.equal(new Set(result.groups.map((g) => g.requirement_id)).size, 4);
  assert.equal(result.groups[1].requirement_id, 'R1');
  assert.equal(result.groups[3].requirement_id, 'R9');
  assert.equal(result.groups[0].title, '服务质量');
  assert.deepEqual(result.groups[0].detail_points, ['质量检查']);
});

test('只有空对象或缺少评分内容时仍拒绝，不能用兼容处理伪造评分项', () => {
  assert.throws(() => normalizeRequirementGroupsResponse({ groups: [{}] }), /title/);
  assert.throws(() => normalizeRequirementGroupsResponse({ groups: [{ title: '服务质量' }] }), /description/);
});
