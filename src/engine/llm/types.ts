/**
 * LLM 统一接口类型
 *
 * 定义 LLM 客户端的统一调用接口、配置和结果类型，
 * 支持 Anthropic 和 OpenAI 两种 Provider。
 *
 * @module engine/llm/types
 */

import type { Message, ToolDefinition } from '../../types/message.js'
import type { TokenUsage } from '../../types/context.js'

/** LLM Provider 类型 */
export type LLMProvider = 'anthropic' | 'openai'

/**
 * P1-11: LLM 调用超时错误
 *
 * 当 LLM 调用超过 requestTimeout 时抛出，
 * Agent Loop 捕获后可决定重试或降级。
 */
export class LLMTimeoutError extends Error {
  /** 超时时间（毫秒） */
  readonly timeout: number
  /** 模型名称 */
  readonly model: string

  constructor(timeout: number, model: string) {
    super(`LLM 调用超时 (${timeout}ms)，模型: ${model}`)
    this.name = 'LLMTimeoutError'
    this.timeout = timeout
    this.model = model
  }
}

/** LLM 调用配置 */
export interface LLMCallConfig {
  /** Provider 类型 */
  provider: LLMProvider
  /** 模型名称 */
  model: string
  /** API Key（从环境变量读取，也可显式传入） */
  apiKey?: string
  /** Base URL（自定义端点） */
  baseURL?: string
  /** 最大 token 数 */
  maxTokens: number
  /** 温度 */
  temperature?: number
  /** top_p */
  topP?: number
  /** 系统提示词 */
  systemPrompt?: string
  /** 消息列表 */
  messages: Message[]
  /** 工具定义 */
  tools?: ToolDefinition[]
  /** 是否流式 */
  stream?: boolean
  /** P1-11: 请求超时时间（毫秒，默认 120000 = 120秒） */
  requestTimeout?: number
}

/** LLM 调用结果 */
export interface LLMCallResult {
  /** 助手消息 */
  message: Message
  /** token 使用 */
  usage: TokenUsage
  /** 停止原因 */
  stopReason: string
  /** 完成原因详情 */
  finishReason?: string
}

/** 流式事件 */
export interface LLMStreamEvent {
  /** 事件类型 */
  type: 'text-delta' | 'tool-use-start' | 'tool-use-delta' | 'tool-use-end' | 'thinking-delta' | 'usage' | 'error' | 'done'
  /** 文本增量（text-delta） */
  text?: string
  /** 工具调用信息（tool-use-*） */
  toolUse?: {
    id: string
    name: string
    input: Record<string, unknown>
    inputDelta?: string
  }
  /** 思考增量（thinking-delta） */
  thinking?: string
  /** token 使用（usage） */
  usage?: TokenUsage
  /** 停止原因（done 事件携带，如 'end_turn'/'tool_use'/'max_tokens'） */
  stopReason?: string
  /** 错误信息（error 事件携带，P0-D 修复：流式调用超时等异常场景） */
  error?: Error
}

/** 模型信息 */
export interface LLMModelInfo {
  /** 最大上下文窗口 token 数 */
  maxContextTokens?: number
  /** 最大输出 token 数 */
  maxOutputTokens?: number
  /** 上下文窗口（别名） */
  contextWindow?: number
}

/** LLM 客户端统一接口 */
export interface LLMClient {
  /** 非流式调用 */
  call(config: LLMCallConfig): Promise<LLMCallResult>

  /** 流式调用 */
  stream(config: LLMCallConfig): AsyncGenerator<LLMStreamEvent, void, undefined>

  /** 获取模型信息 */
  getModelInfo(model: string): Promise<LLMModelInfo>
}