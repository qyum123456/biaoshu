import { useEffect, useRef, useState } from 'react';
import { FloatingToolbar, InputWithAction, useToast } from '../../../shared/ui';
import type { FloatingToolbarGroup } from '../../../shared/ui';
import { useSystemSettings, useSaveSystemSettings } from '../../../shared/api/system-settings';
import { useAuth } from '../../../shared/api/auth';
import { useTheme } from '../../../shared/theme/ThemeProvider';
import type { ThemeMode } from '../../../shared/theme/theme';
import { readSidebarLayout, writeSidebarLayout, SIDEBAR_LAYOUT_EVENT, type SidebarLayout } from '../../../shared/ui/sidebarLayout';
import { useAgentStatus, useRunAgentSelfCheck, useRestartAgent, agentPhaseMeta, agentStepStatusMeta, type AgentSelfCheckReport } from '../../../shared/api/agent';
import logoUrl from '../../../../assets/logo.svg';
import type { AgentModeScenariosConfig, AiRequestMode, ClientConfig, FileParserConfig, FileParserProvider, TextModelConfig, TextModelProfiles, TextModelProvider, UpdateChannel, VectorEndpointConfig } from '../../../shared/types';
import { backfillKnowledgeEmbeddings, getKnowledgeEmbeddingsStatus, type KnowledgeDocumentVectorIndexStatus } from '../../../shared/api/knowledge-base';
import {
  createCollapsedFolderIds,
  formatFolderVectorSummary,
  formatFolderVectorTitle,
  formatVectorIndexUpdatedAt,
  groupKnowledgeDocumentVectorIndexes,
  isFolderExpanded,
  LEGACY_VECTOR_REBUILD_HINT,
  needsLegacyVectorRebuildHint,
  toggleFolderExpanded,
} from '../vectorIndexGroups';
import { testEmbeddingModel, testRerankModel } from '../../../shared/api/config';
import type { SettingsPageState } from '../types';
import { AiDiagnosticsPanel } from '../components/AiDiagnosticsPanel';

import PromptManagementPage from '../../prompt-management/pages/PromptManagementPage';

type SettingsTab = 'prompts' | 'basic' | 'general' | 'text-model' | 'vector-model' | 'file-parser' | 'agent' | 'ai-diagnostics';
type AgentSelfCheckUiStatus = 'untested' | 'checking' | 'normal' | 'busy' | 'error';

const settingsTabs: Array<{ id: SettingsTab; label: string }> = [
  { id: 'prompts', label: '提示词管理' },
  { id: 'basic', label: '基本设置' },
  { id: 'general', label: '通用' },
  { id: 'text-model', label: '文本模型' },
  { id: 'vector-model', label: '向量化与重排' },
  { id: 'file-parser', label: '文件解析' },
  { id: 'agent', label: '智能体配置' },
  { id: 'ai-diagnostics', label: 'AI 任务诊断' },
];

const agentSelfCheckStatusMeta: Record<AgentSelfCheckUiStatus, { label: string; description: string }> = {
  untested: { label: '未检测', description: '点击自检后，会验证 OpenCode Server、AI proxy、已集成命令工具、当前文本模型和智能体输出链路。' },
  checking: { label: '检测中', description: '正在清理上一轮自检日志，并校验工具环境与极简智能体任务。' },
  normal: { label: '正常', description: '智能体链路和关键集成工具已通过自检，可以用于目录修复等 Agent 能力。' },
  busy: { label: '忙碌', description: 'Agent 正在处理其他任务，本次自检已跳过；这不是 OpenCode 故障。' },
  error: { label: '异常', description: '智能体链路自检失败，请查看下方错误详情。' },
};

const defaultAgentModeScenarios: AgentModeScenariosConfig = {
  existing_plan_expansion_original_outline_extraction: true,
};

function normalizeUpdateChannel(value?: string): UpdateChannel {
  return value === 'cloudflare' ? 'cloudflare' : 'github';
}

function normalizeAgentModeScenarios(value?: Partial<AgentModeScenariosConfig>): AgentModeScenariosConfig {
  return {
    existing_plan_expansion_original_outline_extraction: value?.existing_plan_expansion_original_outline_extraction === undefined
      ? defaultAgentModeScenarios.existing_plan_expansion_original_outline_extraction
      : Boolean(value.existing_plan_expansion_original_outline_extraction),
  };
}

const textModelProviders: Array<{ value: TextModelProvider; label: string }> = [
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'custom', label: '自定义' },
];

const aiRequestModeOptions: Array<{ value: AiRequestMode; label: string }> = [
  { value: 'normal', label: '普通请求' },
  { value: 'stream', label: '流式请求' },
];

const DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT = 400000;
const DEFAULT_TEXT_CONCURRENCY_LIMIT = 10;
const DEFAULT_TEXT_REQUEST_QUEUE_LIMIT = 24;

const textProviderDefaults: Record<TextModelProvider, TextModelConfig> = {
  deepseek: { api_key: '', base_url: 'https://api.deepseek.com', model_name: 'deepseek-chat', context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT, concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT, request_mode: 'stream' },
  custom: { api_key: '', base_url: '', model_name: '', context_length_limit: DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT, concurrency_limit: DEFAULT_TEXT_CONCURRENCY_LIMIT, request_mode: 'stream' },
};

const textProviderApiKeyUrls: Partial<Record<TextModelProvider, string>> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
};

function normalizeTextProvider(provider?: string): TextModelProvider {
  return provider === 'custom' ? 'custom' : 'deepseek';
}

function createDefaultTextModelProfiles(): TextModelProfiles {
  return textModelProviders.reduce((profiles, provider) => ({
    ...profiles,
    [provider.value]: { ...textProviderDefaults[provider.value] },
  }), {} as TextModelProfiles);
}

function normalizeAiRequestMode(value?: AiRequestMode): AiRequestMode {
  return value === 'normal' ? 'normal' : 'stream';
}

function normalizeTextContextLengthLimit(value?: number | string): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : DEFAULT_TEXT_CONTEXT_LENGTH_LIMIT;
}

function normalizeTextConcurrencyLimit(value?: number | string): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : DEFAULT_TEXT_CONCURRENCY_LIMIT;
}

function parseTextContextLengthInput(value: string): number | '' {
  if (value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.floor(number)) : '';
}

function parseTextConcurrencyLimitInput(value: string): number | '' {
  if (value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.round(number)) : '';
}

function normalizeTextRequestQueueLimit(value?: number | string): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : DEFAULT_TEXT_REQUEST_QUEUE_LIMIT;
}

function parseTextRequestQueueLimitInput(value: string): number | '' {
  if (value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.round(number)) : '';
}

function normalizeTextModelProfile(provider: string | undefined, profile?: Partial<TextModelConfig>): TextModelConfig {
  const normalizedProvider = normalizeTextProvider(provider);
  const defaults = textProviderDefaults[normalizedProvider];
  const source = normalizedProvider === provider ? profile : undefined;
  const baseUrl = normalizedProvider === 'custom' ? source?.base_url ?? defaults.base_url : defaults.base_url;
  return {
    api_key: source?.api_key ?? defaults.api_key,
    base_url: baseUrl,
    model_name: source?.model_name ?? defaults.model_name,
    context_length_limit: normalizeTextContextLengthLimit(source?.context_length_limit ?? defaults.context_length_limit),
    concurrency_limit: normalizeTextConcurrencyLimit(source?.concurrency_limit ?? defaults.concurrency_limit),
    request_mode: normalizeAiRequestMode(source?.request_mode ?? defaults.request_mode),
  };
}

function normalizeTextModelProfiles(
  profiles?: Partial<Record<string, Partial<TextModelConfig> | undefined>>,
): TextModelProfiles {
  return textModelProviders.reduce((normalizedProfiles, provider) => ({
    ...normalizedProfiles,
    [provider.value]: normalizeTextModelProfile(provider.value, profiles?.[provider.value]),
  }), {} as TextModelProfiles);
}

