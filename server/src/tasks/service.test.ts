import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskService } from './service';
import { getAiService } from '../ai/service';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('旧任务结束后不会清除或覆盖已继续的新正文任务', async () => {
  let state: Record<string, unknown> = {};
  const paused = deferred();
  const finishOld = deferred();
  const finishNew = deferred();
  const oldCleaned = deferred();
  let runnerCount = 0;
  let oldUpdate: ((patch: any) => Promise<unknown>) | undefined;
  let oldIsCurrent: (() => boolean) | undefined;
  const service = new TaskService({
    prisma: {
      project: { findUnique: async () => ({ ownerId: 1, status: 'active' }), update: async () => ({}) },
      appConfig: { upsert: async () => ({ data: {} }) },
      userConfig: { upsert: async () => ({ data: {} }) },
    },
    technicalPlanStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (_projectId: number, patch: Record<string, unknown>) => (state = { ...state, ...patch }),
    },
    aiService: { resumeQueueScope: () => oldCleaned.resolve() },
  } as any);
  service.registerRunner('content-generation', async (ctx) => {
    runnerCount++;
    if (runnerCount === 1) {
      oldUpdate = ctx.updateTask;
      oldIsCurrent = ctx.taskControl.isCurrent;
      await ctx.updateTask({ status: 'paused' }, true);
      paused.resolve();
      await finishOld.promise;
    } else {
      await finishNew.promise;
    }
  });
  await service.startContentGeneration(1);
  await paused.promise;
  const resumed = await service.startContentGeneration(1, { resume: true });
  assert.equal(oldIsCurrent!(), false, '旧 runner 不能再覆盖新任务状态');
  await oldUpdate!({ status: 'running' });
  finishOld.resolve();
  await oldCleaned.promise;
  try {
    const pausing = await service.pauseContentGeneration(1);
    assert.equal(pausing.task_id, resumed.task_id);
    assert.equal(pausing.status, 'pausing');
    assert.equal(runnerCount, 2);
  } finally {
    finishNew.resolve();
  }
});

test('恢复检查等待数据库期间启动的新任务不会被误判为中断', async () => {
  const loaded = deferred<Record<string, unknown>>();
  let updates = 0;
  const service = new TaskService({
    technicalPlanStore: {
      loadTechnicalPlan: () => loaded.promise,
      updateTechnicalPlan: async () => { updates++; return {}; },
    },
  } as any);
  const internal = service as unknown as {
    recoverInterruptedContentGenerationTask(id: number): Promise<void>;
    projectState(id: number): { activeTasks: Map<string, unknown> };
  };
  const recovery = internal.recoverInterruptedContentGenerationTask(1);
  internal.projectState(1).activeTasks.set('content-generation', { task_id: 'new', status: 'running' });
  loaded.resolve({ contentGenerationTask: { task_id: 'old', status: 'running' } });
  await recovery;
  assert.equal(updates, 0);
});

test('刚启动的正文任务不会被 active tasks 恢复逻辑立即改成暂停', async () => {
  const updatedAt = new Date().toISOString();
  let updates = 0;
  const service = new TaskService({
    prisma: {
      technicalPlanTask: {
        findMany: async () => [{ type: 'content-generation', status: 'running', error: null, updatedAt }],
      },
    },
    technicalPlanStore: {
      loadTechnicalPlan: async () => ({ contentGenerationTask: { status: 'running', updated_at: updatedAt } }),
      updateTechnicalPlan: async () => { updates += 1; return {}; },
    },
    rejectionCheckStore: { loadRejectionCheck: async () => ({}) },
    duplicateCheckStore: { loadDuplicateCheck: async () => ({}) },
    responseDeviationStore: { loadResponseDeviation: async () => ({}) },
  } as any);

  await service.getActiveTasks(1);
  assert.equal(updates, 0);
});

test('暂停接口对数据库残留的正文任务幂等返回暂停状态', async () => {
  let state: Record<string, any> = {
    contentGenerationTask: {
      task_id: 'stale-content-task',
      type: 'content-generation',
      status: 'running',
      progress: 40,
      logs: [],
      started_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      pause_requested: false,
    },
  };
  const service = new TaskService({
    prisma: {},
    technicalPlanStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (_projectId: number, patch: Record<string, unknown>) => (state = { ...state, ...patch }),
    },
    rejectionCheckStore: { loadRejectionCheck: async () => ({}) },
    duplicateCheckStore: { loadDuplicateCheck: async () => ({}) },
    responseDeviationStore: { loadResponseDeviation: async () => ({}) },
  } as any);

  const result = await service.pauseContentGeneration(1);
  assert.equal(result.status, 'paused');
  assert.equal(state.contentGenerationTask.status, 'paused');
  assert.deepEqual(await service.pauseContentGeneration(1), result);
});

