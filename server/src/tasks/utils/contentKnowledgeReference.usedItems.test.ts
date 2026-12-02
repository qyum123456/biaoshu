import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSectionKnowledgeReference } from './contentKnowledgeReference';

test('usedItems includes only planned and retrieved evidence items, not the whole pool', () => {
  const knowledgeContentMap = new Map([
    ['doc-a::item-1', { content: '![结构示意](kb-image:architecture.png)\n本节架构说明。' }],
    ['doc-a::item-2', { content: '![营业执照](kb-image:license.png)\n这是另一条未检索条目。' }],
    ['doc-a::item-3', { content: '无关素材。' }],
  ]);
  const knowledgeItems = [
    { id: 'doc-a::item-1', title: '系统架构', content: knowledgeContentMap.get('doc-a::item-1')!.content },
    { id: 'doc-a::item-2', title: '营业执照', content: knowledgeContentMap.get('doc-a::item-2')!.content },
    { id: 'doc-a::item-3', title: '其他', content: knowledgeContentMap.get('doc-a::item-3')!.content },
  ];
  const result = buildSectionKnowledgeReference({
    chapter: { id: 'sec-1', title: '技术方案' },
    plannedItemIds: ['doc-a::item-1'],
    knowledgeItems,
    knowledgeContentMap,
  });
  assert.ok(result.usedItems.some((item) => item.id === 'doc-a::item-1'));
  assert.equal(result.usedItems.some((item) => item.id === 'doc-a::item-2'), false);
  assert.ok(result.knowledgeContents.some((text) => text.includes('本节架构说明')));
});
