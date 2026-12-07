import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSectionQueries,
  deriveSectionFillRequirements,
  renderSectionEvidenceMarkdown,
  renderSectionRequirementMarkdown,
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
  assert.match(evidence, /没有检索企业素材/);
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

test('选中知识库但没有相关命中时不拿低相关条目硬凑', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's0', title: '服务0' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 采购需求\n提供运维服务。\n',
    knowledgeSelected: true,
    knowledgeExplicitlySelected: true,
    knowledgeMaterials: [
      { id: 'doc-a::item-1', title: '年会节目单', content: '公司年会将在十二月举办，节目包括合唱和小品。' },
      { id: 'doc-a::item-2', title: '选中资料', content: '选中资料正文' },
    ],
  });
  assert.equal(result.knowledgeQueried, true);
  assert.equal(result.knowledgeHitCount, 0);
  assert.equal(result.hits.some((hit) => hit.source === 'knowledge'), false);
  assert.equal(result.hits.some((hit) => hit.score === 4 && hit.source === 'knowledge'), false);
  assert.match(String(result.knowledgeEmptyLog || ''), /未检索到与本节相关的内容/);
});


test('结构化挂接的招标要求优先于词面检索', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-service', title: '售后服务方案', contentMode: 'ai-generate' },
    linkedRequirements: [
      { id: 'req-ops', title: '运维保障', quote: '须提供7×24小时运维保障，故障响应不超过30分钟。', kind: 'scoring', weight: '20分', sourceHeading: '评标办法' },
    ],
  });
  assert.ok(requirement.needs.some((need) => need.includes('运维保障')));
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 采购需求\n\n售后服务需承诺上门维修。\n',
    outlineItems: [
      { id: 's-tech', title: '技术方案' },
      { id: 's-service', title: '售后服务方案' },
    ],
    linkedRequirements: requirement.linkedRequirements,
    requirementChunks: [
      { id: 'chunk-unrelated', title: '付款方式', quote: '合同签订后支付预付款。', kind: '需求' },
    ],
    knowledgeSelected: false,
  });
  const linked = result.hits.find((hit) => hit.id === 'req-ops');
  assert.ok(linked, '应优先返回已挂接的评分或要求');
  assert.match(linked.quote, /7×24小时运维保障/);
  assert.ok(linked.score >= (result.hits.find((hit) => hit.quote.includes('上门维修'))?.score || 0));
  assert.ok(result.hits.some((hit) => hit.id === 'locked-outline' && hit.quote.includes('售后服务方案')));
  assert.equal(result.hits.some((hit) => String(hit.quote).includes('预付款')), false);
});

