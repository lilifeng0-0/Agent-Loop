/**
 * ContextHygieneSkill — 上下文卫生系统
 *
 * 从策略文件读取上下文卫生规则，增强现有 compression Skill。
 * 执行顺序：预算控制→压缩→恢复→刷新
 *
 * 核心流程：
 * 1. 预取（prefetch）— 预判上下文需求
 * 2. 预算控制（budget）— 检查 token 使用量
 * 3. 压缩管道（compact-pipeline）— 执行压缩
 * 4. 重建追踪（rebuild-tracking）— 追踪压缩后的信息丢失
 * 5. 延迟错误（withhold-errors）— 延迟显示压缩导致的错误
 * 6. 响应式恢复（reactive-recovery）— 从压缩错误中恢复
 * 7. 收集附件（collect-attachments）— 收集工具结果附件
 * 8. 刷新工具池（refresh-tool-pool）— 刷新可用工具列表
 *
 * @module skills/context-hygiene
 */

import { MarkdownStrategySkill } from './markdown-strategy-skill.js'
import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type { Message, MessageContent, ToolResultContent } from '../types/message.js'
import type { PreCompactContext, PostCompactContext } from '../hooks/types.js'
import type { MemoryReadResult } from '../context/memory-reader.js'
import { HookExecutor } from '../hooks/executor.js'
import { HookRegistry } from '../hooks/registry.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ContextHygiene')

// ─── 预算控制接口 ──────────────────────────────────────────

/** 上下文预算状态 */
export interface ContextBudget {
  /** 最大 token 数 */
  maxTokens: number
  /** 当前 token 数 */
  currentTokens: number
  /** 使用百分比（0-100） */
  usagePercent: number
  /** 是否需要压缩（usagePercent > 70%） */
  needsCompaction: boolean
  /** 是否需要紧急压缩（usagePercent > 90%） */
  needsEmergency: boolean
}

// ─── 输出结构 ─────────────────────────────────────────────

/** 上下文卫生系统输出（与现有 compression Skill 兼容） */
export interface ContextHygieneOutput {
  /** 压缩后的消息列表 */
  messages?: Message[]
  /** 预算状态 */
  budget: ContextBudget
  /** 是否执行了压缩 */
  compacted: boolean
  /** 执行的压缩阶段列表 */
  compactedSections: string[]
  /** 恢复的错误列表 */
  recoveredErrors: string[]
}

// ─── 压缩阶段结果 ─────────────────────────────────────────

/** 单个压缩阶段的执行结果 */
interface PhaseResult {
  /** 阶段名称 */
  phase: string
  /** 处理后的消息 */
  messages: Message[]
  /** 该阶段是否实际执行了压缩 */
  applied: boolean
  /** 阶段产生的错误（可恢复） */
  errors: string[]
  /** 阶段统计信息 */
  stats?: Record<string, number>
}

// ─── 预取结果 ─────────────────────────────────────────────

/** 单项预取操作的结果 */
export interface PrefetchEntryResult {
  /** 预取类别 */
  category: 'memory' | 'config' | 'skill-discovery'
  /** 是否成功 */
  success: boolean
  /** 失败时的错误信息 */
  error?: string
  /** 预取耗时（毫秒） */
  duration: number
}

/** 预取阶段整体结果（存储在实例变量中，供后续阶段消费） */
export interface PrefetchResults {
  /** 各项预取操作的结果 */
  entries: PrefetchEntryResult[]
  /** 预取的记忆数据（供后续阶段消费） */
  memoryData?: MemoryReadResult
  /** 预取的压缩配置（供后续阶段消费） */
  compressionConfig?: Record<string, unknown>
  /** 预取的技能缓存列表（供后续阶段消费） */
  cachedSkills?: string[]
}

// ─── 可压缩工具集合 ────────────────────────────────────────

/**
 * 可压缩工具类型白名单
 *
 * 这些工具的输出结果通常是只读的、可重新获取的，
 * 因此在 micro-compact 阶段可以安全地替换为占位符。
 *
 * 不在白名单中的工具（如 Edit、Write）的结果应保留，
 * 因为它们代表已执行的写操作，丢失后无法恢复。
 */
const COMPACTABLE_TOOLS: ReadonlySet<string> = new Set([
  'FileRead',
  'Shell',
  'Grep',
  'Glob',
  'WebSearch',
  'WebFetch',
  'Read',
  'Bash',
  'LS',
  'ListFiles',
  'SearchFiles',
  'Fetch',
])

/**
 * 不可压缩工具类型黑名单
 *
 * 这些工具的输出代表已执行的写操作，丢失后无法恢复，
 * 因此在 micro-compact 阶段必须保留。
 */
const NON_COMPACTABLE_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'Write',
  'FileEdit',
  'FileWrite',
  'CreateFile',
  'DeleteFile',
  'Mkdir',
  'MoveFile',
  'CopyFile',
])

// ─── 默认参数 ─────────────────────────────────────────────

/** 默认配置参数 */
const DEFAULTS = {
  /** 工具结果截断阈值（字符数） */
  budgetThreshold: 30000,
  /** 裁剪时保留头部消息数 */
  snipKeepHead: 3,
  /** 裁剪时保留尾部消息数 */
  snipKeepTail: 47,
  /** 微压缩保留最近 tool_result 数 */
  microKeepRecent: 3,
  /** 自动压缩触发比例 */
  autoCompactThreshold: 0.8,
  /** 需要压缩的比例阈值 */
  compactionThreshold: 0.7,
  /** 需要紧急压缩的比例阈值 */
  emergencyThreshold: 0.9,
  /** reactive compact 最大重试次数 */
  maxRetries: 3,
  /** MCP 工具描述最大长度 */
  maxMcpDescriptionLength: 2048,
  /** 压缩后恢复文件数上限 */
  postCompactMaxFilesToRestore: 5,
  /** 后压缩每文件 token 上限 */
  postCompactMaxTokensPerFile: 5000,
  /** 后压缩 token 预算 */
  postCompactTokenBudget: 50000,
  /** 连续自动压缩失败上限 */
  maxConsecutiveAutoCompactFailures: 3,
  /** 自动压缩缓冲区 token 数 */
  autoCompactBufferTokens: 13000,
  /** time-based 触发：超过此间隔（分钟）的旧工具结果才可清除 */
  gapThresholdMinutes: 60,
  /** 是否启用 cached microcompact 路径（利用 cache_edits API） */
  enableCachedMicroCompact: true,
  /** P2-9 修复：最近 N 条消息不清理（保护最近上下文） */
  preserveRecentMessages: 5,
}