for (const status of ['paused', 'success', 'error'] as const) {
  test(`暂停接口返回已有的 ${status} 状态，不把页面延迟当作冲突`, async () => {
    const task = { task_id: 'finished', type: 'content-generation', status };
    const service = new TaskService({
      technicalPlanStore: { loadTechnicalPlan: async () => ({ contentGenerationTask: task }) },
    } as any);
    assert.deepEqual(await service.pauseContentGeneration(1), task);
  });
}

test('正文任务所有 AI 调用都进入任务自己的暂停队列', async () => {
  let state: Record<string, unknown> = {};
  const checked = deferred();
  const aiService = getAiService();
  const service = new TaskService({
    prisma: {
      project: { findUnique: async () => ({ ownerId: 1, status: 'active' }) },
      appConfig: { upsert: async () => ({ data: {} }) },
      userConfig: { upsert: async () => ({ data: {} }) },
    },
    technicalPlanStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (_id: number, patch: Record<string, unknown>) => (state = { ...state, ...patch }),
    },
    aiService,
  } as any);
  let failure: unknown;
  service.registerRunner('content-generation', async (ctx) => {
    const scope = ctx.taskControl.queueScopeId!;
    aiService.pauseQueueScope(scope);
    try {
      for (const method of ['chat', 'requestJson', 'collectJsonResponse', 'parseJsonResponseContent'] as const) {
        await assert.rejects(
          () => ctx.aiService[method]({ messages: [] } as any, ''),
          (error: any) => error.code === 'AI_QUEUE_SCOPE_PAUSED',
          `${method} 必须被任务暂停队列拦截`,
        );
      }
    } catch (error) {
      failure = error;
    } finally {
      aiService.resumeQueueScope(scope);
      await ctx.updateTask({ status: 'paused' }, true);
      checked.resolve();
    }
  });
  await service.startContentGeneration(1);
  await checked.promise;
  if (failure) throw failure;
});

test('任务准备阶段失败时会持久化失败并释放活动锁', async () => {
  let state: Record<string, unknown> = {};
  let projectAvailable = false;
  const service = new TaskService({
    prisma: {
      project: {
        findUnique: async () => projectAvailable ? { ownerId: 1, status: 'active' } : null,
        update: async () => ({}),
      },
      appConfig: { findUnique: async () => ({ data: {} }) },
      userConfig: { findUnique: async () => null },
    },
    technicalPlanStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (_projectId: number, patch: Record<string, unknown>) => (state = { ...state, ...patch }),
    },
    aiService: { resumeQueueScope: () => undefined },
  } as any);
  service.registerRunner('global-facts-generation', async () => {
    throw new Error('runner should not start when project lookup fails');
  });

  await assert.rejects(service.startGlobalFactsGeneration(1), /项目不存在/);
  assert.equal((state.globalFactsTask as { status: string }).status, 'error');
  const projectState = (service as unknown as { projects: Map<number, { activeTasks: Map<string, unknown> }> }).projects.get(1);
  assert.equal(projectState?.activeTasks.has('global-facts-generation'), false);
});

