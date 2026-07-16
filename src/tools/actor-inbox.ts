/**
 * ActorInbox — Actor 间消息传递服务（S8+A11 结构化协议增强）
 *
 * 提供基于 Inbox 模式的 Agent 间异步消息传递：
 * - 每个 Actor 拥有独立的 Inbox（消息队列）
 * - 支持同步接收（非阻塞）和异步等待（带超时）
 * - 消息类型：notification、result、command、broadcast、
 *   shutdown_request、shutdown_response、plan_approval、task_notification
 *
 * S8 增强：
 * - 新增消息类型：broadcast, shutdown_request, shutdown_response, plan_approval, task_notification
 * - 结构化 XML 格式的 task_notification（taskId, status, summary, outputFile）
 * - broadcast 支持向所有 Team 成员发送
 * - shutdown 协议：request → response 投票
 *
 * A11 增强：
 * - 标准化的 AgentMessage 格式
 * - task_notification 格式：`<task-notification taskId="..." status="..." summary="..." />`
 * - 消息在 tool-round 边界 drain
 *
 * 核心设计：
 * - 纯内存实现，不依赖 SQLite
 * - 消息按发送顺序排列（FIFO）
 * - waitForMessage 使用 Promise + resolve 模式，避免轮询
 * - 线程安全：所有操作在单个 Node.js 事件循环中执行
 *
 * @module tools/actor-inbox
 */

import { randomUUID } from 'node:crypto'
import { getConfig } from '../config/loader.js'

const DEFAULT_WAIT_TIMEOUT_MS = getConfig().tools.actorInboxWaitTimeout

// ─── 消息类型 (S8+A11) ──────────────────────────────────────

/** 扩展的消息类型 */
export type InboxMessageType =
  | 'notification'     // 通知
  | 'result'           // 结果
  | 'command'          // 命令
  | 'broadcast'        // S8: 广播消息
  | 'shutdown_request' // S8: 关闭请求
  | 'shutdown_response' // S8: 关闭响应
  | 'plan_approval'    // S8: 计划审批
  | 'task_notification' // S8+A11: 任务通知

/** Inbox 消息 */
export interface InboxMessage {
  /** 消息唯一 ID */
  id: string
  /** 发送者 Actor ID */
  fromActorId: string
  /** 接收者 Actor ID */
  toActorId: string
  /** 消息类型 */
  type: InboxMessageType
  /** 消息负载 */
  payload: unknown
  /** 时间戳 */
  timestamp: number
  /** S8: 是否为广播消息 */
  isBroadcast?: boolean
  /** S8: 关联的 Team ID（广播消息时） */
  teamId?: string
  /** A11: 结构化消息标记 */
  structured?: boolean
}

// ─── 结构化消息格式 (A11) ────────────────────────────────────

/** task_notification 负载格式 */
export interface TaskNotificationPayload {
  /** Task ID */
  taskId: string
  /** Task 状态 */
  status: 'started' | 'in_progress' | 'completed' | 'failed' | 'cancelled'
  /** 摘要 */
  summary: string
  /** 输出文件路径（可选） */
  outputFile?: string
  /** 进度百分比（可选） */
  progress?: number
  /** 错误信息（可选） */
  error?: string
}

/** shutdown_request 负载格式 */
export interface ShutdownRequestPayload {
  /** 请求原因 */
  reason: string
  /** 请求 ID（用于匹配 response） */
  requestId: string
  /** 超时时间（毫秒） */
  timeout?: number
}

/** shutdown_response 负载格式 */
export interface ShutdownResponsePayload {
  /** 关联的请求 ID */
  requestId: string
  /** 是否同意关闭 */
  approved: boolean
  /** 响应原因（可选） */
  reason?: string
}

/** plan_approval 负载格式 */
export interface PlanApprovalPayload {
  /** 计划 ID */
  planId: string
  /** 计划内容 */
  planContent: string
  /** 是否批准 */
  approved?: boolean
  /** 审批意见 */
  comment?: string
}

/** 标准化的 AgentMessage 格式 (A11) */
export interface AgentMessage {
  /** 消息 ID */
  messageId: string
  /** 发送者 ID */
  fromId: string
  /** 接收者 ID */
  toId: string
  /** 消息类型 */
  type: InboxMessageType
  /** 时间戳 */
  timestamp: number
  /** 负载 */
  payload: unknown
}

