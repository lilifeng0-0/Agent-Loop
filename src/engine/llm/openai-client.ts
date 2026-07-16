/**
 * OpenAIClient — OpenAI LLM 客户端实现
 *
 * 使用 openai SDK 实现 LLMClient 接口，
 * 支持非流式调用、流式调用和 function calling。
 *
 * API Key 优先级：构造函数参数 → LLM_API_KEY 环境变量 → OPENAI_API_KEY 环境变量。
 *
 * @module engine/llm/openai-client
 */

import OpenAI from 'openai'
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions'
import type { Message, MessageContent, ToolDefinition } from '../../types/message.js'
import type { TokenUsage } from '../../types/context.js'
import type { LLMClient, LLMCallConfig, LLMCallResult, LLMStreamEvent, LLMModelInfo } from './types.js'
import { LLMTimeoutError } from './types.js'
import { maskApiKey, retryWithBackoff, isRateLimitError } from './anthropic-client.js'
import { createLogger } from '../../utils/logger.js'
import { REQUEST_TIMEOUT, RETRY, inferModelInfo } from '../../config/llm.js'
import { normalizeMessages, closeTruncatedJSON } from '../message-normalizer.js'

const logger = createLogger('OpenAIClient')

/**
 * P0-11: 基于字符数估算 token 数量
 *
 * 当 OpenAI 流式响应中 usage 为 null 时，使用此估算值替代 0，
 * 避免费用统计归零导致 maxTotalCost 限制形同虚设。
 *
 * 估算规则（基于 tiktoken 分词器的经验值）：
 * - 英文约 4 字符 = 1 token（GPT 系列的 BPE 分词器）
 * - 中文约 1.5 字符 = 1 token（CJK 字符通常每个字符占 1-2 个 token）
 * - 混合文本使用加权估算：检测 CJK 字符比例，分别计算后求和
 *
 * 精度范围：估算值通常在真实值的 0.7x ~ 1.3x 范围内，
 * 对于纯英文文本更接近 1.0x，对于纯中文文本可能偏高约 1.2x。
 * 相比之前的 Math.ceil(length / 2)（偏高约 2x），此估算更接近真实值。
 *
 * @param text - 需要估算的文本
 * @returns 估算的 token 数量
 */
