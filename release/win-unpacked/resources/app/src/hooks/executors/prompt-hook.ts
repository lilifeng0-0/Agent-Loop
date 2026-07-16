/**
 * PromptHookExecutor — Prompt 类型 Hook 执行器
 *
 * 在触发时调用 LLM 评估，解析 LLM 输出为 Hook 决策。
 * 超时控制默认 60 秒。
 *
 * LLM 输出格式约定：
 * - 首行包含决策关键词（allow/deny/modify/none）
 * - deny 时后续内容为拒绝原因
 * - modify 时后续内容为修改后的内容
 *
 * @module hooks/executors/prompt-hook
 */

import type { LLMClient, LLMCallConfig } from '../../engine/llm/types.js'
import type { HookConfig, HookExecutionContext, HookResult } from '../types.js'
import { DEFAULT_MODEL, LLM_DEFAULTS } from '../../config/index.js'
import { getConfig } from '../../config/loader.js'
import { createLogger } from '../../utils/logger.js'
const logger = createLogger('PromptHook')

const DEFAULT_PROMPT_TIMEOUT = getConfig().hooks.promptTimeout

/**
 * Prompt Hook 执行器
 *
 * 调用 LLM 对当前上下文进行评估，将 LLM 的输出解析为 Hook 决策。
 * LLM 调用失败时返回 none 决策，不阻塞 Agent Loop。
 */
export class PromptHookExecutor {
  /** LLM 客户端实例 */
  private llmClient: LLMClient | null

  constructor(llmClient?: LLMClient) {
    this.llmClient = llmClient ?? null
  }

  /**
   * 执行 Prompt 类型 Hook
   *
   * @param hook - Hook 配置
   * @param context - Hook 执行上下文
   * @param timeout - 超时时间（毫秒）
   * @returns Hook 执行结果
   */
  async execute(
    hook: HookConfig,
    context: HookExecutionContext,
    timeout?: number,
  ): Promise<HookResult> {
    const actualTimeout = timeout
      ?? hook.prompt?.timeout
      ?? DEFAULT_PROMPT_TIMEOUT

    const startTime = Date.now()

    if (!hook.prompt?.prompt) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'prompt 类型 Hook 缺少 prompt 配置',
      }
    }

    if (!this.llmClient) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'prompt 类型 Hook 需要 LLM 客户端，但未提供',
      }
    }

    try {
      const result = await this.callLLMWithTimeout(
        hook.prompt.prompt,
        context,
        actualTimeout,
      )

      return this.parseLLMDecision(result, Date.now() - startTime)
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const duration = Date.now() - startTime

      // 超时错误
      if (error instanceof Error && error.message.includes('timed out')) {
        return {
          decision: 'none',
          duration,
          timedOut: true,
          error: `prompt hook 执行超时（${actualTimeout}ms）`,
        }
      }

      // LLM 调用失败
      return {
        decision: 'none',
        duration,
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * 调用 LLM 评估，带超时控制
   */
  private async callLLMWithTimeout(
    evaluationPrompt: string,
    context: HookExecutionContext,
    timeout: number,
  ): Promise<string> {
    if (!this.llmClient) {
      throw new Error('LLM 客户端未初始化')
    }

    // 构建调用配置
    const callConfig: LLMCallConfig = {
      provider: 'anthropic',
      model: DEFAULT_MODEL,
      maxTokens: LLM_DEFAULTS.HOOK_PROMPT.maxTokens,
      systemPrompt: evaluationPrompt,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                event: context.event,
                toolName: context.toolName,
                toolInput: context.toolInput,
                toolResult: context.toolResult,
                userMessage: context.userMessage,
                agentResponse: context.agentResponse,
                error: context.error,
              }),
            },
          ],
          timestamp: Date.now(),
        },
      ],
      stream: false,
    }

    // P1-2 修复：使用 AbortController + clearTimeout 确保超时定时器在 LLM 调用成功后被清除
    // 之前 setTimeout 在 LLM 调用成功后仍挂起直到超时，造成资源泄漏
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error(`prompt hook timed out after ${timeout}ms`))
      }, timeout)
    })

    try {
      const callPromise = this.llmClient.call(callConfig)
      const result = await Promise.race([callPromise, timeoutPromise])

      // 提取文本内容
      const textContent = result.message.content
        .filter(block => block.type === 'text')
        .map(block => block.type === 'text' ? block.text : '')
        .join('')

      return textContent
    } finally {
      // 无论成功还是超时，都清除定时器
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId)
      }
    }


  }

  /**
   * 解析 LLM 输出为 Hook 决策
   *
   * 约定 LLM 输出首行为决策关键词。
   */
  private parseLLMDecision(llmOutput: string, duration: number): HookResult {
    const lines = llmOutput.split('\n')
    const firstLine = lines[0]?.trim().toLowerCase() ?? ''

    let decision: HookResult['decision'] = 'none'
    if (firstLine.includes('allow') || firstLine.includes('approve')) {
      decision = 'allow'
    } else if (firstLine.includes('deny') || firstLine.includes('reject') || firstLine.includes('block')) {
      decision = 'deny'
    } else if (firstLine.includes('modify') || firstLine.includes('change')) {
      decision = 'modify'
    }

    const hookResult: HookResult = {
      decision,
      duration,
      timedOut: false,
    }

    // deny 时提取拒绝原因
    if (decision === 'deny' && lines.length > 1) {
      hookResult.error = lines.slice(1).join('\n').trim()
    }

    // modify 时提取修改内容
    if (decision === 'modify' && lines.length > 1) {
      hookResult.modifiedContent = lines.slice(1).join('\n').trim()
    }

    return hookResult
  }
}