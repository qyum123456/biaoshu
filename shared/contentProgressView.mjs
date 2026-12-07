// 正文生成页进度：生成中按「本次走到第几节」，空闲时按已完成小节。不要混用两种口径。

export function displaySectionTitle(item, parents = []) {
  const rawTitle = String(item?.title || '').trim();
  const sourceNumber = String(item?.sourceNumber || '').trim();
  const title = (sourceNumber ? `${sourceNumber} ${rawTitle}` : rawTitle).trim() || '未命名章节';
  const parentTitle = [...(parents || [])]
    .map((parent) => String(parent?.title || '').trim())
    .filter(Boolean)
    .pop();
  if (parentTitle && parentTitle !== title) return `${parentTitle} · ${title}`;
  return title;
}

export function sectionProgressPercent(current, total) {
  const safeTotal = Number(total);
  const safeCurrent = Number(current);
  if (!Number.isFinite(safeTotal) || safeTotal <= 0) return 0;
  if (!Number.isFinite(safeCurrent) || safeCurrent <= 0) return 0;
  return Math.round((Math.min(safeCurrent, safeTotal) / safeTotal) * 100);
}

export function buildSectionTitleMap(items, parents = [], map = new Map()) {
  for (const item of items || []) {
    const id = String(item?.id || '').trim();
    if (id) map.set(id, displaySectionTitle(item, parents));
    if (item?.children?.length) buildSectionTitleMap(item.children, [...parents, item], map);
  }
  return map;
}

export function humanizeContentTaskLog(log, titleById) {
  let text = String(log || '');
  if (!text) return '';
  const entries = (titleById instanceof Map ? [...titleById.entries()] : Object.entries(titleById || {}))
    .filter(([id]) => String(id || '').trim())
    .sort((left, right) => right[0].length - left[0].length);
  for (const [id, title] of entries) {
    if (!text.includes(id)) continue;
    const label = `「${String(title || '').trim() || '未命名章节'}」`;
    text = text.split(id).join(label);
  }
  return text
    .replace(/「「([^」]+)」」/g, '「$1」')
    .replace(/「([^」]+)」\s+\1/g, '「$1」')
    .replace(/\s+「/g, '「')
    .replace(/」\s+/g, '」');
}

export function extractEvidenceStatus(log) {
  const text = String(log || '');
  const hit = text.match(/检索到\s*(\d+)\s*条依据(?:，其中知识库\s*(\d+)\s*条)?/);
  if (hit) {
    return {
      hitCount: Number(hit[1]),
      knowledgeCount: hit[2] != null ? Number(hit[2]) : undefined,
    };
  }
  if (/未检索到/.test(text) && /依据/.test(text)) return { hitCount: 0 };
  return null;
}

export function formatEvidenceClause(evidence) {
  if (!evidence) return '';
  if (!evidence.hitCount) return '未检索到可引用依据，将标「待补充」，不编造。';
  const knowledge = Number.isFinite(evidence.knowledgeCount)
    ? `，其中知识库 ${evidence.knowledgeCount} 条`
    : '';
  return `已检索到 ${evidence.hitCount} 条依据${knowledge}。`;
}

function phaseVerb(phase) {
  switch (String(phase || '')) {
    case 'planning':
      return '编排';
    case 'filling':
      return '填空';
    case 'writing':
    case 'generating':
      return '撰写';
    default:
      return '生成';
  }
}

function usesRunProgress(phase) {
  return ['planning', 'filling', 'writing', 'generating'].includes(String(phase || ''));
}

export function resolveContentProgressView(input = {}) {
  const visibleTotal = Number(input.visibleTotal) || 0;
  const completedVisible = Number(input.completedVisible) || 0;
  const inventoryCount = `${completedVisible}/${visibleTotal}`;
  const inventoryPercent = sectionProgressPercent(completedVisible, visibleTotal);
  const failed = Boolean(input.failed);
  const errorMessage = String(input.errorMessage || '').trim() || '正文生成任务失败';

  if (failed || !input.active || !usesRunProgress(input.phase)) {
    const allDone = visibleTotal > 0 && completedVisible >= visibleTotal;
    const notStarted = completedVisible <= 0;
    const wordsSuffix = input.totalWords != null ? `，正文 ${input.totalWords} 字` : '';
    let label = '已完成';
    let description = failed
      ? errorMessage
      : allDone
        ? `已完成 ${inventoryCount} 个小节${wordsSuffix}。`
        : '点击生成正文后，目录会实时显示每个小节状态。';
    if (!failed && notStarted && !input.incomplete) {
      label = visibleTotal ? '未开始' : '已完成';
    } else if (!failed && !allDone) {
      label = '未完成';
      description = String(input.stopMessage || '').trim() || (
        `未完成 ${inventoryCount} 个小节${wordsSuffix}。已按目录停在未完成章节，后面章节可能尚未开始。`
      );
    }
    return {
      mode: failed ? 'failed' : 'idle',
      label: failed ? '已完成' : label,
      count: inventoryCount,
      percent: inventoryPercent,
      description,
    };
  }

  const verb = phaseVerb(input.phase);
  const total = String(input.phase || '') === 'planning'
    ? (Number(input.planningTotal) || Number(input.runTotal) || 0)
    : (Number(input.runTotal) || 0);
  const writtenKnown = input.runCompleted != null && input.runCompleted !== '';
  const written = Number(input.runCompleted);
  const safeWritten = Number.isFinite(written) ? Math.max(0, written) : 0;
  const current = Boolean(input.paused) && writtenKnown
    ? safeWritten
    : String(input.phase || '') === 'planning' && input.runCurrent == null
      ? (Number(input.planningCompleted) || 0)
      : (writtenKnown && total > 0 && safeWritten < total)
        ? safeWritten
        : (Number(input.runCurrent) || safeWritten || 0);
  const log = humanizeContentTaskLog(input.latestLog || '', input.titleById || {});
  const quotedTitle = (log.match(/「([^」]+)」/) || [])[1] || '';
  const title = String(input.runCurrentTitle || '').trim() || quotedTitle;
  const count = total > 0 ? `${current}/${total}` : '进行中';
  const percent = sectionProgressPercent(current, total);
  const evidence = formatEvidenceClause(extractEvidenceStatus(log));
  const paused = Boolean(input.paused);
  let description;
  if (paused) {
    description = title
      ? `已暂停在「${title}」。本次${verb}进度 ${count}。`
      : `正文生成已暂停在${verb}阶段，进度 ${count}。`;
  } else if (title) {
    description = `正在${verb}「${title}」。${evidence}`.trim();
  } else {
    description = input.pausing
      ? `正在暂停${verb}，进度 ${count}。`
      : `正在${verb}，进度 ${count}。`;
  }

  return {
    mode: 'running',
    label: paused ? `已暂停（${verb}）` : `正在${verb}`,
    count,
    percent,
    description,
  };
}
