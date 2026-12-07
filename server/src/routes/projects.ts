// 项目路由（受保护、非项目作用域——管理项目本身，不走 requireProject）。
// 对标 92：项目为中心。仪表盘消费 list/stats；technical-plan 等域路由按 X-Project-Id 进入具体项目。
import type { FastifyInstance, FastifyPluginOptions, FastifyRequest, FastifyReply } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import { getUser } from '../auth/middleware';
import { createWorkspacePaths } from '../document/paths';
import {
  normalizeSubjectReplacements,
  serializeSubjectReplacements,
  type SubjectReplacement,
} from '../tasks/utils/subjectReplacement';
import {
  computeProjectProgress,
  effectiveProgressStep,
  STEP_PROGRESS,
  summarizeGenerationProgress,
  TASK_RESUME_STEP,
  type OutlineNodeForProgress,
} from '../technical-plan/projectProgress';

// 工作区表族（按 projectId 分区）。删项目时逐表 deleteMany 清业务数据（表族无外键连 Project）。
const WORKSPACE_MODELS = [
  'technicalPlanMeta', 'technicalPlanTask', 'technicalPlanBidItem', 'technicalPlanReferenceDoc',
  'technicalPlanOutlineNode', 'technicalPlanContentSection', 'technicalPlanContentPlan', 'technicalPlanGlobalFactGroup',
  'duplicateCheckMeta', 'duplicateCheckTask', 'duplicateCheckAnalysisSection', 'duplicateCheckFile',
  'duplicateCheckContentFile', 'duplicateCheckMetadataItem', 'duplicateCheckOutlineItem', 'duplicateCheckOutlineGroup',
  'duplicateCheckOutlinePairwise', 'duplicateCheckContentDuplicate', 'duplicateCheckContentOccurrence',
  'duplicateCheckImageFile', 'duplicateCheckDuplicateImage', 'duplicateCheckImageOccurrence',
  'rejectionCheckMeta', 'rejectionCheckDocument', 'rejectionCheckTask', 'rejectionCheckExtraction',
  'rejectionCheckResult', 'rejectionCheckRiskFinding', 'rejectionCheckTypoFinding', 'rejectionCheckLogicFinding',
  'responseDeviationRow', 'responseDeviationWorkspace',
] as const;

