/**
 * ActorOutcome + Deferred — 结构化 Actor 执行结果与异步模式
 *
 * ActorOutcome 提供结构化的 Actor 执行结果，包含完成状态、输出文本、
 * 结构化数据、执行统计和错误信息。
 *
 * Deferred<T> 提供异步结果容器，支持：
 * - resolve/reject 一次性解决
 * - await 带超时的等待
 * - isSettled 状态查询
 * - value 同步获取已解决的值
 *
 * 设计参考：MiMo Code 的 Effect.Deferred 模式，
 * 简化为纯 Promise 实现，不依赖 Effect 生态。
 *
 * @module tools/actor-outcome
 */

// ─── ActorOutcome ──────────────────────────────────────────────────────────

/** Actor 完成状态 */
export type ActorCompletionStatus = 'success' | 'failure' | 'cancelled'

/** 结构化的 Actor 执行结果 */
export interface ActorOutcome {
  /** 完成状态 */
  status: ActorCompletionStatus
  /** 最终输出文本 */
  finalText: string
  /** 结构化数据（如 JSON 解析后的对象） */
  structured?: unknown
  /** A11: 结构化输出字段（标准化的结构化结果） */
  structuredOutput?: ActorStructuredOutput
  /** 报告的状态（如 Agent 自报的完成/部分完成） */
  reportedStatus?: string
  /** 执行统计 */
  stats: {
    /** 迭代次数 */
    iterations: number
    /** 输入 token 数 */
    tokensInput: number
    /** 输出 token 数 */
    tokensOutput: number
    /** 执行时长（毫秒） */
    durationMs: number
    /** 工具调用次数 */
    toolCalls: number
  }
  /** 错误信息（status=failure 时） */
  error?: string
}

/** A11: 标准化的结构化输出 */
export interface ActorStructuredOutput {
  /** 输出类型 */
  type: 'task_result' | 'plan' | 'verification' | 'exploration' | 'custom'
  /** 任务 ID */
  taskId?: string
  /** 状态摘要 */
  summary: string
  /** 输出文件路径 */
  outputFile?: string
  /** 结构化数据 */
  data?: unknown
  /** A11: XML 格式的 task_notification */
  taskNotificationXml?: string
}

/** ActorOutcome 构建器选项 */
export interface ActorOutcomeOptions {
  /** 完成状态 */
  status: ActorCompletionStatus
  /** 最终输出文本 */
  finalText: string
  /** 结构化数据 */
  structured?: unknown
  /** A11: 结构化输出字段 */
  structuredOutput?: ActorStructuredOutput
  /** 报告的状态 */
  reportedStatus?: string
  /** 迭代次数 */
  iterations: number
  /** 输入 token 数 */
  tokensInput: number
  /** 输出 token 数 */
  tokensOutput: number
  /** 执行时长（毫秒） */
  durationMs: number
  /** 工具调用次数 */
  toolCalls: number
  /** 错误信息 */
  error?: string
}

/**
 * 创建 ActorOutcome
 *
 * 工厂函数，从执行结果构建结构化的 ActorOutcome。
 *
 * @param options - 构建选项
 * @returns ActorOutcome 实例
 */
export function createActorOutcome(options: ActorOutcomeOptions): ActorOutcome {
  return {
    status: options.status,
    finalText: options.finalText,
    structured: options.structured,
    structuredOutput: options.structuredOutput,
    reportedStatus: options.reportedStatus,
    stats: {
      iterations: options.iterations,
      tokensInput: options.tokensInput,
      tokensOutput: options.tokensOutput,
      durationMs: options.durationMs,
      toolCalls: options.toolCalls,
    },
    error: options.error,
  }
}

/**
 * 从 SubAgentResult 创建 ActorOutcome
 *
 * 将 SubAgentRunner 的执行结果转换为结构化的 ActorOutcome。
 *
 * @param result - SubAgentRunner 执行结果
 * @param startTime - 执行开始时间戳
 * @returns ActorOutcome 实例
 */
export function createOutcomeFromSubAgentResult(
  result: {
    output: string
    success: boolean
    iterations: number
    tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number }
    cancelled?: boolean
    timedOut?: boolean
  },
  startTime: number,
): ActorOutcome {
  const durationMs = Date.now() - startTime

  if (result.cancelled) {
    return createActorOutcome({
      status: 'cancelled',
      finalText: result.output,
      iterations: result.iterations,
      tokensInput: result.tokenUsage.promptTokens,
      tokensOutput: result.tokenUsage.completionTokens,
      durationMs,
      toolCalls: 0,
    })
  }

  if (result.timedOut) {
    return createActorOutcome({
      status: 'failure',
      finalText: result.output,
      error: '执行超时',
      iterations: result.iterations,
      tokensInput: result.tokenUsage.promptTokens,
      tokensOutput: result.tokenUsage.completionTokens,
      durationMs,
      toolCalls: 0,
    })
  }

  if (!result.success) {
    return createActorOutcome({
      status: 'failure',
      finalText: result.output,
      error: result.output,
      iterations: result.iterations,
      tokensInput: result.tokenUsage.promptTokens,
      tokensOutput: result.tokenUsage.completionTokens,
      durationMs,
      toolCalls: 0,
    })
  }

  // 成功：尝试解析结构化数据
  let structured: unknown
  try {
    structured = JSON.parse(result.output)
  } catch {
    structured = undefined
  }

  return createActorOutcome({
    status: 'success',
    finalText: result.output,
    structured,
    iterations: result.iterations,
    tokensInput: result.tokenUsage.promptTokens,
    tokensOutput: result.tokenUsage.completionTokens,
    durationMs,
    toolCalls: 0,
  })
}

