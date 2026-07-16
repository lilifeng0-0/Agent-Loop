/**
 * AgentDefinition — Agent 定义系统
 *
 * A14 增强：引入 AgentDefinition 接口和 AgentDefinitionRegistry，
 * 替代 agent-tool.ts 中硬编码的 'sub-agent' agentType。
 *
 * 核心设计：
 * - AgentDefinition 描述一个 Agent 类型的完整配置
 * - AgentDefinitionRegistry 管理所有已注册的 Agent 定义
 * - AgentTool.spawn() 根据 AgentDefinition 配置子 Agent
 * - 内置 Agent 定义：GENERAL_PURPOSE, EXPLORE, PLAN, VERIFY
 *
 * @module tools/agent-definition
 */

import { createLogger } from '../utils/logger.js'

const logger = createLogger('AgentDefinitionRegistry')

/** Agent 权限模式 */
export type AgentPermissionMode = 'full' | 'restricted' | 'readonly'

/** Agent 隔离级别 */
export type AgentIsolation = 'none' | 'logical' | 'worktree'

/** Agent 投入程度 */
export type AgentEffort = 'low' | 'medium' | 'high'

/**
 * AgentDefinition — Agent 类型定义
 *
 * 描述一个 Agent 类型的完整配置，包括工具、模型、权限、
 * 颜色、隔离级别、技能和投入程度等。
 *
 * @example
 * ```typescript
 * const definition: AgentDefinition = {
 *   agentType: 'explore',
 *   name: '探索 Agent',
 *   description: '用于探索代码库和收集信息',
 *   tools: ['read', 'glob', 'grep', 'bash'],
 *   maxTurns: 15,
 *   model: 'claude-sonnet-4-20250514',
 *   permissionMode: 'readonly',
 *   color: '#4ECDC4',
 *   isolation: 'none',
 *   effort: 'medium',
 * }
 * ```
 */
export interface AgentDefinition {
  /** Agent 类型标识（唯一，kebab-case，如 "explore"、"plan"） */
  agentType: string
  /** 显示名称 */
  name: string
  /** 描述（供 LLM 理解 Agent 职责） */
  description: string
  /** 可用工具列表（空数组 = 继承父 Agent 所有工具） */
  tools: string[]
  /** 最大迭代次数（0 = 使用默认值） */
  maxTurns: number
  /** 指定使用的模型（空 = 使用父 Agent 模型） */
  model?: string
  /** 权限模式 */
  permissionMode: AgentPermissionMode
  /** 主题颜色（HEX 格式，用于画布节点） */
  color: string
  /** 隔离级别 */
  isolation: AgentIsolation
  /** Agent 技能列表 */
  skills?: string[]
  /** 是否默认后台运行 */
  background?: boolean
  /** 投入程度 */
  effort: AgentEffort
  /** 自定义 system prompt 片段（追加到默认 prompt 后） */
  promptExtension?: string
  /** 来源 */
  source: 'builtin' | 'user'
}

// ─── 内置 Agent 定义 ──────────────────────────────────────────

/** 通用 Agent 定义 */
export const GENERAL_PURPOSE_AGENT: AgentDefinition = {
  agentType: 'general-purpose',
  name: '通用 Agent',
  description: '通用子 Agent，可执行任意编码任务',
  tools: [],  // 继承父 Agent 所有工具
  maxTurns: 10,
  permissionMode: 'full',
  color: '#615fff',
  isolation: 'none',
  effort: 'medium',
  source: 'builtin',
}

/** 探索 Agent 定义 */
export const EXPLORE_AGENT: AgentDefinition = {
  agentType: 'explore',
  name: '探索 Agent',
  description: '用于探索代码库、搜索文件、理解架构，不修改任何文件',
  tools: ['read', 'glob', 'grep', 'bash', 'web-search', 'web-fetch'],
  maxTurns: 15,
  permissionMode: 'readonly',
  color: '#4ECDC4',
  isolation: 'none',
  effort: 'low',
  skills: ['explore'],
  background: true,
  promptExtension: '你是一个探索型 Agent。你的职责是搜索和阅读代码，理解项目结构和逻辑。你不应该修改任何文件。专注于信息收集和报告。',
  source: 'builtin',
}

