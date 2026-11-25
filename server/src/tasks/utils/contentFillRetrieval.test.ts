import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRetrievedFillContext, extractProjectIdentifierLines, retrieveFillContext, splitTenderIntoFillChunks } from './contentFillRetrieval';

const SAMPLE_TENDER = `目录
7 投标文件格式....20

# 1 招标公告
项目名称：某指挥信息系统建设项目
项目编号：AC-2026-018
采购人：某采购单位

# 2 投标人须知
投标有效期为 90 日。交货地点为北京市海淀区。

六、涉嫌发生失泄密事件，乙方应当及时上报并采取相应补救措施，尽全力降

# 3 采购需求
系统应支持不少于 200 路并发接入，响应时间不超过 2 秒。

# 4 合同条款
质量保证期为验收合格后 36 个月。

# 5 评标办法
技术方案满分 40 分。

# 7 投标文件格式
## 7.1.3 投标函
（填写项目名称、项目编号和投标有效期）
## 7.2.4 技术方案
（按采购需求编写）
## 7.2.5 质量保证措施
（按合同条款响应质保要求）

# 8 合同条款附件
`;

test('splits tender chapters and keeps the format section out of requirement chunks', () => {
  const chunks = splitTenderIntoFillChunks(SAMPLE_TENDER);
  const kinds = new Map(chunks.map((chunk) => [chunk.heading, chunk.kind]));
  assert.equal(kinds.get('1 招标公告'), 'project-info');
  assert.equal(kinds.get('2 投标人须知'), 'instructions');
  assert.equal(kinds.get('3 采购需求'), 'requirements');
  assert.equal(kinds.get('4 合同条款'), 'contract');
  assert.equal(kinds.get('5 评标办法'), 'scoring');
  assert.equal(kinds.get('7.1.3 投标函'), 'format');
  assert.equal(kinds.get('7.2.4 技术方案'), 'format');
  assert.ok(chunks.some((chunk) => chunk.kind === 'format' && chunk.titlePath.includes('投标文件格式')));
  assert.equal(chunks.some((chunk) => chunk.heading.includes('涉嫌发生失泄密')), false);
});

test('retrieves project facts from other chapters when filling a format slot', () => {
  const result = retrieveFillContext({
    item: { id: 'format-part-1-node-3', title: '投标函', contentMode: 'template-fill' },
    parents: [{ title: '商务部分格式' }],
    tenderMarkdown: SAMPLE_TENDER,
  });
  assert.match(result.text, /【招标要求依据】/);
  assert.match(result.text, /某指挥信息系统建设项目/);
  assert.match(result.text, /AC-2026-018/);
  assert.match(result.text, /90 日/);
  assert.match(result.text, /【填写格式说明】/);
  assert.match(result.text, /不是事实来源/);
  assert.equal(result.hits.some((hit) => hit.role === 'requirement' && /AC-2026-018|90 日/.test(hit.quote)), true);
  assert.equal(result.hits.some((hit) => hit.role === 'requirement' && hit.kind === 'format'), false);
});

test('retrieves technical and contract requirements for the matching body sections', () => {
  const technical = buildRetrievedFillContext({
    item: { id: 'format-part-2-node-4', title: '技术方案', contentMode: 'ai-generate' },
    tenderMarkdown: SAMPLE_TENDER,
  });
  assert.match(technical, /200 路并发接入/);

  const warranty = buildRetrievedFillContext({
    item: { id: 'format-part-2-node-5', title: '质量保证措施', contentMode: 'template-fill' },
    tenderMarkdown: SAMPLE_TENDER,
  });
  assert.match(warranty, /36 个月/);
});

