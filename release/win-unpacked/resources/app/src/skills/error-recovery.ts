/**
 * Error Recovery Skill — 错误恢复策略
 *
 * 处理 Agent Loop 执行过程中的各类错误，
 * 决定是否重试、回退或报告给用户。
 *
 * 错误类型与恢复策略映射：
 * - prompt-too-long → compress-and-retry
 * - max-output-tokens → continue-with-more-tokens
 * - rate-limit → retry-with-backoff
 * - tool-failed → retry-serially
 * - stream-timeout → fallback-non-streaming
 *
 * @module skills/error-recovery
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'

/** 恢复策略类型 */
export type RecoveryStrategy =
  | 'compress-and-retry'
  | 'continue-with-more-tokens'
  | 'retry-with-backoff'
  | 'retry-serially'
  | 'fallback-non-streaming'
  | 'escalate-to-user'
  | 'skip-and-continue'
  | 'degrade-and-continue'
  | 'abort'

/** P1-7 修复：错误类型分类 */
type ErrorCategory = 'transient' | 'resource' | 'permission' | 'data' | 'system' | 'unknown'

/** P1-13 修复：错误严重度分级 */
type ErrorSeverity = 'low' | 'medium' | 'high'

/** P1-13 修复：严重度分级规则 — 错误类别 → 默认严重度 */
const CATEGORY_SEVERITY: Record<ErrorCategory, ErrorSeverity> = {
  transient: 'low',     // 瞬态错误（网络超时等）可跳过
  resource: 'medium',   // 资源错误（内存不足等）需记录
  permission: 'high',   // 权限错误必须通知用户
  data: 'medium',       // 数据错误需记录
  system: 'high',       // 系统错误必须通知用户
  unknown: 'high',      // 未知错误必须通知用户
}

/** 恢复计划 */
interface RecoveryPlan {
  /** 恢复策略 */
  strategy: RecoveryStrategy
  /** 策略参数 */
  params: Record<string, unknown>
  /** 是否可自动执行 */
  automatic: boolean
  /** 重试延迟（毫秒） */
  retryDelay?: number
  /** 最大重试次数 */
  maxRetries?: number
  /** 描述 */
  description: string
  /** P1-13 修复：错误严重度 */
  severity: ErrorSeverity
}

/** 错误恢复输出 */
interface ErrorRecoveryOutput {
  /** 原始错误 */
  error: SkillError
  /** 恢复计划 */
  recoveryPlan: RecoveryPlan
  /** 是否已自动恢复 */
  recovered: boolean
  /** 恢复后的消息（如果有） */
  recoveryMessages?: unknown[]
  /** 是否需要手动恢复（无回调时为 true） */
  needsManualRecovery?: boolean
  /** P1-13 修复：错误严重度 */
  severity: ErrorSeverity
  /** P1-13 修复：是否需要通知用户（高严重度错误） */
  needsUserNotification?: boolean
  /** P1-13 修复：用户通知消息 */
  userNotification?: string
}

/** 恢复回调集合 — 允许调用方注入实际的恢复操作 */
export interface RecoveryCallbacks {
  /** 压缩上下文后重试 */
  onCompressAndRetry?: () => Promise<void>
  /** 带退避的重试（delay 为计算后的实际延迟毫秒数） */
  onRetryWithBackoff?: (delay: number) => Promise<void>
  /** 切换模型（model 为目标模型名称） */
  onSwitchModel?: (model: string) => Promise<void>
  /** 缩小任务范围 */
  onReduceScope?: () => Promise<void>
}

/**
 * Error Recovery Skill 实现
 *
 * 根据错误类型选择合适的恢复策略，
 * 可自动执行的策略会立即执行，需要用户介入的策略会返回恢复计划。
 */
export class ErrorRecoverySkill implements StrategySkill {
  id: SkillId = 'error-recovery'
  version = 1
  description = '处理执行过程中的各类错误，决定是否重试、回退或报告给用户。'
  subResources = [
    'strategies/retry.md',
    'strategies/fallback.md',
    'strategies/escalation.md',
  ]

  /** 最大重试次数 */
  private maxRetries = 3
  /** 初始重试延迟（毫秒） */
  private retryDelay = 1000
  /** 退避倍数 */
  private backoffMultiplier = 2
  /** 恢复回调集合（可选，用于执行实际的恢复操作） */
  private readonly recoveryCallbacks: RecoveryCallbacks

