/**
 * Hooks 子系统类型定义
 *
 * 定义 Hooks 系统的所有核心类型，包括生命周期事件、Hook 类型、
 * 执行模式、决策、配置、上下文、结果和日志等。
 *
 * @module hooks/types
 */

// ─── 生命周期事件 ───────────────────────────────────────────

/**
 * 生命周期事件
 *
 * Agent Loop 运行过程中的关键事件点，
 * Hook 可以在这些事件点触发自定义处理逻辑。
 */
export type HookEvent =
  | 'PreToolUse'           // 工具调用前
  | 'PostToolUse'          // 工具调用后
  | 'Notification'         // 通知事件（Claude Code 兼容）
  | 'Stop'                 // Agent 停止（Claude Code 兼容）
  | 'SubagentStop'         // 子 Agent 停止（Claude Code 兼容）
  | 'SessionStart'         // 会话开始
  | 'SessionEnd'           // 会话结束
  | 'UserPromptSubmit'     // 用户提交消息
  | 'AgentResponseComplete' // Agent 响应完成
  | 'ErrorOccurred'        // 错误发生
  | 'ActorPreStop'         // Agent 即将停止前（ReAct 循环入口）
  | 'ActorPostStop'        // Agent 停止后（ReAct 循环入口）
  | 'ActorPreStart'        // Agent 即将启动前
  | 'PreCompact'           // 压缩前（C15: 允许 hooks 提供自定义指令或用户展示消息）
  | 'PostCompact'          // 压缩后（C15: 恢复 CLAUDE.md 和其他上下文）

// ─── Hook 类型 ──────────────────────────────────────────────

/**
 * Hook 类型
 *
 * 支持 4 种 Hook 类型，每种类型有不同的执行机制：
 * - command：执行 shell 命令
 * - prompt：调用 LLM 评估
 * - http：发送 HTTP POST 请求
 * - agent：启动验证型子 Agent
 */
export type HookType = 'command' | 'prompt' | 'http' | 'agent'

// ─── 执行模式 ───────────────────────────────────────────────

/**
 * Hook 执行模式
 *
 * - sync：同步执行，阻塞 Agent Loop
 * - async：异步执行，不阻塞 Agent Loop
 * - asyncRewake：异步执行，完成后触发 Agent Loop 重新唤醒
 */
export type HookExecutionMode = 'sync' | 'async' | 'asyncRewake'

// ─── Hook 决策 ──────────────────────────────────────────────

/**
 * Hook 决策
 *
 * Hook 执行后返回的决策结果：
 * - allow：允许操作
 * - deny：拒绝操作，附带原因
 * - modify：修改操作内容，附带修改后的输入
 * - continue：让 Agent 重新执行一轮（ReAct 循环），附带原因
 * - none：无决策（不干预）
 *
 * continue 决策用于 Actor 生命周期 hook（ActorPreStop / ActorPostStop），
 * 当 hook 返回 continue 时，Agent 不会停止，而是将 reason 注入到下一轮
 * 对话中继续执行。
 */
export type HookDecision =
  | { action: 'allow' }
  | { action: 'deny'; reason: string }
  | { action: 'modify'; modifiedInput: Record<string, unknown> }
  | { action: 'continue'; reason: string }
  | { action: 'none' }

/**
 * 简化的 Hook 决策（向后兼容）
 *
 * 用于不需要结构化决策的场景，仍支持字符串形式。
 */
export type HookDecisionSimple = 'allow' | 'deny' | 'modify' | 'continue' | 'none'

// ─── Hook 配置 ──────────────────────────────────────────────

/**
 * Command 类型 Hook 配置
 */
export interface HookCommandConfig {
  /** 要执行的 shell 命令脚本 */
  script: string
  /** 超时时间（毫秒），默认 30000 */
  timeout?: number
}

/**
 * Prompt 类型 Hook 配置
 */
export interface HookPromptConfig {
  /** LLM 评估提示词 */
  prompt: string
  /** 超时时间（毫秒），默认 60000 */
  timeout?: number
}

/**
 * HTTP 类型 Hook 配置
 */
