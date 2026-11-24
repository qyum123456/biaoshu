import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Document, Paragraph, Table, TableCell, TableRow, Packer, TextRun } from 'docx';
import AdmZip from 'adm-zip';
import {
  compileAutoDocxTemplate,
  extractKnownTenderFact,
  extractOfficialFactsFromCorpus,
  compileAnchoredDocx,
  inspectDocxTemplate,
  isShortOfficialLabel,
  parseOfficialIndexTableSources,
  patchInlineOfficialText,
  extractOfficialTypographyPaletteFromDocx,
} from './docxCompiler';

function cell(text: string): TableCell {
  return new TableCell({ children: [new Paragraph(text)] });
}

function row(values: string[]): TableRow {
  return new TableRow({ children: values.map(cell) });
}

function paragraphTexts(buffer: Buffer): string[] {
  return inspectDocxTemplate(buffer).anchors
    .filter((anchor) => anchor.kind === 'paragraph')
    .map((anchor) => anchor.text);
}

function tableRows(buffer: Buffer, tableIndex: number): string[][] {
  const rows = new Map<number, Array<{ col: number; text: string }>>();
  for (const anchor of inspectDocxTemplate(buffer).anchors) {
    const match = new RegExp(`^tbl:${tableIndex}:r:(\\d+):c:(\\d+)$`).exec(anchor.id);
    if (!match) continue;
    const rowIndex = Number(match[1]);
    const list = rows.get(rowIndex) || [];
    list.push({ col: Number(match[2]), text: anchor.text });
    rows.set(rowIndex, list);
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, cells]) => cells.sort((a, b) => a.col - b.col).map((cell) => cell.text));
}

const PROJECT_NAME = 'XX 处理系统样机配套硬件采购';
const PROJECT_CODE = 'DF25C1B1A0532';

const QUALIFICATION_TEXT = `资格性和符合性审查索引表
序号；资格性和符合性审查项目；页码
一、资格性审查；；
1.1；具有独立承担民事责任的能力；【待补充：营业执照或法人证书复印件页码】
1.2；具有良好的商业信誉和健全的财务会计制度；【待补充：年度财务报告或资信证明页码】
1.3；具有履行合同所必须的设备和专业技术能力；【待补充：声明函页码】
二、符合性审查；；
1；完成时限满足招标文件要求；【待补充：承诺函页码】
`;

const SCORING_TEXT = `商务评分标准索引表
序号；评分项目；分值/类别；评分标准要点；投标文件应答内容所在页码
1；进度安排；3分（客观2分/主观1分）；交货时间满足招标文件要求的基础上每提前5天加1分，最多加2分；【待补充：项目实施计划与进度保障页码】
2；承担任务状况；2分（客观）；近三年同类产品销售业绩，每提供1份合同金额不少于100万得0.5分。；【待补充：近三年同类业绩合同及凭证页码】
`;

