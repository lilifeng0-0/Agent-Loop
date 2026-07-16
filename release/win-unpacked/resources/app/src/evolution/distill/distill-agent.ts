/**
 * DistillAgent — 模式固化 Agent
 *
 * 识别高频工作模式，固化为新 Skill。
 * 属于主动式进化管线，与反应式进化（EvolutionOrchestrator）和 Dream 互补。
 *
 * 核心逻辑：
 * 1. 模式提取：从执行日志中识别反复出现的 Skill 组合和工具调用序列
 * 2. 模式匹配：将相同序列（Skill 顺序+工具顺序一致）聚合，计算出现次数
 * 3. 阈值过滤：只保留出现次数 >= patternThreshold 的模式
 * 4. 固化：将高频模式创建为新的 Skill（SKILL.md），描述其适用场景和执行步骤
 *
 * 设计原则：
 * - Distill 执行失败不阻塞系统
 * - 模式识别基于序列匹配，不引入第三方库
 * - 固化后的 Skill 需要人工审核后才能激活
 * - 模式 ID 使用确定性哈希，确保相同模式产生相同 ID
 *
 * @module evolution/distill/distill-agent
 */

import type { ExecutionEvent } from '../../types/context.js'
import type { SkillId } from '../../types/skill.js'
import type { SkillWriter } from '../../storage/skill-writer.js'
import type { SkillReader } from '../../storage/skill-reader.js'
import type { ParsedSkill } from '../../storage/skill-reader.js'
import type { ExecutionLogStore, FrequentPattern } from '../execution-log-store.js'
import { DISTILL_THRESHOLDS } from '../../config/index.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('DistillAgent')

/** Distill Agent 配置 */
export interface DistillConfig {
  /** 触发阈值（相同模式出现次数，默认 3） */
  patternThreshold: number
  /** 最小模式长度（消息轮数，默认 2） */
  minPatternLength: number
  /** 是否启用自动创建 Skill */
  autoCreateSkill: boolean
  /** 是否为干运行模式（无 SkillWriter 时不持久化，默认 false） */
  dryRun?: boolean
  /** 会话时间窗口（毫秒，默认 5 分钟 = 300000） */
  sessionWindowMs?: number
}

/** 工作模式 */
export interface Pattern {
  /** 模式 ID（确定性哈希） */
  id: string
  /** 模式描述 */
  description: string
  /** 出现次数 */
  occurrenceCount: number
  /** 涉及的 Skill 组合 */
  skillSequence: SkillId[]
  /** 涉及的工具组合 */
  toolSequence: string[]
  /** 首次出现时间 */
  firstSeen: number
  /** 最近出现时间 */
  lastSeen: number
}

/** 待审核的 Skill 信息 */
export interface PendingSkill {
  /** Skill ID */
  skillId: string
  /** 模式 ID */
  patternId: string
  /** 创建时间 */
  createdAt: number
  /** 模式描述 */
  description: string
  /** 是否需要审核 */
  requiresApproval: boolean
}

/** Distill 执行结果 */
export interface DistillResult {
  /** 发现的模式数量 */
  patternsFound: number
  /** 固化为 Skill 的数量 */
  skillsCreated: number
  /** 新创建的 Skill ID 列表 */
  newSkillIds: string[]
  /** 待审核的新 Skill 列表 */
  pendingSkills: PendingSkill[]
  /** 执行耗时（毫秒） */
  duration: number
  /** 基于历史执行数据的高频模式（来自 ExecutionLogStore） */
  historicalPatterns?: DistillHistoricalPatterns
  /** 执行过程中的错误信息 */
  error?: string
}

/** Distill 历史模式上下文（来自 ExecutionLogStore） */
export interface DistillHistoricalPatterns {
  /** 高频执行模式列表 */
  frequentPatterns: FrequentPattern[]
  /** 模式发现的时间范围 */
  timeRange?: { start: number; end: number }
}

/** 默认 Distill 配置 */
const DEFAULT_DISTILL_CONFIG: DistillConfig = {
  patternThreshold: DISTILL_THRESHOLDS.PATTERN_THRESHOLD,
  minPatternLength: DISTILL_THRESHOLDS.MIN_PATTERN_LENGTH,
  autoCreateSkill: false,
  sessionWindowMs: 5 * 60 * 1000,
}

