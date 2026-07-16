/**
 * 沙箱实例管理服务
 *
 * 管理沙箱实例的生命周期，包括创建、复用、销毁和自动重建。
 * SandboxManager 运行在后端（Express），通过 SandboxTransport 接口
 * 与渲染进程中的 WebContainer 通信。
 *
 * 通信路径：
 * SandboxManager → SandboxTransport → HTTP API → ipcMain → webContents → WebContainer
 *
 * 状态机转换：
 * - 正常路径：None → Booting → Ready → Busy → Ready
 * - 异常路径：Booting → Error、Busy → Error、Error → Booting（自动重建）
 *
 * 实例上限为 1，同一会话复用同一实例。
 *
 * 用法：
 * ```ts
 * const manager = new SandboxManager(config)
 * manager.setTransport(transport)
 *
 * // 首次执行触发实例创建
 * const result = await manager.execute('npm test', { cwd: '/project' })
 *
 * // 同一会话复用实例
 * const result2 = await manager.execute('npm run build', { cwd: '/project' })
 *
 * // 会话结束时销毁
 * await manager.destroy()
 * ```
 *
 * @module sandbox/sandbox-manager
 */

import type {
  SandboxInstance,
  SandboxStatus,
  SandboxInstanceStatus,
  SandboxExecutionOptions,
  SandboxExecutionResult,
  FileSyncDirection,
  FileSyncResult,
  SandboxConfig,
  FileSyncItem,
} from './types.js'
import { FileSyncService } from './file-sync-service.js'
import type { FileSyncOptions } from './file-sync-service.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SandboxManager')

/** 沙箱通信传输层接口 */
export interface SandboxTransport {
  /** 启动沙箱实例，返回实例 ID */
  boot(): Promise<{ instanceId: string }>
  /** 在沙箱中执行命令 */
  execute(command: string, options: SandboxExecutionOptions): Promise<SandboxExecutionResult>
  /** 销毁沙箱实例 */
  destroy(): Promise<void>
  /** 同步文件 */
  syncFiles(direction: FileSyncDirection, files: FileSyncItem[]): Promise<{ synced: number; failed: number }>
}

/**
 * 沙箱实例管理器
 *
 * 管理单个沙箱实例的完整生命周期。通过 SandboxTransport 接口
 * 与底层沙箱运行时通信，实现实例创建、命令执行、自动重建和销毁。
 *
 * 关键特性：
 * - 实例上限为 1，同一会话复用同一实例
 * - 崩溃后自动重建（rebuildDelay 后尝试，最多 maxRebuildAttempts 次）
 * - 启动超时保护（bootTimeout）
 * - 状态机转换正确覆盖正常和异常路径
 */
export class SandboxManager {
  /** 当前沙箱实例（上限 1） */
  private instance: SandboxInstance | null = null

  /** 最近已知的实例状态（用于 instance 为 null 时返回正确状态） */
  private lastKnownStatus: SandboxInstanceStatus = 'none'

  /** 通信传输层 */
  private transport: SandboxTransport | null = null

  /** 文件同步服务 */
  private fileSyncService: FileSyncService

  /** 沙箱配置 */
  private config: SandboxConfig

  /** 重建定时器 */
  private rebuildTimer: NodeJS.Timeout | null = null

  /** 当前重建尝试次数 */
  private rebuildAttempts = 0

  constructor(config: SandboxConfig) {
    this.config = config
    this.fileSyncService = new FileSyncService(null, config)
  }

  /** 设置通信传输层 */
  setTransport(transport: SandboxTransport): void {
    this.transport = transport
    this.fileSyncService.setTransport(transport)
    logger.info('沙箱传输层已设置')
  }

