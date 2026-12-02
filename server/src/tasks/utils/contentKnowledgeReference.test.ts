import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChapterContentMessages, loadContentKnowledgeContentMap, loadContentKnowledgeItems } from './contentGenerationHelpers';
import {
  buildSectionKnowledgeReference,
  composeKnowledgeMaterials,
  normalizeCompositeKnowledgeItemId,
  collectTenderRequirementParts,
  resolveReferenceDocumentIds,
  resolveReferenceItemIds,
  resolveTenderMarkdownForRetrieval,
  restrictKnowledgeContentMap,
  restrictKnowledgePool,
} from './contentKnowledgeReference';

const DOC_A = 'kb-doc-a';
const DOC_B = 'kb-doc-b';

function makeMap(entries: Array<[string, string]>): Map<string, { content: string }> {
  return new Map(entries.map(([id, content]) => [id, { content }]));
}

test('normalizeCompositeKnowledgeItemId does not double-prefix already composite ids', () => {
  assert.equal(normalizeCompositeKnowledgeItemId(DOC_A, 'K000001'), 'kb-doc-a::K000001');
  assert.equal(normalizeCompositeKnowledgeItemId(DOC_A, 'kb-doc-a::K000001'), 'kb-doc-a::K000001');
  assert.equal(normalizeCompositeKnowledgeItemId('', 'K000001'), 'K000001');
});

test('selected documents are loaded into the content map with composite ids', async () => {
  const logs: string[] = [];
  const service = {
    async getOutlineReferences(documentIds: string[]) {
      assert.deepEqual(documentIds, [DOC_A]);
      return {
        items: [
          { id: `${DOC_A}::K000001`, title: '自研调度引擎', resume: '我方调度引擎支持双活部署。' },
        ],
      };
    },
    async readItems(documentId: string) {
      assert.equal(documentId, DOC_A);
      return [
        { id: 'K000001', title: '自研调度引擎', resume: '我方调度引擎支持双活部署。', content: '晨光调度引擎采用主备双活，故障切换时间小于 30 秒。' },
        { id: 'K000002', title: '空条目', resume: '', content: '' },
      ];
    },
  };

  const items = await loadContentKnowledgeItems(service, [DOC_A], async (message) => { logs.push(message); });
  const map = await loadContentKnowledgeContentMap(service, [DOC_A], async (message) => { logs.push(message); });

  assert.equal(items.length, 1);
  assert.equal(items[0]?.id, 'kb-doc-a::K000001');
  assert.equal(map.get('kb-doc-a::K000001')?.content, '晨光调度引擎采用主备双活，故障切换时间小于 30 秒。');
  assert.equal(map.size, 1);
  assert.match(logs.join('\n'), /1 条/);
});

test('document-only selection does not get emptied by the item filter', () => {
  const items = [
    { id: `${DOC_A}::K000001` },
    { id: `${DOC_A}::K000002` },
    { id: `${DOC_B}::K000001` },
  ];
  const map = makeMap([
    [`${DOC_A}::K000001`, 'A1 正文'],
    [`${DOC_A}::K000002`, 'A2 正文'],
    [`${DOC_B}::K000001`, 'B1 正文'],
  ]);

  assert.deepEqual(restrictKnowledgePool(items, []).map((item) => item.id), items.map((item) => item.id));
  assert.deepEqual(restrictKnowledgePool(items, undefined).map((item) => item.id), items.map((item) => item.id));
  assert.equal(restrictKnowledgeContentMap(map, []).size, 3);
  assert.equal(restrictKnowledgeContentMap(map, []).get(`${DOC_A}::K000002`)?.content, 'A2 正文');
});

test('item-level selection still restricts the pool within selected documents', () => {
  const items = [
    { id: `${DOC_A}::K000001` },
    { id: `${DOC_A}::K000002` },
    { id: `${DOC_B}::K000001` },
  ];
  const map = makeMap([
    [`${DOC_A}::K000001`, 'A1 正文'],
    [`${DOC_A}::K000002`, 'A2 正文'],
    [`${DOC_B}::K000001`, 'B1 正文'],
  ]);

  assert.deepEqual(
    restrictKnowledgePool(items, [`${DOC_A}::K000001`]).map((item) => item.id),
    [`${DOC_A}::K000001`, `${DOC_B}::K000001`],
  );
  const restricted = restrictKnowledgeContentMap(map, [`${DOC_A}::K000001`]);
  assert.equal(restricted.has(`${DOC_A}::K000001`), true);
  assert.equal(restricted.has(`${DOC_A}::K000002`), false);
  assert.equal(restricted.has(`${DOC_B}::K000001`), true);
});

