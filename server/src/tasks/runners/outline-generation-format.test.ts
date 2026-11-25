import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildOutlineFromFixedFormatHint } from './outline-generation';
import {
  collectVisibleOutlineTitles,
  extractOfficialBidFormatHeadings,
  hasLockableOfficialFormat,
} from '../utils/outlineFormatLock';
import { isContentGenerationTarget } from '../utils/contentGenerationHelpers';

test('原稿数字标题的标点随标题保存，不被转为另一套编号', () => {
  const headings = extractOfficialBidFormatHeadings('# 第八章 投标文件格式\n## 一、资格证明文件\n## （一）资格材料\n## 1、声明函\n我方承诺。\n## 2．承诺书\n我方承诺。');
  assert.deepEqual(headings[0].children[0].children.map(item => item.number), ['1、', '2．']);
});

test('原稿独立表单即使没有 AI 提取字段也必须是可填写节点', () => {
  const result = buildOutlineFromFixedFormatHint({ documentParts: [], attachments: [], globalRequirements: [], unresolvedItems: [] }, {
    tenderMarkdown: '# 第八章 投标文件格式\n## 一、投标函\n致采购人：\n我方承诺遵守全部条款。\n## 二、服务方案\n请编写服务方案。',
  });
  assert.equal(isContentGenerationTarget(result.outline[0]), true);
  assert.equal(result.outline[0].contentMode, 'template-fill');
  assert.equal(result.outline[1].contentMode, 'ai-generate');
});

test('没有原稿定位的 AI 表格与附件不会改变已锁定的可见目录', () => {
  const result = buildOutlineFromFixedFormatHint({ documentParts: [{ order: 1, title: '技术文件', kind: 'technical', requiredness: 'required', fields: [], nodes: [], tables: [{ title: 'AI 额外表格' }] }], attachments: [{ order: 1, name: 'AI 额外附件', requiredness: 'required', fields: [] }], globalRequirements: [], unresolvedItems: [] }, {
    tenderMarkdown: '# 第八章 投标文件格式\n## 一、技术文件\n## （一）服务方案',
  });
  assert.deepEqual(collectVisibleOutlineTitles(result.outline).map(n => n.title), ['技术文件', '服务方案']);
});

test('原稿未编号的身份证明和授权书归入所属资格项，不追加到资格文件末尾', () => {
  const markdown = `# 第八章 投标文件格式
## 五、资格证明文件
## （一）能力证明
## （二）法人/负责人身份证明及授权委托书
## 法人/负责人/自然人身份证明
致：采购人
## 法定代表人授权委托书
本授权书声明如下。
## （三）财务会计制度承诺书
## 六、符合性审查响应详情
## （一）联合体投标声明函`;
  const official = extractOfficialBidFormatHeadings(markdown);
  assert.deepEqual(official[0].children[1].children.map(n => n.title), ['法人/负责人/自然人身份证明', '法定代表人授权委托书']);
  assert.deepEqual(official[0].children[1].numberParts, [8, 5, 2]);
  assert.deepEqual(official[1].children[0].numberParts, [8, 6, 1]);
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{ order: 5, title: '五、资格证明文件', kind: 'qualification', requiredness: 'required', fields: [],
      tables: [{ title: '法定代表人授权委托书', source: '第八章 投标文件格式(二)' }], nodes: [] }],
    attachments: [], globalRequirements: [], unresolvedItems: [],
  }, { tenderMarkdown: markdown });
  const qualification = result.outline[0];
  const visible = collectVisibleOutlineTitles([qualification]);
  assert.equal(visible.filter(n => n.title === '法定代表人授权委托书').length, 1);
  assert.equal(visible.find(n => n.title === '法定代表人授权委托书')?.depth, 3);
});

test('已识别原稿目录时，没有来源位置的 AI 补充标题不能混入正式目录', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{ order: 1, title: '技术文件', kind: 'technical', requiredness: 'required', fields: [], tables: [],
      nodes: [{ title: '模型额外发挥', kind: 'generated_content', fields: [], tables: [], children: [] }] }],
    attachments: [], globalRequirements: [], unresolvedItems: [],
  }, { tenderMarkdown: '# 第八章 投标文件格式\n## 一、技术文件\n## （一）服务方案' });
  assert.deepEqual(collectVisibleOutlineTitles(result.outline).map(n => n.title), ['技术文件', '服务方案']);
});