/** 等待者记录 */
interface Waiter {
  /** resolve 回调 */
  resolve: (message: InboxMessage | null) => void
  /** 超时计时器 */
  timer: ReturnType<typeof setTimeout> | null
}


// ─── 结构化消息工具函数 (A11) ────────────────────────────────

/**
 * 生成 task_notification 的 XML 格式字符串
 *
 * A11: 标准化的 XML 格式，便于 LLM 解析。
 *
 * @param payload - TaskNotificationPayload
 * @returns XML 格式字符串
 */
export function formatTaskNotificationXml(payload: TaskNotificationPayload): string {
  const parts = [
    `<task-notification`,
    `  taskId="${escapeXmlAttr(payload.taskId)}"`,
    `  status="${escapeXmlAttr(payload.status)}"`,
    `  summary="${escapeXmlAttr(payload.summary)}"`,
  ]

  if (payload.outputFile) {
    parts.push(`  outputFile="${escapeXmlAttr(payload.outputFile)}"`)
  }

  if (payload.progress !== undefined) {
    parts.push(`  progress="${payload.progress}"`)
  }

  if (payload.error) {
    parts.push(`  error="${escapeXmlAttr(payload.error)}"`)
  }

  parts.push(` />`)
  return parts.join('\n')
}

/**
 * 从 InboxMessage 中提取结构化 XML
 *
 * 如果消息类型为 task_notification，返回 XML 格式。
 * 否则返回 JSON 格式。
 *
 * @param message - InboxMessage
 * @returns 格式化后的字符串
 */
export function extractStructuredContent(message: InboxMessage): string {
  if (message.type === 'task_notification') {
    const payload = message.payload as TaskNotificationPayload
    return formatTaskNotificationXml(payload)
  }

  return JSON.stringify(message.payload)
}

/**
 * 解析 task_notification XML
 *
 * @param xml - XML 格式字符串
 * @returns 解析后的 TaskNotificationPayload，解析失败返回 null
 */
export function parseTaskNotificationXml(xml: string): TaskNotificationPayload | null {
  try {
    const taskIdMatch = xml.match(/taskId="([^"]*)"/)
    const statusMatch = xml.match(/status="([^"]*)"/)
    const summaryMatch = xml.match(/summary="([^"]*)"/)
    const outputFileMatch = xml.match(/outputFile="([^"]*)"/)
    const progressMatch = xml.match(/progress="([^"]*)"/)
    const errorMatch = xml.match(/error="([^"]*)"/)

    if (!taskIdMatch || !statusMatch || !summaryMatch) {
      return null
    }

    return {
      taskId: unescapeXmlAttr(taskIdMatch[1] ?? ''),
      status: unescapeXmlAttr(statusMatch[1] ?? '') as TaskNotificationPayload['status'],
      summary: unescapeXmlAttr(summaryMatch[1] ?? ''),
      outputFile: outputFileMatch ? unescapeXmlAttr(outputFileMatch[1] ?? '') : undefined,
      progress: progressMatch ? Number(progressMatch[1] ?? '0') : undefined,
      error: errorMatch ? unescapeXmlAttr(errorMatch[1] ?? '') : undefined,
    }
  } catch {
    return null
  }
}

