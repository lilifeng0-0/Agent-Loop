/**
 * REST API 路由 — LLM 配置动态更新 + 凭证管理
 *
 * 提供运行时 LLM 配置的读取、更新和测试端点，
 * 支持前端设置面板动态切换 LLM Provider/ApiKey/BaseURL/Model，
 * 无需重启服务。
 *
 * 端点：
 * - POST /api/llm/config        — 更新 LLM 配置
 * - GET  /api/llm/config        — 获取当前 LLM 配置状态
 * - POST /api/llm/test          — 测试当前 LLM 配置是否可用
 * - POST /api/llm/credentials   — 保存凭证到后端（API Key 不再存 localStorage）
 * - GET  /api/llm/credentials   — 获取已保存的凭证列表（脱敏）
 * - DELETE /api/llm/credentials/:id — 删除指定凭证
 *
 * @module server/routes/llm
 */

import { Router } from 'express'
import type { Request, Response } from 'express'
import type { WsServer } from '../websocket.js'
import type { LLMProvider } from '../../engine/llm/types.js'
import {
  loadCredentials,
  getAllCredentials,
  getCredential,
  addCredential,
  deleteCredential,
  getActiveCredentialId,
  setActiveCredentialId,
} from '../utils/credential-store.js'
import { createLogger } from '../../utils/logger.js'
import { LLM_DEFAULTS, inferModelInfo } from '../../config/llm.js'

const logger = createLogger('LLMRoute')


// ===== 请求/响应类型 =====

/** LLM 配置更新请求体 */
export interface LLMConfigRequest {
  /** LLM Provider 类型 */
  provider: 'openai' | 'anthropic'
  /** API Key */
  apiKey: string
  /** 自定义端点 URL */
  baseURL?: string
  /** 模型名称 */
  model?: string
}

/** LLM 配置更新响应体 */
export interface LLMConfigUpdateResponse {
  success: boolean
  provider: LLMProvider
  model: string
}

/** LLM 配置状态响应体 */
export interface LLMConfigStatusResponse {
  provider: string
  model: string
  baseURL: string
  apiKeyHint: string
  isRealLLM: boolean
  /** LLM 是否已配置（明确标识，方便前端判断） */
  configured: boolean
  /** 当前使用的最大 Token 数 */
  maxTokens: number
}

/** LLM 测试响应体 */
export interface LLMTestResponse {
  success: boolean
  message: string
  model?: string
}

/** 模型信息响应体 */
export interface LLMModelInfoResponse {
  model: string
  provider: string
  maxContextTokens?: number
  maxOutputTokens?: number
  contextWindow?: number
  error?: string
}

/** 凭证保存请求体 */
export interface CredentialSaveRequest {
  provider: 'openai' | 'anthropic'
  apiKey: string
  baseURL?: string
  model?: string
  /** 前端显示用的 provider 标签（如 DeepSeek、通义千问） */
  providerLabel?: string
}


/** 凭证列表项（脱敏后返回前端） */
export interface CredentialItem {
  id: number
  provider: string
  providerLabel: string
  model: string
  baseURL: string
  apiKeyHint: string
}

// ===== 凭据存储（加密持久化，委托给 credential-store） =====

// 启动时异步加载凭证（自动解密）
// loadCredentials 现在是异步函数，需要等待 machineId 就绪后再派生加密密钥
const credentialsLoadPromise = loadCredentials()

// ===== API Key 脱敏工具 =====

/**
 * 将 API Key 脱敏为只显示前2位 + **** + 后2位
 *
 * 例如：sk-abc123xyz789 → sk-****789
 * 长度不足时返回 ****
 *
 * @param key - 原始 API Key
 * @returns 脱敏后的 API Key
 */
function maskApiKeyForDisplay(key: string | undefined): string {
  if (!key) return ''
  if (key.length <= 4) return '****'
  return key.slice(0, 2) + '****' + key.slice(-2)
}

// ===== 路由工厂 =====

