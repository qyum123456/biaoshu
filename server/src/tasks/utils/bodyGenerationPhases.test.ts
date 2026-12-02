import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canEnterBodyExpansion,
  nextContentPhaseAfterFillWithoutWriteWork,
  classifyBodyTargets,
  listIncompleteBodySections,
  mayEnterExpandAfterCheck,
  resolveRetryStage,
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
