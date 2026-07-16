/**
 * SkillContext — Skill 执行时的上下文
 * 包含 Skill 做决策所需的所有信息
 */

import type { SkillId } from './skill.js'
import type { Message, ToolDefinition } from './message.js'

/**
 * 安全敏感参数键名列表
 *
 * 这些参数只能从 securityParams（系统框架注入）读取，
 * 禁止从 params（用户/业务参数）读取，防止权限绕过。
 */
export const SECURITY_PARAM_KEYS: readonly string[] = [
  'allowList',
  'denyList',
  'confirmList',
  'mode',
  'bypassPermissions',
  'autoApproveAll',
  'permissionRules',
  'permissionConfig',
  'hookRunMode',
] as const

/**
 * 安全敏感参数类型
 *
 * 与 SECURITY_PARAM_KEYS 对应的类型定义，
 * 仅由系统框架注入，不受用户/业务参数控制。
 */
export interface SecurityParams {
  /** 自动允许列表（系统框架注入，不受用户参数控制） */
  allowList?: string[]
  /** 拒绝列表（系统框架注入，不受用户参数控制） */
  denyList?: string[]
  /** 需确认列表（系统框架注入，不受用户参数控制） */
  confirmList?: string[]
  /** 权限模式（系统框架注入，不受用户参数控制） */
  mode?: string
  /** 是否绕过权限检查（系统框架注入，不受用户参数控制） */
  bypassPermissions?: boolean
  /** 是否自动批准所有操作（系统框架注入，不受用户参数控制） */
  autoApproveAll?: boolean
  /** 细粒度权限规则数组（系统框架注入，支持 permission + pattern 二维匹配） */
  permissionRules?: import('../skills/fine-grained-permission.js').PermissionRule[]
  /** 细粒度权限配置对象（系统框架注入，支持简单/细粒度/数组格式） */
  permissionConfig?: Record<string, unknown>
  /** Hook 运行模式（系统框架注入，不受用户参数控制；sandbox/local） */
  hookRunMode?: 'sandbox' | 'local'
}

/**
 * Skill 执行上下文
 *
 * 在每轮 Agent Loop 迭代顶部构建，传递给 Skill 的 execute 方法。
 * 包含 Skill 做决策所需的全部信息。
 */
export interface SkillContext {
  /** 当前对话的消息历史 */
  messages: Message[]

  /** 当前 token 使用情况 */
  tokenUsage: TokenUsage

  /** 模型配置 */
  modelConfig: ModelConfig

  /** 可用工具列表 */
  tools: ToolDefinition[]

  /** 工作目录 */
  workingDirectory: string

  /** 当前会话 ID */
  sessionId: string

  /** 当前迭代轮次 */
  turnIndex: number

  /** 执行日志收集器（Skill 执行过程中记录日志） */
  logger: ExecutionLogger

  /** 额外参数（不同 Skill 可能需要不同参数，仅限业务参数） */
  params: Record<string, unknown>

  /**
   * 安全敏感参数（系统框架注入，不受用户/业务参数控制）
   *
   * 包含权限列表、权限模式、bypassPermissions、autoApproveAll 等
   * 安全敏感配置，只能由系统框架设置，防止通过 params 绕过权限。
   */
  securityParams?: SecurityParams
}

/**
 * SkillResult — Skill 执行后的输出
 *
 * 每个 Skill 执行后返回此结构，包含执行状态、输出数据、耗时等信息。
 */
export interface SkillResult {
  /** Skill ID */
  skillId: SkillId

  /** 执行是否成功 */
  success: boolean

  /** 输出数据（具体内容取决于 Skill 类型） */
  output: unknown

  /** 执行耗时（毫秒） */
  duration: number

  /** token 消耗（如果有 LLM 调用） */
  tokenCost?: TokenUsage

  /** 执行过程中的错误（如果有） */
  error?: SkillError

  /** P0-25: 降级标记，表示 Skill 是在降级模式下使用的 */
  degraded?: boolean

  /**
   * 输出是否有意义
   *
   * 可选标记，默认 undefined（视为 true）。
   * 当 Skill 执行成功但输出无实质内容时（如上下文未超阈值时
   * 压缩 Skill 不执行实际压缩），设为 false。
   *
   * Agent Loop 在 meaningful === false 时跳过事件记录，
   * 减少无操作事件的产生。
   *
   * 注意：仅当 success === true 时此标记才有意义。
   * 失败的 Skill 执行总是会被记录。
   */
  meaningful?: boolean
}

/**
 * TokenUsage — token 使用情况
 *
 * 跟踪 prompt 和 completion 的 token 消耗，
 * 包括缓存读写 token（如果模型支持）。
 */
export interface TokenUsage {
  /** 输入 token 数 */
  promptTokens: number
  /** 输出 token 数 */
  completionTokens: number
  /** 总 token 数 */
  totalTokens: number
  /** 缓存读取 token 数 */
  cacheReadTokens?: number
  /** 缓存写入 token 数 */
  cacheWriteTokens?: number
  /** 缓存命中的 Token 数（DeepSeek/OpenAI 前缀缓存） */
  cacheHitTokens?: number
  /** 缓存未命中的 Token 数 */
  cacheMissTokens?: number
  /** 推理 Token 数（DeepSeek 思考模式） */
  reasoningTokens?: number
}

/**
 * ModelConfig — 模型配置
 *
 * 描述当前使用的 LLM 模型及其参数。
 */
export interface ModelConfig {
  /** 模型标识 */
  model: string
  /** 最大输出 token 数 */
  maxTokens: number
  /** 采样温度 */
  temperature?: number
  /** Top-P 采样参数 */
  topP?: number
}

/**
 * SkillError — Skill 执行错误
 *
 * 包含错误码、消息和可恢复性标志。
 * recoverable 决定是否进入错误恢复流程。
 */
export interface SkillError {
  /** 错误码 */
  code: string
  /** 错误消息 */
  message: string
  /** 是否可恢复（决定是否进入错误恢复流程） */
  recoverable: boolean
  /** 额外详情 */
  details?: unknown
}

/**
 * ExecutionLogger — 执行日志收集器
 *
 * Skill 执行过程中记录事件，供后续反馈收集和归因分析使用。
 */
export interface ExecutionLogger {
  /** 记录一个执行事件 */
  log(event: ExecutionEvent): void
  /** 获取所有已记录的事件 */
  getEvents(): ExecutionEvent[]
}

/**
 * ExecutionEvent — 执行事件
 *
 * 记录 Skill 执行过程中的关键事件，
 * 是反馈收集和归因分析的基础数据。
 */
export interface ExecutionEvent {
  /** 事件时间戳 */
  timestamp: number
  /** 关联的 Skill ID */
  skillId: SkillId
  /** 事件类型 */
  eventType: string
  /** 事件输入 */
  input?: unknown
  /** 事件输出 */
  output?: unknown
  /** 事件耗时（毫秒） */
  duration?: number
}