/**
 * ABTestBridge — A/B 测试桥接器
 *
 * 将进化引擎的 Patch 转换为 A/B 测试框架可理解的格式，
 * 并将 A/B 测试结果转换为进化引擎可理解的验证结果。
 *
 * 核心职责：
 * 1. 判断 Patch 是否需要 A/B 测试（基于 PatchType 的策略分级）
 * 2. 将 SkillPatch 转换为 ABTestConfig
 * 3. 将 ABTestResult 转换为 PatchValidation
 *
 * 策略分级：
 * - 必须通过 A/B 测试：strategy-update、parameter-tuning、code-update
 * - 建议通过 A/B 测试：parameter-update、config-update
 * - 可选 A/B 测试：resource-add、resource-remove
 *
 * @module evolution/patch/ab-test-bridge
 */

import type { SkillPatch, PatchValidation, PatchValidationDetails } from '../../types/patch.js'
import type { SkillRegistry, SkillId } from '../../types/skill.js'
import type { ABTestConfig, ABTestResult, TestTask, MetricType } from '../../ab-test/types.js'
import type { SkillVersion } from '../../types/version.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('ABTestBridge')

// ─── A/B 测试策略分级 ─────────────────────────────────────────

/**
 * A/B 测试必要性级别
 *
 * - required：必须通过 A/B 测试才能合并
 * - recommended：建议通过 A/B 测试，跳过时记录警告
 * - optional：可选 A/B 测试，默认跳过
 */
export type ABTestNecessity = 'required' | 'recommended' | 'optional'

/**
 * A/B 测试策略配置
 *
 * 定义每种 PatchType 对应的 A/B 测试必要性级别。
 */
export interface ABTestStrategyConfig {
  /** 各 PatchType 的 A/B 测试必要性级别 */
  necessityByPatchType: Partial<Record<SkillPatch['type'], ABTestNecessity>>
  /** 评估指标列表（默认使用成功率、Token 效率、错误率） */
  metrics: MetricType[]
  /** 每组样本数（默认 30） */
  sampleSize: number
  /** 显著性水平（默认 0.05） */
  significanceLevel: number
  /** 运行模式（默认 sequential，验证场景更稳定） */
  runMode: 'parallel' | 'sequential'
  /** 验证超时时间（毫秒，默认 120000） */
  validationTimeout: number
}

/**
 * 默认 A/B 测试策略配置
 */
export const DEFAULT_AB_TEST_STRATEGY: ABTestStrategyConfig = {
  necessityByPatchType: {
    // 必须通过 A/B 测试
    'strategy-update': 'required',
    'parameter-tuning': 'required',
    'code-update': 'required',
    // 建议通过 A/B 测试
    'parameter-update': 'recommended',
    'config-update': 'recommended',
    // 可选 A/B 测试
    'resource-add': 'optional',
    'resource-remove': 'optional',
  },
  metrics: ['success_rate', 'token_efficiency', 'error_rate'],
  sampleSize: 30,
  significanceLevel: 0.05,
  runMode: 'sequential',
  validationTimeout: 120000,
}

// ─── A/B 测试验证结果 ─────────────────────────────────────────

/**
 * A/B 测试验证结果
 *
 * 包含是否应该采纳新版本、验证摘要和原始测试结果。
 */
export interface ABTestValidationResult {
  /** 是否应该采纳新版本 */
  shouldAdopt: boolean
  /** 验证摘要 */
  summary: string
  /** 原始 A/B 测试结果（如果执行了测试） */
  testResult: ABTestResult | null
  /** 是否跳过了 A/B 测试（可选/建议级别时可能跳过） */
  skipped: boolean
  /** 跳过原因 */
  skipReason?: string
}

// ─── ABTestBridge 类 ──────────────────────────────────────────

/**
 * A/B 测试桥接器
 *
 * 将进化引擎的 Patch 转换为 A/B 测试框架可理解的格式，
 * 并将 A/B 测试结果转换为进化引擎可理解的验证结果。
 */
export class ABTestBridge {
  /** A/B 测试策略配置 */
  private readonly strategy: ABTestStrategyConfig

  constructor(strategy?: Partial<ABTestStrategyConfig>) {
    this.strategy = { ...DEFAULT_AB_TEST_STRATEGY, ...strategy }
  }

