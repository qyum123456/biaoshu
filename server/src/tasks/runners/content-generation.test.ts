import assert from 'node:assert/strict';
import test from 'node:test';
import { runContentGenerationTask } from './content-generation';
import { countContentWords } from '../utils/contentGenerationHelpers';
import fs from 'node:fs/promises';
import AdmZip from 'adm-zip';
import { load } from 'cheerio';
import { runOutlineGenerationTask } from './outline-generation';
import { collectVisibleOutlineTitles } from '../utils/outlineFormatLock';
import { memoryStore } from '../../technical-plan/testSupport/memoryStore';
import { buildDocxResult } from '../../export/docxBuilder';
import { checkExportReadiness } from '../../export/format';
import { isFillOnlySection, outlineSignature } from '../../../../shared/outlineContract.mjs';

test('真实测试4原稿：目录生成→持久化→两种正文生成→重载→Word 的标题逐项一致', async () => {
  const source = await fs.readFile(new URL('../../technical-plan/fixtures/test4-format.md', import.meta.url), 'utf8');
  const expected = JSON.parse(await fs.readFile(new URL('../../technical-plan/fixtures/test4-outline.json', import.meta.url), 'utf8'));
  let state: any = { workflowKind: 'technical-plan' };
  await runOutlineGenerationTask({
    projectId: 1, payload: {},
    prisma: { bidDocument: { findMany: async () => [] } },
    aiService: { collectJsonResponse: async () => { throw new Error('已有原稿目录不能再调用模型重建'); } },
    workspaceStore: { loadTechnicalPlan: async () => state, readTenderMarkdown: async () => source,
      updateTechnicalPlan: async (patch: any) => (state = { ...state, ...patch }) },
    updateTask: async (patch: any) => patch,
  } as any);
  assert.equal(state.outlineMode, 'format-locked');
  assert.deepEqual(collectVisibleOutlineTitles(state.outlineData.outline), expected);
  const store = memoryStore();
  const initial = await store.updateTechnicalPlan(1, { outlineMode: state.outlineMode, outlineData: state.outlineData });
  assert.equal(initial.outlineMode, 'format-locked');
  const signature = outlineSignature(initial.outlineData!.outline);
  for (const mode of ['legacy-llm', 'pi-agent'] as const) {
    // Simulate the model boundary only; use the real runner, persistence and compiler.
    const generated = await generate({ outline: structuredClone(initial.outlineData!.outline), mode,
      content: '正文内容。\n\n## 内部说明\n\n不得新增正式目录节点。',
      isModelConfigured: () => true,
      agentService: { runTask: async (payload: any) => ({ success: true, output_content: payload.output_file === 'form-values.json' || payload.files?.some((file: any) => file.path === 'form-values.json') ? '{"fills":[]}' : '正文内容。\n\n## 内部说明\n\n不得新增正式目录节点。' }) },
    });
    assert.ok(['success', 'incomplete'].includes(generated.task.status), `${mode} should finish as success or incomplete, got ${generated.task.status}`);
    assert.match(generated.state.contentGenerationSections['format-part-1'].content, /七、一旦我方被确定为中标供应商/);
    assert.match(generated.state.contentGenerationSections['format-part-2'].content, /rowspan="5"/);
    await store.updateTechnicalPlan(1, { outlineData: generated.state.outlineData, contentGenerationSections: generated.state.contentGenerationSections });
    const reloaded = await store.loadTechnicalPlan(1);
    assert.equal(outlineSignature(reloaded.outlineData!.outline), signature);
    const readiness = checkExportReadiness(reloaded.outlineData!.outline, reloaded.contentGenerationSections, generated.task.status);
    // 本测试不提供招标原稿 Word。隐藏栏或不应挡流程的 0 空位节可交编译器留白，不得标已生成；
    // 可见却未填完的官方表不得留白放行，任务应为 incomplete。目录标题仍应按格式锁定结果进入 Word。
    if (!readiness.allowed) {
      const unfinished = Object.values(reloaded.contentGenerationSections || {}).filter((section: any) => (
        section?.status !== 'success' || String(section?.content || '').trim() === '待补充' || section?.deferredToCompiler
      ));
      assert.ok(unfinished.length > 0, 'export should be blocked only when official fill or write sections are unfinished');
    }
    const { buffer } = await buildDocxResult({ outline: reloaded.outlineData!.outline });
    const $ = load(new AdmZip(buffer).readAsText('word/document.xml'), { xml: true });
    const headings = $('w\\:p').toArray().flatMap(p => {
      const style = $(p).find('w\\:pStyle').attr('w:val') || '';
      const match = /^Heading(\d+)$/.exec(style);
      return match ? [{ depth: Number(match[1]), title: $(p).find('w\\:t').toArray().map(t => $(t).text()).join('').replace(/^(?:\d+(?:\.\d+)*[、.．]?\s+|[一二三四五六七八九十]+、\s*|（[一二三四五六七八九十]+）\s*)/, '') }] : [];
    });
    assert.deepEqual(headings, expected);
  }
});

test('Pi Agent does not pad unrelated selected knowledge into a section', async () => {
  const payloads: any[] = [];
  const result = await generate({
    count: 1,
    mode: 'pi-agent',
    isModelConfigured: () => true,
    payload: {
      referenceKnowledgeDocumentIds: ['doc-a'],
      referenceKnowledgeItemIds: ['doc-a::item-1'],
    },
    knowledgeBaseService: {
      async getOutlineReferences() {
        return { items: [
          { id: 'doc-a::item-1', title: '\u9009\u4e2d\u8d44\u6599', resume: '\u9009\u4e2d\u8d44\u6599' },
          { id: 'doc-a::item-2', title: '\u672a\u9009\u8d44\u6599', resume: '\u672a\u9009\u8d44\u6599' },
        ] };
      },
      async readItems() {
        return [
          { id: 'item-1', title: '\u9009\u4e2d\u8d44\u6599', resume: '\u9009\u4e2d\u8d44\u6599', content: '\u9009\u4e2d\u8d44\u6599\u6b63\u6587' },
          { id: 'item-2', title: '\u672a\u9009\u8d44\u6599', resume: '\u672a\u9009\u8d44\u6599', content: '\u672a\u9009\u8d44\u6599\u6b63\u6587' },
        ];
      },
    },
    agentService: {
      async runTask(payload: any) {
        payloads.push(payload);
        const evidence = String((payload.files || []).find((file: any) => file.path === 'evidence.md')?.content || '');
        assert.doesNotMatch(evidence, /\u9009\u4e2d\u8d44\u6599\u6b63\u6587/);
        assert.doesNotMatch(evidence, /\u672a\u9009\u8d44\u6599\u6b63\u6587/);
        assert.match(evidence, /未检索到与本节相关的内容/);
        return { success: true, output_content: '将仅依据招标文件和其他上下文生成本节。' };
      },
    },
  });
  assert.equal(result.task.status, 'success');
  assert.equal(payloads.length, 1);
});

