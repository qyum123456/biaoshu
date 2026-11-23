import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const tasks = await prisma.technicalPlanTask.findMany({
  where: { type: 'outline-generation' },
  orderBy: { updatedAt: 'desc' },
});
for (const task of tasks) {
  const logs = Array.isArray(task.logsJson) ? task.logsJson.map((item) => String(item)) : [];
  console.log(JSON.stringify({
    projectId: task.projectId,
    status: task.status,
    progress: task.progress,
    error: task.error,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    lastLogs: logs.slice(-25),
  }, null, 2));
}
await prisma.$disconnect();
