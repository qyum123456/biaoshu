import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => vite.close());
const { default: ContentEditPage } = await vite.ssrLoadModule('/src/features/technical-plan/pages/ContentEditPage.tsx');
const { default: OutlineEditPage } = await vite.ssrLoadModule('/src/features/technical-plan/pages/OutlineEditPage.tsx');
const { ToastProvider } = await vite.ssrLoadModule('/src/shared/ui/ToastProvider.tsx');
const { SummaryOutlineNode } = await vite.ssrLoadModule('/src/features/dashboard/pages/ProjectSummaryPage.tsx');
const noop = () => {};

test('项目汇总使用同一可见目录，隐藏填写字段不再成为标题', () => {
  const html = renderToStaticMarkup(createElement(SummaryOutlineNode, { depth: 1, item: {
    id: 'form', title: '投标函', sourceNumber: '一、', content: '完整函件', children: [
      { id: 'field', title: '公司名称', hiddenFromOutline: true, content: '企业' },
    ],
  } }));
  assert.equal((html.match(/class="project-summary-outline-title"/g) || []).length, 1);
  assert.match(html, /一、 投标函/);
  assert.match(html, /project-summary-outline-content/);
});
const outlineData = { outline: [{
  id: 'format-part-1', title: '技术文件', description: '', children: [
    { id: 'format-part-1-node-1', title: '实施方案', description: '', contentMode: 'ai-generate' },
    { id: 'format-part-1-node-2', title: '服务保障', description: '', contentMode: 'ai-generate' },
    { id: 'format-part-1-field-1', title: '隐藏填写项', description: '', contentMode: 'template-fill', hiddenFromOutline: true },
  ],
}] };
function render(component, props) {
  return renderToStaticMarkup(createElement(ToastProvider, null, createElement(component, props)));
}

test('both pages render official children, including leaves without subheadings', () => {
  const outlineHtml = render(OutlineEditPage, {
    outlineData, workflowKind: 'technical-plan', projectOverview: '', techRequirements: '',
    outlineExpansionMode: 'original-only', referenceKnowledgeDocumentIds: [], referenceKnowledgeItemIds: [],
    onRefresh: noop, onOutlineSaved: noop,
  });
  const contentHtml = render(ContentEditPage, {
    outlineData, workflowKind: 'technical-plan', sections: {},
    onContentGenerationOptionsChange: noop, onContentSaved: noop,
  });
  for (const title of ['技术文件', '实施方案', '服务保障']) {
    assert.match(outlineHtml, new RegExp(`<strong>[^<]*${title}</strong>`), `目录页缺少 ${title}`);
  }
  assert.equal(contentHtml.match(/<strong>([^<]*技术文件)<\/strong>/)?.[1], outlineHtml.match(/<strong>([^<]*技术文件)<\/strong>/)?.[1], '两页的标题编号必须一致');
  assert.doesNotMatch(contentHtml, /<strong>[^<]*实施方案<\/strong>/, '正文页默认折叠下级标题');
  assert.match(contentHtml, /aria-label="展开 技术文件" aria-expanded="false"/);
  assert.doesNotMatch(contentHtml, /<strong>[^<]*隐藏填写项<\/strong>/);
  assert.match(outlineHtml, /重新读取格式目录/, '目录页右上角应直接提供读取格式目录');
  assert.doesNotMatch(outlineHtml, /打开目录生成配置/, '不应再保留目录生成配置齿轮');
  assert.doesNotMatch(outlineHtml, /生成「项目概述」镜像章/, '不应再保留镜像章设置界面');
  assert.doesNotMatch(outlineHtml, /保存配置/);
});

test('a running leaf is visible with its generating status', () => {
  const html = render(ContentEditPage, {
    outlineData: { outline: [{ id: 'one', title: '实施方案', description: '', contentMode: 'ai-generate' }] }, workflowKind: 'technical-plan',
    sections: { one: { id: 'one', title: '实施方案', status: 'running', content: '' } },
    onContentGenerationOptionsChange: noop, onContentSaved: noop,
  });
  assert.match(html, /<strong>第一章 实施方案<\/strong><small>生成中/);
});