test('最终正文落库失败不能提前广播完成', async () => {
  const updates: any[] = [];
  await assert.rejects(generate({ count: 1, failFinalSave: true, onTaskUpdate: patch => updates.push(patch) }), /simulated final save failure/);
  assert.ok(updates.every(update => update.status !== 'success'));
});

test('固定原稿作为一个完整表单生成，两种模式均引用所选知识库且不改写条款', async () => {
  const source = '我方承担全部责任。\n投标人名称：____\n<table><tr><td>固定条款</td><td></td></tr></table>';
  const fills = { fills: [{ slotId: 'fill-1', value: '示例公司', evidence: '投标人名称：示例公司' }] };
  for (const mode of ['legacy-llm', 'pi-agent'] as const) {
    let checkedEvidence = false;
    const check = (text: string) => { assert.match(text, /示例公司/); assert.doesNotMatch(text, /未选择公司/); checkedEvidence = true; };
    const result = await generate({ mode, formFills: fills, isModelConfigured: () => true,
      outline: [{ id: 'form', title: '投标函', contentMode: 'template-fill', sourceTemplate: { kind: 'extracted-markdown', body: source }, children: [
        { id: 'hidden-field', title: '公司', hiddenFromOutline: true, contentMode: 'template-fill' },
      ] }],
      payload: { referenceKnowledgeDocumentIds: ['doc-a'], referenceKnowledgeItemIds: ['doc-a::selected'] },
      knowledgeBaseService: {
        getOutlineReferences: async () => ({ items: [{ id: 'doc-a::selected', title: '投标函 投标人名称', resume: '投标人名称：示例公司' }, { id: 'doc-a::other', title: '投标函', resume: '未选择公司' }] }),
        readItems: async () => [{ id: 'selected', title: '投标函 投标人名称', content: '投标人名称：示例公司' }, { id: 'other', title: '投标函', content: '未选择公司' }],
      },
      onRequest: request => { if (request.logTitle.startsWith('固定表单填写')) check(JSON.stringify(request.messages)); },
      agentService: { runTask: async (payload: any) => { check(payload.files.find((file: any) => file.path === 'evidence.md').content); return { success: true, output_content: JSON.stringify(fills) }; } },
    });
    assert.equal(result.task.status, 'success');
    assert.equal(checkedEvidence, true);
    assert.equal(result.state.contentGenerationSections.form.content, source.replace('____', '示例公司').replace('<td></td>', '<td>待补充</td>'));
    assert.equal(result.state.contentGenerationSections['hidden-field'], undefined);
    assert.ok(result.sectionEvents.some(event => event.id === 'form' && event.status === 'running'));
    assert.equal(result.task.stats.content.current_words, 0);
  }
});

async function generate(options: { formFills?: unknown; failFinalSave?: boolean; onTaskUpdate?: (patch: any) => void; count?: number; outline?: any[]; snapshot?: any; contentGenerationOptions?: any; content?: string; outlineContent?: string; emptyFirst?: boolean; payload?: any; existing?: string; failChat?: boolean; failSectionIds?: string[]; oversizedShrink?: boolean; paused?: () => boolean; onChat?: () => void; onRequest?: (request: any) => void; noGlobalFacts?: boolean; mode?: 'pi-agent' | 'legacy-llm'; agentService?: any; knowledgeBaseService?: any; isModelConfigured?: () => boolean; tenderMarkdown?: string; expansionPatch?: (target: number, current: string, attempt: number) => any; tableCleanupReplacements?: Array<{ table_id: string; replacement_text: string }>; concurrency?: number; } = {}) {
  let state: any = {
    outlineData: { outline: options.outline || Array.from({ length: options.count || 2 }, (_, i) => ({ id: `s${i}`, title: `服务${i}`, description: '服务安排', ...(options.outlineContent ? { content: options.outlineContent } : {}) })) },
    projectOverview: '招标项目概述：物业服务项目',
    ...(options.noGlobalFacts ? {} : { globalFacts: [{ title: '项目', content: '服务项目' }], globalFactsTask: { status: 'success' } }),
    outlineWordControlSnapshot: options.snapshot || {},
    contentGenerationOptions: { enableConsistencyAudit: false, tableRequirement: 'heavy', contentGenerationMode: options.mode || 'legacy-llm', ...(options.contentGenerationOptions || {}) },
    contentGenerationTask: { status: 'paused' },
  };
  if (options.existing !== undefined) state.contentGenerationSections = Object.fromEntries(state.outlineData.outline.map((item: any) => [item.id, {
    id: item.id, title: item.title, status: 'success', content: options.existing,
  }]));
  if (options.existingById) {
    state.contentGenerationSections = {
      ...(state.contentGenerationSections || {}),
      ...Object.fromEntries(Object.entries(options.existingById).map(([id, value]: [string, any]) => [id, {
        id,
        title: id,
        status: 'success',
        ...(typeof value === 'string' ? { content: value } : value),
      }])),
    };
  }
  let task: any = { status: 'running' };
  const requests: any[] = [];
  let chatCalls = 0;
  let activeAdjustments = 0;
  let peakAdjustments = 0;
  let expansionAttempts = 0;
  const taskUpdates: any[] = [];
  const outlineSnapshots: any[] = [];
  const sectionEvents: any[] = [];
  await runContentGenerationTask({
    projectId: 1, payload: options.payload || {}, previousState: state,
    prisma: { project: { findUnique: async () => ({}) } },
    aiService: {
      getConfig: () => ({ concurrency_limit: options.concurrency ?? 3 }),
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
        if (request.logTitle.startsWith('固定表单填写-')) return request.normalizer(options.formFills || { fills: [] });
        if (String(request.logTitle || '').includes('官方格式空位填写') || String(request.logTitle || '').includes('填写官方空位')) {
          return request.normalizer({ fills: [] });
        }
        if (request.logTitle.includes('去表格')) {
          if (!options.tableCleanupReplacements) throw new Error(`unexpected request: ${request.logTitle}`);
          return request.normalizer({ replacements: options.tableCleanupReplacements });
        }
        if (request.logTitle.includes('精简') || request.logTitle.includes('扩写')) {
          activeAdjustments++;
          peakAdjustments = Math.max(peakAdjustments, activeAdjustments);
          await new Promise<void>((resolve) => setImmediate(resolve));
          activeAdjustments--;
          const text = request.messages.map((m: any) => m.content).join('\n');
          const current = request.messages.find((m: any) => m.content.startsWith('当前章节原正文：')).content.split('\n').slice(1).join('\n');
          const target = Number(text.match(/(?:接近或不超过：|建议目标：)(\d+)/)?.[1] || 1);
          expansionAttempts++;
          const patch = options.expansionPatch?.(target, current, expansionAttempts) || {
            operation: 'insert', anchor: 'end', target_text: '',
            content: String.fromCharCode(0x4f00 + expansionAttempts).repeat(Math.max(1, target - countContentWords(current))),
          };
          request.validator(patch);
          return patch;
        }
        throw new Error(`unexpected request: ${request.logTitle}`);
      },
    },
    workspaceStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (patch: any) => {
        if (options.failFinalSave && patch.contentGenerationTask?.status === 'success') throw new Error('simulated final save failure');
        if (patch.outlineData) outlineSnapshots.push(structuredClone(patch.outlineData.outline));
        return (state = { ...state, ...patch });
      },
      persistContentGenerationSnapshot: async () => {},
      readTenderMarkdown: async () => options.tenderMarkdown || '',
    },
    knowledgeBaseService: options.knowledgeBaseService,
    agentService: options.agentService,
    isModelConfigured: options.isModelConfigured,
    taskControl: { isPauseRequested: options.paused || (() => false) },
    updateTask: async (patch: any, _state?: any, event?: any) => {
      if (event?.outlineData) outlineSnapshots.push(structuredClone(event.outlineData.outline));
      if (event?.contentSection) sectionEvents.push(structuredClone(event.contentSection));
      options.onTaskUpdate?.(patch);
      taskUpdates.push(JSON.parse(JSON.stringify(patch)));
      return (task = { ...task, ...patch });
    },
  } as any);
  return { state, task, requests, chatCalls, peakAdjustments, taskUpdates, outlineSnapshots, sectionEvents };
}

