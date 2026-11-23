import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import { importDocxStyleConfig } from './docxStyleImport';

test('DOCX template import exposes uploaded content for the template preview', async () => {
  const document = new Document({
    sections: [{
      children: [
        new Paragraph({ text: '医院信息化建设投标模板', heading: HeadingLevel.HEADING_1 }),
        new Paragraph('这是上传模板中的独有内容。'),
        new Table({ rows: [
          new TableRow({ children: [new TableCell({ children: [new Paragraph('模板字段')] }), new TableCell({ children: [new Paragraph('填写要求')] })] }),
          new TableRow({ children: [new TableCell({ children: [new Paragraph('项目名称')] }), new TableCell({ children: [new Paragraph('医院名称')] })] }),
        ] }),
      ],
    }],
  });
  const buffer = await Packer.toBuffer(document);
  const imported = importDocxStyleConfig(buffer, { template_name: '测试模板' }) as {
    template_preview?: { blocks?: Array<{ text?: string }> };
  };
  const text = (imported.template_preview?.blocks || []).map((block) => block.text || '').join('\n');
  assert.match(text, /医院信息化建设投标模板/);
  assert.match(text, /这是上传模板中的独有内容/);
  const table = imported.template_preview?.blocks?.find((block) => Array.isArray((block as { rows?: unknown }).rows)) as { rows?: string[][] } | undefined;
  assert.deepEqual(table?.rows, [['模板字段', '填写要求'], ['项目名称', '医院名称']]);
});
