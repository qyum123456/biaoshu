// 招标解析任务目录（DB 驱动）：从 /prompts?runnerKey=bid-analysis 派生前端展示用的任务列表。
// 替代旧的同源镜像 services/bidAnalysisWorkflow.ts——前端只读元数据(id/label/description/required/output/groupName)，
// 提示词正文由后端 runner 从 DB 读取。enabled 优先：禁用项与系统提示词不进目录。
import { useMemo } from 'react';
import { usePromptCatalog } from '../../prompt-management/api/prompts';
import { buildVisibleBidAnalysisCatalog } from '../../../../../shared/bidAnalysisPolicy.mjs';

export interface BidAnalysisCatalogTask {
  id: string;        // = PromptCatalogItem.itemKey（与 runner selected_task_ids 对齐）
  label: string;
  description: string;
  required: boolean;
  output: 'markdown' | 'json';
  groupName: string;
  sortOrder: number;
}

export function useBidAnalysisCatalog() {
  const query = usePromptCatalog('bid-analysis');
  const tasks = useMemo<BidAnalysisCatalogTask[]>(() => {
    const items = (query.data ?? []).filter((it) => it.enabled && !it.isSystem);
    const fallbackItems: BidAnalysisCatalogTask[] = [
      {
        id: 'responseFormatRules',
        label: '标书格式规范（自动）',
        description: '从同一份文件中提取可自动应用到 Word 的纸张、页边距、字体、字号和行距规则。',
        required: false,
        output: 'json',
        groupName: '采购与响应',
        sortOrder: 6,
      },
      {
        id: 'fixedBidDocumentFormat',
        label: '投标文件格式',
        description: '提取投标文件组成、章节顺序、附件模板、表格字段、占位符和填写说明。',
        required: true,
        output: 'json',
        groupName: '采购与响应',
        sortOrder: 7,
      },
    ];
    const existingIds = new Set(items.map((item) => item.itemKey));
    const rawTasks = items
      .map((it) => ({
        id: it.itemKey,
        label: it.label,
        description: it.description,
        required: it.required,
        output: it.output as BidAnalysisCatalogTask['output'],
        groupName: it.groupName,
        sortOrder: it.sortOrder,
      }))
      .concat(fallbackItems.filter((item) => !existingIds.has(item.id)));
    return buildVisibleBidAnalysisCatalog(rawTasks);
  }, [query.data]);
  const underlyingIds = useMemo(() => {
    const items = (query.data ?? []).filter((it) => it.enabled && !it.isSystem).map((it) => it.itemKey);
    for (const id of ['responseFormatRules', 'fixedBidDocumentFormat', 'priceScoring', 'technicalRequirements', 'qualificationReview', 'complianceCheck', 'projectInfo']) {
      if (!items.includes(id)) items.push(id);
    }
    return items;
  }, [query.data]);
  return { tasks, underlyingIds, isLoading: query.isLoading };
}