/** P2-15 修复：滑动窗口最大序列长度上限
 *
 * extractPatterns 中滑动窗口的 O(n²) 复杂度来源于：
 * for len in [minPatternLength..seqLength]  → O(n)
 *   for start in [0..seqLength-len]         → O(n)
 *
 * 当序列长度很大时（如数百个 Skill），组合数爆炸。
 * 添加此上限，超过时截断序列，将复杂度从 O(n²) 限制为 O(MAX_PATTERN_LENGTH²)。
 */
const MAX_PATTERN_LENGTH = 20

/**
 * Distill Agent — 模式固化
 *
 * 从执行日志中识别高频工作模式，将其固化为新的 Skill。
 * 与反应式进化管线和 Dream 互补，形成完整的进化闭环。
 */
export class DistillAgent {
  /** 配置 */
  private readonly config: DistillConfig

  /** Skill 写入器 */
  private readonly skillWriter?: SkillWriter

  /** Skill 读取器（可选，用于检查 Skill 是否已存在） */
  private readonly skillReader?: SkillReader

  /** 执行日志存储（可选，用于获取历史执行数据） */
  private readonly executionLogStore?: ExecutionLogStore

  /** 已发现的模式缓存 */
  private knownPatterns: Map<string, Pattern> = new Map()

  /** 待审核的 Skill 列表（skillId → PendingSkill） */
  private pendingSkillsMap: Map<string, PendingSkill> = new Map()

  /**
   * @param config - 部分配置，未指定的字段使用默认值
   * @param skillWriter - Skill 写入器（用于创建新的 Skill 文件）
   * @param executionLogStore - 执行日志存储（用于获取历史执行数据）
   */
  constructor(
    config?: Partial<DistillConfig>,
    skillWriter?: SkillWriter,
    executionLogStore?: ExecutionLogStore,
    skillReader?: SkillReader,
  ) {
    this.config = { ...DEFAULT_DISTILL_CONFIG, ...config }
    this.skillWriter = skillWriter
    this.executionLogStore = executionLogStore
    this.skillReader = skillReader
  }

  /**
   * 执行 Distill 模式固化
   *
   * 从执行日志中提取工作模式，将高频模式固化为新 Skill。
   * 任何步骤失败不会阻塞后续步骤。
   *
   * @param executionLogs - 执行事件列表
   * @returns Distill 执行结果
   */
  async run(executionLogs: ExecutionEvent[]): Promise<DistillResult> {
    const startTime = Date.now()
    const result: DistillResult = {
      patternsFound: 0,
      skillsCreated: 0,
      newSkillIds: [],
      pendingSkills: [],
      duration: 0,
    }

    try {
      // ─── 从 ExecutionLogStore 获取高频模式 ─────────────────
      if (this.executionLogStore) {
        result.historicalPatterns = await this.buildHistoricalPatterns()
      }

      // ─── Step 1: 提取模式 ─────────────────────────────────
      const patterns = this.extractPatterns(executionLogs)

      // ─── Step 2: 过滤低频模式 ─────────────────────────────
      const significantPatterns = patterns.filter(
        p => p.occurrenceCount >= this.config.patternThreshold
          && p.skillSequence.length >= this.config.minPatternLength,
      )

      result.patternsFound = significantPatterns.length

      // 更新已知模式缓存
      for (const pattern of significantPatterns) {
        this.knownPatterns.set(pattern.id, pattern)
      }

      // ─── Step 3: 固化高频模式 ─────────────────────────────
      if (this.config.autoCreateSkill) {
        for (const pattern of significantPatterns) {
          try {
            const newSkillId = await this.crystallizePattern(pattern)
            if (newSkillId !== null) {
              result.skillsCreated++
              result.newSkillIds.push(newSkillId)

              // 新创建的 Skill 默认标记为 pending，需要人工审核
              const pendingSkill: PendingSkill = {
                skillId: newSkillId,
                patternId: pattern.id,
                createdAt: Date.now(),
                description: pattern.description,
                requiresApproval: true,
              }
              this.pendingSkillsMap.set(newSkillId, pendingSkill)
              result.pendingSkills.push(pendingSkill)
            }
          } catch (error) {
            // 单个模式固化失败不阻塞其他模式
            logger.warn(`固化模式 "${pattern.id}" 时出错`, { error: error instanceof Error ? error.message : String(error) })
          }
        }
      }
    } catch (error) {
      logger.error('Distill 执行失败', { error: error instanceof Error ? error.message : String(error) })
      result.error = error instanceof Error ? error.message : String(error)
    }

    result.duration = Date.now() - startTime
    return result
  }