/**
 * ContextHygieneSkill — 上下文卫生系统
 *
 * 从 context-hygiene-system 策略文件读取卫生规则，
 * 增强现有 compression Skill，提供更完整的上下文管理。
 *
 * 与 CompressionSkill 的关键差异：
 * 1. 使用 MarkdownStrategySkill 从策略文件加载规则
 * 2. 增加预取、重建追踪、延迟错误、响应式恢复等阶段
 * 3. 预算控制更精细（70% 需要压缩，90% 紧急压缩）
 * 4. 紧急模式下更激进地压缩
 * 5. 输出结构与 CompressionSkill 兼容
 */
export class ContextHygieneSkill implements StrategySkill {
  id: SkillId = 'context-hygiene-system'
  version = 1
  description = '上下文卫生系统：预算控制→压缩→恢复→刷新'
  subResources: string[] = []

  /** 内部 MarkdownStrategySkill 实例，用于加载策略规则 */
  private strategyLoader: MarkdownStrategySkill

  /** 运行时参数（可从 context.params 覆盖） */
  private params = { ...DEFAULTS }

  /** 连续自动压缩失败计数 */
  private consecutiveAutoCompactFailures = 0

  /** 暂存的错误列表（延迟暴露） */
  private withheldErrors: string[] = []

  /** 预取结果（由 prefetch 阶段填充，供后续阶段消费） */
  private prefetchResults: PrefetchResults = { entries: [] }

  /** Hook 执行器（C15: Pre/Post Compact Hooks） */
  private hookExecutor: HookExecutor | null = null

  constructor() {
    this.strategyLoader = new MarkdownStrategySkill({
      id: 'context-hygiene-system',
      description: '上下文卫生系统策略加载器',
      strategiesDir: 'skills/context-hygiene-system/strategies',
      type: 'rules',
      sectionOrder: [
        'prefetch',
        'budget-results',
        'compaction-order',
        'rebuild-tracking',
        'withhold-errors',
        'structured-recovery',
        'collect-dedup',
        'refresh-tool-pool',
      ],
    })
  }

  /**
   * 加载策略文件
   *
   * 必须在 execute 之前调用，从 strategies 目录加载所有 .md 策略文件。
   *
   * @param baseDir - 基础目录，用于解析相对路径
   */
  async loadStrategies(baseDir: string): Promise<void> {
    await this.strategyLoader.loadStrategies(baseDir)
    // 同步 subResources
    this.subResources = [...this.strategyLoader.subResources]
  }

  /**
   * 按需执行：只在上下文接近或超过阈值时才执行
   *
   * 当 token 使用量较低且非定期检查轮次时，跳过执行以减少开销。
   * 保守策略：宁可多执行一次，也不要漏掉需要压缩的场景。
   */
  shouldExecute(context: SkillContext): boolean {
    const usage = context.tokenUsage
    if (!usage) return true // 无 token 信息时默认执行

    const maxTokens = context.modelConfig.maxTokens
    if (maxTokens <= 0) return true // 无模型配置时默认执行

    const usagePercent = (usage.totalTokens / maxTokens) * 100

    // 使用量低于 50% 时不需要执行上下文卫生
    // 但每 10 轮迭代强制执行一次，确保上下文质量
    if (usagePercent < 50 && context.turnIndex % 10 !== 0) {
      return false
    }

    return true
  }

  /**
   * 核心执行入口
   *
   * 按顺序执行 8 个阶段，每个阶段都是可选的（根据预算状态决定）。
   * 便宜先跑，昂贵后跑。
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 从上下文参数中读取可覆盖的配置
      this.loadParams(context.params)

      // 计算预算状态
      const budget = this.calculateBudget(context)

      // 深拷贝消息列表，避免修改原始数据
      let currentMessages: Message[] = context.messages.map(msg => ({
        ...msg,
        content: [...msg.content],
      }))

      const compactedSections: string[] = []
      const recoveredErrors: string[] = []
      let compacted = false

      // ── 阶段 1: 预取（prefetch）────────────────────────
      const prefetchResult = await this.executePrefetch(context, currentMessages, budget)
      currentMessages = prefetchResult.messages
      if (prefetchResult.applied) {
        compactedSections.push(prefetchResult.phase)
      }

      // ── 阶段 2: 预算控制（budget）────────────────────────
      if (budget.needsCompaction) {
        const budgetResult = this.executeBudget(currentMessages, budget)
        currentMessages = budgetResult.messages
        if (budgetResult.applied) {
          compacted = true
          compactedSections.push(budgetResult.phase)
        }
        recoveredErrors.push(...budgetResult.errors)
      }

      // ── 阶段 3: 压缩管道（compact-pipeline）────────────────
      if (budget.needsCompaction) {
        const compactResult = await this.executeCompactPipeline(
          currentMessages, context, budget,
        )
        currentMessages = compactResult.messages
        if (compactResult.applied) {
          compacted = true
          compactedSections.push(compactResult.phase)
        }
        recoveredErrors.push(...compactResult.errors)
      }

      // ── 阶段 4: 重建追踪（rebuild-tracking）────────────────
      if (compacted) {
        const rebuildResult = this.executeRebuildTracking(
          currentMessages, context, budget,
        )
        currentMessages = rebuildResult.messages
        compactedSections.push(rebuildResult.phase)
        recoveredErrors.push(...rebuildResult.errors)
      }

      // ── 阶段 5: 延迟错误（withhold-errors）────────────────
      const withholdResult = this.executeWithholdErrors(
        currentMessages, context, budget,
      )
      currentMessages = withholdResult.messages
      recoveredErrors.push(...withholdResult.errors)

      // ── 阶段 6: 响应式恢复（reactive-recovery）────────────
      if (budget.needsEmergency && this.withheldErrors.length > 0) {
        const recoveryResult = this.executeReactiveRecovery(
          currentMessages, context, budget,
        )
        currentMessages = recoveryResult.messages
        if (recoveryResult.applied) {
          compacted = true
          compactedSections.push(recoveryResult.phase)
        }
        recoveredErrors.push(...recoveryResult.errors)
      }

      // ── 阶段 7: 收集附件（collect-attachments）────────────
      if (compacted) {
        const collectResult = this.executeCollectAttachments(
          currentMessages, context,
        )
        currentMessages = collectResult.messages
        compactedSections.push(collectResult.phase)
      }

      // ── 阶段 8: 刷新工具池（refresh-tool-pool）────────────
      if (compacted) {
        const refreshResult = this.executeRefreshToolPool(
          currentMessages, context,
        )
        currentMessages = refreshResult.messages
        compactedSections.push(refreshResult.phase)
      }

      // 构建输出
      const output: ContextHygieneOutput = {
        messages: currentMessages,
        budget,
        compacted,
        compactedSections,
        recoveredErrors,
      }

      return {
        skillId: this.id,
        success: true,
        output,
        duration: Date.now() - startTime,
        // 当没有执行实际压缩且没有恢复错误时，标记为无意义
        meaningful: compacted || recoveredErrors.length > 0,
      }
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'CONTEXT_HYGIENE_EXECUTION_ERROR',
        message: errorMessage,
        recoverable: true,
        details: { stack: errorStack },
      }

      return {
        skillId: this.id,
        success: false,
        output: null,
        duration: Date.now() - startTime,
        error: skillError,
      }
    }
  }

  // ─── 预算计算 ────────────────────────────────────────────

  /**
   * 计算上下文预算状态
   *
   * 根据当前 token 使用量和模型最大 token 数，
   * 计算使用百分比、是否需要压缩、是否需要紧急压缩。
   */
  private calculateBudget(context: SkillContext): ContextBudget {
    const { tokenUsage, modelConfig } = context
    const maxTokens = modelConfig.maxTokens
    const currentTokens = tokenUsage.totalTokens
    const usagePercent = (currentTokens / maxTokens) * 100

    return {
      maxTokens,
      currentTokens,
      usagePercent,
      needsCompaction: usagePercent > this.params.compactionThreshold * 100,
      needsEmergency: usagePercent > this.params.emergencyThreshold * 100,
    }
  }

