/**
 * PermissionPersistence — 权限决策持久化模块
 *
 * 将权限决策持久化到 .claude/settings.json，
 * 支持 session/project/user 三级作用域。
 *
 * 核心职责：
 * 1. 权限决策的持久化存储和加载
 * 2. 三级作用域管理（session < project < user）
 * 3. "始终允许此工具"的决策自动持久化
 * 4. 启动时加载持久化的权限决策
 *
 * @module skills/permission-persistence
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('PermissionPersistence')

// ─── 类型定义 ─────────────────────────────────────────────────

/** 持久化作用域 */
export type PermissionScope = 'session' | 'project' | 'user'

/** 权限更新操作 */
export interface PermissionUpdate {
  /** 操作类型：allow / deny */
  action: 'allow' | 'deny'
  /** 持久化作用域 */
  destination: PermissionScope
  /** 工具名称 */
  tool: string
  /** 路径模式（可选，用于细粒度匹配） */
  pattern?: string
  /** 更新时间戳（毫秒） */
  updatedAt: number
  /** 更新来源描述 */
  source?: string
}

/** 持久化的权限决策条目 */
export interface PersistedPermissionEntry {
  /** 工具名称 */
  tool: string
  /** 操作类型 */
  action: 'allow' | 'deny'
  /** 路径模式 */
  pattern?: string
  /** 更新时间戳 */
  updatedAt: number
  /** 来源描述 */
  source?: string
}

/** 持久化存储结构 */
export interface PermissionStore {
  /** 存储版本 */
  version: number
  /** 会话级权限决策 */
  session: PersistedPermissionEntry[]
  /** 项目级权限决策 */
  project: PersistedPermissionEntry[]
  /** 用户级权限决策 */
  user: PersistedPermissionEntry[]
}

/** PermissionPersistence 配置 */
export interface PermissionPersistenceConfig {
  /** 项目根目录（用于 .claude/settings.json 路径） */
  projectRoot: string
  /** 用户主目录（用于用户级设置路径） */
  userHome?: string
  /** 是否自动保存，默认 true */
  autoSave?: boolean
  /** 保存防抖延迟（毫秒），默认 1000 */
  saveDebounceMs?: number
}

// ─── 默认值 ─────────────────────────────────────────────────

const DEFAULT_STORE: PermissionStore = {
  version: 1,
  session: [],
  project: [],
  user: [],
}

const SETTINGS_DIR = '.claude'
const SETTINGS_FILE = 'settings.json'
const PERMISSIONS_KEY = 'permissions'

// ─── PermissionPersistence 实现 ────────────────────────────────────

/**
 * 权限决策持久化管理器
 *
 * 管理权限决策的持久化存储和加载，
 * 支持 session/project/user 三级作用域。
 *
 * 作用域优先级：session > project > user（session 最先匹配）
 * 持久化位置：
 * - session: 仅内存中，会话结束后丢失
 * - project: .claude/settings.json（项目级）
 * - user: ~/.claude/settings.json（用户级）
 *
 * @example
 * ```typescript
 * const persistence = new PermissionPersistence({
 *   projectRoot: '/path/to/project',
 * })
 *
 * // 加载持久化的权限决策
 * await persistence.load()
 *
 * // 记录"始终允许此工具"的决策
 * await persistence.update({
 *   action: 'allow',
 *   destination: 'project',
 *   tool: 'edit',
 *   pattern: 'src/**',
 *   updatedAt: Date.now(),
 * })
 *
 * // 查询工具的权限决策
 * const decision = persistence.lookup('edit', 'src/main.ts')
 * ```
 */
export class PermissionPersistence {
  /** 配置 */
  private readonly config: Required<PermissionPersistenceConfig>

  /** 内存中的权限存储 */
  private store: PermissionStore

  /** 保存防抖定时器 */
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  /** 是否已加载 */
  private loaded = false

  constructor(config: PermissionPersistenceConfig) {
    this.config = {
      projectRoot: config.projectRoot,
      userHome: config.userHome ?? getDefaultUserHome(),
      autoSave: config.autoSave ?? true,
      saveDebounceMs: config.saveDebounceMs ?? 1000,
    }
    this.store = structuredClone(DEFAULT_STORE)
  }

  // ─── 加载与保存 ─────────────────────────────────────────

  /**
   * 从持久化存储加载权限决策
   *
   * 加载顺序：
   * 1. 用户级设置（~/.claude/settings.json）
   * 2. 项目级设置（.claude/settings.json）
   *
   * 项目级设置覆盖用户级设置。
   */
  async load(): Promise<void> {
    if (this.loaded) return

    // 加载用户级设置
    const userStore = await this.loadFromPath(this.getUserSettingsPath())
    if (userStore) {
      this.store.user = userStore
    }

    // 加载项目级设置
    const projectStore = await this.loadFromPath(this.getProjectSettingsPath())
    if (projectStore) {
      this.store.project = projectStore
    }

    this.loaded = true
  }

