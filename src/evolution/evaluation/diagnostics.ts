/**
 * EvolutionDiagnostics — 快照级诊断
 *
 * 借鉴 SEAGym 的 replay diagnostics，检测进化过程中的
 * 中间崩溃、工具路径破坏、过度约束和 runtime 回归。
 *
 * SEAGym 的关键发现：
 * - 自进化过程并不总是单调变好
 * - 第4个 epoch 后 replay performance 可能跌到极低值
 * - 遗忘不一定表现为知识能力下降，也可能表现为工具调用路径被破坏、
 *   middleware contract 被破坏、completion protocol 被错误修改等
 * - 如果只报告初始分数和最终分数，中间崩溃完全不可见
 *
 * @module evolution/evaluation/diagnostics
 */

import type {
  EvaluationPoint,
  CollapseReport,
  IntegrityReport,
  OverConstraintReport,
} from '../../types/evaluation-point.js'
import type { StrategySkill } from '../../types/skill.js'
import { EVOLUTION_ASSESSMENT_THRESHOLDS } from '../../config/index.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('EvolutionDiagnostics')

/** 诊断器配置 */
export interface DiagnosticsConfig {
  /** 崩溃检测阈值（replay score 下降比例，默认 0.3） */
  collapseThreshold?: number
  /** 过度约束检测阈值（默认 0.8） */
  overConstraintThreshold?: number
}

/**
 * 快照级诊断器
 *
 * 分析一系列 EvaluationPoint，检测进化过程中的异常模式。
 */
export class EvolutionDiagnostics {
  private readonly collapseThreshold: number
  private readonly overConstraintThreshold: number

  constructor(config?: DiagnosticsConfig) {
    this.collapseThreshold = config?.collapseThreshold ?? EVOLUTION_ASSESSMENT_THRESHOLDS.COLLAPSE_THRESHOLD
    this.overConstraintThreshold = config?.overConstraintThreshold ?? EVOLUTION_ASSESSMENT_THRESHOLDS.OVER_CONSTRAINT_THRESHOLD
  }

  /**
   * 检测中间崩溃
   *
   * 遍历评估点序列，检测 replay score 是否突然大幅下降。
   * 借鉴 SEAGym 的发现：AHE 在第4个 epoch 后 replay performance
   * 一度跌到 6/80，之后又恢复。
   *
   * @param points - 评估点序列（按时间排序）
   * @returns 崩溃报告
   */
  detectCollapse(points: EvaluationPoint[]): CollapseReport {
    if (points.length < 2) {
      return {
        collapsed: false,
        collapseEpochIndex: null,
        preCollapseScore: null,
        collapseScore: null,
        recoveryScore: null,
        collapseType: null,
        severity: 0,
        description: '评估点不足，无法检测崩溃',
      }
    }

    // 提取 replay 分数序列
    const replayScores = points
      .map(p => ({
        epochIndex: p.epochIndex,
        score: p.evaluations.replay?.score ?? p.evaluations.update_validation?.score ?? null,
      }))
      .filter(s => s.score !== null)

    if (replayScores.length < 2) {
      return {
        collapsed: false,
        collapseEpochIndex: null,
        preCollapseScore: null,
        collapseScore: null,
        recoveryScore: null,
        collapseType: null,
        severity: 0,
        description: 'replay 分数不足，无法检测崩溃',
      }
    }

    // 检测分数突然下降
    for (let i = 1; i < replayScores.length; i++) {
      const prev = replayScores[i - 1]!
      const curr = replayScores[i]!
      const prevScore = prev.score!
      const currScore = curr.score!
      const dropRatio = prevScore > 0 ? (prevScore - currScore) / prevScore : 0

      if (dropRatio >= this.collapseThreshold && currScore < prevScore * (1 - this.collapseThreshold)) {
        // 检测到崩溃，检查是否已恢复
        const laterScores = replayScores.slice(i + 1)
        const recoveryScore = laterScores.length > 0
          ? Math.max(...laterScores.map(s => s.score!))
          : null

        // 判断崩溃类型
        const collapseType = this.inferCollapseType(prevScore, currScore, points)

        const severity = this.calculateCollapseSeverity(dropRatio, currScore)

        const description = `Epoch ${curr.epochIndex} 检测到崩溃: ` +
          `分数从 ${prevScore.toFixed(4)} 降至 ${currScore.toFixed(4)} ` +
          `（下降 ${(dropRatio * 100).toFixed(1)}%）` +
          (recoveryScore !== null ? `，后续恢复至 ${recoveryScore.toFixed(4)}` : '，未恢复')

        logger.warn(description)

        return {
          collapsed: true,
          collapseEpochIndex: curr.epochIndex,
          preCollapseScore: prevScore,
          collapseScore: currScore,
          recoveryScore,
          collapseType,
          severity,
          description,
        }
      }
    }

    return {
      collapsed: false,
      collapseEpochIndex: null,
      preCollapseScore: null,
      collapseScore: null,
      recoveryScore: null,
      collapseType: null,
      severity: 0,
      description: '未检测到崩溃',
    }
  }

