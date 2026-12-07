import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  areFillOnlySectionsComplete,
  canEnterBodyExpansion,
  canProceedToNextOutlineChapter,
  nextContentPhaseAfterFillWithoutWriteWork,
  classifyBodyTargets,
  COMPILER_DEFERRED_OFFICIAL_REASON,
  containsInternalOfficialLocationLabel,
  groupBodyTargetsByOutlineChapter,
  hasReusableOfficialSectionBody,
  isGeneratedSectionComplete,
  isOfficialSectionDeferredToCompiler,
  isVisibleOfficialFillStillIncomplete,
  isVisibleRequiredOfficialFill,
  isUnfilledOfficialPlaceholder,
  listIncompleteBodySections,
  listIncompleteFillSections,
  listOutlineChapterSchedules,
  mayEnterExpandAfterCheck,
  resolveContentGenerationFinalStatus,
  resolveRetryStage,
  shouldRunPostGenerationCheck,
  shouldRunTableCleanup,
  stagesToRun,
} from './bodyGenerationPhases';

test('章节类型决定填空、撰写和可扩写集合，扩写只用正式目录上的可扩写章节', () => {
  const classified = classifyBodyTargets([
    { item: { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' } },
    { item: { id: 'table', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' } },
    { item: { id: 'must', title: '评分响应', contentMode: 'point-to-point' } },
    { item: { id: 'plan', title: '技术方案', contentMode: 'ai-generate' } },
  ]);
  assert.deepEqual(classified.fill.map((leaf) => leaf.item.id), ['letter', 'table']);
  assert.deepEqual(classified.write.map((leaf) => leaf.item.id), ['must', 'plan']);
  assert.deepEqual(classified.expandable.map((leaf) => leaf.item.id), ['plan']);
  assert.deepEqual(classified.requiredProse.map((leaf) => leaf.item.id), ['must']);
});

test('重试内容矫正只进入检查阶段，检查后不得再扩写，也不去表格', () => {
  assert.deepEqual(stagesToRun({ retryContentCorrection: true }), ['check']);
  assert.deepEqual(stagesToRun({ retryBodyStage: 'write' }), ['fill', 'write', 'expand', 'check']);
  assert.deepEqual(stagesToRun({}), ['fill', 'write', 'expand', 'check']);
  assert.equal(resolveRetryStage({ retryContentCorrection: true }), 'check');
  assert.equal(resolveRetryStage({ retryBodyStage: 'write' }), undefined);
  assert.equal(shouldRunTableCleanup(), false);
  assert.equal(mayEnterExpandAfterCheck(['fill', 'write', 'expand', 'check'], 'expand'), false);
  assert.equal(mayEnterExpandAfterCheck(['fill', 'write'], 'expand'), true);
});

test('未写完的正文小节不能进入扩写，全部写完才能进入', () => {
  const leaves = [
    { item: { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' } },
    { item: { id: 'plan', title: '技术方案', contentMode: 'ai-generate' } },
    { item: { id: 'must', title: '评分响应', contentMode: 'point-to-point' } },
  ];
  const incomplete = {
    letter: { status: 'success', content: '投标人名称' },
    plan: { status: 'success', content: '实施方案正文' },
    must: { status: 'idle', content: '' },
  };
  assert.equal(canEnterBodyExpansion(leaves, incomplete), false);
  assert.deepEqual(listIncompleteBodySections(leaves, incomplete).map((item) => item.title), ['评分响应']);

  const complete = {
    letter: { status: 'success', content: '投标人名称' },
    plan: { status: 'success', content: '实施方案正文' },
    must: { status: 'success', content: '评分响应正文' },
  };
  assert.equal(canEnterBodyExpansion(leaves, complete), true);
  assert.deepEqual(listIncompleteBodySections(leaves, complete), []);
});

test('填空结束后若应写小节仍未完成，不得把相位切到扩写', () => {
  assert.equal(nextContentPhaseAfterFillWithoutWriteWork({
    currentPhase: 'filling',
    canEnterExpansion: false,
    willRunExpand: true,
    willRunCheck: true,
  }), null);
  assert.equal(nextContentPhaseAfterFillWithoutWriteWork({
    currentPhase: 'filling',
    canEnterExpansion: true,
    willRunExpand: true,
    willRunCheck: true,
  }), 'expanding');
  assert.equal(nextContentPhaseAfterFillWithoutWriteWork({
    currentPhase: 'filling',
    canEnterExpansion: true,
    willRunExpand: false,
    willRunCheck: true,
  }), 'checking');
  assert.equal(nextContentPhaseAfterFillWithoutWriteWork({
    currentPhase: 'writing',
    canEnterExpansion: true,
    willRunExpand: true,
    willRunCheck: true,
  }), null);
});

test('可见官方填空栏正文仍空时不能进入后续阶段，隐藏栏空成功不阻塞', () => {
  const leaves = [
    { item: { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'field' } },
    { item: { id: 'plan', title: '技术方案', contentMode: 'ai-generate' } },
    { item: { id: 'seal', title: '投标人公章', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true } },
  ];
  const incomplete = {
    letter: { status: 'success', content: '' },
    plan: { status: 'success', content: '实施方案正文' },
    seal: { status: 'success', content: '' },
  };
  assert.equal(canEnterBodyExpansion(leaves, incomplete), false);
  assert.deepEqual(listIncompleteBodySections(leaves, incomplete).map((item) => item.title), ['投标函']);

  const complete = {
    letter: { status: 'success', content: '投标函正文' },
    plan: { status: 'success', content: '实施方案正文' },
    seal: { status: 'success', content: '' },
  };
  assert.equal(canEnterBodyExpansion(leaves, complete), true);
  assert.deepEqual(listIncompleteBodySections(leaves, complete), []);
});

test('「待补充」不是已填完的官方表，不能进入后续阶段；隐藏空固定表同样未完成，隐藏空短栏位不阻塞', () => {
  assert.equal(isUnfilledOfficialPlaceholder('待补充'), true);
  assert.equal(isUnfilledOfficialPlaceholder('  待补充  '), true);
  assert.equal(isUnfilledOfficialPlaceholder('待补充：缺少投标报价'), false);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '待补充' }, {
    id: 'table', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table',
  }), false);

  const leaves = [
    { item: { id: 'table', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' } },
    { item: { id: 'hidden-table', title: '价格方案汇总表', contentMode: 'template-fill', templateFillKind: 'table', hiddenFromOutline: true } },
    { item: { id: 'seal', title: '投标人公章', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true } },
    { item: { id: 'plan', title: '技术方案', contentMode: 'ai-generate' } },
  ];
  const incomplete = {
    table: { status: 'success', content: '待补充' },
    'hidden-table': { status: 'success', content: '' },
    seal: { status: 'success', content: '' },
    plan: { status: 'idle', content: '' },
  };
  assert.equal(areFillOnlySectionsComplete(leaves, incomplete), false);
  assert.deepEqual(listIncompleteFillSections(leaves, incomplete).map((item) => item.title).sort(), ['价格方案汇总表', '开标一览表']);
  assert.equal(canEnterBodyExpansion(leaves, incomplete), false);

  const fillDone = {
    table: { status: 'success', content: '| 报价 | 100 |' },
    'hidden-table': { status: 'success', content: '| 项目 | 金额 |\n| --- | --- |\n| 设备A | 100 |' },
    seal: { status: 'success', content: '' },
    plan: { status: 'idle', content: '' },
  };
  assert.equal(areFillOnlySectionsComplete(leaves, fillDone), true);
  assert.deepEqual(listIncompleteFillSections(leaves, fillDone), []);
  assert.equal(canEnterBodyExpansion(leaves, fillDone), false);
  assert.deepEqual(listIncompleteBodySections(leaves, fillDone).map((item) => item.title), ['技术方案']);
});

test('含正文段落等内部定位标签的小节不能复用，重新生成正文在没有待重做小节时不得进入内容矫正', () => {
  const labeled = '**正文段落 921：价格部分格式**：价格部分格式';
  assert.equal(containsInternalOfficialLocationLabel(labeled), true);
  assert.equal(containsInternalOfficialLocationLabel('表格 3 第 2 行第 1 列：投标报价'), true);
  assert.equal(containsInternalOfficialLocationLabel('| 报价 | 100 |'), false);
  assert.equal(hasReusableOfficialSectionBody(labeled), false);
  assert.equal(hasReusableOfficialSectionBody('待补充'), false);
  assert.equal(hasReusableOfficialSectionBody('| 报价 | 100 |'), true);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: labeled }, {
    id: 'table', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table',
  }), false);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: labeled }, {
    id: 'hidden-table', title: '价格方案汇总表', contentMode: 'template-fill', templateFillKind: 'table', hiddenFromOutline: true,
  }), false);

  assert.equal(shouldRunPostGenerationCheck({ retryContentCorrection: true, regenerate: false, bodyTaskCount: 0 }), true);
  assert.equal(shouldRunPostGenerationCheck({ retryContentCorrection: false, regenerate: true, bodyTaskCount: 0 }), false);
  assert.equal(shouldRunPostGenerationCheck({ retryContentCorrection: false, regenerate: true, bodyTaskCount: 3 }), true);
  assert.equal(shouldRunPostGenerationCheck({ retryContentCorrection: false, regenerate: false, bodyTaskCount: 0 }), true);
});