async function officialFormatFixture(): Promise<Buffer> {
  const document = new Document({
    sections: [{
      children: [
        new Paragraph({ text: '投标文件格式' }),
        new Paragraph({ text: '公开/×密★××年（保密期限）      正本/副本 份号：××' }),
        new Paragraph({ text: '投 标 文 件' }),
        new Paragraph({ text: '项目名称：' }),
        new Paragraph({ text: '项目编号：' }),
        new Paragraph({ text: '投标人名称：' }),
        new Paragraph({ text: '20××年××月××日' }),
        new Paragraph({ text: '×××××××××××（招标人）：' }),
        new Paragraph({ text: '××××××公司（招标代理机构）：' }),
        new Paragraph({ text: '根据贵单位编号为（项目编号）的（项目名称）的招标文件要求，我单位（投标人名称）提交投标文件参加投标。' }),
        new Paragraph({ text: '针对本项目完成时限要求，我单位响应为：××××××。' }),
        new Paragraph({ text: '针对本项目质量保证期要求，我单位响应为：××××××。' }),
        new Paragraph({ text: '甲  方：×××××××××××（招标人）' }),
        new Paragraph({ text: '乙  方：×××××××××××（投标人）' }),
        new Paragraph({ text: '资格性和符合性审查索引表' }),
        new Paragraph({ text: '投标人务必在商务部分正文前制作本索引表。' }),
        new Table({
          rows: [
            row(['序号', '资格性和符合性审查项目', '页码']),
            row(['序号', '资格性和符合性审查项目', '页码']),
            row(['1', '', '']),
            row(['2', '', '']),
            row(['3', '', '']),
            row(['4', '', '']),
            row(['5', '', '']),
            row(['6', '', '']),
            row(['……', '', '']),
          ],
        }),
        new Paragraph({ text: '商务评分标准索引表' }),
        new Paragraph({ text: '（适用于有商务评分标准的项目）' }),
        new Table({
          rows: [
            row(['序号', '评分项目', '评分标准', '页码', '备注']),
            row(['1', '', '', '', '']),
            row(['2', '', '', '', '']),
            row(['3', '', '', '', '']),
            row(['4', '', '', '', '']),
            row(['5', '', '', '', '']),
            row(['6', '', '', '', '']),
            row(['……', '', '', '', '']),
          ],
        }),
      ],
    }],
  });
  return Packer.toBuffer(document);
}

test('extractOfficialFactsFromCorpus reads 致某部及代理 and deadline/warranty sentences', () => {
  const facts = extractOfficialFactsFromCorpus([
    '致某部及东风国际招标有限公司：',
    '本投标文件的投标有效期为自投标截止时间起90日内有效。',
    '针对本项目完成时限，我单位承诺于2025年11月30日前完成系统交付及试运行。',
    '我单位承诺在设备验收合格并部署交付使用后，提供不少于3年质保期，并严格履行合同约定的保修义务。',
  ].join('\n'));
  assert.equal(facts['招标人'], '某部');
  assert.equal(facts['招标代理机构'], '东风国际招标有限公司');
  assert.equal(facts['完成时限'], '2025年11月30日前完成系统交付及试运行');
  assert.equal(facts['质量保证期'], '验收合格后不少于3年质保');
  assert.equal(facts['投标有效期'], '自投标截止时间起90日内有效');
});

test('extractKnownTenderFact keeps tight deadline and warranty facts from surrounding prose', () => {
  assert.equal(
    extractKnownTenderFact('完成时限', '针对本项目完成时限要求，我单位响应为：于2025年11月30日前完成系统交付及试运行。'),
    '2025年11月30日前完成系统交付及试运行',
  );
  assert.equal(
    extractKnownTenderFact('质量保证期', '提供不少于3年质保期'),
    '不少于3年质保',
  );
});

test('isShortOfficialLabel ignores inline cross placeholders in the same paragraph', () => {
  assert.equal(isShortOfficialLabel('项目名称：'), true);
  assert.equal(isShortOfficialLabel('项目编号：'), true);
  assert.equal(isShortOfficialLabel('×××××××××××（招标人）：'), false);
  assert.equal(isShortOfficialLabel('针对本项目完成时限要求，我单位响应为：××××××。'), false);
});