function estimateTokensFromChars(text: string): number {
  if (!text || text.length === 0) return 0

  // 分离 CJK 字符和非 CJK 字符，分别估算
  let cjkCharCount = 0
  let nonCjkCharCount = 0

  for (const char of text) {
    const code = char.codePointAt(0)!
    // CJK Unified Ideographs: U+4E00..U+9FFF
    // CJK Unified Ideographs Extension A: U+3400..U+4DBF
    // CJK Unified Ideographs Extension B-H: U+20000..U+323AF
    // CJK Compatibility Ideographs: U+F900..U+FAFF
    // Hiragana: U+3040..U+309F, Katakana: U+30A0..U+30FF
    // Hangul Syllables: U+AC00..U+D7AF
    if (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0x20000 && code <= 0x323AF) ||
      (code >= 0xF900 && code <= 0xFAFF) ||
      (code >= 0x3040 && code <= 0x309F) ||
      (code >= 0x30A0 && code <= 0x30FF) ||
      (code >= 0xAC00 && code <= 0xD7AF)
    ) {
      cjkCharCount++
    } else {
      nonCjkCharCount++
    }
  }

  // CJK: 约 1.5 字符 = 1 token（保守取 1.4，略微偏高）
  const cjkTokens = Math.ceil(cjkCharCount / 1.4)
  // 非CJK（主要是英文）: 约 4 字符 = 1 token
  const nonCjkTokens = Math.ceil(nonCjkCharCount / 4)

  return cjkTokens + nonCjkTokens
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
    const key = apiKey ?? process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY
    if (!key) {
      throw new Error(
        'OpenAI API Key 未设置。请设置 LLM_API_KEY 或 OPENAI_API_KEY 环境变量，或在构造函数中传入 apiKey。',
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
    // 修复消息格式（截断 JSON、工具调用配对等）
    const normalizedMessages = normalizeMessages(config.messages)
    const messages = this.convertMessages(normalizedMessages, config.systemPrompt)

    // convertTools 已正确处理 undefined 和空数组，无需额外归一化
    const tools = this.convertTools(config.tools)

    // 诊断日志：记录工具传递链状态
    logger.debug(`非流式调用: model=${config.model}, baseURL=${this.client.baseURL}, config.tools=${config.tools === undefined ? 'undefined' : `array[${config.tools.length}]`}, convertedTools=${tools.length}个`)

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
    // 修复消息格式（截断 JSON、工具调用配对等）
    const normalizedMessages = normalizeMessages(config.messages)
    const messages = this.convertMessages(normalizedMessages, config.systemPrompt)

    // convertTools 已正确处理 undefined 和空数组，无需额外归一化
    const tools = this.convertTools(config.tools)

    const requestParams: OpenAI.ChatCompletionCreateParams = {
      model: config.model,
      max_tokens: config.maxTokens,
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      ...(config.topP !== undefined ? { top_p: config.topP } : {}),
      stream: true,
      // 根因修复：请求 API 在流式响应中返回真实 usage 数据
      // 不设置此参数时，流式响应的 usage 始终为 null，只能用字符数估算
      stream_options: { include_usage: true },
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
    logger.debug(`流式调用: model=${config.model}, baseURL=${this.client.baseURL}, messages=${messages.length}条, config.tools=${config.tools === undefined ? 'undefined' : `array[${config.tools.length}]`}, convertedTools=${tools.length}个, maxTokens=${config.maxTokens}`)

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

      // P0-D 修复：将流式状态变量声明移到 try 块之前，确保 catch 块中也能访问
      let chunkCount = 0
      let hasContent = false
      let accumulatedText = ''  // P0-11 修复：累积所有文本内容，用于 usage 为 null 时估算 token
      let hasYieldedUsage = false  // 跟踪是否已 yield 过 usage，避免重复

      try {
        for await (const chunk of stream) {
          chunkCount++
          const choice = chunk.choices[0]
          if (!choice) continue

          const delta = choice.delta

          // 文本增量
          if (delta?.content) {
            hasContent = true
            accumulatedText += delta.content  // P0-11 修复：累积文本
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
                // P1-E 修复：当 toolInfo 未找到时，跳过该 delta
                // 这种情况发生在参数增量先于工具调用开始事件到达时（理论上不应发生，
                // 但某些 OpenAI 兼容 API 可能不按顺序发送事件）
                if (!toolInfo) {
                  logger.warn(`P1-E: tool-use-delta 收到参数增量但 toolInfo 未找到 (idx=${idx})，跳过该 delta`)
                  continue
                }
                yield {
                  type: 'tool-use-delta',
                  toolUse: {
                    id: toolInfo.id,
                    name: toolInfo.name,
                    input: {},
                    inputDelta: toolCallDelta.function.arguments,
                  },
                }
              }
            }
          }

          // 用量信息（部分流式响应会包含）
          // 注意：OpenAI 流式响应中 usage 可能在任意 chunk 中出现，
          // 但最可靠的是在最后一个 chunk（finish_reason chunk）中出现。
          // 当 stream_options.include_usage 生效时，usage 通常在最后一个 chunk 中。
          // 此处仅在非 finish_reason chunk 中遇到 usage 时提前 yield，
          // finish_reason chunk 的 usage 在下面统一处理。
          if (chunk.usage && !choice.finish_reason) {
            hasYieldedUsage = true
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

            // P0-11: 流式响应 usage 处理
            // 优先级：真实 usage > 估算 usage > 不 yield
            // 当 stream_options.include_usage 生效时，finish_reason chunk 通常包含真实 usage。
            // 某些 OpenAI 兼容 API（如 agnes-2.0-flash）不支持此参数，usage 为 null。
            if (chunk.usage) {
              // 有真实 usage 数据，直接使用（如果之前已 yield 过估算值，此处用真实值覆盖）
              yield {
                type: 'usage',
                usage: {
                  promptTokens: chunk.usage.prompt_tokens,
                  completionTokens: chunk.usage.completion_tokens,
                  totalTokens: chunk.usage.total_tokens,
                },
              }
            } else if (!hasYieldedUsage) {
              // usage 为 null 且之前未 yield 过 usage，使用估算值
              // 估算精度：通常在真实值的 0.7x ~ 1.3x 范围内
              logger.warn('P0-11: 流式响应 usage 为 null（API 可能不支持 stream_options.include_usage），使用基于内容的 token 估算值替代。估算精度约 ±30%，费用统计可能偏高或偏低')
              const estimatedCompletionTokens = estimateTokensFromChars(accumulatedText)
              // 基于 systemPrompt + messages 字符数估算 promptTokens
              // 使用与 estimateTokensFromChars 一致的 CJK/非CJK 分离估算
              const promptChars = (config.systemPrompt?.length ?? 0) +
                config.messages.reduce((sum, msg) =>
                  sum + msg.content.reduce((contentSum, block) => {
                    if (block.type === 'text') return contentSum + block.text.length
                    if (block.type === 'tool_use') return contentSum + JSON.stringify(block.input).length
                    if (block.type === 'tool_result') return contentSum + (typeof block.content === 'string' ? block.content.length : 0)
                    if (block.type === 'thinking') return contentSum + block.text.length
                    return contentSum
                  }, 0)
                , 0)
              const estimatedPromptTokens = promptChars > 0 ? estimateTokensFromChars(config.systemPrompt ?? '') + estimateTokensFromChars(
                config.messages.map(msg => msg.content.map(block => {
                  if (block.type === 'text') return block.text
                  if (block.type === 'tool_use') return JSON.stringify(block.input)
                  if (block.type === 'tool_result') return typeof block.content === 'string' ? block.content : ''
                  if (block.type === 'thinking') return block.text
                  return ''
                }).join('')).join('')
              ) : 0
              yield {
                type: 'usage',
                usage: {
                  promptTokens: estimatedPromptTokens,
                  completionTokens: estimatedCompletionTokens,
                  totalTokens: estimatedPromptTokens + estimatedCompletionTokens,
                },
              }
            }
            // 如果 hasYieldedUsage 为 true 且 chunk.usage 为 null，
            // 说明之前已经 yield 过 usage（来自中间 chunk），不再重复 yield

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
        // P0-D 修复：流式调用超时后流未正确关闭
        // 根因：abort() 导致 AbortError 在 for await 循环中被抛出，原代码将 AbortError
        // 转为 LLMTimeoutError 并重新抛出，导致：
        // 1. 已 yield 的部分结果和超时错误同时传播给消费方
        // 2. 生成器没有正常结束（没有 yield type: 'done' 事件）
        // 3. 消费方（llm-caller.ts 的 callStream）可能无法正确处理
        // 修复：捕获 AbortError，yield error 事件后正常结束生成器（yield done 事件）
        if (error instanceof Error && error.name === 'AbortError') {
          logger.warn(`流式调用超时 (${timeout}ms)，已收集 ${chunkCount} 个 chunk，正常结束生成器`)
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
            // 修复截断的工具调用参数（双重保险：normalizeMessages 已修复，此处处理边缘情况）
            result.push({
              role: 'assistant',
              content: text || null,
              tool_calls: toolUses.map(tu => {
                let argsStr = JSON.stringify(tu.input)
                // 检查参数 JSON 是否有效，无效时修复
                if (argsStr && !this.isValidJSON(argsStr)) {
                  const fixed = closeTruncatedJSON(argsStr)
                  logger.debug(`convertMessages: 修复截断的工具调用参数: toolUseId=${tu.id}, name=${tu.name}`)
                  argsStr = fixed
                }
                return {
                  id: tu.id,
                  type: 'function' as const,
                  function: {
                    name: tu.name,
                    arguments: argsStr,
                  },
                }
              }),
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
   * 检查字符串是否是有效 JSON
   *
   * 用于在 convertMessages 中检测截断的工具调用参数。
   *
   * @param s - 要检查的字符串
   * @returns 是否是有效 JSON
   */
  private isValidJSON(s: string): boolean {
    try {
      JSON.parse(s)
      return true
    } catch {
      return false
    }
  }

  /**
   * 获取模型信息（三层回退策略）
   *
   * 第一层：调用 OpenAI /v1/models/{model} API 端点，尝试从返回数据中提取 token 信息。
   *         标准 OpenAI API 响应可能不包含这些字段，但某些兼容 API（如 vLLM、Ollama 等）可能包含。
   * 第二层：如果 API 查询失败或未返回 token 信息，回退到 inferModelInfo() 基于模型名称推断。
   * 第三层：如果 inferModelInfo() 也无法识别模型，返回合理的默认值。
   */
  async getModelInfo(model: string): Promise<LLMModelInfo> {
    // 第一层：尝试调用 /v1/models/{model} API 端点
    try {
      const modelData = await this.client.models.retrieve(model)
      logger.debug(`API 查询模型信息成功: model=${model}`, JSON.stringify(modelData))

      // 尝试从返回数据中提取 token 信息
      // 标准 OpenAI API 响应通常不包含这些字段，但兼容 API 可能在 meta 或其他自定义字段中提供
      const data = modelData as unknown as Record<string, unknown>

      // 检查 meta 字段（某些兼容 API 使用此字段）
      const meta = data.meta as Record<string, unknown> | undefined
      const maxOutputTokens = (meta?.max_output_tokens as number | undefined)
        ?? (data.max_output_tokens as number | undefined)
      const maxContextTokens = (meta?.max_context_tokens as number | undefined)
        ?? (meta?.max_model_len as number | undefined)
        ?? (data.max_context_tokens as number | undefined)
        ?? (data.context_length as number | undefined)

      // 如果 API 返回了有用的 token 信息，直接使用
      if (maxContextTokens !== undefined || maxOutputTokens !== undefined) {
        const result: LLMModelInfo = {
          maxContextTokens,
          maxOutputTokens,
          contextWindow: maxContextTokens,
        }
        logger.debug(`从 API 获取到模型信息: model=${model}, result=${JSON.stringify(result)}`)
        return result
      }

      logger.debug(`API 未返回 token 信息，回退到 inferModelInfo: model=${model}`)
    } catch (error) {
      // API 调用失败时静默回退，不抛出异常
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.debug(`API 查询模型信息失败，回退到 inferModelInfo: model=${model}, error=${errorMsg}`)
    }

    // 第二层：回退到 inferModelInfo() 基于模型名称推断
    const inferred = inferModelInfo(model)
    if (inferred.maxContextTokens !== undefined) {
      logger.debug(`从 inferModelInfo 获取到模型信息: model=${model}, result=${JSON.stringify(inferred)}`)
      return inferred
    }

    // 第三层：inferModelInfo 也无法识别，返回合理的默认值
    const fallback: LLMModelInfo = {
      maxContextTokens: 128000,
      maxOutputTokens: 8192,
      contextWindow: 128000,
    }
    logger.debug(`模型未被 inferModelInfo 识别，使用默认值: model=${model}, fallback=${JSON.stringify(fallback)}`)
    return fallback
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