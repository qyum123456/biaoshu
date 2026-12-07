import { createRequire } from 'module';
import fs from 'fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();

const sh = (d) => {
  if (!d) return null;
  const t = new Date(d);
  const s = new Date(t.getTime() + 8*3600*1000);
  const p = (n) => String(n).padStart(2,'0');
  return `${s.getUTCFullYear()}-${p(s.getUTCMonth()+1)}-${p(s.getUTCDate())} ${p(s.getUTCHours())}:${p(s.getUTCMinutes())}:${p(s.getUTCSeconds())} Asia/Shanghai`;
};

const task = await prisma.technicalPlanTask.findFirst({
  where: { projectId: 29, type: 'bid-analysis' },
});
const item = await prisma.technicalPlanBidItem.findFirst({
  where: { projectId: 29, itemId: 'fixedBidDocumentFormat' },
});
const running = await prisma.technicalPlanTask.findMany({
  where: { status: { in: ['running','queued','pending'] } },
  take: 20,
});
const run = await prisma.aiDiagnosticRun.findUnique({
  where: { traceId: 'dd923e91-8f17-4471-835e-865f02ddcd6b' },
});
console.log(JSON.stringify({
  now: sh(new Date()),
  currentTask: {
    taskId: task.taskId,
    status: task.status,
    progress: task.progress,
    logs: task.logsJson,
    error: task.error,
    startedAt: sh(task.startedAt),
    updatedAt: sh(task.updatedAt),
    stats: task.statsJson,
  },
  currentItem: {
    status: item.status,
    error: item.error,
    contentLen: String(item.content||'').length,
    updatedAt: sh(item.updatedAt),
  },
  runningTasks: running.map((t) => ({
    projectId: t.projectId, type: t.type, taskId: t.taskId, status: t.status,
    startedAt: sh(t.startedAt), updatedAt: sh(t.updatedAt), logs: t.logsJson,
  })),
  laterDiag: run && {
    taskId: run.taskId, taskType: run.taskType, operation: run.operation,
    status: run.status, stage: run.stage, startedAt: sh(run.startedAt),
    finishedAt: sh(run.finishedAt), errorMessage: run.errorMessage,
  },
}, null, 2));
await prisma.$disconnect();
