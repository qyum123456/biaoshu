import assert from 'node:assert/strict';
import test from 'node:test';
import { runGlobalFactsGenerationTask } from './global-facts-generation';

test('全局事实生成不读取参考知识库', async () => {
  let state: Record<string, any> = {
    workflowKind: 'technical-plan',
    projectOverview: '项目名称：测试项目\n服务期限：二年。',
    outlineData: { outline: [{ id: 'root', title: '技术方案', children: [] }] },
    bidAnalysisTasks: {},
    referenceKnowledgeDocumentIds: ['knowledge-doc-1'],
    referenceKnowledgeItemIds: ['knowledge-item-1'],
  };
  let knowledgeRead = false;
  const requests: Array<Record<string, any>> = [];
  let task: Record<string, any> = { status: 'running', progress: 0, logs: [] };

  await runGlobalFactsGenerationTask({
    projectId: 1,
    payload: {},
    previousState: state,
    prisma: {} as any,
    agentService: undefined,
    config: {},
    taskControl: { isPauseRequested: () => false } as any,
    aiService: {
      getConfig: () => ({ context_length_limit: 100000 }),
      collectJsonResponse: async (request: Record<string, any>) => {
        requests.push(request);
        return { groups: [{ id: 'term', title: '服务期限', content: '- 服务期限：二年。' }] };
      },
    } as any,
    knowledgeBaseService: {
      readItems: async () => {
        knowledgeRead = true;
        throw new Error('全局事实不应读取知识库');
      },
    },
    workspaceStore: {
      loadTechnicalPlan: async () => state,
      updateTechnicalPlan: async (patch: Record<string, any>) => (state = { ...state, ...patch }),
      readTenderMarkdown: async () => '项目名称：测试项目\n服务期限：二年。',
    },
    updateTask: async (patch: Record<string, any>) => (task = { ...task, ...patch }),
  } as any);

  assert.equal(knowledgeRead, false);
  assert.equal(task.status, 'success');
  assert.equal(state.globalFacts[0].title, '服务期限');
  assert.ok(requests.length >= 2);
  assert.ok(requests.every((request) => !request.messages.some((message: any) => String(message.content).includes('参考知识库'))));
  assert.ok((task.logs as string[]).every((log) => !log.includes('知识库')));
});