test('retrieved KB passages appear in the generation context even when the planner returns no item_ids', () => {
  const knowledgeItems = [
    { id: `${DOC_A}::K000001`, title: '自研调度引擎', resume: '我方调度引擎支持双活部署。' },
    { id: `${DOC_A}::K000002`, title: '保密制度', resume: '公司保密培训每年一次。' },
  ];
  const knowledgeContentMap = makeMap([
    [`${DOC_A}::K000001`, '晨光调度引擎采用主备双活，故障切换时间小于 30 秒，该能力已在某部现网验证。'],
    [`${DOC_A}::K000002`, '公司全体员工每年接受一次保密培训并签署责任书。'],
  ]);

  const reference = buildSectionKnowledgeReference({
    chapter: { id: 'chapter-architecture', title: '系统架构与调度方案', description: '说明调度引擎和双活部署。' },
    plannedItemIds: [],
    knowledgeItems,
    knowledgeContentMap,
    tenderMarkdown: '# 采购需求\n系统应支持高可用调度。',
  });

  assert.equal(reference.plannedCount, 0);
  assert.ok(reference.poolSize >= 2);
  assert.ok(reference.retrievedCount >= 1);
  assert.ok(reference.knowledgeContents.some((content) => content.includes('晨光调度引擎采用主备双活')));
  assert.match(reference.tenderContextText, /【企业资料】/);
  assert.match(reference.tenderContextText, /晨光调度引擎采用主备双活/);

  const messages = buildChapterContentMessages({
    chapter: { id: 'chapter-architecture', title: '系统架构与调度方案', description: '说明调度引擎和双活部署。' },
    knowledgeContents: reference.knowledgeContents,
    tenderContextText: reference.tenderContextText,
  });
  const prompt = messages.map((message) => message.content).join('\n');
  assert.match(prompt, /晨光调度引擎采用主备双活/);
  assert.match(prompt, /参考正文素材|企业资料/);
});

test('planner item ids still take priority and unused items stay out of the restricted pool', () => {
  const knowledgeItems = [
    { id: `${DOC_A}::K000001`, title: '自研调度引擎', resume: '调度引擎' },
  ];
  const knowledgeContentMap = makeMap([
    [`${DOC_A}::K000001`, '晨光调度引擎采用主备双活。'],
    [`${DOC_A}::K000002`, '不相关的行政后勤制度。'],
  ]);
  const restrictedItems = restrictKnowledgePool(knowledgeItems, [`${DOC_A}::K000001`]);
  const restrictedMap = restrictKnowledgeContentMap(knowledgeContentMap, [`${DOC_A}::K000001`]);
  const materials = composeKnowledgeMaterials(restrictedItems, restrictedMap);
  assert.deepEqual(materials.map((item) => item.id), [`${DOC_A}::K000001`]);

  const reference = buildSectionKnowledgeReference({
    chapter: { id: 'chapter-architecture', title: '系统架构与调度方案' },
    plannedItemIds: [`${DOC_A}::K000001`],
    knowledgeItems: restrictedItems,
    knowledgeContentMap: restrictedMap,
  });
  assert.equal(reference.plannedCount, 1);
  assert.equal(reference.knowledgeContents[0], '晨光调度引擎采用主备双活。');
  assert.ok(!reference.knowledgeContents.some((content) => content.includes('行政后勤')));
});

test('payload reference ids win when present, otherwise stored plan is used', () => {
  const stored = {
    referenceKnowledgeDocumentIds: ['stored-doc'],
    referenceKnowledgeItemIds: ['stored-doc::K1'],
  };
  assert.deepEqual(
    resolveReferenceDocumentIds({ referenceKnowledgeDocumentIds: ['ui-doc'] }, stored),
    ['ui-doc'],
  );
  assert.deepEqual(resolveReferenceDocumentIds({}, stored), ['stored-doc']);
  assert.deepEqual(resolveReferenceItemIds({ referenceKnowledgeItemIds: ['ui-doc::K2'] }, stored), ['ui-doc::K2']);
  assert.deepEqual(resolveReferenceItemIds({}, stored), ['stored-doc::K1']);
  assert.deepEqual(resolveReferenceDocumentIds({ referenceKnowledgeDocumentIds: [] }, stored), []);
});

test('有招标文件知识库时不再用整份招标原文做二次检索底稿', () => {
  const full = '# 采购需求\n\n中标人应每月巡检不少于两次。\n\n# 8 投标文件格式\n\n请按格式填写。\n';
  const formatOnly = '# 8 投标文件格式\n\n请按格式填写。\n';
  assert.equal(resolveTenderMarkdownForRetrieval({
    tenderMarkdown: full,
    tenderFormatMarkdown: formatOnly,
    tenderKnowledgeMaterials: [{ id: 'tender::ops', title: '运维', content: '中标人应每月巡检不少于两次。' }],
  }), formatOnly);
  assert.equal(resolveTenderMarkdownForRetrieval({
    tenderMarkdown: full,
    tenderFormatMarkdown: formatOnly,
    tenderKnowledgeMaterials: [],
  }), full);
  const parts = collectTenderRequirementParts({
    chapter: { id: 's-service', title: '售后服务方案' },
    tenderMarkdown: full,
    tenderFormatMarkdown: formatOnly,
    tenderKnowledgeMaterials: [{ id: 'tender::ops', title: '运维保障要求', content: '中标人应每月巡检不少于两次。' }],
  });
  assert.equal(parts.tenderMarkdown, formatOnly);
  assert.match(parts.tenderRequirementText, /每月巡检不少于两次/);
  assert.equal(parts.tenderMarkdown.includes('每月巡检不少于两次'), false);
});
