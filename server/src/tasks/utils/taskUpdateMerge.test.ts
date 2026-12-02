import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeBackgroundTaskUpdate } from './taskUpdateMerge';

test('paused or pausing task is not overwritten back to running by a late writing update', () => {
  const paused = {
    status: 'paused',
    progress: 20,
    logs: ['正文生成已暂停在扩写阶段'],
    pause_requested: false,
    stats: { content: { phase: 'expanding', run_current: 21, run_total: 21, current_words: 800, minimum_words: 4000 } },
  };
  const stale = {
    status: 'running',
    progress: 71,
    logs: ['开始生成'],
    stats: { content: { phase: 'writing', run_current: 15, run_total: 21 } },
  };
  const merged = mergeBackgroundTaskUpdate(paused, stale, { pauseRequested: true });
  assert.equal(merged.status, 'paused');
  assert.equal(merged.stats.content.phase, 'expanding');
  assert.equal(merged.progress, 20);
  assert.equal(merged.stats.content.run_current, 21);

  const pausing = mergeBackgroundTaskUpdate({ ...paused, status: 'pausing' }, stale, { pauseRequested: true });
  assert.equal(pausing.status, 'pausing');
  assert.equal(pausing.stats.content.phase, 'expanding');
});

test('progress can drop when the phase changes, and paused progress is not inflated by Math.max', () => {
  const writing = {
    status: 'running',
    progress: 71,
    stats: { content: { phase: 'writing', run_current: 15, run_total: 21 } },
  };
  const expanding = mergeBackgroundTaskUpdate(writing, {
    status: 'running',
    progress: 20,
    stats: { content: { phase: 'expanding', current_words: 800, minimum_words: 4000 } },
  });
  assert.equal(expanding.stats.content.phase, 'expanding');
  assert.equal(expanding.progress, 20);

  const paused = mergeBackgroundTaskUpdate(expanding, {
    status: 'paused',
    progress: 20,
    stats: { content: { phase: 'expanding', current_words: 800, minimum_words: 4000 } },
  });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.progress, 20);
});

test('success task is not overwritten back to running by a late filling update', () => {
  const done = {
    status: 'success',
    progress: 100,
    logs: ['正文生成完成。'],
    pause_requested: false,
    stats: { content: { phase: 'done', run_current: 52, run_completed: 52, run_total: 52 } },
  };
  const stale = {
    status: 'running',
    progress: 100,
    logs: ['开始生成'],
    stats: { content: { phase: 'filling', run_current: 52, run_completed: 51, run_total: 52, run_current_title: '附件五' } },
  };
  const merged = mergeBackgroundTaskUpdate(done, stale);
  assert.equal(merged.status, 'success');
  assert.equal(merged.stats.content.phase, 'done');
  assert.equal(merged.progress, 100);
});
