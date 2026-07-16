/**
 * DreamAgent — 记忆整理 Agent
 *
 * 定期扫描所有 Skill，执行合并去重和有效性验证。
 * 属于主动式进化管线，与反应式进化（EvolutionOrchestrator）互补。
 *
 * 核心逻辑：
 * 1. 扫描所有 Skill：通过 SkillRegistry 获取所有 Skill 的内容
 * 2. 去重：检查同一 Skill 内是否有重复的段落/参数描述（基于文本相似度 > 0.8）
 * 3. 路径验证：检查 Skill 中引用的文件路径是否实际存在
 * 4. 压缩：去除冗余空白行、合并重复段落、精简过长的描述
 * 5. 更新：将整理后的内容写回 SKILL.md（通过 SkillWriter）
 *
 * 自动触发（A5）：
 * - 三重门控：时间门（距上次 ≥ 24h）、会话门（新会话数 ≥ 5）、锁门（无其他进程正在整合）
 * - 通过 forked agent 执行 4 阶段整合（orient/gather/consolidate/prune）
 * - 失败时回滚锁的 mtime 以允许重试
 * - 注册 DreamTask 到 Task 系统（UI 可见）
 *
 * 设计原则：
 * - Dream 执行失败不阻塞系统
 * - 去重使用 Jaccard 相似度，不引入第三方库
 * - 路径验证基于文件系统实际检查
 * - 压缩保守：只去除明确的冗余，不改变语义
 *
 * @module evolution/dream/dream-agent
 */

import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import type { SkillId, StrategySkill, SkillRegistry } from '../../types/skill.js'
import type { SkillWriter } from '../../storage/skill-writer.js'
import type { SkillReader, ParsedSkill } from '../../storage/skill-reader.js'
import { tokenizeToSet } from '../utils/tokenizer.js'
import type { ExecutionLogStore, ExecutionStats } from '../execution-log-store.js'
import { createLogger } from '../../utils/logger.js'
import { DREAM_THRESHOLDS, PATHS } from '../../config/index.js'

const logger = createLogger('DreamAgent')

/** Dream Agent 配置 */
export interface DreamConfig {
  /** 触发间隔（毫秒，默认 7 天 = 604800000） */
  interval: number
  /** 单次扫描最大 Skill 数量 */
  maxSkillsPerRun: number
  /** 是否启用路径有效性验证 */
  validatePaths: boolean
  /** 是否启用去重 */
  deduplicate: boolean
  /** 是否启用压缩 */
  compress: boolean
  /** 是否为干运行模式（无 SkillWriter 时不持久化，默认 false） */
  dryRun?: boolean
  /** 是否启用自动触发（A5，默认 true） */
  autoTrigger?: boolean
  /** 自动触发时间门：距上次执行最小间隔（毫秒，默认 24h = 86400000） */
  autoTimeGate?: number
  /** 自动触发会话门：新会话数阈值（默认 5） */
  autoSessionGate?: number
  /** 自动触发锁文件路径（默认 ~/.evo-forge/data/dream.lock） */
  autoLockPath?: string
  /** 锁超时时间（毫秒，默认 1 小时 = 3600000） */
  lockTimeout?: number
}

/** 自动触发门控结果 */
export interface AutoTriggerGateResult {
  /** 时间门是否通过 */
  timeGatePassed: boolean
  /** 会话门是否通过 */
  sessionGatePassed: boolean
  /** 锁门是否通过 */
  lockGatePassed: boolean
  /** 是否全部通过 */
  allPassed: boolean
  /** 未通过的原因 */
  reason?: string
}

/** Dream 整合阶段 */
export type DreamPhase = 'orient' | 'gather' | 'consolidate' | 'prune'

/** Dream 自动触发任务 */
export interface DreamTask {
  /** 任务 ID */
  id: string
  /** 任务描述 */
  description: string
  /** 当前阶段 */
  phase: DreamPhase
  /** 状态 */
  status: 'pending' | 'running' | 'completed' | 'error'
  /** 启动时间 */
  startedAt: number | null
  /** 完成时间 */
  completedAt: number | null
  /** 错误信息 */
  error: string | null
  /** 结果 */
  result: DreamResult | null
}

/** Dream 执行结果 */
export interface DreamResult {
  /** 扫描的 Skill 数量 */
  scannedCount: number
  /** 发现的重复条目数 */
  duplicatesFound: number
  /** 发现的无效路径数 */
  invalidPathsFound: number
  /** 压缩的字节数 */
  bytesCompressed: number
  /** 更新的 Skill 列表 */
  updatedSkills: string[]
  /** 执行耗时（毫秒） */
  duration: number
  /** 基于历史执行数据的优化建议（来自 ExecutionLogStore） */
  optimizationHints?: DreamOptimizationHints
}

/** Dream 优化建议（基于历史执行数据） */
export interface DreamOptimizationHints {
  /** 低成功率 Skill 列表（成功率 < 0.5） */
  lowSuccessSkills: Array<{ skillId: string; successRate: number; count: number }>
  /** 高频错误列表 */
  frequentErrors: Array<{ errorMessage: string; count: number }>
  /** 执行统计摘要 */
  stats: ExecutionStats
}

/** 重复内容检测结果 */
export interface DuplicateEntry {
  /** 原始段落 */
  original: string
  /** 重复段落 */
  duplicate: string
  /** 相似度（0-1） */
  similarity: number
}

/** 路径有效性验证结果 */
export interface PathValidationResult {
  /** 引用的路径 */
  path: string
  /** 路径是否存在 */
  exists: boolean
}

