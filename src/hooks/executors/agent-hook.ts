/**
 * AgentHookExecutor — Agent 类型 Hook 执行器
 *
 * 在触发时启动验证型子 Agent 执行验证指令，
 * 收集子 Agent 的决策输出并转换为 Hook 决策。
 * 超时控制默认 60 秒。
 *
 * 子 Agent 在独立上下文中运行，不影响父 Agent 的消息流。
 * 子 Agent 执行失败时返回 none 决策，不阻塞 Agent Loop。
 *
 * @module hooks/executors/agent-hook
 */

import type { LLMClient, LLMCallConfig } from '../../engine/llm/types.js'
import type { HookConfig, HookExecutionContext, HookResult } from '../types.js'
import { DEFAULT_MODEL, LLM_DEFAULTS } from '../../config/index.js'
import { getConfig } from '../../config/loader.js'
import { createLogger } from '../../utils/logger.js'
const logger = createLogger('AgentHook')


const DEFAULT_AGENT_TIMEOUT = getConfig().hooks.agentTimeout

/**
 * Agent Hook 执行器
 *
 * 启动验证型子 Agent，执行配置的验证指令，
 * 收集子 Agent 的决策输出并转换为 Hook 决策。
 */
export class AgentHookExecutor {
  /** LLM 客户端实例 */
  private llmClient: LLMClient | null

  constructor(llmClient?: LLMClient) {
    this.llmClient = llmClient ?? null
  }

  /**
   * 执行 Agent 类型 Hook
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
      ?? hook.agent?.timeout
      ?? DEFAULT_AGENT_TIMEOUT

    const startTime = Date.now()

    if (!hook.agent?.instruction) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'agent 类型 Hook 缺少 instruction 配置',
      }
    }

    if (!this.llmClient) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'agent 类型 Hook 需要 LLM 客户端，但未提供',
      }
    }

    try {
      const result = await this.runVerificationAgent(
        hook.agent.instruction,
        context,
        actualTimeout,
      )

      return this.parseAgentDecision(result, Date.now() - startTime)
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const duration = Date.now() - startTime

      // 超时错误
      if (error instanceof Error && error.message.includes('timed out')) {
        return {
          decision: 'none',
          duration,
          timedOut: true,
          error: `agent hook 执行超时（${actualTimeout}ms）`,
        }
      }

      // 子 Agent 执行失败
      return {
        decision: 'none',
        duration,
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * 运行验证型子 Agent
   *
   * 构建一个独立的 LLM 调用上下文，执行验证指令。
   * 子 Agent 不继承父 Agent 的消息流，仅在独立上下文中运行。
   */
  private async runVerificationAgent(
    instruction: string,
    context: HookExecutionContext,
    timeout: number,
  ): Promise<string> {
    if (!this.llmClient) {
      throw new Error('LLM 客户端未初始化')
    }

    // 构建验证型子 Agent 的系统提示词
    const systemPrompt = this.buildVerificationSystemPrompt(instruction)

    // 构建用户消息，包含当前上下文
    const userMessage = this.buildVerificationUserMessage(context)

    // 构建 LLM 调用配置
    const callConfig: LLMCallConfig = {
      provider: 'anthropic',
      model: DEFAULT_MODEL,
      maxTokens: LLM_DEFAULTS.HOOK_AGENT.maxTokens,
      systemPrompt,
      messages: [userMessage],
      stream: false,
    }

    // P1-2 修复：使用 clearTimeout 确保超时定时器在 LLM 调用成功后被清除
    // 之前 setTimeout 在 LLM 调用成功后仍挂起直到超时，造成资源泄漏
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error(`agent hook timed out after ${timeout}ms`))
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
   * 构建验证型子 Agent 的系统提示词
   */
  private buildVerificationSystemPrompt(instruction: string): string {
    return `You are a verification agent. Your task is to evaluate the given context and make a decision.

Instruction: ${instruction}

You must respond with EXACTLY one of these decisions on the first line:
- "allow" — the operation is safe and should proceed
- "deny" — the operation is dangerous and should be blocked (provide reason on next line)
- "modify" — the operation needs modification (provide modified content on next line)
- "none" — no opinion, defer to other checks

After the decision line, you may provide additional explanation or modified content.`
  }

  /**
   * 构建验证型子 Agent 的用户消息
   */
  private buildVerificationUserMessage(context: HookExecutionContext): import('../../types/message.js').Message {
    return {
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
            sessionId: context.sessionId,
            workingDirectory: context.workingDirectory,
          }),
        },
      ],
      timestamp: Date.now(),
    }
  }

  /**
   * 解析子 Agent 的决策输出
   */
  private parseAgentDecision(output: string, duration: number): HookResult {
    const lines = output.split('\n')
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