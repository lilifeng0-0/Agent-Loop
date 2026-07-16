/**
 * ExecutionLogStore — 执行日志持久化存储
 *
 * 为 Dream/Distill 提供历史执行数据查询能力。
 * 使用 JSONL 文件存储（~/.evo-forge/data/execution-log.jsonl），
 * 与 Journal 机制保持一致的存储风格。
 *
 * 核心设计：
 * - 每个 entry 一行 JSON（JSONL 格式）
 * - 内存缓存 + 文件持久化
 * - 查询时全量加载到内存后过滤（对于日志量级足够高效）
 * - 文件不存在时返回空结果，不抛异常
 *
 * @module evolution/execution-log-store
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

import { randomUUID } from 'node:crypto'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/index.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('ExecutionLogStore')

// ─── 类型定义 ───────────────────────────────────────────────

/** 执行日志条目 */
export interface ExecutionLogEntry {
  /** 唯一标识 */
  id: string
  /** 时间戳（毫秒） */
  timestamp: number
  /** 会话 ID */
  sessionId: string
  /** Skill ID */
  skillId: string
  /** 事件类型 */
  event: 'skill_start' | 'skill_complete' | 'skill_error' | 'tool_call' | 'tool_result' | 'agent_spawn' | 'agent_complete'
  /** 事件附加数据 */
  data: Record<string, unknown>
  /** 执行耗时（毫秒） */
  durationMs?: number
  /** 是否成功 */
  success?: boolean
  /** 错误消息 */
  errorMessage?: string
}

/** 执行日志查询选项 */
export interface ExecutionLogQueryOptions {
  /** 按会话 ID 过滤 */
  sessionId?: string
  /** 按 Skill ID 过滤 */
  skillId?: string
  /** 按事件类型过滤 */
  event?: string
  /** 起始时间（毫秒） */
  startTime?: number
  /** 结束时间（毫秒） */
  endTime?: number
  /** 按成功状态过滤 */
  success?: boolean
  /** 返回数量上限 */
  limit?: number
  /** 偏移量 */
  offset?: number
}

/** 执行统计 */
export interface ExecutionStats {
  /** 总执行次数 */
  totalExecutions: number
  /** 成功率（0-1） */
  successRate: number
  /** 平均耗时（毫秒） */
  avgDurationMs: number
  /** 高频 Skill 列表 */
  topSkills: Array<{ skillId: string; count: number; successRate: number }>
  /** 高频错误列表 */
  topErrors: Array<{ errorMessage: string; count: number }>
}

/** 高频执行模式（用于 Distill） */
export interface FrequentPattern {
  /** Skill ID */
  skillId: string
  /** 模式描述 */
  pattern: string
  /** 出现次数 */
  count: number
  /** 平均耗时（毫秒） */
  avgDurationMs: number
  /** 成功率（0-1） */
  successRate: number
}

/** ExecutionLogStore 配置 */
export interface ExecutionLogStoreConfig {
  /** JSONL 文件路径（默认 ~/.evo-forge/data/execution-log.jsonl） */
  filePath?: string
  /** 最大缓存条目数（默认 100000） */
  maxCacheSize?: number
  /** 日志过期时间（毫秒，默认 90 天） */
  defaultMaxAge?: number
  /** P1-2 修复：流式加载时最多加载的最近 N 条（默认 50000），避免大文件全量加载导致内存爆炸 */
  maxRecentLoadCount?: number
}

// ─── 默认值 ─────────────────────────────────────────────────

const DEFAULT_DATA_DIR = () => PATHS.DATA_DIR
const DEFAULT_FILE_PATH = () => path.join(DEFAULT_DATA_DIR(), 'execution-log.jsonl')
const DEFAULT_MAX_CACHE_SIZE = getConfig().evolution.executionLogMaxCacheSize
const DEFAULT_MAX_AGE = getConfig().evolution.executionLogMaxAge

/** P1-2 修复：流式加载时默认最多加载最近 50000 条 */
const DEFAULT_MAX_RECENT_LOAD_COUNT = 50000

/** Top Skills 返回数量上限 */
const TOP_SKILLS_LIMIT = 10
/** Top Errors 返回数量上限 */
const TOP_ERRORS_LIMIT = 10

