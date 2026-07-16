/**
 * ExecutionLogger — 执行日志收集器
 *
 * Skill 执行过程中记录事件，供后续反馈收集和归因分析使用。
 * 实现 ExecutionLogger 接口，提供日志记录、查询和过滤功能。
 * 支持可选的 JSONL 持久化，将事件追加写入 JSONL 文件。
 *
 * @module engine/execution-logger
 */

import { appendFile, mkdir, stat, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ExecutionEvent, ExecutionLogger as ILogger } from '../types/context.js'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/paths.js'

const logger = createLogger('ExecutionLogger')
import type { SkillId } from '../types/skill.js'

/** ExecutionLogger 配置 */
export interface ExecutionLoggerConfig {
  /** 是否启用 JSONL 持久化（默认 false） */
  enablePersistence?: boolean
  /** JSONL 文件目录（默认 ~/.evo-forge/history/） */
  historyDir?: string
  /** 会话 ID（用于文件命名） */
  sessionId?: string
  /** P2 修复：日志文件无轮转 — 单个日志文件最大字节数（默认 10MB） */
  maxLogFileSize?: number
  /** P2 修复：日志文件无轮转 — 保留的历史日志文件数量（默认 5） */
  maxLogFiles?: number
}

/** 默认历史日志目录 */
const DEFAULT_HISTORY_DIR = () => PATHS.HISTORY_DIR

/** P2 修复：日志文件无轮转 — 默认单个日志文件最大 10MB */
const DEFAULT_MAX_LOG_FILE_SIZE = 10 * 1024 * 1024

/** P2 修复：日志文件无轮转 — 默认保留 5 个历史日志文件 */
const DEFAULT_MAX_LOG_FILES = 5

/**
 * 清洗 sessionId，防止路径遍历攻击
 *
 * 移除路径分隔符（/、\）、路径遍历字符（..）和特殊字符，
 * 只保留字母数字、短横线和下划线。
 * 如果清洗后的 sessionId 为空，返回默认值。
 *
 * @param sessionId - 原始 sessionId
 * @returns 清洗后的安全 sessionId
 */
export function sanitizeSessionId(sessionId: string): string {
  // 移除路径分隔符和路径遍历字符
  const sanitized = sessionId
    .replace(/[\/\\]/g, '')   // 移除路径分隔符
    .replace(/\.\./g, '')     // 移除路径遍历
    .replace(/[^\w-]/g, '')   // 只保留字母数字、下划线和短横线

  // 如果清洗后为空，使用默认值
  if (!sanitized || sanitized.length === 0) {
    return `session-${Date.now()}`
  }

  return sanitized
}

/**
 * 执行日志收集器实现
 *
 * 在内存中维护一个事件列表，支持按 Skill ID 过滤。
 * 任务结束后可清除，避免跨任务污染。
 * 当启用持久化时，每次 log() 调用后追加写入 JSONL 文件。
 */
export class ExecutionLogger implements ILogger {
  /** 事件列表 */
  private events: ExecutionEvent[] = []

  /** 持久化配置 */
  private readonly config: Required<Pick<ExecutionLoggerConfig, 'enablePersistence' | 'historyDir' | 'sessionId'>> & {
    /** P2 修复：日志文件无轮转 — 单个日志文件最大字节数 */
    maxLogFileSize: number
    /** P2 修复：日志文件无轮转 — 保留的历史日志文件数量 */
    maxLogFiles: number
  }

  /** JSONL 文件路径（启用持久化时有效） */
  private logFilePath: string | null = null

  /** 目录是否已初始化 */
  private dirInitialized = false

  /** 待刷新的写入 Promise 列表 */
  private pendingWrites: Promise<void>[] = []

  /** P2 修复：日志文件无轮转 — 当前日志文件大小（字节） */
  private currentLogFileSize = 0

