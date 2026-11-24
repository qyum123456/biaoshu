import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOfficialFormatOutlineRules, buildOutlineSharedContextMessagesForTest, normalizeRequirementGroupsResponse } from './outlineGenerationHelpers';

test('目录提示词要求完整保留投标文件格式章节，而不是只提取常见表单', () => {
  const rules = buildOfficialFormatOutlineRules();
  assert.match(rules, /投标文件格式/);
  assert.match(rules, /全部正式章节、表格、附件、证明材料/);
  assert.match(rules, /不能只保留投标函、开标一览表或投标价格明细表/);
  assert.match(rules, /分项报价表/);
});

test('目录共享上下文包含正式格式约束', () => {
  const messages = buildOutlineSharedContextMessagesForTest({ overview: '', requirements: '', oldOutline: null });
  const joined = messages.map((message) => message.content).join('\n');
  assert.match(joined, /正式投标文件格式/);
  assert.match(joined, /不能只保留投标函/);
});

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