  /**
   * 获取已发现的模式
   *
   * @returns 所有已知模式列表
   */
  getKnownPatterns(): Pattern[] {
    return Array.from(this.knownPatterns.values())
  }

  /**
   * 获取当前配置
   *
   * @returns 当前 Distill 配置
   */
  getConfig(): DistillConfig {
    return { ...this.config }
  }

  /**
   * 获取所有待审核的 Skill
   *
   * @returns 待审核的 Skill 列表
   */
  getPendingSkills(): PendingSkill[] {
    return Array.from(this.pendingSkillsMap.values())
  }

  /**
   * 审核通过新创建的 Skill
   *
   * 将 Skill 从 pending 状态移除，标记为已审核。
   * 审核通过后，Skill 才可以正式加入 SkillRegistry。
   *
   * @param skillId - 要审核通过的 Skill ID
   * @returns 是否成功审核（false 表示 Skill 不存在或已审核）
   */
  approveCreatedSkill(skillId: string): boolean {
    const pending = this.pendingSkillsMap.get(skillId)
    if (!pending) {
      return false
    }

    // 标记为已审核
    pending.requiresApproval = false
    this.pendingSkillsMap.delete(skillId)

    // 持久化审核状态（如果有 SkillWriter）
    if (this.skillWriter) {
      this.persistApprovalStatus(skillId, 'approved').catch(error => {
        console.error(
          `[DistillAgent] 持久化审核状态失败: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    }

    console.info(
      `[DistillAgent] Skill "${skillId}" 审核通过，已从待审核列表移除`,
    )
    return true
  }

  /**
   * 审核拒绝新创建的 Skill
   *
   * 将 Skill 从 pending 状态移除并标记为已拒绝。
   * 拒绝后，Skill 不会加入 SkillRegistry。
   *
   * @param skillId - 要拒绝的 Skill ID
   * @returns 是否成功拒绝（false 表示 Skill 不存在或已审核）
   */
  rejectCreatedSkill(skillId: string): boolean {
    const pending = this.pendingSkillsMap.get(skillId)
    if (!pending) {
      return false
    }

    // 从待审核列表移除
    this.pendingSkillsMap.delete(skillId)

    // 持久化审核状态（如果有 SkillWriter）
    if (this.skillWriter) {
      this.persistApprovalStatus(skillId, 'rejected').catch(error => {
        console.error(
          `[DistillAgent] 持久化审核状态失败: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    }

    console.info(
      `[DistillAgent] Skill "${skillId}" 审核拒绝，已从待审核列表移除`,
    )
    return true
  }

  /**
   * 从执行日志中提取工作模式
   *
   * 识别反复出现的 Skill 组合和工具调用序列。
   * 使用滑动窗口提取子序列，然后聚合相同序列。
   *
   * @param logs - 执行事件列表
   * @returns 发现的模式列表
   */
  extractPatterns(logs: ExecutionEvent[]): Pattern[] {
    if (logs.length === 0) {
      return []
    }

    // 按时间排序
    const sortedLogs = [...logs].sort((a, b) => a.timestamp - b.timestamp)

    // 按会话分组
    const sessionLogs = this.groupBySession(sortedLogs)

    // 提取每个会话的 Skill 序列和工具序列
    const sequences: Array<{
      skillSequence: SkillId[]
      toolSequence: string[]
      timestamp: number
    }> = []

    for (const [, events] of sessionLogs) {
      const skillSeq = this.extractSkillSequence(events)
      const toolSeq = this.extractToolSequence(events)

      if (skillSeq.length >= this.config.minPatternLength) {
        sequences.push({
          skillSequence: skillSeq,
          toolSequence: toolSeq,
          timestamp: events[0]?.timestamp ?? Date.now(),
        })
      }
    }

    // 使用滑动窗口提取子序列模式
    const patternMap = new Map<string, Pattern>()

    for (const seq of sequences) {
      // P2-15 修复：截断过长的序列，限制滑动窗口的 O(n²) 复杂度
      // 当序列长度超过 MAX_PATTERN_LENGTH 时，只取最后 MAX_PATTERN_LENGTH 个元素
      // （最近的执行行为更有参考价值）
      const effectiveSkillSeq = seq.skillSequence.length > MAX_PATTERN_LENGTH
        ? seq.skillSequence.slice(-MAX_PATTERN_LENGTH)
        : seq.skillSequence
      const effectiveToolSeq = seq.toolSequence.length > MAX_PATTERN_LENGTH
        ? seq.toolSequence.slice(-MAX_PATTERN_LENGTH)
        : seq.toolSequence

      // 提取不同长度的子序列
      for (let len = this.config.minPatternLength; len <= effectiveSkillSeq.length; len++) {
        for (let start = 0; start <= effectiveSkillSeq.length - len; start++) {
          const subSkillSeq = effectiveSkillSeq.slice(start, start + len)
          const subToolSeq = effectiveToolSeq.slice(start, start + len)

          // 生成模式键
          const patternKey = this.generatePatternKey(subSkillSeq, subToolSeq)

          // 更新模式计数
          const existing = patternMap.get(patternKey)
          if (existing) {
            existing.occurrenceCount++
            existing.lastSeen = Math.max(existing.lastSeen, seq.timestamp)
          } else {
            patternMap.set(patternKey, {
              id: patternKey,
              description: this.generatePatternDescription(subSkillSeq, subToolSeq),
              occurrenceCount: 1,
              skillSequence: subSkillSeq,
              toolSequence: subToolSeq,
              firstSeen: seq.timestamp,
              lastSeen: seq.timestamp,
            })
          }
        }
      }
    }

    return Array.from(patternMap.values())
  }

  /**
   * 将模式固化为 Skill
   *
   * 将高频模式创建为新的 SKILL.md 文件。
   * 如果没有 SkillWriter，返回 null。
   *
   * @param pattern - 要固化的模式
   * @returns 新创建的 Skill ID，如果无法创建则返回 null
   */
  async crystallizePattern(pattern: Pattern): Promise<string | null> {
    if (!this.skillWriter) {
      return null
    }

    // 生成新的 Skill ID
    const newSkillId = `distilled-${pattern.id}`

    // 检查 Skill 是否已存在
    if (this.skillReader) {
      try {
        const existing = await this.skillReader.read(newSkillId as SkillId)
        if (existing) {
          console.info(
            `[DistillAgent] Skill "${newSkillId}" 已存在，跳过创建`,
          )
          return null
        }
      } catch (error) {
        // 区分"文件不存在"和其他 I/O 错误
        const isFileNotFound = error instanceof Error && 
          (error.message.includes('ENOENT') || error.message.includes('not found') || error.message.includes('does not exist'))
        if (isFileNotFound) {
          // 读取失败说明 Skill 不存在，可以继续创建
          logger.debug('Skill 不存在，继续创建', { skillId: newSkillId })
        } else {
          // 其他 I/O 错误需要记录
          logger.warn(`检查 Skill "${newSkillId}" 是否存在时出错`, { error: error instanceof Error ? error.message : String(error) })
        }
      }
    }

    // 构建 Skill 内容
    const parsedSkill: ParsedSkill = {
      id: newSkillId as SkillId,
      version: 1,
      description: pattern.description,
      subResources: [],
      params: {
        sourcePatternId: pattern.id,
        occurrenceCount: pattern.occurrenceCount,
        autoCreated: true,
        pending: true,
        requiresApproval: true,
      },
      strategyContent: this.generateStrategyContent(pattern),
      rawContent: '',
    }

    // 序列化为完整 markdown
    parsedSkill.rawContent = this.serializeToMarkdown(parsedSkill)

    // 写入文件
    try {
      await this.skillWriter.write(newSkillId, parsedSkill)
      return newSkillId
    } catch (error) {
      logger.error(`写入 Skill "${newSkillId}" 失败`, { error: error instanceof Error ? error.message : String(error) })
      return null
    }
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 按会话分组执行事件
   *
   * @param logs - 排序后的执行事件列表
   * @returns 按会话 ID 分组的事件映射
   */
  private groupBySession(logs: ExecutionEvent[]): Map<string, ExecutionEvent[]> {
    const sessions = new Map<string, ExecutionEvent[]>()

    for (const event of logs) {
      // 使用 skillId + 时间窗口作为会话标识
      // 简化实现：使用事件中的 sessionId（如果有）
      const sessionId = this.extractSessionId(event)
      const existing = sessions.get(sessionId) ?? []
      existing.push(event)
      sessions.set(sessionId, existing)
    }

    return sessions
  }

  /**
   * 从执行事件中提取会话 ID
   *
   * @param event - 执行事件
   * @returns 会话 ID
   */
  private extractSessionId(event: ExecutionEvent): string {
    // 如果 input 中有 sessionId，使用它
    if (
      typeof event.input === 'object' &&
      event.input !== null &&
      'sessionId' in event.input
    ) {
      const sessionId = (event.input as Record<string, unknown>).sessionId
      if (typeof sessionId === 'string') {
        return sessionId
      }
    }

    // 否则使用时间窗口（使用配置的会话时间窗口）
    const sessionWindowMs = this.config.sessionWindowMs ?? 5 * 60 * 1000
    return `session-${Math.floor(event.timestamp / sessionWindowMs)}`
  }

  /**
   * 从事件列表中提取 Skill 序列
   *
   * 按时间顺序提取 Skill ID，去除连续重复。
   *
   * @param events - 执行事件列表
   * @returns Skill ID 序列
   */
  private extractSkillSequence(events: ExecutionEvent[]): SkillId[] {
    const sequence: SkillId[] = []
    let lastSkillId: SkillId | null = null

    for (const event of events) {
      // 去除连续重复
      if (event.skillId !== lastSkillId) {
        sequence.push(event.skillId)
        lastSkillId = event.skillId
      }
    }

    return sequence
  }

  /**
   * 从事件列表中提取工具序列
   *
   * 按时间顺序提取工具名称，去除连续重复。
   *
   * @param events - 执行事件列表
   * @returns 工具名称序列
   */
  private extractToolSequence(events: ExecutionEvent[]): string[] {
    const sequence: string[] = []
    let lastTool: string | null = null

    for (const event of events) {
      if (event.eventType === 'tool-call' || event.eventType === 'tool_execution') {
        // 从 input 中提取工具名称
        const toolName = this.extractToolName(event)
        if (toolName && toolName !== lastTool) {
          sequence.push(toolName)
          lastTool = toolName
        }
      }
    }

    return sequence
  }

  /**
   * 从执行事件中提取工具名称
   *
   * @param event - 执行事件
   * @returns 工具名称，如果无法提取则返回 null
   */
  private extractToolName(event: ExecutionEvent): string | null {
    if (
      typeof event.input === 'object' &&
      event.input !== null &&
      'name' in event.input
    ) {
      const name = (event.input as Record<string, unknown>).name
      if (typeof name === 'string') {
        return name
      }
    }

    if (
      typeof event.input === 'object' &&
      event.input !== null &&
      'tool' in event.input
    ) {
      const tool = (event.input as Record<string, unknown>).tool
      if (typeof tool === 'string') {
        return tool
      }
    }

    return null
  }

  /**
   * 生成模式键
   *
   * 使用 Skill 序列和工具序列生成确定性键，
   * 确保相同模式产生相同键。
   *
   * @param skillSequence - Skill 序列
   * @param toolSequence - 工具序列
   * @returns 模式键
   */
  private generatePatternKey(
    skillSequence: SkillId[],
    toolSequence: string[],
  ): string {
    const skillPart = skillSequence.join('→')
    const toolPart = toolSequence.length > 0 ? `|${toolSequence.join('→')}` : ''

    // 使用 FNV-1a 哈希算法，碰撞率远低于简单字符码求和
    const raw = `${skillPart}${toolPart}`
    let hash = 2166136261 // FNV offset basis
    for (let i = 0; i < raw.length; i++) {
      hash ^= raw.charCodeAt(i)
      hash = Math.imul(hash, 16777619) // FNV prime
    }

    return `p${(hash >>> 0).toString(36)}`
  }

  /**
   * 生成模式描述
   *
   * 根据 Skill 序列和工具序列生成人类可读的描述。
   *
   * @param skillSequence - Skill 序列
   * @param toolSequence - 工具序列
   * @returns 模式描述
   */
  private generatePatternDescription(
    skillSequence: SkillId[],
    toolSequence: string[],
  ): string {
    const skillPart = skillSequence
      .map(s => this.formatSkillName(s))
      .join(' → ')

    if (toolSequence.length > 0) {
      const toolPart = toolSequence.join(', ')
      return `工作流模式：${skillPart}，常用工具：${toolPart}`
    }

    return `工作流模式：${skillPart}`
  }

  /**
   * 格式化 Skill 名称
   *
   * 将 kebab-case 转换为 Title Case。
   *
   * @param skillId - Skill ID
   * @returns 格式化后的名称
   */
  private formatSkillName(skillId: string): string {
    return skillId
      .split('-')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  }

  /**
   * 生成策略内容
   *
   * 根据模式生成 SKILL.md 中的策略区域内容。
   *
   * @param pattern - 工作模式
   * @returns 策略内容（markdown 格式）
   */
  private generateStrategyContent(pattern: Pattern): string {
    const lines: string[] = []

    lines.push('### 适用场景')
    lines.push('')
    lines.push(`此 Skill 由 Distill 自动识别并固化，出现频率：${pattern.occurrenceCount} 次。`)
    lines.push(`涉及的 Skill 组合：${pattern.skillSequence.join(' → ')}`)
    if (pattern.toolSequence.length > 0) {
      lines.push(`常用的工具组合：${pattern.toolSequence.join(', ')}`)
    }
    lines.push('')

    lines.push('### 执行步骤')
    lines.push('')
    for (let i = 0; i < pattern.skillSequence.length; i++) {
      const skillName = this.formatSkillName(pattern.skillSequence[i]!)
      const toolInfo = i < pattern.toolSequence.length
        ? `（使用 ${pattern.toolSequence[i]}）`
        : ''
      lines.push(`${i + 1}. ${skillName}${toolInfo}`)
    }
    lines.push('')

    lines.push('### 注意事项')
    lines.push('')
    lines.push('- 此 Skill 由系统自动识别并固化，使用前请确认适用性')
    lines.push('- 如发现不适用的场景，请反馈以优化模式识别')
    lines.push('')

    return lines.join('\n')
  }

  /**
   * 将 ParsedSkill 序列化为 markdown
   *
   * @param skill - 解析后的 Skill 数据
   * @returns markdown 内容
   */
  private serializeToMarkdown(skill: ParsedSkill): string {
    const lines: string[] = []

    // 标题
    lines.push(`# ${this.formatSkillName(skill.id)}`)
    lines.push('')

    // ID
    lines.push('## ID')
    lines.push(skill.id)
    lines.push('')

    // Version
    lines.push('## Version')
    lines.push(String(skill.version))
    lines.push('')

    // Description
    lines.push('## Description')
    lines.push(skill.description)
    lines.push('')

    // Strategy
    if (skill.strategyContent) {
      lines.push('## Strategy')
      lines.push('')
      lines.push(skill.strategyContent)
      lines.push('')
    }

    // 参数
    if (Object.keys(skill.params).length > 0) {
      lines.push('### 参数')
      for (const [key, value] of Object.entries(skill.params)) {
        const valueStr = typeof value === 'string' ? value : JSON.stringify(value)
        lines.push(`- ${key}: ${valueStr}`)
      }
      lines.push('')
    }

    return lines.join('\n')
  }

  /**
   * 基于历史执行数据构建高频模式上下文
   *
   * 从 ExecutionLogStore 获取高频执行模式，作为 Distill 的输入上下文。
   * 识别反复出现的 Skill 执行模式，帮助发现可固化的工作模式。
   *
   * @returns 历史模式上下文
   */
  private async buildHistoricalPatterns(): Promise<DistillHistoricalPatterns> {
    // 获取最近 30 天的高频模式（出现次数 >= patternThreshold）
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000
    const timeRange = { start: thirtyDaysAgo, end: Date.now() }

    const frequentPatterns = await this.executionLogStore!.getFrequentPatterns(
      this.config.patternThreshold,
      timeRange,
    )

    return {
      frequentPatterns,
      timeRange,
    }
  }

  /**
   * 持久化审核状态
   *
   * 将审核结果写入 Skill 文件，更新 pending 参数。
   *
   * @param skillId - Skill ID
   * @param status - 审核状态（approved/rejected）
   */
  private async persistApprovalStatus(skillId: string, status: 'approved' | 'rejected'): Promise<void> {
    if (!this.skillWriter || !this.skillReader) return

    try {
      const parsedSkill = await this.skillReader.read(skillId as SkillId)
      if (parsedSkill) {
        const updatedSkill: ParsedSkill = {
          ...parsedSkill,
          params: {
            ...parsedSkill.params,
            pending: status !== 'approved',
            requiresApproval: status !== 'approved',
            approvalStatus: status,
            approvedAt: status === 'approved' ? Date.now() : undefined,
          },
        }
        updatedSkill.rawContent = this.serializeToMarkdown(updatedSkill)
        await this.skillWriter.write(skillId, updatedSkill)
      }
    } catch (error) {
      logger.error('持久化审核状态失败', { error: error instanceof Error ? error.message : String(error) })
    }
  }
}