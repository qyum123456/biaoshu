import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BID_ANALYSIS_PRODUCT_REQUIRED_IDS,
  areRequiredBidAnalysisItemsReady,
  buildVisibleBidAnalysisCatalog,
  compareBidAnalysisVisibleOrder,
  expandBidAnalysisTaskIds,
  isBidAnalysisProductRequired,
  isVisibleBidAnalysisItemComplete,
  mergeBidAnalysisItemContent,
  planBidAnalysisRunBatches,
  bidAnalysisNextOpensWordCountDialog,
  bidAnalysisRequiredProgressMessage,
  bidAnalysisEmptyResultHint,
  rollupBidAnalysisTaskState,
  visibleBidAnalysisId,
} from './bidAnalysisPolicy.mjs';

test('product required set covers the agreed items and not delivery', () => {
  assert.deepEqual([...BID_ANALYSIS_PRODUCT_REQUIRED_IDS], [
    'fixedBidDocumentFormat',
    'qualificationAndCompliance',
    'businessScoring',
    'techRequirements',
    'priceScoring',
    'technicalRequirements',
  ]);
  assert.equal(isBidAnalysisProductRequired('deliveryAndServiceRequirements'), false);
  assert.equal(isBidAnalysisProductRequired('projectOverview'), false);
  assert.equal(isBidAnalysisProductRequired('projectInfo'), false);
  assert.equal(isBidAnalysisProductRequired('qualificationReview'), true);
  assert.equal(isBidAnalysisProductRequired('complianceCheck'), true);
});

test('visible catalog hides projectInfo and merges qualification/compliance', () => {
  const visible = buildVisibleBidAnalysisCatalog([
    { id: 'projectOverview', label: '项目概述', required: true, enabled: true, sortOrder: 0, groupName: '关键项' },
    { id: 'projectInfo', label: '项目信息', required: true, enabled: true, sortOrder: 2, groupName: '关键项' },
    { id: 'qualificationReview', label: '资格性审查', required: false, enabled: true, sortOrder: 20, groupName: '评审要求' },
    { id: 'complianceCheck', label: '符合性审查', required: false, enabled: true, sortOrder: 21, groupName: '评审要求' },
    { id: 'deliveryAndServiceRequirements', label: '交货服务要求', required: true, enabled: true, sortOrder: 4, groupName: '关键项' },
    { id: 'techRequirements', label: '技术评分要求', required: true, enabled: true, sortOrder: 1, groupName: '关键项' },
  ]);
  const ids = visible.map((task) => task.id);
  assert.ok(!ids.includes('projectInfo'));
  assert.ok(!ids.includes('qualificationReview'));
  assert.ok(!ids.includes('complianceCheck'));
  assert.ok(ids.includes('projectOverview'));
  assert.ok(ids.includes('qualificationAndCompliance'));
  assert.ok(ids.includes('priceScoring'));
  assert.ok(ids.includes('technicalRequirements'));
  const overview = visible.find((task) => task.id === 'projectOverview');
  const delivery = visible.find((task) => task.id === 'deliveryAndServiceRequirements');
  const merged = visible.find((task) => task.id === 'qualificationAndCompliance');
  const techScore = visible.find((task) => task.id === 'techRequirements');
  assert.equal(overview.required, false);
  assert.equal(overview.label, '项目概述');
  assert.equal(delivery.required, false);
  assert.equal(merged.required, true);
  assert.equal(merged.label, '资格性和符合性审查表');
  assert.equal(techScore.label, '技术评分标准');
  const requiredIds = visible.filter((task) => task.required).map((task) => task.id);
  assert.deepEqual(requiredIds, [...BID_ANALYSIS_PRODUCT_REQUIRED_IDS]);
  const firstOptional = visible.findIndex((task) => !task.required);
  const lastRequired = visible.map((task) => task.required).lastIndexOf(true);
  assert.ok(lastRequired < firstOptional);
});

test('required items sort ahead of optional and keep product order', () => {
  const ordered = [
    { id: 'deliveryAndServiceRequirements', required: false, sortOrder: 0 },
    { id: 'technicalRequirements', required: true, sortOrder: 9 },
    { id: 'fixedBidDocumentFormat', required: true, sortOrder: 8 },
    { id: 'projectOverview', required: false, sortOrder: 1 },
  ].sort(compareBidAnalysisVisibleOrder).map((task) => task.id);
  assert.deepEqual(ordered.slice(0, 2), ['fixedBidDocumentFormat', 'technicalRequirements']);
  assert.deepEqual(ordered.slice(2), ['deliveryAndServiceRequirements', 'projectOverview']);
});

