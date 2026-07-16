/**
 * V2 面板类型定义
 *
 * 定义 MCP、Rules、Hooks、Checkpoint 四个 V2 面板所需的前端类型。
 * 与后端 types.ts 中的 V2 事件数据类型对齐。
 *
 * @module types/v2
 */

// ===== MCP 相关类型 =====

/** MCP 传输方式 */
export type MCPTransportType = 'stdio' | 'sse' | 'streamable-http'

/** MCP 服务器连接状态 */
export type MCPConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error'

/** MCP 服务器信息（前端展示用） */
export interface MCPServerInfo {
  /** 服务器名称 */
  serverName: string
  /** 连接状态 */
  status: MCPConnectionStatus
  /** 已发现的工具数量 */
  toolCount: number
  /** 已发现的资源数量 */
  resourceCount: number
  /** 已发现的 Prompt 模板数量 */
  promptCount: number
  /** 上次成功连接的时间戳（毫秒） */
  lastConnectedAt: number | null
  /** 当前重试次数 */
  retryCount: number
}

/** MCP 工具定义 */
export interface MCPToolDef {
  /** 工具名称 */
  name: string
  /** 工具描述 */
  description: string
}

/** MCP 服务器配置（添加服务器表单用） */
export interface MCPServerConfigForm {
  /** 服务器名称 */
  serverName: string
  /** 传输方式 */
  transportType: MCPTransportType
  /** SSE 端点 URL */
  endpoint?: string
  /** stdio 启动命令 */
  command?: string
  /** stdio 命令参数 */
  args?: string[]
  /** 环境变量 */
  env?: Record<string, string>
}

// ===== Rules 相关类型 =====

/** 规则优先级 */
export type RulePriority = 0 | 1 | 2 | 3

/** 规则优先级标签 */
export const RULE_PRIORITY_LABELS: Record<RulePriority, string> = {
  0: 'Managed',
  1: 'User',
  2: 'Project',
  3: 'Local',
}

/** 解析后的规则（前端展示用） */
export interface ParsedRule {
  /** 规则文件路径 */
  filePath: string
  /** 规则优先级 */
  priority: RulePriority
  /** 规则描述 */
  description?: string
  /** 条件匹配的 glob 模式 */
  paths?: string | string[]
  /** 是否启用 */
  enabled?: boolean
  /** 规则正文 */
  body: string
  /** 文件大小（字节） */
  size: number
  /** 条件是否匹配当前 CWD */
  isMatched?: boolean
}

/** 跳过的规则及原因 */
export interface SkippedRule {
  /** 被跳过的规则（可能不完整） */
  rule: Partial<ParsedRule>
  /** 跳过原因 */
  reason: string
}

// ===== Hooks 相关类型 =====

/** 生命周期事件 */
export type HookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'Notification'
  | 'Stop'
  | 'SubagentStop'
  | 'SessionStart'
  | 'SessionEnd'
  | 'UserPromptSubmit'
  | 'AgentResponseComplete'
  | 'ErrorOccurred'

/** Hook 类型 */
export type HookType = 'command' | 'prompt' | 'http' | 'agent'

/** Hook 执行模式 */
export type HookExecutionMode = 'sync' | 'async' | 'asyncRewake'

/** Hook 决策 */
export type HookDecision = 'allow' | 'deny' | 'modify' | 'none'

/** Hook 配置（前端展示用） */
export interface HookConfig {
  /** 生命周期事件 */
  event: HookEvent
  /** Hook 类型 */
  type: HookType
  /** 匹配的工具名称 */
  matcher?: string
  /** 执行模式 */
  executionMode?: HookExecutionMode
  /** 作用域（全局/项目） */
  scope?: 'global' | 'project'
  /** command 类型配置 */
  command?: { script: string; timeout?: number }
  /** prompt 类型配置 */
  prompt?: { prompt: string; timeout?: number }
  /** http 类型配置 */
  http?: { url: string; headers?: Record<string, string>; timeout?: number }
  /** agent 类型配置 */
  agent?: { instruction: string; timeout?: number }
}

