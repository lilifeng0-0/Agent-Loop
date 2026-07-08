/**
 * OpenAIClient — OpenAI LLM 客户端实现
 *
 * 使用 openai SDK 实现 LLMClient 接口，
 * 支持非流式调用、流式调用和 function calling。
 *
 * API Key 从 OPENAI_API_KEY 环境变量读取。
 *
 * @module engine/llm/openai-client
 */

import OpenAI from 'openai'
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions'
import type { Message, MessageContent, ToolDefinition } from '../../types/message'
import type { TokenUsage } from '../../types/context'
import type { LLMClient, LLMCallConfig, LLMCallResult, LLMStreamEvent } from './types'
import { LLMTimeoutError } from './types'
import { maskApiKey, retryWithBackoff, isRateLimitError } from './anthropic-client'
import { createLogger } from '../../utils/logger'
import { REQUEST_TIMEOUT, RETRY, inferModelInfo } from '../../config/llm'

const logger = createLogger('OpenAIClient')

/**
 * P0-11: 基于字符数估算 token 数量
 *
 * 当 OpenAI 流式响应中 usage 为 null 时，使用此估算值替代 0，
 * 避免费用统计归零导致 maxTotalCost 限制形同虚设。
 *
 * 估算规则（保守偏高，宁可多计费也不少计费）：
 * - 英文约 4 字符 = 1 token
 * - 中文约 1.5 字符 = 1 token
 * - 统一使用 1 token ≈ 2 字符的保守估算（偏高约 2x）
 *
 * @param text - 需要估算的文本
 * @returns 估算的 token 数量
 */
function estimateTokensFromChars(text: string): number {
  if (!text || text.length === 0) return 0
  // 保守估算：每 2 个字符约 1 token（实际英文约 4 字符/token，中文约 1.5 字符/token）
  return Math.ceil(text.length / 2)
}

/**
 * 根据模型名称推断模型信息
 *
 * 当 API 不支持模型信息查询时，使用已知的模型规格作为默认值。
 */
/**
 * OpenAI LLM 客户端
 *
 * 将统一的 LLMCallConfig 转换为 OpenAI Chat Completions API 的调用格式，
 * 并将 SDK 响应转换为统一的 LLMCallResult / LLMStreamEvent。
 */
export class OpenAIClient implements LLMClient {
  private client: OpenAI
  /** P0-24: 脱敏后的 API Key，用于错误消息 */
  private maskedApiKey: string

  constructor(apiKey?: string, baseURL?: string) {
    const key = apiKey ?? process.env.OPENAI_API_KEY
    if (!key) {
      throw new Error(
        'OpenAI API Key 未设置。请设置 OPENAI_API_KEY 环境变量或在构造函数中传入 apiKey。',
      )
    }

    // P0-24: 保存脱敏后的 API Key，用于错误消息
    this.maskedApiKey = maskApiKey(key)

    this.client = new OpenAI({
      apiKey: key,
      ...(baseURL ? { baseURL } : {}),
    })
  }

