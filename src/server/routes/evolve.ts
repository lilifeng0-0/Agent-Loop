/**
 * REST API 路由 — 进化相关
 *
 * 提供进化触发、状态查询等 REST API。
 *
 * @module server/routes/evolve
 */

import { Router } from 'express'
import type { EvolutionService } from '../services/evolution-service.js'
import type { WsServer } from '../websocket.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('EvolveRoute')

/** 创建进化路由 */
export function createEvolveRouter(evolutionService: EvolutionService): Router {
  const router = Router()

  /**
   * POST /api/evolve/check
   * 检查所有技能的进化就绪状态
   *
   * 扫描所有可进化的 Skill，收集执行数据并提取反馈信号，
   * 返回每个 Skill 的进化就绪状态，帮助用户找出可进化的技能。
   */
  router.post('/check', async (req, res) => {
    try {
      const result = await evolutionService.checkEvolutionReadiness()
      res.json(result)
    } catch (error) {
      logger.error(`进化检查失败: ${error instanceof Error ? error.message : String(error)}`)
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
        code: 'EVOLUTION_CHECK_FAILED',
      })
    }
  })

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
      const ws = activeClients[0]
      if (ws) {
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

  /**
   * POST /api/evolve/:skillId/schedule
   * 对指定 Skill 运行 SEAGym 风格的 epoch/batch 进化协议
   *
   * 与普通进化（POST /:skillId）不同，此端点使用 evolveWithSchedule 方法，
   * 将进化过程形式化为 ML 风格的训练-评估生命周期，支持多视角评测、
   * 更新评估标签（beneficial/neutral/harmful）和中间崩溃检测。
   *
   * 请求体可选参数：
   * - batchSize: 训练 batch 大小（默认 20）
   * - maxEpochs: 最大 epoch 数（默认 10）
   * - sourceDiversity: 是否启用来源多样性（默认 false）
   */
  router.post('/:skillId/schedule', async (req, res) => {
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

    try {
      const result = await evolutionService.evolveWithSchedule(skillId, req.body)
      res.json(result)
    } catch (error) {
      logger.error(`调度进化执行失败: ${error instanceof Error ? error.message : String(error)}`)
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
        code: 'SCHEDULE_EVOLVE_FAILED',
      })
    }
  })

  /**
   * GET /api/evolve/:skillId/diagnostics
   * 获取指定 Skill 的进化诊断报告
   *
   * 返回中间崩溃检测、工具路径完整性、过度约束等诊断信息。
   */
  router.get('/:skillId/diagnostics', (req, res) => {
    try {
      const { skillId } = req.params
      const orchestrator = evolutionService.getOrchestrator()
      if (!orchestrator) {
        res.status(503).json({ error: '进化编排器未初始化', code: 'ORCHESTRATOR_NOT_READY' })
        return
      }

      const pointManager = orchestrator.getPointManager()
      const diagnostics = orchestrator.getDiagnostics()
      const points = pointManager.getPoints(skillId)

      // 运行崩溃检测
      const collapseReport = diagnostics.detectCollapse(points)

      // 运行过度约束检测
      const overConstraintReport = diagnostics.detectOverConstraint(points)

      res.json({
        skillId,
        collapseReport,
        overConstraintReport,
        evaluationPointCount: points.length,
      })
    } catch (error) {
      logger.error(`获取诊断报告失败: ${error instanceof Error ? error.message : String(error)}`)
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
        code: 'DIAGNOSTICS_FAILED',
      })
    }
  })

  /**
   * GET /api/evolve/:skillId/evaluation-points
   * 获取指定 Skill 的所有评估点
   *
   * 返回评估点列表，包含各视角的评测结果、更新评估和成本记录。
   */
  router.get('/:skillId/evaluation-points', (req, res) => {
    try {
      const { skillId } = req.params
      const orchestrator = evolutionService.getOrchestrator()
      if (!orchestrator) {
        res.status(503).json({ error: '进化编排器未初始化', code: 'ORCHESTRATOR_NOT_READY' })
        return
      }

      const pointManager = orchestrator.getPointManager()
      const points = pointManager.getPoints(skillId)

      res.json({
        skillId,
        points,
        totalPoints: points.length,
      })
    } catch (error) {
      logger.error(`获取评估点失败: ${error instanceof Error ? error.message : String(error)}`)
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
        code: 'EVALUATION_POINTS_FAILED',
      })
    }
  })

  /**
   * GET /api/evolve/:skillId/cost
   * 获取指定 Skill 的进化成本记录
   *
   * 返回 token 消耗、工具调用次数、墙钟时间等成本指标。
   */
  router.get('/:skillId/cost', (req, res) => {
    try {
      const { skillId } = req.params
      const orchestrator = evolutionService.getOrchestrator()
      if (!orchestrator) {
        res.status(503).json({ error: '进化编排器未初始化', code: 'ORCHESTRATOR_NOT_READY' })
        return
      }

      const costTracker = orchestrator.getCostTracker()
      const costSnapshot = costTracker.snapshot()

      // 获取最新评估点的成本记录
      const pointManager = orchestrator.getPointManager()
      const latestPoint = pointManager.getLatestPoint(skillId)

      res.json({
        skillId,
        currentCost: costSnapshot,
        latestPointCost: latestPoint?.cost ?? null,
      })
    } catch (error) {
      logger.error(`获取成本记录失败: ${error instanceof Error ? error.message : String(error)}`)
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
        code: 'COST_FAILED',
      })
    }
  })

  return router
}