/**
 * VersionStore — 版本持久化
 *
 * 负责将版本信息和决策历史持久化到磁盘。
 * 使用 JSON 文件存储，每个 Skill 一个文件。
 *
 * @module storage/version-store
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  SkillVersion,
  DecisionHistory,
} from '../types/version'
import type { SkillId } from '../types/skill'
import { createLogger } from '../utils/logger'
import { VERSION_STORE_THRESHOLDS } from '../config/thresholds'

const logger = createLogger('VersionStore')

/** 版本存储目录名 */
const VERSION_DIR = '.versions'

/** 文件锁超时时间（毫秒），等待锁最多 5 秒 */
const LOCK_TIMEOUT = VERSION_STORE_THRESHOLDS.LOCK_TIMEOUT

/** 文件锁轮询间隔（毫秒） */
const LOCK_POLL_INTERVAL = VERSION_STORE_THRESHOLDS.LOCK_POLL_INTERVAL

/**
 * 版本存储
 *
 * 将 Skill 的版本信息和决策历史持久化到磁盘。
 * 存储结构：
 * ```
 * .versions/
 *   {skillId}/
 *     versions.json      — 版本列表
 *     decisions.json     — 决策历史
 *     active.json        — 当前活跃版本号
 * ```
 */
export class VersionStore {
  /** 存储根目录 */
  private storeDir: string

  /**
   * @param baseDir - 基础目录（通常为项目根目录）
   */
  constructor(baseDir: string) {
    this.storeDir = path.join(baseDir, VERSION_DIR)
  }

  /**
   * 保存版本信息
   *
   * @param skillId - Skill ID
   * @param version - 版本信息
   */
  async saveVersion(skillId: SkillId, version: SkillVersion): Promise<void> {
    const versions = await this.loadVersions(skillId)

    // 更新或添加版本
    const existingIdx = versions.findIndex(v => v.version === version.version)
    if (existingIdx >= 0) {
      versions[existingIdx] = version
    } else {
      versions.push(version)
    }

    await this.writeJson(skillId, 'versions.json', versions)
  }

  /**
   * 获取当前活跃版本号
   *
   * @param skillId - Skill ID
   * @returns 活跃版本号，如果没有则返回 undefined
   */
  async getActiveVersion(skillId: SkillId): Promise<number | undefined> {
    try {
      const data = await this.readJson(skillId, 'active.json')
      return typeof data === 'number' ? data : undefined
    } catch (error) {
      logger.error('getActiveVersion failed', error)
      return undefined
    }
  }

  /**
   * 设置当前活跃版本号
   *
   * @param skillId - Skill ID
   * @param version - 活跃版本号
   */
  async setActiveVersion(skillId: SkillId, version: number): Promise<void> {
    await this.writeJson(skillId, 'active.json', version)
  }

  /**
   * 获取所有版本
   *
   * @param skillId - Skill ID
   * @returns 版本列表
   */
  async getVersions(skillId: SkillId): Promise<SkillVersion[]> {
    return this.loadVersions(skillId)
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
    const versions = await this.loadVersions(skillId)

    // 将当前活跃版本标记为 superseded
    const currentActive = await this.getActiveVersion(skillId)
    if (currentActive !== undefined) {
      const currentVersion = versions.find(v => v.version === currentActive)
      if (currentVersion) {
        currentVersion.status = 'superseded'
      }
    }

    // 将目标版本设为活跃
    const targetVersion = versions.find(v => v.version === version)
    if (targetVersion) {
      targetVersion.status = 'active'
    }

    // 保存更新
    await this.writeJson(skillId, 'versions.json', versions)
    await this.writeJson(skillId, 'active.json', version)
  }

  /**
   * 保存决策历史
   *
   * @param skillId - Skill ID
   * @param history - 决策历史
   */
  async saveDecisionHistory(skillId: SkillId, history: DecisionHistory): Promise<void> {
    await this.writeJson(skillId, 'decisions.json', history)
  }

  /**
   * 获取决策历史
   *
   * @param skillId - Skill ID
   * @returns 决策历史
   */
  async getDecisionHistory(skillId: SkillId): Promise<DecisionHistory> {
    try {
      const data = await this.readJson(skillId, 'decisions.json')
      return data as DecisionHistory
    } catch (error) {
      logger.error('getDecisionHistory failed', error)
      return { skillId, entries: [] }
    }
  }

