import { useCallback, useEffect, useState } from 'react';
import { technicalPlanStorage } from '../services/technicalPlanStorage';
import type { TechnicalPlanState } from '../types';

const initialState: TechnicalPlanState = {
  workflowKind: 'technical-plan',
  step: 'document-analysis',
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
  bidSectionExtractionError: undefined,
  outlineMode: 'aligned',
  outlineExpansionMode: 'ai-complement',
  referenceKnowledgeDocumentIds: [],
  referenceKnowledgeItemIds: [],
  bidSectionExtractionTask: undefined,
  bidAnalysisTask: undefined,
  outlineGenerationTask: undefined,
  globalFactsTask: undefined,
  globalFacts: [],
  contentGenerationTask: undefined,
  contentGenerationSections: {},
  contentGenerationPlans: {},
  contentGenerationRuntime: undefined,
  outlineData: null,
};

export function useTechnicalPlanWorkflow() {
  const [state, setState] = useState<TechnicalPlanState>(initialState);
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const reload = useCallback(async () => {
    setLoadError(false);
    try {
      const cachedState = await technicalPlanStorage.load();
      if (cachedState) {
        const migratedStep = cachedState.step === 'global-facts' || cachedState.step === 'expand' ? 'content-edit' : cachedState.step;
        setState({ ...initialState, ...cachedState, step: migratedStep, outlineExpansionMode: cachedState.outlineExpansionMode || 'ai-complement' });
      }
      setHydrated(true);
    } catch (error) {
      setLoadError(true);
      throw error;
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    reload().catch((error) => {
      if (mounted) {
        console.warn('技术方案状态读取失败', error);
        setHydrated(false);
      }
    });
    return () => { mounted = false; };
  }, [reload]);

  return {
    hydrated,
    loadError,
    state,
    setState,
    reload,
  };
}
