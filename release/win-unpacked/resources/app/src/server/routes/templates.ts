/**
 * REST API 路由 — 模板生成
 *
 * 提供基于 LLM 的智能模板生成 REST API。
 * 支持多轮澄清对话，LLM 可主动提问以明确用户需求，最终生成工作流模板。
 *
 * 端点：
 * - POST /api/templates/generate — 生成模板（支持多轮对话）
 * - POST /api/templates/optimize-input — 优化用户输入
 *
 * 当 LLM 未配置时返回 503 Service Unavailable。
 *
 * @module server/routes/templates
 */

import { Router } from 'express'
import type { Request, Response } from 'express'
import type {
  TemplateGenerateRequest,
  TemplateGenerateResponse,
} from '../services/template-generator.js'
import { TemplateGenerator } from '../services/template-generator.js'
import type { LLMClient } from '../../engine/llm/types.js'
import type { SkillRegistryImpl } from '../../skills/skill-registry.js'
import { DEFAULT_MODEL } from '../../config/index.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('TemplatesRoute')

// ===== 依赖注入类型 =====

/** 模板路由依赖项 */
export interface TemplatesRouterDeps {
  /** TemplateGenerator 实例（可选，LLM 未配置时为 undefined，返回 503） */
  templateGenerator?: TemplateGenerator
  /** 动态获取当前 LLM 客户端（用于 templateGenerator 未创建时的回退） */
  getLLMClient?: () => LLMClient | undefined
  /** 动态获取当前 LLM 模型名称（用于动态创建 TemplateGenerator） */
  getModelName?: () => string
  /** Skill 注册表（用于动态创建 TemplateGenerator） */
  skillRegistry: SkillRegistryImpl
  /** 工作目录（用于动态创建 TemplateGenerator） */
  workingDirectory: string
}

// ===== 路由工厂 =====

/**
 * 创建模板生成路由
 *
 * 工厂函数，与项目其他路由模式一致，通过依赖注入接收 TemplateGenerator 实例。
 * 当 templateGenerator 为 undefined 时（LLM 未配置），所有端点返回 503。
 *
 * @param deps - 路由依赖项
 * @returns Express Router 实例
 */
