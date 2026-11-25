import { createTechnicalPlanStore } from '../store';

// Production serialization with an in-memory database transport; no live project writes.
export function memoryStore() {
  let rows: any[] = [];
  let sections: any[] = [];
  let meta: any = { projectId: 1 };
  const emptyTable = { findMany: async () => [], deleteMany: async () => ({ count: 0 }) };
  const db: any = {
    technicalPlanMeta: {
      findUnique: async () => meta,
      update: async ({ data }: any) => (meta = { ...meta, ...data }),
    },
    technicalPlanOutlineNode: {
      deleteMany: async () => { rows = []; },
      createMany: async ({ data }: any) => { rows = structuredClone(data); },
      updateMany: async ({ where, data }: any) => { rows = rows.map(row => row.nodeId === where.nodeId ? { ...row, ...data } : row); },
      findMany: async () => [...rows].sort((a, b) => a.level - b.level
        || String(a.parentNodeId).localeCompare(String(b.parentNodeId)) || a.sortOrder - b.sortOrder),
    },
    technicalPlanBidItem: emptyTable,
    technicalPlanTask: emptyTable,
    technicalPlanReferenceDoc: emptyTable,
    technicalPlanGlobalFactGroup: emptyTable,
    technicalPlanContentPlan: emptyTable,
    technicalPlanContentSection: {
      findMany: async () => structuredClone(sections),
      createMany: async ({ data }: any) => { sections = structuredClone(data); },
      deleteMany: async ({ where }: any = {}) => {
        sections = where?.nodeId?.notIn ? sections.filter(row => where.nodeId.notIn.includes(row.nodeId)) : [];
      },
    },
    $queryRaw: async () => [],
    $transaction: async (work: any) => work(db),
  };
  return createTechnicalPlanStore(db);
}