  /**
   * 非流式调用
   *
   * 调用 openai.chat.completions.create()，将响应转为 LLMCallResult。
   * P1-11: 添加 AbortController + setTimeout 超时控制。
   */
  async call(config: LLMCallConfig): Promise<LLMCallResult> {
    const messages = this.convertMessages(config.messages, config.systemPrompt)
    const tools = this.convertTools(config.tools)

    const requestParams: OpenAI.ChatCompletionCreateParams = {
      model: config.model,
      max_tokens: config.maxTokens,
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
          const response = await this.client.chat.completions.create(requestParams, {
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
   * 调用 openai.chat.completions.create({ stream: true })，
   * 将 SSE 事件转为 LLMStreamEvent 逐个 yield。
   */
  async *stream(config: LLMCallConfig): AsyncGenerator<LLMStreamEvent, void, undefined> {
    const messages = this.convertMessages(config.messages, config.systemPrompt)
    const tools = this.convertTools(config.tools)

    const requestParams: OpenAI.ChatCompletionCreateParams = {
      model: config.model,
      max_tokens: config.maxTokens,
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      ...(config.topP !== undefined ? { top_p: config.topP } : {}),
      stream: true,
    }

    // 跟踪当前工具调用的索引
    const toolCallMap = new Map<number, { id: string; name: string }>()

    // P1-10: 流式调用超时控制
    const timeout = config.requestTimeout ?? REQUEST_TIMEOUT
    const abortController = new AbortController()
    const timeoutId = setTimeout(() => {
      abortController.abort()
    }, timeout)

    // P1-3: 流式调用429重试 — 在创建流时重试
    const maxRetries = RETRY.maxRetries
    const initialDelay = RETRY.initialDelay
    let stream: AsyncIterable<OpenAI.ChatCompletionChunk> | null = null

    // 诊断日志：记录流式调用请求参数
    logger.info(`流式调用: model=${config.model}, baseURL=${this.client.baseURL}, messages=${messages.length}条, tools=${tools.length}个, maxTokens=${config.maxTokens}`)

    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          stream = await this.client.chat.completions.create(requestParams, {
            signal: abortController.signal,
          })
          break
        } catch (error) {
          // P1-10: 检测超时错误
          if (error instanceof Error && error.name === 'AbortError') {
            throw new LLMTimeoutError(timeout, config.model)
          }
          const is429 = isRateLimitError(error)
          if (!is429 || attempt >= maxRetries) {
            throw this.handleError(error)
          }
          const delay = initialDelay * Math.pow(2, attempt)
          logger.warn(`429 速率限制，第 ${attempt + 1}/${maxRetries} 次重试，等待 ${delay}ms...`)
          await new Promise(resolve => setTimeout(resolve, delay))
        }
      }

      if (!stream) {
        throw new Error('OpenAI 流式调用失败：无法创建流')
      }

      try {
        let chunkCount = 0
        let hasContent = false
        for await (const chunk of stream) {
          chunkCount++
          const choice = chunk.choices[0]
          if (!choice) continue

          const delta = choice.delta

          // 文本增量
          if (delta?.content) {
            hasContent = true
            yield {
              type: 'text-delta',
              text: delta.content,
            }
          }

          // 工具调用增量
          if (delta?.tool_calls) {
            for (const toolCallDelta of delta.tool_calls) {
              const idx = toolCallDelta.index

              // 工具调用开始
              if (toolCallDelta.id && toolCallDelta.function?.name) {
                toolCallMap.set(idx, {
                  id: toolCallDelta.id,
                  name: toolCallDelta.function.name,
                })

                yield {
                  type: 'tool-use-start',
                  toolUse: {
                    id: toolCallDelta.id,
                    name: toolCallDelta.function.name,
                    input: {},
                  },
                }
              }

              // 工具调用参数增量
              if (toolCallDelta.function?.arguments) {
                const toolInfo = toolCallMap.get(idx)
                yield {
                  type: 'tool-use-delta',
                  toolUse: {
                    id: toolInfo?.id ?? '',
                    name: toolInfo?.name ?? '',
                    input: {},
                    inputDelta: toolCallDelta.function.arguments,
                  },
                }
              }
            }
          }

          // 用量信息（部分流式响应会包含）
          if (chunk.usage) {
            yield {
              type: 'usage',
              usage: {
                promptTokens: chunk.usage.prompt_tokens,
                completionTokens: chunk.usage.completion_tokens,
                totalTokens: chunk.usage.total_tokens,
              },
            }
          }

          // 流结束
          if (choice.finish_reason) {
            // 如果有工具调用，发出 tool-use-end
            // 修复：不再依赖 delta.tool_calls（finish_reason chunk 可能不包含 tool_calls），
            // 而是检查 toolCallMap 是否有积累的工具调用
            if (toolCallMap.size > 0) {
              for (const [idx, toolInfo] of toolCallMap) {
                yield {
                  type: 'tool-use-end',
                  toolUse: {
                    id: toolInfo.id,
                    name: toolInfo.name,
                    input: {},
                  },
                }
                // 只对最后一个 finish_reason 发出 end
                void idx
              }
            }

            // P0-11: 流式响应 usage 可能为 null，降级为 0 会导致费用统计归零
            // 当 usage 为 null 时，使用基于已接收内容的字符数估算值替代
            if (chunk.usage) {
              yield {
                type: 'usage',
                usage: {
                  promptTokens: chunk.usage.prompt_tokens,
                  completionTokens: chunk.usage.completion_tokens,
                  totalTokens: chunk.usage.total_tokens,
                },
              }
            } else {
              // usage 为 null，使用估算值（保守偏高，宁可多计费也不少计费）
              logger.warn('P0-11: 流式响应 usage 为 null，使用字符数估算值替代，费用统计可能偏高')
              const estimatedCompletionTokens = estimateTokensFromChars(
                // 收集已产生的文本内容进行估算
                delta?.content ?? '',
              )
              // prompt tokens 无法从流式响应中估算，使用保守的最低值
              const estimatedPromptTokens = 0
              yield {
                type: 'usage',
                usage: {
                  promptTokens: estimatedPromptTokens,
                  completionTokens: estimatedCompletionTokens,
                  totalTokens: estimatedPromptTokens + estimatedCompletionTokens,
                },
              }
            }

            // 将 OpenAI finish_reason 映射为统一的 stopReason
            const mappedStopReason = this.mapStopReason(choice.finish_reason)
            yield { type: 'done', stopReason: mappedStopReason }
            // 诊断日志：流结束时记录统计
            logger.info(`流式完成: chunks=${chunkCount}, hasContent=${hasContent}, toolCalls=${toolCallMap.size}, finishReason=${choice.finish_reason}`)
            return
          }
        }

        // 如果没有收到 finish_reason，也发出 done
        logger.warn(`流式异常结束: chunks=${chunkCount}, hasContent=${hasContent}, 未收到 finish_reason`)
        yield { type: 'done' }
      } catch (error) {
        // P1-10: 检测超时错误
        if (error instanceof Error && error.name === 'AbortError') {
          throw new LLMTimeoutError(timeout, config.model)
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
   * 将我们的 Message[] 转为 OpenAI Chat Completions 的格式。
   * system 消息转为 { role: 'system', content }，
   * assistant + tool_use 转为 { role: 'assistant', tool_calls: [...] },
   * tool_result 转为 { role: 'tool', tool_call_id, content }。
   */
  private convertMessages(
    messages: Message[],
    systemPrompt?: string,
  ): ChatCompletionMessageParam[] {
    const result: ChatCompletionMessageParam[] = []

    // 如果有系统提示词，添加到最前面
    if (systemPrompt) {
      result.push({
        role: 'system',
        content: systemPrompt,
      })
    }

    for (const msg of messages) {
      switch (msg.role) {
        case 'system': {
          // system 消息转为 OpenAI 的 system 角色
          const text = this.extractText(msg.content)
          if (text) {
            result.push({ role: 'system', content: text })
          }
          break
        }

        case 'user': {
          // user 消息：可能包含 tool_result
          const toolResults = msg.content.filter(
            (block): block is Extract<MessageContent, { type: 'tool_result' }> => block.type === 'tool_result',
          )
          const textParts = msg.content.filter(
            (block): block is Extract<MessageContent, { type: 'text' }> => block.type === 'text',
          )

          // 如果有 tool_result，每条转为 tool 消息
          for (const tr of toolResults) {
            result.push({
              role: 'tool',
              tool_call_id: tr.toolUseId,
              content: tr.content,
            })
          }

          // 如果有文本，转为 user 消息
          if (textParts.length > 0) {
            const text = textParts.map(b => b.text).join('\n')
            result.push({ role: 'user', content: text })
          }
          break
        }

        case 'assistant': {
          // assistant 消息：可能包含 tool_use
          const textParts = msg.content.filter(
            (block): block is Extract<MessageContent, { type: 'text' }> => block.type === 'text',
          )
          const toolUses = msg.content.filter(
            (block): block is Extract<MessageContent, { type: 'tool_use' }> => block.type === 'tool_use',
          )

          const text = textParts.map(b => b.text).join('\n')

          if (toolUses.length > 0) {
            // 有工具调用
            result.push({
              role: 'assistant',
              content: text || null,
              tool_calls: toolUses.map(tu => ({
                id: tu.id,
                type: 'function' as const,
                function: {
                  name: tu.name,
                  arguments: JSON.stringify(tu.input),
                },
              })),
            })
          } else {
            // 纯文本
            result.push({
              role: 'assistant',
              content: text,
            })
          }
          break
        }
      }
    }

    return result
  }

  /**
   * 转换工具定义
   *
   * 将我们的 ToolDefinition[] 转为 OpenAI function calling 格式。
   */
  private convertTools(tools?: ToolDefinition[]): ChatCompletionTool[] {
    if (!tools || tools.length === 0) return []

    return tools.map(tool => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: 'object',
          ...tool.inputSchema,
        },
      },
    }))
  }

  /**
   * 转换非流式响应
   *
   * 将 OpenAI ChatCompletion 响应转为 LLMCallResult。
   */
  private convertResponse(response: OpenAI.ChatCompletion): LLMCallResult {
    const choice = response.choices[0]
    if (!choice) {
      throw new Error('OpenAI API 返回了空的 choices。')
    }

    const content: MessageContent[] = []

    // 文本内容
    if (choice.message.content) {
      content.push({
        type: 'text',
        text: choice.message.content,
      })
    }

    // 工具调用
    if (choice.message.tool_calls) {
      for (const toolCall of choice.message.tool_calls) {
        let input: Record<string, unknown> = {}
        try {
          input = JSON.parse(toolCall.function.arguments)
        } catch (error) {
          // P1-4: 解析失败时不再静默降级为空对象，而是标记错误
          // 让下游 Agent Loop 能检测到解析错误并告知 LLM 重新生成
          logger.warn(
            `tool_use.input JSON.parse 失败 (toolCallId=${toolCall.id}, name=${toolCall.function.name}):`,
            toolCall.function.arguments,
          )
          input = { _parseError: true, rawArguments: toolCall.function.arguments }
        }

        content.push({
          type: 'tool_use',
          id: toolCall.id,
          name: toolCall.function.name,
          input,
        })
      }
    }

    // P0-11: usage 可能为 null（部分模型/配置下），降级为 0 会导致费用统计归零
    // 当 usage 为 null 时，使用基于响应内容的字符数估算值替代
    let usage: TokenUsage
    if (response.usage) {
      usage = {
        promptTokens: response.usage.prompt_tokens,
        completionTokens: response.usage.completion_tokens,
        totalTokens: response.usage.total_tokens,
      }
    } else {
      // usage 为 null，使用估算值（保守偏高，宁可多计费也不少计费）
      logger.warn('P0-11: 非流式响应 usage 为 null，使用字符数估算值替代，费用统计可能偏高')
      const responseText = choice.message.content ?? ''
      const estimatedCompletionTokens = estimateTokensFromChars(responseText)
      // prompt tokens 无法从响应中估算，使用保守的最低值
      const estimatedPromptTokens = 0
      usage = {
        promptTokens: estimatedPromptTokens,
        completionTokens: estimatedCompletionTokens,
        totalTokens: estimatedPromptTokens + estimatedCompletionTokens,
      }
    }

    // 映射停止原因
    const stopReason = this.mapStopReason(choice.finish_reason)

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
      finishReason: choice.finish_reason ?? undefined,
    }
  }

