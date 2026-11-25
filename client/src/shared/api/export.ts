// 导出 Word 的 Web HTTP 层。
// 桌面：IPC export:word → dialog 选路径 → fs.writeFileSync → 返回 {path,...}。
// Web：POST /api/export/word（responseType blob）→ 拿到 docx Blob → 触发浏览器下载。
// 不返回 path（浏览器自管下载）；warnings 留空（图片/Mermaid 失败已在 docx 正文内联占位）。
import { http } from './http';

export interface ExportWordPayload {
  requestId?: string;
  template_id?: string;
  project_name?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  outline?: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export_format?: any;
  base_dir?: string;
  baseDir?: string;
}

export interface ExportWordResult {
  canceled: boolean;
  message: string;
  warnings: string[];
  path?: string;
}

export interface WordExportProgressEvent {
  requestId?: string;
  phase: 'running' | 'completed' | 'error';
  progress: number;
  message: string;
  warnings?: string[];
}

// 解析 Content-Disposition 里的文件名，优先 RFC 5987 的 filename*=UTF-8''<pct> 形式。
function parseFilenameFromDisposition(disposition: string | undefined): string | null {
  if (!disposition) return null;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      /* fall through */
    }
  }
  const plainMatch = /filename="?([^";]+)"?/i.exec(disposition);
  return plainMatch?.[1]?.trim() || null;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// responseType:'blob' 时，错误响应体也是 Blob（服务端 send 的 JSON），需读出再 parse。
async function extractErrorMessage(data: unknown): Promise<string> {
  if (data instanceof Blob) {
    try {
      const text = await data.text();
      try {
        const parsed = JSON.parse(text) as { error?: string };
        return parsed.error || text;
      } catch {
        return text;
      }
    } catch {
      return '导出失败';
    }
  }
  if (typeof data === 'string') return data;
  if (data && typeof data === 'object' && 'error' in data) {
    return String((data as { error: unknown }).error || '导出失败');
  }
  return '导出失败';
}

export async function exportWord(payload: ExportWordPayload): Promise<ExportWordResult> {
  try {
    const response = await http.post('/export/word', payload, {
      responseType: 'blob',
      // mermaid.ink 远程转图可能很慢，给 5 分钟。
      timeout: 300000,
    });
    const blob = response.data as Blob;
    const filename = parseFilenameFromDisposition(response.headers['content-disposition'] as string | undefined) || 'export.docx';
    triggerBlobDownload(blob, filename);
    return {
      canceled: false,
      message: 'Word 已导出，请打开文档核对图片、表格和版式。',
      warnings: [],
    };
  } catch (error) {
    const message = await diagnosticExportErrorMessage(error);
    throw new Error(message);
  }
}

export interface WordPreviewMeta {
  filename: string;
  hasEdits: boolean;
  compiledAt: string;
  savedAt: string;
  filledCount: number;
  filledFixedCount: number;
  filledTableCellCount: number;
  preservedFixedCount: number;
  unmatchedTitles: string[];
  unmatchedFixedTitles: string[];
  unresolvedFixedLabels: string[];
  warnings: string[];
  usedOfficialTemplate: boolean;
}

export interface WordPreviewBlock {
  id: string;
  kind: 'paragraph' | 'table-cell';
  text: string;
  expectedText: string;
  sourceFileHash: string;
  bodyBlockIndex: number;
  styleId?: string;
  editable: boolean;
  blank: boolean;
  placeholder: boolean;
  location: string;
  tableId?: string;
  rowIndex?: number;
  cellIndex?: number;
}

export interface WordPreviewDocument {
  sourceFileHash: string;
  blocks: WordPreviewBlock[];
}

export interface WordPreviewPayload {
  meta: WordPreviewMeta;
  document: WordPreviewDocument;
}

export interface WordPreviewEdit {
  id: string;
  kind: 'paragraph' | 'table-cell';
  sourceFileHash: string;
  expectedText: string;
  bodyBlockIndex: number;
  value: string;
}

export class WordPreviewConflictError extends Error {
  code: string;
  meta?: WordPreviewMeta;
  constructor(message: string, code: string, meta?: WordPreviewMeta) {
    super(message);
    this.name = 'WordPreviewConflictError';
    this.code = code;
    this.meta = meta;
  }
}

async function readPreviewError(error: unknown): Promise<{ message: string; code?: string; meta?: WordPreviewMeta }> {
  const data = (error as { response?: { data?: { error?: string; code?: string; meta?: WordPreviewMeta } } })?.response?.data;
  if (data && typeof data === 'object') {
    return { message: data.error || '预览请求失败', code: data.code, meta: data.meta };
  }
  return { message: error instanceof Error ? error.message : '预览请求失败' };
}

