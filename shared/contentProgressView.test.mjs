import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSectionTitleMap,
  displaySectionTitle,
  formatEvidenceClause,
  humanizeContentTaskLog,
  resolveContentProgressView,
  sectionProgressPercent,
} from './contentProgressView.mjs';

test('1/21 的填充比例约为 1/21，21/21 为满，0/21 为空', () => {
  assert.equal(sectionProgressPercent(0, 21), 0);
  assert.equal(sectionProgressPercent(1, 21), Math.round((1 / 21) * 100));
  assert.ok(sectionProgressPercent(1, 21) >= 4 && sectionProgressPercent(1, 21) <= 6);
  assert.notEqual(sectionProgressPercent(1, 21), 100);
  assert.equal(sectionProgressPercent(21, 21), 100);
  assert.equal(sectionProgressPercent(0, 0), 0);
});

test('生成中按本次走到第几节展示，不把历史已填节数混进进度条', () => {
  const view = resolveContentProgressView({
    active: true,
    phase: 'filling',
    runCurrent: 1,
    runTotal: 21,
    runCurrentTitle: '商务文件 · 投标人名称',
    completedVisible: 18,
    visibleTotal: 21,
    latestLog: '已为 format-part-5-field-3 检索到 38 条依据，其中知识库 8 条。',
    titleById: { 'format-part-5-field-3': '商务文件 · 投标人名称' },
  });
  assert.equal(view.mode, 'running');
  assert.equal(view.label, '正在填空');
  assert.equal(view.count, '1/21');
  assert.equal(view.percent, Math.round((1 / 21) * 100));
  assert.match(view.description, /正在填空「商务文件 · 投标人名称」/);
  assert.match(view.description, /已检索到 38 条依据，其中知识库 8 条/);
  assert.equal(view.description.includes('format-part-5-field-3'), false);
});

test('空闲时按已完成小节展示，条宽与数字同一口径', () => {
  const empty = resolveContentProgressView({
    active: false,
    completedVisible: 0,
    visibleTotal: 21,
  });
  assert.equal(empty.mode, 'idle');
  assert.equal(empty.label, '未开始');
  assert.equal(empty.count, '0/21');
  assert.equal(empty.percent, 0);

  const partial = resolveContentProgressView({
    active: false,
    completedVisible: 1,
    visibleTotal: 21,
    totalWords: 320,
  });
  assert.equal(partial.label, '未完成');
  assert.equal(partial.count, '1/21');
  assert.equal(partial.percent, Math.round((1 / 21) * 100));
  assert.match(partial.description, /未完成 1\/21 个小节，正文 320 字/);
  assert.match(partial.description, /后面章节可能尚未开始/);

  const stopped = resolveContentProgressView({
    active: false,
    incomplete: true,
    completedVisible: 8,
    visibleTotal: 33,
    totalWords: 4053,
  });
  assert.equal(stopped.label, '未完成');
  assert.equal(stopped.count, '8/33');
  assert.match(stopped.description, /未完成 8\/33 个小节/);

  const full = resolveContentProgressView({
    active: false,
    completedVisible: 21,
    visibleTotal: 21,
    totalWords: 8000,
  });
  assert.equal(full.count, '21/21');
  assert.equal(full.percent, 100);
});

test('侧栏状态用可读标题，不把内部小节编号当主语', () => {
  const titled = displaySectionTitle(
    { id: 'format-part-5-field-3', title: '投标人名称' },
    [{ title: '商务文件' }],
  );
  assert.equal(titled, '商务文件 · 投标人名称');
  assert.equal(titled.includes('format-part-5-field-3'), false);

  const map = buildSectionTitleMap([
    {
      id: 'format-part-5',
      title: '商务文件',
      children: [{ id: 'format-part-5-field-3', title: '投标人名称', hiddenFromOutline: true }],
    },
  ]);
  const humanized = humanizeContentTaskLog(
    '已为 format-part-5-field-3 检索到 38 条依据，其中知识库 8 条。',
    map,
  );
  assert.match(humanized, /已为「商务文件 · 投标人名称」检索到 38 条依据/);
  assert.equal(humanized.includes('format-part-5-field-3'), false);
  assert.match(formatEvidenceClause({ hitCount: 38, knowledgeCount: 8 }), /已检索到 38 条依据，其中知识库 8 条/);
});

