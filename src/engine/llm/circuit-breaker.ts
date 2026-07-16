/**
 * LLM 熔断器
 *
 * P3-9 修复：添加简单熔断器保护 LLM 调用。
 *
 * 熔断器状态机：
 * - CLOSED（关闭）：正常状态，允许所有请求通过
 * - OPEN（打开）：熔断状态，拒绝所有请求
 * - HALF_OPEN（半开）：试探状态，允许一个请求通过，成功则关闭，失败则重新打开
 *
 * 触发条件：连续失败 N 次后熔断
 * 恢复条件：冷却期后进入半开状态，试探成功则关闭
 *
 * @module engine/llm/circuit-breaker
 */

import { createLogger } from '../../utils/logger.js'

const logger = createLogger('CircuitBreaker')

/** 熔断器状态 */
export type CircuitState = 'closed' | 'open' | 'half-open'

/** 熔断器状态变更事件 */
export interface CircuitStateChangeEvent {
  /** 变更前的状态 */
  previousState: CircuitState
  /** 变更后的状态 */
  newState: CircuitState
  /** 所属 Provider */
  provider: string
  /** 连续失败次数 */
  consecutiveFailures: number
  /** 时间戳 */
  timestamp: number
}

/** 熔断器状态变更回调 */
export type CircuitStateChangeCallback = (event: CircuitStateChangeEvent) => void

/** 熔断器配置 */
export interface CircuitBreakerConfig {
  /** 连续失败次数阈值，达到后熔断（默认 5） */
  failureThreshold: number
  /** 熔断冷却期（毫秒），冷却期后进入半开状态（默认 30000 = 30秒） */
  resetTimeoutMs: number
  /** 半开状态下允许的试探请求数（默认 1） */
  halfOpenMaxAttempts: number
}

/** 熔断器默认配置 */
const DEFAULT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  resetTimeoutMs: 30000,
  halfOpenMaxAttempts: 1,
}

/**
 * LLM 熔断器
 *
 * 保护 LLM 调用不被连续失败拖垮。
 * 当连续失败次数达到阈值时自动熔断，冷却期后试探恢复。
 *
 * 使用方式：
 * ```typescript
 * const breaker = new CircuitBreaker()
 * if (!breaker.canExecute()) {
 *   throw new Error('LLM 熔断器已打开，请稍后重试')
 * }
 * try {
 *   const result = await llmClient.call(config)
 *   breaker.recordSuccess()
 * } catch (error) {
 *   breaker.recordFailure()
 *   throw error
 * }
 * ```
 */
export class CircuitBreaker {
  private readonly config: CircuitBreakerConfig
  private readonly provider: string
  private readonly onStateChange?: CircuitStateChangeCallback
  private state: CircuitState = 'closed'
  private consecutiveFailures = 0
  private lastFailureTime = 0
  private halfOpenRequestCount = 0

  constructor(config?: Partial<CircuitBreakerConfig>, provider?: string, onStateChange?: CircuitStateChangeCallback) {
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.provider = provider ?? 'unknown'
    this.onStateChange = onStateChange
  }

  /**
   * 触发状态变更通知
   */
  private transitionTo(newState: CircuitState): void {
    const previousState = this.state
    if (previousState === newState) return
    this.state = newState
    if (this.onStateChange) {
      this.onStateChange({
        previousState,
        newState,
        provider: this.provider,
        consecutiveFailures: this.consecutiveFailures,
        timestamp: Date.now(),
      })
    }
  }

  /**
   * 检查是否允许执行请求
   *
   * - CLOSED 状态：始终允许
   * - OPEN 状态：冷却期后切换到 HALF_OPEN，允许试探请求
   * - HALF_OPEN 状态：允许有限数量的试探请求
   *
   * @returns 是否允许执行
   */
  canExecute(): boolean {
    switch (this.state) {
      case 'closed':
        return true

      case 'open': {
        // 检查冷却期是否已过
        const now = Date.now()
        if (now - this.lastFailureTime >= this.config.resetTimeoutMs) {
          // 冷却期已过，切换到半开状态
          this.transitionTo('half-open')
          this.halfOpenRequestCount = 0
          logger.info('熔断器从 OPEN 切换到 HALF_OPEN，开始试探')
          return true
        }
        // 冷却期未过，拒绝请求
        return false
      }

      case 'half-open': {
        // 半开状态：允许有限数量的试探请求
        if (this.halfOpenRequestCount < this.config.halfOpenMaxAttempts) {
          this.halfOpenRequestCount++
          return true
        }
        return false
      }

      default:
        return true
    }
  }

  /**
   * 记录成功调用
   *
   * 成功调用后重置失败计数，关闭熔断器。
   */
  recordSuccess(): void {
    if (this.state === 'half-open') {
      logger.info('熔断器试探成功，从 HALF_OPEN 切换到 CLOSED')
    }
    this.consecutiveFailures = 0
    this.transitionTo('closed')
    this.halfOpenRequestCount = 0
  }

  /**
   * 记录失败调用
   *
   * 连续失败次数达到阈值时熔断。
   * 半开状态下失败则重新打开熔断器。
   */
  recordFailure(): void {
    this.consecutiveFailures++
    this.lastFailureTime = Date.now()

    if (this.state === 'half-open') {
      // 半开状态下失败，重新打开熔断器
      this.transitionTo('open')
      logger.warn(
        `熔断器试探失败，从 HALF_OPEN 切换到 OPEN，` +
        `冷却期 ${this.config.resetTimeoutMs}ms 后重试`
      )
      return
    }

    if (this.consecutiveFailures >= this.config.failureThreshold) {
      // 连续失败达到阈值，打开熔断器
      this.transitionTo('open')
      logger.warn(
        `熔断器从 CLOSED 切换到 OPEN — ` +
        `连续失败 ${this.consecutiveFailures} 次（阈值 ${this.config.failureThreshold}），` +
        `冷却期 ${this.config.resetTimeoutMs}ms`
      )
    }
  }

  /**
   * 获取当前熔断器状态
   */
  getState(): CircuitState {
    return this.state
  }

  /**
   * 获取连续失败次数
   */
  getConsecutiveFailures(): number {
    return this.consecutiveFailures
  }

  /**
   * 重置熔断器到关闭状态
   */
  reset(): void {
    this.transitionTo('closed')
    this.consecutiveFailures = 0
    this.lastFailureTime = 0
    this.halfOpenRequestCount = 0
    logger.info('熔断器已重置为 CLOSED')
  }
}