/**
 * HookExecutor — Hook 执行引擎
 *
 * 协调 Hook 的执行流程，按事件类型获取匹配的 Hook 列表，
 * 依次执行，合并决策结果（deny > continue > allow > modify > none）。
 *
 * 核心安全不变式：Hook allow 不能绕过 settings.json 的 deny 规则。
 * 合并优先级：settings.json deny > Permission deny > Hook deny > Hook allow + Permission allow = allow
 *
 * 支持 async 和 asyncRewake 后台执行模式。
 * Hook 执行超时或失败时不阻塞 Agent Loop。
 *
 * Actor 生命周期 Hook（ActorPreStop / ActorPostStop / ActorPreStart）支持
 * continue 决策，实现 ReAct 循环：当 hook 返回 { action: 'continue', reason }
 * 时，Agent 不会停止，而是将 reason 注入到下一轮对话中继续执行。
 *
 * @module hooks/executor
 */

import type { LLMClient } from '../engine/llm/types.js'
import type {
  ActorLifecycleContext,
  HookConfig,
  HookDecision,
  HookEvent,
  HookExecutionContext,
  HookExecutionLog,
  HookExecutorConfig,
  HookResult,
  MergedDecision,
  PermissionDecision,
  PreCompactContext,
  PreCompactHookResult,
  PostCompactContext,
  PostCompactHookResult,
} from './types.js'
import { HookRegistry } from './registry.js'
import { CommandHookExecutor } from './executors/command-hook.js'
import { PromptHookExecutor } from './executors/prompt-hook.js'
import { createLogger } from '../utils/logger.js'
import type { UserSettingsService } from '../server/services/user-settings.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('HookExecutor')
import { HttpHookExecutor } from './executors/http-hook.js'
import { AgentHookExecutor } from './executors/agent-hook.js'

/** 默认超时配置 */
const DEFAULT_TIMEOUTS = {
  command: 30_000,
  prompt: 60_000,
  http: 30_000,
  agent: 60_000,
} as const

/**
 * P0-6 修复：判断 Hook 执行失败时是否使用 fail-open 模式
 *
 * 安全不变式：生产环境必须 fail-closed（默认 deny），
 * 仅在开发模式且显式配置 hooks.failOpenOnDev=true 时才允许 fail-open。
 *
 * 读取 config.json 的 hooks.failOpenOnDev 配置项（默认 false），
 * 同时检查 server.nodeEnv 是否为 'development'。
 * 两者都满足才返回 true。
 */
function isFailOpenMode(): boolean {
  const config = getConfig()
  // 只有开发环境 + 显式配置 failOpenOnDev=true 才允许 fail-open
  const isDev = config.server.nodeEnv === 'development'
  const failOpenOnDev = config.hooks.failOpenOnDev === true
  return isDev && failOpenOnDev
}


/**
 * 从结构化 HookDecision 提取 action 字符串，用于向后兼容
 */
export function decisionAction(decision: HookDecision): string {
  if (typeof decision === 'string') return decision
  return decision.action
}

/**
 * P2-13 修复：提取合并 Hook 决策与 Permission 决策为共享函数
 *
 * 安全不变式优先级：
 * 1. settings.json 的 deny 是最高优先级
 * 2. Permission Skill 的 deny 优先于 Hook 的 allow
 * 3. Hook 的 deny 优先于 Permission 的 allow
 * 4. 双方都 allow 才最终 allow
 * 5. 任一方 confirm/modify 则最终 confirm
 * 6. 默认拒绝
 *
 * 注意：continue 决策不参与 Permission 合并，
 * continue 仅用于 Actor 生命周期 hook 的 ReAct 循环。
 */
