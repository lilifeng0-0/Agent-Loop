/**
 * Fork 子系统类型定义
 *
 * 定义 Fork Agent / Checkpoint Writer 子系统的所有核心类型，
 * 包括 ForkContext、权限规则集、模型标识、Cache Breakpoint 配置、
 * Checkpoint 配置、产出物和子 Session 信息。
 *
 * @module fork/types
 */

import type { Message, ToolDefinition } from '../types/message.js'

// ─── 权限规则集 ─────────────────────────────────────────────

/**
 * 权限规则集
 *
 * 从父 Agent 继承的权限配置，包含允许、拒绝和需确认的工具列表。
 * 子 Agent 不能越权执行，必须遵守父 Agent 的权限边界。
 */
export interface PermissionRuleSet {
  /** 允许的工具名称列表 */
  allow: string[]
  /** 拒绝的工具名称列表 */
  deny: string[]
  /** 需要确认的工具名称列表 */
  ask: string[]
}

// ─── A8: Fork 隔离模式 ──────────────────────────────────────

/**
 * A8: Fork 隔离模式
 *
 * - logical: 逻辑隔离（默认），子 Agent 共享文件系统
 * - worktree: Git worktree 隔离，子 Agent 在独立工作副本中操作
 */
export type ForkIsolationMode = 'logical' | 'worktree'

/**
 * A8: Worktree 信息
 *
 * 记录 git worktree 的创建信息和状态。
 */
export interface WorktreeInfo {
  /** Worktree 目录路径 */
  path: string
  /** 关联的分支名 */
  branch: string
  /** 原始工作目录 */
  originalWorkDir: string
  /** 创建时间 */
  createdAt: number
  /** 是否已合并 */
  isMerged: boolean
  /** 合并提交哈希（如果已合并） */
  mergeCommitHash?: string
}

/**
 * A8: Worktree 创建结果
 */
export interface WorktreeCreateResult {
  /** 是否成功 */
  success: boolean
  /** Worktree 信息（成功时） */
  worktree?: WorktreeInfo
  /** 错误信息（失败时） */
  error?: string
}

/**
 * A8: Worktree 合并结果
 */
export interface WorktreeMergeResult {
  /** 是否成功 */
  success: boolean
  /** 合并提交哈希 */
  commitHash?: string
  /** 是否有冲突 */
  hasConflicts: boolean
  /** 冲突文件列表 */
  conflictFiles?: string[]
  /** 错误信息 */
  error?: string
}

// ─── 模型标识 ───────────────────────────────────────────────

/**
 * 模型标识
 *
 * 唯一标识一个 LLM 模型，包含 Provider ID 和 Model ID。
 * 用于 Fork Agent 继承父 Agent 的模型配置。
 */
export interface ModelIdentifier {
  /** Provider 标识（如 'anthropic'、'openai'） */
  providerID: string
  /** 模型标识（如 'claude-sonnet-4-20250514'） */
  modelID: string
}

// ─── Cache Breakpoint 配置 ──────────────────────────────────

/**
 * Cache Breakpoint 配置
 *
 * 控制 KV Cache 共享时的缓存标记放置策略。
 * system prompt 末尾和最后 N 条消息放置 breakpoint，
 * 以便子 Agent 复用父 Agent 的 KV Cache。
 */
export interface CacheBreakpointConfig {
  /** system prompt 末尾是否放置 breakpoint */
  systemPromptBreakpoint: boolean
  /** 最后 N 条消息放置 breakpoint */
  messageBreakpointCount: number
}

// ─── ForkContext ────────────────────────────────────────────

/**
 * ForkContext — Fork Agent 的完整启动上下文
 *
 * 在 Fork Agent spawn 时从父 Agent 冻结的完整 LLM 请求前缀快照，
 * 包含 system prompt、工具定义、已有消息和权限规则。
 * 子 Agent 通过继承 ForkContext 实现 KV Cache 共享，降低 token 开销。
 */
export interface ForkContext {
  /** 父 Agent 的 system prompt 快照 */
  system: string[]
  /** 父 Agent 的 tool schema */
  tools: Map<string, ToolDefinition>
  /** 父 Agent 的权限规则集 */
  parentPermission: PermissionRuleSet
  /** 继承的消息快照（深拷贝） */
  inheritedMessages: Message[]
  /** spawn 时刻的消息边界标记（格式：wm-{timestamp}-{uuid}） */
  watermarkMsgID: string
  /** 模型标识 */
  model: ModelIdentifier
  /** Cache breakpoint 配置 */
  cacheBreakpoints: CacheBreakpointConfig
  /**
   * 注入到子 Agent 的权限拒绝列表
   *
   * 从父 Agent 的 denyList 继承，子 Agent 执行工具前必须检查此列表。
   * 如果工具名称在此列表中，子 Agent 必须拒绝执行，确保权限继承的安全性。
   */
  injectedPermissionDenyList: string[]
  /** A8: 隔离模式 */
  isolation?: ForkIsolationMode
  /** A8: Worktree 路径（当 isolation='worktree' 时） */
  worktreePath?: string
  /** A8: Worktree 通知提示（注入到 system prompt） */
  worktreeNotice?: string
  /** 当前派生深度（0 = 顶层 Agent） */
  currentDepth?: number
  /** 子 Agent 角色：leaf 或 orchestrator */
  agentRole?: 'leaf' | 'orchestrator'
}

