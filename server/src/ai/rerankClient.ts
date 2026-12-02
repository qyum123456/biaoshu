// 本地 / Jina 兼容的 rerank 客户端。默认对接 vLLM /v1/rerank。
export interface RerankEndpointConfig {
  base_url: string;
  model_name: string;
  api_key?: string;
  timeout_ms?: number;
}

export interface RerankResultItem {
  index: number;
  relevanceScore: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function normalizeBaseUrl(value: string): string {
  return String(value || '').trim().replace(/\/+$/, '');
}

export function resolveRerankUrl(baseUrl: string): string {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '';
  if (/\/rerank(?:\?|$)/i.test(raw)) return raw;
  return `${normalizeBaseUrl(raw)}/v1/rerank`;
}

export async function rerankDocuments(
  query: string,
  documents: string[],
  config: RerankEndpointConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<RerankResultItem[]> {
  if (!documents.length) return [];
  const url = resolveRerankUrl(config.base_url);
  if (!url) {
    throw new Error('未配置重排模型 Base URL');
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = String(config.api_key || '').trim();
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body: Record<string, unknown> = { query: String(query || ''), documents };
  const modelName = String(config.model_name || '').trim();
  if (modelName) body.model = modelName;
  const timeoutMs = Number(config.timeout_ms);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`调用重排模型失败：${message}`);
  } finally {
    clearTimeout(timer);
  }
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`重排模型返回 ${response.status}：${raw.slice(0, 500)}`);
  }
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('重排模型返回了无法解析的响应');
  }
  const rows = Array.isArray(parsed?.results) ? parsed.results : [];
  return rows.map((row: any) => ({
    index: Number(row?.index),
    relevanceScore: Number(row?.relevance_score ?? row?.score),
  })).filter((row: RerankResultItem) => Number.isFinite(row.index) && Number.isFinite(row.relevanceScore));
}
