import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AlignmentType, Document, HeadingLevel, Paragraph, Table, TableCell, TableRow, Packer, TextRun } from 'docx';
import AdmZip from 'adm-zip';
import { classifyOfficialSlot, compileAnchoredDocx, compileAutoDocxTemplate, detectFormatScopeCandidates, extractBareFact, formatHeadingTitlesEquivalent, inspectDocxTemplate, isAllowedOfficialTitle, patchCompiledDocx, normalizeTemplateTitle, parseGeneratedTableSources, resolveFormatScopeRange, stripGeneratedTablesFromText, titlesEquivalent } from './docxCompiler';

async function fixture(): Promise<Buffer> {
  const document = new Document({
    sections: [{
      children: [
        new Paragraph({ text: '招标文件要求' }),
        new Paragraph({ text: '投标文件格式' }),
        new Paragraph({ text: '供应商名称' }),
        new Paragraph({ text: '' }),
        new Table({ rows: [new TableRow({ children: [
          new TableCell({ children: [new Paragraph('项目名称')] }),
          new TableCell({ children: [new Paragraph('（填写项目名称）')] }),
        ] })] }),
        new Paragraph({ text: '原有签章说明' }),
      ]
    }]
  });
  return Packer.toBuffer(document);
}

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
    .map(([, cells]) => cells.sort((a, b) => a.col - b.col).map((cell) => cell.text));
}

const PRODUCT_HTML_TABLE = '<table><tr><td>序号</td><td>产品/系统名称</td><td>品牌</td><td>规格型号</td><td>单位</td><td>数量</td><td>生产/研制厂家</td><td>备注</td></tr><tr><td>1</td><td>服务器机柜(含KVM)</td><td>【待补充】</td><td>【待补充】</td><td>个</td><td>1</td><td>【待补充】</td><td>含KVM系统</td></tr><tr><td>2</td><td>交换机</td><td>【待补充】</td><td>【待补充】</td><td>个</td><td>1</td><td>【待补充】</td><td>网络交换设备</td></tr><tr><td>3</td><td>服务器</td><td>【待补充】</td><td>【待补充】</td><td>台</td><td>2</td><td>【待补充】</td><td>核心计算设备</td></tr><tr><td>4</td><td>磁盘阵列</td><td>【待补充】</td><td>【待补充】</td><td>个</td><td>1</td><td>【待补充】</td><td>数据存储设备</td></tr><tr><td>5</td><td>UPS电源</td><td>【待补充】</td><td>【待补充】</td><td>个</td><td>1</td><td>【待补充】</td><td>不间断电源</td></tr><tr><td>6</td><td>显控台(含计算机+双屏显示器)</td><td>【待补充】</td><td>【待补充】</td><td>台</td><td>3</td><td>【待补充】</td><td>含计算机与双屏显示器</td></tr><tr><td>7</td><td>北斗接收终端</td><td>【待补充】</td><td>【待补充】</td><td>套</td><td>5</td><td>【待补充】</td><td>卫通接收设备</td></tr><tr><td>8</td><td>信号转换模块</td><td>【待补充】</td><td>【待补充】</td><td>套</td><td>1</td><td>【待补充】</td><td>信号转换设备</td></tr><tr><td>9</td><td>随机文件(说明书、用户手册、质量保修卡、质检合格证等)</td><td>【待补充】</td><td>【待补充】</td><td>套</td><td>1</td><td>【待补充】</td><td>按实际供货设备配套提供</td></tr></table>';

const PRODUCT_SECTION_CONTENT = `为清晰界定本项目的交付范围与配置清单，中科思创将严格按照招标文件采购清单逐项落实配套硬件、相关设备及其随机文件的供货与交付工作。具体交付设备清单如下表所示：
${PRODUCT_HTML_TABLE}
所有交付设备将同步提供完整的说明书、用户手册、质量保修卡及质检合格证等随附资料。`;

test('fills confirmed paragraph and table-cell anchors while preserving other package parts', async () => {
  const original = await fixture();
  const originalZip = new AdmZip(original);
  const inspection = inspectDocxTemplate(original);
  const nameCell = inspection.anchors.find(anchor => anchor.kind === 'table-cell' && anchor.text === '（填写项目名称）');
  const contentParagraph = inspection.anchors.find(anchor => anchor.kind === 'paragraph' && anchor.text === '');
  assert.ok(nameCell && contentParagraph);
  const stylesBefore = originalZip.getEntry('word/styles.xml')!.getData();
  const result = compileAnchoredDocx(original, [
    { anchor: nameCell, value: '示例采购项目' },
    { anchor: contentParagraph, value: '供应商名称：甲公司\n联系人：张三' },
  ]);
  const resultZip = new AdmZip(result);
  const xml = getDocumentXml(result);
  assert.match(xml, /示例采购项目/);
  assert.match(xml, /供应商名称：甲公司/);
  assert.match(xml, /<w:br\s*\/>/);
  assert.match(xml, /招标文件要求/);
  assert.match(xml, /原有签章说明/);
  assert.deepEqual(resultZip.getEntry('word/styles.xml')!.getData(), stylesBefore);
});

