/**
 * AgentTool — 通用子 Agent 工具（支持异步编排）
 *
 * 让 LLM 可以 spawn 子 Agent 执行子任务。
 * 子 Agent 继承父 Agent 的上下文（system prompt、工具、权限规则），
 * 完成后将结果回传给父 Agent 作为工具调用的输出。
 *
 * 操作模式：
 * - run：同步执行（原有行为），等待子 Agent 完成后返回结果
 * - spawn：异步启动子 Agent，立即返回 actorId
 * - wait：等待指定 Actor 完成，返回结果（支持 timeout）
 * - cancel：取消指定 Actor（通过 AbortController）
 * - status：查询指定 Actor 的状态
 *
 * 安全设计：
 * - concurrentSafe = false（子 Agent 可能修改文件系统）
 * - 子 Agent 不支持嵌套 spawn（检测到子 Agent 上下文时拒绝执行）
 * - 子 Agent 有最大迭代次数限制，防止无限循环
 * - 子 Agent 执行失败时返回 isError=true 的结果，包含错误信息
 * - spawn 操作受并发限制控制
 *
 * @module tools/agent-tool
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import type { ToolDefinition } from '../types/message.js'
import type { ModelConfig } from '../types/context.js'
import type { LLMClient } from '../engine/llm/types.js'

import type { ToolRegistry } from './registry.js'

import { SubAgentRunner } from './sub-agent-runner.js'
import { ActorRegistry, type ActorSnapshot } from './actor-registry.js'
import { ActorInbox, type InboxMessage } from './actor-inbox.js'
import { Deferred, type ActorOutcome, createOutcomeFromSubAgentResult, DeferredTimeoutError, DeferredRejectedError } from './actor-outcome.js'
import { AgentDefinitionRegistry, type AgentDefinition } from './agent-definition.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('AgentTool')

const _toolsConfig = getConfig().tools

const AGENT_ROLE_CONTEXT_KEY = '__agentRole'

const DEFAULT_MAX_ITERATIONS = _toolsConfig.agentToolMaxIterations

const DEFAULT_WAIT_TIMEOUT_MS = _toolsConfig.agentToolWaitTimeout

/** AgentTool 构造函数依赖 */
export interface AgentToolDeps {
  /** 父 Agent 的 system prompt */
  systemPrompt: string
  /** 工具注册表（用于子 Agent 执行工具） */
  toolRegistry: ToolRegistry
  /** LLM 客户端（必填） */
  llmClient: LLMClient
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
  /** 最大并发 Actor 数（可选，默认 5） */
  maxConcurrent?: number
  /** A14: Agent 定义注册表（可选，不提供时使用内置注册表） */
  agentDefinitionRegistry?: AgentDefinitionRegistry
  /** P2-12 修复：并发排队等待超时（毫秒，默认 30000），0 表示不等待直接失败 */
  spawnQueueTimeoutMs?: number
}

/** 子 Agent 上下文标记 key（用于检测嵌套 spawn） */
const SUB_AGENT_CONTEXT_KEY = '__subAgentDepth'


const WAIT_POLL_INTERVAL_MS = 200

/** Agent 操作类型 */
type AgentOperation = 'run' | 'spawn' | 'wait' | 'cancel' | 'status' | 'send' | 'inbox' | 'list-agents'

/**
 * AgentTool 实现
 *
 * 让 LLM 可以 spawn 子 Agent 执行子任务。
 * 属于写操作，不并发安全。
 *
 * 子 Agent 继承父 Agent 的 system prompt、工具和权限规则，
 * 但使用独立的 messages 列表和迭代计数。
 * 子 Agent 不支持嵌套 spawn，防止无限递归。
 *
 * 支持异步编排：
 * - spawn：异步启动子 Agent，立即返回 actorId
 * - wait：等待指定 Actor 完成
 * - cancel：取消指定 Actor
 * - status：查询 Actor 状态
 */
