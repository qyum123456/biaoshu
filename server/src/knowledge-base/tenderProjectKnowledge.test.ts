import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTenderKnowledgeItemsFromMarkdown,
  extractFormatSectionMarkdown,
  extractNonFormatTenderMarkdown,
  canonicalTenderKnowledgeMarkdown,
  formatProjectTenderFolderName,
  formatTenderKnowledgeDocumentName,
  hashTenderKnowledgeSource,
  isCompanyKnowledgeFolder,
  isProjectTenderFolder,
  planTenderKnowledgeSync,
  subtractTenderKnowledgeReferences,
  knowledgeBlockFromStoreRow,
  leafSectionTitle,
  groupTenderBlocksBySection,
  buildTenderKnowledgeItemsFromBlocks,
} from './tenderProjectKnowledge';

const SAMPLE_TENDER = `# 1 投标人须知

投标人应当在投标截止时间前递交投标文件。投标文件应当密封完好并装订成册。

# 2 采购需求

中标人应每月巡检不少于两次，故障响应不超过 30 分钟。不得将运维工作转包。

# 3 评标办法

技术方案评分 40 分，售后服务 20 分。须提供 7×24 小时运维保障。

# 8 投标文件格式

## 8.1 投标函

请按下列格式出具投标函。此处仅为格式正文，不应进入招标文件知识库。

## 8.2 授权委托书

请填写授权委托书格式，法定代表人签章。
`;

test('排除投标文件格式正文后，其余章节可写入本项目招标文件知识库', () => {
  const extracted = extractNonFormatTenderMarkdown(SAMPLE_TENDER);
  assert.equal(extracted.excludedFormat, true);
  assert.ok(extracted.formatRange);
  assert.match(extracted.markdown, /每月巡检不少于两次/);
  assert.match(extracted.markdown, /7×24 小时运维保障/);
  assert.match(extracted.markdown, /投标人应当在投标截止时间前递交投标文件/);
  assert.equal(extracted.markdown.includes('不应进入招标文件知识库'), false);
  assert.equal(extracted.markdown.includes('请填写授权委托书格式'), false);
  assert.equal(/投标文件格式/.test(extracted.markdown), false);

  const formatMarkdown = extractFormatSectionMarkdown(SAMPLE_TENDER);
  assert.match(formatMarkdown, /投标文件格式/);
  assert.match(formatMarkdown, /不应进入招标文件知识库/);
  assert.equal(formatMarkdown.includes('每月巡检不少于两次'), false);

  const built = buildTenderKnowledgeItemsFromMarkdown(extracted.markdown, '示例招标文件（不含投标文件格式）.md');
  assert.ok(built.items.length >= 2);
  const corpus = built.items.map((item) => `${item.title}\n${item.content}`).join('\n');
  assert.match(corpus, /每月巡检不少于两次/);
  assert.equal(corpus.includes('不应进入招标文件知识库'), false);
  assert.equal(built.items.every((item) => item.content.trim() && item.source_block_ids.length), true);
});

test('无法定位投标文件格式时不把整份招标文件入库', () => {
  const extracted = extractNonFormatTenderMarkdown('# 采购需求\n\n提供运维服务。\n');
  assert.equal(extracted.excludedFormat, false);
  assert.equal(extracted.markdown, '');
  const plan = planTenderKnowledgeSync({
    remainingMarkdown: extracted.markdown,
    excludedFormat: extracted.excludedFormat,
  });
  assert.equal(plan.action, 'skip');
  assert.match(plan.reason, /未建立招标文件知识库/);
});

test('重新解析同一份标书时更新原库，不另建重复库', () => {
  const first = extractNonFormatTenderMarkdown(SAMPLE_TENDER);
  const createPlan = planTenderKnowledgeSync({
    remainingMarkdown: first.markdown,
    excludedFormat: first.excludedFormat,
  });
  assert.equal(createPlan.action, 'create');

  const reusePlan = planTenderKnowledgeSync({
    remainingMarkdown: first.markdown,
    excludedFormat: first.excludedFormat,
    existing: {
      folderId: 'folder-tender',
      documentId: 'doc-tender',
      sourceHash: hashTenderKnowledgeSource(first.markdown),
      itemCount: 3,
      status: 'success',
    },
  });
  assert.equal(reusePlan.action, 'reuse');
  assert.equal(reusePlan.existingFolderId, 'folder-tender');
  assert.equal(reusePlan.existingDocumentId, 'doc-tender');

  const updatedMarkdown = first.markdown.replace('每月巡检不少于两次', '每月巡检不少于三次');
  const updatePlan = planTenderKnowledgeSync({
    remainingMarkdown: updatedMarkdown,
    excludedFormat: true,
    existing: {
      folderId: 'folder-tender',
      documentId: 'doc-tender',
      sourceHash: hashTenderKnowledgeSource(first.markdown),
      itemCount: 3,
      status: 'success',
    },
  });
  assert.equal(updatePlan.action, 'update');
  assert.equal(updatePlan.existingFolderId, 'folder-tender');
  assert.equal(updatePlan.existingDocumentId, 'doc-tender');
  assert.notEqual(updatePlan.existingFolderId, 'folder-tender-2');
});

