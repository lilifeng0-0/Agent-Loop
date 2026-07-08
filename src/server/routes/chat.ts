/**
 * REST API 路由 — Chat 相关
 *
 * 提供消息发送 REST API（同步模式，WebSocket 用于流式模式）。
 *
 * @module server/routes/chat
 */

import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import type { AgentLoopService } from '../services/agent-loop-service'
import type { WsServer } from '../websocket'
import { createLogger } from '../../utils/logger'

const logger = createLogger('ChatRoute')

/** Chat 路由依赖项 */
export interface ChatRouterDeps {
  /** AgentLoopService 实例（可选，不可用时返回 503） */
  agentLoopService?: AgentLoopService
}

/**
 * 根据 sessionId 查找目标 WebSocket 客户端
 *
 * 优先根据 sessionId 精确路由到对应客户端；
 * 无法确定目标客户端时广播给所有活跃连接。
 *
 * @param wsServer - WsServer 实例
 * @param sessionId - 目标会话 ID（可选）
 * @returns 目标 WebSocket 客户端，或第一个可用客户端（广播降级）
 */
function resolveTargetClient(wsServer: WsServer, sessionId?: string): import('ws').WebSocket | undefined {
  // 优先：根据 sessionId 精确查找
  if (sessionId) {
    const target = wsServer.getClientBySessionId(sessionId)
    if (target) {
      return target
    }
    logger.warn(`未找到 sessionId=${sessionId} 对应的 WebSocket 客户端，将使用第一个可用连接`)
  }

  // 降级：返回第一个可用的活跃客户端
  const activeClients = wsServer.getActiveClients()
  return activeClients.length > 0 ? activeClients[0] : undefined
}

/** 创建 Chat 路由 */
export function createChatRouter(deps?: ChatRouterDeps): Router {
  const router = Router()
  const agentLoopService = deps?.agentLoopService

  /**
   * POST /api/chat
   * 发送消息（同步模式，启动 Agent Loop）
   *
   * 请求体：
   * {
   *   content: string,
   *   sessionId?: string
   * }
   *
   * 注意：流式模式请使用 WebSocket 的 chat:message 事件。
   * 此 API 适用于简单的请求-响应场景。
   */
  router.post('/', async (req, res) => {
    const { content, sessionId } = req.body as { content?: string; sessionId?: string }

    if (!content || typeof content !== 'string') {
      res.status(400).json({ error: 'content 字段必填且为字符串' })
      return
    }

    if (!agentLoopService) {
      res.status(503).json({
        error: 'Agent Loop 服务不可用，请通过 WebSocket (chat:message) 发送消息以获取流式响应',
        sessionId: sessionId ?? randomUUID(),
        hint: '使用 WebSocket 事件 chat:message 可获得更好的体验',
      })
      return
    }

    const wsServer = req.app.get('wsServer') as WsServer | undefined
    const ws = wsServer ? resolveTargetClient(wsServer, sessionId) : undefined

    if (!ws) {
      res.status(503).json({
        error: '无活跃的 WebSocket 连接，请通过 WebSocket (chat:message) 发送消息',
        sessionId: sessionId ?? randomUUID(),
        hint: '同步 Chat 模式需要至少一个活跃的 WebSocket 连接',
      })
      return
    }

    try {
      const sid = sessionId ?? randomUUID()
      await agentLoopService.run(content, ws, sid)
      res.json({
        sessionId: sid,
        content: '',
        iterations: 1,
        completed: true,
        hint: '同步模式仅确认消息已发送，流式响应请使用 WebSocket chat:message 事件',
      })
    } catch (error) {
      logger.error('Chat 执行失败:', error)
      res.status(500).json({
        error: `Chat 执行失败: ${error instanceof Error ? error.message : String(error)}`,
        sessionId: sessionId ?? randomUUID(),
      })
    }
  })

  return router
}