test('跨行承诺书标题提取完整且按固定表单填写', () => {
  const title = '参加政府采购活动前3年内在经营活动中没有重大违法记录的承诺书';
  const markdown = '# 第八章 投标文件格式\n\n# 五、资格证明文件\n\n# （六）参加政府采购活动前3年内在经营活动中没有重大违法记录的\n\n承诺书\n\n我单位承诺如下。';
  const headings = extractOfficialBidFormatHeadings(markdown);
  assert.equal(headings[0].children[0].title, title);
  const result = buildOutlineFromFixedFormatHint({ documentParts: [], attachments: [], globalRequirements: [], unresolvedItems: [] }, { tenderMarkdown: markdown });
  const item = (result.outline[0].children as Array<Record<string, unknown>>)[0];
  assert.equal(item.contentMode, 'template-fill');
});

test('locks outline skeleton to extracted fixed-format parts and attachments', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 2,
      title: '技术文件',
      kind: 'technical',
      requiredness: 'required',
      instructions: '按原文顺序编制',
      fields: [],
      tables: [],
      nodes: [
        { title: '技术方案', kind: 'generated_content', instructions: '编写技术响应', fields: [], tables: [], children: [] },
        { title: '签字页', kind: 'signature', instructions: '人工签字', fields: [], tables: [], children: [] },
        { title: '投标函', kind: 'fixed_form', instructions: '填写并盖章', fields: [], tables: [], children: [] },
        { title: '签字页', kind: 'signature', instructions: '人工签字', fields: [], tables: [], children: [] },
      ],
    }],
    attachments: [{ order: 1, name: '投标函', requiredness: 'required', fillInstructions: '签字盖章', fields: [] }],
    globalRequirements: [],
    unresolvedItems: [],
  });
  assert.deepEqual(result.outline.map((item) => item.title), ['技术文件', '附件']);
  const partChildren = result.outline[0].children as Array<Record<string, unknown>>;
  assert.equal(partChildren[0].contentMode, 'ai-generate');
  assert.equal(partChildren[0].hiddenFromOutline, false);
  assert.equal(partChildren[1].contentMode, 'other');
  assert.equal(partChildren[1].hiddenFromOutline, true);
  assert.equal(partChildren[2].title, '投标函');
  assert.equal(partChildren[2].hiddenFromOutline, false);
  assert.equal((result.outline[1].children as Array<Record<string, unknown>>)[0].title, '投标函');
  assert.equal((result.outline[1].children as Array<Record<string, unknown>>)[0].contentMode, 'template-fill');
});

test('keeps loose fields hidden while promoting official tables in the locked outline', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1,
      title: '商务文件',
      kind: 'business',
      requiredness: 'required',
      instructions: '',
      fields: [{ name: '投标人名称', dataType: 'company', requiredness: 'required', instruction: '填写企业全称', evidence: [] }],
      tables: [{ title: '分项报价表', columns: ['名称'], rowRequirement: '按采购需求填写', requiredness: 'required', evidence: [] }],
      nodes: [],
    }],
    attachments: [],
    globalRequirements: [],
    unresolvedItems: [],
  });
  const children = result.outline[0].children as Array<Record<string, unknown>>;
  assert.deepEqual(children.map((item) => item.title), ['投标人名称', '分项报价表']);
  assert.deepEqual(children.map((item) => item.contentMode), ['template-fill', 'template-fill']);
  assert.deepEqual(children.map((item) => item.hiddenFromOutline), [true, false]);
});