  /**
   * 判断 Patch 是否需要 A/B 测试
   *
   * 基于 PatchType 的策略分级决定：
   * - required：必须执行
   * - recommended：默认执行，但可通过配置跳过
   * - optional：默认跳过，但可通过配置启用
   *
   * @param patch - Skill Patch
   * @param forceABTest - 是否强制执行 A/B 测试（忽略策略分级）
   * @returns 是否需要 A/B 测试
   */
  shouldRunABTest(patch: SkillPatch, forceABTest = false): boolean {
    if (forceABTest) return true

    const necessity = this.getNecessity(patch.type)
    // required 和 recommended 都执行 A/B 测试
    // optional 默认跳过
    return necessity === 'required' || necessity === 'recommended'
  }

  /**
   * 获取 PatchType 对应的 A/B 测试必要性级别
   *
   * @param patchType - Patch 类型
   * @returns 必要性级别
   */
  getNecessity(patchType: SkillPatch['type']): ABTestNecessity {
    return this.strategy.necessityByPatchType[patchType] ?? 'optional'
  }

  /**
   * 将 SkillPatch 转换为 ABTestConfig
   *
   * 从 Patch 中提取必要信息，构建 A/B 测试配置。
   * 需要当前 Skill 的版本信息作为对照组（variantA），
   * Patch 产生的版本作为实验组（variantB）。
   *
   * @param patch - Skill Patch
   * @param currentSkill - 当前 Skill 实例（用于获取版本信息）
   * @param skillRegistry - Skill 注册表（可选，用于获取额外信息）
   * @returns A/B 测试配置，如果无法构建则返回 null
   */
  patchToTestConfig(
    patch: SkillPatch,
    currentSkill: { id: SkillId; version: number },
    _skillRegistry?: SkillRegistry,
  ): ABTestConfig | null {
    // 构建对照组版本（当前版本）
    const variantA: SkillVersion = {
      skillId: patch.skillId,
      version: currentSkill.version,
      createdAt: Date.now(),
      metrics: {
        successRate: 0,
        avgDuration: 0,
        avgTokenCost: 0,
        sampleSize: 0,
        lastUpdated: Date.now(),
      },
      status: 'active',
      crossBackendStatus: 'unverified',
    }

    // 构建实验组版本（Patch 后的版本）
    const variantB: SkillVersion = {
      skillId: patch.skillId,
      version: patch.baseVersion + 1,
      parentVersion: currentSkill.version,
      createdAt: Date.now(),
      metrics: {
        successRate: 0,
        avgDuration: 0,
        avgTokenCost: 0,
        sampleSize: 0,
        lastUpdated: Date.now(),
      },
      status: 'active',
      crossBackendStatus: 'unverified',
    }

    // 从 Patch 的诊断信息中生成测试任务
    const taskSet = this.generateTestTasksFromPatch(patch)
    if (taskSet.length === 0) {
      logger.warn(`无法从 Patch ${patch.id} 生成测试任务，跳过 A/B 测试`)
      return null
    }

    const testConfig: ABTestConfig = {
      testId: `evolution-ab-${patch.id}-${Date.now()}`,
      skillId: patch.skillId,
      variantA,
      variantB,
      taskSet,
      sampleSize: this.strategy.sampleSize,
      metrics: this.strategy.metrics,
      significanceLevel: this.strategy.significanceLevel,
      runMode: this.strategy.runMode,
    }

    return testConfig
  }

  /**
   * 将 ABTestResult 转换为 PatchValidation
   *
   * A/B 测试的结果需要转换为进化管线统一的 PatchValidation 格式，
   * 以便在 evolve() 方法中统一处理。
   *
   * @param result - A/B 测试结果
   * @param patch - 原始 Patch
   * @returns Patch 验证结果
   */
  testResultToValidation(result: ABTestResult, patch: SkillPatch): PatchValidation {
    const shouldAdopt = result.recommendation === 'adopt'
    const isSignificant = result.statisticalSignificance.isSignificant
    const effectSize = result.statisticalSignificance.effectSize

    // 构建回放结果（从 A/B 测试结果中提取）
    const replayResults = result.variantBResults.taskResults.map((taskResult, index) => ({
      logId: taskResult.taskId,
      originalSuccess: index < result.variantAResults.taskResults.length
        ? result.variantAResults.taskResults[index]!.success
        : false,
      replaySuccess: taskResult.success,
      delta: taskResult.success ? 1 : -1,
    }))

    // 检测回归：实验组在对照组成功的场景上失败
    const hasRegression = replayResults.some(
      r => r.originalSuccess && !r.replaySuccess,
    )

    // 计算验证分数
    // 正数表示改进，负数表示退化
    // 基于效应量和建议方向
    const score = shouldAdopt
      ? Math.min(1, Math.abs(effectSize))
      : isSignificant
        ? -Math.min(1, Math.abs(effectSize))
        : 0

    const passed = shouldAdopt && !hasRegression

    const details: PatchValidationDetails = {
      replayResults,
      hasRegression,
      withinBudget: patch.editMagnitude <= 0.5, // 使用默认学习率预算
    }

    return {
      passed,
      score,
      details,
      failureReason: passed
        ? undefined
        : this.buildFailureReason(result, hasRegression),
    }
  }

