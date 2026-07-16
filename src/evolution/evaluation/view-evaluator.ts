/**
 * EvolutionViewEvaluator — 多视角评测框架
 *
 * 借鉴 SEAGym 的多视角评测机制，在进化过程中从多个视角评估
 * Skill 的表现，暴露 reusable improvement、overfitting、forgetting、
 * cost changes 和 reliability shifts。
 *
 * SEAGym 对应：
 * - train batch: 训练任务执行
 * - update-validation: 冻结中间 snapshot 评估
 * - ID transfer: 同分布未见任务
 * - OOD transfer: 分布外任务
 * - replay: 回放旧任务检测遗忘
 * - cost records: 成本追踪
 *
 * @module evolution/evaluation/view-evaluator
 */

import type {
  ViewName,
  ViewEvaluation,
  EvaluationPoint,
} from '../../types/evaluation-point.js'
import type { FeedbackSignal } from '../../types/feedback.js'
import type { ExecutionEvent } from '../../types/context.js'
import type { StrategySkill, SkillRegistry } from '../../types/skill.js'
import type { FailureLog } from '../../types/diagnosis.js'
import type { SkillPatch } from '../../types/patch.js'
import type { EvolutionCostRecord } from '../../types/evaluation-point.js'
import type { OutputEvaluator, QualityScore } from './output-evaluator.js'
import type { EvolutionCostTracker } from './cost-tracker.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('EvolutionViewEvaluator')

/** 视角评测器配置 */
export interface ViewEvaluatorConfig {
  /** 是否启用 update_validation 视角（默认 true） */
  enableUpdateValidation?: boolean
  /** 是否启用 id_transfer 视角（默认 false） */
  enableIdTransfer?: boolean
  /** 是否启用 ood_transfer 视角（默认 false） */
  enableOodTransfer?: boolean
  /** 是否启用 replay 视角（默认 true） */
  enableReplay?: boolean
  /** 是否启用 cost 视角（默认 true） */
  enableCost?: boolean
  /** 输出质量评估器（可选） */
  outputEvaluator?: OutputEvaluator
  /** 成本追踪器（可选） */
  costTracker?: EvolutionCostTracker
}

/** 视角评测输入 */
export interface ViewEvaluationInput {
  /** 当前 Skill */
  currentSkill: StrategySkill
  /** Skill 注册表 */
  skillRegistry: SkillRegistry
  /** held-out 失败日志 */
  heldOutLogs: FailureLog[]
  /** 当前 Patch（如果正在验证） */
  patch?: SkillPatch
  /** 反馈信号（用于 ID/OOD transfer） */
  feedbackSignals: FeedbackSignal[]
  /** 执行事件 */
  executionLogs: ExecutionEvent[]
  /** 历史评估点（用于 replay 视角） */
  previousPoints: EvaluationPoint[]
}

/**
 * 多视角评测框架
 *
 * 管理五个评测视角，在每个评估点运行启用的视角，
 * 收集各视角的评估结果。
 */
export class EvolutionViewEvaluator {
  private readonly config: Required<Pick<ViewEvaluatorConfig,
    'enableUpdateValidation' | 'enableIdTransfer' | 'enableOodTransfer' | 'enableReplay' | 'enableCost'
  >> & {
    outputEvaluator?: OutputEvaluator
    costTracker?: EvolutionCostTracker
  }

  constructor(config?: ViewEvaluatorConfig) {
    this.config = {
      enableUpdateValidation: config?.enableUpdateValidation ?? true,
      enableIdTransfer: config?.enableIdTransfer ?? false,
      enableOodTransfer: config?.enableOodTransfer ?? false,
      enableReplay: config?.enableReplay ?? true,
      enableCost: config?.enableCost ?? true,
      outputEvaluator: config?.outputEvaluator,
      costTracker: config?.costTracker,
    }
  }

