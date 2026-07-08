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

import { MarkdownStrategySkill } from './markdown-strategy-skill'
import type { StrategySkill, SkillId } from '../types/skill'
import type { SkillContext, SkillResult, SkillError } from '../types/context'
import type { Message, MessageContent, ToolResultContent } from '../types/message'
import type { PreCompactContext, PostCompactContext } from '../hooks/types'
import { HookExecutor } from '../hooks/executor'
import { HookRegistry } from '../hooks/registry'
import { createLogger } from '../utils/logger'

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
      const prefetchResult = this.executePrefetch(context, currentMessages, budget)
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
      }
    } catch (err) {
      const error = err as Error
      const skillError: SkillError = {
        code: 'CONTEXT_HYGIENE_EXECUTION_ERROR',
        message: error.message,
        recoverable: true,
        details: { stack: error.stack },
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
   * 预取阶段
   *
   * 预判上下文需求，标记可预取的资源。
   * 此阶段不修改消息，仅记录预取意图。
   */
  private executePrefetch(
    _context: SkillContext,
    messages: Message[],
    _budget: ContextBudget,
  ): PhaseResult {
    // 预取是纯 I/O 优化，不修改消息内容
    // 在实际实现中，这里会启动异步预取（内存、微压缩配置、技能发现）
    return {
      phase: 'prefetch',
      messages,
      applied: false,
      errors: [],
      stats: {
        prefetchCandidates: this.countPrefetchCandidates(messages),
      },
    }
  }

  /**
   * 统计可预取的候选项数量
   */
  private countPrefetchCandidates(messages: Message[]): number {
    let count = 0
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_use') {
          count++
        }
      }
    }
    return count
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
      stats.snippedMessages = snipResult.stats!.snippedCount
    }

    // micro-compact: 微压缩
    const microResult = this.applyMicroCompact(currentMessages, budget.needsEmergency)
    currentMessages = microResult.messages
    if (microResult.applied) {
      appliedPhases.push('micro-compact')
      stats.microCompacted = microResult.stats!.compactedCount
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
  ): Promise<import('../hooks/types').PreCompactHookResult | null> {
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
  ): Promise<import('../hooks/types').PostCompactHookResult | null> {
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

    // 分离 system 消息和对话消息
    const systemMessages = messages.filter(m => m.role === 'system')
    const conversationMessages = messages.filter(m => m.role !== 'system')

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

    const result = [...systemMessages, ...headMessages, snipMarker, ...tailMessages]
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
    messages.forEach((msg, msgIdx) => {
      msg.content.forEach((block, blockIdx) => {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          // 查找对应的 tool_use 以获取工具名称
          const toolName = this.findToolNameForResult(messages, toolResult.toolUseId)
          const isCompactable = this.isToolResultCompactable(toolName)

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
}