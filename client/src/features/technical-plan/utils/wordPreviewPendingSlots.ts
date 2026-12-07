export function unresolvedOfficialSlotsSummary(labels: string[] | null | undefined): string {
  const count = Array.isArray(labels) ? labels.length : 0;
  if (!count) return '';
  return `另有 ${count} 个栏位因缺少依据未自动填写，可在下方文档中手工补全`;
}

export type WordPreviewTaskStatus = string | null | undefined;

/** Block preview/export only while a content task is actively running or pausing. */
export function isWordPreviewBlockedByGeneration(status: WordPreviewTaskStatus): boolean {
  return status === 'running' || status === 'pausing';
}

export function canUseWordPreviewOrExport(params: {
  hasOutline: boolean;
  taskStatus?: WordPreviewTaskStatus;
  isExporting?: boolean;
}): boolean {
  if (!params.hasOutline || params.isExporting) return false;
  return !isWordPreviewBlockedByGeneration(params.taskStatus);
}

export function wordPreviewOrExportTooltip(params: {
  kind: 'preview' | 'export';
  taskStatus?: WordPreviewTaskStatus;
  isExporting?: boolean;
  inventoryIncomplete?: boolean;
  hasGeneratedContent?: boolean;
}): string {
  const verb = params.kind === 'preview' ? '预览' : '导出';
  if (isWordPreviewBlockedByGeneration(params.taskStatus)) {
    return `正文生成或暂停处理中，完成暂停后再${verb}`;
  }
  if (params.isExporting) return 'Word 正在导出，请稍候';
  if (params.taskStatus === 'paused') return `正文生成已暂停，可${verb}当前已完成内容`;
  if (params.inventoryIncomplete) return `正文尚未全部完成，可${verb}当前已完成内容`;
  if (params.hasGeneratedContent) {
    return params.kind === 'preview'
      ? '预览即将导出的官方格式 Word，可编辑空白后保存再导出'
      : '若已保存 Word 预览，将导出该预览稿；否则按最新正文编译导出';
  }
  return params.kind === 'preview' ? '可先预览空目录文档，建议先生成正文' : '可导出空目录文档，建议先生成正文';
}

export function isIncompleteContentExportWarning(value: unknown): boolean {
  return String(value || '').includes('请勿视为整份已完成');
}

export function splitExportWarnings(warnings: string[] | null | undefined): {
  incompleteWarnings: string[];
  otherWarnings: string[];
} {
  const list = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
  return {
    incompleteWarnings: list.filter((warning) => isIncompleteContentExportWarning(warning)),
    otherWarnings: list.filter((warning) => !isIncompleteContentExportWarning(warning)),
  };
}
