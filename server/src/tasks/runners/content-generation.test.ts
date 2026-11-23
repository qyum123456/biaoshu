import assert from 'node:assert/strict';
import test from 'node:test';
import { runContentGenerationTask } from './content-generation';
import { countContentWords } from '../utils/contentGenerationHelpers';

async function generate(options: { count?: number; outline?: any[]; snapshot?: any; content?: string; outlineContent?: string; emptyFirst?: boolean; payload?: any; existing?: string; failChat?: boolean; failSectionIds?: string[]; oversizedShrink?: boolean; paused?: () => boolean; onChat?: () => void; onRequest?: (request: any) => void; noGlobalFacts?: boolean } = {}) {
  let state: any = {
    outlineData: { outline: options.outline || Array.from({ length: options.count || 2 }, (_, i) => ({ id: `s${i}`, title: `服务${i}`, description: '服务安排', ...(options.outlineContent ? { content: options.outlineContent } : {}) })) },
    projectOverview: '招标项目概述：物业服务项目',
    ...(options.noGlobalFacts ? {} : { globalFacts: [{ title: '项目', content: '服务项目' }], globalFactsTask: { status: 'success' } }),
    outlineWordControlSnapshot: options.snapshot || {},
    contentGenerationOptions: { enableConsistencyAudit: false, tableRequirement: 'heavy' },
    contentGenerationTask: { status: 'paused' },
  };
  if (options.existing !== undefined) state.contentGenerationSections = Object.fromEntries(state.outlineData.outline.map((item: any) => [item.id, {
    id: item.id, title: item.title, status: 'success', content: options.existing,
  }]));
  let task: any = { status: 'running' };
  const requests: any[] = [];
  let chatCalls = 0;
  let activeAdjustments = 0;
  let peakAdjustments = 0;
  const taskUpdates: any[] = [];
  await runContentGenerationTask({
    projectId: 1, payload: options.payload || {}, previousState: state,
    prisma: { project: { findUnique: async () => ({}) } },
    aiService: {
      getConfig: () => ({ concurrency_limit: 3 }),
      chat: async (request: any) => {
        requests.push(request);
        options.onRequest?.(request);
        chatCalls++;
        options.onChat?.();
        if ((options.failSectionIds || []).some((id) => String(request.logTitle || '').includes(id))) throw new Error('模拟小节生成失败');
        if (options.failChat) throw new Error('HTTP 401: invalid credentials');
        if (options.emptyFirst && chatCalls === 1) return '';
        if (request.logTitle?.includes('精简')) {
          const text = request.messages.map((m: any) => m.content).join('\n');
          const target = Number(text.match(/字数上限：(\d+)/)?.[1] || 1);
          return options.oversizedShrink ? '文'.repeat(99) : '文'.repeat(target);
        }
        return options.content ?? '我方提供专业服务并落实质量保障。';
      },
      collectJsonResponse: async (request: any) => {
        requests.push(request);
        options.onRequest?.(request);
        if (request.logTitle.includes('编排')) return request.normalizer({});
        if (request.logTitle.includes('精简') || request.logTitle.startsWith('正文扩写')) {
          activeAdjustments++;
          peakAdjustments = Math.max(peakAdjustments, activeAdjustments);
          await new Promise<void>((resolve) => setImmediate(resolve));
          activeAdjustments--;
          const text = request.messages.map((m: any) => m.content).join('\n');
          const current = request.messages.find((m: any) => m.content.startsWith('当前章节原正文：')).content.split('\n').slice(1).join('\n');
          const target = Number(text.match(/(?:接近或不超过：|目标及硬性上限：)(\d+)/)?.[1] || 1);
          return { operation: 'replace', target_text: current, content: '文'.repeat(Math.max(1, target)) };
        }
        throw new Error(`unexpected request: ${request.logTitle}`);
      },
    },
    workspaceStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (patch: any) => (state = { ...state, ...patch }),
      persistContentGenerationSnapshot: async () => {},
    },
    taskControl: { isPauseRequested: options.paused || (() => false) },
    updateTask: async (patch: any) => {
      taskUpdates.push(JSON.parse(JSON.stringify(patch)));
      return (task = { ...task, ...patch });
    },
  } as any);
  return { state, task, requests, chatCalls, peakAdjustments, taskUpdates };
}

