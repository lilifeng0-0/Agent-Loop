/**
 * ForkAgentManager — Fork Agent 管理器
 *
 * 管理 Fork Agent 的生命周期，在 token 超阈值时触发 Checkpoint Writer，
 * 后台启动不阻塞父 Agent。
 *
 * 核心职责：
 * - 检查 Checkpoint 触发条件（启用状态、token 阈值、最小间隔）
 * - 构建 ForkContext，创建子 Session
 * - 后台启动 Checkpoint Writer，不阻塞父 Agent
 * - 通过 WebSocket 推送写入进度和完成/错误事件
 * - 支持最小间隔控制和孤儿 Session 清理
 *
 * @module fork/agent-manager
 */

import type { LLMClient } from '../engine/llm/types.js'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  AgentLoopState,
  BackgroundTaskInfo,
  CheckpointConfig,
  CheckpointTriggerEvaluation,
  EarlyTriggerConfig,
  EarlyTriggerSignal,
  EarlyTriggerWeights,
  ForkAgentManagerConfig,
  ForkContext,
  ForkIsolationMode,
  ForkStatusEvent,
  SubSessionInfo,
} from './types.js'
import { ForkContextBuilder } from './context-builder.js'
import { SubSessionIsolator } from './sub-session-isolator.js'
import { CheckpointWriterAgent } from './checkpoint-writer.js'
import { createLogger } from '../utils/logger.js'
import { AGENT_LOOP_THRESHOLDS } from '../config/index.js'
import { PATHS } from '../config/index.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('ForkAgentManager')

/** 默认 Checkpoint 配置 */
const DEFAULT_CHECKPOINT_CONFIG: CheckpointConfig = {
  enabled: true,
  tokenThreshold: AGENT_LOOP_THRESHOLDS.MAX_TOTAL_TOKENS,
  interval: 300_000, // 5 分钟
  earlyTrigger: {
    enabled: true,
    threshold: 3,
    weights: {
      errorRecovery: 3,
      longToolChain: 2,
      contextWindowHigh: 2,
      userInterrupt: 4,
      sessionEnding: 1,
    },
    longToolChainThreshold: 5,
    contextWindowHighRatio: 0.8,
    minInterval: 60_000, // 1 分钟
  },
}

/** 默认早期触发权重 */
const DEFAULT_EARLY_TRIGGER_WEIGHTS: Required<EarlyTriggerWeights> = {
  errorRecovery: 3,
  longToolChain: 2,
  contextWindowHigh: 2,
  userInterrupt: 4,
  sessionEnding: 1,
}

/** 默认最大并发 fork agent 数量 */
/** 默认最大并发 fork agent 数量 */
const _forkConfig = getConfig().fork

const DEFAULT_MAX_CONCURRENT_FORKS = _forkConfig.maxConcurrentForks

const DEFAULT_MAX_SPAWN_DEPTH = _forkConfig.maxSpawnDepth

const DEFAULT_CHILD_TIMEOUT_MS = _forkConfig.childTimeoutMs

/** 默认 leaf 角色禁用工具列表 */
const DEFAULT_LEAF_DISABLED_TOOLS = ['agent']

/**
 * Fork Agent 管理器
 *
 * 协调 ForkContext 构建、子 Session 隔离和 Checkpoint Writer 执行，
 * 确保父 Agent 不被阻塞，子 Agent 异常退出时父 Agent 不受影响。
 * 支持并发 fork 数量限制，防止资源耗尽。
 */
export class ForkAgentManager {
  /** ForkContext 构建器 */
  private contextBuilder: ForkContextBuilder
  /** 子 Session 隔离器 */
  private isolator: SubSessionIsolator
  /** Checkpoint 配置 */
  private checkpointConfig: CheckpointConfig
  /** 上次 Checkpoint 时间 */
  private lastCheckpointTime = 0
  /** 上次早期触发 Checkpoint 时间 */
  private lastEarlyTriggerTime = 0
  /** WebSocket 事件回调 */
  private onStatusChange: ((event: ForkStatusEvent) => void) | undefined
  /** WebSocket 广播回调（可选，推送 checkpoint/fork 状态事件到前端画布） */
  private wsBroadcast?: (event: string, data: unknown) => void
  /** 活跃的 Checkpoint Writer 实例 */
  private activeWriters: Map<string, CheckpointWriterAgent> = new Map()
  /** 待处理的早期触发信号队列 */
  private pendingSignals: Array<{ signal: EarlyTriggerSignal; timestamp: number }> = []
  /** 后台任务映射 */
  private backgroundTasks: Map<string, BackgroundTaskInfo> = new Map()
  /** 最大并发 fork agent 数量 */
  private maxConcurrentForks: number
  /** 当前活跃的 fork 数量（含 checkpoint 和 background） */
  private activeForkCount = 0
  /** A8: 默认隔离模式 */
  private defaultIsolation: ForkIsolationMode = 'logical'
  /** 子 Agent 角色 */
  private agentRole: 'leaf' | 'orchestrator'
  /** 最大派生深度 */
  private maxSpawnDepth: number
  /** 子 Agent 超时时间（毫秒） */
  private childTimeoutMs: number
  /** leaf 角色禁用的工具列表 */
  private leafDisabledTools: string[]
  /** 当前派生深度 */
  private currentDepth: number

  /** D-006 修复：待处理的手动触发 Checkpoint 请求（sessionId 集合） */
  private pendingManualTriggers: Set<string> = new Set()

  /** P1-10 修复：共享深度状态文件路径 */
  private readonly depthStatePath: string

