import Ajv2020 from 'ajv/dist/2020.js';
import schema from './schema/bid-document-ir.schema.json';
import type { BidDocumentIR, BidDocumentValidationIssue, BidDocumentValidationResult } from './types';

const ajv = new Ajv2020({ allErrors: true, strict: false });
// Ajv 8 no longer bundles format implementations. Keep the IR dependency-light
// while still validating the ISO timestamps used for evidence and metadata.
ajv.addFormat('date-time', {
  type: 'string',
  validate: value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value)),
});
const validateSchema = ajv.compile(schema);

function issue(code: string, message: string, path?: string): BidDocumentValidationIssue {
  return { code, message, path, severity: 'error' };
}

function duplicateIdIssues(items: Array<Record<string, unknown>>, key: string, label: string): BidDocumentValidationIssue[] {
  const seen = new Set<string>();
  const issues: BidDocumentValidationIssue[] = [];
  for (const item of items) {
    const id = String(item[key] || '');
    if (seen.has(id)) issues.push(issue('identity.duplicate', `Duplicate ${label}: ${id}`, `/${label}/${id}`));
    seen.add(id);
  }
  return issues;
}

function graphIssues(ir: BidDocumentIR): BidDocumentValidationIssue[] {
  const issues: BidDocumentValidationIssue[] = [];
  const parts = new Map(ir.parts.map(part => [part.partId, part]));
  const outputs = new Map(ir.outputPolicy.outputs.map(output => [output.outputId, output]));
  const nodes = new Map(ir.nodes.map(node => [node.nodeId, node]));
  const tables = new Set(ir.tables.map(table => table.tableId));
  const forms = new Set(ir.forms.map(form => form.formId));
  const fields = new Set(ir.fields.map(field => field.fieldId));
  const styles = new Set(ir.styleProfiles.map(style => style.styleProfileId));
  const rules = new Set(ir.validationRules.map(rule => rule.ruleId));
  const templateSourceHashes = new Set((ir.provenance.sourceFiles || []).map(file => file.sourceFileHash).filter((hash): hash is string => Boolean(hash)));
  const hasDocxTemplate = templateSourceHashes.size > 0;
  const templateScope = ir.provenance.templateScope;

  if (ir.status === 'confirmed' && hasDocxTemplate) {
    if (!templateScope || !templateSourceHashes.has(templateScope.sourceFileHash) || !templateScope.sourceId || !templateScope.startBlockId || !templateScope.endBlockId
      || !Number.isInteger(templateScope.startBlockIndex) || !Number.isInteger(templateScope.endBlockIndex) || templateScope.startBlockIndex > templateScope.endBlockIndex) {
      issues.push(issue('template.scope-required', 'A confirmed DOCX template requires a source-bound output range', '/provenance/templateScope'));
    }
  }

  const validateTemplateAnchor = (anchor: unknown, label: string, path: string): boolean => {
    if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
      issues.push(issue('template.anchor-required', `${label} must be mapped to a position in the original Word file`, path));
      return false;
    }
    const value = anchor as Record<string, unknown>;
    if (typeof value.id !== 'string' || !value.id || !['paragraph', 'table-cell'].includes(String(value.kind))
      || typeof value.sourceFileHash !== 'string' || !templateSourceHashes.has(value.sourceFileHash)
      || typeof value.expectedText !== 'string' || !Number.isInteger(value.bodyBlockIndex)
      || (templateScope && (Number(value.bodyBlockIndex) < templateScope.startBlockIndex || Number(value.bodyBlockIndex) > templateScope.endBlockIndex))) {
      issues.push(issue('template.anchor-invalid', `${label} has an invalid or stale Word position`, path));
      return false;
    }
    return true;
  };

  for (const part of ir.parts) {
    if (!styles.has(part.styleProfileId)) issues.push(issue('reference.missing-style', `Part ${part.partId} references missing style ${part.styleProfileId}`, `/parts/${part.partId}/styleProfileId`));
    for (const nodeId of part.nodeIds) {
      const node = nodes.get(nodeId);
      if (!node) issues.push(issue('graph.dangling-reference', `Part ${part.partId} references missing node ${nodeId}`, `/parts/${part.partId}/nodeIds`));
      else if (node.partId !== part.partId) issues.push(issue('graph.part-mismatch', `Node ${nodeId} belongs to ${node.partId}, not ${part.partId}`, `/parts/${part.partId}/nodeIds`));
    }
    for (const outputId of part.outputIds) {
      const output = outputs.get(outputId);
      if (!output) issues.push(issue('graph.dangling-reference', `Part ${part.partId} references missing output ${outputId}`, `/parts/${part.partId}/outputIds`));
      else if (!output.partIds.includes(part.partId)) issues.push(issue('graph.output-part-mismatch', `Output ${outputId} does not list part ${part.partId}`, `/parts/${part.partId}/outputIds`));
    }
  }

  for (const output of ir.outputPolicy.outputs) {
    if (output.styleProfileId && !styles.has(output.styleProfileId)) issues.push(issue('reference.missing-style', `Output ${output.outputId} references missing style ${output.styleProfileId}`, `/outputPolicy/outputs/${output.outputId}/styleProfileId`));
    for (const partId of output.partIds) {
      const part = parts.get(partId);
      if (!part) issues.push(issue('graph.dangling-reference', `Output ${output.outputId} references missing part ${partId}`, `/outputPolicy/outputs/${output.outputId}/partIds`));
      else if (!part.outputIds.includes(output.outputId)) issues.push(issue('graph.output-part-mismatch', `Part ${partId} does not list output ${output.outputId}`, `/outputPolicy/outputs/${output.outputId}/partIds`));
    }
  }

  for (const node of ir.nodes) {
    if (ir.status === 'confirmed' && hasDocxTemplate && node.type === 'generated_content' && node.requirement.required) {
      validateTemplateAnchor(node.templateAnchor, `Required content section ${node.name}`, `/nodes/${node.nodeId}/templateAnchor`);
      if (node.templateAnchor?.mode !== 'after') issues.push(issue('template.content-anchor-mode', `Required content section ${node.name} must use an insertion-after template position`, `/nodes/${node.nodeId}/templateAnchor/mode`));
    }
    const owningPart = parts.get(node.partId);
    if (!owningPart) issues.push(issue('graph.dangling-reference', `Node ${node.nodeId} references missing part ${node.partId}`, `/nodes/${node.nodeId}/partId`));
    else if (!owningPart.nodeIds.includes(node.nodeId)) issues.push(issue('graph.part-mismatch', `Part ${node.partId} does not list node ${node.nodeId}`, `/nodes/${node.nodeId}/partId`));
    if (node.parentId) {
      const parent = nodes.get(node.parentId);
      if (!parent) issues.push(issue('graph.dangling-reference', `Node ${node.nodeId} references missing parent ${node.parentId}`, `/nodes/${node.nodeId}/parentId`));
      else if (!parent.childIds.includes(node.nodeId)) issues.push(issue('graph.parent-child-mismatch', `Parent ${node.parentId} does not list child ${node.nodeId}`, `/nodes/${node.nodeId}/parentId`));
    }
    for (const childId of node.childIds) {
      const child = nodes.get(childId);
      if (!child) issues.push(issue('graph.dangling-reference', `Node ${node.nodeId} references missing child ${childId}`, `/nodes/${node.nodeId}/childIds`));
      else if (child.parentId !== node.nodeId) issues.push(issue('graph.parent-child-mismatch', `Child ${childId} does not point back to ${node.nodeId}`, `/nodes/${node.nodeId}/childIds`));
    }
    if (node.styleProfileId && !styles.has(node.styleProfileId)) issues.push(issue('reference.missing-style', `Node ${node.nodeId} references missing style ${node.styleProfileId}`, `/nodes/${node.nodeId}/styleProfileId`));
    if (node.tableId && !tables.has(node.tableId)) issues.push(issue('reference.missing-table', `Node ${node.nodeId} references missing table ${node.tableId}`, `/nodes/${node.nodeId}/tableId`));
    if (node.formId && !forms.has(node.formId)) issues.push(issue('reference.missing-form', `Node ${node.nodeId} references missing form ${node.formId}`, `/nodes/${node.nodeId}/formId`));
    for (const ruleId of node.validationRuleIds) if (!rules.has(ruleId)) issues.push(issue('reference.missing-rule', `Node ${node.nodeId} references missing rule ${ruleId}`, `/nodes/${node.nodeId}/validationRuleIds`));
  }

  const state = new Map<string, 0 | 1 | 2>();
  const visit = (nodeId: string): void => {
    if (state.get(nodeId) === 1) {
      issues.push(issue('graph.cycle', `Cycle detected at node ${nodeId}`, `/nodes/${nodeId}`));
      return;
    }
    if (state.get(nodeId) === 2) return;
    state.set(nodeId, 1);
    const node = nodes.get(nodeId);
    for (const childId of node?.childIds || []) if (nodes.has(childId)) visit(childId);
    state.set(nodeId, 2);
  };
  for (const node of ir.nodes) visit(node.nodeId);

  // The parent pointer is a second representation of the same tree edges.
  // Validate it independently so a malformed parent cycle cannot pass when
  // childIds are stale or incomplete.
  const parentState = new Map<string, 0 | 1 | 2>();
  const visitParent = (nodeId: string): void => {
    if (parentState.get(nodeId) === 1) {
      issues.push(issue('graph.cycle', `Parent cycle detected at node ${nodeId}`, `/nodes/${nodeId}/parentId`));
      return;
    }
    if (parentState.get(nodeId) === 2) return;
    parentState.set(nodeId, 1);
    const parentId = nodes.get(nodeId)?.parentId;
    if (parentId && nodes.has(parentId)) visitParent(parentId);
    parentState.set(nodeId, 2);
  };
  for (const node of ir.nodes) visitParent(node.nodeId);

  for (const form of ir.forms) {
    for (const fieldId of form.fieldIds) if (!fields.has(fieldId)) issues.push(issue('reference.missing-field', `Form ${form.formId} references missing field ${fieldId}`, `/forms/${form.formId}/fieldIds`));
    for (const nodeId of [...form.layoutNodeIds, ...form.signatureNodeIds, ...form.sealNodeIds]) if (!nodes.has(nodeId)) issues.push(issue('graph.dangling-reference', `Form ${form.formId} references missing node ${nodeId}`, `/forms/${form.formId}`));
  }
  for (const field of ir.fields) {
    if (ir.status === 'confirmed' && hasDocxTemplate) {
      const hasValue = field.value != null && String(field.value).trim() !== '';
      const selected = field.selectedCandidateId && field.candidates.some(candidate => String(candidate.candidateId) === field.selectedCandidateId);
      if (field.required && field.dataType !== 'signature' && field.dataType !== 'seal' && !hasValue && !selected) {
        issues.push(issue('template.required-field-empty', `Required field ${field.label} has no confirmed value`, `/fields/${field.fieldId}/value`));
      }
      if (hasValue || selected) validateTemplateAnchor(field.templateAnchor, `Field ${field.label}`, `/fields/${field.fieldId}/templateAnchor`);
    }
    for (const ruleId of field.validationRuleIds) if (!rules.has(ruleId)) issues.push(issue('reference.missing-rule', `Field ${field.fieldId} references missing rule ${ruleId}`, `/fields/${field.fieldId}/validationRuleIds`));
    if (field.selectedCandidateId && !field.candidates.some(candidate => String(candidate.candidateId) === field.selectedCandidateId)) issues.push(issue('binding.missing-candidate', `Field ${field.fieldId} selects a missing candidate`, `/fields/${field.fieldId}/selectedCandidateId`));
  }
  for (const table of ir.tables) {
    issues.push(...duplicateIdIssues(table.cells as unknown as Array<Record<string, unknown>>, 'cellId', `tables/${table.tableId}/cells`));
    const occupied = new Map<string, string>();
    for (const cell of table.cells) {
      if (cell.row + cell.rowSpan > table.rowCount || cell.column + cell.colSpan > table.columnCount) {
        issues.push(issue('table.span-out-of-bounds', `Cell ${cell.cellId} exceeds table ${table.tableId} dimensions`, `/tables/${table.tableId}/cells/${cell.cellId}`));
        continue;
      }
      for (let row = cell.row; row < cell.row + cell.rowSpan; row += 1) {
        for (let column = cell.column; column < cell.column + cell.colSpan; column += 1) {
          const key = `${row}:${column}`;
          const previous = occupied.get(key);
          if (previous) issues.push(issue('table.cell-overlap', `Cells ${previous} and ${cell.cellId} overlap at ${key}`, `/tables/${table.tableId}/cells/${cell.cellId}`));
          else occupied.set(key, cell.cellId);
        }
      }
      for (const fieldId of cell.fieldIds) if (!fields.has(fieldId)) issues.push(issue('reference.missing-field', `Cell ${cell.cellId} references missing field ${fieldId}`, `/tables/${table.tableId}/cells/${cell.cellId}/fieldIds`));
    }
    if (table.repeatHeaderRows > table.rowCount) issues.push(issue('table.invalid-header-count', `Table ${table.tableId} repeats more headers than it has rows`, `/tables/${table.tableId}/repeatHeaderRows`));
    for (const fieldId of table.fieldIds) if (!fields.has(fieldId)) issues.push(issue('reference.missing-field', `Table ${table.tableId} references missing field ${fieldId}`, `/tables/${table.tableId}/fieldIds`));
  }

  if (ir.status === 'confirmed' || ir.status === 'compiling' || ir.status === 'compiled' || ir.status === 'validating' || ir.status === 'valid') {
    if (!ir.parts.length || !ir.nodes.length || !ir.outputPolicy.outputs.length || ir.outputPolicy.outputMode === 'pending_review') {
      issues.push(issue('review.incomplete-structure', 'A confirmed document requires at least one part, node, output, and a resolved output mode', '/'));
    }
    if (ir.outputPolicy.unresolved.length) issues.push(issue('review.unresolved-output-policy', 'Output policy questions must be resolved before confirmation', '/outputPolicy/unresolved'));
    if (ir.unresolvedItems.some(item => item.severity === 'error' && !item.resolved)) issues.push(issue('review.blocking-unresolved', 'Document cannot be confirmed while unresolved blocking items remain', '/unresolvedItems'));
  }
  return issues;
}

