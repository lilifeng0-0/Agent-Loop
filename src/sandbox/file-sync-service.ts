/**
 * 文件同步服务
 *
 * 负责将项目文件同步到 WebContainer 沙箱中，确保沙箱内的文件系统与宿主机保持一致。
 * 支持全量同步、增量同步（基于文件 hash 比较）和文件监听自动同步。
 *
 * 通信路径：
 * FileSyncService (主进程)
 *   → SandboxTransport.syncFiles()
 *   → HTTP API / ipcMain / webContents
 *   → 渲染进程 WebContainerService.writeFile()
 *
 * 用法：
 * ```ts
 * const syncService = new FileSyncService(transport, config)
 *
 * // 全量同步
 * const result = await syncService.syncFull({
 *   sourceDir: '/path/to/project',
 *   excludePatterns: ['node_modules/**'],
 *   maxFileSize: 10 * 1024 * 1024,
 *   syncTimeout: 30000,
 * })
 *
 * // 增量同步
 * const result = await syncService.syncIncremental(options)
 *
 * // 文件监听
 * syncService.startWatching(options)
 * syncService.stopWatching()
 * ```
 *
 * @module sandbox/file-sync-service
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { FileSyncDirection, FileSyncResult, FileSyncItem, SandboxConfig } from './types.js'
import type { SandboxTransport } from './sandbox-manager.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('FileSyncService')

// ─── 默认排除模式 ──────────────────────────────────────────────

/** 默认排除的目录和文件模式 */
const DEFAULT_EXCLUDE_PATTERNS: readonly string[] = Object.freeze([
  'node_modules/**',
  '.git/**',
  'dist/**',
  'build/**',
  '.next/**',
  '*.log',
  '.env',
  '.env.local',
])

// ─── 默认同步配置 ──────────────────────────────────────────────

/** 默认单文件最大大小：10MB */
const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024

/** 默认同步超时：30 秒 */
const DEFAULT_SYNC_TIMEOUT = 30_000

/** 默认分批同步大小：50 个文件/批 */
const DEFAULT_MAX_BATCH_SIZE = 50

// ─── 接口定义 ──────────────────────────────────────────────────

/** 文件同步选项 */
export interface FileSyncOptions {
  /** 源目录（宿主机路径） */
  sourceDir: string
  /** 排除模式（glob 风格） */
  excludePatterns: string[]
  /** 单文件最大大小（字节） */
  maxFileSize: number
  /** 同步超时（ms） */
  syncTimeout: number
  /** 分批同步大小（文件数/批，默认 50） */
  maxBatchSize?: number
}

/** 文件同步状态 */
export interface FileSyncStatus {
  /** 是否正在监听文件变更 */
  watching: boolean
  /** 上次同步时间 */
  lastSyncAt?: Date
  /** 上次同步统计 */
  stats?: FileSyncResult
}

/** 文件条目（内部使用，包含 hash 用于增量同步比较） */
interface FileEntry {
  /** 相对路径（相对于 sourceDir） */
  relativePath: string
  /** 绝对路径 */
  absolutePath: string
  /** 文件内容 */
  content: string
  /** 文件 SHA-256 hash */
  hash: string
  /** 文件大小（字节） */
  size: number
}

/**
 * 文件同步错误
 *
 * 统一的同步错误类，包含错误码和上下文信息。
 * 错误码以 SANDBOX_SYNC_ 前缀，与项目现有 SANDBOX_ 前缀规范一致。
 */
export class FileSyncError extends Error {
  /** 错误码 */
  readonly code: string
  /** 关联文件路径（可选） */
  readonly filePath?: string
  /** HTTP 状态码（可选） */
  readonly statusCode?: number

  constructor(code: string, message: string, filePath?: string, statusCode?: number) {
    super(message)
    this.name = 'FileSyncError'
    this.code = code
    this.filePath = filePath
    this.statusCode = statusCode
  }
}

/**
 * 统一错误处理
 *
 * 将未知错误转换为 FileSyncError，保持错误可追溯。
 */
function handleSyncError(error: unknown, operation: string, filePath?: string): FileSyncError {
  if (error instanceof FileSyncError) {
    return error
  }

  const message = error instanceof Error ? error.message : String(error)
  logger.error(`${operation} 失败`, { error: message, filePath })

  return new FileSyncError(
    'SANDBOX_SYNC_FAILED',
    `${operation} 失败: ${message}`,
    filePath,
  )
}

// ─── Glob 模式匹配 ──────────────────────────────────────────────

