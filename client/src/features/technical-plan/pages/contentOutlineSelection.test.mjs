import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => vite.close());
const { collectVisibleLeaves, countVisibleLeaves, resolveOutlineSelection } = await vite.ssrLoadModule('/src/features/technical-plan/utils/contentOutlineSelection.ts');
const { outlineDisplayIds } = await vite.ssrLoadModule('/src/features/technical-plan/utils/contentGenerationTargets.ts');
const { buildPreviewPages, estimatePreviewChunkHeight, getVisiblePreviewRange } = await vite.ssrLoadModule('/src/features/technical-plan/utils/wordPreviewPages.ts');
const { getWordPreview } = await vite.ssrLoadModule('/src/shared/api/export.ts');
const { http } = await vite.ssrLoadModule('/src/shared/api/http.ts');

test('大型排版配置通过 POST 请求体查询预览，避免 GET 地址触发 431', async () => {
  const originalPost = http.post;
  const originalGet = http.get;
  const format = { importedStyles: '样式'.repeat(20000) };
  try {
    http.get = () => { throw new Error('must not put document styles in request URL'); };
    http.post = async (url, body) => {
      assert.equal(url, '/export/word/preview/lookup');
      assert.deepEqual(body, { export_format: format });
      return { data: { document: { blocks: [] } } };
    };
    assert.deepEqual(await getWordPreview(format), { document: { blocks: [] } });
  } finally { http.post = originalPost; http.get = originalGet; }
});

test('大文档预览分段限制挂载数量，跨段表格不丢失或重复单元格', () => {
  const paragraphs = Array.from({length:1000}, (_,i)=>({id:`p${i}`,kind:'paragraph',text:`段落${i}`}));
  const cells = Array.from({length:1000}, (_,i)=>({id:`c${i}`,kind:'table-cell',tableId:'table',rowIndex:Math.floor(i/5),cellIndex:i%5,text:`单元格${i}`}));
  const pages = buildPreviewPages([...paragraphs,...cells]);
  const values = pages.map(groups=>groups.flatMap(g=>g.type === 'paragraph' ? [g.block] : g.rows.flat()));
  assert.ok(values.every(page=>page.length <=80));
  assert.deepEqual(values.flat().map(b=>b.id), [...paragraphs,...cells].map(b=>b.id));
});

test('连续滚动预览只挂载可视区域附近的分段，滚动位置对应整份文档', () => {
  const paragraphs = Array.from({length:1000}, (_,i)=>({id:`p${i}`,kind:'paragraph',text:`段落${i}`}));
  const pages = buildPreviewPages(paragraphs);
  const chunkHeights = pages.map((groups) => estimatePreviewChunkHeight(groups));
  const totalHeight = chunkHeights.reduce((sum, height) => sum + height, 0);
  const viewportHeight = 800;
  const mid = Math.floor(totalHeight * 0.6);
  const visible = getVisiblePreviewRange({
    chunkHeights,
    scrollTop: mid,
    viewportHeight,
    bufferPx: 1600,
  });
  assert.equal(visible.totalHeight, totalHeight);
  assert.equal(visible.offsetBefore + chunkHeights.slice(visible.start, visible.end + 1).reduce((sum, height) => sum + height, 0) + visible.offsetAfter, totalHeight);
  assert.ok(visible.start >= 0);
  assert.ok(visible.end >= visible.start);
  assert.ok(visible.end - visible.start + 1 < pages.length, '不应一次性挂载全部段');
  const mountedBlocks = pages.slice(visible.start, visible.end + 1).reduce((sum, groups) => sum + groups.reduce((count, group) => count + (group.type === 'paragraph' ? 1 : group.rows.flat().length), 0), 0);
  assert.ok(mountedBlocks < paragraphs.length);
  assert.ok(mountedBlocks <= 80 * (visible.end - visible.start + 1));
  let acc = 0;
  let midIndex = 0;
  for (let i = 0; i < chunkHeights.length; i += 1) {
    if (acc + chunkHeights[i] > mid) { midIndex = i; break; }
    acc += chunkHeights[i];
  }
  assert.ok(visible.start <= midIndex && midIndex <= visible.end, '划到的位置应在已渲染范围内');
  const top = getVisiblePreviewRange({ chunkHeights, scrollTop: 0, viewportHeight, bufferPx: 1600 });
  assert.equal(top.start, 0);
});

