import { createHash, randomUUID } from 'node:crypto';
import type { BidDocumentIR, BidDocumentNode, EvidenceRef, SourceRef } from '../types';
import type {
  BidStructureExtractionResult,
  ExtractedEvidence,
  ExtractedNode,
  ExtractedPart,
  TenderMarkdownSource,
} from './types';

function canonical(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function stableId(prefix: string, value: string): string {
  const digest = createHash('sha256').update(value).digest('hex').slice(0, 20);
  return `${prefix}-${digest}`;
}

function sourceRef(source: TenderMarkdownSource, quote?: string, lineStart?: number, lineEnd?: number): SourceRef {
  return {
    sourceId: source.sourceId,
    documentId: source.sourceId,
    fileName: source.fileName,
    contentHash: source.contentHash,
    kind: quote ? 'tender_markdown' : 'tender_source_file',
    quote,
    lineStart,
    lineEnd,
    parserLabel: source.parserLabel,
  };
}

function normalizedQuote(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function verifyEvidence(
  evidence: ExtractedEvidence | undefined,
  sources: Map<string, TenderMarkdownSource>,
): { ref?: SourceRef; unresolved?: { message: string; severity: 'error' | 'warning'; source?: EvidenceRef } } {
  if (!evidence) return {};
  const source = sources.get(evidence.sourceId);
  const quote = normalizedQuote(evidence.quote || '');
  if (!source || quote.length < 4) {
    return { unresolved: { message: '提取结果的来源文件或原文引文缺失，需人工定位', severity: 'error' } };
  }
  const normalizedSource = normalizedQuote(source.content);
  if (!normalizedSource.includes(quote)) {
    return { unresolved: { message: `来源引文未能在解析文本中核实：${source.fileName}`, severity: 'error' } };
  }
  const originalQuote = evidence.quote.trim();
  const exactOffset = source.content.indexOf(originalQuote);
  const lineAt = (offset: number) => source.content.slice(0, offset).split(/\r?\n/).length;
  const lineStart = exactOffset >= 0 ? lineAt(exactOffset) : undefined;
  const lineEnd = exactOffset >= 0 ? lineAt(exactOffset + originalQuote.length) : undefined;
  return { ref: sourceRef(source, quote, lineStart, lineEnd) };
}

function evidenceFor(
  evidences: ExtractedEvidence[],
  sources: Map<string, TenderMarkdownSource>,
  unresolved: BidDocumentIR['unresolvedItems'],
): EvidenceRef {
  const refs: SourceRef[] = [];
  for (const evidence of evidences) {
    const verified = verifyEvidence(evidence, sources);
    if (verified.ref) refs.push(verified.ref);
    if (verified.unresolved) {
      unresolved.push({
        id: stableId('unresolved', `${verified.unresolved.message}:${evidence.sourceId}:${evidence.quote}`),
        message: verified.unresolved.message,
        severity: verified.unresolved.severity,
        source: verified.unresolved.source,
        resolved: false,
      });
    }
  }
  const uniqueRefs = [...new Map(refs.map(ref => [`${ref.sourceId}\0${ref.quote}`, ref])).values()];
  return {
    refs: uniqueRefs,
    confidence: 'unknown',
    confidenceReason: uniqueRefs.length
      ? '原文引文已在对应导入 Markdown 中核实；该校验只确认引用存在，不代表模型分类置信度。解析器未提供可信页码/bbox。'
      : '未取得可核实的原文引用。',
    reviewStatus: 'pending',
  };
}

function required(value: string): boolean {
  return value === 'required';
}

function requirednessNote(value: string): string | undefined {
  return value === 'required' ? undefined : `招标文件结构提取的必选性为 ${value}；请审核后确认。`;
}

function irStatusForRequiredness(value: string): { required: boolean; conditional?: string; requiresUserConfirmation: boolean } {
  return {
    required: required(value),
    conditional: requirednessNote(value),
    requiresUserConfirmation: value !== 'required',
  };
}

function mapPartType(kind: ExtractedPart['kind']): BidDocumentIR['parts'][number]['type'] {
  return kind === 'unknown' ? 'custom' : kind;
}

function mapNodeType(node: ExtractedNode): BidDocumentNode['type'] {
  if (node.kind === 'unknown') return 'custom';
  return node.kind;
}

function addNode(
  args: {
    extracted: ExtractedNode;
    partId: string;
    parentId: string;
    path: string;
    sources: Map<string, TenderMarkdownSource>;
    ir: BidDocumentIR;
    childrenByParent: Map<string, string[]>;
  },
): string {
  const { extracted, partId, parentId, path, sources, ir, childrenByParent } = args;
  const nodeId = stableId('node', `${partId}:${path}:${extracted.title}`);
  const evidence = evidenceFor(extracted.evidence, sources, ir.unresolvedItems);
  const requirement = irStatusForRequiredness(extracted.requiredness);
  const nodeType = mapNodeType(extracted);
  if (!evidence.refs.length) {
    ir.unresolvedItems.push({ id: stableId('unresolved', `node-evidence:${nodeId}`), message: `节点“${extracted.title}”没有可核实的原文引用`, severity: 'error', source: evidence, resolved: false });
  }
  if (extracted.requiredness === 'unknown') {
    ir.unresolvedItems.push({ id: stableId('unresolved', `node-requiredness:${nodeId}`), message: `节点“${extracted.title}”是否必须提交需要人工确认`, severity: 'error', source: evidence, resolved: false });
  }
  if (extracted.evidence.some(item => item.certainty !== 'explicit')) {
    ir.unresolvedItems.push({ id: stableId('unresolved', `node-inference:${nodeId}`), message: `节点“${extracted.title}”包含推断性识别，需要人工确认`, severity: 'error', source: evidence, resolved: false });
  }
  const fieldIds: string[] = [];
  for (let index = 0; index < extracted.fields.length; index += 1) {
    const field = extracted.fields[index];
    const fieldId = stableId('field', `${nodeId}:${index}:${field.name}`);
    const fieldEvidence = evidenceFor(field.evidence, sources, ir.unresolvedItems);
    fieldIds.push(fieldId);
    ir.fields.push({
      fieldId,
      label: field.name,
      dataType: field.dataType,
      required: required(field.requiredness),
      sourceKind: 'tender_markdown',
      displayValue: field.instruction,
      candidates: [],
      verificationRequired: true,
      reviewStatus: 'unreviewed',
      emptyPolicy: field.requiredness === 'required' ? 'error' : 'warning',
      evidence: fieldEvidence,
      validationRuleIds: [],
    });
    if (field.requiredness === 'unknown') {
      ir.unresolvedItems.push({ id: stableId('unresolved', `field-required:${fieldId}`), message: `字段“${field.name}”的必选性未能确认`, severity: 'error', source: fieldEvidence, resolved: false });
    }
    if (field.evidence.some(item => item.certainty !== 'explicit')) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `field-inference:${fieldId}`), message: `字段“${field.name}”包含推断性识别，需要人工确认`, severity: 'error', source: fieldEvidence, resolved: false });
    }
  }

  let attachmentId: string | undefined;
  if (nodeType === 'attachment') {
    attachmentId = stableId('asset', `${partId}:${path}:${extracted.title}`);
    ir.assets.push({ assetId: attachmentId, kind: 'tender_required_attachment', required: required(extracted.requiredness), evidence });
  }

  const notes = requirednessNote(extracted.requiredness);
  const metadata: Record<string, unknown> = {};
  if (extracted.instructions) metadata.tenderInstructions = extracted.instructions;
  if (fieldIds.length) metadata.fieldIds = fieldIds;
  if (extracted.tables.length) {
    metadata.tableHints = extracted.tables.map(table => ({
      title: table.title,
      columns: table.columns,
      rowRequirement: table.rowRequirement,
      requiredness: table.requiredness,
    }));
    metadata.tableStructureStatus = 'description_only_not_reconstructed';
    ir.unresolvedItems.push({
      id: stableId('unresolved', `table-not-reconstructed:${nodeId}`),
      message: `表格“${extracted.tables[0].title}”仅提取到名称/字段提示；本阶段不重建原始行列和合并结构。`,
      severity: 'warning', source: evidence, resolved: false,
    });
  }
  if (extracted.kind === 'unknown') {
    metadata.extractedNodeKind = 'unknown';
    ir.unresolvedItems.push({ id: stableId('unresolved', `node-kind:${nodeId}`), message: `节点“${extracted.title}”类型无法确定`, severity: 'error', source: evidence, resolved: false });
  }

  const node: BidDocumentNode = {
    nodeId,
    type: nodeType,
    name: extracted.title,
    order: extracted.order,
    parentId,
    childIds: [],
    partId,
    source: evidence,
    generationMode: nodeType === 'generated_content' ? 'ai_generate' : 'manual_review',
    binding: fieldIds.length ? { fieldIds } : undefined,
    requirement: {
      required: requirement.required,
      conditional: requirement.conditional,
      emptyPolicy: requirement.required ? 'error' : 'warning',
      requiresUserConfirmation: requirement.requiresUserConfirmation,
    },
    formId: nodeType === 'fixed_form' ? stableId('form', nodeId) : undefined,
    attachmentId,
    validationRuleIds: [],
    reviewStatus: 'pending',
    status: 'draft',
    metadata: { ...metadata, ...(notes ? { reviewNote: notes } : {}) },
  };
  ir.nodes.push(node);
  const siblings = childrenByParent.get(parentId) || [];
  siblings.push(nodeId);
  childrenByParent.set(parentId, siblings);

  if (nodeType === 'fixed_form') {
    const signatureNodeIds: string[] = [];
    const sealNodeIds: string[] = [];
    for (let index = 0; index < extracted.fields.length; index += 1) {
      const field = extracted.fields[index];
      if (field.dataType !== 'signature' && field.dataType !== 'seal') continue;
      const signatureId = stableId(field.dataType === 'signature' ? 'signature' : 'seal', `${nodeId}:${index}:${field.name}`);
      const markerNode: BidDocumentNode = {
        nodeId: signatureId,
        type: field.dataType === 'signature' ? 'signature' : 'seal',
        name: field.name,
        order: index,
        parentId: nodeId,
        childIds: [],
        partId,
        source: evidenceFor(field.evidence, sources, ir.unresolvedItems),
        generationMode: 'manual_review',
        binding: fieldIds[index] ? { fieldId: fieldIds[index] } : undefined,
        requirement: { required: required(field.requiredness), emptyPolicy: required(field.requiredness) ? 'error' : 'warning', requiresUserConfirmation: true },
        validationRuleIds: [],
        reviewStatus: 'pending',
        status: 'draft',
      };
      ir.nodes.push(markerNode);
      const markerChildren = childrenByParent.get(nodeId) || [];
      markerChildren.push(signatureId);
      childrenByParent.set(nodeId, markerChildren);
      if (field.dataType === 'signature') signatureNodeIds.push(signatureId);
      else sealNodeIds.push(signatureId);
    }
    ir.forms.push({
      formId: node.formId!,
      title: extracted.title,
      fieldIds,
      layoutNodeIds: [nodeId],
      signatureNodeIds,
      sealNodeIds,
      protectedStructure: true,
      evidence,
      reviewStatus: 'pending',
    });
  }

  for (let index = 0; index < extracted.children.length; index += 1) {
    addNode({ extracted: extracted.children[index], partId, parentId: nodeId, path: `${path}.${index}`, sources, ir, childrenByParent });
  }
  return nodeId;
}