test('retrieves enterprise materials and already generated chapters when they match the slot', () => {
  const result = retrieveFillContext({
    item: { id: 'format-part-1-field-1', title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field' },
    tenderMarkdown: SAMPLE_TENDER,
    knowledgeItems: [
      { id: 'kb-1', title: '营业执照', resume: '投标人法定名称为晨光信息技术有限公司。' },
    ],
    generatedMaterials: [
      { id: 'format-part-1-node-6', title: '投标人基本信息表', content: '投标人名称：晨光信息技术有限公司\n统一社会信用代码：91110000MA0000001X' },
    ],
  });
  assert.match(result.text, /【企业资料】/);
  assert.match(result.text, /晨光信息技术有限公司/);
  assert.match(result.text, /【已生成章节】/);
  assert.match(result.text, /91110000MA0000001X/);
});

test('also works when the official format chapter is named 响应文件格式', () => {
  const markdown = `# 1 采购公告
项目编号：RF-11

# 6 响应文件格式
## 6.1 响应函
（填写项目编号）

# 7 附件
`;
  const result = retrieveFillContext({
    item: { id: 'format-part-1-node-1', title: '响应函', contentMode: 'template-fill' },
    tenderMarkdown: markdown,
  });
  assert.match(result.text, /RF-11/);
  assert.equal(splitTenderIntoFillChunks(markdown).find((chunk) => chunk.heading === '6.1 响应函')?.kind, 'format');
});

test('always attaches grounded project identifiers even when the section title does not overlap the announcement', () => {
  const markdown = `项目名称：蓝海运维服务项目
项目编号：ZH-2026-009
项目名称：________

# 3 采购需求
服务期限二年。

# 8 投标文件格式
## 8.1 法定代表人资格证明书
（填写法定代表人信息）
`;
  assert.deepEqual(extractProjectIdentifierLines(markdown), [
    '项目名称：蓝海运维服务项目',
    '项目编号：ZH-2026-009',
  ]);
  const result = retrieveFillContext({
    item: { id: 'format-part-1-node-2', title: '法定代表人资格证明书', contentMode: 'template-fill' },
    tenderMarkdown: markdown,
  });
  assert.match(result.text, /蓝海运维服务项目/);
  assert.match(result.text, /ZH-2026-009/);
  assert.doesNotMatch(result.text, /项目名称：________/);
});

test('does not let unmatched instruction chapters crowd out a differently worded service requirement', () => {
  const tender = `# 1 招标公告
项目名称：蓝海运维服务项目
项目编号：ZH-2026-009

# 2 投标人须知
投标人应当在投标截止时间前递交投标文件。投标文件应当密封完好。投标保证金应当按前附表提交。开标程序按本章执行。投标文件应当装订成册并编制目录。

# 3 采购需求
系统应支持不少于 200 路并发接入。

# 4 运维保障要求
中标人应每月巡检不少于两次，故障响应不超过 30 分钟，并在 4 小时内恢复服务。

# 8 投标文件格式
## 8.1 售后服务方案
（按运维保障要求编写）
`;
  const result = retrieveFillContext({
    item: { id: 'format-part-2-node-9', title: '售后服务方案', contentMode: 'ai-generate' },
    tenderMarkdown: tender,
  });
  assert.match(result.text, /每月巡检不少于两次/);
  assert.match(result.text, /故障响应不超过 30 分钟/);
});

test('finds enterprise identity facts for an authorization letter even when the material title differs', () => {
  const result = retrieveFillContext({
    item: { id: 'format-part-1-node-4', title: '法定代表人授权委托书', contentMode: 'template-fill' },
    tenderMarkdown: `# 1 招标公告
项目名称：蓝海运维服务项目
项目编号：ZH-2026-009

# 8 投标文件格式
## 8.1 法定代表人授权委托书
（填写法定代表人和授权代表）
`,
    knowledgeItems: [
      { id: 'kb-license', title: '营业执照及开户许可', content: '投标人名称：晨光信息技术有限公司。法定代表人：李明。住所：北京市海淀区示范路 1 号。开户行：华夏银行北京分行，账号：6223000000001。' },
      { id: 'kb-unrelated', title: '年会节目单', content: '公司年会将在十二月举办，节目包括合唱和小品。' },
    ],
  });
  assert.match(result.text, /【企业资料】/);
  assert.match(result.text, /晨光信息技术有限公司/);
  assert.match(result.text, /李明/);
  assert.match(result.text, /华夏银行北京分行/);
  assert.doesNotMatch(result.text, /公司年会将在十二月举办/);
});