/** Hook 执行日志 */
export interface HookExecutionLog {
  /** 触发的生命周期事件 */
  hookEvent: HookEvent
  /** Hook 类型 */
  hookType: HookType
  /** 执行决策 */
  decision: HookDecision
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否超时 */
  timedOut: boolean
  /** 错误信息 */
  error?: string
  /** 执行时间戳 */
  timestamp: number
}

// ===== Checkpoint 相关类型 =====

/** Checkpoint 进度信息 */
export interface CheckpointProgress {
  /** 子 Session ID */
  sessionId: string
  /** 进度百分比 */
  progress: number
}

/** Checkpoint 产出物 */
export interface CheckpointArtifacts {
  /** checkpoint.md 内容 */
  checkpointMd: string
  /** MEMORY.md 内容 */
  memoryMd: string
  /** notes.md 内容 */
  notesMd: string
}

/** Checkpoint 完成记录 */
export interface CheckpointRecord {
  /** 子 Session ID */
  sessionId: string
  /** 完成时间戳 */
  completedAt: number
  /** 产出物 */
  artifacts: CheckpointArtifacts
}

/** Checkpoint 错误记录 */
export interface CheckpointError {
  /** 子 Session ID */
  sessionId: string
  /** 错误信息 */
  error: string
  /** 发生时间戳 */
  timestamp: number
}

// ===== V2 面板状态 =====

/** MCP 面板状态 */
export interface MCPPanelState {
  /** 服务器列表 */
  servers: MCPServerInfo[]
  /** 各服务器的工具列表 */
  serverTools: Map<string, MCPToolDef[]>
  /** 是否正在加载 */
  isLoading: boolean
  /** 是否显示添加服务器对话框 */
  showAddDialog: boolean
  /** 当前展开的服务器名称 */
  expandedServerName: string | null
}

/** Rules 面板状态 */
export interface RulesPanelState {
  /** 已加载的规则列表 */
  loadedRules: ParsedRule[]
  /** 跳过的规则列表 */
  skippedRules: SkippedRule[]
  /** 当前展开的规则文件路径 */
  expandedRulePath: string | null
  /** 是否正在加载 */
  isLoading: boolean
}

/** Hooks 面板状态 */
export interface HooksPanelState {
  /** Hook 配置列表 */
  hookConfigs: HookConfig[]
  /** 执行日志 */
  executionLogs: HookExecutionLog[]
  /** 当前展开的 Hook 索引 */
  expandedHookIndex: number | null
  /** 是否正在加载 */
  isLoading: boolean
}

/** Checkpoint 面板状态 */
export interface CheckpointPanelState {
  /** 当前进度 */
  currentProgress: CheckpointProgress | null
  /** 历史完成记录 */
  completedRecords: CheckpointRecord[]
  /** 错误记录 */
  errorRecords: CheckpointError[]
  /** 当前展开的记录 Session ID */
  expandedSessionId: string | null
  /** 是否正在写入 */
  isWriting: boolean
  /** 是否正在加载 */
  isLoading: boolean
}

// ===== Context 相关类型 =====

/** 上下文文件状态 */
export interface ContextFileStatus {
  /** 文件类型 */
  type: string
  /** 是否存在 */
  exists: boolean
  /** 文件路径 */
  filePath: string | null
  /** 作用域 */
  scope: 'global' | 'project'
  /** 文件大小 */
  size: number
  /** 是否截断 */
  truncated: boolean
  /** 正文内容 */
  body: string | null
  /** Frontmatter */
  frontmatter: Record<string, unknown> | undefined
}

/** 上下文文件分组 */
export interface ContextGroupStatus {
  /** 文件类型 */
  type: string
  /** 该类型下的文件列表 */
  files: ContextFileStatus[]
}

// ===== Sandbox 相关类型 =====

/** 沙箱状态（前端 store 使用） */
export interface SandboxStatusState {
  /** 沙箱实例状态 */
  state: 'none' | 'booting' | 'ready' | 'busy' | 'error' | 'destroyed'
  /** 实例数量 */
  instanceCount: number
  /** 实例 ID */
  instanceId: string | null
  /** 运行时间（毫秒） */
  uptime: number
  /** 已执行命令数 */
  commandCount: number
  /** 内存使用量 */
  memoryUsage: number
  /** 最后错误信息 */
  lastError?: string
  /** 最后更新时间戳（用于竞态条件防护） */
  lastUpdated?: number
}