import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyOfficialSkeletonFills,
  buildGuaranteedOfficialFormatHits,
  buildOfficialSectionFillPrompt,
  composeOfficialSectionContent,
  leftoverAgentEligibleAnchorIds,
  matchOfficialFormSlotsToSection,
  stripInternalOfficialLocation,
  isInternalOfficialLocation,
  needsSeparateExplanation,
  renderOfficialFormatExcerpt,
  renderOfficialSkeletonMarkdown,
  buildOfficialSectionSkeleton,
} from './officialSectionFill';

const officialSlots = [
  {
    anchorId: 'tbl:1:r:0:c:0',
    tableId: 'tbl:1',
    text: '序号',
    tableHeaders: ['序号', '项目名称', '投标总价'],
    nearbyText: '开标一览表应填写投标总价。',
    location: '开标一览表',
    kind: 'other',
  },
  {
    anchorId: 'tbl:1:r:0:c:1',
    tableId: 'tbl:1',
    text: '项目名称',
    tableHeaders: ['序号', '项目名称', '投标总价'],
    nearbyText: '开标一览表应填写投标总价。',
    location: '开标一览表',
    kind: 'other',
  },
  {
    anchorId: 'tbl:1:r:0:c:2',
    tableId: 'tbl:1',
    text: '投标总价',
    tableHeaders: ['序号', '项目名称', '投标总价'],
    nearbyText: '开标一览表应填写投标总价。',
    location: '开标一览表',
    kind: 'other',
  },
  {
    anchorId: 'tbl:1:r:1:c:0',
    tableId: 'tbl:1',
    header: '序号',
    tableHeaders: ['序号', '项目名称', '投标总价'],
    text: '1',
    nearbyText: '开标一览表应填写投标总价。',
    location: '开标一览表',
    kind: 'other',
  },
  {
    anchorId: 'tbl:1:r:1:c:1',
    tableId: 'tbl:1',
    header: '项目名称',
    tableHeaders: ['序号', '项目名称', '投标总价'],
    text: '物业服务',
    nearbyText: '开标一览表应填写投标总价。',
    location: '开标一览表',
    kind: 'other',
  },
  {
    anchorId: 'tbl:1:r:1:c:2',
    tableId: 'tbl:1',
    header: '投标总价',
    tableHeaders: ['序号', '项目名称', '投标总价'],
    text: '请填写投标总价',
    nearbyText: '开标一览表应填写投标总价。',
    location: '开标一览表',
    kind: 'instructional',
    agentEligible: true,
  },
];

test('官方表骨架固定列行和表前说明，不让模型另造表', () => {
  const matched = matchOfficialFormSlotsToSection({ id: 't1', title: '开标一览表', templateFillKind: 'table' }, [], officialSlots);
  assert.equal(matched.length, officialSlots.length);
  const skeleton = buildOfficialSectionSkeleton('开标一览表', matched);
  assert.ok(skeleton);
  const markdown = renderOfficialSkeletonMarkdown(skeleton);
  assert.match(markdown, /表前说明/);
  assert.match(markdown, /开标一览表应填写投标总价/);
  assert.match(markdown, /投标总价/);
  assert.match(markdown, /\{\{tbl:1:r:1:c:2\}\}/);
  assert.doesNotMatch(markdown, /\{\{tbl:1:r:1:c:0\}\}/);
  assert.match(markdown, /物业服务|项目名称/);
  const prompt = buildOfficialSectionFillPrompt('开标一览表');
  assert.match(prompt, /official-fills\.json/);
  assert.match(prompt, /不得改列/);
  assert.match(prompt, /另造替代表格/);
});

test('依据被保证纳入格式原文，无依据单元格写待补充且不编造金额', () => {
  const skeleton = buildOfficialSectionSkeleton('开标一览表', officialSlots);
  assert.ok(skeleton);
  const excerpt = renderOfficialFormatExcerpt('开标一览表', officialSlots);
  assert.match(excerpt, /投标文件格式原文/);
  assert.match(excerpt, /开标一览表应填写投标总价/);
  const hits = buildGuaranteedOfficialFormatHits({ sectionId: 't1', title: '开标一览表', officialSlots });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].role, 'format-instruction');
  assert.match(hits[0].quote, /开标一览表应填写投标总价/);

  const corpus = excerpt;
  const applied = applyOfficialSkeletonFills(skeleton, {
    fills: [
      { anchorId: 'tbl:1:r:1:c:2', value: '80万元', evidence: '控制价为 80 万元', status: 'filled' },
    ],
  }, corpus);
  assert.equal(applied.filled, 0);
  assert.equal(applied.unresolved, 1);
  assert.match(applied.content, /待补充/);
  assert.doesNotMatch(applied.content, /80万元/);
  assert.match(applied.content, /<th>投标总价<\/th>/);
  assert.match(applied.content, /物业服务/);

  const grounded = applyOfficialSkeletonFills(skeleton, {
    fills: [
      { anchorId: 'tbl:1:r:1:c:2', value: '80万元', evidence: '控制价为80万元', status: 'filled' },
    ],
  }, `${corpus}\n控制价为80万元。`);
  assert.equal(grounded.filled, 1);
  assert.match(grounded.content, /80万元/);
  assert.doesNotMatch(grounded.content, /99万元/);
});

