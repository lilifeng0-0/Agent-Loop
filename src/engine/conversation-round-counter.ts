/**
 * ConversationRoundCounter — 对话轮次计数器
 *
 * 跟踪每个会话的对话轮次（每次 AgentLoop.run() 调用为一轮），
 * 决定何时触发项目画像的增量/全量更新。
 *
 * 轮次数据持久化到项目目录的 .skill-canvas/round-counter.json，
 * 会话结束后保留，下次会话继续累计。
 *
 * @module engine/conversation-round-counter
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createLogger } from '../utils/logger'

const logger = createLogger('ConversationRoundCounter')

/** 轮次计数器持久化数据 */
interface RoundCounterData {
  /** 会话 ID → 轮次数映射 */
  sessions: Record<string, number>
  /** 上次增量更新的轮次 */
  lastIncrementalRound: number
  /** 上次全量更新的轮次 */
  lastFullRound: number
}

/** 轮次检查结果 */
export interface RoundCheckResult {
  /** 当前轮次 */
  currentRound: number
  /** 是否应触发增量更新 */
  shouldIncrementalUpdate: boolean
  /** 是否应触发全量更新 */
  shouldFullUpdate: number
}

/**
 * 对话轮次计数器
 *
 * 跟踪会话轮次并决定画像更新时机。
 * 增量更新和全量更新的间隔通过配置控制。
 */
export class ConversationRoundCounter {
  private readonly dataDir: string
  private readonly dataFile: string
  private readonly incrementalInterval: number
  private readonly fullInterval: number
  private data: RoundCounterData = {
    sessions: {},
    lastIncrementalRound: 0,
    lastFullRound: 0,
  }
  private loaded = false

  constructor(options: {
    projectRoot: string
    incrementalInterval?: number
    fullInterval?: number
  }) {
    this.dataDir = path.join(options.projectRoot, '.skill-canvas')
    this.dataFile = path.join(this.dataDir, 'round-counter.json')
    this.incrementalInterval = options.incrementalInterval ?? 5
    this.fullInterval = options.fullInterval ?? 25
  }

  /**
   * 加载持久化数据
   */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    try {
      const raw = await fs.readFile(this.dataFile, 'utf-8')
      this.data = JSON.parse(raw) as RoundCounterData
    } catch {
      // 文件不存在或解析失败，使用默认值
      this.data = { sessions: {}, lastIncrementalRound: 0, lastFullRound: 0 }
    }
    this.loaded = true
  }

  /**
   * 持久化数据到文件
   */
  private async save(): Promise<void> {
    try {
      await fs.mkdir(this.dataDir, { recursive: true })
      await fs.writeFile(this.dataFile, JSON.stringify(this.data, null, 2), 'utf-8')
    } catch (error) {
      logger.warn('轮次计数器持久化失败:', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 递增轮次并检查是否需要更新
   *
   * 每次 AgentLoop.run() 调用时调用此方法。
   * 返回当前轮次以及是否应触发增量/全量更新。
   *
   * @param sessionId - 当前会话 ID
   * @returns 轮次检查结果
   */
  async incrementAndCheck(sessionId: string): Promise<RoundCheckResult> {
    await this.ensureLoaded()

    // 递增当前会话轮次
    const currentRound = (this.data.sessions[sessionId] ?? 0) + 1
    this.data.sessions[sessionId] = currentRound

    // 计算全局轮次（所有会话累计）
    const totalRounds = Object.values(this.data.sessions).reduce((sum, n) => sum + n, 0)

    const shouldIncrementalUpdate = (totalRounds - this.data.lastIncrementalRound) >= this.incrementalInterval
      && totalRounds > 0
    const shouldFullUpdate = (totalRounds - this.data.lastFullRound) >= this.fullInterval
      && totalRounds > 0

    // 更新时间戳
    if (shouldIncrementalUpdate) {
      this.data.lastIncrementalRound = totalRounds
    }
    if (shouldFullUpdate) {
      this.data.lastFullRound = totalRounds
    }

    await this.save()

    return {
      currentRound,
      shouldIncrementalUpdate,
      shouldFullUpdate: shouldFullUpdate ? totalRounds : 0,
    }
  }

  /**
   * 获取当前会话的轮次数
   */
  async getRoundCount(sessionId: string): Promise<number> {
    await this.ensureLoaded()
    return this.data.sessions[sessionId] ?? 0
  }

  /**
   * 获取全局累计轮次
   */
  async getTotalRounds(): Promise<number> {
    await this.ensureLoaded()
    return Object.values(this.data.sessions).reduce((sum, n) => sum + n, 0)
  }

  /**
   * 获取配置的更新间隔
   */
  getIntervals(): { incremental: number; full: number } {
    return {
      incremental: this.incrementalInterval,
      full: this.fullInterval,
    }
  }
}