/**
 * 检查路径是否匹配排除模式
 *
 * 支持的 glob 模式：
 * - `dir/**` — 匹配目录下所有文件和子目录
 * - `*.ext`  — 匹配特定扩展名
 * - `name`   — 精确匹配文件或目录名
 *
 * @param relativePath - 相对路径（使用 / 作为分隔符）
 * @param patterns - 排除模式列表
 * @returns true 表示路径应被排除
 */
function isExcluded(relativePath: string, patterns: readonly string[]): boolean {
  const normalizedPath = relativePath.replace(/\\/g, '/')
  const segments = normalizedPath.split('/')

  for (const pattern of patterns) {
    // dir/** — 匹配目录下所有内容
    if (pattern.endsWith('/**')) {
      const dirPrefix = pattern.slice(0, -3)
      // 路径以该目录开头，或路径的某个段等于该目录
      if (normalizedPath.startsWith(dirPrefix + '/') || segments.includes(dirPrefix)) {
        return true
      }
    }
    // *.ext — 匹配扩展名
    else if (pattern.startsWith('*.')) {
      const ext = pattern.slice(1) // 包含点号，如 .log
      if (normalizedPath.endsWith(ext)) {
        return true
      }
    }
    // 精确匹配文件名或目录名
    else {
      if (segments.includes(pattern) || normalizedPath === pattern) {
        return true
      }
    }
  }

  return false
}

// ─── FileSyncService 实现 ──────────────────────────────────────────

/**
 * 文件同步服务
 *
 * 将宿主机项目文件同步到 WebContainer 沙箱中。
 * 支持全量同步、增量同步（基于文件 hash 比较）和文件监听自动同步。
 *
 * 与 SandboxManager 的协调：
 * - 只在沙箱状态为 Ready 时执行同步
 * - SandboxManager 在状态变为 Ready 后可自动触发首次全量同步
 *
 * 关键设计决策：
 * - 文件 hash 使用 SHA-256，确保增量同步的准确性
 * - 文件监听使用 fs.watch，检测到变更后延迟合并（debounce），避免频繁同步
 * - 超时保护：同步操作有超时限制，防止无限等待
 * - 排除规则：默认排除 node_modules、.git、dist 等目录
 */
export class FileSyncService {
  /** 通信传输层 */
  private transport: SandboxTransport | null = null

  /** 沙箱配置 */
  private config: SandboxConfig

  /** 文件 hash 缓存（相对路径 → hash），用于增量同步 */
  private hashCache: Map<string, string> = new Map()

  /** 文件监听器实例 */
  private watcher: fs.FSWatcher | null = null

  /** 当前是否正在监听 */
  private watching = false

  /** 上次同步时间 */
  private lastSyncAt: Date | null = null

  /** 上次同步结果 */
  private lastSyncStats: FileSyncResult | null = null

  /** 防抖定时器（文件监听场景） */
  private debounceTimer: NodeJS.Timeout | null = null

  /** 防抖延迟（毫秒） */
  private readonly debounceDelayMs = 500

  /** 当前监听选项 */
  private watchOptions: FileSyncOptions | null = null

  /**
   * @param transport - 沙箱通信传输层（可选，后续通过 setTransport 设置）
   * @param config - 沙箱配置
   */
  constructor(transport: SandboxTransport | null, config: SandboxConfig) {
    this.transport = transport
    this.config = config
  }

  /**
   * 设置通信传输层
   *
   * 允许延迟注入传输层，适用于传输层和同步服务相互依赖的场景。
   */
  setTransport(transport: SandboxTransport): void {
    this.transport = transport
    logger.info('文件同步传输层已设置')
  }

  // ─── 全量同步 ──────────────────────────────────────────────

