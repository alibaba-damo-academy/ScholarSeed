import type { PersonalApiProfile } from '../../../api.ts'

export const PREVIEW_MODELS = {
  profilesPath: '/api/serve/model-profiles',
  providersPath: '/api/serve/model-providers',
  logicalPath: '/preview/model-profiles.json',
  delayMs: 2_000,
  readFailure: 'preview_model_profiles_unavailable',
  readOnly: 'preview_model_profiles_read_only',
  notFound: 'preview_model_profile_not_found',
  disposed: 'preview_model_profiles_disposed',
} as const

export const PREVIEW_MODEL_SAMPLE: Omit<PersonalApiProfile, 'id'> = {
  name: '模拟只读连接 · 不执行模型',
  preview_name: '模拟只读连接 · 不执行模型',
  preset_id: '',
  provider: 'openai',
  wire_api: 'chat_completions',
  base_url: 'https://example.invalid/v1',
  authentication: 'api_key',
  oauth_provider: '',
  enabled: false,
  small_model_name: 'preview-text',
  has_api_key: false,
  has_headers: false,
  header_names: [],
  image_input: false,
  pdf_input: false,
  selected_models: [
    {
      id: 'preview-text',
      label: '模拟文本模型',
      context_window: 128_000,
      max_output_tokens: 4096,
      input_modalities: ['text'],
      reasoning_efforts: ['medium'],
    },
    {
      id: 'preview-vision',
      label: '模拟视觉声明（不执行）',
      context_window: 32_000,
      max_output_tokens: 2048,
      input_modalities: ['text', 'image'],
    },
  ],
}

export interface PreviewModelPolicy {
  read: 'sample' | 'empty' | 'delayed' | 'failed'
}