test('visible numbering uses current hierarchy, excluding hidden fields and ignoring old internal ids', () => {
  const ids = outlineDisplayIds([{ id: 'format-part-5', title: '资格文件', children: [
    { id: 'format-part-5-field-1', title: '姓名', hiddenFromOutline: true },
    { id: 'format-part-5-node-2', title: '身份证明及授权书', children: [
      { id: 'format-part-5-table-2', title: '授权书' },
    ] },
  ] }]);
  assert.deepEqual([...ids], [
    ['format-part-5', '1'], ['format-part-5-node-2', '1.1'], ['format-part-5-table-2', '1.1.1'],
  ]);
});

test('selecting a visible form reads all hidden fields in full and keeps it a leaf', () => {
  const outline = [{ id: 'format-part-1', title: '投标函', description: '', children: [
    { id: 'format-part-1-field-1', title: '项目名称', description: '', hiddenFromOutline: true, contentMode: 'template-fill' },
    { id: 'format-part-1-field-2', title: '投标人名称', description: '', hiddenFromOutline: true, contentMode: 'template-fill' },
  ] }];
  const selection = resolveOutlineSelection(outline, 'format-part-1', {
    'format-part-1-field-1': { id: 'format-part-1-field-1', title: '项目名称', status: 'success', content: '项目名称：物业服务项目' },
    'format-part-1-field-2': { id: 'format-part-1-field-2', title: '投标人名称', status: 'success', content: '投标人：中科思创' },
  });
  assert.equal(selection?.isLeaf, true);
  assert.equal(selection?.isComposite, true);
  assert.equal(selection?.sectionCount, 1);
  assert.match(selection.content, /项目名称：物业服务项目/);
  assert.match(selection.content, /投标人：中科思创/);
});

test('selecting a visible table also resolves its hidden cell contents', () => {
  const outline = [{ id: 'format-part-2', title: '开标一览表', description: '', children: [
    { id: 'format-part-2-field-1', title: '投标报价', description: '', hiddenFromOutline: true },
  ] }];
  const selection = resolveOutlineSelection(outline, 'format-part-2', {
    'format-part-2-field-1': { id: 'format-part-2-field-1', title: '投标报价', status: 'success', content: '人民币伍拾万元整' },
  });
  assert.equal(selection?.isLeaf, true);
  assert.equal(selection?.isComposite, true);
  assert.match(selection.content, /人民币伍拾万元整/);
});

test('visible section counts exclude hidden form fields and preserve real nested sections', () => {
  const outline = [{ id: 'part-1', title: '投标函', description: '', children: [
    { id: 'part-1-field-1', title: '名称', description: '', hiddenFromOutline: true },
    { id: 'part-1-field-2', title: '报价', description: '', hiddenFromOutline: true },
  ] }, { id: 'part-2', title: '技术响应', description: '', children: [
    { id: 'part-2-node-1', title: '实施方案', description: '' },
    { id: 'part-2-node-2', title: '质量保障', description: '' },
  ] }];
  assert.equal(countVisibleLeaves([{ ...outline[0], children: undefined }, outline[1]]), 3);
  assert.deepEqual(collectVisibleLeaves([{ ...outline[0], children: undefined }, outline[1]]).map((item) => item.id), ['part-1', 'part-2-node-1', 'part-2-node-2']);
});

test('a regular leaf returns its saved body unchanged', () => {
  const outline = [{ id: 'section-1', title: '服务方案', description: '', content: '完整的服务方案正文。' }];
  const selection = resolveOutlineSelection(outline, 'section-1', {});
  assert.equal(selection?.isLeaf, true);
  assert.equal(selection?.content, '完整的服务方案正文。');
});

test('表单自己的完整正文不会被隐藏字段覆盖', () => {
  const selection = resolveOutlineSelection([{ id: 'form', title: '投标函', content: '我方承诺履行全部义务。', children: [
    { id: 'field', title: '公司名称', hiddenFromOutline: true, contentMode: 'template-fill', content: '示例公司' },
  ] }], 'form', {});
  assert.match(selection.content, /我方承诺履行全部义务/);
  assert.match(selection.content, /示例公司/);
});
