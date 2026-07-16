/**
 * MCP 类型定义
 *
 * 定义 MCP 子系统的所有核心 TypeScript 类型，
 * 包括传输方式、服务器配置、连接状态、工具定义、资源、Prompt 模板等。
 * 这些类型是 MCP 子系统所有模块的基础依赖。
 *
 * @module mcp/types
 */

// ─── 传输方式 ─────────────────────────────────────────────

/** MCP 传输方式 */
export type MCPTransportType = 'stdio' | 'sse' | 'streamable-http'

// ─── 服务器配置 ─────────────────────────────────────────────

/**
 * MCP 服务器配置
 *
 * 定义连接 MCP 服务器所需的全部参数，
 * 支持 stdio 和 SSE 两种传输方式。
 */
export interface MCPServerConfig {
  /**
   * 服务器唯一标识
   *
   * 不可包含双下划线 `__`，因为双下划线用于工具命名空间前缀分隔符
   * （格式：mcp__{serverName}__{toolName}）。
   */
  serverName: string
  /** 传输方式 */
  transportType: MCPTransportType
  /** SSE / streamable-http 模式端点 URL（transportType 为 sse 或 streamable-http 时必填） */
  endpoint?: string
  /** stdio 模式启动命令（transportType 为 stdio 时必填） */
  command?: string
  /** stdio 模式命令参数 */
  args?: string[]
  /** 环境变量 */
  env?: Record<string, string>
  /** SSE 模式请求头 */
  headers?: Record<string, string>
  /**
   * 是否需要用户批准后才能连接
   *
   * 默认为 true，首次连接前需用户确认。
   * 当命令被检测为可疑时，此字段会被强制设为 true。
   */
  requiresApproval?: boolean
  /**
   * 内部标记：命令是否可疑（解释器 + 内联执行标志）
   *
   * 由 config-loader 自动设置，用于审批信息展示。
   * 不应在外部配置文件中手动设置。
   */
  _isSuspicious?: boolean
}

// ─── 安全相关 ─────────────────────────────────────────────

/** MCP 服务器审批状态 */
export type MCPServerApprovalStatus = 'pending' | 'approved' | 'rejected'

/**
 * MCP 服务器审批信息
 *
 * 记录待审批服务器的配置和状态，
 * 用于首次连接确认机制。
 */
export interface MCPServerApprovalInfo {
  /** 服务器名称 */
  serverName: string
  /** 服务器配置 */
  config: MCPServerConfig
  /** 审批状态 */
  status: MCPServerApprovalStatus
  /** 是否为可疑命令（解释器 + 内联执行标志） */
  isSuspicious: boolean
  /** 创建时间戳（毫秒） */
  createdAt: number
}

// ─── 连接状态 ─────────────────────────────────────────────

/** MCP 服务器连接状态 */
export type MCPConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error' | 'needs_auth'

/**
 * MCP 服务器运行时信息
 *
 * 描述单个 MCP 服务器的当前状态和能力概要。
 */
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
  /** 上次成功连接的时间戳（毫秒），未连接过则为 null */
  lastConnectedAt: number | null
  /** 当前重试次数 */
  retryCount: number
}

/**
 * MCP 服务器运行时状态
 *
 * 包含服务器运行时的详细状态信息，如错误信息等。
 */
export interface MCPServerRuntimeState {
  /** 服务器名称 */
  serverName: string
  /** 连接状态 */
  status: MCPConnectionStatus
  /** 错误信息（仅在 status 为 error 时有值） */
  error: string | null
  /** 上次状态变更时间戳（毫秒） */
  lastStatusChangeAt: number
}

// ─── 工具定义 ─────────────────────────────────────────────

/**
 * MCP 工具定义
 *
 * 从 MCP Server 发现的工具描述，
 * 包含工具名称、描述和输入 Schema。
 */
export interface MCPToolDef {
  /** 工具名称（MCP Server 端定义的原始名称） */
  name: string
  /** 工具描述 */
  description: string
  /** 工具输入 JSON Schema */
  inputSchema: Record<string, unknown>
}

/**
 * MCP 工具调用请求
 *
 * 调用 MCP 工具时的请求参数。
 */
export interface MCPToolCallRequest {
  /** 服务器名称 */
  serverName: string
  /** 工具名称（MCP Server 端的原始名称，不含前缀） */
  toolName: string
  /** 工具调用参数 */
  arguments: Record<string, unknown>
}

/**
 * MCP 工具调用响应
 *
 * MCP 工具调用后的返回结果。
 */
export interface MCPToolCallResponse {
  /** 是否成功 */
  success: boolean
  /** 输出内容（文本形式） */
  output: string
  /** 是否为错误结果 */
  isError: boolean
  /** 执行耗时（毫秒） */
  duration: number
}

// ─── 资源 ─────────────────────────────────────────────

/**
 * MCP 资源
 *
 * MCP Server 提供的可读资源描述。
 */
