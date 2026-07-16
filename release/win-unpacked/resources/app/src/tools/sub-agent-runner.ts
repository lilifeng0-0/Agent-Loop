/**
 * SubAgentRunner — 子 Agent 执行器
 *
 * 负责创建和运行子 Agent，复用 AgentLoop 的核心逻辑，
 * 但使用独立的 messages 列表和迭代计数。
 *
 * 核心设计：
 * - 子 Agent 继承父 Agent 的 system prompt、tool schema、权限规则
 * - 子 Agent 的结果回传给父 Agent 作为工具调用的输出
 * - 子 Agent 有独立的迭代计数和 token 预算
 * - 子 Agent 不支持嵌套 spawn（防止无限递归）
 * - 支持 AbortSignal 取消和超时控制
 * - 支持 ActorPreStop Hook ReAct 循环：当 Agent 即将停止时，
 *   hook 可返回 continue 决策让 Agent 重新执行一轮
 *
 * @module tools/sub-agent-runner
 */

import type { Message, ToolDefinition, ToolUseContent } from '../types/message.js'
import type { TokenUsage, ModelConfig } from '../types/context.js'
import type { LLMClient, LLMCallConfig } from '../engine/llm/types.js'
import type { ToolRegistry } from './registry.js'
import type { ToolExecutionContext } from './types.js'
import type { MessageBus } from '../engine/message-bus.js'
import type { HookExecutor } from '../hooks/executor.js'
import type { HookDecision } from '../hooks/types.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('SubAgentRunner')

const _toolsConfig = getConfig().tools

const DEFAULT_MAX_ITERATIONS = _toolsConfig.subAgentMaxIterations

const DEFAULT_TIMEOUT_MS = _toolsConfig.subAgentTimeout

const DEFAULT_CHILD_TIMEOUT_MS = _toolsConfig.subAgentChildTimeout

const DEFAULT_MAX_PRE_REACT = _toolsConfig.subAgentMaxPreReact

/** 子 Agent 配置 */
export interface SubAgentConfig {
  /** 子 Agent 的任务提示词 */
  prompt: string
  /** 父 Agent 的 system prompt */
  systemPrompt: string
  /** 可用工具列表 */
  availableTools: ToolDefinition[]
  /** 工具注册表（用于执行工具） */
  toolRegistry: ToolRegistry
  /** LLM 客户端（必填） */
  llmClient: LLMClient
  /** 最大迭代次数 */
  maxIterations: number
  /** 工作目录 */
  workingDirectory: string
  /** 模型配置 */
  modelConfig: ModelConfig
  /** LLM Provider */
  provider?: 'anthropic' | 'openai'
  /** API Key */
  apiKey?: string
  /** 自定义端点 URL */
  baseURL?: string
  /** 是否使用流式输出 */
  stream?: boolean
  /** 可用工具名称白名单（可选，默认继承父 Agent 所有工具） */
  toolAllowlist?: string[]
  /** MessageBus 实例（可选，供子 Agent 发布消息） */
  messageBus?: MessageBus
  /** AbortSignal（可选，用于取消子 Agent 执行） */
  signal?: AbortSignal
  /** 超时时间（毫秒，可选，超时后自动取消） */
  timeoutMs?: number
  /** 子 Agent 超时时间（毫秒，默认 300000 = 5 分钟，来自 ForkAgentManagerConfig.childTimeoutMs） */
  childTimeoutMs?: number
  /** HookExecutor 实例（可选，用于 Actor 生命周期 Hook ReAct 循环） */
  hookExecutor?: HookExecutor
  /** 最大 preStop continue 次数（默认 3） */
  maxPreReact?: number
  /** 会话 ID（用于 Hook 上下文） */
  sessionId?: string
  /** Agent 类型标识（用于 Hook 上下文） */
  agentType?: string
}

/** 子 Agent 执行结果 */
export interface SubAgentResult {
  /** 子 Agent 的输出文本 */
  output: string
  /** 是否成功完成 */
  success: boolean
  /** 迭代次数 */
  iterations: number
  /** token 使用 */
  tokenUsage: TokenUsage
  /** 是否被取消 */
  cancelled?: boolean
  /** 是否超时 */
  timedOut?: boolean
  /** ReAct 循环次数（hook continue 导致的重新执行） */
  reactIterations?: number
}


/**
 * 检查 AbortSignal 是否已取消
 *
 * 如果已取消，抛出 AbortError。
 */
