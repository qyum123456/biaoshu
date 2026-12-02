import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  blocksFromContentList,
  buildTenderBlockIndex,
  formatTableCellsForPrompt,
  lockOfficialFormatFromBlocks,
  nonFormatMarkdownFromIndex,
  officialExportTitlesFromIndex,
  promptMarkdownFromTenderBlockIndex,
  tableHtmlToCells,
} from './tenderBlockIndex';
import { buildAndPersistTenderBlockIndex } from './tenderBlockIndexPersistence';

const CONTENT_LIST = [
  { type: 'title', text: '第一章 投标人须知', text_level: 1, page_idx: 0, bbox: [10, 20, 300, 40] },
  { type: 'text', text: '投标人必须具备相应资质。', page_idx: 0, bbox: [10, 50, 400, 80] },
  { type: 'title', text: '第二章 采购需求', text_level: 1, page_idx: 1, bbox: [10, 20, 300, 40] },
  { type: 'text', text: '1、应当提供完整技术方案，响应各项技术指标。', page_idx: 1, bbox: [10, 50, 400, 90] },
  { type: 'title', text: '第三章 评标办法', text_level: 1, page_idx: 2, bbox: [10, 20, 300, 40] },
  { type: 'text', text: '技术方案评分：30分。实施方案应当完整。', page_idx: 2, bbox: [10, 50, 400, 90] },
  { type: 'title', text: '第七章 投标文件格式', text_level: 1, page_idx: 3, bbox: [10, 20, 300, 40] },
  { type: 'title', text: '7.1 投标函', text_level: 2, page_idx: 3, bbox: [10, 60, 300, 80] },
  { type: 'text', text: '投标人名称：________。', page_idx: 3, bbox: [10, 90, 400, 120] },
  { type: 'title', text: '7.2 技术方案', text_level: 2, page_idx: 4, bbox: [10, 20, 300, 40] },
  { type: 'text', text: '请结合招标要求编写技术方案。', page_idx: 4, bbox: [10, 50, 400, 90] },
  {
    type: 'table',
    text: '',
    page_idx: 4,
    bbox: [10, 100, 500, 200],
    table_body: '<table><tr><th>项目</th><th>内容</th></tr><tr><td>工期</td><td>90天</td></tr></table>',
  },
  { type: 'title', text: '7.3 进度计划安排', text_level: 2, page_idx: 5, bbox: [10, 20, 300, 40] },
];

test('tableHtmlToCells and prompt table text do not include coordinates', () => {
  const cells = tableHtmlToCells('<table><tr><th>项目</th><th>内容</th></tr><tr><td>工期</td><td>90天</td></tr></table>');
  assert.deepEqual(cells, [['项目', '内容'], ['工期', '90天']]);
  const prompt = formatTableCellsForPrompt(cells, '进度计划安排');
  assert.match(prompt, /表格《进度计划安排》/);
  assert.match(prompt, /\| 工期 \| 90天 \|/);
  assert.doesNotMatch(prompt, /bbox|page_idx|坐标|10,\s*100/);
});

test('content_list blocks keep type, text, page and bbox, then lock 投标文件格式 range', () => {
  const blocks = blocksFromContentList(CONTENT_LIST);
  assert.equal(blocks[0].type, 'title');
  assert.equal(blocks[0].page, 1);
  assert.deepEqual(blocks[0].bbox, { x0: 10, y0: 20, x1: 300, y1: 40 });
  const table = blocks.find((block) => block.type === 'table');
  assert.ok(table?.tableCells?.length);
  const lock = lockOfficialFormatFromBlocks(blocks, '');
  assert.equal(lock.locked, true);
  assert.equal(lock.source, 'layout');
  assert.ok(lock.startIndex !== undefined && lock.endIndex !== undefined);
  assert.equal(blocks[lock.startIndex!].text, '第七章 投标文件格式');
  assert.equal(lock.endIndex, blocks.length);
  assert.ok(lock.tree.some((node) => /投标函|技术方案|进度计划安排/.test(node.title) || (node.children || []).some((child) => /投标函|技术方案|进度计划安排/.test(child.title))));
  assert.ok(lock.titleMap.some((item) => item.exportTitle.includes('进度计划安排') && item.exportTitle === item.indexTitle));
});

test('buildTenderBlockIndex cuts non-format remainder into knowledge items and extractable requirements', () => {
  const index = buildTenderBlockIndex({
    markdown: CONTENT_LIST.map((item) => item.type === 'title' ? `# ${item.text}` : String(item.text || '')).join('\n\n'),
    contentList: CONTENT_LIST,
    images: [{ name: 'pic.png' }],
    artifacts: { zipPath: 'mineru-result.zip', layoutJsonPath: 'layout.json', imagesDir: 'images' },
    now: () => new Date('2026-12-01T05:00:00.000Z'),
  });
  assert.equal(index.source, 'mineru-content-list');
  assert.equal(index.officialFormat.locked, true);
  assert.match(nonFormatMarkdownFromIndex(index), /必须具备相应资质/);
  assert.match(nonFormatMarkdownFromIndex(index), /采购需求/);
  assert.doesNotMatch(nonFormatMarkdownFromIndex(index), /投标函/);
  assert.match(promptMarkdownFromTenderBlockIndex(index, { scope: 'format' }), /投标文件格式/);
  assert.doesNotMatch(promptMarkdownFromTenderBlockIndex(index, { scope: 'format' }), /bbox|page_idx/);
  assert.ok(index.knowledgeItems.length >= 1);
  assert.ok(index.knowledgeItems.every((item) => !/投标函/.test(item.content)));
  assert.ok(index.requirements.length >= 1);
  assert.ok(index.chunks.length >= 1);
  assert.deepEqual(index.images, [{ name: 'pic.png', path: 'images/pic.png' }]);
  assert.ok(officialExportTitlesFromIndex(index).length >= 1);
});

test('without layout JSON the index falls back to markdown and still locks the official format chapter', () => {
  const markdown = [
    '# 第一章 投标人须知',
    '投标人必须按期递交文件。',
    '# 第七章 投标文件格式',
    '## 7.1 投标函',
    '请填写投标函。',
    '## 7.2 技术方案',
    '请编写技术方案。',
  ].join('\n\n');
  const index = buildTenderBlockIndex({ markdown });
  assert.equal(index.source, 'markdown');
  assert.equal(index.officialFormat.locked, true);
  assert.match(promptMarkdownFromTenderBlockIndex(index, { scope: 'format' }), /投标函/);
  assert.match(nonFormatMarkdownFromIndex(index), /按期递交文件/);
});

test('buildAndPersistTenderBlockIndex writes the index beside structured-extract.json in a temp import dir', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tender-index-'));
  const tenderMarkdownPath = path.join(dir, 'tender.md');
  try {
    const result = await buildAndPersistTenderBlockIndex({
      tenderMarkdownPath,
      markdown: '# 第七章 投标文件格式\n\n## 7.1 投标函\n\n请填写。',
      contentList: CONTENT_LIST,
    });
    assert.equal(path.basename(result.indexPath || ''), 'tender-block-index.json');
    assert.equal(path.basename(result.extractPath || ''), 'structured-extract.json');
    const raw = JSON.parse(await readFile(result.indexPath!, 'utf8'));
    assert.equal(raw.officialFormat.locked, true);
    assert.ok(Array.isArray(raw.blocks) && raw.blocks.length > 0);
    assert.equal(result.extract.officialFormatTree.length, raw.officialFormat.tree.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
