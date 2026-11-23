import { BidDocumentRepository } from '../../bid-document/repository';
import { PrismaBidDocumentStorage } from '../../bid-document/prismaStorage';
import { extractAndSaveBidDocumentDraft, type BidStructureAiService } from '../../bid-document/extraction/service';
import { loadTenderMarkdownSources } from '../../bid-document/templateSources';
import type { TaskRunner } from '../types';

interface StructureWorkspaceStore {
  loadTechnicalPlan(): Promise<Record<string, unknown>>;
  readTenderMarkdown(): Promise<string>;
  readTenderSourceMarkdown(sourceId: string): Promise<string>;
  readTenderSourceDocx?(sourceId: string): Promise<Buffer | null>;
}

export const runBidDocumentStructureExtractionTask: TaskRunner = async ctx => {
  const workspace = ctx.workspaceStore as unknown as StructureWorkspaceStore;
  const plan = await workspace.loadTechnicalPlan();
  const sources = await loadTenderMarkdownSources(plan, workspace);
  if (!sources.length) throw new Error('请先上传并解析招标文件，再提取投标文件结构。');

  await ctx.updateTask({ status: 'running', progress: 3, logs: ['读取招标文件来源及既有 bid-analysis 结果。'] }, true);
  const repository = new BidDocumentRepository(new PrismaBidDocumentStorage(ctx.prisma));
  const project = await ctx.prisma.project.findUnique({ where: { id: ctx.projectId }, select: { ownerId: true } });
  const tasks = plan.bidAnalysisTasks && typeof plan.bidAnalysisTasks === 'object'
    ? plan.bidAnalysisTasks as Record<string, unknown>
    : {};
  const saved = await extractAndSaveBidDocumentDraft({
    projectId: ctx.projectId,
    createdBy: project?.ownerId,
    sources,
    bidAnalysisTasks: tasks,
    aiService: ctx.aiService as unknown as BidStructureAiService,
    repository,
    createSeparateDraft: ctx.payload.createSeparateDraft === true,
    onProgress: async (message, progress) => {
      await ctx.updateTask({ status: 'running', progress, logs: [message] }, true);
    },
  });
  await ctx.updateTask({ status: 'success', progress: 100, stats: { documentId: saved.version.documentId, version: saved.version.version }, logs: ['原始 Word 模板已锁定，结构将直接用于目录和导出；缺失响应内容在导出时保留空白。'] }, true);
};