/** 创建 LLM 配置路由 */
export async function createLLMRouter(wsServer: WsServer): Promise<Router> {
  // 等待凭证加载完成（loadCredentials 现在是异步函数）
  await credentialsLoadPromise

  const router = Router()

  /**
   * POST /api/llm/config
   * 更新 LLM 配置
   */
  router.post('/config', (req: Request, res: Response) => {
    const body = req.body as LLMConfigRequest

    // 参数校验
    if (!body.provider || !body.apiKey) {
      res.status(400).json({
        success: false,
        error: '缺少必要参数：provider 和 apiKey 为必填项',
      })
      return
    }

    if (body.provider !== 'openai' && body.provider !== 'anthropic') {
      res.status(400).json({
        success: false,
        error: `不支持的 provider: ${body.provider}，仅支持 openai 或 anthropic`,
      })
      return
    }

    if (typeof body.apiKey !== 'string' || body.apiKey.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'apiKey 不能为空',
      })
      return
    }

    try {
      // 委托给 WsServer 更新 LLM 配置
      const model = wsServer.updateLLMConfig({
        provider: body.provider,
        apiKey: body.apiKey.trim(),
        baseURL: body.baseURL?.trim(),
        model: body.model?.trim(),
      })

      res.json({
        success: true,
        provider: body.provider,
        model,
      } satisfies LLMConfigUpdateResponse)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('更新 LLM 配置失败:', message)
      res.status(500).json({
        success: false,
        error: `更新 LLM 配置失败: ${message}`,
      })
    }
  })

  /**
   * GET /api/llm/config
   * 获取当前 LLM 配置状态（不暴露完整 API Key）
   * 包含 configured 字段，明确告知前端 LLM 是否已配置
   */
  router.get('/config', (_req: Request, res: Response) => {
    try {
      const status = wsServer.getLLMStatus()
      const configured = status.isRealLLM && !!status.apiKey
      const modelInfo = inferModelInfo(status.model)

      res.json({
        provider: status.provider,
        model: status.model,
        baseURL: status.baseURL,
        apiKeyHint: maskApiKeyForDisplay(status.apiKey),
        isRealLLM: status.isRealLLM,
        configured,
        maxTokens: modelInfo.maxOutputTokens ?? LLM_DEFAULTS.GENERAL.maxTokens,
      } satisfies LLMConfigStatusResponse)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('获取 LLM 状态失败:', message)
      res.status(500).json({
        error: `获取 LLM 状态失败: ${message}`,
      })
    }
  })

  /**
   * POST /api/llm/test
   * 测试当前 LLM 配置是否可用
   * 当 LLM 未配置时返回明确的引导提示
   * 支持通过 credentialId 测试指定凭证
   */
   router.post('/test', async (req: Request, res: Response) => {
      try {
        // 支持通过 credentialId 测试指定凭证，或直接传入参数测试（不保存凭证）
         const { credentialId, provider, apiKey, baseURL, model } = req.body as {
           credentialId?: number
           provider?: string
           apiKey?: string
           baseURL?: string
           model?: string
         }
         if (credentialId !== undefined) {
            const cred = getCredential(credentialId)
           if (!cred) {
             res.status(404).json({
               success: false,
               message: `凭证 ID=${credentialId} 不存在`,
             })
             return
           }
           // 先切换到该凭证，再测试
           wsServer.updateLLMConfig({
             provider: cred.provider,
             apiKey: cred.apiKey,
             baseURL: cred.baseURL || undefined,
             model: cred.model || undefined,
           })
           setActiveCredentialId(credentialId)
          } else if (provider && apiKey) {
            // 直接传入参数测试（不保存凭证、不切换活跃凭证）
            wsServer.updateLLMConfig({
              provider: provider as import('../../engine/llm/types.js').LLMProvider,
              apiKey,
              baseURL: baseURL || undefined,
              model: model || undefined,
            })
         }

       // 在 updateLLMConfig 之后获取最新状态（修复：之前在 updateLLMConfig 之前获取，导致状态过时）
       const status = wsServer.getLLMStatus()

       // P2-4: 未配置时返回明确的引导提示
       if (!status.isRealLLM || !status.apiKey) {
        res.json({
          success: false,
          message: 'LLM 未配置，请先在设置中配置 LLM Provider 和 API Key',
        } satisfies LLMTestResponse)
        return
      }

      // 使用 AgentLoopService 的 LLM 客户端进行简单测试调用
      const agentLoopService = wsServer.getAgentLoopService()
      const llmClient = agentLoopService.getLLMClient()

      if (!llmClient) {
        res.json({
          success: false,
          message: 'LLM 未配置，请先在设置中配置 LLM Provider 和 API Key',
        } satisfies LLMTestResponse)
        return
      }

      const currentStatus = wsServer.getLLMStatus()
      const startTime = Date.now()

      // 发送一个简单的测试请求（使用最短消息减少 token 消耗）
      const result = await llmClient.call({
        provider: currentStatus.provider as LLMProvider,
        model: currentStatus.model,
        maxTokens: 10,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: 'ok' }],
          timestamp: Date.now(),
        }],
      })

      const elapsed = Date.now() - startTime

      // 提取回复文本
      let replyText = ''
      for (const block of result.message.content) {
        if (block.type === 'text') {
          replyText += block.text
        }
      }

      res.json({
        success: true,
        message: `连接成功 (${elapsed}ms)`,
        model: currentStatus.model,
      } satisfies LLMTestResponse)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('LLM 测试失败:', message)
      res.json({
        success: false,
        message: `连接失败: ${message}`,
      } satisfies LLMTestResponse)
    }
  })

  /**
   * GET /api/llm/model-info
   * 获取当前模型的详细信息（包括最大上下文窗口和最大输出 token 数）
   */
  router.get('/model-info', async (_req: Request, res: Response) => {
    try {
      const status = wsServer.getLLMStatus()
      let modelInfo: { maxContextTokens?: number; maxOutputTokens?: number; contextWindow?: number }

      // 优先使用 LLM 客户端的 getModelInfo()（三层回退策略：API 查询 → 本地映射 → 默认值）
      try {
        const agentLoopService = wsServer.getAgentLoopService()
        const llmClient = agentLoopService.getLLMClient()
        if (llmClient) {
          modelInfo = await llmClient.getModelInfo(status.model)
          logger.debug(`从 LLM 客户端获取模型信息: model=${status.model}`, modelInfo)
        } else {
          // LLM 客户端不可用，回退到本地映射
          modelInfo = inferModelInfo(status.model)
          logger.debug(`LLM 客户端不可用，使用 inferModelInfo: model=${status.model}`, modelInfo)
        }
      } catch (error) {
        // getModelInfo 调用失败，静默回退到本地映射
        const errorMsg = error instanceof Error ? error.message : String(error)
        logger.debug(`getModelInfo 调用失败，回退到 inferModelInfo: model=${status.model}, error=${errorMsg}`)
        modelInfo = inferModelInfo(status.model)
      }

      res.json({
        model: status.model,
        provider: status.provider,
        ...modelInfo,
      } satisfies LLMModelInfoResponse)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('获取模型信息失败:', message)
      const status = wsServer.getLLMStatus()
      res.json({
        model: status.model,
        provider: status.provider,
        error: message,
      } satisfies LLMModelInfoResponse)
    }
  })

  // ─── P2-2: 凭证管理端点（API Key 后端存储） ─────────────────

  /**
   * POST /api/llm/credentials
   * 保存凭证到后端内存，API Key 不再存 localStorage
   */
  router.post('/credentials', (req: Request, res: Response) => {
    const body = req.body as CredentialSaveRequest

    // 参数校验
    if (!body.provider || !body.apiKey) {
      res.status(400).json({
        success: false,
        error: '缺少必要参数：provider 和 apiKey 为必填项',
      })
      return
    }

    if (body.provider !== 'openai' && body.provider !== 'anthropic') {
      res.status(400).json({
        success: false,
        error: `不支持的 provider: ${body.provider}，仅支持 openai 或 anthropic`,
      })
      return
    }

    if (typeof body.apiKey !== 'string' || body.apiKey.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'apiKey 不能为空',
      })
      return
    }

    const id = addCredential({
      provider: body.provider,
      apiKey: body.apiKey.trim(),
      baseURL: body.baseURL?.trim() ?? '',
      model: body.model?.trim() ?? '',
      providerLabel: body.providerLabel?.trim() ?? body.provider,
    })

    const record = getCredential(id)!

    // 不自动覆盖当前 LLM 配置：仅保存凭证，不切换
    // 用户需要通过 /credentials/:id/activate 端点显式激活
    setActiveCredentialId(id)

    res.json({
      success: true,
      id,
      apiKeyHint: maskApiKeyForDisplay(record.apiKey),
    })
  })

  /**
   * GET /api/llm/credentials
   * 获取已保存的凭证列表（只返回脱敏后的 Key）
   */
  router.get('/credentials', (_req: Request, res: Response) => {
    const items: CredentialItem[] = []
    for (const record of getAllCredentials().values()) {
      items.push({
        id: record.id,
        provider: record.provider,
        providerLabel: record.providerLabel,
        model: record.model,
        baseURL: record.baseURL,
        apiKeyHint: maskApiKeyForDisplay(record.apiKey),
      })
    }
    res.json({ credentials: items, activeCredentialId: getActiveCredentialId() })
  })

  /**
   * DELETE /api/llm/credentials/:id
   * 删除指定凭证
   */
  router.delete('/credentials/:id', (req: Request<{ id: string }>, res: Response) => {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ success: false, error: '无效的凭证 ID' })
      return
    }

    if (!deleteCredential(id)) {
      res.status(404).json({ success: false, error: `凭证 ID=${id} 不存在` })
      return
    }

    res.json({ success: true })
  })

  /**
   * POST /api/llm/credentials/:id/activate
   * 激活指定凭证（切换当前使用的模型，不触发连接测试）
   */
  router.post('/credentials/:id/activate', (req: Request<{ id: string }>, res: Response) => {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ success: false, error: '无效的凭证 ID' })
      return
    }

    const cred = getCredential(id)
    if (!cred) {
      res.status(404).json({ success: false, error: `凭证 ID=${id} 不存在` })
      return
    }

    try {
      wsServer.updateLLMConfig({
        provider: cred.provider,
        apiKey: cred.apiKey,
        baseURL: cred.baseURL || undefined,
        model: cred.model || undefined,
      })
      setActiveCredentialId(id)
      res.json({ success: true, model: cred.model, providerLabel: cred.providerLabel })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('激活凭证失败:', message)
      res.status(500).json({ success: false, error: `激活凭证失败: ${message}` })
    }
  })

  // 启动时自动激活凭证：优先使用持久化的 activeCredentialId，否则激活第一个
  const persistedActiveId = getActiveCredentialId()
  const allCreds = getAllCredentials()
  if (persistedActiveId !== null && allCreds.has(persistedActiveId)) {
    const record = allCreds.get(persistedActiveId)!
    try {
      wsServer.updateLLMConfig({
        provider: record.provider,
        apiKey: record.apiKey,
        baseURL: record.baseURL || undefined,
        model: record.model || undefined,
      })
      logger.info(`恢复激活凭证: ${record.providerLabel} / ${record.model}`)
    } catch {
      logger.warn('恢复激活凭证失败')
    }
  } else if (allCreds.size > 0) {
    const firstRecord = allCreds.values().next().value
    if (firstRecord) {
      try {
        wsServer.updateLLMConfig({
          provider: firstRecord.provider,
          apiKey: firstRecord.apiKey,
          baseURL: firstRecord.baseURL || undefined,
          model: firstRecord.model || undefined,
        })
        setActiveCredentialId(firstRecord.id)
        logger.info(`自动激活凭证: ${firstRecord.providerLabel} / ${firstRecord.model}`)
      } catch {
        logger.warn('自动激活凭证失败')
      }
    }
  }

  return router
}