  /**
   * 检查工具路径完整性
   *
   * 检查 Skill 的工具调用路径是否完整。
   * 借鉴 SEAGym 的发现：harness evolution 修改了 middleware/runtime contract，
   * 导致 message construction 出现系统性错误。
   */
  checkToolPathIntegrity(skill: StrategySkill): IntegrityReport {
    const failedPaths: Array<{ path: string; reason: string }> = []

    // 检查 Skill 的 subResources 是否完整
    if (skill.subResources) {
      for (const [key, resource] of Object.entries(skill.subResources)) {
        if (!resource || (typeof resource === 'string' && resource.trim().length === 0)) {
          failedPaths.push({
            path: `subResources.${key}`,
            reason: '子资源为空或缺失',
          })
        }
      }
    }

    // 检查 Skill 的 description 是否存在
    if (!skill.description || skill.description.trim().length === 0) {
      failedPaths.push({
        path: 'description',
        reason: 'Skill 描述为空',
      })
    }

    return {
      passed: failedPaths.length === 0,
      checkedPaths: (skill.subResources ? Object.keys(skill.subResources).length : 0) + 1,
      failedPaths,
    }
  }

  /**
   * 检测过度约束
   *
   * 检查进化是否导致 Skill 变得过于严格，
   * 例如 validation 逻辑变得过度约束。
   */
  detectOverConstraint(points: EvaluationPoint[]): OverConstraintReport {
    const indicators: OverConstraintReport['indicators'] = []

    if (points.length < 2) {
      return { detected: false, indicators }
    }

    // 检查 update_validation 分数是否持续为 0（所有 Patch 都被拒绝）
    const recentPoints = points.slice(-5)
    const zeroValidationCount = recentPoints.filter(
      p => (p.evaluations.update_validation?.score ?? 0) === 0
    ).length

    if (zeroValidationCount >= 3) {
      indicators.push({
        name: 'zero_validation_rate',
        value: zeroValidationCount / recentPoints.length,
        threshold: this.overConstraintThreshold,
        description: `最近 ${recentPoints.length} 个评估点中 ${zeroValidationCount} 个 validation 分数为 0`,
      })
    }

    // 检查 harmful 标签比例是否过高
    const harmfulCount = recentPoints.filter(
      p => p.updateAssessment?.label === 'harmful'
    ).length

    if (harmfulCount >= 3) {
      indicators.push({
        name: 'harmful_rate',
        value: harmfulCount / recentPoints.length,
        threshold: this.overConstraintThreshold,
        description: `最近 ${recentPoints.length} 个评估点中 ${harmfulCount} 个被标记为 harmful`,
      })
    }

    return {
      detected: indicators.length > 0,
      indicators,
    }
  }

  /**
   * 推断崩溃类型
   */
  private inferCollapseType(
    _preScore: number,
    _currScore: number,
    _points: EvaluationPoint[],
  ): CollapseReport['collapseType'] {
    // 简化实现：基于分数下降幅度推断
    // 实际实现可以分析 harness diff 来更精确地判断
    return 'score_drop'
  }

  /**
   * 计算崩溃严重程度（1-5）
   */
  private calculateCollapseSeverity(dropRatio: number, currentScore: number): number {
    let severity = 2 // 默认中等

    if (dropRatio >= 0.5) severity = 5
    else if (dropRatio >= 0.3) severity = 4
    else if (dropRatio >= 0.2) severity = 3

    // 如果当前分数接近 0，额外加 1
    if (currentScore < 0.1) severity = Math.min(5, severity + 1)

    return severity
  }
}