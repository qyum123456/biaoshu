import assert from 'node:assert/strict';
import test from 'node:test';
import type { TechnicalPlanState } from '../types';
import {
  contentPhaseRank,
  hasRunningTechnicalPlanTask,
  isPolledTaskFresher,
  mergeContentSections,
  mergeIncomingBackgroundTask,
  mergePolledTechnicalPlanState,
  shouldSkipStalePoll,
  trimTaskLogs,
} from './progressFallback';
import type { BackgroundTaskState } from '../types';

function task(overrides: Partial<BackgroundTaskState> = {}): BackgroundTaskState {
  return {
    task_id: 'task-1',
    type: 'content-generation',
    status: 'running',
    progress: 40,
    logs: ['start'],
    started_at: '2026-11-23T02:00:00.000Z',
    updated_at: '2026-11-23T02:01:00.000Z',
    ...overrides,
  };
}

function state(overrides: Partial<TechnicalPlanState> = {}): TechnicalPlanState {
  return {
    workflowKind: 'technical-plan',
    step: 'content-edit',
    tenderFile: null,
    tenderFiles: [],
    originalPlanFile: null,
    projectOverview: '',
    techRequirements: '',
    bidAnalysisMode: 'key',
    bidAnalysisSelectedTaskIds: [],
    bidAnalysisTasks: {},
    bidAnalysisProgress: 0,
    bidSectionMode: 'single',
    bidSections: [],
    bidSectionExtractionStatus: 'idle',
    outlineMode: 'aligned',
    outlineExpansionMode: 'ai-complement',
    referenceKnowledgeDocumentIds: [],
    referenceKnowledgeItemIds: [],
    globalFacts: [],
    contentGenerationSections: {},
    contentGenerationPlans: {},
    outlineData: null,
    ...overrides,
  };
}

test('running 或 pausing 时需要兜底刷新，paused/success 则停止', () => {
  assert.equal(hasRunningTechnicalPlanTask(state({ contentGenerationTask: task({ status: 'running' }) })), true);
  assert.equal(hasRunningTechnicalPlanTask(state({ outlineGenerationTask: task({ type: 'outline-generation', status: 'pausing' }) })), true);
  assert.equal(hasRunningTechnicalPlanTask(state({ contentGenerationTask: task({ status: 'paused' }) })), false);
  assert.equal(hasRunningTechnicalPlanTask(state({ contentGenerationTask: task({ status: 'success' }) })), false);
  assert.equal(hasRunningTechnicalPlanTask(state()), false);
});

test('轮询开始后若已有更新的 SSE 事件则丢弃', () => {
  assert.equal(shouldSkipStalePoll(1000, 999), false);
  assert.equal(shouldSkipStalePoll(1000, 1000), true);
  assert.equal(shouldSkipStalePoll(1000, 1500), true);
});

test('只接受更新的任务快照，相同快照视为无需更新', () => {
  const current = task({ progress: 40, updated_at: '2026-11-23T02:01:00.000Z' });
  assert.equal(isPolledTaskFresher(task({ progress: 40, updated_at: '2026-11-23T02:00:30.000Z' }), current), false);
  assert.equal(isPolledTaskFresher(task({ progress: 55, updated_at: '2026-11-23T02:01:00.000Z' }), current), true);
  assert.equal(isPolledTaskFresher(task({ progress: 40, status: 'pausing', updated_at: '2026-11-23T02:01:00.000Z' }), current), true);
  assert.equal(isPolledTaskFresher(current, current), false);
});

test('合并时用内存中的活动任务覆盖更旧的 loadState，且不回退更新的 SSE 进度', () => {
  const current = state({
    step: 'content-edit',
    contentGenerationTask: task({ progress: 70, updated_at: '2026-11-23T02:02:00.000Z', logs: ['sse'] }),
    contentGenerationSections: {
      s1: { id: 's1', title: '一', status: 'success', content: 'from-sse', updated_at: '2026-11-23T02:02:00.000Z' },
    },
  });
  const loaded = state({
    step: 'document-analysis',
    workflowKind: 'existing-plan-expansion',
    contentGenerationTask: task({ progress: 40, updated_at: '2026-11-23T02:01:00.000Z', logs: ['db'] }),
    contentGenerationSections: {
      s1: { id: 's1', title: '一', status: 'running', content: 'old', updated_at: '2026-11-23T02:01:00.000Z' },
      s2: { id: 's2', title: '二', status: 'running', content: '', updated_at: '2026-11-23T02:01:30.000Z' },
    },
  });
  const active = [task({ progress: 80, updated_at: '2026-11-23T02:03:00.000Z', logs: ['mem', 'more'] })];

  const skipped = mergePolledTechnicalPlanState(current, loaded, active, { pollStartedAt: 1000, lastSseAt: 1000 });
  assert.equal(skipped, current);

  const merged = mergePolledTechnicalPlanState(current, loaded, active, { pollStartedAt: 2000, lastSseAt: 1000 });
  assert.equal(merged.step, 'content-edit');
  assert.equal(merged.workflowKind, 'technical-plan');
  assert.equal(merged.contentGenerationTask?.progress, 80);
  assert.equal(merged.contentGenerationTask?.updated_at, '2026-11-23T02:03:00.000Z');
  assert.equal(merged.contentGenerationSections.s1.content, 'from-sse');
  assert.equal(merged.contentGenerationSections.s1.status, 'success');
  assert.equal(merged.contentGenerationSections.s2.status, 'running');
});

