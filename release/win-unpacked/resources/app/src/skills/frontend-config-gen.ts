/**
 * FrontendConfigGenerator — 前端配置生成器
 *
 * 从 SkillRegistry 的已注册 Skill 列表动态生成前端所需的
 * nodeTemplates、SkillConfig、nodeToSkillId 映射。
 *
 * 核心能力：
 * 1. generateNodeTemplates() — 为每个 Skill 生成 NodePanel 节点模板
 * 2. generateSkillConfigs() — 为每个 Skill 生成 SkillConfig 对象
 * 3. generateNodeToSkillIdMap() — 为每个 Skill 生成 subType→id 映射
 *
 * 使用 kebabToCamel 和 SUBTYPE_EXCEPTIONS 处理 ID 映射，
 * 保持与现有前端兼容。
 *
 * @module skills/frontend-config-gen
 */

import type { SkillEntry } from './skill-registry.js'
import { kebabToCamel, SUBTYPE_EXCEPTIONS } from './skill-id-utils.js'

// ─── 前端类型定义（与 web/src/types/index.ts 保持一致） ──────

/**
 * 节点模板 — 与前端 NodeTemplate 接口对齐
 *
 * 注意：此处定义与前端 NodeTemplate 接口保持结构一致，
 * 但不直接引用前端类型，避免后端对前端的依赖。
 */
export interface NodeTemplate {
  /** 节点类型 */
  type: string
  /** 显示名称 */
  label: string
  /** 描述 */
  description: string
  /** 节点分类 */
  category: 'strategy' | 'function' | 'entry' | 'exit'
  /** 图标标识 */
  icon: string
  /** 颜色 */
  color: string
  /** ReactFlow 节点类型 */
  nodeType: 'skillNode' | 'functionNode' | 'entryNode' | 'exitNode'
  /** 子类型（camelCase 格式） */
  subType?: string
}

/**
 * Skill 配置 — 与前端 SkillConfig 接口对齐
 */
export interface SkillConfig {
  /** Skill ID（对应 skillType，camelCase 格式） */
  skillType: string
  /** Skill 显示名称 */
  label: string
  /** Skill 描述 */
  description: string
  /** 可配置项列表 */
  fields: SkillConfigFieldOutput[]
}

/**
 * 配置面板字段输出 — 与前端 ConfigField 接口对齐
 */
export interface SkillConfigFieldOutput {
  /** 字段 key */
  key: string
  /** 显示标签 */
  label: string
  /** 类型 */
  type: 'toggle' | 'select' | 'slider' | 'text' | 'textarea' | 'number'
  /** 默认值 */
  defaultValue: unknown
  /** 描述 */
  description?: string
  /** select 类型的选项 */
  options?: Array<{ label: string; value: unknown }>
  /** slider/number 类型的范围 */
  min?: number
  max?: number
  step?: number
  /** 单位 */
  unit?: string
}

// ─── 非 Skill 节点模板（固定保留） ──────────────────────────

/** 非 Skill 节点的固定模板 */
const NON_SKILL_NODE_TEMPLATES: NodeTemplate[] = [
  {
    type: 'entry',
    label: '入口',
    description: '工作流入口节点',
    category: 'entry',
    icon: 'play',
    color: '#10b981',
    nodeType: 'entryNode',
    subType: 'entry',
  },
  {
    type: 'exit',
    label: '出口',
    description: '工作流出口节点',
    category: 'exit',
    icon: 'square',
    color: '#ef4444',
    nodeType: 'exitNode',
    subType: 'exit',
  },
  {
    type: 'llm',
    label: 'LLM 调用',
    description: '大语言模型调用节点',
    category: 'function',
    icon: 'brain',
    color: '#8b5cf6',
    nodeType: 'functionNode',
    subType: 'llm',
  },
  {
    type: 'toolSet',
    label: '工具集',
    description: '工具调用集合节点',
    category: 'function',
    icon: 'wrench',
    color: '#f59e0b',
    nodeType: 'functionNode',
    subType: 'toolSet',
  },
  {
    type: 'evolution',
    label: '进化引擎',
    description: '策略进化引擎节点',
    category: 'function',
    icon: 'dna',
    color: '#ec4899',
    nodeType: 'functionNode',
    subType: 'evolution',
  },
]

/** 非 Skill 节点的固定映射 */
const NON_SKILL_NODE_MAPPINGS: Record<string, string> = {
  entry: 'entry',
  exit: 'exit',
  llm: 'llm',
  toolSet: 'toolSet',
  evolution: 'evolution',
}

// ─── 颜色映射 ──────────────────────────────────────────────