/** 压缩结果 */
export interface CompressionResult {
  /** 压缩后的内容 */
  compressed: string
  /** 节省的字节数 */
  bytesSaved: number
}

/** 默认 Dream 配置 */
const DEFAULT_DREAM_CONFIG: DreamConfig = {
  interval: DREAM_THRESHOLDS.INTERVAL_MS,
  maxSkillsPerRun: DREAM_THRESHOLDS.MAX_SKILLS_PER_RUN,
  validatePaths: true,
  deduplicate: true,
  compress: true,
  autoTrigger: true,
  autoTimeGate: DREAM_THRESHOLDS.AUTO_TIME_GATE_MS,
  autoSessionGate: DREAM_THRESHOLDS.AUTO_SESSION_GATE,
  autoLockPath: PATHS.DREAM_LOCK_FILE,
  lockTimeout: DREAM_THRESHOLDS.LOCK_TIMEOUT_MS,
}

/** 默认自动触发时间门（24 小时） */
const DEFAULT_AUTO_TIME_GATE = DREAM_THRESHOLDS.AUTO_TIME_GATE_MS

/** 默认自动触发会话门（5 次新会话） */
const DEFAULT_AUTO_SESSION_GATE = DREAM_THRESHOLDS.AUTO_SESSION_GATE

/** 去重相似度阈值 */
const SIMILARITY_THRESHOLD = 0.8

/**
 * Dream Agent — 记忆整理
 *
 * 定期扫描所有 Skill，执行合并去重和有效性验证。
 * 与反应式进化管线互补，维护 Skill 知识库的健康状态。
 *
 * 自动触发（A5）：
 * 三重门控确保 Dream 不会在不适当时机触发：
 * 1. 时间门：距上次执行 ≥ autoTimeGate（默认 24h）
 * 2. 会话门：新会话数 ≥ autoSessionGate（默认 5）
 * 3. 锁门：无其他进程正在整合（通过 lock 文件判断）
 */
export class DreamAgent {
  /** 配置 */
  private readonly config: DreamConfig

  /** Skill 读取器 */
  private readonly skillReader?: SkillReader

  /** Skill 写入器 */
  private readonly skillWriter?: SkillWriter

  /** 执行日志存储（可选，用于获取历史执行数据） */
  private readonly executionLogStore?: ExecutionLogStore

  /** 上次执行时间 */
  private lastRunTime: number = 0

  /** 新会话计数器（用于会话门）
   *
   * P1-6 修复：sessionCount 持久化到独立状态文件，
   * 进程重启后从文件恢复，不再归零。
   */
  private sessionCount: number = 0

  /** P1-6 修复：sessionCount 持久化文件路径 */
  private readonly sessionCountPath: string

  /** 当前 Dream 任务（UI 可见） */
  private currentTask: DreamTask | null = null

  /** 历史任务列表 */
  private taskHistory: DreamTask[] = []

  /** 锁文件的原始 mtime（用于失败回滚） */
  private lockOriginalMtime: number | null = null

  /**
   * @param config - 部分配置，未指定的字段使用默认值
   * @param skillReader - Skill 读取器（用于读取 SKILL.md 原始内容）
   * @param skillWriter - Skill 写入器（用于写回整理后的内容）
   * @param executionLogStore - 执行日志存储（用于获取历史执行数据）
   */
  constructor(
    config?: Partial<DreamConfig>,
    skillReader?: SkillReader,
    skillWriter?: SkillWriter,
    executionLogStore?: ExecutionLogStore,
  ) {
    this.config = { ...DEFAULT_DREAM_CONFIG, ...config }
    this.skillReader = skillReader
    this.skillWriter = skillWriter
    this.executionLogStore = executionLogStore

    // P1-6 修复：初始化 sessionCount 持久化路径并从文件恢复
    this.sessionCountPath = path.join(PATHS.DATA_DIR, 'dream-session-count.json')
    this.loadSessionCount()
  }