export function mergeDecisionsWithPermission(
  hookDecision: HookDecision,
  permissionDecision: PermissionDecision,
  settingsDeny: Set<string>,
  toolName: string,
): MergedDecision {
  const hookAction = decisionAction(hookDecision)

  // 1. settings.json 的 deny 是最高优先级
  if (settingsDeny.has(toolName)) {
    return 'deny'
  }

  // 2. Permission Skill 的 deny 优先于 Hook 的 allow
  if (permissionDecision === 'deny') {
    return 'deny'
  }

  // 3. Hook 的 deny 优先于 Permission 的 allow
  if (hookAction === 'deny') {
    return 'deny'
  }

  // 4. 双方都 allow 才最终 allow
  if (hookAction === 'allow' && permissionDecision === 'allow') {
    return 'allow'
  }

  // 5. 任一方 confirm/modify 则最终 confirm
  if (permissionDecision === 'confirm' || hookAction === 'modify') {
    return 'confirm'
  }

  // 6. 默认拒绝
  return 'deny'
}

/**
 * Hook 执行引擎
 *
 * 协调所有 Hook 的执行流程，包括：
 * - 按事件类型获取匹配的 Hook 列表
 * - 依次执行 Hook，合并决策结果
 * - 实现安全不变式
 * - 支持 async/asyncRewake 后台执行模式
 * - 支持 Actor 生命周期 Hook 的 continue 决策（ReAct 循环）
 * - 记录执行日志
 */
export class HookExecutor {
  /** Hook 注册表 */
  private registry: HookRegistry
  /** 配置 */
  private config: HookExecutorConfig
  /** 执行日志 */
  private executionLogs: HookExecutionLog[] = []
  /** P1-4 修复 + P2-33 增强：执行日志最大条数，防止内存泄漏（可配置，默认 1000） */
  private readonly maxExecutionLogs: number
  /** D-008 修复：静态共享日志存储，所有 HookExecutor 实例推送日志到此 */
  private static sharedLogs: HookExecutionLog[] = []
  /** P2-33 增强：共享日志最大条数（可配置，默认 500） */
  private static maxSharedLogs = 500
  /** Command Hook 执行器 */
  private commandExecutor: CommandHookExecutor
  /** Prompt Hook 执行器 */
  private promptExecutor: PromptHookExecutor
  /** HTTP Hook 执行器 */
  private httpExecutor: HttpHookExecutor
  /** Agent Hook 执行器 */
  private agentExecutor: AgentHookExecutor
  /** asyncRewake 回调（用于触发 Agent Loop 重新唤醒） */
  private rewakeCallback: (() => void) | null = null
  /** 用户设置服务（可选，用于检查 hooks.enabled 开关） */
  private userSettingsService?: UserSettingsService

  constructor(registry: HookRegistry, config: HookExecutorConfig = {}) {
    this.registry = registry
    this.config = config
    // P2-33 增强：日志上限可配置，默认 1000
    this.maxExecutionLogs = config.maxExecutionLogs ?? 1000

    // 初始化各类型执行器
    this.commandExecutor = new CommandHookExecutor()
    this.promptExecutor = new PromptHookExecutor(config.llmClient as LLMClient | undefined)
    this.httpExecutor = new HttpHookExecutor()
    this.agentExecutor = new AgentHookExecutor(config.llmClient as LLMClient | undefined)
  }

  /**
   * 设置 UserSettingsService
   *
   * 必须在 executeHooks() 之前调用，以便检查 hooks.enabled 开关。
   *
   * @param service - 用户设置服务实例
   */
  setUserSettingsService(service: UserSettingsService): void {
    this.userSettingsService = service
  }

  /**
   * 设置 asyncRewake 回调
   *
   * 当 asyncRewake 模式的 Hook 执行完成后，调用此回调触发 Agent Loop 重新唤醒。
   */
  setRewakeCallback(callback: () => void): void {
    this.rewakeCallback = callback
  }

  /**
   * 设置执行路由器
   *
   * 将 ExecutionRouter 注入到 CommandHookExecutor，
   * 使 Command 类型 Hook 的命令执行支持沙箱分流。
   * 未设置时保持原有直接执行行为。
   *
   * @param router - 执行路由器实例，传入 null 关闭沙箱分流
   */
  setExecutionRouter(router: import('../sandbox/execution-router.js').ExecutionRouter | null): void {
    this.commandExecutor.setExecutionRouter(router)
  }

