/**
 * 用户设置路由
 *
 * 提供统一的用户设置读写 API，底层使用 UserSettingsService 持久化到文件。
 * 前端设置面板的开关状态通过此路由持久化，确保刷新和重启后不丢失。
 *
 * @module server/routes/settings
 */

import { Router } from 'express'
import type { UserSettingsService } from '../services/user-settings.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('SettingsRouter')

/** 设置路由依赖项 */
export interface SettingsRouterDeps {
  /** 用户设置持久化服务实例 */
  userSettingsService: UserSettingsService
}

/** 创建用户设置路由 */
export function createSettingsRouter(deps: SettingsRouterDeps): Router {
  const router = Router()
  const { userSettingsService } = deps

  // ─── GET /api/settings — 获取全部用户设置 ──────

  router.get('/', (_req, res) => {
    try {
      const settings = userSettingsService.getSettings()
      res.json(settings)
    } catch (error) {
      logger.error('获取用户设置失败:', error)
      res.status(500).json({
        error: `获取用户设置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── PUT /api/settings — 更新指定分组的设置 ──────

  router.put('/', (req, res) => {
    try {
      const { section, values } = req.body as { section?: string; values?: Record<string, unknown> }

      if (!section || typeof section !== 'string') {
        res.status(400).json({ error: 'section 字段必填且为字符串' })
        return
      }

      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        res.status(400).json({ error: 'values 字段必填且为对象' })
        return
      }

      // 验证 section 是否合法（支持嵌套路径如 "hooks.global"）
      const validSections = ['mcp', 'hooks', 'rules', 'hooks.global', 'hooks.project', 'rules.global', 'rules.project', 'compression', 'cache']
      if (!validSections.includes(section)) {
        res.status(400).json({ error: `不支持的设置分组 "${section}"，仅支持: ${validSections.join(', ')}` })
        return
      }

      const settings = userSettingsService.updateSection(section, values)

      res.json({
        success: true,
        section,
        settings,
        message: `设置 "${section}" 已更新`,
      })
    } catch (error) {
      logger.error('更新用户设置失败:', error)
      res.status(500).json({
        error: `更新用户设置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}