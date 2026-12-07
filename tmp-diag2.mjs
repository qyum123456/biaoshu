import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();

const run = await prisma.aiDiagnosticRun.findUnique({
  where: { traceId: '4153edf9-eab3-4599-8f97-0e29b927383f' },
  include: { attempts: { orderBy: { attemptNo: 'asc' } } },
});
console.log('run found', !!run);
if (run) {
  const { attempts, ...safeRun } = run;
  console.log('RUN', JSON.stringify(safeRun, null, 2));
  console.log('attempts', attempts.length);
  for (const a of attempts) {
    console.log('--- attempt ---');
    console.log(JSON.stringify({
      id: a.id,
      attemptNo: a.attemptNo,
      phase: a.phase,
      stage: a.stage,
      status: a.status,
      httpStatus: a.httpStatus,
      durationMs: a.durationMs,
      requestChars: a.requestChars,
      responseChars: a.responseChars,
      responseHash: a.responseHash,
      responseShape: a.responseShape,
      issues: a.issues,
      requestMeta: a.requestMeta,
      responseFile: a.responseFile,
      createdAt: a.createdAt,
    }, null, 2));
  }
  fs.writeFileSync(process.env.USERPROFILE + '/openbidkit-bid-analysis-fix/diag-run.json', JSON.stringify(run, null, 2));
}

const ridHits = await prisma.$queryRawUnsafe(`
  SELECT r."traceId", r."taskType", r."operation", r.status, r."errorCode", r."errorMessage", r."startedAt",
         a."attemptNo", a.phase, a.stage, a.status as attempt_status, a."httpStatus", a."durationMs", a."requestMeta", a.issues
  FROM ai_diagnostic_runs r
  LEFT JOIN ai_diagnostic_attempts a ON a."traceId" = r."traceId"
  WHERE COALESCE(r."errorMessage",'') ILIKE '%888a6d67%'
     OR CAST(r.metadata AS text) ILIKE '%888a6d67%'
     OR CAST(a."requestMeta" AS text) ILIKE '%888a6d67%'
     OR CAST(a.issues AS text) ILIKE '%888a6d67%'
     OR CAST(a."responseShape" AS text) ILIKE '%888a6d67%'
  ORDER BY r."startedAt" DESC
  LIMIT 20
`);
console.log('ridHits', JSON.stringify(ridHits, null, 2).slice(0, 8000));

const recent = await prisma.aiDiagnosticRun.findMany({
  where: { projectId: 29 },
  orderBy: { startedAt: 'desc' },
  take: 15,
  select: { traceId: true, operation: true, status: true, errorCode: true, errorMessage: true, startedAt: true, finishedAt: true, requestMode: true, model: true, taskType: true },
});
console.log('recent runs', JSON.stringify(recent, null, 2));

await prisma.$disconnect();