  /**
   * 执行指定事件的所有匹配 Hook
   *
   * 按 matcher 过滤匹配当前工具名称的 Hook，依次执行，
   * 合并决策结果。如果已经是 deny，可以提前退出。
   *
   * @param event - 生命周期事件
   * @param context - Hook 执行上下文
   * @returns 最终 Hook 决策
   */
  async executeHooks(event: HookEvent, context: HookExecutionContext): Promise<HookDecision> {
    // 全局开关检查：如果两个 scope 的 hooks.enabled 都为 false，跳过所有 Hook 执行
    const settings = this.userSettingsService?.getSettings()
    if (settings?.hooks.global.enabled === false && settings?.hooks.project.enabled === false) {
      return { action: 'none' }
    }

    const hooks = this.registry.getMatchingHooks(
      event as HookConfig['event'],
      context.toolName,
    )

    // 没有 Hook 时返回 none
    if (hooks.length === 0) {
      return { action: 'none' }
    }

    let finalDecision: HookDecision = { action: 'none' }

    for (const hook of hooks) {
      // 根据执行模式决定执行方式
      const mode = hook.executionMode ?? 'sync'

      if (mode === 'sync') {
        // 同步执行，等待结果
        try {
          const result = await this.executeSingle(hook, context)
          const incomingDecision = this.resultToDecision(result)
          finalDecision = this.mergeHookDecisions(finalDecision, incomingDecision)
          this.logExecution(hook, result)

          // deny 可以提前退出
          if (decisionAction(finalDecision) === 'deny') break
        } catch (error) {
          // P0-6 修复：Hook 执行失败时默认 deny（fail-closed），
          // 仅在开发模式且显式配置 failOpenOnDev=true 时才 allow
          if (isFailOpenMode()) {
            logger.warn(
              `Hook 执行失败，默认 allow（开发模式）:`,
              error instanceof Error ? error.message : String(error),
            )
            this.logExecution(hook, {
              decision: 'none',
              duration: 0,
              timedOut: false,
              error: error instanceof Error ? error.message : String(error),
            })
          } else {
            logger.warn(
              `Hook 执行失败，默认 deny（安全策略）:`,
              error instanceof Error ? error.message : String(error),
            )
            finalDecision = { action: 'deny', reason: 'Hook 执行失败，安全策略拒绝' }
            this.logExecution(hook, {
              decision: 'deny',
              duration: 0,
              timedOut: false,
              error: error instanceof Error ? error.message : String(error),
            })
            break
          }
        }
      } else {
        // async / asyncRewake 模式，后台执行
        this.executeAsync(hook, context, mode)
      }
    }

    return finalDecision
  }

  /**
   * 执行 Actor 生命周期 Hook
   *
   * 用于 ActorPreStop / ActorPostStop / ActorPreStart 事件，
   * 支持 continue 决策实现 ReAct 循环。
   *
   * 当 hook 返回 { action: 'continue', reason: '...' } 时：
   * 1. 不终止 Agent 循环
   * 2. 将 reason 注入到下一轮的 user 消息中
   * 3. 让 Agent 继续执行
   *
   * @param eventType - Actor 生命周期事件类型
   * @param context - Actor 生命周期上下文
   * @returns Hook 决策（可能包含 continue）
   */
  async executeActorLifecycleHook(
    eventType: 'ActorPreStop' | 'ActorPostStop' | 'ActorPreStart',
    context: ActorLifecycleContext,
  ): Promise<HookDecision> {
    const hooks = this.registry.getMatchingHooks(
      eventType as HookConfig['event'],
    )

    // 没有 Hook 时返回 allow
    if (hooks.length === 0) {
      return { action: 'allow' }
    }

    // 收集所有 continue 的 reason
    const continueReasons: string[] = []
    let anyDeny = false

    for (const hook of hooks) {
      // Actor 生命周期 hook 只支持 sync 模式
      try {
        const hookContext = this.actorContextToHookContext(eventType, context)
        const result = await this.executeSingle(hook, hookContext)
        const decision = this.resultToDecision(result)
        this.logExecution(hook, result)

        const action = decisionAction(decision)

        // deny 优先级最高
        if (action === 'deny') {
          anyDeny = true
          break
        }

        // 收集 continue 的 reason
        if (action === 'continue' && decision.action === 'continue' && decision.reason) {
          continueReasons.push(decision.reason)
        }
      } catch (error) {
        // P0-6 修复：Hook 执行失败时默认 deny（fail-closed），
        // 仅在开发模式且显式配置 failOpenOnDev=true 时才 allow
        const failDecision = isFailOpenMode()
          ? { action: 'allow' as const }
          : { action: 'deny' as const, reason: 'Actor lifecycle hook 执行失败，安全策略拒绝' }
        logger.warn(
          `Actor lifecycle hook 执行失败，${isFailOpenMode() ? '默认 allow（开发模式）' : '默认 deny（安全策略）'}:`,
          error instanceof Error ? error.message : String(error),
        )
        if (!isFailOpenMode()) {
          anyDeny = true
          break
        }
      }
    }

    // deny 优先
    if (anyDeny) {
      return { action: 'deny', reason: 'Actor lifecycle hook denied' }
    }

    // 有 continue reason 时返回 continue
    if (continueReasons.length > 0) {
      return {
        action: 'continue',
        reason: continueReasons.join('\n\n'),
      }
    }

    // 默认 allow
    return { action: 'allow' }
  }

