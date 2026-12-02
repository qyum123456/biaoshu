import assert from 'node:assert/strict';
import test from 'node:test';
import { collectContentGenerationLeaves, visibleOutlineItems, outlineDisplayIds, outlineBody, validateOutlineIdentity, officialShortTitle, markHiddenDuplicatesAsMirrors, isContentGenerationTarget, isTemplateFillNode, inferSectionType, collectContentInventoryLeaves, countContentInventoryLeaves, countCompletedContentInventoryLeaves, isContentInventoryIncomplete, displayContentSectionStatus, rollupContentTreeStatus, isStructuralGroupContainer } from './outlineContract.mjs';

test('mixed legacy and typed nodes use per-node eligibility, including opaque fixed-form IDs', () => {
  const nodes = [
    { id: 'old', title: '旧方案' },
    { id: 'new', contentMode: 'ai-generate' },
    { id: 'uuid-form', contentMode: 'template-fill', hiddenFromOutline: true },
    { id: 'hidden', hiddenFromOutline: true },
    { id: 'layout', contentMode: 'other' },
  ];
  assert.deepEqual(collectContentGenerationLeaves(nodes).map(n => n.id), ['old', 'new', 'uuid-form']);
  assert.deepEqual(collectContentGenerationLeaves(nodes, false).map(n => n.id), ['old', 'new']);
});

test('hidden containers preserve visible descendants at the same displayed depth', () => {
  const nodes = [{ id: 'root', title: '正文', content: '前言', children: [
    { id: 'wrap', hiddenFromOutline: true, content: '内部说明', children: [{ id: 'uuid', title: '方案' }] },
  ] }];
  assert.equal(visibleOutlineItems(nodes)[0].children[0].id, 'uuid');
  assert.deepEqual([...outlineDisplayIds(nodes)], [['root', '1'], ['uuid', '1.1']]);
  assert.match(outlineBody(nodes[0]), /前言/);
  assert.match(outlineBody(nodes[0]), /内部说明/);
});

test('clearing a saved body never restores a stale outline value', () => {
  assert.equal(outlineBody({ id: '1', content: '旧正文' }, { '1': { content: '' } }), '');
});

test('duplicate identities are rejected before persistence can overwrite bodies', () => {
  assert.throws(() => validateOutlineIdentity([{ id: 'a', children: [{ id: 'a' }] }]), /重复/);
});

test('可见章节与带前缀的隐藏填空栏视为同一官方短标题，生成时跳过隐藏栏', () => {
  assert.equal(officialShortTitle('商务评审相关附件1 进度计划安排'), '进度计划安排');
  assert.equal(officialShortTitle('商务评审相关附件2 售后服务方案'), '售后服务方案');
  assert.equal(officialShortTitle('资格性和符合性审查索引表填写栏'), '资格性和符合性审查索引表');
  const outline = markHiddenDuplicatesAsMirrors([
    {
      id: 'format-part-1-node-12',
      title: '商务评审相关附件',
      contentMode: 'template-fill',
      children: [
        { id: 'format-part-1-node-12-node-2', title: '售后服务方案', contentMode: 'ai-generate', hiddenFromOutline: false },
        { id: 'format-part-1-field-11', title: '商务评审相关附件2 售后服务方案', contentMode: 'ai-generate', hiddenFromOutline: true },
        { id: 'format-part-1-field-1', title: '资格性和符合性审查索引表填写栏', contentMode: 'template-fill', hiddenFromOutline: true, templateFillKind: 'field' },
      ],
    },
    { id: 'format-part-1-node-1', title: '资格性和符合性审查索引表', contentMode: 'template-fill', hiddenFromOutline: false },
  ]);
  const hiddenService = outline[0].children[1];
  const hiddenIndex = outline[0].children[2];
  assert.equal(hiddenService.isMirror, true);
  assert.equal(hiddenIndex.isMirror, true);
  assert.equal(isContentGenerationTarget(hiddenService), false);
  assert.equal(isContentGenerationTarget(hiddenIndex), false);
  assert.equal(isContentGenerationTarget(outline[0].children[0]), true);
  assert.equal(isContentGenerationTarget(outline[1]), true);
});

