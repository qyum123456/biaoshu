import type { BidDocumentIR, BidDocumentNode } from './types';

export interface BidDocumentOutlineItem {
  id: string;
  title: string;
  description: string;
  contentMode: 'ai-generate' | 'template-fill' | 'other';
  contentModeNote: string;
  children?: BidDocumentOutlineItem[];
  [key: string]: unknown;
}

function fieldInstructions(node: BidDocumentNode, fieldsById: Map<string, BidDocumentIR['fields'][number]>): string[] {
  const ids = Array.isArray(node.metadata?.fieldIds)
    ? node.metadata!.fieldIds.map(String)
    : typeof node.binding?.fieldId === 'string' ? [node.binding.fieldId] : [];
  return ids.flatMap(id => {
    const field = fieldsById.get(id);
    if (!field) return [];
    const instruction = String(field.displayValue || '').trim();
    return [`填写项：${field.label}${field.required ? '（必填）' : '（按适用情况填写）'}${instruction ? `；${instruction}` : ''}`];
  });
}

function contentModeForNode(node: BidDocumentNode): 'ai-generate' | 'template-fill' | 'other' {
  if (node.type === 'generated_content' && node.generationMode === 'ai_generate') {
    return 'ai-generate';
  }
  // 固定格式仍由原始 Word 控制，但其中的表单、表格、响应表和附件说明
  // 需要根据招标要求、全局事实和企业资料填入内容。
  if (['fixed_form', 'fixed_table', 'response_table', 'attachment'].includes(node.type)) {
    return 'template-fill';
  }
  return 'other';
}

function hiddenFromOutline(node: BidDocumentNode): boolean {
  return ['cover', 'toc', 'signature', 'seal', 'page_break', 'section_break'].includes(node.type)
    || (['fixed_form', 'fixed_table', 'response_table'].includes(node.type) && !node.childIds?.length);
}

function normalizedTitle(value: string): string {
  return value.trim().replace(/[\s\p{P}\p{S}]+/gu, '').toLocaleLowerCase();
}

export function getBidDocumentOutlineReadiness(documentStatus: string, ir: BidDocumentIR): 'unrelated' | 'confirmed' | 'needs-confirmation' {
  if (!ir.provenance.sourceFiles?.length) return 'unrelated';
  return documentStatus === 'confirmed' && ir.status === 'confirmed' ? 'confirmed' : 'needs-confirmation';
}

/** Adapt a human-confirmed IR into the existing directory shape without changing its order. */
export function buildOutlineFromConfirmedBidDocument(ir: BidDocumentIR): BidDocumentOutlineItem[] {
  const nodesByParent = new Map<string, BidDocumentNode[]>();
  for (const node of ir.nodes) {
    if (!node.parentId) continue;
    const siblings = nodesByParent.get(node.parentId) || [];
    siblings.push(node);
    nodesByParent.set(node.parentId, siblings);
  }
  for (const siblings of nodesByParent.values()) siblings.sort((a, b) => a.order - b.order);
  const fieldsById = new Map(ir.fields.map(field => [field.fieldId, field]));

  const toOutlineItem = (node: BidDocumentNode): BidDocumentOutlineItem => {
    const contentMode = contentModeForNode(node);
    const instructions = [
      String(node.metadata?.tenderInstructions || '').trim(),
      ...fieldInstructions(node, fieldsById),
      ...(node.type === 'attachment' ? ['按招标要求填写或说明对应证明材料；缺少企业资料时明确标记待补充，不编造附件或证照。'] : []),
      ...(contentMode === 'template-fill' ? ['保留招标文件规定的格式和位置；仅填写对应空白项，不扩写或新建章节。'] : []),
    ].filter(Boolean);
    const item: BidDocumentOutlineItem = {
      id: node.nodeId,
      title: node.name,
      description: instructions.join('\n') || node.name,
      contentMode,
      templateFillKind: node.type === 'fixed_form' ? 'form' : ['fixed_table', 'response_table'].includes(node.type) ? 'table' : node.type === 'attachment' ? 'attachment' : undefined,
      hiddenFromOutline: hiddenFromOutline(node),
      contentModeNote: contentMode === 'ai-generate'
        ? '此章节为招标文件明确要求编写的响应内容。只依据招标要求、已确认事实和用户提供的企业资料编写。'
        : contentMode === 'template-fill'
          ? '此节点属于招标文件确认的固定格式。保留结构，由 AI 依据已确认资料填写对应位置；缺少企业事实、报价或签章时明确标记待补充。'
          : '此节点属于招标文件确认的固定结构，不由 AI 改写。',
    };
    const children = (nodesByParent.get(node.nodeId) || []).map(toOutlineItem);
    if (children.length) item.children = children;
    return item;
  };

  return [...ir.parts]
    .sort((a, b) => a.order - b.order)
    .flatMap(part => {
      const rootIds = new Set(part.nodeIds);
      const roots = ir.nodes
        .filter(node => rootIds.has(node.nodeId) && node.partId === part.partId && !node.parentId)
        .sort((a, b) => a.order - b.order);
      const partChildren = roots.flatMap(root => {
        const children = nodesByParent.get(root.nodeId) || [];
        const isSyntheticPartRoot = root.type === 'composite'
          && normalizedTitle(root.name) === normalizedTitle(part.name)
          && children.length > 0;
        return isSyntheticPartRoot ? children.map(toOutlineItem) : [toOutlineItem(root)];
      });
      if (!partChildren.length) return [];
      return [{
        id: part.partId,
        title: part.name,
        description: (part.notes || []).join('\n') || '按招标文件确认的文件组成和顺序填写。',
        contentMode: 'other' as const,
        contentModeNote: '此文件部分和章节顺序来自已确认的招标文件格式。',
        children: partChildren,
      }];
    });
}