test('全文上限在未开启小节强控时仍分配到每节提示词', async () => {
  const { requests } = await generate({ snapshot: { minWords: 0, maxWords: 100, wordsPerSection: 50, forceSectionWords: false } });
  const prompts = requests.filter((r) => r.logTitle.startsWith('正文生成')).map((r) => r.messages.map((m: any) => m.content).join('\n'));
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.match(prompt, /本小节目标字数约 40 字/);
});

test('没有单独全局事实任务时，正文使用招标解析派生上下文继续生成', async () => {
  const { task, requests } = await generate({ count: 1, noGlobalFacts: true, snapshot: { minWords: 0 } });
  assert.equal(task.status, 'success');
  const prompt = requests.map((request) => request.messages?.map((message: any) => message.content).join('\n') || '').join('\n');
  assert.match(prompt, /项目概述|招标文件关键事实/);
});

test('单节重新生成替换旧正文，不累加重复内容', async () => {
  const { state, task } = await generate({ count: 1, existing: '原有正文', content: '全新正文', payload: { targetItemId: 's0' } });
  assert.equal(task.status, 'success');
  assert.equal(state.contentGenerationSections.s0.content, '全新正文');
});

test('请求失败保留已有正文，认证错误不重复请求', async () => {
  const { state, task, chatCalls } = await generate({ count: 1, existing: '原有正文', failChat: true, payload: { targetItemId: 's0' } });
  assert.equal(task.status, 'error');
  assert.equal(chatCalls, 1);
  assert.equal(state.contentGenerationSections.s0.content, '原有正文');
  assert.equal(state.contentGenerationSections.s0.status, 'error');
});

test('并发扩写预留全文剩余预算，达标后停止调度', async () => {
  const { state, task, peakAdjustments, requests } = await generate({ count: 6, existing: '文'.repeat(100), payload: { resume: true }, snapshot: { minWords: 3000, maxWords: 3100 } });
  assert.equal(task.status, 'success');
  assert.equal(requests.some((request) => request.logTitle?.includes('最低字数补目录')), false);
  const total = Object.values(state.contentGenerationSections).reduce((sum: number, section: any) => sum + countContentWords(section.content), 0);
  assert.equal(total, 3000);
  assert.ok(peakAdjustments > 1 && peakAdjustments <= 3, `实际并发 ${peakAdjustments}`);
});

test('有小节未生成成功时停止，不进入最低字数扩写', async () => {
  const requests: any[] = [];
  await assert.rejects(generate({
    count: 2,
    snapshot: { minWords: 1000 },
    failSectionIds: ['s1'],
    onRequest: (request) => requests.push(request),
  }), /仍有 1 个小节没有成功正文/);
  assert.equal(requests.some((request) => request.logTitle?.includes('最低字数补目录')), false);
  assert.equal(requests.some((request) => request.logTitle?.startsWith('正文扩写')), false);
});

test('目录节点自带占位内容不能绕过正文生成直接进入扩写', async () => {
  const { task, requests } = await generate({
    count: 2,
    outlineContent: '目录导入占位文本',
    snapshot: { minWords: 1000 },
  });
  assert.equal(task.status, 'success');
  assert.equal(requests.filter((request) => request.logTitle?.startsWith('正文生成')).length, 2);
  assert.equal(requests.some((request) => request.logTitle?.startsWith('正文扩写')), true);
});

test('keeps hidden legacy fixed fields and tables in generation and excludes them from word expansion', async () => {
  const outline = [{ id: 'format-part-1', title: '商务文件', contentMode: 'other', children: [
    { id: 'format-part-1-field-1', title: '投标人名称', description: '填写投标人名称', contentMode: 'template-fill', hiddenFromOutline: true },
    { id: 'format-part-1-table-1', title: '开标一览表', description: '按招标要求填写报价', contentMode: 'template-fill', hiddenFromOutline: true },
  ] }];
  const { task, state, requests } = await generate({ outline, snapshot: { minWords: 5000 }, content: '【待补充：缺少投标报价】' });
  assert.equal(task.status, 'success');
  assert.equal(state.contentGenerationSections['format-part-1-field-1'].status, 'success');
  assert.equal(state.contentGenerationSections['format-part-1-table-1'].status, 'success');
  const generationPrompts = requests.filter(request => request.logTitle?.startsWith('正文生成'))
    .map(request => request.messages.map((message: any) => message.content).join('\n'));
  assert.equal(generationPrompts.length, 2);
  assert.ok(generationPrompts.some(prompt => prompt.includes('单个字段')));
  assert.ok(generationPrompts.some(prompt => prompt.includes('fixed table')));
  assert.equal(requests.some(request => request.logTitle?.includes('最低字数扩写')), false);
});