export interface HookHttpConfig {
  /** HTTP POST 目标 URL */
  url: string
  /** 自定义请求头 */
  headers?: Record<string, string>
  /** 超时时间（毫秒），默认 30000 */
  timeout?: number
}

/**
 * Agent 类型 Hook 配置
 */
export interface HookAgentConfig {
  /** 验证型子 Agent 的执行指令 */
  instruction: string
  /** 超时时间（毫秒），默认 60000 */
  timeout?: number
}

/**
 * Hook 配置
 *
 * 定义单个 Hook 的完整配置，包括触发事件、类型、匹配规则和执行参数。
 */
export interface HookConfig {
  /** 生命周期事件 */
  event: HookEvent
  /** Hook 类型 */
  type: HookType
  /** 匹配的工具名称（可选，用于 PreToolUse/PostToolUse 事件过滤） */
  matcher?: string
  /** 执行模式，默认 'sync' */
  executionMode?: HookExecutionMode
  /** command 类型配置（type 为 'command' 时必填） */
  command?: HookCommandConfig
  /** prompt 类型配置（type 为 'prompt' 时必填） */
  prompt?: HookPromptConfig
  /** http 类型配置（type 为 'http' 时必填） */
  http?: HookHttpConfig
  /** agent 类型配置（type 为 'agent' 时必填） */
  agent?: HookAgentConfig
}

// ─── Hook 执行上下文 ────────────────────────────────────────

/**
 * Hook 执行上下文
 *
 * 在 Hook 触发时传递的上下文信息，包含当前事件、
 * 工具调用详情、用户消息、Agent 响应等。
 */
export interface HookExecutionContext {
  /** 触发事件 */
  event: HookEvent
  /** 工具名称（PreToolUse/PostToolUse 事件） */
  toolName?: string
  /** 工具输入参数（PreToolUse/PostToolUse 事件） */
  toolInput?: Record<string, unknown>
  /** 工具执行结果（PostToolUse 事件） */
  toolResult?: string
  /** 用户消息（UserPromptSubmit 事件） */
  userMessage?: string
  /** Agent 响应（AgentResponseComplete 事件） */
  agentResponse?: string
  /** 错误信息（ErrorOccurred 事件） */
  error?: string
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
}

// ─── Hook 执行结果 ──────────────────────────────────────────

/**
 * Hook 执行结果
 *
 * 单个 Hook 执行后返回的结果，包含决策、修改内容、耗时和错误信息。
 *
 * 注意：decision 字段使用 HookDecisionSimple（字符串类型），
 * HookExecutor.resultToDecision() 方法负责将其转换为结构化 HookDecision。
 */
export interface HookResult {
  /** 决策（字符串形式，向后兼容） */
  decision: HookDecisionSimple
  /** 修改后的内容（decision 为 'modify' 时） */
  modifiedContent?: string
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否超时 */
  timedOut: boolean
  /** 错误信息（执行失败时） */
  error?: string
}

// ─── Hook 执行日志 ──────────────────────────────────────────

/**
 * Hook 执行日志
 *
 * 记录每次 Hook 执行的详细信息，用于审计和调试。
 */
export interface HookExecutionLog {
  /** 触发的生命周期事件 */
  hookEvent: HookEvent
  /** Hook 类型 */
  hookType: HookType
  /** 执行决策（字符串形式，向后兼容） */
  decision: HookDecisionSimple
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否超时 */
  timedOut: boolean
  /** 错误信息 */
  error?: string
  /** 执行时间戳 */
  timestamp: number
}

// ─── hooks.json 配置文件 ────────────────────────────────────

/**
 * hooks.json 根结构
 *
 * 从项目根目录的 hooks.json 文件加载的配置格式。
 */
export interface HooksConfigFile {
  /** Hook 配置列表 */
  hooks: HookConfig[]
}

// ─── 安全不变式相关 ─────────────────────────────────────────

/**
 * 权限决策类型
 *
 * Permission Skill 返回的决策，与 Hook 决策合并时使用。
 */
export type PermissionDecision = 'allow' | 'deny' | 'confirm'

/**
 * 合并后的最终决策
 *
 * Hook 决策与 Permission 决策合并后的最终结果。
 * 安全不变式：deny > allow，Hook allow 不能绕过 settings.json 的 deny。
 */