export interface MCPResource {
  /** 资源 URI */
  uri: string
  /** 资源名称 */
  name: string
  /** 资源描述 */
  description?: string
  /** 资源 MIME 类型 */
  mimeType?: string
}

/**
 * MCP 资源读取请求
 *
 * 读取 MCP 资源时的请求参数。
 */
export interface MCPResourceReadRequest {
  /** 服务器名称 */
  serverName: string
  /** 资源 URI */
  uri: string
}

/**
 * MCP 资源内容
 *
 * 从 MCP Server 读取的资源内容。
 */
export interface MCPResourceContent {
  /** 资源 URI */
  uri: string
  /** 文本内容（文本资源） */
  text?: string
  /** 二进制内容 Base64 编码（二进制资源） */
  blob?: string
  /** MIME 类型 */
  mimeType?: string
}

// ─── Prompt 模板 ─────────────────────────────────────────────

/**
 * MCP Prompt 模板
 *
 * MCP Server 提供的 Prompt 模板描述。
 */
export interface MCPPromptTemplate {
  /** 模板名称 */
  name: string
  /** 模板描述 */
  description?: string
  /** 模板参数定义 */
  arguments?: Array<{
    /** 参数名称 */
    name: string
    /** 参数描述 */
    description?: string
    /** 是否必填 */
    required?: boolean
  }>
}

/**
 * MCP Prompt 获取请求
 *
 * 获取 MCP Prompt 模板内容时的请求参数。
 */
export interface MCPPromptGetRequest {
  /** 服务器名称 */
  serverName: string
  /** 模板名称 */
  name: string
  /** 模板参数值 */
  arguments?: Record<string, string>
}

/**
 * MCP Prompt 消息
 *
 * Prompt 模板返回的单条消息。
 */
export interface MCPPromptMessage {
  /** 消息角色 */
  role: 'user' | 'assistant'
  /** 消息内容文本 */
  content: string
}

// ─── 连接配置 ─────────────────────────────────────────────

/**
 * MCP 连接配置
 *
 * MCPConnection 抽象基类使用的连接参数。
 */
export interface MCPConnectionConfig {
  /** 服务器名称 */
  serverName: string
  /** 传输方式 */
  transportType: MCPTransportType
  /** 连接超时（毫秒），默认 5000 */
  connectTimeout: number
  /** 最大重试次数，默认 3 */
  maxRetries: number
  /** 重试间隔（毫秒），默认 5000 */
  retryInterval: number
  /** 最大重连次数（断线后自动重连），默认 10，设为 0 禁用自动重连 */
  maxReconnectAttempts?: number
  /** 重连最大间隔（毫秒），默认 60000，指数退避上限 */
  maxReconnectInterval?: number
  /** OAuth 2.0 配置（可选，远程 MCP 服务器需要认证时使用） */
  oauth?: MCPOAuthConfig
}

/**
 * MCP OAuth 2.0 配置
 *
 * 用于连接需要 OAuth 认证的远程 MCP 服务器。
 */
export interface MCPOAuthConfig {
  /** 授权端点 URL */
  authorizationUrl: string
  /** Token 端点 URL */
  tokenUrl: string
  /** Client ID（可选，支持动态注册时可不提供） */
  clientId?: string
  /** Client Secret（可选，用于 confidential clients） */
  clientSecret?: string
  /** 重定向 URI（默认 http://127.0.0.1:19876/mcp/oauth/callback） */
  redirectUri?: string
  /** 请求的 scope */
  scope?: string
  /** 动态注册端点（可选，支持 RFC 7591） */
  registrationUrl?: string
}

/**
 * MCP 客户端管理器配置
 *
 * MCPClientManager 初始化时使用的配置。
 */
export interface MCPClientManagerConfig {
  /** MCP 服务器配置列表 */
  servers: MCPServerConfig[]
  /** 连接超时（毫秒），默认 5000 */
  connectTimeout?: number
  /** 最大重试次数，默认 3 */
  maxRetries?: number
  /** 重试间隔（毫秒），默认 5000 */
  retryInterval?: number
  /** 服务器状态变更回调 */
  onStatusChange?: (info: MCPServerInfo) => void
}

// ─── 工具发现 ─────────────────────────────────────────────

/**
 * MCP 工具发现结果
 *
 * 单个 MCP 服务器的工具发现结果。
 */
export interface MCPToolDiscoveryResult {
  /** 服务器名称 */
  serverName: string
  /** 发现的工具列表 */
  tools: MCPToolDef[]
  /** 跳过的工具及原因 */
  skippedTools: Array<{
    /** 工具名称 */
    name: string
    /** 跳过原因 */
    reason: string
  }>
  /** 发现耗时（毫秒） */
  duration: number
}

// ─── 默认值常量 ─────────────────────────────────────────────

/** 默认连接超时（毫秒） */
import { getConfig } from '../config/loader.js'

