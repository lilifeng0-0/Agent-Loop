/**
 * REST API 路由 — Session 和 Message 管理
 *
 * 提供 Session 列表/详情和 Message 分页查询 REST API。
 * P2-18: 为消息列表添加分页参数支持。
 *
 * 端点：
 * - GET  /api/sessions              — 返回 Session 列表（支持分页）
 * - GET  /api/sessions/:id          — 返回指定 Session 详情
 * - GET  /api/sessions/:id/messages — 返回指定 Session 的消息列表（支持分页）
 * - GET  /api/sessions/:id/stats    — 返回指定 Session 的统计信息
 *
 * @module server/routes/sessions
 */

import { Router } from 'express'
import type { SqliteStore } from '../../storage/sqlite-store.js'
import type { SessionRow, SessionStats } from '../../storage/schema.js'
import { createLogger } from '../../utils/logger.js'
import { PAGINATION_DEFAULTS } from '../../config/index.js'

const logger = createLogger('SessionsRoute')

// ─── API 类型定义 ──────────────────────────────────────────

/** Session 列表响应（分页） */
interface SessionListResponse {
  sessions: SessionRow[]
  total: number
  hasMore: boolean
}

/** Session 详情响应 */
interface SessionDetailResponse {
  session: SessionRow
}

/** 消息列表响应（分页） */
interface MessageListResponse {
  messages: import('../../storage/schema.js').MessageRow[]
  total: number
  hasMore: boolean
}

/** Session 统计响应 */
interface SessionStatsResponse extends SessionStats {}

/** 分页查询参数 */
interface PaginationQuery {
  limit?: string
  offset?: string
}

// ─── 路由依赖项 ──────────────────────────────────────────────

/** Sessions 路由依赖项 */
export interface SessionsRouterDeps {
  /** SqliteStore 实例 */
  store: SqliteStore
}

// ─── 分页参数校验 ──────────────────────────────────────────────

/**
 * 解析并校验分页参数
 *
 * @param query - 请求查询参数
 * @returns 校验后的 { limit, offset } 或错误信息
 */
function parsePagination(query: PaginationQuery): { limit: number; offset: number } | { error: string } {
  let limit: number = PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE
  let offset = 0

  if (query.limit !== undefined) {
    const parsed = parseInt(query.limit, 10)
    if (Number.isNaN(parsed) || parsed < 1) {
      return { error: 'limit 必须为正整数' }
    }
    if (parsed > (PAGINATION_DEFAULTS.MAX_PAGE_SIZE as number)) {
      return { error: `limit 最大值为 ${PAGINATION_DEFAULTS.MAX_PAGE_SIZE as number}` }
    }
    limit = parsed
  }

  if (query.offset !== undefined) {
    const parsed = parseInt(query.offset, 10)
    if (Number.isNaN(parsed) || parsed < 0) {
      return { error: 'offset 必须为非负整数' }
    }
    offset = parsed
  }

  return { limit, offset }
}

// ─── 路由创建 ──────────────────────────────────────────────

/**
 * 创建 Sessions 路由
 *
 * @param deps - 路由依赖项
 * @returns Express Router
 */
export function createSessionsRouter(deps: SessionsRouterDeps): Router {
  const router = Router()
  const { store } = deps

  // ─── GET /api/sessions — 返回 Session 列表（支持分页） ─────

  router.get('/', (req, res) => {
    try {
      const pagination = parsePagination(req.query as PaginationQuery)
      if ('error' in pagination) {
        res.status(400).json({ error: pagination.error })
        return
      }

      const result = store.listSessions({
        limit: pagination.limit,
        offset: pagination.offset,
      })

      const response: SessionListResponse = {
        sessions: result.sessions,
        total: result.total,
        hasMore: result.hasMore,
      }

      res.json(response)
    } catch (error) {
      logger.error('获取 Session 列表失败:', error)
      res.status(500).json({
        error: `获取 Session 列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/sessions/:id — 返回指定 Session 详情 ─────

  router.get('/:id', (req, res) => {
    try {
      const { id } = req.params
      const session = store.getSession(id)

      if (!session) {
        res.status(404).json({ error: `Session "${id}" 未找到` })
        return
      }

      const response: SessionDetailResponse = { session }
      res.json(response)
    } catch (error) {
      logger.error('获取 Session 详情失败:', error)
      res.status(500).json({
        error: `获取 Session 详情失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/sessions/:id/messages — 返回消息列表（支持分页） ─────

  router.get('/:id/messages', (req, res) => {
    try {
      const { id } = req.params

      // 验证 Session 存在
      const session = store.getSession(id)
      if (!session) {
        res.status(404).json({ error: `Session "${id}" 未找到` })
        return
      }

      // 解析分页参数
      const pagination = parsePagination(req.query as PaginationQuery)
      if ('error' in pagination) {
        res.status(400).json({ error: pagination.error })
        return
      }

      // P2-18: 使用分页查询消息
      const result = store.listMessages(id, {
        limit: pagination.limit,
        offset: pagination.offset,
      })

      const response: MessageListResponse = {
        messages: result.messages,
        total: result.total,
        hasMore: result.hasMore,
      }

      res.json(response)
    } catch (error) {
      logger.error('获取消息列表失败:', error)
      res.status(500).json({
        error: `获取消息列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/sessions/:id/stats — 返回 Session 统计信息 ─────

  router.get('/:id/stats', (req, res) => {
    try {
      const { id } = req.params

      // 验证 Session 存在
      const session = store.getSession(id)
      if (!session) {
        res.status(404).json({ error: `Session "${id}" 未找到` })
        return
      }

      const stats = store.getSessionStats(id)
      const response: SessionStatsResponse = stats
      res.json(response)
    } catch (error) {
      logger.error('获取 Session 统计失败:', error)
      res.status(500).json({
        error: `获取 Session 统计失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}