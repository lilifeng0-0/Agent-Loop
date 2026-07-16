/**
 * REST API 路由 — Dream/Distill 相关
 *
 * 提供 Dream 记忆整理和 Distill 模式固化的 REST API。
 * 前端通过这些 API 触发 Dream/Distill 流程。
 *
 * @module server/routes/dream
 */

import { Router } from 'express'
import type { EvolutionOrchestrator } from '../../evolution/evolution-orchestrator.js'
import { createLogger } from '../../utils/logger.js'
const logger = createLogger('Dream')

/** Dream 路由依赖项 */
export interface DreamRouterDeps {
  /** 进化引擎编排器实例 */
  evolutionOrchestrator?: EvolutionOrchestrator
}

/** 创建 Dream/Distill 路由 */
export function createDreamRouter(deps: DreamRouterDeps): Router {
  const router = Router()
  const { evolutionOrchestrator } = deps

  // ─── POST /api/dream/trigger — 触发 Dream 整理 ──────

  router.post('/trigger', async (_req, res) => {
    try {
      if (!evolutionOrchestrator) {
        res.status(501).json({ success: false, error: 'Dream 功能未启用' })
        return
      }

      const skillRegistry = _req.app.get('skillRegistry')
      const result = await evolutionOrchestrator.dream(skillRegistry)
      res.json({ success: true, data: result })
    } catch (error) {
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  // ─── POST /api/distill/trigger — 触发 Distill 固化 ──

  router.post('/distill/trigger', async (req, res) => {
    try {
      if (!evolutionOrchestrator) {
        res.status(501).json({ success: false, error: 'Distill 功能未启用' })
        return
      }

      const result = await evolutionOrchestrator.distill(req.body.executionLogs ?? [])
      res.json({ success: true, data: result })
    } catch (error) {
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  // ─── GET /api/dream/status — 获取 Dream Agent 状态 ──

  router.get('/status', (_req, res) => {
    try {
      if (!evolutionOrchestrator) {
        res.status(501).json({ success: false, error: 'Dream 功能未启用' })
        return
      }

      const dreamAgent = evolutionOrchestrator.getDreamAgent()
      res.json({
        success: true,
        data: {
          lastRunAt: dreamAgent.getLastRunTime(),
          shouldRun: dreamAgent.shouldRun(),
        },
      })
    } catch (error) {
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  return router
}