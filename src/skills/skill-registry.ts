/**
 * SkillRegistryImpl — Skill 注册中心实现
 *
 * 管理所有已注册的 Skill 实例，提供查询、加载、替换、列举能力。
 * 在原有 SkillRegistry 接口基础上扩展了动态注册、冲突检测、
 * 禁用/启用等功能，支持用户 Skill 的动态注册场景。
 *
 * 核心能力：
 * 1. 实现 SkillRegistry 接口（get、load、replace、list）
 * 2. 扩展 register() 方法处理 ID 冲突检测
 * 3. 支持 disable/enable 操作
 * 4. 区分 listEntries（含禁用）和 listAvailable（不含禁用）
 *
 * @module skills/skill-registry
 */

import type { SkillId, StrategySkill, SkillRegistry } from '../types/skill.js'
import type { SkillManifest } from './skill-manifest.js'

// ─── 注册结果类型 ──────────────────────────────────────────

/**
 * 注册结果 — register() 方法的返回值
 */
export interface RegistrationResult {
  /** 是否注册成功 */
  success: boolean
  /** 成功时的操作类型 */
  action?: 'register' | 'override'
  /** 失败时的原因 */
  reason?: 'conflict' | 'duplicate' | 'invalid'
  /** 人类可读的消息 */
  message?: string
}

// ─── 注册条目类型 ──────────────────────────────────────────

/**
 * Skill 注册条目 — 包含 Skill 实例及其元数据
 *
 * 作为 SkillRegistry 的核心数据单元，不仅包含 Skill 实例本身，
 * 还包含元数据、来源、禁用状态等注册信息。
 */
export interface SkillEntry {
  /** Skill 实例 */
  skill: StrategySkill
  /** 元数据清单 */
  manifest: SkillManifest
  /** Skill 来源 — 内置 / 用户 / MCP */
  source: 'builtin' | 'user' | 'mcp'
  /** 是否被禁用 */
  disabled: boolean
  /** 配置覆盖来源（配置文件路径 + 字段路径） */
  overrideSource?: string
  /** MCP 服务器名称（仅 source='mcp' 时有值） */
  mcpServerName?: string
}

// ─── 注册中心实现 ──────────────────────────────────────────

/**
 * SkillRegistryImpl — Skill 注册中心实现
 *
 * 实现 SkillRegistry 接口，并扩展动态注册能力。
 * 内置 Skill 优先注册，用户 Skill 后注册时检测 ID 冲突。
 *
 * @example
 * ```typescript
 * const registry = new SkillRegistryImpl()
 *
 * // 注册内置 Skill
 * registry.register({
 *   skill: compressionSkill,
 *   manifest: { id: 'compression', ... },
 *   source: 'builtin',
 *   disabled: false,
 * })
 *
 * // 获取 Skill
 * const skill = registry.get('compression')
 *
 * // 列出所有可用 Skill
 * const available = registry.listAvailable()
 * ```
 */
export class SkillRegistryImpl implements SkillRegistry {
  /** 注册条目映射：SkillId → SkillEntry */
  private entries: Map<SkillId, SkillEntry> = new Map()

  /** 允许覆盖的 SkillId 集合（由 ConfigMerger 配置） */
  private overrideAllowed: Set<SkillId> = new Set()

  // ─── SkillRegistry 接口实现 ────────────────────────────

