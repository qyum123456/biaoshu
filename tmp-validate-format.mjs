import { createRequire } from 'module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('./server/node_modules/@prisma/client/default.js');
const prisma = new PrismaClient();
const contentMod = await import(pathToFileURL(path.resolve('shared/bidAnalysisContent.mjs')).href);

const item = await prisma.technicalPlanBidItem.findFirst({
  where: { itemId: 'fixedBidDocumentFormat', projectId: 29 },
});
const content = String(item?.content || '');
const names = Object.keys(contentMod);
const unwrapped = (contentMod.unwrapBidAnalysisContent || contentMod.unwrapBidAnalysisEscapedContent || ((x) => x))(content);
const toolFn = contentMod.isToolCallShapedBidAnalysisContent;
const parseFn = contentMod.parseBidAnalysisJsonObject || contentMod.tryParseBidAnalysisJsonObject;
const toolShaped = toolFn ? toolFn(content) || toolFn(unwrapped) : null;
let parsed = null;
let parseError = null;
try {
  parsed = parseFn ? parseFn(content) || parseFn(unwrapped) : JSON.parse(unwrapped || content);
} catch (e) {
  parseError = e.message;
}
if (parsed && typeof parsed === 'object' && parsed.json) parsed = parsed.json || parsed;
const parts = Array.isArray(parsed?.document_parts) ? parsed.document_parts : [];
const attachments = Array.isArray(parsed?.attachments) ? parsed.attachments : [];
console.log(JSON.stringify({
  exported: names,
  status: item.status,
  error: item.error,
  contentLen: content.length,
  startsWithEscape: content.trim().startsWith('<escape>'),
  includesFilesSearch: content.includes('/files/search') || content.includes('api_tool_source'),
  toolShaped,
  parseError,
  parsedType: parsed && typeof parsed,
  topKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 20) : null,
  title: parsed?.document_format_title || parsed?.title || null,
  documentParts: parts.length,
  partTitles: parts.slice(0, 8).map((p) => `${p?.order ?? ''}:${String(p?.title || '').slice(0, 40)}`),
  attachments: attachments.length,
  partsWithFieldsOrTables: parts.filter((p) => (p?.fields && p.fields.length) || (p?.tables && p.tables.length)).length,
}, null, 2));
await prisma.$disconnect();
