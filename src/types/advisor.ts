/**
 * Advisor 类型定义 — 在线策略审查的类型系统
 *
 * Advisor Skill 在 Agent Loop 的关键决策点，
 * 由更强模型审查当前方案的合理性，返回审查建议。
 */

import type { Message, ToolUseContent } from './message.js'
import type { TokenUsage } from './context.js'
import type { AdvisorConfig } from '../config/loader.js'

/**
 * 审查裁决
 *
 * Advisor 审查后的决策结果：
 * - proceed: 方案合理，继续执行
 * - revise: 方案需要修正，提供修正方案
 * - abort: 方案存在严重问题，应中止当前迭代
 * - escalate: 需要上报用户决策
 */
export type AdvisorVerdict = 'proceed' | 'revise' | 'abort' | 'escalate'

/**
 * 风险等级
 *
 * 方案的风险评估等级：
 * - low: 低风险，正常执行
 * - medium: 中等风险，需要注意
 * - high: 高风险，建议修正
 * - critical: 严重风险，应中止
 */
export type AdvisorRiskLevel = 'low' | 'medium' | 'high' | 'critical'

/**
 * 触发场景类型
 *
 * Advisor 审查的六种触发场景：
 * - preCommit: 提交方案前（LLM 响应后、工具执行前）
 * - preComplete: 任务完成前
 * - onError: 遇到错误时
 * - onApproachChange: 改变方法前
 * - onToolFailure: 工具调用反复失败时
 * - onUserDissatisfaction: 用户表达不满时
 */
export type AdvisorTriggerType =
  | 'preCommit'
  | 'preComplete'
  | 'onError'
  | 'onApproachChange'
  | 'onToolFailure'
  | 'onUserDissatisfaction'

/**
 * 审查结果
 *
 * Advisor 审查后返回的建议，包含裁决、推理过程、
 * 具体建议和风险等级。
 */
export interface AdvisorAdvice {
  /** 审查裁决 */
  verdict: AdvisorVerdict
  /** 裁决的推理过程 */
  reasoning: string
  /** 具体建议列表 */
  suggestions: string[]
  /** 风险等级 */
  riskLevel: AdvisorRiskLevel
  /** 修正方案（仅 verdict 为 revise 时提供） */
  revisedPlan?: string
}

/**
 * 审查上下文（自动收集）
 *
 * 在触发审查时自动从当前 Agent Loop 状态中收集的上下文信息，
 * 供审查模型理解当前执行状态。
 */
export interface AdvisorReviewContext {
  /** 当前对话的消息历史 */
  messages: Message[]
  /** 最近的工具执行结果 */
  recentToolResults: Array<{
    /** 工具名称 */
    toolName: string
    /** 执行是否成功 */
    success: boolean
    /** 执行结果摘要 */
    result: string
  }>
  /** 当前累积的错误列表 */
  errors: Array<{
    /** 错误码 */
    code: string
    /** 错误消息 */
    message: string
  }>
  /** 当前 token 使用情况 */
  tokenUsage: TokenUsage
  /** 当前迭代轮次 */
  iteration: number
  /** 触发审查的场景类型 */
  triggerType: AdvisorTriggerType
}

/**
 * 审查请求
 *
 * 发送给 Advisor Skill 的审查请求，
 * 包含审查上下文和配置信息。
 */
export interface AdvisorReviewRequest {
  /** 审查上下文（自动收集） */
  reviewContext: AdvisorReviewContext
  /** Advisor 配置 */
  config: AdvisorConfig
}

/**
 * 审查结果
 *
 * Advisor 审查步骤的输出，包含审查后的工具调用列表、
 * 审查建议（如果有）以及是否应中止当前迭代的标志。
 */
export interface AdvisorReviewOutcome {
  /** 审查后的工具调用列表（可能被过滤或修改） */
  toolCalls: ToolUseContent[]
  /** 审查建议（如果触发了审查） */
  advice?: AdvisorAdvice
  /** 是否应中止当前迭代 */
  shouldAbortIteration: boolean
}