  /**
   * 获取或创建沙箱实例
   *
   * - 实例已存在且状态为 Ready：直接复用
   * - 实例状态为 Error：尝试重建
   * - 实例不存在：创建新实例
   *
   * @throws {Error} 传输层未配置时抛出异常
   */
  async getOrCreateInstance(): Promise<SandboxInstance> {
    // 实例已存在且状态为 Ready：直接复用
    if (this.instance && this.instance.status === 'ready') {
      logger.debug('复用现有沙箱实例', { instanceId: this.instance.instanceId })
      return this.instance
    }

    // 实例状态为 Busy：也允许复用（可能并发调用场景）
    if (this.instance && this.instance.status === 'busy') {
      logger.debug('沙箱实例当前繁忙，仍返回引用', { instanceId: this.instance.instanceId })
      return this.instance
    }

    // 实例状态为 Error：尝试重建
    if (this.instance && this.instance.status === 'error') {
      logger.info('沙箱实例处于错误状态，尝试重建', {
        instanceId: this.instance.instanceId,
        rebuildAttempts: this.rebuildAttempts,
      })
      await this.rebuild()
      return this.instance!
    }

    // 实例不存在或已销毁：创建新实例
    if (!this.transport) {
      throw new Error('Sandbox transport not configured')
    }

    logger.info('创建新沙箱实例')
    return this.boot()
  }

  /**
   * 在沙箱中执行命令
   *
   * 自动获取或创建沙箱实例，执行命令后更新状态。
   * 执行失败时将实例标记为 Error 状态并调度自动重建。
   *
   * @param command - 要执行的命令
   * @param options - 执行选项（工作目录、环境变量、超时等）
   * @returns 执行结果（stdout、stderr、exitCode、duration）
   * @throws {Error} 沙箱未就绪或传输层未配置时抛出异常
   */
  async execute(command: string, options: SandboxExecutionOptions): Promise<SandboxExecutionResult> {
    const instance = await this.getOrCreateInstance()

    if (instance.status !== 'ready' && instance.status !== 'busy') {
      throw new Error(`Sandbox not ready, current status: ${instance.status}`)
    }

    this.updateStatus('busy')
    logger.debug('执行沙箱命令', { command, cwd: options.cwd })

    try {
      const result = await this.transport!.execute(command, options)
      this.instance!.commandCount++
      this.updateStatus('ready')
      logger.debug('沙箱命令执行完成', {
        command,
        exitCode: result.exitCode,
        duration: result.duration,
      })
      return result
    } catch (error) {
      this.updateStatus('error')
      this.scheduleRebuild()
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error('沙箱命令执行失败', { command, error: errorMsg })
      throw error
    }
  }

