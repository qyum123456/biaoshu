import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTENT_RETRIEVAL_PREFETCH_AHEAD,
  createSectionRetrievalCache,
  resolveContentFillCurrentTitle,
  selectRetrievalPrefetchIndexes,
  selectRetrievalPrefetchTargets,
  shouldMarkContentSectionRunning,
} from './contentGenerationPrefetch';

test('填空队列只预取队头之后 1–2 节，不把整队打满', () => {
  assert.equal(CONTENT_RETRIEVAL_PREFETCH_AHEAD, 2);
  assert.deepEqual(selectRetrievalPrefetchIndexes(12, 0), [1, 2]);
  assert.deepEqual(selectRetrievalPrefetchIndexes(12, 9), [10, 11]);
  assert.deepEqual(selectRetrievalPrefetchIndexes(12, 10), [11]);
  assert.deepEqual(selectRetrievalPrefetchIndexes(12, 11), []);
  assert.deepEqual(selectRetrievalPrefetchIndexes(3, -1), [0, 1], '预热当前节时预取剩余队列队头附近 1–2 节');
  const targets = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(selectRetrievalPrefetchTargets(targets, 0), ['b', 'c']);
  assert.notEqual(selectRetrievalPrefetchIndexes(12, 0).length, 12);
  assert.ok(selectRetrievalPrefetchIndexes(12, 0).length <= 2);
});

test('检索结果按小节缓存，失败后允许重试，成功结果可复用', async () => {
  const cache = createSectionRetrievalCache<string>();
  let loads = 0;
  const first = cache.remember('s1', async () => {
    loads += 1;
    return 'evidence-1';
  });
  const concurrent = cache.remember('s1', async () => {
    loads += 1;
    return 'should-not-run';
  });
  assert.equal(await first, 'evidence-1');
  assert.equal(await concurrent, 'evidence-1');
  assert.equal(loads, 1);
  assert.equal(await cache.remember('s1', async () => 'again'), 'evidence-1');
  assert.equal(loads, 1);

  let failed = 0;
  await assert.rejects(() => cache.remember('s2', async () => {
    failed += 1;
    throw new Error('retrieval failed');
  }), /retrieval failed/);
  assert.equal(failed, 1);
  assert.equal(cache.has('s2'), false);
  assert.equal(await cache.remember('s2', async () => {
    failed += 1;
    return 'recovered';
  }), 'recovered');
  assert.equal(failed, 2);
});

test('只有真正进入填写的队头才标生成中，预取检索的节保持待生成', () => {
  assert.equal(shouldMarkContentSectionRunning({ isPrefetchOnly: true }), false);
  assert.equal(shouldMarkContentSectionRunning({ isPrefetchOnly: false }), true);
  assert.equal(shouldMarkContentSectionRunning({}), true);
});

test('正在填空标题取 Pi 队头，而不是最后入队的预取节', () => {
  const inFlight = new Map([
    ['7.1.2', '商务部分格式 · 7.1.2 商务评分标准索引表'],
    ['7.1.6', '商务部分格式 · 7.1.6 投标人基本信息表'],
  ]);
  assert.equal(
    resolveContentFillCurrentTitle({
      piHeadTitle: '商务部分格式 · 7.1.2 商务评分标准索引表',
      inFlightTitles: inFlight,
    }),
    '商务部分格式 · 7.1.2 商务评分标准索引表',
  );
  assert.equal(
    resolveContentFillCurrentTitle({ inFlightTitles: inFlight }),
    '商务部分格式 · 7.1.2 商务评分标准索引表',
  );
  assert.notEqual(
    resolveContentFillCurrentTitle({
      piHeadTitle: '商务部分格式 · 7.1.4 法定代表人资格证明书',
      inFlightTitles: inFlight,
    }),
    '商务部分格式 · 7.1.6 投标人基本信息表',
  );
});
