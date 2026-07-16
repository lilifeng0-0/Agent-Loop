/**
 * AttributionResult — 归因分类结果
 *
 * 核心洞察（来自 EmbodiSkill）：
 * 执行失败时，必须区分两种情况：
 * - skill-changing: Skill 本身有问题，需要进化
 * - execution-lapse: 执行环境/参数有问题，Skill 不需要进化
 *
 * 不做这个区分，就会把执行问题误归因为 Skill 问题，导致错误进化
 */

import type { SkillId } from './skill.js'
import type { FeedbackSignal } from './feedback.js'
import type { ExecutionEvent } from './context.js'

/**
 * 归因分类结果
 *
 * 将反馈信号分类为 skill-changing 或 execution-lapse。
 * 只有 skill-changing 的归因才会触发 Skill 进化流程。
 */
export interface AttributionResult {
  /** 归因类型 */
  type: EvidenceType

  /** 置信度 0-1 */
  confidence: number

  /** 归因推理过程 */
  reasoning: string

  /** 关联的反馈信号 */
  feedbackSignal: FeedbackSignal

  /** 关联的 Skill ID（如果是 skill-changing） */
  targetSkillId?: SkillId

  /** 建议的修复方向（如果是 skill-changing） */
  suggestedFix?: string

  /** 支撑证据 */
  evidence: AttributionEvidence[]
}

/**
 * 归因类型
 *
 * - skill-changing: Skill 内容有错 → 需要进化
 * - execution-lapse: 执行偏差，Skill 本身没问题 → 不需要进化
 */
export type EvidenceType =
  | 'skill-changing'
  | 'execution-lapse'

/**
 * 归因证据
 *
 * 支撑归因分类的具体证据，
 * 包含输入/输出/预期输出的对比。
 */
export interface AttributionEvidence {
  /** 证据类型 */
  type: EvidenceType
  /** 证据描述 */
  description: string
  /** 关联的 Skill ID */
  skillId?: SkillId
  /** 实际输入 */
  input?: unknown
  /** 实际输出 */
  output?: unknown
  /** 预期输出 */
  expectedOutput?: unknown
}

/**
 * 归因分类器
 *
 * 对反馈信号进行归因分类，区分 skill-changing 和 execution-lapse。
 * 这是进化管线中最关键的步骤——错误的归因会导致错误的进化。
 *
 * 方法返回 Promise 以支持 LLM 驱动的异步分类器，
 * 规则分类器可通过同步实现包装为 Promise。
 */
export interface AttributionClassifier {
  /** 对反馈信号进行归因分类 */
  classify(signal: FeedbackSignal, logs: ExecutionEvent[]): AttributionResult | Promise<AttributionResult>

  /** 批量归因 */
  classifyBatch(signals: FeedbackSignal[], logs: ExecutionEvent[]): AttributionResult[] | Promise<AttributionResult[]>
}