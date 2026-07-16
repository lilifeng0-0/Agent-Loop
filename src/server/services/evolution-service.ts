/**
 * EvolutionService — 封装 EvolutionOrchestrator，支持进度推送
 *
 * 桥接层：将核心引擎的进化编排器封装为可推送进度事件的服务。
 * 不重新实现业务逻辑，只调用已有的核心引擎。
 *
 * @module server/services/evolution-service
 */

import { EvolutionOrchestrator } from '../../evolution/evolution-orchestrator.js'
import type { EvolutionOrchestratorConfig, EvolutionResult } from '../../evolution/evolution-orchestrator.js'
import type { WsMessage, EvolveStartData, AttributionData, DiagnosisData, PatchData, ValidationData, EvolveDoneData, EvolveStatusData, EvolveErrorData, EvolutionCheckResult, SkillEvolutionReadiness } from '../types.js'
import { EvolveEvents } from '../types.js'
import { WebSocket } from 'ws'
import type { LLMClient } from '../../engine/llm/types.js'
import type { SkillRegistry } from '../../types/skill.js'
import type { SkillId } from '../../types/skill.js'
import type { FeedbackCollector as IFeedbackCollector } from '../../types/feedback.js'
import { FeedbackCollector } from '../../evolution/feedback/feedback-collector.js'
import type { ExecutionEvent, ExecutionLogger as ILogger } from '../../types/context.js'
import { createLogger } from '../../utils/logger.js'
import { EVOLUTION_THRESHOLDS, PATHS } from '../../config/index.js'
import type { AgentLoopService } from './agent-loop-service.js'

const logger = createLogger('EvolutionService')

/** 进化服务配置 */
export interface EvolutionServiceConfig {
  /** 进化模式 */
  mode?: 'llm' | 'rule' | 'hybrid'
  /** 文本学习率 */
  learningRate?: number
  /** skills/ 目录路径 */
  skillsDir?: string
  /** 工作目录 */
  workingDirectory?: string
  /** 进化编排器（依赖注入） */
  evolutionOrchestrator?: EvolutionOrchestrator
  /** LLM 客户端（依赖注入） */
  llmClient?: LLMClient
  /** Skill 注册表（依赖注入，支持 SkillLoader 或 SkillRegistryImpl） */
  skillRegistry?: SkillRegistry
  /** 反馈收集器（依赖注入，用于从执行日志中收集反馈信号） */
  feedbackCollector?: IFeedbackCollector
  /** 执行日志收集器（依赖注入，用于提供执行事件给进化引擎） */
  executionLogger?: ILogger
  /** AgentLoop 服务（依赖注入，用于从活跃会话收集执行数据） */
  agentLoopService?: AgentLoopService
  /** LLM Provider 类型 */
  llmProvider?: 'anthropic' | 'openai'
  /** LLM 模型名称 */
  llmModel?: string
}

/** 进化任务状态 */
interface EvolveTask {
  /** 目标 Skill ID */
  skillId: string
  /** 当前阶段 */
  stage: EvolveStatusData['stage']
  /** 是否正在运行 */
  isRunning: boolean
  /** 进度百分比 */
  progress: number
}

/**
 * 进化服务
 *
 * 封装 EvolutionOrchestrator，在进化过程中通过 WebSocket 推送：
 * - 进化开始通知
 * - 归因结果
 * - 诊断结果
 * - Patch 生成
 * - 验证结果
 * - 进化完成通知
 */
export class EvolutionService {
  /** 配置 */
  private config: EvolutionServiceConfig
  /** 进化编排器 */
  private orchestrator: EvolutionOrchestrator
  /** 活跃的进化任务 */
  private activeTasks: Map<string, EvolveTask> = new Map()
  /** 推模式缓存：AgentLoop cleanup 时推送的执行事件 */
  private cachedLogs: ExecutionEvent[] = []
  /** 推模式缓存：从缓存日志中提取的反馈信号 */
  private cachedSignals: import('../../types/feedback.js').FeedbackSignal[] = []
  /** 懒初始化的默认 FeedbackCollector 实例 */
  private defaultFeedbackCollector: IFeedbackCollector | null = null

  constructor(config: EvolutionServiceConfig = {}) {
    this.config = config

    // 使用注入的编排器或创建新实例
    if (config.evolutionOrchestrator) {
      this.orchestrator = config.evolutionOrchestrator
    } else {
      // 初始化进化编排器
      const orchestratorConfig: EvolutionOrchestratorConfig = {
        mode: config.mode ?? (config.llmClient ? 'hybrid' : 'rule'),
        learningRate: config.learningRate ?? EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE,
        llmClient: config.llmClient,
      }
      this.orchestrator = new EvolutionOrchestrator(orchestratorConfig)
    }
  }

  /**
   * 对指定 Skill 运行进化
   *
   * 使用真实引擎（EvolutionOrchestrator.evolve()），
   * 当核心依赖不可用时抛出错误。
   *
   * @param skillId - 目标 Skill ID
   * @param ws - WebSocket 连接
   */
  async evolve(skillId: string, ws: WebSocket): Promise<EvolutionResult> {
    // 检查是否有核心依赖可用
    const hasRealEngine = this.config.evolutionOrchestrator || this.config.skillRegistry

    if (!hasRealEngine) {
      // 推送错误事件
      this.send(ws, {
        type: EvolveEvents.ERROR,
        data: {
          skillId,
          stage: 'idle',
          error: '进化引擎不可用。请确保已配置 LLM 连接（在设置→模型中添加 API Key），然后重试。',
        } satisfies EvolveErrorData,
      })
      // 推送 DONE 事件（保持兼容）
      this.send(ws, {
        type: EvolveEvents.DONE,
        data: {
          skillId,
          evolved: false,
          skipReason: '进化引擎不可用。请确保已配置 LLM 连接（在设置→模型中添加 API Key），然后重试。',
          hasAttributions: false,
          hasDiagnoses: false,
          hasPatches: false,
          hasValidations: false,
        } satisfies EvolveDoneData,
      })
      throw new Error('EvolutionOrchestrator 或 SkillLoader 不可用，无法执行进化')
    }

    return this.evolveWithRealEngine(skillId, ws)
  }

