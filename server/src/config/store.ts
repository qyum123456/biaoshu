// 配置持久化：AppConfig（平台级，含真实 AI key，管理员维护）+ UserConfig（个人偏好）。
// GET 合并两者并归一化；非管理员下发时脱敏 key；保存时空 key 不覆盖现有 key。
import type { PrismaClient } from '@prisma/client';
import { normalizeConfig, withAnalyticsIdentity, defaultConfig, type VectorModelConfig } from './normalize';

// 进程内缓存 AppConfig（避免每次 GET 都查库；save 时失效）。多实例部署需改 Redis，本期单实例够用。
let appConfigCache: any = null;

// Agent sidecar 配置版本号：saveAppConfig 检测到 context_length_limit 变更时自增。
// runtimeService.handleConfigChanged 比对前后版本号决定是否重启 sidecar（key/model 由 proxy 每请求直读免重启）。
let agentConfigVersion = 0;

export function getAgentConfigVersion(): number {
  return agentConfigVersion;
}

function clone(value: any): any {
  return JSON.parse(JSON.stringify(value));
}

function redactSecrets(config: any): any {
  const redacted = clone(config);
  if (redacted.text_model_profiles) {
    for (const provider of Object.keys(redacted.text_model_profiles)) {
      if (redacted.text_model_profiles[provider]) redacted.text_model_profiles[provider].api_key = '';
    }
  }
  if (redacted.file_parser) redacted.file_parser.mineru_token = '';
  if (redacted.embedding_model) redacted.embedding_model.api_key = '';
  if (redacted.rerank_model) redacted.rerank_model.api_key = '';
  redacted.api_key = '';
  return redacted;
}

async function readAppConfigRaw(prisma: PrismaClient): Promise<any> {
  if (appConfigCache) return appConfigCache;
  const row = await (prisma as any).appConfig.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, data: withAnalyticsIdentity(normalizeConfig(defaultConfig)) as any },
  });
  appConfigCache = row.data as any;
  return appConfigCache;
}

// 启动时预暖 appConfigCache（agent sidecar boot 需要 getLiveAgentAiConfig 立即可用，
// 否则冷启动时 cache 仍为 null → loadConfig() 返 null → sidecar 启动被误判为"配置缺失"）。
export async function primeAppConfigCache(prisma: PrismaClient): Promise<void> {
  await readAppConfigRaw(prisma);
}

export async function getFileParserSettings(prisma: PrismaClient): Promise<{
  provider: string;
  mineruToken: string;
  model: 'vlm' | 'pipeline';
  ocr: boolean;
  formula: boolean;
  table: boolean;
  language: string;
}> {
  const config = normalizeConfig(await readAppConfigRaw(prisma));
  const parser = config.file_parser || {};
  return {
    provider: String(parser.provider || 'local'),
    mineruToken: String(parser.mineru_token || ''),
    model: parser.mineru_model === 'pipeline' ? 'pipeline' : 'vlm',
    ocr: parser.mineru_ocr !== false,
    formula: parser.mineru_formula !== false,
    table: parser.mineru_table !== false,
    language: String(parser.mineru_language || 'ch'),
  };
}

async function readUserConfigRaw(prisma: PrismaClient, userId: number): Promise<any> {
  const row = await (prisma as any).userConfig.upsert({
    where: { userId },
    update: {},
    create: { userId, data: {} as any },
  });
  return (row.data as any) || {};
}

// 合并平台默认 + 个人覆盖，再走 normalizeConfig 派生扁平字段。保留真实 key（脱敏由调用方决定）。
export async function buildMerged(prisma: PrismaClient, userId: number): Promise<any> {
  const appRaw = await readAppConfigRaw(prisma);
  const userRaw = await readUserConfigRaw(prisma, userId);
  return normalizeConfig({ ...appRaw, ...userRaw });
}

