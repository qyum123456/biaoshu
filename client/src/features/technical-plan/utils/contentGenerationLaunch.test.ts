import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTENT_LAUNCH_PENDING_DESCRIPTION,
  CONTENT_LAUNCH_PENDING_LABEL,
  isContentLaunchInFlight,
  resolveContentGenerationLaunchAction,
  resolveContentLaunchPendingLabel,
  shouldBlockContentLaunchSubmit,
  shouldClearContentLaunchPending,
  shouldRegenerateBodyOnLaunch,
} from './contentGenerationLaunch';

test('可见小节全部完成后，重新生成正文必须发 regenerate，不能因为还存在隐藏小节就改走继续生成', () => {
  const allVisibleDoneWithHiddenLeaves = {
    visibleCompletedCount: 8,
    visibleSectionCount: 8,
  };
  // 旧逻辑用 completedCount === leaves.length；隐藏小节会使 8 !== 10，误把重新生成打成 continue。
  assert.equal(shouldRegenerateBodyOnLaunch(allVisibleDoneWithHiddenLeaves), true);
  assert.equal(resolveContentGenerationLaunchAction(allVisibleDoneWithHiddenLeaves), 'regenerate');
  assert.notEqual(allVisibleDoneWithHiddenLeaves.visibleCompletedCount, 10);
});

test('内容矫正和补足字数有各自入口，不能占用重新生成正文', () => {
  assert.equal(shouldRegenerateBodyOnLaunch({
    visibleCompletedCount: 8,
    visibleSectionCount: 8,
    canRetryContentCorrection: true,
  }), false);
  assert.equal(shouldRegenerateBodyOnLaunch({
    visibleCompletedCount: 8,
    visibleSectionCount: 8,
    canRetryMinimumWords: true,
  }), false);
  assert.equal(resolveContentGenerationLaunchAction({
    visibleCompletedCount: 8,
    visibleSectionCount: 8,
    canRetryMinimumWords: true,
  }), 'retry_minimum_words');
});

test('可见小节尚未全部完成时，走开始或继续生成，而不是重新生成', () => {
  assert.equal(shouldRegenerateBodyOnLaunch({
    visibleCompletedCount: 0,
    visibleSectionCount: 8,
  }), false);
  assert.equal(resolveContentGenerationLaunchAction({
    visibleCompletedCount: 0,
    visibleSectionCount: 8,
  }), 'start');
  assert.equal(shouldRegenerateBodyOnLaunch({
    visibleCompletedCount: 3,
    visibleSectionCount: 8,
  }), false);
  assert.equal(resolveContentGenerationLaunchAction({
    visibleCompletedCount: 3,
    visibleSectionCount: 8,
  }), 'continue');
});

test('启动中立即显示正在启动，并在收到运行状态后恢复真正进度文案', () => {
  const pending = { launchPending: true, taskStatus: 'idle' as const };
  assert.equal(isContentLaunchInFlight(pending), true);
  assert.equal(shouldBlockContentLaunchSubmit(pending), true);
  assert.equal(resolveContentLaunchPendingLabel({ ...pending, fallbackLabel: '继续' }), CONTENT_LAUNCH_PENDING_LABEL);
  assert.match(CONTENT_LAUNCH_PENDING_DESCRIPTION, /正在启动正文生成任务/);
  assert.equal(isContentLaunchInFlight({ launchPending: true, taskStatus: 'running' }), false);
  assert.equal(resolveContentLaunchPendingLabel({ launchPending: true, taskStatus: 'running', fallbackLabel: '暂停' }), '暂停');
  assert.equal(shouldClearContentLaunchPending('running'), true);
  assert.equal(shouldClearContentLaunchPending('error'), true);
  assert.equal(shouldClearContentLaunchPending('paused'), false);
});

test('启动失败后必须回滚乐观状态，未成功时不能当成已经在填表', () => {
  assert.equal(shouldClearContentLaunchPending('error'), true);
  assert.equal(isContentLaunchInFlight({ launchPending: false, taskStatus: 'error' }), false);
  assert.equal(shouldBlockContentLaunchSubmit({ launchPending: false, taskStatus: 'error' }), false);
  assert.equal(shouldBlockContentLaunchSubmit({ launchPending: true, taskStatus: 'incomplete' }), true);
});
