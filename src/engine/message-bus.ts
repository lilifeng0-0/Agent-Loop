/**
 * MessageBus — Agent 间轻量通信总线
 *
 * 基于 publish/subscribe 模式，支持：
 * - Agent 之间通过 channel 发布/订阅消息
 * - 主 Agent 可以监控所有通道
 * - 消息带有时间戳和发送者标识
 *
 * @module engine/message-bus
 */

import { randomUUID } from 'node:crypto'
import { createLogger } from '../utils/logger.js'
import { MESSAGE_BUS_THRESHOLDS } from '../config/thresholds.js'

const logger = createLogger('MessageBus')

/** 消息 */
export interface BusMessage {
  /** 消息 ID */
  id: string
  /** 通道名称 */
  channel: string
  /** 发送者 ID */
  senderId: string
  /** 消息内容 */
  payload: unknown
  /** 时间戳 */
  timestamp: number
}

/** 消息处理器 */
export type MessageHandler = (message: BusMessage) => void | Promise<void>

/**
 * MessageBus 配置
 */
export interface MessageBusConfig {
  /** 消息历史上限，默认 1000 */
  maxHistorySize?: number
  /** handler 执行超时时间（毫秒），默认 30000（30秒） */
  handlerTimeoutMs?: number
}

/** handler 超时默认值（30秒） */
const DEFAULT_HANDLER_TIMEOUT_MS = 30000

/**
 * MessageBus — Agent 间通信总线
 *
 * 基于 pub/sub 模式，Agent 通过 channel 发布和订阅消息。
 * 主 Agent 可通过 registerMonitor 监控所有通道的消息。
 * 消息历史保留最近 N 条，供后续查询。
 *
 * 使用示例：
 * ```typescript
 * const bus = new MessageBus()
 *
 * // Agent A 订阅 task-progress 通道
 * const unsubscribe = bus.subscribe('task-progress', (msg) => {
 *   console.log(`[${msg.senderId}] ${JSON.stringify(msg.payload)}`)
 * })
 *
 * // Agent B 发布消息
 * await bus.publish('task-progress', 'agent-b', { percent: 50 })
 *
 * // 主 Agent 监控所有通道
 * const unmonitor = bus.registerMonitor((msg) => {
 *   console.log(`[MONITOR] ${msg.channel}: ${msg.senderId}`)
 * })
 *
 * // 取消订阅
 * unsubscribe()
 * unmonitor()
 * ```
 */
export class MessageBus {
  /** 订阅映射：channel → handler[] */
  private subscriptions: Map<string, Set<MessageHandler>> = new Map()

  /** 全局监控器（主 Agent 使用） */
  private monitors: Set<MessageHandler> = new Set()

  /** 消息历史（最近 N 条） */
  private messageHistory: BusMessage[] = []

  /** 历史上限 */
  private readonly maxHistorySize: number

  /** handler 执行超时时间（毫秒） */
  private readonly handlerTimeoutMs: number

  /**
   * 创建 MessageBus 实例
   *
   * @param config - 可选配置
   * @param config.maxHistorySize - 消息历史上限，默认 1000
   * @param config.handlerTimeoutMs - handler 执行超时时间（毫秒），默认 30000
   */
  constructor(config?: MessageBusConfig) {
    this.maxHistorySize = config?.maxHistorySize ?? MESSAGE_BUS_THRESHOLDS.DEFAULT_MAX_HISTORY_SIZE
    this.handlerTimeoutMs = config?.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS
  }

  /**
   * 发布消息到指定通道
   *
   * 遍历该 channel 的所有订阅者并调用 handler，
   * 同时通知所有全局监控器。
   * handler 可以是 async 函数，publish 会 await 所有 handler。
   *
   * @param channel - 通道名称
   * @param senderId - 发送者 ID
   * @param payload - 消息内容
   */
  async publish(channel: string, senderId: string, payload: unknown): Promise<void> {
    const message: BusMessage = {
      id: randomUUID(),
      channel,
      senderId,
      payload,
      timestamp: Date.now(),
    }

    // 追加到消息历史
    this.messageHistory.push(message)
    if (this.messageHistory.length > this.maxHistorySize) {
      this.messageHistory.shift()
    }

    // 收集所有需要调用的 handler
    const handlers: (MessageHandler | undefined)[] = []

    // 通道订阅者
    const channelHandlers = this.subscriptions.get(channel)
    if (channelHandlers) {
      for (const handler of channelHandlers) {
        handlers.push(handler)
      }
    }

    // P1-25: 如果该通道无订阅者且无全局监控器，记录调试日志
    // 注意：使用调试级别而非警告，因为某些消息可能不需要订阅者（如广播通知）
    if (!channelHandlers && this.monitors.size === 0) {
      console.debug(
        `[MessageBus] 通道 "${channel}" 无订阅者，消息已被静默丢弃 (senderId=${senderId})`,
      )
    }

    // 全局监控器
    for (const monitor of this.monitors) {
      handlers.push(monitor)
    }

    // 调用所有 handler（await 异步 handler，带超时保护）
    const promises: Promise<void>[] = []
    for (const handler of handlers) {
      if (handler) {
        try {
          const result = handler(message)
          if (result instanceof Promise) {
            // 为异步 handler 添加超时保护，防止慢 handler 阻塞消息总线
            const timeoutPromise = new Promise<void>((_resolve, reject) => {
              setTimeout(() => {
                reject(new Error(`handler 执行超时 (${this.handlerTimeoutMs}ms)`))
              }, this.handlerTimeoutMs)
            })
            const racePromise = Promise.race([result, timeoutPromise])
            promises.push(racePromise)
          }
        } catch (error) {
          logger.warn(
            `handler 执行出错 (channel=${channel}, senderId=${senderId}):`,
            error instanceof Error ? error.message : String(error),
          )
        }
      }
    }

    if (promises.length > 0) {
      const results = await Promise.allSettled(promises)
      // 检查超时和错误，记录 warn 日志但不阻塞
      for (const settledResult of results) {
        if (settledResult.status === 'rejected') {
          logger.warn(
            `异步 handler 执行失败 (channel=${channel}, senderId=${senderId}):`,
            settledResult.reason instanceof Error ? settledResult.reason.message : String(settledResult.reason),
          )
        }
      }
    }
  }