export function normalizeAndValidateBidDocumentIR(input: unknown): BidDocumentValidationResult {
  const issues: BidDocumentValidationIssue[] = [];
  const candidate = input && typeof input === 'object' && !Array.isArray(input)
    ? JSON.parse(JSON.stringify(input)) as Record<string, unknown>
    : input;
  if (!validateSchema(candidate)) {
    for (const error of validateSchema.errors || []) issues.push(issue('schema.invalid', `${error.instancePath || '/'} ${error.message || 'is invalid'}`, error.instancePath || '/'));
    return { ok: false, issues };
  }

  const ir = candidate as unknown as BidDocumentIR;
  const idCollections: Array<[Array<Record<string, unknown>>, string, string]> = [
    [ir.parts as unknown as Array<Record<string, unknown>>, 'partId', 'parts'],
    [ir.nodes as unknown as Array<Record<string, unknown>>, 'nodeId', 'nodes'],
    [ir.forms as unknown as Array<Record<string, unknown>>, 'formId', 'forms'],
    [ir.tables as unknown as Array<Record<string, unknown>>, 'tableId', 'tables'],
    [ir.fields as unknown as Array<Record<string, unknown>>, 'fieldId', 'fields'],
    [ir.styleProfiles as unknown as Array<Record<string, unknown>>, 'styleProfileId', 'styleProfiles'],
    [ir.validationRules as unknown as Array<Record<string, unknown>>, 'ruleId', 'validationRules'],
    [ir.outputPolicy.outputs as unknown as Array<Record<string, unknown>>, 'outputId', 'outputs'],
  ];
  for (const [items, key, label] of idCollections) issues.push(...duplicateIdIssues(items, key, label));
  issues.push(...graphIssues(ir));
  return issues.length ? { ok: false, issues } : { ok: true, value: ir, issues: [] };
}

export type { BidDocumentIR, BidDocumentValidationIssue, BidDocumentValidationResult } from './types';
