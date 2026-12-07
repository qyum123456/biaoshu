import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();
const sh = (d) => {
  if (!d) return null;
  const t = new Date(d);
  const s = new Date(t.getTime() + 8*3600*1000);
  const p = (n) => String(n).padStart(2,'0');
  return `${s.getUTCFullYear()}-${p(s.getUTCMonth()+1)}-${p(s.getUTCDate())} ${p(s.getUTCHours())}:${p(s.getUTCMinutes())}:${p(s.getUTCSeconds())}`;
};
const items = await prisma.technicalPlanBidItem.findMany({
  where: { projectId: 29 },
  orderBy: { sortOrder: 'asc' },
});
const task = await prisma.technicalPlanTask.findFirst({ where: { projectId: 29, type: 'bid-analysis' } });
console.log('TASK', task.status, task.progress, sh(task.startedAt), sh(task.updatedAt), JSON.stringify(task.logsJson));
console.log('ITEMS');
for (const it of items) {
  console.log(JSON.stringify({
    itemId: it.itemId,
    label: it.label,
    status: it.status,
    contentLen: String(it.content||'').length,
    error: it.error ? String(it.error).slice(0, 80) : null,
    updatedAt: sh(it.updatedAt),
  }));
}
await prisma.$disconnect();