/** XML 属性转义 */
function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** XML 属性反转义 */
function unescapeXmlAttr(value: string): string {
  return value
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

/**
 * Actor 间消息传递服务
 *
 * 每个 Actor 拥有独立的 Inbox，支持发送、接收和异步等待消息。
 * 纯内存实现，进程重启后消息丢失。
 *
 * S8+A11 增强：
 * - 支持扩展的消息类型（broadcast, shutdown_*, plan_approval, task_notification）
 * - 结构化消息格式（XML task_notification）
 * - 消息在 tool-round 边界 drain
 *
 * 使用示例：
 * ```typescript
 * const inbox = new ActorInbox()
 *
 * // Actor A 发送消息给 Actor B
 * const msg = inbox.send('actor-a', 'actor-b', 'notification', { text: 'hello' })
 *
 * // 发送 task_notification
 * inbox.sendTaskNotification('actor-a', 'actor-b', {
 *   taskId: 'task-1',
 *   status: 'completed',
 *   summary: '任务完成',
 * })
 *
 * // 广播消息
 * inbox.broadcast('actor-a', ['actor-b', 'actor-c'], 'notification', { text: 'hello all' })
 *
 * // shutdown 协议
 * inbox.sendShutdownRequest('lead', 'agent-1', { reason: '任务完成', requestId: 'sr-1' })
 *
 * // Actor B 同步接收所有待处理消息
 * const messages = inbox.receive('actor-b')
 *
 * // Actor B 异步等待消息（带超时）
 * const waited = await inbox.waitForMessage('actor-b', 5000)
 * ```
 */
export class ActorInbox {
  /** 每个 Actor 的消息队列 */
  private boxes: Map<string, InboxMessage[]> = new Map()

  /** 每个 Actor 的等待者列表（用于 waitForMessage） */
  private waiters: Map<string, Set<Waiter>> = new Map()

  /** A11: drain 队列（tool-round 边界缓存） */
  private drainQueue: Map<string, InboxMessage[]> = new Map()

  /**
   * 发送消息
   *
   * 将消息放入目标 Actor 的 Inbox。
   * 如果目标 Actor 有等待者，立即唤醒第一个等待者。
   *
   * @param fromActorId - 发送者 Actor ID
   * @param toActorId - 接收者 Actor ID
   * @param type - 消息类型
   * @param payload - 消息负载
   * @returns 创建的 InboxMessage
   */
  send(
    fromActorId: string,
    toActorId: string,
    type: InboxMessageType,
    payload: unknown,
  ): InboxMessage {
    const message: InboxMessage = {
      id: randomUUID(),
      fromActorId,
      toActorId,
      type,
      payload,
      timestamp: Date.now(),
      structured: type === 'task_notification',
    }

    // 放入目标 Inbox
    let box = this.boxes.get(toActorId)
    if (!box) {
      box = []
      this.boxes.set(toActorId, box)
    }
    box.push(message)

    // 唤醒等待者
    this.notifyWaiters(toActorId, message)

    return message
  }

  // ─── S8: 结构化消息发送 ──────────────────────────────────

  /**
   * 发送 task_notification 消息
   *
   * S8+A11: 使用结构化的 TaskNotificationPayload 格式。
   *
   * @param fromActorId - 发送者 Actor ID
   * @param toActorId - 接收者 Actor ID
   * @param payload - 任务通知负载
   * @returns 创建的 InboxMessage
   */
  sendTaskNotification(
    fromActorId: string,
    toActorId: string,
    payload: TaskNotificationPayload,
  ): InboxMessage {
    return this.send(fromActorId, toActorId, 'task_notification', payload)
  }

  /**
   * 广播消息到多个 Actor
   *
   * S8: 向所有指定的 Actor 发送消息。
   *
   * @param fromActorId - 发送者 Actor ID
   * @param toActorIds - 接收者 Actor ID 列表
   * @param type - 消息类型
   * @param payload - 消息负载
   * @returns 创建的消息数量
   */
  broadcast(
    fromActorId: string,
    toActorIds: string[],
    type: InboxMessageType,
    payload: unknown,
  ): number {
    let count = 0
    for (const toActorId of toActorIds) {
      if (toActorId !== fromActorId) {
        this.send(fromActorId, toActorId, type, payload)
        // 标记为广播消息
        const idx = this.boxes.get(toActorId)?.length
        if (idx !== undefined && idx > 0) {
          const box = this.boxes.get(toActorId)
          const msg = box?.[idx - 1]
          if (msg) {
            msg.isBroadcast = true
          }
        }
        count++
      }
    }
    return count
  }

  /**
   * 发送 shutdown 请求
   *
   * S8: shutdown 协议的请求阶段。
   *
   * @param fromActorId - 发送者 Actor ID（通常是 lead）
   * @param toActorId - 接收者 Actor ID
   * @param payload - 关闭请求负载
   * @returns 创建的 InboxMessage
   */
  sendShutdownRequest(
    fromActorId: string,
    toActorId: string,
    payload: ShutdownRequestPayload,
  ): InboxMessage {
    return this.send(fromActorId, toActorId, 'shutdown_request', payload)
  }

  /**
   * 发送 shutdown 响应
   *
   * S8: shutdown 协议的响应阶段。
   *
   * @param fromActorId - 响应者 Actor ID
   * @param toActorId - 请求者 Actor ID
   * @param payload - 关闭响应负载
   * @returns 创建的 InboxMessage
   */
  sendShutdownResponse(
    fromActorId: string,
    toActorId: string,
    payload: ShutdownResponsePayload,
  ): InboxMessage {
    return this.send(fromActorId, toActorId, 'shutdown_response', payload)
  }

  /**
   * 发送计划审批请求
   *
   * S8: 请求 lead 审批计划。
   *
   * @param fromActorId - 发送者 Actor ID
   * @param toActorId - 接收者 Actor ID（通常是 lead）
   * @param payload - 计划审批负载
   * @returns 创建的 InboxMessage
   */
  sendPlanApproval(
    fromActorId: string,
    toActorId: string,
    payload: PlanApprovalPayload,
  ): InboxMessage {
    return this.send(fromActorId, toActorId, 'plan_approval', payload)
  }

  /**
   * S8: 执行 shutdown 投票
   *
   * 向所有指定的 Actor 发送 shutdown 请求，
   * 收集响应，返回投票结果。
   *
   * @param fromActorId - 发起者 Actor ID
   * @param toActorIds - 投票参与者 Actor ID 列表
   * @param reason - 关闭原因
   * @param timeoutMs - 投票超时时间（毫秒），默认 30000
   * @returns 投票结果（approved 表示全部同意）
   */
  async shutdownVote(
    fromActorId: string,
    toActorIds: string[],
    reason: string,
    timeoutMs: number = 30_000,
  ): Promise<{ approved: boolean; responses: Array<{ actorId: string; approved: boolean; reason?: string }> }> {
    const requestId = `sr-${Date.now()}-${randomUUID().substring(0, 8)}`

    // 发送 shutdown 请求
    for (const toActorId of toActorIds) {
      this.sendShutdownRequest(fromActorId, toActorId, { reason, requestId })
    }

    // 等待响应
    const deadline = Date.now() + timeoutMs
    const responses: Array<{ actorId: string; approved: boolean; reason?: string }> = []

    while (Date.now() < deadline && responses.length < toActorIds.length) {
      await new Promise(resolve => setTimeout(resolve, 200))

      // 检查发送者的 inbox 中是否有 shutdown_response
      const messages = this.receive(fromActorId)
      for (const msg of messages) {
        if (msg.type === 'shutdown_response') {
          const payload = msg.payload as ShutdownResponsePayload
          if (payload.requestId === requestId) {
            responses.push({
              actorId: msg.fromActorId,
              approved: payload.approved,
              reason: payload.reason,
            })
          }
        }
      }
    }

    // 全部同意才算通过
    const approved = responses.length === toActorIds.length && responses.every(r => r.approved)

    return { approved, responses }
  }

  // ─── A11: drain 机制 ────────────────────────────────────

  /**
   * 将消息放入 drain 队列
   *
   * A11: 消息在 tool-round 边界 drain。
   * 消息先放入 drain 队列，在 tool-round 结束时统一 flush 到 Inbox。
   *
   * @param actorId - Actor ID
   * @param message - 消息
   */
  enqueueDrain(actorId: string, message: InboxMessage): void {
    let queue = this.drainQueue.get(actorId)
    if (!queue) {
      queue = []
      this.drainQueue.set(actorId, queue)
    }
    queue.push(message)
  }

  /**
   * Flush drain 队列
   *
   * A11: 将 drain 队列中的所有消息 flush 到对应 Actor 的 Inbox。
   * 通常在 tool-round 结束时调用。
   *
   * @param actorId - Actor ID
   * @returns flush 的消息数量
   */
  flushDrain(actorId: string): number {
    const queue = this.drainQueue.get(actorId)
    if (!queue || queue.length === 0) return 0

    let box = this.boxes.get(actorId)
    if (!box) {
      box = []
      this.boxes.set(actorId, box)
    }

    const count = queue.length
    box.push(...queue)
    this.drainQueue.delete(actorId)

    // 唤醒等待者
    for (const msg of queue) {
      this.notifyWaiters(actorId, msg)
    }

    return count
  }

  /**
   * Flush 所有 drain 队列
   *
   * @returns flush 的总消息数量
   */
  flushAllDrains(): number {
    let total = 0
    for (const [actorId] of this.drainQueue) {
      total += this.flushDrain(actorId)
    }
    return total
  }

  // ─── 基础方法（保持向后兼容） ─────────────────────────────

  /**
   * 接收消息（非阻塞）
   *
   * 返回指定 Actor 的所有待处理消息，并清空 Inbox。
   *
   * @param actorId - Actor ID
   * @returns 所有待处理消息（按时间正序），无消息则返回空数组
   */
  receive(actorId: string): InboxMessage[] {
    const box = this.boxes.get(actorId)
    if (!box || box.length === 0) {
      return []
    }

    // 取出并清空
    const messages = box.splice(0)
    return messages
  }

  /**
   * 检查是否有待处理消息
   *
   * @param actorId - Actor ID
   * @returns 是否有待处理消息
   */
  hasMessages(actorId: string): boolean {
    const box = this.boxes.get(actorId)
    return box !== undefined && box.length > 0
  }

  /**
   * 等待消息（异步，直到有消息或超时）
   *
   * 如果当前有待处理消息，立即返回第一条（不移除，需调用 receive 获取）。
   * 如果没有，则等待直到有新消息到达或超时。
   * 超时返回 null。
   *
   * @param actorId - Actor ID
   * @param timeoutMs - 超时时间（毫秒），默认 30000
   * @returns 等待到的消息，超时返回 null
   */
  async waitForMessage(
    actorId: string,
    timeoutMs?: number,
  ): Promise<InboxMessage | null> {
    // 如果已有消息，直接返回第一条
    const box = this.boxes.get(actorId)
    if (box && box.length > 0) {
      return box[0] ?? null
    }

    // 注册等待者
    const timeout = timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS

    return new Promise<InboxMessage | null>((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: null,
      }

      // 设置超时
      waiter.timer = setTimeout(() => {
        // 超时，移除等待者
        this.removeWaiter(actorId, waiter)
        resolve(null)
      }, timeout)

      // 注册等待者
      let waiterSet = this.waiters.get(actorId)
      if (!waiterSet) {
        waiterSet = new Set()
        this.waiters.set(actorId, waiterSet)
      }
      waiterSet.add(waiter)
    })
  }

  /**
   * 清除指定 Actor 的所有消息
   *
   * 同时取消该 Actor 的所有等待者。
   *
   * @param actorId - Actor ID
   */
  clear(actorId: string): void {
    // 清空消息
    const box = this.boxes.get(actorId)
    if (box) {
      box.length = 0
    }

    // 清空 drain 队列
    this.drainQueue.delete(actorId)

    // 取消所有等待者
    const waiterSet = this.waiters.get(actorId)
    if (waiterSet) {
      for (const waiter of waiterSet) {
        if (waiter.timer !== null) {
          clearTimeout(waiter.timer)
        }
        waiter.resolve(null)
      }
      waiterSet.clear()
      this.waiters.delete(actorId)
    }
  }

  /**
   * 清除所有消息
   *
   * 取消所有 Actor 的所有等待者，清空所有 Inbox。
   */
  clearAll(): void {
    // 取消所有等待者
    for (const [, waiterSet] of this.waiters) {
      for (const waiter of waiterSet) {
        if (waiter.timer !== null) {
          clearTimeout(waiter.timer)
        }
        waiter.resolve(null)
      }
      waiterSet.clear()
    }
    this.waiters.clear()

    // 清空所有 Inbox
    for (const [, box] of this.boxes) {
      box.length = 0
    }
    this.boxes.clear()

    // 清空 drain 队列
    this.drainQueue.clear()
  }

  /**
   * 获取指定 Actor 的待处理消息数量
   *
   * @param actorId - Actor ID
   * @returns 待处理消息数量
   */
  getMessageCount(actorId: string): number {
    const box = this.boxes.get(actorId)
    return box?.length ?? 0
  }

  /**
   * 通知等待者有新消息到达
   *
   * 唤醒第一个等待者，传递消息。
   */
  private notifyWaiters(actorId: string, message: InboxMessage): void {
    const waiterSet = this.waiters.get(actorId)
    if (!waiterSet || waiterSet.size === 0) {
      return
    }

    // 取第一个等待者
    const firstWaiter = waiterSet.values().next().value
    if (!firstWaiter) {
      return
    }

    // 清除超时计时器
    if (firstWaiter.timer !== null) {
      clearTimeout(firstWaiter.timer)
    }

    // 移除等待者
    waiterSet.delete(firstWaiter)

    // 如果没有更多等待者，清理 Map 条目
    if (waiterSet.size === 0) {
      this.waiters.delete(actorId)
    }

    // 唤醒等待者
    firstWaiter.resolve(message)
  }

  /**
   * 移除指定等待者
   */
  private removeWaiter(actorId: string, waiter: Waiter): void {
    const waiterSet = this.waiters.get(actorId)
    if (!waiterSet) {
      return
    }
    waiterSet.delete(waiter)
    if (waiterSet.size === 0) {
      this.waiters.delete(actorId)
    }
  }
}