  // ─── 阶段 1: 预取 ────────────────────────────────────────

  /**
   * 预取阶段（异步）
   *
   * 预判上下文需求，启动异步 I/O 预加载操作：
   * - 内存预取：通过 MemoryReader 预加载 MEMORY.md 文件
   * - 微压缩配置预取：从 context.params 预加载压缩阈值配置
   * - 技能发现预取：通过 SkillDiscovery 预加载可用技能缓存列表
   *
   * 使用 Promise.allSettled 并行启动所有预取，预取失败不阻塞管道。
   * 预取结果存储在 this.prefetchResults 中，供后续阶段消费。
   */
  private async executePrefetch(
    context: SkillContext,
    messages: Message[],
    budget: ContextBudget,
  ): Promise<PhaseResult> {
    // 分类预取候选项
    const candidates = this.categorizePrefetchCandidates(messages, context)

    // 重置预取结果
    this.prefetchResults = { entries: [] }

    // 当存在候选项时，启动异步预取 I/O
    const hasCandidates = candidates.memoryToolCount > 0
      || candidates.configToolCount > 0
      || candidates.skillDiscoveryCount > 0

    if (!hasCandidates) {
      logger.info('prefetch: no candidates found, skipping I/O')
      return {
        phase: 'prefetch',
        messages,
        applied: false,
        errors: [],
        stats: {
          prefetchCandidates: 0,
          prefetchSuccessCount: 0,
          prefetchFailureCount: 0,
        },
      }
    }

    // ── 构建预取任务列表 ──────────────────────────────────
    const prefetchTasks: Array<Promise<PrefetchEntryResult>> = []

    // 1. 内存预取：如果 context.params 中提供了 memoryReader，预加载记忆文件
    if (candidates.memoryToolCount > 0) {
      const memoryReader = context.params.memoryReader as
        | { read(cwd: string): Promise<MemoryReadResult> }
        | undefined
      if (memoryReader && typeof memoryReader.read === 'function') {
        prefetchTasks.push(
          this.prefetchMemory(memoryReader, context.workingDirectory),
        )
      } else {
        // 无 memoryReader 服务，记录跳过
        this.prefetchResults.entries.push({
          category: 'memory',
          success: false,
          error: 'memoryReader not available in context.params',
          duration: 0,
        })
      }
    }

    // 2. 压缩配置预取：从 context.params 预加载压缩阈值配置
    if (candidates.configToolCount > 0) {
      prefetchTasks.push(
        this.prefetchCompressionConfig(context.params),
      )
    }

    // 3. 技能发现预取：如果 context.params 中提供了 skillDiscovery，预加载技能缓存
    if (candidates.skillDiscoveryCount > 0) {
      const skillDiscovery = context.params.skillDiscovery as
        | { getCachedSkills(): Promise<string[]> }
        | undefined
      if (skillDiscovery && typeof skillDiscovery.getCachedSkills === 'function') {
        prefetchTasks.push(
          this.prefetchSkillDiscovery(skillDiscovery),
        )
      } else {
        // 无 skillDiscovery 服务，记录跳过
        this.prefetchResults.entries.push({
          category: 'skill-discovery',
          success: false,
          error: 'skillDiscovery not available in context.params',
          duration: 0,
        })
      }
    }

    // ── 并行执行所有预取 ──────────────────────────────────
    const settledResults = await Promise.allSettled(prefetchTasks)

    // 收集预取结果
    let prefetchSuccessCount = 0
    let prefetchFailureCount = 0

    for (const result of settledResults) {
      if (result.status === 'fulfilled') {
        this.prefetchResults.entries.push(result.value)
        if (result.value.success) {
          prefetchSuccessCount++
        } else {
          prefetchFailureCount++
        }
      } else {
        // Promise rejected — 不应发生（内部已 catch），但做防御性处理
        prefetchFailureCount++
        this.prefetchResults.entries.push({
          category: 'memory',
          success: false,
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
          duration: 0,
        })
      }
    }

    // 统计跳过的预取（无可用服务）
    const skippedCount = this.prefetchResults.entries.filter(
      e => !e.success && e.duration === 0,
    ).length

    logger.info(
      `prefetch: ${prefetchSuccessCount} succeeded, `
      + `${prefetchFailureCount} failed, `
      + `${skippedCount} skipped `
      + `(${candidates.memoryToolCount} memory, `
      + `${candidates.configToolCount} config, `
      + `${candidates.skillDiscoveryCount} skill-discovery candidates, `
      + `budget: ${Math.round(budget.usagePercent)}%)`,
    )

    const applied = prefetchSuccessCount > 0

    return {
      phase: 'prefetch',
      messages,
      applied,
      errors: [],
      stats: {
        prefetchCandidates: candidates.totalCount,
        memoryPrefetchCandidates: candidates.memoryToolCount,
        configPrefetchCandidates: candidates.configToolCount,
        skillDiscoveryCandidates: candidates.skillDiscoveryCount,
        availableTools: context.tools.length,
        budgetUsagePercent: Math.round(budget.usagePercent),
        prefetchSuccessCount,
        prefetchFailureCount,
        prefetchSkippedCount: skippedCount,
      },
    }
  }

  /**
   * 预取记忆文件
   *
   * 通过 MemoryReader 预加载 MEMORY.md 文件，结果存储在 prefetchResults 中。
   * 预取失败不阻塞管道，静默处理错误。
   */
  private async prefetchMemory(
    memoryReader: { read(cwd: string): Promise<MemoryReadResult> },
    workingDirectory: string,
  ): Promise<PrefetchEntryResult> {
    const startTime = Date.now()
    try {
      const memoryData = await memoryReader.read(workingDirectory)
      this.prefetchResults.memoryData = memoryData
      const duration = Date.now() - startTime
      logger.debug(
        `prefetch memory: loaded ${memoryData.memories.length} memory files in ${duration}ms`,
      )
      return {
        category: 'memory',
        success: true,
        duration,
      }
    } catch (error) {
      const duration = Date.now() - startTime
      const message = error instanceof Error ? error.message : String(error)
      logger.warn(`prefetch memory: failed — ${message}`)
      return {
        category: 'memory',
        success: false,
        error: message,
        duration,
      }
    }
  }

