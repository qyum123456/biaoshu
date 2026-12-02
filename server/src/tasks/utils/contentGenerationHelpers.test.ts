import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChapterContentMessages,
  isContentGenerationTarget,
  computeGenerationWordTarget,
  createInitialSections,
  normalizeOutlineWordControlSnapshot,
  stripRepeatedChapterTitle,
  buildContentExpansionMessages,
} from './contentGenerationHelpers';

test('counts fixed-format fill nodes as generation targets but excludes protected structure nodes', () => {
  assert.equal(isContentGenerationTarget({ id: 'form-1', contentMode: 'template-fill' }), true);
  assert.equal(isContentGenerationTarget({ id: 'section-1', contentMode: 'ai-generate' }), true);
  assert.equal(isContentGenerationTarget({ id: 'cover', contentMode: 'other' }), false);
  assert.equal(isContentGenerationTarget({ id: 'format-part-1-field-1', contentMode: 'template-fill', hiddenFromOutline: true }), true);
  assert.equal(isContentGenerationTarget({ id: 'format-part-1-table-1', contentMode: 'template-fill', hiddenFromOutline: true }), true);
  assert.equal(isContentGenerationTarget({ id: 'format-part-1-node-3', contentMode: 'template-fill', hiddenFromOutline: true }), true);
  assert.equal(isContentGenerationTarget({ id: 'format-attachment-1', contentMode: 'other' }), true);
  assert.equal(isContentGenerationTarget({ id: 'format-part-1', contentMode: 'other' }), false);
  assert.equal(isContentGenerationTarget({ id: 'legacy-form-node', contentMode: 'other', contentModeNote: '固定格式，只填对应位置。' }), true);
  assert.equal(isContentGenerationTarget({ id: 'legacy-heading', contentMode: 'other', contentModeNote: '固定格式，不改写目录结构。' }), false);
  assert.equal(isContentGenerationTarget({ id: 'format-part-4-node-2-node-1', contentMode: 'other' }), true);
});

test('中断恢复保留小节已有正文并标记可重试', () => {
  const sections = createInitialSections([{ item: { id: 's1', title: '服务' } }] as any, {
    s1: { id: 's1', title: '服务', status: 'running', content: '原有正文' },
  } as any);
  assert.equal(sections.s1.status, 'error');
  assert.equal(sections.s1.content, '原有正文');
});

test('does not strip the only content line when it equals the chapter title', () => {
  const result = stripRepeatedChapterTitle('签订安全保密协议', {
    id: 'mirror-22',
    title: '签订安全保密协议',
  } as any);

  assert.equal(result, '签订安全保密协议');
});

test('still strips a duplicated heading when body content remains', () => {
  const result = stripRepeatedChapterTitle('签订安全保密协议\n我方将签订安全保密协议。', {
    id: 'mirror-22',
    title: '签订安全保密协议',
  } as any);

  assert.equal(result, '我方将签订安全保密协议。');
});

test('normalizes STEP03 outline word-control snapshot for content generation', () => {
  const result = normalizeOutlineWordControlSnapshot({
    minWordsWan: 2,
    maxWordsWan: 3,
    wordsPerSectionWan: 0.25,
    forceSectionWords: true,
  });

  assert.equal(result.minimumWords, 20000);
  assert.equal(result.maximumWords, 30000);
  assert.equal(result.sectionWords, 2500);
  assert.equal(result.strictSectionWords, true);
  assert.equal(result.sectionMinimumWords, 2000);
  assert.equal(result.sectionMaximumWords, 3000);
});

test('adds STEP03 section word requirement to chapter prompt', () => {
  const wordControl = normalizeOutlineWordControlSnapshot({
    minWords: 10000,
    maxWords: 18000,
    wordsPerSection: 2000,
    forceSectionWords: true,
  });
  const generationTarget = computeGenerationWordTarget(wordControl, 10);
  const messages = buildChapterContentMessages({
    chapter: { id: '1.1', title: '服务方案', description: '描述服务方案' },
    wordControl,
    generationTarget,
  });
  const joined = messages.map((message) => message.content).join('\n');

  assert.match(joined, /本小节目标字数约/);
  assert.match(joined, /硬性上限 2400 字/);
  assert.match(joined, /绝对不得超过上限/);
});

test('字数扩写提示包含检索依据并禁止编造无依据事实', () => {
  const messages = buildContentExpansionMessages({
    outlineData: { outline: [{ id: 's1', title: '质量保证措施', description: '', children: [] }] },
    context: {
      item: { id: 's1', title: '质量保证措施', description: '响应质保要求' },
      parentChapters: [],
      siblingChapters: [],
      content: '验收合格后提供质保。',
    } as any,
    currentContent: '验收合格后提供质保。',
    currentWords: 10,
    targetWords: 40,
    evidenceText: '质量保证期为验收合格后 36 个月。',
  });
  const joined = messages.map((message) => message.content).join('\n');
  assert.match(joined, /验收合格后 36 个月/);
  assert.match(joined, /不得编造授权代表/);
});

test('正文提示词将招标要求与企业素材分开标注', () => {
  const messages = buildChapterContentMessages({
    chapter: { id: '2.1', title: '运维服务方案', description: '描述运维安排' },
    knowledgeContents: ['我司运维团队可提供驻场服务。'],
    tenderRequirementText: '运维响应时间不超过 30 分钟。',
  });
  const requirement = messages.map((message) => message.content).filter((content) => content.includes('【招标要求】')).join('\n');
  const company = messages.map((message) => message.content).filter((content) => content.includes('【企业素材】')).join('\n');
  assert.match(requirement, /运维响应时间不超过 30 分钟/);
  assert.doesNotMatch(requirement, /驻场服务/);
  assert.match(company, /驻场服务/);
  assert.doesNotMatch(company, /30 分钟/);
});
