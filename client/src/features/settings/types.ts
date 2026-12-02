import type { AgentModeScenariosConfig, ConfiguredTextModelProvider, FileParserConfig, TextModelConfig, TextModelProfiles, UpdateChannel, VectorEndpointConfig } from '../../shared/types';

export interface SettingsPageState {
  textModel: Omit<TextModelConfig, 'context_length_limit' | 'concurrency_limit'> & {
    context_length_limit: number | '';
    concurrency_limit: number | '';
    provider: ConfiguredTextModelProvider;
  };
  textModelProfiles: TextModelProfiles;
  fileParser: FileParserConfig;
  embeddingModel: VectorEndpointConfig;
  rerankModel: VectorEndpointConfig;
  agentModeScenarios: AgentModeScenariosConfig;
  general: {
    developer_mode: boolean;
    developer_token_stats_auto_open: boolean;
    update_channel: UpdateChannel;
    gpu_hardware_acceleration_enabled: boolean;
    gpu_hardware_acceleration_configured: boolean;
    text_request_queue_limit: number | '';
  };
}