// ─── Deferred ──────────────────────────────────────────────────────────────

/** Deferred 已解决的错误类型 */
export class DeferredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DeferredError'
  }
}

/** Deferred 已拒绝的错误类型 */
export class DeferredRejectedError extends DeferredError {
  /** 原始拒绝原因 */
  readonly reason: Error

  constructor(reason: Error) {
    super(`Deferred 已被拒绝: ${reason.message}`)
    this.name = 'DeferredRejectedError'
    this.reason = reason
  }
}

/** Deferred 超时错误类型 */
export class DeferredTimeoutError extends DeferredError {
  /** 超时时间（毫秒） */
  readonly timeoutMs: number

  constructor(timeoutMs: number) {
    super(`Deferred 等待超时（${timeoutMs}ms）`)
    this.name = 'DeferredTimeoutError'
    this.timeoutMs = timeoutMs
  }
}

/**
 * Deferred — 异步结果容器
 *
 * 提供一次性的 resolve/reject 语义，支持带超时的等待。
 * 类似于 Promise 的控制反转：外部代码可以决定何时 resolve/reject，
 * 而消费者可以 await 结果。
 *
 * 使用示例：
 * ```typescript
 * const deferred = new Deferred<ActorOutcome>()
 *
 * // 生产者：在适当时候解决
 * deferred.resolve(outcome)
 *
 * // 消费者：等待结果
 * const result = await deferred.await(10_000)
 * ```
 */
export class Deferred<T> {
  /** 内部 resolve 回调 */
  private _resolve!: (value: T) => void
  /** 内部 reject 回调 */
  private _reject!: (error: Error) => void
  /** 是否已解决 */
  private _settled = false
  /** 已解决的值 */
  private _value?: T
  /** 已拒绝的错误 */
  private _error?: Error

  /** 内部 Promise */
  readonly promise: Promise<T>

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this._resolve = resolve
      this._reject = reject
    })

    // 防止未处理的 rejection 警告
    this.promise.catch(() => {
      // 静默处理，await 会捕获
    })
  }

  /** 是否已解决（resolved 或 rejected） */
  get isSettled(): boolean {
    return this._settled
  }

  /** 获取当前值（如已解决），未解决返回 undefined */
  get value(): T | undefined {
    return this._value
  }

  /** 获取拒绝原因（如已拒绝），未拒绝返回 undefined */
  get error(): Error | undefined {
    return this._error
  }

  /**
   * 解决 Deferred
   *
   * 只能调用一次，后续调用无效（幂等）。
   *
   * @param value - 解决值
   */
  resolve(value: T): void {
    if (this._settled) {
      return
    }
    this._settled = true
    this._value = value
    this._resolve(value)
  }

  /**
   * 拒绝 Deferred
   *
   * 只能调用一次，后续调用无效（幂等）。
   *
   * @param error - 拒绝原因
   */
  reject(error: Error): void {
    if (this._settled) {
      return
    }
    this._settled = true
    this._error = error
    this._reject(error)
  }

  /**
   * 等待结果（带超时）
   *
   * 如果 Deferred 已解决，立即返回值。
   * 如果已拒绝，抛出 DeferredRejectedError。
   * 如果超时，抛出 DeferredTimeoutError。
   *
   * @param timeoutMs - 超时时间（毫秒），默认 600000（10 分钟）
   * @returns 解决的值
   * @throws DeferredRejectedError 如果已拒绝
   * @throws DeferredTimeoutError 如果超时
   */
  async await(timeoutMs?: number): Promise<T> {
    const timeout = timeoutMs ?? 600_000

    // 已解决
    if (this._settled) {
      if (this._error) {
        throw new DeferredRejectedError(this._error)
      }
      return this._value as T
    }

    // 等待解决或超时
    const result = await Promise.race([
      this.promise.then(value => ({ type: 'resolved' as const, value })),
      new Promise<{ type: 'timeout' }>(resolve =>
        setTimeout(() => resolve({ type: 'timeout' }), timeout),
      ),
    ])

    if (result.type === 'timeout') {
      throw new DeferredTimeoutError(timeout)
    }

    return result.value
  }
}