  /**
   * 执行 PreCompact Hook
   *
   * C15: 在压缩前执行，允许 hooks：
   * 1. 提供自定义指令（newCustomInstructions）注入到压缩后的上下文中
   * 2. 提供用户展示消息（displayMessage）通知用户即将压缩
   * 3. 通过 deny 决策阻止压缩（极端场景）
   *
   * @param context - PreCompact 上下文
   * @returns PreCompact Hook 结果
   */
  async executePreCompactHooks(context: PreCompactContext): Promise<PreCompactHookResult> {
    const hooks = this.registry.getMatchingHooks('PreCompact' as HookConfig['event'])

    // 没有 Hook 时返回默认结果
    if (hooks.length === 0) {
      return { decision: { action: 'allow' } }
    }

    let finalDecision: HookDecision = { action: 'allow' }
    let newCustomInstructions: string | undefined
    let displayMessage: string | undefined

    for (const hook of hooks) {
      try {
        const hookContext = this.preCompactToHookContext(context)
        const result = await this.executeSingle(hook, hookContext)
        const decision = this.resultToDecision(result)
        this.logExecution(hook, result)

        const action = decision.action

        // deny 优先级最高
        if (action === 'deny') {
          finalDecision = decision
          break
        }

        // 收集自定义指令
        if (action === 'modify' && result.modifiedContent) {
          newCustomInstructions = result.modifiedContent
        }

        // 收集展示消息
        if (action === 'allow' && result.modifiedContent) {
          displayMessage = result.modifiedContent
        }

        // 合并决策
        finalDecision = this.mergeHookDecisions(finalDecision, decision)
      } catch (error) {
        // P0-6 修复：Hook 执行失败时默认 deny（fail-closed），
        // 仅在开发模式且显式配置 failOpenOnDev=true 时才 allow
        if (isFailOpenMode()) {
          logger.warn(
            `PreCompact hook 执行失败，默认 allow（开发模式）:`,
            error instanceof Error ? error.message : String(error),
          )
        } else {
          logger.warn(
            `PreCompact hook 执行失败，默认 deny（安全策略）:`,
            error instanceof Error ? error.message : String(error),
          )
          finalDecision = { action: 'deny', reason: 'PreCompact hook 执行失败，安全策略拒绝' }
          break
        }
      }
    }

    return {
      decision: finalDecision,
      newCustomInstructions,
      displayMessage,
    }
  }