  /**
   * 创建 ExecutionLogger 实例
   *
   * @param config - 可选配置，控制 JSONL 持久化行为
   */
  constructor(config?: ExecutionLoggerConfig) {
    // 清洗 sessionId，防止路径遍历攻击
    const rawSessionId = config?.sessionId ?? `session-${Date.now()}`
    const safeSessionId = sanitizeSessionId(rawSessionId)

    this.config = {
      enablePersistence: config?.enablePersistence ?? false,
      historyDir: config?.historyDir ?? DEFAULT_HISTORY_DIR(),
      sessionId: safeSessionId,
      // P2 修复：日志文件无轮转 — 读取轮转配置
      maxLogFileSize: config?.maxLogFileSize ?? DEFAULT_MAX_LOG_FILE_SIZE,
      maxLogFiles: config?.maxLogFiles ?? DEFAULT_MAX_LOG_FILES,
    }

    if (this.config.enablePersistence) {
      this.logFilePath = join(this.config.historyDir, `${this.config.sessionId}.jsonl`)
    }
  }

  /**
   * 记录一个执行事件
   *
   * 当启用持久化时，追加写入 JSONL 文件（异步，不阻塞主流程）。
   *
   * @param event - 执行事件
   */
  log(event: ExecutionEvent): void {
    const enrichedEvent: ExecutionEvent = {
      ...event,
      // 确保时间戳存在
      timestamp: event.timestamp ?? Date.now(),
    }
    this.events.push(enrichedEvent)

    // 持久化到 JSONL 文件
    if (this.config.enablePersistence && this.logFilePath) {
      const writePromise = this.persistEvent(enrichedEvent)
      this.pendingWrites.push(writePromise)
      // 写入完成后从 pending 列表移除
      void writePromise.then(() => {
        const idx = this.pendingWrites.indexOf(writePromise)
        if (idx !== -1) {
          this.pendingWrites.splice(idx, 1)
        }
      })
    }
  }

  /**
   * 获取所有已记录的事件
   *
   * @returns 事件列表的浅拷贝
   */
  getEvents(): ExecutionEvent[] {
    return [...this.events]
  }

  /**
   * 按 Skill ID 过滤事件
   *
   * @param skillId - 目标 Skill ID
   * @returns 该 Skill 的所有事件
   */
  filterBySkill(skillId: SkillId): ExecutionEvent[] {
    return this.events.filter(e => e.skillId === skillId)
  }

  /**
   * 按事件类型过滤
   *
   * @param eventType - 事件类型
   * @returns 匹配的事件列表
   */
  filterByType(eventType: string): ExecutionEvent[] {
    return this.events.filter(e => e.eventType === eventType)
  }

  /**
   * 按时间范围过滤
   *
   * @param start - 开始时间戳
   * @param end - 结束时间戳
   * @returns 时间范围内的事件列表
   */
  filterByTimeRange(start: number, end: number): ExecutionEvent[] {
    return this.events.filter(e => e.timestamp >= start && e.timestamp <= end)
  }

  /**
   * 导出为 JSON 格式
   *
   * @returns JSON 字符串
   */
  toJSON(): string {
    return JSON.stringify({
      totalEvents: this.events.length,
      events: this.events,
      summary: this.getSummary(),
    }, null, 2)
  }

  /**
   * 清除所有事件
   *
   * 任务结束后调用，避免跨任务污染。
   */
  clear(): void {
    this.events = []
  }

  /**
   * 获取 JSONL 文件路径
   *
   * @returns JSONL 文件路径，未启用持久化时返回 null
   */
  getLogFilePath(): string | null {
    return this.logFilePath
  }

  /**
   * 刷新缓冲区（确保所有事件写入磁盘）
   *
   * 等待所有待处理的写入操作完成。
   * 在需要确保数据持久化的场景（如程序退出前）调用。
   *
   * @returns Promise，在所有写入完成后 resolve
   */
  async flush(): Promise<void> {
    if (this.pendingWrites.length > 0) {
      await Promise.all(this.pendingWrites)
    }
  }

  /**
   * 获取事件摘要
   *
   * 统计各 Skill 的事件数量。
   */
  private getSummary(): Record<string, number> {
    const summary: Record<string, number> = {}
    for (const event of this.events) {
      const key = `${event.skillId}:${event.eventType}`
      summary[key] = (summary[key] ?? 0) + 1
    }
    return summary
  }

