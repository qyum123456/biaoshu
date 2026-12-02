// 本地 / OpenAI 兼容的 embeddings 客户端。默认对接 vLLM /v1/embeddings。
// 配置来自系统设置（AppConfig.embedding_model），空字段回退到环境变量默认值。
import { createHash } from 'node:crypto';

export interface EmbeddingEndpointConfig {
  base_url: string;
  model_name: string;
  api_key?: string;
  timeout_ms?: number;
}

export interface EmbedTextsResult {
  model: string;
  dimension: number;
  vectors: number[][];
}

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_INPUT_CHARS = 8_000;
const KB_IMAGE_MARKDOWN_RE = /!\[([^\]]*)\]\(\s*kb-image:[^)]+\)/gi;
const KB_IMAGE_HTML_RE = /<img\b[^>]*\bsrc=["']kb-image:[^"']+["'][^>]*>/gi;

export function replaceKnowledgeImagesForEmbedding(text: string): string {
  return String(text || '')
    .replace(KB_IMAGE_MARKDOWN_RE, (_match, alt) => {
      const label = String(alt || '').trim();
      return label ? `【图片：${label}】` : '【图片】';
    })
    .replace(KB_IMAGE_HTML_RE, '【图片】');
}

export function textForKnowledgeEmbedding(item: { title?: string; resume?: string; content?: string }): string {
  const content = replaceKnowledgeImagesForEmbedding(String(item.content || ''));
  const parts = [item.title, item.resume, content]
    .map((value) => String(value || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const text = parts.join('\n').trim();
  if (text.length <= MAX_INPUT_CHARS) return text;
  return text.slice(0, MAX_INPUT_CHARS);
}

export function hashEmbeddingText(modelName: string, text: string): string {
  return createHash('sha256').update(`${modelName}\n${text}`, 'utf8').digest('hex');
}

function normalizeBaseUrl(value: string): string {
  return String(value || '').trim().replace(/\/+$/, '');
}

export function resolveEmbeddingsUrl(baseUrl: string): string {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '';
  if (/\/embeddings(?:\?|$)/i.test(raw)) return raw;
  return `${normalizeBaseUrl(raw)}/v1/embeddings`;
}

export async function embedTexts(
  texts: string[],
  config: EmbeddingEndpointConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<EmbedTextsResult> {
  if (!texts.length) {
    return { model: String(config.model_name || '').trim(), dimension: 0, vectors: [] };
  }
  const url = resolveEmbeddingsUrl(config.base_url);
  if (!url) {
    throw new Error('未配置向量化模型 Base URL');
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = String(config.api_key || '').trim();
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body: Record<string, unknown> = { input: texts };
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
    throw new Error(`调用向量化模型失败：${message}`);
  } finally {
    clearTimeout(timer);
  }
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`向量化模型返回 ${response.status}：${raw.slice(0, 500)}`);
  }
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('向量化模型返回了无法解析的响应');
  }
  const rows = Array.isArray(parsed?.data) ? [...parsed.data] : [];
  rows.sort((a, b) => Number(a?.index || 0) - Number(b?.index || 0));
  const vectors = rows.map((row) => {
    const embedding = row?.embedding;
    if (!Array.isArray(embedding) || !embedding.length) {
      throw new Error('向量化模型未返回有效向量');
    }
    return embedding.map((value: unknown) => Number(value));
  });
  if (vectors.length !== texts.length) {
    throw new Error(`向量化模型返回条数与输入不一致（${vectors.length}/${texts.length}）`);
  }
  const dimension = vectors[0]?.length || 0;
  if (!dimension || vectors.some((vector) => vector.length !== dimension)) {
    throw new Error('向量化模型返回了维度不一致的向量');
  }
  return {
    model: String(parsed?.model || modelName || '').trim(),
    dimension,
    vectors,
  };
}

export async function embedText(
  text: string,
  config: EmbeddingEndpointConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ model: string; dimension: number; vector: number[] }> {
  const result = await embedTexts([text], config, fetchImpl);
  return { model: result.model, dimension: result.dimension, vector: result.vectors[0] };
}
