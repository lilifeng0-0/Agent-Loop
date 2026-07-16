/**
 * REST API 路由 — 沙箱管理
 *
 * 提供沙箱实例状态查询、命令执行、实例销毁和文件同步 REST API。
 * V2 功能可选：当 SandboxManager 不可用时返回 501 Not Implemented。
 *
 * 端点：
 * - GET  /api/sandbox/status   — 获取沙箱实例状态
 * - POST /api/sandbox/boot     — 启动沙箱实例
 * - POST /api/sandbox/execute  — 在沙箱中执行命令
 * - POST /api/sandbox/destroy  — 销毁沙箱实例
 * - POST /api/sandbox/sync     — 触发文件同步
 *
 * @module server/routes/sandbox
 */

import { Router } from 'express'
import type { SandboxManager } from '../../sandbox/sandbox-manager.js'
import type { FileSyncDirection } from '../../sandbox/types.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('SandboxRoute')

/** 沙箱路由依赖项 */
export interface SandboxRouterDeps {
  /** SandboxManager 实例（可选，不可用时返回 501） */
  sandboxManager?: SandboxManager
}

/** 执行命令请求体 */
interface ExecuteRequestBody {
  /** 要执行的命令 */
  command: string
  /** 工作目录 */
  cwd: string
  /** 环境变量（可选） */
  env?: Record<string, string>
  /** 超时时间（毫秒，可选） */
  timeout?: number
}

/** 文件同步请求体 */
interface SyncRequestBody {
  /** 同步方向 */
  direction: FileSyncDirection
  /** 源目录路径（host-to-sandbox 时为宿主机项目目录） */
  sourceDir?: string
}

/** 创建沙箱管理路由 */
export function createSandboxRouter(deps: SandboxRouterDeps): Router {
  const router = Router()
  const { sandboxManager } = deps

  // ─── GET /api/sandbox/status — 获取沙箱实例状态 ──────────────────

  router.get('/status', (_req, res) => {
    try {
      if (!sandboxManager) {
        res.status(501).json({ error: '沙箱功能未启用', code: 'SANDBOX_NOT_AVAILABLE' })
        return
      }

      const status = sandboxManager.getStatus()
      res.json(status)
    } catch (error) {
      logger.error('获取沙箱状态失败:', error)
      res.status(500).json({
        error: `获取沙箱状态失败: ${error instanceof Error ? error.message : String(error)}`,
        code: 'SANDBOX_STATUS_ERROR',
      })
    }
  })

  // ─── POST /api/sandbox/boot — 启动沙箱实例 ──────────────────

  router.post('/boot', async (_req, res) => {
    try {
      if (!sandboxManager) {
        res.status(501).json({ error: '沙箱功能未启用', code: 'SANDBOX_NOT_AVAILABLE' })
        return
      }

      const instance = await sandboxManager.getOrCreateInstance()
      res.json({
        success: true,
        instanceId: instance.instanceId,
        message: '沙箱实例已启动',
      })
    } catch (error) {
      logger.error('启动沙箱实例失败:', error)
      const errorMessage = error instanceof Error ? error.message : String(error)

      if (errorMessage.includes('transport not configured')) {
        res.status(503).json({
          error: '沙箱传输层未配置，无法启动',
          code: 'SANDBOX_TRANSPORT_NOT_CONFIGURED',
        })
        return
      }

      if (errorMessage.includes('boot timeout')) {
        res.status(504).json({
          error: `沙箱启动超时: ${errorMessage}`,
          code: 'SANDBOX_BOOT_TIMEOUT',
        })
        return
      }

      res.status(500).json({
        error: `启动沙箱实例失败: ${errorMessage}`,
        code: 'SANDBOX_BOOT_ERROR',
      })
    }
  })

  // ─── POST /api/sandbox/execute — 在沙箱中执行命令 ──────────────────

  router.post('/execute', async (req, res) => {
    try {
      if (!sandboxManager) {
        res.status(501).json({ error: '沙箱功能未启用', code: 'SANDBOX_NOT_AVAILABLE' })
        return
      }

      const { command, cwd, env, timeout } = req.body as ExecuteRequestBody

      if (!command || typeof command !== 'string' || command.trim().length === 0) {
        res.status(400).json({ error: 'command 为必填字段且不能为空', code: 'SANDBOX_INVALID_COMMAND' })
        return
      }

      if (!cwd || typeof cwd !== 'string') {
        res.status(400).json({ error: 'cwd 为必填字段且必须为字符串', code: 'SANDBOX_INVALID_CWD' })
        return
      }

      // 获取或创建沙箱实例
      await sandboxManager.getOrCreateInstance()

      // 执行命令
      const result = await sandboxManager.execute(command, {
        cwd,
        env: env ?? undefined,
        timeout: timeout ?? undefined,
      })

      res.json(result)
    } catch (error) {
      logger.error('沙箱命令执行失败:', error)
      const errorMessage = error instanceof Error ? error.message : String(error)

      // 区分传输层未配置和执行失败
      if (errorMessage.includes('transport not configured')) {
        res.status(503).json({
          error: '沙箱传输层未配置，无法执行命令',
          code: 'SANDBOX_TRANSPORT_NOT_CONFIGURED',
        })
        return
      }

      if (errorMessage.includes('not ready')) {
        res.status(503).json({
          error: `沙箱未就绪: ${errorMessage}`,
          code: 'SANDBOX_NOT_READY',
        })
        return
      }

      res.status(500).json({
        error: `沙箱命令执行失败: ${errorMessage}`,
        code: 'SANDBOX_EXECUTE_ERROR',
      })
    }
  })

  // ─── POST /api/sandbox/destroy — 销毁沙箱实例 ──────────────────

  router.post('/destroy', async (_req, res) => {
    try {
      if (!sandboxManager) {
        res.status(501).json({ error: '沙箱功能未启用', code: 'SANDBOX_NOT_AVAILABLE' })
        return
      }

      await sandboxManager.destroy()
      res.json({ success: true, message: '沙箱实例已销毁' })
    } catch (error) {
      logger.error('销毁沙箱实例失败:', error)
      res.status(500).json({
        error: `销毁沙箱实例失败: ${error instanceof Error ? error.message : String(error)}`,
        code: 'SANDBOX_DESTROY_ERROR',
      })
    }
  })

  // ─── POST /api/sandbox/sync — 触发文件同步 ──────────────────

  router.post('/sync', async (req, res) => {
    try {
      if (!sandboxManager) {
        res.status(501).json({ error: '沙箱功能未启用', code: 'SANDBOX_NOT_AVAILABLE' })
        return
      }

      const { direction, sourceDir } = req.body as SyncRequestBody

      if (!direction || (direction !== 'host-to-sandbox' && direction !== 'sandbox-to-host')) {
        res.status(400).json({
          error: 'direction 为必填字段，且必须为 "host-to-sandbox" 或 "sandbox-to-host"',
          code: 'SANDBOX_INVALID_DIRECTION',
        })
        return
      }

      const result = await sandboxManager.syncFiles(direction, sourceDir)
      res.json(result)
    } catch (error) {
      logger.error('沙箱文件同步失败:', error)
      res.status(500).json({
        error: `沙箱文件同步失败: ${error instanceof Error ? error.message : String(error)}`,
        code: 'SANDBOX_SYNC_ERROR',
      })
    }
  })

  return router
}