test('can retain only an explicitly confirmed template range', async () => {
  const original = await fixture();
  const inspection = inspectDocxTemplate(original);
  const output = compileAnchoredDocx(original, [], {
    sourceFileHash: inspection.sourceFileHash,
    startBlockId: 'p:1',
    endBlockId: 'p:4',
    startBlockIndex: 1,
    endBlockIndex: 5,
  });
  const xml = getDocumentXml(output);
  assert.doesNotMatch(xml, /招标文件要求/);
  assert.match(xml, /投标文件格式/);
  assert.match(xml, /原有签章说明/);
});

test('auto-fills matching headings while retaining the original Word package', async () => {
  const original = await fixture();
  const result = compileAutoDocxTemplate(original, [{
    id: 'plan',
    title: '投标文件格式',
    content: '本节内容直接写入原始 Word 的正文位置。',
    children: [],
  }]);
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.filledCount, 1);
  assert.equal(result.scopeFound, true);
  assert.deepEqual(result.unmatchedTitles, []);
  assert.doesNotMatch(xml, /招标文件要求/);
  assert.match(xml, /本节内容直接写入原始 Word 的正文位置/);
  assert.match(xml, /投标文件格式/);
});

test('does not insert content at a merely similar template heading', async () => {
  const original = await fixture();
  const result = compileAutoDocxTemplate(original, [{
    title: '投标文件格式说明',
    content: '不得插入错误位置。',
  }]);
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.filledCount, 0);
  assert.deepEqual(result.unmatchedTitles, ['投标文件格式说明']);
  assert.doesNotMatch(xml, /不得插入错误位置/);
  assert.doesNotMatch(xml, /招标文件要求/);
});

test('only fills headings explicitly marked as generated content', async () => {
  const original = await fixture();
  const result = compileAutoDocxTemplate(original, [{
    title: '投标文件格式',
    content: '不应写入固定格式标题。',
  }], { allowedTitles: new Set(['技术方案']) });
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.filledCount, 0);
  assert.match(xml, /投标文件格式/);
  assert.doesNotMatch(xml, /不应写入固定格式标题/);
});

test('reports fixed format nodes preserved in the source template', async () => {
  const original = await fixture();
  const result = compileAutoDocxTemplate(original, [], {
    fixedTitles: new Set(['投标文件格式', '不存在的固定表单']),
  });
  assert.equal(result.preservedFixedCount, 1);
  assert.deepEqual(result.unmatchedFixedTitles, ['不存在的固定表单']);
});

test('keeps generated and fixed fill statistics separate', async () => {
  const original = await fixture();
  const result = compileAutoDocxTemplate(original, [], {
    fixedFieldValues: { projectName: '项目' },
  });
  assert.equal(result.filledCount, 0);
  assert.equal(result.filledFixedCount, 0);
});

test('fills a template-specific field without a built-in field name', async () => {
  const document = new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Table({ rows: [new TableRow({ children: [
        new TableCell({ children: [new Paragraph('装备承制单位资格类型')] }),
        new TableCell({ children: [new Paragraph('')] }),
      ] })] }),
    ] }],
  });
  const original = await Packer.toBuffer(document);
  const result = compileAutoDocxTemplate(original, [], {
    fixedFieldValues: { 装备承制单位资格类型: '专用装备' },
  });
  assert.equal(result.filledCount, 0);
  assert.equal(result.filledFixedCount, 1);
  assert.match(getDocumentXml(result.buffer), /专用装备/);
});

test('fills the matching fixed template table from generated rows using its title and columns', async () => {
  const document = new Document({ sections: [{ children: [
    new Paragraph({ text: '投标文件格式' }),
    new Paragraph({ text: '开标一览表' }),
    new Table({ rows: [new TableRow({ children: [
      new TableCell({ children: [new Paragraph('开标一览表')] }),
      new TableCell({ children: [new Paragraph('')] }),
    ] }), new TableRow({ children: [
      new TableCell({ children: [new Paragraph('项目名称')] }),
      new TableCell({ children: [new Paragraph('报价')] }),
    ] }), new TableRow({ children: [
      new TableCell({ children: [new Paragraph('')] }),
      new TableCell({ children: [new Paragraph('')] }),
    ] })] }),
  ] }] });
  const original = await Packer.toBuffer(document);
  const result = compileAutoDocxTemplate(original, [], {
    fixedTableSources: [{ title: '开标一览表', headers: ['项目名称', '报价'], rows: [['某项目', '【待补充：投标报价】']] }],
  });
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.filledTableCellCount, 2);
  assert.match(xml, /某项目/);
  assert.match(xml, /投标报价/);
});

test('detects nonstandard format headings from tender evidence', () => {
  const candidates = detectFormatScopeCandidates('第七章 响应文件组成及格式\n投标文件编制说明\n技术要求');
  assert.ok(candidates.some(item => item.normalizedHeading === normalizeTemplateTitle('响应文件组成及格式')));
  assert.ok(candidates.some(item => item.normalizedHeading === normalizeTemplateTitle('投标文件编制说明')));
});