  /**
   * 加载版本列表
   */
  private async loadVersions(skillId: SkillId): Promise<SkillVersion[]> {
    try {
      const data = await this.readJson(skillId, 'versions.json')
      return Array.isArray(data) ? data : []
    } catch (error) {
      logger.error('loadVersions failed', error)
      return []
    }
  }

  /**
   * 读取 JSON 文件
   */
  private async readJson(skillId: string, fileName: string): Promise<unknown> {
    const filePath = path.join(this.storeDir, skillId, fileName)
    let content: string
    try {
      content = await fs.promises.readFile(filePath, 'utf-8')
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      if (err.code === 'ENOENT') {
        // 文件不存在，返回空数组（首次访问）
        return []
      }
      throw error
    }
    try {
      return JSON.parse(content)
    } catch (error) {
      logger.error(`JSON 解析失败 (${filePath}):`, error)
      throw new Error(`JSON 解析失败 (${filePath}): ${(error as Error).message}`)
    }
  }

  /**
   * 获取锁文件路径
   */
  private getLockPath(skillId: string): string {
    return path.join(this.storeDir, skillId, '.lock')
  }

  /**
   * 获取文件锁
   *
   * 使用 .lock 文件实现简单的互斥锁。
   * 如果锁文件已存在，轮询等待最多 LOCK_TIMEOUT 毫秒后超时。
   *
   * @param skillId - Skill ID
   * @throws 获取锁超时时抛出错误
   */
  private async acquireLock(skillId: string): Promise<void> {
    const lockPath = this.getLockPath(skillId)
    const dirPath = path.join(this.storeDir, skillId)

    // 确保目录存在
    await fs.promises.mkdir(dirPath, { recursive: true })

    const startTime = Date.now()

    while (Date.now() - startTime < LOCK_TIMEOUT) {
      try {
        // 尝试创建锁文件（独占创建）
        // 使用 'wx' 标志：文件不存在时创建，已存在时抛出错误
        await fs.promises.writeFile(lockPath, `${process.pid}\n${Date.now()}\n`, { flag: 'wx' })
        return // 成功获取锁
      } catch (error) {
        const err = error as NodeJS.ErrnoException
        if (err.code === 'EEXIST') {
          // 锁文件已存在，检查是否为过期锁
          // P1-6 修复：将过期时间从 30s 缩短到 10s
          // 原因：进程崩溃后残留的 .lock 文件会阻塞后续操作，
          // 30s 过长，10s 已足够覆盖正常操作时间
          try {
            const stat = await fs.promises.stat(lockPath)
            if (Date.now() - stat.mtimeMs > 10_000) {
              // 过期锁，强制移除后重试
              await fs.promises.unlink(lockPath)
              continue
            }
          } catch (error) {
            // stat 失败（锁文件可能已被释放），重试
            logger.error('acquireLock stat failed', error)
          }

          // 等待后重试
          await new Promise(resolve => setTimeout(resolve, LOCK_POLL_INTERVAL))
        } else {
          throw error
        }
      }
    }

    throw new Error(`获取文件锁超时（${LOCK_TIMEOUT}ms）：skillId=${skillId}，锁文件=${lockPath}`)
  }

  /**
   * 释放文件锁
   *
   * 删除 .lock 文件以释放锁。
   *
   * @param skillId - Skill ID
   */
  private async releaseLock(skillId: string): Promise<void> {
    const lockPath = this.getLockPath(skillId)
    try {
      await fs.promises.unlink(lockPath)
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      // 文件不存在时忽略（可能已被其他进程清理）
      if (err.code !== 'ENOENT') {
        logger.warn(`释放锁失败: ${err.message}`)
      }
    }
  }

  /**
   * 写入 JSON 文件（带文件锁保护）
   */
  private async writeJson(skillId: string, fileName: string, data: unknown): Promise<void> {
    // 获取文件锁
    await this.acquireLock(skillId)

    try {
      const dirPath = path.join(this.storeDir, skillId)
      const filePath = path.join(dirPath, fileName)

      // 确保目录存在
      await fs.promises.mkdir(dirPath, { recursive: true })

      // 写入文件
      const content = JSON.stringify(data, null, 2)
      await fs.promises.writeFile(filePath, content, 'utf-8')
    } finally {
      // 确保锁总是被释放
      await this.releaseLock(skillId)
    }
  }
}