test('a visible form reports generation of its hidden fill fields', () => {
  const html = render(ContentEditPage, {
    outlineData: { outline: [{ id: 'format-part-1', title: '投标函', description: '', children: [
      { id: 'format-part-1-field-1', title: '企业名称', description: '', contentMode: 'template-fill', hiddenFromOutline: true },
    ] }] },
    workflowKind: 'technical-plan',
    sections: { 'format-part-1-field-1': { id: 'format-part-1-field-1', title: '企业名称', status: 'running', content: '' } },
    onContentGenerationOptionsChange: noop, onContentSaved: noop,
  });
  assert.match(html, /<strong>[^<]*投标函<\/strong><small>生成中/, 'collapsed form must reflect hidden child status');
  assert.doesNotMatch(html, /<strong>[^<]*企业名称<\/strong>/, 'hidden fill fields are not rendered as headings');
});

test('有正文的子节让分组显示部分生成和字数，全空分组显示待生成而不是部分生成', () => {
  const html = render(ContentEditPage, {
    outlineData: { outline: [
      { id: 'format-part-2', title: '技术部分格式', contentMode: 'other', children: [
        { id: 'format-part-2-node-1', title: '技术评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table' },
        { id: 'format-part-2-node-2', title: '技术响应偏离表', contentMode: 'template-fill', templateFillKind: 'table' },
        { id: 'format-part-2-node-3', title: '产品构成/系统组成一览表', contentMode: 'template-fill', templateFillKind: 'table' },
        { id: 'format-part-2-node-4', title: '技术方案', contentMode: 'ai-generate', content: '本项目技术方案正文若干字用于分组字数。' },
        { id: 'format-part-2-node-5', title: '技术评审相关附件', contentMode: 'template-fill', templateFillKind: 'attachment' },
      ] },
      { id: 'format-part-4', title: '其他', contentMode: 'other', children: [
        { id: 'format-part-4-node-1', title: '投标文件封装标记格式', contentMode: 'template-fill', templateFillKind: 'form' },
        { id: 'format-part-4-node-2', title: '装备采购质疑相关格式要求', contentMode: 'other', children: [
          { id: 'format-part-4-node-2-node-1', title: '装备采购质疑书', contentMode: 'other' },
          { id: 'format-part-4-node-2-node-2', title: '装备采购撤回质疑申请', contentMode: 'other' },
        ] },
        { id: 'format-part-4-node-3', title: '装备采购投诉相关格式要求', contentMode: 'other', children: [
          { id: 'format-part-4-node-3-node-1', title: '装备采购投诉书', contentMode: 'other' },
          { id: 'format-part-4-node-3-node-2', title: '装备采购撤回投诉申请', contentMode: 'other' },
        ] },
      ] },
    ] },
    workflowKind: 'technical-plan',
    sections: {
      'format-part-2-node-1': { status: 'success', content: '' },
      'format-part-2-node-2': { status: 'success', content: '' },
      'format-part-2-node-3': { status: 'success', content: '' },
      'format-part-2-node-4': { status: 'success', content: '本项目技术方案正文若干字用于分组字数。' },
      'format-part-2-node-5': { status: 'success', content: '' },
      'format-part-4-node-1': { status: 'success', content: '' },
      'format-part-4-node-2-node-1': { status: 'success', content: '' },
      'format-part-4-node-2-node-2': { status: 'success', content: '' },
      'format-part-4-node-3-node-1': { status: 'success', content: '' },
      'format-part-4-node-3-node-2': { status: 'success', content: '' },
    },
    onContentGenerationOptionsChange: noop,
    onContentSaved: noop,
  });
  assert.match(html, /技术部分格式<\/strong><small>部分生成 · 5 个小节 · [1-9]\d* 字/, '有正文的分组应显示部分生成和实际字数');
  assert.doesNotMatch(html, /技术部分格式<\/strong><small>部分生成 · 5 个小节 · 0 字/);
  assert.match(html, /其他<\/strong><small>待生成 · 5 个小节 · 0 字/, '全空分组必须是待生成而不是部分生成');
  assert.doesNotMatch(html, /其他<\/strong><small>部分生成/);
});
