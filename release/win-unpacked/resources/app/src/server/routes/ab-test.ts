/**
 * REST API 路由 — A/B 测试相关
 *
 * 提供 A/B 测试运行、结果查询等 REST API。
 *
 * @module server/routes/ab-test
 */

import { Router } from 'express'
import type { ABTestService } from '../services/ab-test-service.js'
import type { WsServer } from '../websocket.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('ABTestRoute')

/** 创建 A/B 测试路由 */
export function createABTestRouter(abTestService: ABTestService): Router {
  const router = Router()

  /**
   * GET /api/ab-test/:skillId
   * 获取 A/B 测试结果
   */
  router.get('/:skillId', (req, res) => {
    const { skillId } = req.params
    const result = abTestService.getResult(skillId)

    if (!result) {
      res.status(404).json({
        error: `Skill "${skillId}" 暂无 A/B 测试结果`,
        status: abTestService.getStatus(skillId),
      })
      return
    }

    res.json(result)
  })

  /**
   * POST /api/ab-test/:skillId/run
   * 运行 A/B 测试
   *
   * 注意：测试过程通过 WebSocket 推送结果，
   * 此 API 只触发测试并返回初始状态。
   */
  router.post('/:skillId/run', (req, res) => {
    const { skillId } = req.params
    const { metrics } = req.body as { metrics?: string[] }

    // 检查是否已有测试在运行
    const status = abTestService.getStatus(skillId)
    if (status.isRunning) {
      res.status(409).json({
        error: `Skill "${skillId}" 已有 A/B 测试在运行`,
        status,
      })
      return
    }

    // 触发 A/B 测试（异步执行，通过 WebSocket 推送结果）
    // 通过 WsServer 查找活跃的 WebSocket 客户端
    const wsServer = req.app.get('wsServer') as WsServer | undefined
    if (wsServer) {
      const activeClients = wsServer.getActiveClients()
      const ws = activeClients[0]
      if (ws) {
        abTestService.runTest(skillId, ws, metrics as import('../../ab-test/types.js').MetricType[] | undefined).catch((error) => {
          logger.error(`A/B 测试执行失败: ${error}`)
        })
      } else {
        logger.warn('无活跃的 WebSocket 连接，A/B 测试结果无法推送到客户端')
      }
    }

    res.json({
      message: `A/B 测试已启动: ${skillId}`,
      skillId,
      status: abTestService.getStatus(skillId),
    })
  })

  /**
   * POST /api/ab-test/:skillId/adopt
   * 采纳实验组结果
   */
  router.post('/:skillId/adopt', async (req, res) => {
    const { skillId } = req.params
    const { testId } = req.body as { testId?: string }

    try {
      const adopted = await abTestService.adoptVariant(skillId, testId)
      if (adopted) {
        res.json({ success: true, message: `已采纳 ${skillId} 的实验组结果` })
      } else {
        res.status(404).json({ success: false, error: '测试结果不存在' })
      }
    } catch (error: any) {
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      res.status(500).json({ success: false, error: error.message ?? String(error) })
    }
  })

  return router
}