/**
 * P2-15 修复：将模块顶层调用 getConfig() 改为惰性初始化
 *
 * 原实现在模块顶层直接调用 getConfig()，当 types.ts 被纯类型消费者
 * （仅导入类型定义的模块）导入时，会触发不必要的配置加载和副作用。
 * 改为惰性初始化：首次访问常量时才调用 getConfig()，避免模块加载时的副作用。
 */
let _mcpConfig: ReturnType<typeof getConfig>['mcp'] | null = null

function getMcpConfig(): ReturnType<typeof getConfig>['mcp'] {
  if (!_mcpConfig) {
    _mcpConfig = getConfig().mcp
  }
  return _mcpConfig
}

/** 默认连接超时（毫秒），惰性初始化 */
export function getDefaultConnectTimeout(): number {
  return getMcpConfig().connectTimeout
}

/** 默认最大重试次数，惰性初始化 */
export function getDefaultMaxRetries(): number {
  return getMcpConfig().maxRetries
}

/** 默认重试间隔（毫秒），惰性初始化 */
export function getDefaultRetryInterval(): number {
  return getMcpConfig().retryInterval
}

/** MCP 工具命名空间前缀格式 */
export const MCP_TOOL_PREFIX = 'mcp__'

/** 工具描述最大长度（超过则截断），防止 Prompt 注入，惰性初始化 */
export function getToolDescriptionMaxLength(): number {
  return getMcpConfig().toolDescriptionMaxLength
}

/**
 * 向后兼容的常量导出（惰性求值）
 *
 * 使用 getter 属性实现惰性初始化，保持原有的常量引用语义，
 * 但仅在首次访问时才调用 getConfig()。
 */
export const DEFAULT_CONNECT_TIMEOUT = getMcpConfig().connectTimeout
export const DEFAULT_MAX_RETRIES = getMcpConfig().maxRetries
export const DEFAULT_RETRY_INTERVAL = getMcpConfig().retryInterval
export const MCP_TOOL_DESCRIPTION_MAX_LENGTH = getMcpConfig().toolDescriptionMaxLength

// ─── Elicitation（交互式确认请求） ─────────────────────────────────────

/**
 * Elicitation 请求模式
 *
 * - form：表单输入模式，MCP 服务器请求用户填写表单字段
 * - url：URL 跳转确认模式，MCP 服务器请求用户在浏览器中确认操作
 */
export type ElicitRequestMode = 'form' | 'url'

/**
 * Elicitation 请求中的表单字段定义
 */
export interface ElicitFormField {
  /** 字段名称 */
  name: string
  /** 字段类型 */
  type: 'text' | 'password' | 'number' | 'boolean' | 'select'
  /** 字段标签（人类可读） */
  label: string
  /** 是否必填 */
  required: boolean
  /** 默认值 */
  defaultValue?: string | number | boolean
  /** 选项列表（type 为 select 时使用） */
  options?: Array<{ label: string; value: string }>
  /** 字段描述 */
  description?: string
}

/**
 * MCP Elicitation 请求
 *
 * MCP 服务器发起的交互式确认请求，
 * 支持表单输入和 URL 跳转确认两种模式。
 */
export interface ElicitRequest {
  /** 请求唯一标识 */
  id: string
  /** 发起请求的服务器名称 */
  serverName: string
  /** 请求模式 */
  mode: ElicitRequestMode
  /** 请求标题 */
  title: string
  /** 请求描述 */
  description?: string
  /** 表单字段列表（mode 为 form 时使用） */
  fields?: ElicitFormField[]
  /** 确认 URL（mode 为 url 时使用） */
  url?: string
  /** 请求超时（毫秒），默认 60000 */
  timeout?: number
  /** 请求创建时间戳（毫秒） */
  createdAt: number
}

/**
 * MCP Elicitation 响应
 *
 * 用户对 Elicitation 请求的响应结果。
 */
export interface ElicitResult {
  /** 对应的请求 ID */
  requestId: string
  /** 用户操作：approve（批准）/ decline（拒绝）/ cancel（取消） */
  action: 'approve' | 'decline' | 'cancel'
  /** 表单输入值（action 为 approve 且 mode 为 form 时） */
  formValues?: Record<string, string | number | boolean>
  /** URL 确认结果（action 为 approve 且 mode 为 url 时） */
  urlConfirmed?: boolean
  /** 用户备注 */
  comment?: string
}

/**
 * Elicitation 队列条目
 *
 * 等待用户响应的 Elicitation 请求及其回调。
 */
export interface ElicitQueueEntry {
  /** Elicitation 请求 */
  request: ElicitRequest
  /** 解析回调 — 用户响应后调用以传递结果 */
  resolve: (result: ElicitResult) => void
  /** 拒绝回调 — 请求超时或被取消时调用 */
  reject: (error: Error) => void
  /** 超时定时器 */
  timeoutTimer: ReturnType<typeof setTimeout> | null
}