/**
 * LLM 调用模块
 *
 * 封装 LLM 客户端调用逻辑，包括流式/非流式调用、
 * Prompt 净化、费用控制和 token 统计。
 * 从 agent-loop.ts 提取，职责单一化。
 *
 * P2-26: 单次 LLM 调用费用上限
 * - maxCostPerCall: 单次调用费用上限（默认无限制）
 * - maxTotalCost: 会话累计费用上限（默认无限制）
 * - totalCost: 会话累计费用追踪
 *
 * @module engine/llm-caller
 */

import type { Message, ToolUseContent, ToolDefinition } from '../types/message.js'
import type { TokenUsage, ModelConfig } from '../types/context.js'
import type { LLMClient, LLMCallConfig } from './llm/types.js'
import type { LLMProvider } from './llm/types.js'
import { LLMTimeoutError } from './llm/types.js'
import { isRetryableError, isRateLimitError } from './llm/anthropic-client.js'
import { CircuitBreaker } from './llm/circuit-breaker.js'
import type { CircuitBreakerConfig, CircuitStateChangeCallback } from './llm/circuit-breaker.js'
import { sanitizeUserMessage } from './prompt-sanitizer.js'
import type { ExecutionLogger } from './execution-logger.js'
import { createLogger } from '../utils/logger.js'
import { DEFAULT_PROVIDER, LLM_DEFAULTS, inferModelInfo } from '../config/llm.js'
import { TokenCounter } from './token-counter.js'

const logger = createLogger('LLMCaller')

/**
 * 确保消息角色严格交替
 *
 * 合并相邻同角色消息（content 数组拼接），而非删除。
 * 这是 OpenAI/Anthropic API 的硬约束，不修就会 400。
 *
 * @param messages - 原始消息列表
 * @returns 角色严格交替的消息列表
 */
export function ensureRoleAlternation(messages: Message[]): Message[] {
  if (messages.length === 0) return []

  const result: Message[] = []

  for (const msg of messages) {
    const last = result[result.length - 1]

    if (last && last.role === msg.role) {
      // 合并：将当前消息的 content 追加到上一条的 content 中
      last.content = [...last.content, ...msg.content]
      // 保留最后一条的 timestamp
      last.timestamp = msg.timestamp
    } else {
      // 角色不同或首条消息，深拷贝后追加
      result.push({
        ...msg,
        content: [...msg.content],
      })
    }
  }

  return result
}

/**
 * BUG-003 根因修复：LLM 错误分类
 *
 * 确定性错误（deterministic）：无论重试多少次都不会成功
 * - 429 Too Many Requests（速率限制）
 * - 401 Unauthorized（认证失败）
 * - 403 Forbidden（权限不足）
 * - 404 Model Not Found（模型不存在）
 * - 400 Bad Request（请求格式错误）
 *
 * 瞬态错误（transient）：可能自行恢复，可以有限重试
 * - 500 Internal Server Error
 * - 502 Bad Gateway
 * - 503 Service Unavailable
 * - 网络超时/连接错误
 * - 未知错误（保守处理为瞬态，允许重试）
 */
export type LLMErrorCategory = 'deterministic' | 'transient'

/**
 * LLM 调用结果
 */
export interface LLMCallOutput {
  message: Message
  usage: TokenUsage
  stopReason: string
  /**
   * BUG-003 根因修复：错误分类
   *
   * 当 stopReason === 'error' 时，此字段标识错误类型：
   * - 'deterministic': 确定性错误，不应重试，应立即终止循环
   * - 'transient': 瞬态错误，可能自行恢复，可以有限重试
   * 当 stopReason !== 'error' 时，此字段为 undefined
   */
  errorCategory?: LLMErrorCategory
}

/**
 * BUG-003 根因修复：从流式错误事件中提取 HTTP 状态码
 *
 * 流式调用中的错误事件可能携带原始 SDK 错误，
 * 从中提取 HTTP 状态码用于错误分类。
 *
 * @param error - 错误事件中的 error 对象
 * @returns HTTP 状态码，如果无法提取则返回 undefined
 */
function extractHttpStatus(error: Error | undefined): number | undefined {
  if (!error) return undefined

  // 检查 error.cause（SDK 通常将 API 错误放在 cause 中）
  const cause = (error as { cause?: unknown }).cause
  if (cause && typeof cause === 'object') {
    // Anthropic SDK: error.status
    if ('status' in cause && typeof (cause as { status: unknown }).status === 'number') {
      return (cause as { status: number }).status
    }
    // OpenAI SDK: error.statusCode
    if ('statusCode' in cause && typeof (cause as { statusCode: unknown }).statusCode === 'number') {
      return (cause as { statusCode: number }).statusCode
    }
  }

  // 直接检查 error 本身
  if ('status' in error && typeof (error as { status: unknown }).status === 'number') {
    return (error as { status: number }).status
  }
  if ('statusCode' in error && typeof (error as { statusCode: unknown }).statusCode === 'number') {
    return (error as { statusCode: number }).statusCode
  }

  return undefined
}

