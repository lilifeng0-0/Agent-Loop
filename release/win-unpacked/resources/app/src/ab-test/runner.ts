/**
 * A/B 测试运行器
 *
 * 核心职责：
 * 1. 接收 ABTestConfig，分别用 variantA 和 variantB 运行测试任务
 * 2. 收集所有指标数据（成功率、Token 使用、执行时间、错误率等）
 * 3. 调用统计分析器进行显著性检验
 * 4. 返回 ABTestResult
 *
 * 支持 parallel 和 sequential 两种运行模式：
 * - parallel：两组变体同时运行（更快，但资源消耗更大）
 * - sequential：先运行 A 组，再运行 B 组（更稳定）
 *
 * @module ab-test/runner
 */

import type { ABTestConfig, ABTestResult, VariantResult, TaskResult } from './types.js'
import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, TokenUsage } from '../types/context.js'
import type { Message } from '../types/message.js'
import { multiMetricTest, makeRecommendation, computeConfidence, mean } from './statistics.js'
import { DEFAULT_METRIC_META } from './types.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('Runner')

/**
 * Skill 执行器接口
 *
 * 抽象 Skill 的执行方式，使测试运行器不依赖具体的 Skill 实现。
 * 默认实现使用 StrategySkill.execute()，但可替换为 Mock。
 */
export interface SkillExecutor {
  /**
   * 执行 Skill
   *
   * @param skillId - Skill ID
   * @param version - 版本号
   * @param input - 输入消息
   * @param timeout - 超时时间（毫秒）
   * @returns 执行结果
   */
  execute(
    skillId: SkillId,
    version: number,
    input: Message[],
    timeout: number,
  ): Promise<SkillExecutionOutput>
}

/**
 * Skill 执行输出
 *
 * 统一的执行输出格式，包含成功状态、Token 使用、执行时间等。
 */
export interface SkillExecutionOutput {
  /** 是否成功 */
  success: boolean
  /** Token 使用情况 */
  tokenUsage: TokenUsage
  /** 执行时间（毫秒） */
  executionTime: number
  /** 工具调用次数 */
  toolCallCount: number
  /** 工具调用成功次数 */
  toolCallSuccessCount: number
  /** 错误消息列表 */
  errorMessages: string[]
}

/**
 * 默认 Skill 执行器
 *
 * 使用 StrategySkill.execute() 执行 Skill，
 * 需要提供 Skill 实例映射。
 */
export class DefaultSkillExecutor implements SkillExecutor {
  private skills: Map<string, StrategySkill> = new Map()

  constructor(
    skills: StrategySkill[],
  ) {
    for (const skill of skills) {
      this.skills.set(`${skill.id}@${skill.version}`, skill)
    }
  }

  async execute(
    skillId: SkillId,
    version: number,
    input: Message[],
    timeout: number,
  ): Promise<SkillExecutionOutput> {
    const key = `${skillId}@${version}`
    const skill = this.skills.get(key)

    if (!skill) {
      return {
        success: false,
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        executionTime: 0,
        toolCallCount: 0,
        toolCallSuccessCount: 0,
        errorMessages: [`Skill "${key}" 未找到`],
      }
    }

    // 构建执行上下文
    const context: SkillContext = {
      messages: input,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      modelConfig: { model: 'test', maxTokens: 4096 },
      tools: [],
      workingDirectory: process.cwd(),
      sessionId: `ab-test-${Date.now()}`,
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: {},
    }

    const startTime = Date.now()

    try {
      // 带超时的执行
      const result = await Promise.race([
        skill.execute(context),
        createTimeout(timeout, `Skill 执行超时（${timeout}ms）`),
      ])

      const executionTime = Date.now() - startTime

      return {
        success: result.success,
        tokenUsage: result.tokenCost ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        executionTime,
        toolCallCount: extractToolCallCount(result),
        toolCallSuccessCount: extractToolCallSuccessCount(result),
        errorMessages: result.error ? [result.error.message] : [],
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const executionTime = Date.now() - startTime
      const errorMsg = error instanceof Error ? error.message : String(error)

      return {
        success: false,
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        executionTime,
        toolCallCount: 0,
        toolCallSuccessCount: 0,
        errorMessages: [errorMsg],
      }
    }
  }
}

/**
 * 创建超时 Promise
 */
function createTimeout(ms: number, message: string): Promise<never> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(message)), ms)
  })
}

/**
 * 从 SkillResult 中提取工具调用次数
 */
function extractToolCallCount(result: SkillResult): number {
  const output = result.output as Record<string, unknown> | null
  if (output && typeof output === 'object' && 'toolCallCount' in output) {
    return typeof output.toolCallCount === 'number' ? output.toolCallCount : 0
  }
  return 0
}

/**
 * 从 SkillResult 中提取工具调用成功次数
 */
