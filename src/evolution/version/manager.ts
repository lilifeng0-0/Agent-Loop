/**
 * VersionManager — 版本管理器
 *
 * 管理 Skill 的版本生命周期，包括创建、查询、回滚和 Pareto 选择。
 * 来自 SkillHone 的核心洞察：决策历史比最终结果更重要。
 *
 * @module evolution/version/manager
 */

import type {
  SkillVersion,
  SkillMetrics,
  DecisionHistory,
  DecisionEntry,
  VersionManager as IVersionManager,
} from '../../types/version'
import type { SkillId } from '../../types/skill'
import type { SkillPatch, PatchValidation } from '../../types/patch'
import type { VersionStore } from '../../storage/version-store'
import { createLogger } from '../../utils/logger'

const logger = createLogger('VersionManager')


/**
 * 版本管理器实现
 *
 * 在内存中维护 Skill 的版本树，支持创建、查询、回滚和 Pareto 选择。
 * 版本之间形成进化树，支持回滚到任意历史版本。
 */
export class VersionManager implements IVersionManager {
  /** 各 Skill 的版本列表 */
  private versions: Map<SkillId, SkillVersion[]> = new Map()

  /** 各 Skill 的当前活跃版本号 */
  private activeVersions: Map<SkillId, number> = new Map()

  /** 决策历史 */
  private decisionHistories: Map<SkillId, DecisionHistory> = new Map()

  /** 版本持久化存储（可选，可用时同步到磁盘） */
  private readonly versionStore?: VersionStore

  /**
   * @param versionStore - 版本持久化存储（可选，注入后版本操作会同步到磁盘）
   */
  constructor(versionStore?: VersionStore) {
    this.versionStore = versionStore

    // P1-4 修复：启动时重试未持久化的版本
    if (this.versionStore) {
      this.retryPendingPersists()
    }
  }

  /**
   * P1-4 修复：启动时检查并重试未持久化的版本
   *
   * 遍历所有版本，检查 _persistPending 标记，
   * 对标记为未持久化的版本重新尝试持久化。
   */
  private async retryPendingPersists(): Promise<void> {
    let retriedCount = 0

    for (const [, versions] of this.versions) {
      for (const version of versions) {
        if ((version as SkillVersion & { _persistPending?: boolean })._persistPending) {
          try {
            await this.persistWithRetry(async () => {
              await this.versionStore!.saveVersion(version.skillId, version)
              // 如果是活跃版本，也同步活跃版本号
              if (version.status === 'active') {
                const activeVersionNum = this.activeVersions.get(version.skillId)
                if (activeVersionNum === version.version) {
                  await this.versionStore!.setActiveVersion(version.skillId, version.version)
                }
              }
            })

            // 持久化成功，清除标记
            delete (version as SkillVersion & { _persistPending?: boolean })._persistPending
            retriedCount++
          } catch (error) {
            logger.warn(
              `启动时重试持久化版本 v${version.version} 失败: ${
                error instanceof Error ? error.message : String(error)
              }`,
            )
          }
        }
      }
    }

    if (retriedCount > 0) {
      logger.info(`启动时重试持久化了 ${retriedCount} 个未持久化的版本`)
    }
  }