test('空正文不能算已生成，分组容器不计入应写小节，三处计数同一口径', () => {
  const clause = { id: 'format-part-1-node-10', title: '合同主要条款', contentMode: 'other', hiddenFromOutline: false };
  const table = { id: 'format-part-1-node-2', title: '商务评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table', hiddenFromOutline: false };
  const letter = { id: 'format-part-1-node-3', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form', hiddenFromOutline: false, sourceTemplate: { kind: 'extracted-markdown', body: '函件模板' } };
  const prose = { id: 'format-part-2-node-4', title: '技术方案', contentMode: 'ai-generate', hiddenFromOutline: false };
  const otherWithBody = { id: 'format-part-1-node-12-node-6', title: '技术能力', contentMode: 'other', hiddenFromOutline: false };
  const group = { id: 'format-part-1', title: '商务部分格式', contentMode: 'other', children: [clause, table, letter] };
  assert.equal(isTemplateFillNode(table), true);
  assert.equal(isStructuralGroupContainer(group), true);
  // contentMode other + official node id may still be a fill target for the runner,
  // but empty success must display as 待写, not 已生成.

  const outline = [
    group,
    { id: 'format-part-2', title: '技术部分格式', contentMode: 'other', children: [prose, { id: 'format-part-2-node-1', title: '技术评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table' }] },
    { id: 'format-part-1-node-12', title: '商务评审相关附件', contentMode: 'template-fill', children: [otherWithBody, { id: 'format-part-1-node-12-node-1', title: '进度计划安排', contentMode: 'other' }] },
  ];
  const sections = {
    'format-part-1-node-10': { status: 'success', content: '' },
    'format-part-1-node-2': { status: 'success', content: '' },
    'format-part-1-node-3': { status: 'success', content: '投标函正文' },
    'format-part-2-node-4': { status: 'success', content: '技术方案正文' },
    'format-part-2-node-1': { status: 'success', content: '' },
    'format-part-1-node-12-node-6': { status: 'success', content: '具备相应技术能力' },
    'format-part-1-node-12-node-1': { status: 'success', content: '' },
  };
  // attach contents onto items as the store does via node content
  const withContent = (items) => items.map((item) => ({
    ...item,
    content: sections[item.id]?.content || item.content || '',
    children: item.children ? withContent(item.children) : item.children,
  }));
  const tree = withContent(outline);

  assert.equal(displayContentSectionStatus(tree[0].children[0], sections), 'idle'); // 合同主要条款 空成功 -> 待写
  assert.equal(displayContentSectionStatus(tree[0].children[1], sections), 'idle'); // 空表，待写
  assert.equal(displayContentSectionStatus(tree[0].children[2], sections), 'success'); // 投标函
  assert.equal(displayContentSectionStatus(tree[2].children[1], sections), 'idle'); // 进度计划安排 空成功 -> 待写
  assert.equal(displayContentSectionStatus(tree[2].children[0], sections), 'success'); // 技术能力已有正文
  assert.equal(rollupContentTreeStatus(['success', 'skipped', 'idle']), 'partial');
  assert.equal(rollupContentTreeStatus(['success', 'skipped']), 'success');
  assert.equal(rollupContentTreeStatus(['skipped', 'skipped']), 'skipped');

  const inventory = collectContentInventoryLeaves(tree, sections);
  assert.deepEqual(inventory.map((item) => item.title), ['合同主要条款', '商务评分标准索引表', '投标函', '技术方案', '技术评分标准索引表', '技术能力', '进度计划安排']);
  assert.equal(countContentInventoryLeaves(tree, sections), 7);
  assert.equal(countCompletedContentInventoryLeaves(tree, sections), 3);
  assert.equal(displayContentSectionStatus(tree[0], sections), 'skipped'); // 商务部分格式是分组容器
});

test('隐藏填空栏和镜像不计入可见应写小节，空成功也不显示为已生成', () => {
  const outline = markHiddenDuplicatesAsMirrors([
    {
      id: 'form',
      title: '授权委托书',
      contentMode: 'template-fill',
      templateFillKind: 'form',
      sourceTemplate: { kind: 'extracted-markdown', body: '模板' },
      content: '授权委托正文',
      children: [
        { id: 'form-field', title: '授权委托书', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true, content: '' },
      ],
    },
  ]);
  const sections = {
    form: { status: 'success', content: '授权委托正文' },
    'form-field': { status: 'success', content: '' },
  };
  assert.equal(outline[0].children[0].isMirror, true);
  assert.equal(displayContentSectionStatus(outline[0].children[0], sections), 'skipped');
  assert.deepEqual(collectContentInventoryLeaves(outline, sections).map((item) => item.id), ['form']);
  assert.equal(countCompletedContentInventoryLeaves(outline, sections), 1);
  assert.equal(countContentInventoryLeaves(outline, sections), 1);
});

test('可见表单会显示隐藏填空栏的进行中状态，但空成功不算已生成', () => {
  const form = {
    id: 'format-part-1',
    title: '投标函',
    children: [
      { id: 'format-part-1-field-1', title: '企业名称', contentMode: 'template-fill', hiddenFromOutline: true },
    ],
  };
  assert.equal(displayContentSectionStatus(form, { 'format-part-1-field-1': { status: 'running', content: '' } }), 'running');
  assert.equal(displayContentSectionStatus(form, { 'format-part-1-field-1': { status: 'success', content: '' } }), 'idle');
  assert.equal(countContentInventoryLeaves([form], {}), 1);
  assert.equal(countCompletedContentInventoryLeaves([form], { 'format-part-1-field-1': { status: 'success', content: '' } }), 0);
  const filled = { ...form, children: [{ ...form.children[0], content: '某某公司' }] };
  assert.equal(displayContentSectionStatus(filled, { 'format-part-1-field-1': { status: 'success', content: '某某公司' } }), 'success');
  assert.equal(countCompletedContentInventoryLeaves([filled], { 'format-part-1-field-1': { status: 'success', content: '某某公司' } }), 1);
});

test('可见小节均已完成后，隐藏空填空栏不阻断 Word 预览', () => {
  const outline = markHiddenDuplicatesAsMirrors([
    {
      id: 'form',
      title: '授权委托书',
      contentMode: 'template-fill',
      templateFillKind: 'form',
      sourceTemplate: { kind: 'extracted-markdown', body: '模板' },
      content: '授权委托正文',
      children: [
        { id: 'form-field', title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true, content: '' },
        { id: 'sign', title: '法定代表人或授权代表签字', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true, content: '' },
      ],
    },
    {
      id: 'price-table',
      title: '价格方案汇总表',
      contentMode: 'template-fill',
      templateFillKind: 'table',
      hiddenFromOutline: true,
      content: '',
    },
  ]);
  const sections = {
    form: { status: 'success', content: '授权委托正文' },
    'form-field': { status: 'success', content: '' },
    sign: { status: 'success', content: '' },
    'price-table': { status: 'success', content: '' },
  };
  const generationLeavesIncomplete = collectContentGenerationLeaves(outline)
    .some((item) => sections[item.id]?.status !== 'success' || !String(sections[item.id]?.content || '').trim());
  assert.equal(generationLeavesIncomplete, true);
  assert.equal(countContentInventoryLeaves(outline, sections), 1);
  assert.equal(countCompletedContentInventoryLeaves(outline, sections), 1);
  assert.equal(isContentInventoryIncomplete(outline, sections), false);
});

test('可见小节仍有空正文时，Word 预览仍视为未完成', () => {
  const outline = [{ id: 'tech', title: '技术方案', contentMode: 'ai-generate', hiddenFromOutline: false, content: '' }];
  const sections = { tech: { status: 'success', content: '' } };
  assert.equal(isContentInventoryIncomplete(outline, sections), true);
});