test('matches semantic format-heading aliases between Markdown and Word', () => {
  assert.equal(formatHeadingTitlesEquivalent('响应文件组成及格式', '投标文件格式'), true);
  assert.equal(formatHeadingTitlesEquivalent('第七章 响应文件组成及格式', '一、投标文件格式'), true);
  assert.equal(formatHeadingTitlesEquivalent('技术文件格式', '商务文件格式'), false);
});

test('inherits the following body style when inserting after a centered heading', async () => {
  const original = await fixture();
  const inspection = inspectDocxTemplate(original);
  const heading = inspection.anchors.find(anchor => anchor.kind === 'paragraph' && anchor.text === '投标文件格式')!;
  const result = compileAnchoredDocx(original, [{ anchor: { ...heading, mode: 'after' }, value: '正文应使用相邻普通段落样式。' }]);
  const xml = getDocumentXml(result);
  const inserted = xml.slice(xml.indexOf('正文应使用相邻普通段落样式'));
  assert.doesNotMatch(inserted.slice(0, 300), /w:jc w:val="center"/);
  assert.match(xml, /正文应使用相邻普通段落样式/);
});

function paragraphSliceAround(xml: string, text: string): string {
  const at = xml.indexOf(text);
  assert.ok(at >= 0, `missing text: ${text}`);
  const start = xml.lastIndexOf('<w:p', at);
  const end = xml.indexOf('</w:p>', at);
  assert.ok(start >= 0 && end > start, `paragraph bounds missing for: ${text}`);
  return xml.slice(start, end);
}

function paragraphStyleVal(paragraphXml: string): string | undefined {
  return paragraphXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1];
}

