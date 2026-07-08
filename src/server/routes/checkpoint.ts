/**
 * REST API 路由 — Checkpoint 状态查询和手动触发
 *
 * 提供 Checkpoint 状态查询和手动触发 REST API。
 * V2 功能可选：当 ForkAgentManager 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/checkpoint
 */

import { Router } from 'express'
import type { ForkAgentManager } from '../../fork/agent-manager'
import type { CheckpointConfig, SubSessionInfo } from '../../fork/types'
import { createLogger } from '../../utils/logger'

const logger = createLogger('CheckpointRoute')

/** Checkpoint 路由依赖项 */
export interface CheckpointRouterDeps {
  /** Fork Agent 管理器实例（可选，不可用时返回 501） */
  forkAgentManager?: ForkAgentManager
}

/** Checkpoint 状态响应格式 */
interface CheckpointStatusResponse {
  /** Checkpoint 是否启用 */
  enabled: boolean
  /** token 阈值 */
  tokenThreshold: number
  /** 最小间隔时间（毫秒） */
  interval: number
  /** 上次 Checkpoint 时间戳（毫秒），0 表示从未触发 */
  lastCheckpointTime: number
  /** 活跃的子 Session 列表 */
  activeSubSessions: SubSessionInfo[]
}

/** 手动触发 Checkpoint 请求体 */
interface TriggerCheckpointRequest {
  /** 会话 ID（可选，用于标识当前会话） */
  sessionId?: string
}

/** 手动触发 Checkpoint 响应格式 */
interface TriggerCheckpointResponse {
  /** 是否已接受触发请求 */
  accepted: boolean
  /** 消息 */
  message: string
}

/** 创建 Checkpoint 路由 */
export function createCheckpointRouter(deps: CheckpointRouterDeps): Router {
  const router = Router()
  const { forkAgentManager } = deps

  // ─── GET /api/checkpoint/history — 获取 Checkpoint 历史记录 ─────

  router.get('/history', async (_req, res) => {
    try {
      if (!forkAgentManager) {
        res.status(501).json({ error: 'Checkpoint 功能未启用' })
        return
      }

      const activeSubSessions: SubSessionInfo[] = forkAgentManager.getActiveSubSessions()
      const lastCheckpointTime: number = forkAgentManager.getLastCheckpointTime()

      const records = activeSubSessions.map((session) => ({
        sessionId: session.sessionId,
        parentId: session.parentId,
        status: session.status,
        startedAt: session.startedAt,
        completedAt: session.completedAt,
      }))

      res.json({
        records,
        lastCheckpointTime,
        totalRecords: records.length,
      })
    } catch (error) {
      logger.error('获取历史记录失败:', error)
      res.status(500).json({
        error: `获取 Checkpoint 历史记录失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/checkpoint/status — 获取 Checkpoint 状态 ─────

  router.get('/status', (_req, res) => {
    try {
      if (!forkAgentManager) {
        res.status(501).json({ error: 'Checkpoint 功能未启用' })
        return
      }

      const config: CheckpointConfig = forkAgentManager.getCheckpointConfig()
      const activeSubSessions: SubSessionInfo[] = forkAgentManager.getActiveSubSessions()
      const lastCheckpointTime: number = forkAgentManager.getLastCheckpointTime()

      const response: CheckpointStatusResponse = {
        enabled: config.enabled,
        tokenThreshold: config.tokenThreshold,
        interval: config.interval,
        lastCheckpointTime,
        activeSubSessions,
      }

      res.json(response)
    } catch (error) {
      logger.error('获取状态失败:', error)
      res.status(500).json({
        error: `获取 Checkpoint 状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/checkpoint/trigger — 手动触发 Checkpoint ────

  router.post('/trigger', (req, res) => {
    try {
      if (!forkAgentManager) {
        res.status(501).json({ error: 'Checkpoint 功能未启用' })
        return
      }

      // 解析请求体（预留扩展字段）
      req.body as TriggerCheckpointRequest

      // 检查是否已启用
      const config = forkAgentManager.getCheckpointConfig()
      if (!config.enabled) {
        res.status(400).json({
          error: 'Checkpoint 功能未启用，请先在配置中启用',
          enabled: false,
        })
        return
      }

      // 注意：forceCheckpoint 需要 AgentLoopState 和 LLMClient，
      // REST API 无法直接提供这些参数。
      // 此端点无法真正触发 Checkpoint，诚实告知用户。
      // 长期目标：通过 WebSocket 或内部事件机制将触发信号传递给 Agent Loop。
      const response: TriggerCheckpointResponse = {
        accepted: false,
        message: 'Checkpoint 只能通过 Agent Loop 触发，REST API 暂不支持。请通过 WebSocket 发送 chat:message 事件触发 Agent Loop，Checkpoint 将在满足条件时自动执行。',
      }

      res.json(response)
    } catch (error) {
      logger.error('触发 Checkpoint 失败:', error)
      res.status(500).json({
        error: `触发 Checkpoint 失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}