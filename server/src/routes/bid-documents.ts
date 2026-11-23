import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { getProjectId, getUserId } from '../auth/middleware';
import { BidDocumentRepository, BidDocumentRepositoryError } from '../bid-document/repository';
import { PrismaBidDocumentStorage } from '../bid-document/prismaStorage';
import { inspectDocxTemplate } from '../bid-document/docxCompiler';
import { compileBidDocumentTemplate } from '../bid-document/compile';
import { createTechnicalPlanStore } from '../technical-plan/store';

interface BidDocumentRouteOptions extends FastifyPluginOptions {
  repository?: BidDocumentRepository;
  readTemplateSource?: (projectId: number, sourceId: string) => Promise<Buffer | null>;
}

function objectBody(request: FastifyRequest): Record<string, unknown> | null {
  const body = request.body;
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
}

function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || 'bid.docx';
  const encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, '%2A');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function sendRepositoryError(reply: FastifyReply, error: unknown) {
  if (!(error instanceof BidDocumentRepositoryError)) throw error;
  const status = error.code === 'not_found' ? 404
    : error.code === 'invalid_ir' ? 422
      : error.code === 'version_conflict' || error.code === 'invalid_transition' || error.code === 'already_exists' ? 409
        : 400;
  return reply.code(status).send({ error: error.message, code: error.code, issues: error.issues });
}

export async function bidDocumentRoutes(app: FastifyInstance, options: BidDocumentRouteOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  const repository = options.repository ?? new BidDocumentRepository(new PrismaBidDocumentStorage(prisma));
  const technicalPlanStore = createTechnicalPlanStore(prisma);
  const readTemplateSource = options.readTemplateSource || ((projectId, sourceId) => technicalPlanStore.readTenderSourceDocx(projectId, sourceId));

  async function readTemplate(projectId: number, documentId: string, requestedSourceId?: string) {
    const version = await repository.getCurrent(projectId, documentId);
    const sources = (version.snapshot.provenance.sourceFiles || []).filter(item => item.sourceId && item.sourceFileHash);
    const sourceId = requestedSourceId || version.snapshot.provenance.templateScope?.sourceId;
    const source = sourceId
      ? sources.find(item => item.sourceId === sourceId)
      : sources.length === 1 ? sources[0] : undefined;
    if (!source && sources.length > 1 && !sourceId) throw new Error('该招标文件包含多个原始 Word，请先选择作为投标文件格式的文件');
    if (!source) throw new Error('当前结构没有对应的原始 DOCX 文件，请重新上传 Word 招标文件后提取');
    const buffer = await readTemplateSource(projectId, source.sourceId);
    if (!buffer) throw new Error('原始 DOCX 文件缺失或哈希校验失败，请重新上传后提取');
    return { version, source, buffer };
  }

  app.get('/bid-documents', async request => repository.list(getProjectId(request)));

  app.post('/bid-documents', async (request, reply) => {
    const body = objectBody(request);
    if (!body || !('ir' in body)) return reply.code(400).send({ error: 'Request body must contain ir', code: 'invalid_request' });
    try {
      const version = await repository.createDraft({ projectId: getProjectId(request), createdBy: getUserId(request), ir: body.ir });
      return reply.code(201).send(version);
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });

  app.get('/bid-documents/:documentId', async (request, reply) => {
    const { documentId } = request.params as { documentId: string };
    try {
      return await repository.getCurrent(getProjectId(request), documentId);
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });

  app.get('/bid-documents/:documentId/template-anchors', async (request, reply) => {
    const { documentId } = request.params as { documentId: string };
    try {
      const query = request.query as { sourceId?: string };
      const { buffer, source } = await readTemplate(getProjectId(request), documentId, query.sourceId);
      return { ...inspectDocxTemplate(buffer), sourceId: source.sourceId, fileName: source.fileName };
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : String(error), code: 'template_inspection_failed' });
    }
  });

  app.post('/bid-documents/:documentId/compile', async (request, reply) => {
    const { documentId } = request.params as { documentId: string };
    try {
      const { version, buffer: sourceFile } = await readTemplate(getProjectId(request), documentId);
      if (!['draft', 'pending_review', 'confirmed'].includes(version.status) || !['draft', 'pending_review', 'confirmed'].includes(version.snapshot.status)) {
        return reply.code(409).send({ error: '当前投标文件结构状态不支持导出。', code: 'template_not_exportable' });
      }
      const body = objectBody(request) || {};
      const result = compileBidDocumentTemplate({ ir: version.snapshot, sourceFile, outline: body.outline });
      const missingFields = version.snapshot.fields
        .filter(field => field.required && field.dataType !== 'signature' && field.dataType !== 'seal' && !String(field.value ?? '').trim())
        .map(field => field.label);
      const projectName = String(version.snapshot.metadata.projectName || version.snapshot.metadata.tenderTitle || '投标文件')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 100) || '投标文件';
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        .header('Content-Disposition', contentDisposition(`${projectName}-投标文件.docx`))
        .header('X-Bid-Document-Version', String(version.version))
        .header('X-Filled-Anchor-Count', String(result.filledCount))
        .header('X-Missing-Field-Count', String(missingFields.length))
        .header('X-Missing-Fields', encodeURIComponent(missingFields.join('、')))
        .send(result.buffer);
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : String(error), code: 'template_compile_failed' });
    }
  });

  app.get('/bid-documents/:documentId/versions', async (request, reply) => {
    const { documentId } = request.params as { documentId: string };
    try {
      return await repository.listVersions(getProjectId(request), documentId);
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });

  app.put('/bid-documents/:documentId', async (request, reply) => {
    const { documentId } = request.params as { documentId: string };
    const body = objectBody(request);
    if (!body || !Number.isInteger(body.expectedVersion) || !('ir' in body)) {
      return reply.code(400).send({ error: 'Request body must contain expectedVersion and ir', code: 'invalid_request' });
    }
    try {
      return await repository.saveDraft(getProjectId(request), documentId, body.expectedVersion as number, body.ir, getUserId(request));
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });

  app.post('/bid-documents/:documentId/confirm', async (request, reply) => {
    const { documentId } = request.params as { documentId: string };
    const body = objectBody(request);
    if (!body || !Number.isInteger(body.expectedVersion)) {
      return reply.code(400).send({ error: 'Request body must contain expectedVersion', code: 'invalid_request' });
    }
    try {
      return await repository.confirm(getProjectId(request), documentId, body.expectedVersion as number, getUserId(request));
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });
}