  /**
   * 保存权限决策到持久化存储
   *
   * 根据 autoSave 配置决定是否自动保存。
   * 使用防抖机制避免频繁写入。
   */
  async save(): Promise<void> {
    // 保存项目级设置
    await this.saveToPath(this.getProjectSettingsPath(), this.store.project)

    // 保存用户级设置
    await this.saveToPath(this.getUserSettingsPath(), this.store.user)
  }

  /**
   * 触发防抖保存
   *
   * 在 autoSave 为 true 时自动调用。
   */
  private debouncedSave(): void {
    if (!this.config.autoSave) return

    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
    }

    this.saveTimer = setTimeout(() => {
      this.save().catch(err => {
        logger.warn('保存失败:', err)
      })
      this.saveTimer = null
    }, this.config.saveDebounceMs)
  }

  // ─── 权限查询 ─────────────────────────────────────────

  /**
   * 查询工具的权限决策
   *
   * 按作用域优先级查找：session > project > user
   * 返回第一个匹配的决策，无匹配返回 null。
   *
   * @param tool - 工具名称
   * @param targetPath - 目标路径（可选，用于 pattern 匹配）
   * @returns 匹配的权限条目，无匹配返回 null
   */
  lookup(tool: string, targetPath?: string): PersistedPermissionEntry | null {
    // 1. 查找 session 级决策
    const sessionEntry = this.findEntry(this.store.session, tool, targetPath)
    if (sessionEntry) return sessionEntry

    // 2. 查找 project 级决策
    const projectEntry = this.findEntry(this.store.project, tool, targetPath)
    if (projectEntry) return projectEntry

    // 3. 查找 user 级决策
    const userEntry = this.findEntry(this.store.user, tool, targetPath)
    if (userEntry) return userEntry

    return null
  }

  /**
   * 查询指定作用域的权限决策
   */
  lookupByScope(scope: PermissionScope, tool: string, targetPath?: string): PersistedPermissionEntry | null {
    return this.findEntry(this.store[scope], tool, targetPath)
  }

  // ─── 权限更新 ─────────────────────────────────────────

  /**
   * 更新权限决策
   *
   * "始终允许此工具"的决策自动持久化到指定作用域。
   *
   * @param update - 权限更新操作
   */
  async update(update: PermissionUpdate): Promise<void> {
    const entry: PersistedPermissionEntry = {
      tool: update.tool,
      action: update.action,
      pattern: update.pattern,
      updatedAt: update.updatedAt,
      source: update.source,
    }

    // 移除同工具同作用域的旧条目（避免重复）
    this.removeEntry(update.destination, update.tool, update.pattern)

    // 添加新条目
    this.store[update.destination].push(entry)

    // 触发防抖保存（session 级不需要持久化）
    if (update.destination !== 'session') {
      this.debouncedSave()
    }
  }

  /**
   * 移除权限决策
   *
   * @param scope - 作用域
   * @param tool - 工具名称
   * @param pattern - 路径模式（可选）
   */
  remove(scope: PermissionScope, tool: string, pattern?: string): void {
    this.removeEntry(scope, tool, pattern)

    if (scope !== 'session') {
      this.debouncedSave()
    }
  }

  /**
   * 清除指定作用域的所有权限决策
   */
  clearScope(scope: PermissionScope): void {
    this.store[scope] = []

    if (scope !== 'session') {
      this.debouncedSave()
    }
  }

  /**
   * 清除所有作用域的权限决策
   */
  clearAll(): void {
    this.store.session = []
    this.store.project = []
    this.store.user = []
    this.debouncedSave()
  }

  // ─── 批量操作 ─────────────────────────────────────────

  /**
   * 获取指定作用域的所有权限条目
   */
  getEntries(scope: PermissionScope): ReadonlyArray<PersistedPermissionEntry> {
    return this.store[scope]
  }

  /**
   * 获取完整的权限存储快照
   */
  getStore(): Readonly<PermissionStore> {
    return this.store
  }

  /**
   * 导出为 PermissionRule 数组（用于 FineGrainedPermission）
   */
  toPermissionRules(): Array<import('./fine-grained-permission.js').PermissionRule> {
    const rules: Array<import('./fine-grained-permission.js').PermissionRule> = []

    // 按优先级：user < project < session
    for (const entry of this.store.user) {
      rules.push({
        permission: entry.tool,
        pattern: entry.pattern,
        decision: entry.action === 'allow' ? 'allow' : 'deny',
        priority: 0,
      })
    }

    for (const entry of this.store.project) {
      rules.push({
        permission: entry.tool,
        pattern: entry.pattern,
        decision: entry.action === 'allow' ? 'allow' : 'deny',
        priority: 10,
      })
    }

    for (const entry of this.store.session) {
      rules.push({
        permission: entry.tool,
        pattern: entry.pattern,
        decision: entry.action === 'allow' ? 'allow' : 'deny',
        priority: 20,
      })
    }

    return rules
  }

  // ─── 私有方法 ─────────────────────────────────────────

  /**
   * 在条目列表中查找匹配的权限条目
   */
  private findEntry(
    entries: PersistedPermissionEntry[],
    tool: string,
    targetPath?: string,
  ): PersistedPermissionEntry | null {
    for (const entry of entries) {
      // 工具名匹配
      if (entry.tool !== tool && entry.tool !== '*') {
        continue
      }

      // 路径模式匹配
      if (entry.pattern && targetPath) {
        if (this.patternMatches(entry.pattern, targetPath)) {
          return entry
        }
        continue
      }

      // 无路径模式或无目标路径，工具名匹配即可
      if (!entry.pattern || !targetPath) {
        return entry
      }
    }

    return null
  }

  /**
   * 移除条目
   */
  private removeEntry(scope: PermissionScope, tool: string, pattern?: string): void {
    this.store[scope] = this.store[scope].filter(entry => {
      if (entry.tool !== tool) return true
      if (pattern !== undefined && entry.pattern !== pattern) return true
      return false
    })
  }

  /**
   * 简易模式匹配
   */
  private patternMatches(pattern: string, path: string): boolean {
    // 统一路径分隔符
    const normalizedPath = path.replace(/\\/g, '/')
    const normalizedPattern = pattern.replace(/\\/g, '/')

    if (normalizedPattern === '*') return true
    if (normalizedPattern === normalizedPath) return true

    // 简单 glob 匹配
    const regexStr = normalizedPattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '{{DOUBLESTAR}}')
      .replace(/\*/g, '[^/]*')
      .replace(/{{DOUBLESTAR}}/g, '.*')

    try {
      return new RegExp(`^${regexStr}$`).test(normalizedPath)
    } catch (error) {
      logger.error('path pattern regex match failed:', error)
      return false
    }
  }

  /**
   * 从文件路径加载权限设置
   */
  private async loadFromPath(filePath: string): Promise<PersistedPermissionEntry[] | null> {
    try {
      if (!existsSync(filePath)) {
        return null
      }

      const content = await readFile(filePath, 'utf-8')
      const settings = JSON.parse(content) as Record<string, unknown>

      if (!settings || typeof settings !== 'object') {
        return null
      }

      const permissions = settings[PERMISSIONS_KEY]
      if (!Array.isArray(permissions)) {
        return null
      }

      // 校验并过滤有效的条目
      const validEntries: PersistedPermissionEntry[] = []
      for (const entry of permissions) {
        if (this.isValidEntry(entry)) {
          validEntries.push(entry as PersistedPermissionEntry)
        }
      }

      return validEntries
    } catch (error) {
      // 文件读取或解析失败，返回 null
      logger.error('permission file load failed:', error)
      return null
    }
  }

  /**
   * 保存权限设置到文件路径
   */
  private async saveToPath(filePath: string, entries: PersistedPermissionEntry[]): Promise<void> {
    try {
      // 确保目录存在
      const dir = dirname(filePath)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }

      // 读取现有设置（如果存在）
      let settings: Record<string, unknown> = {}
      if (existsSync(filePath)) {
        try {
          const content = await readFile(filePath, 'utf-8')
          settings = JSON.parse(content) as Record<string, unknown>
        } catch (error) {
          // 解析失败，覆盖写入
          logger.error('permission file parse failed, will overwrite:', error)
        }
      }

      // 更新 permissions 字段
      settings[PERMISSIONS_KEY] = entries

      // 写入文件
      await writeFile(filePath, JSON.stringify(settings, null, 2), 'utf-8')
    } catch (err) {
      logger.warn(`保存到 ${filePath} 失败:`, err)
    }
  }

  /**
   * 获取项目级设置文件路径
   */
  private getProjectSettingsPath(): string {
    return join(this.config.projectRoot, SETTINGS_DIR, SETTINGS_FILE)
  }

  /**
   * 获取用户级设置文件路径
   */
  private getUserSettingsPath(): string {
    return join(this.config.userHome, SETTINGS_DIR, SETTINGS_FILE)
  }

  /**
   * 校验条目是否有效
   */
  private isValidEntry(entry: unknown): entry is PersistedPermissionEntry {
    if (typeof entry !== 'object' || entry === null) return false
    const obj = entry as Record<string, unknown>

    if (typeof obj.tool !== 'string' || obj.tool.length === 0) return false
    if (obj.action !== 'allow' && obj.action !== 'deny') return false
    if (obj.pattern !== undefined && typeof obj.pattern !== 'string') return false
    if (typeof obj.updatedAt !== 'number') return false

    return true
  }
}

// ─── 辅助函数 ─────────────────────────────────────────────────

/**
 * 获取默认用户主目录
 */
function getDefaultUserHome(): string {
  const platform = process.platform
  if (platform === 'win32') {
    return process.env.USERPROFILE ?? process.env.HOMEPATH ?? 'C:\\Users\\default'
  }
  return process.env.HOME ?? '/home/default'
}