/**
 * 沙箱审计日志记录器
 *
 * 提供异步持久化的审计日志功能，记录沙箱路由决策和执行结果。
 * 采用写入队列 + 定时刷写机制，不阻塞执行路径。
 *
 * 日志格式：JSONL（每行一条 JSON 记录），追加写入到指定文件。
 *
 * 用法：
 * ```ts
 * const logger = new SandboxAuditLogger(path.join(PATHS.DATA_DIR, 'sandbox-audit.jsonl'))
 *
 * logger.logRoutingDecision({
 *   timestamp: new Date().toISOString(),
 *   command: 'npm test',
 *   executionPath: 'sandbox',
 *   hookRunMode: 'sandbox',
 *   isSandboxable: true,
 *   fallbackReason: null,
 *   exitCode: 0,
 *   duration: 1200,
 * })
 *
 * // 应用关闭时刷写剩余日志
 * await logger.close()
 * ```
 *
 * @module sandbox/sandbox-audit-logger
 */

import fs from 'node:fs'
import path from 'node:path'
import type { SandboxAuditEntry, AuditEvent } from './types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SandboxAuditLogger')

/**
 * 沙箱审计日志记录器
 *
 * 使用异步写入队列和定时刷写机制，将审计日志追加写入 JSONL 文件。
 * 不阻塞执行路径，写入失败时仅记录警告不抛异常。
 */
export class SandboxAuditLogger {
  /** 日志文件路径 */
  private logPath: string

  /** 写入队列（待刷写的 SandboxAuditEntry 审计条目） */
  private writeQueue: SandboxAuditEntry[] = []

  /** 通用事件队列（待刷写的 AuditEvent 审计事件） */
  private genericEventQueue: AuditEvent[] = []

  /** 定时刷写计时器 */
  private flushTimer: NodeJS.Timeout | null = null

  /** 刷写间隔（毫秒） */
  private readonly flushIntervalMs: number

  /** 是否正在刷写中（防止并发刷写） */
  private flushing: boolean = false

  /** 连续刷写失败次数（用于限制重试，防止队列膨胀） */
  private consecutiveFlushFailures: number = 0

  /** 最大连续刷写失败次数（超过后清空队列防止内存泄漏） */
  private static readonly MAX_CONSECUTIVE_FLUSH_FAILURES = 3

  /**
   * @param logPath - 审计日志文件路径（JSONL 格式）
   * @param flushIntervalMs - 刷写间隔（毫秒，默认 1000）
   */
  constructor(logPath: string, flushIntervalMs: number = 1000) {
    this.logPath = logPath
    this.flushIntervalMs = flushIntervalMs
  }

  /**
   * 记录路由决策审计日志
   *
   * 当沙箱路由器决定命令执行路径时调用，
   * 记录命令是否可在沙箱中执行、回退原因等信息。
   *
   * @param entry - 审计日志条目
   */
  logRoutingDecision(entry: SandboxAuditEntry): void {
    this.enqueue(entry)
  }

  /**
   * 记录执行结果审计日志
   *
   * 当沙箱或本地执行完成后调用，
   * 记录命令执行结果、退出码、耗时等信息。
   *
   * @param entry - 审计日志条目
   */
  logExecutionResult(entry: SandboxAuditEntry): void {
    this.enqueue(entry)
  }

  /**
   * 记录通用审计事件
   *
   * 供外部模块（如进化引擎）记录自定义审计事件，
   * 例如沙箱回退到本地执行时的 fallback 事件。
   *
   * 事件会被序列化为 JSONL 格式追加写入日志文件，
   * 与 SandboxAuditEntry 格式的日志共存于同一文件。
   *
   * @param event - 审计事件对象
   */
  log(event: AuditEvent): void {
    // 使用独立的通用事件队列，避免不安全的类型转换
    this.genericEventQueue.push(event)
    this.scheduleFlush()
  }

  /**
   * 将审计条目加入写入队列
   *
   * 入队后调度异步持久化，不阻塞调用方。
   */
  private enqueue(entry: SandboxAuditEntry): void {
    this.writeQueue.push(entry)
    this.scheduleFlush()
  }

  /**
   * 调度异步持久化
   *
   * 使用 setTimeout 延迟刷写，避免高频调用时频繁写入磁盘。
   * 已有定时器在等待时跳过，确保同一时间只有一个定时器。
   */
  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, this.flushIntervalMs)
  }

  /**
   * 实际写入 JSONL 文件
   *
   * 将写入队列中的所有条目追加写入日志文件。
   * 每行一条 JSON 记录，符合 JSONL 格式规范。
   * 写入失败时记录警告，不抛异常。
   */
  private async flush(): Promise<void> {
    // 防止并发刷写
    if (this.flushing) return
    if (this.writeQueue.length === 0 && this.genericEventQueue.length === 0) return

    this.flushing = true

    // 取出当前队列中的所有条目
    const entries = this.writeQueue.splice(0, this.writeQueue.length)
    const genericEvents = this.genericEventQueue.splice(0, this.genericEventQueue.length)

    try {
      // 确保目录存在
      const dir = path.dirname(this.logPath)
      await fs.promises.mkdir(dir, { recursive: true })

      // 构建写入内容：每行一条 JSON 记录
      // 合并两种队列的条目，各自保持原始类型结构
      const lines: string[] = []
      for (const entry of entries) {
        lines.push(JSON.stringify(entry))
      }
      for (const event of genericEvents) {
        lines.push(JSON.stringify(event))
      }

      const content = lines.join('\n') + '\n'

      // 追加写入文件
      await fs.promises.appendFile(this.logPath, content, 'utf-8')

      // 写入成功，重置连续失败计数
      this.consecutiveFlushFailures = 0

      logger.debug(`刷写 ${entries.length} 条审计条目 + ${genericEvents.length} 条通用事件到 ${this.logPath}`)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      this.consecutiveFlushFailures++

      if (this.consecutiveFlushFailures <= SandboxAuditLogger.MAX_CONSECUTIVE_FLUSH_FAILURES) {
        // 铁律3/4/7修复：写入失败时将条目放回队列头部，防止数据丢失
        this.writeQueue.unshift(...entries)
        this.genericEventQueue.unshift(...genericEvents)
        logger.warn(
          `沙箱审计日志持久化写入失败（第 ${this.consecutiveFlushFailures} 次），${entries.length + genericEvents.length} 条目已放回队列: ${errorMsg}`
        )
      } else {
        // 超过最大重试次数，丢弃条目防止内存泄漏
        logger.error(
          `沙箱审计日志连续 ${this.consecutiveFlushFailures} 次写入失败，丢弃 ${entries.length + genericEvents.length} 条目以防止内存泄漏: ${errorMsg}`
        )
      }

    } finally {
      this.flushing = false
    }
  }

  /**
   * 关闭审计日志记录器
   *
   * 取消待执行的定时器，立即刷写队列中剩余的所有条目。
   * 应在应用关闭时调用，确保所有审计日志都已持久化。
   */
  async close(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    await this.flush()
  }
}