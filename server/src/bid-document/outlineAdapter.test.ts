import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BidDocumentIR } from './types';
import { buildOutlineFromConfirmedBidDocument, getBidDocumentOutlineReadiness } from './outlineAdapter';

const evidence = { refs: [], confidence: 'unknown', reviewStatus: 'confirmed' } as const;
const base = {
  schema: 'bid-document-ir', schemaVersion: '1.0.0', documentId: 'bd-1', projectId: 1, version: 2, status: 'confirmed',
  metadata: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  sourceDocuments: [], outputPolicy: { outputMode: 'single_document', outputs: [], packagingRules: {}, evidence, unresolved: [] },
  parts: [{ partId: 'part-1', type: 'technical', name: '技术响应', order: 0, required: true, nodeIds: ['root-1', 'node-form', 'node-plan'], styleProfileId: 'style-1', outputIds: [], evidence, reviewStatus: 'confirmed' }],
  nodes: [
    { nodeId: 'root-1', type: 'composite', name: '技术响应', order: 0, childIds: ['node-form', 'node-plan'], partId: 'part-1', generationMode: 'fixed', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'confirmed', status: 'confirmed' },
    { nodeId: 'node-plan', type: 'generated_content', name: '技术方案', order: 1, parentId: 'root-1', childIds: [], partId: 'part-1', generationMode: 'ai_generate', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'confirmed', status: 'confirmed', metadata: { tenderInstructions: '按技术评分标准编写方案。' } },
    { nodeId: 'node-form', type: 'fixed_form', name: '技术偏离表', order: 0, parentId: 'root-1', childIds: [], partId: 'part-1', generationMode: 'manual_review', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'confirmed', status: 'confirmed', metadata: { fieldIds: ['field-1'], tenderInstructions: '逐项说明偏离。' } },
  ],
  forms: [], tables: [], fields: [{ fieldId: 'field-1', label: '投标人响应内容', dataType: 'multiline', required: true, candidates: [], verificationRequired: true, reviewStatus: 'confirmed', emptyPolicy: 'error', displayValue: '对照技术指标逐条填写', validationRuleIds: [] }],
  styleProfiles: [], assets: [], validationRules: [], unresolvedItems: [], provenance: {},
} as unknown as BidDocumentIR;

test('adapts a confirmed format without reordering sections and marks only generated-content nodes for AI', () => {
  const outline = buildOutlineFromConfirmedBidDocument(base);
  assert.equal(outline[0].title, '技术响应');
  assert.deepEqual(outline[0].children?.map(node => node.title), ['技术偏离表', '技术方案']);
  assert.equal(outline[0].children?.[0].contentMode, 'template-fill');
  assert.equal(outline[0].children?.[0].hiddenFromOutline, false);
  assert.match(outline[0].children?.[0].description || '', /投标人响应内容/);
  assert.equal(outline[0].children?.[1].contentMode, 'ai-generate');
});

test('keeps meaningful root headings that differ from the file-part label', () => {
  const ir = structuredClone(base);
  ir.nodes[0].name = '第一章 投标文件格式';
  const outline = buildOutlineFromConfirmedBidDocument(ir);
  assert.equal(outline[0].title, '技术响应');
  assert.equal(outline[0].children?.[0].title, '第一章 投标文件格式');
  assert.deepEqual(outline[0].children?.[0].children?.map(node => node.title), ['技术偏离表', '技术方案']);
});

test('requires the latest source-backed bid-document draft to be confirmed before outline generation', () => {
  const ir = structuredClone(base);
  ir.provenance.sourceFiles = [{ sourceId: 'tender-1', fileName: 'tender.docx', sourceFileHash: 'hash' }];
  assert.equal(getBidDocumentOutlineReadiness('draft', ir), 'needs-confirmation');
  assert.equal(getBidDocumentOutlineReadiness('confirmed', { ...ir, status: 'draft' }), 'needs-confirmation');
  assert.equal(getBidDocumentOutlineReadiness('confirmed', { ...ir, status: 'confirmed' }), 'confirmed');
  assert.equal(getBidDocumentOutlineReadiness('draft', { ...ir, provenance: {} }), 'unrelated');
});