function textProfileFromState(textModel: SettingsPageState['textModel']): TextModelConfig {
  return {
    api_key: textModel.api_key,
    base_url: textModel.provider === 'custom' ? textModel.base_url : textProviderDefaults[textModel.provider].base_url,
    model_name: textModel.model_name,
    context_length_limit: normalizeTextContextLengthLimit(textModel.context_length_limit),
    concurrency_limit: normalizeTextConcurrencyLimit(textModel.concurrency_limit),
    request_mode: textModel.request_mode,
  };
}

function normalizeFileParserProvider(provider?: string): FileParserProvider {
  return provider === 'mineru' || provider === 'mineru-accurate-api' ? 'mineru' : 'local';
}

const mineruLanguages = [
  { value: 'ch', label: '中英文' },
  { value: 'chinese_cht', label: '繁体中文' },
  { value: 'en', label: '英文' },
  { value: 'japan', label: '日文' },
  { value: 'korean', label: '韩文' },
  { value: 'latin', label: '拉丁语系' },
  { value: 'cyrillic', label: '西里尔语系' },
  { value: 'arabic', label: '阿拉伯语系' },
];

function readFileParser(parser?: Partial<FileParserConfig> | null) {
  const language = mineruLanguages.some((item) => item.value === parser?.mineru_language)
    ? parser?.mineru_language || 'ch'
    : 'ch';
  return {
    provider: normalizeFileParserProvider(parser?.provider),
    mineru_token: parser?.mineru_token || '',
    mineru_model: parser?.mineru_model === 'pipeline' ? 'pipeline' as const : 'vlm' as const,
    mineru_ocr: parser?.mineru_ocr !== false,
    mineru_formula: parser?.mineru_formula !== false,
    mineru_table: parser?.mineru_table !== false,
    mineru_language: language,
  };
}

const initialState: SettingsPageState = {
  textModel: {
    provider: 'deepseek',
    ...textProviderDefaults.deepseek,
  },
  textModelProfiles: createDefaultTextModelProfiles(),
  fileParser: readFileParser(null),
  embeddingModel: { api_key: '', base_url: 'http://192.168.1.52:8001/v1/embeddings', model_name: 'bge' },
  rerankModel: { api_key: '', base_url: 'http://192.168.1.52:8001/v1/rerank', model_name: 'bge' },
  agentModeScenarios: { ...defaultAgentModeScenarios },
  general: {
    developer_mode: false,
    developer_token_stats_auto_open: false,
    update_channel: 'github',
    gpu_hardware_acceleration_enabled: true,
    gpu_hardware_acceleration_configured: true,
    text_request_queue_limit: DEFAULT_TEXT_REQUEST_QUEUE_LIMIT,
  },
};

function readVectorEndpoint(
  source: Partial<VectorEndpointConfig> | null | undefined,
  fallbackUrl: string,
  fallbackModel: string,
): VectorEndpointConfig {
  return {
    api_key: String(source?.api_key || ''),
    base_url: String(source?.base_url || fallbackUrl),
    model_name: String(source?.model_name || fallbackModel),
    timeout_ms: source?.timeout_ms,
  };
}

interface SettingsPageProps {
  onDeveloperModeChange?: (developerMode: boolean) => void;
}