test('deduplicates sibling headings when one copy includes a Chinese enumeration prefix', () => {
  const title = '\u8d44\u683c\u8bc1\u660e\u6750\u6599';
  const numberedTitle = '\uFF08\u4E00\uFF09' + title;
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1,
      title: '\u6280\u672f\u90e8\u5206\u683c\u5f0f',
      kind: 'technical',
      requiredness: 'required',
      instructions: '',
      fields: [],
      tables: [],
      nodes: [
        { title, kind: 'generated_content', instructions: 'official heading', fields: [], tables: [], children: [] },
        { title: numberedTitle, kind: 'generated_content', instructions: 'duplicate node', fields: [], tables: [], children: [] },
      ],
    }],
    attachments: [],
    globalRequirements: [],
    unresolvedItems: [],
  }, {
    tenderMarkdown: [
      '## 7 \u6295\u6807\u6587\u4ef6\u683c\u5f0f',
      '## 7.1 \u6280\u672f\u90e8\u5206\u683c\u5f0f',
      `## 7.1.1 ${title}`,
    ].join('\n'),
  });

  const children = result.outline[0].children as Array<Record<string, unknown>>;
  assert.deepEqual(children.map((item) => item.title), [title]);
  assert.equal(children[0].description, 'official heading');
});

test('marks an unclassified official leaf heading as a body-generation target', () => {
  const title = '\u98ce\u9669\u7ba1\u7406\u4e0e\u5e94\u6025\u9884\u6848';
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1,
      title: '\u6280\u672f\u90e8\u5206\u683c\u5f0f',
      kind: 'technical',
      requiredness: 'required',
      instructions: '',
      fields: [],
      tables: [],
      nodes: [],
    }],
    attachments: [],
    globalRequirements: [],
    unresolvedItems: [],
  }, {
    tenderMarkdown: [
      '## 7 \u6295\u6807\u6587\u4ef6\u683c\u5f0f',
      '## 7.1 \u6280\u672f\u90e8\u5206\u683c\u5f0f',
      `## 7.1.1 ${title}`,
    ].join('\n'),
  });

  const leaf = (result.outline[0].children as Array<Record<string, unknown>>)[0];
  assert.equal(leaf.title, title);
  assert.equal(leaf.contentMode, 'ai-generate');
});

test('numbered hint variants enrich existing official headings without appending duplicates', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1, title: '符合性审查响应详情', kind: 'business', requiredness: 'required', instructions: '',
      fields: [], tables: [], nodes: [
        { title: '(二) 声明函(无关联企业情形)', kind: 'fixed_form', instructions: '无关联企业时填写', fields: [], tables: [], children: [] },
        { title: '（六）参加政府采购活动前3年内没有重大违法记录的承诺书', kind: 'fixed_form', instructions: '按真实情况承诺', fields: [], tables: [], children: [] },
      ],
    }],
    attachments: [], globalRequirements: [], unresolvedItems: [],
  }, { tenderMarkdown: [
    '# 第八章 投标文件格式',
    '## 六、符合性审查响应详情',
    '## （二）投标供应商关联性企业说明',
    '## 1、与投标供应商存在关联企业明细表',
    '## 2、声明函',
    '## （六）参加政府采购活动前3年内没有重大违法记录的',
  ].join('\n') });
  assert.deepEqual(collectVisibleOutlineTitles(result.outline).map(({ depth, title }) => ({ depth, title })), [
    { depth: 1, title: '符合性审查响应详情' },
    { depth: 2, title: '投标供应商关联性企业说明' },
    { depth: 3, title: '与投标供应商存在关联企业明细表' },
    { depth: 3, title: '声明函' },
    { depth: 2, title: '参加政府采购活动前3年内没有重大违法记录的' },
  ]);
});

test('does not duplicate a fixed table described in both tables and nodes', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1,
      title: '二、开标一览表',
      kind: 'price',
      requiredness: 'required',
      instructions: '',
      fields: [],
      tables: [{ title: '开标一览表', columns: ['报价'], rowRequirement: '填写报价', requiredness: 'required', evidence: [] }],
      nodes: [{ title: '开标一览表', kind: 'fixed_table', instructions: '填写报价', fields: [], tables: [], children: [] }],
    }],
    attachments: [],
    globalRequirements: [],
    unresolvedItems: [],
  });
  const children = result.outline[0].children as Array<Record<string, unknown>>;
  assert.deepEqual(children.map((item) => item.title), ['开标一览表']);
  assert.equal(children[0].hiddenFromOutline, false);
});