test('inserted body after Heading 3 does not inherit the heading style, while real titles stay', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '商务部分格式', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({
          heading: HeadingLevel.HEADING_3,
          children: [new TextRun({ text: '投标函', font: { hint: 'eastAsia' } })],
        }),
        new Paragraph({
          children: [new TextRun({ text: '投标函', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
          spacing: { after: 240 },
        }),
        new Paragraph({ text: '×××××××××××（招标人）：' }),
        new Paragraph({ text: '技术部分格式', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({ text: '技术方案', heading: HeadingLevel.HEADING_3 }),
        new Paragraph({
          children: [new TextRun({ text: '技术方案', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({ text: '投标人应根据技术要求及技术评分标准提供相应方案及证明材料，格式自拟。' }),
      ],
    }],
  }));
  const before = getDocumentXml(source);
  const heading3Ids = new Set(
    [...before.matchAll(/<w:pStyle\b[^>]*w:val="([^"]+)"/g)].map((match) => match[1]),
  );
  const bidLetterHeadingStyle = paragraphStyleVal(paragraphSliceAround(before, '投标函'));
  assert.ok(bidLetterHeadingStyle, 'fixture Heading 3 style missing');
  const result = compileAutoDocxTemplate(source, [
    { title: '投标函', content: '致：某部、东风国际招标有限公司：\n\n根据贵单位编号为DF25C1B1A0532的招标文件要求，中科思创提交投标文件参加投标。' },
    { title: '技术方案', content: '中科思创将提供完整的设计方案与各项技术指标符合性说明，并明确设备部署与恢复流程。' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
  });
  const xml = getDocumentXml(result.buffer);
  const visible = visibleDocumentText(xml);
  assert.equal(visible.includes('致：某部、东风国际招标有限公司：'), false, 'must not prepend a second letter before the official title');
  assert.match(visible, /×××××××××××（招标人）：/);
  const insertedTech = paragraphSliceAround(xml, '中科思创将提供完整的设计方案与各项技术指标符合性说明');
  assert.notEqual(paragraphStyleVal(insertedTech), bidLetterHeadingStyle, insertedTech);
  assert.equal(/<w:pStyle\b[^>]*w:val="(?:Heading3|3|4)"/.test(insertedTech), false, insertedTech);
  assert.doesNotMatch(insertedTech, /方正小标宋/);
  assert.match(paragraphSliceAround(xml, '投标函'), new RegExp(`<w:pStyle\\b[^>]*w:val="${bidLetterHeadingStyle}"`));
  assert.match(xml, /w:eastAsia="方正小标宋简体"/);
  assert.match(xml, /投标函/);
  assert.match(xml, /技术方案/);
  assert.equal(visible.includes('格式自拟'), false, 'self-draft leftover should be replaced by generated body');
  const techTitleAt = visible.indexOf('技术方案');
  const techBodyAt = visible.indexOf('中科思创将提供完整的设计方案与各项技术指标符合性说明');
  const secondTechTitleAt = visible.indexOf('技术方案', techTitleAt + 1);
  assert.ok(secondTechTitleAt >= 0 && techBodyAt > secondTechTitleAt, 'generated body must follow the official visual title');
  // Official visible titles must remain, and long generated body must not become a heading style.
  const headingStyleCount = (xml.match(new RegExp(`<w:pStyle\\b[^>]*w:val="${bidLetterHeadingStyle}"`, 'g')) || []).length;
  assert.ok(headingStyleCount <= 2, `Heading 3 count exploded to ${headingStyleCount}`);
  void heading3Ids;
});

test('cleans markdown markers and converts pipe tables into real Word tables', async () => {
  const original = await fixture();
  const inspection = inspectDocxTemplate(original);
  const heading = inspection.anchors.find(anchor => anchor.kind === 'paragraph' && anchor.text === '投标文件格式')!;
  const result = compileAutoDocxTemplate(original, [{
    title: '投标文件格式',
    content: '**响应说明**\n| 项目 | 响应 |\n|---|---|\n| 供货 | 满足 |',
  }]);
  const xml = getDocumentXml(result.buffer);
  const visible = visibleDocumentText(xml);
  assert.match(visible, /响应说明/);
  assert.match(xml, /<w:tbl\b/);
  assert.match(visible, /供货/);
  assert.match(visible, /满足/);
  assert.doesNotMatch(visible, /项目；响应/);
  assert.doesNotMatch(xml, /\*\*响应说明\*\*/);
  assert.doesNotMatch(xml, /\|---\|---\|/);
  void heading;
});

test('rejects stale, duplicate, and empty fills without returning a modified package', async () => {
  const original = await fixture();
  const inspection = inspectDocxTemplate(original);
  const anchor = inspection.anchors.find(item => item.kind === 'paragraph' && item.text === '')!;
  assert.throws(() => compileAnchoredDocx(original, [{ anchor: { ...anchor, expectedText: '其他内容' }, value: '甲公司' }]), /changed since review/);
  assert.throws(() => compileAnchoredDocx(original, [{ anchor, value: '甲公司' }, { anchor, value: '乙公司' }]), /more than once/);
  assert.throws(() => compileAnchoredDocx(original, [{ anchor, value: ' ' }]), /is empty/);
  assert.throws(() => compileAnchoredDocx(original, [{ anchor: { ...anchor, sourceFileHash: '0'.repeat(64) }, value: '甲公司' }]), /hash does not match/);
});

test('patchCompiledDocx can replace already filled text without rebuilding the package', async () => {
  const original = await fixture();
  const compiled = compileAutoDocxTemplate(original, [{
    id: 'plan',
    title: '投标文件格式',
    content: '初次填写内容',
  }]);
  const filled = inspectDocxTemplate(compiled.buffer).anchors.find(item => item.kind === 'paragraph' && item.text.includes('初次填写内容'));
  assert.ok(filled);
  const patched = patchCompiledDocx(compiled.buffer, [{ anchor: { ...filled, mode: 'replace' }, value: '用户修订后的内容' }]);
  const xml = getDocumentXml(patched);
  assert.match(xml, /用户修订后的内容/);
  assert.doesNotMatch(xml, /初次填写内容/);
});

test('extractBareFact keeps only the official short value and drops commentary', () => {
  assert.equal(
    extractBareFact('项目编号', 'DF25C1B1A0532。本编号严格依照招标文件公示信息填列，作为本项目投标文件的唯一标识索引，已确认。'),
    'DF25C1B1A0532',
  );
  assert.equal(
    extractBareFact('项目名称', 'XX处理系统样机配套硬件采购\nXX处理系统样机配套硬件采购'),
    'XX处理系统样机配套硬件采购',
  );
  assert.equal(extractBareFact('项目名称', 'XX处理系统样机配套硬件采购'), 'XX处理系统样机配套硬件采购');
  assert.equal(extractBareFact('授权代表（签字）', '本栏应由授权代表亲笔签署，不得以打印件代替。'), undefined);
});

test('title aliases match official wording without confusing similar headings', () => {
  assert.equal(titlesEquivalent('附件1：投标人基本信息表', '投标人基本情况表'), true);
  assert.equal(titlesEquivalent('投标人基本信息表（格式）', '投标人基本信息表'), true);
  assert.equal(titlesEquivalent('投标文件格式说明', '投标文件格式'), false);
  assert.equal(titlesEquivalent('技术方案', '技术实施方案'), false);
});

test('short official fields are filled once with a bare fact and never padded with prose', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '项目名称：' }),
      new Paragraph({ text: '' }),
      new Paragraph({ text: '项目编号：' }),
      new Paragraph({ text: '' }),
      new Paragraph({ text: '附件1：投标人基本情况表' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(source, [
    { title: '项目名称', content: 'XX处理系统样机配套硬件采购\nXX处理系统样机配套硬件采购' },
    { title: '项目名称', content: 'XX处理系统样机配套硬件采购' },
    { title: '项目编号', content: 'DF25C1B1A0532。本编号严格依照招标文件公示信息填列，作为本项目投标文件的唯一标识索引，已确认。' },
    { title: '投标人基本信息表', content: '投标人主体资格已按招标文件要求准备。' },
  ], {
    fixedFieldValues: {
      项目名称: 'XX处理系统样机配套硬件采购',
      项目编号: 'DF25C1B1A0532',
    },
  });
  const xml = getDocumentXml(result.buffer);
  assert.equal([...xml.matchAll(/XX处理系统样机配套硬件采购/g)].length, 1);
  assert.match(xml, /DF25C1B1A0532/);
  assert.doesNotMatch(xml, /严格依照招标文件公示信息填列/);
  assert.doesNotMatch(xml, /唯一标识索引/);
  assert.match(xml, /投标人主体资格已按招标文件要求准备/);
  assert.ok(!result.unmatchedTitles.includes('投标人基本信息表'));
});

test('does not invent unauthorized representative or amount fields without evidence', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Table({ rows: [new TableRow({ children: [
        new TableCell({ children: [new Paragraph('授权代表（签字）：')] }),
        new TableCell({ children: [new Paragraph('')] }),
      ] }), new TableRow({ children: [
        new TableCell({ children: [new Paragraph('金额合计（万元）')] }),
        new TableCell({ children: [new Paragraph('')] }),
      ] })] }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(source, [], {
    fixedFieldValues: { 项目名称: 'XX处理系统样机配套硬件采购' },
  });
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.filledFixedCount, 0);
  assert.doesNotMatch(xml, /XX处理系统样机配套硬件采购/);
  assert.ok((result.unresolvedFixedLabels || []).some((label) => label.includes('授权代表')));
});

test('parseGeneratedTableSources reads HTML tables and stripGeneratedTablesFromText keeps surrounding prose', () => {
  const sources = parseGeneratedTableSources(PRODUCT_SECTION_CONTENT, '产品构成/系统组成一览表');
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].headers, ['序号', '产品/系统名称', '品牌', '规格型号', '单位', '数量', '生产/研制厂家', '备注']);
  assert.equal(sources[0].rows.length, 9);
  assert.equal(sources[0].rows[0][1], '服务器机柜(含KVM)');
  assert.equal(sources[0].rows[0][2], '【待补充】');
  assert.equal(sources[0].rows[8][1], '随机文件(说明书、用户手册、质量保修卡、质检合格证等)');
  const escaped = parseGeneratedTableSources(`清单如下：\n${PRODUCT_HTML_TABLE.replace(/</g, '&lt;').replace(/>/g, '&gt;')}`, '产品构成/系统组成一览表');
  assert.equal(escaped.length, 1);
  assert.equal(escaped[0].rows.length, 9);
  const stripped = stripGeneratedTablesFromText(PRODUCT_SECTION_CONTENT);
  assert.match(stripped, /如下表所示：/);
  assert.match(stripped, /随附资料/);
  assert.doesNotMatch(stripped, /<table|<tr|<td|&lt;table|&lt;tr|&lt;td/i);
});

