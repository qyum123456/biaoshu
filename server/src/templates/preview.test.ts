import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import { setFileParserSettingsLoader } from '../document/parser';
import { parseTemplatePreview } from './preview';

test('template preview uses the configured document parser', async () => {
  setFileParserSettingsLoader(async () => ({
    provider: 'local',
    mineruToken: '',
    model: 'vlm',
    ocr: true,
    formula: true,
    table: true,
    language: 'ch',
  }));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'template-preview-test-'));
  const filePath = path.join(tempDir, 'configured-parser-template.docx');
  try {
    const document = new Document({
      sections: [{ children: [
        new Paragraph({ text: '配置解析器标题', heading: HeadingLevel.HEADING_1 }),
        new Paragraph('由系统文件解析方式提取的独有内容。'),
        new Table({ rows: [
          new TableRow({ children: [new TableCell({ children: [new Paragraph('字段')] }), new TableCell({ children: [new Paragraph('值')] })] }),
          new TableRow({ children: [new TableCell({ children: [new Paragraph('项目类型')] }), new TableCell({ children: [new Paragraph('医院')] })] }),
        ] }),
      ] }],
    });
    await fs.writeFile(filePath, await Packer.toBuffer(document));

    const preview = await parseTemplatePreview(filePath);
    assert.equal(preview.parser_label, '本地解析');
    assert.match(preview.markdown, /由系统文件解析方式提取的独有内容/);
    assert.match(preview.markdown, /<table[\s>]/i);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
