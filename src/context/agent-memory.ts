/**
 * AgentMemory — Agent 级记忆管理
 *
 * 三级作用域记忆隔离：user（全局）/ project（项目）/ local（会话）。
 * 每个 Agent 类型有独立的 MEMORY.md 目录，读取时按 local → project → user
 * 优先级合并，写入时按作用域写入对应目录。
 *
 * 设计原则：
 * - 向后兼容：与 MemoryReader 的 session/project/global 语义一致
 * - Agent 隔离：不同 Agent 类型的记忆目录互不干扰
 * - 读取合并：local 覆盖 project，project 覆盖 user
 * - 写入隔离：按作用域写入对应目录
 *
 * @module context/agent-memory
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { MemoryFile, MemoryScope } from './types.js'
import { MAX_CONTEXT_FILE_SIZE } from './types.js'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/paths.js'

const logger = createLogger('AgentMemory')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/** Agent 记忆作用域 */
export type AgentMemoryScope = 'user' | 'project' | 'local'

/** Agent 记忆条目 */
export interface AgentMemoryEntry {
  /** 记忆作用域 */
  scope: AgentMemoryScope
  /** Agent 类型标识（如 'main', 'reviewer', 'dream'） */
  agentType: string
  /** 记忆内容 */
  content: string
  /** 文件路径 */
  filePath: string
  /** 文件大小（字节） */
  size: number
}

/** Agent 记忆读取结果 */
export interface AgentMemoryReadResult {
  /** 合并后的记忆条目列表 */
  entries: AgentMemoryEntry[]
  /** 合并后的注入文本 */
  injectionText: string
  /** 加载耗时（毫秒） */
  duration: number
}

/** Agent 记忆写入选项 */
export interface AgentMemoryWriteOptions {
  /** 是否追加模式（默认 true），false 时覆盖整个文件 */
  append?: boolean
  /** 追加分隔符（默认 '\n\n'） */
  separator?: string
}

/** AgentMemory 配置 */
export interface AgentMemoryConfig {
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
  /** 用户级记忆根目录（默认 ~/.evo-forge/memory/） */
  userMemoryRoot?: string
  /** 项目级记忆目录名（默认 .evo-forge/memory/） */
  projectMemoryDir?: string
  /** 本地（会话）记忆目录名（默认 .evo-forge/memory/local/） */
  localMemoryDir?: string
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认用户级记忆根目录 */
const DEFAULT_USER_MEMORY_ROOT = PATHS.AGENT_MEMORY_DIR

/** 默认项目级记忆目录名 */
const DEFAULT_PROJECT_MEMORY_DIR = PATHS.PROJECT_MEMORY_DIR

/** 默认本地记忆目录名 */
const DEFAULT_LOCAL_MEMORY_DIR = PATHS.LOCAL_MEMORY_DIR


// ═══════════════════════════════════════════════════════════════
// AgentMemory
// ═══════════════════════════════════════════════════════════════

/**
 * AgentMemory — Agent 级记忆管理
 *
 * 三级作用域记忆隔离，每个 Agent 类型有独立的 MEMORY.md 目录。
 * 读取时按 local → project → user 优先级合并，
 * 同一 key 在高优先级作用域存在时覆盖低优先级。
 */
export class AgentMemory {
  private readonly maxFileSize: number
  private readonly userMemoryRoot: string
  private readonly projectMemoryDir: string
  private readonly localMemoryDir: string

  constructor(config?: AgentMemoryConfig) {
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
    this.userMemoryRoot = config?.userMemoryRoot ?? DEFAULT_USER_MEMORY_ROOT
    this.projectMemoryDir = config?.projectMemoryDir ?? DEFAULT_PROJECT_MEMORY_DIR
    this.localMemoryDir = config?.localMemoryDir ?? DEFAULT_LOCAL_MEMORY_DIR
  }

  // ─── 读取 ───────────────────────────────────────────────────

