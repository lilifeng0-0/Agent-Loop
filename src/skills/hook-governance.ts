/**
 * HookGovernanceSkill — 钩子治理层策略 Skill
 *
 * 管理钩子的生命周期和治理规则，从策略文件读取治理规则，
 * 包装现有 HookExecutor 增加治理控制。
 *
 * 核心治理规则：
 * 1. 钩子执行失败 → 非致命，记录错误但不阻塞主流程
 * 2. 钩子超时（>5s）→ 自动跳过
 * 3. 钩子不能修改权限决策（deny 优先级最高）
 * 4. 钩子修改工具输入时，必须验证修改后的输入合法性
 *
 * @module skills/hook-governance
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type {
  HookEvent,
  HookDecision,
  HookDecisionSimple,
  HookExecutionContext,

  MergedDecision,
  PermissionDecision,
} from '../hooks/types.js'
import { HookExecutor } from '../hooks/executor.js'
import { HookRegistry } from '../hooks/registry.js'
import { MarkdownStrategySkill } from './markdown-strategy-skill.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('HookGovernance')

// ─── 钩子生命周期类型 ─────────────────────────────────────────

/**
 * 钩子生命周期事件
 *
 * Agent Loop 运行过程中的关键事件点，
 * 与 hooks/types.ts 中的 HookEvent 对应，
 * 此处仅列出治理层关注的核心生命周期。
 */
export type HookLifecycle =
  | 'SessionStart'
  | 'SessionEnd'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'Notification'
  | 'Stop'
  | 'PreCompact'
  | 'PostCompact'

// ─── 治理层钩子结果 ───────────────────────────────────────────

/**
 * 治理层钩子结果
 *
 * 在基础 HookResult 之上增加治理信息：
 * - reason：决策原因
 * - modifiedInput：修改后的工具输入
 * - error：执行错误信息
 */
export interface HookGovernanceResult {
  /** 钩子名称/标识 */
  hook: string
  /** 决策（字符串形式，向后兼容） */
  decision: HookDecisionSimple
  /** 决策原因 */
  reason?: string
  /** 修改后的工具输入（decision 为 'modify' 时） */
  modifiedInput?: Record<string, unknown>
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否超时 */
  timedOut: boolean
  /** 执行错误信息 */
  error?: string
}

// ─── 治理层输出 ───────────────────────────────────────────────

/**
 * HookGovernanceSkill 执行输出
 */
export interface HookGovernanceOutput {
  /** 所有钩子的决策结果 */
  decisions: HookGovernanceResult[]
  /** 总执行耗时（毫秒） */
  totalDuration: number
  /** 错误列表 */
  errors: Array<{ hook: string; error: string }>
  /** 最终合并决策（字符串形式，向后兼容） */
  finalDecision: HookDecisionSimple
  /** 合并后的权限决策 */
  mergedDecision?: MergedDecision
  /** 策略规则（从 markdown 策略文件加载） */
  governanceRules: Array<{
    name: string
    logic: string
    source: string
  }>
}

// ─── 治理层配置 ───────────────────────────────────────────────

/**
 * HookGovernanceSkill 配置
 */
export interface HookGovernanceConfig {
  /** 钩子超时阈值（毫秒），默认 5000 */
  hookTimeoutMs?: number
  /** 显示阈值（毫秒），超过此时间的钩子标记为慢，默认 500 */
  displayThresholdMs?: number
  /** 慢阶段日志阈值（毫秒），默认 2000 */
  slowPhaseThresholdMs?: number
  /** settings.json 中的 deny 规则集合（安全不变式） */
  settingsDeny?: Set<string>
  /** 输入验证函数（钩子修改工具输入时调用） */
  inputValidator?: (input: Record<string, unknown>) => boolean
}

// ─── 默认配置 ─────────────────────────────────────────────────

const DEFAULT_CONFIG: Required<Omit<HookGovernanceConfig, 'settingsDeny' | 'inputValidator'>> = {
  hookTimeoutMs: 5_000,
  displayThresholdMs: 500,
  slowPhaseThresholdMs: 2_000,
}

// ─── HookGovernanceSkill 实现 ─────────────────────────────────