test('ignores irregular wrapped pipe lines instead of inventing a broken table', () => {
  const text = [
    '实施阶段 | 任务内容 | 计划周期 | 交付成果 | 关键节点与控制措施',
    '| 合同生效与计划细化 | 成立专项实施小组',
    '编制详细供货与安装实施方案',
    '与甲方确认现场环境及接口要求 | 合同签订后5个工作日内 | 项目实施计划书',
  ].join('\n');
  assert.equal(parseGeneratedTableSources(text, '进度安排').length, 0);
  const stripped = stripGeneratedTablesFromText(text);
  assert.match(stripped, /合同生效与计划细化/);
  assert.match(stripped, /实施阶段/);
});

test('HTML table in generated content becomes a real Word table and is not dumped as tags', async () => {
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '产品构成/系统组成一览表' }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(original, [{
    title: '产品构成/系统组成一览表',
    content: PRODUCT_SECTION_CONTENT,
  }]);
  const xml = getDocumentXml(result.buffer);
  const visible = visibleDocumentText(xml);
  assert.match(xml, /<w:tbl\b/);
  assert.match(visible, /如下表所示：/);
  assert.match(visible, /随附资料/);
  assert.match(visible, /服务器机柜\(含KVM\)/);
  assert.match(visible, /随机文件/);
  assert.match(visible, /【待补充】/);
  assert.doesNotMatch(visible, /<table|<tr|<td|<\/table>/i);
  assert.doesNotMatch(xml, /&lt;table|&lt;tr|&lt;td/);
  const tables = inspectDocxTemplate(result.buffer).bodyBlockIds.filter((id) => id.startsWith('tbl:'));
  assert.equal(tables.length, 1);
  const rows = tableRowsFromBuffer(result.buffer, 0);
  assert.equal(rows.length, 10);
  assert.equal(rows[1][1], '服务器机柜(含KVM)');
  assert.equal(rows[1][2], '【待补充】');
  assert.equal(rows[9][1], '随机文件(说明书、用户手册、质量保修卡、质检合格证等)');
});