test('短得不合理的固定表不能算完成：只有详见、只有表头或整表待补充都不算已生成；短栏位短值仍可完成', () => {
  const deviation = { id: 'dev', title: '技术响应偏离表', contentMode: 'template-fill', templateFillKind: 'table' };
  const list = { id: 'list', title: '产品构成/系统组成一览表', contentMode: 'template-fill', templateFillKind: 'table' };
  const bid = { id: 'bid', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' };
  const name = { id: 'name', title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true };
  const emptyTable = '<table><tr><th>序号</th><th>产品/系统名称</th><th>品牌</th></tr><tr><td></td><td></td><td></td></tr><tr><td>待补充</td><td>待补充</td><td></td></tr></table>';

  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '（详见4.2 技术响应偏离表）' }, deviation), false);
  assert.equal(hasReusableOfficialSectionBody('（详见4.2 技术响应偏离表）', deviation), false);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: emptyTable }, list), false);
  assert.equal(hasReusableOfficialSectionBody(emptyTable, list), false);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '| 项目 | 金额 |\n| --- | --- |' }, bid), false);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '| 项目 | 金额 |\n| --- | --- |\n| 设备A | 100 |' }, bid), true);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '已按官方表格保留的正文，不得覆盖。' }, bid), true);
  assert.equal(hasReusableOfficialSectionBody('已按官方表格保留的正文，不得覆盖。', bid), true);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '某某公司' }, name), true);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '' }, name), true);

  const leaves = [{ item: deviation }, { item: list }, { item: bid }, { item: name }];
  const incomplete = {
    dev: { status: 'success', content: '（详见4.2 技术响应偏离表）' },
    list: { status: 'success', content: emptyTable },
    bid: { status: 'idle', content: '待补充' },
    name: { status: 'success', content: '' },
  };
  assert.equal(areFillOnlySectionsComplete(leaves, incomplete), false);
  assert.deepEqual(listIncompleteFillSections(leaves, incomplete).map((item) => item.title).sort(), [
    '产品构成/系统组成一览表',
    '开标一览表',
    '技术响应偏离表',
  ]);
});

