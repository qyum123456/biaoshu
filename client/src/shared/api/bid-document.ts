import { http } from './http';

export interface BidDocumentVersion {
  documentId: string;
  version: number;
  schemaVersion: string;
  status: string;
  snapshot: Record<string, unknown>;
  createdBy?: number;
  createdAt: string;
}

export interface BidDocumentSummary {
  documentId: string;
  projectId: number;
  currentVersion: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface BidDocumentTemplateAnchor {
  id: string;
  kind: 'paragraph' | 'table-cell';
  sourceFileHash: string;
  expectedText: string;
  fillable: boolean;
  bodyBlockIndex: number;
  canInsertAfter: boolean;
  location: string;
  text: string;
  styleId?: string;
}

export const bidDocumentApi = {
  list(): Promise<BidDocumentSummary[]> {
    return http.get<BidDocumentSummary[]>('/bid-documents').then(response => response.data);
  },
  get(documentId: string): Promise<BidDocumentVersion> {
    return http.get<BidDocumentVersion>(`/bid-documents/${encodeURIComponent(documentId)}`).then(response => response.data);
  },
  versions(documentId: string): Promise<BidDocumentVersion[]> {
    return http.get<BidDocumentVersion[]>(`/bid-documents/${encodeURIComponent(documentId)}/versions`).then(response => response.data);
  },
  create(ir: Record<string, unknown>): Promise<BidDocumentVersion> {
    return http.post<BidDocumentVersion>('/bid-documents', { ir }).then(response => response.data);
  },
  save(documentId: string, expectedVersion: number, ir: Record<string, unknown>): Promise<BidDocumentVersion> {
    return http.put<BidDocumentVersion>(`/bid-documents/${encodeURIComponent(documentId)}`, { expectedVersion, ir }).then(response => response.data);
  },
  confirm(documentId: string, expectedVersion: number): Promise<BidDocumentVersion> {
    return http.post<BidDocumentVersion>(`/bid-documents/${encodeURIComponent(documentId)}/confirm`, { expectedVersion }).then(response => response.data);
  },
  templateAnchors(documentId: string, sourceId?: string): Promise<{ sourceFileHash: string; sourceId?: string; fileName?: string; anchors: BidDocumentTemplateAnchor[]; bodyBlockIds: string[] }> {
    const query = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    return http.get(`/bid-documents/${encodeURIComponent(documentId)}/template-anchors${query}`).then(response => response.data);
  },
  compile(documentId: string, outline: unknown): Promise<Blob> {
    return http.post(`/bid-documents/${encodeURIComponent(documentId)}/compile`, { outline }, { responseType: 'blob' }).then(response => response.data);
  },
};