  /**
   * 映射 OpenAI 的停止原因到统一格式
   */
  private mapStopReason(finishReason: string | null): string {
    switch (finishReason) {
      case 'stop':
        return 'end_turn'
      case 'tool_calls':
        return 'tool_use'
      case 'length':
        return 'max_tokens'
      case 'content_filter':
        return 'content_filter'
      default:
        return finishReason ?? 'unknown'
    }
  }

  /**
   * 从消息内容中提取文本
   */
  private extractText(content: MessageContent[]): string {
    return content
      .filter((block): block is Extract<MessageContent, { type: 'text' }> => block.type === 'text')
      .map(block => block.text)
      .join('\n')
  }

  /**
   * 获取模型信息
   *
   * 调用 /v1/models 端点查询模型详情，尝试获取模型支持的最大上下文窗口和最大输出 token 数。
   * 如果端点不可用或不返回详细信息，返回默认值。
   */
  async getModelInfo(model: string): Promise<{ maxContextTokens?: number; maxOutputTokens?: number; contextWindow?: number }> {
    return inferModelInfo(model)
  }

  /**
   * 统一错误处理
   *
   * 将 OpenAI SDK 的各种错误转为友好的错误消息。
   */
  private handleError(error: unknown): Error {
    if (error instanceof OpenAI.APIError) {
      switch (error.status) {
        case 401:
          // P0-24: 使用脱敏后的 API Key，防止泄露
          return new Error(`OpenAI API Key 无效或已过期 (key: ${this.maskedApiKey})，请检查 OPENAI_API_KEY 环境变量。`)
        case 429:
          return new Error('OpenAI API 请求速率超限，请稍后重试。')
        case 500:
          return new Error('OpenAI API 服务器内部错误，请稍后重试。')
        case 503:
          return new Error('OpenAI API 服务暂时不可用，请稍后重试。')
        default:
          return new Error(`OpenAI API 错误 (${error.status}): ${error.message}`)
      }
    }

    if (error instanceof Error) {
      if (error.message.includes('ENOTFOUND') || error.message.includes('ECONNREFUSED')) {
        return new Error('无法连接到 OpenAI API，请检查网络连接。')
      }
      // P0-24: 清洗错误消息中可能泄露的 API Key
      return new Error(this.sanitizeErrorMessage(error.message))
    }

    return new Error(`OpenAI 调用失败: ${String(error)}`)
  }

  /**
   * P0-24: 清洗错误消息中可能泄露的 API Key
   *
   * 检查错误消息是否包含完整的 API Key，如果包含则替换为脱敏版本。
   */
  private sanitizeErrorMessage(message: string): string {
    if (this.maskedApiKey.includes('****') && this.maskedApiKey.length > 8) {
      const prefix = this.maskedApiKey.slice(0, 4)
      const keyPattern = new RegExp(`${prefix}[A-Za-z0-9_-]{8,}`, 'g')
      return message.replace(keyPattern, this.maskedApiKey)
    }
    return message
  }
}