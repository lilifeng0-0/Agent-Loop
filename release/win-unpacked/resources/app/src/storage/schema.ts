/**
 * Schema 定义 — Session/Message/Part 表结构
 *
 * 定义 SQLite 持久化层的行类型接口。
 * 与 migrations.ts 中的 DDL 保持一致。
 *
 * @module storage/schema
 */

// ─── Session ────────────────────────────────────────────────────────────────

/** 消息角色类型 */
export type MessageRole = 'user' | 'assistant'

/** Part 类型枚举 */
export type PartType = 'text' | 'reasoning' | 'tool' | 'file' | 'agent'

/** 消息完成原因 */
export type FinishReason = 'stop' | 'length' | 'tool-calls' | 'cancelled'

/**
 * Session 行类型
 *
 * 对应 SQLite session 表的一行记录。
 * 主键为 id，记录会话的元信息与统计。
 */
export interface SessionRow {
  /** 主键（UUID） */
  id: string
  /** 会话标题 */
  title: string
  /** 创建时间 (unix ms) */
  created: number
  /** 更新时间 (unix ms) */
  updated: number
  /** 使用的模型 */
  model?: string
  /** LLM provider */
  provider?: string
  /** 总费用 */
  cost?: number
  /** 输入 token 数 */
  tokensInput?: number
  /** 输出 token 数 */
  tokensOutput?: number
}

/**
 * Message 行类型
 *
 * 对应 SQLite message 表的一行记录。
 * 通过 sessionId 外键关联到 Session。
 */
export interface MessageRow {
  /** 主键（UUID） */
  id: string
  /** 外键 → Session.id */
  sessionId: string
  /** 消息角色 */
  role: MessageRole
  /** Agent 类型 */
  agent?: string
  /** 使用的模型 */
  model?: string
  /** 创建时间 (unix ms) */
  created: number
  /** 父消息 ID（用于分支对话） */
  parentId?: string
  /** 本条费用 */
  cost?: number
  /** 输入 token 数 */
  tokensInput?: number
  /** 输出 token 数 */
  tokensOutput?: number
  /** 完成原因 */
  finishReason?: FinishReason
}

/**
 * Part 行类型
 *
 * 对应 SQLite part 表的一行记录。
 * 通过 messageId 外键关联到 Message。
 * sortKey 保证同一消息内的顺序。
 */
export interface PartRow {
  /** 主键（UUID） */
  id: string
  /** 外键 → Message.id */
  messageId: string
  /** Part 类型 */
  type: string
  /** 排序键（同一消息内的顺序） */
  sortKey: number
  /** 文本内容 */
  text?: string
  /** 工具名称（type=tool 时） */
  toolName?: string
  /** 工具调用 ID */
  toolCallId?: string
  /** 工具输入 JSON */
  toolInput?: string
  /** 工具输出 JSON */
  toolOutput?: string
  /** 自由格式 JSON 元数据 */
  metadata?: string
}

/**
 * Session 统计信息
 *
 * 由 SqliteStore.getSessionStats() 返回。
 */
export interface SessionStats {
  /** 消息数量 */
  messageCount: number
  /** 总费用 */
  totalCost: number
  /** 总 token 数（输入 + 输出） */
  totalTokens: number
}

/**
 * FTS5 搜索结果行
 *
 * 由 SqliteStore.searchMessages() 返回。
 */
export interface SearchResultRow {
  /** 匹配的 part rowid */
  rowid: number
  /** 匹配的内容片段 */
  content: string
  /** 消息角色 */
  role: string
  /** 所属会话 ID */
  session_id: string
  /** 相关度分数（BM25，越小越相关） */
  rank: number
}