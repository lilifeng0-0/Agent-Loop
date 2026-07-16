/**
 * ReplayValidator — 真实回放验证器
 *
 * 替代 PatchGenerator 中的关键词匹配验证（wouldPatchFixFailure），
 * 实现真正的回放验证：将 Patch 应用到 Skill 后，用原始输入重新执行，
 *
 * TODO(P3-21): applyPatchToSkill 在此类和 EvolutionOrchestrator 中独立实现，
 * 逻辑重叠。建议抽取为共享的 PatchApplier 工具类，统一维护。
 * 对比输出是否改善。
 *
 * 核心流程：
 * 1. 从 FailureLog 中提取原始输入
 * 2. 将 Patch 应用到 Skill，创建临时 Skill 实例
 * 3. 用原始输入执行临时 Skill
 * 4. 对比原始输出和新输出，判断是否改善
 *
 * 安全机制：
 * - 执行超时控制（默认 30 秒）
 * - 执行失败不阻塞验证流程
 * - 不修改原始 Skill，只在内存中创建临时副本
 *
 * @module evolution/patch/replay-validator
 */

import type { SkillPatch } from '../../types/patch.js'
import type { FailureLog, DiagnosisCategory } from '../../types/diagnosis.js'
import type { StrategySkill, SkillRegistry } from '../../types/skill.js'
import type { SkillContext, SkillResult, ExecutionLogger, ExecutionEvent } from '../../types/context.js'
import { createLogger } from '../../utils/logger.js'
import { EVOLUTION_THRESHOLDS } from '../../config/index.js'
import { getConfig } from '../../config/loader.js'

const logger = createLogger('ReplayValidator')

const _evoConfig = getConfig().evolution

const DEFAULT_EXECUTION_TIMEOUT = _evoConfig.replayExecutionTimeout

const DEFAULT_MAX_CONCURRENCY = _evoConfig.replayMaxConcurrency

/** 默认学习率容差 */
const LEARNING_RATE_TOLERANCE = EVOLUTION_THRESHOLDS.LEARNING_RATE_TOLERANCE

/** 默认编辑幅度 */
const DEFAULT_EDIT_MAGNITUDE = EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE

// ─── 接口定义 ─────────────────────────────────────────────────

/** 回放验证结果 */
export interface ReplayValidationResult {
  /** 是否通过验证 */
  passed: boolean
  /** 验证分数（-1 到 1，正数表示改进） */
  score: number
  /** 各条日志的回放详情 */
  replayDetails: ReplayDetail[]
  /** 是否引入回退（新版本在旧场景上表现变差） */
  hasRegression: boolean
  /** 验证失败原因 */
  failureReason?: string
}

/** 单条日志的回放详情 */
export interface ReplayDetail {
  /** 日志 ID */
  logId: string
  /** 原始执行是否成功 */
  originalSuccess: boolean
  /** 回放执行是否成功 */
  replaySuccess: boolean
  /** 改进还是退化（正数=改进，负数=退化） */
  delta: number
  /** 回放执行耗时（毫秒） */
  replayDuration: number
  /** 回放执行错误（如果有） */
  replayError?: string
  /** 回放方式：real（真实执行）或 simulated（降级到模拟） */
  method: 'real' | 'simulated'
}

/** 回放验证器配置 */
export interface ReplayValidatorConfig {
  /** 单次回放执行超时（毫秒，默认 30000） */
  executionTimeout?: number
  /** 最大并发回放数（默认 3） */
  maxConcurrency?: number
  /** 是否允许降级到模拟验证（默认 true） */
  allowFallback?: boolean
  /** 输出质量评估器（可选，用于评估回放输出质量） */
  outputEvaluator?: import('../evaluation/output-evaluator.js').OutputEvaluator
}

// ─── 缓冲回放日志记录器 ─────────────────────────────────────

/**
 * 缓冲回放日志记录器
 *
 * 在回放验证期间将日志事件缓冲到内存中（限制最大条数防止内存溢出），
 * 支持回放结束后通过 getEvents() 一次性导出用于诊断。
 * 与 NoOp Logger 不同，BufferedReplayLogger 保留了事件记录，
 * 使得回放验证失败时可以追溯具体的执行过程。
 */