test('does not add a synthetic child that only repeats its numbered part title', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1,
      title: '二、开标一览表',
      kind: 'price',
      requiredness: 'required',
      instructions: '',
      fields: [],
      tables: [],
      nodes: [{ title: '开标一览表', kind: 'composite', instructions: '', fields: [], tables: [], children: [] }],
    }],
    attachments: [],
    globalRequirements: [],
    unresolvedItems: [],
  });
  const children = result.outline[0].children as Array<Record<string, unknown>> | undefined;
  assert.deepEqual((children || []).map((item) => item.title), []);
});

test('attaches extracted attachments to the source document part instead of creating a new top-level section', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [
      { order: 1, title: '一、商务文件', kind: 'business', requiredness: 'required', instructions: '', fields: [], tables: [], nodes: [] },
      { order: 2, title: '二、技术文件', kind: 'technical', requiredness: 'required', instructions: '', fields: [], tables: [], nodes: [] },
    ],
    attachments: [{ order: 1, name: '服务方案', requiredness: 'required', purpose: '技术响应内容', sourceHint: '第八章 投标文件格式 二（四）', fields: [] }],
    globalRequirements: [],
    unresolvedItems: [],
  });
  assert.deepEqual(result.outline.map((item) => item.title), ['一、商务文件', '二、技术文件']);
  assert.equal((result.outline[1].children as Array<Record<string, unknown>>)[0].title, '服务方案');
  assert.equal((result.outline[1].children as Array<Record<string, unknown>>)[0].id, 'format-part-2-attachment-1');
});

const SAMPLE_TENDER_FORMAT = `目录
7 投标文件格式....20
7.1 商务部分格式....22

## 7 投标文件格式

投标文件包括但不限于本章所述内容，本章提供格式文件的请按格式要求制作。

# 商务技术部分 / 价格部分 / ××× 第×册 / 共×册

## 7.1 商务部分格式
## 7.1.1 资格性和符合性审查索引表
## 7.1.2 商务评分标准索引表
## 7.1.3 投标函
## 7.1.4 法定代表人资格证明书
## 7.1.5 授权委托书
## 7.1.6 投标人基本信息表
## 7.1.7 资格能力条件要求证明文件
## 7.1.8 声明函
## 7.1.9 保密协议
六、涉嫌发生失泄密事件，乙方应当及时上报并采取相应补救措施，尽全力降
## 7.1.10 合同主要条款
## 7.1.11 联合体协议
7.1.12 商务评审相关附件

商务评审相关附件 1 进度计划安排
商务评审相关附件 2 售后服务方案

## 7.2 技术部分格式
## 7.2.1 技术评分标准索引表
## 7.2.2 技术响应偏离表
## 7.2.3 产品构成/系统组成一览表
## 7.2.4 技术方案
## 7.2.5 技术评审相关附件
## 7.3 价格部分格式
## 7.3.1 开标一览表
## 7.3.2 价格评审相关附件
价格评审相关附件 1 分项报价表格式
价格评审相关附件 2 相关价格支撑材料
7.4 其他
7.4.1 投标文件封装标记格式
# 7.4.2 装备采购质疑相关格式要求
质疑相关附件 1 装备采购质疑书
质疑相关附件 2 装备采购撤回质疑申请
## 7.4.3 装备采购投诉相关格式要求
投诉相关附件 1 装备采购投诉书
投诉相关附件 2 装备采购撤回投诉申请

## 8 合同条款
`;

