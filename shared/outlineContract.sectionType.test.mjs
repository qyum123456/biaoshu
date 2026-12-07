import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayContentSectionStatus, hasSubstantiveSectionBody, inferSectionType, isExpandableSection, isFillOnlySection, isInventorySectionComplete, isOfficialFixedTableBodyComplete, isOfficialCrossReferenceOnly, isOfficialPlaceholderText, isProseWriteSection, sectionTypeLabel, stripInternalOfficialLocationDecorations } from './outlineContract.mjs';

test('根据正式目录节点标注填空、必写和可扩写类型', () => {
  assert.equal(inferSectionType({ title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' }), 'short-field');
  assert.equal(inferSectionType({ title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' }), 'fixed-table');
  assert.equal(inferSectionType({ title: '评分响应', contentMode: 'point-to-point' }), 'required-prose');
  assert.equal(inferSectionType({ title: '技术方案', contentMode: 'ai-generate' }), 'expandable-prose');
  assert.equal(inferSectionType({ title: '服务0' }), 'expandable-prose');
  assert.equal(isFillOnlySection({ title: '投标函', contentMode: 'template-fill' }), true);
  assert.equal(isProseWriteSection({ title: '技术方案', contentMode: 'ai-generate' }), true);
  assert.equal(isExpandableSection({ title: '评分响应', contentMode: 'point-to-point' }), false);
  assert.equal(sectionTypeLabel('expandable-prose'), '可扩写技术章节');
});

test('预览和计字要去掉正文段落等内部定位标签，避免把标题再复述一遍', () => {
  const raw = [
    '**正文段落 882：技术部分格式**：技术部分格式',
    '',
    '**正文段落 890：\t\t\t\t\t技术方案\tX**：技术方案\tX',
    '',
    '**正文段落 911： 技术方案**：技术方案',
    '',
    '**正文段落 912：技术方案**：技术方案',
    '',
    '**总体技术架构与设备选型策略**',
    '针对项目需求构建高可靠架构。',
  ].join('\n');
  const cleaned = stripInternalOfficialLocationDecorations(raw);
  assert.equal(cleaned.includes('正文段落'), false);
  assert.equal(cleaned.includes('技术部分格式'), false);
  assert.match(cleaned, /总体技术架构与设备选型策略/);
  assert.match(cleaned, /针对项目需求构建高可靠架构/);
});

test('固定表只有表头、待补充或一句详见不能算已生成，填入数据后才算完成', () => {
  const list = { id: 'list', title: '产品构成/系统组成一览表', contentMode: 'template-fill', templateFillKind: 'table' };
  const deviation = { id: 'dev', title: '技术响应偏离表', contentMode: 'template-fill', templateFillKind: 'table' };
  const emptyTable = '<table><tr><th>序号</th><th>产品/系统名称</th></tr><tr><td></td><td></td></tr></table>';
  const filledTable = '<table><tr><th>序号</th><th>产品/系统名称</th></tr><tr><td>1</td><td>主机</td></tr></table>';
  assert.equal(isOfficialCrossReferenceOnly('（详见4.2 技术响应偏离表）'), true);
  assert.equal(isOfficialFixedTableBodyComplete('（详见4.2 技术响应偏离表）'), false);
  assert.equal(isOfficialFixedTableBodyComplete(emptyTable), false);
  assert.equal(isOfficialFixedTableBodyComplete('| 项目 | 金额 |\n| --- | --- |'), false);
  assert.equal(isOfficialFixedTableBodyComplete(filledTable), true);
  assert.equal(isOfficialFixedTableBodyComplete('| 项目 | 金额 |\n| --- | --- |\n| 设备A | 100 |'), true);
  assert.equal(isOfficialFixedTableBodyComplete('已按官方表格保留的正文，不得覆盖。'), true);
  assert.equal(isOfficialFixedTableBodyComplete('待补充'), false);

  const incomplete = {
    list: { status: 'success', content: emptyTable },
    dev: { status: 'success', content: '（详见4.2 技术响应偏离表）' },
  };
  assert.equal(isInventorySectionComplete(list, incomplete), false);
  assert.equal(isInventorySectionComplete(deviation, incomplete), false);
  assert.equal(displayContentSectionStatus(list, incomplete), 'idle');
  assert.equal(displayContentSectionStatus(deviation, incomplete), 'idle');

  const complete = {
    list: { status: 'success', content: filledTable },
    dev: { status: 'success', content: '| 条款 | 响应 |\n| --- | --- |\n| 指标A | 满足 |' },
  };
  assert.equal(isInventorySectionComplete(list, complete), true);
  assert.equal(isInventorySectionComplete(deviation, complete), true);
  assert.equal(displayContentSectionStatus(list, complete), 'success');
});

test('官方索引表只有序号、空页码、占位公司名或填表说明不能算已生成；待补充短栏位也不能算已生成', () => {
  const index = { id: 'idx', title: '资格性和符合性审查索引表', contentMode: 'template-fill', templateFillKind: 'table' };
  const score = { id: 'score', title: '商务评分标准索引表', contentMode: 'template-fill', templateFillKind: 'table' };
  const name = { id: 'name', title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field' };
  const emptyIndex = [
    '<table>',
    '<tr><th>序号</th><th>审查因素</th><th>页码</th></tr>',
    '<tr><td>1</td><td></td><td></td></tr>',
    '<tr><td>2</td><td></td><td></td></tr>',
    '<tr><td>3</td><td></td><td></td></tr>',
    '<tr><td>4</td><td></td><td></td></tr>',
    '<tr><td>5</td><td></td><td></td></tr>',
    '<tr><td>6</td><td></td><td></td></tr>',
    '<tr><td>…</td><td></td><td></td></tr>',
    '</table>',
    '',
    '表格《XXXXXXXX公司》',
    '填表说明：请按招标文件填写。',
  ].join('\n');
  const filledIndex = [
    '<table>',
    '<tr><th>序号</th><th>审查因素</th><th>页码</th></tr>',
    '<tr><td>1</td><td>营业执照</td><td>3</td></tr>',
    '</table>',
  ].join('\n');

  assert.equal(isOfficialPlaceholderText('表格《XXXXXXXX公司》'), true);
  assert.equal(isOfficialPlaceholderText('填表说明：请按招标文件填写。'), true);
  assert.equal(isOfficialFixedTableBodyComplete(emptyIndex), false);
  assert.equal(isOfficialFixedTableBodyComplete('待补充'), false);
  assert.equal(isOfficialFixedTableBodyComplete(filledIndex), true);
  assert.equal(isInventorySectionComplete(index, { idx: { status: 'success', content: emptyIndex } }), false);
  assert.equal(displayContentSectionStatus(index, { idx: { status: 'success', content: emptyIndex } }), 'idle');
  assert.equal(displayContentSectionStatus(score, { score: { status: 'success', content: '待补充' } }), 'idle');
  assert.equal(hasSubstantiveSectionBody(score, { score: { status: 'success', content: '待补充' } }), false);
  assert.equal(hasSubstantiveSectionBody(name, { name: { status: 'success', content: '待补充' } }), false);
  assert.equal(displayContentSectionStatus(name, { name: { status: 'success', content: '待补充' } }), 'idle');
  assert.equal(isInventorySectionComplete(index, { idx: { status: 'success', content: filledIndex } }), true);
  assert.equal(displayContentSectionStatus(index, { idx: { status: 'success', content: filledIndex } }), 'success');
});

test('已填写的短栏函件即使模板残留 XXXX 公司名也应算已生成；空索引表和纯待补充仍不算', () => {
  const letter = { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' };
  const name = { id: 'name', title: '投标人名称', contentMode: 'template-fill', templateFillKind: 'field' };
  const index = { id: 'idx', title: '资格性和符合性审查索引表', contentMode: 'template-fill', templateFillKind: 'table' };
  const filledLetter = [
    '致：某部',
    '我方自愿参加本次项目投标，并承诺遵守招标文件全部要求。',
    '投标人：中科思创',
    '表格《XXXXXXXX公司》',
    'XXXX公司',
  ].join('\n');
  const emptyIndex = [
    '表格《XXXXXXXX公司》',
    '| 序号 | 资格性和符合性审查项目 | 页码 |',
    '| --- | --- | --- |',
    '| 1 |  |  |',
    '| 2 |  |  |',
    '| 3 |  |  |',
    '| 4 |  |  |',
    '| 5 |  |  |',
    '| 6 |  |  |',
    '| ...... |  |  |',
    '填表说明：应当根据本单位实际情况填写。',
  ].join('\n');
  const filledIndexWithPlaceholderCaption = [
    '表格《XXXXXXXX公司》',
    '| 序号 | 资格性和符合性审查项目 | 页码 |',
    '| --- | --- | --- |',
    '| 1 | 营业执照 | 12 |',
    '| 2 | 法定代表人身份证明 | 15 |',
  ].join('\n');

  assert.equal(isOfficialPlaceholderText('表格《XXXXXXXX公司》'), true);
  assert.equal(isOfficialPlaceholderText('XXXX公司'), true);
  assert.equal(hasSubstantiveSectionBody(letter, { letter: { status: 'success', content: filledLetter } }), true);
  assert.equal(displayContentSectionStatus(letter, { letter: { status: 'success', content: filledLetter } }), 'success');
  assert.equal(isInventorySectionComplete(letter, { letter: { status: 'success', content: filledLetter } }), true);
  assert.equal(hasSubstantiveSectionBody(name, { name: { status: 'success', content: '待补充' } }), false);
  assert.equal(hasSubstantiveSectionBody(letter, { letter: { status: 'success', content: 'XXXX公司' } }), false);
  assert.equal(isOfficialFixedTableBodyComplete(emptyIndex), false);
  assert.equal(displayContentSectionStatus(index, { idx: { status: 'success', content: emptyIndex } }), 'idle');
  assert.equal(isOfficialFixedTableBodyComplete(filledIndexWithPlaceholderCaption), true);
  assert.equal(displayContentSectionStatus(index, { idx: { status: 'success', content: filledIndexWithPlaceholderCaption } }), 'success');
});

test('招标人旁残留 ××× 的函件不能算已生成，书名号说明残留仍可算已生成', () => {
  const letter = { id: 'letter', title: '投标函', contentMode: 'template-fill', templateFillKind: 'form' };
  const leftoverPurchaser = [
    '我方自愿参加本次项目投标，并承诺遵守招标文件全部要求。',
    '招标人：××××××',
    '投标人：示例投标人',
  ].join('\n');
  const captionOnly = [
    '我方自愿参加本次项目投标，并承诺遵守招标文件全部要求。',
    '投标人：示例投标人',
    '表格《XXXXXXXX公司》',
  ].join('\n');
  assert.equal(hasSubstantiveSectionBody(letter, { letter: { status: 'success', content: leftoverPurchaser } }), false);
  assert.equal(hasSubstantiveSectionBody(letter, { letter: { status: 'success', content: captionOnly } }), true);
});

test('官方表只填了少数格子、其余大量待补充时不能算已生成；仅页码待补充可以算完成', () => {
  const info = { id: 'info', title: '投标人基本信息表', contentMode: 'template-fill', templateFillKind: 'table' };
  const mostlyBlank = [
    '| 字段 | 内容 |',
    '| --- | --- |',
    '| 投标人名称 | 示例投标人 |',
    '| 地址 | 待补充 |',
    '| 电话 | 待补充 |',
    '| 开户行 | 待补充 |',
  ].join('\n');
  const reviewFilledPagesBlank = [
    '| 序号 | 资格性和符合性审查项目 | 页码 |',
    '| --- | --- | --- |',
    '| 1 | 营业执照 | 待补充 |',
    '| 2 | 法定代表人身份证明 | 待补充 |',
  ].join('\n');
  assert.equal(isOfficialFixedTableBodyComplete(mostlyBlank), false);
  assert.equal(hasSubstantiveSectionBody(info, { info: { status: 'success', content: mostlyBlank } }), false);
  assert.equal(isOfficialFixedTableBodyComplete(reviewFilledPagesBlank), true);
});
