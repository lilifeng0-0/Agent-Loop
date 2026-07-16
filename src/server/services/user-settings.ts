/**
 * 用户设置持久化服务
 *
 * 将 UI 设置（开关状态等）持久化到 user-settings.json 文件，
 * 确保页面刷新和服务重启后设置不丢失。
 *
 * @module server/services/user-settings
 */

import fs from 'node:fs'
import path from 'node:path'

import { createLogger } from '../../utils/logger.js'

const logger = createLogger('UserSettings')

/** Scope 级别的 Hooks 开关设置 */
export interface ScopeSettings {
  /** 是否导入 Claude 用户级配置 */
  importClaude: boolean
  /** 是否启用 */
  enabled: boolean
}

/** Scope 级别的 Rules 上下文文件开关设置 */
export interface RulesScopeSettings {
  /** 是否包含 CLAUDE.md */
  includeClaudeMd: boolean
  /** 是否包含 DESIGN.md */
  includeDesignMd: boolean
  /** 是否包含 DEVELOP.md */
  includeDevelopMd: boolean
  /** 是否包含 Snapshot.md */
  includeSnapshotMd: boolean
}

/** 用户设置结构 */
export interface UserSettings {
  /** MCP 导入设置 */
  mcp: {
    /** 是否导入 Claude 用户级 MCP 配置 */
    importClaude: boolean
    /** 是否导入项目级 MCP 配置 */
    importProject: boolean
  }
  /** Hooks 设置（按 scope 分离） */
  hooks: {
    /** 全局 scope 的 Hooks 设置 */
    global: ScopeSettings
    /** 项目 scope 的 Hooks 设置 */
    project: ScopeSettings
    /** D-007 修复：Hook 运行方式（sandbox/local），持久化到配置 */
    runMode: 'sandbox' | 'local'
  }
  /** Rules 上下文文件设置（按 scope 分离） */
  rules: {
    /** 全局 scope 的 Rules 设置 */
    global: RulesScopeSettings
    /** 项目 scope 的 Rules 设置 */
    project: RulesScopeSettings
  }
  /** Skill 禁用设置 */
  skills: {
    /** 被禁用的 Skill ID 列表 */
    disabledIds: string[]
  }
  /** 缓存模式配置 */
  cache: {
    /** 缓存策略模式：'balanced'（平衡，允许低频重建）| 'aggressive'（积极缓存，系统提示词完全不可变） */
    mode: 'balanced' | 'aggressive'
    /** 是否显示缓存命中率统计（默认 true） */
    showCacheStats: boolean
  }
}

/** Hooks scope 默认设置 */
const DEFAULT_SCOPE_SETTINGS: ScopeSettings = { importClaude: true, enabled: true }

/** Rules scope 默认设置 */
const DEFAULT_RULES_SCOPE_SETTINGS: RulesScopeSettings = {
  includeClaudeMd: true,
  includeDesignMd: true,
  includeDevelopMd: true,
  includeSnapshotMd: true,
}

/** 默认设置 */
const DEFAULT_SETTINGS: UserSettings = {
  mcp: {
    importClaude: true,
    importProject: true,
  },
  hooks: {
    global: { ...DEFAULT_SCOPE_SETTINGS },
    project: { ...DEFAULT_SCOPE_SETTINGS },
    runMode: 'sandbox',
  },
  rules: {
    global: { ...DEFAULT_RULES_SCOPE_SETTINGS },
    project: { ...DEFAULT_RULES_SCOPE_SETTINGS },
  },
  skills: {
    disabledIds: [],
  },
  cache: {
    mode: 'balanced',
    showCacheStats: true,
  },
}

export class UserSettingsService {
  private readonly filePath: string
  private cache: UserSettings | null = null

  constructor(workingDirectory: string) {
    this.filePath = path.resolve(workingDirectory, 'user-settings.json')
  }

