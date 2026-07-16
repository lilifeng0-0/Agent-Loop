/**
 * EvolutionCostTracker — 进化成本追踪器
 *
 * 借鉴 SEAGym 的成本记录机制，追踪进化全流程的 token 消耗、
 * 工具调用次数、墙钟时间等成本指标。
 *
 * SEAGym 对应：costs.py 中的 extract_token_cost 和
 * ExecutionEngine 中的 _extract_update_cost
 *
 * @module evolution/evaluation/cost-tracker
 */

import type { EvolutionCostRecord } from '../../types/evaluation-point.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('EvolutionCostTracker')

/** 成本追踪器配置 */
export interface CostTrackerConfig {
  /** 是否启用成本追踪（默认 true） */
  enabled?: boolean
}

/**
 * 进化成本追踪器
 *
 * 累计追踪进化全流程的成本，包括：
 * - LLM token 消耗（input/output/cache/total）
 * - 工具调用次数
 * - 墙钟时间
 * - 进化更新成本（生成 Patch 的 LLM 调用）
 * - 回放验证成本
 */
export class EvolutionCostTracker {
  private readonly enabled: boolean

  // 累计 token 消耗
  private totalInputTokens = 0
  private totalOutputTokens = 0
  private totalCacheTokens = 0

  // 累计工具调用次数
  private totalToolCalls = 0

  // 累计墙钟时间
  private totalWallTimeMs = 0

  // 进化更新成本
  private updateTokens = 0
  private updateWallTimeMs = 0

  // 回放验证成本
  private replayTokens = 0
  private replayWallTimeMs = 0

  // 当前阶段的开始时间
  private phaseStartTime = 0

  constructor(config?: CostTrackerConfig) {
    this.enabled = config?.enabled ?? true
  }

  /** 记录 LLM 调用的 token 消耗 */
  recordTokenUsage(input: number, output: number, cache = 0): void {
    if (!this.enabled) return
    this.totalInputTokens += input
    this.totalOutputTokens += output
    this.totalCacheTokens += cache
  }

  /** 记录工具调用 */
  recordToolCall(): void {
    if (!this.enabled) return
    this.totalToolCalls++
  }

  /** 开始计时一个阶段 */
  startPhase(): void {
    if (!this.enabled) return
    this.phaseStartTime = Date.now()
  }

  /** 结束计时一个阶段，记录墙钟时间 */
  endPhase(): void {
    if (!this.enabled) return
    if (this.phaseStartTime > 0) {
      this.totalWallTimeMs += Date.now() - this.phaseStartTime
      this.phaseStartTime = 0
    }
  }

  /** 记录进化更新阶段的成本 */
  recordUpdateCost(tokens: number, wallTimeMs: number): void {
    if (!this.enabled) return
    this.updateTokens += tokens
    this.updateWallTimeMs += wallTimeMs
  }

  /** 记录回放验证阶段的成本 */
  recordReplayCost(tokens: number, wallTimeMs: number): void {
    if (!this.enabled) return
    this.replayTokens += tokens
    this.replayWallTimeMs += wallTimeMs
  }

  /** 生成当前的成本记录快照 */
  snapshot(): EvolutionCostRecord {
    return {
      tokens: {
        input: this.totalInputTokens,
        output: this.totalOutputTokens,
        cache: this.totalCacheTokens,
        total: this.totalInputTokens + this.totalOutputTokens + this.totalCacheTokens,
      },
      toolCalls: this.totalToolCalls,
      wallTimeMs: this.totalWallTimeMs,
      updateCost: {
        tokens: this.updateTokens,
        wallTimeMs: this.updateWallTimeMs,
      },
      replayCost: {
        tokens: this.replayTokens,
        wallTimeMs: this.replayWallTimeMs,
      },
      recordedAt: Date.now(),
    }
  }

  /** 重置所有累计值 */
  reset(): void {
    this.totalInputTokens = 0
    this.totalOutputTokens = 0
    this.totalCacheTokens = 0
    this.totalToolCalls = 0
    this.totalWallTimeMs = 0
    this.updateTokens = 0
    this.updateWallTimeMs = 0
    this.replayTokens = 0
    this.replayWallTimeMs = 0
    this.phaseStartTime = 0
  }

  /** 合并另一个成本追踪器的数据 */
  merge(other: EvolutionCostTracker): void {
    if (!this.enabled) return
    this.totalInputTokens += other.totalInputTokens
    this.totalOutputTokens += other.totalOutputTokens
    this.totalCacheTokens += other.totalCacheTokens
    this.totalToolCalls += other.totalToolCalls
    this.totalWallTimeMs += other.totalWallTimeMs
    this.updateTokens += other.updateTokens
    this.updateWallTimeMs += other.updateWallTimeMs
    this.replayTokens += other.replayTokens
    this.replayWallTimeMs += other.replayWallTimeMs
  }
}