function resumeStepForProject(metaStep: string | undefined, tasks: Array<{ type: string; status: string }>): string {
  const activeTask = tasks.find((task) => ['running', 'pausing', 'paused'].includes(task.status));
  if (activeTask && TASK_RESUME_STEP[activeTask.type]) return TASK_RESUME_STEP[activeTask.type];
  return metaStep && Object.prototype.hasOwnProperty.call(STEP_PROGRESS, metaStep)
    ? metaStep
    : 'document-analysis';
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

async function nextProjectCode(prisma: PrismaClient, year: number): Promise<string> {
  const last = await prisma.project.findFirst({
    where: { projectCode: { startsWith: `XM${year}-` } },
    orderBy: { projectCode: 'desc' },
  });
  let seq = 1;
  if (last) {
    const m = last.projectCode.match(/-(\d+)$/);
    if (m) seq = parseInt(m[1], 10) + 1;
  }
  return `XM${year}-${pad4(seq)}`;
}

// 列表/统计进度只需「有没有正文」，不要把各章全文拖进仪表盘请求。
async function loadOutlineProgressNodes(
  prisma: PrismaClient,
  projectIds: number[],
): Promise<Array<OutlineNodeForProgress & { projectId: number }>> {
  const ids = [...new Set(projectIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return [];
  // projectId 来自本库整数主键；IN 列表不会拼进用户输入。
  return prisma.$queryRawUnsafe(
    `SELECT
      "projectId",
      "nodeId",
      "parentNodeId",
      "title",
      CASE WHEN length(btrim(coalesce(content, ''))) > 0 THEN '1' ELSE '' END AS content,
      "contentMode",
      "contentModeNote",
      "hiddenFromOutline",
      "formatMetadataJson"
    FROM technical_plan_outline_nodes
    WHERE "projectId" IN (${ids.join(',')})`,
  ) as Promise<Array<OutlineNodeForProgress & { projectId: number }>>;
}

async function loadOutlineSummary(prisma: PrismaClient, projectId: number) {
  const nodes = await loadOutlineProgressNodes(prisma, [projectId]);
  return summarizeGenerationProgress(nodes);
}

// 仪表盘进度：正文生成叶子全部写完 → 100%（expand 步骤不参与；不因未导出海停在步骤上限）。
// 正文编辑中按已生成叶子比例插值；其他步骤可叠加进行中任务的 progress。
async function progressOf(
  prisma: PrismaClient,
  projectId: number,
  opts?: {
    complete?: boolean;
    summary?: ReturnType<typeof summarizeGenerationProgress>;
    step?: string | null;
    taskProgress?: number | null;
  },
): Promise<number> {
  const step = opts?.step !== undefined
    ? opts.step
    : (await (prisma as any).technicalPlanMeta.findUnique({ where: { projectId }, select: { step: true } }))?.step as string | undefined;
  if (!step && !opts?.summary && opts?.complete !== true) return 0;
  const summary = opts?.summary ?? (
    opts?.complete === true
      ? { isComplete: true, leafTotal: 0, leafFilled: 0 }
      : await loadOutlineSummary(prisma, projectId)
  );
  return computeProjectProgress({
    step: effectiveProgressStep(step || undefined),
    summary: opts?.complete !== undefined ? { ...summary, isComplete: opts.complete } : summary,
    taskProgress: opts?.taskProgress,
  });
}

// 完成率统计口径与 progressOf 的 100% 一致：正文生成叶子全部写完。
// 列表接口仍可能把 status 写成 completed，但不能只靠 status 计数（历史项目可能尚未回写）。
async function countCompleted(prisma: PrismaClient, where: Record<string, unknown>): Promise<number> {
  const rows = await prisma.project.findMany({ where, select: { id: true } });
  if (!rows.length) return 0;
  const outlineRows = await loadOutlineProgressNodes(prisma, rows.map((r) => r.id));
  const nodesByProject = new Map<number, OutlineNodeForProgress[]>();
  for (const row of outlineRows) {
    const list = nodesByProject.get(row.projectId) || [];
    list.push(row);
    nodesByProject.set(row.projectId, list);
  }
  let n = 0;
  for (const r of rows) {
    if (summarizeGenerationProgress(nodesByProject.get(r.id) || []).isComplete) n++;
  }
  return n;
}

// 写 UserConfig.data.activeProjectId（绕过 saveUserConfig 白名单——activeProjectId 不是偏好字段）。
async function activateProject(prisma: PrismaClient, userId: number, projectId: number): Promise<void> {
  const row = await (prisma as any).userConfig.upsert({
    where: { userId },
    update: {},
    create: { userId, data: {} },
  });
  const data = (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>;
  if (data.activeProjectId !== projectId) {
    await (prisma as any).userConfig.update({
      where: { userId },
      data: { data: { ...data, activeProjectId: projectId } },
    });
  }
}

export async function projectRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;

  // GET /projects → 项目列表（owner=self；admin 见全部），附 ownerName（创建人）+ progress（仪表盘进度条）。
  app.get('/projects', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = getUser(req);
    const where = user.role === 'admin' ? {} : { ownerId: user.id };
    const rows = await prisma.project.findMany({ where, orderBy: { updatedAt: 'desc' } });
    const projectIds = rows.map((row) => row.id);
    const ownerIds = [...new Set(rows.map((r) => r.ownerId))];
    const [owners, metaRows, taskRows, outlineRows] = await Promise.all([
      ownerIds.length
        ? prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, displayName: true, username: true } })
        : Promise.resolve([]),
      projectIds.length
        ? (prisma as any).technicalPlanMeta.findMany({ where: { projectId: { in: projectIds } }, select: { projectId: true, step: true } })
        : Promise.resolve([]),
      projectIds.length
        ? (prisma as any).technicalPlanTask.findMany({ where: { projectId: { in: projectIds }, type: { in: Object.keys(TASK_RESUME_STEP) } }, select: { projectId: true, type: true, status: true, progress: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } })
        : Promise.resolve([]),
      projectIds.length
        ? loadOutlineProgressNodes(prisma, projectIds)
        : Promise.resolve([]),
    ]);
    const ownerMap = new Map(owners.map((o) => [o.id, o]));
    const metaByProject = new Map<number, string>((metaRows as Array<{ projectId: number; step: string }>).map((meta) => [meta.projectId, meta.step]));
    const tasksByProject = new Map<number, Array<{ type: string; status: string; progress?: number }>>();
    for (const task of taskRows as Array<{ projectId: number; type: string; status: string; progress?: number }>) {
      const list = tasksByProject.get(task.projectId) || [];
      list.push({ type: task.type, status: task.status, progress: task.progress });
      tasksByProject.set(task.projectId, list);
    }
    const nodesByProject = new Map<number, OutlineNodeForProgress[]>();
    for (const row of outlineRows as Array<OutlineNodeForProgress & { projectId: number }>) {
      const list = nodesByProject.get(row.projectId) || [];
      list.push(row);
      nodesByProject.set(row.projectId, list);
    }
    const withProgress = await Promise.all(
      rows.map(async (r) => {
        const tasks = tasksByProject.get(r.id) || [];
        const activeTask = tasks.find((task) => ['running', 'pausing', 'paused'].includes(task.status));
        const summary = summarizeGenerationProgress(nodesByProject.get(r.id) || []);
        const isComplete = summary.isComplete;
        const progress = computeProjectProgress({
          step: effectiveProgressStep(metaByProject.get(r.id), activeTask?.type),
          summary,
          taskProgress: activeTask?.progress,
        });
        if (isComplete && (r.status === 'active' || r.status === 'draft')) {
          await prisma.project.update({ where: { id: r.id }, data: { status: 'completed' } }).catch(() => undefined);
        }
        return {
          id: r.id,
          projectCode: r.projectCode,
          name: r.name,
          description: r.description,
          bidderName: r.bidderName,
          subjectReplacements: normalizeSubjectReplacements(r.subjectReplacements),
          status: isComplete && (r.status === 'active' || r.status === 'draft') ? 'completed' : r.status,
          ownerId: r.ownerId,
          ownerName: ownerMap.get(r.ownerId)?.displayName || ownerMap.get(r.ownerId)?.username || '',
          progress,
          isComplete,
          resumeStep: resumeStepForProject(metaByProject.get(r.id), tasks),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };
      }),
    );
    return withProgress;
  });

  // GET /projects/stats → 仪表盘卡片：项目总数 / 进行中任务 / 本月新增 / 完成率。
  app.get('/projects/stats', async (req: FastifyRequest) => {
    const user = getUser(req);
    const where = user.role === 'admin' ? {} : { ownerId: user.id };
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [total, active, thisMonth, completed] = await Promise.all([
      prisma.project.count({ where }),
      prisma.project.count({ where: { ...where, status: 'active' } }),
      prisma.project.count({ where: { ...where, createdAt: { gte: monthStart } } }),
      countCompleted(prisma, where),
    ]);
    // runningTasks 按 owner 项目集过滤（管理员仍全局），避免普通用户看到全局任务计数。
    let runningTasks: number;
    if (user.role === 'admin') {
      runningTasks = await (prisma as any).technicalPlanTask.count({ where: { status: 'running' } });
    } else {
      const ownerProjects = await prisma.project.findMany({ where, select: { id: true } });
      const ids = ownerProjects.map((p) => p.id);
      runningTasks = ids.length
        ? await (prisma as any).technicalPlanTask.count({ where: { status: 'running', projectId: { in: ids } } })
        : 0;
    }
    const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, active, thisMonth, completionRate, runningTasks };
  });

  // POST /projects { name, description? } → 新建（服务端生成 projectCode，自动激活）。
  app.post('/projects', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = getUser(req);
    const body = (req.body ?? {}) as { name?: string; description?: string; bidderName?: string };
    const name = (body.name || '').trim();
    if (!name) return reply.code(400).send({ error: '项目名称必填' });
    // 允许并行创建多个项目：不再要求先完成或删除未完成项目。
    const year = new Date().getFullYear();
    const projectCode = await nextProjectCode(prisma, year);
    const bidderName = (body.bidderName || '').trim();
    const p = await prisma.project.create({
      data: { projectCode, name, description: (body.description || '').trim(), bidderName: bidderName || null, ownerId: user.id, status: 'active' },
    });
    await activateProject(prisma, user.id, p.id);
    return {
      id: p.id, projectCode: p.projectCode, name: p.name, description: p.description,
      bidderName: p.bidderName,
      status: p.status, ownerId: p.ownerId, createdAt: p.createdAt, updatedAt: p.updatedAt,
    };
  });

  const ensureAccess = async (req: FastifyRequest): Promise<{ project: { id: number; ownerId: number } } | { error: string; code: number }> => {
    const id = Number((req.params as { id?: string }).id);
    if (!Number.isFinite(id) || id <= 0) return { error: '无效的项目 id', code: 400 };
    const p = await prisma.project.findUnique({ where: { id }, select: { id: true, ownerId: true } });
    if (!p) return { error: '项目不存在', code: 404 };
    const user = getUser(req);
    if (p.ownerId !== user.id && user.role !== 'admin') return { error: '无权访问该项目', code: 403 };
    return { project: p };
  };

  // GET /projects/:id → 详情（含进度）。
  app.get('/projects/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const access = await ensureAccess(req);
    if ('error' in access) return reply.code(access.code).send({ error: access.error });
    const p = await prisma.project.findUnique({ where: { id: access.project.id } });
    const summary = await loadOutlineSummary(prisma, access.project.id);
    const isComplete = summary.isComplete;
    const progress = await progressOf(prisma, access.project.id, { complete: isComplete, summary });
    const { subjectReplacements: rawReplacements, ...rest } = (p || {}) as { subjectReplacements?: string | null } & Record<string, unknown>;
    if (isComplete && ((rest.status as string) === 'active' || (rest.status as string) === 'draft')) {
      await prisma.project.update({ where: { id: access.project.id }, data: { status: 'completed' } }).catch(() => undefined);
    }
    return { ...rest, status: isComplete && ((rest.status as string) === 'active' || (rest.status as string) === 'draft') ? 'completed' : rest.status, subjectReplacements: normalizeSubjectReplacements(rawReplacements), progress, isComplete };
  });

  // PATCH /projects/:id { name?, description?, status? }
  app.patch('/projects/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const access = await ensureAccess(req);
    if ('error' in access) return reply.code(access.code).send({ error: access.error });
    const body = (req.body ?? {}) as { name?: string; description?: string; status?: string; bidderName?: string; subjectReplacements?: SubjectReplacement[] };
    const data: Record<string, unknown> = {};
    if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim();
    if (typeof body.description === 'string') data.description = body.description;
    if (typeof body.bidderName === 'string') data.bidderName = body.bidderName.trim();
    if (body.subjectReplacements !== undefined) data.subjectReplacements = serializeSubjectReplacements(normalizeSubjectReplacements(body.subjectReplacements));
    if (typeof body.status === 'string' && ['draft', 'active', 'submitted', 'completed'].includes(body.status)) data.status = body.status;
    if (!Object.keys(data).length) return reply.code(400).send({ error: '无待更新字段' });
    const p = await prisma.project.update({ where: { id: access.project.id }, data });
    return p;
  });

  // DELETE /projects/:id → 级联清工作区表 + 删 FS 目录 + 删项目。不允许删默认项目可放宽（前端确认）。
  app.delete('/projects/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const access = await ensureAccess(req);
    if ('error' in access) return reply.code(access.code).send({ error: access.error });
    const projectId = access.project.id;
    // 1) 清项目工作区表
    await Promise.all(
      WORKSPACE_MODELS.map((m) => (prisma as any)[m].deleteMany({ where: { projectId } })),
    );
    // 2) 清 FS workspace 目录（best-effort）
    try {
      const paths = createWorkspacePaths(projectId);
      await fs.rm(paths.workspaceDir, { recursive: true, force: true });
    } catch {
      /* 目录可能不存在，忽略 */
    }
    // 3) 删项目
    await prisma.project.delete({ where: { id: projectId } });
    return { success: true, message: '项目已删除' };
  });

  // POST /projects/:id/activate → 写当前用户 UserConfig.data.activeProjectId。
  app.post('/projects/:id/activate', async (req: FastifyRequest, reply: FastifyReply) => {
    const access = await ensureAccess(req);
    if ('error' in access) return reply.code(access.code).send({ error: access.error });
    const user = getUser(req);
    await activateProject(prisma, user.id, access.project.id);
    return { success: true, activeProjectId: access.project.id };
  });
}