/** 计划 Agent 定义 */
export const PLAN_AGENT: AgentDefinition = {
  agentType: 'plan',
  name: '计划 Agent',
  description: '用于制定任务计划和分解步骤，只读操作',
  tools: ['read', 'glob', 'grep', 'bash', 'web-search', 'web-fetch'],
  maxTurns: 8,
  permissionMode: 'readonly',
  color: '#FFD93D',
  isolation: 'none',
  effort: 'high',
  skills: ['plan'],
  promptExtension: '你是一个计划型 Agent。你的职责是分析任务、制定计划、分解步骤。你不应该修改任何文件。专注于规划和思考。',
  source: 'builtin',
}

/** 验证 Agent 定义 */
export const VERIFY_AGENT: AgentDefinition = {
  agentType: 'verify',
  name: '验证 Agent',
  description: '用于验证代码变更、运行测试、检查质量',
  tools: ['read', 'glob', 'grep', 'bash', 'web-search', 'web-fetch'],
  maxTurns: 12,
  permissionMode: 'restricted',
  color: '#FF6B6B',
  isolation: 'none',
  effort: 'high',
  skills: ['verify'],
  promptExtension: '你是一个验证型 Agent。你的职责是验证代码变更、运行测试、检查质量。你可以执行只读命令和运行测试，但不应该修改源代码文件。',
  source: 'builtin',
}

/** 所有内置 Agent 定义 */
export const BUILTIN_AGENT_DEFINITIONS: readonly AgentDefinition[] = [
  GENERAL_PURPOSE_AGENT,
  EXPLORE_AGENT,
  PLAN_AGENT,
  VERIFY_AGENT,
] as const

// ─── AgentDefinitionRegistry ──────────────────────────────────

/**
 * AgentDefinitionRegistry — Agent 定义注册表
 *
 * 管理所有已注册的 Agent 定义，支持注册、查询和注销。
 * 内置 Agent 定义不允许注销。
 *
 * @example
 * ```typescript
 * const registry = new AgentDefinitionRegistry()
 *
 * // 注册内置定义
 * registry.registerBuiltinDefinitions()
 *
 * // 查询
 * const explore = registry.get('explore')
 * const all = registry.list()
 *
 * // 注册自定义定义
 * registry.register(customDefinition)
 * ```
 */
export class AgentDefinitionRegistry {
  /** Agent 定义映射：agentType → AgentDefinition */
  private definitions: Map<string, AgentDefinition> = new Map()

  /**
   * 注册内置 Agent 定义
   *
   * 将所有内置 Agent 定义注册到注册表。
   */
  registerBuiltinDefinitions(): void {
    for (const def of BUILTIN_AGENT_DEFINITIONS) {
      this.definitions.set(def.agentType, { ...def })
    }
  }

  /**
   * 注册 Agent 定义
   *
   * 如果 agentType 已存在，覆盖原有定义。
   *
   * @param definition - Agent 定义
   */
  register(definition: AgentDefinition): void {
    this.definitions.set(definition.agentType, { ...definition })
  }

  /**
   * 获取 Agent 定义
   *
   * @param agentType - Agent 类型标识
   * @returns Agent 定义，不存在时返回 undefined
   */
  get(agentType: string): AgentDefinition | undefined {
    return this.definitions.get(agentType)
  }

  /**
   * 注销 Agent 定义
   *
   * 内置定义（source='builtin'）不允许注销。
   *
   * @param agentType - Agent 类型标识
   * @returns 是否成功注销
   */
  unregister(agentType: string): boolean {
    const def = this.definitions.get(agentType)
    if (!def) return false

    if (def.source === 'builtin') {
      logger.warn(`内置 Agent 定义 "${agentType}" 不允许注销`)
      return false
    }

    return this.definitions.delete(agentType)
  }

  /**
   * 获取所有 Agent 定义
   *
   * @returns Agent 定义数组
   */
  list(): AgentDefinition[] {
    return Array.from(this.definitions.values())
  }

  /**
   * 获取内置 Agent 定义列表
   */
  listBuiltin(): AgentDefinition[] {
    return this.list().filter(d => d.source === 'builtin')
  }

  /**
   * 获取用户自定义 Agent 定义列表
   */
  listUserDefined(): AgentDefinition[] {
    return this.list().filter(d => d.source === 'user')
  }

  /**
   * 检查 Agent 类型是否已注册
   */
  has(agentType: string): boolean {
    return this.definitions.has(agentType)
  }

  /**
   * 获取默认 Agent 定义（general-purpose）
   *
   * 如果未注册任何定义，返回一个基本的通用定义。
   */
  getDefault(): AgentDefinition {
    return this.definitions.get('general-purpose') ?? { ...GENERAL_PURPOSE_AGENT }
  }
}