  /**
   * 全量同步：将指定目录下的所有文件同步到沙箱
   *
   * 遍历源目录，逐文件读取并分批同步到沙箱，避免大项目 OOM。
   * 同步完成后更新 hash 缓存，供后续增量同步使用。
   *
   * @param options - 同步选项
   * @returns 同步结果统计
   * @throws {FileSyncError} 传输层未配置或同步超时时抛出异常
   */
  async syncFull(options: FileSyncOptions): Promise<FileSyncResult> {
    const startTime = Date.now()
    this.ensureTransport()

    const effectiveOptions = this.applyDefaults(options)
    const errors: Array<{ file: string; error: string }> = []
    let syncedFiles = 0
    let skippedFiles = 0
    let failedFiles = 0

    logger.info('开始全量同步', { sourceDir: effectiveOptions.sourceDir })

    try {
      // 分批遍历目录，逐文件处理避免 OOM
      const maxBatchSize = effectiveOptions.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE
      let batchItems: FileSyncItem[] = []
      let batchHashes: Array<{ relativePath: string; hash: string }> = []

      await this.walkAndProcess(effectiveOptions, async (entry) => {
        // 超过最大文件大小，跳过
        if (entry.size > effectiveOptions.maxFileSize) {
          skippedFiles++
          logger.debug(`文件超过大小限制，跳过: ${entry.relativePath} (${entry.size} bytes)`)
          return
        }

        batchItems.push({
          path: entry.relativePath,
          content: entry.content,
        })
        batchHashes.push({ relativePath: entry.relativePath, hash: entry.hash })

        // 达到批次大小，执行同步
        if (batchItems.length >= maxBatchSize) {
          const syncResult = await this.executeWithTimeout(
            this.transport!.syncFiles('host-to-sandbox', batchItems),
            effectiveOptions.syncTimeout,
            '全量同步（批次）',
          )
          syncedFiles += syncResult.synced
          failedFiles += syncResult.failed

          // 更新 hash 缓存
          for (const { relativePath, hash } of batchHashes) {
            this.hashCache.set(relativePath, hash)
          }

          // 释放内存
          batchItems = []
          batchHashes = []
        }
      })

      // 处理剩余的文件
      if (batchItems.length > 0) {
        const syncResult = await this.executeWithTimeout(
          this.transport!.syncFiles('host-to-sandbox', batchItems),
          effectiveOptions.syncTimeout,
          '全量同步（末批）',
        )
        syncedFiles += syncResult.synced
        failedFiles += syncResult.failed

        // 更新 hash 缓存
        for (const { relativePath, hash } of batchHashes) {
          this.hashCache.set(relativePath, hash)
        }

        // 释放内存
        batchItems = []
        batchHashes = []
      }
    } catch (error) {
      if (error instanceof FileSyncError) {
        throw error
      }
      throw handleSyncError(error, '全量同步')
    }

    const duration = Date.now() - startTime
    const result = this.buildResult('host-to-sandbox', syncedFiles, skippedFiles, failedFiles, 0, duration, errors)

    this.lastSyncAt = new Date()
    this.lastSyncStats = result

    logger.info('全量同步完成', {
      syncedFiles,
      skippedFiles,
      failedFiles,
      durationMs: duration,
    })

    return result
  }

  // ─── 增量同步 ──────────────────────────────────────────────

  /**
   * 增量同步：只同步变更的文件（基于文件 hash 比较）
   *
   * 遍历源目录，逐文件读取并计算 hash，与缓存中的 hash 比较。
   * 仅将 hash 不匹配的文件（新增或修改）分批同步到沙箱。
   * 同步完成后更新 hash 缓存。
   *
   * 首次调用时（hash 缓存为空），行为等同于全量同步。
   *
   * @param options - 同步选项
   * @returns 同步结果统计
   * @throws {FileSyncError} 传输层未配置或同步超时时抛出异常
   */
  async syncIncremental(options: FileSyncOptions): Promise<FileSyncResult> {
    const startTime = Date.now()
    this.ensureTransport()

    const effectiveOptions = this.applyDefaults(options)
    const errors: Array<{ file: string; error: string }> = []
    let syncedFiles = 0
    let skippedFiles = 0
    let failedFiles = 0

    logger.info('开始增量同步', { sourceDir: effectiveOptions.sourceDir })

    try {
      // 分批遍历目录，逐文件处理避免 OOM
      const maxBatchSize = effectiveOptions.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE
      let batchItems: FileSyncItem[] = []
      let batchHashes: Array<{ relativePath: string; hash: string }> = []
      const allPaths: string[] = []

      await this.walkAndProcess(effectiveOptions, async (entry) => {
        allPaths.push(entry.relativePath)

        // 超过最大文件大小，跳过
        if (entry.size > effectiveOptions.maxFileSize) {
          skippedFiles++
          // 仍然更新 hash 缓存
          this.hashCache.set(entry.relativePath, entry.hash)
          return
        }

        const cachedHash = this.hashCache.get(entry.relativePath)
        if (cachedHash === entry.hash) {
          // hash 匹配，文件未变更
          skippedFiles++
          return
        }

        // hash 不匹配或新增文件
        batchItems.push({
          path: entry.relativePath,
          content: entry.content,
        })
        batchHashes.push({ relativePath: entry.relativePath, hash: entry.hash })

        // 达到批次大小，执行同步
        if (batchItems.length >= maxBatchSize) {
          const syncResult = await this.executeWithTimeout(
            this.transport!.syncFiles('host-to-sandbox', batchItems),
            effectiveOptions.syncTimeout,
            '增量同步（批次）',
          )
          syncedFiles += syncResult.synced
          failedFiles += syncResult.failed

          // 更新 hash 缓存
          for (const { relativePath, hash } of batchHashes) {
            this.hashCache.set(relativePath, hash)
          }

          // 释放内存
          batchItems = []
          batchHashes = []
        }
      })

      // 处理剩余的变更文件
      if (batchItems.length > 0) {
        const syncResult = await this.executeWithTimeout(
          this.transport!.syncFiles('host-to-sandbox', batchItems),
          effectiveOptions.syncTimeout,
          '增量同步（末批）',
        )
        syncedFiles += syncResult.synced
        failedFiles += syncResult.failed

        // 更新 hash 缓存
        for (const { relativePath, hash } of batchHashes) {
          this.hashCache.set(relativePath, hash)
        }

        batchItems = []
        batchHashes = []
      }

      // 清理已删除文件的缓存条目
      const currentPaths = new Set(allPaths)
      for (const cachedPath of this.hashCache.keys()) {
        if (!currentPaths.has(cachedPath)) {
          this.hashCache.delete(cachedPath)
        }
      }
    } catch (error) {
      if (error instanceof FileSyncError) {
        throw error
      }
      throw handleSyncError(error, '增量同步')
    }

    const duration = Date.now() - startTime
    const result = this.buildResult('host-to-sandbox', syncedFiles, skippedFiles, failedFiles, 0, duration, errors)

    this.lastSyncAt = new Date()
    this.lastSyncStats = result

    logger.info('增量同步完成', {
      syncedFiles,
      skippedFiles,
      failedFiles,
      durationMs: duration,
    })

    return result
  }