  /**
   * 获取事件总数
   */
  get count(): number {
    return this.events.length
  }

  /**
   * 将单个事件追加写入 JSONL 文件
   *
   * 自动创建目录（如果不存在），每行一个 JSON 对象。
   * 写入失败时仅打印警告，不阻塞主流程。
   *
   * P2 修复：日志文件无轮转 — 在写入前检查文件大小，
   * 超过 maxLogFileSize 时执行轮转（重命名当前文件 + 清理旧文件）。
   *
   * @param event - 要持久化的事件
   */
  private async persistEvent(event: ExecutionEvent): Promise<void> {
    try {
      // 延迟初始化目录（仅首次写入时检查）
      if (!this.dirInitialized) {
        const dir = this.config.historyDir
        if (!existsSync(dir)) {
          await mkdir(dir, { recursive: true })
        }
        this.dirInitialized = true

        // P2 修复：日志文件无轮转 — 初始化时获取当前文件大小
        if (this.logFilePath && existsSync(this.logFilePath)) {
          const fileStat = await stat(this.logFilePath)
          this.currentLogFileSize = fileStat.size
        }
      }

      const line = JSON.stringify(event) + '\n'
      const lineBytes = Buffer.byteLength(line, 'utf-8')

      // P2 修复：日志文件无轮转 — 检查是否需要轮转
      if (this.currentLogFileSize + lineBytes > this.config.maxLogFileSize) {
        await this.rotateLogFile()
      }

      await appendFile(this.logFilePath!, line, 'utf-8')
      this.currentLogFileSize += lineBytes
    } catch (error) {
      logger.warn(
        `JSONL 持久化写入失败:`,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /**
   * P2 修复：日志文件无轮转 — 执行日志文件轮转
   *
   * 轮转策略：
   * 1. 将当前日志文件重命名为 {sessionId}.1.jsonl（如果已存在则递增编号）
   * 2. 清理超过 maxLogFiles 数量的旧文件
   * 3. 重置 currentLogFileSize 计数器
   */
  private async rotateLogFile(): Promise<void> {
    if (!this.logFilePath) return

    try {
      // 当前文件不存在则无需轮转
      if (!existsSync(this.logFilePath)) {
        this.currentLogFileSize = 0
        return
      }

      // 找到下一个可用的轮转编号
      let rotateIndex = 1
      while (existsSync(`${this.logFilePath}.${rotateIndex}`)) {
        rotateIndex++
      }

      // 将当前文件重命名为带编号的轮转文件
      await rename(this.logFilePath, `${this.logFilePath}.${rotateIndex}`)

      // 清理超过 maxLogFiles 数量的旧文件
      // 按编号排序，删除编号最大的（最旧的）
      const rotatedFiles: string[] = []
      for (let i = 1; i <= rotateIndex; i++) {
        const rotatedPath = `${this.logFilePath}.${i}`
        if (existsSync(rotatedPath)) {
          rotatedFiles.push(rotatedPath)
        }
      }

      // 如果轮转文件数量超过限制，删除最旧的
      while (rotatedFiles.length > this.config.maxLogFiles) {
        const oldestFile = rotatedFiles.shift()
        if (oldestFile) {
          try {
            const { unlink } = await import('node:fs/promises')
            await unlink(oldestFile)
          } catch (unlinkError) {
            logger.warn(`清理旧日志文件失败: ${oldestFile}`, unlinkError instanceof Error ? unlinkError.message : String(unlinkError))
          }
        }
      }

      // 重置文件大小计数器
      this.currentLogFileSize = 0
      logger.info(`日志文件轮转完成: ${this.logFilePath} → ${this.logFilePath}.${rotateIndex}`)
    } catch (error) {
      logger.warn('日志文件轮转失败:', error instanceof Error ? error.message : String(error))
      // 轮转失败不阻塞写入，重置大小计数器让后续写入继续
      this.currentLogFileSize = 0
    }
  }
}