export async function getWordPreview(exportFormat?: unknown): Promise<WordPreviewPayload | null> {
  try {
    // Imported Word styles can exceed the HTTP request-line/header limit.
    const response = await http.post('/export/word/preview/lookup', { export_format: exportFormat });
    return response.data as WordPreviewPayload;
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
    if (status === 404) return null;
    if (code === 'preview_stale') {
      const parsed = await readPreviewError(error);
      if (parsed.meta?.hasEdits) throw new WordPreviewConflictError(parsed.message, code, parsed.meta);
      return null;
    }
    const parsed = await readPreviewError(error);
    throw new Error(parsed.message);
  }
}

export async function createWordPreview(options: { force?: boolean; exportFormat?: unknown } = {}): Promise<WordPreviewPayload> {
  try {
    const response = await http.post('/export/word/preview', {
      force: options.force === true,
      export_format: options.exportFormat,
    }, { timeout: 300000 });
    return response.data as WordPreviewPayload;
  } catch (error) {
    const parsed = await readPreviewError(error);
    if (parsed.code === 'preview_has_edits' || parsed.code === 'preview_stale') {
      throw new WordPreviewConflictError(parsed.message, parsed.code, parsed.meta);
    }
    throw new Error(parsed.message);
  }
}

export async function saveWordPreview(edits: WordPreviewEdit[]): Promise<WordPreviewPayload> {
  try {
    const response = await http.put('/export/word/preview', { edits }, { timeout: 120000 });
    return response.data as WordPreviewPayload;
  } catch (error) {
    const parsed = await readPreviewError(error);
    throw new Error(parsed.message);
  }
}


async function diagnosticExportErrorMessage(error: unknown): Promise<string> {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  if (data == null) {
    const raw = error instanceof Error ? error.message : '';
    if (!raw || /network error|econnreset|econnrefused|etimedout|timeout|abort/i.test(raw)) {
      return '无法连接导出服务，请确认后端已启动后重试';
    }
  }
  return extractErrorMessage(data);
}

export async function exportSectionDiagnosticMarkdown(sectionId: string): Promise<void> {
  try {
    const response = await http.get('/export/section-diagnostic/markdown', {
      params: { sectionId },
      responseType: 'blob',
      timeout: 60000,
    });
    const blob = response.data as Blob;
    const filename = parseFilenameFromDisposition(response.headers['content-disposition'] as string | undefined) || 'section.md';
    triggerBlobDownload(blob, filename);
  } catch (error) {
    const message = await diagnosticExportErrorMessage(error);
    throw new Error(message);
  }
}

export async function exportSectionDiagnosticWord(sectionId: string): Promise<void> {
  try {
    const response = await http.get('/export/section-diagnostic/word', {
      params: { sectionId },
      responseType: 'blob',
      timeout: 300000,
    });
    const blob = response.data as Blob;
    const filename = parseFilenameFromDisposition(response.headers['content-disposition'] as string | undefined) || 'section.docx';
    triggerBlobDownload(blob, filename);
  } catch (error) {
    const message = await diagnosticExportErrorMessage(error);
    throw new Error(message);
  }
}

export async function exportSectionDiagnosticBundle(): Promise<void> {
  try {
    const response = await http.get('/export/section-diagnostic/bundle', {
      responseType: 'blob',
      timeout: 300000,
    });
    const blob = response.data as Blob;
    const filename = parseFilenameFromDisposition(response.headers['content-disposition'] as string | undefined) || '小节诊断导出.zip';
    triggerBlobDownload(blob, filename);
  } catch (error) {
    const message = await diagnosticExportErrorMessage(error);
    throw new Error(message);
  }
}


export interface InstructionalSlotFillItem {
  anchorId: string;
  value: string;
  status: 'filled' | 'insufficient_evidence';
  evidence?: string;
  reason?: string;
}

export interface InstructionalSlotFillResponse {
  ok: boolean;
  error?: string;
  code?: string;
  message?: string;
  agentInvoked?: boolean;
  skippedBlankCount?: number;
  instructionalCount?: number;
  judgementTableCellCount?: number;
  filledCount?: number;
  pendingCount?: number;
  scopeEndReason?: string;
  scopeEndHeading?: string;
  fills?: InstructionalSlotFillItem[];
  updatedAt?: string;
}

export async function getInstructionalSlotFills(): Promise<InstructionalSlotFillResponse | null> {
  try {
    const response = await http.get('/export/instructional-slots');
    return (response.data || response) as InstructionalSlotFillResponse;
  } catch (error) {
    const status = Number((error as { response?: { status?: number } })?.response?.status || 0);
    if (status === 404) return null;
    const message = await diagnosticExportErrorMessage(error);
    throw new Error(message);
  }
}
