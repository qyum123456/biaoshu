import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();
const tasks = await prisma.technicalPlanTask.findMany({ where: { projectId: 29 }, orderBy: { updatedAt: 'desc' } });
for (const t of tasks) {
  console.log(JSON.stringify({
    type: t.type, taskId: t.taskId, status: t.status, progress: t.progress,
    error: t.error, startedAt: t.startedAt, updatedAt: t.updatedAt,
    logs: t.logsJson, stats: t.statsJson,
  }, null, 2));
}
const item = await prisma.technicalPlanBidItem.findUnique({ where: { projectId_itemId: { projectId: 29, itemId: 'fixedBidDocumentFormat' } } });
console.log('item', JSON.stringify({ status: item?.status, len: String(item?.content||'').length, error: item?.error, updatedAt: item?.updatedAt }));
// maybe more tables hold AI errors
const tables = await prisma.$queryRawUnsafe("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY 1");
console.log('tables', tables.map(t => t.tablename).join(','));
await prisma.$disconnect();
