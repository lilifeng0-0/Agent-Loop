/**
 * ConfirmManager — 交互式用户确认管理器
 *
 * 管理 Agent Loop 中需要用户确认的工具调用流程：
 * 1. 通过 WebSocket 向客户端发送确认请求
 * 2. 等待用户响应（Promise + 超时机制）
 * 3. 超时默认视为 deny，不阻塞 Agent Loop
 *
 * 与 Permission Skill 的 confirm 决策配合使用，
 * 当 Permission Skill 返回 confirmRequired 时，
 * Agent Loop 通过 ConfirmManager 请求用户交互确认。
 *
 * @module engine/confirm-manager
 */

import { randomUUID } from 'node:crypto'
import type { WsMessage, ConfirmRequestData, ConfirmResponseData } from '../server/types.js'
import { InteractiveEvents } from '../server/types.js'
import { createLogger } from '../utils/logger.js'
import { DEFAULT_CONFIRM_TIMEOUT } from '../config/llm.js'

const logger = createLogger('ConfirmManager')

/** 默认确认超时时间（毫秒） */
const CONFIRM_TIMEOUT = DEFAULT_CONFIRM_TIMEOUT

/** Pending 确认请求条目 */
interface PendingRequest {
  /** Promise 的 resolve 回调 */
  resolve: (decision: 'allow' | 'deny') => void
  /** 超时定时器 */
  timer: ReturnType<typeof setTimeout>
  /** P1 修复：ConfirmManager 超时后状态不一致 — 标记是否已解决，防止超时和响应竞态 */
  resolved: boolean
}

/** ConfirmManager 配置选项 */
export interface ConfirmManagerOptions {
  /** P1-15: 超时回调 — 当确认请求超时时通知用户 */
  onTimeout?: (requestId: string, toolName: string) => void
  /** P2-3: 断连检测回调 — 当检测到 WebSocket 断连时通知 */
  onDisconnect?: () => void
  /** P2-3: 重连回调 — 当检测到 WebSocket 重连时通知 */
  onReconnect?: () => void
}

/**
 * 交互式用户确认管理器
 *
 * 核心职责：
 * - 发送确认请求到客户端（通过 WebSocket）
 * - 等待用户响应（Promise + 超时机制）
 * - 处理超时（默认 60 秒，超时视为 deny）
 * - 维护 pending 确认请求的映射
 *
 * 使用方式：
 * ```typescript
 * const manager = new ConfirmManager((msg) => ws.send(JSON.stringify(msg)))
 * const decision = await manager.requestConfirm({
 *   sessionId: 'session-123',
 *   toolName: 'execute',
 *   toolInput: { command: 'rm -rf /' },
 *   reason: '危险操作，需要确认',
 *   timeout: 30000,
 * })
 * ```
 */
export class ConfirmManager {
  /** Pending 确认请求映射（requestId → 请求条目） */
  private pendingRequests: Map<string, PendingRequest> = new Map()

  /** 向客户端发送消息的回调函数 */
  private sendToClient: (event: WsMessage, requestId?: string) => void

  /** P1-15: 超时回调 — 当确认请求超时时通知用户 */
  private onTimeout?: (requestId: string, toolName: string) => void

  /** P2-3: 断连检测回调 — 当检测到 WebSocket 断连时通知 */
  private onDisconnect?: () => void

  /** P2-3: 重连回调 — 当检测到 WebSocket 重连时通知 */
  private onReconnect?: () => void

  /** P2-3: 是否处于断连状态 */
  private disconnected = false

  /**
   * 创建 ConfirmManager 实例
   *
   * @param sendToClient - 向客户端发送 WebSocket 消息的回调函数
   * @param options - 可选配置（含超时回调）
   */
  constructor(sendToClient: (event: WsMessage, requestId?: string) => void, options?: ConfirmManagerOptions) {
    this.sendToClient = sendToClient
    this.onTimeout = options?.onTimeout
    this.onDisconnect = options?.onDisconnect
    this.onReconnect = options?.onReconnect
  }

  /**
   * P2-3 修复：通知 WebSocket 断连
   *
   * 当 WebSocket 连接断开时调用此方法。
   * 断连后 pending 的确认请求不会被自动拒绝（等待重连后重新发送），
   * 但会标记断连状态，防止在断连期间发送新的确认请求失败。
   */
  notifyDisconnect(): void {
    this.disconnected = true
    logger.warn(`ConfirmManager: WebSocket 断连，${this.pendingRequests.size} 个 pending 请求等待重连`)
    if (this.onDisconnect) {
      try { this.onDisconnect() } catch { /* 回调失败不影响主流程 */ }
    }
  }