test('extracts official bid-format headings in original order, including 7.4 and named attachments', () => {
  const headings = extractOfficialBidFormatHeadings(SAMPLE_TENDER_FORMAT);
  assert.deepEqual(headings.map((item) => item.title), ['商务部分格式', '技术部分格式', '价格部分格式', '其他']);
  assert.deepEqual(headings[0].children.map((item) => item.title), [
    '资格性和符合性审查索引表',
    '商务评分标准索引表',
    '投标函',
    '法定代表人资格证明书',
    '授权委托书',
    '投标人基本信息表',
    '资格能力条件要求证明文件',
    '声明函',
    '保密协议',
    '合同主要条款',
    '联合体协议',
    '商务评审相关附件',
  ]);
  assert.deepEqual(headings[0].children.at(-1)?.children.map((item) => item.title), ['进度计划安排', '售后服务方案']);
  assert.deepEqual(headings[2].children.map((item) => item.title), ['开标一览表', '价格评审相关附件']);
  assert.deepEqual(headings[2].children[1].children.map((item) => item.title), ['分项报价表格式', '相关价格支撑材料']);
  assert.deepEqual(headings[3].children.map((item) => item.title), ['投标文件封装标记格式', '装备采购质疑相关格式要求', '装备采购投诉相关格式要求']);
  assert.deepEqual(headings[3].children[1].children.map((item) => item.title), ['装备采购质疑书', '装备采购撤回质疑申请']);
  assert.deepEqual(headings[3].children[2].children.map((item) => item.title), ['装备采购投诉书', '装备采购撤回投诉申请']);
});

test('locks the visible outline to official format headings and nests fields, sub-tables and attachments', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [
      {
        order: 1,
        title: '商务部分格式',
        kind: 'business',
        requiredness: 'required',
        sourceHint: '7.1 商务部分格式',
        fields: [{ name: '投标人名称', instruction: '填写企业全称' }, { name: '项目编号', instruction: '填写项目编号' }],
        tables: [
          { title: '资格性和符合性审查索引表', source: '7.1.1', row_requirement: '填写页码' },
          { title: '投标人基本信息表', source: '7.1.6', row_requirement: '填写企业信息' },
          { title: '承担任务状况', source: '7.1.12 商务评审相关附件4', row_requirement: '填写业绩' },
        ],
        nodes: [
          { title: '投标函', kind: 'fixed_form', instructions: '填写承诺条款', fields: [], tables: [], children: [] },
          { title: '商务评审相关附件(进度/售后/质保/技术能力/配套能力/其他证明)', kind: 'generated_content', instructions: '格式自拟', fields: [], tables: [], children: [] },
        ],
      },
      {
        order: 2,
        title: '技术部分格式',
        kind: 'technical',
        requiredness: 'required',
        sourceHint: '7.2 技术部分格式',
        fields: [{ name: '页码', instruction: '填写页码' }],
        tables: [{ title: '技术评分标准索引表', source: '7.2.1' }],
        nodes: [{ title: '技术方案', kind: 'generated_content', instructions: '编写技术方案', fields: [], tables: [], children: [] }],
      },
      {
        order: 3,
        title: '价格部分格式',
        kind: 'price',
        requiredness: 'required',
        sourceHint: '7.3 价格部分格式',
        fields: [],
        tables: [
          { title: '开标一览表', source: '7.3.1' },
          { title: '价格方案汇总表', source: '7.3.2 表1' },
        ],
        nodes: [],
      },
      {
        order: 4,
        title: '封装标记与其他格式要求',
        kind: 'other',
        requiredness: 'required',
        sourceHint: '7.4 其他',
        fields: [{ name: '密级与保密期限', instruction: '填写密级' }],
        tables: [],
        nodes: [{ title: '装备采购质疑书/撤回质疑申请', kind: 'fixed_form', instructions: '', fields: [], tables: [], children: [] }],
      },
    ],
    attachments: [
      { order: 1, name: '进度计划安排', requiredness: 'conditional', purpose: '商务评分', sourceHint: '7.1.12 商务评审相关附件1', fields: [] },
      { order: 2, name: '技术评审相关附件', requiredness: 'conditional', purpose: '技术证明', sourceHint: '7.2.5', fields: [] },
      { order: 3, name: '价格评审相关附件(表1-5及相关支撑材料)', requiredness: 'required', purpose: '报价支撑', sourceHint: '7.3.2', fields: [] },
    ],
    globalRequirements: [],
    unresolvedItems: [],
  }, { tenderMarkdown: SAMPLE_TENDER_FORMAT });

  assert.deepEqual(result.outline.map((item) => item.title), ['商务部分格式', '技术部分格式', '价格部分格式', '其他']);
  const visible = collectVisibleOutlineTitles(result.outline);
  assert.deepEqual(visible.filter((item) => item.depth === 1).map((item) => item.title), ['商务部分格式', '技术部分格式', '价格部分格式', '其他']);
  assert.deepEqual(visible.filter((item) => item.depth === 2).map((item) => item.title), [
    '资格性和符合性审查索引表',
    '商务评分标准索引表',
    '投标函',
    '法定代表人资格证明书',
    '授权委托书',
    '投标人基本信息表',
    '资格能力条件要求证明文件',
    '声明函',
    '保密协议',
    '合同主要条款',
    '联合体协议',
    '商务评审相关附件',
    '技术评分标准索引表',
    '技术响应偏离表',
    '产品构成/系统组成一览表',
    '技术方案',
    '技术评审相关附件',
    '开标一览表',
    '价格评审相关附件',
    '投标文件封装标记格式',
    '装备采购质疑相关格式要求',
    '装备采购投诉相关格式要求',
  ]);
  const business = result.outline[0];
  const businessChildren = business.children as Array<Record<string, unknown>>;
  const hiddenFields = businessChildren.filter((item) => item.hiddenFromOutline === true);
  assert.deepEqual(hiddenFields.map((item) => item.title), ['投标人名称', '项目编号']);
  const attachments = businessChildren.find((item) => String(item.title).startsWith('商务评审相关附件'));
  const attachmentChildren = (attachments?.children as Array<Record<string, unknown>> || []).map((item) => item.title);
  assert.ok(attachmentChildren.includes('进度计划安排'));
  assert.ok(attachmentChildren.includes('承担任务状况'));
  assert.equal(((attachments?.children as Array<Record<string, unknown>>) || []).find(item => item.title === '承担任务状况')?.hiddenFromOutline, true);
  assert.ok(!visible.some(item => item.title === '承担任务状况' || item.title === '价格方案汇总表'));
  assert.ok(visible.some((item) => item.title === '分项报价表格式'));
  assert.ok(visible.some((item) => item.title === '装备采购质疑书'));
  assert.ok(!visible.some((item) => ['投标人名称', '项目编号', '密级与保密期限', '附件'].includes(item.title)));
  const priceAttachments = (result.outline[2].children as Array<Record<string, unknown>>).find((item) => String(item.title).includes('价格评审相关附件'));
  assert.ok(((priceAttachments?.children as Array<Record<string, unknown>>) || []).some((item) => item.title === '价格方案汇总表'));
});