test('generation and regeneration preserve the saved outline in every progress snapshot', async () => {
  const outline = [{ id: 'format-part-1', title: '技术文件', contentMode: 'other', children: [
    { id: 'format-part-1-node-1', title: '实施方案', contentMode: 'ai-generate', children: [
      { id: 'format-part-1-node-1-node-1', title: '人员安排', contentMode: 'ai-generate' },
    ] },
    { id: 'format-part-1-node-2', title: '应急预案', contentMode: 'ai-generate' },
    { id: 'format-part-1-field-1', title: '企业名称', contentMode: 'template-fill', hiddenFromOutline: true },
  ] }];
  const shape = (items: any[]): any[] => items.map(({ id, title, children, hiddenFromOutline, contentMode }) => ({
    id, title, contentMode, hiddenFromOutline: hiddenFromOutline === true, children: shape(children || []),
  }));
  for (const mode of ['legacy-llm', 'pi-agent'] as const) {
    for (const regenerate of [false, true]) {
      const { state, task, outlineSnapshots, sectionEvents } = await generate({
        outline: structuredClone(outline), mode, payload: { regenerate },
        isModelConfigured: () => true,
        agentService: { runTask: async () => ({ success: true, output_content: '我方落实服务安排。' }) },
      });
      assert.equal(task.status, 'success');
      assert.ok(outlineSnapshots.length > 0);
      for (const snapshot of [...outlineSnapshots, state.outlineData.outline]) {
        assert.deepEqual(shape(snapshot), shape(outline));
      }
      for (const id of ['format-part-1-node-1-node-1', 'format-part-1-node-2']) {
        assert.equal(state.contentGenerationSections[id]?.status, 'success');
        assert.ok(sectionEvents.some(event => event.id === id && event.status === 'running'), `${id} must report running`);
      }
      assert.notEqual(state.contentGenerationSections['format-part-1-field-1']?.status, 'success');
      assert.equal(state.contentGenerationSections['format-part-1-field-1']?.deferredToCompiler, true);
      assert.ok(sectionEvents.some(event => event.id === 'format-part-1-field-1' && event.status === 'running'), 'format-part-1-field-1 must report running');
      assert.equal(state.contentGenerationSections['format-part-1-node-1'], undefined);
    }
  }
});

test('full generation completes every eligible leaf and persists its running-to-success lifecycle', async () => {
  const outline = [{ id: 'format-part-1', title: '技术方案', contentMode: 'other', children: [
    { id: 'format-part-1-node-1', title: '实施安排', contentMode: 'ai-generate' },
    { id: 'format-part-1-node-2', title: '质量保障', contentMode: 'ai-generate' },
    { id: 'format-part-1-field-1', title: '项目名称', contentMode: 'template-fill', hiddenFromOutline: true },
  ] }];
  for (const mode of ['legacy-llm', 'pi-agent'] as const) {
    const { state, task, requests, sectionEvents } = await generate({
      outline: structuredClone(outline), mode, snapshot: { minWords: 0 },
      isModelConfigured: () => true,
      agentService: { runTask: async () => ({ success: true, output_content: '我方按招标要求落实实施与质量保障。' }) },
    });
    assert.equal(task.status, 'success', `${mode} task should complete`);
    assert.equal(task.progress, 100, `${mode} task should report completion`);
    for (const id of ['format-part-1-node-1', 'format-part-1-node-2']) {
      assert.equal(state.contentGenerationSections[id]?.status, 'success', `${mode} ${id} should persist success`);
      assert.ok(state.contentGenerationSections[id]?.content.trim(), `${mode} ${id} should persist content`);
      assert.ok(sectionEvents.some(event => event.id === id && event.status === 'running'), `${mode} ${id} should report running`);
    }
    {
      const id = 'format-part-1-field-1';
      assert.notEqual(state.contentGenerationSections[id]?.status, 'success', `${mode} ${id} should not be marked generated`);
      assert.equal(state.contentGenerationSections[id]?.deferredToCompiler, true);
      assert.ok(sectionEvents.some(event => event.id === id && event.status === 'running'), `${mode} ${id} should report running`);
      assert.equal(sectionEvents.some(event => event.id === id && event.status === 'success'), false, `${mode} ${id} should not report generated success`);
    }
    assert.equal(state.contentGenerationSections['format-part-1']?.status, undefined, 'parent headings are not generation targets');
    if (mode === 'legacy-llm') assert.ok(requests.some(request => request.logTitle?.startsWith('正文生成')));
    assert.ok(state.outlineData.outline[0].children[0].content?.trim());
    assert.equal(state.outlineData.outline[0].children[0].children, undefined);
  }
});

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

