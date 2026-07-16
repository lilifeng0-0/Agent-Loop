/**
 * AnthropicClient — Anthropic LLM 客户端实现
 *
 * 使用 @anthropic-ai/sdk 实现 LLMClient 接口，
 * 支持非流式调用、流式调用、工具调用和 extended thinking。
 *
 * API Key 从 ANTHROPIC_API_KEY 环境变量读取。
 *
 * @module engine/llm/anthropic-client
 */

import Anthropic from '@anthropic-ai/sdk'
import type { MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages'
import type { Message, MessageContent, ToolDefinition } from '../../types/message.js'
import type { TokenUsage } from '../../types/context.js'
import type { LLMClient, LLMCallConfig, LLMCallResult, LLMStreamEvent, LLMModelInfo } from './types.js'
import { LLMTimeoutError } from './types.js'
import { createLogger } from '../../utils/logger.js'
import { REQUEST_TIMEOUT, RETRY, inferModelInfo } from '../../config/llm.js'

const logger = createLogger('AnthropicClient')

/**
 * API Key 脱敏工具函数
 *
 * 将 API Key 脱敏为只保留前4位和后4位，中间用 **** 替代。
 * 防止 API Key 通过日志或错误消息泄露。
 *
 * @param key - 原始 API Key
 * @returns 脱敏后的 API Key
 */
export function maskApiKey(key: string): string {
  if (!key || key.length <= 8) {
    // Key 太短时完全隐藏
    return '****'
  }
  const prefix = key.slice(0, 4)
  const suffix = key.slice(-4)
  return `${prefix}****${suffix}`
}

/**
 * P1-3: 指数退避重试工具函数
 *
 * 在遇到429速率限制错误或500服务器错误时，自动使用指数退避策略重试。
 * 初始等待1秒，每次翻倍，最多重试指定次数。
 *
 * P2 修复：AnthropicClient 重试策略不完善 — 添加 jitter 防止雷群效应，
 * 扩展重试范围到 500/503 服务器错误。
 *
 * @param fn - 需要重试的异步函数
 * @param maxRetries - 最大重试次数（默认3次）
 * @param initialDelay - 初始等待时间（毫秒，默认1000ms）
 * @returns 函数执行结果
 * @throws 重试次数耗尽后抛出最后一次的错误
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = RETRY.maxRetries,
  initialDelay: number = RETRY.initialDelay,
): Promise<T> {
  let lastError: unknown

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error

      // P2 修复：AnthropicClient 重试策略不完善 — 扩展到 500/503 错误
      const isRetryable = isRetryableError(error)
      if (!isRetryable || attempt >= maxRetries) {
        // 不是可重试错误或重试次数耗尽，直接抛出
        throw error
      }

      // P2 修复：AnthropicClient 重试策略不完善 — 添加 jitter 防止雷群效应
      // 退避时间 = initialDelay * 2^attempt + random(0, initialDelay/2)
      const baseDelay = initialDelay * Math.pow(2, attempt)
      const jitter = Math.random() * (initialDelay / 2)
      const delay = baseDelay + jitter
      const errorType = isRateLimitError(error) ? '429 速率限制' : '5xx 服务器错误'
      logger.warn(`${errorType}，第 ${attempt + 1}/${maxRetries} 次重试，等待 ${Math.round(delay)}ms...`)
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }

  // 理论上不会到达这里，但 TypeScript 需要返回值
  throw lastError
}

/**
 * P2 修复：AnthropicClient 重试策略不完善 — 判断错误是否可重试
 *
 * 可重试错误包括：
 * - 429 速率限制
 * - 500 服务器内部错误
 * - 503 服务不可用
 *
 * 不可重试错误：
 * - 400 客户端错误（请求格式错误）
 * - 401 认证错误
 * - 403 权限错误
 * - 404 未找到
 */
export function isRetryableError(error: unknown): boolean {
  // 429 速率限制始终可重试
  if (isRateLimitError(error)) return true

  // 检查 500/503 服务器错误
  if (error && typeof error === 'object') {
    // Anthropic SDK 错误
    if ('status' in error) {
      const status = (error as { status: number }).status
      return status === 500 || status === 503
    }
    // OpenAI SDK 错误
    if ('statusCode' in error) {
      const statusCode = (error as { statusCode: number }).statusCode
      return statusCode === 500 || statusCode === 503
    }
  }

  // 通用错误消息匹配
  if (error instanceof Error) {
    return error.message.includes('500') || error.message.includes('503') ||
           error.message.includes('Internal Server Error') || error.message.includes('Service Unavailable')
  }

  return false
}

/**
 * 判断错误是否为429速率限制错误
 */
export function isRateLimitError(error: unknown): boolean {
  // Anthropic SDK 错误
  if (error && typeof error === 'object' && 'status' in error) {
    return (error as { status: number }).status === 429
  }
  // OpenAI SDK 错误
  if (error && typeof error === 'object' && 'statusCode' in error) {
    return (error as { statusCode: number }).statusCode === 429
  }
  // 通用错误消息匹配
  if (error instanceof Error) {
    return error.message.includes('429') || error.message.includes('rate limit') || error.message.includes('速率超限')
  }
  return false
}

/**
 * Anthropic LLM 客户端
 *
 * 将统一的 LLMCallConfig 转换为 Anthropic SDK 的调用格式，
 * 并将 SDK 响应转换为统一的 LLMCallResult / LLMStreamEvent。
 */
export class AnthropicClient implements LLMClient {
  private client: Anthropic
  /** P0-24: 脱敏后的 API Key，用于错误消息 */
  private maskedApiKey: string

  constructor(apiKey?: string, baseURL?: string) {
    const key = apiKey ?? process.env.ANTHROPIC_API_KEY
    if (!key) {
      throw new Error(
        'Anthropic API Key 未设置。请设置 ANTHROPIC_API_KEY 环境变量或在构造函数中传入 apiKey。',
      )
    }

    // P0-24: 保存脱敏后的 API Key，用于错误消息
    this.maskedApiKey = maskApiKey(key)

    this.client = new Anthropic({
      apiKey: key,
      ...(baseURL ? { baseURL } : {}),
    })
  }

  /**
   * 非流式调用
   *
   * 调用 anthropic.messages.create()，将响应转为 LLMCallResult。
   * P1-11: 添加 AbortController + setTimeout 超时控制。
   */
  async call(config: LLMCallConfig): Promise<LLMCallResult> {
    const { system, messages } = this.convertMessages(config.messages, config.systemPrompt)
    const tools = this.convertTools(config.tools)

    const requestParams: Anthropic.MessageCreateParams = {
      model: config.model,
      max_tokens: config.maxTokens,
      ...(system ? { system } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      ...(config.topP !== undefined ? { top_p: config.topP } : {}),
    }

    // P1-11: 超时控制
    const timeout = config.requestTimeout ?? REQUEST_TIMEOUT
    const abortController = new AbortController()
    const timeoutId = setTimeout(() => {
      abortController.abort()
    }, timeout)

    try {
      return await retryWithBackoff(async () => {
        try {
          const response = await this.client.messages.create(requestParams, {
            signal: abortController.signal,
          })
          return this.convertResponse(response)
        } catch (error) {
          // P1-11: 检测超时错误
          if (error instanceof Error && error.name === 'AbortError') {
            throw new LLMTimeoutError(timeout, config.model)
          }
          throw this.handleError(error)
        }
      })
    } catch (error) {
      // P1-11: 将超时错误向上传播，让 Agent Loop 决定重试或降级
      if (error instanceof LLMTimeoutError) {
        throw error
      }
      // 重试耗尽后抛出最终错误
      throw error
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   * 流式调用
   *
   * 调用 anthropic.messages.create({ stream: true })，
   * 将 SSE 事件转为 LLMStreamEvent 逐个 yield。
   */
  async *stream(config: LLMCallConfig): AsyncGenerator<LLMStreamEvent, void, undefined> {
    const { system, messages } = this.convertMessages(config.messages, config.systemPrompt)
    const tools = this.convertTools(config.tools)

    const requestParams: Anthropic.MessageCreateParams = {
      model: config.model,
      max_tokens: config.maxTokens,
      ...(system ? { system } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      ...(config.topP !== undefined ? { top_p: config.topP } : {}),
      stream: true,
    }

    let currentToolId = ''
    let currentToolName = ''
    /** 标记是否正在工具调用块中 */
    let inToolBlock = false
    /** 从 message_start 事件中提取的 input_tokens，供 message_delta 使用 */
    let accumulatedInputTokens = 0

    // P1-10: 流式调用超时控制
    const timeout = config.requestTimeout ?? REQUEST_TIMEOUT
    const abortController = new AbortController()
    const timeoutId = setTimeout(() => {
      abortController.abort()
    }, timeout)

    // P1-3: 流式调用429重试 — 在创建流时重试
    const maxRetries = RETRY.maxRetries
    const initialDelay = RETRY.initialDelay
    let stream: ReturnType<typeof this.client.messages.stream> | null = null

    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          stream = this.client.messages.stream(requestParams, {
            signal: abortController.signal,
          })
          break
        } catch (error) {
          // P1-10: 检测超时错误
          if (error instanceof Error && error.name === 'AbortError') {
            throw new LLMTimeoutError(timeout, config.model)
          }
          // P2 修复：AnthropicClient 重试策略不完善 — 流式调用也扩展到 500/503
          const isRetryable = isRetryableError(error)
          if (!isRetryable || attempt >= maxRetries) {
            throw this.handleError(error)
          }
          // P2 修复：添加 jitter
          const baseDelay = initialDelay * Math.pow(2, attempt)
          const jitter = Math.random() * (initialDelay / 2)
          const delay = baseDelay + jitter
          const errorType = isRateLimitError(error) ? '429 速率限制' : '5xx 服务器错误'
          logger.warn(`${errorType}，第 ${attempt + 1}/${maxRetries} 次重试，等待 ${Math.round(delay)}ms...`)
          await new Promise(resolve => setTimeout(resolve, delay))
        }
      }

      if (!stream) {
        throw new Error('Anthropic 流式调用失败：无法创建流')
      }

      try {
        let streamStopReason: string | undefined
        for await (const event of stream) {
          // 跟踪当前工具调用的 id 和 name
          if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
            currentToolId = event.content_block.id
            currentToolName = event.content_block.name
            inToolBlock = true
          }

          // 从 message_delta 事件中提取 stop_reason
          if (event.type === 'message_delta' && event.delta?.stop_reason) {
            streamStopReason = event.delta.stop_reason
          }

          // 从 message_start 事件中提取 input_tokens，供 message_delta 使用
          if (event.type === 'message_start') {
            accumulatedInputTokens = event.message?.usage?.input_tokens ?? 0
          }

          const streamEvent = this.convertStreamEvent(
            event,
            currentToolId,
            currentToolName,
            inToolBlock,
            accumulatedInputTokens,
          )

          // content_block_stop 后重置工具调用状态
          if (event.type === 'content_block_stop' && inToolBlock) {
            currentToolId = ''
            currentToolName = ''
            inToolBlock = false
          }

          if (streamEvent) {
            yield streamEvent
          }
        }

        // 流结束，携带 stopReason
        yield { type: 'done', stopReason: streamStopReason }
      } catch (error) {
        // P0-D 修复：流式调用超时后流未正确关闭
        // 根因：abort() 导致 AbortError 在 for await 循环中被抛出，原代码将 AbortError
        // 转为 LLMTimeoutError 并重新抛出，导致生成器没有正常结束（没有 yield done 事件）
        // 修复：捕获 AbortError，yield error 事件后正常结束生成器（yield done 事件）
        if (error instanceof Error && error.name === 'AbortError') {
          logger.warn(`流式调用超时 (${timeout}ms)，正常结束生成器`)
          yield {
            type: 'error',
            error: new LLMTimeoutError(timeout, config.model),
          }
          yield { type: 'done', stopReason: 'error' }
          return
        }
        throw this.handleError(error)
      }
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   * 转换消息格式
   *
   * 将我们的 Message[] 转为 Anthropic SDK 的格式。
   * system 消息提取为 system 参数，其余消息转为 MessageParam[]。
   */
  private convertMessages(
    messages: Message[],
    systemPrompt?: string,
  ): { system: string | undefined; messages: MessageParam[] } {
    // 收集系统提示词
    let system = systemPrompt ?? ''

    // 从消息列表中提取 system 消息
    const nonSystemMessages: Message[] = []
    for (const msg of messages) {
      if (msg.role === 'system') {
        // 将 system 消息的文本内容追加到系统提示词
        const text = msg.content
          .filter((block): block is Extract<MessageContent, { type: 'text' }> => block.type === 'text')
          .map(block => block.text)
          .join('\n')
        system = system ? `${system}\n${text}` : text
      } else {
        nonSystemMessages.push(msg)
      }
    }

    // 转换非 system 消息
    const anthropicMessages: MessageParam[] = []
    for (const msg of nonSystemMessages) {
      const content = this.convertMessageContent(msg)
      anthropicMessages.push({
        role: msg.role as 'user' | 'assistant',
        content,
      })
    }

    return {
      system: system || undefined,
      messages: anthropicMessages,
    }
  }

  /**
   * 转换单条消息的内容块
   *
   * 将我们的 MessageContent[] 转为 Anthropic SDK 的 content 格式。
   */
  private convertMessageContent(msg: Message): Anthropic.ContentBlockParam[] | string {
    const blocks: Anthropic.ContentBlockParam[] = []

    for (const block of msg.content) {
      switch (block.type) {
        case 'text':
          blocks.push({ type: 'text', text: block.text })
          break

        case 'tool_use':
          blocks.push({
            type: 'tool_use',
            id: block.id,
            name: block.name,
            input: block.input,
          })
          break

        case 'tool_result':
          blocks.push({
            type: 'tool_result',
            tool_use_id: block.toolUseId,
            content: block.content,
            ...(block.isError ? { is_error: true } : {}),
          })
          break

        case 'thinking':
          // Anthropic thinking 块在发送时不需要包含
          break
      }
    }

    // 如果只有一个 text 块，直接返回字符串（更简洁）
    if (blocks.length === 1 && blocks[0]!.type === 'text') {
      return (blocks[0] as { type: 'text'; text: string }).text
    }

    return blocks
  }

  /**
   * 转换工具定义
   *
   * 将我们的 ToolDefinition[] 转为 Anthropic 的 tool 格式。
   */
  private convertTools(tools?: ToolDefinition[]): Tool[] {
    if (!tools || tools.length === 0) return []

    return tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      input_schema: {
        type: 'object' as const,
        ...tool.inputSchema,
      },
    }))
  }

  /**
   * 转换非流式响应
   *
   * 将 Anthropic SDK 的 Message 响应转为 LLMCallResult。
   */
  private convertResponse(response: Anthropic.Message): LLMCallResult {
    const content: MessageContent[] = []

    for (const block of response.content) {
      switch (block.type) {
        case 'text':
          content.push({
            type: 'text',
            text: block.text,
          })
          break

        case 'tool_use':
          content.push({
            type: 'tool_use',
            id: block.id,
            name: block.name,
            input: block.input as Record<string, unknown>,
          })
          break

        case 'thinking':
          content.push({
            type: 'thinking',
            text: block.thinking,
          })
          break
      }
    }

    const usage: TokenUsage = {
      promptTokens: response.usage.input_tokens,
      completionTokens: response.usage.output_tokens,
      totalTokens: response.usage.input_tokens + response.usage.output_tokens,
    }

    const stopReason = response.stop_reason ?? 'end_turn'

    const message: Message = {
      role: 'assistant',
      content,
      timestamp: Date.now(),
      usage,
      stopReason,
    }

    return {
      message,
      usage,
      stopReason,
      finishReason: response.stop_reason ?? undefined,
    }
  }

  /**
   * 转换流式事件
   *
   * 将 Anthropic SSE 事件转为 LLMStreamEvent。
   * 返回 null 表示忽略该事件。
   */
  private convertStreamEvent(
    event: Anthropic.MessageStreamEvent,
    currentToolId: string,
    currentToolName: string,
    inToolBlock: boolean,
    accumulatedInputTokens: number,
  ): LLMStreamEvent | null {
    switch (event.type) {
      // 消息开始 — 提取 input_tokens（promptTokens）
      case 'message_start': {
        const inputTokens = event.message?.usage?.input_tokens ?? 0
        if (inputTokens > 0) {
          return {
            type: 'usage',
            usage: {
              promptTokens: inputTokens,
              completionTokens: 0,
              totalTokens: inputTokens,
            },
          }
        }
        return null
      }

      // 内容块开始
      case 'content_block_start': {
        const block = event.content_block
        if (block.type === 'tool_use') {
          return {
            type: 'tool-use-start',
            toolUse: {
              id: block.id,
              name: block.name,
              input: {},
            },
          }
        }
        // text 块开始 — 忽略
        return null
      }

      // 内容块增量
      case 'content_block_delta': {
        const delta = event.delta

        if (delta.type === 'text_delta') {
          return {
            type: 'text-delta',
            text: delta.text,
          }
        }

        if (delta.type === 'input_json_delta') {
          return {
            type: 'tool-use-delta',
            toolUse: {
              id: currentToolId,
              name: currentToolName,
              input: {},
              inputDelta: delta.partial_json,
            },
          }
        }

        if (delta.type === 'thinking_delta') {
          return {
            type: 'thinking-delta',
            thinking: delta.thinking,
          }
        }

        return null
      }

      // 内容块结束
      case 'content_block_stop':
        // 如果当前在工具调用块中，发出 tool-use-end
        if (inToolBlock) {
          return {
            type: 'tool-use-end',
            toolUse: {
              id: currentToolId,
              name: currentToolName,
              input: {},
            },
          }
        }
        return null

      // 消息增量 — 包含 usage 和 stop_reason
      case 'message_delta': {
        const delta = event.delta
        const usage = event.usage
        const completionTokens = usage?.output_tokens ?? 0

        const result: LLMStreamEvent = {
          type: 'usage',
          usage: {
            promptTokens: accumulatedInputTokens,
            completionTokens,
            totalTokens: accumulatedInputTokens + completionTokens,
          },
        }

        if (delta.stop_reason) {
          result.stopReason = delta.stop_reason
        }

        return result
      }

      case 'message_stop': {
        return null
      }


      default:
        return null
    }
  }

  /**
   * 获取模型信息
   *
   * 三层回退策略：
   * 1. Anthropic 不提供模型信息查询 API，无法从远程动态获取，跳过
   * 2. 使用 inferModelInfo(model) 本地映射推断已知模型参数
   * 3. 若 inferModelInfo 无法识别该模型，补充合理默认值
   */
  async getModelInfo(model: string): Promise<LLMModelInfo> {
    // 第一层：Anthropic 不提供模型信息查询 API，跳过
    // 第二层：使用本地映射推断模型信息
    const info = inferModelInfo(model)

    // 第三层：补充默认值
    const result: LLMModelInfo = {
      maxContextTokens: info.maxContextTokens ?? 200000,
      maxOutputTokens: info.maxOutputTokens ?? 8192,
      contextWindow: info.contextWindow ?? 200000,
    }

    logger.debug(`getModelInfo: model=${model}, source=${info.maxContextTokens ? 'inferModelInfo' : '默认值'}`, result)

    return result
  }

  /**
   * 统一错误处理
   *
   * 将 Anthropic SDK 的各种错误转为友好的错误消息。
   */
  private handleError(error: unknown): Error {
    if (error instanceof Anthropic.APIError) {
      switch (error.status) {
        case 401:
          // P0-24: 使用脱敏后的 API Key，防止泄露
          return new Error(`Anthropic API Key 无效或已过期 (key: ${this.maskedApiKey})，请检查 ANTHROPIC_API_KEY 环境变量。`)
        case 429:
          return new Error('Anthropic API 请求速率超限，请稍后重试。')
        case 500:
          return new Error('Anthropic API 服务器内部错误，请稍后重试。')
        case 503:
          return new Error('Anthropic API 服务暂时不可用，请稍后重试。')
        default:
          return new Error(`Anthropic API 错误 (${error.status}): ${error.message}`)
      }
    }

    if (error instanceof Error) {
      if (error.message.includes('ENOTFOUND') || error.message.includes('ECONNREFUSED')) {
        return new Error('无法连接到 Anthropic API，请检查网络连接。')
      }
      // P0-24: 确保错误消息中不包含完整 API Key
      return new Error(this.sanitizeErrorMessage(error.message))
    }

    return new Error(`Anthropic 调用失败: ${String(error)}`)
  }

  /**
   * P0-24: 清洗错误消息中可能泄露的 API Key
   *
   * 检查错误消息是否包含完整的 API Key，如果包含则替换为脱敏版本。
   */
  private sanitizeErrorMessage(message: string): string {
    // 如果错误消息中包含脱敏 key 的前缀，说明可能泄露了完整 key
    if (this.maskedApiKey.includes('****') && this.maskedApiKey.length > 8) {
      const prefix = this.maskedApiKey.slice(0, 4)
      // 尝试匹配以该前缀开头的长字符串（可能是 API Key）
      const keyPattern = new RegExp(`${prefix}[A-Za-z0-9_-]{8,}`, 'g')
      return message.replace(keyPattern, this.maskedApiKey)
    }
    return message
  }
}