/**
 * Chat 相关类型定义
 *
 * 话题分离请求、撤销请求等 Chat 交互功能的类型。
 *
 * @module types/chat
 */

/** 话题分离请求 */
export interface TopicSplitRequest {
  /** 会话 ID */
  sessionId: string
  /** 消息列表（前端发送，避免后端查询） */
  messages: Array<{ id: string; role: string; content: string }>
}

/** 撤销请求 */
export interface UndoRequest {
  /** 会话 ID */
  sessionId: string
  /** 撤销到的目标轮次（1-based，撤销第 N 轮时传入 N） */
  targetRound: number
  /** 被撤销的消息 ID 列表 */
  removedMessageIds: string[]
}