export function createTemplatesRouter(deps: TemplatesRouterDeps): Router {
  const router = Router()
  const { templateGenerator, getLLMClient, getModelName, skillRegistry, workingDirectory } = deps

  // ─── POST /api/templates/generate — 生成模板 ──────────────

  /**
   * 生成模板
   *
   * 请求体：
   * - message: string — 用户消息（描述需求或回答澄清问题）
   * - sessionId?: string — 会话 ID（续接已有会话时传入）
   *
   * 响应体：
   * - type: 'question' | 'template' | 'error'
   * - sessionId: string — 会话 ID（前端需保存用于后续对话）
   * - question?: string — 澄清问题（type=question 时）
   * - template?: WorkflowTemplateOutput — 生成的模板（type=template 时）
   * - validation?: TemplateValidationResult — 校验结果（type=template 时）
   */
  router.post('/generate', async (req: Request, res: Response) => {
    try {
      // 始终动态创建 TemplateGenerator（确保使用当前 LLM 客户端和模型名）
      let generator: TemplateGenerator | undefined
      let usedProvider = 'unknown'
      let usedModel = DEFAULT_MODEL
      const llmClient = getLLMClient?.()
      if (llmClient) {
        const modelName = getModelName?.()
        usedProvider = llmClient.constructor.name === 'OpenAIClient' ? 'openai' : 'anthropic'
        usedModel = modelName ?? DEFAULT_MODEL
        generator = new TemplateGenerator(llmClient, skillRegistry, workingDirectory, modelName)
        logger.info(`动态创建 TemplateGenerator 用于模板生成 (provider: ${usedProvider}, model: ${usedModel})`)
      } else {
        logger.warn('getLLMClient() 返回 undefined，回退到预创建的 templateGenerator')
      }

      // 回退：如果动态获取失败，尝试使用预创建的 templateGenerator
      if (!generator) {
        generator = templateGenerator
        if (generator) {
          usedProvider = 'pre-created (可能过时)'
        }
      }

      // LLM 未配置时返回 503
      if (!generator) {
        res.status(503).json({
          error: '模板生成功能不可用：LLM 未配置，请先在设置中配置 LLM Provider 和 API Key',
        })
        return
      }

      const body = req.body as TemplateGenerateRequest

      // 参数校验：message 必填
      if (!body.message || typeof body.message !== 'string' || body.message.trim().length === 0) {
        res.status(400).json({
          error: '缺少必要参数：message 为必填项且不能为空',
        })
        return
      }

      // 参数校验：sessionId 可选，但如果传入必须为字符串
      if (body.sessionId !== undefined && typeof body.sessionId !== 'string') {
        res.status(400).json({
          error: '参数类型错误：sessionId 必须为字符串',
        })
        return
      }

      // 调用 TemplateGenerator 生成响应
      const result: TemplateGenerateResponse = await generator.generate({
        message: body.message.trim(),
        sessionId: body.sessionId?.trim() || undefined,
      })

      // 根据响应类型返回不同的 HTTP 状态码
      if (result.type === 'error') {
        // 业务逻辑错误，附加 LLM 调试信息
        const enrichedResult = {
          ...result,
          question: `${result.question} [调试: provider=${usedProvider}, model=${usedModel}]`,
        }
        res.json(enrichedResult)
        return
      }

      res.json(result)

      // 如果是动态创建的，用完释放（避免 cleanup timer 泄漏）
      if (!templateGenerator && generator) {
        generator.dispose()
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error('模板生成请求处理失败:', message)
      res.status(500).json({
        error: `模板生成请求处理失败: ${message}`,
      })
    }
  })

  // ─── POST /api/templates/optimize-input — 优化用户输入 ──────

  /**
   * 优化用户输入
   *
   * 请求体：
   * - message: string — 用户原始输入
   *
   * 响应体：
   * - optimized: string — 优化后的文本
   */
  router.post('/optimize-input', async (req: Request, res: Response) => {
    try {
      const { message } = req.body as { message?: string }

      if (!message || typeof message !== 'string' || message.trim().length === 0) {
        res.status(400).json({
          error: '缺少必要参数：message 为必填项且不能为空',
        })
        return
      }

      // 始终动态创建 TemplateGenerator（确保使用当前 LLM 客户端和模型名）
      // 不使用预创建的 templateGenerator，因为它的 modelName 可能在启动时
      // 回退到 DEFAULT_MODEL，而用户后续通过前端切换了模型
      let generator: TemplateGenerator | undefined
      const llmClient = getLLMClient?.()
      if (llmClient) {
        const modelName = getModelName?.()
        generator = new TemplateGenerator(llmClient, skillRegistry, workingDirectory, modelName)
        logger.info(`动态创建 TemplateGenerator 用于输入优化 (model: ${modelName ?? DEFAULT_MODEL})`)
      }

      // 回退：如果动态获取失败，尝试使用预创建的 templateGenerator
      if (!generator) {
        generator = templateGenerator
      }

      if (!generator) {
        res.status(503).json({
          error: '输入优化功能不可用：LLM 未配置，请先在设置中配置 LLM Provider 和 API Key',
        })
        return
      }

      const result = await generator.optimizeInput(message.trim())
      if (result.unchanged) {
        logger.info('输入优化未生效: LLM 返回空内容或与原始输入相同')
        res.json({ optimized: '', unchanged: true })
      } else {
        logger.info(`输入优化成功: ${result.optimized.length} 字符`)
        res.json({ optimized: result.optimized })
      }

      // 如果是动态创建的，用完释放（避免 cleanup timer 泄漏）
      if (!templateGenerator && generator) {
        generator.dispose()
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      logger.error('输入优化失败:', msg)
      res.status(500).json({
        error: `输入优化失败: ${msg}`,
      })
    }
  })

  return router
}