/** Skill 节点默认颜色 */
const SKILL_NODE_COLOR = '#3b82f6'

/** Skill 节点默认图标 */
const SKILL_NODE_ICON = 'sparkle'

// ─── 前端配置生成器实现 ────────────────────────────────────

/**
 * FrontendConfigGeneratorImpl — 前端配置生成器实现
 *
 * 从 SkillEntry 列表动态生成前端所需的配置数据。
 *
 * @example
 * ```typescript
 * const generator = new FrontendConfigGeneratorImpl()
 * const entries = registry.listAvailable()
 *
 * const templates = generator.generateNodeTemplates(entries)
 * const configs = generator.generateSkillConfigs(entries)
 * const mapping = generator.generateNodeToSkillIdMap(entries)
 * ```
 */
export class FrontendConfigGeneratorImpl {
  /**
   * 生成 NodePanel 节点模板数组
   *
   * 为每个非 disabled 的 Skill 生成 skillNode 模板，
   * 同时保留 entry、exit、llm、toolSet、evolution 等非 Skill 节点模板。
   *
   * 生成规则：
   * - label 取自 manifest.label，兜底使用 manifest.id
   * - description 取自 manifest.description，兜底使用空字符串
   * - icon 取自 manifest.icon，兜底使用默认 Skill 图标
   * - subType 使用 kebabToCamel 转换，例外情况使用 SUBTYPE_EXCEPTIONS
   *
   * @param entries - 可用的 SkillEntry 列表
   * @returns NodeTemplate 数组
   */
  generateNodeTemplates(entries: SkillEntry[]): NodeTemplate[] {
    const skillTemplates: NodeTemplate[] = entries
      .filter(entry => !entry.disabled)
      .map(entry => {
        const subType = this.getSubType(entry.manifest.id)
        return {
          type: 'skill',
          label: entry.manifest.label || entry.manifest.id,
          description: entry.manifest.description || '',
          category: entry.manifest.category || 'strategy',
          icon: entry.manifest.icon || SKILL_NODE_ICON,
          color: SKILL_NODE_COLOR,
          nodeType: 'skillNode' as const,
          subType,
        }
      })

    return [...NON_SKILL_NODE_TEMPLATES, ...skillTemplates]
  }

  /**
   * 生成 SkillConfig 数组
   *
   * 为每个 Skill 生成 SkillConfig 对象。
   * skillType 使用 kebabToCamel 转换。
   * fields 取自 manifest.fields，为空时使用默认空数组。
   *
   * @param entries - 可用的 SkillEntry 列表
   * @returns SkillConfig 数组
   */
  generateSkillConfigs(entries: SkillEntry[]): SkillConfig[] {
    return entries
      .filter(entry => !entry.disabled)
      .map(entry => {
        const skillType = this.getSubType(entry.manifest.id)
        return {
          skillType,
          label: entry.manifest.label || entry.manifest.id,
          description: entry.manifest.description || '',
          fields: (entry.manifest.fields ?? []).map(f => ({
            key: f.key,
            label: f.label,
            type: f.type,
            defaultValue: f.defaultValue,
            description: f.description,
            options: f.options,
            min: f.min,
            max: f.max,
            step: f.step,
            unit: f.unit,
          })),
        }
      })
  }

  /**
   * 生成 nodeToSkillId 映射表
   *
   * 为每个 Skill 生成 subType（camelCase）→ id（kebab-case）的映射，
   * 同时保留 entry→entry、exit→exit 等非 Skill 映射。
   *
   * @param entries - 可用的 SkillEntry 列表
   * @returns subType → SkillId 的映射表
   */
  generateNodeToSkillIdMap(entries: SkillEntry[]): Record<string, string> {
    const mapping: Record<string, string> = { ...NON_SKILL_NODE_MAPPINGS }

    for (const entry of entries) {
      if (entry.disabled) continue
      const subType = this.getSubType(entry.manifest.id)
      mapping[subType] = entry.manifest.id
    }

    return mapping
  }

  // ─── 内部方法 ──────────────────────────────────────────

  /**
   * 获取 Skill 的 subType（camelCase 格式）
   *
   * 优先使用 SUBTYPE_EXCEPTIONS 例外映射，
   * 否则使用 kebabToCamel 转换。
   *
   * @param skillId - Skill 唯一标识（kebab-case）
   * @returns subType（camelCase）
   */
  private getSubType(skillId: string): string {
    const exception = SUBTYPE_EXCEPTIONS[skillId]
    if (exception) {
      return exception
    }
    return kebabToCamel(skillId)
  }
}