/**
 * BUG-003 根因修复：根据错误信息分类 LLM 错误
 *
 * 确定性错误（429/401/403/404/400）：无论重试多少次都不会成功
 * 瞬态错误（500/502/503/超时/未知）：可能自行恢复
 *
 * @param error - 流式错误事件中的 error 对象
 * @returns 错误分类
 */
function classifyError(error: Error | undefined): LLMErrorCategory {
  // 1. 速率限制（429）— 确定性错误
  //    速率限制在当前时间窗口内不会自行恢复，重试只会浪费配额
  if (error && isRateLimitError(error)) {
    return 'deterministic'
  }
  if (error && isRateLimitError((error as { cause?: unknown }).cause)) {
    return 'deterministic'
  }

  // 2. 提取 HTTP 状态码进行分类
  const status = extractHttpStatus(error)
  if (status !== undefined) {
    // 确定性错误：4xx（429 已在上面处理，这里处理 400/401/403/404）
    if (status === 400 || status === 401 || status === 403 || status === 404) {
      return 'deterministic'
    }
    // 瞬态错误：5xx
    if (status >= 500) {
      return 'transient'
    }
  }

  // 3. 基于错误消息的启发式分类
  if (error) {
    const msg = error.message.toLowerCase()
    // 确定性错误关键词
    if (msg.includes('rate limit') || msg.includes('429') || msg.includes('速率超限') || msg.includes('too many requests')) {
      return 'deterministic'
    }
    if (msg.includes('unauthorized') || msg.includes('401') || msg.includes('authentication')) {
      return 'deterministic'
    }
    if (msg.includes('forbidden') || msg.includes('403') || msg.includes('permission')) {
      return 'deterministic'
    }
    if (msg.includes('not found') || msg.includes('404') || msg.includes('model_not_found')) {
      return 'deterministic'
    }
    if (msg.includes('bad request') || msg.includes('400') || msg.includes('invalid')) {
      return 'deterministic'
    }
    // 瞬态错误关键词
    if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('超时')) {
      return 'transient'
    }
    if (msg.includes('500') || msg.includes('internal server error')) {
      return 'transient'
    }
    if (msg.includes('502') || msg.includes('bad gateway')) {
      return 'transient'
    }
    if (msg.includes('503') || msg.includes('service unavailable')) {
      return 'transient'
    }
  }

  // 4. 无法分类时保守处理为瞬态错误，允许有限重试
  return 'transient'
}

/**
 * P2-26: 费用估算参数
 *
 * 基于模型和 token 数量估算调用费用。
 * 费用模型参考主流 LLM Provider 的定价：
 * - Anthropic Claude: input $3/M, output $15/M (Sonnet)
 * - OpenAI GPT-4: input $30/M, output $60/M
 *
 * 简化实现：使用统一的每千 token 费率。
 */
export interface CostEstimate {
  /** 估算的输入 token 数 */
  estimatedInputTokens: number
  /** 估算的输出 token 数（使用 maxTokens 作为上限） */
  estimatedOutputTokens: number
  /** 估算费用（美元） */
  estimatedCostUSD: number
}

/**
 * P2-26: 模型费率表（每百万 token 的美元价格）
 *
 * 简化实现，覆盖主流模型。
 * 未在表中的模型使用默认费率。
 */