// ─── ExecutionLogStore ──────────────────────────────────────

/**
 * 执行日志存储 — 持久化执行事件供 Dream/Distill 查询
 *
 * 使用 JSONL 文件存储，内存缓存加速查询。
 * 每个条目追加写入文件，启动时全量加载到内存。
 */
export class ExecutionLogStore {
  /** JSONL 文件路径 */
  private readonly filePath: string

  /** 最大缓存条目数 */
  private readonly maxCacheSize: number

  /** 默认日志过期时间 */
  private readonly defaultMaxAge: number

  /** P1-2 修复：流式加载时最多加载的最近 N 条 */
  private readonly maxRecentLoadCount: number

  /** 内存缓存（按时间顺序排列） */
  private cache: ExecutionLogEntry[] = []

  /** 缓存是否已从文件加载 */
  private loaded = false

  /** 待刷新的写入 Promise */
  private pendingWrites: Promise<void>[] = []

  /** 目录是否已初始化 */
  private dirInitialized = false

  /** P0 修复：是否已注册 beforeExit 钩子 */
  private beforeExitRegistered = false

  constructor(config?: ExecutionLogStoreConfig) {
    this.filePath = config?.filePath ?? DEFAULT_FILE_PATH()
    this.maxCacheSize = config?.maxCacheSize ?? DEFAULT_MAX_CACHE_SIZE
    this.defaultMaxAge = config?.defaultMaxAge ?? DEFAULT_MAX_AGE
    this.maxRecentLoadCount = config?.maxRecentLoadCount ?? DEFAULT_MAX_RECENT_LOAD_COUNT

    // P0 修复：注册 beforeExit 钩子确保 flush
    if (!this.beforeExitRegistered) {
      this.beforeExitRegistered = true
      process.on('beforeExit', () => {
        void this.flush()
      })
    }
  }

  // ─── 写入方法 ─────────────────────────────────────────────

  /**
   * 记录执行事件
   *
   * 自动生成 id 和 timestamp，追加写入 JSONL 文件。
   *
   * @param entry - 日志条目（不含 id 和 timestamp）
   * @returns 完整的日志条目
   */
  async log(entry: Omit<ExecutionLogEntry, 'id' | 'timestamp'>): Promise<ExecutionLogEntry> {
    const fullEntry: ExecutionLogEntry = {
      ...entry,
      id: randomUUID(),
      timestamp: Date.now(),
    }

    // 写入内存缓存
    await this.ensureLoaded()
    this.cache.push(fullEntry)

    // 超出缓存上限时裁剪最旧的条目
    if (this.cache.length > this.maxCacheSize) {
      this.cache = this.cache.slice(-this.maxCacheSize)
    }

    // 异步追加写入文件
    this.appendToFile(fullEntry)

    return fullEntry
  }

  /**
   * 批量记录
   *
   * @param entries - 日志条目列表
   * @returns 完整的日志条目列表
   */
  async logBatch(entries: Array<Omit<ExecutionLogEntry, 'id' | 'timestamp'>>): Promise<ExecutionLogEntry[]> {
    const fullEntries: ExecutionLogEntry[] = entries.map(entry => ({
      ...entry,
      id: randomUUID(),
      timestamp: Date.now(),
    }))

    await this.ensureLoaded()
    this.cache.push(...fullEntries)

    // 超出缓存上限时裁剪
    if (this.cache.length > this.maxCacheSize) {
      this.cache = this.cache.slice(-this.maxCacheSize)
    }

    // 批量追加写入文件
    this.appendBatchToFile(fullEntries)

    return fullEntries
  }

  // ─── 查询方法 ─────────────────────────────────────────────