/**
 * HookGovernanceSkill — 钩子治理层策略 Skill
 *
 * 从策略文件读取钩子治理规则，包装现有 HookExecutor 增加治理控制。
 *
 * 治理层职责：
 * 1. 定义钩子生命周期事件
 * 2. 定义钩子结果字段
 * 3. 解析钩子权限（钩子不能绕过权限系统）
 * 4. 标准化钩子副作用（只允许特定类型的修改）
 * 5. 非致命错误处理（钩子失败不阻塞主流程）
 * 6. 测量钩子执行时间（超时保护）
 *
 * @example
 * ```typescript
 * const skill = new HookGovernanceSkill(registry, {
 *   hookTimeoutMs: 5000,
 *   settingsDeny: new Set(['rm_rf_root']),
 * })
 *
 * await skill.loadStrategies(process.cwd())
 * const result = await skill.execute(context)
 * ```
 */
export class HookGovernanceSkill implements StrategySkill {
  readonly id: SkillId = 'hook-governance-layer'
  readonly version = 1
  readonly description = '钩子治理层，管理生命周期钩子的注册、执行和副作用控制'
  readonly subResources: string[] = []

  /** 策略文件加载器 */
  private strategyLoader: MarkdownStrategySkill
  /** 底层 Hook 执行引擎 */
  private executor: HookExecutor
  /** 治理配置 */
  private config: HookGovernanceConfig
  /** 已加载的治理规则 */
  private loadedRules: Array<{ name: string; logic: string; source: string }> = []


  constructor(registry: HookRegistry, config: HookGovernanceConfig = {}) {
    this.config = config

    // 初始化底层 HookExecutor
    this.executor = new HookExecutor(registry, {
      settingsDeny: config.settingsDeny,
    })

    // 初始化策略文件加载器（rules 类型）
    this.strategyLoader = new MarkdownStrategySkill({
      id: 'hook-governance-layer',
      description: '钩子治理层策略规则',
      strategiesDir: 'skills/hook-governance-layer/strategies',
      type: 'rules',
      sectionOrder: [
        'define-events',
        'define-result-fields',
        'resolve-permission',
        'normalize-effects',
        'non-fatal-errors',
        'measure-time',
      ],
    })
  }

  // ─── 策略文件加载 ────────────────────────────────────────

  /**
   * 从策略目录加载治理规则
   *
   * @param baseDir - 基础目录，用于解析相对路径
   */
  async loadStrategies(baseDir: string): Promise<void> {
    await this.strategyLoader.loadStrategies(baseDir)


    // 从策略加载器中提取已加载的规则
    const strategyResult = this.strategyLoader.execute({
      messages: [],
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      modelConfig: { model: '', maxTokens: 0 },
      tools: [],
      workingDirectory: baseDir,
      sessionId: '',
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: {},
    })

    if (strategyResult.success && strategyResult.output) {
      const output = strategyResult.output as {
        rules: Array<{ name: string; logic: string; source: string }>
      }
      this.loadedRules = output.rules
    }

    // 同步 subResources
    for (const res of this.strategyLoader.subResources) {
      if (!this.subResources.includes(res)) {
        this.subResources.push(res)
      }
    }
  }

  // ─── 核心执行 ────────────────────────────────────────────

