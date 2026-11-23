import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAndValidateBidDocumentIR } from './ir';

function minimalIr(overrides: Record<string, unknown> = {}) {
  return {
    schema: 'bid-document-ir',
    schemaVersion: '1.0.0',
    documentId: 'bd-1',
    projectId: 7,
    version: 1,
    status: 'draft',
    metadata: { createdAt: '2026-11-10T10:00:00.000Z', updatedAt: '2026-11-10T10:00:00.000Z' },
    sourceDocuments: [],
    outputPolicy: {
      outputMode: 'single_document',
      outputs: [{ outputId: 'out-1', fileNamePattern: 'bid.docx', label: '投标文件', partIds: ['part-1'], formats: ['docx'], required: true, order: 0, status: 'pending' }],
      packagingRules: {},
      evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' },
      unresolved: [],
    },
    parts: [{ partId: 'part-1', type: 'custom', name: '投标文件', order: 0, required: true, nodeIds: ['root', 'body'], styleProfileId: 'style-1', outputIds: ['out-1'], evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }],
    nodes: [{ nodeId: 'root', type: 'composite', name: 'root', order: 0, childIds: ['body'], partId: 'part-1', generationMode: 'fixed', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'unreviewed', status: 'draft' }, { nodeId: 'body', type: 'paragraph', name: 'body', order: 0, parentId: 'root', childIds: [], partId: 'part-1', generationMode: 'fixed', requirement: { required: false, emptyPolicy: 'warning' }, validationRuleIds: [], reviewStatus: 'unreviewed', status: 'draft' }],
    forms: [], tables: [], fields: [],
    styleProfiles: [{ styleProfileId: 'style-1', name: 'Default', page: { paperSize: 'a4', orientation: 'portrait', marginsCm: { top: 2, right: 2, bottom: 2, left: 2 }, sectionStart: 'next_page' }, font: { name: '宋体', sizeHalfPt: 24, color: '000000' }, paragraph: { alignment: 'both' } }],
    assets: [], validationRules: [], unresolvedItems: [], provenance: {},
    ...overrides,
  };
}

test('normalizes a valid BidDocumentIR and preserves its versioned content', () => {
  const result = normalizeAndValidateBidDocumentIR(minimalIr());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.documentId, 'bd-1');
  assert.equal(result.value.nodes.length, 2);
  assert.equal(result.issues.length, 0);
});

test('rejects schema-invalid IR without returning a normalized value', () => {
  const result = normalizeAndValidateBidDocumentIR(minimalIr({ projectId: 0 }));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'schema.invalid'));
});

test('rejects dangling node references and parent-child inconsistencies', () => {
  const input = minimalIr() as any;
  input.nodes[0].childIds = ['missing-node'];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'graph.dangling-reference'));
});

test('rejects cyclic node parent relationships', () => {
  const input = minimalIr() as any;
  input.nodes[0].parentId = 'body';
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'graph.cycle'));
});

test('rejects table grids whose cell spans exceed the declared row and column counts', () => {
  const input = minimalIr() as any;
  input.tables = [{ tableId: 'table-1', rowCount: 1, columnCount: 2, cells: [{ cellId: 'c1', row: 0, column: 0, rowSpan: 1, colSpan: 3, fieldIds: [] }], layout: 'fixed', repeatHeaderRows: 0, allowRowBreak: true, fieldIds: [], protectedStructure: true, evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'table.span-out-of-bounds'));
});

test('prevents confirmation while unresolved blocking issues remain', () => {
  const input = minimalIr({ status: 'confirmed', unresolvedItems: [{ id: 'u1', message: 'Output split unclear', severity: 'error', resolved: false }] });
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'review.blocking-unresolved'));
});

test('rejects duplicate identifiers across collections', () => {
  const input = minimalIr() as any;
  input.nodes.push({ ...input.nodes[1], nodeId: input.nodes[0].nodeId });
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'identity.duplicate'));
});

