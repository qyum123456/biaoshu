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
const validated = contentMod.validateBidAnalysisStoredContent('fixedBidDocumentFormat', content);
const hasValid = contentMod.hasValidBidAnalysisTaskContent('fixedBidDocumentFormat', content, 'success');
console.log(JSON.stringify({ validated, hasValid, status: item.status }, null, 2));
await prisma.$disconnect();