test('single-section success is not reported as task failure because other sections are idle', async () => {
  const { task, state } = await generate({ count: 2, payload: { targetItemId: 's0', regenerate: true } });
  assert.equal(state.contentGenerationSections.s0.status, 'success');
  assert.equal(state.contentGenerationSections.s1.status, 'idle');
  assert.equal(task.status, 'success');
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

test('Pi generation uses concurrent incremental expansion with selected knowledge and preserves the outline', async () => {
  const previous = process.env.CONTENT_EXPANSION_CONCURRENCY;
  process.env.CONTENT_EXPANSION_CONCURRENCY = '2';
  try {
    const outline = Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, title: `服务${i}`, description: '服务安排' }));
    const result = await generate({
      outline, existing: '原'.repeat(100), mode: 'pi-agent', isModelConfigured: () => true,
      snapshot: { minWords: 3000, maxWords: 3200 },
      payload: { resume: true, referenceKnowledgeDocumentIds: ['doc-a'], referenceKnowledgeItemIds: ['doc-a::item-1'] },
      knowledgeBaseService: {
        getOutlineReferences: async () => ({ items: [{ id: 'doc-a::item-1', title: '服务安排', resume: '服务安排' }, { id: 'doc-a::item-2', title: '服务安排', resume: '服务安排' }] }),
        readItems: async () => [
          { id: 'item-1', title: '服务安排', content: '服务安排依据：人员交接应建立记录。' },
          { id: 'item-2', title: '服务安排', content: '不应引用的未选资料。' },
        ],
      },
      agentService: { runTask: async () => { throw new Error('扩写不应调用串行 Agent'); } },
    });
    assert.equal(result.task.status, 'success');
    assert.equal(result.peakAdjustments, 2);
    const requests = result.requests.filter(request => request.logTitle?.includes('扩写'));
    assert.ok(requests.length > 1);
    for (const request of requests) {
      const prompt = request.messages.map((message: any) => message.content).join('\n');
      assert.match(prompt, /人员交接应建立记录/);
      assert.doesNotMatch(prompt, /不应引用的未选资料/);
      assert.match(prompt, /只能是 "insert"/);
    }
    assert.deepEqual(result.state.outlineData.outline.map(({ id, title, children }: any) => ({ id, title, children })),
      outline.map(({ id, title }) => ({ id, title, children: undefined })));
    for (const section of Object.values(result.state.contentGenerationSections) as any[]) {
      assert.ok(section.content.startsWith('原'.repeat(100)));
    }
  } finally {
    if (previous === undefined) delete process.env.CONTENT_EXPANSION_CONCURRENCY;
    else process.env.CONTENT_EXPANSION_CONCURRENCY = previous;
  }
});

test('expansion keeps an overshoot of the suggested target when hard limits allow it', async () => {
  const result = await generate({ count: 1, existing: '原'.repeat(100), payload: { resume: true },
    snapshot: { minWords: 150, maxWords: 180, wordsPerSection: 150, forceSectionWords: true },
    expansionPatch: () => ({ operation: 'insert', anchor: 'end', content: '补'.repeat(60) }),
  });
  assert.equal(result.task.status, 'success');
  assert.equal(countContentWords(result.state.contentGenerationSections.s0.content), 160);
});

test('concurrent expansion never persists more than the live total budget', async () => {
  const result = await generate({ count: 4, existing: '原'.repeat(100), outlineContent: '原'.repeat(100), payload: { resume: true },
    snapshot: { minWords: 3000, maxWords: 3050 },
    expansionPatch: (target, current, attempt) => ({ operation: 'insert', anchor: 'end',
      content: String.fromCharCode(0x5000 + attempt).repeat(target - countContentWords(current) + (attempt <= 3 ? 30 : 0)),
    }),
  });
  assert.equal(result.task.status, 'success');
  const total = (items: any[]): number => items.reduce((sum, item) => sum + countContentWords(item.content || '') + total(item.children || []), 0);
  for (const snapshot of result.outlineSnapshots) assert.ok(total(snapshot) <= 3050);
  assert.ok(total(result.state.outlineData.outline) >= 3000);
  assert.ok(result.task.logs.some((line: string) => line.includes('超过最多字数')), JSON.stringify(result.task.logs));
});

test('pause before incremental writeback preserves the existing section and can resume', async () => {
  let paused = false;
  const result = await generate({ count: 1, existing: '原'.repeat(100), payload: { resume: true },
    snapshot: { minWords: 150 }, paused: () => paused,
    expansionPatch: () => {
      paused = true;
      return { operation: 'insert', anchor: 'end', content: '补'.repeat(50) };
    },
  });
  assert.equal(result.task.status, 'paused');
  assert.equal(result.state.contentGenerationSections.s0.content, '原'.repeat(100));
  const resumed = await generate({ count: 1, existing: result.state.contentGenerationSections.s0.content,
    payload: { resume: true }, snapshot: { minWords: 150 } });
  assert.equal(resumed.task.status, 'success');
});

test('a section hard-limit violation keeps its original text', async () => {
  const result = await generate({ count: 1, existing: '原'.repeat(100), payload: { resume: true },
    snapshot: { wordsPerSection: 150, forceSectionWords: true },
    expansionPatch: () => ({ operation: 'insert', anchor: 'end', content: '补'.repeat(81) }),
  });
  assert.equal(result.state.contentGenerationSections.s0.content, '原'.repeat(100));
  assert.ok(result.task.logs.some((line: string) => line.includes('超过强控字数上限')));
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
  assert.notEqual(state.contentGenerationSections['format-part-1-field-1'].status, 'success');
  assert.equal(state.contentGenerationSections['format-part-1-field-1'].deferredToCompiler, true);
  assert.notEqual(state.contentGenerationSections['format-part-1-table-1'].status, 'success');
  assert.equal(state.contentGenerationSections['format-part-1-table-1'].deferredToCompiler, true);
  const generationPrompts = requests.filter(request => request.logTitle?.startsWith('正文生成'));
  assert.equal(generationPrompts.length, 0);
  const logs = (task.logs || []).join('\n');
  assert.match(logs, /官方填空栏|交由编译器按原稿留白/);
  assert.equal(requests.some(request => request.logTitle?.includes('最低字数扩写')), false);
});

