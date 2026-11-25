import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildDocxResult } from './docxBuilder';

test('原稿中文编号与未编号子表单不会叠加项目自定义编号', async () => {
  const result = await buildDocxResult({ export_format: { headings: [{ numbering_format: 'outline-decimal' }] }, outline: [{
    id: 'format-part-5', title: '资格证明文件', sourceNumber: '五、', children: [{ id: 'uuid', title: '授权书', sourceNumber: '', content: '表单正文' }],
  }] });
  const xml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(xml, />五、 资格证明文件</);
  assert.match(xml, />授权书</);
  assert.match(xml, /w:numId w:val="0"/);
  assert.doesNotMatch(xml, />1\.1 授权书</);
});

test('正文内部 Markdown 标题不能新增 Word 目录节点', async () => {
  const result = await buildDocxResult({ outline: [{ id: '1', title: '服务方案', content: '## 人员安排\n\n服务正文\n\n### 排班细节\n\n每日检查' }] });
  const xml = readZipEntry(result.buffer, 'word/document.xml');
  assert.equal((xml.match(/w:pStyle w:val="Heading/g) || []).length, 1);
  assert.match(xml, /人员安排/);
  assert.match(xml, /排班细节/);
});

test('固定格式节点编号取当前可见树位置，移动的表单不沿用内部 ID 的旧编号', async () => {
  const result = await buildDocxResult({ outline: [{ id: 'format-part-5', title: '资格证明文件', children: [
    { id: 'format-part-5-field-1', title: '姓名', hiddenFromOutline: true, content: '张某' },
    { id: 'format-part-5-node-2', title: '身份证明及授权委托书', children: [
      { id: 'format-part-5-table-2', title: '授权委托书', content: '授权正文' },
    ] },
  ] }] });
  const xml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(xml, />1 资格证明文件</);
  assert.match(xml, />1\.1 身份证明及授权委托书</);
  assert.match(xml, />1\.1\.1 授权委托书</);
  assert.doesNotMatch(xml, />5\.2 授权委托书</);
});

test('隐藏填写字段不产生标题，父节点正文仍完整保留', async () => {
  for (const export_format of [null, { heading_border: { enabled: true } }]) {
    const result = await buildDocxResult({ export_format, outline: [{
      id: 'format-part-1', title: '投标函', content: '我方已详细审查全部采购文件。', children: [
        { id: 'format-part-1-field-1', title: '项目名称', hiddenFromOutline: true, content: '示例项目' },
        { id: 'format-part-1-node-1', title: '附件说明', content: '附件正文' },
      ],
    }] });
    const xml = readZipEntry(result.buffer, 'word/document.xml');
    const headings = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
      .map(match => match[0]).filter(p => /w:pStyle w:val="Heading/.test(p));
    assert.equal(headings.length, 2);
    assert.ok(headings.every(p => !p.includes('项目名称')));
    assert.match(xml, /我方已详细审查全部采购文件/);
    assert.match(xml, /示例项目/);
    assert.match(xml, /附件正文/);
  }
});

test('HTML 表格保留跨行和跨列单元格', async () => {
  const result = await buildDocxResult({ outline: [{ id: '1', title: '响应表', content:
    '<table><tr><th rowspan="2">序号</th><th colspan="2">响应内容</th></tr><tr><th>要求</th><th>响应</th></tr><tr><td>1</td><td>服务</td><td>满足</td></tr></table>',
  }] });
  const xml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(xml, /<w:vMerge w:val="restart"\s*\/>/);
  assert.match(xml, /<w:vMerge w:val="continue"\s*\/>/);
  const rows = [...xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)];
  assert.equal((rows[1][0].match(/<w:tc[ >]/g) || []).length, 3);
});

function readZipEntry(buffer: Buffer, entryName: string): string {
  let offset = 0;
  while (offset + 30 < buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.slice(nameStart, nameStart + fileNameLength).toString('utf8');
    const dataStart = nameStart + fileNameLength + extraLength;
    const data = buffer.slice(dataStart, dataStart + compressedSize);
    if (name === entryName) {
      if (method === 0) return data.toString('utf8');
      if (method === 8) return inflateRawSync(data).toString('utf8');
      throw new Error(`Unsupported zip compression method: ${method}`);
    }
    offset = dataStart + compressedSize;
  }
  return '';
}

test('技术方案导出对投标主体替换结果插入核对批注', async () => {
  const result = await buildDocxResult({
    project_name: '批注测试项目',
    subject_replacement_comment_terms: ['湖南金盾信息评估中心有限公司'],
    outline: [{
      id: '1',
      title: '服务方案',
      content: '湖南金盾信息评估中心有限公司将按要求完成服务。',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  const commentsXml = readZipEntry(result.buffer, 'word/comments.xml');
  assert.match(documentXml, /<w:commentReference/);
  assert.match(commentsXml, /请核对代称替换是否正确/);
});

test('HTML 表格数字序号首行不会被误设为表头', async () => {
  const result = await buildDocxResult({
    project_name: '跨页表格测试',
    outline: [{
      id: '1',
      title: '系统范围',
      content: '<table><tr><td>1</td><td>互联网医院</td><td>三级</td></tr><tr><td>2</td><td>HIS系统</td><td>三级</td></tr></table>',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  const firstRow = documentXml.match(/<w:tr[\s\S]*?<\/w:tr>/)?.[0] || '';
  assert.match(firstRow, /互联网医院/);
  assert.doesNotMatch(firstRow, /<w:shd[^>]*w:fill="EEF5FF"/);
});

test('HTML 表格显式 th 仍使用表头样式', async () => {
  const result = await buildDocxResult({
    project_name: '显式表头测试',
    outline: [{
      id: '1',
      title: '系统范围',
      content: '<table><tr><th>序号</th><th>系统名称</th><th>系统等级</th></tr><tr><td>1</td><td>互联网医院</td><td>三级</td></tr></table>',
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  const firstRow = documentXml.match(/<w:tr[\s\S]*?<\/w:tr>/)?.[0] || '';
  assert.match(firstRow, /系统名称/);
  assert.match(firstRow, /<w:shd[^>]*w:fill="EEF5FF"/);
});

test('未设置导出样式时仍按目录节点编号输出标题层级', async () => {
  const result = await buildDocxResult({
    project_name: '目录编号测试',
    outline: [{
      id: '6',
      title: '服务方案',
      children: [{
        id: '6.1',
        title: '项目概况',
        children: [{ id: '6.1.2', title: '服务范围', content: '按招标文件要求执行。' }],
      }],
    }],
  });

  const documentXml = readZipEntry(result.buffer, 'word/document.xml');
  assert.match(documentXml, /6\s*服务方案/);
  assert.match(documentXml, /6\.1\s*项目概况/);
  assert.match(documentXml, /6\.1\.2\s*服务范围/);
});