// 管理员保存：深合并 profile/scenario，incoming 空 key 时保留现有 key（配合下发脱敏）。
export async function saveAppConfig(prisma: PrismaClient, incoming: any): Promise<{ success: boolean; message: string; config: any }> {
  const currentNorm = normalizeConfig(await readAppConfigRaw(prisma));
  const src = incoming && typeof incoming === 'object' ? incoming : {};

  const mergedTextProfiles: any = { ...(currentNorm.text_model_profiles || {}) };
  if (src.text_model_profiles && typeof src.text_model_profiles === 'object') {
    for (const provider of Object.keys(src.text_model_profiles)) {
      const cur = currentNorm.text_model_profiles?.[provider] || {};
      const inc = src.text_model_profiles[provider] || {};
      mergedTextProfiles[provider] = {
        ...cur,
        ...inc,
        api_key: inc.api_key ? inc.api_key : cur.api_key,
      };
    }
  }

  // 活动投影（扁平 text 字段）必须与合并后的 profiles 一致，
  // 否则 normalizeConfig 会从陈旧的扁平字段反推 active profile 从而覆盖 profile 里的 key。
  const activeTextProvider = src.text_model_provider || currentNorm.text_model_provider;
  const activeTextProfile = mergedTextProfiles[activeTextProvider] || currentNorm.text_model_profiles?.[activeTextProvider] || {};

  const currentParser = currentNorm.file_parser || {};
  const incomingParser = src.file_parser || {};
  const file_parser = {
    ...currentParser,
    ...incomingParser,
    provider: incomingParser.provider ?? currentParser.provider,
    mineru_token: incomingParser.mineru_token ? incomingParser.mineru_token : currentParser.mineru_token,
  };

  const mergeEndpoint = (current: any, incoming: any) => {
    const cur = current || {};
    const inc = incoming || {};
    if (!incoming) return cur;
    return {
      ...cur,
      ...inc,
      api_key: inc.api_key ? inc.api_key : cur.api_key,
    };
  };
  const embedding_model = mergeEndpoint(currentNorm.embedding_model, src.embedding_model);
  const rerank_model = mergeEndpoint(currentNorm.rerank_model, src.rerank_model);


  const merged = {
    ...currentNorm,
    ...src,
    text_model_profiles: mergedTextProfiles,
    api_key: activeTextProfile.api_key,
    base_url: activeTextProfile.base_url,
    model_name: activeTextProfile.model_name,
    context_length_limit: activeTextProfile.context_length_limit,
    concurrency_limit: activeTextProfile.concurrency_limit,
    request_mode: activeTextProfile.request_mode,
    file_parser,
    embedding_model,
    rerank_model,
    agent_mode_scenarios: { ...(currentNorm.agent_mode_scenarios || {}), ...(src.agent_mode_scenarios || {}) },
    analytics_client_id: src.analytics_client_id || currentNorm.analytics_client_id,
    analytics_created_at: src.analytics_created_at || currentNorm.analytics_created_at,
  };

  const nextConfig = withAnalyticsIdentity(normalizeConfig(merged));
  // context_length_limit 变更需要重启 opencode sidecar（写入 opencode.json 的 limit.context）。
  // key/model/base_url 不触发版本号——AI proxy 每请求 live 直读，无需重启。
  if (Number(normalizeConfig(currentNorm).context_length_limit) !== Number(nextConfig.context_length_limit)) {
    agentConfigVersion += 1;
  }
  await (prisma as any).appConfig.update({ where: { id: 1 }, data: { data: nextConfig as any } });
  appConfigCache = nextConfig;
  const previousEmbed = currentNorm.embedding_model || {};
  const nextEmbed = nextConfig.embedding_model || {};
  const embeddingIdentityChanged = String(previousEmbed.model_name || '') !== String(nextEmbed.model_name || '')
    || String(previousEmbed.base_url || '') !== String(nextEmbed.base_url || '');
  if (embeddingIdentityChanged) {
    try {
      await (prisma as any).$executeRawUnsafe(
        `INSERT INTO vector_index_meta (id, model_name, dimension, status, message, updated_at)
         VALUES (1, COALESCE((SELECT model_name FROM vector_index_meta WHERE id = 1), ''),
                 COALESCE((SELECT dimension FROM vector_index_meta WHERE id = 1), 0),
                 'needs_reindex', $1, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET status = 'needs_reindex', message = EXCLUDED.message, updated_at = CURRENT_TIMESTAMP`,
        '向量化模型已变更，需重建知识库向量索引；已生成的标书正文不会被改写',
      );
    } catch {
      // 扩展或表尚未就绪时忽略，回填/迁移后再处理。
    }
  }
  return { success: true, message: embeddingIdentityChanged
    ? '配置已保存。向量化模型已变更，已有向量将在下次索引或「重建向量索引」时按新模型重算，不会改写已生成的标书正文。'
    : '配置已保存', config: nextConfig };
}

// 个人偏好白名单：只允许偏好类字段，绝不写 key/profile 的密钥。
const USER_FIELD_WHITELIST = [
  'text_model_provider',
  'export_format',
  'default_export_template_id',
  'agent_mode_scenarios',
  'developer_mode',
  'developer_token_stats_auto_open',
  'file_parser',
];