function extractToolCallSuccessCount(result: SkillResult): number {
  const output = result.output as Record<string, unknown> | null
  if (output && typeof output === 'object' && 'toolCallSuccessCount' in output) {
    return typeof output.toolCallSuccessCount === 'number' ? output.toolCallSuccessCount : 0
  }
  return 0
}

/**
 * A/B 测试运行器
 *
 * 协调 A/B 测试的执行流程：
 * 1. 对每个测试任务，分别用 variantA 和 variantB 运行
 * 2. 收集所有指标数据
 * 3. 调用统计分析器进行显著性检验
 * 4. 返回完整的测试结果
 */
export class ABTestRunner {
  /** Skill 执行器 */
  private executor: SkillExecutor

  constructor(executor: SkillExecutor) {
    this.executor = executor
  }

  /**
   * 运行 A/B 测试
   *
   * @param config - 测试配置
   * @returns 测试结果
   */
  async runTest(config: ABTestConfig): Promise<ABTestResult> {
    // 根据运行模式选择执行策略
    const [variantAResults, variantBResults] = config.runMode === 'parallel'
      ? await this.runParallel(config)
      : await this.runSequential(config)

    // 统计分析
    const metricResults = multiMetricTest(
      variantAResults.taskResults,
      variantBResults.taskResults,
      config.metrics,
      config.significanceLevel,
    )

    // 综合建议
    const metricsWithDirection = config.metrics.map(m => ({
      type: m,
      direction: DEFAULT_METRIC_META[m].direction,
    }))
    const recommendation = makeRecommendation(metricResults, metricsWithDirection)

    // 置信度
    const confidence = computeConfidence(metricResults)

    // 取主指标（第一个指标）的统计结果作为整体显著性
    const primaryMetric = config.metrics[0]!
    const primaryStatResult = metricResults.get(primaryMetric)!

    return {
      testId: config.testId,
      variantAResults,
      variantBResults,
      statisticalSignificance: primaryStatResult,
      recommendation,
      confidence,
      config,
      completedAt: Date.now(),
    }
  }

  /**
   * 并行运行两组变体
   */
  private async runParallel(
    config: ABTestConfig,
  ): Promise<[VariantResult, VariantResult]> {
    const [resultsA, resultsB] = await Promise.all([
      this.runVariant(config, 'A'),
      this.runVariant(config, 'B'),
    ])
    return [resultsA, resultsB]
  }

  /**
   * 顺序运行两组变体
   */
  private async runSequential(
    config: ABTestConfig,
  ): Promise<[VariantResult, VariantResult]> {
    const resultsA = await this.runVariant(config, 'A')
    const resultsB = await this.runVariant(config, 'B')
    return [resultsA, resultsB]
  }

  /**
   * 运行单个变体
   *
   * 对所有测试任务运行指定变体的 Skill，收集结果。
   *
   * @param config - 测试配置
   * @param variant - 'A' 或 'B'
   * @returns 变体结果
   */
  private async runVariant(
    config: ABTestConfig,
    variant: 'A' | 'B',
  ): Promise<VariantResult> {
    const version = variant === 'A' ? config.variantA : config.variantB
    const taskResults: TaskResult[] = []

    // 对每个任务运行 sampleSize 次
    for (const task of config.taskSet) {
      for (let sample = 0; sample < config.sampleSize; sample++) {
        const taskResult = await this.runSingleTask(
          config.skillId,
          version.version,
          task,
        )
        taskResults.push(taskResult)
      }
    }

    // 汇总统计
    const successes = taskResults.filter(r => r.success).length
    const failures = taskResults.length - successes
    const avgTokenUsage = mean(taskResults.map(r => r.tokenUsage.totalTokens))
    const avgExecutionTime = mean(taskResults.map(r => r.executionTime))
    const errorRate = failures / taskResults.length

    // 工具调用准确率
    const totalToolCalls = taskResults.reduce((sum, r) => sum + r.toolCallCount, 0)
    const totalToolSuccesses = taskResults.reduce((sum, r) => sum + r.toolCallSuccessCount, 0)
    const toolCallAccuracy = totalToolCalls > 0 ? totalToolSuccesses / totalToolCalls : 1

    return {
      successes,
      failures,
      avgTokenUsage,
      avgExecutionTime,
      errorRate,
      toolCallAccuracy,
      taskResults,
    }
  }

  /**
   * 运行单个测试任务
   *
   * @param skillId - Skill ID
   * @param version - 版本号
   * @param task - 测试任务
   * @returns 任务结果
   */
  private async runSingleTask(
    skillId: SkillId,
    version: number,
    task: import('./types.js').TestTask,
  ): Promise<TaskResult> {
    const output = await this.executor.execute(
      skillId,
      version,
      task.input,
      task.timeout,
    )

    return {
      taskId: task.taskId,
      success: output.success,
      tokenUsage: output.tokenUsage,
      executionTime: output.executionTime,
      toolCallCount: output.toolCallCount,
      toolCallSuccessCount: output.toolCallSuccessCount,
      errorMessages: output.errorMessages,
    }
  }
}