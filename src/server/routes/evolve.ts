/**
 * REST API 路由 — 进化相关
 *
 * 提供进化触发、状态查询等 REST API。
 *
 * @module server/routes/evolve
 */

import { Router } from 'express'
import type { EvolutionService } from '../services/evolution-service'
import type { WsServer } from '../websocket'
import { createLogger } from '../../utils/logger'

const logger = createLogger('EvolveRoute')

/** 创建进化路由 */
export function createEvolveRouter(evolutionService: EvolutionService): Router {
  const router = Router()

  /**
   * POST /api/evolve/:skillId
   * 对指定 Skill 运行进化
   *
   * 注意：进化过程通过 WebSocket 推送进度，
   * 此 API 只触发进化并返回初始状态。
   */
  router.post('/:skillId', (req, res) => {
    const { skillId } = req.params

    // 检查是否已有进化任务在运行
    const status = evolutionService.getStatus(skillId)
    if (status.isRunning) {
      res.status(409).json({
        error: `Skill "${skillId}" 已有进化任务在运行`,
        status,
      })
      return
    }

    // 触发进化（异步执行，通过 WebSocket 推送进度）
    // 通过 WsServer 查找活跃的 WebSocket 客户端来推送进化事件
    const wsServer = req.app.get('wsServer') as WsServer | undefined
    if (wsServer) {
      // 优先使用第一个活跃客户端推送进化事件
      const activeClients = wsServer.getActiveClients()
      if (activeClients.length > 0) {
        const ws = activeClients[0]
        evolutionService.evolve(skillId, ws).catch((error) => {
          logger.error(`进化执行失败: ${error}`)
        })
      } else {
        logger.warn('无活跃的 WebSocket 连接，进化进度无法推送到客户端')
      }
    }

    res.json({
      message: `进化任务已启动: ${skillId}`,
      skillId,
      status: evolutionService.getStatus(skillId),
    })
  })

  /**
   * GET /api/evolve/:skillId
   * 获取进化状态（前端兼容路径，等同于 /status）
   */
  router.get('/:skillId', (req, res) => {
    const { skillId } = req.params
    const status = evolutionService.getStatus(skillId)
    res.json(status)
  })

  /**
   * GET /api/evolve/:skillId/status
   * 获取进化状态（显式路径）
   */
  router.get('/:skillId/status', (req, res) => {
    const { skillId } = req.params
    const status = evolutionService.getStatus(skillId)
    res.json(status)
  })

  return router
}