/**
 * Message — 消息类型
 *
 * 参考 Claude Code 和 OpenCode 的消息模型，
 * 支持文本、工具调用、工具结果和思考内容。
 */

import type { TokenUsage } from './context.js'

/** 消息角色 */
export type MessageRole = 'user' | 'assistant' | 'system'

/**
 * 消息
 *
 * 对话中的单条消息，包含角色和内容块列表。
 * 一条消息可以包含多种类型的内容块。
 *
 * P1-9 修复：新增 nonCompressible 标记，
 * 标记为不可压缩的消息在压缩/裁剪时会被保留，
 * 确保系统提示、权限策略、安全规则等关键上下文不被丢失。
 */
export interface Message {
  /** 消息角色 */
  role: MessageRole
  /** 消息内容块 */
  content: MessageContent[]
  /** 消息时间戳 */
  timestamp?: number
  /** token 使用情况 */
  usage?: TokenUsage
  /** 停止原因 */
  stopReason?: string
  /**
   * P1-9 修复：不可压缩标记
   *
   * 标记为 true 的消息在压缩/裁剪时会被保留，
   * 不会被 snip/micro-compact/auto-compact 等策略丢弃。
   *
   * 适用场景：
   * - 系统提示（包含 Agent 角色定义和行为规则）
   * - 权限策略（包含安全规则和 deny list 定义）
   * - 安全规则（包含操作限制和合规要求）
   * - CLAUDE.md / DESIGN.md 等项目级上下文
   */
  nonCompressible?: boolean
}

/**
 * 消息内容块
 *
 * 一条消息可包含多种类型的内容：
 * - 文本内容
 * - 工具调用
 * - 工具结果
 * - 思考内容
 * - 图片内容
 */
export type MessageContent =
  | TextContent
  | ToolUseContent
  | ToolResultContent
  | ThinkingContent
  | ImageContent

/**
 * 文本内容
 *
 * 普通的文本消息内容。
 */
export interface TextContent {
  /** 内容类型 */
  type: 'text'
  /** 文本内容 */
  text: string
}

/**
 * 工具调用内容
 *
 * Assistant 发起的工具调用请求。
 */
export interface ToolUseContent {
  /** 内容类型 */
  type: 'tool_use'
  /** 工具调用 ID */
  id: string
  /** 工具名称 */
  name: string
  /** 工具输入参数 */
  input: Record<string, unknown>
}

/**
 * 工具结果内容
 *
 * 工具执行后返回的结果。
 */
export interface ToolResultContent {
  /** 内容类型 */
  type: 'tool_result'
  /** 对应的工具调用 ID */
  toolUseId: string
  /** 工具执行结果 */
  content: string
  /** 是否为错误结果 */
  isError?: boolean
}

/**
 * 思考内容
 *
 * 模型的内部思考过程（如 extended thinking）。
 */
export interface ThinkingContent {
  /** 内容类型 */
  type: 'thinking'
  /** 思考内容 */
  text: string
}

/**
 * 图片内容
 *
 * 消息中嵌入的图片，支持 URL 或 base64 数据源。
 * 用于 C17 按 block 类型差异化 Token 估算。
 */
export interface ImageContent {
  /** 内容类型 */
  type: 'image'
  /** 图片宽度（像素） */
  width?: number
  /** 图片高度（像素） */
  height?: number
  /** 图片数据源 */
  source: {
    /** 数据源类型 */
    type: 'url' | 'base64'
    /** URL 地址或 base64 编码数据 */
    data: string
    /** 媒体类型（如 image/png） */
    mediaType?: string
  }
}

/**
 * 工具定义
 *
 * 描述一个可用工具的名称、描述和输入 schema。
 */
export interface ToolDefinition {
  /** 工具名称 */
  name: string
  /** 工具描述 */
  description: string
  /** 工具输入 JSON Schema */
  inputSchema: Record<string, unknown>
}