  /**
   * 读取 Agent 记忆
   *
   * 从三个作用域加载记忆文件，按优先级合并。
   * local > project > user，同 key 高优先级覆盖低优先级。
   *
   * @param agentType - Agent 类型标识
   * @param cwd - 当前工作目录
   * @returns 记忆读取结果
   */
  async read(agentType: string, cwd: string): Promise<AgentMemoryReadResult> {
    const startTime = Date.now()

    const entries = await this.loadAllScopes(agentType, cwd)
    const injectionText = this.formatInjection(entries)
    const duration = Date.now() - startTime

    return { entries, injectionText, duration }
  }

  /**
   * 读取指定作用域的记忆
   *
   * @param agentType - Agent 类型标识
   * @param scope - 记忆作用域
   * @param cwd - 当前工作目录
   * @returns 记忆条目，不存在时返回 null
   */
  async readScope(
    agentType: string,
    scope: AgentMemoryScope,
    cwd: string,
  ): Promise<AgentMemoryEntry | null> {
    const filePath = this.resolveFilePath(agentType, scope, cwd)
    const content = await this.loadFile(filePath)
    if (!content) return null

    return {
      scope,
      agentType,
      content: content.body,
      filePath,
      size: content.size,
    }
  }

  // ─── 写入 ───────────────────────────────────────────────────

  /**
   * 写入 Agent 记忆
   *
   * 按作用域写入对应目录。追加模式下在文件末尾追加内容。
   *
   * @param agentType - Agent 类型标识
   * @param scope - 记忆作用域
   * @param content - 记忆内容
   * @param cwd - 当前工作目录
   * @param options - 写入选项
   */
  async write(
    agentType: string,
    scope: AgentMemoryScope,
    content: string,
    cwd: string,
    options?: AgentMemoryWriteOptions,
  ): Promise<void> {
    const filePath = this.resolveFilePath(agentType, scope, cwd)
    const dir = path.dirname(filePath)

    // 确保目录存在
    await fs.mkdir(dir, { recursive: true })

    const append = options?.append ?? true
    const separator = options?.separator ?? '\n\n'

    if (append) {
      // P1-3 修复：使用 fs.appendFile 替代 read-then-write 模式，消除 TOCTOU 竞态
      // 之前 read + write 非原子，并发写入时可能丢失数据
      // appendFile 在操作系统层面是原子追加操作
      const contentToAppend = separator + content
      try {
        await fs.appendFile(filePath, contentToAppend, 'utf-8')
      } catch (error) {
        // 文件可能不存在，先写入初始内容
        const err = error as NodeJS.ErrnoException
        if (err.code === 'ENOENT') {
          await fs.writeFile(filePath, content, 'utf-8')
        } else {
          throw error
        }
      }
    } else {
      // 覆盖模式
      await fs.writeFile(filePath, content, 'utf-8')
    }
  }

  /**
   * 清除指定作用域的 Agent 记忆
   *
   * @param agentType - Agent 类型标识
   * @param scope - 记忆作用域
   * @param cwd - 当前工作目录
   */
  async clear(
    agentType: string,
    scope: AgentMemoryScope,
    cwd: string,
  ): Promise<void> {
    const filePath = this.resolveFilePath(agentType, scope, cwd)
    try {
      await fs.unlink(filePath)
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        // 文件不存在是预期行为，降级为 debug
        logger.debug(`agent memory file not found (expected on first use): ${filePath}`)
      } else {
        logger.error('agent memory file delete failed:', error)
      }
    }
  }

  // ─── 转换为 MemoryFile（兼容 MemoryReader） ────────────────