function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('子 Agent 执行已取消', 'AbortError')
  }
}

/**
 * 创建超时 AbortController
 *
 * 返回一个在指定时间后自动 abort 的控制器，
 * 以及一个清理函数用于取消超时计时器。
 */
function createTimeoutController(timeoutMs: number): {
  controller: AbortController
  cleanup: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`子 Agent 执行超时（${timeoutMs}ms）`, 'TimeoutError'))
  }, timeoutMs)
  return {
    controller,
    cleanup: () => clearTimeout(timer),
  }
}

/**
 * 合并多个 AbortSignal
 *
 * 当任一 signal 被 abort 时，返回的 controller 也会被 abort。
 */
function mergeSignals(...signals: (AbortSignal | undefined)[]): AbortController {
  const controller = new AbortController()
  for (const signal of signals) {
    if (!signal) continue
    if (signal.aborted) {
      controller.abort(signal.reason)
      return controller
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }
  return controller
}

/**
 * 子 Agent 执行器
 *
 * 创建一个独立的 Agent 循环，执行指定的任务提示词，
 * 将最终输出回传给父 Agent 作为工具调用结果。
 *
 * 子 Agent 的循环逻辑与 AgentLoop 核心循环一致：
 * 1. 构建初始消息（system prompt + 用户任务）
 * 2. 调用 LLM 获取响应
 * 3. 如果有工具调用，执行工具并将结果附加到消息流
 * 4. 重复直到 LLM 返回 end_turn 或达到最大迭代次数
 * 5. 提取最终文本输出返回给父 Agent
 *
 * ReAct 循环：
 * 当 Agent 即将停止时（stop_reason !== 'tool_use'），
 * 调用 ActorPreStop hook。如果 hook 返回 continue 决策，
 * 则将 reason 作为 user 消息注入，Agent 继续执行。
 * 最多继续 maxPreReact 次（默认 3 次），防止无限循环。
 *
 * 支持 AbortSignal 取消和超时控制：
 * - 在每次 LLM 调用和工具执行前检查 signal.aborted
 * - 超时时自动取消并返回 { success: false, timedOut: true }
 * - 取消时返回 { success: false, cancelled: true }
 */
export class SubAgentRunner {
  /**
   * 运行子 Agent
   *
   * 创建独立的 Agent 循环执行任务，返回最终输出文本。
   * 支持 AbortSignal 取消、超时控制和 ActorPreStop Hook ReAct 循环。
   *
   * 使用 childTimeoutMs（默认 300000ms）作为 Promise.race 超时保护，
   * 防止子 Agent 无限运行。
   *
   * @param config - 子 Agent 配置
   * @returns 子 Agent 执行结果
   */
  async run(config: SubAgentConfig): Promise<SubAgentResult> {
    const childTimeoutMs = config.childTimeoutMs ?? DEFAULT_CHILD_TIMEOUT_MS

    // 创建 childTimeoutMs 专用的 AbortController，超时时取消内部执行
    const childTimeoutCtrl = new AbortController()
    let childTimeoutTimer: ReturnType<typeof setTimeout> | undefined

    const executionPromise = this._executeInternal(config, childTimeoutCtrl.signal)

    const timeoutPromise = new Promise<never>((_, reject) => {
      childTimeoutTimer = setTimeout(() => {
        childTimeoutCtrl.abort(new DOMException(`SubAgentRunner: 子 Agent 执行超时（${childTimeoutMs}ms）`, 'TimeoutError'))
        reject(new Error(`SubAgentRunner: 子 Agent 执行超时（${childTimeoutMs}ms）`))
      }, childTimeoutMs)
    })

    try {
      const result = await Promise.race([executionPromise, timeoutPromise])
      // 正常完成，清理超时计时器
      if (childTimeoutTimer) clearTimeout(childTimeoutTimer)
      return result
    } catch (error) {
      // 清理超时计时器
      if (childTimeoutTimer) clearTimeout(childTimeoutTimer)

      if (error instanceof Error && error.message.startsWith('SubAgentRunner: 子 Agent 执行超时')) {
        return {
          output: error.message,
          success: false,
          iterations: 0,
          tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          timedOut: true,
        }
      }
      throw error
    }
  }

  /**
   * 内部执行逻辑
   *
   * 从 run() 方法提取的实际执行逻辑，
   * 由 run() 通过 Promise.race 包装超时保护后调用。
   *
   * @param config - 子 Agent 配置
   * @param childTimeoutSignal - childTimeoutMs 超时信号（可选，用于超时时取消内部执行）
   */
  private async _executeInternal(config: SubAgentConfig, childTimeoutSignal?: AbortSignal): Promise<SubAgentResult> {
    const maxIterations = config.maxIterations > 0
      ? config.maxIterations
      : DEFAULT_MAX_ITERATIONS
    const maxPreReact = config.maxPreReact ?? DEFAULT_MAX_PRE_REACT

    // LLM 客户端必须存在
    if (!config.llmClient) {
      return {
        output: '子 Agent 执行出错：LLM 客户端未配置，请配置 LLM_PROVIDER 和 LLM_API_KEY 环境变量',
        success: false,
        iterations: 0,
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      }
    }

    // 合并外部 signal、超时 signal 和 childTimeout signal
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const timeoutCtrl = createTimeoutController(timeoutMs)
    const mergedCtrl = mergeSignals(config.signal, timeoutCtrl.controller.signal, childTimeoutSignal)
    const signal = mergedCtrl.signal

    // 构建初始消息列表
    const messages = this.buildInitialMessages(config)

    // 过滤工具白名单
    const tools = this.filterTools(config.availableTools, config.toolAllowlist)

    // 累计 token 使用
    const totalUsage: TokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }

    let iterations = 0
    let reactIterations = 0

    // 通过 MessageBus 发布子 Agent 启动消息
    if (config.messageBus) {
      await config.messageBus.publish(
        'sub-agent',
        'parent',
        { event: 'start', prompt: config.prompt.slice(0, 200) },
      ).catch(() => {}) // 发布失败不阻塞
    }

    try {
      while (iterations < maxIterations) {
        // 每次迭代前检查取消
        checkAborted(signal)

        iterations++

        // 调用 LLM
        const llmResult = await this.callRealLLM(config, messages, tools, signal)

        messages.push(llmResult.message)

        // 累计 token
        totalUsage.promptTokens += llmResult.usage.promptTokens
        totalUsage.completionTokens += llmResult.usage.completionTokens
        totalUsage.totalTokens += llmResult.usage.totalTokens

        // 检查停止条件
        const stopReason = llmResult.message.stopReason ?? llmResult.stopReason
        if (stopReason === 'end_turn' || stopReason === 'stop') {
          // Agent 即将停止 — 检查 ActorPreStop hook 是否要求继续
          const continueDecision = await this.checkActorPreStop(
            config,
            messages,
            iterations,
            reactIterations,
            maxPreReact,
          )

          if (continueDecision) {
            // Hook 返回 continue，注入 reason 作为 user 消息，继续循环
            reactIterations++
            continue
          }

          // 正常退出循环
          break
        }

        // 提取工具调用
        const toolCalls = this.extractToolCalls(llmResult.message)
        if (toolCalls.length === 0) {
          // 没有工具调用且不是 end_turn — Agent 即将停止
          // 检查 ActorPreStop hook
          const continueDecision = await this.checkActorPreStop(
            config,
            messages,
            iterations,
            reactIterations,
            maxPreReact,
          )

          if (continueDecision) {
            reactIterations++
            continue
          }

          break
        }

        // 工具执行前检查取消
        checkAborted(signal)

        // 执行工具调用
        const toolResults = await this.executeToolCalls(
          toolCalls,
          config.toolRegistry,
          config.workingDirectory,
          config.messageBus,
        )

        // 将工具结果附加到消息流
        messages.push({
          role: 'user',
          content: toolResults,
          timestamp: Date.now(),
        })
      }
    } catch (error) {
      // 清理超时计时器
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      timeoutCtrl.cleanup()

      // 处理取消
      if (error instanceof DOMException && error.name === 'AbortError') {
        // 通过 MessageBus 发布子 Agent 取消消息
        if (config.messageBus) {
          await config.messageBus.publish(
            'sub-agent',
            'parent',
            { event: 'cancelled', iterations },
          ).catch(() => {})
        }

        return {
          output: '子 Agent 执行已取消',
          success: false,
          iterations,
          tokenUsage: totalUsage,
          cancelled: true,
          reactIterations,
        }
      }

      // 处理超时（TimeoutError 也是 AbortError 的子类）
      const isTimeout = signal.aborted &&
        signal.reason instanceof DOMException &&
        signal.reason.name === 'TimeoutError'

      if (isTimeout) {
        // 通过 MessageBus 发布子 Agent 超时消息
        if (config.messageBus) {
          await config.messageBus.publish(
            'sub-agent',
            'parent',
            { event: 'timeout', iterations, timeoutMs },
          ).catch(() => {})
        }

        return {
          output: `子 Agent 执行超时（${timeoutMs}ms）`,
          success: false,
          iterations,
          tokenUsage: totalUsage,
          timedOut: true,
          reactIterations,
        }
      }

      // 子 Agent 执行出错，返回错误信息
      const errorMsg = error instanceof Error ? error.message : String(error)

      // 通过 MessageBus 发布子 Agent 错误消息
      if (config.messageBus) {
        await config.messageBus.publish(
          'sub-agent',
          'parent',
          { event: 'error', error: errorMsg, iterations },
        ).catch(() => {}) // 发布失败不阻塞
      }

      return {
        output: `子 Agent 执行出错：${errorMsg}`,
        success: false,
        iterations,
        tokenUsage: totalUsage,
        reactIterations,
      }
    }

    // 清理超时计时器
    timeoutCtrl.cleanup()

    // 提取最终输出文本
    const output = this.extractFinalOutput(messages)

    // 通过 MessageBus 发布子 Agent 完成消息
    if (config.messageBus) {
      await config.messageBus.publish(
        'sub-agent',
        'parent',
        { event: 'complete', iterations, totalTokens: totalUsage.totalTokens, reactIterations },
      ).catch(() => {}) // 发布失败不阻塞
    }

    return {
      output,
      success: true,
      iterations,
      tokenUsage: totalUsage,
      reactIterations,
    }
  }

  /**
   * 检查 ActorPreStop hook 是否要求 Agent 继续执行
   *
   * 在 Agent 即将停止时调用，如果 hook 返回 continue 决策，
   * 将 reason 作为 user 消息注入到对话中，让 Agent 继续执行。
   *
   * @returns true 表示 Agent 应继续执行，false 表示应正常退出
   */
  private async checkActorPreStop(
    config: SubAgentConfig,
    messages: Message[],
    iterations: number,
    reactIterations: number,
    maxPreReact: number,
  ): Promise<boolean> {
    // 没有 HookExecutor 时跳过
    if (!config.hookExecutor) {
      return false
    }

    // 超过最大 ReAct 次数时不再继续
    if (reactIterations >= maxPreReact) {
      logger.warn(
        `ActorPreStop ReAct 循环达到最大次数 ${maxPreReact}，不再继续`,
      )
      return false
    }

    // 提取当前 Agent 输出
    const currentOutput = this.extractFinalOutput(messages)

    try {
      const decision: HookDecision = await config.hookExecutor.executeActorLifecycleHook(
        'ActorPreStop',
        {
          actorId: `sub-agent-${config.sessionId ?? 'default'}`,
          agentType: config.agentType ?? 'sub-agent',
          sessionId: config.sessionId ?? `sub-agent-${Date.now()}`,
          iteration: iterations,
          output: currentOutput,
        },
      )

      // continue 决策：注入 reason 作为 user 消息
      if (decision.action === 'continue' && decision.reason) {
        messages.push({
          role: 'user',
          content: [{ type: 'text', text: decision.reason }],
          timestamp: Date.now(),
        })

        console.info(
          `[SubAgentRunner] ActorPreStop hook 返回 continue（第 ${reactIterations + 1}/${maxPreReact} 次），reason: ${decision.reason.slice(0, 200)}`,
        )

        return true
      }

      // deny 决策：记录但不阻止退出（Agent 已经要停止了）
      if (decision.action === 'deny') {
        console.info(
          `[SubAgentRunner] ActorPreStop hook 返回 deny: ${decision.reason}`,
        )
      }

      // allow 或其他决策：正常退出
      return false
    } catch (error) {
      // P0-6 修复：executeActorLifecycleHook 本身异常时，安全策略为让 Agent 停止
      // （executeActorLifecycleHook 内部已对单个 hook 执行失败做 fail-closed 处理）
      logger.warn(
        `ActorPreStop hook 执行器异常，安全策略：让 Agent 停止:`,
        error instanceof Error ? error.message : String(error),
      )
      return false
    }
  }

  /**
   * 构建子 Agent 的初始消息列表
   *
   * 包含 system prompt 和用户任务消息。
   */
  private buildInitialMessages(config: SubAgentConfig): Message[] {
    const messages: Message[] = []

    // 添加 system prompt
    if (config.systemPrompt) {
      // 子 Agent 的 system prompt 添加子 Agent 标识
      const subAgentPrompt = `${config.systemPrompt}\n\n你是子 Agent，正在执行一个子任务。完成任务后直接给出结果，不要调用 agent 工具。`
      messages.push({
        role: 'system',
        content: [{ type: 'text', text: subAgentPrompt }],
        timestamp: Date.now(),
      })
    }

    // 添加用户任务消息
    messages.push({
      role: 'user',
      content: [{ type: 'text', text: config.prompt }],
      timestamp: Date.now(),
    })

    return messages
  }

  /**
   * 根据白名单过滤工具列表
   *
   * 如果提供了白名单，只保留白名单中的工具。
   * 同时始终排除 agent 工具（防止嵌套 spawn）。
   */
  private filterTools(
    tools: ToolDefinition[],
    allowlist?: string[],
  ): ToolDefinition[] {
    // 始终排除 agent 工具，防止嵌套
    let filtered = tools.filter(t => t.name !== 'agent')

    if (allowlist && allowlist.length > 0) {
      const allowSet = new Set(allowlist)
      // 白名单中也不允许包含 agent
      allowSet.delete('agent')
      filtered = filtered.filter(t => allowSet.has(t.name))
    }

    return filtered
  }

  /**
   * 调用真实 LLM
   *
   * 在调用前检查 AbortSignal，如果已取消则抛出 AbortError。
   */
  private async callRealLLM(
    config: SubAgentConfig,
    messages: Message[],
    tools: ToolDefinition[],
    signal?: AbortSignal,
  ): Promise<{ message: Message; usage: TokenUsage; stopReason: string }> {
    if (!config.llmClient) {
      throw new Error('LLM 客户端未初始化')
    }

    // 调用前检查取消
    checkAborted(signal)

    const callConfig: LLMCallConfig = {
      provider: config.provider ?? 'anthropic',
      model: config.modelConfig.model,
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      maxTokens: config.modelConfig.maxTokens,
      temperature: config.modelConfig.temperature,
      topP: config.modelConfig.topP,
      systemPrompt: undefined, // system prompt 已在 messages 中
      messages,
      tools: tools.length > 0 ? tools : undefined,
      stream: false, // 子 Agent 使用非流式，简化实现
    }

    const result = await config.llmClient.call(callConfig)

    // 调用后检查取消（LLM 调用可能耗时较长）
    checkAborted(signal)

    return result
  }

  /**
   * 从 LLM 响应中提取工具调用
   */
  private extractToolCalls(message: Message): ToolUseContent[] {
    return message.content.filter(
      (block): block is ToolUseContent => block.type === 'tool_use',
    )
  }

  /**
   * 执行工具调用列表
   *
   * 依次执行每个工具调用，收集结果。
   * 在每个工具执行前检查 AbortSignal。
   */
  private async executeToolCalls(
    toolCalls: ToolUseContent[],
    toolRegistry: ToolRegistry,
    workingDirectory: string,
    messageBus?: MessageBus,
    signal?: AbortSignal,
  ): Promise<Array<{ type: 'tool_result'; toolUseId: string; content: string; isError?: boolean }>> {
    const results: Array<{ type: 'tool_result'; toolUseId: string; content: string; isError?: boolean }> = []

    for (const call of toolCalls) {
      // 每个工具执行前检查取消
      checkAborted(signal)

      const context: ToolExecutionContext = {
        workingDirectory,
        sessionId: `sub-agent-${Date.now()}`,
        maxOutputLength: 50000,
        messageBus,
      }

      const result = await toolRegistry.execute(call.name, call.input, context)

      // 工具执行后检查取消
      checkAborted(signal)

      results.push({
        type: 'tool_result',
        toolUseId: call.id,
        content: result.output,
        isError: result.isError || !result.success ? true : undefined,
      })
    }

    return results
  }

  /**
   * 提取最终输出文本
   *
   * 从最后一条助手消息中提取文本内容。
   * 如果没有文本内容，返回迭代信息。
   */
  private extractFinalOutput(messages: Message[]): string {
    // 从后往前找最后一条助手消息
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]
      if (msg && msg.role === 'assistant') {
        const textParts: string[] = []
        for (const block of msg.content) {
          if (block.type === 'text') {
            textParts.push(block.text)
          }
        }
        if (textParts.length > 0) {
          return textParts.join('\n')
        }
      }
    }

    // 没有找到助手文本，返回提示信息
    return '子 Agent 执行完成，但未产生文本输出。'
  }
}