  /**
   * 运行所有启用的评测视角
   *
   * @param input - 视角评测输入
   * @returns 各视角的评估结果
   */
  async evaluateViews(input: ViewEvaluationInput): Promise<Partial<Record<ViewName, ViewEvaluation>>> {
    const results: Partial<Record<ViewName, ViewEvaluation>> = {}
    const startTime = Date.now()

    // update_validation 视角：在 held-out 日志上验证 Patch
    if (this.config.enableUpdateValidation) {
      results.update_validation = await this.evaluateUpdateValidation(input)
    }

    // id_transfer 视角：用同分布但未参与进化的信号测试
    if (this.config.enableIdTransfer) {
      results.id_transfer = await this.evaluateIdTransfer(input)
    }

    // ood_transfer 视角：用分布外信号测试
    if (this.config.enableOodTransfer) {
      results.ood_transfer = await this.evaluateOodTransfer(input)
    }

    // replay 视角：回放历史评估点的任务，检测遗忘
    if (this.config.enableReplay) {
      results.replay = await this.evaluateReplay(input)
    }

    // cost 视角：记录成本指标
    if (this.config.enableCost) {
      results.cost = this.evaluateCost()
    }

    const duration = Date.now() - startTime
    logger.info(
      `多视角评测完成: ${Object.keys(results).join(', ')}，耗时 ${duration}ms`
    )

    return results
  }

  /** 获取已启用的视角列表 */
  getEnabledViews(): ViewName[] {
    const views: ViewName[] = []
    if (this.config.enableUpdateValidation) views.push('update_validation')
    if (this.config.enableIdTransfer) views.push('id_transfer')
    if (this.config.enableOodTransfer) views.push('ood_transfer')
    if (this.config.enableReplay) views.push('replay')
    if (this.config.enableCost) views.push('cost')
    return views
  }

  /**
   * update_validation 视角评测
   *
   * 在 held-out 日志上验证当前 Skill 的表现，
   * 衡量进化更新是否带来阶段性提升。
   */
  private async evaluateUpdateValidation(input: ViewEvaluationInput): Promise<ViewEvaluation> {
    const startTime = Date.now()

    // 使用 OutputEvaluator 评估当前 Skill 在 held-out 日志上的表现
    let score = 0
    let successCount = 0
    const numTasks = input.heldOutLogs.length

    if (this.config.outputEvaluator && numTasks > 0) {
      const scores: number[] = []
      for (const log of input.heldOutLogs) {
        try {
          const result = this.config.outputEvaluator.evaluateStructure({
            skillId: log.skillId,
            success: !log.failure,
            output: log.output,
            duration: 0,
          })
          scores.push(result.structure)
          if (result.structure > 0.5) successCount++
        } catch {
          scores.push(0)
        }
      }
      score = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0
    }

    return {
      viewName: 'update_validation',
      score,
      successRate: numTasks > 0 ? successCount / numTasks : 0,
      numTasks,
      numSuccesses: successCount,
      details: { heldOutLogCount: numTasks },
      duration: Date.now() - startTime,
    }
  }

  /**
   * id_transfer 视角评测
   *
   * 使用同分布但未参与进化的反馈信号测试，
   * 衡量更新是否能迁移到同分布但未见过的任务。
   */
  private async evaluateIdTransfer(input: ViewEvaluationInput): Promise<ViewEvaluation> {
    const startTime = Date.now()

    // 从反馈信号中筛选未参与进化的信号（source=explicit 的信号通常未参与聚类）
    const idSignals = input.feedbackSignals.filter(s => s.source === 'explicit')
    const numTasks = idSignals.length
    let successCount = 0

    // 简化实现：基于信号的置信度估算成功率
    for (const signal of idSignals) {
      if (signal.confidence >= 0.5) successCount++
    }

    const score = numTasks > 0 ? successCount / numTasks : 0

    return {
      viewName: 'id_transfer',
      score,
      successRate: score,
      numTasks,
      numSuccesses: successCount,
      details: { idSignalCount: numTasks },
      duration: Date.now() - startTime,
    }
  }