test('patchInlineOfficialText fills every official parenthetical slot and leaves 投标人 crosses', () => {
  const values = {
    招标人: '某部',
    招标代理机构: '东风国际招标有限公司',
    完成时限: '2025年11月30日前完成系统交付及试运行',
    质量保证期: '验收合格后不少于3年质保',
    项目名称: PROJECT_NAME,
    项目编号: PROJECT_CODE,
  };
  assert.equal(patchInlineOfficialText('×××××××××××（招标人）：', values), '某部（招标人）：');
  assert.equal(patchInlineOfficialText('××××××公司（招标代理机构）：', values), '东风国际招标有限公司（招标代理机构）：');
  assert.equal(
    patchInlineOfficialText('针对本项目完成时限要求，我单位响应为：××××××。', values),
    '针对本项目完成时限要求，我单位响应为：2025年11月30日前完成系统交付及试运行。',
  );
  assert.equal(
    patchInlineOfficialText('针对本项目质量保证期要求，我单位响应为：××××××。', values),
    '针对本项目质量保证期要求，我单位响应为：验收合格后不少于3年质保。',
  );
  assert.equal(patchInlineOfficialText('乙  方：×××××××××××（投标人）', values), undefined);
  assert.equal(
    patchInlineOfficialText('根据贵单位编号为（项目编号）的（项目名称）的招标文件要求，我单位（投标人名称）提交投标文件参加投标。', values),
    `根据贵单位编号为${PROJECT_CODE}的${PROJECT_NAME}的招标文件要求，我单位（投标人名称）提交投标文件参加投标。`,
  );
});

test('parseOfficialIndexTableSources reads semicolon official-index dumps', () => {
  const sources = parseOfficialIndexTableSources(`${QUALIFICATION_TEXT}\n${SCORING_TEXT}`);
  assert.ok(sources.length >= 2);
  const qualification = sources.find((source) => (source.title || '').includes('资格性和符合性审查'));
  const scoring = sources.find((source) => (source.title || '').includes('商务评分标准'));
  assert.ok(qualification);
  assert.ok(scoring);
  assert.ok(qualification!.rows.some((row) => row.join('').includes('具有独立承担民事责任的能力')));
  assert.ok(scoring!.rows.some((row) => row.join('').includes('进度安排')));
});