  /**
   * 执行 PostCompact Hook
   *
   * C15: 在压缩后执行，允许 hooks：
   * 1. 恢复 CLAUDE.md 和其他上下文
   * 2. 记录压缩统计信息
   * 3. 触发后续操作（如重新加载技能）
   *
   * @param context - PostCompact 上下文
   * @returns PostCompact Hook 结果
   */
  async executePostCompactHooks(context: PostCompactContext): Promise<PostCompactHookResult> {
    const hooks = this.registry.getMatchingHooks('PostCompact' as HookConfig['event'])

    // 没有 Hook 时返回默认结果
    if (hooks.length === 0) {
      return { decision: { action: 'allow' } }
    }

    let finalDecision: HookDecision = { action: 'allow' }
    let restoredContext: string | undefined
    let followUpAction: string | undefined

    for (const hook of hooks) {
      try {
        const hookContext = this.postCompactToHookContext(context)
        const result = await this.executeSingle(hook, hookContext)
        const decision = this.resultToDecision(result)
        this.logExecution(hook, result)

        const action = decision.action

        // deny 优先级最高（虽然 PostCompact 的 deny 较少见）
        if (action === 'deny') {
          finalDecision = decision
          break
        }

        // 收集恢复的上下文
        if (action === 'modify' && result.modifiedContent) {
          restoredContext = result.modifiedContent
        }

        // 收集后续操作指令
        if (action === 'allow' && result.modifiedContent) {
          followUpAction = result.modifiedContent
        }

        // 合并决策
        finalDecision = this.mergeHookDecisions(finalDecision, decision)
      } catch (error) {
        // P0-6 修复：Hook 执行失败时默认 deny（fail-closed），
        // 仅在开发模式且显式配置 failOpenOnDev=true 时才 allow
        if (isFailOpenMode()) {
          logger.warn(
            `PostCompact hook 执行失败，默认 allow（开发模式）:`,
            error instanceof Error ? error.message : String(error),
          )
        } else {
          logger.warn(
            `PostCompact hook 执行失败，默认 deny（安全策略）:`,
            error instanceof Error ? error.message : String(error),
          )
          finalDecision = { action: 'deny', reason: 'PostCompact hook 执行失败，安全策略拒绝' }
          break
        }
      }
    }

    return {
      decision: finalDecision,
      restoredContext,
      followUpAction,
    }
  }

  /**
   * 将 PreCompactContext 转换为 HookExecutionContext
   */
  private preCompactToHookContext(context: PreCompactContext): HookExecutionContext {
    return {
      event: 'PreCompact' as HookEvent,
      sessionId: context.sessionId,
      workingDirectory: context.workingDirectory,
      agentResponse: `压缩前：${context.currentTokens}/${context.maxTokens} tokens (${Math.round(context.usageRatio * 100)}%)，${context.isEmergency ? '紧急' : '常规'}压缩`,
      error: context.reason,
    }
  }

  /**
   * 将 PostCompactContext 转换为 HookExecutionContext
   */
  private postCompactToHookContext(context: PostCompactContext): HookExecutionContext {
    return {
      event: 'PostCompact' as HookEvent,
      sessionId: context.sessionId,
      workingDirectory: context.workingDirectory,
      agentResponse: `压缩后：${context.tokensBefore} → ${context.tokensAfter} tokens (${Math.round(context.compactRatio * 100)}% 保留)，阶段：${context.compactedSections.join('+')}`,
    }
  }

  /**
   * 合并 Hook 决策与 Permission 决策（安全不变式）
   *
   * P2-13 修复：委托给共享函数 mergeDecisionsWithPermission，
   * 避免与 SkillHooksIntegration.mergeDecisions 逻辑重复。
   */
  mergeDecisions(
    hookDecision: HookDecision,
    permissionDecision: PermissionDecision,
    settingsDeny: Set<string>,
    toolName: string,
  ): MergedDecision {
    return mergeDecisionsWithPermission(hookDecision, permissionDecision, settingsDeny, toolName)
  }

  /**
   * 获取所有执行日志
   */
  getExecutionLogs(): HookExecutionLog[] {
    return [...this.executionLogs]
  }

  /**
   * D-008 修复：获取所有 HookExecutor 实例的共享执行日志
   *
   * REST API 通过此方法获取日志数据，无需依赖特定实例。
   * 返回日志的副本，避免外部修改内部状态。
   */
  static getSharedExecutionLogs(): HookExecutionLog[] {
    return [...HookExecutor.sharedLogs]
  }

  /**
   * D-008 修复：清空共享执行日志
   */
  static clearSharedExecutionLogs(): void {
    HookExecutor.sharedLogs = []
  }

  /**
   * 清空执行日志
   */
  clearExecutionLogs(): void {
    this.executionLogs = []
  }

