/**
 * FeedbackCollector — 反馈收集器
 *
 * 从执行日志中提取隐式反馈，也接受显式反馈。
 * 任务结束后清除，避免跨任务污染。
 *
 * 安全机制（P0 修复）：
 * - 反馈频率限制：同一 sessionId 5分钟内最多 10 条反馈
 * - 置信度衰减：连续负反馈的置信度递减（第1条1.0，第2条0.8，第3条0.6...）
 * - 反馈去重：相同内容的反馈在 5 分钟内不重复计入
 * - addUserFeedback 的置信度从固定 1.0 改为可配置，默认 0.8
 *
 * @module evolution/feedback/feedback-collector
 */

import type {
  FeedbackSignal,
  FeedbackCollector as IFeedbackCollector,
  FeedbackType,
} from '../../types/feedback.js'
import type { ExecutionEvent } from '../../types/context.js'
import type { Message } from '../../types/message.js'
import {
  detectRepeatQuestion,
  detectRepeatedEdit,
  detectToolRejected,
  detectExcessiveRetries,
  detectContextLost,
  detectUserInterrupted,
  detectDoomLoop,
  detectPositiveSignals,
  detectLowQualityOutput,
} from './implicit-collector.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('FeedbackCollector')

/** 反馈频率限制：同一 sessionId 5分钟内最多反馈条数 */
const FEEDBACK_RATE_LIMIT = 10

/** 反馈频率限制时间窗口（毫秒） */
const FEEDBACK_RATE_WINDOW_MS = 5 * 60 * 1000 // 5 分钟

/** 反馈去重时间窗口（毫秒） */
const FEEDBACK_DEDUP_WINDOW_MS = 5 * 60 * 1000 // 5 分钟

/** 默认显式反馈置信度 */
const DEFAULT_EXPLICIT_CONFIDENCE = 0.8

/** 连续负反馈置信度衰减步长 */
const NEGATIVE_CONFIDENCE_DECAY = 0.2

/** 反馈频率追踪条目 */
interface FeedbackRateEntry {
  /** 会话 ID */
  sessionId: string
  /** 时间戳 */
  timestamp: number
  /** 反馈内容摘要（用于去重） */
  contentHash: string
}

/**
 * 反馈收集器实现
 *
 * 协调 9 个隐式检测器，从执行日志和消息中提取反馈信号。
 * 同时接受显式反馈（用户主动提供）。
 *
 * P0 修复：添加反馈频率限制、置信度衰减和去重机制，
 * 防止反馈信号被投毒或重复计入。
 */
export class FeedbackCollector implements IFeedbackCollector {
  /** 收集到的反馈信号列表 */
  private signals: FeedbackSignal[] = []

  /** 检测器执行过程中收集的错误 */
  private detectionErrors: Error[] = []

  /** P0 修复：反馈频率追踪（用于频率限制和去重） */
  private feedbackRateTracker: FeedbackRateEntry[] = []

  /** P0 修复：同一 sessionId 连续负反馈计数（用于置信度衰减） */
  private consecutiveNegativeCount: Map<string, number> = new Map()

  /**
   * 从执行日志中提取隐式反馈
   *
   * 运行所有 9 个检测器，收集检测到的反馈信号。
   *
   * @param logs - 执行事件列表
   * @returns 检测到的反馈信号列表
   */
  collectFromLogs(logs: ExecutionEvent[]): FeedbackSignal[] {
    const sessionId = this.extractSessionId(logs)
    const turnIndex = this.extractTurnIndex(logs)

    // 从日志中提取消息（如果有）
    const messages = this.extractMessages(logs)

    const detected: FeedbackSignal[] = []

    // 运行所有检测器
    const detectors = [
      // 负反馈检测器
      () => detectRepeatQuestion(messages, sessionId, turnIndex),
      () => detectRepeatedEdit(logs, sessionId, turnIndex),
      () => detectToolRejected(logs, sessionId, turnIndex),
      () => detectExcessiveRetries(logs, sessionId, turnIndex),
      () => detectContextLost(messages, sessionId, turnIndex),
      () => detectUserInterrupted(logs, sessionId, turnIndex),
      () => detectDoomLoop(logs, sessionId, turnIndex),
      // 正反馈检测器
      () => detectPositiveSignals(logs, messages, sessionId, turnIndex),
      // 输出质量检测器
      () => detectLowQualityOutput(logs, sessionId, turnIndex),
    ]

    for (const detector of detectors) {
      try {
        const signal = detector()
        if (signal !== null) {
          detected.push(signal)
          this.signals.push(signal)
        }
      } catch (error) {
        // 检测器出错不应影响其他检测器，但记录错误以便追溯
        const detectionError = error instanceof Error ? error : new Error(String(error))
        this.detectionErrors.push(detectionError)
        logger.error(`检测器执行异常: ${detectionError.message}`)
      }
    }

    return detected
  }

