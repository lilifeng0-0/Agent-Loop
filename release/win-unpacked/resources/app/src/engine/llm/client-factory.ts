/**
 * LLM 客户端工厂
 *
 * 根据 Provider 类型创建对应的 LLM 客户端实例。
 * 支持扩展新的 Provider。
 *
 * @module engine/llm/client-factory
 */

import type { LLMProvider, LLMClient } from './types.js'
import { AnthropicClient } from './anthropic-client.js'
import { OpenAIClient } from './openai-client.js'

/**
 * 创建 LLM 客户端
 *
 * 根据指定的 Provider 类型创建对应的客户端实例。
 * API Key 从环境变量读取，也可通过参数显式传入。
 *
 * @param provider - LLM Provider 类型
 * @param apiKey - 可选的 API Key（覆盖环境变量）
 * @param baseURL - 可选的自定义端点 URL
 * @returns LLM 客户端实例
 *
 * @example
 * ```typescript
 * // 使用环境变量中的 API Key
 * const client = createLLMClient('anthropic')
 *
 * // 显式传入 API Key
 * const client = createLLMClient('openai', 'sk-xxx')
 *
 * // 使用自定义端点
 * const client = createLLMClient('openai', undefined, 'https://api.example.com/v1')
 * ```
 */
export function createLLMClient(
  provider: LLMProvider,
  apiKey?: string,
  baseURL?: string,
): LLMClient {
  switch (provider) {
    case 'anthropic':
      return new AnthropicClient(apiKey, baseURL)
    case 'openai':
      return new OpenAIClient(apiKey, baseURL)
    default:
      throw new Error(`不支持的 LLM Provider: ${provider}`)
  }
}