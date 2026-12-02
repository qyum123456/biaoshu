export function unresolvedOfficialSlotsSummary(labels: string[] | null | undefined): string {
  const count = Array.isArray(labels) ? labels.length : 0;
  if (!count) return '';
  return `另有 ${count} 个栏位因缺少依据未自动填写，可在下方文档中手工补全`;
}