test('生成按目录章节顺序，前章未完成不得处理后章', () => {
  const commerceTable = { id: 'c-table', title: '商务评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table' };
  const commerceWrite = { id: 'c-write', title: '合同主要条款', contentMode: 'ai-generate' };
  const techTable = { id: 't-table', title: '技术响应偏离表', contentMode: 'template-fill', templateFillKind: 'table' };
  const techWrite = { id: 't-write', title: '技术方案', contentMode: 'ai-generate' };
  const leaves = [
    { item: commerceTable, parents: [{ id: 'ch-1', title: '商务部分格式' }] },
    { item: commerceWrite, parents: [{ id: 'ch-1', title: '商务部分格式' }] },
    { item: techTable, parents: [{ id: 'ch-2', title: '技术部分格式' }] },
    { item: techWrite, parents: [{ id: 'ch-2', title: '技术部分格式' }] },
  ];
  assert.deepEqual(groupBodyTargetsByOutlineChapter(leaves).map((group) => group.title), ['商务部分格式', '技术部分格式']);

  const firstChapterIncomplete = {
    'c-table': { status: 'idle', content: '待补充' },
    'c-write': { status: 'idle', content: '' },
    't-table': { status: 'success', content: '| 条款 | 响应 |\n| --- | --- |\n| 指标A | 满足 |' },
    't-write': { status: 'success', content: '技术方案正文' },
  };
  const schedules = listOutlineChapterSchedules(leaves, firstChapterIncomplete);
  assert.equal(schedules[0].run, true);
  assert.equal(schedules[0].canAdvance, false);
  assert.equal(schedules[1].run, false);
  assert.equal(schedules[1].canAdvance, false);
  assert.equal(canProceedToNextOutlineChapter(schedules[0].targets, firstChapterIncomplete), false);

  const firstChapterFillOnly = {
    'c-table': { status: 'success', content: '| 评分项 | 响应 |\n| --- | --- |\n| 业绩 | 满足 |' },
    'c-write': { status: 'idle', content: '' },
    't-table': { status: 'idle', content: '' },
    't-write': { status: 'idle', content: '' },
  };
  const afterFill = listOutlineChapterSchedules(leaves, firstChapterFillOnly);
  assert.equal(afterFill[0].run, true);
  assert.equal(afterFill[0].canAdvance, false);
  assert.equal(afterFill[1].run, false);
  assert.equal(areFillOnlySectionsComplete(afterFill[0].targets, firstChapterFillOnly), true);

  const firstChapterDone = {
    'c-table': { status: 'success', content: '| 评分项 | 响应 |\n| --- | --- |\n| 业绩 | 满足 |' },
    'c-write': { status: 'success', content: '合同条款正文' },
    't-table': { status: 'idle', content: '待补充' },
    't-write': { status: 'idle', content: '' },
  };
  const afterWrite = listOutlineChapterSchedules(leaves, firstChapterDone);
  assert.equal(afterWrite[0].run, true);
  assert.equal(afterWrite[0].canAdvance, true);
  assert.equal(afterWrite[1].run, true);
  assert.equal(afterWrite[1].canAdvance, false);
  assert.equal(canProceedToNextOutlineChapter(afterWrite[0].targets, firstChapterDone), true);
});

