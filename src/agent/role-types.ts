/**
 * Agent 角色类型定义
 *
 * 定义 Agent 角色的完整类型系统，包括角色定义、frontmatter 格式、
 * 角色注册表接口等。参考 OpenCode 的 agent frontmatter 格式设计。
 *
 * 核心类型：
 * - AgentRoleMode — 角色运行模式（primary / subagent）
 * - AgentRoleDefinition — 角色完整配置
 * - AgentRoleFrontmatter — 从 markdown 解析的 frontmatter 格式
 * - AgentRoleRegistry — 角色注册表接口
 *
 * @module agent/role-types
 */

// ─── 角色运行模式 ──────────────────────────────────────────

/**
 * Agent 角色运行模式
 *
 * - primary: 主角色，可独立响应用户请求
 * - subagent: 子角色，由主角色或其他角色调度执行
 */
export type AgentRoleMode = 'primary' | 'subagent'

// ─── 角色定义 ──────────────────────────────────────────────

/**
 * Agent 角色定义 — 描述一个智能体角色的完整配置
 *
 * 每个角色由 markdown 文件定义，包含 frontmatter 元数据
 * 和正文提示词。角色定义决定了智能体的行为、权限和模型选择。
 *
 * @example
 * ```typescript
 * const reviewer: AgentRoleDefinition = {
 *   id: 'code-reviewer',
 *   name: '代码审查员',
 *   description: '负责审查代码质量和安全性',
 *   mode: 'subagent',
 *   hidden: false,
 *   model: 'deepseek-chat',
 *   color: '#44BA81',
 *   toolPermissions: { '*': false, 'bash': true, 'read': true },
 *   prompt: '你是一个代码审查智能体...',
 *   source: 'user',
 *   filePath: '.evo-forge/agents/code-reviewer.md',
 * }
 * ```
 */
export interface AgentRoleDefinition {
  /** 角色唯一标识（kebab-case，如 "triage"、"code-reviewer"） */
  id: string
  /** 角色显示名称 */
  name: string
  /** 角色描述（供 LLM 理解角色职责） */
  description: string
  /** 运行模式 */
  mode: AgentRoleMode
  /** 是否在 UI 中隐藏 */
  hidden: boolean
  /** 指定使用的模型（如 "deepseek-chat"、"claude-3-5-sonnet"） */
  model?: string
  /** 主题颜色（HEX 格式） */
  color: string
  /** 工具权限配置：工具名 → 是否允许 */
  toolPermissions: Record<string, boolean>
  /** 角色提示词（markdown 正文） */
  prompt: string
  /** 角色来源 */
  source: 'builtin' | 'user'
  /** 角色定义文件路径 */
  filePath?: string
}

// ─── Frontmatter 格式 ──────────────────────────────────────

/**
 * Agent 角色 frontmatter 格式（从 markdown 解析）
 *
 * 对应 markdown 文件中 `---` 包裹的 YAML 元数据。
 * 所有字段均为可选，缺失时使用合理默认值。
 *
 * @example
 * ```yaml
 * ---
 * mode: primary
 * hidden: true
 * model: opencode/gpt-5.4-mini
 * color: "#44BA81"
 * tools:
 *   "*": false
 *   "github-triage": true
 * ---
 * ```
 */
export interface AgentRoleFrontmatter {
  /** 运行模式，默认 "primary" */
  mode?: string
  /** 是否在 UI 中隐藏，默认 false */
  hidden?: boolean
  /** 指定使用的模型 */
  model?: string
  /** 主题颜色（HEX 格式） */
  color?: string
  /** 工具权限配置：工具名 → 是否允许 */
  tools?: Record<string, boolean>
}

// ─── 预设角色信息 ──────────────────────────────────────────

/**
 * 预设角色信息（轻量级，供下拉选择使用）
 *
 * 从 dynamic-agent/agents/ 目录加载的预设角色模板，
 * 仅包含角色基本信息和提示词，不包含工具权限等完整配置。
 * 与 AgentRoleDefinition 不同，预设角色不会被注册到角色注册表。
 *
 * @example
 * ```typescript
 * const preset: PresetRoleInfo = {
 *   id: 'sales-engineer',
 *   name: 'Sales Engineer',
 *   description: 'Senior pre-sales engineer specializing in...',
 *   color: '#2E5090',
 *   model: 'claude-3-5-sonnet',
 *   prompt: '# Sales Engineer Agent\n\n## Role Definition\n...',
 * }
 * ```
 */
export interface PresetRoleInfo {
  /** 角色唯一标识（来自文件名，kebab-case） */
  id: string
  /** 角色显示名称 */
  name: string
  /** 角色描述 */
  description: string
  /** 主题颜色（HEX 格式） */
  color: string
  /** 运行模式 */
  mode: 'primary' | 'subagent'
  /** 指定使用的模型 */
  model?: string
  /** 角色提示词 */
  prompt: string
}

// ─── 角色注册表接口 ────────────────────────────────────────

/**
 * Agent 角色注册表接口
 *
 * 提供角色的注册、查询、注销等管理能力。
 * 实现类需保证线程安全和 ID 唯一性约束。
 *
 * @example
 * ```typescript
 * const registry = new AgentRoleRegistryImpl()
 *
 * // 注册角色
 * registry.register(primaryRole)
 * registry.register(reviewerRole)
 *
 * // 查询角色
 * const all = registry.list()
 * const primary = registry.get('primary')
 * const visible = registry.listPrimary()
 *
 * // 注销角色
 * registry.unregister('code-reviewer')
 * ```
 */
export interface AgentRoleRegistry {
  /** 获取所有角色 */
  list(): AgentRoleDefinition[]
  /** 获取指定角色 */
  get(id: string): AgentRoleDefinition | undefined
  /** 注册角色 */
  register(role: AgentRoleDefinition): void
  /** 注销角色 */
  unregister(id: string): boolean
  /** 获取主角色列表（mode=primary 且不隐藏） */
  listPrimary(): AgentRoleDefinition[]
}