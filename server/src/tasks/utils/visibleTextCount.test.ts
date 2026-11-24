import assert from 'node:assert/strict';
import test from 'node:test';
import { countVisibleAnalysisChars, extractVisibleAnalysisText } from './visibleTextCount';

test('JSON 结果只统计可见字段值，不把键名、括号和空白算进字数', () => {
  const content = JSON.stringify({
    document_format_title: '投标文件格式',
    document_parts: [
      {
        order: 1,
        title: '投标函',
        required: 'required',
        instructions: '按招标文件格式填写',
        fields: [{ name: '投标人名称', placeholder: '（盖公章）' }],
      },
    ],
    attachments: [],
    global_requirements: ['正本一份'],
  }, null, 2);

  assert.ok(content.length > 200);
  assert.equal(
    countVisibleAnalysisChars(content),
    Array.from('投标文件格式1投标函required按招标文件格式填写投标人名称（盖公章）正本一份').length,
  );
  assert.equal(extractVisibleAnalysisText(content).includes('document_format_title'), false);
  assert.ok(countVisibleAnalysisChars(content) < content.length);
});

test('围栏或前后说明包裹的 JSON 也按字段值计字，而不是按整段原文', () => {
  const content = '提取结果如下：\n```json\n{"project_name":"示例项目","project_number":"AB-01"}\n```\n';
  assert.equal(countVisibleAnalysisChars(content), Array.from('示例项目AB-01').length);
});

test('Markdown 结果去掉标题标记、列表符和表格线后，按可见字符计字', () => {
  const content = [
    '# 技术评分要求',
    '',
    '- 方案完整性',
    '',
    '| 项目 | 分值 | 页码 |',
    '| --- | --- | --- |',
    '| 技术方案 | 30 | X |',
    '',
    '详见 [评分办法](https://example.com/score) 。',
  ].join('\n');

  assert.equal(
    countVisibleAnalysisChars(content),
    Array.from('技术评分要求方案完整性项目分值页码技术方案30X详见评分办法。').length,
  );
  assert.ok(countVisibleAnalysisChars(content) < content.length);
});

test('空白、空对象和没有提及的空字符串计为 0 字', () => {
  assert.equal(countVisibleAnalysisChars(''), 0);
  assert.equal(countVisibleAnalysisChars('   \n\t  '), 0);
  assert.equal(countVisibleAnalysisChars('{}'), 0);
  assert.equal(countVisibleAnalysisChars('{"title":"","items":[]}'), 0);
});

test('中英文字符和标点都按字计，英文字母不是按词压缩成 1', () => {
  assert.equal(countVisibleAnalysisChars('A4纸，页边距 2.5cm'), Array.from('A4纸，页边距2.5cm').length);
});

test('带花括号的普通正文不会被误当成 JSON', () => {
  const content = '投标人应提供营业执照（如有变更需说明{原因}）。';
  assert.equal(countVisibleAnalysisChars(content), Array.from('投标人应提供营业执照（如有变更需说明{原因}）。').length);
});

test('嵌套数组和数字布尔值计入可见字数，null 不计', () => {
  const content = JSON.stringify({
    enabled: true,
    count: 12,
    skipped: null,
    tables: [{ columns: ['序号', '名称'] }],
  });
  assert.equal(countVisibleAnalysisChars(content), Array.from('true12序号名称').length);
});
