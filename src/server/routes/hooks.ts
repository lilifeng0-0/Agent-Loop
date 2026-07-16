/**
 * REST API 路由 — Hooks 配置
 *
 * 提供当前 Hook 配置查询 REST API。
 * V2 功能可选：当 HookRegistry 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/hooks
 */

import { Router } from 'express'
import type { HookRegistry } from '../../hooks/registry.js'
import type { HookEvent, HookConfig } from '../../hooks/types.js'
import { HookExecutor } from '../../hooks/executor.js'
import type { UserSettingsService } from '../services/user-settings.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('HooksRoute')

/** Hooks 路由依赖项 */
export interface HooksRouterDeps {
  /** Hook 注册表实例（可选，不可用时返回 501） */
  hookRegistry?: HookRegistry
  /** D-007/D-008 修复：用户设置持久化服务实例（用于运行方式持久化和日志查询） */
  userSettingsService: UserSettingsService
}

/** 所有 Hook 配置响应格式 */
interface HooksResponse {
  /** 是否已加载配置 */
  loaded: boolean
  /** 加载错误信息 */
  loadError: string | null
  /** 已注册的 Hook 总数 */
  totalHooks: number
  /** 按事件类型分组的 Hook 配置 */
  hooksByEvent: Record<string, HookConfig[]>
}

/** 创建 Hooks 配置路由 */
export function createHooksRouter(deps: HooksRouterDeps): Router {
  const router = Router()
  const { hookRegistry, userSettingsService } = deps

  // ─── GET /api/hooks — 获取当前 Hook 配置 ──────────────────

  router.get('/', (_req, res) => {
    try {
      if (!hookRegistry) {
        res.status(501).json({ error: 'Hooks 功能未启用' })
        return
      }

      // 按事件类型分组收集所有 Hook
      const allEvents: HookEvent[] = [
        'PreToolUse',
        'PostToolUse',
        'Notification',
        'Stop',
        'SubagentStop',
        'SessionStart',
        'SessionEnd',
        'UserPromptSubmit',
        'AgentResponseComplete',
        'ErrorOccurred',
      ]

      const hooksByEvent: Record<string, HookConfig[]> = {}
      for (const event of allEvents) {
        const hooks = hookRegistry.getHooks(event)
        if (hooks.length > 0) {
          hooksByEvent[event] = hooks
        }
      }

      const response: HooksResponse = {
        loaded: hookRegistry.isLoaded(),
        loadError: hookRegistry.getLoadError(),
        totalHooks: hookRegistry.size,
        hooksByEvent,
      }

      res.json(response)
    } catch (error) {
      logger.error('获取 Hook 配置失败:', error)
      res.status(500).json({
        error: `获取 Hook 配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/hooks — 创建/更新 Hook 配置 ──────────────────

  router.post('/', (req, res) => {
    try {
      if (!hookRegistry) {
        res.status(501).json({ error: 'Hooks 功能未启用' })
        return
      }

      const { event, type, matcher, executionMode, scope, command, prompt, http, agent } = req.body as {
        event?: string
        type?: string
        matcher?: string
        executionMode?: string
        scope?: string
        command?: { script: string }
        prompt?: { prompt: string }
        http?: { url: string }
        agent?: { instruction: string }
      }

      if (!event || !type) {
        res.status(400).json({ error: 'event 和 type 为必填字段' })
        return
      }

      const validEvents = new Set([
        'PreToolUse', 'PostToolUse', 'Notification', 'Stop',
        'SubagentStop', 'SessionStart', 'SessionEnd',
        'UserPromptSubmit', 'AgentResponseComplete', 'ErrorOccurred',
      ])

      if (!validEvents.has(event)) {
        res.status(400).json({ error: `未知的事件类型: ${event}` })
        return
      }


      hookRegistry.register({ event, type, matcher: matcher || undefined, executionMode: executionMode || 'sync', scope: scope || 'global', ...(type === 'command' && command ? { command } : {}), ...(type === 'prompt' && prompt ? { prompt } : {}), ...(type === 'http' && http ? { http } : {}), ...(type === 'agent' && agent ? { agent } : {}) } as HookConfig)

      res.json({ success: true, message: 'Hook 配置已保存' })
    } catch (error) {
      logger.error('保存 Hook 配置失败:', error)
      res.status(500).json({
        error: `保存 Hook 配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── DELETE /api/hooks/:index — 删除指定 Hook ──────────────────

  router.delete('/:index', (req, res) => {
    try {
      if (!hookRegistry) {
        res.status(501).json({ error: 'Hooks 功能未启用' })
        return
      }

      const index = parseInt(req.params.index, 10)
      if (isNaN(index) || index < 0) {
        res.status(400).json({ error: 'index 必须为非负整数' })
        return
      }

      const removed = hookRegistry.removeHookByIndex(index)
      if (!removed) {
        res.status(404).json({ error: `Hook 索引 ${index} 未找到` })
        return
      }

      res.json({ success: true, message: `Hook 索引 ${index} 已删除` })
    } catch (error) {
      logger.error('删除 Hook 失败:', error)
      res.status(500).json({
        error: `删除 Hook 失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/hooks/run-mode — 获取 Hook 运行方式 ──────────────────

  router.get('/run-mode', (_req, res) => {
    try {
      const settings = userSettingsService.getSettings()
      const runMode = settings.hooks.runMode ?? 'sandbox'
      res.json({ runMode })
    } catch (error) {
      logger.error('获取 Hook 运行方式失败:', error)
      res.status(500).json({
        error: `获取 Hook 运行方式失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── PUT /api/hooks/run-mode — 更新 Hook 运行方式 ──────────────────

  router.put('/run-mode', (req, res) => {
    try {
      const { mode } = req.body as { mode?: string }

      if (!mode || typeof mode !== 'string') {
        res.status(400).json({ error: 'mode 字段必填且为字符串' })
        return
      }

      if (mode !== 'sandbox' && mode !== 'local') {
        res.status(400).json({ error: `不支持的运行方式 "${mode}"，仅支持 "sandbox" 和 "local"` })
        return
      }

      // 通过 UserSettingsService 持久化
      userSettingsService.updateSection('hooks', { runMode: mode })

      res.json({
        success: true,
        runMode: mode,
        message: `Hook 运行方式已更新为 "${mode}"`,
      })
    } catch (error) {
      logger.error('更新 Hook 运行方式失败:', error)
      res.status(500).json({
        error: `更新 Hook 运行方式失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/hooks/logs — 获取 Hook 执行日志 ──────────────────

  router.get('/logs', (_req, res) => {
    try {
      // D-008 修复：从 HookExecutor 的静态共享日志存储获取日志
      const logs = HookExecutor.getSharedExecutionLogs()

      res.json({
        logs,
        totalLogs: logs.length,
      })
    } catch (error) {
      logger.error('获取 Hook 执行日志失败:', error)
      res.status(500).json({
        error: `获取 Hook 执行日志失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}