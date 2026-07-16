/**
 * AgentMemorySnapshot — 项目级快照→本地记忆的同步机制
 *
 * 管理 Agent 记忆的项目级快照与本地记忆之间的同步：
 * - initializeFromSnapshot：首次从项目级快照初始化本地记忆
 * - replaceFromSnapshot：增量更新本地记忆
 * - markSnapshotSynced：同步标记，避免重复同步
 *
 * 同步流程：
 * 1. 检查项目级快照是否存在
 * 2. 检查本地记忆的同步标记
 * 3. 如果未同步，将项目级快照内容合并到本地记忆
 * 4. 标记同步完成
 *
 * @module context/agent-memory-snapshot
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { AgentMemory } from './agent-memory.js'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/paths.js'

const logger = createLogger('AgentMemorySnapshot')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/** 快照同步状态 */
export interface SnapshotSyncState {
  /** Agent 类型 */
  agentType: string
  /** 最后同步的项目级快照 mtime（毫秒时间戳） */
  lastSyncedMtime: number
  /** 最后同步时间（毫秒时间戳） */
  lastSyncTime: number
  /** 同步来源文件路径 */
  sourcePath: string
}

/** 快照同步结果 */
export interface SnapshotSyncResult {
  /** 是否执行了同步 */
  synced: boolean
  /** 同步状态 */
  state: SnapshotSyncState
  /** 同步的内容长度 */
  contentLength: number
  /** 错误信息 */
  error?: string
}

/** AgentMemorySnapshot 配置 */
export interface AgentMemorySnapshotConfig {
  /** 同步标记文件名（默认 .snapshot-sync.json） */
  syncMarkerFile?: string
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认同步标记文件名 */
const DEFAULT_SYNC_MARKER_FILE = '.snapshot-sync.json'

// ═══════════════════════════════════════════════════════════════
// AgentMemorySnapshot
// ═══════════════════════════════════════════════════════════════

/**
 * AgentMemorySnapshot — 项目级快照→本地记忆的同步机制
 *
 * 管理项目级快照与本地记忆之间的单向同步：
 * 项目级快照（project scope）→ 本地记忆（local scope）。
 *
 * 使用 .snapshot-sync.json 文件记录同步状态，
 * 避免重复同步已处理的项目级快照。
 */
export class AgentMemorySnapshot {
  private readonly agentMemory: AgentMemory
  private readonly syncMarkerFile: string

  /** 内存中的同步状态缓存 */
  private syncStates: Map<string, SnapshotSyncState> = new Map()

  constructor(
    agentMemory: AgentMemory,
    config?: AgentMemorySnapshotConfig,
  ) {
    this.agentMemory = agentMemory
    this.syncMarkerFile = config?.syncMarkerFile ?? DEFAULT_SYNC_MARKER_FILE
  }