  constructor(recoveryCallbacks?: RecoveryCallbacks) {
    this.recoveryCallbacks = recoveryCallbacks ?? {}
  }

  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    this.loadParams(context.params)

    // 从上下文参数中获取错误信息
    const error = context.params.error as SkillError | undefined
    if (!error) {
      return {
        skillId: this.id,
        success: false,
        output: { error: null, recoveryPlan: null, recovered: false },
        duration: Date.now() - startTime,
        error: {
          code: 'NO_ERROR_PROVIDED',
          message: '未提供错误信息，无法执行错误恢复',
          recoverable: false,
        },
      }
    }

    // 根据错误类型选择恢复策略
    const recoveryPlan = this.classifyAndPlan(error)

    // 尝试自动恢复
    const recoveryResult = await this.attemptRecovery(error, recoveryPlan, context)

    // P1-13 修复：根据严重度决定是否需要通知用户
    const needsUserNotification = recoveryPlan.severity === 'high' && !recoveryResult.recovered
    let userNotification: string | undefined
    if (needsUserNotification) {
      userNotification = `[错误恢复] 严重错误（${error.code}）：${error.message}。恢复策略：${recoveryPlan.description}。此错误需要用户关注。`
    }

    const output: ErrorRecoveryOutput = {
      error,
      recoveryPlan,
      recovered: recoveryResult.recovered,
      recoveryMessages: recoveryResult.messages,
      needsManualRecovery: recoveryResult.needsManualRecovery,
      severity: recoveryPlan.severity,
      needsUserNotification,
      userNotification,
    }

