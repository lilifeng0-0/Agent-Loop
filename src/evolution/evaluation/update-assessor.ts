/**
 * UpdateAssessor — 更新评估器
 *
 * 借鉴 SEAGym 的 assess_update_results 机制，将进化更新
 * 标签为 beneficial / neutral / harmful，而非简单的 pass/fail。
 *
 * SEAGym 对应：trainers/assessment.py 中的 assess_update_results
 *
 * @module evolution/evaluation/update-assessor
 */

import type { UpdateAssessment, UpdateAssessmentLabel, ViewEvaluation } from '../../types/evaluation-point.js'
import { EVOLUTION_ASSESSMENT_THRESHOLDS } from '../../config/index.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('UpdateAssessor')

/** 更新评估器配置 */
export interface UpdateAssessorConfig {
  /** 最小改进阈值（默认 0.02） */
  minImprovement?: number
  /** 损害容忍度（默认 0.02） */
  harmTolerance?: number
}

/**
 * 更新评估器
 *
 * 对比当前和上一评估点的 validation score，
 * 将更新标签为 beneficial / neutral / harmful。
 *
 * 评估逻辑（与 SEAGym assess_update_results 对齐）：
 * - delta >= minImprovement → beneficial
 * - delta <= -harmTolerance → harmful
 * - 其他 → neutral
 */
export class UpdateAssessor {
  private readonly minImprovement: number
  private readonly harmTolerance: number

  constructor(config?: UpdateAssessorConfig) {
    this.minImprovement = config?.minImprovement ?? EVOLUTION_ASSESSMENT_THRESHOLDS.MIN_IMPROVEMENT
    this.harmTolerance = config?.harmTolerance ?? EVOLUTION_ASSESSMENT_THRESHOLDS.HARM_TOLERANCE
  }

  /**
   * 评估更新效果
   *
   * 对比当前和上一评估点的 validation score，
   * 返回 beneficial / neutral / harmful 标签。
   *
   * @param currentEvaluations - 当前评估点的评测结果
   * @param previousEvaluations - 上一评估点的评测结果（null 表示首次评估）
   * @returns 更新评估结果
   */
  assess(
    currentEvaluations: Partial<Record<string, ViewEvaluation>> | null,
    previousEvaluations: Partial<Record<string, ViewEvaluation>> | null,
  ): UpdateAssessment {
    // 首次评估，无对比基线
    if (!previousEvaluations) {
      return {
        label: 'neutral' as UpdateAssessmentLabel,
        deltaScore: 0,
        minImprovement: this.minImprovement,
        harmTolerance: this.harmTolerance,
        assessedAt: Date.now(),
      }
    }

    // 无当前评估结果
    if (!currentEvaluations) {
      return {
        label: 'harmful' as UpdateAssessmentLabel,
        deltaScore: -1,
        minImprovement: this.minImprovement,
        harmTolerance: this.harmTolerance,
        assessedAt: Date.now(),
      }
    }

    // 使用 update_validation 视角的分数作为主要评估依据
    const currentScore = this.extractValidationScore(currentEvaluations)
    const previousScore = this.extractValidationScore(previousEvaluations)
    const delta = currentScore - previousScore

    let label: UpdateAssessmentLabel
    if (delta >= this.minImprovement) {
      label = 'beneficial'
    } else if (delta <= -this.harmTolerance) {
      label = 'harmful'
    } else {
      label = 'neutral'
    }

    logger.debug(
      `更新评估: label=${label}, delta=${delta.toFixed(4)}, ` +
      `current=${currentScore.toFixed(4)}, previous=${previousScore.toFixed(4)}`
    )

    return {
      label,
      deltaScore: delta,
      minImprovement: this.minImprovement,
      harmTolerance: this.harmTolerance,
      assessedAt: Date.now(),
    }
  }

  /**
   * 从评测结果中提取 validation 分数
   *
   * 优先使用 update_validation 视角，如果没有则使用 replay 视角，
   * 最后使用所有视角的平均分数。
   */
  private extractValidationScore(
    evaluations: Partial<Record<string, ViewEvaluation>>
  ): number {
    // 优先使用 update_validation
    const updateVal = evaluations['update_validation']
    if (updateVal) return updateVal.score

    // 其次使用 replay
    const replay = evaluations['replay']
    if (replay) return replay.score

    // 最后取所有视角的平均
    const scores = Object.values(evaluations)
      .filter((v): v is ViewEvaluation => v !== undefined && v !== null)
      .map(v => v.score)

    if (scores.length === 0) return 0
    return scores.reduce((sum, s) => sum + s, 0) / scores.length
  }
}