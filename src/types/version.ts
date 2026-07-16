/**
 * SkillVersion — Skill 版本信息
 *
 * 来自 SkillHone 的核心洞察：
 * 决策历史比最终结果更重要
 */

import type { SkillId } from './skill.js'
import type { FeedbackSignal } from './feedback.js'
import type { AttributionResult, AttributionEvidence } from './attribution.js'
import type { Diagnosis } from './diagnosis.js'
import type { SkillPatch, PatchValidation } from './patch.js'

/**
 * Skill 版本信息
 *
 * 记录 Skill 的一个版本，包含进化触发信息、验证结果和运行指标。
 * 版本之间形成进化树，支持回滚和 Pareto 选择。
 */
export interface SkillVersion {
  /** Skill ID */
  skillId: SkillId

  /** 版本号 */
  version: number

  /** 父版本（从哪个版本进化而来） */
  parentVersion?: number

  /** 创建时间 */
  createdAt: number

  /** 进化触发信息 */
  evolutionTrigger?: EvolutionTrigger

  /** 验证结果 */
  validation?: PatchValidation

  /** 运行指标 */
  metrics: SkillMetrics

  /** 状态 */
  status: 'active' | 'superseded' | 'rejected'

  /** 生成此版本的 LLM backend 信息（借鉴 SEAGym 的跨模型感知） */
  llmBackend?: {
    provider: string
    model: string
  }

  /** 跨 backend 兼容性状态 */
  crossBackendStatus: 'verified' | 'unverified' | 'incompatible'

  /** 持久化待处理标记（内存已更新但磁盘未同步时为 true） */
  _persistPending?: boolean
}

/**
 * 进化触发信息
 *
 * 记录触发这次进化的完整因果链：
 * 反馈信号 → 归因 → 诊断 → 修改
 */
export interface EvolutionTrigger {
  /** 触发进化的反馈信号 */
  feedbackSignals: FeedbackSignal[]
  /** 归因结果 */
  attribution: AttributionResult
  /** 诊断结果 */
  diagnosis: Diagnosis
  /** 应用的修改 */
  patch: SkillPatch
}

/**
 * Skill 运行指标
 *
 * 跟踪 Skill 的运行表现，用于版本比较和 Pareto 选择。
 */
export interface SkillMetrics {
  /** 成功率 */
  successRate: number

  /** 平均执行耗时（毫秒） */
  avgDuration: number

  /** 平均 token 消耗 */
  avgTokenCost: number

  /** 样本量 */
  sampleSize: number

  /** 最后更新时间 */
  lastUpdated: number
}

/**
 * DecisionHistory — 决策历史
 *
 * 记录 Skill 的完整进化决策链，
 * 比最终结果更重要——它告诉我们为什么做出了每个决策。
 */
export interface DecisionHistory {
  /** Skill ID */
  skillId: SkillId

  /** 决策记录列表 */
  entries: DecisionEntry[]
}

/**
 * 单条决策记录
 *
 * 记录一次进化决策的完整信息：
 * 诊断（为什么改）→ 修订（改了什么）→ 证据 → 结果
 */
export interface DecisionEntry {
  /** 版本号 */
  version: number

  /** 时间戳 */
  timestamp: number

  /** 诊断（为什么改） */
  diagnosis: Diagnosis

  /** 修订（改了什么） */
  patch: SkillPatch

  /** 证据（支撑修改的证据） */
  evidence: AttributionEvidence[]

  /** 结果（验证是否通过） */
  result: PatchValidation
}

/**
 * 版本管理器
 *
 * 管理 Skill 的版本生命周期，包括创建、查询、回滚和 Pareto 选择。
 */
export interface VersionManager {
  /** 创建新版本 */
  createVersion(skillId: SkillId, patch: SkillPatch, validation: PatchValidation): SkillVersion | Promise<SkillVersion>

  /** 获取当前活跃版本（如果没有活跃版本则返回 undefined） */
  getActiveVersion(skillId: SkillId): SkillVersion | undefined | Promise<SkillVersion | undefined>

  /** 获取所有版本 */
  getVersions(skillId: SkillId): SkillVersion[] | Promise<SkillVersion[]>

  /** 回滚到指定版本 */
  rollback(skillId: SkillId, version: number): void | Promise<void>

  /** Pareto 选择：淘汰被支配的版本 */
  paretoPrune(skillId: SkillId): SkillVersion[]

  /** 获取决策历史 */
  getDecisionHistory(skillId: SkillId): DecisionHistory
}