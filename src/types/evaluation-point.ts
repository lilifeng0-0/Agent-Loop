/**
 * EvaluationPoint — 评估点
 *
 * 借鉴 SEAGym 的 EvaluationPoint 概念，将进化过程形式化为
 * ML 风格的 epoch/batch 协议，每个评估点记录一次系统性的评测。
 *
 * 评估点类型：
 * - initial (E_0): 进化前的基线评估
 * - epoch: 每个 epoch 结束后的中间评估
 * - final (E_T): 进化完成后的最终评估
 *
 * SEAGym 多视角评测协议：
 * - update_validation: 验证更新是否有效（assess_update）
 * - id_transfer: 同分布任务迁移能力
 * - ood_transfer: 分布外任务迁移能力
 * - replay: 回放历史任务，检测灾难性遗忘
 * - cost: 进化成本追踪
 */

import type { SkillId } from './skill.js'

/** 评测视角名称 — 对应 SEAGym 的多视角评测协议 */
export type ViewName = 'update_validation' | 'id_transfer' | 'ood_transfer' | 'replay' | 'cost'

/** 更新评估标签 — 借鉴 SEAGym 的 assess_update 机制 */
export type UpdateAssessmentLabel = 'beneficial' | 'neutral' | 'harmful'

/** 更新评估结果 */
export interface UpdateAssessment {
  /** 评估标签 */
  label: UpdateAssessmentLabel
  /** 与上一评估点的分数差 */
  deltaScore: number
  /** 最小改进阈值（超过此值视为 beneficial，默认 0.02） */
  minImprovement: number
  /** 损害容忍度（低于此值视为 harmful，默认 0.02） */
  harmTolerance: number
  /** 评估时间 */
  assessedAt: number
}

/** 单个评测视角的评估结果 */
export interface ViewEvaluation {
  /** 视角名称 */
  viewName: ViewName
  /** 评估分数（0-1） */
  score: number
  /** 成功率（0-1） */
  successRate: number
  /** 任务总数 */
  numTasks: number
  /** 成功任务数 */
  numSuccesses: number
  /** 评估详情 */
  details: Record<string, unknown>
  /** 评估耗时（毫秒） */
  duration: number
}

/** 进化成本记录 — 借鉴 SEAGym 的成本追踪 */
export interface EvolutionCostRecord {
  /** LLM token 消耗 */
  tokens: {
    input: number
    output: number
    cache: number
    total: number
  }
  /** 工具调用次数 */
  toolCalls: number
  /** 墙钟时间（毫秒） */
  wallTimeMs: number
  /** 进化更新成本（生成 Patch 的 LLM 调用） */
  updateCost: {
    tokens: number
    wallTimeMs: number
  }
  /** 回放验证成本 */
  replayCost: {
    tokens: number
    wallTimeMs: number
  }
  /** 记录时间 */
  recordedAt: number
}

/** Harness 差异 — 记录两个评估点之间的 harness 变更 */
export interface HarnessDiff {
  /** 变更的 Skill ID */
  skillId: SkillId
  /** 变更前的版本号 */
  fromVersion: number
  /** 变更后的版本号 */
  toVersion: number
  /** 变更摘要列表 */
  changes: Array<{
    /** 变更路径 */
    path: string
    /** 变更操作 */
    operation: 'add' | 'delete' | 'replace'
    /** 变更描述 */
    description: string
  }>
  /** 变更幅度（0-1） */
  editMagnitude: number
}

/** 评估点 */
export interface EvaluationPoint {
  /** 评估点 ID（E_0, E_1, ..., E_T） */
  pointId: string
  /** 评估点类型 */
  pointType: 'initial' | 'epoch' | 'final'
  /** Epoch 索引（0-based） */
  epochIndex: number
  /** 训练 batch 索引 */
  trainBatchIndex: number
  /** 已见过的任务总数 */
  numTasksSeen: number
  /** 创建时间 */
  createdAt: number
  /** 各视角的评估结果 */
  evaluations: Partial<Record<ViewName, ViewEvaluation>>
  /** 更新评估结果 */
  updateAssessment: UpdateAssessment | null
  /** 与上一评估点的 harness 差异 */
  harnessDiff: HarnessDiff | null
  /** 成本记录 */
  cost: EvolutionCostRecord | null
  /** 关联的 Skill ID */
  skillId: SkillId
  /** 关联的版本号 */
  versionNumber: number
}

/** 中间崩溃报告 — 借鉴 SEAGym 的 replay diagnostics */
export interface CollapseReport {
  /** 是否检测到崩溃 */
  collapsed: boolean
  /** 崩溃发生的 epoch 索引 */
  collapseEpochIndex: number | null
  /** 崩溃前的分数 */
  preCollapseScore: number | null
  /** 崩溃时的分数 */
  collapseScore: number | null
  /** 恢复后的分数（如果已恢复） */
  recoveryScore: number | null
  /** 崩溃类型 */
  collapseType: 'score_drop' | 'tool_path_broken' | 'middleware_contract_broken' | 'runtime_regression' | null
  /** 严重程度（1-5） */
  severity: number
  /** 诊断描述 */
  description: string
}

/** 工具路径完整性报告 */
export interface IntegrityReport {
  /** 是否通过完整性检查 */
  passed: boolean
  /** 检查的路径数量 */
  checkedPaths: number
  /** 失败的路径列表 */
  failedPaths: Array<{
    /** 路径 */
    path: string
    /** 失败原因 */
    reason: string
  }>
}

/** 过度约束检测报告 */
export interface OverConstraintReport {
  /** 是否检测到过度约束 */
  detected: boolean
  /** 过度约束的指标 */
  indicators: Array<{
    /** 指标名称 */
    name: string
    /** 指标值 */
    value: number
    /** 阈值 */
    threshold: number
    /** 描述 */
    description: string
  }>
}

/** 进化调度配置 — 借鉴 SEAGym 的 epoch/batch 协议 */
export interface EvolutionScheduleConfig {
  /** 训练 batch 大小（默认 20，基于 SEAGym 实验结论） */
  batchSize: number
  /** 每 epoch 的 batch 数（默认 1） */
  batchesPerEpoch: number
  /** 最大 epoch 数（默认 10） */
  maxEpochs: number
  /** 回放频率（每 N 个 batch 执行一次回放，默认 5） */
  replayFrequency: number
  /** 是否启用来源多样性（混合不同类型的反馈信号） */
  sourceDiversity: boolean
  /** 来源类型权重 */
  sourceWeights: Partial<Record<string, number>>
  /** 是否启用 update-validation 视角 */
  enableUpdateValidation: boolean
  /** 是否启用 ID transfer 视角 */
  enableIdTransfer: boolean
  /** 是否启用 OOD transfer 视角 */
  enableOodTransfer: boolean
  /** 是否启用 replay 视角 */
  enableReplay: boolean
  /** 是否启用 cost 视角 */
  enableCost: boolean
}

/** 进化评估配置 */
export interface EvolutionAssessmentConfig {
  /** 最小改进阈值（默认 0.02） */
  minImprovement: number
  /** 损害容忍度（默认 0.02） */
  harmTolerance: number
  /** 崩溃检测阈值（replay score 下降比例，默认 0.3） */
  collapseThreshold: number
  /** 过度约束检测阈值（默认 0.8） */
  overConstraintThreshold: number
}