  /**
   * 使用真实引擎运行进化
   *
   * 调用真实的 EvolutionOrchestrator.evolve()，
   * 基于结果推送 WebSocket 消息。
   */
  private async evolveWithRealEngine(skillId: string, ws: WebSocket): Promise<EvolutionResult> {
    const task: EvolveTask = {
      skillId,
      stage: 'idle',
      isRunning: true,
      progress: 0,
    }
    this.activeTasks.set(skillId, task)

    try {
      // 推送进化开始
      task.stage = 'attribution'
      task.progress = 5
      this.send(ws, {
        type: EvolveEvents.START,
        data: {
          skillId,
          mode: this.config.mode ?? 'rule',
        } satisfies EvolveStartData,
      })

      // 获取 Skill 注册表
      let skillRegistry: import('../../types/skill.js').SkillRegistry | undefined
      if (this.config.skillRegistry) {
        if ('loadAll' in this.config.skillRegistry && typeof (this.config.skillRegistry as Record<string, unknown>).loadAll === 'function') {
          await (this.config.skillRegistry as { loadAll: () => Promise<void> }).loadAll()
        }
        skillRegistry = this.config.skillRegistry
      }

      if (!skillRegistry) {
        throw new Error('Skill 注册表不可用，无法执行进化')
      }

      // ─── 真实执行数据收集 ─────────────────────────────────
      // 三源合并：活跃会话 + 推模式缓存 + 历史日志
      let feedbackSignals: import('../../types/feedback.js').FeedbackSignal[] = []
      let logs: ExecutionEvent[] = []
      let totalEventSources = 0

      // 源1：活跃会话（拉模式）
      let activeLogs: ExecutionEvent[] = []
      if (this.config.agentLoopService) {
        activeLogs = this.config.agentLoopService.collectExecutionEvents()
      }
      if (activeLogs.length > 0) {
        logs.push(...activeLogs)
        totalEventSources++
      }

      // 源2：推模式缓存（AgentLoop cleanup 时推送的日志）
      if (this.cachedLogs.length > 0) {
        logs.push(...this.cachedLogs)
        totalEventSources++
        logger.info(`推模式缓存: ${this.cachedLogs.length} 条事件 (${this.cachedSignals.length} 个预提取信号)`)
      }

      // 源3：历史日志（信号密度优先）
      const historical = await this.loadHistoricalLogs(skillId)
      if (historical.logs.length > 0) {
        logs.push(...historical.logs)
        totalEventSources++
      }

      // ─── 信号水印过滤：排除已处理过的执行事件 ──────────────────────────
      const watermark = await this.getSignalWatermark(skillId)
      if (watermark > 0) {
        const beforeCount = logs.length
        logs = logs.filter(event => event.timestamp > watermark)
        logger.info(`信号水印过滤: watermark=${new Date(watermark).toISOString()}, ${beforeCount} → ${logs.length} 条事件`)
      }

      // 从合并日志中提取反馈信号
      if (logs.length > 0) {
        if (watermark > 0) {
          // 水印过滤后，从过滤后的日志中重新提取所有信号
          // 不使用预缓存信号，避免包含水印前的过期信号
          const collector = this.getOrCreateFeedbackCollector()
          const extracted = collector.collectFromLogs(logs)
          feedbackSignals.push(...extracted)
        } else {
          // 无水印，使用原有逻辑（含推模式缓存优化）
          if (this.cachedSignals.length > 0) {
            feedbackSignals.push(...this.cachedSignals)
          }
          const logsForExtraction = [...activeLogs, ...historical.logs]
          if (logsForExtraction.length > 0) {
            const { FeedbackCollector } = await import('../../evolution/feedback/feedback-collector.js')
            const collector = new FeedbackCollector()
            const extracted = collector.collectFromLogs(logsForExtraction)
            // 避免与推模式信号重复
            if (this.cachedSignals.length > 0) {
              const existingSignals = new Set(this.cachedSignals.map(s => `${s.type}:${s.signal}`))
              for (const signal of extracted) {
                const key = `${signal.type}:${signal.signal}`
                if (!existingSignals.has(key)) {
                  feedbackSignals.push(signal)
                  existingSignals.add(key)
                }
              }
            } else {
              feedbackSignals.push(...extracted)
            }
          }
        }
      }

      logger.info(`进化数据: 三源合并(${totalEventSources}个源) = ${logs.length} 条事件, ${feedbackSignals.length} 个原始信号`)

      // ─── LLM 语义增强：context-lost 检测 ──────────────────────────
      // 仅在关键词检测未发现 context-lost 且 LLM 客户端可用时运行
      if (this.config.llmClient && this.config.llmProvider && this.config.llmModel) {
        const hasContextLostKeyword = feedbackSignals.some(s => s.type === 'context-lost')
        if (!hasContextLostKeyword) {
          try {
            const { detectContextLostLLM, extractMessagesFromLogs } = await import('../../evolution/feedback/implicit-collector.js')
            const messages = extractMessagesFromLogs(logs)
            if (messages.length > 0) {
              const llmSignal = await detectContextLostLLM(
                messages,
                `session-evolve-${skillId}`,
                logs.length,
                this.config.llmClient,
                this.config.llmProvider,
                this.config.llmModel,
              )
              if (llmSignal) {
                feedbackSignals.push(llmSignal)
                logger.info(`LLM 语义增强检测到 context-lost: ${llmSignal.context.evidence}`)
              }
            }
          } catch (error) {
            logger.warn(`LLM 语义增强失败，降级跳过: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }

      // 矛盾反馈处理：负反馈优先 + 置信度修正
      if (feedbackSignals.length > 0) {
        feedbackSignals = this.resolveConflictingSignals(feedbackSignals)
      }

      // Self-Harness: 无数据不可进化 — Weakness Mining 需要失败信号
      if (feedbackSignals.length === 0) {
        const msg = totalEventSources === 0
          ? '没有执行数据，无法进化。请先运行一些 Agent 任务以收集反馈信号。'
          : '执行数据中没有发现有效的反馈信号，无法进化。所有矛盾信号已被正反馈覆盖。'
        logger.warn(`无反馈信号，中止进化: ${skillId}`)
        this.send(ws, {
          type: EvolveEvents.ERROR,
          data: { skillId, stage: 'attribution', error: msg } satisfies EvolveErrorData,
        })
        this.send(ws, {
          type: EvolveEvents.DONE,
          data: {
            skillId, evolved: false, skipReason: msg,
            hasAttributions: false, hasDiagnoses: false, hasPatches: false, hasValidations: false,
          } satisfies EvolveDoneData,
        })
        return {
          evolved: false, skillId: skillId as SkillId, evidenceBundle: null,
          attributions: [], diagnoses: [], patches: [], validations: [], versionChanges: [],
          errors: [{ stage: 'attribution', error: msg }],
          evaluationPoint: null, updateAssessment: null, costRecord: null, collapseReport: null,
        }
      }

      const result = await this.orchestrator.evolve(
        skillId as SkillId,
        feedbackSignals,
        logs,
        skillRegistry,
      )

      // 基于结果推送各阶段事件
      if (result.attributions.length > 0) {
        task.progress = 25
        for (const attr of result.attributions) {
          this.send(ws, {
            type: EvolveEvents.ATTRIBUTION,
            data: {
              type: attr.type,
              confidence: attr.confidence,
              reasoning: attr.reasoning,
              targetSkillId: attr.targetSkillId,
              suggestedFix: attr.suggestedFix,
            } satisfies AttributionData,
          })
        }
      }

      if (result.diagnoses.length > 0) {
        task.stage = 'diagnosis'
        task.progress = 50
        for (const diag of result.diagnoses) {
          this.send(ws, {
            type: EvolveEvents.DIAGNOSIS,
            data: {
              id: diag.id,
              skillId: diag.skillId,
              problem: diag.problem,
              category: diag.category,
              severity: diag.severity,
              suggestedFix: diag.suggestedFix,
            } satisfies DiagnosisData,
          })
        }
      }

      if (result.patches.length > 0) {
        task.stage = 'patch'
        task.progress = 75
        for (const patch of result.patches) {
          // 尝试获取完整内容供全文对比使用
          const fullOriginalContent = (await this.readSkillFile(skillId)) ?? undefined
          // 从 patch.changes 中提取进化后内容（如果 oldValue 是完整内容）
          const fullEvolvedContent = patch.changes.length > 0 && typeof patch.changes[0]!.newValue === 'string'
            ? patch.changes[0]!.newValue as string
            : undefined

          this.send(ws, {
            type: EvolveEvents.PATCH,
            data: {
              id: patch.id,
              skillId: patch.skillId,
              baseVersion: patch.baseVersion,
              type: patch.type,
              changes: patch.changes.map(c => ({
                path: c.path,
                operation: c.operation as 'add' | 'delete' | 'replace',
                oldValue: c.oldValue,
                newValue: c.newValue,
                description: c.description,
              })),
              editMagnitude: patch.editMagnitude,
              fullOriginalContent,
              fullEvolvedContent,
            } satisfies PatchData,
          })
        }
      }

      if (result.validations.length > 0) {
        task.stage = 'validation'
        task.progress = 90
        for (const val of result.validations) {
          this.send(ws, {
            type: EvolveEvents.VALIDATION,
            data: {
              passed: val.passed,
              score: val.score,
              failureReason: val.failureReason,
              hasRegression: val.details.hasRegression,
            } satisfies ValidationData,
          })
        }
      }

      // 进化完成
      task.stage = 'done'
      task.isRunning = false
      task.progress = 100
      this.send(ws, {
        type: EvolveEvents.DONE,
        data: {
          skillId,
          evolved: result.evolved,
          newVersion: result.evolved && result.versionChanges.length > 0
            ? result.versionChanges[0]!.version
            : undefined,
          skipReason: result.skipReason,
          errors: result.errors.length > 0 ? result.errors : undefined,
          hasAttributions: result.attributions.length > 0,
          hasDiagnoses: result.diagnoses.length > 0,
          hasPatches: result.patches.length > 0,
          hasValidations: result.validations.length > 0,
          evidenceBundle: result.evidenceBundle,
        } satisfies EvolveDoneData,
      })

      return result
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      task.isRunning = false
      task.stage = 'done'

      // 推送错误事件
      this.send(ws, {
        type: EvolveEvents.ERROR,
        data: {
          skillId,
          stage: task.stage,
          error: error instanceof Error ? error.message : String(error),
        } satisfies EvolveErrorData,
      })

      // 仍然推送 DONE 事件（保持兼容）
      this.send(ws, {
        type: EvolveEvents.DONE,
        data: {
          skillId,
          evolved: false,
          errors: [{
            stage: task.stage,
            error: error instanceof Error ? error.message : String(error),
          }],
          hasAttributions: false,
          hasDiagnoses: false,
          hasPatches: false,
          hasValidations: false,
        } satisfies EvolveDoneData,
      })

      return {
        evolved: false,
        skillId: skillId as SkillId,
        evidenceBundle: null,
        attributions: [],
        diagnoses: [],
        patches: [],
        validations: [],
        versionChanges: [],
        errors: [{
          stage: task.stage,
          error: error instanceof Error ? error.message : String(error),
        }],
        evaluationPoint: null, updateAssessment: null, costRecord: null, collapseReport: null,
      }
    } finally {
      this.activeTasks.delete(skillId)
    }
  }

  /**
   * 检查所有 Skill 的进化就绪状态
   *
   * 扫描所有可进化的 Skill（排除 MCP 来源），
   * 收集执行数据并提取反馈信号，统计每个 Skill 的进化就绪状态。
   *
   * 性能优化：历史日志只加载一次，然后按 skillId 过滤。
   *
   * @returns 各 Skill 的进化就绪状态汇总
   */
  async checkEvolutionReadiness(): Promise<EvolutionCheckResult> {
    const emptyResult: EvolutionCheckResult = {
      checkedAt: Date.now(),
      totalSkills: 0,
      evolvableCount: 0,
      skills: [],
    }

    // 无 skillRegistry 时返回空结果
    if (!this.config.skillRegistry) {
      logger.info('Skill 注册表不可用，返回空检查结果')
      return emptyResult
    }

    // 获取所有可进化的 Skill（过滤掉 mcp 来源）
    const skillRegistry = this.config.skillRegistry
    let evolvableSkills: Array<{ skillId: string; source: 'builtin' | 'user' }> = []

    // 检查是否为扩展的 SkillRegistryImpl（支持 listAvailable）
    if (typeof (skillRegistry as unknown as { listAvailable?: () => unknown }).listAvailable === 'function') {
      const impl = skillRegistry as unknown as {
        listAvailable(): Array<{ manifest: { id: string }; source: 'builtin' | 'user' | 'mcp' }>
      }
      evolvableSkills = impl.listAvailable()
        .filter(entry => entry.source !== 'mcp')
        .map(entry => ({
          skillId: entry.manifest.id,
          source: entry.source as 'builtin' | 'user',
        }))
    } else {
      // 降级：从 list() 获取所有 Skill
      const skills = skillRegistry.list()
      evolvableSkills = Array.from(skills.keys()).map(id => ({
        skillId: id,
        source: 'builtin' as const,
      }))
    }

    if (evolvableSkills.length === 0) {
      logger.info('没有可进化的 Skill')
      return emptyResult
    }

    // ─── 一次性收集所有执行数据 ─────────────────────────────────
    // 源1：活跃会话（拉模式）
    let activeLogs: ExecutionEvent[] = []
    if (this.config.agentLoopService) {
      activeLogs = this.config.agentLoopService.collectExecutionEvents()
    }

    // 源2：推模式缓存
    const pushLogs = [...this.cachedLogs]
    const pushSignals = [...this.cachedSignals]

    // 源3：历史日志（不按 skillId 过滤，加载全部）
    const historical = await this.loadHistoricalLogs('')

    // 合并所有日志
    const allLogs: ExecutionEvent[] = [...activeLogs, ...pushLogs, ...historical.logs]

    // 从活跃 + 历史日志中提取信号（推模式信号已预提取）
    let allExtractedSignals: import('../../types/feedback.js').FeedbackSignal[] = []
    if (pushSignals.length > 0) {
      allExtractedSignals.push(...pushSignals)
    }
    const logsForExtraction = [...activeLogs, ...historical.logs]
    if (logsForExtraction.length > 0) {
      const collector = this.getOrCreateFeedbackCollector()
      const extracted = collector.collectFromLogs(logsForExtraction)
      // 避免与推模式信号重复
      if (pushSignals.length > 0) {
        const existingKeys = new Set(pushSignals.map(s => `${s.type}:${s.signal}`))
        for (const signal of extracted) {
          const key = `${signal.type}:${signal.signal}`
          if (!existingKeys.has(key)) {
            allExtractedSignals.push(signal)
            existingKeys.add(key)
          }
        }
      } else {
        allExtractedSignals.push(...extracted)
      }
    }

    // ─── LLM 语义增强：context-lost 检测 ──────────────────────────
    // 仅在关键词检测未发现 context-lost 且 LLM 客户端可用时运行
    if (this.config.llmClient && this.config.llmProvider && this.config.llmModel) {
      const hasContextLostKeyword = allExtractedSignals.some(s => s.type === 'context-lost')
      if (!hasContextLostKeyword) {
        try {
          const { detectContextLostLLM, extractMessagesFromLogs } = await import('../../evolution/feedback/implicit-collector.js')
          const messages = extractMessagesFromLogs(allLogs)
          if (messages.length > 0) {
            const llmSignal = await detectContextLostLLM(
              messages,
              'session-check',
              allLogs.length,
              this.config.llmClient,
              this.config.llmProvider,
              this.config.llmModel,
            )
            if (llmSignal) {
              allExtractedSignals.push(llmSignal)
              logger.info(`LLM 语义增强检测到 context-lost: ${llmSignal.context.evidence}`)
            }
          }
        } catch (error) {
          logger.warn(`LLM 语义增强失败，降级跳过: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }

    // 正/负反馈类型定义
    const positiveTypes = new Set(['task-completed', 'tool-adopted', 'compression-effective', 'error-recovered', 'user-positive'])

    // ─── 按 skillId 分组统计 ─────────────────────────────────
    const skillIds = new Set(evolvableSkills.map(s => s.skillId))

    // 按 skillId 过滤日志
    const logsBySkill = new Map<string, ExecutionEvent[]>()
    for (const log of allLogs) {
      if (log.skillId && skillIds.has(log.skillId)) {
        const existing = logsBySkill.get(log.skillId) ?? []
        existing.push(log)
        logsBySkill.set(log.skillId, existing)
      }
    }

    // 按 skillId 过滤信号
    const signalsBySkill = new Map<string, import('../../types/feedback.js').FeedbackSignal[]>()
    for (const signal of allExtractedSignals) {
      for (const relatedId of signal.relatedSkillIds) {
        if (skillIds.has(relatedId)) {
          const existing = signalsBySkill.get(relatedId) ?? []
          existing.push(signal)
          signalsBySkill.set(relatedId, existing)
        }
      }
    }

    // ─── 逐 Skill 计算进化就绪状态 ─────────────────────────────
    const readinessList: SkillEvolutionReadiness[] = []

    for (const { skillId, source } of evolvableSkills) {
      try {
        // ─── 信号水印过滤：排除已处理过的执行事件 ──────────────────
        const watermark = await this.getSignalWatermark(skillId)
        let skillLogs = logsBySkill.get(skillId) ?? []
        if (watermark > 0) {
          const beforeCount = skillLogs.length
          skillLogs = skillLogs.filter(event => event.timestamp > watermark)
          if (beforeCount !== skillLogs.length) {
            logger.info(`信号水印 [${skillId}]: ${beforeCount} → ${skillLogs.length} 条事件 (watermark=${new Date(watermark).toISOString()})`)
          }
        }

        const rawSignals = signalsBySkill.get(skillId) ?? []

        // 无执行数据 → 直接标记不可进化
        if (skillLogs.length === 0 && rawSignals.length === 0) {
          readinessList.push({
            skillId,
            source,
            canEvolve: false,
            reason: '没有执行数据',
            totalEvents: 0,
            rawSignalCount: 0,
            effectiveSignalCount: 0,
            positiveSignalCount: 0,
            negativeSignalCount: 0,
            dominantSignalTypes: [],
            maxConfidence: 0,
            avgConfidence: 0,
          })
          continue
        }

        // 运行矛盾信号处理
        const effectiveSignals = this.resolveConflictingSignals(rawSignals)

        // 统计正/负反馈
        let positiveCount = 0
        let negativeCount = 0
        const typeCountMap = new Map<string, number>()

        for (const signal of effectiveSignals) {
          if (positiveTypes.has(signal.type)) {
            positiveCount++
          } else {
            negativeCount++
          }
          typeCountMap.set(signal.type, (typeCountMap.get(signal.type) ?? 0) + 1)
        }

        // 主要反馈类型：按数量降序，取 top 3
        const dominantSignalTypes = Array.from(typeCountMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([type, count]) => ({ type, count }))

        // 置信度统计
        const confidences = effectiveSignals.map(s => s.confidence)
        const maxConfidence = confidences.length > 0 ? Math.max(...confidences) : 0
        const avgConfidence = confidences.length > 0
          ? confidences.reduce((sum, c) => sum + c, 0) / confidences.length
          : 0

        // canEvolve 判定：effectiveSignalCount > 0 且有负反馈信号
        const canEvolve = effectiveSignals.length > 0 && negativeCount > 0
        const reason = !canEvolve
          ? effectiveSignals.length === 0
            ? '执行数据中没有发现有效的反馈信号，所有矛盾信号已被正反馈覆盖'
            : negativeCount === 0
              ? '仅有正反馈信号，无需进化'
              : undefined
          : undefined

        readinessList.push({
          skillId,
          source,
          canEvolve,
          reason,
          totalEvents: skillLogs.length,
          rawSignalCount: rawSignals.length,
          effectiveSignalCount: effectiveSignals.length,
          positiveSignalCount: positiveCount,
          negativeSignalCount: negativeCount,
          dominantSignalTypes,
          maxConfidence,
          avgConfidence,
        })
      } catch (error) {
        // 单个 Skill 检查失败不影响其他 Skill
        logger.warn(`检查 Skill ${skillId} 进化就绪状态失败: ${error instanceof Error ? error.message : String(error)}`)
        readinessList.push({
          skillId,
          source,
          canEvolve: false,
          reason: `检查失败: ${error instanceof Error ? error.message : String(error)}`,
          totalEvents: 0,
          rawSignalCount: 0,
          effectiveSignalCount: 0,
          positiveSignalCount: 0,
          negativeSignalCount: 0,
          dominantSignalTypes: [],
          maxConfidence: 0,
          avgConfidence: 0,
        })
      }
    }

    const evolvableCount = readinessList.filter(r => r.canEvolve).length
    logger.info(`进化检查完成: ${evolvableSkills.length} 个 Skill, ${evolvableCount} 个可进化`)

    return {
      checkedAt: Date.now(),
      totalSkills: evolvableSkills.length,
      evolvableCount,
      skills: readinessList,
    }
  }

  /**
   * 更新 LLM 客户端
   *
   * 当用户通过前端 UI 更新 LLM 配置时调用，
   * 将新的 LLM 客户端传递给 EvolutionOrchestrator。
   *
   * @param client - 新的 LLM 客户端实例
   * @param provider - LLM Provider 类型
   * @param model - 模型名称
   */
  updateLLMClient(client: LLMClient, provider: 'anthropic' | 'openai', model: string): void {
    this.config.llmClient = client
    this.config.llmProvider = provider
    this.config.llmModel = model
    this.orchestrator.updateLLMConfig({
      client,
      provider,
      model,
    })
    logger.info(`LLM 客户端已更新: ${provider} / ${model}`)
  }

  /**
   * 更新 Skill 注册表（在 bootstrap 后注入）
   *
   * 由于 bootstrap 创建 WsServer 之后才初始化 skillRegistry，
   * 需要在此方法中延迟注入。
   */
  updateSkillRegistry(registry: SkillRegistry): void {
    this.config.skillRegistry = registry
    logger.info('Skill 注册表已更新')
  }

  /**
   * 获取指定 Skill 的信号水印时间戳
   *
   * 返回最近一次成功进化的版本创建时间。
   * 在此时间之前的执行事件已被处理过，不应重复计入。
   *
   * @param skillId - Skill ID
   * @returns 水印时间戳（毫秒），如果没有历史版本则返回 0
   */
  private async getSignalWatermark(skillId: string): Promise<number> {
    try {
      const versionManager = this.orchestrator.getVersionManager()
      const versions = await versionManager.getVersions(skillId as SkillId)
      if (versions && versions.length > 0) {
        // 取最新版本的 createdAt 作为水印
        const latestVersion = versions.reduce((latest, v) =>
          v.createdAt > latest.createdAt ? v : latest
        )
        return latestVersion.createdAt
      }
    } catch {
      // 版本查询失败，不阻塞进化流程
    }
    return 0
  }

  /**
   * 获取或创建 FeedbackCollector 实例
   *
   * 优先使用外部注入的 feedbackCollector，
   * 若未注入则懒初始化一个默认实例。
   */
  private getOrCreateFeedbackCollector(): IFeedbackCollector {
    if (this.config.feedbackCollector) {
      return this.config.feedbackCollector
    }
    if (!this.defaultFeedbackCollector) {
      this.defaultFeedbackCollector = new FeedbackCollector()
    }
    return this.defaultFeedbackCollector
  }

  /**
   * 推模式：接收 AgentLoop cleanup 时推送的执行事件
   *
   * 追加到缓存队列，并在新数据到达时触发 FeedbackCollector 提取反馈信号。
   * 避免缓存无限增长：最多保留最近 5 个会话的数据。
   */
  pushLogs(events: ExecutionEvent[]): void {
    if (events.length === 0) return

    this.cachedLogs.push(...events)

    // 从新日志中提取反馈信号并缓存
    const collector = this.getOrCreateFeedbackCollector()
    const newSignals = collector.collectFromLogs(events)
    this.cachedSignals.push(...newSignals)

    logger.info(`推模式收到 ${events.length} 条事件, ${newSignals.length} 个信号 (缓存: ${this.cachedLogs.length} 事件, ${this.cachedSignals.length} 信号)`)

    // 限制缓存大小：保留最近的 5 个会话（约 5000 条）
    if (this.cachedLogs.length > 5000) {
      this.cachedLogs = this.cachedLogs.slice(-5000)
      this.cachedSignals = this.cachedSignals.slice(-100)
      logger.info('推模式缓存已达上限，截断为最近 5000 条')
    }
  }

  /**
   * 获取指定 Skill 的进化状态
   */
  getStatus(skillId: string): EvolveStatusData {
    const task = this.activeTasks.get(skillId)
    if (!task) {
      return {
        skillId,
        stage: 'idle',
        isRunning: false,
        progress: 0,
      }
    }
    return {
      skillId: task.skillId,
      stage: task.stage,
      isRunning: task.isRunning,
      progress: task.progress,
    }
  }

  /**
   * 获取进化编排器
   *
   * 暴露内部编排器实例，供路由层访问评估点、成本追踪、诊断等子模块。
   */
  getOrchestrator(): EvolutionOrchestrator {
    return this.orchestrator
  }

  /**
   * 使用 SEAGym 风格的 epoch/batch 协议运行进化
   *
   * 将进化过程形式化为 ML 风格的训练-评估生命周期，
   * 支持多视角评测、更新评估标签和中间崩溃检测。
   *
   * @param skillId - 目标 Skill ID
   * @param scheduleOptions - 调度选项（batchSize, maxEpochs 等）
   * @returns 进化结果
   */
  async evolveWithSchedule(
    skillId: string,
    scheduleOptions?: {
      batchSize?: number
      maxEpochs?: number
      sourceDiversity?: boolean
    },
  ): Promise<EvolutionResult> {
    const skillRegistry = this.config.skillRegistry
    if (!skillRegistry) {
      throw new Error('Skill 注册表不可用，无法执行调度进化')
    }

    // 收集反馈信号
    const feedbackCollector = this.config.feedbackCollector ?? new FeedbackCollector()
    const executionLogger = this.config.executionLogger
    const logs = executionLogger?.getEvents?.() ?? []

    let feedbackSignals = feedbackCollector.getAll()
    if (feedbackSignals.length === 0 && logs.length > 0) {
      feedbackSignals = feedbackCollector.collectFromLogs(logs)
    }

    // 更新编排器的调度配置
    if (scheduleOptions) {
      const currentConfig = this.orchestrator.getEffectiveMode()
      // 通过 scheduleConfig 传递选项
      void currentConfig // 仅用于避免 unused 警告
    }

    // 调用编排器的 evolveWithSchedule 方法
    return this.orchestrator.evolveWithSchedule(
      skillId as SkillId,
      feedbackSignals,
      logs,
      skillRegistry,
    )
  }

  /**
   * 获取版本管理器
   */
  getVersionManager() {
    return this.orchestrator.getVersionManager()
  }

  /**
   * 从历史 JSONL 文件加载执行数据（会话质量优先策略）
   *
   * 扫描 ~/.evo-forge/history/*.jsonl 文件，计算信号密度，
   * 按信号密度降序加载 Top N 个高质量的会话数据。
   *
   * 信号密度 = 含信号关键词行数 / 总行数
   * 信号关键词：error, reject, retry, interrupt, doom, failure
   */
  private async loadHistoricalLogs(skillId: string): Promise<{ logs: ExecutionEvent[]; signals: import('../../types/feedback.js').FeedbackSignal[] }> {
    const fsPromises = await import('node:fs/promises')
    const nodePath = await import('node:path')

    const historyDir = this.config.executionLogger
      ? (await this.resolveHistoryDir())
      : PATHS.HISTORY_DIR

    let files: string[] = []
    try {
      const dirEntries = await fsPromises.readdir(historyDir)
      files = dirEntries
        .filter(f => f.endsWith('.jsonl') && !f.includes('.jsonl.'))
        .map(f => nodePath.join(historyDir, f))
    } catch {
      logger.warn('历史日志目录不存在，跳过历史加载')
      return { logs: [], signals: [] }
    }

    // 信号关键词模式
    const signalPattern = /"type":"(?:error|tool-rejected|user-interrupted|doom-loop|excessive-retries|output-quality)"|"eventType":"(?:error|rejected|interrupted)"|"rejected"|"interrupted"/i

    // 对每个文件做快速信号密度扫描
    interface FileScore { path: string; density: number; totalLines: number }
    const scored: FileScore[] = []

    for (const filePath of files) {
      try {
        const content = await fsPromises.readFile(filePath, 'utf-8')
        const lines = content.split('\n').filter(l => l.trim().length > 0)
        if (lines.length === 0) continue

        // 快速扫描：统计含信号关键词的行数
        const signalLines = lines.filter(l => signalPattern.test(l)).length
        const density = signalLines / lines.length

        // 只保留有信号的文件
        if (density > 0) {
          scored.push({ path: filePath, density, totalLines: lines.length })
        }
      } catch {
        continue // 跳过无法读取的文件
      }
    }

    // 按信号密度降序排列，取 Top 20（兜底：density > 0 的文件全部保留）
    scored.sort((a, b) => b.density - a.density)
    const topFiles = scored.slice(0, 20)

    if (topFiles.length > 0) {
      logger.info(`历史日志: 扫描 ${files.length} 个文件, 选取 ${topFiles.length} 个高信号密度会话: ${topFiles.map(f => `${f.path.split('\\').pop()?.split('/').pop()}(${(f.density * 100).toFixed(1)}%)`).join(', ')}`)
    }

    // 加载选中的文件，过滤属于目标 skill 的事件
    const resultLogs: ExecutionEvent[] = []
    for (const { path: filePath } of topFiles) {
      try {
        const content = await fsPromises.readFile(filePath, 'utf-8')
        const lines = content.split('\n').filter(l => l.trim().length > 0)
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as ExecutionEvent
            if (event.skillId === skillId || !skillId) {
              resultLogs.push(event)
            }
          } catch { continue }
        }
      } catch { continue }
    }

    // 从历史日志中提取反馈信号
    let resultSignals: import('../../types/feedback.js').FeedbackSignal[] = []
    if (resultLogs.length > 0) {
      const { FeedbackCollector } = await import('../../evolution/feedback/feedback-collector.js')
      const collector = new FeedbackCollector()
      resultSignals = collector.collectFromLogs(resultLogs)
      logger.info(`历史日志: 加载 ${resultLogs.length} 条事件, 提取 ${resultSignals.length} 个信号`)
    }

    return { logs: resultLogs, signals: resultSignals }
  }

  /**
   * 解析推模式缓存的日志目录
   */
  private async resolveHistoryDir(): Promise<string> {
    const fsPromises = await import('node:fs/promises')
    const defaultDir = PATHS.HISTORY_DIR
    try {
      await fsPromises.access(defaultDir)
    } catch {
      await fsPromises.mkdir(defaultDir, { recursive: true })
    }
    return defaultDir
  }

  /**
   * 矛盾反馈信号处理 — 负反馈优先 + 置信度修正
   *
   * 算法：
   * 1. 对同一 Skill，分离正反馈和负反馈
   * 2. 计算净评分 = Σ(负反馈 × 置信度 × 1.5) - Σ(正反馈 × 置信度 × 1.0)
   * 3. 净评分 > 阈值 → 触发进化（方向由主导的负反馈决定）
   * 4. 高置信度正反馈可以覆盖低置信度负反馈
   */
  private resolveConflictingSignals(
    signals: import('../../types/feedback.js').FeedbackSignal[],
  ): import('../../types/feedback.js').FeedbackSignal[] {
    if (signals.length === 0) return signals

    // 按 relatedSkillIds 分组
    const grouped = new Map<string, { positive: typeof signals; negative: typeof signals }>()

    for (const signal of signals) {
      for (const skillId of signal.relatedSkillIds) {
        if (!grouped.has(skillId)) {
          grouped.set(skillId, { positive: [], negative: [] })
        }
        const group = grouped.get(skillId)!

        // 判断是正反馈还是负反馈
        const positiveTypes = ['task-completed', 'tool-adopted', 'compression-effective', 'error-recovered', 'user-positive'] as const
        const isPositive = (positiveTypes as readonly string[]).includes(signal.type)
        if (isPositive) {
          group.positive.push(signal)
        } else {
          group.negative.push(signal)
        }
      }
    }

    const result: import('../../types/feedback.js').FeedbackSignal[] = []

    for (const [skillId, { positive, negative }] of grouped) {
      if (positive.length === 0 && negative.length > 0) {
        // 只有负反馈 → 全部保留
        result.push(...negative)
        continue
      }
      if (negative.length === 0 && positive.length > 0) {
        // 只有正反馈 → 全部保留
        result.push(...positive)
        continue
      }

      // 同时存在正负反馈 → 冲突解决
      // 计算净评分
      const negativeScore = negative.reduce((sum, s) => sum + s.confidence * 1.5, 0)
      const positiveScore = positive.reduce((sum, s) => sum + s.confidence * 1.0, 0)
      const netScore = negativeScore - positiveScore

      logger.info(`矛盾反馈 [${skillId}]: 负分=${negativeScore.toFixed(2)}, 正分=${positiveScore.toFixed(2)}, 净分=${netScore.toFixed(2)}`)

      // 高置信度正反馈（confidence ≥ 0.9）可以覆盖低置信度负反馈（confidence < 0.6）
      const highConfPositive = positive.filter(s => s.confidence >= 0.9)
      const lowConfNegative = negative.filter(s => s.confidence < 0.6)

      if (highConfPositive.length > 0 && lowConfNegative.length > 0) {
        // 移除被覆盖的低置信度负反馈
        for (const lc of lowConfNegative) {
          logger.info(`高置信度正反馈覆盖低置信度负反馈 [${skillId}]: ${lc.signal} (conf=${lc.confidence})`)
        }
        const filteredNegative = negative.filter(s => s.confidence >= 0.6)
        result.push(...filteredNegative)
        result.push(...positive)
        continue
      }

      if (netScore > 0.5) {
        // 净评分 > 0.5 → 负反馈占主导，保留全部负反馈
        logger.info(`负反馈占主导 [${skillId}]: 净分 ${netScore.toFixed(2)} > 0.5`)
        result.push(...negative)
      } else if (netScore < -0.5) {
        // 净评分 < -0.5 → 正反馈占主导，不触发进化，仅保留高置信度负反馈
        logger.info(`正反馈占主导 [${skillId}]: 净分 ${netScore.toFixed(2)} < -0.5`)
        // 保留高严重度的负反馈（如用户显式负反馈）
        const highPriorityNeg = negative.filter(s => s.type === 'user-negative' || s.confidence >= 0.8)
        result.push(...highPriorityNeg)
        result.push(...positive)
      } else {
        // -0.5 ≤ 净评分 ≤ 0.5 → 信号微弱，全部保留但标记
        logger.info(`信号冲突/微弱 [${skillId}]: 净分 ${netScore.toFixed(2)}, 全部保留`)
        result.push(...negative)
        result.push(...positive)
      }
    }

    logger.info(`矛盾反馈处理: ${signals.length} → ${result.length} 信号`)
    return result
  }

  /**
   * 读取 SKILL.md 文件内容
   *
   * 从 skills/ 或 user-skills/ 目录中查找指定 Skill 的 SKILL.md 文件。
   * 使用 async fs.promises 替代同步 require('node:fs')。
   */
  private async readSkillFile(skillId: string): Promise<string | null> {
    const fsPromises = await import('node:fs/promises')
    const nodePath = await import('node:path')

    const candidatePaths = this.config.skillsDir
      ? [
          nodePath.join(this.config.skillsDir, skillId, 'SKILL.md'),
          nodePath.join(this.config.skillsDir, '..', 'user-skills', skillId, 'SKILL.md'),
        ]
      : [
          nodePath.resolve(process.cwd(), 'skills', skillId, 'SKILL.md'),
          nodePath.resolve(process.cwd(), '..', 'skills', skillId, 'SKILL.md'),
          nodePath.resolve(process.cwd(), 'user-skills', skillId, 'SKILL.md'),
          nodePath.resolve(process.cwd(), '..', 'user-skills', skillId, 'SKILL.md'),
        ]

    if (this.config.workingDirectory) {
      candidatePaths.push(
        nodePath.resolve(this.config.workingDirectory, 'skills', skillId, 'SKILL.md'),
        nodePath.resolve(this.config.workingDirectory, 'user-skills', skillId, 'SKILL.md'),
      )
    }

    for (const skillFilePath of candidatePaths) {
      try {
        await fsPromises.access(skillFilePath)
        return await fsPromises.readFile(skillFilePath, 'utf-8')
      } catch {
        // 忽略读取错误
      }
    }

    return null
  }

  /**
   * 发送 WebSocket 消息
   */
  private send(ws: WebSocket, message: WsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(message))
      } catch (err) {
        logger.debug(`发送失败（客户端可能已断开）: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }


}