/**
 * REST API 路由 — Advisor 策略审查
 *
 * 提供 Advisor 配置查询/更新、手动触发审查、审查历史查询等 REST API。
 *
 * API 端点：
 * - GET  /api/advisor/config   — 获取 Advisor 配置
 * - PUT  /api/advisor/config   — 更新 Advisor 配置
 * - POST /api/advisor/review   — 手动触发审查
 * - GET  /api/advisor/history  — 获取审查历史
 *
 * @module server/routes/advisor
 */

import { Router } from 'express'
import type { AdvisorConfig, AdvisorTriggersConfig, AppConfig } from '../../config/loader.js'
import { getConfig, clearConfigCache } from '../../config/loader.js'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { AdvisorTriggerType, AdvisorAdvice } from '../../types/advisor.js'
import type { SkillRegistryImpl } from '../../skills/skill-registry.js'
import type { StrategySkill } from '../../types/skill.js'
import type { SkillContext, ExecutionLogger, ExecutionEvent } from '../../types/context.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('AdvisorRoute')

// ─── 请求/响应类型 ──────────────────────────────────────────

/** Advisor 配置响应 */
interface AdvisorConfigResponse {
  /** 是否启用 Advisor 审查功能 */
  enabled: boolean
  /** 审查使用的模型 */
  reviewerModel: string
  /** 各触发场景的启用配置 */
  triggers: AdvisorTriggersConfig
  /** 每个会话最大审查次数 */
  maxAdvicePerSession: number
  /** 审查调用超时时间（毫秒） */
  timeout: number
}

/** Advisor 配置更新请求 */
interface AdvisorConfigUpdateRequest {
  /** 是否启用 Advisor 审查功能 */
  enabled?: boolean
  /** 审查使用的模型 */
  reviewerModel?: string
  /** 各触发场景的启用配置 */
  triggers?: Partial<AdvisorTriggersConfig>
  /** 每个会话最大审查次数 */
  maxAdvicePerSession?: number
  /** 审查调用超时时间（毫秒） */
  timeout?: number
}

/** 手动审查请求 */
interface AdvisorReviewRequest {
  /** 触发场景类型 */
  triggerType: AdvisorTriggerType
  /** 可选的会话 ID */
  sessionId?: string
}

/** 审查历史条目 */
interface AdvisorHistoryEntry {
  /** 审查时间戳 */
  timestamp: number
  /** 触发场景 */
  triggerType: AdvisorTriggerType
  /** 审查建议 */
  advice: AdvisorAdvice
  /** 审查耗时（毫秒） */
  duration: number
}

/** 审查历史响应 */
interface AdvisorHistoryResponse {
  /** 审查历史条目列表 */
  entries: AdvisorHistoryEntry[]
  /** 总条目数 */
  total: number
}

// ─── 审查历史内存存储 ──────────────────────────────────────────

/** 审查历史最大条目数 */
const MAX_HISTORY_ENTRIES = 100

/** 内存中的审查历史 */
const reviewHistory: AdvisorHistoryEntry[] = []

/**
 * 添加审查历史条目
 *
 * 超过最大条目数时移除最早的条目。
 *
 * @param entry - 审查历史条目
 */
function addHistoryEntry(entry: AdvisorHistoryEntry): void {
  reviewHistory.push(entry)
  if (reviewHistory.length > MAX_HISTORY_ENTRIES) {
    reviewHistory.shift()
  }
}

// ─── 配置写入互斥锁 ──────────────────────────────────────────

/** 写入互斥锁：确保同一时间只有一个配置写入操作 */
let writeLock: Promise<void> = Promise.resolve()

/**
 * 串行化配置写入操作
 *
 * 使用 Promise 链实现简单的互斥锁：
 * 每个写入操作等待前一个完成后再执行，
 * 确保读-改-写操作的原子性。
 *
 * Node.js 虽然是单线程的，但 Express 路由的 async 处理意味着
 * 两个并发请求的 read-modify-write 操作可以交错执行。
 * 此锁确保同一时间只有一个配置写入操作在执行，
 * 从根因上消除竞态条件。
 *
 * @param writeFn - 实际的写入操作函数
 * @returns 写入操作的结果
 */
async function serializedConfigWrite<T>(writeFn: () => Promise<T>): Promise<T> {
  // 保存当前锁的引用，创建新的锁 Promise
  const previousLock = writeLock
  let resolveLock: () => void
  writeLock = new Promise<void>(resolve => { resolveLock = resolve })

  try {
    // 等待前一个写入完成
    await previousLock
    // 执行当前写入
    return await writeFn()
  } finally {
    // 无论成功或失败，都释放锁
    resolveLock!()
  }
}