const SAMPLE_CHINESE_CHAPTER_FORMAT = `目录
第八章 投标文件格式....40

## 第八章 投标文件格式

# 服务类政府采购 投标文件

项目名称：________

## 一、投标函
致：（采购人名称）
一、我方授权代表处理本项目投标的有关事宜，该句是函件正文不是目录。

## 二、开标一览表
## 三、投标价格明细表
## 四、评审因素和内容响应详情
## （一）商务要求响应表
## （二）技术要求响应表
## 五、资格证明文件
## （八）落实政府采购政策需满足的资格要求
## 1、中小企业声明函（服务）

## 第九章 合同条款
`;

test('extracts official headings from a 第X章 format chapter that uses 一、 and （一） entries', () => {
  const headings = extractOfficialBidFormatHeadings(SAMPLE_CHINESE_CHAPTER_FORMAT);
  assert.deepEqual(headings.map((item) => item.title), ['投标函', '开标一览表', '投标价格明细表', '评审因素和内容响应详情', '资格证明文件']);
  assert.deepEqual(headings[3].children.map((item) => item.title), ['商务要求响应表', '技术要求响应表']);
  assert.deepEqual(headings[4].children.map((item) => item.title), ['落实政府采购政策需满足的资格要求']);
  assert.deepEqual(headings[4].children[0].children.map((item) => item.title), ['中小企业声明函（服务）']);
  assert.equal(headings.some((item) => item.title.includes('服务类政府采购')), false);
});

