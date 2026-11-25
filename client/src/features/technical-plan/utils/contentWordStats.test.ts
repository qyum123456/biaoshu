import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countContentVisibleWords,
  formatWordControlTargetLabel,
  resolveDisplayWordCount,
  resolveWordControlTargets,
  sumExpandableLeafWords,
  sumVisibleOutlineWords,
  wordExpansionProgressPercent,
  wordsFromWan,
} from './contentWordStats';

test('正文计字与可见字符口径一致：计入中文、标点和拉丁字母数字，不含空白', () => {
  assert.equal(countContentVisibleWords('投标 方案，AB-01'), Array.from('投标方案，AB-01').length);
  assert.equal(countContentVisibleWords('  \n\t  '), 0);
  assert.ok(countContentVisibleWords('正文。') > countContentVisibleWords('正文'));
});

test('可见目录总字数等于各章展示字数加总，且不把父节点与子节重复计算', () => {
  const meta = new Map([
    ['bid-letter', { words: 626 }],
    ['price-list', { words: 376 }],
    ['price-detail', { words: 321 }],
    ['review', { words: 4557 }],
    ['review-a', { words: 2000 }],
    ['review-b', { words: 2557 }],
    ['qualification', { words: 6762 }],
    ['compliance', { words: 2262 }],
  ]);
  const visibleRoots = [
    { id: 'bid-letter' },
    { id: 'price-list' },
    { id: 'price-detail' },
    { id: 'review' },
    { id: 'qualification' },
    { id: 'compliance' },
  ];
  assert.equal(sumVisibleOutlineWords(visibleRoots, meta), 626 + 376 + 321 + 4557 + 6762 + 2262);
});

test('可扩写字数排除固定格式叶子，因此可以小于左侧各章展示加总', () => {
  const leaves = [
    { id: 'bid-letter', kind: 'fill' },
    { id: 'price-list', kind: 'fill' },
    { id: 'price-detail', kind: 'fill' },
    { id: 'review-a', kind: 'ai' },
    { id: 'review-b', kind: 'fill' },
    { id: 'expandable', kind: 'ai' },
  ];
  const meta = new Map([
    ['bid-letter', { words: 626 }],
    ['price-list', { words: 376 }],
    ['price-detail', { words: 321 }],
    ['review', { words: 4557 }],
    ['review-a', { words: 2000 }],
    ['review-b', { words: 2557 }],
    ['expandable', { words: 1507 }],
  ]);
  const visibleRoots = [
    { id: 'bid-letter' },
    { id: 'price-list' },
    { id: 'price-detail' },
    { id: 'review' },
    { id: 'expandable' },
  ];
  const displayed = sumVisibleOutlineWords(visibleRoots, meta);
  const expandable = sumExpandableLeafWords(leaves, meta, (item) => item.kind === 'fill');
  assert.equal(displayed, 626 + 376 + 321 + 4557 + 1507);
  assert.equal(expandable, 2000 + 1507);
  assert.ok(displayed > expandable);
  assert.notEqual(resolveDisplayWordCount(1507, expandable), displayed);
});

test('扩写用实时字数优先采用任务统计，占位 0 不覆盖本地可扩写合计', () => {
  assert.equal(resolveDisplayWordCount(undefined, 121), 121);
  assert.equal(resolveDisplayWordCount(0, 121), 121);
  assert.equal(resolveDisplayWordCount(1500, 121), 1500);
  assert.equal(resolveDisplayWordCount(0, 0), 0);
});

test('字数目标标签使用配置中的实际区间，没有配置时不显示', () => {
  assert.equal(wordsFromWan(3), 30000);
  assert.equal(wordsFromWan(4), 40000);
  assert.equal(formatWordControlTargetLabel(30000, 40000), '30000-40000');
  assert.equal(formatWordControlTargetLabel(30000, 0), '30000+');
  assert.equal(formatWordControlTargetLabel(0, 40000), '≤40000');
  assert.equal(formatWordControlTargetLabel(0, 0), null);
  assert.deepEqual(resolveWordControlTargets({ minWordsWan: 3, maxWordsWan: 4 }), { minimumWords: 30000, maximumWords: 40000 });
  assert.deepEqual(resolveWordControlTargets({
    statsMinimumWords: 0,
    statsMaximumWords: 0,
    snapshot: { minimumWords: 30000, maximumWords: 40000 },
    minWordsWan: 2,
    maxWordsWan: 3,
  }), { minimumWords: 30000, maximumWords: 40000 });
  assert.deepEqual(resolveWordControlTargets({
    statsMinimumWords: 28000,
    statsMaximumWords: 35000,
    minWordsWan: 3,
    maxWordsWan: 4,
  }), { minimumWords: 28000, maximumWords: 35000 });
});

test('扩写进度按最低字数比例计算，不会无依据地停在 5%', () => {
  assert.equal(wordExpansionProgressPercent(121, 30000), 0);
  assert.equal(wordExpansionProgressPercent(1500, 30000), 5);
  assert.equal(wordExpansionProgressPercent(15000, 30000), 50);
  assert.equal(wordExpansionProgressPercent(30000, 30000, true), 99);
  assert.equal(wordExpansionProgressPercent(30000, 30000, false), 100);
  assert.equal(wordExpansionProgressPercent(100, 0), 0);
});
