/**
 * LLM 调用参数集中配置
 *
 * 所有 LLM 相关的默认参数统一在此管理，
 * 优先级：环境变量 > config.json > 代码默认值。
 * 敏感信息（API Key）仅从环境变量读取。
 *
 * P2-17 修复：改为惰性初始化，避免 import 时立即调用 getConfig()。
 * P2-16 修复：所有 parseInt 调用添加 radix=10。
 *
 * @module config/llm
 */

import { getConfig } from './loader.js'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** P2-17 修复：惰性获取 LLM 配置，避免模块加载时副作用 */
let _llmConfig: ReturnType<typeof getConfig>['llm'] | null = null
function getLlmConfig() {
  if (!_llmConfig) {
    _llmConfig = getConfig().llm
  }
  return _llmConfig
}

/** 默认 Provider */
export const DEFAULT_PROVIDER = (process.env.LLM_PROVIDER ?? getLlmConfig().provider) as 'anthropic' | 'openai'

/** 默认模型名称 */
export const DEFAULT_MODEL = process.env.LLM_DEFAULT_MODEL ?? getLlmConfig().defaultModel

/** 压缩用默认模型 */
export const COMPACTION_MODEL = process.env.LLM_COMPACTION_MODEL ?? getLlmConfig().compactionModel

/** 默认 Base URL */
export const DEFAULT_BASE_URL = process.env.LLM_BASE_URL ?? (getLlmConfig().baseURL ?? undefined)

/** 模型信息接口 */
export interface ModelInfo {
  maxContextTokens?: number
  maxOutputTokens?: number
  contextWindow?: number
}

/**
 * 根据模型名称推断模型参数
 *
 * 使用 includes 做模糊匹配，匹配顺序很重要：
 * 更具体的模式应放在更前面（如 claude-sonnet-4 应在 claude-sonnet 之前匹配）。
 *
 * @param model - 模型名称
 * @returns 推断的模型参数
 */