  /** 获取全部设置（带缓存） */
  getSettings(): UserSettings {
    if (this.cache) return this.cache

    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8')
        const parsed = JSON.parse(raw) as Partial<UserSettings>
        // 深度合并默认值，确保新增字段有默认值
        this.cache = this.mergeWithDefaults(parsed)
      } else {
        this.cache = { ...DEFAULT_SETTINGS }
        this.saveToFile()
      }
    } catch (error) {
      logger.warn('读取用户设置失败，使用默认值:', error instanceof Error ? error.message : String(error))
      this.cache = { ...DEFAULT_SETTINGS }
    }

    return this.cache
  }

  /** 更新指定分组的设置（支持嵌套路径如 "hooks.global"） */
  updateSection(section: string, values: Record<string, unknown>): UserSettings {
    const settings = this.getSettings()

    if (section.includes('.')) {
      // 嵌套路径，如 "hooks.global"、"rules.project"
      const parts = section.split('.')
      const parent = parts[0]
      const child = parts[1]
      if (!parent || !child) {
        logger.warn(`无效的嵌套路径: ${section}`)
        return settings
      }
      const parentKey = parent as keyof UserSettings
      const parentValue = settings[parentKey] as Record<string, unknown>
      parentValue[child] = { ...(parentValue[child] as Record<string, unknown>), ...values }
    } else {
      // 顶层路径，如 "mcp"、"hooks"、"rules"
      const key = section as keyof UserSettings
      const currentSection = settings[key] as Record<string, unknown>
      // 使用双重断言绕过 exactOptionalPropertyTypes 下联合类型的交叉赋值问题
      // values 的键值已在调用方校验，运行时安全
      ;(settings[key] as Record<string, unknown>) = { ...currentSection, ...values }
    }

    this.cache = settings
    this.saveToFile()
    return settings
  }

  /** 保存到文件 */
  private saveToFile(): void {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), 'utf-8')
    } catch (error) {
      logger.error('保存用户设置失败:', error instanceof Error ? error.message : String(error))
    }
  }

  /** 深度合并用户设置与默认值（支持从旧扁平结构迁移） */
  private mergeWithDefaults(partial: Partial<UserSettings>): UserSettings {
    // 向后兼容：检测旧版扁平 hooks 结构并迁移
    const hooksPartial = partial.hooks as Record<string, unknown> | undefined
    const isLegacyHooks = hooksPartial && typeof hooksPartial.importClaude === 'boolean'
      && !hooksPartial.global && !hooksPartial.project

    // 向后兼容：检测旧版扁平 rules 结构并迁移
    const rulesPartial = partial.rules as Record<string, unknown> | undefined
    const isLegacyRules = rulesPartial && typeof rulesPartial.includeClaudeMd === 'boolean'
      && !rulesPartial.global && !rulesPartial.project

    return {
      mcp: { ...DEFAULT_SETTINGS.mcp, ...partial.mcp },
      hooks: isLegacyHooks
        ? {
            global: { ...DEFAULT_SETTINGS.hooks.global, importClaude: hooksPartial.importClaude as boolean, enabled: hooksPartial.enabled as boolean },
            project: { ...DEFAULT_SETTINGS.hooks.project },
            runMode: DEFAULT_SETTINGS.hooks.runMode,
          }
        : {
            global: { ...DEFAULT_SETTINGS.hooks.global, ...(partial.hooks?.global as Partial<ScopeSettings> | undefined) },
            project: { ...DEFAULT_SETTINGS.hooks.project, ...(partial.hooks?.project as Partial<ScopeSettings> | undefined) },
            runMode: (partial.hooks as { runMode?: 'sandbox' | 'local' } | undefined)?.runMode ?? DEFAULT_SETTINGS.hooks.runMode,
          },
      rules: isLegacyRules
        ? {
            global: { ...DEFAULT_SETTINGS.rules.global, ...(rulesPartial as unknown as RulesScopeSettings) },
            project: { ...DEFAULT_SETTINGS.rules.project },
          }
        : {
            global: { ...DEFAULT_SETTINGS.rules.global, ...(partial.rules?.global as Partial<RulesScopeSettings> | undefined) },
            project: { ...DEFAULT_SETTINGS.rules.project, ...(partial.rules?.project as Partial<RulesScopeSettings> | undefined) },
          },
      skills: {
        disabledIds: Array.isArray((partial.skills as { disabledIds?: string[] } | undefined)?.disabledIds)
          ? (partial.skills as { disabledIds: string[] }).disabledIds
          : [],
      },
      cache: {
        mode: (partial.cache as { mode?: 'balanced' | 'aggressive' } | undefined)?.mode ?? DEFAULT_SETTINGS.cache.mode,
        showCacheStats: (partial.cache as { showCacheStats?: boolean } | undefined)?.showCacheStats ?? DEFAULT_SETTINGS.cache.showCacheStats,
      },
    }
  }
}