test('existing split qualification/compliance content is merged and readiness waits for both', () => {
  const tasks = {
    qualificationReview: { status: 'success', content: '资格条款 A' },
    complianceCheck: { status: 'success', content: '符合性条款 B' },
    projectOverview: { status: 'success', content: '概述' },
    projectInfo: { status: 'success', content: '编号 X' },
  };
  const merged = mergeBidAnalysisItemContent('qualificationAndCompliance', tasks);
  assert.match(merged, /资格条款 A/);
  assert.match(merged, /符合性条款 B/);
  assert.equal(isVisibleBidAnalysisItemComplete('qualificationAndCompliance', tasks), true);
  assert.equal(isVisibleBidAnalysisItemComplete('qualificationAndCompliance', { qualificationReview: tasks.qualificationReview }), false);
  const overview = mergeBidAnalysisItemContent('projectOverview', tasks);
  assert.match(overview, /概述/);
  assert.match(overview, /编号 X/);
  assert.equal(visibleBidAnalysisId('projectInfo'), 'projectOverview');
  assert.equal(rollupBidAnalysisTaskState('qualificationAndCompliance', { ...tasks, complianceCheck: { status: 'running', content: '' } }), 'running');
});

test('required readiness uses visible merged items', () => {
  const catalog = buildVisibleBidAnalysisCatalog([]);
  const tasks = Object.fromEntries(BID_ANALYSIS_PRODUCT_REQUIRED_IDS.flatMap((id) => {
    if (id === 'qualificationAndCompliance') {
      return [
        ['qualificationReview', { status: 'success', content: '资审' }],
        ['complianceCheck', { status: 'success', content: '符合性' }],
      ];
    }
    if (id === 'fixedBidDocumentFormat') {
      return [[id, {
        status: 'success',
        content: JSON.stringify({
          document_format_title: '投标文件格式',
          document_parts: [{ order: 1, title: '投标函', kind: 'authorization', required: 'required', fields: [], tables: [] }],
          attachments: [],
        }),
      }]];
    }
    return [[id, { status: 'success', content: id }]];
  }));
  assert.equal(areRequiredBidAnalysisItemsReady(catalog, tasks), true);
  assert.equal(areRequiredBidAnalysisItemsReady(catalog, { ...tasks, priceScoring: { status: 'idle', content: '' } }), false);
});

test('expanding a merged reparse id yields only the historical pair, not every required item', () => {
  const expanded = expandBidAnalysisTaskIds(['qualificationAndCompliance'], [
    'qualificationReview',
    'complianceCheck',
    'projectOverview',
    'fixedBidDocumentFormat',
    'businessScoring',
    'techRequirements',
    'priceScoring',
    'technicalRequirements',
  ]);
  assert.deepEqual(expanded, ['qualificationReview', 'complianceCheck']);
  const single = expandBidAnalysisTaskIds(['priceScoring'], ['priceScoring', 'businessScoring', 'fixedBidDocumentFormat', 'qualificationReview', 'complianceCheck', 'techRequirements', 'technicalRequirements']);
  assert.deepEqual(single, ['priceScoring']);
});

test('full analysis runs required items in a first batch, then optional items', () => {
  const batches = planBidAnalysisRunBatches([
    { id: 'projectOverview' },
    { id: 'deliveryAndServiceRequirements' },
    { id: 'priceScoring' },
    { id: 'fixedBidDocumentFormat' },
    { id: 'qualificationReview' },
    { id: 'complianceCheck' },
    { id: 'businessScoring' },
    { id: 'techRequirements' },
    { id: 'technicalRequirements' },
    { id: 'discardedBids' },
  ]);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0].map((task) => task.id), [
    'fixedBidDocumentFormat',
    'qualificationReview',
    'complianceCheck',
    'businessScoring',
    'techRequirements',
    'priceScoring',
    'technicalRequirements',
  ]);
  assert.deepEqual(batches[1].map((task) => task.id), [
    'projectOverview',
    'deliveryAndServiceRequirements',
    'discardedBids',
  ]);
  assert.ok(!batches[0].some((task) => task.id === 'projectOverview'));
});

test('scoped rerun keeps only the requested tasks and does not pull in other required items', () => {
  const batches = planBidAnalysisRunBatches(
    [{ id: 'discardedBids' }, { id: 'projectOverview' }],
    { scoped: true },
  );
  assert.deepEqual(batches, [[{ id: 'discardedBids' }, { id: 'projectOverview' }]]);
});

test('next step does not open the word-count dialog; progress copy no longer tells users to set word count first', () => {
  assert.equal(bidAnalysisNextOpensWordCountDialog(), false);
  assert.doesNotMatch(bidAnalysisRequiredProgressMessage(true, false), /设置字数/);
  assert.match(bidAnalysisRequiredProgressMessage(false, true), /优先解析必须项/);
});

test('progress copy only lists unfinished required items', () => {
  assert.equal(bidAnalysisRequiredProgressMessage(false, false, ['投标文件格式']), '请先完成必须项：投标文件格式。');
  assert.match(bidAnalysisRequiredProgressMessage(false, true, ['投标文件格式']), /请先完成必须项：投标文件格式。$/);
  assert.doesNotMatch(bidAnalysisRequiredProgressMessage(false, false, ['投标文件格式']), /商务评分标准/);
  assert.match(bidAnalysisRequiredProgressMessage(false, false), /资格性和符合性审查表/);
});

test('empty result hint only says waiting when the item is actually running', () => {
  assert.equal(bidAnalysisEmptyResultHint('error'), '请点击右上角「重新解析」后重试该项。');
  assert.match(bidAnalysisEmptyResultHint('idle'), /点击开始解析后/);
  assert.equal(bidAnalysisEmptyResultHint('running'), '正在等待模型返回内容。');
});