export function inferModelInfo(model: string): ModelInfo {
  const m = model.toLowerCase()

  // === SenseNova 系列 ===
  if (m.includes('sensenova')) {
    if (m.includes('flash')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  // === OpenAI 系列 ===
  // o1 / o3 系列（独立模型线，必须在 gpt-4 之前检查，避免被 gpt-4 拦截）
  if (m.includes('o1') || m.includes('o3')) {
    return { maxContextTokens: 200000, maxOutputTokens: 100000, contextWindow: 200000 }
  }
  // gpt-4o 系列（必须在 gpt-4 之前匹配，因为 'gpt-4o' 包含 'gpt-4'）
  if (m.includes('gpt-4o')) {
    return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
  }
  // gpt-4-turbo（maxOutputTokens 为 4096，不同于 gpt-4o 的 16384）
  if (m.includes('gpt-4-turbo')) {
    return { maxContextTokens: 128000, maxOutputTokens: 4096, contextWindow: 128000 }
  }
  // gpt-4 通用
  if (m.includes('gpt-4')) {
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }
  // gpt-5
  if (m.includes('gpt-5')) {
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  // === Anthropic 系列 ===
  // claude-sonnet-4（必须在 claude-sonnet 之前匹配，输出上限 16384）
  if (m.includes('claude-sonnet-4') || m.includes('claude-4-sonnet')) {
    return { maxContextTokens: 200000, maxOutputTokens: 16384, contextWindow: 200000 }
  }
  // claude-opus-4（输出上限 16384）
  if (m.includes('claude-opus-4') || m.includes('claude-4-opus')) {
    return { maxContextTokens: 200000, maxOutputTokens: 16384, contextWindow: 200000 }
  }
  // claude-3.5-sonnet / claude-3-5-sonnet（输出上限 8192）
  if (m.includes('3.5-sonnet') || m.includes('3-5-sonnet')) {
    return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
  }
  // claude-3.5-haiku / claude-3-5-haiku（输出上限 8192）
  if (m.includes('3.5-haiku') || m.includes('3-5-haiku')) {
    return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
  }
  // claude-sonnet 通用（如 claude-3-sonnet）
  if (m.includes('sonnet')) {
    return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
  }
  // claude-opus 通用
  if (m.includes('opus')) {
    return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
  }
  // claude-haiku 通用
  if (m.includes('haiku')) {
    return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
  }
  // claude 通用
  if (m.includes('claude')) {
    return { maxContextTokens: 100000, maxOutputTokens: 4096, contextWindow: 100000 }
  }

  // === DeepSeek 系列 ===
  if (m.includes('deepseek')) {
    // deepseek-reasoner / deepseek-r1（推理模型，输出上限 16384）
    if (m.includes('reasoner') || m.includes('r1')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    // deepseek-chat / deepseek-v3（通用模型，输出上限 8192）
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  // === GLM 系列 ===
  if (m.includes('glm')) {
    // glm-4-flash（输出上限 4096）
    if (m.includes('flash')) {
      return { maxContextTokens: 128000, maxOutputTokens: 4096, contextWindow: 128000 }
    }
    // glm-4 / glm-5（输出上限 16384）
    if (m.includes('4') || m.includes('5')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    return { maxContextTokens: 65536, maxOutputTokens: 8192, contextWindow: 65536 }
  }

  // === Qwen 系列 ===
  if (m.includes('qwen')) {
    // qwen-max（上下文窗口较小）
    if (m.includes('max')) {
      return { maxContextTokens: 32768, maxOutputTokens: 8192, contextWindow: 32768 }
    }
    // qwen / qwen2.5 / qwen3
    return { maxContextTokens: 131072, maxOutputTokens: 8192, contextWindow: 131072 }
  }

  // === Gemini 系列 ===
  if (m.includes('gemini')) {
    // gemini-1.5-pro（超长上下文）
    if (m.includes('1.5-pro') || m.includes('1-5-pro')) {
      return { maxContextTokens: 2097152, maxOutputTokens: 8192, contextWindow: 2097152 }
    }
    // gemini / gemini-2 / gemini-2.5
    return { maxContextTokens: 1048576, maxOutputTokens: 8192, contextWindow: 1048576 }
  }

  // === Mistral 系列 ===
  // codestral（代码专用模型，超长上下文）
  if (m.includes('codestral')) {
    return { maxContextTokens: 256000, maxOutputTokens: 8192, contextWindow: 256000 }
  }
  if (m.includes('mistral')) {
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  // === Agnes 系列 ===
  if (m.includes('agnes')) {
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  // 默认值
  return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
}

/**
 * 代码默认值（用于来源检测）
 *
 * maxTokens 从 4096 更新为 8192，
 * 因为现代模型普遍支持更多输出 token。
 */
const CODE_DEFAULTS = {
  provider: 'anthropic',
  defaultModel: 'claude-sonnet-4-20250514',
  compactionModel: 'claude-sonnet-4-20250514',
  baseURL: null,
  maxTokens: 8192,
  compactionMaxTokens: 4096,
  compactionProvider: null,
  generatorMaxTokens: 4096,
  generatorTimeout: 60000,
  classifierMaxTokens: 2048,
  classifierTimeout: 30000,
  diagnosticianMaxTokens: 4096,
  diagnosticianTimeout: 60000,
  hookPromptMaxTokens: 1024,
  hookAgentMaxTokens: 2048,
  evaluatorMaxTokens: 1024,
  evaluatorTimeout: 30000,
  requestTimeout: 120000,
  maxRetries: 3,
  retryDelay: 1000,
  confirmTimeout: 60000,
  generalTemperature: 0,
  compactionTemperature: 0,
  generatorTemperature: 0.4,
  classifierTemperature: 0.3,
  diagnosticianTemperature: 0.3,
  evaluatorTemperature: 0,
}

/**
 * 获取模型感知的默认 maxTokens
 *
 * 优先级：环境变量 > config.json > inferModelInfo(模型) > 代码默认值
 *
 * @param model - 模型名称
 * @param configValue - config.json 中的 maxTokens 值
 * @param codeDefault - 代码默认值
 * @returns 最终的 maxTokens 值
 */
function getModelAwareMaxTokens(model: string, configValue: number, codeDefault: number): number {
  // 如果 config.json 中的值与代码默认值不同，说明用户已自定义，直接使用
  if (configValue !== codeDefault) {
    return configValue
  }
  // 否则尝试从模型信息中推断
  const modelInfo = inferModelInfo(model)
  return modelInfo.maxOutputTokens ?? codeDefault
}

/** 各模块 LLM 调用默认参数 */
export const LLM_DEFAULTS = {
  GENERAL: {
    maxTokens: parseInt(
      process.env.LLM_MAX_TOKENS
      ?? String(getModelAwareMaxTokens(DEFAULT_MODEL, getLlmConfig().maxTokens, CODE_DEFAULTS.maxTokens)),
      10),
    temperature: getLlmConfig().generalTemperature,
  },
  COMPACTION: {
    maxTokens: parseInt(process.env.LLM_COMPACTION_MAX_TOKENS ?? String(getLlmConfig().compactionMaxTokens), 10),
    temperature: getLlmConfig().compactionTemperature,
    provider: (process.env.LLM_COMPACTION_PROVIDER ?? getLlmConfig().compactionProvider ?? DEFAULT_PROVIDER) as 'anthropic' | 'openai',
  },
  GENERATOR: {
    maxTokens: parseInt(process.env.LLM_GENERATOR_MAX_TOKENS ?? String(getLlmConfig().generatorMaxTokens), 10),
    temperature: getLlmConfig().generatorTemperature,
    timeout: parseInt(process.env.LLM_GENERATOR_TIMEOUT ?? String(getLlmConfig().generatorTimeout), 10),
  },
  CLASSIFIER: {
    maxTokens: parseInt(process.env.LLM_CLASSIFIER_MAX_TOKENS ?? String(getLlmConfig().classifierMaxTokens), 10),
    temperature: getLlmConfig().classifierTemperature,
    timeout: parseInt(process.env.LLM_CLASSIFIER_TIMEOUT ?? String(getLlmConfig().classifierTimeout), 10),
  },
  DIAGNOSTICIAN: {
    maxTokens: parseInt(process.env.LLM_DIAGNOSTICIAN_MAX_TOKENS ?? String(getLlmConfig().diagnosticianMaxTokens), 10),
    temperature: getLlmConfig().diagnosticianTemperature,
    timeout: parseInt(process.env.LLM_DIAGNOSTICIAN_TIMEOUT ?? String(getLlmConfig().diagnosticianTimeout), 10),
  },
  HOOK_PROMPT: {
    maxTokens: parseInt(process.env.LLM_HOOK_PROMPT_MAX_TOKENS ?? String(getLlmConfig().hookPromptMaxTokens), 10),
  },
  HOOK_AGENT: {
    maxTokens: parseInt(process.env.LLM_HOOK_AGENT_MAX_TOKENS ?? String(getLlmConfig().hookAgentMaxTokens), 10),
  },
  EVALUATOR: {
    maxTokens: parseInt(process.env.LLM_EVALUATOR_MAX_TOKENS ?? String(getLlmConfig().evaluatorMaxTokens), 10),
    temperature: getLlmConfig().evaluatorTemperature,
    timeout: parseInt(process.env.LLM_EVALUATOR_TIMEOUT ?? String(getLlmConfig().evaluatorTimeout), 10),
  },
} as const

/** 请求超时 */
export const REQUEST_TIMEOUT = parseInt(process.env.LLM_REQUEST_TIMEOUT ?? String(getLlmConfig().requestTimeout), 10)

/** 重试参数 */
export const RETRY = {
  maxRetries: parseInt(process.env.LLM_MAX_RETRIES ?? String(getLlmConfig().maxRetries), 10),
  initialDelay: parseInt(process.env.LLM_RETRY_DELAY ?? String(getLlmConfig().retryDelay), 10),
} as const

/** 默认确认超时 */
export const DEFAULT_CONFIRM_TIMEOUT = getLlmConfig().confirmTimeout

type ConfigSource = '凭证存储 (.credentials.json)' | '环境变量 (.env)' | 'config.json' | '代码默认值' | '未配置'

function maskValue(key: string, value: unknown): string {
  const strValue = String(value ?? '')
  if (key.includes('API_KEY') || key.includes('SECRET') || key.includes('PASSWORD')) {
    if (strValue.length <= 8) return '***'
    return strValue.slice(0, 4) + '***' + strValue.slice(-4)
  }
  return strValue
}

function loadCredentialsFromStore(): { provider: string; model: string; baseURL: string; hasApiKey: boolean } | null {
  try {

    const credPath = path.join(os.homedir(), '.evo-forge', '.credentials.json')
    if (!fs.existsSync(credPath)) return null
    const data = JSON.parse(fs.readFileSync(credPath, 'utf-8'))
    const activeId = data.activeCredentialId
    const records = data.records || []
    const activeCred = activeId ? records.find((r: { id: number }) => r.id === activeId) : records[0]
    if (!activeCred) return null
    return {
      provider: activeCred.provider || '',
      model: activeCred.model || '',
      baseURL: activeCred.baseURL || '',
      hasApiKey: !!activeCred.apiKey,
    }
  } catch {
    return null
  }
}

/**
 * 打印 LLM 配置摘要
 *
 * 在启动时调用，显示每个配置项实际使用的值及其来源。
 * 敏感信息（如 API Key）会被脱敏处理。
 *
 * @param logger - 日志记录器
 */
export function printConfigSummary(logger: { info: (message: string) => void }) {
  if (process.env.LLM_CONFIG_SUMMARY === 'false') return

  const llmConfig = getLlmConfig()
  const credStore = loadCredentialsFromStore()
  const items: { key: string; value: string; source: ConfigSource }[] = []

  const envVars = [
    { key: 'LLM_PROVIDER', configKey: 'provider' as const },
    { key: 'LLM_DEFAULT_MODEL', configKey: 'defaultModel' as const },
    { key: 'LLM_COMPACTION_MODEL', configKey: 'compactionModel' as const },
    { key: 'LLM_BASE_URL', configKey: 'baseURL' as const },
    { key: 'LLM_MAX_TOKENS', configKey: 'maxTokens' as const },
    { key: 'LLM_REQUEST_TIMEOUT', configKey: 'requestTimeout' as const },
    { key: 'LLM_MAX_RETRIES', configKey: 'maxRetries' as const },
    { key: 'LLM_RETRY_DELAY', configKey: 'retryDelay' as const },
  ]

  for (const { key, configKey } of envVars) {
    const envValue = process.env[key]
    const configValue = llmConfig[configKey]
    const codeDefault = CODE_DEFAULTS[configKey]

    let displayValue: string
    let source: ConfigSource

    if (key === 'LLM_PROVIDER' && credStore?.provider) {
      displayValue = credStore.provider
      source = '凭证存储 (.credentials.json)'
    } else if (key === 'LLM_DEFAULT_MODEL' && credStore?.model) {
      displayValue = credStore.model
      source = '凭证存储 (.credentials.json)'
    } else if (key === 'LLM_COMPACTION_MODEL' && credStore?.model) {
      displayValue = credStore.model
      source = '凭证存储 (.credentials.json)'
    } else if (key === 'LLM_BASE_URL' && credStore?.baseURL) {
      displayValue = maskValue(key, credStore.baseURL)
      source = '凭证存储 (.credentials.json)'
    } else if (typeof envValue === 'string' && envValue !== '') {
      displayValue = key === 'LLM_BASE_URL' ? maskValue(key, envValue) : envValue
      source = '环境变量 (.env)'
    } else if (configValue !== codeDefault) {
      displayValue = String(configValue ?? '')
      source = 'config.json'
    } else {
      displayValue = String(codeDefault ?? '')
      source = '代码默认值'
    }

    items.push({ key, value: displayValue, source })
  }

  items.push({
    key: 'LLM_API_KEY',
    value: credStore?.hasApiKey || process.env.LLM_API_KEY ? '***' : '',
    source: credStore?.hasApiKey ? '凭证存储 (.credentials.json)' : process.env.LLM_API_KEY ? '环境变量 (.env)' : '未配置',
  })

  const maxKeyLength = Math.max(...items.map(i => i.key.length))
  const maxValueLength = Math.max(...items.map(i => i.value.length))

  logger.info('\n' + '='.repeat(70))
  logger.info('📋 LLM 配置摘要')
  logger.info('='.repeat(70))

  const header = ` ${'配置项'.padEnd(maxKeyLength)} | ${'值'.padEnd(maxValueLength)} | 来源`
  logger.info(header)
  logger.info('-'.repeat(70))

  for (const item of items) {
    const keyCol = ` ${item.key.padEnd(maxKeyLength)}`
    const valueCol = ` ${item.value.padEnd(maxValueLength)}`
    const sourceCol = ` ${item.source}`
    logger.info(`${keyCol} |${valueCol} |${sourceCol}`)
  }

  logger.info('-'.repeat(70))
  logger.info(`优先级: 凭证存储 > 环境变量 > config.json > 代码默认值`)
  logger.info(`提示: 设置 LLM_CONFIG_SUMMARY=false 可禁用此输出`)
  logger.info('='.repeat(70) + '\n')
}
