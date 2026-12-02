import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import AdmZip from 'adm-zip';
import { compileAutoDocxTemplate, extractOfficialTypographyPaletteFromDocx } from './docxCompiler';

const PROJECT_NAME = 'XX 处理系统样机配套硬件采购';
const GRID = ['1500', '4500', '3000'] as const;
const COVER_MARGIN_TOP = '2200';
const BODY_MARGIN_TOP = '1134';
const INSTRUCTION_MARGIN_TOP = '2010';
const ANNEX_WIDTH = '16838';
const ANNEX_HEIGHT = '11906';

function documentXml(buffer: Buffer): string {
  return new AdmZip(buffer).getEntry('word/document.xml')!.getData().toString('utf8');
}

function stylesXml(buffer: Buffer): string {
  return new AdmZip(buffer).getEntry('word/styles.xml')?.getData().toString('utf8') || '';
}

function updateDocumentXml(buffer: Buffer, xml: string): Buffer {
  const zip = new AdmZip(buffer);
  zip.updateFile('word/document.xml', Buffer.from(xml, 'utf8'));
  return zip.toBuffer();
}

function paragraphSlice(xml: string, needle: string): string {
  const at = xml.indexOf(needle);
  assert.ok(at >= 0, `missing text: ${needle}`);
  const start = xml.lastIndexOf('<w:p', at);
  const end = xml.indexOf('</w:p>', at);
  assert.ok(start >= 0 && end > start, `paragraph bounds missing for ${needle}`);
  return xml.slice(start, end + '</w:p>'.length);
}

function sectPrList(xml: string): string[] {
  return [...xml.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map((match) => match[0]);
}

function tableGridWidths(xml: string): string[][] {
  return [...xml.matchAll(/<w:tblGrid\b[\s\S]*?<\/w:tblGrid>/g)].map((grid) => (
    [...grid[0].matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)].map((match) => match[1])
  ));
}

function cellWidthsInFirstTable(xml: string): string[] {
  const table = xml.match(/<w:tbl\b[\s\S]*?<\/w:tbl>/)?.[0] || '';
  const firstRow = table.match(/<w:tr\b[\s\S]*?<\/w:tr>/)?.[0] || '';
  return [...firstRow.matchAll(/<w:tcW\b[^>]*w:w="(\d+)"/g)].map((match) => match[1]);
}

function stripRunPropertiesAround(xml: string, needle: string): string {
  const slice = paragraphSlice(xml, needle);
  const stripped = slice.replace(/<w:r>(?:\s*<w:rPr>[\s\S]*?<\/w:rPr>)*/g, '<w:r>');
  return xml.replace(slice, stripped);
}

function cell(text: string, width: number): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    children: [new Paragraph(text)],
  });
}

function row(values: string[]): TableRow {
  return new TableRow({
    children: values.map((value, index) => cell(value, Number(GRID[index] || GRID[GRID.length - 1]))),
  });
}

async function officialTypographyFixture(): Promise<Buffer> {
  const packed = await Packer.toBuffer(new Document({
    styles: {
      default: {
        document: {
          run: { font: { ascii: 'Garamond', eastAsia: '宋体', hAnsi: 'Garamond' }, size: 24 },
        },
      },
      paragraphStyles: [{
        id: 'CoverTitle',
        name: '方正小标宋标题',
        basedOn: 'Normal',
        quickStyle: true,
        run: {
          font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' },
          size: 44,
        },
        paragraph: { alignment: AlignmentType.CENTER, spacing: { after: 200 } },
      }],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: Number(INSTRUCTION_MARGIN_TOP), right: 1440, bottom: 1440, left: 1440 },
          },
        },
        children: [
          new Paragraph({ text: '第一章 招标须知', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ text: '须知正文不应进入投标文件格式套版。' }),
        ],
      },
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: Number(COVER_MARGIN_TOP), right: 1800, bottom: 1800, left: 1800 },
          },
          titlePage: true,
        },
        children: [
          new Paragraph({ text: '投标文件格式', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            style: 'CoverTitle',
            children: [new TextRun({ text: '投 标 文 件' })],
          }),
          new Paragraph({ text: '项目名称：××××' }),
          new Paragraph({ text: '20××年××月××日' }),
        ],
      },
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: Number(BODY_MARGIN_TOP), right: 1134, bottom: 1134, left: 1134 },
          },
        },
        headers: { default: new Header({ children: [new Paragraph('投标文件')] }) },
        footers: { default: new Footer({ children: [new Paragraph('页码')] }) },
        children: [
          new Paragraph({ text: '投标函', heading: HeadingLevel.HEADING_2 }),
          new Paragraph({ text: '（招标人）：' }),
          new Paragraph({ text: '资格性和符合性审查索引表' }),
          new Table({
            width: { size: 9000, type: WidthType.DXA },
            columnWidths: GRID.map((value) => Number(value)),
            rows: [
              row(['序号', '资格性和符合性审查项目', '页码']),
              row(['……', '……', '……']),
            ],
          }),
        ],
      },
      {
        properties: {
          page: {
            size: { width: Number(ANNEX_WIDTH), height: Number(ANNEX_HEIGHT) },
            margin: { top: 720, right: 720, bottom: 720, left: 720 },
          },
        },
        children: [
          new Paragraph({ text: '第八章 附件', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ text: '这份附件不应进入投标文件格式套版。' }),
        ],
      },
    ],
  }));
  let xml = documentXml(packed);
  xml = stripRunPropertiesAround(xml, '投 标 文 件');
  const title = paragraphSlice(xml, '投 标 文 件');
  assert.match(title, /w:pStyle[^>]*w:val="CoverTitle"/);
  assert.doesNotMatch(title, /w:rFonts|w:eastAsia|w:sz /);
  return updateDocumentXml(packed, xml);
}