  /**
   * 将 HookResult 的 decision（字符串）转换为结构化 HookDecision
   *
   * 向后兼容：HookResult.decision 仍为字符串，
   * 此方法将其转换为新的结构化类型。
   */
  private resultToDecision(result: HookResult): HookDecision {
    const decision = result.decision

    // HookResult.decision 是字符串类型
    if (typeof decision === 'string') {
      switch (decision) {
        case 'allow':
          return { action: 'allow' }
        case 'deny':
          return { action: 'deny', reason: result.error ?? 'Hook denied' }
        case 'modify':
          return {
            action: 'modify',
            modifiedInput: result.modifiedContent
              ? { content: result.modifiedContent }
              : {},
          }
        case 'continue':
          return { action: 'continue', reason: result.error ?? 'Hook requested continue' }
        default:
          return { action: 'none' }
      }
    }

    // 已经是结构化类型
    return decision as HookDecision
  }

  /**
   * 将 ActorLifecycleContext 转换为 HookExecutionContext
   *
   * Actor 生命周期 hook 需要通过统一的 HookExecutionContext 传递上下文，
   * 此方法将 Actor 特有字段映射到通用上下文。
   */
  private actorContextToHookContext(
    event: string,
    context: ActorLifecycleContext,
  ): HookExecutionContext {
    return {
      event: event as HookEvent,
      sessionId: context.sessionId,
      workingDirectory: '',
      agentResponse: context.output,
      error: context.error,
    }
  }

  /**
   * 执行单个 Hook
   */
  private async executeSingle(
    hook: HookConfig,
    context: HookExecutionContext,
  ): Promise<HookResult> {
    const timeout = this.getTimeout(hook)

    switch (hook.type) {
      case 'command':
        return this.commandExecutor.execute(hook, context, timeout)
      case 'prompt':
        return this.promptExecutor.execute(hook, context, timeout)
      case 'http':
        return this.httpExecutor.execute(hook, context, timeout)
      case 'agent':
        return this.agentExecutor.execute(hook, context, timeout)
    }
  }

