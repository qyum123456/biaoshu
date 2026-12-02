// 系统设置里的向量化/重排连通性探测：只请求模型接口，不写知识库或标书正文。
import { embedText, type EmbeddingEndpointConfig } from './embeddingsClient';
import { rerankDocuments, type RerankEndpointConfig } from './rerankClient';

export interface VectorEndpointInput {
  base_url?: string;
  model_name?: string;
  api_key?: string;
  timeout_ms?: number;
}

export interface VectorProbeResult {
  success: boolean;
  message: string;
  model?: string;
  dimension?: number;
  scores?: number[];
}

function mergeEndpoint(input: VectorEndpointInput | null | undefined, stored: VectorEndpointInput | null | undefined): EmbeddingEndpointConfig & RerankEndpointConfig {
  const src = input && typeof input === 'object' ? input : {};
  const cur = stored && typeof stored === 'object' ? stored : {};
  const timeout = Number(src.timeout_ms ?? cur.timeout_ms);
  return {
    base_url: String(src.base_url ?? cur.base_url ?? '').trim(),
    model_name: String(src.model_name ?? cur.model_name ?? '').trim(),
    api_key: String(src.api_key || cur.api_key || ''),
    timeout_ms: Number.isFinite(timeout) && timeout > 0 ? timeout : 20000,
  };
}

export async function probeEmbeddingModel(
  input: VectorEndpointInput | null | undefined,
  stored: VectorEndpointInput | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<VectorProbeResult> {
  const config = mergeEndpoint(input, stored);
  if (!config.base_url) {
    return { success: false, message: '请先填写向量化模型 Base URL' };
  }
  try {
    const result = await embedText('向量化模型连通性测试', config, fetchImpl);
    if (!result.dimension || !Array.isArray(result.vector) || result.vector.length !== result.dimension) {
      return { success: false, message: '向量化模型已响应，但未返回有效向量' };
    }
    const modelNote = result.model ? `（模型 ${result.model}）` : '';
    return {
      success: true,
      message: `向量化模型测试成功，返回 ${result.dimension} 维向量${modelNote}`,
      model: result.model,
      dimension: result.dimension,
    };
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : '向量化模型测试失败' };
  }
}

export async function probeRerankModel(
  input: VectorEndpointInput | null | undefined,
  stored: VectorEndpointInput | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<VectorProbeResult> {
  const config = mergeEndpoint(input, stored);
  if (!config.base_url) {
    return { success: false, message: '请先填写重排模型 Base URL' };
  }
  try {
    const ranked = await rerankDocuments(
      '向量重排连通性测试',
      ['相关文档示例：技术方案与实施路径', '无关内容示例：天气预报'],
      config,
      fetchImpl,
    );
    const scores = ranked.map((row) => row.relevanceScore).filter((value) => Number.isFinite(value));
    if (!scores.length) {
      return { success: false, message: '重排模型已响应，但未返回相关性分数' };
    }
    const sample = scores[0].toFixed(3);
    const modelNote = config.model_name ? `（模型 ${config.model_name}）` : '';
    return {
      success: true,
      message: `重排模型测试成功，返回 ${scores.length} 条相关性分数，例如 ${sample}${modelNote}`,
      scores,
      model: config.model_name,
    };
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : '重排模型测试失败' };
  }
}