    return {
      skillId: this.id,
      success: recoveryResult.recovered,
      output,
      duration: Date.now() - startTime,
      error: recoveryResult.recovered ? undefined : error,
    }
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    if (typeof params.maxRetries === 'number') {
      this.maxRetries = params.maxRetries
    }
    if (typeof params.retryDelay === 'number') {
      this.retryDelay = params.retryDelay
    }
    if (typeof params.backoffMultiplier === 'number') {
      this.backoffMultiplier = params.backoffMultiplier
    }
  }

  /**
   * 根据错误类型分类并制定恢复计划
   *
   * P1-7 修复：增强恢复策略选择逻辑，根据错误类型选择不同恢复策略：
   * - 瞬态错误（网络/速率限制）→ 重试
   * - 资源错误（token 超限/上下文过长）→ 降级
   * - 权限错误 → 上报用户
   * - 数据错误（工具失败）→ 跳过或串行重试
   * - 系统错误（不可恢复）→ 中止
   * - 未知错误 → 根据可恢复性选择跳过或上报
   *
   * P1-13 修复：每个恢复计划包含严重度分级，决定是否需要通知用户。
   */
  private classifyAndPlan(error: SkillError): RecoveryPlan {
    // P1-7 修复：先对错误进行分类
    const category = this.classifyError(error)

    // P1-13 修复：根据错误分类确定严重度
    const severity = this.determineSeverity(error, category)

    const errorCode = error.code.toLowerCase()
    const errorMessage = error.message.toLowerCase()

    // prompt-too-long → 压缩后重试（资源错误 → 降级）
    if (
      errorCode.includes('prompt-too-long') ||
      errorCode.includes('context_length_exceeded') ||
      errorMessage.includes('prompt is too long') ||
      errorMessage.includes('context length exceeded')
    ) {
      return {
        strategy: 'compress-and-retry',
        params: { compressionLevel: 'auto-compact' },
        automatic: true,
        maxRetries: this.maxRetries,
        description: '上下文超出限制，压缩后重试',
        severity,
      }
    }

    // max-output-tokens → 继续生成（资源错误 → 降级）
    if (
      errorCode.includes('max-output-tokens') ||
      errorCode.includes('max_tokens') ||
      errorMessage.includes('maximum output') ||
      errorMessage.includes('output length')
    ) {
      return {
        strategy: 'continue-with-more-tokens',
        params: { increaseBy: 4096 },
        automatic: true,
        description: '输出达到最大 token 数，继续生成剩余内容',
        severity,
      }
    }

    // rate-limit → 退避重试（瞬态错误 → 重试）
    if (
      errorCode.includes('rate') ||
      errorCode.includes('429') ||
      errorCode.includes('rate_limit') ||
      errorMessage.includes('rate limit') ||
      errorMessage.includes('too many requests')
    ) {
      return {
        strategy: 'retry-with-backoff',
        params: {
          initialDelay: this.retryDelay,
          backoffMultiplier: this.backoffMultiplier,
        },
        automatic: true,
        retryDelay: this.retryDelay,
        maxRetries: this.maxRetries,
        description: '触发速率限制，使用指数退避重试',
        severity,
      }
    }

    // tool-failed → 串行重试（数据错误 → 跳过或串行重试）
    if (
      errorCode.includes('tool-failed') ||
      errorCode.includes('tool_execution_error') ||
      errorMessage.includes('tool failed') ||
      errorMessage.includes('tool execution')
    ) {
      return {
        strategy: 'retry-serially',
        params: { disableConcurrency: true },
        automatic: true,
        maxRetries: 1,
        description: '工具执行失败，串行重试（禁用并发）',
        severity,
      }
    }

    // stream-timeout → 降级为非流式（瞬态错误 → 降级）
    if (
      errorCode.includes('stream-timeout') ||
      errorCode.includes('stream_error') ||
      errorMessage.includes('stream timeout') ||
      errorMessage.includes('stream error')
    ) {
      return {
        strategy: 'fallback-non-streaming',
        params: { streaming: false },
        automatic: true,
        description: '流式传输超时，降级为非流式请求',
        severity,
      }
    }

    // 权限拒绝 → 上报用户（权限错误 → 上报）
    if (
      errorCode.includes('permission_denied') ||
      errorCode.includes('forbidden') ||
      errorMessage.includes('permission denied')
    ) {
      return {
        strategy: 'escalate-to-user',
        params: { reason: error.message },
        automatic: false,
        description: '权限被拒绝，需要用户确认',
        severity,
      }
    }

    // P1-7 修复：根据错误分类选择恢复策略
    switch (category) {
      case 'transient':
        // 瞬态错误（网络超时、连接重置等）→ 重试
        return {
          strategy: 'retry-with-backoff',
          params: {
            initialDelay: this.retryDelay,
            backoffMultiplier: this.backoffMultiplier,
          },
          automatic: true,
          retryDelay: this.retryDelay,
          maxRetries: this.maxRetries,
          description: `瞬态错误（${error.code}），使用指数退避重试`,
          severity,
        }

      case 'resource':
        // 资源错误（内存不足、连接池耗尽等）→ 降级
        return {
          strategy: 'degrade-and-continue',
          params: { originalError: error.code },
          automatic: true,
          description: `资源错误（${error.code}），降级处理`,
          severity,
        }

      case 'data':
        // 数据错误（格式错误、解析失败等）→ 跳过
        return {
          strategy: 'skip-and-continue',
          params: { reason: error.message },
          automatic: true,
          description: `数据错误（${error.code}），跳过当前操作继续执行`,
          severity,
        }

      case 'system':
        // 系统错误（不可恢复）→ 中止
        return {
          strategy: 'abort',
          params: { reason: error.message },
          automatic: false,
          description: `系统错误（${error.code}），中止执行`,
          severity,
        }

      case 'permission':
        // 权限错误 → 上报用户
        return {
          strategy: 'escalate-to-user',
          params: { reason: error.message },
          automatic: false,
          description: `权限错误（${error.code}），需要用户确认`,
          severity,
        }

      case 'unknown':
      default:
        // 不可恢复错误 → 中止
        if (!error.recoverable) {
          return {
            strategy: 'abort',
            params: { reason: error.message },
            automatic: false,
            description: '不可恢复的错误，中止执行',
            severity,
          }
        }

        // 可恢复的未知错误 → 上报用户
        return {
          strategy: 'escalate-to-user',
          params: { reason: error.message },
          automatic: false,
          description: '未知错误类型，上报用户处理',
          severity,
        }
    }
  }

  /**
   * P1-13 修复：确定错误严重度
   *
   * 根据错误分类和错误特征确定严重度：
   * - low：可安全跳过的瞬态错误
   * - medium：需要记录但不阻塞的资源和数据错误
   * - high：必须通知用户的权限和系统错误
   */
  private determineSeverity(error: SkillError, category: ErrorCategory): ErrorSeverity {
    // 默认按分类确定严重度
    let severity = CATEGORY_SEVERITY[category]

    // 特殊情况：不可恢复的错误始终为高严重度
    if (!error.recoverable) {
      severity = 'high'
    }

    // 特殊情况：致命错误码提升严重度
    const code = error.code.toLowerCase()
    if (code.includes('fatal') || code.includes('critical') || code.includes('panic')) {
      severity = 'high'
    }

    return severity
  }

  /**
   * P1-7 修复：对错误进行分类
   *
   * 根据错误码和错误消息的特征，将错误分为以下类别：
   * - transient：瞬态错误（网络超时、连接重置、速率限制等）
   * - resource：资源错误（内存不足、连接池耗尽、上下文超限等）
   * - permission：权限错误（权限拒绝、禁止访问等）
   * - data：数据错误（格式错误、解析失败、工具执行失败等）
   * - system：系统错误（不可恢复的内部错误）
   * - unknown：无法分类的错误
   */
  private classifyError(error: SkillError): ErrorCategory {
    const code = error.code.toLowerCase()
    const message = error.message.toLowerCase()

    // 瞬态错误
    if (
      code.includes('timeout') ||
      code.includes('econnreset') ||
      code.includes('econnrefused') ||
      code.includes('enotfound') ||
      code.includes('etimedout') ||
      code.includes('socket_hang_up') ||
      code.includes('network') ||
      message.includes('timeout') ||
      message.includes('connection reset') ||
      message.includes('network error') ||
      message.includes('temporary failure')
    ) {
      return 'transient'
    }

    // 资源错误
    if (
      code.includes('enomem') ||
      code.includes('resource') ||
      code.includes('memory') ||
      code.includes('pool') ||
      code.includes('capacity') ||
      code.includes('limit_exceeded') ||
      message.includes('out of memory') ||
      message.includes('resource exhausted') ||
      message.includes('connection pool')
    ) {
      return 'resource'
    }

    // 权限错误
    if (
      code.includes('permission') ||
      code.includes('forbidden') ||
      code.includes('unauthorized') ||
      code.includes('access_denied') ||
      code.includes('auth') ||
      message.includes('permission') ||
      message.includes('forbidden') ||
      message.includes('unauthorized')
    ) {
      return 'permission'
    }

    // 数据错误
    if (
      code.includes('invalid') ||
      code.includes('parse') ||
      code.includes('syntax') ||
      code.includes('format') ||
      code.includes('schema') ||
      code.includes('type_error') ||
      code.includes('validation') ||
      message.includes('invalid') ||
      message.includes('parse error') ||
      message.includes('syntax error')
    ) {
      return 'data'
    }

    // 系统错误
    if (
      code.includes('fatal') ||
      code.includes('critical') ||
      code.includes('internal') ||
      code.includes('panic') ||
      message.includes('fatal') ||
      message.includes('critical') ||
      message.includes('internal error')
    ) {
      return 'system'
    }

    return 'unknown'
  }

  /**
   * 尝试自动恢复
   *
   * 对于可自动执行的恢复策略，尝试执行恢复操作。
   * 如果有对应的 recoveryCallback，调用回调执行实际操作；
   * 如果没有回调，返回 needsManualRecovery: true 标记，由调用方决定如何处理。
   *
   * 返回恢复结果和可能的恢复消息。
   */
  private async attemptRecovery(
    _error: SkillError,
    plan: RecoveryPlan,
    context: SkillContext,
  ): Promise<{ recovered: boolean; messages?: unknown[]; needsManualRecovery?: boolean }> {
    // 不可自动执行的策略，直接返回
    if (!plan.automatic) {
      return { recovered: false }
    }

    // 获取当前重试次数
    const retryCount = (context.params.retryCount as number) ?? 0
    const maxRetries = plan.maxRetries ?? this.maxRetries

    // 超过最大重试次数
    if (retryCount >= maxRetries) {
      return { recovered: false }
    }

    switch (plan.strategy) {
      case 'compress-and-retry': {
        // 如果有回调，执行实际的压缩操作
        if (this.recoveryCallbacks.onCompressAndRetry) {
          await this.recoveryCallbacks.onCompressAndRetry()
          return {
            recovered: true,
            messages: [{
              type: 'system',
              content: `错误恢复：${plan.description}，已压缩上下文并重试（第 ${retryCount + 1} 次）`,
            }],
          }
        }
        // 无回调，降级为仅返回消息，标记需要手动恢复
        return {
          recovered: false,
          needsManualRecovery: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，需要手动压缩上下文并重试（第 ${retryCount + 1} 次）`,
          }],
        }
      }

      case 'continue-with-more-tokens': {
        // 继续生成：如果有回调，执行实际操作
        if (this.recoveryCallbacks.onSwitchModel) {
          // continue-with-more-tokens 可以通过切换模型来获取更多 token
          // 但通常由 AgentLoop 直接增加 maxTokens，这里不做强制回调
        }
        // 无特定回调，降级为仅返回消息
        const increaseBy = (plan.params.increaseBy as number) ?? 4096
        return {
          recovered: false,
          needsManualRecovery: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，需要增加 ${increaseBy} tokens`,
          }],
        }
      }

      case 'retry-with-backoff': {
        // 退避重试：计算延迟时间
        const delay = plan.retryDelay ?? this.retryDelay
        const backoff = (plan.params.backoffMultiplier as number) ?? this.backoffMultiplier
        const actualDelay = delay * Math.pow(backoff, retryCount)

        // 如果有回调，执行实际的退避重试
        if (this.recoveryCallbacks.onRetryWithBackoff) {
          await this.recoveryCallbacks.onRetryWithBackoff(actualDelay)
          return {
            recovered: true,
            messages: [{
              type: 'system',
              content: `错误恢复：${plan.description}，已等待 ${actualDelay}ms 后重试（第 ${retryCount + 1} 次）`,
            }],
          }
        }
        // 无回调，降级为仅返回消息
        return {
          recovered: false,
          needsManualRecovery: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，需要等待 ${actualDelay}ms 后重试（第 ${retryCount + 1} 次）`,
          }],
        }
      }

      case 'retry-serially': {
        // 串行重试：如果有回调，执行实际操作
        if (this.recoveryCallbacks.onReduceScope) {
          // retry-serially 可以通过缩小范围来避免并发问题
          await this.recoveryCallbacks.onReduceScope()
          return {
            recovered: true,
            messages: [{
              type: 'system',
              content: `错误恢复：${plan.description}，已缩小范围并禁用并发重试`,
            }],
          }
        }
        // 无回调，降级为仅返回消息
        return {
          recovered: false,
          needsManualRecovery: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，需要手动禁用并发重试`,
          }],
        }
      }

      case 'fallback-non-streaming': {
        // 降级为非流式：如果有回调，执行实际操作
        if (this.recoveryCallbacks.onSwitchModel) {
          // fallback-non-streaming 可以通过切换模型来使用非流式模式
          await this.recoveryCallbacks.onSwitchModel('non-streaming')
          return {
            recovered: true,
            messages: [{
              type: 'system',
              content: `错误恢复：${plan.description}，已切换为非流式模式`,
            }],
          }
        }
        // 无回调，降级为仅返回消息
        return {
          recovered: false,
          needsManualRecovery: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，需要手动切换为非流式模式`,
          }],
        }
      }

      // P1-7 修复：新增 degrade-and-continue 策略 — 降级处理并继续
      case 'degrade-and-continue': {
        // P1-13 修复：降级处理始终记录日志
        console.warn(
          `[ErrorRecovery] 降级处理：${plan.description}（严重度: ${plan.severity}）`
        )
        // 如果有缩小范围的回调，执行降级
        if (this.recoveryCallbacks.onReduceScope) {
          await this.recoveryCallbacks.onReduceScope()
          return {
            recovered: true,
            messages: [{
              type: 'system',
              content: `错误恢复：${plan.description}，已缩小范围并降级处理`,
            }],
          }
        }
        // 无回调，标记需要手动降级
        return {
          recovered: false,
          needsManualRecovery: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，需要手动降级处理`,
          }],
        }
      }

      // P1-7 修复：新增 skip-and-continue 策略 — 跳过当前操作继续执行
      case 'skip-and-continue': {
        // P1-13 修复：跳过操作时根据严重度决定是否记录日志和通知用户
        // 低严重度：静默跳过（瞬态错误，如网络抖动）
        // 中严重度：记录日志后跳过（数据错误，如格式错误）
        // 高严重度：记录日志并通知用户（不应出现，因为高严重度会走其他策略）
        if (plan.severity === 'medium' || plan.severity === 'high') {
          console.warn(
            `[ErrorRecovery] 跳过操作：${plan.description}（严重度: ${plan.severity}）`
          )
        }
        // 跳过当前操作，标记为已恢复（跳过本身不需要回调）
        return {
          recovered: true,
          messages: [{
            type: 'system',
            content: `错误恢复：${plan.description}，已跳过当前操作`,
          }],
        }
      }

      default:
        return { recovered: false }
    }
  }
}