test('compileAutoDocxTemplate fills the real official cover, inline slots and empty index tables once', async () => {
  const source = await officialFormatFixture();
  const compiled = compileAutoDocxTemplate(source, [
    { title: '项目名称', content: `${PROJECT_NAME}\n${PROJECT_NAME}` },
    { title: '项目编号', content: `${PROJECT_CODE}。本编号严格依照招标文件公示信息填列，作为本项目投标文件的唯一标识索引，已确保与投标文件正本、副本封面及商务部分各项表单信息完全一致，符合招标文件关于文件标记、归档索引及格式规范的严格要求。` },
    { title: '项目编号', content: `${PROJECT_CODE}。该编号已严格依照招标文件公示信息填写，作为本项目投标文件唯一标识索引，用于后续资料归档、评标专家核对及合同签署环节，确保全流程文件链条完整、可追溯。` },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: {
      项目名称: PROJECT_NAME,
      项目编号: PROJECT_CODE,
      招标人: '某部',
      招标代理机构: '东风国际招标有限公司',
      完成时限: '2025年11月30日前完成系统交付及试运行',
      质量保证期: '验收合格后不少于3年质保',
    },
    indexTableSources: parseOfficialIndexTableSources(`${QUALIFICATION_TEXT}\n${SCORING_TEXT}`),
  });

  assert.equal(compiled.scopeFound, true);
  const paragraphs = paragraphTexts(compiled.buffer);
  const nameParas = paragraphs.filter((text) => text.replace(/\s+/g, '') === PROJECT_NAME.replace(/\s+/g, ''));
  const codeParas = paragraphs.filter((text) => text.includes(PROJECT_CODE));
  assert.equal(nameParas.length, 1, `expected one bare project name, got ${JSON.stringify(nameParas)}`);
  assert.equal(nameParas[0].includes('本名称') || /严格依照/.test(nameParas[0]), false);
  const coverCode = codeParas.filter((text) => text.trim() === PROJECT_CODE);
  const letterCode = codeParas.filter((text) => text.includes('根据贵单位编号为'));
  assert.equal(coverCode.length, 1, `expected one bare project code line, got ${JSON.stringify(codeParas)}`);
  assert.equal(letterCode.length, 1, `expected one letter mention of the project code, got ${JSON.stringify(codeParas)}`);
  assert.equal(codeParas.length, 2, `project code should appear once on the cover and once in the letter, got ${JSON.stringify(codeParas)}`);
  assert.ok(codeParas.every((text) => !/本编号严格依照|该编号已严格依照|作为本项目投标文件/.test(text)));

  assert.ok(paragraphs.some((text) => text.includes('某部（招标人）')));
  assert.ok(paragraphs.some((text) => text.includes('东风国际招标有限公司（招标代理机构）')));
  assert.equal(paragraphs.filter((text) => /[×xX]{2,}（招标人）/.test(text)).length, 0);
  assert.equal(paragraphs.filter((text) => /[×xX]{2,}公司?（招标代理机构）/.test(text)).length, 0);
  assert.ok(paragraphs.some((text) => text.includes('响应为：2025年11月30日前完成系统交付及试运行')));
  assert.ok(paragraphs.some((text) => text.includes('响应为：验收合格后不少于3年质保')));
  assert.equal(paragraphs.filter((text) => /响应为：[×xX]{2,}/.test(text)).length, 0);
  assert.ok(paragraphs.some((text) => text.includes('乙  方：×××××××××××（投标人）')));
  assert.ok(paragraphs.some((text) => text === '投标人名称：' || text.startsWith('投标人名称：')));
  assert.ok(!paragraphs.some((text) => /投标人名称：/.test(text) && /中科|某公司/.test(text)));
  assert.ok(paragraphs.some((text) => text.includes('份号：××')));
  assert.ok(paragraphs.some((text) => text.includes('20××年××月××日')));

  const qualification = tableRows(compiled.buffer, 0);
  const scoring = tableRows(compiled.buffer, 1);
  const qualificationBody = qualification.filter((row) => !row.join('').includes('资格性和符合性审查项目') && row[0] !== '……');
  const scoringBody = scoring.filter((row) => !/评分项目/.test(row.join('')) && row[0] !== '……');
  assert.ok(qualificationBody.some((row) => row.join('').includes('具有独立承担民事责任的能力')));
  assert.ok(qualificationBody.length >= 5, `expected expanded qualification rows, got ${JSON.stringify(qualification)}`);
  assert.ok(scoringBody.some((row) => row.join('').includes('进度安排')));
  assert.ok(scoringBody.some((row) => row.join('').includes('交货时间满足招标文件要求')));
  assert.ok(qualification.some((row) => row[0] === '……'), 'keep official ellipsis row');
  assert.ok(scoring.some((row) => row[0] === '……'), 'keep official ellipsis row');
  for (const body of qualificationBody) {
    const page = body[2] || '';
    assert.ok(!page || page === '【待补充】' || /待补充/.test(page), `did not invent a page number: ${page}`);
  }
});

test('label-plus-placeholder date lines compile and are not overwritten by the previous label', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '投标人名称（公章）：' }),
      new Paragraph({ text: '日    期：20××年××月××日' }),
      new Paragraph({ text: '我单位不存在下列情形：' }),
      new Paragraph({ text: '投标人名称：×××' }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: {
      投标人名称: '中科思创',
      完成时限: '2025年11月30日前完成系统交付及试运行',
    },
  });
  assert.equal(compiled.scopeFound, true);
  const paragraphs = paragraphTexts(compiled.buffer);
  const dateLine = paragraphs.find((text) => /日\s*期：/.test(text));
  assert.ok(dateLine, `missing date line in ${JSON.stringify(paragraphs)}`);
  assert.match(dateLine!, /日\s*期：20××年××月××日/);
  assert.ok(!dateLine!.includes('中科思创'));
  assert.ok(!dateLine!.includes('2025年11月30日'));
  assert.ok(paragraphs.some((text) => text.includes('中科思创')));
  assert.ok(paragraphs.some((text) => text.replace(/\s+/g, '') === '投标人名称：中科思创'));
  assert.ok(paragraphs.some((text) => text.includes('我单位不存在下列情形：')));
});

