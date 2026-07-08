/**
 * PatchGenerator — Patch 生成器
 *
 * 根据诊断结果生成候选 patch，并验证其有效性。
 * 实现 SkillOpt 的核心机制：
 * 1. 文本学习率：每次修改幅度有限
 * 2. 验证集接受：只有通过验证才合并
 * 3. 拒绝编辑缓冲区：记录被拒绝的编辑，避免重复
 *
 * @module evolution/patch/generator
 */

import type {
  SkillPatch,
  PatchType,
  PatchChange,
  PatchValidation,
  PatchValidationDetails,
  ReplayResult,
  PatchGenerator as IPatchGenerator,
} from '../../types/patch'
import type { Diagnosis, DiagnosisCategory, FailureLog } from '../../types/diagnosis'
import type { StrategySkill, SkillRegistry } from '../../types/skill'
import { EVOLUTION_THRESHOLDS } from '../../config'
import { ReplayValidator } from './replay-validator'

/** 默认文本学习率（修改幅度限制） */
const DEFAULT_EDIT_MAGNITUDE = EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE

/** 学习率容差 */
const LEARNING_RATE_TOLERANCE = EVOLUTION_THRESHOLDS.LEARNING_RATE_TOLERANCE

/**
 * Patch 生成器实现
 *
 * 根据诊断结果生成修改提案，控制修改幅度在学习率预算内，
 * 并通过回放验证来确保 patch 的有效性。
 */
export class PatchGenerator implements IPatchGenerator {
  /** 回放验证器（可选，注入后使用真实回放验证） */
  private replayValidator?: ReplayValidator