  // ─── 文件监听 ──────────────────────────────────────────────

  /**
   * 启动文件监听
   *
   * 使用 fs.watch 监听源目录的文件变更事件，
   * 检测到变更后通过防抖机制延迟触发增量同步。
   *
   * 注意：
   * - 如果已在监听，先停止之前的监听再启动新的
   * - 文件监听不保证捕获所有变更（fs.watch 的已知限制）
   * - 变更事件会经过防抖处理，避免频繁同步
   *
   * @param options - 同步选项
   */
  startWatching(options: FileSyncOptions): void {
    // 如果已在监听，先停止
    if (this.watching) {
      this.stopWatching()
    }

    const effectiveOptions = this.applyDefaults(options)
    this.watchOptions = effectiveOptions

    logger.info('启动文件监听', { sourceDir: effectiveOptions.sourceDir })

    try {
      this.watcher = fs.watch(
        effectiveOptions.sourceDir,
        { recursive: true },
        (eventType, filename) => {
          if (!filename) return

          const relativePath = filename.replace(/\\/g, '/')

          // 检查是否被排除
          if (isExcluded(relativePath, effectiveOptions.excludePatterns)) {
            return
          }

          logger.debug(`检测到文件变更: ${eventType} ${relativePath}`)
          this.scheduleDebouncedSync()
        },
      )

      this.watcher.on('error', (error) => {
        const message = error instanceof Error ? error.message : String(error)
        logger.error('文件监听错误', { error: message })
      })

      this.watching = true
      logger.info('文件监听已启动')
    } catch (error) {
      this.watching = false
      throw handleSyncError(error, '启动文件监听')
    }
  }