export class AgentTool implements ToolExecutor {
  name = 'agent'
  description = '启动子 Agent 执行子任务。支持同步执行(run)、异步启动(spawn)、等待结果(wait)、取消(cancel)、状态查询(status)、发送消息(send)、接收消息(inbox)和列出可用Agent类型(list-agents)。子 Agent 继承当前上下文，不支持嵌套调用。'
  concurrentSafe = false
  inputSchema = {
    type: 'object' as const,
    properties: {
      operation: {
        type: 'string',
        enum: ['run', 'spawn', 'wait', 'cancel', 'status', 'send', 'inbox', 'list-agents'],
        description: '操作类型：run=同步执行, spawn=异步启动, wait=等待结果, cancel=取消, status=查询状态, send=发送消息, inbox=接收消息, list-agents=列出可用Agent类型',
      },
      prompt: {
        type: 'string',
        description: 'Agent 的任务描述（run/spawn 时使用）',
      },
      actorId: {
        type: 'string',
        description: 'Actor ID（wait/cancel/status 时使用）',
      },
      toActorId: {
        type: 'string',
        description: '目标 Actor ID（send 时使用）',
      },
      messageType: {
        type: 'string',
        enum: ['notification', 'result', 'command'],
        description: '消息类型（send 时使用，默认 notification）',
      },
      payload: {
        description: '消息负载（send 时使用）',
      },
      timeout: {
        type: 'number',
        description: '超时时间（毫秒，wait/run 时使用，默认 600000）',
      },
      maxIterations: {
        type: 'number',
        description: '最大迭代次数（run/spawn 时使用，默认 10）',
      },
      description: {
        type: 'string',
        description: '任务简短描述（run/spawn 时使用）',
      },
      tools: {
        type: 'array',
        items: { type: 'string' },
        description: '子 Agent 可使用的工具列表（可选，默认继承父 Agent 所有工具）',
      },
      agentType: {
        type: 'string',
        description: 'Agent 类型（run/spawn 时使用，默认 general-purpose）。可用类型通过 list-agents 查看。',
      },
    },
    required: ['operation'] as string[],
  }

  /** 依赖注入 */
  private deps: AgentToolDeps

  /** Actor 注册表 */
  private registry: ActorRegistry

  /** Actor 间消息传递服务 */
  private inbox: ActorInbox

  /** A14: Agent 定义注册表 */
  private agentDefinitionRegistry: AgentDefinitionRegistry

  /** Actor 的 Deferred 映射（actorId → Deferred<ActorOutcome>） */
  private deferreds: Map<string, Deferred<ActorOutcome>> = new Map()

  /** P2-12 修复：并发排队等待超时（毫秒） */
  private readonly spawnQueueTimeoutMs: number

  constructor(deps: AgentToolDeps) {
    this.deps = deps
    this.registry = new ActorRegistry({ maxConcurrent: deps.maxConcurrent })
    this.inbox = new ActorInbox()
    // P2-12 修复：初始化排队等待超时
    this.spawnQueueTimeoutMs = deps.spawnQueueTimeoutMs ?? 30000

    // A14: 初始化 Agent 定义注册表
    if (deps.agentDefinitionRegistry) {
      this.agentDefinitionRegistry = deps.agentDefinitionRegistry
    } else {
      this.agentDefinitionRegistry = new AgentDefinitionRegistry()
      this.agentDefinitionRegistry.registerBuiltinDefinitions()
    }
  }

  /**
   * 获取 ActorRegistry 实例
   *
   * 外部可通过此方法访问注册表，用于测试或高级集成。
   */
  getActorRegistry(): ActorRegistry {
    return this.registry
  }

  /**
   * 获取 ActorInbox 实例
   *
   * 外部可通过此方法访问消息传递服务，用于测试或高级集成。
   */
  getActorInbox(): ActorInbox {
    return this.inbox
  }