  /**
   * 转换为 MemoryFile 列表
   *
   * 将 AgentMemoryEntry 转换为 MemoryReader 兼容的 MemoryFile 格式，
   * 便于注入到 ContextInjector。
   *
   * @param entries - Agent 记忆条目列表
   * @returns MemoryFile 列表
   */
  toMemoryFiles(entries: AgentMemoryEntry[]): MemoryFile[] {
    return entries.map(entry => ({
      filePath: entry.filePath,
      scope: this.mapScope(entry.scope),
      body: entry.content,
      size: entry.size,
    }))
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 从三个作用域加载记忆文件
   *
   * 按 user → project → local 顺序加载，同 key 高优先级覆盖低优先级。
   *
   * @param agentType - Agent 类型标识
   * @param cwd - 当前工作目录
   * @returns 记忆条目列表（按优先级从低到高排序）
   */
  private async loadAllScopes(
    agentType: string,
    cwd: string,
  ): Promise<AgentMemoryEntry[]> {
    const entries: AgentMemoryEntry[] = []

    // 按优先级从低到高加载：user → project → local
    const scopes: AgentMemoryScope[] = ['user', 'project', 'local']

    for (const scope of scopes) {
      const filePath = this.resolveFilePath(agentType, scope, cwd)
      const content = await this.loadFile(filePath)

      if (content) {
        entries.push({
          scope,
          agentType,
          content: content.body,
          filePath,
          size: content.size,
        })
      }
    }

    return entries
  }

  /**
   * 解析记忆文件路径
   *
   * 根据作用域和 Agent 类型确定文件路径：
   * - user:  ~/.evo-forge/memory/<agentType>/MEMORY.md
   * - project: <cwd>/.evo-forge/memory/<agentType>/MEMORY.md
   * - local:  <cwd>/.evo-forge/memory/local/<agentType>/MEMORY.md
   *
   * @param agentType - Agent 类型标识
   * @param scope - 记忆作用域
   * @param cwd - 当前工作目录
   * @returns 文件绝对路径
   */
  private resolveFilePath(
    agentType: string,
    scope: AgentMemoryScope,
    cwd: string,
  ): string {
    switch (scope) {
      case 'user':
        return path.join(this.userMemoryRoot, agentType, 'MEMORY.md')
      case 'project':
        return path.join(cwd, this.projectMemoryDir, agentType, 'MEMORY.md')
      case 'local':
        return path.join(cwd, this.localMemoryDir, agentType, 'MEMORY.md')
    }
  }

  /**
   * 加载单个文件
   *
   * 文件不存在时自动创建目录和空文件（自愈机制），
   * 确保后续读取不再触发 ENOENT。
   *
   * @param filePath - 文件绝对路径
   * @returns 文件内容，不存在或为空时返回 null
   */
  private async loadFile(filePath: string): Promise<{ body: string; size: number } | null> {
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile()) return null

      const rawContent = await fs.readFile(filePath, 'utf-8')
      let body = rawContent

      if (stat.size > this.maxFileSize) {
        body = rawContent.slice(0, this.maxFileSize)
      }

      return { body, size: stat.size }
    } catch (error) {
      const errorCode = (error as NodeJS.ErrnoException).code
      if (errorCode === 'ENOENT') {
        // P0 修复：ENOENT 自愈 — 自动创建目录和空文件
        // 首次使用时 MEMORY.md 不存在是正常情况，
        // 但每次对话都报 ENOENT 说明缺少自愈机制。
        // 创建空文件后，后续读取不再触发 ENOENT。
        try {
          const dir = path.dirname(filePath)
          await fs.mkdir(dir, { recursive: true })
          await fs.writeFile(filePath, '', 'utf-8')
          logger.info(`agent memory file auto-created: ${filePath}`)
        } catch (createError) {
          // 创建失败时降级为 debug 日志，不阻塞主流程
          logger.debug(`agent memory file auto-create failed: ${filePath}`, createError)
        }
      } else {
        logger.error('agent memory file read failed:', error)
      }
      return null
    }
  }

  /**
   * 格式化注入文本
   *
   * @param entries - 记忆条目列表
   * @returns 格式化后的注入文本
   */
  private formatInjection(entries: AgentMemoryEntry[]): string {
    const parts: string[] = []

    for (const entry of entries) {
      if (entry.content.trim()) {
        const source = `MEMORY.md (${entry.agentType}/${entry.scope})`
        parts.push(
          `<system-reminder>\n[${source}]\n${entry.content}\n</system-reminder>`,
        )
      }
    }

    return parts.join('\n\n')
  }

  /**
   * 映射作用域到 MemoryScope
   *
   * AgentMemoryScope → MemoryScope 的兼容映射：
   * - user → global
   * - project → project
   * - local → session
   *
   * @param scope - Agent 记忆作用域
   * @returns MemoryReader 兼容的作用域
   */
  private mapScope(scope: AgentMemoryScope): MemoryScope {
    switch (scope) {
      case 'user': return 'global'
      case 'project': return 'project'
      case 'local': return 'session'
    }
  }
}