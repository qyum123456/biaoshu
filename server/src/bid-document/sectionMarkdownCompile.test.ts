import assert from 'node:assert/strict';
import { test } from 'node:test';
import AdmZip from 'adm-zip';
import { compileSectionMarkdownToDocx, inspectDocxTemplate, type OfficialTypographyPalette } from './docxCompiler';
import { rawSectionMarkdownBytes } from '../export/sectionDiagnostic';

const PRODUCT_HTML_TABLE = '<table><tr><td>序号</td><td>产品/系统名称</td><td>品牌</td><td>规格型号</td><td>单位</td><td>数量</td><td>生产/研制厂家</td><td>备注</td></tr><tr><td>1</td><td>服务器机柜(含KVM)</td><td>【待补充】</td><td>【待补充】</td><td>个</td><td>1</td><td>【待补充】</td><td>含KVM系统</td></tr><tr><td>2</td><td>交换机</td><td>【待补充】</td><td>【待补充】</td><td>个</td><td>1</td><td>【待补充】</td><td>网络交换设备</td></tr></table>';

const PRODUCT_SECTION_CONTENT = `为清晰界定本项目的交付范围与配置清单，将严格按照招标文件采购清单逐项落实配套硬件。具体交付设备清单如下表所示：
${PRODUCT_HTML_TABLE}
所有交付设备将同步提供完整的说明书、用户手册、质量保修卡及质检合格证等随附资料。`;

function getDocumentXml(buffer: Buffer): string {
  return new AdmZip(buffer).getEntry('word/document.xml')!.getData().toString('utf8');
}

function visibleDocumentText(xml: string): string {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
    .map((match) => match[1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'"))
    .join('');
}

function tableRowsFromBuffer(buffer: Buffer, tableIndex: number): string[][] {
  const rows = new Map<number, Array<{ col: number; text: string }>>();
  for (const anchor of inspectDocxTemplate(buffer).anchors) {
    const match = new RegExp(`^tbl:${tableIndex}:r:(\\d+):c:(\\d+)$`).exec(anchor.id);
    if (!match) continue;
    const list = rows.get(Number(match[1])) || [];
    list.push({ col: Number(match[2]), text: anchor.text });
    rows.set(Number(match[1]), list);
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, cells]) => cells.sort((left, right) => left.col - right.col).map((cell) => cell.text));
}

test('section Word compile turns an HTML table into a real w:tbl and does not dump tags', async () => {
  const buffer = await compileSectionMarkdownToDocx(PRODUCT_SECTION_CONTENT, {
    title: '1.1 产品构成/系统组成一览表',
  });
  const xml = getDocumentXml(buffer);
  const visible = visibleDocumentText(xml);
  assert.match(xml, /<w:tbl\b/);
  assert.match(visible, /1\.1 产品构成\/系统组成一览表/);
  assert.match(visible, /如下表所示：/);
  assert.match(visible, /随附资料/);
  assert.match(visible, /服务器机柜\(含KVM\)/);
  assert.match(visible, /【待补充】/);
  assert.doesNotMatch(visible, /<table|<tr|<td|<\/table>/i);
  assert.doesNotMatch(xml, /&lt;table|&lt;tr|&lt;td/);
  const tableIds = inspectDocxTemplate(buffer).bodyBlockIds.filter((id) => id.startsWith('tbl:'));
  assert.equal(tableIds.length, 1);
  const rows = tableRowsFromBuffer(buffer, 0);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].slice(0, 3), ['序号', '产品/系统名称', '品牌']);
  assert.equal(rows[1][1], '服务器机柜(含KVM)');
  assert.equal(rows[1][2], '【待补充】');
});

test('section Word compile turns a pipe table into a real w:tbl', async () => {
  const markdown = [
    '实施安排如下：',
    '',
    '| 阶段 | 周期 | 成果 |',
    '| --- | --- | --- |',
    '| 准备 | 5个工作日 | 实施计划书 |',
    '| 安装 | 【待补充】 | 验收纪要 |',
    '',
    '以上周期可根据现场条件调整。',
  ].join('\n');
  const buffer = await compileSectionMarkdownToDocx(markdown, { title: '进度安排' });
  const xml = getDocumentXml(buffer);
  const visible = visibleDocumentText(xml);
  assert.match(xml, /<w:tbl\b/);
  assert.match(visible, /实施安排如下：/);
  assert.match(visible, /可根据现场条件调整/);
  assert.doesNotMatch(visible, /\| 阶段 \||\| ---/);
  const rows = tableRowsFromBuffer(buffer, 0);
  assert.deepEqual(rows[0], ['阶段', '周期', '成果']);
  assert.equal(rows[1][0], '准备');
  assert.equal(rows[2][1], '【待补充】');
});

test('section Word compile uses official typography palette fonts when provided', async () => {
  const typography: OfficialTypographyPalette = {
    body: { ascii: '仿宋', eastAsia: '仿宋', hAnsi: '仿宋', size: 22, layout: {} },
    headings: [{ ascii: '华文中宋', eastAsia: '华文中宋', hAnsi: '华文中宋', size: 36, level: 1, layout: {} }],
    tableHeader: { ascii: '黑体', eastAsia: '黑体', hAnsi: '黑体', size: 22 },
    tableData: { ascii: '仿宋', eastAsia: '仿宋', hAnsi: '仿宋', size: 22 },
  };
  const buffer = await compileSectionMarkdownToDocx('这是一段诊断正文。', {
    title: '诊断标题',
    typography,
  });
  const xml = getDocumentXml(buffer);
  assert.match(xml, /w:eastAsia="华文中宋"/);
  assert.match(xml, /w:eastAsia="仿宋"/);
  assert.match(xml, /w:val="22"/);
  assert.match(xml, /w:val="36"/);
});

test('markdown export path leaves the section content string unchanged', () => {
  const content = `${PRODUCT_SECTION_CONTENT}\n\n- trailing spaces  \n\`\`\`mermaid\nflowchart LR\nA-->B\n\`\`\`\n`;
  const bytes = rawSectionMarkdownBytes(content);
  assert.equal(bytes.toString('utf8'), content);
  assert.equal(rawSectionMarkdownBytes('').toString('utf8'), '');
});
