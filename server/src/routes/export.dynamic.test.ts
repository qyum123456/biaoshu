import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Document, Paragraph, Table, TableCell, TableRow, Packer } from 'docx';
import AdmZip from 'adm-zip';
import { buildFixedFieldValues, buildGeneratedTemplateFillData } from './export';
import { compileAutoDocxTemplate } from '../bid-document/docxCompiler';

test('export field binding follows the uploaded template label', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Table({ rows: [new TableRow({ children: [
        new TableCell({ children: [new Paragraph('自定义验收方式')] }),
        new TableCell({ children: [new Paragraph('')] }),
      ] })] }),
    ] }],
  }));
  const values = buildFixedFieldValues(
    null,
    { bidAnalysisTasks: {}, globalFacts: [] },
    '自定义验收方式：现场验收并出具报告。',
    source,
  );
  const result = compileAutoDocxTemplate(source, [], { fixedFieldValues: values });
  assert.equal(result.filledFixedCount, 1);
  const xml = new AdmZip(result.buffer).getEntry('word/document.xml')!.getData().toString('utf8');
  assert.match(xml, /现场验收并出具报告/);
});

test('generated fixed fields and tables are mapped back into their original template positions', async () => {
  const source = await Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ text: '投标文件格式' }),
    new Paragraph({ text: '投标人信息' }),
    new Table({ rows: [new TableRow({ children: [
      new TableCell({ children: [new Paragraph('投标人名称')] }),
      new TableCell({ children: [new Paragraph('')] }),
    ] })] }),
    new Paragraph({ text: '开标一览表' }),
    new Table({ rows: [new TableRow({ children: [
      new TableCell({ children: [new Paragraph('项目名称')] }),
      new TableCell({ children: [new Paragraph('报价')] }),
    ] }), new TableRow({ children: [
      new TableCell({ children: [new Paragraph('')] }),
      new TableCell({ children: [new Paragraph('')] }),
    ] })] }),
  ] }] }));
  const outline = [
    { id: 'format-part-1-field-1', title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field' },
    { id: 'format-part-1-table-1', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' },
  ];
  const generated = buildGeneratedTemplateFillData(outline, {
    'format-part-1-field-1': { content: '某投标人有限公司' },
    'format-part-1-table-1': { content: '| 项目名称 | 报价 |\n|---|---|\n| 某采购项目 | 【待补充：投标报价】 |' },
  });
  assert.equal(generated.fields['投标人名称'], '某投标人有限公司');
  const result = compileAutoDocxTemplate(source, [], {
    fixedFieldValues: generated.fields,
    fixedTableSources: generated.tables,
  });
  assert.equal(result.filledFixedCount, 1);
  assert.equal(result.filledTableCellCount, 2);
  const xml = new AdmZip(result.buffer).getEntry('word/document.xml')!.getData().toString('utf8');
  assert.match(xml, /某投标人有限公司/);
  assert.match(xml, /某采购项目/);
  assert.match(xml, /投标报价/);
});

test('buildFixedFieldValues stores only bare official facts for short cover fields', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '项目名称：' }),
      new Paragraph({ text: '' }),
      new Paragraph({ text: '项目编号：' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const values = buildFixedFieldValues(
    { projectCode: 'DF25C1B1A0532', name: 'XX处理系统样机配套硬件采购' },
    { bidAnalysisTasks: {}, globalFacts: [] },
    '项目编号：DF25C1B1A0532。本编号严格依照招标文件公示信息填列，作为本项目投标文件的唯一标识索引，已确认。\n项目名称：XX处理系统样机配套硬件采购',
    source,
  );
  assert.equal(values['项目编号'], 'DF25C1B1A0532');
  assert.equal(values['项目名称'], 'XX处理系统样机配套硬件采购');
  assert.equal(values['授权代表签字'], undefined);
  const compiled = compileAutoDocxTemplate(source, [], { fixedFieldValues: values });
  const xml = new AdmZip(compiled.buffer).getEntry('word/document.xml')!.getData().toString('utf8');
  assert.equal([...xml.matchAll(/XX处理系统样机配套硬件采购/g)].length, 1);
  assert.match(xml, /DF25C1B1A0532/);
  assert.doesNotMatch(xml, /严格依照招标文件公示信息填列/);
});