  /**
   * 异步执行 Hook（async / asyncRewake 模式）
   *
   * P2-32 修复：asyncRewake 模式下，无论 Hook 执行成功还是失败，
   * 都必须触发 rewakeCallback，确保 Agent Loop 能被重新唤醒。
   * 之前仅在 .then() 成功时触发回调，.catch() 失败时不触发，
   * 导致 asyncRewake Hook 失败后 Agent Loop 永远不会被唤醒。
   */
  private executeAsync(
    hook: HookConfig,
    context: HookExecutionContext,
    mode: 'async' | 'asyncRewake',
  ): void {
    // 不 await，后台执行
    this.executeSingle(hook, context)
      .then(result => {
        this.logExecution(hook, result)
      })
      .catch(error => {
        // 异步执行失败，记录日志，不阻塞
        this.logExecution(hook, {
          decision: 'none',
          duration: 0,
          timedOut: false,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        // P2-32 修复：asyncRewake 模式下，无论成功或失败都触发回调
        // 确保 Agent Loop 能被重新唤醒，避免永久阻塞
        if (mode === 'asyncRewake' && this.rewakeCallback) {
          try {
            this.rewakeCallback()
          } catch (callbackError) {
            logger.warn(
              'asyncRewake 回调执行失败:',
              callbackError instanceof Error ? callbackError.message : String(callbackError),
            )
          }
        }
      })
  }

  /**
   * 合并两个 Hook 决策
   *
   * P2-31 修复：优先级调整为 deny > modify > allow > none
   *
   * 安全优先原则：
   * - deny 最高优先：任一 hook 拒绝则最终拒绝
   * - modify 次之：修改输入是比 allow 更强的决策，应保留
   * - allow 再次：简单放行
   * - none 最低：无意见
   *
   * continue 决策仅在 Actor 生命周期 Hook 中使用（executeActorLifecycleHook），
   * 在 executeHooks 的 PreToolUse/PostToolUse 上下文中不应出现。
   * 为向后兼容，continue 在此被视为 allow 级别。
   *
   * 同优先级合并规则：
   * - deny + deny → 合并 reason
   * - modify + modify → 使用 incoming 的修改（后注册的 hook 优先）
   * - allow + allow → allow
   * - none + any → any
   */
  private mergeHookDecisions(
    current: HookDecision,
    incoming: HookDecision,
  ): HookDecision {
    const currentAction = decisionAction(current)
    const incomingAction = decisionAction(incoming)

    // P2-31 修复：调整优先级 — deny > modify > allow/continue > none
    const priority: Record<string, number> = {
      deny: 4,
      modify: 3,
      allow: 2,
      continue: 2,  // continue 在此上下文中与 allow 同级
      none: 0,
    }

    const currentPriority = priority[currentAction] ?? 0
    const incomingPriority = priority[incomingAction] ?? 0

    // incoming 优先级更高时，使用 incoming
    if (incomingPriority > currentPriority) {
      return incoming
    }

    // 同优先级时的合并逻辑
    if (currentPriority === incomingPriority) {
      // deny + deny → 合并 reason
      if (currentAction === 'deny' && incomingAction === 'deny') {
        const currentReason = current.action === 'deny' ? current.reason : ''
        const incomingReason = incoming.action === 'deny' ? incoming.reason : ''
        return {
          action: 'deny',
          reason: [currentReason, incomingReason].filter(Boolean).join('; '),
        }
      }

      // modify + modify → 使用 incoming 的修改（后注册的 hook 优先修改）
      if (currentAction === 'modify' && incomingAction === 'modify') {
        return incoming
      }

      // continue + continue → 合并 reason（向后兼容）
      if (currentAction === 'continue' && incomingAction === 'continue') {
        const currentReason = current.action === 'continue' ? current.reason : ''
        const incomingReason = incoming.action === 'continue' ? incoming.reason : ''
        return {
          action: 'continue',
          reason: [currentReason, incomingReason].filter(Boolean).join('\n\n'),
        }
      }

      // allow + continue 或 continue + allow → continue（ReAct 循环优先）
      if ((currentAction === 'allow' && incomingAction === 'continue') ||
          (currentAction === 'continue' && incomingAction === 'allow')) {
        return incomingAction === 'continue' ? incoming : current
      }
    }

    return current
  }

  /**
   * 获取 Hook 的超时时间
   */
  private getTimeout(hook: HookConfig): number {
    switch (hook.type) {
      case 'command':
        return hook.command?.timeout
          ?? this.config.defaultCommandTimeout
          ?? DEFAULT_TIMEOUTS.command
      case 'prompt':
        return hook.prompt?.timeout
          ?? this.config.defaultPromptTimeout
          ?? DEFAULT_TIMEOUTS.prompt
      case 'http':
        return hook.http?.timeout
          ?? this.config.defaultHttpTimeout
          ?? DEFAULT_TIMEOUTS.http
      case 'agent':
        return hook.agent?.timeout
          ?? this.config.defaultAgentTimeout
          ?? DEFAULT_TIMEOUTS.agent
    }
  }

  /**
   * 记录 Hook 执行日志
   *
   * P2-33 增强：使用 shift 淘汰旧日志替代 splice，避免大数组复制开销。
   * 日志上限可配置（maxExecutionLogs / maxSharedLogs）。
   */
  private logExecution(hook: HookConfig, result: HookResult): void {
    const logEntry: HookExecutionLog = {
      hookEvent: hook.event,
      hookType: hook.type,
      decision: result.decision,
      duration: result.duration,
      timedOut: result.timedOut,
      error: result.error,
      timestamp: Date.now(),
    }

    this.executionLogs.push(logEntry)

    // D-008 修复：同时推送到静态共享日志存储，供 REST API 查询
    HookExecutor.sharedLogs.push(logEntry)

    // P1-4 修复 + P2-33 增强：超出最大日志条数时移除最旧记录，防止内存泄漏
    // 使用 while + shift 替代 splice(0, n)，避免一次性大数组复制
    while (this.executionLogs.length > this.maxExecutionLogs) {
      this.executionLogs.shift()
    }

    // D-008 修复 + P2-33 增强：共享日志超出最大条数时移除最旧记录
    while (HookExecutor.sharedLogs.length > HookExecutor.maxSharedLogs) {
      HookExecutor.sharedLogs.shift()
    }
  }
}
