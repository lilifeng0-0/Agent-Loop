/**
 * ConfigMerger — 配置合并器
 *
 * 读取 skill-registry.json 配置文件，将覆盖/禁用配置合并到
 * Skill 注册信息中。支持 disabled、override、label、description、fields
 * 等配置项的合并。
 *
 * 核心能力：
 * 1. 加载并解析 JSON 配置文件
 * 2. 将 disabled/override/label/description/fields 合并到 SkillEntry
 * 3. 配置文件不存在或格式错误时使用默认配置
 * 4. 覆盖不存在的 SkillId 时忽略并记录警告
 *
 * @module skills/config-merger
 */

import { readFile } from 'node:fs/promises'
import type { SkillId } from '../types/skill.js'
import type { SkillConfigField } from './skill-manifest.js'
import type { SkillEntry } from './skill-registry.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ConfigMerger')

// ─── 配置文件类型 ──────────────────────────────────────────

/**
 * Skill 注册配置文件格式
 *
 * 配置文件路径：evo-forge/skill-registry.json
 *
 * @example
 * ```json
 * {
 *   "version": 1,
 *   "skills": {
 *     "error-recovery": {
 *       "disabled": true
 *     },
 *     "compression": {
 *       "label": "上下文压缩",
 *       "description": "智能压缩上下文窗口内容"
 *     },
 *     "my-custom-skill": {
 *       "override": true
 *     }
 *   }
 * }
 * ```
 */
export interface SkillRegistryConfig {
  /** 配置文件版本 */
  version: number
  /** 各 Skill 的配置覆盖 */
  skills: Record<SkillId, SkillConfigOverride>
}

/**
 * 单个 Skill 的配置覆盖
 */
export interface SkillConfigOverride {
  /** 是否禁用 */
  disabled?: boolean
  /** 是否允许用户 Skill 覆盖同名内置 Skill */
  override?: boolean
  /** 覆盖显示名称 */
  label?: string
  /** 覆盖描述 */
  description?: string
  /** 覆盖配置面板字段 */
  fields?: SkillConfigField[]
  /** 覆盖 Agent Loop 阶段分配 */
  phase?: string
  /** 覆盖阶段内排序位置 */
  orderInPhase?: number
}

// ─── 配置合并器实现 ────────────────────────────────────────

/**
 * ConfigMergerImpl — 配置合并器实现
 *
 * 读取 skill-registry.json 配置文件，将配置覆盖合并到 SkillEntry 中。
 * 配置文件不存在时使用默认配置，格式错误时忽略整个文件。
 *
 * @example
 * ```typescript
 * const merger = new ConfigMergerImpl()
 * const config = await merger.loadConfig(configPath)
 * merger.applyConfig(registry.listEntries(), config)
 * ```
 */
export class ConfigMergerImpl {
  /**
   * 加载配置文件
   *
   * 读取并解析 JSON 配置文件，校验 version 字段。
   * 配置文件不存在时抛出可捕获异常。
   * 配置文件格式错误时忽略整个文件，抛出异常。
   *
   * @param configPath - 配置文件路径
   * @returns 解析后的配置对象
   * @throws 文件不存在或格式错误时抛出异常
   */
  async loadConfig(configPath: string): Promise<SkillRegistryConfig> {
    let content: string
    try {
      content = await readFile(configPath, 'utf-8')
    } catch (err) {
      const error = err as NodeJS.ErrnoException
      throw new Error(`配置文件不存在或无法读取: ${configPath}: ${error.message}`)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    } catch (err) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      throw new Error(`配置文件格式错误: ${configPath}: ${errorMessage}`)
    }

    // 校验配置格式
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`配置文件格式错误: ${configPath}: 根元素不是对象`)
    }

    const config = parsed as Record<string, unknown>

    if (typeof config.version !== 'number' || config.version !== 1) {
      throw new Error(`配置文件版本不兼容: ${configPath}: 期望 version=1，实际 version=${config.version}`)
    }

    if (!config.skills || typeof config.skills !== 'object') {
      throw new Error(`配置文件格式错误: ${configPath}: 缺少 skills 字段`)
    }

    return config as unknown as SkillRegistryConfig
  }

  /**
   * 将配置合并到 SkillEntry 映射中（不可变模式）
   *
   * 合并规则：
   * 1. disabled: true → 标记 Skill 为禁用
   * 2. override: true → 标记允许用户 Skill 覆盖
   * 3. label / description / fields → 覆盖 manifest 中的对应字段
   * 4. phase / orderInPhase → 覆盖 Agent Loop 阶段分配
   * 5. 覆盖不存在的 SkillId → 忽略并记录警告
   * 6. disabled 值不是布尔值 → 忽略并记录错误
   *
   * 不可变原则：先深拷贝所有 entry 到新 Map，再在新 Map 上执行合并，
   * 原始 entries 完全不被修改。
   *
   * @param entries - Skill 注册条目映射（不被修改）
   * @param config - 配置对象
   * @param registry - SkillRegistryImpl 实例（用于设置 override 标记）
   * @returns 合并后的新 Map<SkillId, SkillEntry>
   */
  applyConfig(
    entries: Map<SkillId, SkillEntry>,
    config: SkillRegistryConfig,
    registry?: { setOverrideAllowed(id: SkillId): void },
  ): Map<SkillId, SkillEntry> {
    // 创建新 Map，深拷贝所有 entry，不修改原始 entries
    const result = new Map<SkillId, SkillEntry>()

    for (const [skillId, entry] of entries) {
      result.set(skillId, { ...entry, manifest: { ...entry.manifest } })
    }

    for (const [skillId, override] of Object.entries(config.skills)) {
      const entry = result.get(skillId)

      if (!entry) {
        logger.warn(`配置覆盖的 SkillId "${skillId}" 不存在，忽略`)
        continue
      }

      // 处理 disabled
      if ('disabled' in override) {
        if (typeof override.disabled === 'boolean') {
          if (override.disabled) {
            entry.disabled = true
            entry.overrideSource = `config:${skillId}.disabled`
          }
        } else {
          logger.error(`Skill "${skillId}" 的 disabled 值不是布尔值，忽略`)
        }
      }

      // 处理 override
      if ('override' in override) {
        if (typeof override.override === 'boolean' && override.override) {
          registry?.setOverrideAllowed(skillId)
        }
      }

      // 处理 label 覆盖
      if (typeof override.label === 'string') {
        entry.manifest = { ...entry.manifest, label: override.label }
      }

      // 处理 description 覆盖
      if (typeof override.description === 'string') {
        entry.manifest = { ...entry.manifest, description: override.description }
      }

      // 处理 fields 覆盖
      if (Array.isArray(override.fields)) {
        entry.manifest = { ...entry.manifest, fields: override.fields }
      }

      // 处理 phase 覆盖
      if (typeof override.phase === 'string') {
        entry.manifest = { ...entry.manifest, phase: override.phase as import('./skill-manifest.js').AgentLoopPhase }
      }

      // 处理 orderInPhase 覆盖
      if (typeof override.orderInPhase === 'number') {
        entry.manifest = { ...entry.manifest, orderInPhase: override.orderInPhase }
      }
    }

    return result
  }
}