  /**
   * 预取压缩配置
   *
   * 从 context.params 中预加载压缩阈值配置，结果存储在 prefetchResults 中。
   * 预取失败不阻塞管道，静默处理错误。
   */
  private async prefetchCompressionConfig(
    params: Record<string, unknown>,
  ): Promise<PrefetchEntryResult> {
    const startTime = Date.now()
    try {
      // 从 params 中提取压缩相关配置
      const configKeys = [
        'compactionThreshold',
        'emergencyThreshold',
        'budgetThreshold',
        'autoCompactThreshold',
        'microKeepRecent',
        'gapThresholdMinutes',
        'maxMcpDescriptionLength',
        'postCompactMaxFilesToRestore',
        'postCompactMaxTokensPerFile',
        'postCompactTokenBudget',
      ]

      const compressionConfig: Record<string, unknown> = {}
      for (const key of configKeys) {
        if (key in params) {
          compressionConfig[key] = params[key]
        }
      }

      // 即使没有找到任何配置键，也视为成功（只是无额外配置可预取）
      this.prefetchResults.compressionConfig = compressionConfig
      const duration = Date.now() - startTime

      const foundKeys = Object.keys(compressionConfig).length
      logger.debug(
        `prefetch config: found ${foundKeys} compression config keys in ${duration}ms`,
      )

      return {
        category: 'config',
        success: true,
        duration,
      }
    } catch (error) {
      const duration = Date.now() - startTime
      const message = error instanceof Error ? error.message : String(error)
      logger.warn(`prefetch config: failed — ${message}`)
      return {
        category: 'config',
        success: false,
        error: message,
        duration,
      }
    }
  }

  /**
   * 预取技能发现缓存
   *
   * 通过 SkillDiscovery 预加载可用技能缓存列表，结果存储在 prefetchResults 中。
   * 预取失败不阻塞管道，静默处理错误。
   */
  private async prefetchSkillDiscovery(
    skillDiscovery: { getCachedSkills(): Promise<string[]> },
  ): Promise<PrefetchEntryResult> {
    const startTime = Date.now()
    try {
      const cachedSkills = await skillDiscovery.getCachedSkills()
      this.prefetchResults.cachedSkills = cachedSkills
      const duration = Date.now() - startTime
      logger.debug(
        `prefetch skill-discovery: found ${cachedSkills.length} cached skills in ${duration}ms`,
      )
      return {
        category: 'skill-discovery',
        success: true,
        duration,
      }
    } catch (error) {
      const duration = Date.now() - startTime
      const message = error instanceof Error ? error.message : String(error)
      logger.warn(`prefetch skill-discovery: failed — ${message}`)
      return {
        category: 'skill-discovery',
        success: false,
        error: message,
        duration,
      }
    }
  }

