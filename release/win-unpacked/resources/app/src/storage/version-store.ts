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
} from '../types/version.js'
import type { SkillId } from '../types/skill.js'
import { createLogger } from '../utils/logger.js'
import { VERSION_STORE_THRESHOLDS } from '../config/thresholds.js'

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
   * P2-14 修复：增强锁残留检测
   * - 锁文件包含 PID + 时间戳
   * - 检测锁文件中的 PID 对应进程是否存活
   * - 进程已死则安全移除残留锁
   * - 启动时清理所有残留锁文件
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
          // 锁文件已存在，检查是否为过期锁或死进程锁
          try {
            const lockContent = await fs.promises.readFile(lockPath, 'utf-8')
            const lockLines = lockContent.split('\n')
            const lockPid = parseInt(lockLines[0] ?? '0', 10)
            const lockTime = parseInt(lockLines[1] ?? '0', 10)

            // P2-14 修复：检查锁文件中的 PID 对应进程是否存活
            if (lockPid > 0 && !isProcessAlive(lockPid)) {
              // 锁持有进程已死，安全移除残留锁
              logger.warn(
                `P2-14: 检测到死进程残留锁 (PID=${lockPid})，安全移除: ${lockPath}`
              )
              await fs.promises.unlink(lockPath)
              continue
            }

            // 检查锁是否过期（10s 超时）
            if (lockTime > 0 && Date.now() - lockTime > 10_000) {
              // 过期锁，强制移除后重试
              logger.warn(
                `P2-14: 检测到过期锁 (PID=${lockPid}, age=${Date.now() - lockTime}ms)，强制移除: ${lockPath}`
              )
              await fs.promises.unlink(lockPath)
              continue
            }
          } catch (readError) {
            // 锁文件读取失败（可能已被释放），尝试 stat 检查
            try {
              const stat = await fs.promises.stat(lockPath)
              if (Date.now() - stat.mtimeMs > 10_000) {
                // 过期锁，强制移除后重试
                await fs.promises.unlink(lockPath)
                continue
              }
            } catch (statError) {
              // stat 失败（锁文件可能已被释放），重试
              logger.error('acquireLock stat failed', statError)
            }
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
   *
   * P1-11 修复：写入后校验，确保磁盘内容与预期一致。
   * P2-16 修复：使用 write-to-temp-then-rename 模式，
   * 先写入临时文件，再 rename 替换目标文件，确保写入原子性。
   * 防止崩溃时产生半写文件。
   */
  private async writeJson(skillId: string, fileName: string, data: unknown): Promise<void> {
    // 获取文件锁
    await this.acquireLock(skillId)

    try {
      const dirPath = path.join(this.storeDir, skillId)
      const filePath = path.join(dirPath, fileName)

      // 确保目录存在
      await fs.promises.mkdir(dirPath, { recursive: true })

      // 写入内容
      const content = JSON.stringify(data, null, 2)

      // P2-16 修复：原子写入 — 先写临时文件，再 rename 替换
      const tmpPath = filePath + '.tmp'
      await fs.promises.writeFile(tmpPath, content, 'utf-8')

      // rename 是原子操作（同一文件系统），确保写入完整性
      await fs.promises.rename(tmpPath, filePath)

      // P1-11 修复：写后校验 — 读取刚写入的文件，确认内容一致
      try {
        const readBack = await fs.promises.readFile(filePath, 'utf-8')
        if (readBack !== content) {
          logger.warn(
            `P1-11: 写后校验不一致 (${filePath})，重试写入`
          )
          // 重试写入（同样使用原子写入）
          const retryTmpPath = filePath + '.retry.tmp'
          await fs.promises.writeFile(retryTmpPath, content, 'utf-8')
          await fs.promises.rename(retryTmpPath, filePath)
        }
      } catch (verifyError) {
        // 校验读取失败（文件系统延迟等），记录警告
        logger.warn(
          `P1-11: 写后校验读取失败 (${filePath}): ${verifyError instanceof Error ? verifyError.message : String(verifyError)}`
        )
      }
    } finally {
      // 确保锁总是被释放
      await this.releaseLock(skillId)
    }
  }

  /**
   * P2-14 修复：启动时清理所有残留锁文件
   *
   * 扫描版本存储目录下的所有 .lock 文件，
   * 检查锁持有进程是否存活，移除死进程的残留锁。
   *
   * @returns 清理的锁文件数量
   */
  async cleanupStaleLocks(): Promise<number> {
    let cleanedCount = 0

    try {
      const entries = await fs.promises.readdir(this.storeDir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const lockPath = path.join(this.storeDir, entry.name, '.lock')
          try {
            const lockContent = await fs.promises.readFile(lockPath, 'utf-8')
            const lockPid = parseInt(lockContent.split('\n')[0] ?? '0', 10)

            if (lockPid > 0 && !isProcessAlive(lockPid)) {
              await fs.promises.unlink(lockPath)
              cleanedCount++
              logger.info(`P2-14: 清理死进程残留锁 (PID=${lockPid}): ${lockPath}`)
            }
          } catch {
            // 锁文件不存在或读取失败，跳过
          }
        }
      }
    } catch {
      // 存储目录不存在，跳过
    }

    return cleanedCount
  }
}

/**
 * P2-14 修复：检查指定 PID 的进程是否存活
 *
 * 跨平台实现：
 * - Windows: 使用 `tasklist` 命令检查
 * - Unix: 使用 `kill(pid, 0)` 信号检查
 *
 * @param pid - 进程 ID
 * @returns 进程是否存活
 */
function isProcessAlive(pid: number): boolean {
  try {
    if (process.platform === 'win32') {
      // Windows: 使用 tasklist 检查进程
      // 注意：这是同步操作，但仅在锁冲突时调用，不影响热路径
      const { execSync } = require('node:child_process') as typeof import('node:child_process')
      const output = execSync(`tasklist /FI "PID eq ${pid}" /NH`, {
        encoding: 'utf-8',
        timeout: 3000,
        windowsHide: true,
      })
      return output.includes(String(pid))
    } else {
      // Unix: kill(pid, 0) 不发送信号，仅检查进程是否存在
      process.kill(pid, 0)
      return true
    }
  } catch {
    // P3-26: 进程不存在或权限不足，视为不活跃
    return false
  }
}
