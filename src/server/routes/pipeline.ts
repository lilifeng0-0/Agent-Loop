/**
 * REST API 路由 — Pipeline 管道配置
 *
 * 提供管道配置的读取与更新端点，将画布配置应用到 AgentLoop。
 *
 * 端点：
 * - GET  /api/pipeline/config          — 获取当前管道配置
 * - POST /api/pipeline/config          — 批量更新管道配置
 * - POST /api/pipeline/skill/:skillType/config — 更新单个 Skill 配置
 *
 * @module server/routes/pipeline
 */

import { Router } from 'express'
import type { AgentLoopService } from '../services/agent-loop-service.js'
import { createLogger } from '../../utils/logger.js'


const logger = createLogger('PipelineRoute')

// ===== 请求/响应类型 =====

/** 管道配置请求体 */
export interface PipelineConfigRequest {
  /** 管道执行顺序（Skill ID 列表） */
  pipelineOrder?: string[]
  /** 各 Skill 的配置 */
  skillConfigs?: Record<string, Record<string, unknown>>
  /** 禁用的 Skill */
  disabledSkills?: string[]
  /** 是否启用新管道 */
  enableNewPipeline?: boolean
}

/** 管道配置响应体 */
export interface PipelineConfigResponse {
  enableNewPipeline: boolean
  pipelineOrder: string[]
  skillConfigs: Record<string, Record<string, unknown>>
  disabledSkills: string[]
}

/** 单个 Skill 配置请求体 */
export interface SkillConfigRequest {
  config: Record<string, unknown>
}

// ===== 运行时管道状态 =====

/** 全局管道运行时状态（内存存储，后续可持久化） */
const pipelineState: PipelineConfigResponse = {
  enableNewPipeline: true,
  pipelineOrder: [
    'promptAssembly',
    'promptCache',
    'contextHygiene',
    'compress',
    'skillWorkflow',
    'systemPrompt',
    'entry',
    'behaviorInstitution',
    'llm',
    'blastRadiusPermission',
    'hookGovernance',
    'toolRuntimePipeline',
    'errorRecovery',
    'postProcess',
    'exit',
    'multiAgentOrchestration',
    'agentLifecycle',
    'mcpIntegration',
    'verificationAgent',
  ],
  skillConfigs: {},
  disabledSkills: [],
}

/** 创建 Pipeline 路由 */
export function createPipelineRouter(agentLoopService?: AgentLoopService): Router {
  const router = Router()

  /**
   * GET /api/pipeline/config
   * 获取当前管道配置
   */
  router.get('/config', (_req, res) => {
    res.json(pipelineState)
  })

  /**
   * POST /api/pipeline/config
   * 批量更新管道配置并应用到 AgentLoop
   */
  router.post('/config', (req, res) => {
    const body = req.body as PipelineConfigRequest

    // 1. 更新管道执行顺序
    if (body.pipelineOrder !== undefined) {
      pipelineState.pipelineOrder = body.pipelineOrder
    }

    // 2. 更新各 Skill 配置参数
    if (body.skillConfigs !== undefined) {
      for (const [skillId, config] of Object.entries(body.skillConfigs)) {
        pipelineState.skillConfigs[skillId] = {
          ...(pipelineState.skillConfigs[skillId] ?? {}),
          ...config,
        }
      }
    }

    // 3. 更新禁用列表
    if (body.disabledSkills !== undefined) {
      pipelineState.disabledSkills = body.disabledSkills
    }

    // 4. 更新是否启用新管道
    if (body.enableNewPipeline !== undefined) {
      pipelineState.enableNewPipeline = body.enableNewPipeline
    }

    // 5. 通知 AgentLoopService 应用配置（后续迭代可扩展）
    if (agentLoopService) {
      try {
        agentLoopService.applyPipelineConfig(pipelineState)
      } catch (error) {
        logger.warn('应用管道配置到 AgentLoop 失败:', error instanceof Error ? error.message : String(error))
      }
    }

    res.json(pipelineState)
  })

  /**
   * POST /api/pipeline/skill/:skillType/config
   * 更新单个 Skill 的配置
   */
  router.post('/skill/:skillType/config', (req, res) => {
    const { skillType } = req.params
    const { config } = req.body as SkillConfigRequest

    if (!config || typeof config !== 'object') {
      res.status(400).json({ error: '请求体必须包含 config 字段（对象类型）' })
      return
    }

    // 更新指定 Skill 的配置
    pipelineState.skillConfigs[skillType] = {
      ...(pipelineState.skillConfigs[skillType] ?? {}),
      ...config,
    }

    // 通知 AgentLoopService 应用配置
    if (agentLoopService) {
      try {
        agentLoopService.applyPipelineConfig(pipelineState)
      } catch (error) {
        logger.warn('应用 Skill 配置到 AgentLoop 失败:', error instanceof Error ? error.message : String(error))
      }
    }

    res.json({
      skillType,
      config: pipelineState.skillConfigs[skillType],
    })
  })

  return router
}