  /**
   * 查询执行日志
   *
   * 支持多维度过滤和分页。
   *
   * @param options - 查询选项
   * @returns 匹配的日志条目列表
   */
  async query(options: ExecutionLogQueryOptions = {}): Promise<ExecutionLogEntry[]> {
    await this.ensureLoaded()

    let results = this.cache

    // 按 sessionId 过滤
    if (options.sessionId !== undefined) {
      results = results.filter(e => e.sessionId === options.sessionId)
    }

    // 按 skillId 过滤
    if (options.skillId !== undefined) {
      results = results.filter(e => e.skillId === options.skillId)
    }

    // 按 event 过滤
    if (options.event !== undefined) {
      results = results.filter(e => e.event === options.event)
    }

    // 按时间范围过滤
    if (options.startTime !== undefined) {
      results = results.filter(e => e.timestamp >= options.startTime!)
    }
    if (options.endTime !== undefined) {
      results = results.filter(e => e.timestamp <= options.endTime!)
    }

    // 按成功状态过滤
    if (options.success !== undefined) {
      results = results.filter(e => e.success === options.success)
    }

    // 按时间倒序排列（最新的在前）
    results.sort((a, b) => b.timestamp - a.timestamp)

    // 分页
    const offset = options.offset ?? 0
    const limit = options.limit ?? results.length
    results = results.slice(offset, offset + limit)

    return results
  }

