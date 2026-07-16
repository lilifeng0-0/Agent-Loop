/**
 * FeedbackSignal — 任务执行后收集的反馈信号
 *
 * 核心原则（来自 EmbodiSkill）：
 * 先判断是 skill-changing 还是 execution-lapse，再决定是否进化
 */

import type { SkillId } from './skill.js'
import type { ExecutionEvent } from './context.js'

/**
 * 反馈信号
 *
 * 任务执行后从隐式行为或显式反馈中提取的信号。
 * 每个信号关联一个或多个 Skill，并带有置信度评估。
 */
export interface FeedbackSignal {
  /** 信号类型 */
  type: FeedbackType

  /** 信号来源 */
  source: 'implicit' | 'explicit'

  /** 信号标识 */
  signal: string

  /** 置信度 0-1 */
  confidence: number

  /** 关联的 Skill ID */
  relatedSkillIds: SkillId[]

  /** 上下文信息 */
  context: FeedbackContext
}

/**
 * 反馈上下文
 *
 * 反馈信号发生时的上下文信息，
 * 用于后续归因分析和诊断。
 */
export interface FeedbackContext {
  /** 会话 ID */
  sessionId: string
  /** 发生轮次 */
  turnIndex: number
  /** 证据描述 */
  evidence: string
  /** 节点输入 */
  nodeInput?: unknown
  /** 节点输出 */
  nodeOutput?: unknown
  /** 输出质量评分（output-quality 类型时使用） */
  qualityScore?: number
}

/**
 * 反馈类型
 *
 * 涵盖隐式反馈（从行为推断）和显式反馈（用户主动提供）。
 * 正向反馈用于强化当前 Skill，负向反馈触发进化流程。
 */
export type FeedbackType =
  | 'repeat-question'        // 用户二次提出同样问题
  | 'repeated-edit'          // 用户反复编辑同一文件
  | 'tool-rejected'          // 工具调用被权限拒绝
  | 'excessive-retries'      // 连续重试超过阈值
  | 'context-lost'           // 压缩后丢失关键信息
  | 'user-interrupted'       // 用户中断执行
  | 'doom-loop'              // 连续相同工具调用
  | 'task-completed'         // 一次交互完成任务
  | 'tool-adopted'           // 工具结果被直接采纳
  | 'compression-effective'  // 压缩后仍能正确引用
  | 'error-recovered'        // 错误自动恢复成功
  | 'output-quality'         // 输出质量低于阈值
  | 'user-positive'          // 用户显式正反馈
  | 'user-negative'          // 用户显式负反馈

/**
 * 反馈收集器
 *
 * 从执行日志中提取隐式反馈，也接受显式反馈。
 * 任务结束后清除，避免跨任务污染。
 */
export interface FeedbackCollector {
  /** 从执行日志中提取隐式反馈 */
  collectFromLogs(logs: ExecutionEvent[]): FeedbackSignal[]

  /** 添加显式反馈 */
  addExplicit(signal: FeedbackSignal): void

  /** 获取当前任务的所有反馈 */
  getAll(): FeedbackSignal[]

  /** 清除（任务结束后） */
  clear(): void
}