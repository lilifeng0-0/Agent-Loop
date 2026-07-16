/**
 * REST API 路由 — 模型列表
 *
 * 提供可用模型列表查询 REST API。
 * 从凭证存储中提取已配置的模型列表，供 SkillConfigPanel 和
 * InterceptionPointConfigPanel 使用。
 *
 * 端点：
 * - GET /api/models — 返回可用模型列表
 *
 * @module server/routes/models
 */

import { Router } from 'express'
import { loadCredentials, getAllCredentials } from '../utils/credential-store.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('ModelsRoute')

/** 模型列表项 */
interface ModelItem {
  /** 模型唯一标识（凭证 ID） */
  id: string
  /** 模型显示名称 */
  name: string
  /** LLM Provider */
  provider: string
  /** Provider 显示标签 */
  providerLabel: string
  /** 自定义端点 URL */
  baseURL?: string
}

/** 模型列表响应 */
interface ModelsListResponse {
  models: ModelItem[]
}

/** 创建 Models 路由 */
export function createModelsRouter(): Router {
  const router = Router()

  router.get('/', async (_req, res) => {
    try {
      await loadCredentials()
      const allCreds = getAllCredentials()

      const models: ModelItem[] = []
      for (const cred of allCreds.values()) {
        models.push({
          id: String(cred.id),
          name: cred.model || `${cred.providerLabel} Default`,
          provider: cred.provider,
          providerLabel: cred.providerLabel,
          baseURL: cred.baseURL || undefined,
        })
      }

      const response: ModelsListResponse = { models }
      res.json(response)
    } catch (error) {
      logger.error('获取模型列表失败:', error)
      res.status(500).json({
        error: `获取模型列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}