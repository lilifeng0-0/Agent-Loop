/**
 * SubSessionIsolator — 子 Session 隔离器
 *
 * 为每个 Fork Agent 创建独立的子 session，与父 session 隔离。
 * 管理子 session 的生命周期，支持正常清理和强制清理（超时/异常）。
 *
 * 核心保证：
 * - 子 session 与父 session 隔离，不影响父 session 状态
 * - 父 Agent 的消息流不受子 Agent 影响
 * - 通过 watermarkMsgID 标记消息边界
 * - Fork Agent 完成时自动清理子 session 资源
 *
 * @module fork/sub-session-isolator
 */

import { randomUUID } from 'node:crypto'
import type { SubSessionInfo } from './types.js'
import { getConfig } from '../config/loader.js'

const DEFAULT_SUB_SESSION_TIMEOUT_MS = getConfig().fork.subSessionTimeoutMs

/**
 * 子 Session 隔离器
 *
 * 管理所有 Fork Agent 子 session 的创建、查询和清理，
 * 确保子 session 与父 session 完全隔离。
 */
export class SubSessionIsolator {
  /** 活跃的子 session 映射 */
  private sessions: Map<string, SubSessionInfo> = new Map()

  /**
   * 创建子 Session
   *
   * 为 Fork Agent 创建独立的子 session，生成唯一 sessionId。
   * 子 session 与父 session 隔离，不影响父 session 状态。
   *
   * @param parentId - 父 Session ID
   * @param watermarkMsgID - spawn 时刻的消息边界标记
   * @returns 子 Session 信息
   */
  createSubSession(parentId: string, watermarkMsgID: string): SubSessionInfo {
    const sessionId = `sub-${Date.now()}-${randomUUID()}`

    const info: SubSessionInfo = {
      sessionId,
      parentId,
      watermarkMsgID,
      status: 'running',
      startedAt: Date.now(),
      completedAt: null,
    }

    this.sessions.set(sessionId, info)
    return info
  }

  /**
   * 获取子 Session 信息
   *
   * @param sessionId - 子 Session ID
   * @returns 子 Session 信息，不存在则返回 undefined
   */
  getSubSession(sessionId: string): SubSessionInfo | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * 获取指定父 Session 的所有子 Session
   *
   * @param parentId - 父 Session ID
   * @returns 子 Session 信息列表
   */
  getSubSessionsByParent(parentId: string): SubSessionInfo[] {
    const result: SubSessionInfo[] = []
    for (const session of this.sessions.values()) {
      if (session.parentId === parentId) {
        result.push(session)
      }
    }
    return result
  }

  /**
   * 获取所有活跃的子 Session
   */
  getActiveSubSessions(): SubSessionInfo[] {
    return Array.from(this.sessions.values())
  }

  /**
   * 清理子 Session（正常完成）
   *
   * 标记子 session 为 completed 状态并从映射中移除。
   *
   * @param sessionId - 子 Session ID
   */
  cleanupSubSession(sessionId: string): void {
    const info = this.sessions.get(sessionId)
    if (info) {
      // 直接删除，无需设置 status（记录即将被移除）
      this.sessions.delete(sessionId)
    }
  }

  /**
   * 强制清理子 Session（超时或异常）
   *
   * 标记子 session 为 timeout/error 状态并从映射中移除。
   * 适用于子 Agent 运行超时或异常退出的场景。
   *
   * @param sessionId - 子 Session ID
   * @param reason - 强制清理原因（'timeout' 或 'error'）
   */
  forceCleanup(sessionId: string, reason: 'timeout' | 'error' = 'timeout'): void {
    const info = this.sessions.get(sessionId)
    if (info) {
      info.status = reason
      info.completedAt = Date.now()
      this.sessions.delete(sessionId)
    }
  }

  /**
   * 清理所有超时的孤儿 Session
   *
   * 扫描所有运行中的子 session，如果运行时间超过指定超时时间，
   * 则强制清理。默认超时时间为 5 分钟。
   *
   * @param timeout - 超时时间（毫秒），默认 300000（5 分钟）
   * @returns 清理的孤儿 session 数量
   */
  cleanupOrphanSessions(timeout: number = DEFAULT_SUB_SESSION_TIMEOUT_MS): number {
    const now = Date.now()
    let cleanedCount = 0

    for (const [id, session] of this.sessions) {
      if (session.status === 'running' && now - session.startedAt > timeout) {
        this.forceCleanup(id, 'timeout')
        cleanedCount++
      }
    }

    return cleanedCount
  }

  /**
   * 获取活跃子 session 数量
   */
  get activeCount(): number {
    return this.sessions.size
  }

  /**
   * P2-27 修复：清理所有子 Session
   *
   * 在 ForkAgentManager 销毁时调用，确保不会泄漏子 Session。
   * 强制清理所有运行中的子 session。
   *
   * @returns 清理的 session 数量
   */
  cleanupAllSessions(): number {
    let count = 0
    for (const [id] of this.sessions) {
      this.forceCleanup(id, 'timeout')
      count++
    }
    return count
  }
}