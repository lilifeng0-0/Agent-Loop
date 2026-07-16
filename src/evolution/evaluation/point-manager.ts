/**
 * EvaluationPointManager — 评估点生命周期管理器
 *
 * 管理进化过程中的评估点（EvaluationPoint），包括创建、查询、
 * 持久化和 harness diff 管理。
 *
 * 借鉴 SEAGym 的 EvaluationPoint 概念，将进化过程形式化为
 * ML 风格的 epoch/batch 协议。
 *
 * SEAGym 对应：
 * - ExecutionEngine.record_evaluation_point()
 * - ExecutionEngine.write_evaluation_point()
 * - ExecutionEngine.save_checkpoint()
 *
 * @module evolution/evaluation/point-manager
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  EvaluationPoint,
  ViewEvaluation,
  ViewName,
  UpdateAssessment,
  HarnessDiff,
  EvolutionCostRecord,
} from '../../types/evaluation-point.js'
import type { SkillId } from '../../types/skill.js'
import type { SkillPatch } from '../../types/patch.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('EvaluationPointManager')

/** 评估点管理器配置 */
export interface PointManagerConfig {
  /** 持久化目录（可选，设置后评估点会写入磁盘） */
  persistDir?: string
}

/**
 * 评估点生命周期管理器
 *
 * 管理进化过程中的评估点，提供：
 * - 创建评估点（initial / epoch / final）
 * - 查询评估点（按 skillId、pointType、epochIndex）
 * - 持久化评估点到磁盘
 * - Harness diff 管理
 */
export class EvaluationPointManager {
  /** 各 Skill 的评估点列表 */
  private points: Map<string, EvaluationPoint[]> = new Map()

  /** 持久化目录 */
  private readonly persistDir?: string

  /** 全局评估点计数器 */
  private pointCounter = 0

  constructor(config?: PointManagerConfig) {
    this.persistDir = config?.persistDir
  }

  /**
   * 创建初始评估点（E_0）
   *
   * 在进化开始前调用，记录基线评估结果。
   *
   * @param skillId - Skill ID
   * @param versionNumber - 当前版本号
   * @returns 创建的评估点
   */
  createInitialPoint(skillId: string, versionNumber: number): EvaluationPoint {
    const point: EvaluationPoint = {
      pointId: 'E_0',
      pointType: 'initial',
      epochIndex: 0,
      trainBatchIndex: 0,
      numTasksSeen: 0,
      createdAt: Date.now(),
      evaluations: {},
      updateAssessment: null,
      harnessDiff: null,
      cost: null,
      skillId,
      versionNumber,
    }

    this.addPoint(skillId, point)
    logger.info(`创建初始评估点 E_0 (Skill: ${skillId}, Version: v${versionNumber})`)

    return point
  }

  /**
   * 创建 epoch 评估点
   *
   * 在每个 epoch 结束后调用，记录中间评估结果。
   *
   * @param skillId - Skill ID
   * @param epochIndex - Epoch 索引
   * @param trainBatchIndex - 训练 batch 索引
   * @param numTasksSeen - 已见过的任务总数
   * @param versionNumber - 当前版本号
   * @returns 创建的评估点
   */
  createEpochPoint(
    skillId: string,
    epochIndex: number,
    trainBatchIndex: number,
    numTasksSeen: number,
    versionNumber: number,
  ): EvaluationPoint {
    this.pointCounter++
    const point: EvaluationPoint = {
      pointId: `E_${this.pointCounter}`,
      pointType: 'epoch',
      epochIndex,
      trainBatchIndex,
      numTasksSeen,
      createdAt: Date.now(),
      evaluations: {},
      updateAssessment: null,
      harnessDiff: null,
      cost: null,
      skillId,
      versionNumber,
    }

    this.addPoint(skillId, point)
    logger.info(
      `创建 epoch 评估点 ${point.pointId} ` +
      `(Skill: ${skillId}, Epoch: ${epochIndex}, Version: v${versionNumber})`
    )

    return point
  }

  /**
   * 创建最终评估点（E_T）
   *
   * 在进化完成后调用，记录最终评估结果。
   *
   * @param skillId - Skill ID
   * @param epochIndex - 最终 epoch 索引
   * @param trainBatchIndex - 最终训练 batch 索引
   * @param numTasksSeen - 已见过的任务总数
   * @param versionNumber - 最终版本号
   * @returns 创建的评估点
   */
  createFinalPoint(
    skillId: string,
    epochIndex: number,
    trainBatchIndex: number,
    numTasksSeen: number,
    versionNumber: number,
  ): EvaluationPoint {
    const point: EvaluationPoint = {
      pointId: 'E_T',
      pointType: 'final',
      epochIndex,
      trainBatchIndex,
      numTasksSeen,
      createdAt: Date.now(),
      evaluations: {},
      updateAssessment: null,
      harnessDiff: null,
      cost: null,
      skillId,
      versionNumber,
    }

    this.addPoint(skillId, point)
    logger.info(
      `创建最终评估点 E_T (Skill: ${skillId}, Version: v${versionNumber})`
    )

    return point
  }