test('patchInlineOfficialText fills labeled placeholders and does not invent a date', () => {
  assert.equal(
    patchInlineOfficialText('日    期：20××年××月××日', { 日期: '2026年11月23日' }),
    '日    期：2026年11月23日',
  );
  assert.equal(
    patchInlineOfficialText('日    期：20××年××月××日', {
      投标人名称: '中科思创',
      完成时限: '2025年11月30日前完成系统交付及试运行',
    }),
    undefined,
  );
  assert.equal(
    patchInlineOfficialText('投标人名称：×××', { 投标人名称: '中科思创' }),
    '投标人名称：中科思创',
  );
});

test('compileAnchoredDocx leaves genuine prose in place instead of aborting the compile', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '我单位不存在下列情形：' }),
      new Paragraph({ text: '××××' }),
    ] }],
  }));
  const inspection = inspectDocxTemplate(source);
  const prose = inspection.anchors.find((anchor) => anchor.text.includes('我单位不存在下列情形'));
  const slot = inspection.anchors.find((anchor) => anchor.text.replace(/\s+/g, '') === '××××');
  assert.ok(prose);
  assert.ok(slot);
  let output: Buffer | undefined;
  assert.doesNotThrow(() => {
    output = compileAnchoredDocx(source, [
      { anchor: { ...prose!, mode: 'replace' }, value: '中科思创' },
      { anchor: { ...slot!, mode: 'replace' }, value: '中科思创' },
    ]);
  });
  const paragraphs = paragraphTexts(output!);
  assert.ok(paragraphs.some((text) => text.includes('我单位不存在下列情形：')));
  assert.ok(paragraphs.some((text) => text.includes('中科思创')));
  assert.equal(paragraphs.filter((text) => text.includes('我单位不存在下列情形：') && text.includes('中科思创')).length, 0);
});

test('insert-after plus a following labeled date fill must not overlap', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '投标人名称（公章）：' }),
      new Paragraph({ text: '日    期：20××年××月××日' }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: {
      投标人名称: '中科思创',
      日期: '2026年11月23日',
    },
  });
  assert.equal(compiled.scopeFound, true);
  const paragraphs = paragraphTexts(compiled.buffer);
  assert.ok(paragraphs.some((text) => text.includes('中科思创')));
  const dateLine = paragraphs.find((text) => /日\s*期：/.test(text));
  assert.ok(dateLine, `missing date line in ${JSON.stringify(paragraphs)}`);
  assert.match(dateLine!, /日\s*期：2026年11月23日/);
  assert.ok(!dateLine!.includes('中科思创'));
  assert.ok(!dateLine!.includes('20××年'));
});


function previewDocumentXml(buffer: Buffer): string {
  return new AdmZip(buffer).getEntry('word/document.xml')!.getData().toString('utf8');
}

test('preserves typography of a later run instead of an empty first run, and clones label style on insert-after', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({
        children: [
          new TextRun({ text: '' }),
          new TextRun({ text: '投标人名称：', font: { ascii: '黑体', eastAsia: '黑体', hAnsi: '黑体' }, size: 32 }),
        ],
      }),
      new Paragraph({ text: '日    期：20××年××月××日' }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: { 投标人名称: '中科思创' },
  });
  const xml = previewDocumentXml(compiled.buffer);
  assert.match(xml, /中科思创/);
  const bidderChunk = xml.split('中科思创')[0].slice(-800);
  assert.match(bidderChunk, /w:eastAsia="黑体"/);
  assert.match(bidderChunk, /w:sz w:val="32"/);
});