test('没有可填空位或交由编译器留白只适用于隐藏栏；可见空官方表即使已标 defer 也必须挡住本章撰写和后章', () => {
  const visibleTable = { id: 'score', title: '商务评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table' };
  const emptyIndex = { id: 'index', title: '资格性和符合性审查索引表', contentMode: 'template-fill', templateFillKind: 'table' };
  const proof = { id: 'proof', title: '资格能力条件要求证明文件', contentMode: 'template-fill', templateFillKind: 'field' };
  const hiddenToc = { id: 'toc', title: '商务部分目录', contentMode: 'template-fill', templateFillKind: 'table', hiddenFromOutline: true };
  const plan = { id: 'plan', title: '技术方案', contentMode: 'ai-generate' };
  const ability = { id: 'ability', title: '技术能力', contentMode: 'ai-generate' };
  const emptyIndexBody = [
    '表格《XXXXXXXX公司》',
    '| 序号 | 资格性和符合性审查项目 | 页码 |',
    '| --- | --- | --- |',
    '| 1 |  |  |',
    '| 2 |  |  |',
  ].join('\n');
  const leaves = [{ item: visibleTable }, { item: emptyIndex }, { item: proof }, { item: hiddenToc }, { item: plan }, { item: ability }];

  const mustFillStillOpen = {
    score: { status: 'idle', content: '待补充' },
    index: { status: 'idle', content: emptyIndexBody, deferredToCompiler: true, error: COMPILER_DEFERRED_OFFICIAL_REASON },
    proof: { status: 'idle', content: '', deferredToCompiler: true, error: COMPILER_DEFERRED_OFFICIAL_REASON },
    toc: { status: 'idle', content: '', error: '未找到对应的官方表骨架，仍待补充' },
    plan: { status: 'idle', content: '' },
    ability: { status: 'idle', content: '' },
  };
  assert.equal(isVisibleRequiredOfficialFill(emptyIndex), true);
  assert.equal(isVisibleOfficialFillStillIncomplete(emptyIndex, mustFillStillOpen.index), true);
  assert.equal(isOfficialSectionDeferredToCompiler(emptyIndex, mustFillStillOpen.index, { hasOfficialSkeleton: false, fillableSlotCount: 0 }), false);
  assert.equal(isOfficialSectionDeferredToCompiler(proof, mustFillStillOpen.proof, { fillableSlotCount: 0 }), false);
  assert.equal(isOfficialSectionDeferredToCompiler(hiddenToc, mustFillStillOpen.toc, { hasOfficialSkeleton: false, fillableSlotCount: 0 }), true);
  assert.equal(isOfficialSectionDeferredToCompiler(visibleTable, mustFillStillOpen.score), false);
  assert.equal(isGeneratedSectionComplete(mustFillStillOpen.index, emptyIndex), false);
  assert.equal(isGeneratedSectionComplete(mustFillStillOpen.toc, hiddenToc), false);
  assert.deepEqual(listIncompleteFillSections(leaves, mustFillStillOpen).map((item) => item.title).sort(), [
    '商务评分标准索引表',
    '资格性和符合性审查索引表',
    '资格能力条件要求证明文件',
  ]);
  assert.equal(areFillOnlySectionsComplete(leaves, mustFillStillOpen), false);
  assert.equal(canProceedToNextOutlineChapter(leaves, mustFillStillOpen), false);

  const visibleStillOpen = {
    score: { status: 'success', content: '| 评分项 | 响应 |\n| --- | --- |\n| 业绩 | 满足 |' },
    index: { status: 'idle', content: emptyIndexBody, deferredToCompiler: true, error: COMPILER_DEFERRED_OFFICIAL_REASON },
    proof: { status: 'success', content: '已按要求附上证明材料。' },
    toc: { status: 'idle', content: '', deferredToCompiler: true, error: COMPILER_DEFERRED_OFFICIAL_REASON },
    plan: { status: 'idle', content: '' },
    ability: { status: 'idle', content: '' },
  };
  assert.equal(areFillOnlySectionsComplete(leaves, visibleStillOpen), false);
  assert.deepEqual(listIncompleteFillSections(leaves, visibleStillOpen).map((item) => item.title), ['资格性和符合性审查索引表']);
  assert.deepEqual(listIncompleteBodySections(leaves, visibleStillOpen).map((item) => item.title).sort(), ['技术方案', '技术能力', '资格性和符合性审查索引表']);
  assert.equal(canEnterBodyExpansion(leaves, visibleStillOpen), false);
  assert.equal(canProceedToNextOutlineChapter(leaves, visibleStillOpen), false);

  // 可见官方表即使实时空位为 0、或旧错误写着未找到骨架，也不得交编译器留白放行。
  assert.equal(isOfficialSectionDeferredToCompiler(visibleTable, {
    status: 'idle', content: '待补充', error: '未找到对应的官方表骨架，仍待补充',
  }, { hasOfficialSkeleton: true, fillableSlotCount: 4 }), false);
  assert.equal(isOfficialSectionDeferredToCompiler(emptyIndex, {
    status: 'success', content: '<table></table>',
  }, { hasOfficialSkeleton: false, fillableSlotCount: 0 }), false);
  assert.equal(isOfficialSectionDeferredToCompiler(hiddenToc, {
    status: 'idle', content: '', deferredToCompiler: true, error: COMPILER_DEFERRED_OFFICIAL_REASON,
  }, { hasOfficialSkeleton: false, fillableSlotCount: 0 }), true);
});

test('因官方表未真正填完或后续章节未开始而停下时，任务应标 incomplete，而不是普通 success', () => {
  assert.equal(resolveContentGenerationFinalStatus({ failedCount: 2, incompleteRequiredCount: 3 }), 'error');
  assert.equal(resolveContentGenerationFinalStatus({ failedCount: 0, incompleteRequiredCount: 5 }), 'incomplete');
  assert.equal(resolveContentGenerationFinalStatus({ failedCount: 0, incompleteRequiredCount: 0 }), 'success');
});

test('可见短栏函件去掉模板残留 XXXX 后仍有实质正文算完成，前后端同一套判定', () => {
  const letter = { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' };
  const filled = '致：某部\n我方自愿参加本次项目投标。\n表格《XXXXXXXX公司》\nXXXX公司';
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: filled }, letter), true);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: 'XXXX公司' }, letter), false);
  assert.equal(isGeneratedSectionComplete({ status: 'success', content: '待补充' }, letter), false);
});
