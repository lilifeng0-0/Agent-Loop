/**
 * REST API 路由 — Checkpoint 状态查询和手动触发
 *
 * 提供 Checkpoint 状态查询和手动触发 REST API。
 * V2 功能可选：当 ForkAgentManager 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/checkpoint
 */

import { Router } from 'express'
import type { ForkAgentManager } from '../../fork/agent-manager.js'
import type { CheckpointConfig, SubSessionInfo } from '../../fork/types.js'
import { createLogger } from '../../utils/logger.js'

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
  /** 会话 ID（必填，用于标识当前会话） */
  sessionId: string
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

      const { sessionId } = req.body as TriggerCheckpointRequest

      // 参数校验：sessionId 必填
      if (!sessionId || typeof sessionId !== 'string') {
        res.status(400).json({
          error: 'sessionId 为必填字段且必须为字符串',
          code: 'INVALID_PARAMETER',
        })
        return
      }

      // 检查是否已启用
      const config = forkAgentManager.getCheckpointConfig()
      if (!config.enabled) {
        res.status(400).json({
          accepted: false,
          message: 'Checkpoint 功能未启用，请先在配置中启用',
          code: 'NOT_ENABLED',
          enabled: false,
        })
        return
      }

      // 检查并发限制
      const activeForkCount = forkAgentManager.getActiveForkCount()
      const maxConcurrentForks = forkAgentManager.getMaxConcurrentForks()
      if (activeForkCount >= maxConcurrentForks) {
        res.status(429).json({
          accepted: false,
          message: `并发限制：当前已有 ${activeForkCount} 个活跃 fork，最大允许 ${maxConcurrentForks} 个，请稍后重试`,
          code: 'CONCURRENCY_LIMIT',
          activeForkCount,
          maxConcurrentForks,
        })
        return
      }

      // D-006 修复：通过信号机制将触发请求传递给 Agent Loop
      // REST API 无法直接提供 AgentLoopState 和 LLMClient，
      // 因此将触发请求排队，由 Agent Loop 在下次迭代时消费。
      forkAgentManager.triggerManualCheckpoint(sessionId)

      const response: TriggerCheckpointResponse = {
        accepted: true,
        message: `Checkpoint 触发请求已排队，将在 Agent Loop 下次迭代时执行。sessionId=${sessionId}`,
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