const MODEL_PRICING: Record<string, { inputPerMillion: number; outputPerMillion: number }> = {
  // Anthropic Claude
  'claude-sonnet-4-20250514': { inputPerMillion: 3, outputPerMillion: 15 },
  'claude-3-5-sonnet-20241022': { inputPerMillion: 3, outputPerMillion: 15 },
  'claude-3-5-sonnet': { inputPerMillion: 3, outputPerMillion: 15 },
  'claude-3-opus': { inputPerMillion: 15, outputPerMillion: 75 },
  'claude-3-haiku': { inputPerMillion: 0.25, outputPerMillion: 1.25 },
  // OpenAI
  'gpt-4o': { inputPerMillion: 5, outputPerMillion: 15 },
  'gpt-4o-mini': { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  'gpt-4-turbo': { inputPerMillion: 10, outputPerMillion: 30 },
  'gpt-4': { inputPerMillion: 30, outputPerMillion: 60 },
}

/** 默认费率（未在费率表中的模型使用） */
const DEFAULT_PRICING = { inputPerMillion: 5, outputPerMillion: 15 }

/**
 * P2-26: 费用控制错误
 *
 * 当 LLM 调用费用超过上限时抛出。
 */
export class CostLimitExceededError extends Error {
  /** 超限类型 */
  readonly limitType: 'perCall' | 'totalCost'
  /** 估算费用 */
  readonly estimatedCost: number
  /** 费用上限 */
  readonly costLimit: number

  constructor(limitType: 'perCall' | 'totalCost', estimatedCost: number, costLimit: number) {
    const typeLabel = limitType === 'perCall' ? '单次调用' : '累计会话'
    super(`LLM 调用费用超限：${typeLabel}估算费用 $${estimatedCost.toFixed(6)} 超过上限 $${costLimit.toFixed(6)}`)
    this.name = 'CostLimitExceededError'
    this.limitType = limitType
    this.estimatedCost = estimatedCost
    this.costLimit = costLimit
  }
}

/**
 * P2-9 根因修复：输入过长错误
 *
 * 当 LLM 调用前检测到输入 token 数超过模型上下文窗口时抛出。
 * 这是最关键的防线——在调用 LLM 之前就拒绝无效请求，
 * 避免浪费时间和资源去调用必然失败/超时的 LLM API。
 */
export class InputTooLargeError extends Error {
  /** 估算的输入 token 数 */
  readonly estimatedInputTokens: number
  /** 模型上下文窗口大小 */
  readonly maxContextTokens: number
  /** 模型名称 */
  readonly model: string

  constructor(estimatedInputTokens: number, maxContextTokens: number, model: string) {
    super(
      `输入过长：估算输入 ${estimatedInputTokens} tokens 超过模型 ${model} 的上下文窗口 ${maxContextTokens} tokens。` +
      `请缩短消息或分多次发送`
    )
    this.name = 'InputTooLargeError'
    this.estimatedInputTokens = estimatedInputTokens
    this.maxContextTokens = maxContextTokens
    this.model = model
  }
}

/**
 * 熔断器打开错误
 *
 * 当 LLM 调用被熔断器拒绝时抛出。
 * 表示对应 Provider 连续失败次数过多，需要等待冷却期后重试。
 */
export class CircuitBreakerOpenError extends Error {
  /** Provider 类型 */
  readonly provider: LLMProvider
  /** 当前熔断器状态 */
  readonly circuitState: string
  /** 连续失败次数 */
  readonly consecutiveFailures: number

  constructor(provider: LLMProvider, circuitState: string, consecutiveFailures: number) {
    super(
      `LLM 熔断器已打开（provider=${provider}，状态=${circuitState}，连续失败=${consecutiveFailures}次），` +
      `请稍后重试或切换 Provider`
    )
    this.name = 'CircuitBreakerOpenError'
    this.provider = provider
    this.circuitState = circuitState
    this.consecutiveFailures = consecutiveFailures
  }
}

/**
 * LLMCaller 配置
 */
export interface LLMCallerConfig {
  /** LLM Provider */
  provider?: 'anthropic' | 'openai'
  /** 模型配置 */
  modelConfig: ModelConfig
  /** API Key（覆盖环境变量） */
  apiKey?: string
  /** 自定义端点 URL */
  baseURL?: string
  /** 是否使用流式输出（默认 true） */
  stream?: boolean
  /** 流式 token 回调（可选） */
  onToken?: (token: string) => void
  /** P2-26: 单次调用费用上限（美元，默认无限制 = undefined） */
  maxCostPerCall?: number
  /** P2-26: 会话累计费用上限（美元，默认无限制 = undefined） */
  maxTotalCost?: number
  /** 熔断器配置（可选，不传则使用默认值） */
  circuitBreaker?: CircuitBreakerConfig
  /** 熔断器状态变更回调（可选） */
  onCircuitStateChange?: CircuitStateChangeCallback
}

/**
 * LLMCaller — LLM 调用封装
 *
 * 封装 LLM 客户端的流式/非流式调用逻辑，
 * 集成 Prompt 净化和费用控制。
 */
export class LLMCaller {
  private llmClient: LLMClient
  private config: LLMCallerConfig
  private logger: ExecutionLogger

  /** P2-26: 会话累计费用（美元） */
  private _totalCost = 0

  /** P2-26: 会话累计 token 使用 */
  private _totalUsage: TokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  }

  /** 按 Provider 区分的熔断器实例 */
  private circuitBreakers: Map<LLMProvider, CircuitBreaker> = new Map()

  constructor(llmClient: LLMClient, config: LLMCallerConfig, logger: ExecutionLogger) {
    this.llmClient = llmClient
    this.config = config
    this.logger = logger

    // 初始化各 Provider 的熔断器
    const cbConfig = config.circuitBreaker
    const onStateChange = config.onCircuitStateChange
    for (const provider of ['anthropic', 'openai'] as const) {
      const breaker = new CircuitBreaker(cbConfig, provider, (event) => {
        // 通过 logger 记录状态变更
        logger.log({
          timestamp: event.timestamp,
          skillId: 'circuit-breaker',
          eventType: 'circuit-state-change',
          input: {
            provider: event.provider,
            previousState: event.previousState,
            newState: event.newState,
          },
          output: {
            consecutiveFailures: event.consecutiveFailures,
          },
        })
        // 触发外部回调
        if (onStateChange) {
          onStateChange(event)
        }
      })
      this.circuitBreakers.set(provider, breaker)
    }
  }

  /** P2-26: 获取会话累计费用 */
  get totalCost(): number {
    return this._totalCost
  }

  /** P2-26: 获取会话累计 token 使用 */
  get totalUsage(): TokenUsage {
    return { ...this._totalUsage }
  }

  /**
   * 获取指定 Provider 的熔断器
   *
   * @param provider - LLM Provider
   * @returns 对应的熔断器实例
   */
  getCircuitBreaker(provider: LLMProvider): CircuitBreaker {
    return this.circuitBreakers.get(provider)!
  }

  /**
   * 重置所有 Provider 的熔断器
   *
   * 当 LLM 客户端配置动态更新时调用，确保新配置下的请求
   * 不受旧配置失败导致的熔断器状态影响。
   * 重置后所有熔断器回到 CLOSED 状态，失败计数清零。
   */
  resetCircuitBreakers(): void {
    for (const [provider, breaker] of this.circuitBreakers) {
      breaker.reset()
      logger.info(`熔断器已重置 (provider=${provider})`)
    }
  }

  /**
   * P2-26: 检查是否超过累计费用上限
   *
   * @returns 是否超过上限
   */
  isTotalCostExceeded(): boolean {
    if (this.config.maxTotalCost === undefined) return false
    return this._totalCost >= this.config.maxTotalCost
  }

  /**
   * P2-26: 估算 LLM 调用费用
   *
   * 基于消息长度和模型费率估算本次调用的费用。
   * 简化实现：使用字符数 / 4 估算 token 数。
   *
   * @param messages - 消息列表
   * @param systemPrompt - 系统提示词
   * @returns 费用估算
   */
  estimateCost(messages: Message[], systemPrompt: string): CostEstimate {
    // 粗略估算输入 token 数：字符数 / 4
    let inputChars = systemPrompt.length
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'text') {
          inputChars += block.text.length
        } else if (block.type === 'tool_use') {
          inputChars += JSON.stringify(block.input).length
        } else if (block.type === 'tool_result') {
          inputChars += typeof block.content === 'string' ? block.content.length : 0
        }
      }
    }

    const estimatedInputTokens = Math.ceil(inputChars / 4)
    const estimatedOutputTokens = this.config.modelConfig.maxTokens ?? LLM_DEFAULTS.GENERAL.maxTokens

    // 查找模型费率
    const modelKey = Object.keys(MODEL_PRICING).find(k => this.config.modelConfig.model.includes(k))
    const pricing = modelKey ? MODEL_PRICING[modelKey] : DEFAULT_PRICING

    const inputCost = (estimatedInputTokens / 1_000_000) * pricing!.inputPerMillion
    const outputCost = (estimatedOutputTokens / 1_000_000) * pricing!.outputPerMillion
    const estimatedCostUSD = inputCost + outputCost

    return {
      estimatedInputTokens,
      estimatedOutputTokens,
      estimatedCostUSD,
    }
  }

  /**
   * P2-26: 检查单次调用费用是否超过上限
   *
   * @param estimatedCost - 估算费用
   * @throws CostLimitExceededError 当超过单次调用上限时
   */
  private checkPerCallLimit(estimatedCost: number): void {
    if (this.config.maxCostPerCall !== undefined && estimatedCost > this.config.maxCostPerCall) {
      throw new CostLimitExceededError('perCall', estimatedCost, this.config.maxCostPerCall)
    }
  }

  /**
   * P2-26: 检查累计费用是否超过上限
   *
   * @throws CostLimitExceededError 当超过累计上限时
   */
  private checkTotalCostLimit(): void {
    if (this.config.maxTotalCost !== undefined && this._totalCost >= this.config.maxTotalCost) {
      throw new CostLimitExceededError('totalCost', this._totalCost, this.config.maxTotalCost)
    }
  }

  /**
   * P2-26: 记录调用费用
   *
   * 根据 LLM 返回的实际 token 使用量计算费用并累计。
   *
   * @param usage - 实际 token 使用量
   */
  private recordCost(usage: TokenUsage): void {
    const modelKey = Object.keys(MODEL_PRICING).find(k => this.config.modelConfig.model.includes(k))
    const pricing = modelKey ? MODEL_PRICING[modelKey] : DEFAULT_PRICING

    const inputCost = (usage.promptTokens / 1_000_000) * pricing!.inputPerMillion
    const outputCost = (usage.completionTokens / 1_000_000) * pricing!.outputPerMillion
    const callCost = inputCost + outputCost

    this._totalCost += callCost
    this._totalUsage.promptTokens += usage.promptTokens
    this._totalUsage.completionTokens += usage.completionTokens
    this._totalUsage.totalTokens += usage.totalTokens
  }

  /**
   * 调用 LLM（主入口）
   *
   * 使用 LLMClient 进行调用，支持流式和非流式模式。
   * P2-26: 调用前进行费用检查，调用后记录实际费用。
   * 熔断器：调用前检查熔断器状态，调用后记录成功/失败。
   *
   * @param systemPrompt - 系统提示词
   * @param messages - 消息列表（将被 Prompt 净化处理）
   * @param tools - 可用工具定义
   * @returns LLM 调用结果
   * @throws CostLimitExceededError 当费用超过上限时
   * @throws CircuitBreakerOpenError 当熔断器打开时
   */
  async call(systemPrompt: string, messages: Message[], tools?: ToolDefinition[]): Promise<LLMCallOutput> {
    // 熔断器：检查是否允许调用
    const provider = this.config.provider ?? DEFAULT_PROVIDER
    const breaker = this.circuitBreakers.get(provider)
    if (breaker && !breaker.canExecute()) {
      logger.warn(`熔断器拒绝调用 (provider=${provider}, state=${breaker.getState()}, failures=${breaker.getConsecutiveFailures()})`)
      throw new CircuitBreakerOpenError(provider, breaker.getState(), breaker.getConsecutiveFailures())
    }

    // P2-26: 检查累计费用上限
    this.checkTotalCostLimit()

    // P2-26: 估算单次调用费用
    const costEstimate = this.estimateCost(messages, systemPrompt)
    this.checkPerCallLimit(costEstimate.estimatedCostUSD)

    // P2-9 根因修复：调用前估算输入 token 数，超过模型上下文窗口则提前拒绝
    // 根因：超长输入导致 LLM API 调用必然失败或超时，但服务端仍然尝试调用，
    // 浪费时间和资源。在调用前检查是最关键的防线。
    const estimatedInputTokens = TokenCounter.estimateText(systemPrompt) + TokenCounter.estimateMessages(messages)
    const modelInfo = inferModelInfo(this.config.modelConfig.model)
    const maxContextTokens = modelInfo.maxContextTokens ?? modelInfo.contextWindow ?? 128000
    // 预留输出空间：输入 token 不能占满整个上下文窗口，需为输出预留空间
    const maxOutputTokens = this.config.modelConfig.maxTokens ?? modelInfo.maxOutputTokens ?? 8192
    const inputTokenLimit = maxContextTokens - maxOutputTokens
    if (estimatedInputTokens > inputTokenLimit) {
      logger.warn(
        `输入过长：估算输入 ${estimatedInputTokens} tokens 超过限制 ${inputTokenLimit} tokens ` +
        `（模型上下文窗口 ${maxContextTokens} - 输出预留 ${maxOutputTokens}），提前拒绝调用`
      )
      throw new InputTooLargeError(estimatedInputTokens, maxContextTokens, this.config.modelConfig.model)
    }

    // P0-22: 对用户消息进行 Prompt 注入防护清洗
    const sanitizedMessages = messages.map(msg => {
      if (msg.role === 'user') {
        // P0 #7 修复：sanitizeUserMessage 返回 SanitizeResult，需要取 .content
        return { ...msg, content: sanitizeUserMessage(msg.content).content }
      }
      return msg
    })

    // P0: 确保消息角色严格交替，防止 OpenAI/Anthropic API 返回 400
    const alternatedMessages = ensureRoleAlternation(sanitizedMessages)

    // 调试日志：记录发送给 LLM 的消息摘要，排查"答非所问"问题
    const userMsgCount = alternatedMessages.filter(m => m.role === 'user').length
    const assistantMsgCount = alternatedMessages.filter(m => m.role === 'assistant').length
    const lastUserText = alternatedMessages.filter(m => m.role === 'user').pop()?.content
      ?.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')?.slice(0, 100) ?? '(无)'
    logger.info(`LLM 调用: systemPrompt=${systemPrompt.length}字符, messages=${alternatedMessages.length}条(user=${userMsgCount},assistant=${assistantMsgCount}), tools=${tools?.length ?? 0}个, 最后用户消息="${lastUserText}"`)

    // 归一化：空数组 [] 语义等同于"无工具"，转为 undefined 统一表示
    const effectiveTools = (tools && tools.length > 0) ? tools : undefined

    // 构建调用配置
    const callConfig: LLMCallConfig = {
      provider: this.config.provider ?? DEFAULT_PROVIDER,
      model: this.config.modelConfig.model,
      apiKey: this.config.apiKey,
      baseURL: this.config.baseURL,
      maxTokens: this.config.modelConfig.maxTokens,
      temperature: this.config.modelConfig.temperature,
      topP: this.config.modelConfig.topP,
      systemPrompt,
      messages: alternatedMessages,
      tools: effectiveTools,
      stream: this.config.stream ?? true,
    }

    // 诊断日志：记录 callConfig.tools 的实际值，排查工具传递链问题
    logger.debug(`callConfig.tools: type=${effectiveTools === undefined ? 'undefined' : `array[${effectiveTools.length}]`}, 原始tools=${tools === undefined ? 'undefined' : `array[${tools.length}]`}`)

    // 是否使用流式
    const useStream = callConfig.stream ?? true

    let result: LLMCallOutput
    try {
      if (useStream) {
        result = await this.callStream(callConfig)
      } else {
        result = await this.callSync(callConfig)
      }
    } catch (error) {
      // 熔断器：记录调用失败
      if (breaker) {
        breaker.recordFailure()
      }
      throw error
    }

    // 熔断器：根据调用结果记录成功或失败
    // 流式调用出错时 stopReason='error'，但不会抛出异常，需要通过 stopReason 判断
    if (breaker) {
      if (result.stopReason === 'error') {
        breaker.recordFailure()
      } else {
        breaker.recordSuccess()
      }
    }

    // 诊断日志：记录 LLM 响应详情，帮助排查"空响应"问题
    const resultTextLength = result.message.content
      .filter(b => b.type === 'text')
      .reduce((sum, b) => sum + ((b as { text: string }).text?.length ?? 0), 0)
    const resultToolCount = result.message.content.filter(b => b.type === 'tool_use').length
    logger.info(
      `LLM 响应: stopReason=${result.stopReason}, ` +
      `文本=${resultTextLength}字符, 工具调用=${resultToolCount}个, ` +
      `usage={prompt=${result.usage.promptTokens}, completion=${result.usage.completionTokens}, total=${result.usage.totalTokens}}`
    )
    if (resultTextLength === 0 && resultToolCount === 0) {
      logger.warn('LLM 返回了空响应（无文本、无工具调用），请检查 API 配置和模型是否可用')
    }

    // P2-26: 记录实际费用
    this.recordCost(result.usage)

    return result
  }

  /**
   * 真实 LLM 流式调用
   *
   * 使用 LLMClient.stream() 进行流式调用，
   * 逐步收集文本、工具调用和思考内容。
   */
  private async callStream(callConfig: LLMCallConfig): Promise<LLMCallOutput> {
    // 收集流式内容
    const textParts: string[] = []
    const toolCalls: ToolUseContent[] = []
    const thinkingParts: string[] = []
    let currentToolId = ''
    let currentToolName = ''
    let currentToolInputDelta = ''
    let finalUsage: TokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }
    let stopReason = 'end_turn'
    // BUG-003 根因修复：跟踪流式错误事件，用于错误分类
    let streamError: Error | undefined

    try {
      const stream = this.llmClient.stream(callConfig)

      for await (const event of stream) {
        switch (event.type) {
          case 'text-delta':
            if (event.text) {
              textParts.push(event.text)
              // 实时触发 onToken 回调，支持真正的流式输出
              if (this.config.onToken) {
                try {
                  this.config.onToken(event.text)
                } catch (callbackError) {
                  // 回调出错不阻塞流式处理
                  logger.warn('onToken 回调出错:', callbackError instanceof Error ? callbackError.message : String(callbackError))
                }
              }
            }
            break

          case 'tool-use-start':
            if (event.toolUse) {
              currentToolId = event.toolUse.id
              currentToolName = event.toolUse.name
              currentToolInputDelta = ''
            }
            break

          case 'tool-use-delta':
            if (event.toolUse?.inputDelta) {
              currentToolInputDelta += event.toolUse.inputDelta
            }
            break

          case 'tool-use-end':
            if (currentToolId && currentToolName) {
              // 解析工具输入
              let input: Record<string, unknown> = {}
              try {
                input = JSON.parse(currentToolInputDelta)
              } catch (error) {
                // P1-4: 解析失败时不再静默降级为空对象，而是标记错误
                // 让下游工具执行逻辑能检测到解析错误并告知 LLM 重新生成
                logger.warn(
                  `tool_use.input JSON.parse 失败 (toolCallId=${currentToolId}, name=${currentToolName}):`,
                  currentToolInputDelta,
                )
                input = { _parseError: true, rawArguments: currentToolInputDelta }
              }

              toolCalls.push({
                type: 'tool_use',
                id: currentToolId,
                name: currentToolName,
                input,
              })

              // 诊断日志：记录工具调用详情
              if (toolCalls.length > 0) {
                logger.info(`流式调用收集到 ${toolCalls.length} 个工具调用: ${toolCalls.map(tc => `${tc.name}(${JSON.stringify(tc.input).slice(0, 80)})`).join(', ')}`)
              }

              // 重置当前工具调用状态
              currentToolId = ''
              currentToolName = ''
              currentToolInputDelta = ''
            }
            break

          case 'thinking-delta':
            if (event.thinking) {
              thinkingParts.push(event.thinking)
            }
            break

          case 'usage':
            if (event.usage) {
              finalUsage = {
                promptTokens: finalUsage.promptTokens + event.usage.promptTokens,
                completionTokens: finalUsage.completionTokens + event.usage.completionTokens,
                totalTokens: finalUsage.totalTokens + event.usage.totalTokens,
              }
            }
            break

          case 'done':
            // 流结束，使用 LLM 返回的实际 stopReason（如果有的话）
            if (event.stopReason) {
              stopReason = event.stopReason
            }
            break

          case 'error':
            // P0-D 修复：处理流式调用中的错误事件（如超时）
            // 流式客户端（OpenAI/Anthropic）在超时等异常场景下 yield error 事件后正常结束生成器
            // 此处记录错误并标记 stopReason，不再抛出异常，确保已收集的内容不丢失
            if (event.error) {
              logger.warn(`流式调用收到错误事件: ${event.error instanceof Error ? event.error.message : String(event.error)}`)
              // BUG-003 根因修复：保存错误事件，用于错误分类
              streamError = event.error
            }
            stopReason = 'error'
            break
        }
      }
    } catch (error) {
      // 流式调用出错时，保留已收集的内容，不追加错误文本到响应中
      // 错误信息仅记录日志，避免刷新页面后错误文本凭空出现在历史消息中
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.warn('流式调用出错，保留已收集内容:', errorMsg)
      stopReason = 'error'
      // BUG-003 根因修复：保存错误，用于错误分类
      streamError = error instanceof Error ? error : undefined

      // P1 修复：如果已收集的文本内容过短，清空内容避免保留不完整的 assistant 消息
      // 不完整的消息可能导致下一轮 LLM 产生困惑
      const collectedText = textParts.join('')
      if (collectedText.length > 0 && collectedText.length < 20) {
        logger.warn(`流式调用出错且已收集内容过短（${collectedText.length}字符），丢弃不完整内容`)
        textParts.length = 0
      }

      // P1 修复：LLM 调用失败时未记录 usage — 记录估算的 token 使用量，防止费用统计遗漏
      if (finalUsage.totalTokens === 0) {
        // 如果流式调用在 usage 事件之前就失败了，使用估算值
        const estimatedUsage = this.estimateCost(callConfig.messages, callConfig.systemPrompt ?? '')
        finalUsage = {
          promptTokens: estimatedUsage.estimatedInputTokens,
          completionTokens: 0,
          totalTokens: estimatedUsage.estimatedInputTokens,
        }
        logger.info(`流式调用失败，记录估算 usage: prompt=${finalUsage.promptTokens}, total=${finalUsage.totalTokens}`)
      }
      // 即使失败也记录 usage，确保费用统计完整
      this.recordCost(finalUsage)
    }

    // 兜底：如果 done 事件未携带 stopReason，但有工具调用，则推断为 tool_use
    if (toolCalls.length > 0 && stopReason !== 'error' && stopReason === 'end_turn') {
      stopReason = 'tool_use'
    }

    // P1 修复：统一 stopReason 映射
    // OpenAI 使用 'tool_calls'，Anthropic 使用 'tool_use'，统一为 'tool_use'
    if (stopReason === 'tool_calls') {
      stopReason = 'tool_use'
    }

    // 构建消息内容
    const content: Message['content'] = []

    // 添加思考内容
    if (thinkingParts.length > 0) {
      content.push({
        type: 'thinking',
        text: thinkingParts.join(''),
      })
    }

    // 添加文本内容
    if (textParts.length > 0) {
      content.push({
        type: 'text',
        text: textParts.join(''),
      })
    }

    // 添加工具调用
    for (const toolCall of toolCalls) {
      content.push(toolCall)
    }

    // 如果没有内容，添加一个空文本
    if (content.length === 0) {
      content.push({
        type: 'text',
        text: '',
      })
    }

    const message: Message = {
      role: 'assistant',
      content,
      timestamp: Date.now(),
      usage: finalUsage,
      stopReason,
    }

    // 记录 LLM 调用
    this.logger.log({
      timestamp: Date.now(),
      skillId: 'system-prompt',
      eventType: 'llm-call-stream',
      input: {
        messageCount: callConfig.messages.length,
        provider: callConfig.provider,
        model: callConfig.model,
      },
      output: {
        stopReason,
        usage: finalUsage,
        toolCallCount: toolCalls.length,
      },
    })

    // 诊断日志：记录最终响应结构
    logger.info(
      `流式调用最终响应: content类型=[${content.map(c => c.type).join(',')}]` +
      `, 文本长度=${textParts.join('').length}` +
      `, 工具调用数=${toolCalls.length}` +
      `, stopReason=${stopReason}`
    )

    return {
      message,
      usage: finalUsage,
      stopReason,
      // BUG-003 根因修复：当 stopReason === 'error' 时，附加错误分类
      // 确定性错误（429/401/403/404/400）不应重试，瞬态错误（500/502/503/超时）可以有限重试
      ...(stopReason === 'error' ? { errorCategory: classifyError(streamError) } : {}),
    }
  }

  /**
   * 真实 LLM 非流式调用
   *
   * 使用 LLMClient.call() 进行非流式调用。
   */
  private async callSync(callConfig: LLMCallConfig): Promise<LLMCallOutput> {
    try {
      const result = await this.llmClient.call(callConfig)

      // 记录 LLM 调用
      this.logger.log({
        timestamp: Date.now(),
        skillId: 'system-prompt',
        eventType: 'llm-call',
        input: {
          messageCount: callConfig.messages.length,
          provider: callConfig.provider,
          model: callConfig.model,
        },
        output: {
          stopReason: result.stopReason,
          usage: result.usage,
        },
      })

      if (!result.message.stopReason) {
        result.message.stopReason = result.stopReason
      }

      // P1 修复：统一 stopReason 映射
      // OpenAI 使用 'tool_calls'，Anthropic 使用 'tool_use'，统一为 'tool_use'
      if (result.stopReason === 'tool_calls') {
        result.stopReason = 'tool_use'
        result.message.stopReason = 'tool_use'
      }

      return result
    } catch (error) {
      // P1-9: LLM 调用出错时抛出异常，而非返回空响应
      // 返回空响应会导致 Agent Loop 无限循环（空响应被当作正常响应处理）

      // P1 修复：LLM 调用失败时未记录 usage — 记录估算的 token 使用量，防止费用统计遗漏
      const estimatedUsage = this.estimateCost(callConfig.messages, callConfig.systemPrompt ?? '')
      const fallbackUsage: TokenUsage = {
        promptTokens: estimatedUsage.estimatedInputTokens,
        completionTokens: 0,
        totalTokens: estimatedUsage.estimatedInputTokens,
      }
      this.recordCost(fallbackUsage)
      logger.info(`非流式调用失败，记录估算 usage: prompt=${fallbackUsage.promptTokens}, total=${fallbackUsage.totalTokens}`)

      // P2 修复：LLMCaller 未区分可重试和不可重试错误 — 区分 400 和 500/429 错误
      if (error instanceof LLMTimeoutError) {
        logger.warn(`LLM 调用超时: ${error.message}`)
        throw error
      }

      // P2 修复：检查是否为可重试错误（429/500/503）
      if (isRetryableError(error)) {
        // 可重试错误 — 标记为 retryable，由上层决定是否重试
        const errorMsg = error instanceof Error ? error.message : String(error)
        logger.warn(`非流式调用出错（可重试）: ${errorMsg}`)
        const retryableError = new Error(`LLM 调用失败（可重试）: ${errorMsg}`)
        retryableError.cause = error
        ;(retryableError as { retryable?: boolean }).retryable = true
        throw retryableError
      }

      // 不可重试错误（400/401/403 等）— 直接抛出，不重试
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.warn(`非流式调用出错（不可重试）: ${errorMsg}`)
      const nonRetryableError = new Error(`LLM 调用失败（不可重试）: ${errorMsg}`)
      nonRetryableError.cause = error
      ;(nonRetryableError as { retryable?: boolean }).retryable = false
      throw nonRetryableError
    }
  }
}