  /** P1-3 修复：孤儿 Session 定时清理定时器 */
  private orphanCleanupTimer: ReturnType<typeof setInterval> | null = null

  /** P1-3 修复：孤儿 Session 清理间隔（毫秒，默认 60 秒） */
  private static readonly ORPHAN_CLEANUP_INTERVAL_MS = 60_000

  /** P2-22 修复：并发限制排队等待队列 */
  private readonly forkQueue: Array<{
    execute: () => Promise<void>
    resolve: () => void
    reject: (error: Error) => void
  }> = []

  /** P2-22 修复：队列处理中标志 */
  private queueProcessing = false

  constructor(config?: Partial<ForkAgentManagerConfig>) {
    this.contextBuilder = new ForkContextBuilder()
    this.isolator = new SubSessionIsolator()
    this.checkpointConfig = config?.checkpointConfig ?? DEFAULT_CHECKPOINT_CONFIG
    this.onStatusChange = config?.onStatusChange
    this.maxConcurrentForks = config?.maxConcurrentForks ?? DEFAULT_MAX_CONCURRENT_FORKS
    this.defaultIsolation = config?.defaultIsolation ?? 'logical'
    this.agentRole = config?.agentRole ?? 'orchestrator'
    this.maxSpawnDepth = config?.maxSpawnDepth ?? DEFAULT_MAX_SPAWN_DEPTH
    this.childTimeoutMs = config?.childTimeoutMs ?? DEFAULT_CHILD_TIMEOUT_MS
    this.leafDisabledTools = config?.leafDisabledTools ?? DEFAULT_LEAF_DISABLED_TOOLS
    this.currentDepth = 0
    this.contextBuilder.setDefaultIsolation(this.defaultIsolation)

    // P1-10 修复：初始化共享深度状态文件并从文件恢复
    try {
      this.depthStatePath = path.join(PATHS.DATA_DIR, 'fork-depth-state.json')
      this.loadSharedDepth()
    } catch (error) {
      // 深度状态文件初始化失败，使用默认路径和深度 0
      logger.warn('共享深度状态初始化失败，使用默认值:', error instanceof Error ? error.message : String(error))
      this.depthStatePath = path.join(PATHS.DATA_DIR, 'fork-depth-state.json')
    }

    // P1-3 修复：启动孤儿 Session 定时清理（每 60 秒）
    try {
      this.startOrphanCleanup()
    } catch (error) {
      // 孤儿清理启动失败不影响主功能
      logger.warn('孤儿 Session 定时清理启动失败:', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * P1-3 修复：启动孤儿 Session 定时清理
   */
  private startOrphanCleanup(): void {
    if (this.orphanCleanupTimer) return

    this.orphanCleanupTimer = setInterval(() => {
      const cleaned = this.isolator.cleanupOrphanSessions()
      if (cleaned > 0) {
        logger.info(`自动清理了 ${cleaned} 个孤儿 Session`)
      }
    }, ForkAgentManager.ORPHAN_CLEANUP_INTERVAL_MS)

    // 允许进程正常退出，不被定时器阻塞
    if (this.orphanCleanupTimer.unref) {
      this.orphanCleanupTimer.unref()
    }
  }

  /**
   * P1-3 修复：停止孤儿 Session 定时清理
   */
  private stopOrphanCleanup(): void {
    if (this.orphanCleanupTimer) {
      clearInterval(this.orphanCleanupTimer)
      this.orphanCleanupTimer = null
    }
  }

  /**
   * P1-3 修复：销毁 ForkAgentManager，清理定时器和资源
   *
   * 停止孤儿 Session 定时清理器，防止进程退出后定时器仍运行。
   * 应在 ForkAgentManager 不再使用时调用。
   */
  destroy(): void {
    this.stopOrphanCleanup()
    // P2-22 修复：清空排队队列
    for (const item of this.forkQueue) {
      item.reject(new Error('ForkAgentManager 已销毁，排队请求已取消'))
    }
    this.forkQueue.length = 0
    // P2-27 修复：清理所有子 Session，防止泄漏
    const cleanedCount = this.isolator.cleanupAllSessions()
    if (cleanedCount > 0) {
      logger.info(`P2-27: 销毁时清理了 ${cleanedCount} 个子 Session`)
    }
  }

  /**
   * 设置 WebSocket 广播回调
   *
   * 由 AgentLoop 注入，用于推送 checkpoint/fork 状态变更事件到前端画布。
   * 未设置时不影响 ForkAgentManager 正常运行（向后兼容）。
   *
   * @param fn - 广播回调函数 (event, data) => void
   */
  setWsBroadcast(fn: (event: string, data: unknown) => void): void {
    this.wsBroadcast = fn
  }

  /**
   * 触发 Checkpoint
   *
   * 评估触发条件后，构建 ForkContext 并后台启动 Checkpoint Writer。
   * 不 await Checkpoint Writer，不阻塞父 Agent。
   *
   * A8: 支持 isolation 选项。
   *
   * 触发条件（满足任一即可）：
   * 1. token 超阈值 + 最小间隔
   * 2. 早期触发信号权重之和超阈值 + 早期触发最小间隔
   *
   * @param parentState - 父 Agent 的运行状态
   * @param llmClient - LLM 客户端实例
   * @param isolation - A8: 隔离模式（可选，默认使用 defaultIsolation）
   */
  async triggerCheckpoint(
    parentState: AgentLoopState,
    llmClient: LLMClient,
    isolation?: ForkIsolationMode,
  ): Promise<void> {
    // 1. 检查是否启用
    if (!this.checkpointConfig.enabled) return

    // 2. 检查派生深度限制
    if (this.currentDepth >= this.maxSpawnDepth) {
      throw new Error(`ForkAgentManager: 已达到最大派生深度 ${this.maxSpawnDepth}，无法创建子 Agent`)
    }

    // 3. 检查并发 fork 限制
    if (this.activeForkCount >= this.maxConcurrentForks) {
      // P2-22 修复：并发限制耗尽时排队等待，而非直接拒绝
      this.emitStatus({
        type: 'checkpoint:error',
        sessionId: parentState.sessionId,
        data: {
          error: `并发限制：当前已有 ${this.activeForkCount} 个活跃 fork，最大允许 ${this.maxConcurrentForks} 个，已加入排队`,
        },
      })
      // 加入排队等待
      await this.enqueueFork(parentState, llmClient, isolation ?? this.defaultIsolation)
      return
    }

    // 4. 评估触发条件
    const evaluation = this.evaluateTriggerConditions(parentState)
    if (!evaluation.shouldTrigger) return

    // 5. 构建 ForkContext（传递 currentDepth 和 agentRole）
    // P2-17 修复：build() 已改为异步方法，需要 await
    const childDepth = this.currentDepth + 1
    let forkContext
    try {
      forkContext = await this.contextBuilder.build(
        parentState,
        isolation ?? this.defaultIsolation,
        { currentDepth: childDepth, agentRole: this.agentRole },
      )
    } catch (error) {
      // ForkContext 构建失败（如工具不变量验证失败），记录错误，不阻塞
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      this.emitStatus({
        type: 'checkpoint:error',
        sessionId: parentState.sessionId,
        data: {
          error: `ForkContext 构建失败：${error instanceof Error ? error.message : String(error)}`,
        },
      })
      return
    }

    // 6. 创建子 Session
    const subSession = this.isolator.createSubSession(
      parentState.sessionId,
      forkContext.watermarkMsgID,
    )

    // 7. 后台启动 Checkpoint Writer

    const effectiveWorkDir = forkContext.worktreePath ?? parentState.workingDirectory

    const writer = new CheckpointWriterAgent(
      forkContext,
      llmClient,
      effectiveWorkDir,
    )

    // 注入权限拒绝列表到子 Agent 的工具过滤
    this.applyDenyListToWriter(writer, forkContext.injectedPermissionDenyList)

    // leaf 角色工具过滤
    if (this.agentRole === 'leaf') {
      this.applyLeafDisabledToolsToWriter(writer, this.leafDisabledTools)
    }

    this.activeWriters.set(subSession.sessionId, writer)
    this.activeForkCount++
    this.lastCheckpointTime = Date.now()

    // 推送 checkpoint:status 事件 — writing 状态
    this.wsBroadcast?.('checkpoint:status', {
      status: 'writing',
      timestamp: Date.now(),
    })

    // 推送 fork:status 事件 — running 状态
    this.wsBroadcast?.('fork:status', {
      status: 'running',
      agentId: subSession.sessionId,
      timestamp: Date.now(),
    })

    // 根据触发类型更新不同的时间戳
    if (evaluation.reason === 'early-trigger') {
      this.lastEarlyTriggerTime = Date.now()
      // 清空已处理的信号
      this.pendingSignals = []
    }

    // 不 await，后台执行
    writer.execute()
      .then(async (artifacts) => {
        // P2-26 修复：写后校验 — 检查 checkpoint 文件是否存在
        const effectiveWorkDir = forkContext.worktreePath ?? parentState.workingDirectory
        try {
          const fs = await import('node:fs/promises')
          const checkpointPath = path.join(effectiveWorkDir, 'checkpoint.md')
          await fs.access(checkpointPath)
        } catch {
          logger.warn(
            `P2-26: Checkpoint 写入后校验失败，checkpoint.md 不存在: sessionId=${subSession.sessionId}`
          )
        }

        subSession.status = 'completed'
        subSession.completedAt = Date.now()

        // 推送完成事件
        this.emitStatus({
          type: 'checkpoint:complete',
          sessionId: subSession.sessionId,
          data: { artifacts, triggerReason: evaluation.reason },
        })

        // 推送 checkpoint:status 事件 — completed 状态
        this.wsBroadcast?.('checkpoint:status', {
          status: 'completed',
          timestamp: Date.now(),
        })

        // 推送 fork:status 事件 — completed 状态
        this.wsBroadcast?.('fork:status', {
          status: 'completed',
          agentId: subSession.sessionId,
          timestamp: Date.now(),
        })
      })
      .catch((error) => {
        subSession.status = 'error'
        subSession.completedAt = Date.now()

        // 推送错误事件
        this.emitStatus({
          type: 'checkpoint:error',
          sessionId: subSession.sessionId,
          data: { error: String(error) },
        })

        // 推送 checkpoint:status 事件 — failed 状态
        this.wsBroadcast?.('checkpoint:status', {
          status: 'failed',
          timestamp: Date.now(),
        })

        // 推送 fork:status 事件 — failed 状态
        this.wsBroadcast?.('fork:status', {
          status: 'failed',
          agentId: subSession.sessionId,
          timestamp: Date.now(),
        })
      })
      .finally(() => {
        // 清理子 Session
        this.isolator.cleanupSubSession(subSession.sessionId)
        this.activeWriters.delete(subSession.sessionId)
        this.activeForkCount--
        // P2-22 修复：释放名额后处理排队队列
        this.processForkQueue()
      })
  }

  /**
   * 评估 Checkpoint 触发条件
   *
   * 综合评估 token 阈值和早期触发信号，返回评估结果。
   *
   * @param parentState - 父 Agent 的运行状态
   * @returns 触发评估结果
   */
  evaluateTriggerConditions(parentState: AgentLoopState): CheckpointTriggerEvaluation {
    // 条件 1: token 阈值 + 最小间隔
    if (parentState.tokenUsage.totalTokens >= this.checkpointConfig.tokenThreshold) {
      if (Date.now() - this.lastCheckpointTime >= this.checkpointConfig.interval) {
        return {
          shouldTrigger: true,
          reason: 'token-threshold',
        }
      }
    }

    // 条件 2: 早期触发信号
    const earlyConfig = this.getEffectiveEarlyTriggerConfig()
    if (earlyConfig.enabled) {
      const earlyResult = this.evaluateEarlyTrigger(parentState, earlyConfig)
      if (earlyResult.shouldTrigger) {
        return earlyResult
      }
    }

    return {
      shouldTrigger: false,
      reason: 'none',
    }
  }

  /**
   * 提交早期触发信号
   *
   * 外部模块（如 Agent Loop、Error Recovery Skill）调用此方法
   * 提交早期触发信号。信号进入待处理队列，在下次 triggerCheckpoint 时评估。
   *
   * @param signal - 早期触发信号类型
   */
  submitEarlySignal(signal: EarlyTriggerSignal): void {
    this.pendingSignals.push({
      signal,
      timestamp: Date.now(),
    })
  }

  /**
   * 获取待处理的早期触发信号列表
   */
  getPendingSignals(): Array<{ signal: EarlyTriggerSignal; timestamp: number }> {
    return [...this.pendingSignals]
  }

  /**
   * 清空待处理的早期触发信号
   */
  clearPendingSignals(): void {
    this.pendingSignals = []
  }

  /**
   * D-006 修复：提交手动触发 Checkpoint 请求
   *
   * REST API 无法直接提供 AgentLoopState 和 LLMClient，
   * 因此通过信号机制将触发请求传递给 Agent Loop。
   * Agent Loop 在每轮迭代顶部检查 consumeManualTrigger()，
   * 如果有待处理的触发请求，则调用 forceCheckpoint。
   *
   * @param sessionId - 会话 ID
   */
  triggerManualCheckpoint(sessionId: string): void {
    if (!sessionId || typeof sessionId !== 'string') {
      logger.warn('triggerManualCheckpoint: sessionId 无效，忽略')
      return
    }
    this.pendingManualTriggers.add(sessionId)
    logger.info(`手动触发 Checkpoint 请求已排队: sessionId=${sessionId}`)

    // 同时提交一个高权重早期触发信号，增加下次评估时触发的概率
    this.submitEarlySignal('user-interrupt')
  }

  /**
   * D-006 修复：消费手动触发 Checkpoint 请求
   *
   * Agent Loop 在每轮迭代顶部调用此方法，
   * 检查是否有待处理的手动触发请求。
   * 如果有，消费该请求并返回 true。
   *
   * @param sessionId - 会话 ID
   * @returns 是否有待处理的手动触发请求
   */
  consumeManualTrigger(sessionId: string): boolean {
    if (this.pendingManualTriggers.has(sessionId)) {
      this.pendingManualTriggers.delete(sessionId)
      return true
    }
    return false
  }

  /**
   * D-006 修复：获取待处理的手动触发请求列表
   *
   * @returns 待处理的 sessionId 列表
   */
  getPendingManualTriggers(): string[] {
    return [...this.pendingManualTriggers]
  }

  /**
   * 手动触发 Checkpoint
   *
   * 跳过 token 阈值和最小间隔检查，立即触发 Checkpoint。
   *
   * A8: 支持 isolation 选项。
   *
   * @param parentState - 父 Agent 的运行状态
   * @param llmClient - LLM 客户端实例
   * @param isolation - A8: 隔离模式（可选）
   */
  async forceCheckpoint(
    parentState: AgentLoopState,
    llmClient: LLMClient,
    isolation?: ForkIsolationMode,
  ): Promise<void> {
    // 检查派生深度限制
    if (this.currentDepth >= this.maxSpawnDepth) {
      throw new Error(`ForkAgentManager: 已达到最大派生深度 ${this.maxSpawnDepth}，无法创建子 Agent`)
    }

    // 检查并发 fork 限制
    if (this.activeForkCount >= this.maxConcurrentForks) {
      this.emitStatus({
        type: 'checkpoint:error',
        sessionId: parentState.sessionId,
        data: {
          error: `并发限制：当前已有 ${this.activeForkCount} 个活跃 fork，最大允许 ${this.maxConcurrentForks} 个（forceCheckpoint 也受限制）`,
        },
      })
      return
    }

    // 构建 ForkContext（传递 currentDepth 和 agentRole）
    // P2-17 修复：build() 已改为异步方法，需要 await
    const childDepth = this.currentDepth + 1
    let forkContext
    try {
      forkContext = await this.contextBuilder.build(
        parentState,
        isolation ?? this.defaultIsolation,
        { currentDepth: childDepth, agentRole: this.agentRole },
      )
    } catch (error) {
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      this.emitStatus({
        type: 'checkpoint:error',
        sessionId: parentState.sessionId,
        data: {
          error: `ForkContext 构建失败：${error instanceof Error ? error.message : String(error)}`,
        },
      })
      return
    }

    // 创建子 Session
    const subSession = this.isolator.createSubSession(
      parentState.sessionId,
      forkContext.watermarkMsgID,
    )

    // 后台启动 Checkpoint Writer
    const writer = new CheckpointWriterAgent(
      forkContext,
      llmClient,
      forkContext.worktreePath ?? parentState.workingDirectory,
    )

    // 注入权限拒绝列表到子 Agent 的工具过滤
    this.applyDenyListToWriter(writer, forkContext.injectedPermissionDenyList)

    // leaf 角色工具过滤
    if (this.agentRole === 'leaf') {
      this.applyLeafDisabledToolsToWriter(writer, this.leafDisabledTools)
    }

    this.activeWriters.set(subSession.sessionId, writer)
    this.activeForkCount++

    // 推送 checkpoint:status 事件 — writing 状态
    this.wsBroadcast?.('checkpoint:status', {
      status: 'writing',
      timestamp: Date.now(),
    })

    // 推送 fork:status 事件 — running 状态
    this.wsBroadcast?.('fork:status', {
      status: 'running',
      agentId: subSession.sessionId,
      timestamp: Date.now(),
    })

    writer.execute()
      .then((artifacts) => {
        subSession.status = 'completed'
        subSession.completedAt = Date.now()
        this.lastCheckpointTime = Date.now()

        this.emitStatus({
          type: 'checkpoint:complete',
          sessionId: subSession.sessionId,
          data: { artifacts },
        })

        // 推送 checkpoint:status 事件 — completed 状态
        this.wsBroadcast?.('checkpoint:status', {
          status: 'completed',
          timestamp: Date.now(),
        })

        // 推送 fork:status 事件 — completed 状态
        this.wsBroadcast?.('fork:status', {
          status: 'completed',
          agentId: subSession.sessionId,
          timestamp: Date.now(),
        })
      })
      .catch((error) => {
        subSession.status = 'error'
        subSession.completedAt = Date.now()

        this.emitStatus({
          type: 'checkpoint:error',
          sessionId: subSession.sessionId,
          data: { error: String(error) },
        })

        // 推送 checkpoint:status 事件 — failed 状态
        this.wsBroadcast?.('checkpoint:status', {
          status: 'failed',
          timestamp: Date.now(),
        })

        // 推送 fork:status 事件 — failed 状态
        this.wsBroadcast?.('fork:status', {
          status: 'failed',
          agentId: subSession.sessionId,
          timestamp: Date.now(),
        })
      })
      .finally(() => {
        this.isolator.cleanupSubSession(subSession.sessionId)
        this.activeWriters.delete(subSession.sessionId)
        this.activeForkCount--
      })
  }

  /**
   * 清理孤儿 Session
   *
   * 定时扫描并清理超时的孤儿 session（默认 5 分钟超时）。
   * Fork Agent 异常退出时，子 session 可能未被正常清理。
   */
  cleanupOrphanSessions(timeout: number = 300_000): number {
    return this.isolator.cleanupOrphanSessions(timeout)
  }

  /**
   * 获取 Checkpoint 配置
   */
  getCheckpointConfig(): CheckpointConfig {
    return { ...this.checkpointConfig }
  }

  /**
   * 更新 Checkpoint 配置
   */
  updateCheckpointConfig(config: Partial<CheckpointConfig>): void {
    this.checkpointConfig = {
      ...this.checkpointConfig,
      ...config,
    }
  }

  /**
   * 获取活跃的子 Session 列表
   */
  getActiveSubSessions(): SubSessionInfo[] {
    return this.isolator.getActiveSubSessions()
  }

  /**
   * 获取上次 Checkpoint 时间
   */
  getLastCheckpointTime(): number {
    return this.lastCheckpointTime
  }

  /**
   * 获取上次早期触发 Checkpoint 时间
   */
  getLastEarlyTriggerTime(): number {
    return this.lastEarlyTriggerTime
  }

  /**
   * 获取当前活跃 fork 数量
   */
  getActiveForkCount(): number {
    return this.activeForkCount
  }

  /**
   * 获取最大并发 fork 数量
   */
  getMaxConcurrentForks(): number {
    return this.maxConcurrentForks
  }

  /**
   * 更新最大并发 fork 数量
   */
  setMaxConcurrentForks(max: number): void {
    if (max > 0) {
      this.maxConcurrentForks = max
    }
  }

  /**
   * 获取当前派生深度
   */
  getCurrentDepth(): number {
    return this.currentDepth
  }

  /**
   * 设置当前派生深度
   * P1-10 修复：设置后自动持久化到共享文件。
   */
  setCurrentDepth(depth: number): void {
    if (depth >= 0) {
      this.currentDepth = depth
      this.persistSharedDepth()
    }
  }

  /**
   * 获取最大派生深度
   */
  getMaxSpawnDepth(): number {
    return this.maxSpawnDepth
  }

  /**
   * 设置最大派生深度
   */
  setMaxSpawnDepth(depth: number): void {
    if (depth > 0) {
      this.maxSpawnDepth = depth
    }
  }

  /**
   * 获取子 Agent 角色
   */
  getAgentRole(): 'leaf' | 'orchestrator' {
    return this.agentRole
  }

  /**
   * 设置子 Agent 角色
   */
  setAgentRole(role: 'leaf' | 'orchestrator'): void {
    this.agentRole = role
  }

  /**
   * 获取子 Agent 超时时间
   */
  getChildTimeoutMs(): number {
    return this.childTimeoutMs
  }

  /**
   * 设置子 Agent 超时时间
   */
  setChildTimeoutMs(timeoutMs: number): void {
    if (timeoutMs > 0) {
      this.childTimeoutMs = timeoutMs
    }
  }

  /**
   * 获取 leaf 角色禁用工具列表
   */
  getLeafDisabledTools(): string[] {
    return [...this.leafDisabledTools]
  }

  /**
   * 评估早期触发条件
   *
   * 综合评估待处理信号和自动检测信号（上下文窗口高占用等），
   * 计算权重之和，判断是否应早期触发。
   *
   * @param parentState - 父 Agent 的运行状态
   * @param config - 有效的早期触发配置
   * @returns 触发评估结果
   */
  private evaluateEarlyTrigger(
    parentState: AgentLoopState,
    config: EarlyTriggerConfig,
  ): CheckpointTriggerEvaluation {
    // 检查早期触发的最小间隔
    if (Date.now() - this.lastEarlyTriggerTime < config.minInterval) {
      return { shouldTrigger: false, reason: 'none' }
    }

    const weights = { ...DEFAULT_EARLY_TRIGGER_WEIGHTS, ...config.weights }
    const activeSignals: Array<{ signal: EarlyTriggerSignal; weight: number }> = []
    let totalWeight = 0

    // 收集待处理信号（去重：同类型信号只计一次）
    const seenSignals = new Set<EarlyTriggerSignal>()
    for (const pending of this.pendingSignals) {
      if (!seenSignals.has(pending.signal)) {
        seenSignals.add(pending.signal)
        const weight = this.getSignalWeight(pending.signal, weights)
        activeSignals.push({ signal: pending.signal, weight })
        totalWeight += weight
      }
    }

    // 自动检测：上下文窗口高占用
    if (!seenSignals.has('context-window-high')) {
      const tokenRatio = parentState.tokenUsage.totalTokens / this.getEffectiveMaxTokens(parentState)
      if (tokenRatio >= config.contextWindowHighRatio) {
        const weight = weights.contextWindowHigh ?? DEFAULT_EARLY_TRIGGER_WEIGHTS.contextWindowHigh
        activeSignals.push({ signal: 'context-window-high', weight })
        totalWeight += weight
      }
    }

    // 判断是否达到触发阈值
    if (totalWeight >= config.threshold) {
      return {
        shouldTrigger: true,
        reason: 'early-trigger',
        earlySignals: activeSignals,
        totalWeight,
      }
    }

    return { shouldTrigger: false, reason: 'none' }
  }

  /**
   * 获取信号的权重值
   */
  private getSignalWeight(
    signal: EarlyTriggerSignal,
    weights: Required<EarlyTriggerWeights>,
  ): number {
    switch (signal) {
      case 'error-recovery':
        return weights.errorRecovery
      case 'long-tool-chain':
        return weights.longToolChain
      case 'context-window-high':
        return weights.contextWindowHigh
      case 'user-interrupt':
        return weights.userInterrupt
      case 'session-ending':
        return weights.sessionEnding
      default:
        return 0
    }
  }

  /**
   * 获取有效的早期触发配置
   *
   * 合并默认配置和用户自定义配置。
   */
  private getEffectiveEarlyTriggerConfig(): EarlyTriggerConfig {
    const defaultConfig: EarlyTriggerConfig = {
      enabled: true,
      threshold: 3,
      weights: { ...DEFAULT_EARLY_TRIGGER_WEIGHTS },
      longToolChainThreshold: 5,
      contextWindowHighRatio: 0.8,
      minInterval: 60_000,
    }

    if (!this.checkpointConfig.earlyTrigger) {
      return defaultConfig
    }

    return {
      ...defaultConfig,
      ...this.checkpointConfig.earlyTrigger,
      weights: {
        ...defaultConfig.weights,
        ...this.checkpointConfig.earlyTrigger.weights,
      },
    }
  }

  /**
   * 获取有效的最大 token 数
   *
   * 从 parentState 中推断模型的最大 token 限制。
   * 如果无法获取，使用 Checkpoint 的 tokenThreshold 作为参考。
   */
  private getEffectiveMaxTokens(parentState: AgentLoopState): number {
    // 如果 tokenUsage 中有 maxTokens 信息，使用它
    const tokenUsage = parentState.tokenUsage as { totalTokens: number; maxTokens?: number }
    if (tokenUsage.maxTokens && tokenUsage.maxTokens > 0) {
      return tokenUsage.maxTokens
    }
    // 回退：使用 tokenThreshold 的 2 倍作为估算
    return this.checkpointConfig.tokenThreshold * 2
  }

  /**
   * 推送状态事件
   */
  private emitStatus(event: ForkStatusEvent): void {
    this.onStatusChange?.(event)
  }

  /**
   * 检查工具是否在拒绝列表中
   *
   * 子 Agent 执行工具前必须调用此方法检查权限。
   * 如果工具名称在父 Agent 的 deny 列表中，子 Agent 必须拒绝执行。
   *
   * @param toolName - 工具名称
   * @param denyList - 权限拒绝列表（来自 ForkContext.injectedPermissionDenyList）
   * @returns 是否被拒绝
   */
  isToolDenied(toolName: string, denyList: string[]): boolean {
    return denyList.includes(toolName)
  }

  /**
   * 创建带权限检查的子 Agent 执行包装
   *
   * 在子 Agent 执行工具前，检查该工具是否在 deny 列表中。
   * 如果被拒绝，记录警告日志并跳过执行。
   *
   * @param forkContext - Fork 上下文（包含 injectedPermissionDenyList）
   * @param toolName - 待执行的工具名称
   * @returns 是否允许执行
   */
  checkSubAgentPermission(forkContext: ForkContext, toolName: string): boolean {
    if (this.isToolDenied(toolName, forkContext.injectedPermissionDenyList)) {
      logger.warn(
        `子 Agent 权限拒绝：工具 "${toolName}" 在父 Agent 的 deny 列表中，禁止执行`,
      )
      return false
    }
    return true
  }

  /**
   * 将权限拒绝列表应用到 CheckpointWriterAgent
   *
   * 从 ForkContext 的 tools 中移除 deny 列表中的工具，
   * 确保子 Agent 无法调用被父 Agent 拒绝的工具。
   *
   * @param writer - CheckpointWriterAgent 实例
   * @param denyList - 权限拒绝列表
   */
  private applyDenyListToWriter(writer: CheckpointWriterAgent, denyList: string[]): void {
    if (denyList.length === 0) return

    // 通过 writer 的 forkContext 移除被拒绝的工具
    const forkContext = (writer as unknown as { forkContext: ForkContext }).forkContext
    if (forkContext?.tools) {
      for (const deniedTool of denyList) {
        if (forkContext.tools.has(deniedTool)) {
          forkContext.tools.delete(deniedTool)
          logger.warn(
            `子 Agent 权限过滤：已从子 Agent 工具列表中移除被拒绝的工具 "${deniedTool}"`,
          )
        }
      }
    }
  }

  /**
   * 将 leaf 角色禁用工具列表应用到 CheckpointWriterAgent
   *
   * 从 ForkContext 的 tools 中移除 leaf 角色禁用的工具，
   * 确保 leaf 角色的子 Agent 无法调用这些工具。
   *
   * @param writer - CheckpointWriterAgent 实例
   * @param disabledTools - 禁用的工具列表
   */
  private applyLeafDisabledToolsToWriter(writer: CheckpointWriterAgent, disabledTools: string[]): void {
    if (disabledTools.length === 0) return

    const forkContext = (writer as unknown as { forkContext: ForkContext }).forkContext
    if (forkContext?.tools) {
      for (const disabledTool of disabledTools) {
        if (forkContext.tools.has(disabledTool)) {
          forkContext.tools.delete(disabledTool)
          logger.warn(
            `leaf 角色工具过滤：已从子 Agent 工具列表中移除禁用的工具 "${disabledTool}"`,
          )
        }
      }
    }
  }

  // ─── Background Task 方法 ──────────────────────────────────

  /**
   * 启动后台 Agent（fire-and-forget）
   *
   * 启动子 Agent 后立即返回 task ID，不等待完成。
   * 子 Agent 执行过程中通过 WebSocket 推送进度。
   *
   * @param description - 任务描述
   * @param forkContext - Fork 上下文
   * @param llmClient - LLM 客户端实例
   * @returns task ID
   */
  async spawnBackgroundAgent(
    description: string,
    forkContext: ForkContext,
    llmClient: LLMClient,
  ): Promise<string> {
    // 检查派生深度限制（从 ForkContext 中读取 currentDepth）
    const forkDepth = forkContext.currentDepth ?? this.currentDepth
    if (forkDepth >= this.maxSpawnDepth) {
      throw new Error(`ForkAgentManager: 已达到最大派生深度 ${this.maxSpawnDepth}，无法创建子 Agent`)
    }

    // 检查并发 fork 限制
    if (this.activeForkCount >= this.maxConcurrentForks) {
      throw new Error(
        `并发限制：当前已有 ${this.activeForkCount} 个活跃 fork，最大允许 ${this.maxConcurrentForks} 个，无法启动新的后台 Agent`,
      )
    }

    const taskId = `bg-${Date.now()}-${randomUUID()}`

    // 创建子 Session
    const subSession = this.isolator.createSubSession(
      forkContext.watermarkMsgID,
      forkContext.watermarkMsgID,
    )

    // 初始化后台任务信息
    const taskInfo: BackgroundTaskInfo = {
      taskId,
      description,
      status: 'running',
      startedAt: Date.now(),
      completedAt: null,
      sessionId: subSession.sessionId,
      result: null,
      error: null,
    }

    this.backgroundTasks.set(taskId, taskInfo)

    // 后台启动 Checkpoint Writer 执行子任务
    const writer = new CheckpointWriterAgent(
      forkContext,
      llmClient,
      '', // 后台任务不需要工作目录
    )

    // 注入权限拒绝列表到子 Agent 的工具过滤
    this.applyDenyListToWriter(writer, forkContext.injectedPermissionDenyList)

    this.activeWriters.set(subSession.sessionId, writer)
    this.activeForkCount++

    // 不 await，后台执行
    writer.execute()
      .then((artifacts) => {
        taskInfo.status = 'completed'
        taskInfo.completedAt = Date.now()
        taskInfo.result = artifacts.checkpointMd

        // 推送后台任务进度事件
        this.emitStatus({
          type: 'background:progress',
          sessionId: subSession.sessionId,
          data: { taskId, status: 'completed', progress: 100 },
        })

        // 推送后台任务完成事件
        this.emitStatus({
          type: 'background:complete',
          sessionId: subSession.sessionId,
          data: { taskId, artifacts },
        })
      })
      .catch((error) => {
        taskInfo.status = 'error'
        taskInfo.completedAt = Date.now()
        taskInfo.error = error instanceof Error ? error.message : String(error)

        // 推送后台任务错误事件
        this.emitStatus({
          type: 'background:error',
          sessionId: subSession.sessionId,
          data: { taskId, error: taskInfo.error },
        })
      })
      .finally(() => {
        // 清理子 Session
        this.isolator.cleanupSubSession(subSession.sessionId)
        this.activeWriters.delete(subSession.sessionId)
        this.activeForkCount--
      })

    return taskId
  }

  /**
   * 获取后台任务状态
   *
   * @param taskId - 任务 ID
   * @returns 后台任务信息，不存在则返回 undefined
   */
  getBackgroundTask(taskId: string): BackgroundTaskInfo | undefined {
    return this.backgroundTasks.get(taskId)
  }

  /**
   * 获取所有后台任务
   *
   * @returns 后台任务信息列表
   */
  getAllBackgroundTasks(): BackgroundTaskInfo[] {
    return Array.from(this.backgroundTasks.values())
  }

  /**
   * 等待后台任务完成（带超时）
   *
   * 轮询检查任务状态，直到任务完成或超时。
   * 默认超时时间为 60 秒。
   *
   * @param taskId - 任务 ID
   * @param timeout - 超时时间（毫秒），默认 60000
   * @returns 后台任务信息
   * @throws 任务不存在或超时时抛出错误
   */
  async waitForBackgroundTask(
    taskId: string,
    timeout: number = 60_000,
  ): Promise<BackgroundTaskInfo> {
    const task = this.backgroundTasks.get(taskId)
    if (!task) {
      throw new Error(`后台任务 "${taskId}" 不存在`)
    }

    // 如果已经完成，直接返回
    if (task.status !== 'running') {
      return task
    }

    // 轮询等待
    const startTime = Date.now()
    const pollInterval = 200 // 200ms 轮询间隔

    while (Date.now() - startTime < timeout) {
      if (task.status !== 'running') {
        return task
      }
      await new Promise(resolve => setTimeout(resolve, pollInterval))
    }

    // 超时处理
    task.status = 'timeout'
    task.completedAt = Date.now()
    task.error = `后台任务等待超时（${timeout}ms）`

    return task
  }

  // ─── A8: Worktree 方法 ──────────────────────────────────

  /**
   * A8: 合并 worktree 变更
   *
   * 将指定 fork 的 worktree 变更合并回原始项目。
   *
   * @param watermarkId - 水印 ID（ForkContext 中的标识）
   * @returns 合并结果
   */
  async mergeWorktree(watermarkId: string): Promise<import('./types.js').WorktreeMergeResult> {
    return this.contextBuilder.mergeWorktree(watermarkId)
  }

  /**
   * A8: 移除 worktree
   *
   * 清理指定 fork 的 git worktree。
   *
   * @param watermarkId - 水印 ID
   */
  async removeWorktree(watermarkId: string): Promise<void> {
    return this.contextBuilder.removeWorktree(watermarkId)
  }

  /**
   * A8: 获取活跃的 worktree 列表
   */
  getActiveWorktrees(): import('./types.js').WorktreeInfo[] {
    return this.contextBuilder.getActiveWorktrees()
  }

  /**
   * A8: 清理所有活跃的 worktree
   */
  async cleanupAllWorktrees(): Promise<number> {
    return this.contextBuilder.cleanupAllWorktrees()
  }

  /**
   * A8: 获取默认隔离模式
   */
  getDefaultIsolation(): ForkIsolationMode {
    return this.defaultIsolation
  }

  /**
   * A8: 设置默认隔离模式
   */
  setDefaultIsolation(isolation: ForkIsolationMode): void {
    this.defaultIsolation = isolation
    this.contextBuilder.setDefaultIsolation(isolation)
  }

  // ─── P1-10 修复：共享深度状态方法 ──────────────────────────

  /**
   * P2-22 修复：将 fork 请求加入排队等待
   *
   * 当并发 fork 数量达到上限时，新的请求加入排队队列。
   * 当有 fork 完成释放名额时，自动处理队列中的下一个请求。
   */
  private async enqueueFork(
    parentState: AgentLoopState,
    llmClient: LLMClient,
    isolation: ForkIsolationMode,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.forkQueue.push({
        execute: async () => {
          await this.triggerCheckpoint(parentState, llmClient, isolation)
        },
        resolve,
        reject,
      })
      logger.info(
        `P2-22: Fork 请求已排队（队列长度: ${this.forkQueue.length}），sessionId=${parentState.sessionId}`
      )
    })
  }

  /**
   * P2-22 修复：处理排队队列
   *
   * 当有 fork 完成释放名额时调用，处理队列中的下一个请求。
   */
  private processForkQueue(): void {
    if (this.queueProcessing || this.forkQueue.length === 0) return
    if (this.activeForkCount >= this.maxConcurrentForks) return

    this.queueProcessing = true
    const item = this.forkQueue.shift()
    if (!item) {
      this.queueProcessing = false
      return
    }

    item.execute()
      .then(() => item.resolve())
      .catch((error) => item.reject(error instanceof Error ? error : new Error(String(error))))
      .finally(() => {
        this.queueProcessing = false
        // 继续处理队列中的下一个
        this.processForkQueue()
      })
  }

  /**
   * 从共享文件加载深度状态
   */
  private loadSharedDepth(): void {
    try {
      if (fs.existsSync(this.depthStatePath)) {
        const content = fs.readFileSync(this.depthStatePath, 'utf-8')
        const data = JSON.parse(content) as { currentDepth: number; updatedAt: number }
        if (typeof data.currentDepth === 'number' && data.currentDepth >= 0) {
          this.currentDepth = data.currentDepth
        }
      }
    } catch {
      // 加载失败时保持默认值 0
    }
  }

  /**
   * 持久化深度状态到共享文件
   */
  private persistSharedDepth(): void {
    try {
      const dir = path.dirname(this.depthStatePath)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      fs.writeFileSync(
        this.depthStatePath,
        JSON.stringify({ currentDepth: this.currentDepth, updatedAt: Date.now() }),
        'utf-8',
      )
    } catch {
      // 持久化失败不影响主流程
    }
  }
}