test('可见官方空表在没有官方格式原稿时不另造表格，且不覆盖已有非空小节，也不得留白后放行撰写', async () => {
  const outline = [
    { id: 'format-part-2-node-1', title: '技术评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table' },
    { id: 'format-part-2-node-4', title: '技术方案', contentMode: 'ai-generate' },
  ];
  const { task, state, requests } = await generate({
    outline,
    existingById: {
      'format-part-2-node-1': { status: 'success', content: '' },
      'format-part-2-node-4': { status: 'success', content: '已有技术方案正文，不得覆盖。' },
    },
    content: '技术评分标准索引表填写结果',
    snapshot: { minWords: 0 },
  } as any);
  assert.equal(task.status, 'incomplete');
  assert.equal(String(state.contentGenerationSections['format-part-2-node-1'].content || '').trim(), '');
  assert.notEqual(state.contentGenerationSections['format-part-2-node-1'].status, 'success');
  assert.notEqual(state.contentGenerationSections['format-part-2-node-1'].deferredToCompiler, true);
  assert.equal(state.contentGenerationSections['format-part-2-node-4'].content, '已有技术方案正文，不得覆盖。');
  assert.equal(requests.some((request) => String(request.logTitle || '').startsWith('正文生成') && String(request.logTitle || '').includes('format-part-2-node-1')), false);
  assert.equal(requests.some((request) => String(request.logTitle || '').includes('format-part-2-node-4') && String(request.logTitle || '').startsWith('正文生成')), false);
  assert.match((task.logs || []).join('\n'), /尚未填写完成|不得交由编译器留白|已跳过本章撰写|仍须填写/);
  assert.notEqual(task.stats?.content?.phase, 'writing');
});