test('生成中若还没有本次任务计数，不回退成历史已填节数，也不展示内部编号', () => {
  const view = resolveContentProgressView({
    phase: 'filling',
    active: true,
    completedVisible: 18,
    visibleTotal: 21,
    latestLog: '已为 format-part-5-field-3 检索到 38 条依据，其中知识库 8 条。',
    titleById: { 'format-part-5-field-3': '法定代表人授权委托书 · 委托期限' },
  });
  assert.equal(view.mode, 'running');
  assert.equal(view.label, '正在填空');
  assert.equal(view.count, '进行中');
  assert.equal(view.percent, 0);
  assert.match(view.description, /正在填空「法定代表人授权委托书 · 委托期限」/);
  assert.match(view.description, /已检索到 38 条依据，其中知识库 8 条/);
  assert.doesNotMatch(view.description, /format-part-5-field-3/);
  assert.doesNotMatch(view.count, /18/);
});

test('暂停后撰写进度按已写完节数计算，不把未成功节算进去，也不展示内部编号', () => {
  const view = resolveContentProgressView({
    active: true,
    paused: true,
    phase: 'writing',
    runCurrent: 16,
    runCompleted: 15,
    runTotal: 21,
    runCurrentTitle: '服务14',
    completedVisible: 15,
    visibleTotal: 21,
    latestLog: '开始生成：「服务14」',
  });
  assert.equal(view.mode, 'running');
  assert.equal(view.label, '已暂停（撰写）');
  assert.equal(view.count, '15/21');
  assert.equal(view.percent, Math.round((15 / 21) * 100));
  assert.match(view.description, /服务14/);
  assert.doesNotMatch(view.description, /format-part-/);
  assert.doesNotMatch(view.count, /16/);
});

test('最后一节尚未写完时不得显示满格，标题仍指向正在进行的小节', () => {
  const view = resolveContentProgressView({
    active: true,
    phase: 'filling',
    runCurrent: 52,
    runCompleted: 51,
    runTotal: 52,
    runCurrentTitle: '附件 · 附件五 关于符合本国产品标准的声明函',
    completedVisible: 12,
    visibleTotal: 13,
  });
  assert.equal(view.mode, 'running');
  assert.equal(view.label, '正在填空');
  assert.equal(view.count, '51/52');
  assert.equal(view.percent, Math.round((51 / 52) * 100));
  assert.notEqual(view.percent, 100);
  assert.notEqual(view.count, '52/52');
  assert.match(view.description, /正在填空「附件 · 附件五 关于符合本国产品标准的声明函」/);
});

test('全部写完后才显示满格，空闲时按可见已完成小节', () => {
  const runningDone = resolveContentProgressView({
    active: true,
    phase: 'filling',
    runCurrent: 52,
    runCompleted: 52,
    runTotal: 52,
    runCurrentTitle: '附件 · 附件五 关于符合本国产品标准的声明函',
    completedVisible: 13,
    visibleTotal: 13,
  });
  assert.equal(runningDone.count, '52/52');
  assert.equal(runningDone.percent, 100);

  const idle = resolveContentProgressView({
    active: false,
    phase: 'done',
    runCurrent: 52,
    runCompleted: 52,
    runTotal: 52,
    completedVisible: 13,
    visibleTotal: 13,
    totalWords: 1889,
  });
  assert.equal(idle.mode, 'idle');
  assert.equal(idle.count, '13/13');
  assert.equal(idle.percent, 100);
  assert.match(idle.description, /已完成 13\/13 个小节/);
});
