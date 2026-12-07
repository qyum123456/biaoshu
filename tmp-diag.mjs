import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();

const runs = await prisma.aiDiagnosticRun.findMany({
  where: {
    OR: [
      { traceId: '4153edf9-eab3-4599-8f97-0e29b927383f' },
      { id: '4153edf9-eab3-4599-8f97-0e29b927383f' },
    ],
  },
});
console.log('runs by trace', runs.length);

const allCols = await prisma.$queryRawUnsafe(`
  SELECT column_name, data_type FROM information_schema.columns
  WHERE table_name IN ('ai_diagnostic_runs','ai_diagnostic_attempts')
  ORDER BY table_name, ordinal_position
`);
console.log('cols', JSON.stringify(allCols, null, 2));

const byRid = await prisma.$queryRawUnsafe(`
  SELECT * FROM ai_diagnostic_attempts
  WHERE CAST(request_payload AS text) ILIKE '%888a6d67b2679e7c77e9948bcb34dd09%'
     OR CAST(response_payload AS text) ILIKE '%888a6d67b2679e7c77e9948bcb34dd09%'
     OR CAST(error_message AS text) ILIKE '%888a6d67%'
     OR CAST(meta AS text) ILIKE '%888a6d67%'
  LIMIT 20
`).catch(async (e) => {
  console.log('attempt search failed, listing columns issue?', e.message);
  return null;
});
if (byRid) console.log('attempts by rid', JSON.stringify(byRid, null, 2).slice(0, 5000));

await prisma.$disconnect();