test('fills a following official empty format table after a caption and does not dump the HTML', async () => {
  const emptyRow = () => new TableRow({ children: Array.from({ length: 8 }, () => new TableCell({ children: [new Paragraph('')] })) });
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '产品构成/系统组成一览表' }),
      new Paragraph({ text: '产品构成/系统组成一览表' }),
      new Table({ rows: [
        new TableRow({ children: ['序号', '产品/系统名称', '品牌', '规格型号', '单位', '数量', '生产/研制厂家', '备注'].map((text) => new TableCell({ children: [new Paragraph(text)] })) }),
        emptyRow(),
        emptyRow(),
        emptyRow(),
        emptyRow(),
        emptyRow(),
      ] }),
      new Paragraph({ text: '备注：根据项目类型据实填写。' }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(original, [{
    title: '产品构成/系统组成一览表',
    content: PRODUCT_SECTION_CONTENT,
  }]);
  const xml = getDocumentXml(result.buffer);
  const visible = visibleDocumentText(xml);
  const paragraphs = inspectDocxTemplate(result.buffer).anchors
    .filter((anchor) => anchor.kind === 'paragraph')
    .map((anchor) => anchor.text);
  assert.ok(paragraphs.some((text) => /如下表所示：/.test(text)));
  assert.ok(paragraphs.some((text) => /随附资料/.test(text)));
  assert.equal(paragraphs.filter((text) => /<table|&lt;table|服务器机柜/.test(text)).length, 0);
  assert.doesNotMatch(visible, /<table|<tr|<td|<\/table>/i);
  assert.doesNotMatch(xml, /&lt;table|&lt;tr|&lt;td/);
  const tableIds = [...new Set(inspectDocxTemplate(result.buffer).anchors
    .filter((anchor) => anchor.kind === 'table-cell')
    .map((anchor) => anchor.id.match(/^tbl:(\d+):/)?.[1]))];
  assert.equal(tableIds.length, 1);
  const rows = tableRowsFromBuffer(result.buffer, Number(tableIds[0]));
  assert.deepEqual(rows[0], ['序号', '产品/系统名称', '品牌', '规格型号', '单位', '数量', '生产/研制厂家', '备注']);
  assert.equal(rows.length, 10);
  assert.equal(rows[1][0], '1');
  assert.equal(rows[1][1], '服务器机柜(含KVM)');
  assert.equal(rows[1][2], '【待补充】');
  assert.equal(rows[1][4], '个');
  assert.equal(rows[1][5], '1');
  assert.equal(rows[1][7], '含KVM系统');
  assert.equal(rows[9][0], '9');
  assert.equal(rows[9][1], '随机文件(说明书、用户手册、质量保修卡、质检合格证等)');
  assert.equal(rows[9][2], '【待补充】');
});


test('cuts the official format scope before the next same-level chapter, not at end of document', async () => {
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '第六章 招标要求' }),
      new Paragraph({ text: '第七章 投标文件格式' }),
      new Paragraph({ text: '投标函' }),
      new Paragraph({ text: '' }),
      new Paragraph({ text: '此处应该写价格' }),
      new Paragraph({ text: '第八章 附件' }),
      new Paragraph({ text: '这份附件不应进入投标文件格式套版。' }),
    ] }],
  }));
  const scope = resolveFormatScopeRange(original);
  assert.equal(scope?.endReason, 'next-same-level-heading');
  assert.match(String(scope?.endHeadingText || ''), /第八章/);
  const result = compileAutoDocxTemplate(original, [{
    title: '投标函',
    content: '函件正文只应出现在格式专章内。',
  }]);
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.scopeFound, true);
  assert.equal(result.scopeEndReason, 'next-same-level-heading');
  assert.doesNotMatch(xml, /招标要求/);
  assert.match(xml, /投标函/);
  assert.doesNotMatch(xml, /这份附件不应进入投标文件格式套版/);
  assert.doesNotMatch(xml, /第八章/);
});

test('cuts the format scope before the next heading of the same Word style level', async () => {
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '投标文件格式' }),
      new Paragraph({ text: '授权委托书' }),
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '合同条款' }),
      new Paragraph({ text: '合同正文不应套进格式专章。' }),
    ] }],
  }));
  const scope = resolveFormatScopeRange(original);
  assert.equal(scope?.endReason, 'next-same-level-heading');
  assert.match(String(scope?.endHeadingText || ''), /合同条款/);
  const xml = getDocumentXml((await compileAutoDocxTemplate(original, [])).buffer);
  assert.match(xml, /授权委托书/);
  assert.doesNotMatch(xml, /合同正文不应套进格式专章/);
});

test('keeps cutting to the end when the format chapter is already the last chapter', async () => {
  const original = await fixture();
  const scope = resolveFormatScopeRange(original);
  assert.equal(scope?.endReason, 'end-of-document');
  const xml = getDocumentXml((await compileAutoDocxTemplate(original, [])).buffer);
  assert.match(xml, /原有签章说明/);
  assert.doesNotMatch(xml, /招标文件要求/);
});

test('classifies instructional requirements separately from blank official slots', () => {
  assert.equal(classifyOfficialSlot('××××'), 'blank');
  assert.equal(classifyOfficialSlot(''), 'blank');
  assert.equal(classifyOfficialSlot('投标人名称：××'), 'blank');
  assert.equal(classifyOfficialSlot('（填写项目名称）'), 'blank');
  assert.equal(classifyOfficialSlot('此处应该写价格'), 'instructional');
  assert.equal(classifyOfficialSlot('按招标要求填写偏离'), 'instructional');
  assert.equal(classifyOfficialSlot('报价：此处应该写价格'), 'instructional');
  assert.equal(classifyOfficialSlot('投标函'), 'none');
});