  /**
   * 创建新版本
   *
   * 基于当前活跃版本创建新版本，记录进化触发信息和验证结果。
   *
   * @param skillId - Skill ID
   * @param patch - 应用的修改
   * @param validation - 验证结果
   * @returns 新创建的版本
   */
  async createVersion(
    skillId: SkillId,
    patch: SkillPatch,
    validation: PatchValidation,
  ): Promise<SkillVersion> {
    const currentVersions = this.versions.get(skillId) ?? []
    const activeVersion = this.activeVersions.get(skillId) ?? 0

    // 计算新版本号
    const newVersion = currentVersions.length > 0
      ? Math.max(...currentVersions.map(v => v.version)) + 1
      : 1

    // 将之前的活跃版本标记为 superseded
    for (const version of currentVersions) {
      if (version.version === activeVersion && version.status === 'active') {
        version.status = 'superseded'
      }
    }

    // 创建新版本
    const newSkillVersion: SkillVersion = {
      skillId,
      version: newVersion,
      parentVersion: activeVersion || undefined,
      createdAt: Date.now(),
      evolutionTrigger: {
        feedbackSignals: patch.diagnosis.feedbackSignals,
        attribution: {
          type: 'skill-changing',
          confidence: patch.diagnosis.feedbackSignals.length > 0
            ? Math.max(...patch.diagnosis.feedbackSignals.map(s => s.confidence))
            : 0.5,
          reasoning: `基于诊断生成 patch：${patch.diagnosis.problem}`,
          feedbackSignal: patch.diagnosis.feedbackSignals[0] ?? {
            type: 'user-negative',
            source: 'implicit',
            signal: 'diagnosis-triggered',
            confidence: 1,
            relatedSkillIds: [skillId],
            context: {
              sessionId: '',
              turnIndex: 0,
              evidence: patch.diagnosis.problem,
            },
          },
          evidence: patch.diagnosis.evidence,
        },
        diagnosis: patch.diagnosis,
        patch,
      },
      validation,
      metrics: {
        successRate: validation.passed ? 1 : 0,
        avgDuration: 0,
        avgTokenCost: 0,
        sampleSize: 1,
        lastUpdated: Date.now(),
      },
      status: validation.passed ? 'active' : 'rejected',
    }

    // 添加到版本列表
    currentVersions.push(newSkillVersion)
    this.versions.set(skillId, currentVersions)

    // 如果验证通过，设为活跃版本
    if (validation.passed) {
      this.activeVersions.set(skillId, newVersion)

      // 记录决策历史
      this.addDecisionEntry(skillId, newSkillVersion, patch)
    }

    // 持久化到磁盘（如果有 VersionStore）
    if (this.versionStore) {
      try {
        await this.persistWithRetry(async () => {
          await this.versionStore!.saveVersion(skillId, newSkillVersion)
          if (validation.passed) {
            await this.versionStore!.setActiveVersion(skillId, newVersion)
          }
        })
      } catch (error) {
        logger.warn(
          `版本持久化失败（已重试），内存已更新但磁盘未同步: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        // 标记不一致状态
        newSkillVersion._persistPending = true
      }
    }

    return newSkillVersion
  }

  /**
   * 获取当前活跃版本
   *
   * @param skillId - Skill ID
   * @returns 当前活跃版本，如果没有活跃版本则返回 undefined
   */
  getActiveVersion(skillId: SkillId): SkillVersion | undefined {
    const versions = this.versions.get(skillId) ?? []
    const activeVersionNum = this.activeVersions.get(skillId)

    if (activeVersionNum !== undefined) {
      const version = versions.find(v => v.version === activeVersionNum)
      if (version) return version
    }

    // 如果没有活跃版本，返回第一个状态为 active 的版本
    const activeVersion = versions.find(v => v.status === 'active')
    if (activeVersion) return activeVersion

    // 没有任何活跃版本
    return undefined
  }

  /**
   * 获取所有版本
   *
   * @param skillId - Skill ID
   * @returns 版本列表（按版本号排序）
   */
  getVersions(skillId: SkillId): SkillVersion[] {
    const versions = this.versions.get(skillId) ?? []
    return [...versions].sort((a, b) => a.version - b.version)
  }

  /**
   * 回滚到指定版本
   *
   * 将指定版本设为活跃版本，当前活跃版本标记为 superseded。
   *
   * @param skillId - Skill ID
   * @param version - 目标版本号
   */
  async rollback(skillId: SkillId, version: number): Promise<void> {
    const versions = this.versions.get(skillId) ?? []
    const targetVersion = versions.find(v => v.version === version)

    if (!targetVersion) {
      throw new Error(`Skill "${skillId}" 不存在版本 ${version}`)
    }

    // 将当前活跃版本标记为 superseded
    const currentActive = this.activeVersions.get(skillId)
    if (currentActive !== undefined) {
      const currentVersion = versions.find(v => v.version === currentActive)
      if (currentVersion && currentVersion.status === 'active') {
        currentVersion.status = 'superseded'
      }
    }

    // 将目标版本设为活跃
    targetVersion.status = 'active'
    this.activeVersions.set(skillId, version)

    // 持久化到磁盘（如果有 VersionStore）
    if (this.versionStore) {
      try {
        await this.persistWithRetry(async () => {
          await this.versionStore!.rollback(skillId, version)
        })
      } catch (error) {
        logger.warn(
          `回滚持久化失败（已重试），内存已更新但磁盘未同步: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  }

  /**
   * Pareto 选择：淘汰被支配的版本
   *
   * 在多目标优化中，如果一个版本在所有目标上都不优于另一个版本，
   * 则被支配，可以淘汰。
   *
   * 目标：最大化成功率，最小化耗时和 token 消耗。
   *
   * @param skillId - Skill ID
   * @returns Pareto 前沿的版本列表
   */
  paretoPrune(skillId: SkillId): SkillVersion[] {
    const versions = this.versions.get(skillId) ?? []
    if (versions.length <= 1) return versions

    // 计算每个版本的 Pareto 支配关系
    const paretoFront: SkillVersion[] = []

    for (const version of versions) {
      // 跳过已拒绝的版本
      if (version.status === 'rejected') continue

      let dominated = false
      for (const other of versions) {
        if (other === version || other.status === 'rejected') continue

        // 检查 other 是否支配 version
        if (this.dominates(other.metrics, version.metrics)) {
          dominated = true
          break
        }
      }

      if (!dominated) {
        paretoFront.push(version)
      } else {
        // 被支配的版本标记为 rejected（如果不是活跃版本）
        if (version.status !== 'active') {
          version.status = 'rejected'
        }
      }
    }

    return paretoFront
  }

  /**
   * 获取决策历史
   *
   * @param skillId - Skill ID
   * @returns 决策历史
   */
  getDecisionHistory(skillId: SkillId): DecisionHistory {
    let history = this.decisionHistories.get(skillId)
    if (!history) {
      history = { skillId, entries: [] }
      this.decisionHistories.set(skillId, history)
    }
    return history
  }

  /**
   * 添加决策记录
   */
  private addDecisionEntry(
    skillId: SkillId,
    version: SkillVersion,
    patch: SkillPatch,
  ): void {
    let history = this.decisionHistories.get(skillId)
    if (!history) {
      history = { skillId, entries: [] }
      this.decisionHistories.set(skillId, history)
    }

    const entry: DecisionEntry = {
      version: version.version,
      timestamp: Date.now(),
      diagnosis: patch.diagnosis,
      patch,
      evidence: patch.diagnosis.evidence,
      result: version.validation ?? {
        passed: false,
        score: 0,
        details: {
          replayResults: [],
          hasRegression: false,
          withinBudget: true,
        },
        failureReason: 'No validation result available',
      },
    }

    history.entries.push(entry)
  }

  /**
   * 判断 metrics1 是否支配 metrics2
   *
   * 支配条件：metrics1 在所有目标上不差于 metrics2，
   * 且至少在一个目标上严格优于 metrics2。
   */
  private dominates(metrics1: SkillMetrics, metrics2: SkillMetrics): boolean {
    // 目标 1：最大化成功率
    const betterSuccess = metrics1.successRate >= metrics2.successRate
    // 目标 2：最小化耗时
    const betterDuration = metrics1.avgDuration <= metrics2.avgDuration
    // 目标 3：最小化 token 消耗
    const betterTokenCost = metrics1.avgTokenCost <= metrics2.avgTokenCost

    // 所有目标不差于
    const allNoWorse = betterSuccess && betterDuration && betterTokenCost

    // 至少一个严格优于
    const atLeastOneStrictlyBetter =
      metrics1.successRate > metrics2.successRate ||
      metrics1.avgDuration < metrics2.avgDuration ||
      metrics1.avgTokenCost < metrics2.avgTokenCost

    return allNoWorse && atLeastOneStrictlyBetter
  }

  /** 持久化重试最大次数 */
  private static readonly PERSIST_MAX_RETRIES = 3

  /** 持久化重试延迟（毫秒） */
  private static readonly PERSIST_RETRY_DELAY = 500

  /**
   * 带重试的持久化操作
   *
   * 对持久化操作进行最多 3 次重试，每次间隔 500ms。
   * 如果所有重试均失败，抛出最后一次的错误。
   *
   * @param operation - 需要重试的异步操作
   */
  private async persistWithRetry(operation: () => Promise<void>): Promise<void> {
    let lastError: Error | null = null
    for (let attempt = 1; attempt <= VersionManager.PERSIST_MAX_RETRIES; attempt++) {
      try {
        await operation()
        return
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        if (attempt < VersionManager.PERSIST_MAX_RETRIES) {
          await new Promise(resolve => setTimeout(resolve, VersionManager.PERSIST_RETRY_DELAY * attempt))
        }
      }
    }
    throw lastError ?? new Error('持久化操作失败')
  }
}