test('rejects overlapping cells in a table grid', () => {
  const input = minimalIr() as any;
  input.tables = [{ tableId: 'table-1', rowCount: 1, columnCount: 2, cells: [
    { cellId: 'c1', row: 0, column: 0, rowSpan: 1, colSpan: 2, fieldIds: [] },
    { cellId: 'c2', row: 0, column: 1, rowSpan: 1, colSpan: 1, fieldIds: [] },
  ], layout: 'fixed', repeatHeaderRows: 0, allowRowBreak: true, fieldIds: [], protectedStructure: true, evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'table.cell-overlap'));
});

test('rejects malformed ISO date-time values instead of ignoring the format keyword', () => {
  const input = minimalIr() as any;
  input.metadata.createdAt = 'tomorrow';
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'schema.invalid'));
});

test('does not mutate the caller-owned IR while validating and cloning it', () => {
  const input = minimalIr() as any;
  const before = structuredClone(input);
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, true);
  assert.deepEqual(input, before);
  if (result.ok) assert.notEqual(result.value, input);
});

test('rejects a node whose parent omits it from childIds', () => {
  const input = minimalIr() as any;
  input.nodes[0].childIds = [];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'graph.parent-child-mismatch'));
});

test('rejects references to missing style, table, form, field, and validation rule records', () => {
  const input = minimalIr() as any;
  input.nodes[1].styleProfileId = 'missing-style';
  input.nodes[1].tableId = 'missing-table';
  input.nodes[1].formId = 'missing-form';
  input.nodes[1].validationRuleIds = ['missing-rule'];
  input.forms = [{ formId: 'form-1', title: 'form', fieldIds: ['missing-field'], layoutNodeIds: [], signatureNodeIds: [], sealNodeIds: [], protectedStructure: true, evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  const codes = new Set(result.issues.map(issue => issue.code));
  assert.ok(codes.has('reference.missing-style'));
  assert.ok(codes.has('reference.missing-table'));
  assert.ok(codes.has('reference.missing-form'));
  assert.ok(codes.has('reference.missing-field'));
  assert.ok(codes.has('reference.missing-rule'));
});

test('enforces the IR semantic-version schema version', () => {
  const result = normalizeAndValidateBidDocumentIR(minimalIr({ schemaVersion: 'v1' }));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'schema.invalid'));
});

test('prevents confirming an empty structure or unresolved output policy', () => {
  const empty = normalizeAndValidateBidDocumentIR(minimalIr({ status: 'confirmed', parts: [], nodes: [], outputPolicy: { ...minimalIr().outputPolicy, outputMode: 'pending_review', outputs: [], unresolved: ['Need decide split'] } }));
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.ok(empty.issues.some(issue => issue.code === 'review.incomplete-structure'));
  assert.ok(empty.issues.some(issue => issue.code === 'review.unresolved-output-policy'));
});

test('checks part/output membership from both sides of the references', () => {
  const input = minimalIr() as any;
  input.parts[0].nodeIds = [];
  input.parts[0].outputIds = [];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'graph.part-mismatch'));
  assert.ok(result.issues.some(issue => issue.code === 'graph.output-part-mismatch'));
});

test('rejects duplicate cell identifiers within a fixed table', () => {
  const input = minimalIr() as any;
  input.tables = [{ tableId: 'table-1', rowCount: 1, columnCount: 2, cells: [
    { cellId: 'same', row: 0, column: 0, rowSpan: 1, colSpan: 1, fieldIds: [] },
    { cellId: 'same', row: 0, column: 1, rowSpan: 1, colSpan: 1, fieldIds: [] },
  ], layout: 'fixed', repeatHeaderRows: 0, allowRowBreak: true, fieldIds: [], protectedStructure: true, evidence: { refs: [], confidence: 'unknown', reviewStatus: 'unreviewed' }, reviewStatus: 'unreviewed' }];
  const result = normalizeAndValidateBidDocumentIR(input);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.issues.some(issue => issue.code === 'identity.duplicate'));
});