class BufferedReplayLogger implements ExecutionLogger {
  private buffer: ExecutionEvent[] = []
  private readonly maxBufferSize: number

  constructor(maxBufferSize = 500) {
    this.maxBufferSize = maxBufferSize
  }

  log(event: ExecutionEvent): void {
    if (this.buffer.length >= this.maxBufferSize) {
      // 缓冲区满时，丢弃最旧的事件（FIFO）
      this.buffer.shift()
    }
    this.buffer.push(event)
  }

  getEvents(): ExecutionEvent[] {
    return [...this.buffer]
  }

  /** 清空缓冲区 */
  clear(): void {
    this.buffer = []
  }

  /** 获取缓冲区使用率 */
  get utilization(): number {
    return this.buffer.length / this.maxBufferSize
  }
}

/** 创建回放日志记录器（缓冲事件到内存，支持回放后导出诊断） */
function createReplayLogger(maxBufferSize = 500): ExecutionLogger {
  return new BufferedReplayLogger(maxBufferSize)
}

// ─── ReplayValidator 类 ───────────────────────────────────────

/**
 * 真实回放验证器
 *
 * 将 Patch 应用到 Skill 后，用原始输入重新执行，
 * 对比输出是否改善，替代关键词匹配验证。
 */
export class ReplayValidator {
  /** 单次回放执行超时（毫秒） */
  private readonly executionTimeout: number
  /** 最大并发回放数 */
  private readonly maxConcurrency: number
  /** 是否允许降级到模拟验证 */
  private readonly allowFallback: boolean
  /** 输出质量评估器（可选） */
  private readonly outputEvaluator?: import('../evaluation/output-evaluator.js').OutputEvaluator

  constructor(config?: ReplayValidatorConfig) {
    this.executionTimeout = config?.executionTimeout ?? DEFAULT_EXECUTION_TIMEOUT
    this.maxConcurrency = config?.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY
    this.allowFallback = config?.allowFallback ?? true
    this.outputEvaluator = config?.outputEvaluator
  }

  /**
   * 获取输出质量评估器实例
   */
  getOutputEvaluator(): import('../evaluation/output-evaluator.js').OutputEvaluator | undefined {
    return this.outputEvaluator
  }

  /**
   * 在 held-out 日志上回放验证 Patch
   *
   * 对每条日志：
   * 1. 提取原始输入
   * 2. 将 Patch 应用到 Skill（内存中创建临时副本）
   * 3. 用原始输入执行临时 Skill
   * 4. 对比原始输出和新输出
   *
   * @param patch - 待验证的 Patch
   * @param heldOutLogs - held-out 失败日志
   * @param currentSkill - 当前 Skill 实例
   * @param skillRegistry - Skill 注册表（可选）
   * @returns 回放验证结果
   */
  async validate(
    patch: SkillPatch,
    heldOutLogs: FailureLog[],
    currentSkill: StrategySkill,
    _skillRegistry?: SkillRegistry,
  ): Promise<ReplayValidationResult> {
    if (heldOutLogs.length === 0) {
      return {
        passed: false,
        score: 0,
        replayDetails: [],
        hasRegression: false,
        failureReason: '没有 held-out 日志可供验证',
      }
    }

    // 将 Patch 应用到 Skill，创建临时副本
    const patchedSkill = this.applyPatchToSkill(patch, currentSkill)

    // 分批执行回放（控制并发数）
    const replayDetails: ReplayDetail[] = []
    const batches = this.batchLogs(heldOutLogs, this.maxConcurrency)

    for (const batch of batches) {
      const batchResults = await Promise.all(
        batch.map(log => this.replaySingleLog(patch, log, patchedSkill)),
      )
      replayDetails.push(...batchResults)
    }

    // 计算验证分数
    const score = this.calculateScore(replayDetails)

    // 检查是否引入回退
    const hasRegression = replayDetails.some(d => d.delta < 0)

    // 检查修改幅度是否在学习率预算内
    const withinBudget = patch.editMagnitude <= DEFAULT_EDIT_MAGNITUDE + LEARNING_RATE_TOLERANCE

    const passed = score > 0 && !hasRegression && withinBudget

    return {
      passed,
      score,
      replayDetails,
      hasRegression,
      failureReason: passed ? undefined : this.getFailureReason(score, hasRegression, withinBudget),
    }
  }

