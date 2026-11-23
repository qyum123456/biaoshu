export interface ConfirmationCheck { canConfirm: boolean; blockers: string[]; }
function record(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
export function getConfirmationCheck(snapshot: unknown): ConfirmationCheck {
  const ir = record(snapshot); if (!ir) return { canConfirm: false, blockers: ['结构数据不是有效对象。'] };
  const blockers: string[] = []; const policy = record(ir.outputPolicy); const parts = Array.isArray(ir.parts) ? ir.parts : []; const nodes = Array.isArray(ir.nodes) ? ir.nodes : []; const outputs = Array.isArray(policy?.outputs) ? policy.outputs : [];
  if (!parts.length) blockers.push('尚未识别或添加投标文件组成部分。'); if (!nodes.length) blockers.push('尚未识别或添加文档章节节点。'); if (!outputs.length) blockers.push('尚未确定至少一个递交输出文件。'); if (!policy || policy.outputMode === 'pending_review') blockers.push('递交文件的拆分方式尚未确认。');
  for (const question of Array.isArray(policy?.unresolved) ? policy.unresolved : []) if (typeof question === 'string' && question.trim()) blockers.push(question.trim());
  for (const value of Array.isArray(ir.unresolvedItems) ? ir.unresolvedItems : []) { const item = record(value); if (item?.severity === 'error' && item.resolved !== true) blockers.push(typeof item.message === 'string' && item.message.trim() ? item.message.trim() : '存在未解决的重点审核事项。'); }
  const provenance = record(ir.provenance) || {};
  const sourceFiles = Array.isArray(provenance.sourceFiles) ? provenance.sourceFiles.map(record).filter((item): item is Record<string, unknown> => Boolean(item)) : [];
  const docxSources = sourceFiles.filter(source => typeof source.sourceFileHash === 'string' && source.sourceFileHash);
  if (docxSources.length) {
    const scope = record(provenance.templateScope);
    const scopeSource = docxSources.some(source => source.sourceId === scope?.sourceId && source.sourceFileHash === scope?.sourceFileHash);
    const wholeTemplateLocked = docxSources.length === 1 && !scope;
    if (!wholeTemplateLocked && (!scopeSource || !scope?.startBlockId || !scope?.endBlockId || !Number.isInteger(scope.startBlockIndex) || !Number.isInteger(scope.endBlockIndex) || Number(scope.startBlockIndex) > Number(scope.endBlockIndex))) blockers.push('请选择原始 Word 中投标文件格式的起止位置。');
    const hashes = new Set(docxSources.map(source => String(source.sourceFileHash)));
    const fields = Array.isArray(ir.fields) ? ir.fields.map(record).filter((item): item is Record<string, unknown> => Boolean(item)) : [];
    for (const field of fields) {
      const hasValue = field.value != null && String(field.value).trim() !== '';
      const candidates = Array.isArray(field.candidates) ? field.candidates.map(record).filter((item): item is Record<string, unknown> => Boolean(item)) : [];
      const hasSelectedValue = typeof field.selectedCandidateId === 'string' && candidates.some(item => item.candidateId === field.selectedCandidateId);
      if (field.required === true && !['signature', 'seal'].includes(String(field.dataType)) && !hasValue && !hasSelectedValue) blockers.push(`必填字段“${String(field.label || '未命名字段')}”尚未填写。`);
      if ((hasValue || hasSelectedValue) && !validTemplateAnchor(field.templateAnchor, hashes)) blockers.push(`字段“${String(field.label || '未命名字段')}”尚未绑定原 Word 填写位置。`);
    }
    for (const nodeValue of nodes) {
      const node = record(nodeValue);
      if (node?.type === 'generated_content' && node.requirement && record(node.requirement)?.required === true) {
        if (!validTemplateAnchor(node.templateAnchor, hashes) || record(node.templateAnchor)?.mode !== 'after') {
          blockers.push(`正文节点“${String(node.name || '未命名章节')}”尚未绑定原 Word 正文插入位置。`);
        }
      }
    }
  }
  const unique = [...new Set(blockers)]; return { canConfirm: unique.length === 0, blockers: unique };
}

function validTemplateAnchor(value: unknown, sourceHashes: Set<string>): boolean {
  const anchor = record(value);
  return Boolean(anchor && typeof anchor.id === 'string' && ['paragraph', 'table-cell'].includes(String(anchor.kind))
    && typeof anchor.sourceFileHash === 'string' && sourceHashes.has(anchor.sourceFileHash)
    && typeof anchor.expectedText === 'string' && Number.isInteger(anchor.bodyBlockIndex)
    && (anchor.mode === undefined || anchor.mode === 'replace' || anchor.mode === 'after'));
}
