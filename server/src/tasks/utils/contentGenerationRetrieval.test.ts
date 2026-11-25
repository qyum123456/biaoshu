import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSectionQueries,
  deriveSectionFillRequirements,
  renderSectionEvidenceMarkdown,
  retrieveSectionEvidence,
} from './contentGenerationRetrieval';

const officialSlots = [
  {
    anchorId: 'tbl:1:r:2:c:3',
    tableId: 'tbl:1',
    header: '投标总价',
    tableHeaders: ['序号', '项目名称', '投标总价', '交货期'],
    text: '请填写投标总价',
    nearbyText: '开标一览表',
    location: '开标一览表',
  },
];

test('根据锁定目录和官方格式要求生成本节填写要点与查询词', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 'format-part-1-table-1', title: '开标一览表', description: '按招标要求填写报价', templateFillKind: 'table' },
    officialSlots,
  });
  assert.equal(requirement.kind, 'table');
  assert.ok(requirement.tableHeaders.includes('投标总价'));
  assert.ok(requirement.needs.some((need) => need.includes('投标总价')));
  assert.ok(requirement.officialSlots.some((slot) => slot.anchorId === 'tbl:1:r:2:c:3'));
  const queries = buildSectionQueries(requirement);
  assert.ok(queries.includes('开标一览表'));
  assert.ok(queries.some((query) => query.includes('投标总价')));
});

test('会按查询词检索招标解析内容，命中可进入填写依据', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-price', title: '开标一览表', templateFillKind: 'table' },
    officialSlots,
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 投标人须知\n\n开标一览表应填写投标总价。本项目投标总价为壹佰万元整。\n',
    knowledgeSelected: false,
    knowledgeMaterials: [{ id: 'kb-secret', title: '不该出现', content: '知识库里的机密报价 999 万元' }],
  });
  assert.equal(result.knowledgeQueried, false);
  assert.equal(result.knowledgeHitCount, 0);
  assert.ok(result.hits.some((hit) => hit.source === 'tender' && hit.quote.includes('壹佰万元整')));
  const evidence = renderSectionEvidenceMarkdown(result);
  assert.match(evidence, /壹佰万元整/);
  assert.doesNotMatch(evidence, /999 万元/);
  assert.match(evidence, /没有检索知识库/);
});

test('选择知识库时检索所选文档全部条目，而不是忽略检索', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-service', title: '服务质量保障', description: '说明巡检和应急响应' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 技术要求\n\n投标人应提供服务质量保障措施。\n',
    knowledgeSelected: true,
    knowledgeMaterials: [
      { id: 'kb-catalog', title: '目录引用过的条目', content: '无关的公司简介。' },
      { id: 'kb-extra', title: '未被目录引用的巡检手册', content: '我方每日巡检两次，并在 15 分钟内应急响应。' },
    ],
  });
  assert.equal(result.knowledgeQueried, true);
  assert.ok(result.hits.some((hit) => hit.source === 'knowledge' && hit.quote.includes('15 分钟内应急响应')));
});

test('未选择知识库时即使传入材料也不查库', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-service', title: '服务质量保障' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 技术要求\n\n投标人应提供服务质量保障措施。\n',
    knowledgeSelected: false,
    knowledgeMaterials: [
      { id: 'kb-extra', title: '巡检手册', content: '我方每日巡检两次，并在 15 分钟内应急响应。' },
    ],
  });
  assert.equal(result.knowledgeQueried, false);
  assert.equal(result.knowledgeHitCount, 0);
  assert.equal(result.hits.some((hit) => hit.source === 'knowledge'), false);
  assert.doesNotMatch(renderSectionEvidenceMarkdown(result), /15 分钟内应急响应/);
});

test('查询词使用官方槽位和别名，而不把填写套话当成检索词', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-auth', title: '法定代表人授权委托书', templateFillKind: 'field' },
  });
  const queries = requirement.queries.join('\n');
  assert.ok(queries.includes('法定代表人授权委托书') || queries.includes('授权委托书'));
  assert.ok(queries.includes('法定代表人') || queries.includes('授权代表'));
  assert.equal(queries.includes('只写有依据的内容'), false);
  assert.equal(queries.includes('撰写小节'), false);
});

test('小节能检索到标题用词不同的招标要求，并附上已锁定目录', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-service', title: '售后服务方案', description: '说明运维与应急安排' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: `# 2 投标人须知
投标人应当在投标截止时间前递交投标文件。投标文件应当密封完好并装订成册。

# 4 运维保障要求
中标人应每月巡检不少于两次，故障响应不超过 30 分钟。

# 8 投标文件格式
## 8.1 售后服务方案
`,
    outlineItems: [
      { id: 's-letter', title: '投标函' },
      { id: 's-service', title: '售后服务方案' },
      { id: 's-price', title: '开标一览表' },
    ],
    knowledgeSelected: false,
  });
  assert.ok(result.hits.some((hit) => hit.quote.includes('每月巡检不少于两次')));
  assert.ok(result.hits.some((hit) => hit.source === 'outline' && hit.quote.includes('开标一览表') && hit.quote.includes('当前小节')));
  const evidence = renderSectionEvidenceMarkdown(result);
  assert.match(evidence, /每月巡检不少于两次/);
  assert.match(evidence, /已锁定目录/);
});

test('选中的知识库即使标题不同也能作为证据，未选中的库不会进入依据', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-auth', title: '法定代表人授权委托书', templateFillKind: 'field' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: `# 1 招标公告
项目名称：蓝海运维服务项目
项目编号：ZH-2026-009
`,
    knowledgeSelected: true,
    knowledgeMaterials: [
      { id: 'kb-license', title: '营业执照及开户许可', content: '投标人名称：晨光信息技术有限公司。法定代表人：李明。开户行：华夏银行北京分行。' },
      { id: 'kb-party', title: '年会节目单', content: '公司年会将在十二月举办，节目包括合唱和小品。' },
    ],
  });
  assert.equal(result.knowledgeQueried, true);
  assert.ok(result.hits.some((hit) => hit.source === 'knowledge' && hit.quote.includes('华夏银行北京分行')));
  assert.equal(result.hits.some((hit) => hit.quote.includes('公司年会将在十二月举办')), false);
  assert.match(renderSectionEvidenceMarkdown(result), /华夏银行北京分行/);
  assert.doesNotMatch(renderSectionEvidenceMarkdown(result), /公司年会将在十二月举办/);
});

test('用户明确勾选的知识库条目即使与标题用词不同也会进入依据', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's0', title: '服务0' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 采购需求\n提供运维服务。\n',
    knowledgeSelected: true,
    knowledgeExplicitlySelected: true,
    knowledgeMaterials: [
      { id: 'doc-a::item-1', title: '选中资料', content: '选中资料正文' },
    ],
  });
  assert.equal(result.knowledgeQueried, true);
  assert.ok(result.hits.some((hit) => hit.source === 'knowledge' && hit.quote.includes('选中资料正文')));
});
