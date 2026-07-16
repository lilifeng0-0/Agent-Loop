/**
 * Diagnosis — 失败诊断结果
 *
 * 来自 SkillForge 的三阶段管线：
 * Failure → Diagnosis → Optimization
 */

import type { SkillId } from './skill.js'
import type { FeedbackSignal } from './feedback.js'
import type { AttributionResult, AttributionEvidence } from './attribution.js'
import type { ExecutionEvent } from './context.js'

/**
 * 失败诊断结果
 *
 * 对失败日志进行诊断，识别问题类别和严重程度，
 * 并给出建议的修复方向。
 */
export interface Diagnosis {
  /** 诊断 ID */
  id: string

  /** 目标 Skill ID */
  skillId: SkillId

  /** 问题描述 */
  problem: string

  /** 问题分类 */
  category: DiagnosisCategory

  /** 严重程度 1-5 */
  severity: number

  /** 建议的修复方向 */
  suggestedFix: string

  /** 支撑证据 */
  evidence: AttributionEvidence[]

  /** 关联的反馈信号 */
  feedbackSignals: FeedbackSignal[]
}

/**
 * 诊断分类
 *
 * 将 Skill 失败归类到具体的问题类别，
 * 不同类别对应不同的修复策略。
 */
export type DiagnosisCategory =
  | 'threshold-misconfigured'   // 阈值参数配置不当
  | 'strategy-inappropriate'    // 策略选择不合适
  | 'missing-coverage'          // 缺少对某种情况的处理
  | 'incorrect-logic'           // 逻辑错误
  | 'performance-degradation'   // 性能退化
  | 'config-misalignment'       // 配置与实际需求不匹配（如搜索策略优先级不合理）
  | 'parameter-suboptimal'      // 参数未达到最优（如超时阈值过高/过低）

/**
 * 配置更新诊断结果
 *
 * 当诊断类别为 config-misalignment 时使用此接口，
 * 提供具体的配置键修改建议，包括当前值和建议值。
 */
export interface ConfigUpdateDiagnosis extends Diagnosis {
  category: 'config-misalignment'
  /** 建议修改的配置键 */
  suggestedConfigKeys: Array<{
    key: string
    currentValue: unknown
    suggestedValue: unknown
    reason: string
  }>
}

/**
 * 参数调优诊断结果
 *
 * 当诊断类别为 parameter-suboptimal 时使用此接口，
 * 提供具体的参数调优建议，包括调优策略和方向。
 */
export interface ParameterTuningDiagnosis extends Diagnosis {
  category: 'parameter-suboptimal'
  /** 建议调优的参数 */
  suggestedParameters: Array<{
    skillId: SkillId
    parameterName: string
    currentValue: unknown
    suggestedValue: unknown
    tuningStrategy: 'incremental' | 'binary-search' | 'grid-search'
    reason: string
  }>
}

/**
 * FailureLog — 失败日志
 *
 * 记录一次 Skill 执行失败的完整信息，
 * 包括输入、输出、预期输出和归因结果。
 */
export interface FailureLog {
  /** 关联的会话 ID */
  sessionId: string

  /** 失败发生的轮次 */
  turnIndex: number

  /** 失败的 Skill ID */
  skillId: SkillId

  /** 失败描述 */
  failure: string

  /** Skill 的输入 */
  input: unknown

  /** Skill 的输出（失败时的输出） */
  output: unknown

  /** 预期的正确输出（如果有） */
  expectedOutput?: unknown

  /** 执行事件序列 */
  events: ExecutionEvent[]

  /** 归因结果 */
  attribution: AttributionResult
}

/**
 * 失败诊断器
 *
 * 对失败日志进行诊断，生成 Diagnosis。
 * 如果无法诊断（如 execution-lapse），返回 null。
 *
 * 方法支持同步和异步两种调用方式：
 * - 规则诊断器可以同步返回
 * - LLM 诊断器需要异步调用
 */
export interface FailureDiagnostician {
  /** 诊断单个失败 */
  diagnose(failure: FailureLog): Diagnosis | null | Promise<Diagnosis | null>

  /** 批量诊断 */
  diagnoseBatch(failures: FailureLog[]): Diagnosis[] | Promise<Diagnosis[]>
}