test('does not stack generated letters or instructions before the official visual title', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '投标函', heading: HeadingLevel.HEADING_3 }),
        new Paragraph({
          children: [new TextRun({ text: '投标函', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({ text: '×××××××××××（招标人）：' }),
        new Paragraph({ text: '根据贵单位编号为（项目编号）的（项目名称）的招标文件要求，我单位（投标人名称）提交投标文件参加投标。' }),
        new Paragraph({ text: '针对本项目完成时限要求，我单位响应为：××××××。' }),
        new Paragraph({ text: '资格性和符合性审查索引表', heading: HeadingLevel.HEADING_3 }),
        new Paragraph({
          children: [new TextRun({ text: '资格性和符合性审查索引表', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({ text: '投标人务必在商务部分正文前制作本索引表。' }),
        new Table({ rows: [
          new TableRow({ children: [
            new TableCell({ children: [new Paragraph('序号')] }),
            new TableCell({ children: [new Paragraph('资格性和符合性审查项目')] }),
            new TableCell({ children: [new Paragraph('页码')] }),
          ] }),
          new TableRow({ children: [
            new TableCell({ children: [new Paragraph('1')] }),
            new TableCell({ children: [new Paragraph('')] }),
            new TableCell({ children: [new Paragraph('')] }),
          ] }),
        ] }),
      ],
    }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '投标函', content: '×××××××××××（某部）：\n根据贵单位编号为待补充的招标文件要求，我单位提交投标文件参加投标。\n针对本项目完成时限要求，我单位响应为：待补充。' },
    { title: '资格性和符合性审查索引表', content: '投标人务必在商务部分正文前制作本索引表。\n1；独立承担民事责任能力；【待补充】' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: {
      招标人: '某部',
      项目编号: 'AB-001',
      项目名称: '示例采购项目',
      投标人名称: '甲公司',
      完成时限: '2025年11月30日前完成系统交付及试运行',
    },
  });
  const xml = getDocumentXml(compiled.buffer);
  const visible = visibleDocumentText(xml);
  assert.equal((visible.match(/根据贵单位编号为/g) || []).length, 1, visible);
  assert.equal((visible.match(/投标人务必在商务部分正文前制作本索引表/g) || []).length, 1, visible);
  assert.match(visible, /某部（招标人）：/);
  assert.match(visible, /编号为AB-001/);
  assert.match(visible, /响应为：2025年11月30日前完成系统交付及试运行/);
  assert.equal(visible.includes('响应为：待补充'), false, visible);
  const titleFontAt = xml.indexOf('方正小标宋简体');
  const letterAt = visible.indexOf('某部（招标人）：');
  assert.ok(titleFontAt >= 0 && letterAt >= 0);
});

test('outline Heading 3 is not restyled as body 宋体 when a 小标宋 visual title follows', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '投标函', heading: HeadingLevel.HEADING_3 }),
        new Paragraph({
          children: [new TextRun({ text: '投标函', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({
          children: [new TextRun({ text: '×××××××××××（招标人）：', font: { ascii: '宋体', eastAsia: '宋体', hAnsi: '宋体' }, size: 24 })],
        }),
      ],
    }],
  }));
  const compiled = compileAutoDocxTemplate(source, [], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
  });
  const xml = getDocumentXml(compiled.buffer);
  const outline = paragraphSliceAround(xml, '投标函');
  const visual = xml.slice(xml.indexOf('方正小标宋简体') - 80, xml.indexOf('方正小标宋简体') + 80);
  assert.match(visual, /方正小标宋简体/);
  // The first 投标函 is the outline heading: typography lock must not paint it as body 宋体 12pt.
  assert.doesNotMatch(outline, /w:eastAsia="宋体"/);
});

test('body notes inserted after a 小标宋 title use body typography', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '财务状况', heading: HeadingLevel.HEADING_3 }),
        new Paragraph({
          children: [new TextRun({ text: '财务状况', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
        }),
        new Paragraph({ text: '投标人依据单位财务审计报告填写下表，格式自拟。' }),
      ],
    }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '财务状况', content: '依据单位财务审计报告，本单位财务状况如下：' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
  });
  const xml = getDocumentXml(compiled.buffer);
  const note = paragraphSliceAround(xml, '依据单位财务审计报告，本单位财务状况如下：');
  assert.match(note, /w:eastAsia="宋体"/);
  assert.match(note, /w:sz w:val="24"/);
  assert.doesNotMatch(note, /方正小标宋/);
  assert.doesNotMatch(note, /w:jc w:val="center"/);
  assert.equal(visibleDocumentText(xml).includes('格式自拟'), false);
});