test('official export keeps cover style font, table column widths, and format section pagination', async () => {
  const source = await officialTypographyFixture();
  const sourceXml = documentXml(source);
  assert.match(stylesXml(source), /方正小标宋简体/);
  assert.ok(tableGridWidths(sourceXml).some((grid) => grid.join(',') === GRID.join(',')), sourceXml.slice(0, 200));
  const sourceSects = sectPrList(sourceXml);
  assert.ok(sourceSects.some((item) => item.includes(`w:top="${COVER_MARGIN_TOP}"`)), 'source cover section missing');
  assert.ok(sourceSects.some((item) => item.includes(`w:top="${BODY_MARGIN_TOP}"`)), 'source body section missing');
  assert.ok(sourceSects.some((item) => item.includes(`w:w="${ANNEX_WIDTH}"`) && item.includes(`w:h="${ANNEX_HEIGHT}"`)), 'source annex section missing');

  const palette = extractOfficialTypographyPaletteFromDocx(source);
  assert.ok(
    palette.headings.some((item) => (item.eastAsia || '').includes('小标宋') && item.size === 44),
    JSON.stringify(palette.headings),
  );

  const compiled = compileAutoDocxTemplate(source, [
    { title: '投标函', content: '根据招标文件要求，我单位提交投标文件参加投标，并承诺按期完成相关工作。' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: {
      项目名称: PROJECT_NAME,
      日期: '2025年××月××日',
    },
    indexTableSources: [{
      title: '资格性和符合性审查索引表',
      headers: ['序号', '资格性和符合性审查项目', '页码'],
      rows: [
        ['1.1', '具有独立承担民事责任的能力', '【待补充】'],
        ['1.2', '具有良好的商业信誉和健全的财务会计制度', '【待补充】'],
      ],
    }],
  });

  const xml = documentXml(compiled.buffer);
  assert.equal(compiled.scopeFound, true);
  assert.doesNotMatch(xml, /须知正文不应进入投标文件格式套版/);
  assert.doesNotMatch(xml, /这份附件不应进入投标文件格式套版/);
  assert.doesNotMatch(xml, /第八章 附件/);

  const coverTitle = paragraphSlice(xml, '投 标 文 件');
  assert.match(coverTitle, /w:pStyle[^>]*w:val="CoverTitle"/);
  assert.doesNotMatch(coverTitle, /w:eastAsia="宋体"/);
  assert.doesNotMatch(coverTitle, /Garamond/);
  assert.ok(
    /方正小标宋简体/.test(coverTitle) || /方正小标宋简体/.test(stylesXml(compiled.buffer)),
    'cover title lost 方正小标宋 typography',
  );

  assert.match(xml, new RegExp(PROJECT_NAME));
  assert.match(xml, /2025年××月××日/);

  const compiledSects = sectPrList(xml);
  assert.ok(compiledSects.some((item) => item.includes(`w:top="${COVER_MARGIN_TOP}"`)), 'cover section margins were dropped');
  assert.ok(compiledSects.some((item) => item.includes(`w:top="${BODY_MARGIN_TOP}"`)), 'format body section margins were dropped');
  assert.equal(compiledSects.some((item) => item.includes(`w:top="${INSTRUCTION_MARGIN_TOP}"`)), false, 'instruction section leaked into export');
  assert.equal(
    compiledSects.some((item) => item.includes(`w:w="${ANNEX_WIDTH}"`) && item.includes(`w:h="${ANNEX_HEIGHT}"`)),
    false,
    'annex landscape page size leaked into official format pagination',
  );
  assert.match(xml, /w:headerReference|投标文件/);

  const grids = tableGridWidths(xml);
  assert.ok(grids.some((grid) => grid.join(',') === GRID.join(',')), `official column widths changed: ${JSON.stringify(grids)}`);
  const cells = cellWidthsInFirstTable(xml);
  assert.deepEqual(cells.slice(0, 3), [...GRID], `official cell widths changed: ${JSON.stringify(cells)}`);
  assert.match(xml, /<w:tblLayout\b[^>]*w:type="fixed"/);
  assert.match(xml, /具有独立承担民事责任的能力/);
});