test('index data goes into the official table not loose paragraphs', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({
        children: [new TextRun({ text: '资格性和符合性审查索引表', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体' }, size: 32 })],
        alignment: 'center',
      }),
      new Paragraph({ text: '投标人务必在商务部分正文前制作本索引表。' }),
      new Table({ rows: [
        row(['序号', '资格性和符合性审查项目', '页码']),
        row(['1', '', '']),
        row(['2', '', '']),
        row(['……', '', '']),
      ] }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '资格性和符合性审查索引表', content: '序号；资格性和符合性审查项目；页码\n1.1；具有独立承担民事责任的能力；【待补充：营业执照页码】\n1.2；具有良好的商业信誉和健全的财务会计制度；【待补充：财务报告页码】' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    indexTableSources: parseOfficialIndexTableSources(`资格性和符合性审查索引表
序号；资格性和符合性审查项目；页码
1.1；具有独立承担民事责任的能力；【待补充：营业执照页码】
1.2；具有良好的商业信誉和健全的财务会计制度；【待补充：财务报告页码】
`),
  });
  const paragraphs = paragraphTexts(compiled.buffer);
  assert.equal(paragraphs.filter((text) => /1\.1；具有独立承担民事责任的能力/.test(text)).length, 0);
  const qualification = tableRows(compiled.buffer, 0);
  assert.ok(qualification.some((item) => item.join('').includes('具有独立承担民事责任的能力')), `table was ${JSON.stringify(qualification)}`);
  assert.ok(qualification.some((item) => item[0] === '……' || item.join('').includes('……')), 'keep official ellipsis row');
});

test('labeled date lines do not become broken 待补充 month/day strings', () => {
  assert.equal(
    patchInlineOfficialText('日    期：20××年××月××日', { 日期: '2025年【待补充：月】月【待补充：日】日' }),
    '日    期：2025年××月××日',
  );
  assert.equal(
    patchInlineOfficialText('日    期：20××年××月××日', { 日期: '2025年_月_日' }),
    '日    期：2025年××月××日',
  );
  assert.equal(
    patchInlineOfficialText('我单位（投标人名称）提交投标文件参加投标。', { 投标人名称: '中科思创' }),
    '我单位中科思创提交投标文件参加投标。',
  );
  assert.equal(
    patchInlineOfficialText('投标人名称：【待补充：投标人名称】', { 投标人名称: '中科思创' }),
    '投标人名称：中科思创',
  );
});

test('prefers a filled official index source over an empty exact-header stub', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '资格性和符合性审查索引表' }),
      new Table({ rows: [
        row(['序号', '资格性和符合性审查项目', '页码']),
        row(['1', '', '']),
        row(['2', '', '']),
        row(['3', '', '']),
        row(['4', '', '']),
        row(['5', '', '']),
        row(['6', '', '']),
        row(['……', '', '']),
      ] }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '资格性和符合性审查索引表', content: '1；独立承担民事责任能力；营业执照或事业单位法人证书复印件；【待补充：对应证明材料页码】；满足要求\n2；商业信誉与财务制度；近年度财务审计报告或银行资信证明；【待补充：对应证明材料页码】；满足要求\n3；设备与专业技术能力；履行合同必备设备清单及技术人员资质文件；【待补充：对应证明材料页码】；满足要求' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    indexTableSources: [
      { title: '资格性和符合性审查索引表', headers: ['序号', '资格性和符合性审查项目', '页码'], rows: [['1', '', ''], ['2', '', ''], ['3', '', ''], ['4', '', ''], ['5', '', ''], ['6', '', '']] },
      { headers: ['序号', '审查项目', '审查内容'], rows: [['1', '独立承担民事责任能力', '营业执照或事业单位法人证书复印件'], ['2', '商业信誉与财务制度', '近年度财务审计报告或银行资信证明'], ['3', '设备与专业技术能力', '履行合同必备设备清单及技术人员资质文件']] },
    ],
  });
  const paragraphs = paragraphTexts(compiled.buffer);
  assert.equal(paragraphs.filter((text) => /1；独立承担民事责任能力/.test(text)).length, 0);
  const qualification = tableRows(compiled.buffer, 0);
  assert.ok(qualification.some((item) => item[1]?.includes('独立承担民事责任能力')), `table was ${JSON.stringify(qualification)}`);
  assert.ok(qualification.some((item) => item[0] === '……' || item.join('').includes('……')), 'keep official ellipsis row');
});