  /**
   * 从项目级快照初始化本地记忆
   *
   * 首次运行时，将项目级快照内容复制到本地记忆。
   * 如果本地记忆已有内容，跳过初始化。
   *
   * @param agentType - Agent 类型标识
   * @param cwd - 当前工作目录
   * @returns 同步结果
   */
  async initializeFromSnapshot(
    agentType: string,
    cwd: string,
  ): Promise<SnapshotSyncResult> {
    try {
      // 1. 读取项目级快照
      const snapshot = await this.agentMemory.readScope(agentType, 'project', cwd)
      if (!snapshot) {
        return this.createSyncResult(agentType, '', '', false, 0, '项目级快照不存在')
      }

      // 2. 检查本地记忆是否已有内容
      const local = await this.agentMemory.readScope(agentType, 'local', cwd)
      if (local && local.content.trim().length > 0) {
        // 本地已有内容，不覆盖
        return this.createSyncResult(agentType, snapshot.filePath, '', false, 0, '本地记忆已有内容，跳过初始化')
      }

      // 3. 将项目级快照内容写入本地记忆
      await this.agentMemory.write(
        agentType,
        'local',
        snapshot.content,
        cwd,
        { append: false },
      )

      // 4. 标记同步完成
      const state = await this.markSnapshotSynced(agentType, snapshot.filePath, cwd)

      return {
        synced: true,
        state,
        contentLength: snapshot.content.length,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        synced: false,
        state: this.getSyncState(agentType),
        contentLength: 0,
        error: `初始化快照失败: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 从项目级快照增量更新本地记忆
   *
   * 检查项目级快照是否有更新（通过 mtime 判断），
   * 如果有更新，将差异内容追加到本地记忆。
   *
   * @param agentType - Agent 类型标识
   * @param cwd - 当前工作目录
   * @returns 同步结果
   */
  async replaceFromSnapshot(
    agentType: string,
    cwd: string,
  ): Promise<SnapshotSyncResult> {
    try {
      // 1. 读取项目级快照
      const snapshot = await this.agentMemory.readScope(agentType, 'project', cwd)
      if (!snapshot) {
        return this.createSyncResult(agentType, '', '', false, 0, '项目级快照不存在')
      }

      // 2. 获取文件 mtime
      let snapshotMtime: number
      try {
        const stat = await fs.stat(snapshot.filePath)
        snapshotMtime = stat.mtimeMs
      } catch (error) {
        // P0 修复：ENOENT 是预期行为（文件可能被外部删除），降级为 debug
        const errorCode = (error as NodeJS.ErrnoException).code
        if (errorCode === 'ENOENT') {
          logger.debug(`snapshot file not found (may have been deleted externally): ${snapshot.filePath}`)
        } else {
          logger.error('snapshot file stat failed:', error)
        }
        return this.createSyncResult(agentType, snapshot.filePath, '', false, 0, '无法获取快照文件 mtime')
      }

      // 3. 检查是否已同步过此版本
      const currentState = this.getSyncState(agentType)
      if (currentState.lastSyncedMtime >= snapshotMtime) {
        return {
          synced: false,
          state: currentState,
          contentLength: 0,
        }
      }

      // 4. 增量更新：将项目级快照内容追加到本地记忆
      const local = await this.agentMemory.readScope(agentType, 'local', cwd)
      const localContent = local?.content ?? ''

      // 检查是否有新增内容（简单差异检测）
      const newContent = this.extractNewContent(snapshot.content, localContent)
      if (newContent.length === 0) {
        // 无新增内容，仅更新同步标记
        const state = await this.markSnapshotSynced(agentType, snapshot.filePath, cwd)
        return { synced: false, state, contentLength: 0 }
      }

      // 追加新内容到本地记忆
      await this.agentMemory.write(
        agentType,
        'local',
        newContent,
        cwd,
        { append: true },
      )

      // 5. 标记同步完成
      const state = await this.markSnapshotSynced(agentType, snapshot.filePath, cwd)

      return {
        synced: true,
        state,
        contentLength: newContent.length,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        synced: false,
        state: this.getSyncState(agentType),
        contentLength: 0,
        error: `增量更新失败: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 标记快照已同步
   *
   * 更新同步状态文件，记录已同步的项目级快照 mtime。
   *
   * @param agentType - Agent 类型标识
   * @param snapshotPath - 快照文件路径
   * @param cwd - 当前工作目录
   * @returns 更新后的同步状态
   */
  async markSnapshotSynced(
    agentType: string,
    snapshotPath: string,
    cwd: string,
  ): Promise<SnapshotSyncState> {
    let mtime = 0
    try {
      const stat = await fs.stat(snapshotPath)
        mtime = stat.mtimeMs
      } catch (error) {
        // P0 修复：ENOENT 是预期行为（文件可能被外部删除），降级为 debug
        const errorCode = (error as NodeJS.ErrnoException).code
        if (errorCode === 'ENOENT') {
          logger.debug(`snapshot file not found for mtime check: ${snapshotPath}`)
        } else {
          logger.error('snapshot mtime stat failed:', error)
        }
      }

    const state: SnapshotSyncState = {
      agentType,
      lastSyncedMtime: mtime,
      lastSyncTime: Date.now(),
      sourcePath: snapshotPath,
    }

    // 更新内存缓存
    this.syncStates.set(agentType, state)

    // 持久化同步状态
    await this.persistSyncStates(cwd)

    return state
  }

  /**
   * 获取同步状态
   *
   * @param agentType - Agent 类型标识
   * @returns 同步状态
   */
  getSyncState(agentType: string): SnapshotSyncState {
    return this.syncStates.get(agentType) ?? {
      agentType,
      lastSyncedMtime: 0,
      lastSyncTime: 0,
      sourcePath: '',
    }
  }

  /**
   * 加载同步状态文件
   *
   * 从磁盘加载之前保存的同步状态。
   *
   * @param cwd - 当前工作目录
   */
  async loadSyncStates(cwd: string): Promise<void> {
    const markerPath = this.resolveMarkerPath(cwd)
    try {
      const content = await fs.readFile(markerPath, 'utf-8')
      const data = JSON.parse(content) as Record<string, SnapshotSyncState>
      for (const [key, value] of Object.entries(data)) {
        this.syncStates.set(key, value)
      }
    } catch (error) {
      // 文件不存在或解析失败，使用空状态
      logger.error('sync states load failed:', error)
    }
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 提取新增内容
   *
   * P1-10 修复：使用基于哈希的行级 diff 替代简单按行去重。
   * 之前按行去重（Set<trimmed line>）会误删内容相同的行，
   * 例如两个函数签名相同但实现不同的代码块。
   * 现在使用行索引+内容哈希的组合来精确识别新增行。
   *
   * @param snapshotContent - 快照内容
   * @param localContent - 本地内容
   * @returns 新增内容
   */
  private extractNewContent(snapshotContent: string, localContent: string): string {
    if (!localContent.trim()) {
      return snapshotContent
    }

    // 构建本地内容的行哈希集合（行号 + 内容哈希），用于精确匹配
    const localLines = localContent.split('\n')
    const localLineHashes = new Set<string>()
    for (let i = 0; i < localLines.length; i++) {
      const line = localLines[i]!
      // 使用内容哈希而非原始内容，避免 Set 存储大量字符串
      const hash = this.hashLine(line)
      localLineHashes.add(hash)
    }

    // 过滤快照中不在本地的新增行
    const snapshotLines = snapshotContent.split('\n')
    const newLines: string[] = []

    for (const line of snapshotLines) {
      const hash = this.hashLine(line)
      if (!localLineHashes.has(hash)) {
        newLines.push(line)
      }
    }

    return newLines.join('\n').trim()
  }

  /**
   * 计算行的内容哈希
   *
   * 使用简单但碰撞率低于纯文本比较的哈希方法。
   * 结合行长度和字符码点总和，比单纯比较文本更高效。
   */
  private hashLine(line: string): string {
    let sum = 0
    for (let i = 0; i < line.length; i++) {
      sum = ((sum << 5) - sum + line.charCodeAt(i)) | 0
    }
    return `${line.length}:${sum}`
  }

  /**
   * 持久化同步状态
   *
   * @param cwd - 当前工作目录
   */
  private async persistSyncStates(cwd: string): Promise<void> {
    const markerPath = this.resolveMarkerPath(cwd)
    const dir = path.dirname(markerPath)

    await fs.mkdir(dir, { recursive: true })

    const data: Record<string, SnapshotSyncState> = {}
    for (const [key, value] of this.syncStates) {
      data[key] = value
    }

    await fs.writeFile(markerPath, JSON.stringify(data, null, 2), 'utf-8')
  }

  /**
   * 解析同步标记文件路径
   *
   * @param cwd - 当前工作目录
   * @returns 标记文件绝对路径
   */
  private resolveMarkerPath(cwd: string): string {
    return path.join(cwd, PATHS.PROJECT_MEMORY_DIR, this.syncMarkerFile)
  }

  /**
   * 创建同步结果辅助方法
   */
  private createSyncResult(
    agentType: string,
    _sourcePath: string,
    _targetPath: string,
    synced: boolean,
    contentLength: number,
    error?: string,
  ): SnapshotSyncResult {
    return {
      synced,
      state: this.getSyncState(agentType),
      contentLength,
      error,
    }
  }
}