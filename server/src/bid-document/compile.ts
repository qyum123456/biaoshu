import { createHash } from 'node:crypto';
import { compileAnchoredDocx, inspectDocxTemplate, type DocxTemplateFill, type DocxTemplateScope } from './docxCompiler';
import type { BidDocumentIR, BidDocumentNode, TemplateAnchor } from './types';

export interface CompiledBidDocument {
  buffer: Buffer;
  filledCount: number;
}

function selectedValue(value: unknown): string {
  return value == null ? '' : typeof value === 'string' ? value : String(value);
}

function outlineContents(items: unknown): Map<string, string> {
  const result = new Map<string, string>();
  const visit = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const raw of rows) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as Record<string, unknown>;
      if (typeof row.id === 'string') result.set(row.id, selectedValue(row.content));
      visit(row.children);
    }
  };
  visit(items);
  return result;
}

function assertAnchor(anchor: TemplateAnchor | undefined, hash: string, label: string): TemplateAnchor {
  if (!anchor) throw new Error(`尚未为“${label}”绑定原始 Word 填写位置`);
  if (anchor.sourceFileHash !== hash) throw new Error(`“${label}”绑定的位置来自另一份 Word 模板，请重新选择`);
  return anchor;
}

function getFieldValue(field: BidDocumentIR['fields'][number]): string {
  if (field.reviewStatus !== 'confirmed') return '';
  if (field.selectedCandidateId) {
    const candidate = field.candidates.find(item => String(item.candidateId) === field.selectedCandidateId);
    if (candidate) return selectedValue(candidate.value ?? candidate.displayValue);
  }
  return selectedValue(field.value);
}

export function compileBidDocumentTemplate(args: {
  ir: BidDocumentIR;
  sourceFile: Buffer;
  outline?: unknown;
}): CompiledBidDocument {
  const { ir, sourceFile } = args;
  if (!['draft', 'pending_review', 'confirmed'].includes(ir.status)) throw new Error('当前投标文件结构状态不支持 Word 导出');
  let rawScope = ir.provenance.templateScope;
  const autoWholeTemplate = !rawScope;
  const sources = (ir.provenance.sourceFiles || []).filter(file => file.sourceFileHash);
  const scopeSourceId = rawScope?.sourceId;
  const source = scopeSourceId
    ? sources.find(file => file.sourceId === scopeSourceId)
    : sources.length === 1 ? sources[0] : undefined;
  const templateHash = source?.sourceFileHash;
  const actualHash = createHash('sha256').update(sourceFile).digest('hex');
  if (!rawScope && sources.length === 1 && source?.sourceId && templateHash) {
    const bodyBlockIds = inspectDocxTemplate(sourceFile).bodyBlockIds;
    if (bodyBlockIds.length > 0) {
      rawScope = {
        sourceId: source.sourceId,
        sourceFileHash: templateHash,
        startBlockId: bodyBlockIds[0],
        endBlockId: bodyBlockIds[bodyBlockIds.length - 1],
        startBlockIndex: 0,
        endBlockIndex: bodyBlockIds.length - 1,
      };
    }
  }
  if (!source?.sourceId || !templateHash || templateHash !== actualHash) {
    throw new Error('原始 Word 文件与已确认结构版本不一致，请重新解析并确认结构');
  }
  if (!rawScope || rawScope.sourceId !== source.sourceId || rawScope.sourceFileHash !== templateHash) {
    throw new Error('请先确认最终 Word 对应的原始格式册范围');
  }
  const scope: DocxTemplateScope = {
    sourceFileHash: templateHash,
    startBlockId: rawScope.startBlockId,
    endBlockId: rawScope.endBlockId,
    startBlockIndex: rawScope.startBlockIndex,
    endBlockIndex: rawScope.endBlockIndex,
  };
  const fills: DocxTemplateFill[] = [];
  const outlineByNodeId = outlineContents(args.outline);

  for (const field of ir.fields) {
    const value = getFieldValue(field).trim();
    if (field.dataType === 'signature' || field.dataType === 'seal') continue;
    if (!value) continue;
    const anchor = assertAnchor(field.templateAnchor, templateHash, field.label);
    fills.push({ anchor, value });
  }

  const visitNode = (node: BidDocumentNode) => {
    if (node.type === 'generated_content') {
      const value = outlineByNodeId.get(node.nodeId) || node.content || '';
      if (value.trim()) {
        const anchor = assertAnchor(node.templateAnchor, templateHash, node.name);
        if (anchor.mode !== 'after') throw new Error(`正文“${node.name}”必须选择原 Word 标题/说明之后的插入位置`);
        fills.push({ anchor, value });
      }
    }
  };
  ir.nodes.forEach(visitNode);
  if (autoWholeTemplate && fills.length === 0) return { buffer: sourceFile, filledCount: 0 };
  return { buffer: compileAnchoredDocx(sourceFile, fills, scope), filledCount: fills.length };
}