// ─── 配置操作错误类型 ──────────────────────────────────────────

/** 配置验证错误（客户端错误，4xx） */
class ConfigValidationError extends Error {
  /** HTTP 状态码 */
  readonly statusCode: number

  constructor(message: string, statusCode = 400) {
    super(message)
    this.name = 'ConfigValidationError'
    this.statusCode = statusCode
  }
}

/** 配置写入错误（服务端错误，5xx） */
class ConfigWriteError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'ConfigWriteError'
    if (cause instanceof Error) {
      this.cause = cause
    }
  }
}

// ─── 路由依赖项 ──────────────────────────────────────────

/** Advisor 路由依赖项 */
export interface AdvisorRouterDeps {
  /** Skill 注册表实例（可选，用于手动触发审查） */
  skillRegistry?: SkillRegistryImpl
}

// ─── 路由创建 ──────────────────────────────────────────

/**
 * 创建 Advisor 策略审查路由
 *
 * @param deps - 路由依赖项
 * @returns Express Router
 */
export function createAdvisorRouter(deps: AdvisorRouterDeps): Router {
  const router = Router()
  const { skillRegistry } = deps

  // ─── GET /api/advisor/config — 获取 Advisor 配置 ──────────────────

  router.get('/config', (_req, res) => {
    try {
      const config = getConfig().advisor
      const response: AdvisorConfigResponse = {
        enabled: config.enabled,
        reviewerModel: config.reviewerModel,
        triggers: config.triggers,
        maxAdvicePerSession: config.maxAdvicePerSession,
        timeout: config.timeout,
      }
      res.json(response)
    } catch (error) {
      logger.error('获取 Advisor 配置失败:', error)
      res.status(500).json({
        error: `获取 Advisor 配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── PUT /api/advisor/config — 更新 Advisor 配置 ──────────────────

  router.put('/config', async (req, res) => {
    try {
      const update = req.body as AdvisorConfigUpdateRequest

      // 使用互斥锁串行化整个 read-modify-write 操作，
      // 防止并发请求交错执行导致后一个写入覆盖前一个的更新
      const mergedConfig = await serializedConfigWrite(async () => {
        // 读取当前配置（在锁内读取，确保基于最新状态）
        const currentConfig = getConfig().advisor

        // 合并更新：仅覆盖提供的字段
        const merged: AdvisorConfig = {
          enabled: update.enabled ?? currentConfig.enabled,
          reviewerModel: update.reviewerModel ?? currentConfig.reviewerModel,
          triggers: {
            preCommit: update.triggers?.preCommit ?? currentConfig.triggers.preCommit,
            preComplete: update.triggers?.preComplete ?? currentConfig.triggers.preComplete,
            onError: update.triggers?.onError ?? currentConfig.triggers.onError,
            onApproachChange: update.triggers?.onApproachChange ?? currentConfig.triggers.onApproachChange,
            onToolFailure: update.triggers?.onToolFailure ?? currentConfig.triggers.onToolFailure,
            onUserDissatisfaction: update.triggers?.onUserDissatisfaction ?? currentConfig.triggers.onUserDissatisfaction,
          },
          maxAdvicePerSession: update.maxAdvicePerSession ?? currentConfig.maxAdvicePerSession,
          timeout: update.timeout ?? currentConfig.timeout,
        }

        // 验证字段值
        if (typeof merged.enabled !== 'boolean') {
          throw new ConfigValidationError('enabled 必须为布尔值')
        }
        if (typeof merged.reviewerModel !== 'string' || merged.reviewerModel.length === 0) {
          throw new ConfigValidationError('reviewerModel 必须为非空字符串')
        }
        if (typeof merged.maxAdvicePerSession !== 'number' || merged.maxAdvicePerSession < 0) {
          throw new ConfigValidationError('maxAdvicePerSession 必须为非负整数')
        }
        if (typeof merged.timeout !== 'number' || merged.timeout < 0) {
          throw new ConfigValidationError('timeout 必须为非负整数')
        }

        // 写入配置文件并清除缓存
        try {
          const configPath = path.resolve(process.cwd(), 'config.json')
          const rawConfig = fs.readFileSync(configPath, 'utf-8')
          const fullConfig = JSON.parse(rawConfig) as Record<string, unknown>
          fullConfig['advisor'] = merged
          fs.writeFileSync(configPath, JSON.stringify(fullConfig, null, 2), 'utf-8')
          // 清除缓存，使下次 getConfig() 调用时重新加载
          clearConfigCache()
        } catch (writeError) {
          throw new ConfigWriteError(
            `写入配置失败: ${writeError instanceof Error ? writeError.message : String(writeError)}`,
            writeError,
          )
        }

        return merged
      })

      const response: AdvisorConfigResponse = {
        enabled: mergedConfig.enabled,
        reviewerModel: mergedConfig.reviewerModel,
        triggers: mergedConfig.triggers,
        maxAdvicePerSession: mergedConfig.maxAdvicePerSession,
        timeout: mergedConfig.timeout,
      }

      res.json(response)
    } catch (error) {
      // 处理验证错误（客户端错误，4xx）
      if (error instanceof ConfigValidationError) {
        res.status(error.statusCode).json({ error: error.message })
        return
      }
      // 处理写入错误（服务端错误，5xx）
      if (error instanceof ConfigWriteError) {
        logger.error('写入 Advisor 配置失败:', error.cause ?? error)
        res.status(500).json({ error: error.message })
        return
      }
      // 处理其他未知错误
      logger.error('更新 Advisor 配置失败:', error)
      res.status(500).json({
        error: `更新 Advisor 配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/advisor/review — 手动触发审查 ──────────────────

  router.post('/review', async (req, res) => {
    try {
      const { triggerType, sessionId } = req.body as AdvisorReviewRequest

      // 验证触发场景类型
      const validTriggerTypes: AdvisorTriggerType[] = [
        'preCommit',
        'preComplete',
        'onError',
        'onApproachChange',
        'onToolFailure',
        'onUserDissatisfaction',
      ]
      if (!triggerType || !validTriggerTypes.includes(triggerType)) {
        res.status(400).json({
          error: `无效的触发场景类型: ${String(triggerType)}`,
          validTriggerTypes,
        })
        return
      }

      // 检查 Advisor 是否启用
      const config = getConfig().advisor
      if (!config.enabled) {
        res.status(400).json({ error: 'Advisor 审查功能未启用' })
        return
      }

      // 检查该触发场景是否启用
      const triggerConfigKey = triggerType as keyof AdvisorTriggersConfig
      if (!config.triggers[triggerConfigKey]) {
        res.status(400).json({
          error: `触发场景 ${triggerType} 未启用`,
          triggerType,
        })
        return
      }

      // 尝试从 Skill 注册表获取 Advisor Skill 并执行审查
      if (!skillRegistry) {
        res.status(501).json({ error: 'Skill 注册表未初始化，无法触发审查' })
        return
      }

      const advisorEntry = skillRegistry.listEntries().get('advisor-review')
      if (!advisorEntry || advisorEntry.disabled) {
        res.status(404).json({ error: 'Advisor Skill 未注册或已禁用' })
        return
      }

      const advisorSkill = advisorEntry.skill as StrategySkill
      const startTime = Date.now()

      // 构建最小化的 SkillContext 用于手动触发
      const noopLogger: ExecutionLogger = {
        log(_event: ExecutionEvent): void { /* 手动触发审查时无需记录事件 */ },
        getEvents(): ExecutionEvent[] { return [] },
      }

      const context: SkillContext = {
        messages: [],
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        modelConfig: { model: config.reviewerModel, maxTokens: 1024 },
        tools: [],
        workingDirectory: process.cwd(),
        sessionId: sessionId ?? 'manual-review',
        turnIndex: 0,
        logger: noopLogger,
        params: { triggerType },
      }

      const result = await advisorSkill.execute(context)
      const duration = Date.now() - startTime

      if (result.success && result.output) {
        const advice = result.output as AdvisorAdvice

        // 记录审查历史
        addHistoryEntry({
          timestamp: Date.now(),
          triggerType,
          advice,
          duration,
        })

        res.json({
          success: true,
          advice,
          duration,
          triggerType,
        })
      } else {
        res.status(500).json({
          success: false,
          error: result.error?.message ?? '审查执行失败',
          duration,
        })
      }
    } catch (error) {
      logger.error('手动触发 Advisor 审查失败:', error)
      res.status(500).json({
        error: `审查执行失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/advisor/history — 获取审查历史 ──────────────────

  router.get('/history', (_req, res) => {
    try {
      const response: AdvisorHistoryResponse = {
        entries: [...reviewHistory],
        total: reviewHistory.length,
      }
      res.json(response)
    } catch (error) {
      logger.error('获取 Advisor 审查历史失败:', error)
      res.status(500).json({
        error: `获取审查历史失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}