const SAMPLE_LABELED_FORMAT = `目录
第七章 投标文件格式....49

## 第七章 投标文件格式

## 投标人编制文件须知
1、投标人按照本部分的顺序编制投标文件。

## 格式一：投标函格式（实质性格式）
## 投标函
致：________（招标人）
1. 所附投标价格表中规定的应提交和交付的货物投标总价如下。

## 格式二：开标一览表格式（实质性格式）
## 开标一览表
格式五：授权委托书格式（实质性格式）
## 授权委托书
## (招标代理公司名称)：
## 格式十六：中标服务费承诺书格式
## 中标服务费承诺书

## 第八章 评标办法
`;

test('extracts 格式X labeled official entries and drops inner form titles, notes and placeholders', () => {
  const headings = extractOfficialBidFormatHeadings(SAMPLE_LABELED_FORMAT);
  assert.deepEqual(headings.map((item) => item.title), [
    '投标函格式',
    '开标一览表格式',
    '授权委托书格式',
    '中标服务费承诺书格式',
  ]);
  assert.equal(headings.some((item) => item.title === '投标函' || item.title === '开标一览表' || item.title === '授权委托书' || item.title === '中标服务费承诺书'), false);
  assert.equal(headings.some((item) => /须知|招标代理公司名称/.test(item.title)), false);
});

test('prefers the 第X章 format chapter over an earlier 须知 subsection also titled 投标文件格式', () => {
  const markdown = `# 目录
第八章 投标文件格式....40

## 4.8 投标文件格式
投标人应按本章第八章格式编制投标文件。

## 5. 招标文件的澄清与修改
采购人可对招标文件进行澄清。
## 投标文件的编制
## 投标文件的递交
## 开标及评标
## 确定中标
## 合同及履约验收

## 第八章 投标文件格式
## 一、投标函
## 二、开标一览表
## 三、投标价格明细表

## 第九章 合同条款
`;
  const headings = extractOfficialBidFormatHeadings(markdown);
  assert.deepEqual(headings.map((item) => item.title), ['投标函', '开标一览表', '投标价格明细表']);
  assert.equal(headings.some((item) => /澄清|编制|递交|开标及评标|确定中标|履约验收/.test(item.title)), false);
});

test('does not treat in-chapter form items or reference TOC lines as the next chapter', () => {
  const markdown = `## 第七章 投标文件格式
## 格式一：投标函格式（实质性格式）
## 投标函
## 格式七：资格证明文件格式
# 8 投标人无关联关系书面声明函（格式）
## 11 关联关系相关证明材料
## 格式八：合同条款偏离表格式（实质性格式）
## 格式十六：中标服务费承诺书格式

## 第八章 评标办法
`;
  const headings = extractOfficialBidFormatHeadings(markdown);
  assert.deepEqual(headings.map((item) => item.title), [
    '投标函格式',
    '资格证明文件格式',
    '合同条款偏离表格式',
    '中标服务费承诺书格式',
  ]);
  assert.ok(headings[1].children.some((item) => item.title.includes('无关联关系')));

  const dotted = extractOfficialBidFormatHeadings(`## 7 投标文件格式
## 7.1 商务部分格式
## 7.2 技术部分格式
## 目录 (参考格式)
1. 技术评分标准索引表....X
2. 技术方案....X
## 7.2.1 技术评分标准索引表
## 7.2.4 技术方案
## 7.3 价格部分格式
## 7.3.1 开标一览表
## 8 合同条款
`);
  assert.deepEqual(dotted.map((item) => item.title), ['商务部分格式', '技术部分格式', '价格部分格式']);
  assert.deepEqual(dotted[1].children.map((item) => item.title), ['技术评分标准索引表', '技术方案']);
  assert.deepEqual(dotted[2].children.map((item) => item.title), ['开标一览表']);
});