test('已有成功状态但正文为空时不能用目录占位内容冒充已生成', async () => {
  const { task, requests, state } = await generate({
    count: 2,
    outlineContent: '目录解析占位文本',
    existing: '',
    snapshot: { minWords: 0 },
  });
  assert.equal(task.status, 'success');
  assert.equal(requests.filter((request) => request.logTitle?.startsWith('正文生成')).length, 2);
  assert.ok(Object.values(state.contentGenerationSections).every((section: any) => section.status === 'success' && section.content.trim()));
});

test('暂停等待已发出请求完成再保存暂停状态', async () => {
  let paused = false;
  const { state, task, chatCalls } = await generate({ count: 6, paused: () => paused, onChat: () => { paused = true; } });
  assert.equal(task.status, 'paused');
  assert.equal(chatCalls, 1);
  assert.ok(state.contentGenerationSections.s0.content.trim());
});

test('空模型输出不能标成功，应重试后保存有效正文', async () => {
  const { state, task, chatCalls } = await generate({ count: 1, emptyFirst: true });
  assert.equal(task.status, 'success');
  assert.equal(chatCalls, 2);
  assert.ok(state.contentGenerationSections.s0.content.trim());
});

test('连续空输出标记小节失败并保留旧正文', async () => {
  const { state, task, chatCalls } = await generate({ count: 1, existing: '原有正文', content: '', payload: { targetItemId: 's0' } });
  assert.equal(chatCalls, 2);
  assert.equal(task.status, 'error');
  assert.equal(state.contentGenerationSections.s0.content, '原有正文');
  assert.equal(state.contentGenerationSections.s0.status, 'error');
});

test('全文和小节字数配置冲突时直接提示，避免无效生成', async () => {
  await assert.rejects(generate({ snapshot: { minWords: 600, maxWords: 500 } }), /最少字数不能大于/);
  await assert.rejects(generate({ snapshot: { maxWords: 500, wordsPerSection: 400, forceSectionWords: true } }), /小节强控最低字数之和/);
});

test('全文超过上限时能处理超过18个小节，不受旧的三轮六节限制', async () => {
  const { state, task } = await generate({ count: 24, snapshot: { maxWords: 500 }, content: '文'.repeat(100) });
  assert.equal(task.status, 'success');
  const total = Object.values(state.contentGenerationSections).reduce((sum: number, section: any) => sum + countContentWords(section.content), 0);
  assert.ok(total <= 500, `全文 ${total} 字超过500字`);
  assert.equal(Object.values(state.contentGenerationSections).filter((section: any) => section.content.trim()).length, 24);
});

test('全文精简重写整个小节，并持续报告真实精简进度', async () => {
  const { requests, taskUpdates, task } = await generate({ count: 4, snapshot: { maxWords: 100 }, content: '文'.repeat(100) });
  assert.equal(task.status, 'success');
  const shrinking = requests.filter((r) => r.logTitle?.includes('精简'));
  assert.equal(shrinking.length, 4);
  for (const request of shrinking) {
    assert.equal(request.normalizer, undefined, '精简不应使用局部补丁 JSON，否则只替换一小段');
    const prompt = request.messages.map((m: any) => m.content).join('\n');
    assert.match(prompt, /重写整个小节/);
    assert.doesNotMatch(prompt, /完整目录：/);
  }
  const updates = taskUpdates.map((u) => u.stats?.content).filter((s) => s?.total_adjustment_mode === 'shrink');
  assert.ok(updates.some((s) => s.total_adjustment_total === 4 && s.total_adjustment_completed === 0));
  assert.ok(updates.some((s) => s.total_adjustment_completed === 4));
});

test('模型只略微减少字数时不能冒充预算精简成功，保留原文并明确失败', async () => {
  await assert.rejects(generate({ count: 4, snapshot: { maxWords: 100 }, content: '文'.repeat(100), oversizedShrink: true }), /全文精简后仍为 400\/100 字/);
});