test('本章仍有未完成的可见官方表时不得开始撰写，也不得进入后章', async () => {
  const emptyIndex = [
    '表格《XXXXXXXX公司》',
    '| 序号 | 资格性和符合性审查项目 | 页码 |',
    '| --- | --- | --- |',
    '| 1 |  |  |',
    '| 2 |  |  |',
  ].join('\n');
  const outline = [
    { id: 'ch-biz', title: '商务部分格式', contentMode: 'other', children: [
      { id: 'index', title: '资格性和符合性审查索引表', contentMode: 'template-fill', templateFillKind: 'table', sourceTemplate: { kind: 'extracted-markdown', body: emptyIndex } },
      { id: 'ability', title: '技术能力', contentMode: 'ai-generate' },
    ] },
    { id: 'ch-tech', title: '技术部分格式', contentMode: 'other', children: [
      { id: 'plan', title: '技术方案', contentMode: 'ai-generate' },
    ] },
  ];
  const { task, state, requests } = await generate({
    outline,
    existingById: {
      index: { status: 'idle', content: emptyIndex },
    },
    content: '不应用这笔撰写正文覆盖未完成填空。',
    snapshot: { minWords: 0 },
  } as any);
  assert.equal(task.status, 'incomplete');
  assert.notEqual(state.contentGenerationSections.index?.status, 'success');
  assert.notEqual(state.contentGenerationSections.index?.deferredToCompiler, true);
  assert.notEqual(state.contentGenerationSections.ability?.status, 'success');
  assert.equal(String(state.contentGenerationSections.ability?.content || '').trim(), '');
  assert.notEqual(state.contentGenerationSections.plan?.status, 'success');
  const logs = (task.logs || []).join('\n');
  assert.match(logs, /尚未填写完成|不得交由编译器留白|已跳过本章撰写|仍须填写/);
  assert.equal(logs.includes('开始撰写'), false);
  assert.equal(requests.some((request) => String(request.logTitle || '').includes('技术能力') && String(request.logTitle || '').startsWith('正文生成')), false);
  assert.equal(requests.some((request) => String(request.logTitle || '').includes('技术方案') && String(request.logTitle || '').startsWith('正文生成')), false);
  assert.notEqual(task.stats?.content?.phase, 'writing');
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



test('填空最后一节未写完时不得把进度显示成满格，全部填完且无撰写目标时要离开填空阶段', async () => {
  const outline = [
    { id: 'form-a', title: '声明函甲', contentMode: 'template-fill', templateFillKind: 'form', sourceTemplate: { kind: 'extracted-markdown', body: '名称：____' } },
    { id: 'form-b', title: '声明函乙', contentMode: 'template-fill', templateFillKind: 'form', sourceTemplate: { kind: 'extracted-markdown', body: '名称：____' } },
  ];
  const result = await generate({
    outline,
    formFills: { fills: [{ value: '示例公司' }] },
    snapshot: { minWords: 0 },
    concurrency: 1,
  });
  assert.equal(result.task.status, 'success');
  assert.notEqual(result.task.stats?.content?.phase, 'filling');
  const fillingUpdates = result.taskUpdates.filter((update) => update?.stats?.content?.phase === 'filling' && update?.status === 'running');
  assert.ok(fillingUpdates.length > 0, 'should have filling updates');
  for (const update of fillingUpdates) {
    const completed = Number(update.stats.content.run_completed || 0);
    const total = Number(update.stats.content.run_total || 0);
    if (total > 0 && completed < total) {
      assert.ok((update.progress ?? 0) < 100, `unfinished filling must not report 100% (completed ${completed}/${total}, progress ${update.progress})`);
    }
  }
  const leftFillingWhileRunning = result.taskUpdates.some((update) => (
    update?.status === 'running'
    && update?.stats?.content?.phase
    && update.stats.content.phase !== 'filling'
  ));
  assert.equal(leftFillingWhileRunning || result.task.stats?.content?.phase === 'done', true);
});

test('撰写未全部写完时暂停不得进入扩写，进度和阶段与已写完节数一致', async () => {
  let started = 0;
  let paused = false;
  const { state, task, requests, taskUpdates } = await generate({
    count: 21,
    concurrency: 1,
    snapshot: { minWords: 10000 },
    paused: () => paused,
    onChat: () => {
      started += 1;
      if (started >= 15) paused = true;
    },
  });
  assert.equal(task.status, 'paused');
  assert.ok(['writing', 'generating'].includes(String(task.stats?.content?.phase || '')), String(task.stats?.content?.phase));
  assert.notEqual(task.stats?.content?.phase, 'expanding');
  const successCount = Object.values(state.contentGenerationSections || {}).filter((section: any) => (
    section?.status === 'success' && String(section?.content || '').trim()
  )).length;
  assert.ok(successCount > 0 && successCount < 21, `expected partial success, got ${successCount}`);
  assert.equal(task.stats?.content?.run_total, 21);
  assert.equal(task.stats?.content?.run_completed, successCount);
  assert.equal(task.stats?.content?.run_current, successCount);
  assert.equal(requests.some((request) => String(request.logTitle || '').startsWith('正文扩写')), false);
  assert.equal(taskUpdates.some((update) => update?.stats?.content?.phase === 'expanding'), false);
  const title = String(task.stats?.content?.run_current_title || '');
  assert.equal(title.includes('format-part-'), false);
  assert.match(title, /服务/);
  const logs = (task.logs || []).join('\n');
  assert.equal(/format-part-/.test(logs), false);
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

test('旧目录中标记为 other 的固定承诺书不能参与补足全文字数', async () => {
  const { state, requests, task } = await generate({
    outline: [
      { id: 'format-part-5-node-3', title: '财务会计制度承诺书', contentMode: 'other' },
      { id: 'format-part-4-node-5', title: '服务方案', contentMode: 'ai-generate' },
    ],
    existing: '原有正文', payload: { resume: true }, snapshot: { minWords: 1200 },
  });
  assert.equal(task.status, 'success');
  assert.equal(state.contentGenerationSections['format-part-5-node-3'].content, '原有正文');
  const expansion = requests.filter(r => r.logTitle?.includes('扩写'));
  assert.ok(expansion.length > 0);
  assert.ok(expansion.every(r => !r.logTitle.includes('format-part-5-node-3')));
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

test('正文生成默认可由 Pi Agent 执行：先检索再把命中依据写入小节', async () => {
  const agentPayloads: any[] = [];
  const { state, task } = await generate({
    count: 1,
    snapshot: { minWords: 0 },
    mode: 'pi-agent',
    isModelConfigured: () => true,
    tenderMarkdown: '# 投标人须知\n\n售后服务方案应说明质保金额，控制价为 80 万元。\n',
    outline: [{ id: 's0', title: '售后服务方案', description: '按招标要求撰写售后服务方案', contentMode: 'ai-generate' }],
    agentService: {
      runTask: async (payload: any) => {
        agentPayloads.push(payload);
        const evidence = String((payload.files || []).find((file: any) => file.path === 'evidence.md')?.content || '');
        return {
          success: true,
          output_content: evidence.includes('80 万元') ? '投标总价：80 万元。' : '待补充',
        };
      },
    },
  });
  assert.equal(task.status, 'success');
  assert.equal(agentPayloads.length, 1);
  const files = Object.fromEntries((agentPayloads[0].files || []).map((file: any) => [file.path, file.content]));
  assert.match(String(files['section-requirement.md'] || ''), /售后服务方案|质保金额|80 万元/);
  assert.match(String(files['evidence.md'] || ''), /80 万元/);
  assert.equal(Boolean(files['tender.md'] || files['knowledge.md']), false);
  assert.equal(state.contentGenerationSections.s0.content, '投标总价：80 万元。');
});

test('未配置 Pi Agent 文本模型时给出中文提示，并且不覆盖已有正文', async () => {
  const result = await generate({
    count: 1,
    existing: '原有正文',
    mode: 'pi-agent',
    isModelConfigured: () => false,
    snapshot: { minWords: 0 },
  }).then(() => null, (error: any) => error);
  assert.ok(result instanceof Error);
  assert.match(result.message, /尚未配置 Pi Agent 可用的文本模型/);
});

test('未选择企业知识库时 Pi Agent 填写路径不检索企业素材', async () => {
  const agentPayloads: any[] = [];
  const { state, task } = await generate({
    count: 1,
    snapshot: { minWords: 0 },
    mode: 'pi-agent',
    isModelConfigured: () => true,
    tenderMarkdown: '# 技术要求\n\n投标人应提供服务质量保障措施。\n',
    outline: [{ id: 's0', title: '服务质量保障', description: '说明巡检安排' }],
    agentService: {
      runTask: async (payload: any) => {
        agentPayloads.push(payload);
        return { success: true, output_content: '我方将提供服务质量保障措施。' };
      },
    },
  });
  assert.equal(task.status, 'success');
  const evidence = String((agentPayloads[0].files || []).find((file: any) => file.path === 'evidence.md')?.content || '');
  assert.match(evidence, /没有检索企业素材/);
  assert.doesNotMatch(evidence, /15 分钟内应急响应/);
  assert.match(state.contentGenerationSections.s0.content, /服务质量保障/);
});

test('Pi Agent 并发时排队等待，不会把其余小节直接判为正在处理其他任务失败', async () => {
  let inflight = 0;
  let peak = 0;
  let calls = 0;
  const { state, task } = await generate({
    count: 6,
    snapshot: { minWords: 0 },
    mode: 'pi-agent',
    isModelConfigured: () => true,
    tenderMarkdown: '# 技术要求\n\n投标人应提供服务质量保障措施。\n',
    agentService: {
      runTask: async () => {
        calls += 1;
        if (inflight > 0) {
          return { status: 'busy', skipped: true, message: 'Agent 正在处理其他任务' };
        }
        inflight += 1;
        peak = Math.max(peak, inflight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inflight -= 1;
        return { success: true, output_content: '我方将提供服务质量保障措施。' };
      },
    },
  });
  assert.equal(task.status, 'success');
  assert.equal(peak, 1);
  assert.ok(calls >= 6, `Agent 调用次数过少：${calls}`);
  const contents = Object.values(state.contentGenerationSections);
  assert.equal(contents.length, 6);
  assert.ok(contents.every((section: any) => section.status === 'success' && String(section.content || '').includes('服务质量保障')));
  assert.equal(contents.some((section: any) => String(section.error || '').includes('正在处理其他任务')), false);
});

test('小节生成失败时要带出真实原因，不能只报扩写前检查失败', async () => {
  const result = await generate({
    count: 2,
    snapshot: { minWords: 1000 },
    mode: 'pi-agent',
    isModelConfigured: () => true,
    tenderMarkdown: '# 技术要求\n\n投标人应提供服务质量保障措施。\n',
    agentService: {
      runTask: async () => {
        throw new Error('模拟模型拒绝生成本节');
      },
    },
  }).then(() => null, (error: any) => error);
  assert.ok(result instanceof Error);
  assert.match(result.message, /仍有 2 个小节没有成功正文/);
  assert.match(result.message, /模拟模型拒绝生成本节/);
  assert.match(result.message, /已跳过字数扩写/);
  assert.doesNotMatch(result.message, /字数扩写前检查失败/);
  assert.doesNotMatch(result.message, /正文扩写失败/);
});

test('扩写过程按字数上报进度，未达标时不会停在 5% 占位或 100% 小节完成度', async () => {
  const result = await generate({
    count: 2,
    existing: '文'.repeat(100),
    payload: { resume: true },
    snapshot: { minWords: 3000, maxWords: 4000 },
  });
  assert.equal(result.task.status, 'success');
  const expandingUpdates = result.taskUpdates.filter((update) => update?.stats?.content?.phase === 'expanding');
  assert.ok(expandingUpdates.length > 0, '应该上报扩写阶段进度');
  for (const update of expandingUpdates) {
    const words = Number(update.stats.content.current_words || 0);
    const minimum = Number(update.stats.content.minimum_words || 0);
    assert.ok(minimum > 0);
    const expected = words >= minimum
      ? (update.status === 'running' ? 99 : Math.min(100, Math.round((words / minimum) * 100)))
      : Math.max(0, Math.min(100, Math.round((words / minimum) * 100)));
    assert.equal(update.progress, expected, `当前 ${words}/${minimum} 字时进度应为 ${expected}，实际 ${update.progress}`);
    if (words < minimum) {
      assert.ok(update.progress < 100, '未达最低字数时不应把小节完成度 100% 当作扩写进度');
    }
  }
});

test('检查开始后不再重新进入扩写，并且不会去表格', async () => {
  const tableCell = '项'.repeat(80);
  const existing = `${'服'.repeat(40)}\n\n<table><tr><td>${tableCell}</td></tr></table>`;
  const startingWords = countContentWords(existing);
  const result = await generate({
    count: 1,
    existing,
    payload: {
      retryContentCorrection: true,
      generationOptions: { tableRequirement: 'none', enableConsistencyAudit: false, contentGenerationMode: 'legacy-llm' },
    },
    snapshot: { minWords: startingWords + 400, maxWords: startingWords + 800 },
  });
  assert.equal(result.task.status, 'success');
  assert.equal(result.requests.some((request) => String(request.logTitle || '').includes('去表格')), false, '检查阶段不应去表格');
  const phases = result.taskUpdates
    .map((update) => update?.stats?.content?.phase)
    .filter((phase: string | undefined): phase is string => Boolean(phase));
  const compact = phases.filter((phase: string, index: number) => index === 0 || phase !== phases[index - 1]);
  assert.equal(compact.includes('expanding'), false, `检查重试不应进入扩写，实际阶段顺序：${compact.join(' -> ')}`);
  assert.equal(compact.includes('table-cleaning'), false, `检查阶段不应进入去表格，实际阶段顺序：${compact.join(' -> ')}`);
  assert.ok(result.state.contentGenerationSections.s0.content.includes('<table>'), '检查后应保留原表格');
  assert.equal(countContentWords(result.state.contentGenerationSections.s0.content), startingWords);
});

test('扩写与检查都使用锁定的正式目录，只扩写可扩写技术章节', async () => {
  const outline = [
    { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form', sectionType: 'short-field', sourceTemplate: { kind: 'extracted-markdown', body: '投标人名称：____' } },
    { id: 'plan', title: '技术方案', contentMode: 'ai-generate', sectionType: 'expandable-prose' },
    { id: 'must', title: '评分响应', contentMode: 'point-to-point', sectionType: 'required-prose' },
  ];
  const result = await generate({
    outline,
    existing: '原'.repeat(40),
    formFills: { fills: [] },
    payload: { resume: true },
    snapshot: { minWords: 200, maxWords: 400 },
  });
  assert.equal(result.task.status, 'success');
  const expansionTitles = result.requests
    .filter((request) => String(request.logTitle || '').includes('扩写'))
    .map((request) => String(request.logTitle || ''));
  assert.ok(expansionTitles.some((title) => title.includes('plan') || title.includes('技术方案')));
  assert.equal(expansionTitles.some((title) => title.includes('letter') || title.includes('投标函')), false);
  assert.equal(expansionTitles.some((title) => title.includes('must') || title.includes('评分响应')), false);
  assert.ok(countContentWords(result.state.contentGenerationSections.plan.content) >= 40);
  assert.equal(countContentWords(result.state.contentGenerationSections.must.content), 40);
});

test('撰写类小节仍走检索后撰写，不会改成整节填空', async () => {
  const { task, state, requests } = await generate({
    outline: [{ id: 's-plan', title: '项目实施方案', description: '说明实施步骤', contentMode: 'ai-generate' }],
    content: '我方将按招标要求落实实施步骤。',
    snapshot: { minWords: 0 },
  });
  assert.equal(task.status, 'success');
  assert.match(String(state.contentGenerationSections['s-plan'].content || ''), /落实实施步骤/);
  assert.ok(requests.some((request) => String(request.logTitle || '').startsWith('正文生成') && String(request.logTitle || '').includes('s-plan')));
  assert.equal(requests.some((request) => String(request.logTitle || '').includes('官方格式空位填写')), false);
});

test('已有填空正文不会被自动改写', async () => {
  const { task, state, requests } = await generate({
    outline: [{ id: 'format-part-2-node-1', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' }],
    existingById: {
      'format-part-2-node-1': { status: 'success', content: '已按官方表格保留的正文，不得覆盖。' },
    },
    content: '不应出现的另造表格',
    snapshot: { minWords: 0 },
  } as any);
  assert.equal(task.status, 'success');
  assert.equal(state.contentGenerationSections['format-part-2-node-1'].content, '已按官方表格保留的正文，不得覆盖。');
  assert.equal(requests.some((request) => String(request.logTitle || '').includes('官方格式空位填写') || String(request.logTitle || '').startsWith('正文生成')), false);
});

test('正文生成优先使用当前字数设置，而不是目录快照', async () => {
  const { requests, task } = await generate({
    snapshot: { minWords: 0, maxWords: 100, wordsPerSection: 50, forceSectionWords: false },
    contentGenerationOptions: { minWordsWan: 0, maxWordsWan: 0.02, wordsPerSectionWan: 0.01, forceSectionWords: false },
  });
  assert.equal(task.status, 'success');
  const prompts = requests.filter((r) => r.logTitle.startsWith('正文生成')).map((r) => r.messages.map((m: any) => m.content).join('\n'));
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.match(prompt, /本小节目标字数约 80 字/);
    assert.doesNotMatch(prompt, /本小节目标字数约 40 字/);
  }
  assert.ok(task.logs.some((line: string) => line.includes('正文字数配置已生效')));
  assert.equal(task.logs.some((line: string) => line.includes('目录字数配置已生效')), false);
});

test('当前字数设置为不控制时，不再回退旧目录快照', async () => {
  const { requests, task } = await generate({
    snapshot: { minWords: 0, maxWords: 100, wordsPerSection: 50, forceSectionWords: false },
    contentGenerationOptions: { minWordsWan: 0, maxWordsWan: 0, wordsPerSectionWan: 0, forceSectionWords: false },
  });
  assert.equal(task.status, 'success');
  const prompts = requests.filter((r) => r.logTitle.startsWith('正文生成')).map((r) => r.messages.map((m: any) => m.content).join('\n')).join('\n');
  assert.doesNotMatch(prompts, /本小节目标字数约 40 字/);
  assert.equal(task.logs.some((line: string) => line.includes('正文字数配置已生效')), false);
});

test('单节重新生成即使已有正文字数设置也不套用全文字数控制', async () => {
  const { requests, task } = await generate({
    count: 1,
    existing: '原有正文',
    content: '全新正文',
    payload: { targetItemId: 's0' },
    contentGenerationOptions: { minWordsWan: 0.02, maxWordsWan: 0.03, wordsPerSectionWan: 0.01, forceSectionWords: true },
  });
  assert.equal(task.status, 'success');
  const prompts = requests.map((r) => (r.messages || []).map((m: any) => m.content).join('\n')).join('\n');
  assert.doesNotMatch(prompts, /本小节目标字数约/);
  assert.doesNotMatch(prompts, /硬性上限/);
});


test('重新生成正文会保留可复用已有正文，只重做待补充和含内部标签的官方表', async () => {
  const reusableOfficial = '已按官方表格保留的正文，不得覆盖。';
  const reusableWrite = '已完成的实施方案正文，应予保留。';
  const { task, state, requests, sectionEvents } = await generate({
    outline: [
      { id: 'ch-format', title: '价格部分格式', children: [
        { id: 'kept-table', title: '授权委托书', contentMode: 'template-fill', templateFillKind: 'table' },
        { id: 'pending-table', title: '投标保证金', contentMode: 'template-fill', templateFillKind: 'table' },
        { id: 'labeled-table', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' },
        { id: 'kept-plan', title: '技术方案', contentMode: 'ai-generate' },
      ] },
    ],
    existingById: {
      'kept-table': { status: 'success', content: reusableOfficial },
      'pending-table': { status: 'success', content: '待补充' },
      'labeled-table': { status: 'success', content: '**正文段落 12：开标一览表**：开标一览表' },
      'kept-plan': { status: 'success', content: reusableWrite },
    },
    content: '新生成的正文应覆盖未完成小节。',
    payload: { regenerate: true },
    snapshot: { minWords: 0 },
  } as any);
  assert.equal(task.status, 'incomplete');
  assert.equal(state.contentGenerationSections['kept-table'].content, reusableOfficial);
  assert.equal(state.contentGenerationSections['kept-plan'].content, reusableWrite);
  assert.equal(String(state.contentGenerationSections['labeled-table'].content || '').includes('正文段落'), false);
  assert.notEqual(state.contentGenerationSections['pending-table']?.status, 'success');
  assert.notEqual(state.contentGenerationSections['pending-table']?.deferredToCompiler, true);
  const startedIds = sectionEvents.filter((event) => event.status === 'running').map((event) => event.id);
  assert.equal(startedIds.includes('kept-table'), false);
  assert.equal(startedIds.includes('kept-plan'), false);
  // 没有表骨架时 pending-table 仍可能是空或「待补充」，必须纳入重做，且不得交编译器留白后把任务标成功。
  assert.ok(startedIds.includes('pending-table'), '待补充官方表应纳入重新生成');
  assert.ok(startedIds.includes('labeled-table'), '含内部标签的官方表应纳入重新生成');
  const requestText = requests.map((request) => String(request.logTitle || '')).join('\n');
  assert.equal(requestText.includes('kept-plan'), false);
});

test('重新生成正文在官方表已可复用时会重做失败的撰写小节，并保留已有合格正文', async () => {
  const reusableOfficial = '已按官方表格保留的正文，不得覆盖。';
  const reusableWrite = '已完成的实施方案正文，应予保留。';
  const { task, state, sectionEvents } = await generate({
    outline: [
      { id: 'kept-table', title: '授权委托书', contentMode: 'template-fill', templateFillKind: 'table' },
      { id: 'kept-plan', title: '技术方案', contentMode: 'ai-generate' },
      { id: 'failed-plan', title: '售后服务', contentMode: 'ai-generate' },
    ],
    existingById: {
      'kept-table': { status: 'success', content: reusableOfficial },
      'kept-plan': { status: 'success', content: reusableWrite },
      'failed-plan': { status: 'error', content: '失败残留正文', error: '上一轮生成失败' },
    },
    content: '新生成的正文应覆盖未完成小节。',
    payload: { regenerate: true },
    snapshot: { minWords: 0 },
  } as any);
  assert.equal(task.status, 'success');
  assert.equal(state.contentGenerationSections['kept-table'].content, reusableOfficial);
  assert.equal(state.contentGenerationSections['kept-plan'].content, reusableWrite);
  assert.match(String(state.contentGenerationSections['failed-plan'].content || ''), /新生成的正文应覆盖未完成小节/);
  const startedIds = sectionEvents.filter((event) => event.status === 'running').map((event) => event.id);
  assert.equal(startedIds.includes('kept-table'), false);
  assert.equal(startedIds.includes('kept-plan'), false);
  assert.ok(startedIds.includes('failed-plan'), '失败撰写小节应纳入重新生成');
});

test('重新生成正文在全部可复用且无需重做时，不得直接进入内容矫正', async () => {
  const reusableOfficial = '已按官方表格保留的正文，不得覆盖。';
  const reusableWrite = '已完成的实施方案正文，应予保留。';
  const { task, state, requests, taskUpdates } = await generate({
    outline: [
      { id: 'kept-table', title: '授权委托书', contentMode: 'template-fill', templateFillKind: 'table' },
      { id: 'kept-plan', title: '技术方案', contentMode: 'ai-generate' },
    ],
    existingById: {
      'kept-table': { status: 'success', content: reusableOfficial },
      'kept-plan': { status: 'success', content: reusableWrite },
    },
    content: '不应出现的另造正文',
    payload: { regenerate: true },
    snapshot: { minWords: 0 },
    contentGenerationOptions: { enableConsistencyAudit: true, consistencyRepairMode: 'agent' },
  } as any);
  assert.equal(task.status, 'success');
  assert.equal(state.contentGenerationSections['kept-table'].content, reusableOfficial);
  assert.equal(state.contentGenerationSections['kept-plan'].content, reusableWrite);
  assert.ok(task.logs.some((line: string) => String(line).includes('已跳过内容矫正')));
  assert.equal(task.logs.some((line: string) => String(line).includes('将直接重试内容矫正') || String(line).includes('开始 Agent 全文一致性修复')), false);
  const phases = taskUpdates
    .map((update) => update?.stats?.content?.phase)
    .filter((phase: string | undefined): phase is string => Boolean(phase));
  assert.equal(phases.includes('checking'), false, `不应进入检查，实际阶段：${phases.join(' -> ')}`);
  assert.equal(phases.includes('auditing'), false, `不应进入一致性修复，实际阶段：${phases.join(' -> ')}`);
  assert.equal(requests.some((request) => String(request.logTitle || '').includes('官方格式空位填写') || String(request.logTitle || '').startsWith('正文生成')), false);
});