// ─── Checkpoint 早期触发信号 ──────────────────────────────────

/**
 * Checkpoint 早期触发信号
 *
 * 在 token 未达阈值时，检测到关键事件也可触发 Checkpoint。
 * 每种信号有独立的权重，权重之和超过 earlyTriggerThreshold 时触发。
 */
export type EarlyTriggerSignal =
  | 'error-recovery'       // 错误恢复发生（工具连续失败、LLM 调用异常等）
  | 'long-tool-chain'      // 长工具调用链（单轮迭代中工具调用数 ≥ 阈值）
  | 'context-window-high'  // 上下文窗口使用率超过警戒线（默认 80%）
  | 'user-interrupt'       // 用户中断当前操作
  | 'session-ending'       // 会话即将结束（stopReason 为 end_turn 且 token > 30% 阈值）

/**
 * 早期触发信号权重映射
 *
 * 每种信号对应一个权重值，权重之和超过 earlyTriggerThreshold 时触发早期 Checkpoint。
 */
export interface EarlyTriggerWeights {
  /** 错误恢复信号权重，默认 3 */
  errorRecovery?: number
  /** 长工具调用链信号权重，默认 2 */
  longToolChain?: number
  /** 上下文窗口高占用信号权重，默认 2 */
  contextWindowHigh?: number
  /** 用户中断信号权重，默认 4 */
  userInterrupt?: number
  /** 会话即将结束信号权重，默认 1 */
  sessionEnding?: number
}

/**
 * 早期触发配置
 *
 * 控制 Checkpoint 在 token 未达阈值时的早期触发行为。
 * 通过信号权重累加机制，在检测到关键事件时提前触发 Checkpoint。
 */
export interface EarlyTriggerConfig {
  /** 是否启用早期触发，默认 true */
  enabled: boolean
  /** 触发阈值：信号权重之和超过此值时触发，默认 3 */
  threshold: number
  /** 各信号权重配置 */
  weights: EarlyTriggerWeights
  /** 长工具调用链的判定阈值（单轮迭代中工具调用数），默认 5 */
  longToolChainThreshold: number
  /** 上下文窗口使用率警戒线（0~1），默认 0.8 */
  contextWindowHighRatio: number
  /** 早期触发的最小间隔时间（毫秒），默认 60000（1 分钟） */
  minInterval: number
}

// ─── Checkpoint 配置 ────────────────────────────────────────

/**
 * Checkpoint 触发配置
 *
 * 控制 Checkpoint Writer 的触发条件，包括启用状态、
 * token 阈值、最小间隔时间和早期触发配置。
 */
export interface CheckpointConfig {
  /** 是否启用 Checkpoint */
  enabled: boolean
  /** token 阈值，超过后触发 Checkpoint */
  tokenThreshold: number
  /** 最小间隔时间（毫秒），防止频繁触发 */
  interval: number
  /** 早期触发配置（可选，默认启用） */
  earlyTrigger?: EarlyTriggerConfig
}

/**
 * Checkpoint 触发评估结果
 *
 * triggerCheckpoint 方法的评估结果，描述是否触发及触发原因。
 */
export interface CheckpointTriggerEvaluation {
  /** 是否应触发 Checkpoint */
  shouldTrigger: boolean
  /** 触发原因 */
  reason: 'token-threshold' | 'early-trigger' | 'force' | 'none'
  /** 早期触发信号及权重（仅 reason 为 early-trigger 时有值） */
  earlySignals?: Array<{ signal: EarlyTriggerSignal; weight: number }>
  /** 累计权重（仅 reason 为 early-trigger 时有值） */
  totalWeight?: number
}

// ─── Checkpoint 产出物 ──────────────────────────────────────

/**
 * 结构化 Checkpoint 内容
 *
 * 包含 11 个字段，用于增量 checkpoint 时保存当前会话状态。
 * 由 CheckpointWriterAgent 生成，供 rebuild 时恢复上下文。
 */
export interface StructuredCheckpoint {
  /** 当前意图 */
  currentIntent: string
  /** 下一步动作 */
  nextAction: string
  /** 工作约束 */
  constraints: string[]
  /** 任务树 */
  taskTree: string
  /** 已完成步骤 */
  completedSteps: string[]
  /** 待处理步骤 */
  pendingSteps: string[]
  /** 关键决策记录 */
  decisions: string[]
  /** 遇到的问题 */
  issues: string[]
  /** 用户偏好 */
  userPreferences: string[]
  /** 上下文摘要 */
  contextSummary: string
  /** 时间戳 */
  timestamp: number
}