test('ignores 须知 mentions and unnumbered headings that only contain 投标文件格式', () => {
  const markdown = `# 投标须知
投标人必须按投标文件格式编制投标文件。
## 投标文件格式
投标人应按本章第八章格式编制投标文件。
## 3 投标文件的递交
递交地点见公告。

## 第八章 投标文件格式
## 一、投标函
## 二、开标一览表
## 三、投标价格明细表

## 第九章 合同条款
## 一、一般规定
`;
  const headings = extractOfficialBidFormatHeadings(markdown);
  assert.deepEqual(headings.map((item) => item.title), ['投标函', '开标一览表', '投标价格明细表']);
  assert.equal(headings.some((item) => /递交|一般规定/.test(item.title)), false);
});

test('stops an unnumbered official format chapter at the next 第X章', () => {
  const headings = extractOfficialBidFormatHeadings(`## 投标文件格式
## 一、投标函
## 二、开标一览表
## 第九章 评标办法
## 一、评标方法
## 二、评标程序
`);
  assert.deepEqual(headings.map((item) => item.title), ['投标函', '开标一览表']);
  assert.equal(headings.some((item) => /评标/.test(item.title)), false);
});

test('extracts unhashed 一、 entries inside a dotted format chapter', () => {
  const headings = extractOfficialBidFormatHeadings(`## 7 投标文件格式
一、投标函
二、开标一览表
三、技术方案
## 8 合同条款
`);
  assert.deepEqual(headings.map((item) => item.title), ['投标函', '开标一览表', '技术方案']);
  assert.deepEqual(headings.map((item) => item.number), ['一、', '二、', '三、']);
});

test('ignores leaderless reference TOC lines ending in X', () => {
  const dotted = extractOfficialBidFormatHeadings(`## 7 投标文件格式
## 7.1 商务部分格式
## 目录 (参考格式)
1. 技术评分标准索引表	X
2. 技术方案 X
一、投标函    X
## 7.2 技术部分格式
## 7.2.1 技术评分标准索引表
## 7.2.4 技术方案
## 7.3 价格部分格式
## 7.3.1 开标一览表
## 8 合同条款
`);
  assert.deepEqual(dotted.map((item) => item.title), ['商务部分格式', '技术部分格式', '价格部分格式']);
  assert.deepEqual(dotted[1].children.map((item) => item.title), ['技术评分标准索引表', '技术方案']);
  assert.deepEqual(dotted[2].children.map((item) => item.title), ['开标一览表']);
  assert.equal(dotted[0].children.some((item) => item.title === '投标函'), false);
});

test('keeps official source numbers on locked titles and hides fields', () => {
  const result = buildOutlineFromFixedFormatHint({
    documentParts: [{
      order: 1,
      title: '商务部分格式',
      kind: 'business',
      requiredness: 'required',
      sourceHint: '7.1 商务部分格式',
      fields: [{ name: '投标人名称', instruction: '填写企业全称' }],
      tables: [],
      nodes: [],
    }],
    attachments: [],
    globalRequirements: [],
    unresolvedItems: [],
  }, {
    tenderMarkdown: `## 7 投标文件格式
## 7.1 商务部分格式
## 7.1.3 投标函
## 8 合同条款
`,
  });
  const visible = result.outline;
  assert.equal(visible[0].sourceNumber, '7.1');
  assert.equal((visible[0].children as Array<Record<string, unknown>>)[0].sourceNumber, '7.1.3');
  assert.deepEqual(collectVisibleOutlineTitles(visible).map((item) => item.title), ['商务部分格式', '投标函']);
  const hidden = ((visible[0].children || []) as Array<Record<string, unknown>>).filter((item) => item.hiddenFromOutline === true);
  assert.equal(hidden.some((item) => item.title === '投标人名称'), true);
});

test('hasLockableOfficialFormat is true only when official headings or hint parts exist', () => {
  assert.equal(hasLockableOfficialFormat({ officialHeadingCount: 3 }), true);
  assert.equal(hasLockableOfficialFormat({ officialHeadingCount: 0, hintPartCount: 2 }), true);
  assert.equal(hasLockableOfficialFormat({ officialHeadingCount: 0, hintAttachmentCount: 1 }), true);
  assert.equal(hasLockableOfficialFormat({ officialHeadingCount: 0, hintPartCount: 0, hintAttachmentCount: 0 }), false);
});