  /**
   * 销毁沙箱实例
   *
   * 取消待执行的重建定时器，通过传输层销毁底层实例，
   * 清理内部状态。销毁失败时仍继续清理，确保状态一致。
   */
  async destroy(): Promise<void> {
    logger.info('销毁沙箱实例')

    // 停止文件监听
    this.fileSyncService.stopWatching()

    // 取消重建定时器
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer)
      this.rebuildTimer = null
    }

    // 通过传输层销毁底层实例
    if (this.transport && this.instance) {
      try {
        await this.transport.destroy()
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        logger.warn('沙箱传输层销毁失败，继续清理', { error: errorMsg })
      }
    }

    this.updateStatus('destroyed')
    this.instance = null

  }

  /**
   * 获取沙箱状态
   *
   * 返回当前沙箱实例的状态信息，包括运行时间、命令计数和内存使用。
   * 无实例时返回默认的空状态。
   */
  getStatus(): SandboxStatus {
    if (!this.instance) {
      return {
        status: this.lastKnownStatus,
        instanceId: null,
        uptime: 0,
        commandCount: 0,
        memoryUsage: 0,
      }
    }

    const uptime = Date.now() - new Date(this.instance.createdAt).getTime()

    return {
      status: this.instance.status,
      instanceId: this.instance.instanceId,
      uptime,
      commandCount: this.instance.commandCount,
      memoryUsage: this.instance.memoryUsage,
    }
  }

  /**
   * 触发文件同步
   *
   * 委托给 FileSyncService 实现。host-to-sandbox 方向使用增量同步，
   * sandbox-to-host 方向暂不支持。
   *
   * @param direction - 同步方向（host-to-sandbox 或 sandbox-to-host）
   * @param sourceDir - 源目录路径（host-to-sandbox 时为宿主机项目目录）
   */
  async syncFiles(direction: FileSyncDirection, sourceDir?: string): Promise<FileSyncResult> {
    if (direction === 'sandbox-to-host') {
      logger.warn('sandbox-to-host 同步暂不支持')
      return {
        direction,
        totalFiles: 0,
        syncedFiles: 0,
        skippedFiles: 0,
        failedFiles: 0,
        conflictedFiles: 0,
        duration: 0,
        errors: [],
      }
    }

    if (!sourceDir) {
      logger.warn('host-to-sandbox 同步需要指定 sourceDir')
      return {
        direction,
        totalFiles: 0,
        syncedFiles: 0,
        skippedFiles: 0,
        failedFiles: 0,
        conflictedFiles: 0,
        duration: 0,
        errors: [],
      }
    }

    const options: FileSyncOptions = {
      sourceDir,
      excludePatterns: this.config.syncExcludePatterns,
      maxFileSize: this.config.maxSyncFileSize,
      syncTimeout: 30_000,
    }

    return this.fileSyncService.syncIncremental(options)
  }

  // ─── 私有方法 ──────────────────────────────────────────────

  /**
   * 启动沙箱实例
   *
   * 通过传输层启动底层沙箱，带超时保护。
   * 启动成功后创建实例记录，失败时标记为 Error 并调度重建。
   */
  private async boot(): Promise<SandboxInstance> {
    this.updateStatus('booting')
    logger.info('正在启动沙箱实例', { bootTimeout: this.config.bootTimeout })

    try {
      const { instanceId } = await Promise.race([
        this.transport!.boot(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Sandbox boot timeout (${this.config.bootTimeout}ms)`)),
            this.config.bootTimeout,
          ),
        ),
      ])

      this.instance = {
        instanceId,
        status: 'ready',
        createdAt: new Date().toISOString(),
        commandCount: 0,
        memoryUsage: 0,
        lastSyncAt: null,
      }

      this.rebuildAttempts = 0
      logger.info('沙箱实例启动成功', { instanceId })
      return this.instance
    } catch (error) {
      this.updateStatus('error')
      this.scheduleRebuild()
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error('沙箱实例启动失败', { error: errorMsg })
      throw error
    }
  }

  /**
   * 重建沙箱实例
   *
   * 先销毁当前实例，再重新启动。
   * 受 maxRebuildAttempts 限制，达到上限后不再尝试。
   *
   * 注意：destroy() 不再重置 rebuildAttempts，因此无需保存/恢复计数。
   * rebuildAttempts 仅在 boot() 成功后重置。
   */
  private async rebuild(): Promise<void> {
    if (this.rebuildAttempts >= this.config.maxRebuildAttempts) {
      logger.warn('已达最大重建次数，不再尝试', {
        maxRebuildAttempts: this.config.maxRebuildAttempts,
      })
      return
    }

    this.rebuildAttempts++
    logger.info('重建沙箱实例', { attempt: this.rebuildAttempts, max: this.config.maxRebuildAttempts })

    await this.destroy()
    await this.boot()
  }

  /**
   * 调度自动重建
   *
   * 在 rebuildDelay 毫秒后尝试重建沙箱实例。
   * 已有重建定时器或已达最大重建次数时跳过。
   * 重建失败时递归调度下一次重建。
   */
  private scheduleRebuild(): void {
    // 已有定时器在等待
    if (this.rebuildTimer) return

    // 已达最大重建次数
    if (this.rebuildAttempts >= this.config.maxRebuildAttempts) {
      logger.warn('已达最大重建次数，不再调度自动重建', {
        maxRebuildAttempts: this.config.maxRebuildAttempts,
      })
      return
    }

    logger.info('调度沙箱自动重建', {
      delay: this.config.rebuildDelay,
      nextAttempt: this.rebuildAttempts + 1,
    })

    this.rebuildTimer = setTimeout(async () => {
      this.rebuildTimer = null
      try {
        await this.rebuild()
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        logger.warn('自动重建失败，继续调度', { error: errorMsg })
        this.scheduleRebuild()
      }
    }, this.config.rebuildDelay)
  }

  /**
   * 更新实例状态
   *
   * 仅在实例存在时更新状态字段。
   * 同时更新 lastKnownStatus，确保 instance 为 null 时仍可返回正确状态。
   */
  private updateStatus(status: SandboxInstanceStatus): void {
    this.lastKnownStatus = status
    if (this.instance) {
      this.instance.status = status
    }
  }
}