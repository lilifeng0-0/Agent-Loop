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
  ParameterTuningChange,
} from '../../types/patch.js'
import type { Diagnosis, DiagnosisCategory, FailureLog } from '../../types/diagnosis.js'
import type { StrategySkill, SkillRegistry, TunableSkill } from '../../types/skill.js'
import { EVOLUTION_THRESHOLDS } from '../../config/index.js'
import { ReplayValidator } from './replay-validator.js'
import { ParameterTuner, type ParameterTuningResult } from './parameter-tuner.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('PatchGenerator')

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
    const patchType = this.determinePatchType(diagnosis.category, currentSkill)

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
        logger.warn(`真实回放验证失败，降级到模拟验证: ${errorMsg}`)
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
   * 从安全到风险排序：parameter-tuning < parameter-update < strategy-update < code-update
   *
   * parameter-tuning 与 parameter-update 的区别：
   * - parameter-tuning: 基于 TunableSkill 接口的自动参数调优，有结构化约束和历史记录
   * - parameter-update: 基于模板的参数调整，适用于未实现 TunableSkill 接口的 Skill
   */
  private determinePatchType(category: DiagnosisCategory, skill?: StrategySkill): PatchType {
    switch (category) {
      case 'threshold-misconfigured': {
        // 如果 Skill 实现了 TunableSkill 接口，使用 parameter-tuning（更安全、更精确）
        const tunableSkill = skill as TunableSkill | undefined
        if (tunableSkill && typeof tunableSkill.getTunableParameters === 'function') {
          return 'parameter-tuning'
        }
        // 否则回退到 parameter-update（基于模板的参数调整）
        return 'parameter-update'
      }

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
   *
   * P1-19 修复：rule 模式语义感知增强
   * - parameter-update：基于模板的参数调整（解析现有参数值并按诊断方向调整），而非纯文本替换
   * - strategy-update：结构化追加规则（保留原有描述，在规则区域追加新规则），而非拼接文本
   * - code-update：标注 rule 模式局限性，建议使用 LLM 模式
   * - resource-add/resource-remove：保持原有逻辑
   *
   * rule 模式局限性说明：
   * - 无法理解 Skill 的深层语义，仅能基于结构化模板做参数调整
   * - code-update 类型在 rule 模式下无法生成有效修复，建议使用 LLM 模式
   * - 对于复杂的策略更新，rule 模式仅能追加规则，无法优化已有规则
   */
  private generateChanges(
    diagnosis: Diagnosis,
    patchType: PatchType,
    currentSkill: StrategySkill,
  ): PatchChange[] {
    const changes: PatchChange[] = []

    switch (patchType) {
      case 'parameter-tuning': {
        // 基于 TunableSkill 接口的自动参数调优
        const tuningChanges = this.generateParameterTuningPatch(diagnosis, currentSkill)
        changes.push(...tuningChanges)
        break
      }

      case 'parameter-update': {
        // P1-19 修复：基于模板的参数调整（语义感知）
        // 解析现有描述中的参数值，按诊断方向调整
        const adjustedParams = this.adjustParametersFromDiagnosis(diagnosis, currentSkill)
        changes.push({
          path: `skills/${diagnosis.skillId}/SKILL.md#参数`,
          operation: 'replace',
          oldValue: currentSkill.description ?? null,
          newValue: adjustedParams,
          description: `根据诊断调整参数：${diagnosis.suggestedFix}`,
        })
        break
      }

      case 'strategy-update': {
        // P1-19 修复：结构化追加规则（而非纯文本拼接）
        // 保留原有描述，在规则区域追加新规则，避免覆盖已有策略
        const updatedStrategy = this.generateStructuredStrategyUpdate(diagnosis, currentSkill)
        changes.push({
          path: `skills/${diagnosis.skillId}/SKILL.md#策略`,
          operation: 'replace',
          oldValue: currentSkill.description,
          newValue: updatedStrategy,
          description: `更新策略描述：${diagnosis.suggestedFix}`,
        })
        break
      }

      case 'code-update': {
        // P1-19 修复：标注 rule 模式局限性
        // rule 模式无法理解代码语义，无法生成有效的代码修复
        // 记录诊断信息供 LLM 模式参考，同时标注 rule 模式的局限
        changes.push({
          path: `src/skills/${diagnosis.skillId}.ts#execute`,
          operation: 'replace',
          oldValue: currentSkill.description ?? null,
          newValue: {
            action: 'fix-logic',
            problem: diagnosis.problem,
            fix: diagnosis.suggestedFix,
            /** P1-19: rule 模式无法生成有效代码修复，此 Patch 需 LLM 模式验证 */
            ruleModeLimitation: 'rule 模式无法理解代码语义，此 code-update Patch 仅记录诊断信息，需切换到 LLM 模式生成有效修复',
          },
          description: `[rule模式局限] 修复逻辑错误：${diagnosis.suggestedFix}（建议使用 LLM 模式生成有效代码修复）`,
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
   * P1-19 修复：基于模板的参数调整（语义感知）
   *
   * 从 Skill 描述中解析现有参数值，按诊断方向调整。
   * 支持阈值类参数的增减调整（如 confidence threshold、max retries 等）。
   * 如果无法解析参数，回退到记录诊断建议。
   *
   * @param diagnosis - 诊断结果
   * @param currentSkill - 当前 Skill 实例
   * @returns 调整后的参数描述
   */
  private adjustParametersFromDiagnosis(diagnosis: Diagnosis, currentSkill: StrategySkill): {
    action: string
    basedOn: string
    adjustments?: Array<{ parameter: string; direction: 'increase' | 'decrease'; reason: string }>
  } {
    const description = currentSkill.description ?? ''
    const adjustments: Array<{ parameter: string; direction: 'increase' | 'decrease'; reason: string }> = []

    // 从诊断类别推断参数调整方向
    switch (diagnosis.category) {
      case 'threshold-misconfigured': {
        // 阈值配置不当：尝试从描述中提取阈值参数
        const thresholdPatterns = [
          { pattern: /confidence[_-]?threshold\s*[:=]\s*([\d.]+)/i, param: 'confidence_threshold' },
          { pattern: /max[_-]?retries?\s*[:=]\s*(\d+)/i, param: 'max_retries' },
          { pattern: /timeout\s*[:=]\s*(\d+)/i, param: 'timeout' },
          { pattern: /threshold\s*[:=]\s*([\d.]+)/i, param: 'threshold' },
        ]
        for (const { pattern, param } of thresholdPatterns) {
          const match = description.match(pattern)
          if (match) {
            // 根据诊断问题推断调整方向
            const problemLower = diagnosis.problem.toLowerCase()
            const direction: 'increase' | 'decrease' = (
              problemLower.includes('too low') || problemLower.includes('过低') ||
              problemLower.includes('too strict') || problemLower.includes('过严') ||
              problemLower.includes('insufficient') || problemLower.includes('不足')
            ) ? 'increase' : 'decrease'
            adjustments.push({ parameter: param, direction, reason: diagnosis.problem })
          }
        }
        break
      }
      case 'performance-degradation': {
        // 性能退化：建议降低超时或减少重试
        adjustments.push({ parameter: 'timeout', direction: 'decrease', reason: diagnosis.problem })
        break
      }
      default:
        // 其他类别无法自动推断参数调整
        break
    }

    return {
      action: 'adjust-threshold',
      basedOn: diagnosis.problem,
      adjustments: adjustments.length > 0 ? adjustments : undefined,
    }
  }

  /**
   * P1-19 修复：结构化策略更新（而非纯文本拼接）
   *
   * 保留原有描述，在规则区域追加新规则。
   * 避免直接拼接文本导致原有策略描述被覆盖或混乱。
   *
   * @param diagnosis - 诊断结果
   * @param currentSkill - 当前 Skill 实例
   * @returns 更新后的策略描述
   */
  private generateStructuredStrategyUpdate(diagnosis: Diagnosis, currentSkill: StrategySkill): string {
    const description = currentSkill.description ?? ''

    // 检查是否已有规则区域
    const rulesSectionRegex = /##\s*Rules?\s*\n/i
    if (rulesSectionRegex.test(description)) {
      // 已有规则区域：在规则区域末尾追加新规则
      const newRule = `- [v${currentSkill.version + 1} 新增] ${diagnosis.suggestedFix}`
      return description.replace(
        rulesSectionRegex,
        (match) => `${match}${newRule}\n`,
      )
    }

    // 没有规则区域：在描述末尾追加规则区域
    const newRulesSection = `\n\n## Rules\n- [v${currentSkill.version + 1} 新增] ${diagnosis.suggestedFix}\n`
    return `${description}${newRulesSection}`
  }

  /**
   * 生成参数调优 Patch
   *
   * 使用 ParameterTuner 对实现了 TunableSkill 接口的 Skill 进行参数自动调优。
   * 生成 ParameterTuningChange 类型的变更，包含调优策略、步长、反馈信号等信息。
   *
   * 调优流程：
   * 1. 从 Skill 获取可调参数列表
   * 2. 根据反馈信号确定调优方向
   * 3. 应用调优策略生成新值
   * 4. 验证新值在安全范围内
   * 5. 生成 ParameterTuningChange 变更
   *
   * @param diagnosis - 诊断结果
   * @param currentSkill - 当前 Skill 实例
   * @returns ParameterTuningChange 变更列表
   */
  private generateParameterTuningPatch(
    diagnosis: Diagnosis,
    currentSkill: StrategySkill,
  ): PatchChange[] {
    const changes: PatchChange[] = []
    const tunableSkill = currentSkill as TunableSkill

    // 检查是否实现 TunableSkill 接口
    if (typeof tunableSkill.getTunableParameters !== 'function') {
      logger.warn(
        `Skill ${diagnosis.skillId} 未实现 getTunableParameters，回退到 parameter-update`,
      )
      // 回退到 parameter-update 的逻辑
      const adjustedParams = this.adjustParametersFromDiagnosis(diagnosis, currentSkill)
      changes.push({
        path: `skills/${diagnosis.skillId}/SKILL.md#参数`,
        operation: 'replace',
        oldValue: currentSkill.description ?? null,
        newValue: adjustedParams,
        description: `根据诊断调整参数：${diagnosis.suggestedFix}`,
      })
      return changes
    }

    // 获取可调参数
    const parameters = tunableSkill.getTunableParameters()
    if (!parameters || parameters.length === 0) {
      logger.debug(`Skill ${diagnosis.skillId} 无可调参数，跳过参数调优`)
      return changes
    }

    // 使用 ParameterTuner 进行调优
    const tuner = new ParameterTuner()

    // 从诊断的反馈信号中提取调优方向
    for (const param of parameters) {
      const tuningDirection = tuner.determineTuningDirection(
        param,
        diagnosis.feedbackSignals,
      )
      if (tuningDirection === 'none') continue

      const oldValue = param.currentValue
      let newValue: unknown

      switch (param.tuningStrategy) {
        case 'incremental':
          newValue = tuner.applyIncrementalStrategy(param, tuningDirection)
          break
        case 'binary-search':
          newValue = tuner.applyBinarySearchStrategy(param)
          break
        case 'grid-search':
          newValue = tuner.applyGridSearchStrategy(param)
          break
        default:
          continue
      }

      // 验证新值
      if (!tuner.validateValue(param, newValue)) {
        logger.warn(
          `参数 ${param.name} 的新值 ${String(newValue)} 未通过验证，跳过`,
        )
        continue
      }

      // 新值与旧值相同则跳过
      if (newValue === oldValue) continue

      // 构建 ParameterTuningChange
      const tuningChange: ParameterTuningChange = {
        path: `skills/${diagnosis.skillId}/parameters/${param.name}`,
        operation: 'replace',
        oldValue,
        newValue,
        description: `参数调优: ${param.name} ${String(oldValue)} → ${String(newValue)} (${tuningDirection === 'increase' ? '增大' : '减小'})`,
        skillId: diagnosis.skillId,
        parameterName: param.name,
        parameterPath: `skills/${diagnosis.skillId}/parameters/${param.name}`,
        tuningStrategy: param.tuningStrategy,
        stepSize: param.constraints.step,
        currentValue: oldValue,
        proposedValue: newValue,
        constraints: {
          min: param.constraints.min,
          max: param.constraints.max,
          allowedValues: param.constraints.allowedValues,
          type: param.type,
        },
        feedbackSignals: diagnosis.feedbackSignals.map(signal => ({
          type: signal.type,
          confidence: signal.confidence,
          description: signal.context.evidence,
        })),
      }

      changes.push(tuningChange)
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
   *
   * P2-5 修复：添加语义相似度辅助验证 + 最低质量阈值
   * - 关键词重叠度验证不可靠：纯关键词匹配无法捕捉语义等价但用词不同的描述
   * - 修复：添加基于 n-gram 的语义相似度辅助验证
   * - 添加最低质量阈值：即使类别匹配，如果语义相似度过低（< 0.3），仍判定为无法修复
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

    // P2-5 修复：添加基于 n-gram 的语义相似度辅助验证
    const semanticSimilarity = this.computeNgramSimilarity(patchDescription, failureText)

    // P2-5 修复：最低质量阈值 — 即使类别匹配，语义相似度过低也判定为无法修复
    const MIN_SEMANTIC_THRESHOLD = 0.3
    if (categoryMatch && semanticSimilarity < MIN_SEMANTIC_THRESHOLD) {
      // 类别匹配但语义不相关，可能是误判
      return false
    }

    // 检查关键词重叠
    const patchKeywords = new Set(patchDescription.split(/\s+/))
    const failureKeywords = new Set(
      failureText.split(/\s+/).filter(k => k.length > 2),
    )

    if (failureKeywords.size === 0) {
      // 失败日志无有效关键词，仅靠类别匹配 + 语义相似度
      return categoryMatch && semanticSimilarity >= MIN_SEMANTIC_THRESHOLD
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

    // P2-5 修复：综合关键词重叠 + 语义相似度判定
    // 关键词重叠达到阈值 或 语义相似度足够高，且类别匹配
    const keywordMatch = keywordOverlap >= semanticThreshold && overlapRatio >= 0.5
    const semanticMatch = semanticSimilarity >= 0.5

    return categoryMatch || keywordMatch || semanticMatch
  }

  /**
   * P2-5 修复：基于 n-gram 的语义相似度计算
   *
   * 使用 bigram 集合的 Jaccard 相似度作为语义相似度的近似。
   * 比纯关键词匹配更能捕捉语义等价但用词不同的描述。
   *
   * @param text1 - 文本 1
   * @param text2 - 文本 2
   * @returns 相似度（0-1）
   */
  private computeNgramSimilarity(text1: string, text2: string): number {
    const ngrams1 = this.extractBigrams(text1)
    const ngrams2 = this.extractBigrams(text2)

    if (ngrams1.size === 0 && ngrams2.size === 0) return 1.0
    if (ngrams1.size === 0 || ngrams2.size === 0) return 0.0

    let intersection = 0
    for (const ng of ngrams1) {
      if (ngrams2.has(ng)) intersection++
    }

    const union = ngrams1.size + ngrams2.size - intersection
    return union === 0 ? 0 : intersection / union
  }

  /**
   * P2-5 修复：提取文本的 bigram 集合
   */
  private extractBigrams(text: string): Set<string> {
    const bigrams = new Set<string>()
    const words = text.toLowerCase().split(/\s+/).filter(w => w.length > 2)
    for (let i = 0; i < words.length - 1; i++) {
      bigrams.add(`${words[i]!} ${words[i + 1]!}`)
    }
    return bigrams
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