test('没有更新时返回原对象引用', () => {
  const current = state({ contentGenerationTask: task({ progress: 50 }) });
  const result = mergePolledTechnicalPlanState(
    current,
    state({ contentGenerationTask: task({ progress: 40, updated_at: '2026-11-23T02:00:00.000Z' }) }),
    [],
    { pollStartedAt: 2000, lastSseAt: 1000 },
  );
  assert.equal(result, current);
});

test('小节合并不会用更旧或更短的内容回退已成功的章节', () => {
  const current = {
    s1: { id: 's1', title: '一', status: 'success' as const, content: 'long-enough', updated_at: '2026-11-23T02:02:00.000Z' },
  };
  const merged = mergeContentSections(current, {
    s1: { id: 's1', title: '一', status: 'running', content: 'short', updated_at: '2026-11-23T02:01:00.000Z' },
  });
  assert.equal(merged, current);
});

test('超长日志会被裁到最近 80 条', () => {
  const logs = Array.from({ length: 100 }, (_, index) => `log-${index}`);
  const trimmed = trimTaskLogs(task({ logs }));
  assert.equal(trimmed?.logs.length, 80);
  assert.equal(trimmed?.logs[0], 'log-20');
  assert.equal(trimmed?.logs[79], 'log-99');
});

test('扩写阶段即使小节进度仍是 100%，当前字数或阶段变化也会刷新', () => {
  const current = task({
    progress: 100,
    updated_at: '2026-11-23T02:01:00.000Z',
    stats: { content: { phase: 'expanding', current_words: 121, minimum_words: 30000 } },
  });
  assert.equal(isPolledTaskFresher(task({
    progress: 100,
    updated_at: '2026-11-23T02:01:00.000Z',
    stats: { content: { phase: 'expanding', current_words: 1500, minimum_words: 30000 } },
  }), current), true);
  assert.equal(isPolledTaskFresher(task({
    progress: 100,
    updated_at: '2026-11-23T02:01:00.000Z',
    stats: { content: { phase: 'expanding', current_words: 121, minimum_words: 30000 } },
  }), current), false);
});

test('同一时间戳下已进入矫正的任务不会被更早的扩写阶段快照回退', () => {
  const current = task({
    progress: 100,
    updated_at: '2026-11-23T02:01:00.000Z',
    stats: { content: { phase: 'auditing', current_words: 3000, minimum_words: 3000 } },
  });
  assert.equal(isPolledTaskFresher(task({
    progress: 100,
    updated_at: '2026-11-23T02:01:00.000Z',
    stats: { content: { phase: 'expanding', current_words: 2980, minimum_words: 3000 } },
  }), current), false);
  assert.equal(isPolledTaskFresher(task({
    progress: 100,
    updated_at: '2026-11-23T02:01:00.000Z',
    stats: { content: { phase: 'table-cleaning', current_words: 3000, minimum_words: 3000 } },
  }), current), true);
  assert.ok(contentPhaseRank('auditing') > contentPhaseRank('expanding'));
});

test('已成功的任务不能被迟到的 running 填空进度覆盖', () => {
  const done = task({
    status: 'success',
    progress: 100,
    updated_at: '2026-11-30T09:33:34.000Z',
    stats: { content: { phase: 'done', run_current: 52, run_completed: 52, run_total: 52 } },
  });
  const stale = task({
    status: 'running',
    progress: 100,
    updated_at: '2026-11-30T09:33:35.000Z',
    stats: { content: { phase: 'filling', run_current: 52, run_completed: 51, run_total: 52, run_current_title: '附件五' } },
  });
  assert.equal(isPolledTaskFresher(stale, done), false);
  const merged = mergeIncomingBackgroundTask(done, stale);
  assert.equal(merged?.status, 'success');
  assert.equal((merged?.stats as { content?: { phase?: string } } | undefined)?.content?.phase, 'done');

  const loaded = state({ contentGenerationTask: done, contentGenerationSections: {
    a: { id: 'a', title: '附件五', status: 'success', content: '声明', updated_at: '2026-11-30T09:33:34.000Z' },
  } });
  const prev = state({ contentGenerationTask: done, contentGenerationSections: loaded.contentGenerationSections });
  const next = mergePolledTechnicalPlanState(prev, loaded, [stale], { pollStartedAt: 2000, lastSseAt: 1000 });
  assert.equal(next.contentGenerationTask?.status, 'success');
});