  /**
   * 添加显式反馈
   *
   * 用户主动提供的反馈信号，置信度通常较高。
   *
   * @param signal - 反馈信号
   */
  addExplicit(signal: FeedbackSignal): void {
    this.signals.push({
      ...signal,
      source: 'explicit',
    })
  }

  /**
   * 添加用户反馈（便捷方法）
   *
   * 封装 FeedbackSignal 构造逻辑，简化调用方代码。
   * 由 WebSocket chat:feedback 事件处理器调用。
   *
   * P0 修复安全机制：
   * - 频率限制：同一 sessionId 5分钟内最多 10 条反馈
   * - 置信度衰减：连续负反馈的置信度递减
   * - 反馈去重：相同内容的反馈在 5 分钟内不重复计入
   * - 置信度从固定 1.0 改为可配置，默认 0.8
   *
   * @param params - 用户反馈参数
   */
  addUserFeedback(params: {
    /** 反馈类型 */
    feedbackType: 'user-positive' | 'user-negative'
    /** 会话 ID */
    sessionId: string
    /** 消息 ID */
    messageId: string
    /** 当前节点 ID（用于归因） */
    currentNodeId?: string
    /** 关联的 Skill ID 列表 */
    relatedSkillIds?: import('../../types/skill.js').SkillId[]
    /** 证据描述 */
    evidence?: string
    /** P0 修复：置信度（默认 0.8） */
    confidence?: number
  }): void {
    // ─── P0 修复：频率限制 ──────────────────────────────────
    const now = Date.now()
    const windowStart = now - FEEDBACK_RATE_WINDOW_MS
    const recentFeedbacks = this.feedbackRateTracker.filter(
      e => e.sessionId === params.sessionId && e.timestamp >= windowStart,
    )

    if (recentFeedbacks.length >= FEEDBACK_RATE_LIMIT) {
      console.warn(
        `[FeedbackCollector] 频率限制：sessionId ${params.sessionId} 在 ${FEEDBACK_RATE_WINDOW_MS / 1000}s 内已提交 ${recentFeedbacks.length} 条反馈，跳过`,
      )
      return
    }

    // ─── P0 修复：反馈去重 ──────────────────────────────────
    const contentHash = `${params.feedbackType}:${params.messageId}:${params.evidence ?? ''}`
    const isDuplicate = recentFeedbacks.some(e => e.contentHash === contentHash)

    if (isDuplicate) {
      console.warn(
        `[FeedbackCollector] 去重：sessionId ${params.sessionId} 存在相同内容的反馈，跳过`,
      )
      return
    }

    // ─── P0 修复：置信度衰减 ────────────────────────────────
    let confidence = params.confidence ?? DEFAULT_EXPLICIT_CONFIDENCE
    if (params.feedbackType === 'user-negative') {
      const consecutiveCount = this.consecutiveNegativeCount.get(params.sessionId) ?? 0
      // 第1条: confidence, 第2条: confidence - 0.2, 第3条: confidence - 0.4, 最低 0.2
      confidence = Math.max(0.2, confidence - consecutiveCount * NEGATIVE_CONFIDENCE_DECAY)
      this.consecutiveNegativeCount.set(params.sessionId, consecutiveCount + 1)
    } else {
      // 正反馈重置连续负反馈计数
      this.consecutiveNegativeCount.delete(params.sessionId)
    }

    // 记录频率追踪
    this.feedbackRateTracker.push({
      sessionId: params.sessionId,
      timestamp: now,
      contentHash,
    })

    // 清理过期的频率追踪条目
    this.feedbackRateTracker = this.feedbackRateTracker.filter(
      e => e.timestamp >= now - FEEDBACK_RATE_WINDOW_MS,
    )

    const signal: FeedbackSignal = {
      type: params.feedbackType,
      source: 'explicit',
      signal: params.feedbackType === 'user-positive'
        ? 'user-approved-response'
        : 'user-rejected-response',
      confidence,
      relatedSkillIds: params.relatedSkillIds ?? [],
      context: {
        sessionId: params.sessionId,
        turnIndex: 0, // 由收集器从日志中推断
        evidence: params.evidence ?? `用户对消息 ${params.messageId} 给予${params.feedbackType === 'user-positive' ? '正面' : '负面'}反馈`,
      },
    }
    this.addExplicit(signal)
  }

