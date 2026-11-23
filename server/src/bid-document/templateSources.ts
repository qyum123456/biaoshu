import type { TenderMarkdownSource } from './extraction/types';

export interface TenderSourceWorkspace {
  readTenderMarkdown(): Promise<string>;
  readTenderSourceMarkdown(sourceId: string): Promise<string>;
}

export async function loadTenderMarkdownSources(plan: Record<string, unknown>, workspace: TenderSourceWorkspace): Promise<TenderMarkdownSource[]> {
  const files = Array.isArray(plan.tenderFiles) ? plan.tenderFiles as Array<Record<string, unknown>> : [];
  if (!files.length) {
    const markdown = await workspace.readTenderMarkdown();
    if (!markdown.trim()) return [];
    const legacy = plan.tenderFile && typeof plan.tenderFile === 'object' ? plan.tenderFile as Record<string, unknown> : {};
    return [{
      sourceId: 'tender-legacy-01',
      fileName: String(legacy.fileName || 'tender.md'),
      content: markdown,
      contentHash: String(legacy.contentHash || legacy.originalContentHash || '') || undefined,
      parserLabel: String(legacy.parserLabel || '') || undefined,
      sourceFileHash: String(legacy.sourceFileHash || '') || undefined,
    }];
  }
  return Promise.all(files.map(async file => {
    const sourceId = String(file.id || '');
    if (!sourceId) throw new Error(`招标源文件缺少 sourceId：${String(file.fileName || '未命名文件')}`);
    const content = await workspace.readTenderSourceMarkdown(sourceId);
    if (!content.trim()) throw new Error(`无法读取招标源文件的解析文本：${String(file.fileName || sourceId)}`);
    return {
      sourceId,
      fileName: String(file.fileName || 'tender.md'),
      content,
      contentHash: String(file.contentHash || '') || undefined,
      parserLabel: String(file.parserLabel || '') || undefined,
      sourceFileHash: String(file.sourceFileHash || '') || undefined,
    };
  }));
}