/**
 * Checkpoint 产出物
 *
 * Checkpoint Writer 生成的三个文件内容：
 * - checkpoint.md：包含 11 个 section 的完整检查点
 * - MEMORY.md：包含 4 个 section 的持久记忆
 * - notes.md：临时笔记
 */
export interface CheckpointArtifacts {
  /** checkpoint.md 内容（11 个 section） */
  checkpointMd: string
  /** MEMORY.md 内容（4 个 section） */
  memoryMd: string
  /** notes.md 内容（临时笔记） */
  notesMd: string
  /** 结构化 checkpoint（V2，可选） */
  structured?: StructuredCheckpoint
}

// ─── 子 Session 信息 ────────────────────────────────────────

/**
 * 子 Session 信息
 *
 * 记录 Fork Agent 子 Session 的生命周期信息，
 * 用于跟踪子 Agent 的运行状态和资源清理。
 */
export interface SubSessionInfo {
  /** 子 Session 唯一标识 */
  sessionId: string
  /** 父 Session 标识 */
  parentId: string
  /** spawn 时刻的消息边界标记 */
  watermarkMsgID: string
  /** 运行状态 */
  status: 'running' | 'completed' | 'error' | 'timeout'
  /** 启动时间戳 */
  startedAt: number
  /** 完成时间戳（未完成时为 null） */
  completedAt: number | null
}

// ─── Fork Agent 管理器配置 ──────────────────────────────────

/**
 * Fork Agent 管理器配置
 *
 * ForkAgentManager 的初始化配置，包含 Checkpoint 默认参数
 * 和 WebSocket 事件回调。
 */
export interface ForkAgentManagerConfig {
  /** Checkpoint 触发配置 */
  checkpointConfig: CheckpointConfig
  /** WebSocket 事件回调（可选） */
  onStatusChange?: (event: ForkStatusEvent) => void
  /** 最大并发 fork agent 数量，默认 5 */
  maxConcurrentForks?: number
  /** A8: 默认隔离模式，默认 'logical' */
  defaultIsolation?: ForkIsolationMode
  /** 子 Agent 角色：leaf（专注工作者，不能派生子 Agent）或 orchestrator（可继续派生），默认 'orchestrator' */
  agentRole?: 'leaf' | 'orchestrator'
  /** 最大派生深度（默认 2），超过时抛错 */
  maxSpawnDepth?: number
  /** 子 Agent 超时时间（毫秒，默认 300000 = 5 分钟） */
  childTimeoutMs?: number
  /** leaf 角色禁用的工具列表（默认禁用 agent） */
  leafDisabledTools?: string[]
}

/**
 * Fork 状态事件
 *
 * 通过 WebSocket 推送的 Fork/Checkpoint 状态变更事件。
 */
export interface ForkStatusEvent {
  /** 事件类型 */
  type:
    | 'checkpoint:progress'
    | 'checkpoint:complete'
    | 'checkpoint:error'
    | 'background:progress'
    | 'background:complete'
    | 'background:error'
  /** 关联的子 Session ID */
  sessionId: string
  /** 事件数据 */
  data: unknown
}

// ─── 后台任务状态 ──────────────────────────────────────────

/**
 * 后台任务状态
 *
 * 记录 fire-and-forget 模式子 Agent 的运行状态和结果。
 * 主 Agent 通过 task_output 工具查询任务状态和获取结果。
 */
export interface BackgroundTaskInfo {
  /** 任务 ID */
  taskId: string
  /** 任务描述 */
  description: string
  /** 状态 */
  status: 'running' | 'completed' | 'error' | 'timeout'
  /** 启动时间 */
  startedAt: number
  /** 完成时间 */
  completedAt: number | null
  /** 子 Session ID */
  sessionId: string
  /** 结果（完成后填充） */
  result: string | null
  /** 错误信息 */
  error: string | null
}

// ─── Agent Loop 状态接口 ────────────────────────────────────

/**
 * Agent Loop 状态接口
 *
 * ForkContextBuilder 构建时所需的父 Agent 状态快照接口。
 * 定义了从 Agent Loop 提取状态的标准契约。
 */
export interface AgentLoopState {
  /** system prompt 文本 */
  systemPrompt: string
  /** 可用工具列表 */
  availableTools: ToolDefinition[]
  /** 权限允许列表 */
  allowList: string[]
  /** 权限拒绝列表 */
  denyList: string[]
  /** 权限确认列表 */
  confirmList: string[]
  /** 当前消息列表 */
  messages: Message[]
  /** 模型配置 */
  modelConfig: {
    provider: string
    model: string
  }
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
  /** token 使用情况 */
  tokenUsage: {
    totalTokens: number
  }
  /** LLM 客户端（Checkpoint Writer 需要） */
  llmClient: unknown
}