  /**
   * 从 Patch 生成测试任务
   *
   * 基于 Patch 的诊断信息生成测试任务。
   * 如果 Patch 有诊断依据，使用诊断中的问题描述作为测试输入；
   * 否则生成通用测试任务。
   *
   * @param patch - Skill Patch
   * @returns 测试任务列表
   */
  private generateTestTasksFromPatch(patch: SkillPatch): TestTask[] {
    const tasks: TestTask[] = []

    // 从诊断信息中生成测试任务
    if (patch.diagnosis) {
      // 基于问题描述生成测试任务
      const problem = patch.diagnosis.problem || '未知问题'
      tasks.push({
        taskId: `task-patch-${patch.id}-diagnosis`,
        description: `基于诊断的测试任务：${problem}`,
        input: [{
          role: 'user' as const,
          content: [{ type: 'text' as const, text: problem }],
          timestamp: Date.now(),
        }],
        timeout: this.strategy.validationTimeout,
      })

      // 基于建议修复生成测试任务
      if (patch.diagnosis.suggestedFix) {
        tasks.push({
          taskId: `task-patch-${patch.id}-fix`,
          description: `基于修复建议的测试任务：${patch.diagnosis.suggestedFix}`,
          input: [{
            role: 'user' as const,
            content: [{ type: 'text' as const, text: patch.diagnosis.suggestedFix }],
            timestamp: Date.now(),
          }],
          timeout: this.strategy.validationTimeout,
        })
      }
    }

    // 从 Patch 的变更描述中生成测试任务
    for (let i = 0; i < patch.changes.length; i++) {
      const change = patch.changes[i]!
      if (change.description) {
        tasks.push({
          taskId: `task-patch-${patch.id}-change-${i}`,
          description: `基于变更的测试任务：${change.description}`,
          input: [{
            role: 'user' as const,
            content: [{ type: 'text' as const, text: change.description }],
            timestamp: Date.now(),
          }],
          timeout: this.strategy.validationTimeout,
        })
      }
    }

    // 如果没有生成任何测试任务，创建一个通用任务
    if (tasks.length === 0) {
      tasks.push({
        taskId: `task-patch-${patch.id}-generic`,
        description: `通用测试任务 - ${patch.skillId}`,
        input: [{
          role: 'user' as const,
          content: [{ type: 'text' as const, text: `测试 ${patch.skillId} Skill 的 Patch` }],
          timestamp: Date.now(),
        }],
        timeout: this.strategy.validationTimeout,
      })
    }

    return tasks
  }

  /**
   * 构建验证失败原因
   *
   * @param result - A/B 测试结果
   * @param hasRegression - 是否存在回归
   * @returns 失败原因描述
   */
  private buildFailureReason(result: ABTestResult, hasRegression: boolean): string {
    const reasons: string[] = []

    if (result.recommendation === 'reject') {
      reasons.push('A/B 测试建议拒绝新版本')
    } else if (result.recommendation === 'inconclusive') {
      reasons.push('A/B 测试结果不明确，需要更多数据')
    }

    if (!result.statisticalSignificance.isSignificant) {
      reasons.push(`差异不具统计显著性 (p=${result.statisticalSignificance.pValue.toFixed(4)})`)
    }

    if (hasRegression) {
      reasons.push('新版本在部分场景上引入回归')
    }

    if (result.confidence < 0.5) {
      reasons.push(`置信度过低 (${(result.confidence * 100).toFixed(1)}%)`)
    }

    return reasons.length > 0
      ? `A/B 测试未通过: ${reasons.join('；')}`
      : 'A/B 测试未通过'
  }
}