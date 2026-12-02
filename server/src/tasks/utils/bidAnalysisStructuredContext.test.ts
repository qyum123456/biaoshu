import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBidAnalysisStructuredContext } from './bidAnalysisStructuredContext';

test('确认项附录优先使用已抽出的格式树和要求、评分摘录', () => {
  const text = buildBidAnalysisStructuredContext({
    extract: {
      officialFormatTree: [
        { title: '商务部分格式', children: [{ title: '投标函' }] },
        { title: '技术部分格式', children: [{ title: '技术方案' }] },
      ],
      requirements: [
        { kind: 'tech-spec', title: '完成时限', sourceHeading: '4.2 商务要求', quote: '2025年11月30日前完成系统交付及试运行。' },
      ],
      chunks: [
        { kind: '评分', heading: '技术评分标准', quote: '技术方案评分 40 分。' },
      ],
    },
  });
  assert.match(text, /已锁定的投标文件格式树/);
  assert.match(text, /投标函/);
  assert.match(text, /2025年11月30日前完成系统交付及试运行/);
  assert.match(text, /技术方案评分 40 分/);
});

test('没有抽出文件时返回空串，不阻断仍走 Markdown 的确认项', () => {
  assert.equal(buildBidAnalysisStructuredContext({}), '');
});

test('没有 extract 但有索引时，用格式树和分块摘录', () => {
  const text = buildBidAnalysisStructuredContext({
    index: {
      officialFormat: { locked: true, tree: [{ title: '商务部分格式', children: [{ title: '声明函' }] }] },
      blocks: [{ heading_path: ['装备采购招标文件', '4 技术要求'], text: '关键技术指标前标记★。' }],
    },
  });
  assert.match(text, /声明函/);
  assert.match(text, /关键技术指标前标记/);
});