function SettingsPage({ onDeveloperModeChange }: SettingsPageProps) {
  const [state, setState] = useState<SettingsPageState>(initialState);
  const [activeTab, setActiveTab] = useState<SettingsTab>('basic');
  const [savedConfig, setSavedConfig] = useState<ClientConfig | null>(null);
  const [textModels, setTextModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState<'text' | null>(null);
  const [testingTextModel, setTestingTextModel] = useState(false);
  const [testingEmbeddingModel, setTestingEmbeddingModel] = useState(false);
  const [testingRerankModel, setTestingRerankModel] = useState(false);
  const [embeddingTestResult, setEmbeddingTestResult] = useState('');
  const [rerankTestResult, setRerankTestResult] = useState('');
  const [selfCheckReport, setSelfCheckReport] = useState<AgentSelfCheckReport | null>(null);
  const { showToast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { theme, setTheme } = useTheme();
  const [sidebarLayout, setSidebarLayout] = useState<SidebarLayout>(() => readSidebarLayout());

  useEffect(() => {
    const onLayout = (event: Event) => {
      const next = (event as CustomEvent<SidebarLayout>).detail;
      if (next === 'classic' || next === 'compact') setSidebarLayout(next);
    };
    window.addEventListener(SIDEBAR_LAYOUT_EVENT, onLayout);
    return () => window.removeEventListener(SIDEBAR_LAYOUT_EVENT, onLayout);
  }, []);

  // 智能体运维：sidecar 状态轮询（仅 agent tab 激活时）+ 自检/重启 mutation。
  // 桌面 bridge 的 window.yibiao.agent.* 在 Web 是 no-op，这里直连 server routes/agent.ts。
  const agentStatusQuery = useAgentStatus(activeTab === 'agent');
  const selfCheckMutation = useRunAgentSelfCheck();
  const restartMutation = useRestartAgent();

  // 基本设置（系统名称 + Logo）：独立于模型配置 state，走 system-settings 接口。
  const { data: systemSettings } = useSystemSettings();
  const saveSystemSettingsMutation = useSaveSystemSettings();
  const [draftSystemName, setDraftSystemName] = useState('');
  const [draftLogoDataUrl, setDraftLogoDataUrl] = useState<string | null>(null);
  const [basicDirty, setBasicDirty] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void loadTextConfig();
  }, []);

  // 基本设置：服务端配置首次载入（或保存后刷新）时，同步到本地草稿。
  useEffect(() => {
    if (systemSettings) {
      setDraftSystemName(systemSettings.systemName);
      setDraftLogoDataUrl(systemSettings.logoDataUrl);
      setBasicDirty(false);
    }
  }, [systemSettings]);

  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('请选择图片文件', 'error');
      return;
    }
    // 限制 1MB：data URL 直接入库 + 每次接口带回，过大会撑大 app_config 与请求体。
    if (file.size > 1024 * 1024) {
      showToast('Logo 图片不能超过 1MB', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setDraftLogoDataUrl(typeof reader.result === 'string' ? reader.result : null);
      setBasicDirty(true);
    };
    reader.onerror = () => showToast('读取图片失败', 'error');
    reader.readAsDataURL(file);
    // 清空 value 允许重复选同一文件再次触发 change。
    e.target.value = '';
  };

  const handleClearLogo = () => {
    setDraftLogoDataUrl(null);
    setBasicDirty(true);
  };

  const handleSaveBasic = async () => {
    const trimmed = draftSystemName.trim();
    if (!trimmed) {
      showToast('系统名称不能为空', 'error');
      return;
    }
    try {
      await saveSystemSettingsMutation.mutateAsync({ systemName: trimmed, logoDataUrl: draftLogoDataUrl });
      showToast('基本设置已保存', 'success');
      setBasicDirty(false);
    } catch (err) {
      const e = err as { response?: { data?: { message?: string } } };
      showToast(e.response?.data?.message || '保存失败', 'error');
    }
  };

  const loadTextConfig = async () => {
    try {
      const config = await window.yibiao?.config.load();
      if (!config) {
        return;
      }

      const textProvider = normalizeTextProvider(config.text_model_provider);
      const textModelProfiles = normalizeTextModelProfiles(config.text_model_profiles);
      const activeTextProfile = normalizeTextModelProfile(textProvider, textModelProfiles[textProvider]);

      setState((prev) => ({
        ...prev,
        textModel: {
          provider: textProvider,
          ...activeTextProfile,
        },
        textModelProfiles,
        fileParser: readFileParser(config.file_parser),
        embeddingModel: readVectorEndpoint(config.embedding_model, 'http://192.168.1.52:8001/v1/embeddings', 'bge'),
        rerankModel: readVectorEndpoint(config.rerank_model, 'http://192.168.1.52:8001/v1/rerank', 'bge'),
        agentModeScenarios: normalizeAgentModeScenarios(config.agent_mode_scenarios),
        general: {
          developer_mode: Boolean(config.developer_mode),
          developer_token_stats_auto_open: Boolean(config.developer_token_stats_auto_open),
          update_channel: normalizeUpdateChannel(config.update_channel),
          gpu_hardware_acceleration_enabled: Boolean(config.gpu_hardware_acceleration_enabled),
          gpu_hardware_acceleration_configured: Boolean(config.gpu_hardware_acceleration_configured),
          text_request_queue_limit: normalizeTextRequestQueueLimit(config.text_request_queue_limit),
        },
      }));
      setSavedConfig(config);
      onDeveloperModeChange?.(Boolean(config.developer_mode));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '加载客户端配置失败';
      showToast(errorMessage, 'error');
    }
  };

  const getCurrentTextModelProfiles = (): TextModelProfiles => ({
    ...state.textModelProfiles,
    [state.textModel.provider]: textProfileFromState(state.textModel),
  });

  const createClientConfig = (): ClientConfig => {
    const textModelProfiles = getCurrentTextModelProfiles();
    const activeTextProfile = textModelProfiles[state.textModel.provider]
      || normalizeTextModelProfile(state.textModel.provider);

    return {
      text_model_provider: state.textModel.provider,
      text_model_profiles: textModelProfiles,
      api_key: activeTextProfile.api_key,
      base_url: activeTextProfile.base_url,
      model_name: activeTextProfile.model_name,
      context_length_limit: activeTextProfile.context_length_limit,
      concurrency_limit: activeTextProfile.concurrency_limit,
      request_mode: activeTextProfile.request_mode,
      file_parser: readFileParser(state.fileParser),
      embedding_model: readVectorEndpoint(state.embeddingModel, 'http://192.168.1.52:8001/v1/embeddings', 'bge'),
      rerank_model: readVectorEndpoint(state.rerankModel, 'http://192.168.1.52:8001/v1/rerank', 'bge'),
      agent_mode_scenarios: state.agentModeScenarios,
      update_channel: state.general.update_channel,
      gpu_hardware_acceleration_enabled: state.general.gpu_hardware_acceleration_enabled,
      gpu_hardware_acceleration_configured: state.general.gpu_hardware_acceleration_configured,
      developer_mode: state.general.developer_mode,
      developer_token_stats_auto_open: state.general.developer_token_stats_auto_open,
      text_request_queue_limit: normalizeTextRequestQueueLimit(state.general.text_request_queue_limit),
    };
  };

  // 按角色选择保存通道：管理员→平台配置（PUT /config，落 api_key/base_url/并发/全局队列上限等
  // 平台级字段）；普通用户→个人偏好白名单（PUT /config/user，仅 provider 选择等）。这是
  // text_request_queue_limit 等平台字段能真正落库 + 热生效的唯一路径（getLiveTextRequestQueueLimit
  // 读 appConfigCache，只有 saveAppConfig 会刷新它）。
  const persistConfig = (config: ClientConfig) => {
    const bridge = window.yibiao?.config;
    const saveFn = isAdmin ? bridge?.savePlatform : bridge?.save;
    return saveFn?.(config);
  };

  const saveClientConfig = async (config: ClientConfig) => {
    try {
      const result = await persistConfig(config);
      showToast(result?.success ? '配置已保存' : result?.message || '配置保存失败', result?.success ? 'success' : 'error');
      if (result?.success) {
        setSavedConfig(config);
        onDeveloperModeChange?.(Boolean(config.developer_mode));
      }
      return Boolean(result?.success);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '配置保存失败';
      showToast(errorMessage, 'error');
      return false;
    }
  };

  const testVectorEndpoint = async (kind: 'embedding' | 'rerank') => {
    const isEmbedding = kind === 'embedding';
    const setBusy = isEmbedding ? setTestingEmbeddingModel : setTestingRerankModel;
    const setResult = isEmbedding ? setEmbeddingTestResult : setRerankTestResult;
    const endpoint = isEmbedding ? state.embeddingModel : state.rerankModel;
    const label = isEmbedding ? '向量化模型' : '重排模型';
    try {
      setBusy(true);
      setResult('测试中…');
      const config = createClientConfig();
      if (isAdmin) {
        const saved = await persistConfig(config);
        if (saved?.success) {
          setSavedConfig(config);
        }
      }
      const result = isEmbedding
        ? await testEmbeddingModel(endpoint)
        : await testRerankModel(endpoint);
      setResult(result.message || (result.success ? `${label}测试成功` : `${label}测试失败`));
      showToast(result.message || (result.success ? `${label}测试成功` : `${label}测试失败`), result.success ? 'success' : 'error');
    } catch (error) {
      const message = error instanceof Error ? error.message : `${label}测试失败`;
      setResult(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveTextConfig = async () => {
    await saveClientConfig(createClientConfig());
  };

  const updateDeveloperMode = (developerMode: boolean) => {
    setState((prev) => ({
      ...prev,
      general: { ...prev.general, developer_mode: developerMode },
    }));
    onDeveloperModeChange?.(developerMode);
  };

  const updateDeveloperTokenStatsAutoOpen = (autoOpen: boolean) => {
    setState((prev) => ({
      ...prev,
      general: { ...prev.general, developer_token_stats_auto_open: autoOpen },
    }));
  };

  const updateGpuHardwareAcceleration = (enabled: boolean) => {
    setState((prev) => ({
      ...prev,
      general: {
        ...prev.general,
        gpu_hardware_acceleration_enabled: enabled,
        gpu_hardware_acceleration_configured: true,
      },
    }));
  };

  const updateAgentModeScenario = (key: keyof AgentModeScenariosConfig, enabled: boolean) => {
    setState((prev) => ({
      ...prev,
      agentModeScenarios: {
        ...prev.agentModeScenarios,
        [key]: enabled,
      },
    }));
  };

  const updateTextModelProvider = (provider: TextModelProvider) => {
    setTextModels([]);
    setState((prev) => ({
      ...prev,
      textModelProfiles: {
        ...prev.textModelProfiles,
        [prev.textModel.provider]: textProfileFromState(prev.textModel),
      },
      textModel: {
        provider,
        ...normalizeTextModelProfile(provider, prev.textModelProfiles[provider]),
      },
    }));
  };

  const updateTextModelConfig = (partial: Partial<Omit<SettingsPageState['textModel'], 'provider'>>, options: { clearModels?: boolean } = {}) => {
    if (options.clearModels) {
      setTextModels([]);
    }

    setState((prev) => ({
      ...prev,
      ...(() => {
        const textModel = { ...prev.textModel, ...partial };
        return {
          textModel,
          textModelProfiles: {
            ...prev.textModelProfiles,
            [prev.textModel.provider]: textProfileFromState(textModel),
          },
        };
      })(),
    }));
  };

  const openTextProviderApiKeyPage = async () => {
    const url = textProviderApiKeyUrls[state.textModel.provider];
    if (!url) {
      showToast('自定义服务商没有预置 API Key 获取页面', 'info');
      return;
    }

    try {
      const result = await window.yibiao?.openExternal(url);
      if (result && !result.success) {
        showToast(result.message || '打开 API Key 获取页面失败', 'error');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '打开 API Key 获取页面失败', 'error');
    }
  };

  const testTextConfig = async () => {
    try {
      setTestingTextModel(true);
      const config = createClientConfig();
      const result = await persistConfig(config);
      if (result?.success) {
        setSavedConfig(config);
      }
      const content = await window.yibiao?.ai.chat({
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0,
        timeout_ms: 30000,
        timeout_message: '文本模型测试超时，请检查 Base URL、API Key 或模型名称',
        logTitle: '文本模型测试',
      });
      const reply = (content || '').trim();
      showToast(reply ? `测试成功：${reply.slice(0, 160)}` : '测试成功', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '测试失败', 'error');
    } finally {
      setTestingTextModel(false);
    }
  };

  const runAgentSelfCheck = async () => {
    if (selfCheckMutation.isPending) return;

    try {
      setSelfCheckReport(null);

      const config = createClientConfig();
      const saveResult = await persistConfig(config);
      if (!saveResult?.success) {
        throw new Error(saveResult?.message || '保存当前文本模型配置失败，无法执行智能体自检');
      }
      setSavedConfig(config);
      onDeveloperModeChange?.(Boolean(config.developer_mode));

      const report = await selfCheckMutation.mutateAsync();
      setSelfCheckReport(report);
      const ok = report.overall === 'pass';
      const skipped = report.overall === 'warn';
      showToast(
        ok ? '智能体自检通过' : skipped ? 'Agent 正忙，自检已跳过' : '智能体自检失败',
        ok ? 'success' : skipped ? 'info' : 'error'
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : '智能体自检失败', 'error');
    }
  };

  const exportAgentSelfCheckReport = () => {
    if (!selfCheckReport) return;
    try {
      const blob = new Blob([JSON.stringify(selfCheckReport, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `agent-self-check-${(selfCheckReport.finished_at || new Date().toISOString()).replace(/[:.]/g, '-')}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      showToast('智能体自检报告已导出', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导出智能体自检报告失败', 'error');
    }
  };

  const restartAgentSidecar = async () => {
    if (restartMutation.isPending) return;
    try {
      await restartMutation.mutateAsync();
      showToast('Agent sidecar 重启指令已发出', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重启 Agent sidecar 失败', 'error');
    }
  };

  const saveFileParserConfig = async () => {
    if (state.fileParser.provider === 'mineru' && !state.fileParser.mineru_token?.trim()) {
      showToast('使用 MinerU 时请填写 MinerU Token', 'error');
      return;
    }
    await saveClientConfig(createClientConfig());
  };

  const fetchTextModels = async () => {
    try {
      setLoadingModels('text');
      const result = await window.yibiao?.config.listModels(createClientConfig());
      const models = result?.models || [];
      setTextModels(models);
      if (result?.success && models.length > 0) {
        setState((prev) => ({
          ...prev,
          ...(() => {
            const textModel = models.includes(prev.textModel.model_name)
              ? prev.textModel
              : { ...prev.textModel, model_name: models[0] };
            return {
              textModel,
              textModelProfiles: {
                ...prev.textModelProfiles,
                [prev.textModel.provider]: textProfileFromState(textModel),
              },
            };
          })(),
        }));
      }
      showToast(result?.message || `获取到 ${result?.models.length || 0} 个文本模型`, result?.success ? 'success' : 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '获取文本模型失败', 'error');
    } finally {
      setLoadingModels(null);
    }
  };

  const isActiveTabDirty = () => {
    if (!savedConfig) {
      return false;
    }

    if (activeTab === 'text-model') {
      return JSON.stringify({
        provider: state.textModel.provider,
        profiles: getCurrentTextModelProfiles(),
        text_request_queue_limit: normalizeTextRequestQueueLimit(state.general.text_request_queue_limit),
      }) !== JSON.stringify({
        provider: savedConfig.text_model_provider,
        profiles: normalizeTextModelProfiles(savedConfig.text_model_profiles),
        text_request_queue_limit: normalizeTextRequestQueueLimit(savedConfig.text_request_queue_limit),
      });
    }

    if (activeTab === 'general') {
      return JSON.stringify({
        developer_mode: Boolean(state.general.developer_mode),
        developer_token_stats_auto_open: Boolean(state.general.developer_token_stats_auto_open),
        update_channel: state.general.update_channel,
        gpu_hardware_acceleration_enabled: Boolean(state.general.gpu_hardware_acceleration_enabled),
        gpu_hardware_acceleration_configured: Boolean(state.general.gpu_hardware_acceleration_configured),
      }) !== JSON.stringify({
        developer_mode: Boolean(savedConfig.developer_mode),
        developer_token_stats_auto_open: Boolean(savedConfig.developer_token_stats_auto_open),
        update_channel: normalizeUpdateChannel(savedConfig.update_channel),
        gpu_hardware_acceleration_enabled: Boolean(savedConfig.gpu_hardware_acceleration_enabled),
        gpu_hardware_acceleration_configured: Boolean(savedConfig.gpu_hardware_acceleration_configured),
      });
    }

    if (activeTab === 'file-parser') {
      return JSON.stringify(readFileParser(state.fileParser)) !== JSON.stringify(readFileParser(savedConfig.file_parser));
    }

    if (activeTab === 'agent') {
      return JSON.stringify(state.agentModeScenarios) !== JSON.stringify(normalizeAgentModeScenarios(savedConfig.agent_mode_scenarios));
    }

    if (activeTab === 'vector-model') {
      return JSON.stringify({
        embedding: readVectorEndpoint(state.embeddingModel, 'http://192.168.1.52:8001/v1/embeddings', 'bge'),
        rerank: readVectorEndpoint(state.rerankModel, 'http://192.168.1.52:8001/v1/rerank', 'bge'),
      }) !== JSON.stringify({
        embedding: readVectorEndpoint(savedConfig.embedding_model, 'http://192.168.1.52:8001/v1/embeddings', 'bge'),
        rerank: readVectorEndpoint(savedConfig.rerank_model, 'http://192.168.1.52:8001/v1/rerank', 'bge'),
      });
    }

    return false;
  };

  const openDeveloperTokenStatsWindow = async () => {
    const nextConfig = createClientConfig();
    if (!nextConfig.developer_mode) {
      showToast('请先开启开发者模式', 'info');
      return;
    }

    if (!savedConfig?.developer_mode || isActiveTabDirty()) {
      const saved = await saveClientConfig(nextConfig);
      if (!saved) {
        return;
      }
    }

    try {
      const result = await window.yibiao?.developerTokenStats.openWindow();
      showToast(result?.success ? '已打开 Token 统计小窗' : '打开 Token 统计小窗失败', result?.success ? 'success' : 'error');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '打开 Token 统计小窗失败', 'error');
    }
  };

  const saveActiveTabConfig = async () => {
    if (activeTab === 'general') {
      const nextConfig = createClientConfig();
      const previousGpuEnabled = Boolean(savedConfig?.gpu_hardware_acceleration_enabled);
      const nextGpuEnabled = Boolean(state.general.gpu_hardware_acceleration_enabled);

      if (!previousGpuEnabled && nextGpuEnabled) {
        const saved = await saveClientConfig({
          ...nextConfig,
          gpu_hardware_acceleration_enabled: false,
          gpu_hardware_acceleration_configured: true,
        });
        if (saved) {
          try {
            const result = await window.yibiao?.startGpuHardwareAccelerationTrial();
            if (!result?.success) {
              throw new Error('GPU 硬件加速试启用失败');
            }
            showToast('即将重启试用 GPU 硬件加速', 'info');
          } catch (error) {
            setState((prev) => ({
              ...prev,
              general: {
                ...prev.general,
                gpu_hardware_acceleration_enabled: false,
                gpu_hardware_acceleration_configured: true,
              },
            }));
            const message = error instanceof Error ? error.message : 'GPU 硬件加速试启用失败';
            showToast(`${message}，已保持关闭，请稍后重试。`, 'error');
          }
        }
        return;
      }

      const saved = await saveClientConfig(nextConfig);
      if (saved && previousGpuEnabled !== nextGpuEnabled) {
        showToast(nextGpuEnabled ? 'GPU 硬件加速将在重启后启用' : 'GPU 硬件加速将在重启后关闭', 'info');
      }
      return;
    }
    if (activeTab === 'text-model') {
      await saveTextConfig();
      return;
    }
    if (activeTab === 'file-parser') {
      await saveFileParserConfig();
      return;
    }
    if (activeTab === 'agent') {
      await saveClientConfig(createClientConfig());
      return;
    }
    if (activeTab === 'vector-model') {
      await saveClientConfig(createClientConfig());
    }
  };

  const canSaveActiveTab = activeTab === 'general' || activeTab === 'text-model' || activeTab === 'vector-model' || activeTab === 'file-parser' || activeTab === 'agent';
  const activeTabDirty = isActiveTabDirty();
  const currentTextProviderDefault = textProviderDefaults[state.textModel.provider];
  const agentSelfCheckStatus: AgentSelfCheckUiStatus = selfCheckMutation.isPending
    ? 'checking'
    : !selfCheckReport
      ? 'untested'
      : selfCheckReport.overall === 'pass'
        ? 'normal'
        : selfCheckReport.overall === 'warn'
          ? 'busy'
          : 'error';
  const currentAgentSelfCheckStatus = agentSelfCheckStatusMeta[agentSelfCheckStatus];
  const settingsToolbarGroups: FloatingToolbarGroup[] = canSaveActiveTab
    ? [
        {
          id: 'settings-save-state',
          actions: [
            {
              id: 'save-state',
              label: activeTabDirty ? '未保存' : '已保存',
              variant: 'ghost',
              disabled: true,
              onClick: () => undefined,
            },
          ],
        },
        {
          id: 'settings-save-action',
          actions: [
            {
              id: 'save',
              label: '保存',
              variant: 'primary',
              disabled: !activeTabDirty,
              tooltip: activeTabDirty ? '保存当前设置' : '当前设置已保存',
              onClick: saveActiveTabConfig,
            },
          ],
        },
      ]
    : [];

  return (
    <div className="settings-page">
      <div className="settings-page-scroll">
        <div className="settings-tab-shell" role="tablist" aria-label="设置分类">
          {settingsTabs.filter((tab) => (tab.id !== 'ai-diagnostics' && tab.id !== 'prompts') || user?.role === 'admin').map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`settings-tab ${activeTab === tab.id ? 'is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
              role="tab"
              aria-selected={activeTab === tab.id}
            >
              {tab.label}
            </button>
          ))}
        </div>

      {activeTab === 'prompts' && user?.role === 'admin' && <PromptManagementPage />}
      {activeTab === 'basic' && (
        <section className="settings-page-section">
          <div className="settings-section-title">
            <span />
            <strong>基本设置</strong>
          </div>
          <div className="settings-list">
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>系统 Logo</strong>
                <span>显示在侧边栏与登录页。建议正方形 PNG/SVG，不超过 1MB；留空将使用默认图标。</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img
                  src={draftLogoDataUrl || logoUrl}
                  alt=""
                  style={{ width: 48, height: 48, objectFit: 'contain', borderRadius: 12, border: '1px solid var(--yb-border-soft)', background: '#fafafa' }}
                />
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleLogoFileChange}
                  style={{ display: 'none' }}
                />
                <button type="button" className="inline-action" onClick={() => logoInputRef.current?.click()}>
                  选择图片
                </button>
                {draftLogoDataUrl && (
                  <button type="button" className="inline-action" onClick={handleClearLogo}>
                    清除
                  </button>
                )}
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>系统名称</strong>
                <span>显示在侧边栏品牌区与登录页标题。</span>
              </div>
              <input
                type="text"
                value={draftSystemName}
                onChange={(e) => { setDraftSystemName(e.target.value); setBasicDirty(true); }}
                placeholder="请输入系统名称"
              />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy" />
              <div className="settings-action-cell">
                <button
                  type="button"
                  className="inline-action"
                  onClick={() => void handleSaveBasic()}
                  disabled={saveSystemSettingsMutation.isPending || !basicDirty}
                >
                  {saveSystemSettingsMutation.isPending ? '保存中…' : '保存基本设置'}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'general' && (
        <section className="settings-page-section">
          <div className="settings-section-title">
            <span />
            <strong>通用</strong>
          </div>
          <div className="settings-list">
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>显示语言</strong>
                <span>界面文案目前只有简体中文，没有其他语言可切换。</span>
              </div>
              <div className="settings-static-value">简体中文</div>
            </div>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>应用主题</strong>
                <span>切换深色或浅色模式，设置后全站生效</span>
              </div>
              <select value={theme} onChange={(event) => setTheme(event.target.value as ThemeMode)}>
                <option value="light">浅色模式</option>
                <option value="soc-dark">深色模式</option>
              </select>
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>侧边栏布局</strong>
                <span>经典布局显示菜单文字，紧凑布局只保留图标</span>
              </div>
              <select
                value={sidebarLayout}
                onChange={(event) => {
                  const next = event.target.value === 'compact' ? 'compact' : 'classic';
                  setSidebarLayout(next);
                  writeSidebarLayout(next);
                }}
              >
                <option value="classic">经典布局</option>
                <option value="compact">紧凑布局</option>
              </select>
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>GPU 硬件加速</strong>
                <span>启用后界面可能更流畅；极少数电脑启用后会闪退，关闭后兼容性更好。修改后需重启生效。</span>
              </div>
              <span className="yb-switch-control">
                <input
                  type="checkbox"
                  checked={state.general.gpu_hardware_acceleration_enabled}
                  onChange={(event) => updateGpuHardwareAcceleration(event.target.checked)}
                />
                <span className="yb-switch-track" aria-hidden="true">
                  <span className="yb-switch-thumb" />
                </span>
              </span>
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>开发者模式</strong>
                <span>会打乱既有工作流，生成大量日志占用磁盘空间，<strong>非专业人士请勿开启</strong></span>
              </div>
              <span className="yb-switch-control">
                <input
                  type="checkbox"
                  checked={state.general.developer_mode}
                  onChange={(event) => updateDeveloperMode(event.target.checked)}
                />
                <span className="yb-switch-track" aria-hidden="true">
                  <span className="yb-switch-thumb" />
                </span>
              </span>
            </label>
            {state.general.developer_mode && (
              <>
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>默认打开 Token 统计小窗</strong>
                    <span>开启后，应用下次启动时自动打开开发者 Token 统计悬浮窗</span>
                  </div>
                  <span className="yb-switch-control">
                    <input
                      type="checkbox"
                      checked={state.general.developer_token_stats_auto_open}
                      onChange={(event) => updateDeveloperTokenStatsAutoOpen(event.target.checked)}
                    />
                    <span className="yb-switch-track" aria-hidden="true">
                      <span className="yb-switch-thumb" />
                    </span>
                  </span>
                </label>
                <div className="settings-row">
                  <div className="settings-row-copy">
                    <strong>Token 统计小窗</strong>
                    <span>半透明悬浮展示文本模型输入、输出、总量、缓存命中和请求次数</span>
                  </div>
                  <div className="settings-action-cell">
                    <button type="button" className="inline-action" onClick={openDeveloperTokenStatsWindow}>
                      打开 Token 统计小窗
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {activeTab === 'text-model' && (
        <section className="settings-page-section">
          <div className="settings-section-title">
            <span />
            <strong>文本模型配置</strong>
          </div>
          <div className="settings-list">
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>服务提供商</strong>
                <span>选择服务商会自动使用预置 Base URL；只有自定义服务商允许修改</span>
              </div>
              <select
                value={state.textModel.provider}
                onChange={(event) => updateTextModelProvider(event.target.value as TextModelProvider)}
              >
                {textModelProviders.map((provider) => (
                  <option value={provider.value} key={provider.value}>{provider.label}</option>
                ))}
              </select>
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>Base URL</strong>
                <span>OpenAI Like 接口地址，用于文本生成和分析任务</span>
              </div>
              <input
                type="text"
                value={state.textModel.base_url}
                placeholder={currentTextProviderDefault.base_url || '例如 https://api.openai.com/v1'}
                onChange={(event) => updateTextModelConfig({ base_url: event.target.value }, { clearModels: true })}
                disabled={state.textModel.provider !== 'custom'}
              />
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>API Key</strong>
                <span>仅保存在本机配置文件中，不暴露给 Renderer 以外的原始能力</span>
              </div>
              <InputWithAction
                type="password"
                value={state.textModel.api_key}
                placeholder="请输入文本模型 API Key"
                onChange={(event) => updateTextModelConfig({ api_key: event.target.value }, { clearModels: true })}
                actionLabel="获取"
                actionTitle="打开当前服务商的 API Key 获取页面"
                actionDisabled={!textProviderApiKeyUrls[state.textModel.provider]}
                onAction={() => { void openTextProviderApiKeyPage(); }}
              />
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>模型名称</strong>
                <span>可手动录入，也可从当前 Base URL 拉取可用模型</span>
              </div>
              <div className="settings-control-with-action">
                {textModels.length > 0 ? (
                  <select
                    value={state.textModel.model_name}
                    onChange={(event) => updateTextModelConfig({ model_name: event.target.value })}
                  >
                    {textModels.map((model) => <option value={model} key={model}>{model}</option>)}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={state.textModel.model_name}
                    placeholder="例如 deepseek-chat"
                    onChange={(event) => updateTextModelConfig({ model_name: event.target.value })}
                  />
                )}
                <button
                  type="button"
                  className="inline-action"
                  onClick={fetchTextModels}
                  disabled={loadingModels === 'text'}
                >
                  {loadingModels === 'text' && <span className="inline-spinner" aria-hidden="true" />}
                  {loadingModels === 'text' ? '获取中' : '获取'}
                </button>
                <button type="button" className="inline-action" onClick={testTextConfig} disabled={testingTextModel}>
                  {testingTextModel && <span className="inline-spinner" aria-hidden="true" />}
                  {testingTextModel ? '测试中' : '测试'}
                </button>
              </div>
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>上下文长度限制</strong>
                <span>配置所选模型的上下文长度，在处理长文本时会自动截断，分批处理</span>
              </div>
              <input
                type="number"
                min={1}
                step={1}
                value={state.textModel.context_length_limit}
                placeholder="400000"
                onChange={(event) => updateTextModelConfig({ context_length_limit: parseTextContextLengthInput(event.target.value) })}
              />
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>任务并发上限</strong>
                <span>单个正文生成任务同时并发的章节数（任务级）</span>
              </div>
              <input
                type="number"
                min={1}
                step={1}
                value={state.textModel.concurrency_limit}
                placeholder="10"
                onChange={(event) => updateTextModelConfig({ concurrency_limit: parseTextConcurrencyLimitInput(event.target.value) })}
              />
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>全局请求队列上限</strong>
                <span>全局·进程级·影响所有并发任务：所有任务共享的上游 AI 请求并发池上限，超出后自动排队（热生效，无需重启）</span>
              </div>
              <input
                type="number"
                min={1}
                step={1}
                value={state.general.text_request_queue_limit}
                placeholder="24"
                onChange={(event) => setState((prev) => ({ ...prev, general: { ...prev.general, text_request_queue_limit: parseTextRequestQueueLimitInput(event.target.value) } }))}
              />
            </label>
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>请求方式</strong>
                <span>流式请求只影响后端调用方式，应用仍等待完整结果后继续流程</span>
              </div>
              <select
                value={state.textModel.request_mode}
                onChange={(event) => updateTextModelConfig({ request_mode: event.target.value as AiRequestMode })}
              >
                {aiRequestModeOptions.map((option) => (
                  <option value={option.value} key={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          </div>
        </section>
      )}

      {activeTab === 'vector-model' && (
        <section className="settings-page-section">
          <div className="settings-section-title">
            <span />
            <strong>向量化与重排模型</strong>
          </div>
          <div className="settings-list">
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>说明</strong>
                <span>向量化用于同义/改写召回，重排用于对「字面命中 + 向量命中」重新排序。二者都是字面检索的补充；服务或向量库不可用时会自动回退到字面检索。保存配置不会改写已生成的标书正文。若模型变更导致向量维度变化，请在下方重建知识库向量索引，避免混用不同维度。</span>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>向量化 Base URL</strong>
                <span>兼容 OpenAI 的 embeddings 接口，例如 http://192.168.1.52:8001/v1/embeddings</span>
              </div>
              <input
                type="text"
                value={state.embeddingModel.base_url}
                placeholder="http://192.168.1.52:8001/v1/embeddings"
                onChange={(event) => setState((prev) => ({ ...prev, embeddingModel: { ...prev.embeddingModel, base_url: event.target.value } }))}
              />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>向量化模型名称</strong>
                <span>本地 vLLM 当前模型名为 bge（bge-m3，1024 维）</span>
              </div>
              <div className="settings-control-with-action">
                <input
                  type="text"
                  value={state.embeddingModel.model_name}
                  placeholder="bge"
                  onChange={(event) => setState((prev) => ({ ...prev, embeddingModel: { ...prev.embeddingModel, model_name: event.target.value } }))}
                />
                <button
                  type="button"
                  className="inline-action"
                  onClick={() => void testVectorEndpoint('embedding')}
                  disabled={testingEmbeddingModel}
                >
                  {testingEmbeddingModel && <span className="inline-spinner" aria-hidden="true" />}
                  {testingEmbeddingModel ? '测试中' : '测试'}
                </button>
              </div>
              {embeddingTestResult ? <span>{embeddingTestResult}</span> : null}
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>向量化 API Key</strong>
                <span>当前本地服务可不填；若接口需要鉴权再填写</span>
              </div>
              <input
                type="password"
                value={state.embeddingModel.api_key}
                placeholder="可选"
                onChange={(event) => setState((prev) => ({ ...prev, embeddingModel: { ...prev.embeddingModel, api_key: event.target.value } }))}
              />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>重排 Base URL</strong>
                <span>兼容 /v1/rerank 接口，例如 http://192.168.1.52:8001/v1/rerank</span>
              </div>
              <input
                type="text"
                value={state.rerankModel.base_url}
                placeholder="http://192.168.1.52:8001/v1/rerank"
                onChange={(event) => setState((prev) => ({ ...prev, rerankModel: { ...prev.rerankModel, base_url: event.target.value } }))}
              />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>重排模型名称</strong>
                <span>与向量化可以是同一服务上的模型名，当前为 bge</span>
              </div>
              <div className="settings-control-with-action">
                <input
                  type="text"
                  value={state.rerankModel.model_name}
                  placeholder="bge"
                  onChange={(event) => setState((prev) => ({ ...prev, rerankModel: { ...prev.rerankModel, model_name: event.target.value } }))}
                />
                <button
                  type="button"
                  className="inline-action"
                  onClick={() => void testVectorEndpoint('rerank')}
                  disabled={testingRerankModel}
                >
                  {testingRerankModel && <span className="inline-spinner" aria-hidden="true" />}
                  {testingRerankModel ? '测试中' : '测试'}
                </button>
              </div>
              {rerankTestResult ? <span>{rerankTestResult}</span> : null}
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>重排 API Key</strong>
                <span>当前本地服务可不填；若接口需要鉴权再填写</span>
              </div>
              <input
                type="password"
                value={state.rerankModel.api_key}
                placeholder="可选"
                onChange={(event) => setState((prev) => ({ ...prev, rerankModel: { ...prev.rerankModel, api_key: event.target.value } }))}
              />
            </div>
            <VectorIndexActions isAdmin={Boolean(isAdmin)} />
          </div>
        </section>
      )}

      {activeTab === 'file-parser' && (
        <section className="settings-page-section">
          <div className="settings-section-title">
            <span />
            <strong>文件解析配置</strong>
          </div>
          <div className="parser-layout">
            <div className="parser-compare">
              <button
                type="button"
                className={`parser-card${state.fileParser.provider === 'local' ? ' is-selected' : ''}`}
                onClick={() => setState((prev) => ({ ...prev, fileParser: { ...prev.fileParser, provider: 'local' } }))}
              >
                <div className="parser-card-head">
                  <strong>本地解析</strong>
                  <span>默认</span>
                </div>
                <p>Word、Excel 和带文字层的 PDF。速度快，不需要 Token。</p>
                <ul className="parser-facts">
                  <li><span>速度</span><b>快</b></li>
                  <li><span>Token</span><b>不需要</b></li>
                  <li><span>体积</span><b>不限</b></li>
                  <li><span>扫描件</span><b>不支持</b></li>
                </ul>
                <small>PDF、Word、WPS、Excel、Markdown</small>
              </button>
              <button
                type="button"
                className={`parser-card parser-card-accent${state.fileParser.provider === 'mineru' ? ' is-selected' : ''}`}
                onClick={() => setState((prev) => ({ ...prev, fileParser: { ...prev.fileParser, provider: 'mineru' } }))}
              >
                <div className="parser-card-head">
                  <strong>MinerU</strong>
                  <span>扫描件</span>
                </div>
                <p>复杂版式和扫描件。需要 Token，单文件不超过 200MB、200 页。</p>
                <ul className="parser-facts">
                  <li><span>速度</span><b>较慢</b></li>
                  <li><span>Token</span><b>需要</b></li>
                  <li><span>上限</span><b>200MB / 200页</b></li>
                  <li><span>扫描件</span><b>支持</b></li>
                </ul>
                <small>PDF、Word、PPT、图片、HTML。Excel 仍走本地解析。</small>
              </button>
            </div>

            {state.fileParser.provider === 'mineru' && (
              <div className="mineru-options">
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>MinerU Token</strong>
                    <span>在 mineru.net 的 API 管理页创建</span>
                  </div>
                  <input
                    type="password"
                    value={state.fileParser.mineru_token || ''}
                    placeholder="请输入 MinerU Token"
                    onChange={(event) => setState((prev) => ({
                      ...prev,
                      fileParser: { ...prev.fileParser, mineru_token: event.target.value },
                    }))}
                  />
                </label>
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>解析模型</strong>
                    <span>VLM 精度更高；Pipeline 更快</span>
                  </div>
                  <select
                    value={state.fileParser.mineru_model}
                    onChange={(event) => setState((prev) => ({
                      ...prev,
                      fileParser: { ...prev.fileParser, mineru_model: event.target.value === 'pipeline' ? 'pipeline' : 'vlm' },
                    }))}
                  >
                    <option value="vlm">VLM（推荐）</option>
                    <option value="pipeline">Pipeline</option>
                  </select>
                </label>
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>文档语言</strong>
                    <span>影响 OCR 识别，中文标书用中英文即可</span>
                  </div>
                  <select
                    value={state.fileParser.mineru_language}
                    onChange={(event) => setState((prev) => ({
                      ...prev,
                      fileParser: { ...prev.fileParser, mineru_language: event.target.value },
                    }))}
                  >
                    {mineruLanguages.map((item) => (
                      <option value={item.value} key={item.value}>{item.label}</option>
                    ))}
                  </select>
                </label>
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>开启 OCR</strong>
                    <span>扫描件和图片需要打开</span>
                  </div>
                  <span className="yb-switch-control">
                    <input
                      type="checkbox"
                      checked={state.fileParser.mineru_ocr !== false}
                      onChange={(event) => setState((prev) => ({
                        ...prev,
                        fileParser: { ...prev.fileParser, mineru_ocr: event.target.checked },
                      }))}
                    />
                    <span className="yb-switch-track" aria-hidden="true"><span className="yb-switch-thumb" /></span>
                  </span>
                </label>
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>识别公式</strong>
                    <span>关闭后公式按普通文字处理</span>
                  </div>
                  <span className="yb-switch-control">
                    <input
                      type="checkbox"
                      checked={state.fileParser.mineru_formula !== false}
                      onChange={(event) => setState((prev) => ({
                        ...prev,
                        fileParser: { ...prev.fileParser, mineru_formula: event.target.checked },
                      }))}
                    />
                    <span className="yb-switch-track" aria-hidden="true"><span className="yb-switch-thumb" /></span>
                  </span>
                </label>
                <label className="settings-row">
                  <div className="settings-row-copy">
                    <strong>识别表格</strong>
                    <span>招标文件里的表格建议保持打开</span>
                  </div>
                  <span className="yb-switch-control">
                    <input
                      type="checkbox"
                      checked={state.fileParser.mineru_table !== false}
                      onChange={(event) => setState((prev) => ({
                        ...prev,
                        fileParser: { ...prev.fileParser, mineru_table: event.target.checked },
                      }))}
                    />
                    <span className="yb-switch-track" aria-hidden="true"><span className="yb-switch-thumb" /></span>
                  </span>
                </label>
              </div>
            )}
          </div>
        </section>
      )}

      {activeTab === 'agent' && (
        <section className="settings-page-section">
          <div className="settings-section-title">
            <span />
            <strong>智能体配置</strong>
          </div>
          {(() => {
            const phase = agentStatusQuery.data?.phase || 'stopped';
            const phaseMeta = agentPhaseMeta[phase];
            const statusData = agentStatusQuery.data;
            const statusText = statusData
              ? (statusData.message || (statusData.available ? 'Agent sidecar 在线' : 'Agent sidecar 不可用——Agent 路径将自动降级'))
              : '正在读取 sidecar 状态…';
            return (
              <div className={`agent-self-check-status ${phaseMeta.cls}`}>
                <div>
                  <strong>Sidecar 状态：{phaseMeta.label}</strong>
                  <span>{statusText}</span>
                  {statusData?.active_task && (
                    <small>活动任务：{statusData.active_task.title}（{statusData.active_task.progress_text || statusData.active_task.stage || '进行中'}）</small>
                  )}
                  {statusData && !statusData.available && (
                    <small>未配置 YIBIAO_OPENCODE_BIN 或 sidecar 启动失败时显示「未启动/异常」，此时目录修复等 Agent 能力自动降级为 LLM 兜底，不影响主流程。</small>
                  )}
                </div>
                <em>{phaseMeta.label}</em>
              </div>
            );
          })()}
          <div className={`agent-self-check-status is-${agentSelfCheckStatus}`}>
            <div>
              <strong>智能体自检</strong>
              <span>{currentAgentSelfCheckStatus.description}</span>
            </div>
            <em>{currentAgentSelfCheckStatus.label}</em>
          </div>
          <div className="settings-list">
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>自检 / 重启</strong>
                <span>自检跑一个极简 Agent 任务，验证 OpenCode Server、AI proxy、命令工具、当前文本模型和输出校验链路；重启会终止当前 sidecar 并重新拉起（仅管理员）。</span>
              </div>
              <div className="settings-action-cell">
                <button type="button" className="inline-action" onClick={runAgentSelfCheck} disabled={selfCheckMutation.isPending || !isAdmin}>
                  {selfCheckMutation.isPending && <span className="inline-spinner" aria-hidden="true" />}
                  {selfCheckMutation.isPending ? '自检中' : '自检'}
                </button>
                <button type="button" className="inline-action" onClick={restartAgentSidecar} disabled={restartMutation.isPending || !isAdmin}>
                  {restartMutation.isPending && <span className="inline-spinner" aria-hidden="true" />}
                  {restartMutation.isPending ? '重启中' : '重启'}
                </button>
              </div>
            </div>
          </div>
          <div className="settings-section-title">
            <span />
            <strong>在以下场景启用智能体模式</strong>
          </div>
          <div className="settings-list">
            <label className="settings-row">
              <div className="settings-row-copy">
                <strong>已有方案扩写-旧目录提取</strong>
                <span>开启后，已有方案扩写会把原方案交给智能体完成旧目录提取和补漏；关闭后使用原有分段提取流程。</span>
              </div>
              <span className="yb-switch-control">
                <input
                  type="checkbox"
                  checked={state.agentModeScenarios.existing_plan_expansion_original_outline_extraction}
                  onChange={(event) => updateAgentModeScenario('existing_plan_expansion_original_outline_extraction', event.target.checked)}
                />
                <span className="yb-switch-track" aria-hidden="true">
                  <span className="yb-switch-thumb" />
                </span>
              </span>
            </label>
          </div>
          {selfCheckReport && (() => {
            const report = selfCheckReport;
            const overallCls = report.overall === 'pass' ? 'is-normal' : report.overall === 'warn' ? 'is-busy' : 'is-error';
            const headLabel = report.overall === 'pass' ? '自检通过' : report.overall === 'warn' ? '自检跳过' : '自检失败';
            const diag = (report.diagnostics || {}) as Record<string, unknown>;
            const summary = report.overall === 'pass'
              ? '智能体链路自检通过，可用于目录修复等 Agent 能力'
              : report.overall === 'warn'
                ? (diag.reason === 'busy' ? 'Agent 正在执行任务，自检已跳过（非故障）' : '自检已跳过')
                : String(diag.error || diag.stderr_tail || '智能体自检失败，请查看步骤详情');
            const startedMs = Date.parse(report.started_at);
            const finishedMs = Date.parse(report.finished_at);
            const durationSec = Number.isFinite(startedMs) && Number.isFinite(finishedMs) ? Math.max(0, Math.round((finishedMs - startedMs) / 1000)) : null;
            return (
              <div className={`agent-self-check-result ${overallCls}`}>
                <div className="agent-self-check-result-head">
                  <div>
                    <strong>{headLabel}</strong>
                    <span>{summary}</span>
                  </div>
                  <div className="agent-self-check-result-actions">
                    <small>{durationSec !== null ? `${durationSec} 秒` : report.finished_at}</small>
                    <button type="button" className="inline-action" onClick={exportAgentSelfCheckReport}>
                      导出报告
                    </button>
                  </div>
                </div>
                {report.steps.length > 0 && (
                  <div className="agent-self-check-steps">
                    {report.steps.map((step) => {
                      const meta = agentStepStatusMeta[step.status];
                      return (
                        <div className={`agent-self-check-step ${meta.cls}`} key={step.id}>
                          <strong>{step.label}</strong>
                          <span>{step.message || meta.label}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
                {report.overall !== 'pass' && Object.keys(diag).length > 0 && (
                  <pre>{JSON.stringify(diag, null, 2)}</pre>
                )}
              </div>
            );
          })()}
        </section>
      )}

      {activeTab === 'ai-diagnostics' && user?.role === 'admin' && <AiDiagnosticsPanel />}

      </div>
      <FloatingToolbar groups={settingsToolbarGroups} label="设置保存工具条" />
    </div>
  );
}

export default SettingsPage;


function parseStatusLabel(status?: string): string {
  switch (String(status || '').trim()) {
    case 'success':
      return '已解析';
    case 'error':
      return '解析失败';
    case 'pending':
      return '等待处理';
    default:
      return status ? `解析：${status}` : '未解析';
  }
}

function vectorStatusLabel(status?: string): string {
  switch (String(status || '').trim()) {
    case 'success':
      return '已索引';
    case 'partial':
      return '部分成功';
    case 'failed':
      return '失败';
    case 'skipped':
      return '已跳过';
    default:
      return '未索引';
  }
}

function VectorIndexActions({ isAdmin }: { isAdmin: boolean }) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [documents, setDocuments] = useState<KnowledgeDocumentVectorIndexStatus[]>([]);
  const [expandedFolderIds, setExpandedFolderIds] = useState<string[]>(() => createCollapsedFolderIds());
  const inFlight = useRef(false);
  const folders = groupKnowledgeDocumentVectorIndexes(documents);
  const showLegacyHint = needsLegacyVectorRebuildHint(documents);

  const formatBackfillMessage = (result: { success: boolean; message?: string; report?: Record<string, unknown> }) => {
    const report = result.report || {};
    const indexed = Number(report.indexed || 0);
    const skipped = Number(report.skipped || 0);
    const documentCount = Number(report.documents || 0);
    const needsReindex = Boolean(report.needsReindex);
    if (result.message && result.message.trim()) {
      return needsReindex ? `${result.message}。当前索引需要按新模型重建。` : result.message;
    }
    if (result.success) {
      return `已处理 ${documentCount} 份知识库文档：新索引 ${indexed} 条，跳过 ${skipped} 条`;
    }
    return '重建知识库向量索引失败';
  };

  const refreshStatus = async () => {
    if (!isAdmin) {
      setStatusText('仅管理员可查看向量索引状态');
      setDocuments([]);
      setExpandedFolderIds(createCollapsedFolderIds());
      return;
    }
    try {
      const status = await getKnowledgeEmbeddingsStatus();
      if (!status.ready) {
        setStatusText(status.reason || '向量库尚未就绪（需要在 Postgres 上安装并启用 pgvector，再执行迁移）');
        setDocuments(status.documents || []);
        return;
      }
      const meta = status.meta;
      if (!meta) {
        setStatusText('向量库已就绪，尚未建立索引');
      } else {
        setStatusText(`状态：${meta.status || 'idle'}；模型：${meta.modelName || '未记录'}；维度：${meta.dimension || 0}${meta.message ? `；${meta.message}` : ''}`);
      }
      setDocuments(status.documents || []);
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : '无法读取向量索引状态');
    }
  };

  useEffect(() => {
    void refreshStatus();
  }, []);

  const handleBackfill = async () => {
    if (!isAdmin) {
      showToast('仅管理员可重建知识库向量索引', 'error');
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await backfillKnowledgeEmbeddings();
      const message = formatBackfillMessage(result);
      setStatusText(message);
      showToast(message, result.success ? 'success' : 'error');
      await refreshStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : '重建知识库向量索引失败';
      setStatusText(message);
      showToast(message, 'error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <div className="settings-row">
        <div className="settings-row-copy">
          <strong>已有知识库向量索引</strong>
          <span>仅为已解析完成的知识库条目建立或更新向量，不会改写任何项目里的标书正文。解析成功不等于向量已建好。{statusText ? ` ${statusText}` : ''}</span>
        </div>
        <div className="settings-action-cell">
          <button type="button" className="inline-action" onClick={() => void handleBackfill()} disabled={busy || !isAdmin}>
            {busy ? '正在重建…' : '重建已有知识库向量索引'}
          </button>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <strong>各知识库文档向量状态</strong>
          <span>下面按知识库分组。默认收起，点击右侧「展开」可查看该知识库里每份文件的解析状态、向量状态和失败原因。仅管理员可见。{showLegacyHint ? ` ${LEGACY_VECTOR_REBUILD_HINT}` : ''}</span>
        </div>
      </div>
      {folders.length ? folders.map((folder) => {
        const expanded = isFolderExpanded(expandedFolderIds, folder.folderId);
        return (
          <div key={folder.folderId}>
            <div className="settings-row" style={{ gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '12px 16px', padding: '12px 36px', alignItems: 'center' }}>
              <div className="settings-row-copy" style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 12px' }}>
                <strong style={{ fontSize: '15px' }}>{formatFolderVectorTitle(folder.folderName, folder.folderKind)}</strong>
                <span>{formatFolderVectorSummary(folder)}</span>
              </div>
              <div className="settings-action-cell">
                <button
                  type="button"
                  className="inline-action"
                  aria-expanded={expanded}
                  onClick={() => setExpandedFolderIds((current) => toggleFolderExpanded(current, folder.folderId))}
                >
                  {expanded ? '收起' : '展开'}
                </button>
              </div>
            </div>
            {expanded ? folder.documents.map((document) => {
              const when = formatVectorIndexUpdatedAt(document.lastFailedAt || document.lastSuccessAt || document.lastAttemptAt);
              const counts = `已索引 ${document.indexedCount || 0}，跳过 ${document.skippedCount || 0}，失败 ${document.failedCount || 0}`;
              const reason = document.error ? `；原因：${document.error}` : (document.status === 'success' ? '；索引成功' : '');
              return (
                <div className="settings-row" key={document.documentId} style={{ gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px', padding: '8px 36px 8px 52px' }}>
                  <div className="settings-row-copy" style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 12px' }}>
                    <strong style={{ fontSize: '14px' }}>{document.fileName || document.documentId}</strong>
                    <span>
                      {parseStatusLabel(document.parseStatus)}；向量：{vectorStatusLabel(document.status)}；{counts}
                      {when ? `；最近更新 ${when}` : ''}
                      {reason}
                    </span>
                  </div>
                </div>
              );
            }) : null}
          </div>
        );
      }) : (
        <div className="settings-row">
          <div className="settings-row-copy">
            <strong>暂无知识库文档</strong>
            <span>上传并解析知识库后，这里会显示每个知识库的向量状态。</span>
          </div>
        </div>
      )}
    </>
  );
}
