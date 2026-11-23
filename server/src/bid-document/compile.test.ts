import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Document, Paragraph, Table, TableCell, TableRow, Packer } from 'docx';
import AdmZip from 'adm-zip';
import { compileBidDocumentTemplate } from './compile';
import { inspectDocxTemplate } from './docxCompiler';
import type { BidDocumentIR } from './types';

async function template(): Promise<Buffer> {
  const doc = new Document({ sections: [{ children: [
    new Paragraph('招标要求'), new Paragraph('投标文件格式'), new Paragraph('技术方案'), new Paragraph(''),
    new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('投标人名称')] }), new TableCell({ children: [new Paragraph('')] })] })] }),
    new Paragraph('格式结束'),
  ] }] });
  return Packer.toBuffer(doc);
}

function extractText(buffer: Buffer): string {
  return new AdmZip(buffer).getEntry('word/document.xml')!.getData().toString('utf8');
}

test('compiles confirmed fields and generated sections only into their selected template anchors', async () => {
  const sourceFile = await template();
  const inspection = inspectDocxTemplate(sourceFile);
  const body = inspection.anchors.find(anchor => anchor.kind === 'paragraph' && anchor.text === '技术方案')!;
  const nameCell = inspection.anchors.find(anchor => anchor.kind === 'table-cell' && anchor.text === '')!;
  const ir = {
    status: 'confirmed',
    metadata: {},
    provenance: {
      sourceFiles: [{ sourceId: 'source-1', fileName: 'tender.docx', sourceFileHash: inspection.sourceFileHash }],
      templateScope: { sourceId: 'source-1', sourceFileHash: inspection.sourceFileHash, startBlockId: 'p:1', endBlockId: 'p:4', startBlockIndex: 1, endBlockIndex: 5 },
    },
    fields: [{ fieldId: 'company', label: '投标人名称', dataType: 'company', required: true, value: '甲公司', candidates: [], verificationRequired: false, reviewStatus: 'confirmed', emptyPolicy: 'error', validationRuleIds: [], templateAnchor: nameCell }],
    nodes: [{ nodeId: 'technical-plan', type: 'generated_content', name: '技术方案', order: 0, childIds: [], partId: 'part-1', generationMode: 'ai_generate', requirement: { required: true, emptyPolicy: 'error' }, validationRuleIds: [], reviewStatus: 'confirmed', status: 'confirmed', templateAnchor: { ...body, mode: 'after' } }],
  } as unknown as BidDocumentIR;
  const result = compileBidDocumentTemplate({ ir, sourceFile, outline: [{ id: 'technical-plan', content: '第一章实施方案' }] });
  const xml = extractText(result.buffer);
  assert.match(xml, /甲公司/);
  assert.match(xml, /第一章实施方案/);
  assert.doesNotMatch(xml, /招标要求/);
  assert.match(xml, /投标文件格式/);
  assert.match(xml, /格式结束/);
  assert.equal(result.filledCount, 2);
});

test('locks the full original Word template when a project has one source file', async () => {
  const sourceFile = await template();
  const inspection = inspectDocxTemplate(sourceFile);
  const nameCell = inspection.anchors.find(anchor => anchor.kind === 'table-cell' && anchor.text === '')!;
  const ir = {
    status: 'confirmed',
    metadata: {},
    provenance: { sourceFiles: [{ sourceId: 'source-1', fileName: 'tender.docx', sourceFileHash: inspection.sourceFileHash }] },
    fields: [{ fieldId: 'company', label: 'company', dataType: 'company', required: true, value: 'Acme', candidates: [], verificationRequired: false, reviewStatus: 'confirmed', emptyPolicy: 'error', validationRuleIds: [], templateAnchor: nameCell }],
    nodes: [],
  } as unknown as BidDocumentIR;
  const result = compileBidDocumentTemplate({ ir, sourceFile });
  const xml = extractText(result.buffer);
  assert.match(xml, /招标要求/);
  assert.match(xml, /Acme/);
});

test('refuses to compile when a required value has no confirmed template anchor', async () => {
  const sourceFile = await template();
  const inspection = inspectDocxTemplate(sourceFile);
  const ir = {
    status: 'confirmed',
    provenance: { sourceFiles: [{ sourceId: 'source-1', fileName: 'tender.docx', sourceFileHash: inspection.sourceFileHash }], templateScope: { sourceId: 'source-1', sourceFileHash: inspection.sourceFileHash, startBlockId: 'p:1', endBlockId: 'p:4', startBlockIndex: 1, endBlockIndex: 5 } },
    fields: [{ fieldId: 'company', label: '投标人名称', required: true, value: '甲公司', dataType: 'company', reviewStatus: 'confirmed' }],
    nodes: [],
  } as unknown as BidDocumentIR;
  assert.throws(() => compileBidDocumentTemplate({ ir, sourceFile }), /绑定原始 Word 填写位置/);
});