test('explodes leftover markdown pipes into official index columns', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '商务评分标准索引表' }),
      new Table({ rows: [
        row(['序号', '评分项目', '评分标准', '页码', '备注']),
        row(['1', '', '', '', '']),
        row(['……', '', '', '', '']),
      ] }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '商务评分标准索引表', content: '| 序号 | 评分项目 | 评分标准 | 页码 | 备注 |\n| --- | --- | --- | --- | --- |\n| 1 | 进度安排 | 交货时间满足要求 | 【待补充】 | 3分 |' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    indexTableSources: [{
      title: '商务评分标准索引表',
      headers: ['序号', '评分项目', '评分标准', '页码', '备注'],
      rows: [
        ['| 1 | 进度安排 | 交货时间满足要求', '保证进度落实的风险控制措施有效。 | 【待补充：项目实施计划与进度保障页码】 | 3分 |'],
        ['2', '承担任务状况', '近三年同类产品销售业绩', '【待补充】', '2分（客观）'],
      ],
    }],
  });
  const scoring = tableRows(compiled.buffer, 0);
  const blob = scoring.flat().join('\n');
  assert.equal(blob.includes('|'), false, `cells still had pipes: ${JSON.stringify(scoring)}`);
  assert.ok(scoring.some((item) => item[0] === '1' && item[1]?.includes('进度安排')), `table was ${JSON.stringify(scoring)}`);
  assert.ok(scoring.some((item) => item[0] === '2' && item[1]?.includes('承担任务状况')), `table was ${JSON.stringify(scoring)}`);
});

test('generated date lines do not keep broken 待补充 month/day placeholders', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '投标函' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [
    { title: '投标函', content: '日期：2025年【待补充：月】月【待补充：日】日\n签署日期：2025年_月_日' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
  });
  const paragraphs = paragraphTexts(compiled.buffer).join('\n');
  assert.equal(paragraphs.includes('【待补充：月】'), false, paragraphs);
  assert.match(paragraphs, /日期：2025年××月××日/);
  assert.match(paragraphs, /签署日期：2025年××月××日/);
});

test('does not fill a scoring index table from a larger qualification source', async () => {
  const source = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({ text: '资格性和符合性审查索引表' }),
      new Table({ rows: [
        row(['序号', '资格性和符合性审查项目', '页码']),
        row(['1', '', '']),
        row(['……', '', '']),
      ] }),
      new Paragraph({ text: '商务评分标准索引表' }),
      new Table({ rows: [
        row(['序号', '评分项目', '评分标准', '页码', '备注']),
        row(['1', '', '', '', '']),
        row(['……', '', '', '', '']),
      ] }),
    ] }],
  }));
  const compiled = compileAutoDocxTemplate(source, [], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    indexTableSources: [
      { title: '资格性和符合性审查索引表', headers: ['序号', '资格性和符合性审查项目', '页码'], rows: Array.from({ length: 12 }, (_, index) => [`1.${index + 1}`, `资格审查项${index + 1}`, '']) },
      { title: '商务评分标准索引表', headers: ['序号', '评分项目', '评分标准', '页码', '备注'], rows: [['1', '进度安排', '交货时间满足要求', '', '3分'], ['2', '承担任务状况', '近三年同类产品销售业绩', '', '2分']] },
    ],
  });
  const qualification = tableRows(compiled.buffer, 0);
  const scoring = tableRows(compiled.buffer, 1);
  assert.ok(qualification.some((item) => item[1]?.includes('资格审查项')), `qualification was ${JSON.stringify(qualification)}`);
  assert.ok(scoring.some((item) => item[1]?.includes('进度安排')), `scoring was ${JSON.stringify(scoring)}`);
  assert.equal(scoring.some((item) => item.join('').includes('资格审查项')), false, `scoring mixed in qualification rows: ${JSON.stringify(scoring)}`);
});