test('暂停正文后允许重新解析全局事实，并重置依赖旧事实的正文进度', async () => {
  let state: Record<string, any> = {
    globalFacts: [{ id: 'old', title: '旧事实', content: '旧事实内容' }],
    contentGenerationTask: { task_id: 'paused-content', type: 'content-generation', status: 'paused' },
    contentGenerationSections: { section: { status: 'success', content: '旧正文' } },
    contentGenerationPlans: { section: {} },
    contentGenerationRuntime: { phase: 'generating' },
  };
  const finished = deferred();
  const paused = deferred();
  const finishOld = deferred();
  const oldFinished = deferred();
  let oldIsCurrent!: () => boolean;
  const service = new TaskService({
    prisma: {
      project: { findUnique: async () => ({ ownerId: 1, status: 'active' }) },
      appConfig: { upsert: async () => ({ data: {} }) },
      userConfig: { upsert: async () => ({ data: {} }) },
    },
    technicalPlanStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (_id: number, patch: Record<string, unknown>) => (state = { ...state, ...patch }),
    },
    aiService: {},
  } as any);
  service.registerRunner('content-generation', async (ctx) => {
    oldIsCurrent = ctx.taskControl.isCurrent;
    await ctx.updateTask({ status: 'paused' }, true);
    paused.resolve();
    await finishOld.promise;
    await ctx.updateTask({ status: 'running' }, true);
    oldFinished.resolve();
  });
  service.registerRunner('global-facts-generation', async (ctx) => {
    await ctx.updateTask({ status: 'success' }, true);
    finished.resolve();
  });
  await service.startContentGeneration(1, { resume: true });
  await paused.promise;
  try {
    const started = await service.startGlobalFactsGeneration(1);
    assert.equal(started.type, 'global-facts-generation');
    await finished.promise;
    assert.equal(oldIsCurrent(), false, '旧正文任务必须失去写入权');
  } finally {
    finishOld.resolve();
    await oldFinished.promise;
  }
  assert.equal(state.contentGenerationTask, undefined);
  assert.deepEqual(state.contentGenerationSections, {});
  assert.deepEqual(state.contentGenerationPlans, {});
  assert.equal(state.contentGenerationRuntime, undefined);
});

for (const status of ['running', 'pausing'] as const) {
  test(`正文 ${status} 时仍禁止重新解析全局事实，避免写入相互覆盖`, async () => {
    const contentTask = { task_id: 'active-content', type: 'content-generation', status };
    const state = { contentGenerationTask: contentTask, globalFacts: ['unchanged'] };
    let updates = 0;
    const service = new TaskService({
      technicalPlanStore: {
        loadTechnicalPlan: async () => state,
        updateTechnicalPlan: async () => { updates++; return state; },
      },
    } as any);
    service.registerRunner('global-facts-generation', async () => { throw new Error('不应启动'); });
    const internal = service as any;
    internal.projectState(1).activeTasks.set('content-generation', contentTask);
    await assert.rejects(service.startGlobalFactsGeneration(1), /正文生成/);
    assert.equal(updates, 0);
    assert.deepEqual(state.globalFacts, ['unchanged']);
  });
}

test('正文启动接口只写任务字段并立刻返回，不阻塞全量 loadTechnicalPlan', async () => {
  const loaded = deferred<Record<string, unknown>>();
  let loadCalls = 0;
  let updateCalls = 0;
  let persistTaskCalls = 0;
  let runnerStarted = false;
  const started = deferred();
  let state: Record<string, unknown> = {};
  const service = new TaskService({
    prisma: {
      project: { findUnique: async () => ({ ownerId: 1, status: 'active' }), update: async () => ({}) },
      appConfig: { upsert: async () => ({ data: {} }) },
      userConfig: { upsert: async () => ({ data: {} }) },
      technicalPlanTask: {
        findFirst: async () => null,
      },
    },
    technicalPlanStore: {
      loadTechnicalPlan: async () => {
        loadCalls += 1;
        return loaded.promise;
      },
      updateTechnicalPlan: async (_id: number, patch: Record<string, unknown>) => {
        updateCalls += 1;
        state = { ...state, ...patch };
        return state;
      },
      persistTechnicalPlanTask: async (_id: number, field: string, task: Record<string, unknown>) => {
        persistTaskCalls += 1;
        state = { ...state, [field]: task };
        return { [field]: task };
      },
    },
  } as any);
  service.registerRunner('content-generation', async (ctx) => {
    runnerStarted = true;
    started.resolve();
    await ctx.updateTask({ status: 'success' }, true);
  });

  const task = await service.startContentGeneration(1);
  assert.equal(task.status, 'running');
  assert.ok(task.task_id);
  assert.equal(persistTaskCalls, 1);
  assert.equal(updateCalls, 0, '启动返回前不得走会全量回读的 updateTechnicalPlan');
  assert.equal(runnerStarted, false, '全量计划尚未就绪时不能假装 runner 已开始填表');

  loaded.resolve({ outlineData: { outline: [] } });
  await started.promise;
  assert.equal(runnerStarted, true);
  assert.ok(loadCalls >= 1);
  assert.equal(updateCalls, 0);
});
