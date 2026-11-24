import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getProjectId } from '../auth/middleware';
import { loadSavedInstructionalArtifact } from '../bid-document/instructionalSlotProjectService';

export async function registerInstructionalSlotRoutes(app: FastifyInstance): Promise<void> {
  app.get('/export/instructional-slots', async (req: FastifyRequest, reply: FastifyReply) => {
    const projectId = Number(getProjectId(req));
    const artifact = await loadSavedInstructionalArtifact(projectId);
    if (!artifact) return reply.code(404).send({ ok: false, error: '尚未在正文生成中判断填写要求槽位', code: 'not_found' });
    return {
      ok: true,
      ...artifact,
      filledCount: artifact.fills.length,
      pendingCount: artifact.grounded.filter((item) => item.status === 'insufficient_evidence').length,
    };
  });
}