export function mapBidStructureToIR(args: {
  projectId: number;
  documentId?: string;
  result: BidStructureExtractionResult;
  sources: TenderMarkdownSource[];
  createdBy?: number;
  extractionRunId?: string;
  now?: Date;
}): BidDocumentIR {
  const now = args.now || new Date();
  const sourceMap = new Map(args.sources.map(source => [source.sourceId, source]));
  const ir: BidDocumentIR = {
    schema: 'bid-document-ir',
    schemaVersion: '1.0.0',
    documentId: args.documentId || `bd-${randomUUID()}`,
    projectId: args.projectId,
    version: 1,
    status: 'pending_review',
    metadata: { createdAt: now.toISOString(), updatedAt: now.toISOString(), createdBy: args.createdBy },
    sourceDocuments: args.sources.map(source => sourceRef(source)),
    outputPolicy: {
      outputMode: args.result.outputMode === 'unknown' ? 'pending_review' : args.result.outputMode,
      outputs: [],
      packagingRules: {},
      evidence: { refs: [], confidence: 'unknown', confidenceReason: '结构提取结果必须由人工审核。', reviewStatus: 'pending' },
      unresolved: [],
    },
    parts: [], nodes: [], forms: [], tables: [], fields: [],
    styleProfiles: [{
      styleProfileId: 'style-default',
      name: 'System Default (review required)',
      page: { paperSize: 'a4', orientation: 'portrait', marginsCm: { top: 2.54, right: 2.54, bottom: 2.54, left: 2.54 }, sectionStart: 'next_page' },
      font: { name: '宋体', sizeHalfPt: 24, color: '000000' },
      paragraph: { alignment: 'both' },
    }],
    assets: [], validationRules: [], unresolvedItems: [],
    provenance: {
      extractionRunId: args.extractionRunId,
      parserLabel: [...new Set(args.sources.map(source => source.parserLabel).filter(Boolean))].join(', ') || undefined,
      sourceFiles: args.sources.map(source => ({
        sourceId: source.sourceId,
        fileName: source.fileName,
        contentHash: source.contentHash,
        parserLabel: source.parserLabel,
        sourceFileHash: source.sourceFileHash,
      })),
    },
  };

  const partIds = new Map<string, string>();
  for (const part of args.result.parts) {
    const key = canonical(part.title);
    const partId = stableId('part', `${args.projectId}:${key}`);
    partIds.set(key, partId);
    const partEvidence = evidenceFor(part.evidence, sourceMap, ir.unresolvedItems);
    if (!partEvidence.refs.length) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `part-evidence:${partId}`), message: `部分“${part.title}”没有可核实的原文引用`, severity: 'error', source: partEvidence, resolved: false });
    }
    const rootNodeId = stableId('node-root', partId);
    ir.parts.push({
      partId,
      type: mapPartType(part.kind),
      name: part.title,
      order: part.order,
      required: required(part.requiredness),
      nodeIds: [rootNodeId],
      styleProfileId: 'style-default',
      outputIds: [],
      evidence: partEvidence,
      reviewStatus: 'pending',
      notes: [requirednessNote(part.requiredness), part.kind === 'unknown' ? '部分类型未能确定' : undefined, part.instructions || undefined].filter((note): note is string => Boolean(note)),
    });
    if (part.kind === 'unknown' || part.requiredness === 'unknown') {
      ir.unresolvedItems.push({ id: stableId('unresolved', `part:${partId}`), message: `部分“${part.title}”的类型或强制性需要人工确认`, severity: 'error', source: partEvidence, resolved: false });
    }
    if (part.evidence.some(item => item.certainty !== 'explicit')) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `part-inference:${partId}`), message: `部分“${part.title}”包含推断性识别，需要人工确认`, severity: 'error', source: partEvidence, resolved: false });
    }

    const root: BidDocumentNode = {
      nodeId: rootNodeId,
      type: 'composite',
      name: part.title,
      order: 0,
      childIds: [],
      partId,
      source: partEvidence,
      generationMode: 'manual_review',
      requirement: { required: required(part.requiredness), conditional: requirednessNote(part.requiredness), emptyPolicy: required(part.requiredness) ? 'error' : 'warning', requiresUserConfirmation: part.requiredness !== 'required' },
      validationRuleIds: [],
      reviewStatus: 'pending',
      status: 'draft',
    };
    ir.nodes.push(root);
    const childrenByParent = new Map<string, string[]>();
    for (let index = 0; index < part.nodes.length; index += 1) {
      addNode({ extracted: part.nodes[index], partId, parentId: rootNodeId, path: String(index), sources: sourceMap, ir, childrenByParent });
    }
    root.childIds = childrenByParent.get(rootNodeId) || [];
    ir.parts[ir.parts.length - 1].nodeIds = ir.nodes.filter(node => node.partId === partId).map(node => node.nodeId);
  }

  for (const output of args.result.outputs) {
    const outputId = stableId('output', `${args.projectId}:${canonical(output.label)}:${output.order}`);
    const outputEvidence = evidenceFor(output.evidence, sourceMap, ir.unresolvedItems);
    if (!outputEvidence.refs.length) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `output-evidence:${output.order}:${output.label}`), message: `输出文件“${output.label}”没有可核实的原文引用`, severity: 'error', source: outputEvidence, resolved: false });
    }
    const outputPartIds = output.partTitles.map(title => partIds.get(canonical(title))).filter((id): id is string => Boolean(id));
    ir.outputPolicy.outputs.push({
      outputId,
      fileNamePattern: output.fileNamePattern || output.label,
      label: output.label,
      partIds: outputPartIds,
      formats: output.formats.length ? output.formats : ['unknown'],
      required: required(output.requiredness),
      order: output.order,
      styleProfileId: 'style-default',
      status: outputEvidence.refs.length ? 'pending' : 'unreviewed',
    });
    for (const partId of outputPartIds) {
      const part = ir.parts.find(item => item.partId === partId);
      if (part && !part.outputIds.includes(outputId)) part.outputIds.push(outputId);
    }
    if (output.splitRequirement === 'unknown' || output.requiredness === 'unknown') {
      ir.unresolvedItems.push({ id: stableId('unresolved', `output:${outputId}`), message: `输出文件“${output.label}”的拆分或必选性需要人工确认`, severity: 'error', source: outputEvidence, resolved: false });
    }
    if (output.formats.includes('unknown')) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `format:${outputId}`), message: `输出文件“${output.label}”的递交文件格式未能确认`, severity: 'warning', source: outputEvidence, resolved: false });
    }
    if (!output.fileNamePattern) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `filename:${outputId}`), message: `输出文件“${output.label}”没有招标方明确规定的文件命名规则`, severity: 'warning', source: outputEvidence, resolved: false });
    }
  }

  const hasExplicitSeparate = args.result.outputs.some(output => output.splitRequirement === 'separate' && output.evidence.some(item => item.certainty === 'explicit'));
  const hasExplicitCombined = args.result.outputs.some(output => output.splitRequirement === 'combined' && output.evidence.some(item => item.certainty === 'explicit'));
  if (hasExplicitSeparate && hasExplicitCombined) {
    ir.outputPolicy.outputMode = 'pending_review';
    ir.outputPolicy.unresolved.push('原文出现互相冲突的合并/拆分要求，请人工确认。');
    ir.unresolvedItems.push({ id: stableId('unresolved', `output-mode:${ir.documentId}`), message: '原文出现互相冲突的合并/拆分要求', severity: 'error', resolved: false });
  } else if (ir.outputPolicy.outputMode === 'pending_review' || (!hasExplicitSeparate && !hasExplicitCombined)) {
    ir.outputPolicy.outputMode = 'pending_review';
    ir.outputPolicy.unresolved.push('招标文件未能明确确定最终递交文件拆分方式。');
    ir.unresolvedItems.push({ id: stableId('unresolved', `output-mode:${ir.documentId}`), message: '最终递交文件拆分方式需要人工确认', severity: 'error', resolved: false });
  } else {
    ir.outputPolicy.outputMode = hasExplicitSeparate ? 'multiple_documents' : 'single_document';
  }

  for (const conflict of args.result.conflicts) {
    const refs = conflict.statements.map(item => verifyEvidence(item, sourceMap).ref).filter((ref): ref is SourceRef => Boolean(ref));
    const evidence: EvidenceRef = { refs, confidence: 'unknown', reviewStatus: 'pending' };
    ir.unresolvedItems.push({
      id: stableId('unresolved', `conflict:${conflict.topic}`),
      message: `招标文件中“${conflict.topic}”存在相互冲突的表述，需要人工裁决`,
      severity: 'error', source: evidence, resolved: false,
    });
  }
  for (const unresolved of args.result.unresolvedItems) {
    const evidence = unresolved.evidence ? evidenceFor([unresolved.evidence], sourceMap, ir.unresolvedItems) : undefined;
    ir.unresolvedItems.push({
      id: stableId('unresolved', `${unresolved.severity}:${unresolved.message}`),
      message: unresolved.message,
      severity: unresolved.severity,
      source: evidence,
      resolved: false,
    });
  }
  if (!ir.parts.length) {
    ir.unresolvedItems.push({ id: stableId('unresolved', `no-parts:${ir.documentId}`), message: '未从招标文件中识别到可验证的投标文件组成；请人工补充，不会自动生成常见章节。', severity: 'error', resolved: false });
  }
  ir.outputPolicy.evidence = {
    refs: [...new Map(ir.outputPolicy.outputs.flatMap(output => {
      const part = args.result.outputs.find(candidate => stableId('output', `${args.projectId}:${canonical(candidate.label)}:${candidate.order}`) === output.outputId);
      return (part?.evidence || []).map(item => verifyEvidence(item, sourceMap).ref).filter((ref): ref is SourceRef => Boolean(ref));
    }).map(ref => [`${ref.sourceId}\0${ref.quote}`, ref])).values()],
    confidence: 'unknown',
    confidenceReason: '输出策略证据只验证原文引用存在，拆分语义仍需人工确认。',
    reviewStatus: 'pending',
  };
  for (const part of ir.parts) {
    if (part.outputIds.length === 0 && ir.outputPolicy.outputs.length > 0) {
      ir.unresolvedItems.push({ id: stableId('unresolved', `part-output:${part.partId}`), message: `部分“${part.name}”尚未明确归属到某个输出文件`, severity: 'warning', source: part.evidence, resolved: false });
    }
  }
  for (const node of ir.nodes) node.childIds = [...new Set([
    ...node.childIds,
    ...ir.nodes.filter(candidate => candidate.parentId === node.nodeId).map(candidate => candidate.nodeId),
  ])];
  return ir;
}

export function collectVerifiedEvidence(result: BidStructureExtractionResult, sources: TenderMarkdownSource[]): SourceRef[] {
  const byId = new Map(sources.map(source => [source.sourceId, source]));
  const candidates: ExtractedEvidence[] = [];
  for (const output of result.outputs) candidates.push(...output.evidence);
  for (const part of result.parts) {
    candidates.push(...part.evidence);
    for (const node of part.nodes) collectNodeEvidence(node, candidates);
  }
  for (const conflict of result.conflicts) candidates.push(...conflict.statements);
  for (const unresolved of result.unresolvedItems) if (unresolved.evidence) candidates.push(unresolved.evidence);
  const unique = new Map<string, SourceRef>();
  for (const item of candidates) {
    const verified = verifyEvidence(item, byId).ref;
    if (verified) unique.set(`${verified.sourceId}\0${verified.quote || ''}`, verified);
  }
  return [...unique.values()];
}

function collectNodeEvidence(node: ExtractedNode, into: ExtractedEvidence[]): void {
  into.push(...node.evidence);
  for (const field of node.fields) into.push(...field.evidence);
  for (const table of node.tables) into.push(...table.evidence);
  for (const child of node.children) collectNodeEvidence(child, into);
}
