// 进程内「正在跑知识抽取」的文档 id 集合。
// 用途：store.recoverInterruptedDocuments() 在 list()/getMigrationStatus() 时排除这些 id，
// 避免把正在 extracting/matching 的文档误标 error。extraction.ts 在 runKnowledgeExtraction
// 起 finally 处 register/unregister。
const activeExtractionIds = new Set<string>();
const activeExtractionPromises = new Map<string, Promise<void>>();

export function registerActiveExtraction(documentId: string): void {
  activeExtractionIds.add(documentId);
}

export function unregisterActiveExtraction(documentId: string): void {
  activeExtractionIds.delete(documentId);
}

export function getActiveExtractionIds(): string[] {
  return [...activeExtractionIds];
}

export function startSingleKnowledgeExtraction(documentId: string, run: () => Promise<void>): boolean {
  if (activeExtractionPromises.has(documentId)) return false;
  activeExtractionIds.add(documentId);
  const task = Promise.resolve().then(run).finally(() => {
    if (activeExtractionPromises.get(documentId) === task) {
      activeExtractionPromises.delete(documentId);
      activeExtractionIds.delete(documentId);
    }
  });
  activeExtractionPromises.set(documentId, task);
  return true;
}

export function claimSingleKnowledgeExtraction(documentId: string): boolean {
  if (activeExtractionPromises.has(documentId)) return false;
  activeExtractionIds.add(documentId);
  activeExtractionPromises.set(documentId, new Promise<void>(() => undefined));
  return true;
}

export function releaseSingleKnowledgeExtraction(documentId: string): void {
  activeExtractionPromises.delete(documentId);
  activeExtractionIds.delete(documentId);
}