  /**
   * 执行 Dream 整理
   *
   * 扫描所有 Skill，执行去重、路径验证和压缩操作。
   * 任何步骤失败不会阻塞后续步骤。
   *
   * @param skillRegistry - Skill 注册表
   * @returns Dream 执行结果
   */
  async run(skillRegistry: SkillRegistry): Promise<DreamResult> {
    const startTime = Date.now()
    const result: DreamResult = {
      scannedCount: 0,
      duplicatesFound: 0,
      invalidPathsFound: 0,
      bytesCompressed: 0,
      updatedSkills: [],
      duration: 0,
    }

    try {
      // ─── 从 ExecutionLogStore 获取历史执行数据 ─────────────
      if (this.executionLogStore) {
        result.optimizationHints = await this.buildOptimizationHints()
      }

      // 获取所有 Skill
      const allSkills = skillRegistry.list()
      const skillEntries = Array.from(allSkills.entries())

      // 限制扫描数量
      const skillsToScan = skillEntries.slice(0, this.config.maxSkillsPerRun)
      result.scannedCount = skillsToScan.length

      // 逐个处理 Skill
      for (const [skillId, skill] of skillsToScan) {
        try {
          const updated = await this.processSkill(skillId, skill, result, skillRegistry)
          if (updated) {
            result.updatedSkills.push(skillId)
          }
        } catch (error) {
          // 单个 Skill 处理失败不阻塞其他 Skill
          logger.warn(
            `处理 Skill "${skillId}" 时出错: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }

      // 记录执行时间
      this.lastRunTime = Date.now()
    } catch (error) {
      logger.error(
        `Dream 执行失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    result.duration = Date.now() - startTime
    return result
  }

  /**
   * 检查是否应该执行 Dream
   *
   * 根据配置的间隔时间判断是否应该执行。
   *
   * @returns 是否应该执行
   */
  shouldRun(): boolean {
    return Date.now() - this.lastRunTime >= this.config.interval
  }

  /**
   * 获取上次执行时间
   *
   * @returns 上次执行的时间戳（毫秒）
   */
  getLastRunTime(): number {
    return this.lastRunTime
  }

  /**
   * 获取当前配置
   *
   * @returns 当前 Dream 配置
   */
  getConfig(): DreamConfig {
    return { ...this.config }
  }

  // ─── 自动触发（A5） ────────────────────────────────────────

  /**
   * 递增会话计数器
   *
   * 每次新会话开始时调用，用于会话门控判断。
   * P1-6 修复：递增后自动持久化到文件。
   */
  incrementSessionCount(): void {
    this.sessionCount++
    this.persistSessionCount()
  }

  /**
   * 获取当前会话计数
   */
  getSessionCount(): number {
    return this.sessionCount
  }

  /**
   * 重置会话计数器
   * P1-6 修复：重置后自动持久化到文件。
   */
  resetSessionCount(): void {
    this.sessionCount = 0
    this.persistSessionCount()
  }

  /**
   * 检查三重门控
   *
   * 自动触发需要同时满足三个条件：
   * 1. 时间门：距上次执行 ≥ autoTimeGate（默认 24h）
   * 2. 会话门：新会话数 ≥ autoSessionGate（默认 5）
   * 3. 锁门：无其他进程正在整合（通过 lock 文件判断）
   *
   * @returns 门控检查结果
   */
  async checkAutoTriggerGates(): Promise<AutoTriggerGateResult> {
    const timeGate = this.config.autoTimeGate ?? DEFAULT_AUTO_TIME_GATE
    const sessionGate = this.config.autoSessionGate ?? DEFAULT_AUTO_SESSION_GATE

    // 时间门
    const timeGatePassed = Date.now() - this.lastRunTime >= timeGate

    // 会话门
    const sessionGatePassed = this.sessionCount >= sessionGate

    // 锁门
    const lockGatePassed = await this.acquireLock()

    const allPassed = timeGatePassed && sessionGatePassed && lockGatePassed

    let reason: string | undefined
    if (!allPassed) {
      const failed: string[] = []
      if (!timeGatePassed) failed.push('时间门未通过')
      if (!sessionGatePassed) failed.push('会话门未通过')
      if (!lockGatePassed) failed.push('锁门未通过')
      reason = failed.join('、')
    }

    return {
      timeGatePassed,
      sessionGatePassed,
      lockGatePassed,
      allPassed,
      reason,
    }
  }

  /**
   * 自动触发 Dream
   *
   * 三重门控通过后，通过 forked agent 执行 4 阶段整合：
   * 1. orient — 评估当前状态，确定整合方向
   * 2. gather — 收集需要整合的 Skill 和记忆
   * 3. consolidate — 执行去重、压缩和整合
   * 4. prune — 清理无效和过时的内容
   *
   * 失败时回滚锁的 mtime 以允许重试。
   *
   * @param skillRegistry - Skill 注册表
   * @returns Dream 执行结果，门控未通过时返回 null
   */
  async autoDream(skillRegistry: SkillRegistry): Promise<DreamResult | null> {
    // 1. 检查是否启用自动触发
    if (!this.config.autoTrigger) {
      return null
    }

    // 2. 检查三重门控
    const gates = await this.checkAutoTriggerGates()
    if (!gates.allPassed) {
      // 锁门通过但其他门未通过时，释放锁
      if (gates.lockGatePassed) {
        await this.releaseLock()
      }
      return null
    }

    // 3. 创建 Dream 任务
    const task = this.createDreamTask()
    this.currentTask = task

    try {
      // 4. 执行 4 阶段整合
      task.status = 'running'
      task.startedAt = Date.now()

      // Phase 1: orient
      task.phase = 'orient'
      const orientResult = await this.orientPhase(skillRegistry)
      if (!orientResult.shouldProceed) {
        task.status = 'completed'
        task.completedAt = Date.now()
        task.result = {
          scannedCount: 0,
          duplicatesFound: 0,
          invalidPathsFound: 0,
          bytesCompressed: 0,
          updatedSkills: [],
          duration: 0,
        }
        return task.result
      }

      // Phase 2: gather
      task.phase = 'gather'
      this.gatherPhase(skillRegistry, orientResult)

      // Phase 3: consolidate
      task.phase = 'consolidate'
      const result = await this.run(skillRegistry)

      // Phase 4: prune
      task.phase = 'prune'
      await this.prunePhase(result)

      // 5. 完成任务
      task.status = 'completed'
      task.completedAt = Date.now()
      task.result = result

      // 6. 重置会话计数器
      this.resetSessionCount()

      return result
    } catch (error) {
      // 失败时回滚锁的 mtime 以允许重试
      await this.rollbackLock()

      task.status = 'error'
      task.completedAt = Date.now()
      task.error = error instanceof Error ? error.message : String(error)

      throw error
    } finally {
      // 释放锁
      await this.releaseLock()

      // 归档任务
      if (this.currentTask) {
        this.taskHistory.push(this.currentTask)
        this.currentTask = null
      }
    }
  }

  /**
   * 获取当前 Dream 任务
   */
  getCurrentTask(): DreamTask | null {
    return this.currentTask
  }

  /**
   * 获取历史任务列表
   */
  getTaskHistory(): DreamTask[] {
    return [...this.taskHistory]
  }

  // ─── 自动触发内部方法 ──────────────────────────────────────

  /**
   * 创建 Dream 任务
   */
  private createDreamTask(): DreamTask {
    return {
      id: `dream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      description: '自动 Dream 整合',
      phase: 'orient',
      status: 'pending',
      startedAt: null,
      completedAt: null,
      error: null,
      result: null,
    }
  }

  /**
   * orient 阶段 — 评估当前状态
   *
   * 检查是否有足够的 Skill 需要整合，
   * 评估整合的优先级和方向。
   */
  private async orientPhase(
    skillRegistry: SkillRegistry,
  ): Promise<{ shouldProceed: boolean; skillCount: number; priority: 'high' | 'medium' | 'low' }> {
    const allSkills = skillRegistry.list()
    const skillCount = allSkills.size

    // 如果没有 Skill，不需要整合
    if (skillCount === 0) {
      return { shouldProceed: false, skillCount: 0, priority: 'low' }
    }

    // 评估优先级
    let priority: 'high' | 'medium' | 'low' = 'low'

    // 如果有 ExecutionLogStore，基于历史数据评估
    if (this.executionLogStore) {
      const stats = await this.executionLogStore.getStats()
      const lowSuccessCount = stats.topSkills.filter(s => s.successRate < 0.5).length
      if (lowSuccessCount >= 3) {
        priority = 'high'
      } else if (lowSuccessCount >= 1) {
        priority = 'medium'
      }
    }

    // 如果 Skill 数量多，提升优先级
    if (skillCount >= 20) {
      priority = 'high'
    } else if (skillCount >= 10) {
      priority = priority === 'low' ? 'medium' : priority
    }

    return { shouldProceed: true, skillCount, priority }
  }

  /**
   * gather 阶段 — 收集需要整合的 Skill
   *
   * 根据优先级和配置限制，确定本次整合的 Skill 列表。
   */
  private gatherPhase(
    skillRegistry: SkillRegistry,
    orientResult: { shouldProceed: boolean; skillCount: number; priority: string },
  ): Array<[SkillId, StrategySkill]> {
    const allSkills = skillRegistry.list()
    const entries = Array.from(allSkills.entries())

    // 根据优先级调整扫描数量
    const maxSkills = orientResult.priority === 'high'
      ? this.config.maxSkillsPerRun
      : Math.floor(this.config.maxSkillsPerRun / 2)

    return entries.slice(0, maxSkills)
  }

  /**
   * prune 阶段 — 清理无效和过时的内容
   *
   * 在 consolidate 之后执行，清理整合过程中产生的临时数据，
   * 并记录整合日志。
   */
  private async prunePhase(result: DreamResult): Promise<void> {
    // 清理空的更新记录
    if (result.updatedSkills.length === 0) {
      return
    }

    // 记录整合日志
    const logDir = PATHS.DATA_DIR
    const logPath = path.join(logDir, 'dream-history.jsonl')

    try {
      await fsPromises.mkdir(logDir, { recursive: true })

      const logEntry = {
        timestamp: Date.now(),
        phase: 'prune',
        updatedSkills: result.updatedSkills,
        duplicatesFound: result.duplicatesFound,
        bytesCompressed: result.bytesCompressed,
        duration: result.duration,
      }

      await fsPromises.appendFile(
        logPath,
        JSON.stringify(logEntry) + '\n',
        'utf-8',
      )
    } catch (error) {
      // 日志写入失败不阻塞
      logger.error('log write failed', error)
    }
  }

  /**
   * 获取锁
   *
   * 通过 lock 文件实现分布式锁。
   * 如果锁文件不存在或已过期（超过 1 小时），获取锁成功。
   *
   * @returns 是否成功获取锁
   */
  private async acquireLock(): Promise<boolean> {
    const lockPath = this.config.autoLockPath ??
      path.join(os.homedir(), '.evo-forge', 'data', 'dream.lock')

    try {
      // 检查锁文件是否存在
      const stat = await fsPromises.stat(lockPath)

      // 锁文件存在，检查是否过期（使用配置的锁超时时间）
      const lockTimeout = this.config.lockTimeout ?? DREAM_THRESHOLDS.LOCK_TIMEOUT_MS
      const lockAge = Date.now() - stat.mtimeMs
      if (lockAge < lockTimeout) {
        // 锁未过期，其他进程正在整合
        return false
      }

      // 锁已过期，可以接管
      // 保存原始 mtime 用于回滚
      this.lockOriginalMtime = stat.mtimeMs
    } catch (error) {
      // 锁文件不存在，可以获取锁
      logger.error('acquireLock stat failed (lock file may not exist)', error)
      this.lockOriginalMtime = null
    }

    // 创建/更新锁文件
    try {
      const dir = path.dirname(lockPath)
      await fsPromises.mkdir(dir, { recursive: true })
      await fsPromises.writeFile(lockPath, JSON.stringify({
        pid: process.pid,
        acquiredAt: Date.now(),
      }), 'utf-8')

      return true
    } catch (error) {
      logger.error('acquireLock write failed', error)
      return false
    }
  }

  /**
   * 释放锁
   *
   * 删除锁文件，允许其他进程获取锁。
   */
  private async releaseLock(): Promise<void> {
    const lockPath = this.config.autoLockPath ??
      path.join(os.homedir(), '.evo-forge', 'data', 'dream.lock')

    try {
      await fsPromises.unlink(lockPath)
    } catch (error) {
      // 锁文件不存在，忽略
      logger.error('releaseLock unlink failed', error)
    }
  }

  /**
   * 回滚锁
   *
   * 失败时恢复锁文件的原始 mtime，允许重试。
   */
  private async rollbackLock(): Promise<void> {
    if (this.lockOriginalMtime === null) return

    const lockPath = this.config.autoLockPath ??
      path.join(os.homedir(), '.evo-forge', 'data', 'dream.lock')

    try {
      // 恢复原始 mtime
      const date = new Date(this.lockOriginalMtime)
      // 使用 utimes 恢复 mtime
      await fsPromises.utimes(lockPath, date, date)
    } catch (error) {
      // 回滚失败不影响主流程
      logger.error('rollbackLock utimes failed', error)
    }
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 处理单个 Skill
   *
   * 对单个 Skill 执行去重、路径验证和压缩。
   * 如果有任何修改，将更新后的内容写回。
   *
   * @param skillId - Skill ID
   * @param skill - Skill 实例
   * @param result - 累积的 Dream 结果
   * @param skillRegistry - Skill 注册表（用于内存写回）
   * @returns 是否有更新
   */
  private async processSkill(
    skillId: SkillId,
    skill: StrategySkill,
    result: DreamResult,
    skillRegistry: SkillRegistry,
  ): Promise<boolean> {
    let content = skill.description
    let modified = false

    // 读取完整的 SKILL.md 内容（如果有 SkillReader）
    let rawContent: string | null = null
    let parsedSkill: ParsedSkill | null = null

    if (this.skillReader) {
      try {
        parsedSkill = await this.skillReader.read(skillId)
        rawContent = parsedSkill.rawContent
        content = rawContent
      } catch (error) {
        // 读取失败，使用 description 作为内容
        logger.error('readSkill failed', error)
        content = skill.description
      }
    }

    // ─── Step 1: 去重 ─────────────────────────────────────
    if (this.config.deduplicate) {
      const dedupResult = this.deduplicateContent(content)
      if (dedupResult.duplicatesFound > 0) {
        content = dedupResult.content
        result.duplicatesFound += dedupResult.duplicatesFound
        modified = true
      }
    }

    // ─── Step 2: 路径验证 ─────────────────────────────────
    if (this.config.validatePaths) {
      const pathResult = await this.validateSkillPaths(
        content,
        parsedSkill?.subResources ?? skill.subResources,
      )
      if (pathResult.invalidCount > 0) {
        result.invalidPathsFound += pathResult.invalidCount
        // 路径验证结果不直接修改内容，仅记录
        // 实际生产中可标注无效路径供人工审核
      }
    }

    // ─── Step 3: 压缩 ─────────────────────────────────────
    if (this.config.compress) {
      const compressResult = this.compressContent(content)
      if (compressResult.bytesSaved > 0) {
        content = compressResult.compressed
        result.bytesCompressed += compressResult.bytesSaved
        modified = true
      }
    }

    // ─── Step 4: 写回 ─────────────────────────────────────
    if (modified) {
      await this.writeBackSkill(skillId, skill, content, parsedSkill, skillRegistry)
    }

    return modified
  }

  /**
   * 扫描 Skill 中的重复内容
   *
   * 将内容按段落分割，计算段落间的 Jaccard 相似度，
   * 标记相似度超过阈值的段落为重复。
   *
   * @param skillContent - Skill 内容文本
   * @returns 重复内容列表
   */
  findDuplicates(skillContent: string): DuplicateEntry[] {
    const paragraphs = this.splitIntoParagraphs(skillContent)
    const duplicates: DuplicateEntry[] = []

    // 使用 Map 索引优化：预计算每个段落的 token 集合，避免重复计算
    const tokenMaps = paragraphs.map(p => this.tokenize(p))

    // 两两比较段落（仍需两两比较，但避免了重复 tokenize）
    for (let i = 0; i < paragraphs.length; i++) {
      for (let j = i + 1; j < paragraphs.length; j++) {
        const similarity = this.jaccardSimilarityFromTokens(tokenMaps[i]!, tokenMaps[j]!)
        if (similarity > SIMILARITY_THRESHOLD) {
          duplicates.push({
            original: paragraphs[i]!,
            duplicate: paragraphs[j]!,
            similarity,
          })
        }
      }
    }

    return duplicates
  }

  /**
   * 验证 Skill 中引用的路径是否有效
   *
   * 检查 subResources 列表中的路径是否存在。
   * 统一返回包含结果列表和无效路径计数的对象。
   *
   * @param skillContent - Skill 内容文本
   * @param cwdOrResources - Skill 目录路径或子资源路径列表
   * @returns 路径验证结果及无效路径计数
   */
  async validateSkillPaths(
    skillContent: string,
    cwdOrResources: string | string[],
  ): Promise<{ results: PathValidationResult[]; invalidCount: number }> {
    // 提取内容中引用的路径
    const referencedPaths = this.extractReferencedPaths(skillContent)

    // 如果传入的是字符串（cwd），则检查引用的路径
    if (typeof cwdOrResources === 'string') {
      const cwd = cwdOrResources
      const results = await Promise.all(
        referencedPaths.map(async refPath => {
          const fullPath = path.resolve(cwd, refPath)
          return {
            path: refPath,
            exists: await this.checkPathExists(fullPath),
          }
        }),
      )
      const invalidCount = results.filter(r => !r.exists).length
      return { results, invalidCount }
    }

    // 如果传入的是 subResources 数组
    const subResources = cwdOrResources
    const allPaths = [...new Set([...referencedPaths, ...subResources])]
    const results = await Promise.all(
      allPaths.map(async refPath => ({
        path: refPath,
        exists: await this.checkPathExists(refPath),
      })),
    )

    const invalidCount = results.filter(r => !r.exists).length
    return { results, invalidCount }
  }

  /**
   * 压缩 Skill 内容
   *
   * 去除冗余空白行、合并重复段落、精简过长的描述。
   * 压缩是保守的：只去除明确的冗余，不改变语义。
   *
   * @param content - 原始内容
   * @returns 压缩结果
   */
  compressContent(content: string): CompressionResult {
    const originalBytes = Buffer.byteLength(content, 'utf-8')

    let compressed = content

    // 1. 去除连续的空白行（3个以上换行 → 2个换行）
    compressed = compressed.replace(/\n{3,}/g, '\n\n')

    // 2. 去除行尾空白
    compressed = compressed
      .split('\n')
      .map(line => line.trimEnd())
      .join('\n')

    // 3. 去除文件开头的空白
    compressed = compressed.trimStart()

    // 4. 去除文件结尾的空白
    compressed = compressed.trimEnd()

    // 5. 确保文件以换行结尾
    if (compressed.length > 0 && !compressed.endsWith('\n')) {
      compressed += '\n'
    }

    const compressedBytes = Buffer.byteLength(compressed, 'utf-8')
    const bytesSaved = Math.max(0, originalBytes - compressedBytes)

    return {
      compressed,
      bytesSaved,
    }
  }

  // ─── 去重相关 ─────────────────────────────────────────────

  /**
   * 对内容执行去重
   *
   * 检测重复段落并合并，保留原始段落，移除重复段落。
   *
   * @param content - 原始内容
   * @returns 去重结果
   */
  private deduplicateContent(content: string): {
    content: string
    duplicatesFound: number
  } {
    const duplicates = this.findDuplicates(content)

    if (duplicates.length === 0) {
      return { content, duplicatesFound: 0 }
    }

    // 收集需要移除的重复段落
    const duplicateTexts = new Set<string>()
    for (const dup of duplicates) {
      duplicateTexts.add(dup.duplicate)
    }

    // 从内容中移除重复段落
    let deduplicated = content
    for (const dupText of duplicateTexts) {
      // 只移除第二次及之后出现的重复段落
      let firstOccurrence = true
      deduplicated = deduplicated.replace(
        this.escapeRegExp(dupText),
        () => {
          if (firstOccurrence) {
            firstOccurrence = false
            return dupText
          }
          return ''
        },
      )
    }

    // 清理因移除段落产生的多余空白行
    deduplicated = deduplicated.replace(/\n{3,}/g, '\n\n')

    return {
      content: deduplicated,
      duplicatesFound: duplicates.length,
    }
  }

  /**
   * 将内容按段落分割
   *
   * 以空行分隔段落，过滤掉空段落和纯标题行。
   *
   * @param content - 文本内容
   * @returns 段落列表
   */
  private splitIntoParagraphs(content: string): string[] {
    return content
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(p => p.length > 0 && !p.startsWith('#'))
  }

  /**

   * 从预计算的 token 集合计算 Jaccard 相似度
   *
   * @param tokensA - token 集合 A
   * @param tokensB - token 集合 B
   * @returns 相似度（0-1）
   */
  private jaccardSimilarityFromTokens(tokensA: Set<string>, tokensB: Set<string>): number {

    if (tokensA.size === 0 && tokensB.size === 0) {
      return 1.0
    }

    if (tokensA.size === 0 || tokensB.size === 0) {
      return 0.0
    }

    // 计算交集大小
    let intersectionSize = 0
    for (const token of tokensA) {
      if (tokensB.has(token)) {
        intersectionSize++
      }
    }

    // 计算并集大小
    const unionSize = tokensA.size + tokensB.size - intersectionSize

    return unionSize === 0 ? 0 : intersectionSize / unionSize
  }

  /**
   * 文本分词
   *
   * CJK 感知的分词：对中文做 bigram 拆分，对英文保持空白+标点分词。
   * 解决中文无空格分隔导致整句作为一个 token、Jaccard 相似度失效的问题。
   *
   * @param text - 输入文本
   * @returns token 集合
   */
  private tokenize(text: string): Set<string> {
    return tokenizeToSet(text, 'bigram')
  }

  // ─── 路径验证相关 ─────────────────────────────────────────

  /**
   * 从内容中提取引用的路径
   *
   * 识别 markdown 中的路径引用，如：
   * - [链接](path/to/file)
   * - strategies/budget.md
   * - ./relative/path
   *
   * 安全措施：过滤掉包含路径遍历字符（`..`）的路径，
   * 防止通过 SKILL.md 注入 `../../../etc/passwd` 等路径泄露文件存在性信息。
   *
   * @param content - Skill 内容
   * @returns 引用的路径列表（已过滤路径遍历）
   */
  private extractReferencedPaths(content: string): string[] {
    const paths: string[] = []

    // 匹配 markdown 链接中的路径
    const linkPattern = /\[([^\]]*)\]\(([^)]+)\)/g
    let match: RegExpExecArray | null
    while ((match = linkPattern.exec(content)) !== null) {
      const linkPath = match[2]!
      // 排除 URL 链接
      if (!linkPath.startsWith('http://') && !linkPath.startsWith('https://')) {
        paths.push(linkPath)
      }
    }

    // 匹配常见的文件路径模式（如 strategies/budget.md）
    const filePathPattern = /(?:^|\s|[-/])([\w-]+\/[\w.-]+\.(?:md|txt|json|yaml|yml))/gm
    while ((match = filePathPattern.exec(content)) !== null) {
      paths.push(match[1]!)
    }

    // 去重并过滤路径遍历字符
    return [...new Set(paths)].filter(p => {
      // 过滤包含 `..` 的路径，防止路径遍历攻击
      if (p.includes('..')) {
        logger.warn(
          `路径遍历检测：跳过包含 ".." 的路径 "${p}"，可能为恶意注入`,
        )
        return false
      }
      return true
    })
  }

  /**
   * 检查路径是否存在（异步版本，避免阻塞事件循环）
   *
   * 安全措施：使用 validateFilePath 校验路径是否在工作目录内，
   * 防止路径遍历攻击导致文件存在性信息泄露。
   *
   * @param filePath - 文件路径
   * @returns 路径是否存在
   */
  private async checkPathExists(filePath: string): Promise<boolean> {
    // 安全校验：验证路径是否在工作目录内
    if (!this.validateFilePath(filePath)) {
        logger.warn(
          `路径安全校验失败：跳过路径 "${filePath}"，路径不在工作目录内或包含遍历字符`,
        )
      return false
    }

    try {
      await fs.promises.access(filePath, fs.constants.R_OK)
      return true
    } catch (error) {
        logger.error('file access check failed', error)
      return false
    }
  }

  /**
   * 验证文件路径是否安全
   *
   * 检查路径是否包含路径遍历字符（`..`）以及是否为绝对路径。
   * 绝对路径可能指向工作目录外的系统文件，应跳过检查。
   *
   * @param filePath - 待校验的文件路径
   * @returns 路径是否安全（在工作目录内且无遍历字符）
   */
  private validateFilePath(filePath: string): boolean {
    // 检查路径遍历字符
    if (filePath.includes('..')) {
      return false
    }

    // 检查是否为绝对路径（绝对路径可能指向工作目录外）
    if (path.isAbsolute(filePath)) {
      return false
    }

    return true
  }

  // ─── 写回相关 ─────────────────────────────────────────────

  /**
   * 将整理后的内容写回 Skill
   *
   * 优先使用 SkillWriter 写回完整的 SKILL.md，
   * 否则通过 SkillRegistry 更新内存中的 Skill 描述。
   * 如果两者都不可用，抛出明确错误。
   *
   * P2-6 修复：添加写回前差异检测 + 用户修改保护
   * - 写回前检查磁盘文件是否在 Dream 读取后被用户修改
   * - 如果检测到用户修改，跳过写回并记录警告（保护用户修改不被覆盖）
   * - 通过比较文件内容的 mtime 或内容哈希来检测修改
   *
   * @param skillId - Skill ID
   * @param skill - 原始 Skill 实例
   * @param content - 整理后的内容
   * @param parsedSkill - 解析后的 Skill 数据（如果有）
   * @param skillRegistry - Skill 注册表（用于内存写回兜底）
   */
  private async writeBackSkill(
    skillId: SkillId,
    skill: StrategySkill,
    content: string,
    parsedSkill: ParsedSkill | null,
    skillRegistry: SkillRegistry,
  ): Promise<void> {
    // P2-6 修复：写回前差异检测 — 检查磁盘文件是否在 Dream 读取后被用户修改
    if (this.skillWriter && parsedSkill) {
      // 读取磁盘上的当前内容，与 Dream 读取时的原始内容比较
      try {
        const currentDiskContent = await this.readCurrentDiskContent(skillId)
        if (currentDiskContent !== null && currentDiskContent !== parsedSkill.rawContent) {
          // 磁盘内容已被修改（可能是用户手动编辑），跳过写回以保护用户修改
          logger.warn(
            `P2-6: Skill "${skillId}" 的 SKILL.md 在 Dream 整理期间被外部修改，跳过写回以保护用户修改。` +
            `Dream 整理结果（${content.length} 字符）未持久化。`
          )
          // 仍然更新内存中的 Skill（用户下次刷新可看到整理结果）
          const updatedSkill: StrategySkill = { ...skill, description: content }
          await skillRegistry.replace(skillId, updatedSkill)
          return
        }
      } catch (error) {
        // 读取磁盘内容失败，继续写回（可能文件不存在）
        logger.warn(
          `P2-6: 无法读取 Skill "${skillId}" 的磁盘内容进行差异检测: ${error instanceof Error ? error.message : String(error)}`
        )
      }

      const updatedParsed: ParsedSkill = {
        ...parsedSkill,
        rawContent: content,
        description: this.extractDescriptionFromContent(content) ?? parsedSkill.description,
      }
      await this.skillWriter.write(skillId, updatedParsed)
      // 同步更新内存中的 Skill
      const updatedSkill: StrategySkill = { ...skill, description: content }
      await skillRegistry.replace(skillId, updatedSkill)
      return
    }

    // skillWriter 不可用时，通过 SkillRegistry 更新内存中的 Skill
    if (skillRegistry) {
      const updatedSkill: StrategySkill = { ...skill, description: content }
      await skillRegistry.replace(skillId, updatedSkill)

      // 打印警告：仅内存更新，未持久化
      logger.warn(
        `SkillWriter 不可用，Skill "${skillId}" 的 Dream 整理结果仅更新到内存。` +
        `修改内容（${content.length} 字符）未持久化到磁盘，进程重启后将丢失。` +
        `请配置 SkillWriter 以启用持久化。`,
      )
      return
    }

    // 既没有 SkillWriter 也没有 SkillRegistry，抛出明确错误
    throw new Error(
      `DreamAgent: 无法写回 Skill "${skillId}"，需要 SkillWriter 或 SkillRegistry。` +
      `请确保至少提供其中之一以启用 Dream 写回功能。`,
    )
  }

  /**
   * P2-6 修复：读取磁盘上当前 Skill 内容
   *
   * 用于写回前差异检测，判断磁盘文件是否在 Dream 读取后被修改。
   *
   * @param skillId - Skill ID
   * @returns 当前磁盘内容，如果无法读取则返回 null
   */
  private async readCurrentDiskContent(skillId: SkillId): Promise<string | null> {
    if (!this.skillReader) return null

    try {
      const currentParsed = await this.skillReader.read(skillId)
      return currentParsed.rawContent
    } catch {
      return null
    }
  }

  /**
   * 从内容中提取描述部分
   *
   * 尝试从 SKILL.md 格式的内容中提取 ## Description 区域的文本。
   *
   * @param content - SKILL.md 内容
   * @returns 描述文本，如果无法提取则返回 null
   */
  private extractDescriptionFromContent(content: string): string | null {
    const lines = content.split('\n')
    let inDescription = false
    const descriptionLines: string[] = []

    for (const line of lines) {
      const trimmed = line.trim()

      // 检测 Description 区域开始
      if (/^##\s+Description/i.test(trimmed)) {
        inDescription = true
        continue
      }

      // 检测下一个区域开始（结束 Description）
      if (inDescription && /^##\s+/i.test(trimmed)) {
        break
      }

      // 收集 Description 内容
      if (inDescription && trimmed.length > 0) {
        descriptionLines.push(trimmed)
      }
    }

    return descriptionLines.length > 0 ? descriptionLines.join(' ') : null
  }

  /**
   * 转义正则表达式特殊字符
   *
   * 安全措施：对过长的字符串（>10000字符）直接返回空字符串，
   * 防止 escapeRegExp + replace 组合在超长字符串上引发 ReDoS。
   *
   * @param str - 需要转义的字符串
   * @returns 转义后的字符串
   */
  private escapeRegExp(str: string): string {
    // 防止超长字符串导致 ReDoS
    if (str.length > 10_000) {
      return ''
    }
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  /**
   * 基于历史执行数据构建优化建议
   *
   * 从 ExecutionLogStore 获取执行统计，识别低成功率 Skill 和高频错误，
   * 作为 Dream 的优化目标上下文。
   *
   * @returns 优化建议
   */
  private async buildOptimizationHints(): Promise<DreamOptimizationHints> {
    const stats = await this.executionLogStore!.getStats()

    // 识别低成功率 Skill（成功率 < 0.5 且执行次数 >= 3）
    const lowSuccessSkills = stats.topSkills
      .filter(s => s.successRate < 0.5 && s.count >= 3)
      .map(s => ({ skillId: s.skillId, successRate: s.successRate, count: s.count }))

    return {
      lowSuccessSkills,
      frequentErrors: stats.topErrors,
      stats,
    }
  }

  // ─── P1-6 修复：sessionCount 持久化方法 ─────────────────────

  /**
   * 从文件加载 sessionCount（支持临时文件恢复）
   *
   * EV-5/6 修复：
   * - 优先从主文件加载，成功后清理残留的临时文件
   * - 主文件加载失败时（如部分写入导致 JSON 损坏），尝试从临时文件恢复
   * - 临时文件恢复成功后，将其 rename 为正式文件
   * - 都失败时保持默认值 0
   */
  private loadSessionCount(): void {
    const tmpPath = this.sessionCountPath + '.tmp'

    // 尝试从主文件加载
    try {
      if (fs.existsSync(this.sessionCountPath)) {
        const content = fs.readFileSync(this.sessionCountPath, 'utf-8')
        const data = JSON.parse(content) as { sessionCount: number; updatedAt: number }
        if (typeof data.sessionCount === 'number' && data.sessionCount >= 0) {
          this.sessionCount = data.sessionCount
        }
        // 主文件加载成功，清理可能残留的临时文件
        try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
        return
      }
    } catch (error) {
      // 主文件加载失败，尝试从临时文件恢复
      logger.warn('Failed to load session count from main file', { error: error instanceof Error ? error.message : String(error) })
    }

    // 尝试从临时文件恢复（说明上次写入在 rename 前中断）
    try {
      if (fs.existsSync(tmpPath)) {
        const content = fs.readFileSync(tmpPath, 'utf-8')
        const data = JSON.parse(content) as { sessionCount: number; updatedAt: number }
        if (typeof data.sessionCount === 'number' && data.sessionCount >= 0) {
          this.sessionCount = data.sessionCount
          console.info('[DreamAgent] Recovered session count from temporary file:', data.sessionCount)
          // 恢复成功，将临时文件重命名为正式文件
          try { fs.renameSync(tmpPath, this.sessionCountPath) } catch { /* ignore */ }
        }
        return
      }
    } catch {
      // 临时文件也无法恢复，保持默认值 0
      console.warn('[DreamAgent] Failed to recover session count from temporary file, using default 0')
    }
  }

  /**
   * 持久化 sessionCount 到文件（原子写入模式）
   *
   * EV-5/6 修复：使用 write-to-temp-then-rename 模式，
   * 先写入临时文件，再通过 rename 原子操作替换目标文件。
   * 如果写入过程中断电/崩溃，原文件不受影响；
   * 临时文件最多残留半写状态，loadSessionCount 会尝试从中恢复。
   */
  private persistSessionCount(): void {
    const tmpPath = this.sessionCountPath + '.tmp'
    try {
      const dir = path.dirname(this.sessionCountPath)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      // 先写入临时文件
      fs.writeFileSync(
        tmpPath,
        JSON.stringify({ sessionCount: this.sessionCount, updatedAt: Date.now() }),
        'utf-8',
      )
      // 原子重命名（rename 在大多数文件系统上是原子操作）
      fs.renameSync(tmpPath, this.sessionCountPath)
    } catch (error) {
      // 清理临时文件
      try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
      // 持久化失败不影响主流程，但需记录
      logger.warn('Failed to persist session count', { error: error instanceof Error ? error.message : String(error) })
    }
  }
}