test('does not insert a second unofficial table when the official section already has one', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '产品构成/系统组成一览表', heading: HeadingLevel.HEADING_3 }),
        new Paragraph({
          children: [new TextRun({ text: '产品构成/系统组成一览表', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
          alignment: AlignmentType.CENTER,
        }),
        new Table({ rows: [
          new TableRow({ children: [
            new TableCell({ children: [new Paragraph('序号')] }),
            new TableCell({ children: [new Paragraph('产品名称')] }),
            new TableCell({ children: [new Paragraph('数量')] }),
          ] }),
          new TableRow({ children: [
            new TableCell({ children: [new Paragraph('1')] }),
            new TableCell({ children: [new Paragraph('')] }),
            new TableCell({ children: [new Paragraph('')] }),
          ] }),
        ] }),
      ],
    }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '产品构成/系统组成一览表', content: '| 序号 | 偏离项 | 响应 |\n| --- | --- | --- |\n| 1 | 示例偏离 | 满足 |' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
  });
  const xml = getDocumentXml(compiled.buffer);
  const tableCount = (xml.match(/<w:tbl\b/g) || []).length;
  assert.equal(tableCount, 1, 'should keep only the official table');
  assert.equal(visibleDocumentText(xml).includes('示例偏离'), false);
});

test('same official title used by a hidden fill field and a visible chapter fills once and does not fail mapping', async () => {
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '价格评审相关附件2  相关价格支撑材料' }),
      new Paragraph({ text: '相关价格支撑材料' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(original, [{
    title: '价格部分格式',
    children: [
      {
        title: '价格评审相关附件',
        children: [
          { id: 'visible-body', title: '相关价格支撑材料', hiddenFromOutline: false, content: '可见章节已生成的价格支撑说明。' },
        ],
      },
      { id: 'hidden-field', title: '相关价格支撑材料', hiddenFromOutline: true, content: '隐藏填空栏中的价格支撑说明。' },
    ],
  }], { allowedTitles: new Set([normalizeTemplateTitle('相关价格支撑材料')]) });
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.scopeFound, true);
  assert.equal(result.filledCount, 1);
  assert.deepEqual(result.unmatchedTitles, []);
  assert.match(xml, /可见章节已生成的价格支撑说明/);
  assert.doesNotMatch(xml, /隐藏填空栏中的价格支撑说明/);
});

test('a hidden fill field still fills the official heading when the visible chapter has no body yet', async () => {
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '相关价格支撑材料' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(original, [{
    title: '价格部分格式',
    children: [
      { id: 'visible-body', title: '相关价格支撑材料', hiddenFromOutline: false, content: '' },
      { id: 'hidden-field', title: '相关价格支撑材料', hiddenFromOutline: true, content: '仅填空栏已有的价格支撑说明。' },
    ],
  }], { allowedTitles: new Set([normalizeTemplateTitle('相关价格支撑材料')]) });
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.filledCount, 1);
  assert.deepEqual(result.unmatchedTitles, []);
  assert.match(xml, /仅填空栏已有的价格支撑说明/);
});

test('official attachment prefixes are the same slot as the short chapter title', () => {
  assert.equal(titlesEquivalent('商务评审相关附件1 进度计划安排', '进度计划安排'), true);
  assert.equal(titlesEquivalent('价格评审相关附件2  相关价格支撑材料', '相关价格支撑材料'), true);
  assert.equal(titlesEquivalent('质疑相关附件1 装备采购质疑书', '装备采购质疑书'), true);
  assert.equal(titlesEquivalent('商务评审相关附件2 售后服务方案', '进度计划安排'), false);
  assert.equal(titlesEquivalent('技术评审相关附件', '相关附件'), false);
  assert.equal(isAllowedOfficialTitle('进度计划安排', new Set([normalizeTemplateTitle('商务评审相关附件1进度计划安排')])), true);
  assert.equal(isAllowedOfficialTitle('售后服务方案', new Set([normalizeTemplateTitle('商务评审相关附件1进度计划安排')])), false);
  assert.equal(isAllowedOfficialTitle('投标文件格式', new Set(['技术方案'])), false);
});

test('prefixed official heading plus short visible chapter fills the visible body once', async () => {
  const original = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '商务评审相关附件1 进度计划安排' }),
      new Paragraph({ text: '进度计划安排' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const result = compileAutoDocxTemplate(original, [{
    title: '商务部分格式',
    children: [
      {
        title: '商务评审相关附件',
        children: [
          { id: 'visible-body', title: '进度计划安排', hiddenFromOutline: false, content: '可见章节已写好的进度计划安排正文。' },
        ],
      },
      { id: 'hidden-field', title: '商务评审相关附件1 进度计划安排', hiddenFromOutline: true, content: '隐藏填空栏中较短的进度计划说明。' },
    ],
  }], { allowedTitles: new Set([normalizeTemplateTitle('商务评审相关附件1进度计划安排')]) });
  const xml = getDocumentXml(result.buffer);
  assert.equal(result.scopeFound, true);
  assert.equal(result.filledCount, 1);
  assert.deepEqual(result.unmatchedTitles, []);
  assert.match(xml, /可见章节已写好的进度计划安排正文/);
  assert.doesNotMatch(xml, /隐藏填空栏中较短的进度计划说明/);
});