  /**
   * 获取当前任务的所有反馈
   *
   * @returns 所有反馈信号列表
   */
  getAll(): FeedbackSignal[] {
    return [...this.signals]
  }

  /**
   * 按类型过滤反馈
   *
   * @param type - 反馈类型
   * @returns 匹配的反馈信号列表
   */
  filterByType(type: FeedbackType): FeedbackSignal[] {
    return this.signals.filter(s => s.type === type)
  }

  /**
   * 按来源过滤反馈
   *
   * @param source - 反馈来源
   * @returns 匹配的反馈信号列表
   */
  filterBySource(source: 'implicit' | 'explicit'): FeedbackSignal[] {
    return this.signals.filter(s => s.source === source)
  }

  /**
   * 获取负反馈信号
   *
   * @returns 所有可能触发进化的负反馈信号
   */
  getNegativeSignals(): FeedbackSignal[] {
    const negativeTypes: FeedbackType[] = [
      'repeat-question',
      'repeated-edit',
      'tool-rejected',
      'excessive-retries',
      'context-lost',
      'user-interrupted',
      'doom-loop',
      'output-quality',
      'user-negative',
    ]
    return this.signals.filter(s => negativeTypes.includes(s.type))
  }

  /**
   * 获取正反馈信号
   *
   * @returns 所有正向反馈信号
   */
  getPositiveSignals(): FeedbackSignal[] {
    const positiveTypes: FeedbackType[] = [
      'task-completed',
      'tool-adopted',
      'compression-effective',
      'error-recovered',
      'user-positive',
    ]
    return this.signals.filter(s => positiveTypes.includes(s.type))
  }

  /**
   * 清除所有反馈
   *
   * 任务结束后调用，避免跨任务污染。
   */
  clear(): void {
    this.signals = []
    this.detectionErrors = []
    this.feedbackRateTracker = []
    this.consecutiveNegativeCount.clear()
  }

  /**
   * 获取检测器执行过程中收集的错误
   *
   * 检测器异常不应阻断整个收集流程，但应可追溯。
   * 调用此方法可以获取所有检测器执行过程中的错误。
   *
   * @returns 检测器错误列表
   */
  getDetectionErrors(): Error[] {
    return [...this.detectionErrors]
  }

  /**
   * 获取反馈信号总数
   */
  get count(): number {
    return this.signals.length
  }

  /**
   * 从执行日志中提取会话 ID
   */
  private extractSessionId(logs: ExecutionEvent[]): string {
    if (logs.length > 0 && logs[0]) {
      return `session-${logs[0].timestamp}`
    }
    return `session-${Date.now()}`
  }

  /**
   * 从执行日志中提取当前轮次
   */
  private extractTurnIndex(logs: ExecutionEvent[]): number {
    return logs.length
  }

  /**
   * 从执行日志中提取消息
   *
   * 某些检测器需要消息列表，从日志中尝试提取。
   */
  private extractMessages(logs: ExecutionEvent[]): Message[] {
    // 尝试从日志中找到消息相关的事件
    const messageEvents = logs.filter(
      e => e.eventType === 'message-sent' || e.eventType === 'message-received',
    )

    if (messageEvents.length > 0) {
      return messageEvents
        .map(e => e.output)
        .filter((m): m is Message => {
          // 运行时验证：确保对象符合 Message 接口
          return m !== null && m !== undefined && typeof m === 'object' && 'role' in m && 'content' in m
        })
    }

    // 如果日志中没有消息，返回空列表
    return []
  }
}