/**
 * 模型预设配置
 *
 * 将硬编码的模型预设 URL 和名称集中管理，
 * 便于维护和扩展。
 *
 * @module config/model-presets
 */

/** 模型预设项 */
export interface ModelPreset {
  /** 模型名称 */
  name: string
  /** API Base URL */
  baseUrl: string
  /** Provider 显示名称 */
  provider: string
}

/** 国内模型预设列表 */
export const DOMESTIC_PRESETS: ModelPreset[] = [
  { name: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1', provider: 'DeepSeek' },
  { name: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.com/v1', provider: 'DeepSeek' },
  { name: 'qwen-max', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', provider: '通义千问' },
  { name: 'qwen-plus', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', provider: '通义千问' },
  { name: 'glm-4-plus', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', provider: '智谱GLM' },
  { name: 'glm-4-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', provider: '智谱GLM' },
  { name: 'doubao-pro-32k', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', provider: '豆包' },
  { name: 'doubao-pro-128k', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', provider: '豆包' },
  { name: 'moonshot-v1-8k', baseUrl: 'https://api.moonshot.cn/v1', provider: 'Moonshot' },
  { name: 'moonshot-v1-32k', baseUrl: 'https://api.moonshot.cn/v1', provider: 'Moonshot' },
  { name: 'yi-lightning', baseUrl: 'https://api.lingyiwanwu.com/v1', provider: '零一万物' },
  { name: 'minimax-m3', baseUrl: 'https://api.minimax.chat/v1', provider: 'MiniMax' },
]

/** 国外模型预设列表 */
export const OVERSEAS_PRESETS: ModelPreset[] = [
  { name: 'gpt-4o', baseUrl: 'https://api.openai.com/v1', provider: 'OpenAI' },
  { name: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', provider: 'OpenAI' },
  { name: 'gpt-4-turbo', baseUrl: 'https://api.openai.com/v1', provider: 'OpenAI' },
  { name: 'o1', baseUrl: 'https://api.openai.com/v1', provider: 'OpenAI' },
  { name: 'o1-mini', baseUrl: 'https://api.openai.com/v1', provider: 'OpenAI' },
  { name: 'claude-3-5-sonnet-20241022', baseUrl: 'https://api.anthropic.com/v1', provider: 'Anthropic' },
  { name: 'claude-3-opus-20240229', baseUrl: 'https://api.anthropic.com/v1', provider: 'Anthropic' },
  { name: 'gemini-2.0-flash', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', provider: 'Google' },
  { name: 'gemini-1.5-pro', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', provider: 'Google' },
]

/** 所有预设模型列表（国内 + 国外） */
export const PRESET_MODELS: ModelPreset[] = [...DOMESTIC_PRESETS, ...OVERSEAS_PRESETS]

/** 国内 Provider 标签集合 */
export const DOMESTIC_PROVIDERS = new Set(['DeepSeek', '通义千问', '智谱GLM', '豆包', 'Moonshot', '零一万物', 'MiniMax'])

/** 国外 Provider 标签集合 */
export const OVERSEAS_PROVIDERS = new Set(['OpenAI', 'Anthropic', 'Google'])