  /**
   * 分类统计可预取的候选项
   *
   * 将 tool_use 按功能分为三类：
   * - 内存预取：Read/Glob/Grep 等文件读取类工具，可能触发记忆文件加载
   * - 微压缩配置：Bash/Shell 等工具的执行结果可能需要压缩阈值配置
   * - 技能发现：WebSearch/WebFetch 等搜索类工具可能需要可用 Skill 列表
   *
   * 同时从上下文工具列表中识别技能发现相关的候选项。
   */
  private categorizePrefetchCandidates(
    messages: Message[],
    context: SkillContext,
  ): {
    totalCount: number
    memoryToolCount: number
    configToolCount: number
    skillDiscoveryCount: number
  } {
    let memoryToolCount = 0
    let configToolCount = 0
    let skillDiscoveryCount = 0

    // 内存预取相关工具：文件读取类操作可能触发记忆加载
    const MEMORY_TOOLS: ReadonlySet<string> = new Set([
      'Read', 'FileRead', 'Glob', 'Grep', 'SearchFiles',
    ])
    // 微压缩配置相关工具：工具执行结果可能需要压缩阈值配置
    const CONFIG_TOOLS: ReadonlySet<string> = new Set([
      'Bash', 'Shell', 'LS', 'ListFiles',
    ])
    // 技能发现相关工具：搜索和发现类操作可能需要技能列表
    const SKILL_DISCOVERY_TOOLS: ReadonlySet<string> = new Set([
      'WebSearch', 'WebFetch', 'Fetch',
    ])

    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_use') {
          const toolName = block.name
          if (MEMORY_TOOLS.has(toolName)) {
            memoryToolCount++
          } else if (CONFIG_TOOLS.has(toolName)) {
            configToolCount++
          } else if (SKILL_DISCOVERY_TOOLS.has(toolName)) {
            skillDiscoveryCount++
          }
        }
      }
    }

    // 从上下文工具列表中补充技能发现候选项
    for (const tool of context.tools) {
      const nameLower = tool.name.toLowerCase()
      if (nameLower.includes('skill') || nameLower.includes('mcp')) {
        skillDiscoveryCount++
      }
    }

    const totalCount = memoryToolCount + configToolCount + skillDiscoveryCount

    return {
      totalCount,
      memoryToolCount,
      configToolCount,
      skillDiscoveryCount,
    }
  }

  // ─── 阶段 2: 预算控制 ────────────────────────────────────

  /**
   * 预算控制阶段
   *
   * 截断过长的工具结果，控制每条消息的内容大小。
   * 这是零 API 调用的压缩策略。
   */
  private executeBudget(
    messages: Message[],
    _budget: ContextBudget,
  ): PhaseResult {
    let truncatedCount = 0
    const errors: string[] = []

    const result = messages.map(msg => {
      const newContent: MessageContent[] = msg.content.map(block => {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          if (toolResult.content.length > this.params.budgetThreshold) {
            truncatedCount++
            const headSize = Math.floor(this.params.budgetThreshold * 0.4)
            const tailSize = Math.floor(this.params.budgetThreshold * 0.4)
            const head = toolResult.content.slice(0, headSize)
            const tail = toolResult.content.slice(-tailSize)
            const truncated = {
              ...toolResult,
              content: head + '\n...[truncated by budget strategy]...\n' + tail,
            } as ToolResultContent
            errors.push(`工具结果 ${toolResult.toolUseId} 被截断（原始 ${toolResult.content.length} 字符）`)
            return truncated
          }
        }
        return block
      })
      return { ...msg, content: newContent }
    })

    return {
      phase: 'budget',
      messages: result,
      applied: truncatedCount > 0,
      errors,
      stats: { truncatedResults: truncatedCount },
    }
  }

  // ─── 阶段 3: 压缩管道 ────────────────────────────────────

  /**
   * 压缩管道阶段
   *
   * 按成本递增的顺序分层执行压缩：
   * 1. snip — 移除冗余历史（最便宜）
   * 2. micro-compact — 局部缩小工具结果
   * 3. auto-compact — 全局摘要（最昂贵，标记需要 LLM 调用）
   *
   * C15 增强：在压缩前后调用 PreCompact/PostCompact hooks
   * 紧急模式下更激进地压缩。
   */
  private async executeCompactPipeline(
    messages: Message[],
    context: SkillContext,
    budget: ContextBudget,
  ): Promise<PhaseResult> {
    let currentMessages = messages
    const appliedPhases: string[] = []
    const errors: string[] = []
    const stats: Record<string, number> = {}

    // ── 消费预取结果 ──────────────────────────────────────
    // 如果 prefetch 阶段预加载了压缩配置，应用覆盖参数
    if (this.prefetchResults.compressionConfig) {
      const config = this.prefetchResults.compressionConfig
      const overriddenKeys = this.applyPrefetchedConfig(config)
      if (overriddenKeys.length > 0) {
        appliedPhases.push('prefetch-config-apply')
        stats.prefetchConfigOverrides = overriddenKeys.length
        logger.debug(
          `compact-pipeline: applied ${overriddenKeys.length} prefetched config overrides: ${overriddenKeys.join(', ')}`,
        )
      }
    }

    // 如果 prefetch 阶段预加载了记忆数据，注入压缩边界上下文
    if (this.prefetchResults.memoryData) {
      const memoryData = this.prefetchResults.memoryData
      if (memoryData.memories.length > 0) {
        stats.prefetchMemoryFiles = memoryData.memories.length
        logger.debug(
          `compact-pipeline: prefetch loaded ${memoryData.memories.length} memory files, available for context recovery`,
        )
      }
    }

    // 如果 prefetch 阶段预加载了技能缓存，记录可用性
    if (this.prefetchResults.cachedSkills) {
      const cachedSkills = this.prefetchResults.cachedSkills
      if (cachedSkills.length > 0) {
        stats.prefetchCachedSkills = cachedSkills.length
        logger.debug(
          `compact-pipeline: prefetch found ${cachedSkills.length} cached skills for tool pool refresh`,
        )
      }
    }

    // ── C15: PreCompact Hook ──────────────────────────────
    let customInstructions: string | undefined
    const preCompactResult = await this.executePreCompactHook(context, budget)
    if (preCompactResult) {
      if (preCompactResult.decision.action === 'deny') {
        // Hook 拒绝压缩，跳过整个压缩管道
        errors.push(`PreCompact hook 拒绝压缩: ${preCompactResult.decision.action === 'deny' && 'reason' in preCompactResult.decision ? preCompactResult.decision.reason : '未知原因'}`)
        return {
          phase: 'compact-pipeline[denied-by-pre-compact-hook]',
          messages: currentMessages,
          applied: false,
          errors,
          stats,
        }
      }
      customInstructions = preCompactResult.newCustomInstructions
      if (preCompactResult.displayMessage) {
        errors.push(`PreCompact 通知: ${preCompactResult.displayMessage}`)
      }
      appliedPhases.push('pre-compact-hook')
    }

    // snip: 消息裁剪
    const snipResult = this.applySnip(currentMessages, budget.needsEmergency)
    currentMessages = snipResult.messages
    if (snipResult.applied) {
      appliedPhases.push('snip')
      stats.snippedMessages = snipResult.stats!.snippedCount ?? 0
    }

    // micro-compact: 微压缩
    const microResult = this.applyMicroCompact(currentMessages, budget.needsEmergency)
    currentMessages = microResult.messages
    if (microResult.applied) {
      appliedPhases.push('micro-compact')
      stats.microCompacted = microResult.stats!.compactedCount ?? 0
    }

    // auto-compact: 标记需要自动压缩（需要 LLM 调用，由上层执行）
    if (budget.currentTokens > budget.maxTokens) {
      // 检查断路器
      if (this.consecutiveAutoCompactFailures < this.params.maxConsecutiveAutoCompactFailures) {
        appliedPhases.push('auto-compact')
        stats.needsAutoCompact = 1
        errors.push('上下文超出限制，需要 auto-compact（LLM 摘要）')
      } else {
        errors.push(
          `连续 ${this.consecutiveAutoCompactFailures} 次自动压缩失败，断路器已触发`,
        )
      }
    }

    // ── C15: PostCompact Hook ─────────────────────────────
    const postCompactResult = await this.executePostCompactHook(
      context, budget, currentMessages, customInstructions,
    )
    if (postCompactResult) {
      // 如果 hook 提供了恢复的上下文，注入到消息中
      if (postCompactResult.restoredContext) {
        const restoreMessage: Message = {
          role: 'system',
          content: [{
            type: 'text',
            text: `[PostCompact hook 恢复的上下文]\n${postCompactResult.restoredContext}`,
          }],
          timestamp: Date.now(),
          // P1-9 修复：PostCompact 恢复的上下文（如 CLAUDE.md）标记为不可压缩
          // 防止在后续压缩中被再次裁剪，导致关键上下文丢失
          nonCompressible: true,
        }
        currentMessages = [...currentMessages, restoreMessage]
      }
      if (postCompactResult.followUpAction) {
        errors.push(`PostCompact 后续操作: ${postCompactResult.followUpAction}`)
      }
      appliedPhases.push('post-compact-hook')
    }

    return {
      phase: `compact-pipeline[${appliedPhases.join('+')}]`,
      messages: currentMessages,
      applied: appliedPhases.length > 0,
      errors,
      stats,
    }
  }

  /**
   * 执行 PreCompact Hook
   *
   * C15: 在压缩前执行，允许 hooks 提供自定义指令或阻止压缩。
   * 如果没有 hook 执行器，静默跳过（向后兼容）。
   */
  private async executePreCompactHook(
    context: SkillContext,
    budget: ContextBudget,
  ): Promise<import('../hooks/types.js').PreCompactHookResult | null> {
    if (!this.hookExecutor) return null

    try {
      const preContext: PreCompactContext = {
        sessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
        currentTokens: budget.currentTokens,
        maxTokens: budget.maxTokens,
        usageRatio: budget.currentTokens / budget.maxTokens,
        isEmergency: budget.needsEmergency,
        reason: budget.needsEmergency
          ? `紧急压缩：使用率 ${Math.round(budget.usagePercent)}%`
          : `常规压缩：使用率 ${Math.round(budget.usagePercent)}%`,
      }

      return await this.hookExecutor.executePreCompactHooks(preContext)
    } catch (error) {
      // hook 执行失败不阻塞压缩
      logger.warn(
        `PreCompact hook 执行失败:`,
        error instanceof Error ? error.message : String(error),
      )
      return null
    }
  }

  /**
   * 执行 PostCompact Hook
   *
   * C15: 在压缩后执行，允许 hooks 恢复上下文和触发后续操作。
   * 如果没有 hook 执行器，静默跳过（向后兼容）。
   */
  private async executePostCompactHook(
    context: SkillContext,
    budget: ContextBudget,
    compressedMessages: Message[],
    customInstructions?: string,
  ): Promise<import('../hooks/types.js').PostCompactHookResult | null> {
    if (!this.hookExecutor) return null

    try {
      const estimatedTokensAfter = this.estimateTokens(
        compressedMessages, context.tokenUsage, context.messages,
      )
      const compactRatio = budget.currentTokens > 0
        ? estimatedTokensAfter / budget.currentTokens
        : 1

      const postContext: PostCompactContext = {
        sessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
        tokensBefore: budget.currentTokens,
        tokensAfter: estimatedTokensAfter,
        compactRatio,
        compactedSections: [],
        wasEmergency: budget.needsEmergency,
        customInstructions,
      }

      return await this.hookExecutor.executePostCompactHooks(postContext)
    } catch (error) {
      // hook 执行失败不阻塞
      logger.warn(
        `PostCompact hook 执行失败:`,
        error instanceof Error ? error.message : String(error),
      )
      return null
    }
  }

  /**
   * 设置 Hook 执行器
   *
   * C15: 外部注入 HookExecutor 实例，用于 Pre/Post Compact hooks。
   * 如果不设置，压缩管道正常运行（向后兼容）。
   *
   * @param executor - HookExecutor 实例
   */
  setHookExecutor(executor: HookExecutor): void {
    this.hookExecutor = executor
  }

  /**
   * 从 HookRegistry 创建并设置 Hook 执行器
   *
   * 便捷方法，从已有的 registry 创建 HookExecutor 并设置。
   *
   * @param registry - HookRegistry 实例
   */
  initHookExecutor(registry: HookRegistry): void {
    this.hookExecutor = new HookExecutor(registry)
  }

  /**
   * snip 策略：消息裁剪
   *
   * 保留头部 N 条和尾部 M 条消息，中间的消息被裁剪掉。
   * 裁剪时保留 system 消息和 user 消息。
   * 紧急模式下保留更少的尾部消息。
   *
   * P2-9 修复：添加保留规则，最近 N 条消息不清理。
   * 即使在紧急模式下，也保留最近的 preserveRecentMessages 条消息，
   * 避免丢失当前对话的关键上下文。
   */
  private applySnip(
    messages: Message[],
    isEmergency: boolean,
  ): PhaseResult {
    // 紧急模式下保留更少消息
    const keepHead = this.params.snipKeepHead
    // P2-9 修复：确保尾部保留数不小于 preserveRecentMessages
    const minTail = this.params.preserveRecentMessages
    const keepTail = isEmergency
      ? Math.max(Math.floor(this.params.snipKeepTail / 2), minTail)
      : Math.max(this.params.snipKeepTail, minTail)

    // P1-9 修复：分离不可压缩消息，它们始终保留
    const nonCompressibleMessages = messages.filter(m => m.nonCompressible === true)
    const compressibleMessages = messages.filter(m => m.nonCompressible !== true)

    // 分离 system 消息和对话消息（在可压缩消息中）
    const systemMessages = compressibleMessages.filter(m => m.role === 'system')
    const conversationMessages = compressibleMessages.filter(m => m.role !== 'system')

    // 如果消息总数不超过保留范围，不需要裁剪
    const keepTotal = keepHead + keepTail
    if (conversationMessages.length <= keepTotal) {
      return {
        phase: 'snip',
        messages,
        applied: false,
        errors: [],
        stats: { snippedCount: 0 },
      }
    }

    const headMessages = conversationMessages.slice(0, keepHead)
    const tailMessages = conversationMessages.slice(-keepTail)
    const snippedCount = conversationMessages.length - headMessages.length - tailMessages.length

    // 插入裁剪标记消息
    const snipMarker: Message = {
      role: 'system',
      content: [{
        type: 'text',
        text: `[${snippedCount} 条消息已被 snip 策略裁剪以节省上下文空间]`,
      }],
      timestamp: Date.now(),
    }

    // P1-9 修复：不可压缩消息始终在最前面
    const result = [...nonCompressibleMessages, ...systemMessages, ...headMessages, snipMarker, ...tailMessages]
    return {
      phase: 'snip',
      messages: result,
      applied: true,
      errors: [],
      stats: { snippedCount },
    }
  }

  /**
   * micro-compact 策略：微压缩
   *
   * 将旧的、可压缩的 tool_result 替换为占位符。
   * 增强特性：
   * 1. 工具类型白名单：只压缩 COMPACTABLE_TOOLS 中的工具结果
   * 2. time-based 触发：超过 gapThresholdMinutes 的旧工具结果才可清除
   * 3. cached 路径：利用 cache_edits API 在不破坏 prompt cache 的前提下删除工具结果
   * 4. 区分可压缩/不可压缩工具结果（Edit/Write 的结果应保留）
   *
   * 这是零 API 调用的压缩策略。
   */
  private applyMicroCompact(
    messages: Message[],
    isEmergency: boolean,
  ): PhaseResult {
    // 紧急模式下保留更少 tool_result
    // P2-9 修复：确保保留数不小于 1，避免清理过于激进
    const keepRecent = isEmergency
      ? Math.max(Math.floor(this.params.microKeepRecent / 2), 1)
      : this.params.microKeepRecent

    const gapThresholdMs = this.params.gapThresholdMinutes * 60 * 1000
    const now = Date.now()

    // 收集所有可压缩的 tool_result 位置信息
    const toolResultPositions: Array<{
      msgIdx: number
      blockIdx: number
      toolUseId: string
      toolName?: string
      timestamp?: number
      isCompactable: boolean
    }> = []

    // 第一遍：收集所有 tool_result，标记是否可压缩
    // P1-9 修复：不可压缩消息中的 tool_result 也不可压缩
    messages.forEach((msg, msgIdx) => {
      msg.content.forEach((block, blockIdx) => {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          // 查找对应的 tool_use 以获取工具名称
          const toolName = this.findToolNameForResult(messages, toolResult.toolUseId)
          // P1-9 修复：不可压缩消息中的 tool_result 也不可压缩
          const isCompactable = msg.nonCompressible !== true && this.isToolResultCompactable(toolName)

          toolResultPositions.push({
            msgIdx,
            blockIdx,
            toolUseId: toolResult.toolUseId,
            toolName,
            timestamp: msg.timestamp,
            isCompactable,
          })
        }
      })
    })

    // 筛选出可压缩的 tool_result
    const compactablePositions = toolResultPositions.filter(pos => pos.isCompactable)

    // 如果可压缩 tool_result 数量不超过保留数，不需要微压缩
    if (compactablePositions.length <= keepRecent) {
      return {
        phase: 'micro-compact',
        messages,
        applied: false,
        errors: [],
        stats: {
          compactedCount: 0,
          totalToolResults: toolResultPositions.length,
          compactableToolResults: compactablePositions.length,
          nonCompactableToolResults: toolResultPositions.length - compactablePositions.length,
        },
      }
    }

    // 需要被替换的旧 tool_result（保留最近 N 个可压缩的）
    const toReplaceCandidates = compactablePositions.slice(0, -keepRecent)

    // time-based 过滤：只替换超过 gapThresholdMinutes 的旧工具结果
    const toReplace = toReplaceCandidates.filter(pos => {
      // 如果没有时间戳，默认可压缩（向后兼容）
      if (!pos.timestamp) return true
      const age = now - pos.timestamp
      return age > gapThresholdMs
    })

    let compactedCount = 0
    let cachedCompactCount = 0

    // 深拷贝消息
    const result = messages.map(msg => ({
      ...msg,
      content: [...msg.content],
    }))

    // 替换旧的 tool_result 为占位符
    for (const pos of toReplace) {
      const msg = result[pos.msgIdx]!
      const block = msg.content[pos.blockIdx] as ToolResultContent

      // cached microcompact 路径：利用 cache_edits API
      // 在不破坏 prompt cache 的前提下删除工具结果
      if (this.params.enableCachedMicroCompact) {
        // 使用 cache-aware 占位符，标记此结果已被 cached 路径压缩
        msg.content[pos.blockIdx] = {
          ...block,
          content: `[tool_result for ${block.toolUseId} (${pos.toolName ?? 'unknown'}) has been compacted via cached path]`,
        } as ToolResultContent
        cachedCompactCount++
      } else {
        msg.content[pos.blockIdx] = {
          ...block,
          content: `[tool_result for ${block.toolUseId} (${pos.toolName ?? 'unknown'}) has been compacted]`,
        } as ToolResultContent
      }
      compactedCount++
    }

    return {
      phase: 'micro-compact',
      messages: result,
      applied: compactedCount > 0,
      errors: [],
      stats: {
        compactedCount,
        cachedCompactCount,
        totalToolResults: toolResultPositions.length,
        compactableToolResults: compactablePositions.length,
        nonCompactableToolResults: toolResultPositions.length - compactablePositions.length,
        timeFilteredOut: toReplaceCandidates.length - toReplace.length,
      },
    }
  }

  /**
   * 判断工具结果是否可压缩
   *
   * 使用白名单和黑名单双重判断：
   * 1. 在 NON_COMPACTABLE_TOOLS 黑名单中 → 不可压缩
   * 2. 在 COMPACTABLE_TOOLS 白名单中 → 可压缩
   * 3. 不在任一列表中 → 默认不可压缩（安全策略）
   */
  private isToolResultCompactable(toolName?: string): boolean {
    if (!toolName) return false
    if (NON_COMPACTABLE_TOOLS.has(toolName)) return false
    if (COMPACTABLE_TOOLS.has(toolName)) return true
    // 未知工具默认不可压缩（安全策略）
    return false
  }

  /**
   * 查找 tool_result 对应的 tool_use 中的工具名称
   *
   * 通过 toolUseId 关联 tool_result 和 tool_use，
   * 获取工具名称用于判断是否可压缩。
   */
  private findToolNameForResult(
    messages: Message[],
    toolUseId: string,
  ): string | undefined {
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_use' && block.id === toolUseId) {
          return block.name
        }
      }
    }
    return undefined
  }

  // ─── 阶段 4: 重建追踪 ────────────────────────────────────

  /**
   * 重建追踪阶段
   *
   * 压缩成功后，从新状态重建所有跟踪数据：
   * - token 计数重建
   * - 任务预算跟踪
   * - 轮次跟踪更新
   * - 压缩后消息生成
   */
  private executeRebuildTracking(
    messages: Message[],
    context: SkillContext,
    budget: ContextBudget,
  ): PhaseResult {
    const errors: string[] = []

    // 估算压缩后的 token 数
    const estimatedTokens = this.estimateTokens(
      messages, context.tokenUsage, context.messages,
    )

    // 生成压缩边界标记消息
    const boundaryMarker: Message = {
      role: 'system',
      content: [{
        type: 'text',
        text: `[上下文卫生系统压缩边界：${budget.currentTokens} → ~${estimatedTokens} tokens]`,
      }],
      timestamp: Date.now(),
    }

    // 将边界标记插入到第一条 system 消息之后
    const systemMsgCount = messages.filter(m => m.role === 'system').length
    const result = [...messages]
    result.splice(systemMsgCount > 0 ? systemMsgCount : 0, 0, boundaryMarker)

    errors.push(`token 计数从 ${budget.currentTokens} 重建为 ~${estimatedTokens}`)

    return {
      phase: 'rebuild-tracking',
      messages: result,
      applied: true,
      errors,
      stats: {
        estimatedTokensAfter: estimatedTokens,
        originalTokens: budget.currentTokens,
      },
    }
  }

  // ─── 阶段 5: 延迟错误 ────────────────────────────────────

  /**
   * 延迟错误阶段
   *
   * 中间错误不应立即暴露给用户，应先尝试恢复路径。
   * 检测到 prompt-too-long、媒体溢出、max-output 等错误时暂存。
   */
  private executeWithholdErrors(
    messages: Message[],
    _context: SkillContext,
    budget: ContextBudget,
  ): PhaseResult {
    const errors: string[] = []

    // 检测是否超出限制
    if (budget.currentTokens > budget.maxTokens) {
      this.withheldErrors.push('prompt-too-long')
      errors.push('检测到 prompt-too-long 错误，已暂存，将尝试恢复路径')
    }

    // 检测媒体溢出（消息中包含大量图片/文档内容块）
    const mediaOverflow = this.detectMediaOverflow(messages)
    if (mediaOverflow) {
      this.withheldErrors.push('media-overflow')
      errors.push('检测到媒体溢出，已暂存，将尝试恢复路径')
    }

    return {
      phase: 'withhold-errors',
      messages,
      applied: this.withheldErrors.length > 0,
      errors,
    }
  }

  /**
   * 检测媒体溢出
   *
   * 检查消息中是否包含过多的大内容块。
   */
  private detectMediaOverflow(messages: Message[]): boolean {
    let largeContentCount = 0
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          if (toolResult.content.length > this.params.budgetThreshold * 2) {
            largeContentCount++
          }
        }
      }
    }
    return largeContentCount > 3
  }

  // ─── 阶段 6: 响应式恢复 ──────────────────────────────────

  /**
   * 响应式恢复阶段
   *
   * 从压缩错误中恢复，按阶梯尝试：
   * 1. context-collapse 排水
   * 2. 反应性压缩
   */
  private executeReactiveRecovery(
    messages: Message[],
    _context: SkillContext,
    _budget: ContextBudget,
  ): PhaseResult {
    const errors: string[] = []
    let currentMessages = messages
    let recovered = false

    // 阶梯 1: 更激进的 snip（保留更少消息）
    const aggressiveSnipResult = this.applySnip(currentMessages, true)
    if (aggressiveSnipResult.applied) {
      currentMessages = aggressiveSnipResult.messages
      recovered = true
      errors.push('响应式恢复：执行了更激进的 snip')
    }

    // 阶梯 2: 更激进的 micro-compact
    const aggressiveMicroResult = this.applyMicroCompact(currentMessages, true)
    if (aggressiveMicroResult.applied) {
      currentMessages = aggressiveMicroResult.messages
      recovered = true
      errors.push('响应式恢复：执行了更激进的 micro-compact')
    }

    // 清除暂存的错误
    if (recovered) {
      const recoveredErrorTypes = [...this.withheldErrors]
      this.withheldErrors = []
      errors.push(`已恢复的错误类型：${recoveredErrorTypes.join(', ')}`)
    }

    return {
      phase: 'reactive-recovery',
      messages: currentMessages,
      applied: recovered,
      errors,
    }
  }

  // ─── 阶段 7: 收集附件 ────────────────────────────────────

  /**
   * 收集附件阶段
   *
   * 压缩后收集工具结果附件，确保关键上下文不丢失。
   * 包括：文件附件恢复、技能附件、延迟工具增量等。
   */
  private executeCollectAttachments(
    messages: Message[],
    _context: SkillContext,
  ): PhaseResult {
    const errors: string[] = []

    // 收集压缩后需要恢复的附件信息
    const attachmentInfo: string[] = []

    // 收集工具使用摘要（去重）
    const toolUseIds = new Set<string>()
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_use') {
          toolUseIds.add(block.name)
        }
      }
    }

    if (toolUseIds.size > 0) {
      attachmentInfo.push(`可用工具：${Array.from(toolUseIds).join(', ')}`)
    }

    // 如果有附件信息，添加附件消息
    if (attachmentInfo.length > 0) {
      const attachmentMessage: Message = {
        role: 'system',
        content: [{
          type: 'text',
          text: `[压缩后附件恢复]\n${attachmentInfo.join('\n')}`,
        }],
        timestamp: Date.now(),
        // P1-9 修复：压缩后恢复的附件信息（可用工具列表等）标记为不可压缩
        // 防止在后续压缩中被再次裁剪，导致工具引用失效
        nonCompressible: true,
      }
      messages = [...messages, attachmentMessage]
    }

    return {
      phase: 'collect-attachments',
      messages,
      applied: true,
      errors,
      stats: { attachmentCount: attachmentInfo.length },
    }
  }

  // ─── 阶段 8: 刷新工具池 ──────────────────────────────────

  /**
   * 刷新工具池阶段
   *
   * 压缩可能导致工具引用失效，需要刷新可用工具列表。
   * 新的 MCP 连接可能添加工具，技能加载/卸载改变可用工具。
   */
  private executeRefreshToolPool(
    messages: Message[],
    context: SkillContext,
  ): PhaseResult {
    const errors: string[] = []

    // 记录当前可用工具列表
    const availableTools = context.tools.map(t => t.name)

    // 添加工具池刷新标记消息
    const refreshMessage: Message = {
      role: 'system',
      content: [{
        type: 'text',
        text: `[工具池刷新：当前可用 ${availableTools.length} 个工具]`,
      }],
      timestamp: Date.now(),
    }

    return {
      phase: 'refresh-tool-pool',
      messages: [...messages, refreshMessage],
      applied: true,
      errors,
      stats: { toolCount: availableTools.length },
    }
  }

  // ─── 辅助方法 ────────────────────────────────────────────

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    const keys = Object.keys(DEFAULTS) as Array<keyof typeof DEFAULTS>
    for (const key of keys) {
      if (typeof params[key] === 'number') {
        (this.params as Record<string, unknown>)[key] = params[key]
      }
    }
  }

  /**
   * 应用预取的压缩配置覆盖
   *
   * 将 prefetch 阶段预加载的压缩配置应用到运行时参数中。
   * 仅覆盖 DEFAULTS 中定义的数值型参数，忽略无效值。
   *
   * @param config - 预取的压缩配置
   * @returns 被覆盖的参数键名列表
   */
  private applyPrefetchedConfig(config: Record<string, unknown>): string[] {
    const overriddenKeys: string[] = []
    const defaultKeys = Object.keys(DEFAULTS) as Array<keyof typeof DEFAULTS>

    for (const key of defaultKeys) {
      if (key in config && typeof config[key] === 'number') {
        (this.params as Record<string, unknown>)[key] = config[key]
        overriddenKeys.push(key)
      }
    }

    return overriddenKeys
  }

  /**
   * 估算压缩后的 token 数
   *
   * 基于消息内容长度的变化比例来估算 token 变化。
   */
  private estimateTokens(
    compressedMessages: Message[],
    originalUsage: { totalTokens: number; promptTokens: number; completionTokens: number },
    originalMessages: Message[],
  ): number {
    const originalLength = originalMessages.reduce(
      (sum, msg) => sum + this.estimateMessageLength(msg), 0,
    )
    const compressedLength = compressedMessages.reduce(
      (sum, msg) => sum + this.estimateMessageLength(msg), 0,
    )

    if (originalLength === 0) return originalUsage.totalTokens

    const ratio = compressedLength / originalLength
    return Math.round(originalUsage.promptTokens * ratio + originalUsage.completionTokens)
  }

  /**
   * 估算单条消息的文本长度
   */
  private estimateMessageLength(msg: Message): number {
    return msg.content.reduce((sum, block) => {
      switch (block.type) {
        case 'text':
          return sum + block.text.length
        case 'tool_use':
          return sum + JSON.stringify(block.input).length + block.name.length
        case 'tool_result':
          return sum + block.content.length
        case 'thinking':
          return sum + block.text.length
        default:
          return sum
      }
    }, 0)
  }

  /**
   * 获取已加载的策略（用于调试和测试）
   */
  getStrategyLoader(): Readonly<MarkdownStrategySkill> {
    return this.strategyLoader
  }

  /**
   * 获取暂存的错误列表（用于调试和测试）
   */
  getWithheldErrors(): readonly string[] {
    return this.withheldErrors
  }

  /**
   * 获取当前参数配置（用于调试和测试）
   */
  getParams(): Readonly<typeof DEFAULTS> {
    return { ...this.params }
  }

  /**
   * 获取预取结果（用于调试和测试，以及后续阶段消费）
   */
  getPrefetchResults(): Readonly<PrefetchResults> {
    return this.prefetchResults
  }
}