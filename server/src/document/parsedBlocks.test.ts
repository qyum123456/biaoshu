import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMarkdownBlocks } from './parsedBlocks';
import { classifySourceRole } from './sourceRoles';

test('parses MinerU markdown into heading and table evidence blocks', () => {
  const blocks = parseMarkdownBlocks('# 投标文件格式\n\n| 序号 | 内容 |\n| --- | --- |\n| 1 | 响应 |', 's1');
  assert.equal(blocks[0].blockType, 'heading');
  assert.equal(blocks[1].blockType, 'table');
  assert.deepEqual(blocks[1].table?.headers, ['序号', '内容']);
  assert.deepEqual(blocks[1].headingPath, ['投标文件格式']);
});

test('classifies source roles dynamically from semantic evidence', () => {
  assert.equal(classifySourceRole(['第三章', '评标标准'], '技术评分'), 'evaluation_rule');
  assert.equal(classifySourceRole(['附件'], '投标文件格式'), 'fixed_output_template');
  assert.equal(classifySourceRole(['技术要求'], '服务器参数'), 'technical_requirement');
});