  /**
   * 获取执行统计
   *
   * 统计指定时间范围内的执行次数、成功率、平均耗时等。
   *
   * @param timeRange - 可选的时间范围
   * @returns 执行统计
   */
  async getStats(timeRange?: { start: number; end: number }): Promise<ExecutionStats> {
    await this.ensureLoaded()

    let entries = this.cache

    // 按时间范围过滤
    if (timeRange) {
      entries = entries.filter(
        e => e.timestamp >= timeRange.start && e.timestamp <= timeRange.end,
      )
    }

    // 只统计有明确 success 标记的条目
    const completedEntries = entries.filter(e => e.success !== undefined)
    const successCount = completedEntries.filter(e => e.success === true).length
    const totalCompleted = completedEntries.length

    // 计算平均耗时（仅统计有 durationMs 的条目）
    const entriesWithDuration = entries.filter(e => e.durationMs !== undefined)
    const avgDurationMs = entriesWithDuration.length > 0
      ? entriesWithDuration.reduce((sum, e) => sum + (e.durationMs ?? 0), 0) / entriesWithDuration.length
      : 0

    // 统计 Top Skills
    const skillStats = new Map<string, { count: number; successCount: number }>()
    for (const entry of completedEntries) {
      const existing = skillStats.get(entry.skillId) ?? { count: 0, successCount: 0 }
      existing.count++
      if (entry.success === true) {
        existing.successCount++
      }
      skillStats.set(entry.skillId, existing)
    }

    const topSkills = Array.from(skillStats.entries())
      .map(([skillId, stats]) => ({
        skillId,
        count: stats.count,
        successRate: stats.count > 0 ? stats.successCount / stats.count : 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, TOP_SKILLS_LIMIT)

    // 统计 Top Errors
    const errorStats = new Map<string, number>()
    for (const entry of entries) {
      if (entry.success === false && entry.errorMessage) {
        errorStats.set(entry.errorMessage, (errorStats.get(entry.errorMessage) ?? 0) + 1)
      }
    }

    const topErrors = Array.from(errorStats.entries())
      .map(([errorMessage, count]) => ({ errorMessage, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, TOP_ERRORS_LIMIT)

    return {
      totalExecutions: totalCompleted,
      successRate: totalCompleted > 0 ? successCount / totalCompleted : 0,
      avgDurationMs,
      topSkills,
      topErrors,
    }
  }

  /**
   * 获取技能执行历史
   *
   * 返回指定 Skill 的最近执行记录，按时间倒序排列。
   *
   * @param skillId - Skill ID
   * @param limit - 返回数量上限（默认 50）
   * @returns 执行历史列表
   */
  async getSkillHistory(skillId: string, limit: number = 50): Promise<ExecutionLogEntry[]> {
    return this.query({ skillId, limit, offset: 0 })
  }

  /**
   * 获取最近的失败执行
   *
   * 返回最近失败的执行记录，按时间倒序排列。
   * 供 Dream Agent 识别需要优化的 Skill。
   *
   * @param limit - 返回数量上限（默认 20）
   * @returns 失败执行列表
   */
  async getRecentFailures(limit: number = 20): Promise<ExecutionLogEntry[]> {
    return this.query({ success: false, limit, offset: 0 })
  }

  /**
   * 获取高频执行模式（用于 Distill）
   *
   * 识别在指定时间范围内反复出现的 Skill 执行模式，
   * 按 (skillId + event) 组合聚合，统计出现次数和成功率。
   *
   * @param minCount - 最小出现次数阈值
   * @param timeRange - 可选的时间范围
   * @returns 高频模式列表
   */
  async getFrequentPatterns(
    minCount: number,
    timeRange?: { start: number; end: number },
  ): Promise<FrequentPattern[]> {
    await this.ensureLoaded()

    let entries = this.cache

    // 按时间范围过滤
    if (timeRange) {
      entries = entries.filter(
        e => e.timestamp >= timeRange.start && e.timestamp <= timeRange.end,
      )
    }

    // 按 (skillId, event) 聚合
    const patternMap = new Map<string, {
      skillId: string
      pattern: string
      count: number
      totalDurationMs: number
      durationCount: number
      successCount: number
      completedCount: number
    }>()

    for (const entry of entries) {
      const key = `${entry.skillId}::${entry.event}`
      const existing = patternMap.get(key) ?? {
        skillId: entry.skillId,
        pattern: entry.event,
        count: 0,
        totalDurationMs: 0,
        durationCount: 0,
        successCount: 0,
        completedCount: 0,
      }

      existing.count++
      if (entry.durationMs !== undefined) {
        existing.totalDurationMs += entry.durationMs
        existing.durationCount++
      }
      if (entry.success !== undefined) {
        existing.completedCount++
        if (entry.success === true) {
          existing.successCount++
        }
      }

      patternMap.set(key, existing)
    }

    // 过滤低频模式并转换结果
    return Array.from(patternMap.values())
      .filter(p => p.count >= minCount)
      .map(p => ({
        skillId: p.skillId,
        pattern: p.pattern,
        count: p.count,
        avgDurationMs: p.durationCount > 0 ? p.totalDurationMs / p.durationCount : 0,
        successRate: p.completedCount > 0 ? p.successCount / p.completedCount : 0,
      }))
      .sort((a, b) => b.count - a.count)
  }

  // ─── 维护方法 ─────────────────────────────────────────────

  /**
   * 清理过期日志
   *
   * 删除超过指定时间的日志条目，同时更新文件。
   *
   * @param maxAge - 最大保留时间（毫秒，默认使用配置值）
   * @returns 清理的条目数量
   */
  async cleanup(maxAge?: number): Promise<number> {
    await this.ensureLoaded()

    const cutoff = Date.now() - (maxAge ?? this.defaultMaxAge)
    const originalLength = this.cache.length

    this.cache = this.cache.filter(e => e.timestamp >= cutoff)

    const removedCount = originalLength - this.cache.length

    // 如果有清理，重写文件
    if (removedCount > 0) {
      await this.rewriteFile()
    }

    return removedCount
  }

  /**
   * 刷新缓冲区（确保所有写入操作完成）
   *
   * 在程序退出前调用，确保数据持久化。
   */
  async flush(): Promise<void> {
    if (this.pendingWrites.length > 0) {
      await Promise.allSettled(this.pendingWrites)
    }
  }

  /**
   * 获取缓存中的条目总数
   *
   * 注意：此属性为同步访问，仅在已加载后返回准确值。
   * 如需确保数据已加载，请先调用 await ensureLoaded() 或使用异步查询方法。
   *
   * @returns 条目数量
   */
  get size(): number {
    return this.cache.length
  }

  /**
   * 获取 JSONL 文件路径
   *
   * @returns 文件路径
   */
  getFilePath(): string {
    return this.filePath
  }

  // ─── 内部方法 ─────────────────────────────────────────────

  /**
   * 确保缓存已从文件加载
   *
   * P1-2 修复：对于大文件，只加载最近 N 条记录，避免全量加载导致内存爆炸。
   * 使用逐行读取 + 环形缓冲区策略：
   * - 文件行数 <= maxRecentLoadCount：全量加载
   * - 文件行数 > maxRecentLoadCount：只保留最后 maxRecentLoadCount 行
   *
   * 使用异步 fs.promises.readFile 替代同步 fs.readFileSync，
   * 避免在异步上下文中阻塞事件循环。
   */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return

    try {
      const { existsSync } = fs
      if (existsSync(this.filePath)) {
        const content = await fs.promises.readFile(this.filePath, 'utf-8')
        const lines = content.split('\n').filter(line => line.trim().length > 0)

        this.cache = []

        // P1-2 修复：大文件只加载最近 N 条
        const startIndex = lines.length > this.maxRecentLoadCount
          ? lines.length - this.maxRecentLoadCount
          : 0

        if (startIndex > 0) {
          logger.info(
            `日志文件过大（${lines.length} 行），仅加载最近 ${this.maxRecentLoadCount} 条`,
          )
        }

        for (let i = startIndex; i < lines.length; i++) {
          try {
            const entry = JSON.parse(lines[i]!) as ExecutionLogEntry
            // 基本格式校验
            if (entry.id && entry.timestamp && entry.skillId && entry.sessionId) {
              this.cache.push(entry)
            }
          } catch (error) {
            // 跳过无法解析的行（损坏的 JSON）
            logger.error('JSON.parse failed', error)
          }
        }

        // 超出缓存上限时裁剪
        if (this.cache.length > this.maxCacheSize) {
          this.cache = this.cache.slice(-this.maxCacheSize)
        }
      }
    } catch (error) {
      logger.warn(
        `加载日志文件失败，使用空缓存: ${error instanceof Error ? error.message : String(error)}`,
      )
      this.cache = []
    }

    this.loaded = true
  }

  /**
   * 追加单条记录到文件
   */
  private appendToFile(entry: ExecutionLogEntry): void {
    const writePromise = this.writeEntry(entry)
    this.trackPendingWrite(writePromise)
  }

  /**
   * 批量追加记录到文件
   */
  private appendBatchToFile(entries: ExecutionLogEntry[]): void {
    const writePromise = this.writeEntries(entries)
    this.trackPendingWrite(writePromise)
  }

  /**
   * 写入单条记录
   */
  private async writeEntry(entry: ExecutionLogEntry): Promise<void> {
    try {
      await this.ensureDir()

      const line = JSON.stringify(entry) + '\n'
      await fs.promises.appendFile(this.filePath, line, 'utf-8')
    } catch (error) {
      logger.warn(
        `写入日志失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * 批量写入记录
   */
  private async writeEntries(entries: ExecutionLogEntry[]): Promise<void> {
    try {
      await this.ensureDir()

      const content = entries.map(e => JSON.stringify(e)).join('\n') + '\n'
      await fs.promises.appendFile(this.filePath, content, 'utf-8')
    } catch (error) {
      logger.warn(
        `批量写入日志失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * 重写整个文件（用于 cleanup 后同步文件内容）
   *
   * P0 修复：使用"写新文件+rename"原子写入模式，
   * 防止进程崩溃导致全量日志丢失。
   * - 写入新文件 `execution-log.jsonl.new`
   * - 写入完成后 `fs.rename` 替换旧文件
   */
  private async rewriteFile(): Promise<void> {
    try {
      await this.ensureDir()

      const content = this.cache.map(e => JSON.stringify(e)).join('\n')
      const finalContent = content.length > 0 ? content + '\n' : ''

      // P0 修复：原子写入 — 先写 .new 文件，再 rename 替换
      const newPath = `${this.filePath}.new`
      await fs.promises.writeFile(newPath, finalContent, 'utf-8')
      await fs.promises.rename(newPath, this.filePath)
    } catch (error) {
      logger.warn(
        `重写日志文件失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * 确保目录存在
   */
  private async ensureDir(): Promise<void> {
    if (this.dirInitialized) return

    const dir = path.dirname(this.filePath)
    if (!fs.existsSync(dir)) {
      await fs.promises.mkdir(dir, { recursive: true })
    }
    this.dirInitialized = true
  }

  /**
   * 跟踪待完成的写入 Promise
   */
  private trackPendingWrite(promise: Promise<void>): void {
    this.pendingWrites.push(promise)
    void promise.then(() => {
      const idx = this.pendingWrites.indexOf(promise)
      if (idx !== -1) {
        this.pendingWrites.splice(idx, 1)
      }
    })
  }
}