  /**
   * 执行钩子治理
   *
   * 流程：
   * 1. 定义钩子生命周期事件
   * 2. 定义钩子结果字段
   * 3. 解析钩子权限
   * 4. 标准化钩子副作用
   * 5. 非致命错误处理
   * 6. 测量钩子执行时间
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 从上下文中提取钩子执行参数
      const hookEvent = context.params.hookEvent as HookEvent | undefined
      const hookContext = context.params.hookContext as HookExecutionContext | undefined

      if (!hookEvent || !hookContext) {
        return this.buildResult(startTime, {
          decisions: [],
          totalDuration: 0,
          errors: [],
          finalDecision: 'none',
          governanceRules: this.loadedRules,
        })
      }

      // 执行带治理控制的钩子
      const governanceOutput = await this.executeWithGovernance(hookEvent, hookContext, context)

      return this.buildResult(startTime, governanceOutput)
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'HOOK_GOVERNANCE_EXECUTION_ERROR',
        message: errorMessage,
        recoverable: true,
        details: { stack: errorStack },
      }

      return {
        skillId: this.id,
        success: false,
        output: null,
        duration: Date.now() - startTime,
        error: skillError,
      }
    }
  }

  // ─── 带治理控制的钩子执行 ────────────────────────────────

  /**
   * 执行带治理控制的钩子
   *
   * 在底层 HookExecutor 之上增加治理规则：
   * - 超时保护
   * - 非致命错误处理
   * - 权限不变式
   * - 输入修改验证
   * - 副作用标准化
   */
  private async executeWithGovernance(
    event: HookEvent,
    hookContext: HookExecutionContext,
    skillContext: SkillContext,
  ): Promise<HookGovernanceOutput> {
    const startTime = Date.now()
    const decisions: HookGovernanceResult[] = []
    const errors: Array<{ hook: string; error: string }> = []

    // 1. 定义生命周期事件 — 验证事件合法性
    if (!this.isValidLifecycleEvent(event)) {
      return {
        decisions: [],
        totalDuration: Date.now() - startTime,
        errors: [{ hook: 'governance', error: `无效的生命周期事件: ${event}` }],
        finalDecision: 'none',
        governanceRules: this.loadedRules,
      }
    }

    // 2. 执行底层 HookExecutor（带超时保护）
    const hookTimeoutMs = this.config.hookTimeoutMs ?? DEFAULT_CONFIG.hookTimeoutMs
    let baseDecision: HookDecision = { action: 'none' }

    try {
      baseDecision = await this.executeWithTimeout(
        event,
        hookContext,
        hookTimeoutMs,
      )
    } catch (err) {
      // 5. 非致命错误处理 — 钩子执行失败不阻塞主流程
      logger.warn('操作失败', { error: err instanceof Error ? err.message : String(err) })
      const errorMsg = err instanceof Error ? err.message : String(err)
      errors.push({ hook: 'executor', error: errorMsg })

      // 超时或执行失败，决策为 none（不干预）
      baseDecision = { action: 'none' }

      // 记录超时决策
      decisions.push({
        hook: 'executor',
        decision: 'none',
        reason: `钩子执行异常（非致命）: ${errorMsg}`,
        duration: Date.now() - startTime,
        timedOut: errorMsg.includes('超时'),
        error: errorMsg,
      })
    }

    // 3. 解析权限 — 钩子不能绕过权限系统
    const permissionDecision = this.resolvePermission(
      baseDecision,
      skillContext,
      hookContext,
    )

    // 4. 标准化副作用 — 验证输入修改
    const validatedDecision = this.normalizeEffects(
      baseDecision,
      hookContext,
      skillContext,
    )

    // 6. 测量执行时间
    const totalDuration = Date.now() - startTime
    const displayThresholdMs = this.config.displayThresholdMs ?? DEFAULT_CONFIG.displayThresholdMs
    const slowPhaseThresholdMs = this.config.slowPhaseThresholdMs ?? DEFAULT_CONFIG.slowPhaseThresholdMs

    // 记录慢阶段
    if (totalDuration > slowPhaseThresholdMs) {
      decisions.push({
        hook: 'governance:timing',
        decision: 'none',
        reason: `钩子阶段执行缓慢（${totalDuration}ms > ${slowPhaseThresholdMs}ms）`,
        duration: totalDuration,
        timedOut: totalDuration > hookTimeoutMs,
      })
    } else if (totalDuration > displayThresholdMs) {
      decisions.push({
        hook: 'governance:timing',
        decision: 'none',
        reason: `钩子执行耗时 ${totalDuration}ms（超过显示阈值 ${displayThresholdMs}ms）`,
        duration: totalDuration,
        timedOut: false,
      })
    }

    // 确定最终决策
    const finalDecision = this.computeFinalDecision(
      baseDecision,
      permissionDecision,
      validatedDecision,
    )

    // 将结构化决策转换为字符串形式（向后兼容）
    const finalDecisionAction: HookDecisionSimple = typeof finalDecision === 'string'
      ? finalDecision
      : finalDecision.action === 'continue' ? 'allow' : (finalDecision.action as HookDecisionSimple)

    // 合并权限决策
    const mergedDecision = this.mergeDecisions(
      baseDecision,
      permissionDecision,
      hookContext.toolName,
    )

    return {
      decisions,
      totalDuration,
      errors,
      finalDecision: finalDecisionAction,
      mergedDecision,
      governanceRules: this.loadedRules,
    }
  }

  // ─── 生命周期事件验证 ────────────────────────────────────