export type MergedDecision = 'allow' | 'deny' | 'confirm'

/**
 * Hook 执行引擎配置
 */
export interface HookExecutorConfig {
  /** LLM 客户端（prompt/agent 类型需要） */
  llmClient?: unknown
  /** 默认 command 类型超时（毫秒），默认 30000 */
  defaultCommandTimeout?: number
  /** 默认 prompt 类型超时（毫秒），默认 60000 */
  defaultPromptTimeout?: number
  /** 默认 http 类型超时（毫秒），默认 30000 */
  defaultHttpTimeout?: number
  /** 默认 agent 类型超时（毫秒），默认 60000 */
  defaultAgentTimeout?: number
  /** settings.json 中的 deny 规则集合（安全不变式） */
  settingsDeny?: Set<string>
  /** P2-33 增强：实例级执行日志最大条数，默认 1000 */
  maxExecutionLogs?: number
}

// ─── Actor 生命周期 Hook ────────────────────────────────────

/**
 * Actor 生命周期 Hook 上下文
 *
 * 在 ActorPreStop / ActorPostStop / ActorPreStart 事件触发时
 * 传递的上下文信息，包含当前 Actor 的标识和状态。
 */
export interface ActorLifecycleContext {
  /** Actor 标识 */
  actorId: string
  /** Agent 类型 */
  agentType: string
  /** 会话 ID */
  sessionId: string
  /** 当前迭代次数 */
  iteration: number
  /** Agent 最终输出（ActorPreStop / ActorPostStop） */
  output?: string
  /** 错误信息 */
  error?: string
}

/**
 * Actor ReAct 循环配置
 *
 * 控制 Hook ReAct 循环的行为，防止无限循环。
 */
export interface ActorReActConfig {
  /** 最大 preStop continue 次数，默认 3 */
  maxPreReact?: number
  /** 最大 postStop continue 次数，默认 3 */
  maxPostReact?: number
}

// ─── Compact 生命周期 Hook ──────────────────────────────────

/**
 * PreCompact Hook 上下文
 *
 * 在压缩前触发，允许 hooks：
 * 1. 提供自定义指令（newCustomInstructions）注入到压缩后的上下文中
 * 2. 提供用户展示消息（displayMessage）通知用户即将压缩
 * 3. 通过 deny 决策阻止压缩（极端场景）
 */
export interface PreCompactContext {
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
  /** 当前 token 使用量 */
  currentTokens: number
  /** 最大 token 数 */
  maxTokens: number
  /** 使用率 (0-1) */
  usageRatio: number
  /** 是否为紧急压缩 */
  isEmergency: boolean
  /** 压缩原因描述 */
  reason: string
}

/**
 * PreCompact Hook 结果
 *
 * Hook 可以返回自定义指令和展示消息，
 * 这些信息会在压缩过程中被使用。
 */
export interface PreCompactHookResult {
  /** 决策 */
  decision: HookDecision
  /** 自定义指令（压缩后注入到上下文中） */
  newCustomInstructions?: string
  /** 用户展示消息（通知用户即将压缩） */
  displayMessage?: string
}

/**
 * PostCompact Hook 上下文
 *
 * 在压缩后触发，允许 hooks：
 * 1. 恢复 CLAUDE.md 和其他上下文
 * 2. 记录压缩统计信息
 * 3. 触发后续操作（如重新加载技能）
 */
export interface PostCompactContext {
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
  /** 压缩前的 token 数 */
  tokensBefore: number
  /** 压缩后的 token 数（估算） */
  tokensAfter: number
  /** 压缩比例 (0-1) */
  compactRatio: number
  /** 执行的压缩阶段列表 */
  compactedSections: string[]
  /** 是否为紧急压缩 */
  wasEmergency: boolean
  /** PreCompact hook 提供的自定义指令 */
  customInstructions?: string
}

/**
 * PostCompact Hook 结果
 *
 * Hook 可以返回需要恢复的上下文和后续操作指令。
 */
export interface PostCompactHookResult {
  /** 决策 */
  decision: HookDecision
  /** 需要恢复的上下文内容（如 CLAUDE.md 内容） */
  restoredContext?: string
  /** 后续操作指令 */
  followUpAction?: string
}