export async function saveUserConfig(prisma: PrismaClient, userId: number, incoming: any): Promise<{ success: boolean; message: string; config: any }> {
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  const patch: any = {};
  for (const key of USER_FIELD_WHITELIST) {
    if (Object.prototype.hasOwnProperty.call(src, key)) {
      if (key === 'file_parser' && src.file_parser) {
        patch.file_parser = { provider: src.file_parser.provider };
      } else {
        patch[key] = src[key];
      }
    }
  }
  const current = await readUserConfigRaw(prisma, userId);
  const nextData = {
    ...current,
    ...patch,
    agent_mode_scenarios: { ...(current.agent_mode_scenarios || {}), ...(patch.agent_mode_scenarios || {}) },
  };
  await (prisma as any).userConfig.update({ where: { userId }, data: { data: nextData as any } });
  const merged = await buildMerged(prisma, userId);
  return { success: true, message: '个人偏好已保存', config: merged };
}

export { redactSecrets };

// 进程级文本请求队列上限（AI_TEXT_QUEUE_LIMIT）的实时读取：供 ai/service.ts 的 textRequestQueue
// 在每次 dequeue 时 live 取值，从而「设置页改完即热生效」而无需重启。appConfigCache 在每次
// saveAppConfig 后被刷新为归一化后的配置，故 text_request_queue_limit 始终是最新值。
// 兜底链：appConfigCache → AI_TEXT_QUEUE_LIMIT env → 24（与 normalize.ts 默认一致）。
export function getLiveTextRequestQueueLimit(): number {
  const cached = Number(appConfigCache?.text_request_queue_limit);
  if (Number.isFinite(cached) && cached > 0) return Math.round(cached);
  const env = Number(process.env.AI_TEXT_QUEUE_LIMIT);
  if (Number.isFinite(env) && env > 0) return Math.round(env);
  return 24;
}

// Agent AI proxy 每请求 live 读取的平台文本模型配置（api_key/model_name/base_url 等）。
// 复用平台统一 key——proxy HTTP 调用独立于 aiService.chat（需 SSE 字节级透传 + usage 捕获），
// 但配置来源与 aiService 同源（appConfigCache 经 normalizeConfig 派生扁平字段）。
// 冷启动时 appConfigCache 可能是未归一化的 raw——这里每次归一化兜底，保证扁平字段可用。
export interface AgentAiConfig {
  api_key: string;
  model_name: string;
  base_url: string;
  text_model_provider: string;
  context_length_limit: number;
  concurrency_limit: number;
  request_mode: string;
  developer_mode: boolean;
}

export function getLiveAgentAiConfig(): AgentAiConfig | null {
  if (!appConfigCache) return null;
  const normalized = normalizeConfig(appConfigCache);
  return {
    api_key: normalized.api_key || '',
    model_name: normalized.model_name || '',
    base_url: normalized.base_url || '',
    text_model_provider: normalized.text_model_provider || '',
    context_length_limit: Number(normalized.context_length_limit || 0),
    concurrency_limit: Number(normalized.concurrency_limit || 0),
    request_mode: normalized.request_mode || '',
    developer_mode: Boolean(normalized.developer_mode),
  };
}

export interface SystemSettings {
  systemName: string;
  logoDataUrl: string | null;
}

// 基本设置（系统名称 + Logo）：从 AppConfig.data 读写。system_name/logo_data_url 已纳入
// normalizeConfig，故普通 saveAppConfig 不会覆盖它们；这里单独读写并刷新 appConfigCache。
export async function getSystemSettings(prisma: PrismaClient): Promise<SystemSettings> {
  const raw = await readAppConfigRaw(prisma);
  const normalized = normalizeConfig(raw);
  return { systemName: normalized.system_name, logoDataUrl: normalized.logo_data_url ?? null };
}

export async function saveSystemSettings(
  prisma: PrismaClient,
  incoming: { systemName?: string; logoDataUrl?: string | null },
): Promise<SystemSettings> {
  const raw = await readAppConfigRaw(prisma);
  const patch: any = { ...raw };
  if (typeof incoming.systemName === 'string') {
    patch.system_name = incoming.systemName.trim();
  }
  if (incoming.logoDataUrl !== undefined) {
    patch.logo_data_url = incoming.logoDataUrl;
  }
  const nextConfig = normalizeConfig(patch);
  await (prisma as any).appConfig.update({ where: { id: 1 }, data: { data: nextConfig as any } });
  appConfigCache = nextConfig;
  return { systemName: nextConfig.system_name, logoDataUrl: nextConfig.logo_data_url ?? null };
}

export function getLiveVectorModelConfig(): VectorModelConfig {
  const normalized = normalizeConfig(appConfigCache || defaultConfig);
  return {
    embedding_model: normalized.embedding_model,
    rerank_model: normalized.rerank_model,
  };
}

export type { VectorModelConfig, VectorEndpointConfig } from './normalize';