test('正文生成自动带上招标文件知识库，并与企业素材分开检索、标注来源', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-service', title: '售后服务方案', description: '说明运维与应急安排' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: `# 2 采购需求
中标人应每月巡检不少于两次，故障响应不超过 30 分钟。

# 8 投标文件格式
## 8.1 售后服务方案
请按格式填写售后服务方案。
`,
    tenderFormatMarkdown: `# 8 投标文件格式
## 8.1 售后服务方案
请按格式填写售后服务方案。
`,
    tenderKnowledgeMaterials: [
      { id: 'tender::ops', title: '运维保障要求', content: '中标人应每月巡检不少于两次，故障响应不超过 30 分钟。' },
    ],
    knowledgeSelected: false,
    knowledgeMaterials: [
      { id: 'kb-extra', title: '巡检手册', content: '我方每日巡检两次，并在 15 分钟内应急响应。' },
    ],
  });
  assert.equal(result.tenderKnowledgeQueried, true);
  assert.ok(result.hits.some((hit) => hit.source === 'tender-knowledge' && hit.quote.includes('每月巡检不少于两次')));
  assert.equal(result.knowledgeQueried, false);
  assert.equal(result.hits.some((hit) => hit.source === 'knowledge'), false);
  const sameQuoteCount = result.hits.filter((hit) => String(hit.quote).includes('每月巡检不少于两次')).length;
  assert.equal(sameQuoteCount, 1);
  const evidence = renderSectionEvidenceMarkdown(result);
  assert.match(evidence, /招标要求/);
  assert.match(evidence, /每月巡检不少于两次/);
  assert.doesNotMatch(evidence, /15 分钟内应急响应/);
  assert.match(evidence, /没有检索企业素材/);
  assert.match(evidence, /已自动检索本项目招标文件知识库/);
});

test('选择企业知识库时与招标文件知识库的命中分源列出，且不把企业库自动带上', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-service', title: '服务质量保障', description: '说明巡检和应急响应' },
  });
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 技术要求\n\n投标人应提供服务质量保障措施。\n',
    tenderKnowledgeMaterials: [
      { id: 'tender::req', title: '服务质量', content: '投标人应提供服务质量保障措施，故障响应不超过 30 分钟。' },
    ],
    knowledgeSelected: true,
    knowledgeMaterials: [
      { id: 'kb-extra', title: '巡检手册', content: '我方每日巡检两次，并在 15 分钟内应急响应。' },
    ],
  });
  assert.equal(result.tenderKnowledgeQueried, true);
  assert.equal(result.knowledgeQueried, true);
  assert.ok(result.hits.some((hit) => hit.source === 'tender-knowledge' && hit.quote.includes('故障响应不超过 30 分钟')));
  assert.ok(result.hits.some((hit) => hit.source === 'knowledge' && hit.quote.includes('15 分钟内应急响应')));
  const evidence = renderSectionEvidenceMarkdown(result);
  assert.match(evidence, /招标要求/);
  assert.match(evidence, /企业素材/);
  assert.match(evidence, /故障响应不超过 30 分钟/);
  assert.match(evidence, /15 分钟内应急响应/);
});

test('官方表骨架和表前说明会写入要求，投标文件格式原文即使未检索到也会进入依据', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 'format-part-1-table-1', title: '开标一览表', description: '按招标要求填写报价', templateFillKind: 'table' },
    officialSlots: officialSlots.map((slot) => ({
      ...slot,
      nearbyText: '开标一览表应对照招标文件填写投标总价和交货期。',
      agentEligible: slot.header === '投标总价',
      kind: slot.header === '投标总价' ? 'instructional' : slot.kind,
    })),
  });
  const requirementMd = renderSectionRequirementMarkdown(requirement);
  assert.match(requirementMd, /官方表骨架/);
  assert.match(requirementMd, /开标一览表应对照招标文件填写投标总价和交货期/);
  assert.match(requirementMd, /不得改列|另造替代表格/);
  const result = retrieveSectionEvidence(requirement, {
    tenderMarkdown: '# 其他章节\n\n本节与开标表格无关的质量保障要求。\n',
    knowledgeSelected: false,
  });
  assert.ok(result.hits.some((hit) => hit.role === 'format-instruction' && hit.quote.includes('开标一览表应对照招标文件填写投标总价和交货期')));
  const evidence = renderSectionEvidenceMarkdown(result);
  assert.match(evidence, /投标文件格式原文（已保证纳入）/);
  assert.match(evidence, /开标一览表应对照招标文件填写投标总价和交货期/);
});

test('撰写类小节仍按正文检索撰写，不因无官方表而改成填空骨架', () => {
  const requirement = deriveSectionFillRequirements({
    item: { id: 's-plan', title: '项目实施方案', description: '说明实施步骤和质量控制', contentMode: 'ai-generate' },
  });
  assert.equal(requirement.kind, 'prose');
  assert.equal(requirement.officialSlots.length, 0);
  const requirementMd = renderSectionRequirementMarkdown(requirement);
  assert.doesNotMatch(requirementMd, /官方表骨架/);
  assert.match(requirementMd, /撰写小节「项目实施方案」的正文/);
});