  /**
   * 更新评估点的评测结果
   *
   * @param skillId - Skill ID
   * @param pointId - 评估点 ID
   * @param evaluations - 评测结果
   * @param updateAssessment - 更新评估结果
   * @param cost - 成本记录
   */
  updatePoint(
    skillId: string,
    pointId: string,
    evaluations: Partial<Record<ViewName, ViewEvaluation>>,
    updateAssessment?: UpdateAssessment | null,
    cost?: EvolutionCostRecord | null,
  ): EvaluationPoint | null {
    const points = this.points.get(skillId)
    if (!points) return null

    const point = points.find(p => p.pointId === pointId)
    if (!point) return null

    point.evaluations = { ...point.evaluations, ...evaluations }
    if (updateAssessment !== undefined) point.updateAssessment = updateAssessment
    if (cost !== undefined) point.cost = cost

    // 持久化
    this.persistPoint(skillId, point)

    return point
  }

  /**
   * 设置评估点的 harness diff
   *
   * @param skillId - Skill ID
   * @param pointId - 评估点 ID
   * @param diff - Harness 差异
   */
  setHarnessDiff(skillId: string, pointId: string, diff: HarnessDiff): void {
    const points = this.points.get(skillId)
    if (!points) return

    const point = points.find(p => p.pointId === pointId)
    if (!point) return

    point.harnessDiff = diff
    this.persistPoint(skillId, point)
  }

  /**
   * 从 Patch 生成 HarnessDiff
   *
   * @param patch - Skill Patch
   * @param fromVersion - 变更前版本号
   * @returns Harness 差异
   */
  createHarnessDiffFromPatch(patch: SkillPatch, fromVersion: number): HarnessDiff {
    return {
      skillId: String(patch.skillId),
      fromVersion,
      toVersion: patch.baseVersion + 1,
      changes: patch.changes.map(c => ({
        path: c.path,
        operation: c.operation,
        description: c.description,
      })),
      editMagnitude: patch.editMagnitude,
    }
  }

  /**
   * 获取指定 Skill 的所有评估点
   *
   * @param skillId - Skill ID
   * @returns 评估点列表（按创建时间排序）
   */
  getPoints(skillId: string): EvaluationPoint[] {
    const points = this.points.get(skillId) ?? []
    return [...points].sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * 获取指定 Skill 的最新评估点
   *
   * @param skillId - Skill ID
   * @returns 最新评估点，如果没有则返回 null
   */
  getLatestPoint(skillId: string): EvaluationPoint | null {
    const points = this.getPoints(skillId)
    return points.length > 0 ? points[points.length - 1]! : null
  }

  /**
   * 获取指定类型的评估点
   *
   * @param skillId - Skill ID
   * @param pointType - 评估点类型
   * @returns 匹配的评估点列表
   */
  getPointsByType(skillId: string, pointType: EvaluationPoint['pointType']): EvaluationPoint[] {
    return this.getPoints(skillId).filter(p => p.pointType === pointType)
  }

  /**
   * 获取指定 epoch 的评估点
   *
   * @param skillId - Skill ID
   * @param epochIndex - Epoch 索引
   * @returns 匹配的评估点，如果没有则返回 null
   */
  getPointByEpoch(skillId: string, epochIndex: number): EvaluationPoint | null {
    const points = this.getPoints(skillId)
    return points.find(p => p.epochIndex === epochIndex) ?? null
  }

  /**
   * 清除指定 Skill 的所有评估点
   *
   * @param skillId - Skill ID
   */
  clearPoints(skillId: string): void {
    this.points.delete(skillId)
  }

  /**
   * 获取所有 Skill 的评估点数量
   */
  getTotalPointCount(): number {
    let count = 0
    for (const points of this.points.values()) {
      count += points.length
    }
    return count
  }

  // ─── 内部方法 ─────────────────────────────────────────────

  /**
   * 添加评估点到内存
   */
  private addPoint(skillId: string, point: EvaluationPoint): void {
    const existing = this.points.get(skillId) ?? []
    existing.push(point)
    this.points.set(skillId, existing)

    // 持久化
    this.persistPoint(skillId, point)
  }

  /**
   * 持久化评估点到磁盘
   *
   * 以 JSONL 格式追加写入，每个评估点一行。
   */
  private persistPoint(skillId: string, point: EvaluationPoint): void {
    if (!this.persistDir) return

    try {
      const dir = path.join(this.persistDir, skillId)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }

      const filePath = path.join(dir, 'evaluation-points.jsonl')
      const line = JSON.stringify(point) + '\n'
      fs.appendFileSync(filePath, line, 'utf-8')
    } catch (error) {
      logger.warn(
        `评估点持久化失败 (${skillId}/${point.pointId}): ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
}