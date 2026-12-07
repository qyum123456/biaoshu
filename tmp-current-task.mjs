import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();

const now = new Date();
const fmt = (d) => {
  if (!d) return null;
  const t = new Date(d);
  const sh = new Date(t.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const s = `${sh.getUTCFullYear()}-${pad(sh.getUTCMonth()+1)}-${pad(sh.getUTCDate())} ${pad(sh.getUTCHours())}:${pad(sh.getUTCMinutes())}:${pad(sh.getUTCSeconds())}`;
  const ms = now - t;
  return { iso: t.toISOString(), shanghai: s + ' Asia/Shanghai', ageMs: ms, ageMin: Math.round(ms / 6000) / 10 };
};

function slimItem(it) {
  const content = it.content == null ? '' : String(it.content);
  return {
    id: it.id,
    itemId: it.itemId ?? it.taskId ?? it.key ?? it.code,
    label: it.label ?? it.title ?? it.name,
    status: it.status,
    progress: it.progress,
    error: it.error,
    contentLen: content.length,
    contentHead: content.slice(0, 80).replace(/\s+/g, ' '),
    startedAt: fmt(it.startedAt),
    updatedAt: fmt(it.updatedAt),
    finishedAt: fmt(it.finishedAt),
    taskId: it.taskId,
  };
}

try {
  const tasks = await prisma.technicalPlanTask.findMany({
    where: { projectId: 29, type: 'bid-analysis' },
    orderBy: { startedAt: 'desc' },
    take: 8,
  });
  console.log('TASKS', JSON.stringify(tasks.map((t) => {
    const { result, payload, input, output, config, ...rest } = t;
    return {
      ...rest,
      startedAtFmt: fmt(t.startedAt),
      updatedAtFmt: fmt(t.updatedAt),
      finishedAtFmt: fmt(t.finishedAt),
      error: t.error,
      resultType: typeof result,
      resultKeys: result && typeof result === 'object' ? Object.keys(result) : null,
    };
  }), null, 2));

  const latest = tasks[0];
  if (latest) {
    const items = await prisma.technicalPlanBidItem.findMany({
      where: { OR: [{ taskId: latest.id }, { projectId: 29 }] },
      orderBy: { updatedAt: 'desc' },
    }).catch((e) => ({ _error: String(e.message) }));
    if (Array.isArray(items)) {
      console.log('ITEMS_COUNT', items.length);
      const interesting = items.filter((it) => {
        const id = String(it.itemId || it.taskId || it.key || it.code || '');
        const label = String(it.label || it.title || it.name || '');
        return /fixedBid|格式|format/i.test(id + label) || it.status === 'running' || it.status === 'error';
      });
      console.log('INTERESTING_ITEMS', JSON.stringify(interesting.map(slimItem), null, 2));
      const statusCounts = {};
      for (const it of items) statusCounts[it.status] = (statusCounts[it.status] || 0) + 1;
      console.log('STATUS_COUNTS', statusCounts);
    } else {
      console.log('ITEM_QUERY_ERROR', items);
    }
  }

  const runs = await prisma.aiDiagnosticRun.findMany({
    where: { projectId: 29 },
    orderBy: { startedAt: 'desc' },
    take: 10,
    include: { attempts: { orderBy: { attemptNo: 'asc' }, take: 20 } },
  });
  console.log('DIAG_RUNS', JSON.stringify(runs.map((r) => ({
    traceId: r.traceId,
    taskId: r.taskId,
    taskType: r.taskType,
    operation: r.operation,
    status: r.status,
    stage: r.stage,
    errorCode: r.errorCode,
    errorMessage: r.errorMessage,
    model: r.model,
    requestMode: r.requestMode,
    startedAt: fmt(r.startedAt),
    finishedAt: fmt(r.finishedAt),
    attemptCount: r.attempts?.length || 0,
    attempts: (r.attempts || []).map((a) => ({
      attemptNo: a.attemptNo,
      phase: a.phase,
      stage: a.stage,
      status: a.status,
      httpStatus: a.httpStatus,
      durationMs: a.durationMs,
      requestChars: a.requestChars,
      responseChars: a.responseChars,
      createdAt: fmt(a.createdAt),
    })),
  })), null, 2));
} catch (e) {
  console.error('QUERY_FAILED', e.name, e.message);
  // list model names if schema mismatch
  console.log('prisma keys', Object.keys(prisma).filter((k) => !k.startsWith('$' ) && !k.startsWith('_')));
}
await prisma.$disconnect();