test('撰写类小节不会因为标题碰巧像表就被改成整节填空，表+说明要拆开', () => {
  assert.equal(needsSeparateExplanation({ id: 's-plan', title: '项目实施方案', contentMode: 'ai-generate' }, officialSlots), true);
  assert.equal(needsSeparateExplanation({ id: 't1', title: '开标一览表', contentMode: 'template-fill', templateFillKind: 'table' }, officialSlots), false);
  assert.equal(needsSeparateExplanation({ id: 's-plan', title: '项目实施方案', contentMode: 'ai-generate' }, []), false);
  const composed = composeOfficialSectionContent('<table><tr><th>报价</th></tr></table>', '实施步骤按招标要求执行。');
  assert.match(composed, /<table>/);
  assert.match(composed, /实施步骤按招标要求执行/);
});

test('后置填写要求判断跳过已填对的空位，不覆盖正确值', () => {
  const leftover = leftoverAgentEligibleAnchorIds(
    [
      { anchorId: 'tbl:1:r:1:c:2', agentEligible: true },
      { anchorId: 'p:price', agentEligible: true },
      { anchorId: 'p:blank', agentEligible: false },
    ],
    [
      { anchorId: 'tbl:1:r:1:c:2', value: '80万元', status: 'filled' },
      { anchorId: 'p:price', value: '待补充', status: 'insufficient_evidence' },
    ],
  );
  assert.deepEqual(leftover, ['p:price']);
});

test('表头出现空洞或缺列时，渲染和回写官方表不得因 replace 崩溃', () => {
  const sparseSlots = [
    {
      anchorId: 'tbl:2:r:0:c:0',
      tableId: 'tbl:2',
      text: '序号',
      tableHeaders: ['序号'],
      nearbyText: '开标一览表',
      location: '开标一览表',
      kind: 'other',
    },
    {
      anchorId: 'tbl:2:r:0:c:3',
      tableId: 'tbl:2',
      text: '投标总价',
      tableHeaders: ['序号'],
      nearbyText: '开标一览表',
      location: '开标一览表',
      kind: 'other',
    },
    {
      anchorId: 'tbl:2:r:1:c:0',
      tableId: 'tbl:2',
      header: '序号',
      tableHeaders: ['序号'],
      text: '1',
      nearbyText: '开标一览表',
      location: '开标一览表',
      kind: 'other',
    },
    {
      anchorId: 'tbl:2:r:1:c:3',
      tableId: 'tbl:2',
      header: '投标总价',
      tableHeaders: ['序号'],
      text: '请填写投标总价',
      nearbyText: '开标一览表',
      location: '开标一览表',
      kind: 'instructional',
      agentEligible: true,
    },
  ];
  const skeleton = buildOfficialSectionSkeleton('开标一览表', sparseSlots);
  assert.ok(skeleton);
  assert.deepEqual(skeleton.tables[0].headers, ['序号', '', '', '投标总价']);
  assert.doesNotThrow(() => renderOfficialSkeletonMarkdown(skeleton));
  const applied = applyOfficialSkeletonFills(skeleton, { fills: [] }, '开标一览表应填写投标总价。');
  assert.match(applied.content, /<th>序号<\/th>/);
  assert.match(applied.content, /<th>投标总价<\/th>/);
  assert.match(applied.content, /待补充/);
});

