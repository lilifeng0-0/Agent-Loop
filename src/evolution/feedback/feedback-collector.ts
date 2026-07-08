/**
 * FeedbackCollector — 反馈收集器
 *
 * 从执行日志中提取隐式反馈，也接受显式反馈。
 * 任务结束后清除，避免跨任务污染。
 *
 * @module evolution/feedback/feedback-collector
 */

import type {
  FeedbackSignal,
  FeedbackCollector as IFeedbackCollector,
  FeedbackType,
} from '../../types/feedback'
import type { ExecutionEvent } from '../../types/context'
import type { Message } from '../../types/message'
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
} from './implicit-collector'

/**
 * 反馈收集器实现
 *
 * 协调 9 个隐式检测器，从执行日志和消息中提取反馈信号。
 * 同时接受显式反馈（用户主动提供）。
 */
export class FeedbackCollector implements IFeedbackCollector {
  /** 收集到的反馈信号列表 */
  private signals: FeedbackSignal[] = []

  /** 检测器执行过程中收集的错误 */
  private detectionErrors: Error[] = []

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
        console.error(
          `[FeedbackCollector] 检测器执行异常: ${detectionError.message}`,
        )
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