  /** 设置回放验证器 */
  setReplayValidator(validator: ReplayValidator): void {
    this.replayValidator = validator
  }
  /**
   * 生成候选 patch
   *
   * 根据诊断结果，生成对 Skill 的修改提案。
   * 修改幅度由文本学习率控制，避免过度修改。
   *
   * @param diagnosis - 诊断结果
   * @param currentSkill - 当前 Skill 实例
   * @returns 生成的 patch
   */
  generate(diagnosis: Diagnosis, currentSkill: StrategySkill): SkillPatch {
    // 根据诊断类别确定修改类型
    const patchType = this.determinePatchType(diagnosis.category)

    // 根据严重程度确定修改幅度
    const editMagnitude = this.calculateEditMagnitude(diagnosis.severity)

    // 生成具体的修改内容
    const changes = this.generateChanges(diagnosis, patchType, currentSkill)

    return {
      id: `patch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      skillId: diagnosis.skillId,
      baseVersion: currentSkill.version,
      type: patchType,
      changes,
      editMagnitude,
      diagnosis,
      createdAt: Date.now(),
    }
  }

  /**
   * 验证 patch
   *
   * 在 held-out 日志上回放 patch，验证其有效性。
   * 只有通过验证的 patch 才能合并到 Skill 中。
   *
   * @param patch - 待验证的 patch
   * @param heldOutLogs - held-out 失败日志
   * @returns 验证结果
   */
  validate(patch: SkillPatch, heldOutLogs: FailureLog[]): PatchValidation {
    // 在 held-out 日志上回放
    const replayResults: ReplayResult[] = heldOutLogs.map(log => {
      // 模拟回放：检查 patch 是否能修复该失败
      const wouldFix = this.wouldPatchFixFailure(patch, log)
      const delta = wouldFix ? 1 : -1

      return {
        logId: log.sessionId,
        originalSuccess: false, // 失败日志，原始结果为 false
        replaySuccess: wouldFix,
        delta,
      }
    })

    // 计算验证分数
    const score = this.calculateValidationScore(replayResults)

    // 检查是否引入回退
    const hasRegression = replayResults.some(r => r.delta < 0)

    // 检查修改幅度是否在学习率预算内
    const withinBudget = patch.editMagnitude <= DEFAULT_EDIT_MAGNITUDE + LEARNING_RATE_TOLERANCE

    const details: PatchValidationDetails = {
      replayResults,
      hasRegression,
      withinBudget,
    }

    const passed = score > 0 && !hasRegression && withinBudget

    return {
      passed,
      score,
      details,
      failureReason: passed ? undefined : this.getFailureReason(score, hasRegression, withinBudget),
    }
  }

  /**
   * 异步验证 patch（使用真实回放验证）
   *
   * 将 Patch 应用到 Skill 后，用原始输入重新执行，
   * 对比输出是否改善。如果回放验证器未设置，降级到同步的模拟验证。
   *
   * @param patch - 待验证的 patch
   * @param heldOutLogs - held-out 失败日志
   * @param currentSkill - 当前 Skill 实例
   * @param skillRegistry - Skill 注册表（可选）
   * @returns 验证结果
   */
  async validateAsync(
    patch: SkillPatch,
    heldOutLogs: FailureLog[],
    currentSkill: StrategySkill,
    skillRegistry?: SkillRegistry,
  ): Promise<PatchValidation> {
    // 如果有回放验证器，使用真实回放
    if (this.replayValidator) {
      try {
        const replayResult = await this.replayValidator.validate(
          patch,
          heldOutLogs,
          currentSkill,
          skillRegistry,
        )

        // 将 ReplayValidationResult 转换为 PatchValidation
        const replayResults: ReplayResult[] = replayResult.replayDetails.map(d => ({
          logId: d.logId,
          originalSuccess: d.originalSuccess,
          replaySuccess: d.replaySuccess,
          delta: d.delta,
        }))

        const withinBudget = patch.editMagnitude <= DEFAULT_EDIT_MAGNITUDE + LEARNING_RATE_TOLERANCE

        return {
          passed: replayResult.passed,
          score: replayResult.score,
          details: {
            replayResults,
            hasRegression: replayResult.hasRegression,
            withinBudget,
          },
          failureReason: replayResult.failureReason,
        }
      } catch (error) {
        // 真实回放失败，降级到同步模拟验证
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.warn(`[PatchGenerator] 真实回放验证失败，降级到模拟验证: ${errorMsg}`)
        return this.validate(patch, heldOutLogs)
      }
    }

    // 没有回放验证器，降级到同步模拟验证
    return this.validate(patch, heldOutLogs)
  }

  /**
   * 确定修改类型
   *
   * 根据诊断类别，确定最合适的修改类型。
   * 从安全到风险排序：parameter-update < strategy-update < code-update
   */
  private determinePatchType(category: DiagnosisCategory): PatchType {
    switch (category) {
      case 'threshold-misconfigured':
        // 阈值参数配置不当 → 参数更新（最安全）
        return 'parameter-update'

      case 'strategy-inappropriate':
        // 策略选择不合适 → 策略描述更新
        return 'strategy-update'

      case 'missing-coverage':
        // 缺少对某种情况的处理 → 可能需要添加子资源
        return 'resource-add'

      case 'incorrect-logic':
        // 逻辑错误 → 代码实现更新（风险最高）
        return 'code-update'

      case 'performance-degradation':
        // 性能退化 → 可能需要移除低效的资源
        return 'strategy-update'

      default:
        return 'parameter-update'
    }
  }

  /**
   * 计算修改幅度
   *
   * 根据严重程度确定修改幅度，但不超过学习率预算。
   */
  private calculateEditMagnitude(severity: number): number {
    // 严重程度 1-5，映射到修改幅度 0.1-0.5
    const magnitude = severity * 0.1

    // 不超过默认学习率
    return Math.min(magnitude, DEFAULT_EDIT_MAGNITUDE)
  }

  /**
   * 生成具体的修改内容
   *
   * 根据诊断结果和修改类型，生成具体的修改操作列表。
   */
  private generateChanges(
    diagnosis: Diagnosis,
    patchType: PatchType,
    currentSkill: StrategySkill,
  ): PatchChange[] {
    const changes: PatchChange[] = []

    switch (patchType) {
      case 'parameter-update': {
        // 参数更新：修改 SKILL.md 中的参数值
        changes.push({
          path: `skills/${diagnosis.skillId}/SKILL.md#参数`,
          operation: 'replace',
          oldValue: currentSkill.description ?? null,
          newValue: {
            action: 'adjust-threshold',
            basedOn: diagnosis.problem,
          },
          description: `根据诊断调整参数：${diagnosis.suggestedFix}`,
        })
        break
      }

      case 'strategy-update': {
        // 策略更新：修改 Skill 的描述和策略逻辑
        changes.push({
          path: `skills/${diagnosis.skillId}/SKILL.md#策略`,
          operation: 'replace',
          oldValue: currentSkill.description,
          newValue: this.generateUpdatedDescription(diagnosis, currentSkill),
          description: `更新策略描述：${diagnosis.suggestedFix}`,
        })
        break
      }

      case 'code-update': {
        // 代码更新：修改 Skill 的执行逻辑
        changes.push({
          path: `src/skills/${diagnosis.skillId}.ts#execute`,
          operation: 'replace',
          oldValue: currentSkill.description ?? null,
          newValue: {
            action: 'fix-logic',
            problem: diagnosis.problem,
            fix: diagnosis.suggestedFix,
          },
          description: `修复逻辑错误：${diagnosis.suggestedFix}`,
        })
        break
      }

      case 'resource-add': {
        // 添加子资源
        changes.push({
          path: `skills/${diagnosis.skillId}/strategies/${diagnosis.category}.md`,
          operation: 'add',
          newValue: {
            title: `处理 ${diagnosis.category} 的策略`,
            content: diagnosis.suggestedFix,
          },
          description: `添加子资源以覆盖缺失情况：${diagnosis.suggestedFix}`,
        })
        break
      }

      case 'resource-remove': {
        // 移除子资源
        changes.push({
          path: `skills/${diagnosis.skillId}/strategies/unused.md`,
          operation: 'delete',
          oldValue: null,
          newValue: null,
          description: `移除不再需要的子资源`,
        })
        break
      }
    }

    return changes
  }

  /**
   * 生成更新后的描述
   *
   * 根据诊断结果，在当前描述基础上添加改进说明。
   */
  private generateUpdatedDescription(
    diagnosis: Diagnosis,
    currentSkill: StrategySkill,
  ): string {
    const addition = `[v${currentSkill.version + 1} 改进] ${diagnosis.suggestedFix}`
    return `${currentSkill.description} ${addition}`
  }

  /**
   * 判断 patch 是否能修复失败
   *
   * P0-16: 增强验证逻辑
   * - 关键词重叠阈值从 >0 提高到 >=50%（至少 50% 的失败关键词被 Patch 描述覆盖）
   * - code-update 类型 Patch 必须通过回放验证（ReplayValidator）
   * - 语义相似度检查：至少 50% 的失败关键词被 Patch 描述覆盖
   */
  private wouldPatchFixFailure(patch: SkillPatch, log: FailureLog): boolean {
    // Skill ID 必须匹配
    if (patch.skillId !== log.skillId) return false

    // 如果归因为 execution-lapse，patch 无法修复
    if (log.attribution.type === 'execution-lapse') return false

    // P0-16: code-update 类型 Patch 必须通过回放验证
    // 如果没有回放验证器，code-update 类型 Patch 默认不通过模拟验证
    if (patch.type === 'code-update' && !this.replayValidator) {
      return false
    }

    // 检查诊断类别是否匹配
    const categoryMatch = patch.diagnosis.category === this.inferCategoryFromFailure(log)

    // 增加内容匹配检查：patch 的修改描述应与失败日志相关
    const patchDescription = patch.changes
      .map(c => c.description)
      .join(' ')
      .toLowerCase()
    const failureText = log.failure.toLowerCase()

    // 检查关键词重叠
    const patchKeywords = new Set(patchDescription.split(/\s+/))
    const failureKeywords = new Set(
      failureText.split(/\s+/).filter(k => k.length > 2),
    )

    if (failureKeywords.size === 0) {
      // 失败日志无有效关键词，仅靠类别匹配
      return categoryMatch
    }

    let keywordOverlap = 0
    for (const keyword of patchKeywords) {
      if (failureKeywords.has(keyword) && keyword.length > 2) {
        keywordOverlap++
      }
    }

    // P0-16: 语义相似度检查 — 至少 50% 的失败关键词被 Patch 描述覆盖
    const overlapRatio = keywordOverlap / failureKeywords.size
    const semanticThreshold = Math.ceil(failureKeywords.size * 0.5)

    // 类别匹配或关键词重叠达到阈值（至少 50% 的失败关键词被覆盖），认为可以修复
    return categoryMatch || (keywordOverlap >= semanticThreshold && overlapRatio >= 0.5)
  }

  /**
   * 从失败日志推断问题类别
   */
  private inferCategoryFromFailure(log: FailureLog): DiagnosisCategory {
    const failure = log.failure.toLowerCase()

    if (failure.includes('threshold') || failure.includes('阈值')) {
      return 'threshold-misconfigured'
    }
    if (failure.includes('strategy') || failure.includes('策略')) {
      return 'strategy-inappropriate'
    }
    if (failure.includes('missing') || failure.includes('缺少')) {
      return 'missing-coverage'
    }
    if (failure.includes('logic') || failure.includes('逻辑')) {
      return 'incorrect-logic'
    }
    if (failure.includes('performance') || failure.includes('性能')) {
      return 'performance-degradation'
    }

    return 'strategy-inappropriate'
  }

  /**
   * 计算验证分数
   *
   * 正数表示改进，负数表示退化。
   */
  private calculateValidationScore(replayResults: ReplayResult[]): number {
    if (replayResults.length === 0) return 0

    const totalDelta = replayResults.reduce((sum, r) => sum + r.delta, 0)
    return totalDelta / replayResults.length
  }

  /**
   * 获取验证失败原因
   */
  private getFailureReason(
    score: number,
    hasRegression: boolean,
    withinBudget: boolean,
  ): string {
    const reasons: string[] = []

    if (score <= 0) {
      reasons.push('验证分数为负，patch 未带来改进')
    }
    if (hasRegression) {
      reasons.push('引入了回退（新版本在旧场景上表现变差）')
    }
    if (!withinBudget) {
      reasons.push('修改幅度超出学习率预算')
    }

    return reasons.join('；')
  }
}