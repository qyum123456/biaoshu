export type TextModelProvider = 'deepseek' | 'custom';
export type ConfiguredTextModelProvider = TextModelProvider;
export type AiRequestMode = 'normal' | 'stream';
export type UpdateChannel = 'github' | 'cloudflare';

export interface TextModelConfig {
  api_key: string;
  base_url: string;
  model_name: string;
  context_length_limit: number;
  concurrency_limit: number;
  request_mode: AiRequestMode;
}

export type TextModelProfiles = Record<TextModelProvider, TextModelConfig>;

export interface AiConfig extends TextModelConfig {
  text_model_provider: ConfiguredTextModelProvider;
  text_model_profiles: TextModelProfiles;
}

export interface ConfigSaveResult {
  success: boolean;
  message: string;
  config_path?: string;
}

export interface ModelListResult {
  success: boolean;
  message: string;
  models: string[];
}


export type FileParserProvider = 'local' | 'mineru';

export interface VectorEndpointConfig {
  api_key: string;
  base_url: string;
  model_name: string;
  timeout_ms?: number;
}

export interface FileParserConfig {
  provider: FileParserProvider;
  mineru_token?: string;
  mineru_model?: 'vlm' | 'pipeline';
  mineru_ocr?: boolean;
  mineru_formula?: boolean;
  mineru_table?: boolean;
  mineru_language?: string;
}

export interface AgentModeScenariosConfig {
  existing_plan_expansion_original_outline_extraction: boolean;
}

export interface ClientConfig extends AiConfig {
  embedding_model: VectorEndpointConfig;
  rerank_model: VectorEndpointConfig;
  file_parser: FileParserConfig;
  agent_mode_scenarios: AgentModeScenariosConfig;
  update_channel?: UpdateChannel;
  gpu_hardware_acceleration_enabled?: boolean;
  gpu_hardware_acceleration_configured?: boolean;
  export_format?: import('./exportFormat').ExportFormatConfig;
  default_export_template_id?: string | null;
  developer_mode?: boolean;
  developer_token_stats_auto_open?: boolean;
  activeProjectId?: number | null;
  text_request_queue_limit?: number;
}