  /**
   * 获取 AgentDefinitionRegistry 实例
   *
   * A14: 外部可通过此方法访问 Agent 定义注册表。
   */
  getAgentDefinitionRegistry(): AgentDefinitionRegistry {
    return this.agentDefinitionRegistry
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const operation = input.operation as AgentOperation | undefined

    // 参数验证：operation 必需
    if (!operation || !['run', 'spawn', 'wait', 'cancel', 'status', 'send', 'inbox', 'list-agents'].includes(operation)) {
      return {
        success: false,
        output: `错误：缺少或无效的 operation 参数，可选值：run, spawn, wait, cancel, status, send, inbox, list-agents`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 安全检查：防止嵌套 spawn
    if (this.isSubAgentContext(context)) {
      return {
        success: false,
        output: '错误：子 Agent 不支持嵌套 spawn，请在父 Agent 中调用 agent 工具',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 安全检查：leaf 角色限制
    if (this.isLeafRole(context)) {
      return {
        success: false,
        output: 'AgentTool: leaf 角色 Agent 不能派生子 Agent',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 路由到对应操作
    switch (operation) {
      case 'run':
        return this.handleRun(input, context, startTime)
      case 'spawn':
        return this.handleSpawn(input, context, startTime)
      case 'wait':
        return this.handleWait(input, startTime)
      case 'cancel':
        return this.handleCancel(input, startTime)
      case 'status':
        return this.handleStatus(input, startTime)
      case 'send':
        return this.handleSend(input, context, startTime)
      case 'inbox':
        return this.handleInbox(input, startTime)
      case 'list-agents':
        return this.handleListAgents(startTime)
      default:
        return {
          success: false,
          output: `错误：未知的操作类型 "${operation}"`,
          isError: true,
          duration: Date.now() - startTime,
        }
    }
  }

  /**
   * 处理 run 操作（同步执行）
   *
   * 保持原有行为：等待子 Agent 完成后返回结果。
   */
  private async handleRun(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const prompt = input.prompt as string | undefined
    const tools = input.tools as string[] | undefined
    const maxIterations = (input.maxIterations as number | undefined) ?? DEFAULT_MAX_ITERATIONS
    const description = input.description as string | undefined
    const timeout = input.timeout as number | undefined
    const agentType = (input.agentType as string | undefined) ?? 'general-purpose'

    // 参数验证：prompt 必需
    if (!prompt || typeof prompt !== 'string') {
      return {
        success: false,
        output: '错误：run 操作缺少必需参数 prompt',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // A14: 解析 Agent 定义
    const agentDef = this.resolveAgentDefinition(agentType, tools, maxIterations)

    // P2-12 修复：并发控制 — 排队等待而非直接失败
    if (!this.registry.canSpawn()) {
      if (this.spawnQueueTimeoutMs <= 0) {
        return {
          success: false,
          output: `错误：已达到最大并发数限制（${this.registry.getRunningCount()} 个运行中）`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
      // 排队等待名额释放
      const waited = await this.waitForSpawnSlot(this.spawnQueueTimeoutMs)
      if (!waited) {
        return {
          success: false,
          output: `错误：等待并发名额超时（${this.spawnQueueTimeoutMs}ms），当前 ${this.registry.getRunningCount()} 个运行中`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
    }

    // 注册 Actor
    const actor = this.registry.register({
      sessionId: context.sessionId,
      agentType: agentDef.agentType,
      description,
      prompt,
    })

    try {
      // 获取可用工具定义（A14: 使用 AgentDefinition 中的工具列表）
      const availableTools = this.getAvailableTools(agentDef.tools.length > 0 ? agentDef.tools : tools)

      // 创建子 Agent Runner
      const runner = new SubAgentRunner()

      // 获取 Actor 的 AbortSignal
      const signal = this.registry.getSignal(actor.id)

      // A14: 构建 system prompt（追加 promptExtension）
      const effectiveSystemPrompt = agentDef.promptExtension
        ? `${this.deps.systemPrompt}\n\n${agentDef.promptExtension}`
        : this.deps.systemPrompt

      // 构建子 Agent 配置
      const subAgentConfig = {
        prompt,
        systemPrompt: effectiveSystemPrompt,
        availableTools,
        toolRegistry: this.deps.toolRegistry,
        llmClient: this.deps.llmClient,
        maxIterations: Math.min(agentDef.maxTurns, 50),
        workingDirectory: context.workingDirectory,
        modelConfig: this.deps.modelConfig,
        provider: this.deps.provider,
        apiKey: this.deps.apiKey,
        baseURL: this.deps.baseURL,
        stream: this.deps.stream,
        toolAllowlist: tools,
        messageBus: context.messageBus,
        signal,
        timeoutMs: timeout,
      }

      // 启动 Actor
      this.registry.start(actor.id)

      // 执行子 Agent
      const result = await runner.run(subAgentConfig)

      // 更新 Actor 状态
      if (result.cancelled) {
        this.registry.cancel(actor.id)
      } else if (result.timedOut) {
        this.registry.fail(actor.id, '执行超时')
      } else if (result.success) {
        this.registry.complete(actor.id, result.output)
      } else {
        this.registry.fail(actor.id, result.output)
      }

      // 构建输出
      const prefix = description ? `[子 Agent: ${description}]` : '[子 Agent]'
      const output = result.success
        ? `${prefix}\n${result.output}\n\n迭代次数: ${result.iterations}, Token: ${result.tokenUsage.totalTokens}`
        : result.cancelled
          ? `${prefix} 执行已取消`
          : result.timedOut
            ? `${prefix} 执行超时`
            : `${prefix} 执行失败\n${result.output}\n\n迭代次数: ${result.iterations}, Token: ${result.tokenUsage.totalTokens}`

      return {
        success: result.success,
        output,
        isError: !result.success,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const errorMsg = error instanceof Error ? error.message : String(error)
      // 确保 Actor 被标记为失败
      try {
        this.registry.fail(actor.id, errorMsg)
      } catch {
        // Actor 可能已被取消，忽略状态更新失败
      }
      return {
        success: false,
        output: `子 Agent 执行异常：${errorMsg}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 处理 spawn 操作（异步启动）
   *
   * 注册 Actor，在后台启动子 Agent，立即返回 actorId。
   */
  private async handleSpawn(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const prompt = input.prompt as string | undefined
    const tools = input.tools as string[] | undefined
    const maxIterations = (input.maxIterations as number | undefined) ?? DEFAULT_MAX_ITERATIONS
    const description = input.description as string | undefined
    const timeout = input.timeout as number | undefined
    const agentType = (input.agentType as string | undefined) ?? 'general-purpose'

    // 参数验证：prompt 必需
    if (!prompt || typeof prompt !== 'string') {
      return {
        success: false,
        output: '错误：spawn 操作缺少必需参数 prompt',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 并发控制 — P2-12 修复：spawn 操作不排队（异步启动应立即返回）
    // 排队等待仅适用于 run 操作（同步等待结果），spawn 应直接失败
    if (!this.registry.canSpawn()) {
      return {
        success: false,
        output: `错误：已达到最大并发数限制（${this.registry.getRunningCount()} 个运行中），请等待现有 Actor 完成或取消后再试`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // A14: 解析 Agent 定义
    const agentDef = this.resolveAgentDefinition(agentType, tools, maxIterations)

    // 注册 Actor
    const actor = this.registry.register({
      sessionId: context.sessionId,
      agentType: agentDef.agentType,
      description,
      prompt,
      isBackgrounded: agentDef.background ?? false,
    })

    // 创建 Deferred<ActorOutcome> 用于异步等待
    const deferred = new Deferred<ActorOutcome>()
    this.deferreds.set(actor.id, deferred)

    // 获取可用工具定义（A14: 使用 AgentDefinition 中的工具列表）
    const availableTools = this.getAvailableTools(agentDef.tools.length > 0 ? agentDef.tools : tools)

    // 获取 Actor 的 AbortSignal
    const signal = this.registry.getSignal(actor.id)

    // A14: 构建 system prompt（追加 promptExtension）
    const effectiveSystemPrompt = agentDef.promptExtension
      ? `${this.deps.systemPrompt}\n\n${agentDef.promptExtension}`
      : this.deps.systemPrompt

    // 启动 Actor
    this.registry.start(actor.id)

    // 记录开始时间
    const spawnStartTime = Date.now()

    // 在后台启动子 Agent（不 await）
    const runner = new SubAgentRunner()
    const subAgentConfig = {
      prompt,
      systemPrompt: effectiveSystemPrompt,
      availableTools,
      toolRegistry: this.deps.toolRegistry,
      llmClient: this.deps.llmClient,
      maxIterations: Math.min(agentDef.maxTurns, 50),
      workingDirectory: context.workingDirectory,
      modelConfig: this.deps.modelConfig,
      provider: this.deps.provider,
      apiKey: this.deps.apiKey,
      baseURL: this.deps.baseURL,
      stream: this.deps.stream,
      toolAllowlist: tools,
      messageBus: context.messageBus,
      signal,
      timeoutMs: timeout,
    }

    // 后台执行，完成后更新 Actor 状态并 resolve Deferred
    // P1-22 修复：添加子 Agent 超时保护，防止 runner.run() 挂起导致 Deferred 永远不 settle
    // 根因：子 Agent 崩溃或 LLM 调用挂起时，runner.run() 可能永远不 resolve/reject，
    // 导致父 Agent 的 Deferred 永远挂起，wait 操作即使有超时也只能返回 timeout 而非 failure
    const spawnTimeoutMs = timeout ?? DEFAULT_WAIT_TIMEOUT_MS
    let spawnTimeoutTimer: ReturnType<typeof setTimeout> | undefined

    runner.run(subAgentConfig).then(result => {
      // P1-22 修复：正常完成时清理超时计时器
      if (spawnTimeoutTimer) clearTimeout(spawnTimeoutTimer)

      // 构建 ActorOutcome
      const outcome = createOutcomeFromSubAgentResult(result, spawnStartTime)

      // 更新 Actor 状态
      if (result.cancelled) {
        try { this.registry.cancel(actor.id) } catch { /* 已在终态 */ }
      } else if (result.timedOut) {
        try { this.registry.fail(actor.id, '执行超时') } catch { /* 已在终态 */ }
      } else if (result.success) {
        try { this.registry.complete(actor.id, result.output) } catch { /* 已在终态 */ }
      } else {
        try { this.registry.fail(actor.id, result.output) } catch { /* 已在终态 */ }
      }

      // resolve Deferred
      deferred.resolve(outcome)

      // 通过 Inbox 发送结果通知给父 Actor
      this.inbox.send(actor.id, 'main', 'result', outcome)
    }).catch(error => {
      // P1-22 修复：异常时清理超时计时器
      if (spawnTimeoutTimer) clearTimeout(spawnTimeoutTimer)

      const errorMsg = error instanceof Error ? error.message : String(error)
      try { this.registry.fail(actor.id, errorMsg) } catch { /* 已在终态 */ }

      // P1-12 修复：子 Agent 执行异常时必须 reject Deferred，而非 resolve
      // 原代码使用 deferred.resolve(outcome) 导致 wait 操作永远无法感知子 Agent 的异常，
      // Deferred 永远不会 reject，wait 的 catch 分支永远不会触发，错误被静默吞掉。
      // 修复后 wait 操作能正确捕获 DeferredRejectedError 并返回失败状态。
      deferred.reject(error instanceof Error ? error : new Error(errorMsg))
    })

    // P1-22 修复：添加 spawn 超时保护
    // 如果 runner.run() 在超时时间内未完成（既未 resolve 也未 reject），
    // 主动 reject Deferred 并标记 Actor 为失败
    spawnTimeoutTimer = setTimeout(() => {
      if (!deferred.isSettled) {
        const timeoutError = new Error(`子 Agent 执行超时（spawn 超时 ${spawnTimeoutMs}ms），Deferred 被强制 reject`)
        try { this.registry.fail(actor.id, timeoutError.message) } catch { /* 已在终态 */ }
        // 取消 Actor
        try { this.registry.cancel(actor.id) } catch { /* 已在终态 */ }
        deferred.reject(timeoutError)
        logger.warn(`P1-22: 子 Agent ${actor.id} spawn 超时（${spawnTimeoutMs}ms），Deferred 被强制 reject`)
      }
    }, spawnTimeoutMs)

    return {
      success: true,
      output: JSON.stringify({ actorId: actor.id, status: 'running', description }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 wait 操作（等待 Actor 完成）
   *
   * 使用 Deferred.await 等待 Actor 完成，替代轮询模式。
   * 如果 Actor 没有 Deferred（如旧版 run 操作），回退到轮询。
   */
  private async handleWait(
    input: Record<string, unknown>,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const actorId = input.actorId as string | undefined
    const timeout = (input.timeout as number | undefined) ?? DEFAULT_WAIT_TIMEOUT_MS

    // 参数验证：actorId 必需
    if (!actorId || typeof actorId !== 'string') {
      return {
        success: false,
        output: '错误：wait 操作缺少必需参数 actorId',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 检查 Actor 是否存在
    const snapshot = this.registry.get(actorId)
    if (!snapshot) {
      return {
        success: false,
        output: JSON.stringify({ status: 'unknown', actorId }),
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 如果已经在终态，直接返回
    if (isTerminalState(snapshot.state)) {
      return {
        success: snapshot.state === 'completed',
        output: JSON.stringify(formatActorResult(snapshot)),
        isError: snapshot.state !== 'completed',
        duration: Date.now() - startTime,
      }
    }

    // 尝试使用 Deferred 等待
    const deferred = this.deferreds.get(actorId)
    if (deferred) {
      try {
        const outcome = await deferred.await(timeout)

        // 格式化 ActorOutcome 为返回结果
        return {
          success: outcome.status === 'success',
          output: JSON.stringify({
            status: outcome.status,
            actorId,
            finalText: outcome.finalText,
            structured: outcome.structured,
            reportedStatus: outcome.reportedStatus,
            stats: outcome.stats,
            ...(outcome.error ? { error: outcome.error } : {}),
          }),
          isError: outcome.status !== 'success',
          duration: Date.now() - startTime,
        }
      } catch (error) {
        logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
        if (error instanceof DeferredTimeoutError) {
          // 超时
          const finalSnapshot = this.registry.get(actorId)
          return {
            success: false,
            output: JSON.stringify({
              status: 'timeout',
              actorId,
              ...(finalSnapshot ? { currentState: finalSnapshot.state } : {}),
            }),
            isError: true,
            duration: Date.now() - startTime,
          }
        }
        if (error instanceof DeferredRejectedError) {
          return {
            success: false,
            output: JSON.stringify({
              status: 'failure',
              actorId,
              error: error.reason.message,
            }),
            isError: true,
            duration: Date.now() - startTime,
          }
        }
        const errorMsg = error instanceof Error ? error.message : String(error)
        return {
          success: false,
          output: `等待 Actor 结果时出错：${errorMsg}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
    }

    // 回退：轮询等待（兼容没有 Deferred 的旧 Actor）
    const deadline = Date.now() + timeout
    try {
      while (Date.now() < deadline) {
        await sleep(WAIT_POLL_INTERVAL_MS)

        const current = this.registry.get(actorId)
        if (!current) {
          return {
            success: false,
            output: JSON.stringify({ status: 'unknown', actorId }),
            isError: true,
            duration: Date.now() - startTime,
          }
        }

        if (isTerminalState(current.state)) {
          return {
            success: current.state === 'completed',
            output: JSON.stringify(formatActorResult(current)),
            isError: current.state !== 'completed',
            duration: Date.now() - startTime,
          }
        }
      }

      // 超时
      const finalSnapshot = this.registry.get(actorId)
      return {
        success: false,
        output: JSON.stringify({
          status: 'timeout',
          actorId,
          ...(finalSnapshot ? { currentState: finalSnapshot.state } : {}),
        }),
        isError: true,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const errorMsg = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        output: `等待 Actor 结果时出错：${errorMsg}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 处理 cancel 操作（取消 Actor）
   *
   * 通过 AbortController 取消正在运行的 Actor。
   * 幂等操作：对已完成的 Actor 无副作用。
   */
  private handleCancel(
    input: Record<string, unknown>,
    startTime: number,
  ): ToolExecutionResult {
    const actorId = input.actorId as string | undefined

    // 参数验证：actorId 必需
    if (!actorId || typeof actorId !== 'string') {
      return {
        success: false,
        output: '错误：cancel 操作缺少必需参数 actorId',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 检查 Actor 是否存在
    const snapshot = this.registry.get(actorId)
    if (!snapshot) {
      return {
        success: false,
        output: JSON.stringify({ status: 'unknown', actorId }),
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 已在终态，幂等返回当前状态
    if (isTerminalState(snapshot.state)) {
      return {
        success: true,
        output: JSON.stringify({ status: snapshot.state, actorId, description: snapshot.description }),
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    // 取消 Actor
    this.registry.cancel(actorId)

    return {
      success: true,
      output: JSON.stringify({ status: 'cancelled', actorId, description: snapshot.description }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 status 操作（查询 Actor 状态）
   */
  private handleStatus(
    input: Record<string, unknown>,
    startTime: number,
  ): ToolExecutionResult {
    const actorId = input.actorId as string | undefined

    // 参数验证：actorId 必需
    if (!actorId || typeof actorId !== 'string') {
      return {
        success: false,
        output: '错误：status 操作缺少必需参数 actorId',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 查询 Actor
    const snapshot = this.registry.get(actorId)
    if (!snapshot) {
      return {
        success: false,
        output: JSON.stringify({ status: 'unknown', actorId }),
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    return {
      success: true,
      output: JSON.stringify(formatActorStatus(snapshot)),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 send 操作（向指定 Actor 发送消息）
   *
   * 通过 ActorInbox 向目标 Actor 发送消息。
   * 支持三种消息类型：notification、result、command。
   */
  private handleSend(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): ToolExecutionResult {
    const toActorId = input.toActorId as string | undefined
    const messageType = (input.messageType as InboxMessage['type'] | undefined) ?? 'notification'
    const payload = input.payload

    // 参数验证：toActorId 必需
    if (!toActorId || typeof toActorId !== 'string') {
      return {
        success: false,
        output: '错误：send 操作缺少必需参数 toActorId',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 验证消息类型
    if (!['notification', 'result', 'command'].includes(messageType)) {
      return {
        success: false,
        output: `错误：无效的消息类型 "${messageType}"，可选值：notification, result, command`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 发送者 Actor ID：从 context 中获取当前 Actor ID，默认为 'main'
    const fromActorId = (context as unknown as Record<string, unknown>).__actorId as string | undefined ?? 'main'

    // 发送消息
    const message = this.inbox.send(fromActorId, toActorId, messageType, payload)

    return {
      success: true,
      output: JSON.stringify({
        messageId: message.id,
        fromActorId: message.fromActorId,
        toActorId: message.toActorId,
        type: message.type,
        timestamp: message.timestamp,
      }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 inbox 操作（接收 Actor 的待处理消息）
   *
   * 从 ActorInbox 中获取指定 Actor 的所有待处理消息。
   */
  private handleInbox(
    input: Record<string, unknown>,
    startTime: number,
  ): ToolExecutionResult {
    const actorId = input.actorId as string | undefined

    // 参数验证：actorId 必需
    if (!actorId || typeof actorId !== 'string') {
      return {
        success: false,
        output: '错误：inbox 操作缺少必需参数 actorId',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 接收所有待处理消息
    const messages = this.inbox.receive(actorId)

    return {
      success: true,
      output: JSON.stringify({
        actorId,
        count: messages.length,
        messages: messages.map(m => ({
          id: m.id,
          fromActorId: m.fromActorId,
          type: m.type,
          payload: m.payload,
          timestamp: m.timestamp,
        })),
      }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * A14: 处理 list-agents 操作（列出可用 Agent 类型）
   */
  private handleListAgents(startTime: number): ToolExecutionResult {
    const definitions = this.agentDefinitionRegistry.list()

    return {
      success: true,
      output: JSON.stringify({
        agentTypes: definitions.map(d => ({
          agentType: d.agentType,
          name: d.name,
          description: d.description,
          color: d.color,
          tools: d.tools,
          maxTurns: d.maxTurns,
          permissionMode: d.permissionMode,
          effort: d.effort,
          source: d.source,
        })),
      }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * A14: 解析 Agent 定义
   *
   * 根据 agentType 从注册表获取 Agent 定义，
   * 并用调用参数覆盖定义中的默认值。
   *
   * @param agentType - Agent 类型标识
   * @param overrideTools - 调用者指定的工具列表（覆盖定义中的默认值）
   * @param overrideMaxTurns - 调用者指定的最大迭代次数（覆盖定义中的默认值）
   * @returns 合并后的 AgentDefinition
   */
  private resolveAgentDefinition(
    agentType: string,
    overrideTools?: string[],
    overrideMaxTurns?: number,
  ): AgentDefinition {
    const def = this.agentDefinitionRegistry.get(agentType)
    if (!def) {
      // 未知 agentType，回退到通用定义
      return {
        ...this.agentDefinitionRegistry.getDefault(),
        agentType,
        tools: overrideTools ?? [],
        maxTurns: overrideMaxTurns ?? DEFAULT_MAX_ITERATIONS,
      }
    }

    // 调用者参数覆盖定义默认值
    return {
      ...def,
      tools: overrideTools && overrideTools.length > 0 ? overrideTools : def.tools,
      maxTurns: overrideMaxTurns && overrideMaxTurns > 0 ? overrideMaxTurns : def.maxTurns,
    }
  }


  /**
   * 检查是否在子 Agent 上下文中执行
   *
   * 通过检查 context 中的嵌套深度标记来判断。
   * 如果深度 >= 1，说明当前已经在子 Agent 中，不允许再 spawn。
   */
  private isSubAgentContext(context: ToolExecutionContext): boolean {
    const depth = (context as unknown as Record<string, unknown>)[SUB_AGENT_CONTEXT_KEY]
    return typeof depth === 'number' && depth >= 1
  }

  /**
   * 检查当前 Agent 是否为 leaf 角色
   *
   * 通过检查 context 中的角色标记来判断。
   * 如果角色为 leaf，不允许派生子 Agent。
   */
  private isLeafRole(context: ToolExecutionContext): boolean {
    const role = (context as unknown as Record<string, unknown>)[AGENT_ROLE_CONTEXT_KEY]
    return role === 'leaf'
  }

  /**
   * 获取可用工具定义列表
   *
   * 如果提供了工具白名单，只返回白名单中的工具。
   * 始终排除 agent 工具（防止嵌套）。
   */
  private getAvailableTools(toolAllowlist?: string[]): ToolDefinition[] {
    const allDefs = this.deps.toolRegistry.getToolDefinitions()

    // 始终排除 agent 工具
    let filtered = allDefs.filter(d => d.name !== 'agent')

    if (toolAllowlist && toolAllowlist.length > 0) {
      const allowSet = new Set(toolAllowlist)
      // 白名单中也不允许包含 agent
      allowSet.delete('agent')
      filtered = filtered.filter(d => allowSet.has(d.name))
    }

    return filtered
  }

  /**
   * P2-12 修复：等待并发名额释放
   *
   * 当并发限制已满时，轮询等待直到有名额释放或超时。
   * 仅适用于 run 操作（同步等待），spawn 操作应直接失败。
   *
   * @param timeoutMs - 等待超时（毫秒）
   * @returns 是否等到名额（true = 可以继续 spawn）
   */
  private async waitForSpawnSlot(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    const pollInterval = 500 // 每 500ms 检查一次

    while (Date.now() < deadline) {
      await sleep(Math.min(pollInterval, deadline - Date.now()))
      if (this.registry.canSpawn()) {
        return true
      }
    }

    return false
  }
}

// ─── 工具函数 ─────────────────────────────────────────────────────────────

/** 终态集合 */
const TERMINAL_STATES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled'])

/** 判断是否为终态 */
function isTerminalState(state: string): boolean {
  return TERMINAL_STATES.has(state)
}

/** 格式化 Actor 结果（用于 wait 返回） */
function formatActorResult(snapshot: ActorSnapshot): Record<string, unknown> {
  return {
    status: snapshot.state,
    actorId: snapshot.id,
    description: snapshot.description,
    result: snapshot.result,
    error: snapshot.error,
    createdAt: snapshot.createdAt,
    startedAt: snapshot.startedAt,
    completedAt: snapshot.completedAt,
  }
}

/** 格式化 Actor 状态（用于 status 返回） */
function formatActorStatus(snapshot: ActorSnapshot): Record<string, unknown> {
  return {
    status: snapshot.state,
    actorId: snapshot.id,
    agentType: snapshot.agentType,
    description: snapshot.description,
    createdAt: snapshot.createdAt,
    startedAt: snapshot.startedAt,
    completedAt: snapshot.completedAt,
    ...(snapshot.error ? { error: snapshot.error } : {}),
  }
}

/** 异步 sleep */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