  /**
   * 订阅指定通道
   *
   * @param channel - 通道名称
   * @param handler - 消息处理器
   * @returns 取消订阅的函数
   */
  subscribe(channel: string, handler: MessageHandler): () => void {
    let handlers = this.subscriptions.get(channel)
    if (!handlers) {
      handlers = new Set()
      this.subscriptions.set(channel, handlers)
    }
    handlers.add(handler)

    // 返回取消订阅函数
    return () => {
      this.unsubscribe(channel, handler)
    }
  }

  /**
   * 取消订阅
   *
   * @param channel - 通道名称
   * @param handler - 要移除的消息处理器
   */
  unsubscribe(channel: string, handler: MessageHandler): void {
    const handlers = this.subscriptions.get(channel)
    if (handlers) {
      handlers.delete(handler)
      // 如果该通道已无订阅者，清理 Map 条目
      if (handlers.size === 0) {
        this.subscriptions.delete(channel)
      }
    }
  }

  /**
   * 注册全局监控器（主 Agent 使用，接收所有通道消息）
   *
   * @param handler - 消息处理器
   * @returns 取消监控的函数
   */
  registerMonitor(handler: MessageHandler): () => void {
    this.monitors.add(handler)
    return () => {
      this.monitors.delete(handler)
    }
  }

  /**
   * P1-25: 检查指定通道是否有订阅者
   *
   * @param channel - 通道名称
   * @returns 是否有至少一个订阅者
   */
  hasSubscribers(channel: string): boolean {
    const handlers = this.subscriptions.get(channel)
    return handlers !== undefined && handlers.size > 0
  }

  /**
   * P1-25: 获取指定通道的订阅者数量
   *
   * @param channel - 通道名称
   * @returns 订阅者数量（不含全局监控器）
   */
  getSubscriberCount(channel: string): number {
    const handlers = this.subscriptions.get(channel)
    return handlers?.size ?? 0
  }

  /**
   * 获取指定通道的最近消息
   *
   * @param channel - 通道名称
   * @param limit - 最大返回数量，默认 100
   * @returns 该通道的最近消息列表（按时间正序）
   */
  getChannelHistory(channel: string, limit?: number): BusMessage[] {
    const maxLimit = limit ?? MESSAGE_BUS_THRESHOLDS.DEFAULT_QUERY_LIMIT
    const filtered = this.messageHistory.filter(m => m.channel === channel)
    // 返回最近的 limit 条（保留时间正序）
    const start = Math.max(0, filtered.length - maxLimit)
    return filtered.slice(start)
  }

  /**
   * 获取所有通道的最近消息
   *
   * @param limit - 最大返回数量，默认 100
   * @returns 最近消息列表（按时间正序）
   */
  getAllHistory(limit?: number): BusMessage[] {
    const maxLimit = limit ?? MESSAGE_BUS_THRESHOLDS.DEFAULT_QUERY_LIMIT
    const start = Math.max(0, this.messageHistory.length - maxLimit)
    return this.messageHistory.slice(start)
  }

  /**
   * 清理所有订阅和历史
   *
   * 通常在系统关闭或测试清理时调用。
   */
  cleanup(): void {
    this.subscriptions.clear()
    this.monitors.clear()
    this.messageHistory = []
  }

  /**
   * P1 修复：MessageBus 事件监听器泄漏 — 移除所有监听器并在会话结束时调用
   *
   * 与 cleanup() 不同，此方法专注于移除监听器但保留消息历史，
   * 适用于会话结束时需要保留历史但释放监听器引用的场景。
   * 同时提供按通道移除所有监听器的能力。
   *
   * @param channel - 可选，指定通道名。不传则移除所有通道和全局监控器
   */
  removeAllListeners(channel?: string): void {
    if (channel) {
      // 移除指定通道的所有订阅者
      this.subscriptions.delete(channel)
    } else {
      // 移除所有通道的订阅者和全局监控器
      this.subscriptions.clear()
      this.monitors.clear()
    }
  }
}