  /**
   * 停止文件监听
   *
   * 关闭 fs.watch 监听器，取消待执行的防抖定时器。
   */
  stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }

    if (this.watcher) {
      this.watcher.close()
      this.watcher = null
    }

    this.watching = false
    this.watchOptions = null
    logger.info('文件监听已停止')
  }

  /**
   * 获取同步状态
   *
   * @returns 当前监听状态、上次同步时间和统计信息
   */
  getSyncStatus(): FileSyncStatus {
    return {
      watching: this.watching,
      lastSyncAt: this.lastSyncAt ?? undefined,
      stats: this.lastSyncStats ?? undefined,
    }
  }

  // ─── 私有方法 ──────────────────────────────────────────────

  /**
   * 确保传输层已配置
   *
   * @throws {FileSyncError} 传输层未配置时抛出异常
   */
  private ensureTransport(): void {
    if (!this.transport) {
      throw new FileSyncError(
        'SANDBOX_SYNC_TRANSPORT_NOT_CONFIGURED',
        '文件同步传输层未配置，无法执行同步',
        undefined,
        503,
      )
    }
  }

  /**
   * 应用默认值到同步选项
   *
   * 合并用户提供的选项和默认配置，确保所有字段都有有效值。
   */
  private applyDefaults(options: FileSyncOptions): FileSyncOptions {
    return {
      sourceDir: options.sourceDir,
      excludePatterns: options.excludePatterns.length > 0
        ? options.excludePatterns
        : [...this.config.syncExcludePatterns, ...DEFAULT_EXCLUDE_PATTERNS],
      maxFileSize: options.maxFileSize || this.config.maxSyncFileSize || DEFAULT_MAX_FILE_SIZE,
      syncTimeout: options.syncTimeout || DEFAULT_SYNC_TIMEOUT,
    }
  }

  /**
   * 递归遍历源目录并逐文件处理（避免 OOM）
   *
   * 遍历源目录，跳过排除模式匹配的路径，逐文件读取内容并调用回调处理。
   * 与 collectFiles() 不同，本方法不将所有文件内容保留在内存中，
   * 而是逐文件读取 → 回调处理 → 释放内存，适合大项目场景。
   *
   * @param options - 同步选项
   * @param processor - 文件处理回调，每读取一个文件后调用
   */
  private async walkAndProcess(
    options: FileSyncOptions,
    processor: (entry: FileEntry) => Promise<void>,
  ): Promise<void> {
    const walkDir = async (dirPath: string): Promise<void> => {
      let dirEntries: fs.Dirent[]

      try {
        dirEntries = await fs.promises.readdir(dirPath, { withFileTypes: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.warn(`无法读取目录 ${dirPath}: ${message}`)
        return
      }

      for (const entry of dirEntries) {
        const fullPath = path.join(dirPath, entry.name)
        const relativePath = path.relative(options.sourceDir, fullPath).replace(/\\/g, '/')

        // 检查排除规则
        if (isExcluded(relativePath, options.excludePatterns)) {
          continue
        }

        if (entry.isDirectory()) {
          // 递归遍历子目录
          await walkDir(fullPath)
        } else if (entry.isFile()) {
          try {
            const content = await fs.promises.readFile(fullPath, 'utf-8')
            const hash = this.computeHash(content)
            const stat = await fs.promises.stat(fullPath)

            const fileEntry: FileEntry = {
              relativePath,
              absolutePath: fullPath,
              content,
              hash,
              size: stat.size,
            }

            // 逐文件处理
            await processor(fileEntry)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            logger.warn(`无法读取文件 ${fullPath}: ${message}`)
          }
        }
        // 忽略符号链接和其他特殊文件类型
      }
    }

    await walkDir(options.sourceDir)
  }

  /**
   * 计算文件内容的 SHA-256 hash
   *
   * @param content - 文件内容字符串
   * @returns 十六进制格式的 hash 值
   */
  private computeHash(content: string): string {
    return crypto.createHash('sha256').update(content, 'utf-8').digest('hex')
  }

  /**
   * 带超时执行异步操作
   *
   * 为同步操作添加超时保护，超时后抛出 FileSyncError。
   *
   * @param promise - 要执行的异步操作
   * @param timeoutMs - 超时时间（毫秒）
   * @param operation - 操作描述（用于错误消息）
   * @returns 异步操作的结果
   * @throws {FileSyncError} 操作超时时抛出异常
   */
  private async executeWithTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    operation: string,
  ): Promise<T> {
    return Promise.race([
      promise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(
            new FileSyncError(
              'SANDBOX_SYNC_TIMEOUT',
              `${operation}超时 (${timeoutMs}ms)`,
            ),
          ),
          timeoutMs,
        ),
      ),
    ])
  }

  /**
   * 调度防抖同步
   *
   * 文件监听场景下，检测到变更后延迟执行增量同步，
   * 避免短时间内多次变更导致频繁同步。
   */
  private scheduleDebouncedSync(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
    }

    this.debounceTimer = setTimeout(async () => {
      this.debounceTimer = null

      if (!this.watchOptions) return

      try {
        await this.syncIncremental(this.watchOptions)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error('防抖增量同步失败', { error: message })
      }
    }, this.debounceDelayMs)
  }

  /**
   * 构建同步结果
   *
   * 创建符合 FileSyncResult 接口的结果对象。
   */
  private buildResult(
    direction: FileSyncDirection,
    syncedFiles: number,
    skippedFiles: number,
    failedFiles: number,
    conflictedFiles: number,
    duration: number,
    errors: Array<{ file: string; error: string }>,
  ): FileSyncResult {
    return {
      direction,
      totalFiles: syncedFiles + skippedFiles + failedFiles + conflictedFiles,
      syncedFiles,
      skippedFiles,
      failedFiles,
      conflictedFiles,
      duration,
      errors,
    }
  }
}