  /**
   * 验证生命周期事件是否合法
   *
   * 对应策略: define-events.md
   */
  private isValidLifecycleEvent(event: HookEvent): boolean {
    const validEvents: Set<HookEvent> = new Set([
      'PreToolUse',
      'PostToolUse',
      'Notification',
      'Stop',
      'SubagentStop',
      'SessionStart',
      'SessionEnd',
      'UserPromptSubmit',
      'AgentResponseComplete',
      'ErrorOccurred',
      'ActorPreStop',
      'ActorPostStop',
      'ActorPreStart',
      'PreCompact',
      'PostCompact',
    ])
    return validEvents.has(event)
  }

  // ─── 超时保护执行 ────────────────────────────────────────

  /**
   * 带超时保护的钩子执行
   *
   * 对应策略: measure-time.md
   * 如果钩子执行超过 hookTimeoutMs，自动跳过。
   *
   * P1-16 修复：超时后通过 AbortController 通知底层执行取消，
   * 如果底层不支持取消，至少记录警告日志。
   */
  private async executeWithTimeout(
    event: HookEvent,
    context: HookExecutionContext,
    timeoutMs: number,
  ): Promise<HookDecision> {
    const abortController = new AbortController()
    let timedOut = false

    const timeoutPromise = new Promise<HookDecision>((resolve) => {
      setTimeout(() => {
        timedOut = true
        // 通知底层执行取消
        abortController.abort()
        logger.warn(
          `钩子执行超时 (${timeoutMs}ms)，已发送取消信号。` +
          `事件: ${event}，工具: ${context.toolName ?? 'unknown'}`
        )
        resolve({ action: 'none' })
      }, timeoutMs)
    })

    const executePromise = this.executor.executeHooks(event, context)

    const result = await Promise.race([executePromise, timeoutPromise])

    // 如果底层执行在超时后仍未完成，记录额外警告
    if (timedOut) {
      // 底层 executeHooks 可能仍在运行（当前不支持 AbortSignal），
      // 但我们已通过 Promise.race 返回了超时结果。
      // 未来如果 executeHooks 支持 AbortSignal，可传入 abortController.signal
      // 以实现真正的取消。
      void executePromise.catch(() => {
        // 忽略底层执行被中断后的错误
      })
    }

    return result
  }

  // ─── 权限解析 ────────────────────────────────────────────

  /**
   * 解析钩子权限
   *
   * 对应策略: resolve-permission.md
   * 核心不变量：钩子 allow 不绕过 settings.json 的 deny/ask 规则。
   *
   * 决策流程：
   * 1. hook allow → 检查是否有 deny 规则覆盖
   * 2. hook deny → 直接返回拒绝
   * 3. hook ask 或无决策 → 正常权限流程
   */
  private resolvePermission(
    hookDecision: HookDecision,
    skillContext: SkillContext,
    hookContext: HookExecutionContext,
  ): PermissionDecision {
    const settingsDeny = this.config.settingsDeny ?? new Set()
    const toolName = hookContext.toolName ?? ''

    // settings.json 的 deny 是最高优先级
    if (settingsDeny.has(toolName)) {
      return 'deny'
    }

    // 从上下文中获取权限决策
    const contextPermission = skillContext.params.permissionDecision as PermissionDecision | undefined

    switch (hookDecision.action) {
      case 'deny':
        // hook deny 优先于 permission allow
        return 'deny'

      case 'allow':
        // hook allow 不能绕过 permission deny
        if (contextPermission === 'deny') {
          return 'deny'
        }
        // hook allow 不能绕过 permission ask
        if (contextPermission === 'confirm') {
          return 'confirm'
        }
        return 'allow'

      case 'modify':
        // modify 视为需要确认
        return 'confirm'

      case 'continue':
        // continue 视为需要确认
        return 'confirm'

      case 'none':
      default:
        // 无决策时使用上下文权限
        return contextPermission ?? 'confirm'
    }
  }

  // ─── 副作用标准化 ────────────────────────────────────────

