/**
 * SkillPatch — 对 Skill 的修改提案
 *
 * 来自 SkillOpt 的核心机制：
 * 1. 文本学习率：每次修改幅度有限
 * 2. 验证集接受：只有通过验证才合并
 * 3. 拒绝编辑缓冲区：记录被拒绝的编辑，避免重复
 */

import type { SkillId } from './skill.js'
import type { Diagnosis } from './diagnosis.js'
import type { FailureLog } from './diagnosis.js'
import type { StrategySkill } from './skill.js'

/**
 * Skill 修改提案
 *
 * 对 Skill 的一次修改，包含修改内容、幅度和诊断依据。
 * 修改幅度由文本学习率控制，避免过度修改。
 */
export interface SkillPatch {
  /** Patch ID */
  id: string

  /** 目标 Skill ID */
  skillId: SkillId

  /** 基于版本 */
  baseVersion: number

  /** 修改类型 */
  type: PatchType

  /** 修改内容 */
  changes: PatchChange[]

  /** 修改幅度（文本学习率，0-1） */
  editMagnitude: number

  /** 诊断依据 */
  diagnosis: Diagnosis

  /** 生成时间 */
  createdAt: number
}

/**
 * 修改类型
 *
 * 从安全到风险排序：
 * parameter-tuning < parameter-update < config-update < strategy-update < code-update
 * resource-add/remove 是结构性变更。
 */
export type PatchType =
  | 'parameter-tuning'    // Skill 参数自动调优（基于反馈信号自动调整运行时参数）
  | 'parameter-update'    // 参数更新（最安全）
  | 'config-update'       // 配置文件更新（修改 config.json 中的搜索策略优先级、超时阈值等）
  | 'strategy-update'     // 策略描述更新
  | 'code-update'         // 代码实现更新（风险最高）
  | 'resource-add'        // 添加子资源
  | 'resource-remove'     // 移除子资源

/**
 * 单个修改
 *
 * 描述对 Skill 一个字段/文件的修改操作。
 */
export interface PatchChange {
  /** 修改的文件/字段路径 */
  path: string

  /** 修改操作 */
  operation: 'add' | 'delete' | 'replace'

  /** 修改前的值 */
  oldValue?: unknown

  /** 修改后的值 */
  newValue: unknown

  /** 修改说明 */
  description: string
}

/**
 * 配置更新 Patch 的变更描述
 *
 * 用于 config-update 类型的 Patch，描述对配置文件的具体修改。
 * 包含安全约束：白名单机制限制可修改的配置键，值范围限制防止越界。
 */
export interface ConfigPatchChange extends PatchChange {
  /** 配置文件路径（相对于项目根目录，如 'config.json'） */
  configPath: string
  /** 配置键路径（点分隔，如 'tools.bashTimeout'） */
  configKey: string
  /** 变更原因（来自诊断归因） */
  reason: string
  /** 安全约束：允许修改的配置键白名单 */
  allowedKeys: string[]
  /** 安全约束：值范围限制 */
  valueRange?: { min?: number; max?: number }
}

/**
 * Skill 参数调优的变更描述
 *
 * 用于 parameter-tuning 类型的 Patch，描述对 Skill 运行时参数的自动调优。
 * 支持多种调优策略（增量、二分搜索、网格搜索），并记录反馈信号依据。
 */
export interface ParameterTuningChange extends PatchChange {
  /** 目标 Skill ID */
  skillId: SkillId
  /** 参数名称 */
  parameterName: string
  /** 参数路径（在 Skill 上下文中的路径） */
  parameterPath: string
  /** 调优策略 */
  tuningStrategy: 'incremental' | 'binary-search' | 'grid-search'
  /** 调优步长（用于 incremental 策略） */
  stepSize?: number
  /** 当前值 */
  currentValue: unknown
  /** 建议值 */
  proposedValue: unknown
  /** 值范围约束 */
  constraints?: {
    min?: number
    max?: number
    allowedValues?: unknown[]
    type: 'number' | 'string' | 'boolean' | 'enum'
  }
  /** 基于的反馈信号 */
  feedbackSignals: Array<{
    type: string
    confidence: number
    description: string
  }>
}

/**
 * PatchValidation — Patch 验证结果
 *
 * 通过在 held-out 日志上回放来验证 patch 是否有效。
 * 只有通过验证的 patch 才能合并到 Skill 中。
 */
export interface PatchValidation {
  /** 是否通过验证 */
  passed: boolean

  /** 验证分数（-1 到 1，正数表示改进） */
  score: number

  /** 验证详情 */
  details: PatchValidationDetails

  /** 验证失败原因（如果未通过） */
  failureReason?: string
}

/**
 * Patch 验证详情
 */
export interface PatchValidationDetails {
  /** 在 held-out 日志上的回放结果 */
  replayResults: ReplayResult[]

  /** 是否引入回退（新版本在旧场景上表现变差） */
  hasRegression: boolean

  /** 修改幅度是否在学习率预算内 */
  withinBudget: boolean
}

/**
 * 回放结果
 *
 * 在一条 held-out 日志上回放 patch 后的结果，
 * 对比原始执行和回放执行的效果。
 */
export interface ReplayResult {
  /** 回放的日志 ID */
  logId: string
  /** 原始结果是否成功 */
  originalSuccess: boolean
  /** 回放结果是否成功 */
  replaySuccess: boolean
  /** 改进还是退化（正数=改进，负数=退化） */
  delta: number
}

/**
 * Patch 生成器
 *
 * 根据诊断结果生成候选 patch，并验证其有效性。
 *
 * 方法支持同步和异步两种调用方式：
 * - 规则生成器可以同步返回
 * - LLM 生成器需要异步调用
 */
export interface PatchGenerator {
  /** 生成候选 patch */
  generate(diagnosis: Diagnosis, currentSkill: StrategySkill): SkillPatch | Promise<SkillPatch>

  /** 验证 patch（同步，降级到模拟验证） */
  validate(patch: SkillPatch, heldOutLogs: FailureLog[]): PatchValidation

  /**
   * 验证 patch（异步，使用真实回放验证）
   *
   * 将 Patch 应用到 Skill 后，用原始输入重新执行，
   * 对比输出是否改善。如果回放执行失败或不可用，
   * 降级到同步的模拟验证。
   *
   * @param patch - 待验证的 patch
   * @param heldOutLogs - held-out 失败日志
   * @param currentSkill - 当前 Skill 实例
   * @param skillRegistry - Skill 注册表（可选）
   * @returns 验证结果
   */
  validateAsync?(
    patch: SkillPatch,
    heldOutLogs: FailureLog[],
    currentSkill: StrategySkill,
    skillRegistry?: import('./skill.js').SkillRegistry,
  ): Promise<PatchValidation>
}

/**
 * 拒绝编辑缓冲区
 *
 * 记录被拒绝的 patch，避免生成相似的无效修改。
 * 这是 SkillOpt 的关键机制之一。
 */
export interface RejectedEditBuffer {
  /** 记录被拒绝的编辑 */
  add(patch: SkillPatch, reason: string): void

  /** 检查是否与之前被拒绝的编辑相似 */
  isSimilar(patch: SkillPatch): boolean

  /** 获取所有被拒绝的编辑 */
  getAll(): Array<{ patch: SkillPatch; reason: string }>
}