test('官方短栏位回写不得把正文段落内部标签写进标书，也不要把标题再复述一遍', () => {
  assert.equal(isInternalOfficialLocation('正文段落 921：价格部分格式'), true);
  assert.equal(stripInternalOfficialLocation('正文段落 921：价格部分格式'), '价格部分格式');
  assert.equal(stripInternalOfficialLocation('表格 1 第 2 行第 3 列：投标总价'), '投标总价');

  const slots = [
    {
      anchorId: 'p:921',
      text: '价格部分格式',
      location: '正文段落 921：价格部分格式',
      kind: 'none',
    },
    {
      anchorId: 'p:927',
      text: '价格评审相关附件 X',
      location: '正文段落 927：价格评审相关附件 X',
      kind: 'none',
    },
    {
      anchorId: 'p:931',
      text: '适用于有报价要求的项目，投标人应按照招标文件格式提供相关内容。',
      location: '正文段落 931：适用于有报价要求的项目，投标人应按照招标文件格式提供相关内容。',
      kind: 'none',
    },
    {
      anchorId: 'p:952',
      text: '价格评审相关附件',
      location: '正文段落 952：价格评审相关附件',
      kind: 'none',
    },
    {
      anchorId: 'p:953',
      text: '价格评审相关附件1 分项报价表格式',
      location: '正文段落 953：价格评审相关附件1 分项报价表格式',
      kind: 'none',
    },
    {
      anchorId: 'p:966',
      text: '价格评审相关附件2 相关价格支撑材料',
      location: '正文段落 966：价格评审相关附件2 相关价格支撑材料',
      kind: 'none',
    },
    {
      anchorId: 'p:702',
      text: '日期：20××年××月××日',
      location: '正文段落 702：日期：20××年××月××日',
      kind: 'instructional',
      agentEligible: true,
    },
  ];
  const skeleton = buildOfficialSectionSkeleton('分项报价表格式', slots);
  assert.ok(skeleton);
  const markdown = renderOfficialSkeletonMarkdown(skeleton);
  assert.doesNotMatch(markdown, /正文段落/);
  const excerpt = renderOfficialFormatExcerpt('分项报价表格式', slots);
  assert.doesNotMatch(excerpt, /正文段落/);

  const applied = applyOfficialSkeletonFills(skeleton, { fills: [] }, '适用于有报价要求的项目，投标人应按照招标文件格式提供相关内容。');
  assert.doesNotMatch(applied.content, /正文段落/);
  assert.doesNotMatch(applied.content, /价格部分格式：价格部分格式/);
  assert.doesNotMatch(applied.content, /价格评审相关附件：价格评审相关附件/);
  assert.doesNotMatch(applied.content, /价格评审相关附件1 分项报价表格式：价格评审相关附件1 分项报价表格式/);
  assert.match(applied.content, /适用于有报价要求的项目，投标人应按照招标文件格式提供相关内容。/);
  assert.equal((applied.content.match(/适用于有报价要求的项目/g) || []).length, 1);
  assert.match(applied.content, /\*\*日期\*\*：待补充/);
});

test('短栏位只匹配自身标签，不能因为正文里提到栏位名就把整份授权书或整张业绩表拉进来', () => {
  const letterSlot = {
    anchorId: 'p:100',
    text: '本人为法定代表人，现授权全权代表参加编号为 （项目编号） 的 （项目名称） 招投标活动。',
    location: '正文段落 100：本人为法定代表人，现授权全权代表参加编号为 （项目编号） 的 （项目名称） 招投标活动。',
    nearbyText: '授权委托书',
    kind: 'instructional',
    agentEligible: true,
  };
  const projectCodeSlot = {
    anchorId: 'p:200',
    text: '项目编号：',
    header: '项目编号',
    location: '正文段落 200：项目编号：',
    nearbyText: '其他',
    kind: 'instructional',
    agentEligible: true,
  };
  const dateSlot = {
    anchorId: 'p:702',
    text: '日期：20××年××月××日',
    location: '正文段落 702：日期：20××年××月××日',
    nearbyText: '价格部分格式',
    kind: 'instructional',
    agentEligible: true,
  };
  const otherDateSlot = {
    anchorId: 'p:800',
    text: '日期：20××年××月××日',
    location: '正文段落 800：日期：20××年××月××日',
    nearbyText: '商务部分格式',
    kind: 'instructional',
    agentEligible: true,
  };
  const performanceSlots = [
    {
      anchorId: 'tbl:13:r:1:c:4',
      tableId: 'tbl:13',
      header: '项目内容',
      tableHeaders: ['序号', '用户名称', '合同名称', '项目内容', '合同金额', '订立日期'],
      text: '',
      nearbyText: '承担任务状况',
      location: '表格 13 第 1 行第 4 列：项目内容',
      kind: 'instructional',
      agentEligible: true,
    },
    {
      anchorId: 'tbl:13:r:1:c:5',
      tableId: 'tbl:13',
      header: '订立日期',
      tableHeaders: ['序号', '用户名称', '合同名称', '项目内容', '合同金额', '订立日期'],
      text: '',
      nearbyText: '承担任务状况',
      location: '表格 13 第 1 行第 5 列：订立日期',
      kind: 'instructional',
      agentEligible: true,
    },
  ];
  const slots = [letterSlot, projectCodeSlot, dateSlot, otherDateSlot, ...performanceSlots];

  const projectCodeMatches = matchOfficialFormSlotsToSection(
    { id: 'format-part-4-field-4', title: '项目编号', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true },
    [{ title: '其他' }],
    slots,
  );
  assert.deepEqual(projectCodeMatches.map((slot) => slot.anchorId), ['p:200']);

  const priceDateMatches = matchOfficialFormSlotsToSection(
    { id: 'format-part-3-field-4', title: '日期', contentMode: 'template-fill', templateFillKind: 'field', hiddenFromOutline: true },
    [{ title: '价格部分格式' }],
    slots,
  );
  assert.deepEqual(priceDateMatches.map((slot) => slot.anchorId), ['p:702']);

  const tableMatches = matchOfficialFormSlotsToSection(
    { id: 't1', title: '开标一览表', templateFillKind: 'table' },
    [],
    officialSlots,
  );
  assert.equal(tableMatches.length, officialSlots.length);
});