test('本项目招标文件知识库的名称可与企业知识库区分', () => {
  assert.equal(isProjectTenderFolder({ kind: 'project_tender' }), true);
  assert.equal(isCompanyKnowledgeFolder({ kind: 'project_tender' }), false);
  assert.equal(isCompanyKnowledgeFolder({ kind: 'company' }), true);
  assert.equal(isCompanyKnowledgeFolder({ name: '资质文件' } as { kind?: string }), true);
  const named = formatProjectTenderFolderName({ projectCode: 'XM2026-0100', projectName: '蓝海运维' });
  assert.match(named, /本项目招标文件知识库/);
  assert.match(named, /蓝海运维/);
  assert.match(formatTenderKnowledgeDocumentName('采购文件.pdf'), /不含投标文件格式/);
});

test('同一份其余章节无论首尾空白如何变化都复用原库', () => {
  const first = extractNonFormatTenderMarkdown(SAMPLE_TENDER);
  const padded = `\n${first.markdown}\n\n`;
  assert.equal(hashTenderKnowledgeSource(padded), hashTenderKnowledgeSource(first.markdown));
  assert.equal(canonicalTenderKnowledgeMarkdown(padded), canonicalTenderKnowledgeMarkdown(first.markdown));
  const reusePlan = planTenderKnowledgeSync({
    remainingMarkdown: padded,
    excludedFormat: true,
    existing: {
      folderId: 'folder-tender',
      documentId: 'doc-tender',
      sourceHash: hashTenderKnowledgeSource(first.markdown),
      itemCount: 3,
      status: 'success',
    },
  });
  assert.equal(reusePlan.action, 'reuse');
});

test('用户选择的企业知识库引用会排除本项目招标文件知识库文档', () => {
  const filtered = subtractTenderKnowledgeReferences(
    ['company-doc', 'tender-doc', 'tender-doc'],
    ['company-doc::K1', 'tender-doc::T1', 'tender-doc'],
    ['tender-doc'],
  );
  assert.deepEqual(filtered.documentIds, ['company-doc']);
  assert.deepEqual(filtered.itemIds, ['company-doc::K1']);
});


test('入库前把 headingPathJson 转成 heading_path，并按最末级标题建条', () => {
  const items = buildTenderKnowledgeItemsFromBlocks([
    {
      blockId: 'B1',
      type: 'paragraph',
      headingPathJson: ['装备采购招标文件', '4 技术要求', '4.1 技术要求'],
      content: '关键技术指标前标记★。',
    },
    {
      id: 'B2',
      type: 'paragraph',
      headingPathJson: ['装备采购招标文件', '4 技术要求', '4.1 技术要求'],
      content: '投标人应全部响应带★条款。',
    },
    {
      blockId: 'B3',
      type: 'paragraph',
      headingPathJson: ['装备采购招标文件', '3 评标标准', '3.3 技术评分标准'],
      content: '技术方案评分 40 分。',
    },
  ], '示例.md');
  assert.equal(items.length, 2);
  assert.equal(items[0].title, '4.1 技术要求');
  assert.match(items[0].content, /关键技术指标/);
  assert.match(items[0].content, /全部响应带★条款/);
  assert.equal(items[1].title, '3.3 技术评分标准');
  assert.equal(items.some((item) => item.title.startsWith('正文')), false);
});

test('不同标题不会被拼成一条，缺标题时使用招标要求而不是正文', () => {
  const sections = groupTenderBlocksBySection([
    knowledgeBlockFromStoreRow({ blockId: 'A', headingPathJson: ['外层', '采购需求'], content: '每月巡检两次。' }),
    knowledgeBlockFromStoreRow({ blockId: 'B', headingPathJson: ['外层', '评标办法'], content: '技术方案 40 分。' }),
    knowledgeBlockFromStoreRow({ blockId: 'C', headingPathJson: [], content: '未标明章节的补充说明。' }),
  ]);
  assert.equal(sections.map((section) => section.title).join(','), '采购需求,评标办法,招标要求 1');
  assert.equal(leafSectionTitle(['装备采购招标文件', '6.1.6 售后服务']), '6.1.6 售后服务');
});

test('补建索引时可强制按新规则更新切条，而不因内容哈希相同而复用旧条目', () => {
  const markdown = extractNonFormatTenderMarkdown(SAMPLE_TENDER).markdown;
  const existing = {
    folderId: 'folder-tender',
    documentId: 'doc-tender',
    sourceHash: hashTenderKnowledgeSource(markdown),
    itemCount: 4,
    status: 'success',
  };
  const reuse = planTenderKnowledgeSync({
    remainingMarkdown: markdown,
    excludedFormat: true,
    existing,
  });
  assert.equal(reuse.action, 'reuse');
  const forced = planTenderKnowledgeSync({
    remainingMarkdown: markdown,
    excludedFormat: true,
    forceUpdate: true,
    existing,
  });
  assert.equal(forced.action, 'update');
  assert.match(forced.reason, /切条规则/);
});