test('locks official body font size and eastAsia instead of Normal/Garamond, and keeps heading typography', async () => {
  const source = await Packer.toBuffer(new Document({
    styles: {
      default: {
        document: {
          run: { font: { ascii: 'Garamond', eastAsia: '宋体', hAnsi: 'Garamond' }, size: 24 },
        },
      },
    },
    sections: [{ children: [
      new Paragraph({ text: '投标文件格式' }),
      new Paragraph({
        children: [new TextRun({ text: '资格性和符合性审查索引表', font: { ascii: '方正小标宋简体', eastAsia: '方正小标宋简体', hAnsi: '方正小标宋简体' }, size: 32 })],
        alignment: 'center',
        spacing: { after: 120 },
      }),
      new Paragraph({
        children: [new TextRun({
          text: '投标人务必在商务部分正文前制作本索引表，并对照招标文件资格性和符合性审查标准逐项填写证明材料所在页码。',
          font: { ascii: '宋体', eastAsia: '宋体', hAnsi: '宋体' },
          size: 24,
        })],
        alignment: 'both',
        indent: { firstLine: 480 },
        spacing: { line: 440, lineRule: 'exact' },
      }),
      new Paragraph({ text: '投标函' }),
      new Paragraph({ text: '' }),
    ] }],
  }));
  const palette = extractOfficialTypographyPaletteFromDocx(source);
  assert.equal(palette.body.eastAsia, '宋体');
  assert.equal(palette.body.ascii, '宋体');
  assert.equal(palette.body.size, 24);
  assert.ok(palette.headings.some((item) => item.eastAsia.includes('小标宋') && item.size === 32), JSON.stringify(palette.headings));
  assert.equal(palette.body.layout.ind?.firstLine, '480');
  const compiled = compileAutoDocxTemplate(source, [
    { title: '投标函', content: '根据招标文件要求，我单位提交投标文件参加投标，并承诺按期完成相关工作。' },
  ], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
  });
  const xml = previewDocumentXml(compiled.buffer);
  assert.doesNotMatch(xml, /Garamond/);
  const bodyAt = xml.indexOf('根据招标文件要求，我单位提交投标文件参加投标');
  assert.ok(bodyAt >= 0, 'inserted body missing');
  const bodyChunk = xml.slice(Math.max(0, bodyAt - 900), bodyAt + 40);
  assert.match(bodyChunk, /w:eastAsia="宋体"/);
  assert.match(bodyChunk, /w:sz w:val="24"/);
  assert.match(bodyChunk, /w:ascii="宋体"/);
  assert.match(bodyChunk, /w:firstLine="480"/);
  const headingAt = xml.indexOf('资格性和符合性审查索引表');
  const headingChunk = xml.slice(Math.max(0, headingAt - 700), headingAt + 40);
  assert.match(headingChunk, /w:eastAsia="方正小标宋简体"/);
  assert.match(headingChunk, /w:sz w:val="32"/);
});

test('fills a known year on the cover and letter date blanks consistently, without inventing month or day', async () => {
  const source = await officialFormatFixture();
  const compiled = compileAutoDocxTemplate(source, [], {
    formatHeadings: [{ heading: '投标文件格式', normalizedHeading: '投标文件格式', evidence: '投标文件格式' }],
    fixedFieldValues: {
      日期: '2025年××月××日',
    },
  });
  const paragraphs = paragraphTexts(compiled.buffer);
  const dates = paragraphs.filter((text) => /年.*月.*日/.test(text));
  assert.ok(dates.some((text) => text.includes('2025年××月××日')), JSON.stringify(dates));
  assert.equal(dates.some((text) => /20[×xX]{2}年/.test(text)), false, JSON.stringify(dates));
  assert.equal(dates.some((text) => /2025年\d{1,2}月/.test(text) && !/2025年××月/.test(text)), false, 'must not invent a month');
});