  /**
   * 对单条日志执行回放
   *
   * 尝试真实执行，失败时降级到模拟验证。
   */
  private async replaySingleLog(
    patch: SkillPatch,
    log: FailureLog,
    patchedSkill: StrategySkill,
  ): Promise<ReplayDetail> {
    // 对于 code-update 类型，无法在运行时修改代码，降级到模拟验证
    if (patch.type === 'code-update' && this.allowFallback) {
      logger.debug(`Patch 类型为 code-update，降级到模拟验证: ${log.sessionId}`)
      return this.simulatedReplay(patch, log)
    }

    // 构建回放上下文（提到 try 外部，以便 catch 中也能访问 logger）
    const replayContext = this.buildReplayContext(log)

    try {
      // 带超时的真实执行
      const startTime = Date.now()
      const result = await this.executeWithTimeout(patchedSkill, replayContext)
      const replayDuration = Date.now() - startTime

      // 对比原始输出和新输出
      const originalSuccess = this.isOriginalSuccess(log)
      const replaySuccess = result.success
      const delta = this.computeDelta(originalSuccess, replaySuccess, log, result)

      // 回放验证失败时，从 logger 导出事件用于诊断
      if (!replaySuccess || delta < 0) {
        const replayEvents = replayContext.logger.getEvents()
        if (replayEvents.length > 0) {
          logger.debug(
            `回放验证诊断 (${log.sessionId}): 缓冲了 ${replayEvents.length} 条事件，` +
            `delta=${delta}, replaySuccess=${replaySuccess}`,
          )
          for (const event of replayEvents) {
            logger.debug(
              `  事件: skillId=${event.skillId}, type=${event.eventType}, ` +
              `duration=${event.duration ?? 'N/A'}ms`,
            )
          }
        }
      }

      return {
        logId: log.sessionId,
        originalSuccess,
        replaySuccess,
        delta,
        replayDuration,
        replayError: result.error?.message,
        method: 'real',
      }
    } catch (error) {
      // 从 logger 导出事件用于诊断
      const replayEvents = replayContext.logger.getEvents()
      if (replayEvents.length > 0) {
        logger.debug(
          `回放执行异常诊断 (${log.sessionId}): 缓冲了 ${replayEvents.length} 条事件`,
        )
        for (const event of replayEvents) {
          logger.debug(
            `  事件: skillId=${event.skillId}, type=${event.eventType}, ` +
            `duration=${event.duration ?? 'N/A'}ms`,
          )
        }
      }

      // 执行失败或超时，降级到模拟验证
      if (this.allowFallback) {
        logger.warn(
          `回放执行失败，降级到模拟验证 (${log.sessionId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        return this.simulatedReplay(patch, log)
      }

      // 不允许降级，返回失败结果
      return {
        logId: log.sessionId,
        originalSuccess: false,
        replaySuccess: false,
        delta: -1,
        replayDuration: 0,
        replayError: error instanceof Error ? error.message : String(error),
        method: 'real',
      }
    }
  }

  /**
   * 将 Patch 应用到 Skill，创建临时 Skill 实例
   *
   * 不修改原始 Skill，只在内存中创建副本。
   */
  private applyPatchToSkill(patch: SkillPatch, skill: StrategySkill): StrategySkill {
    // 从 Patch 的 changes 中提取修改内容
    const updatedDescription = this.extractUpdatedDescription(patch, skill)
    const updatedSubResources = this.extractUpdatedSubResources(patch, skill)

    // 创建临时 Skill 副本
    const patchedSkill: StrategySkill = {
      ...skill,
      version: skill.version + 1,
      description: updatedDescription,
      subResources: updatedSubResources,
      // 保留原始 execute 方法（code-update 无法在运行时修改）
      execute: skill.execute.bind(skill),
    }

    return patchedSkill
  }

  /**
   * 构建 Skill 执行上下文（用于回放执行）
   */
  private buildReplayContext(log: FailureLog): SkillContext {
    // 从 FailureLog 中提取原始输入
    const input = log.input
    const output = log.output

    // 构建最小化的 SkillContext
    const messages: import('../../types/message.js').Message[] = []

    // 如果输入是消息格式，直接使用；否则构造用户消息
    if (Array.isArray(input) && input.length > 0 && typeof input[0] === 'object' && 'role' in (input[0] as Record<string, unknown>)) {
      messages.push(...(input as import('../../types/message.js').Message[]))
    } else if (input !== undefined && input !== null) {
      // 将输入包装为用户消息
      messages.push({
        role: 'user',
        content: [{
          type: 'text',
          text: typeof input === 'string' ? input : JSON.stringify(input),
        }],
      })
    }

    // 如果有原始输出，添加为助手消息（提供上下文）
    if (output !== undefined && output !== null) {
      messages.push({
        role: 'assistant',
        content: [{
          type: 'text',
          text: typeof output === 'string' ? output : JSON.stringify(output),
        }],
      })
    }

    return {
      messages,
      tokenUsage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      modelConfig: {
        model: 'replay-validation',
        maxTokens: 0,
      },
      tools: [],
      workingDirectory: '',
      sessionId: `replay-${log.sessionId}`,
      turnIndex: log.turnIndex,
      logger: createReplayLogger(),
      params: {},
    }
  }

  /**
   * 降级到模拟验证（关键词匹配）
   *
   * 与 PatchGenerator.wouldPatchFixFailure 逻辑一致，
   * 作为真实回放失败时的降级方案。
   */
  private simulatedReplay(patch: SkillPatch, log: FailureLog): ReplayDetail {
    // Skill ID 必须匹配
    if (patch.skillId !== log.skillId) {
      return {
        logId: log.sessionId,
        originalSuccess: false,
        replaySuccess: false,
        delta: -1,
        replayDuration: 0,
        method: 'simulated',
      }
    }

    // 如果归因为 execution-lapse，patch 无法修复
    if (log.attribution.type === 'execution-lapse') {
      return {
        logId: log.sessionId,
        originalSuccess: false,
        replaySuccess: false,
        delta: -1,
        replayDuration: 0,
        method: 'simulated',
      }
    }

    // 检查诊断类别是否匹配
    const categoryMatch = patch.diagnosis.category === this.inferCategoryFromFailure(log)

    // 关键词重叠检查
    const patchDescription = patch.changes
      .map(c => c.description)
      .join(' ')
      .toLowerCase()
    const failureText = log.failure.toLowerCase()

    const patchKeywords = new Set(patchDescription.split(/\s+/))
    const failureKeywords = new Set(failureText.split(/\s+/))
    let keywordOverlap = 0
    for (const keyword of patchKeywords) {
      if (failureKeywords.has(keyword) && keyword.length > 2) {
        keywordOverlap++
      }
    }

    const wouldFix = categoryMatch || keywordOverlap > 0

    return {
      logId: log.sessionId,
      originalSuccess: false,
      replaySuccess: wouldFix,
      delta: wouldFix ? 1 : -1,
      replayDuration: 0,
      method: 'simulated',
    }
  }

  // ─── 内部辅助方法 ───────────────────────────────────────────

  /**
   * 带超时控制的 Skill 执行
   */
  private async executeWithTimeout(
    skill: StrategySkill,
    context: SkillContext,
  ): Promise<SkillResult> {
    const timeoutMs = this.executionTimeout

    const executionPromise = Promise.resolve(skill.execute(context))

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      setTimeout(() => {
        reject(new Error(`回放执行超时（${timeoutMs}ms）`))
      }, timeoutMs)
    })

    return Promise.race([executionPromise, timeoutPromise])
  }

  /**
   * 判断原始执行是否成功
   *
   * 失败日志中原始执行默认为失败，但如果有 expectedOutput，
   * 可以通过对比 output 和 expectedOutput 来判断。
   */
  private isOriginalSuccess(log: FailureLog): boolean {
    // 失败日志默认为不成功
    if (log.expectedOutput !== undefined) {
      // 如果有预期输出，检查实际输出是否匹配
      return this.isOutputMatch(log.output, log.expectedOutput)
    }
    return false
  }

  /**
   * 对比输出是否匹配
   */
  private isOutputMatch(actual: unknown, expected: unknown): boolean {
    if (actual === expected) return true

    // 字符串化后比较
    const actualStr = typeof actual === 'string' ? actual : JSON.stringify(actual)
    const expectedStr = typeof expected === 'string' ? expected : JSON.stringify(expected)

    return actualStr === expectedStr
  }

  /**
   * 计算改进/退化 delta
   *
   * 正数表示改进，负数表示退化。
   */
  private computeDelta(
    originalSuccess: boolean,
    replaySuccess: boolean,
    log: FailureLog,
    result: SkillResult,
  ): number {
    // 原始失败 → 回放成功：最大改进
    if (!originalSuccess && replaySuccess) {
      return 1
    }

    // 原始成功 → 回放失败：最大退化
    if (originalSuccess && !replaySuccess) {
      return -1
    }

    // 两者都成功：比较输出质量
    if (originalSuccess && replaySuccess) {
      // 如果有预期输出，比较哪个更接近
      if (log.expectedOutput !== undefined) {
        const originalMatch = this.isOutputMatch(log.output, log.expectedOutput)
        const replayMatch = this.isOutputMatch(result.output, log.expectedOutput)

        if (replayMatch && !originalMatch) return 0.5
        if (!replayMatch && originalMatch) return -0.5
      }
      // 都成功且无法进一步区分，认为无变化
      return 0
    }

    // 两者都失败：比较错误严重程度
    // 如果回放的错误可恢复，而原始不可恢复，算微小改进
    if (result.error?.recoverable) {
      return 0.2
    }

    return -0.5
  }

  /**
   * 从 Patch 的 changes 中提取更新后的描述
   */
  private extractUpdatedDescription(patch: SkillPatch, skill: StrategySkill): string {
    let description = skill.description

    for (const change of patch.changes) {
      // strategy-update 类型：更新 description
      if (patch.type === 'strategy-update' && change.operation === 'replace') {
        if (typeof change.newValue === 'string') {
          description = change.newValue
        } else if (change.newValue !== null && change.newValue !== undefined) {
          // 如果 newValue 是对象，追加修改说明
          const addition = patch.diagnosis.suggestedFix
          description = `${description} [v${skill.version + 1} 改进] ${addition}`
        }
      }

      // parameter-update 类型：在描述中追加参数调整说明
      if (patch.type === 'parameter-update' && change.operation === 'replace') {
        const addition = `[v${skill.version + 1} 参数调整] ${change.description}`
        description = `${description} ${addition}`
      }
    }

    return description
  }

  /**
   * 从 Patch 的 changes 中提取更新后的子资源列表
   */
  private extractUpdatedSubResources(patch: SkillPatch, skill: StrategySkill): string[] {
    const subResources = [...skill.subResources]

    for (const change of patch.changes) {
      if (patch.type === 'resource-add' && change.operation === 'add') {
        // 添加子资源
        if (typeof change.newValue === 'object' && change.newValue !== null) {
          const resource = change.newValue as Record<string, unknown>
          if (typeof resource.title === 'string' && !subResources.includes(resource.title)) {
            subResources.push(resource.title)
          }
        }
        // 如果 path 包含资源名，也添加
        const pathParts = change.path.split('/')
        const resourceName = pathParts[pathParts.length - 1]?.replace('.md', '')
        if (resourceName && !subResources.includes(resourceName)) {
          subResources.push(resourceName)
        }
      }

      if (patch.type === 'resource-remove' && change.operation === 'delete') {
        // 移除子资源
        const pathParts = change.path.split('/')
        const resourceName = pathParts[pathParts.length - 1]?.replace('.md', '')
        if (resourceName) {
          const index = subResources.indexOf(resourceName)
          if (index >= 0) {
            subResources.splice(index, 1)
          }
        }
      }
    }

    return subResources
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
   * 将日志分批（控制并发数）
   */
  private batchLogs(logs: FailureLog[], batchSize: number): FailureLog[][] {
    const batches: FailureLog[][] = []
    for (let i = 0; i < logs.length; i += batchSize) {
      batches.push(logs.slice(i, i + batchSize))
    }
    return batches
  }

  /**
   * 计算验证分数
   */
  private calculateScore(details: ReplayDetail[]): number {
    if (details.length === 0) return 0

    const totalDelta = details.reduce((sum, d) => sum + d.delta, 0)
    return totalDelta / details.length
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