  /**
   * 获取指定 Skill 的当前版本
   *
   * P2-8 修复：对禁用的 Skill 返回 null 而非抛异常。
   * 调用方需要区分"不存在"和"已禁用"时，使用 getEntry() 检查。
   * 需要抛异常行为时，使用 getOrThrow()。
   *
   * @param id - Skill 唯一标识
   * @returns StrategySkill 实例，不存在或已禁用时返回 null
   */
  get(id: SkillId): StrategySkill | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    if (entry.disabled) return null
    return entry.skill
  }

  /**
   * 获取指定 Skill 的当前版本（不存在或已禁用时抛出异常）
   *
   * P2-8 修复：保留原有抛异常行为，供需要严格检查的调用方使用。
   *
   * @param id - Skill 唯一标识
   * @returns StrategySkill 实例
   * @throws Skill 不存在或已禁用时抛出错误
   */
  getOrThrow(id: SkillId): StrategySkill {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`Skill not found: ${id}`)
    if (entry.disabled) throw new Error(`Skill is disabled: ${id}`)
    return entry.skill
  }

  /**
   * 获取指定 Skill 的注册条目（含禁用状态等元数据）
   *
   * P2-8 修复：供调用方区分"不存在"和"已禁用"两种情况。
   *
   * @param id - Skill 唯一标识
   * @returns SkillEntry 实例，不存在时返回 null
   */
  getEntry(id: SkillId): SkillEntry | null {
    return this.entries.get(id) ?? null
  }

  /**
   * 加载 Skill（从 markdown 文件或内存）
   *
   * P2-8 修复：与 get() 行为一致，对禁用的 Skill 返回 null 而非抛异常。
   *
   * @param id - Skill 唯一标识
   * @returns StrategySkill 实例的 Promise，不存在或已禁用时返回 null
   */
  async load(id: SkillId): Promise<StrategySkill | null> {
    const entry = this.entries.get(id)
    if (!entry) return null
    if (entry.disabled) return null
    return entry.skill
  }

  /**
   * 替换 Skill（任务前/后，不在流式中途）
   *
   * 仅替换 Skill 实例，保留 manifest、source 等元数据不变。
   * P0-C 修复：改为异步方法，与 SkillRegistry 接口保持一致。
   *
   * @param id - Skill 唯一标识
   * @param skill - 新的 StrategySkill 实例
   * @throws Skill 不存在时抛出错误
   */
  async replace(id: SkillId, skill: StrategySkill): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`Skill not found: ${id}`)
    this.entries.set(id, { ...entry, skill })
  }

  /**
   * 获取所有 Skill 的当前状态
   *
   * 返回所有非 disabled 的 Skill Map。
   *
   * @returns SkillId → StrategySkill 的 Map
   */
  list(): Map<SkillId, StrategySkill> {
    const result = new Map<SkillId, StrategySkill>()
    for (const [id, entry] of this.entries) {
      if (!entry.disabled) {
        result.set(id, entry.skill)
      }
    }
    return result
  }

  // ─── 扩展方法 ──────────────────────────────────────────

  /**
   * 注册 Skill
   *
   * 处理 ID 冲突检测：
   * - 用户 Skill 与内置 Skill 冲突时，需配置 override 才允许覆盖
   * - 同来源的重复 ID 注册被拒绝
   *
   * P1-3 修复：注册失败时抛出异常，而非静默吞掉错误。
   * 调用方可通过 try/catch 捕获异常，或使用 tryRegister() 获取非抛异常结果。
   *
   * @param entry - Skill 注册条目
   * @returns 注册结果
   * @throws 注册失败时抛出 Error
   */
  register(entry: SkillEntry): RegistrationResult {
    const existing = this.entries.get(entry.manifest.id)

    if (existing) {
      // 用户 Skill 与内置 Skill 冲突
      if (existing.source === 'builtin' && entry.source === 'user') {
        if (!this.isOverrideAllowed(entry.manifest.id)) {
          const result: RegistrationResult = {
            success: false,
            reason: 'conflict',
            message: `用户 Skill "${entry.manifest.id}" 与内置 Skill 冲突，未配置 override`,
          }
          // P1-3 修复：注册失败时抛出异常，不再静默吞掉错误
          throw new Error(result.message)
        }
        // 允许覆盖
        this.entries.set(entry.manifest.id, entry)
        return { success: true, action: 'override' }
      }

      // 同来源重复
      const result: RegistrationResult = {
        success: false,
        reason: 'duplicate',
        message: `Skill "${entry.manifest.id}" 已注册`,
      }
      // P1-3 修复：注册失败时抛出异常，不再静默吞掉错误
      throw new Error(result.message)
    }

    this.entries.set(entry.manifest.id, entry)
    return { success: true, action: 'register' }
  }

  /**
   * 尝试注册 Skill（非抛异常版本）
   *
   * P1-3 修复：提供非抛异常的注册方法，供需要静默处理的调用方使用。
   * 行为与 register() 一致，但失败时返回 RegistrationResult 而非抛出异常。
   *
   * @param entry - Skill 注册条目
   * @returns 注册结果（包含 success 标志和失败原因）
   */
  tryRegister(entry: SkillEntry): RegistrationResult {
    const existing = this.entries.get(entry.manifest.id)

    if (existing) {
      if (existing.source === 'builtin' && entry.source === 'user') {
        if (!this.isOverrideAllowed(entry.manifest.id)) {
          return {
            success: false,
            reason: 'conflict',
            message: `用户 Skill "${entry.manifest.id}" 与内置 Skill 冲突，未配置 override`,
          }
        }
        this.entries.set(entry.manifest.id, entry)
        return { success: true, action: 'override' }
      }

      return {
        success: false,
        reason: 'duplicate',
        message: `Skill "${entry.manifest.id}" 已注册`,
      }
    }

    this.entries.set(entry.manifest.id, entry)
    return { success: true, action: 'register' }
  }

  /**
   * 获取所有注册条目（含禁用的）
   *
   * @returns SkillId → SkillEntry 的 Map（副本）
   */
  listEntries(): Map<SkillId, SkillEntry> {
    return new Map(this.entries)
  }

  /**
   * 获取可用的 Skill 列表（不含禁用的）
   *
   * @returns 非 disabled 的 SkillEntry 数组
   */
  listAvailable(): SkillEntry[] {
    return Array.from(this.entries.values()).filter(e => !e.disabled)
  }

  /**
   * 禁用 Skill（幂等操作）
   *
   * 已禁用的 Skill 再次调用 disable 为 no-op，无多余状态变更。
   *
   * @param id - Skill 唯一标识
   * @param source - 禁用来源（如配置文件路径）
   */
  disable(id: SkillId, source?: string): void {
    const entry = this.entries.get(id)
    if (!entry) return // 不存在时静默忽略

    // 已禁用时直接返回，幂等操作
    if (entry.disabled) return

    this.entries.set(id, {
      ...entry,
      disabled: true,
      overrideSource: source ?? entry.overrideSource,
    })
  }

  /**
   * 启用 Skill（幂等操作）
   *
   * 已启用的 Skill 再次调用 enable 为 no-op，无多余状态变更。
   *
   * @param id - Skill 唯一标识
   */
  enable(id: SkillId): void {
    const entry = this.entries.get(id)
    if (!entry) return // 不存在时静默忽略

    // 已启用时直接返回，幂等操作
    if (!entry.disabled) return

    this.entries.set(id, {
      ...entry,
      disabled: false,
    })
  }

  /**
   * 标记指定 SkillId 允许用户覆盖
   *
   * 由 ConfigMerger 在加载配置时调用。
   *
   * @param id - Skill 唯一标识
   */
  setOverrideAllowed(id: SkillId): void {
    this.overrideAllowed.add(id)
  }

  /**
   * 检查是否允许覆盖
   */
  private isOverrideAllowed(id: SkillId): boolean {
    return this.overrideAllowed.has(id)
  }

  /**
   * 替换所有注册条目（用于不可变合并后写回）
   *
   * 由 ConfigMerger.applyConfig() 返回新 Map 后，
   * 通过此方法将合并结果写回 registry。
   *
   * @param entries - 新的注册条目映射
   */
  replaceEntries(entries: Map<SkillId, SkillEntry>): void {
    this.entries = new Map(entries)
  }

  /**
   * 注销指定 Skill
   *
   * 从注册表中移除指定 Skill，用于 MCP 工具注销等场景。
   *
   * @param id - Skill 唯一标识
   * @returns 是否成功移除（true 表示存在并已移除）
   */
  unregister(id: SkillId): boolean {
    return this.entries.delete(id)
  }
}