// 代称替换层单元测试（standalone tsx 断言脚本，无测试框架依赖）。
// 运行：cd server && npx tsx src/tasks/utils/subjectReplacement.test.ts
// 覆盖 spec §9：正向 / 防误伤 / 长同义词优先 / 幂等 / 空入参 / 多组共存。

import {
  type SubjectReplacement,
  normalizeSubjectReplacements,
  serializeSubjectReplacements,
  applySubjectReplacement,
} from './subjectReplacement';

let pass = 0;
let fail = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${msg}`);
  } else {
    fail += 1;
    console.error(`  FAIL  ${msg}`);
  }
}
function assertEq<T>(actual: T, expected: T, msg: string) {
  const ok = actual === expected;
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${msg}`);
  } else {
    fail += 1;
    console.error(`  FAIL  ${msg}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
  }
}

const REPLACEMENTS: SubjectReplacement[] = [
  { fullname: '湖南金盾信息评估中心有限公司', synonyms: ['中标人', '供应商', '投标人', '我方'] },
  { fullname: '长沙市图书馆', synonyms: ['采购人', '招标人', '甲方'] },
];

console.log('\n[1] 正向：正常上下文应替换');
assertEq(
  applySubjectReplacement('的中标人应当按照要求提供服务', REPLACEMENTS),
  '的中标人应当按照要求提供服务',
  '评分/须知语气中的「中标人应当」不换',
);
assertEq(
  applySubjectReplacement('和采购人签订合同后，中标人将进场', REPLACEMENTS),
  '和长沙市图书馆签订合同后，中标人将进场',
  '采购人可换；模板行文里的「中标人将」不换',
);
assertEq(
  applySubjectReplacement('中标人，请确认', REPLACEMENTS),
  '中标人，请确认',
  '模板提示里的「中标人」不换',
);
assertEq(
  applySubjectReplacement('我方承诺完成全部工作', REPLACEMENTS),
  '湖南金盾信息评估中心有限公司承诺完成全部工作',
  '我方 → <fullname>',
);

console.log('\n[2] 防误伤：前缀否定 / 后缀扩词不应替换');
assertEq(
  applySubjectReplacement('非中标人不得索赔', REPLACEMENTS),
  '非中标人不得索赔',
  '非中标人 不换（前缀"非"）',
);
assertEq(
  applySubjectReplacement('未中标人已通知', REPLACEMENTS),
  '未中标人已通知',
  '未中标人 不换（前缀"未"）',
);
assertEq(
  applySubjectReplacement('不中标人无权', REPLACEMENTS),
  '不中标人无权',
  '不中标人 不换（前缀"不"）',
);
assertEq(
  applySubjectReplacement('无中标人参与', REPLACEMENTS),
  '无中标人参与',
  '无中标人 不换（前缀"无"）',
);
assertEq(
  applySubjectReplacement('中标人员名单已公示', REPLACEMENTS),
  '中标人员名单已公示',
  '中标人员 不换（后缀"员"）',
);
assertEq(
  applySubjectReplacement('中标人类别', REPLACEMENTS),
  '中标人类别',
  '中标人类 不换（后缀"类"）',
);
assertEq(
  applySubjectReplacement('中标人们需注意', REPLACEMENTS),
  '中标人们需注意',
  '中标人们 不换（后缀"们"）',
);

console.log('\n[3] 长同义词优先：长者先匹配，不被短者拆解');
{
  const longFirst: SubjectReplacement[] = [
    { fullname: '甲公司', synonyms: ['中标', '中标人'] },
  ];
  assertEq(
    applySubjectReplacement('我单位（中标人名称）将进场，通知已发', longFirst),
    '我单位甲公司将进场，通知已发',
    '中标 + 中标人 并存：可填空「中标人名称」整体换，不被"中标"先拆',
  );
}

console.log('\n[4] 幂等：fullname 含某 synonym 时不在结果上二次替换');
{
  const selfRef: SubjectReplacement[] = [
    { fullname: '中标人有限公司', synonyms: ['中标人'] },
  ];
  assertEq(
    applySubjectReplacement('我单位（中标人名称）应当按照要求，中标人有限公司负责', selfRef),
    '我单位中标人有限公司应当按照要求，中标人有限公司负责',
    'fullname 自含 synonym：可填空替换后不二次替换已存在全称',
  );
}

console.log('\n[5] 空入参：no-op');
assertEq(applySubjectReplacement('中标人应当', []), '中标人应当', '空 replacements → 原样');
assertEq(applySubjectReplacement('中标人应当', null), '中标人应当', 'null replacements → 原样');
assertEq(applySubjectReplacement('中标人应当', undefined), '中标人应当', 'undefined replacements → 原样');
assertEq(applySubjectReplacement('', REPLACEMENTS), '', '空 content → 空串');

console.log('\n[6] 多组共存：我方组 + 采购人组同时生效');
assertEq(
  applySubjectReplacement('甲方有权监督中标人，中标人对甲方负责', REPLACEMENTS),
  '长沙市图书馆有权监督中标人，中标人对长沙市图书馆负责',
  '甲方可换；模板行文里的「中标人」不换',
);

console.log('\n[7] normalizeSubjectReplacements：JSON 字符串 → 数组（剔空/去重）');
assertEq(
  JSON.stringify(normalizeSubjectReplacements('[{"fullname":"甲","synonyms":["x","x","y"]},{"fullname":"","synonyms":["z"]},{"fullname":"乙","synonyms":[]}]')),
  JSON.stringify([{ fullname: '甲', synonyms: ['x', 'y'] }]),
  '剔 fullname 空 / synonyms 空 / synonyms 去重',
);
assertEq(
  JSON.stringify(normalizeSubjectReplacements(null)),
  '[]',
  'null → []',
);
assertEq(
  JSON.stringify(normalizeSubjectReplacements(undefined)),
  '[]',
  'undefined → []',
);
assertEq(
  JSON.stringify(normalizeSubjectReplacements('not-json')),
  '[]',
  '非法 JSON → []',
);
assertEq(
  JSON.stringify(normalizeSubjectReplacements([{ fullname: '甲', synonyms: ['x'] }])),
  JSON.stringify([{ fullname: '甲', synonyms: ['x'] }]),
  '已是数组直通',
);
{
  const ok = normalizeSubjectReplacements([{ fullname: '甲', synonyms: ['x', '甲'] }]);
  assert(ok.length === 1 && ok[0].synonyms.length === 1, 'synonym 等于 fullname 时剔除该 synonym');
}

console.log('\n[8] 防误伤补充：须知/统称/名称字段不应替换');
assertEq(
  applySubjectReplacement('根据投标人须知前附表第3条', REPLACEMENTS),
  '根据投标人须知前附表第3条',
  '投标人须知 不换',
);
assertEq(
  applySubjectReplacement('各投标人应提交投标保证金', REPLACEMENTS),
  '各投标人应提交投标保证金',
  '各投标人 不换',
);
assertEq(
  applySubjectReplacement('所有投标人须按期递交', REPLACEMENTS),
  '所有投标人须按期递交',
  '所有投标人 不换',
);
assertEq(
  applySubjectReplacement('其他投标人不得围标', REPLACEMENTS),
  '其他投标人不得围标',
  '其他投标人 不换',
);
assertEq(
  applySubjectReplacement('投标人名称：________', REPLACEMENTS),
  '投标人名称：________',
  '投标人名称 不换',
);
assertEq(
  applySubjectReplacement('详见采购人须知', REPLACEMENTS),
  '详见采购人须知',
  '采购人须知 不换',
);
assertEq(
  applySubjectReplacement('投标人资格要求见本章', REPLACEMENTS),
  '投标人资格要求见本章',
  '投标人资格 不换',
);
assertEq(
  applySubjectReplacement('投标文件由投标人编制', REPLACEMENTS),
  '投标文件由投标人编制',
  '格式说明里的「由投标人编制」不换',
);

console.log('\n[8b] 可填写空位替换 / 须知与评分行文不替换');
assertEq(
  applySubjectReplacement('我单位（投标人名称）提交投标文件参加投标。', REPLACEMENTS),
  '我单位湖南金盾信息评估中心有限公司提交投标文件参加投标。',
  '（投标人名称）是可填写空位，应替换',
);
assertEq(
  applySubjectReplacement('乙  方：×××××××××××（投标人）', REPLACEMENTS),
  '乙  方：×××××××××××（湖南金盾信息评估中心有限公司）',
  '括号中的投标人空位应替换',
);
assertEq(
  applySubjectReplacement('投标人务必在商务部分正文前制作本索引表。', REPLACEMENTS),
  '投标人务必在商务部分正文前制作本索引表。',
  '「投标人务必」说明文字不换',
);
assertEq(
  applySubjectReplacement('选择多个中标人的项目', REPLACEMENTS),
  '选择多个中标人的项目',
  '「多个中标人」评分规则不换',
);
assertEq(
  applySubjectReplacement('确定中标人', REPLACEMENTS),
  '确定中标人',
  '「确定中标人」评审用语不换',
);
assertEq(
  applySubjectReplacement('投标人应根据技术要求提供方案。', REPLACEMENTS),
  '投标人应根据技术要求提供方案。',
  '「投标人应根据」格式说明不换',
);
assertEq(
  applySubjectReplacement('湖南金盾信息评估中心有限公司投标人根据技术要求编制方案', REPLACEMENTS),
  '湖南金盾信息评估中心有限公司投标人根据技术要求编制方案',
  '全称已在左侧时不把投标人再换成全称，避免叠字',
);

console.log('\n[9] serializeSubjectReplacements：数组 ↔ JSON 字符串（空→null）');

assertEq(serializeSubjectReplacements([]), null, '空数组 → null');
assertEq(serializeSubjectReplacements(null), null, 'null → null');
assertEq(
  serializeSubjectReplacements([{ fullname: '甲', synonyms: ['x'] }]),
  '[{"fullname":"甲","synonyms":["x"]}]',
  '非空 → JSON 字符串',
);

console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
if (fail > 0) {
  process.exit(1);
}