  /**
   * 标准化钩子副作用
   *
   * 对应策略: normalize-effects.md
   * 验证钩子修改的工具输入是否合法。
   *
   * 副作用通道：
   * 1. 消息通道 — 进度消息、附件消息
   * 2. 阻塞通道 — 阻塞错误转为 deny
   * 3. 继续控制通道 — preventContinuation
   * 4. MCP 输出通道 — 仅 MCP 工具允许
   */
  private normalizeEffects(
    hookDecision: HookDecision,
    hookContext: HookExecutionContext,
    _skillContext: SkillContext,
  ): HookDecision {
    // 如果钩子尝试修改工具输入，验证修改后的输入
    if (hookDecision.action === 'modify' && hookContext.toolInput) {
      const validator = this.config.inputValidator ?? this.defaultInputValidator
      if (!validator(hookContext.toolInput)) {
        // 修改后的输入不合法，降级为 none（不干预）
        return { action: 'none' }
      }
    }

    return hookDecision
  }

  /**
   * 默认输入验证器
   *
   * 基本验证规则：
   * - 输入必须是对象
   * - 输入不能为空
   */
  private defaultInputValidator(input: Record<string, unknown>): boolean {
    if (!input || typeof input !== 'object') {
      return false
    }
    // 不允许修改为空对象
    if (Object.keys(input).length === 0) {
      return false
    }
    return true
  }

  // ─── 决策合并 ────────────────────────────────────────────

  /**
   * 计算最终决策
   *
   * 综合考虑钩子决策、权限决策和副作用验证结果。
   * 优先级：deny > allow > modify > none
   */
  private computeFinalDecision(
    _hookDecision: HookDecision,
    permissionDecision: PermissionDecision,
    validatedDecision: HookDecision,
  ): HookDecision {
    // 如果权限决策为 deny，最终决策为 deny
    if (permissionDecision === 'deny') {
      return { action: 'deny', reason: 'Permission denied' }
    }

    // 使用验证后的钩子决策
    return validatedDecision
  }

  /**
   * 合并钩子决策与权限决策
   *
   * 对应策略: resolve-permission.md
   * 安全不变式优先级：
   * 1. settings.json 的 deny 是最高优先级
   * 2. Permission Skill 的 deny 优先于 Hook 的 allow
   * 3. Hook 的 deny 优先于 Permission 的 allow
   * 4. 双方都 allow 才最终 allow
   * 5. 任一方 confirm/modify 则最终 confirm
   * 6. 默认拒绝
   */
  private mergeDecisions(
    hookDecision: HookDecision,
    permissionDecision: PermissionDecision,
    toolName?: string,
  ): MergedDecision {
    return this.executor.mergeDecisions(
      hookDecision,
      permissionDecision,
      this.config.settingsDeny ?? new Set(),
      toolName ?? '',
    )
  }

  // ─── 公共 API ────────────────────────────────────────────

  /**
   * 执行指定事件的钩子（带治理控制）
   *
   * 供外部直接调用的便捷方法。
   *
   * @param event - 生命周期事件
   * @param context - 钩子执行上下文
   * @returns 治理层输出
   */
  async executeGovernedHooks(
    event: HookEvent,
    context: HookExecutionContext,
  ): Promise<HookGovernanceOutput> {
    const skillContext: SkillContext = {
      messages: [],
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      modelConfig: { model: '', maxTokens: 0 },
      tools: [],
      workingDirectory: context.workingDirectory,
      sessionId: context.sessionId,
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: {
        hookEvent: event,
        hookContext: context,
      },
    }

    const result = await this.execute(skillContext)

    if (result.success && result.output) {
      return result.output as HookGovernanceOutput
    }

    // 执行失败时返回空输出
    return {
      decisions: [],
      totalDuration: result.duration,
      errors: result.error ? [{ hook: 'governance', error: result.error.message }] : [],
      finalDecision: 'none',
      governanceRules: this.loadedRules,
    }
  }

  /**
   * 获取底层 HookExecutor（供高级场景使用）
   */
  getHookExecutor(): HookExecutor {
    return this.executor
  }

  /**
   * 获取已加载的治理规则
   */
  getGovernanceRules(): Array<{ name: string; logic: string; source: string }> {
    return [...this.loadedRules]
  }

  /**
   * 获取执行日志
   */
  getExecutionLogs() {
    return this.executor.getExecutionLogs()
  }

  // ─── 辅助方法 ────────────────────────────────────────────

  /**
   * 构建成功结果
   */
  private buildResult(startTime: number, output: HookGovernanceOutput): SkillResult {
    return {
      skillId: this.id,
      success: true,
      output,
      duration: Date.now() - startTime,
    }
  }
}