  /**
   * ood_transfer 视角评测
   *
   * 使用分布外的反馈信号测试，
   * 衡量更新是否能迁移到分布外任务。
   */
  private async evaluateOodTransfer(input: ViewEvaluationInput): Promise<ViewEvaluation> {
    const startTime = Date.now()

    // 从反馈信号中筛选不同类型的信号（跨类型 = 分布外）
    // 例如：如果进化主要基于 doom-loop 信号，则 user-negative 信号是 OOD
    const signalTypes = new Set(input.feedbackSignals.map(s => s.type))
    const oodSignals = input.feedbackSignals.filter(s => {
      // 简化：将 positive 信号视为 OOD（因为进化通常由负反馈驱动）
      return s.type === 'user-positive' || s.type === 'task-completed' ||
             s.type === 'tool-adopted' || s.type === 'compression-effective' ||
             s.type === 'error-recovered'
    })

    const numTasks = oodSignals.length
    let successCount = 0

    for (const signal of oodSignals) {
      if (signal.confidence >= 0.5) successCount++
    }

    const score = numTasks > 0 ? successCount / numTasks : 0

    return {
      viewName: 'ood_transfer',
      score,
      successRate: score,
      numTasks,
      numSuccesses: successCount,
      details: { oodSignalCount: numTasks, signalTypes: [...signalTypes] },
      duration: Date.now() - startTime,
    }
  }

  /**
   * replay 视角评测
   *
   * 回放历史评估点的任务，检测是否出现遗忘。
   * 借鉴 SEAGym 的 replay diagnostics。
   */
  private async evaluateReplay(input: ViewEvaluationInput): Promise<ViewEvaluation> {
    const startTime = Date.now()

    // 从历史评估点中提取 replay 任务
    const previousReplayResults: Array<{ score: number; success: boolean }> = []

    for (const point of input.previousPoints) {
      const replayEval = point.evaluations.replay
      if (replayEval) {
        previousReplayResults.push({
          score: replayEval.score,
          success: replayEval.successRate > 0.5,
        })
      }
    }

    const numTasks = previousReplayResults.length
    const successCount = previousReplayResults.filter(r => r.success).length
    const score = numTasks > 0
      ? previousReplayResults.reduce((sum, r) => sum + r.score, 0) / numTasks
      : 0

    // 检测遗忘：如果历史任务的成功率下降
    const hasForgetting = this.detectForgetting(input.previousPoints)

    return {
      viewName: 'replay',
      score,
      successRate: numTasks > 0 ? successCount / numTasks : 0,
      numTasks,
      numSuccesses: successCount,
      details: { hasForgetting, previousPointCount: input.previousPoints.length },
      duration: Date.now() - startTime,
    }
  }

  /**
   * cost 视角评测
   *
   * 记录当前的成本指标。
   */
  private evaluateCost(): ViewEvaluation {
    const startTime = Date.now()

    if (this.config.costTracker) {
      const snapshot = this.config.costTracker.snapshot()
      return {
        viewName: 'cost',
        score: 1, // cost 视角不产生分数，固定为 1
        successRate: 1,
        numTasks: 0,
        numSuccesses: 0,
        details: { cost: snapshot },
        duration: Date.now() - startTime,
      }
    }

    return {
      viewName: 'cost',
      score: 1,
      successRate: 1,
      numTasks: 0,
      numSuccesses: 0,
      details: { costTrackerAvailable: false },
      duration: Date.now() - startTime,
    }
  }

  /**
   * 检测遗忘
   *
   * 对比连续评估点的 replay 分数，如果分数持续下降则认为存在遗忘。
   */
  private detectForgetting(points: EvaluationPoint[]): boolean {
    const replayScores = points
      .map(p => p.evaluations.replay?.score)
      .filter((s): s is number => s !== undefined && s !== null)

    if (replayScores.length < 2) return false

    // 检查最近的分数是否比之前低
    const latest = replayScores[replayScores.length - 1]!
    const previous = replayScores[replayScores.length - 2]!

    return latest < previous
  }
}