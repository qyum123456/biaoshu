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
