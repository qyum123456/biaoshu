import type { TechnicalPlanState, TechnicalPlanStep } from '../types';

const validSteps: TechnicalPlanStep[] = [
  'document-analysis',
  'bid-analysis',
  'outline-generation',
  'global-facts',
  'content-edit',
  'expand',
];

function isTechnicalPlanState(state: TechnicalPlanState | null): state is TechnicalPlanState {
  return Boolean(state && validSteps.includes(state.step));
}

export const technicalPlanStorage = {
  async load(): Promise<TechnicalPlanState | null> {
    let state: TechnicalPlanState | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        state = await window.yibiao?.technicalPlan.loadState();
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 1200));
      }
    }
    if (!state) {
      throw lastError instanceof Error
        ? lastError
        : new Error('技术方案状态接口未返回项目数据');
    }

    if (!isTechnicalPlanState(state)) {
      throw new Error('技术方案状态包含无效的步骤，已阻止回退到空白首页');
    }

    return state;
  },
};
