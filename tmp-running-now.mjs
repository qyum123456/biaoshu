import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();
const now = new Date();
const sh = (d) => {
  if (!d) return null;
  const t = new Date(d);
  const s = new Date(t.getTime() + 8*3600*1000);
  const p = (n) => String(n).padStart(2,'0');
  const ageMin = Math.round((now - t)/6000)/10;
  return `${s.getUTCFullYear()}-${p(s.getUTCMonth()+1)}-${p(s.getUTCDate())} ${p(s.getUTCHours())}:${p(s.getUTCMinutes())}:${p(s.getUTCSeconds())} Asia/Shanghai (已 ${ageMin} 分钟)`;
};

const runningTasks = await prisma.technicalPlanTask.findMany({
  where: { status: { in: ['running', 'queued', 'pending', 'cancelling'] } },
  orderBy: { startedAt: 'desc' },
  take: 30,
});
console.log('RUNNING_TASKS', runningTasks.map((t) => ({
  projectId: t.projectId,
  type: t.type,
  taskId: t.taskId || t.id,
  status: t.status,
  progress: t.progress,
  logs: t.logsJson,
  error: t.error,
  startedAt: sh(t.startedAt),
  updatedAt: sh(t.updatedAt),
})));

const latest = await prisma.technicalPlanTask.findFirst({
  where: { projectId: 29, type: 'bid-analysis' },
  orderBy: { startedAt: 'desc' },
});
console.log('LATEST_29', {
  taskId: latest?.taskId || latest?.id,
  status: latest?.status,
  progress: latest?.progress,
  logs: latest?.logsJson,
  error: latest?.error,
  startedAt: sh(latest?.startedAt),
  updatedAt: sh(latest?.updatedAt),
});

const item = await prisma.technicalPlanBidItem.findFirst({
  where: { itemId: 'fixedBidDocumentFormat', projectId: 29 },
});
console.log('ITEM', {
  status: item?.status,
  error: item?.error,
  contentLen: item?.content ? String(item.content).length : 0,
  updatedAt: sh(item?.updatedAt),
  taskId: item?.taskId,
});

const run = await prisma.aiDiagnosticRun.findUnique({
  where: { traceId: '532f0134-74a0-4247-8373-b64f991dcb9f' },
  include: { attempts: true },
});
console.log('DIAG', {
  status: run?.status,
  stage: run?.stage,
  errorCode: run?.errorCode,
  errorMessage: run?.errorMessage,
  startedAt: sh(run?.startedAt),
  finishedAt: sh(run?.finishedAt),
  attempts: run?.attempts?.length || 0,
});

await prisma.$disconnect();
