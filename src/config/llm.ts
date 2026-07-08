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

import { getConfig } from './loader'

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

/** 各模块 LLM 调用默认参数 */
export const LLM_DEFAULTS = {
  GENERAL: {
    maxTokens: parseInt(process.env.LLM_MAX_TOKENS ?? String(getLlmConfig().maxTokens), 10),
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

/**
 * 代码默认值（用于来源检测）
 */
const CODE_DEFAULTS = {
  provider: 'anthropic',
  defaultModel: 'claude-sonnet-4-20250514',
  compactionModel: 'claude-sonnet-4-20250514',
  baseURL: null,
  maxTokens: 4096,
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

type ConfigSource = '凭证存储 (.credentials.json)' | '环境变量 (.env)' | 'config.json' | '代码默认值' | '未配置'

export interface ModelInfo {
  maxContextTokens?: number
  maxOutputTokens?: number
  contextWindow?: number
}

export function inferModelInfo(model: string): ModelInfo {
  const lowerModel = model.toLowerCase()

  if (lowerModel.includes('sensenova')) {
    if (lowerModel.includes('flash')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  if (lowerModel.includes('gpt-4') || lowerModel.includes('gpt-5')) {
    if (lowerModel.includes('o1')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    if (lowerModel.includes('turbo') || lowerModel.includes('mini')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  if (lowerModel.includes('claude')) {
    if (lowerModel.includes('opus')) {
      return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
    }
    if (lowerModel.includes('sonnet')) {
      return { maxContextTokens: 200000, maxOutputTokens: 8192, contextWindow: 200000 }
    }
    return { maxContextTokens: 100000, maxOutputTokens: 4096, contextWindow: 100000 }
  }

  if (lowerModel.includes('glm')) {
    if (lowerModel.includes('4') || lowerModel.includes('5')) {
      return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
    }
    return { maxContextTokens: 65536, maxOutputTokens: 8192, contextWindow: 65536 }
  }

  if (lowerModel.includes('deepseek')) {
    return { maxContextTokens: 128000, maxOutputTokens: 16384, contextWindow: 128000 }
  }

  if (lowerModel.includes('agnes')) {
    return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
  }

  return { maxContextTokens: 128000, maxOutputTokens: 8192, contextWindow: 128000 }
}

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
    const fs = require('node:fs')
    const path = require('node:path')
    const os = require('node:os')
    const credPath = path.join(os.homedir(), '.skill-canvas', '.credentials.json')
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