  /**
   * P2-3 修复：通知 WebSocket 重连
   *
   * 当 WebSocket 重新连接时调用此方法。
   * 重连后会重新发送所有未超时的 pending 确认请求，
   * 确保用户在重连后仍能看到需要确认的请求。
   */
  notifyReconnect(): void {
    this.disconnected = false
    logger.info(`ConfirmManager: WebSocket 重连，重新发送 ${this.pendingRequests.size} 个 pending 请求`)

    // 重新发送所有未超时的 pending 请求
    for (const [requestId, pending] of this.pendingRequests) {
      if (!pending.resolved) {
        try {
          this.sendToClient({
            type: InteractiveEvents.CONFIRM_REQUEST,
            data: {
              requestId,
              message: `[重连后重新发送] 请确认操作`,
            },
          }, requestId)
        } catch (error) {
          logger.warn(`重新发送确认请求失败 (requestId=${requestId}): ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }

    if (this.onReconnect) {
      try { this.onReconnect() } catch { /* 回调失败不影响主流程 */ }
    }
  }

  /**
   * 请求用户确认
   *
   * 通过 WebSocket 向客户端发送确认请求，返回 Promise 等待用户响应。
   * 如果超时未收到响应，自动视为 deny。
   *
   * @param data - 确认请求数据（不含 requestId，自动生成）
   * @returns 用户决策：'allow' 或 'deny'（超时为 'deny'）
   */
  async requestConfirm(
    data: Omit<ConfirmRequestData, 'requestId'>,
  ): Promise<'allow' | 'deny'> {
    const requestId = randomUUID()
    const timeout = data.timeout > 0 ? data.timeout : CONFIRM_TIMEOUT

    // 创建 Promise，等待用户响应或超时
    return new Promise<'allow' | 'deny'>((resolve) => {
      // 设置超时定时器
      const timer = setTimeout(() => {
        // P1 修复：ConfirmManager 超时后状态不一致 — 检查是否已被响应解决
        const pending = this.pendingRequests.get(requestId)
        if (pending && !pending.resolved) {
          pending.resolved = true
          // 超时：移除 pending 请求，视为 deny
          this.pendingRequests.delete(requestId)
          logger.warn(
            `确认请求超时 (requestId=${requestId}, toolName=${data.toolName}), 视为 deny`,
          )

          // P1-15: 超时用户感知 — 通知用户操作已被拒绝
          try {
            this.sendToClient({
              type: InteractiveEvents.CONFIRM_TIMEOUT,
              data: {
                requestId,
                toolName: data.toolName,
                message: `确认超时，操作「${data.toolName}」已被拒绝。`,
              },
            }, requestId)
          } catch (sendError) {
            // 发送超时通知失败不影响主流程
            logger.warn('发送超时通知失败:', sendError instanceof Error ? sendError.message : String(sendError))
          }

          // P1-15: 调用超时回调
          if (this.onTimeout) {
            try {
              this.onTimeout(requestId, data.toolName)
            } catch (callbackError) {
              // 回调执行失败不影响主流程
              logger.warn('onTimeout 回调执行失败:', callbackError instanceof Error ? callbackError.message : String(callbackError))
            }
          }
        }

        resolve('deny')
      }, timeout)

      // 注册 pending 请求
      // P1 修复：ConfirmManager 超时后状态不一致 — 初始 resolved 为 false
      this.pendingRequests.set(requestId, { resolve, timer, resolved: false })

      // 构建确认请求数据
      const requestData: ConfirmRequestData = {
        requestId,
        sessionId: data.sessionId,
        toolName: data.toolName,
        toolInput: data.toolInput,
        reason: data.reason,
        timeout,
      }

      // 发送确认请求到客户端（点对点，传入 requestId）
      try {
        this.sendToClient({
          type: InteractiveEvents.CONFIRM_REQUEST,
          data: requestData,
        }, requestId)
      } catch (error) {
        // 发送失败：清理 pending 请求，视为 deny
        clearTimeout(timer)
        // P1 修复：ConfirmManager 超时后状态不一致 — 标记为已解决并清理
        const pendingEntry = this.pendingRequests.get(requestId)
        if (pendingEntry) {
          pendingEntry.resolved = true
        }
        this.pendingRequests.delete(requestId)
        logger.error(
          `发送确认请求失败 (requestId=${requestId}):`,
          error instanceof Error ? error.message : String(error),
        )
        resolve('deny')
      }
    })
  }

  /**
   * 处理用户确认响应
   *
   * 当客户端发送 confirm_response 事件时调用此方法，
   * 匹配 requestId 并 resolve 对应的 Promise。
   *
   * @param data - 用户确认响应数据
   */
  handleConfirmResponse(data: ConfirmResponseData): void {
    const pending = this.pendingRequests.get(data.requestId)

    if (!pending) {
      // 没有匹配的 pending 请求（可能已超时或重复响应）
      logger.warn(
        `收到未知请求的确认响应 (requestId=${data.requestId})`,
      )
      return
    }

    // P1 修复：ConfirmManager 超时后状态不一致 — 检查是否已被超时解决
    if (pending.resolved) {
      logger.warn(
        `确认请求已超时解决，忽略延迟响应 (requestId=${data.requestId})`,
      )
      return
    }

    // 标记为已解决
    pending.resolved = true

    // 清除超时定时器
    clearTimeout(pending.timer)

    // 移除 pending 请求
    this.pendingRequests.delete(data.requestId)

    // resolve Promise
    const decision = data.decision === 'allow' ? 'allow' : 'deny'
    pending.resolve(decision)

    if (data.comment) {
      logger.info(
        `用户确认响应 (requestId=${data.requestId}, decision=${decision}, comment=${data.comment})`,
      )
    }
  }

  /**
   * 清理所有 pending 请求
   *
   * Agent Loop 结束或服务关闭时调用，
   * 将所有 pending 请求视为 deny。
   */
  cleanup(): void {
    for (const [requestId, pending] of this.pendingRequests) {
      clearTimeout(pending.timer)
      // P1 修复：ConfirmManager 超时后状态不一致 — 标记为已解决
      pending.resolved = true
      pending.resolve('deny')
      logger.warn(
        `清理 pending 请求 (requestId=${requestId}), 视为 deny`,
      )
    }
    this.pendingRequests.clear()
  }

  /**
   * 获取当前 pending 请求数量
   *
   * 用于调试和监控。
   */
  get pendingCount(): number {
    return this.pendingRequests.size
  }
}