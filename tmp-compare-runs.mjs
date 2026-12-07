import { createRequire } from 'module';
import fs from 'fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();
const contentMod = await import(pathToFileURL(path.resolve('shared/bidAnalysisContent.mjs')).href);

function stats(label, raw) {
  const content = String(raw || '');
  const unwrapped = contentMod.unwrapBidAnalysisContent(content);
  const toolShaped = contentMod.isToolCallShapedBidAnalysisContent(content);
  const validated = contentMod.validateBidAnalysisStoredContent('fixedBidDocumentFormat', content);
  let parsed = null;
  try { parsed = contentMod.parseBidAnalysisJsonObject(content); } catch {}
  const parts = Array.isArray(parsed?.document_parts) ? parsed.document_parts : [];
  const attachments = Array.isArray(parsed?.attachments) ? parsed.attachments : [];
  return {
    label,
    bytes: Buffer.byteLength(content, 'utf8'),
    chars: content.length,
    unwrappedChars: unwrapped.length,
    toolShaped,
    startsWithEscape: content.trim().startsWith('<escape>'),
    includesFilesSearch: content.includes('/files/search') || content.includes('api_tool_source'),
    validatedOk: validated.ok,
    validatedReason: validated.reason || '',
    topKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed) : null,
    documentParts: parts.length,
    attachments: attachments.length,
  };
}

const snapPath = path.join(process.env.USERPROFILE, 'openbidkit-bid-analysis-fix/stored-items/fixedBidDocumentFormat.txt');
const snap = fs.readFileSync(snapPath, 'utf8');
const item = await prisma.technicalPlanBidItem.findFirst({
  where: { projectId: 29, itemId: 'fixedBidDocumentFormat' },
});
console.log('SNAPSHOT_13_56', JSON.stringify(stats('first-stored-13:56', snap), null, 2));
console.log('CURRENT_DB', JSON.stringify(stats('success-15:06', item.content), null, 2));

const summaryPath = path.join(process.env.USERPROFILE, 'openbidkit-bid-analysis-fix/stored-items/_summary.json');
if (fs.existsSync(summaryPath)) {
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  const list = Array.isArray(summary) ? summary : (summary.items || summary.rows || [summary]);
  const slim = (Array.isArray(list) ? list : Object.values(summary)).map((it) => {
    if (!it || typeof it !== 'object') return it;
    return {
      itemId: it.itemId || it.id,
      label: it.label,
      status: it.status,
      contentLen: it.contentLen ?? (it.content ? String(it.content).length : undefined),
      error: it.error ? String(it.error).slice(0, 120) : null,
      updatedAt: it.updatedAt,
    };
  });
  console.log('SUMMARY_KEYS', Array.isArray(summary) ? 'array' : Object.keys(summary));
  console.log('SUMMARY_SLIM', JSON.stringify(slim, null, 2).slice(0, 8000));
}

const runs = await prisma.aiDiagnosticRun.findMany({
  where: { projectId: 29 },
  orderBy: { startedAt: 'asc' },
  include: { attempts: true },
});
console.log('ALL_RUNS', JSON.stringify(runs.map((r) => ({
  traceId: r.traceId,
  taskId: r.taskId,
  status: r.status,
  stage: r.stage,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
  durationSec: r.finishedAt && r.startedAt ? Math.round((new Date(r.finishedAt) - new Date(r.startedAt))/1000) : null,
  model: r.model,
  requestMode: r.requestMode,
  errorCode: r.errorCode,
  errorMessage: r.errorMessage,
  metadata: r.metadata,
  attempts: r.attempts.map((a) => ({
    attemptNo: a.attemptNo,
    phase: a.phase,
    stage: a.stage,
    status: a.status,
    httpStatus: a.httpStatus,
    durationMs: a.durationMs,
    requestChars: a.requestChars,
    responseChars: a.responseChars,
    responseShape: a.responseShape,
    createdAt: a.createdAt,
  })),
})), null, 2));

await prisma.$disconnect();
