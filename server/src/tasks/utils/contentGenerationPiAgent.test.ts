import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildContentExpansionAgentFiles,
  buildContentExpansionAgentPrompt,
  buildContentGenerationAgentFiles,
  buildContentGenerationAgentPrompt,
  formatContentAgentProgressMessage,
  groundGeneratedSectionContent,
  isPiContentGenerationEnabled,
  normalizeContentGenerationMode,
  resolveContentAgentModelConfigured,
  softenUngroundedSensitiveFacts,
  createSerializedTaskQueue,
  formatIncompleteSectionsError,
} from './contentGenerationPiAgent';
import { deriveSectionFillRequirements, retrieveSectionEvidence } from './contentGenerationRetrieval';

test('Pi Agent expansion uses current section, targeted evidence, and a dedicated output file', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's1', title: '项目实施方案', description: '补充实施步骤和质量控制' },
  });
  const retrieval = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '项目实施方案应包含实施步骤和质量控制。',
  });
  const prompt = buildContentExpansionAgentPrompt({ requirement, currentWords: 100, targetWords: 300 });
  const files = Object.fromEntries(buildContentExpansionAgentFiles({ requirement, retrieval, currentContent: '原有正文', outlineJson: '[]' }).map((file) => [file.path, file.content]));
  assert.match(prompt, /expanded-section\.md/);
  assert.match(prompt, /固定标书格式优先/);
  assert.equal(files['current-section.md'], '原有正文');
  assert.ok(files['evidence.md'].includes('实施步骤'));
  assert.equal(files['expanded-section.md'], '');
});

test('正文生成默认走 Pi Agent，仅在明确开关时降级旧路径', () => {
  assert.equal(normalizeContentGenerationMode(undefined), 'pi-agent');
  assert.equal(isPiContentGenerationEnabled({}), true);
  assert.equal(isPiContentGenerationEnabled({ contentGenerationMode: 'legacy-llm' }), false);
});

test('未配置文本模型时判定为不可用', () => {
  assert.equal(resolveContentAgentModelConfigured({ isModelConfigured: () => false }), false);
  assert.equal(resolveContentAgentModelConfigured({ isModelConfigured: () => true }), true);
  assert.equal(resolveContentAgentModelConfigured({ aiConfig: { api_key: '', model_name: 'gpt' } }), false);
  assert.equal(resolveContentAgentModelConfigured({ aiConfig: { api_key: 'k', model_name: 'gpt' } }), true);
});

test('过滤工具原始失败信息，避免盖到正文区', () => {
  assert.equal(formatContentAgentProgressMessage('bash 执行失败'), 'Pi Agent 正在生成正文');
  assert.equal(formatContentAgentProgressMessage('正在检索本节依据'), '正在检索本节依据');
});

test('Agent 只拿到填写要求、检索依据和目录，而不是整包知识库', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-price', title: '开标一览表', templateFillKind: 'table' },
    officialSlots: [{ anchorId: 'tbl:1:r:2:c:3', header: '投标总价', tableHeaders: ['投标总价'], nearbyText: '开标一览表' }],
  });
  const retrieval = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 须知\n\n开标一览表的投标总价应按招标文件填写。已公布控制价 80 万元。\n',
    knowledgeSelected: true,
    knowledgeMaterials: [{ id: 'kb-1', title: '公司报价口径', content: '我方投标总价采用控制价口径。' }],
  });
  const files = buildContentGenerationAgentFiles({
    requirement,
    retrieval,
    outlineJson: JSON.stringify([{ id: 's-price', title: '开标一览表' }]),
  });
  const byPath = Object.fromEntries(files.map((file) => [file.path, file.content]));
  assert.equal(Object.keys(byPath).sort().join(','), 'evidence.md,outline.json,section-requirement.md,section.md');
  assert.match(byPath['section-requirement.md'], /投标总价/);
  assert.match(byPath['evidence.md'], /80 万元/);
  assert.doesNotMatch(byPath['evidence.md'], /^# 须知/m);
  assert.equal(Boolean(files.find((file) => file.path === 'tender.md' || file.path === 'knowledge.md')), false);
  const prompt = buildContentGenerationAgentPrompt(requirement);
  assert.match(prompt, /evidence.md/);
  assert.match(prompt, /不得编造/);
  assert.match(prompt, /待补充/);
});

test('检索到的依据可以填入正文，无依据的敏感事实不能编造', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-price', title: '开标一览表', templateFillKind: 'table' },
  });
  const retrieval = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 须知\n\n开标一览表应填写投标总价，控制价为 80 万元。\n',
    knowledgeSelected: false,
  });
  const filled = groundGeneratedSectionContent('投标总价：80 万元。', retrieval);
  assert.match(filled, /80 万元/);
  const invented = softenUngroundedSensitiveFacts('法定代表人：赵并不存在', '开标一览表应填写投标总价，控制价为 80 万元。');
  assert.match(invented, /待补充/);
  assert.doesNotMatch(invented, /赵并不存在/);
});

test('并发任务经串行队列后都会完成，而不会互相判忙失败', async () => {
  const queue = createSerializedTaskQueue();
  let inflight = 0;
  let peak = 0;
  const started: number[] = [];
  const work = async (index: number) => queue.run(async () => {
    started.push(index);
    inflight += 1;
    peak = Math.max(peak, inflight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    inflight -= 1;
    return index;
  });
  const results = await Promise.all([work(1), work(2), work(3), work(4)]);
  assert.deepEqual(results.sort((a, b) => a - b), [1, 2, 3, 4]);
  assert.equal(peak, 1);
  assert.equal(started.length, 4);
});

test('未完成小节的错误应写出真实原因，而不是只说扩写检查失败', () => {
  const message = formatIncompleteSectionsError([
    { id: 'format-part-1-node-3', title: '投标函', error: 'Agent 正在处理其他任务，无法执行正文生成 Agent-format-part-1-node-3' },
    { id: 'format-part-1-node-4', title: '法定代表人资格证明书', error: 'Agent 正在处理其他任务，无法执行正文生成 Agent-format-part-1-node-4' },
  ]);
  assert.match(message, /仍有 2 个小节没有成功正文/);
  assert.match(message, /投标函/);
  assert.match(message, /主要失败原因/);
  assert.match(message, /排队等待/);
  assert.match(message, /已跳过字数扩写/);
  assert.doesNotMatch(message, /字数扩写前检查失败/);
  assert.doesNotMatch(message, /正文扩写失败/);
  assert.doesNotMatch(message, /format-part-1-node-3/);
  assert.doesNotMatch(message, /format-part-1-node-4/);
});

test('撰写路径提示词仍要求先检索再写，不把技术方案改成整节填空', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's1', title: '项目实施方案', description: '补充实施步骤和质量控制', contentMode: 'ai-generate' },
  });
  const prompt = buildContentGenerationAgentPrompt(requirement);
  assert.match(prompt, /不要改成整节填空/);
  assert.match(prompt, /evidence.md/);
  assert.doesNotMatch(prompt, /把填写结果写入 official-fills.json/);
});
