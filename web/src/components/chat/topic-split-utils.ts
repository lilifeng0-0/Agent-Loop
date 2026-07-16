/**
 * 话题分离工具函数
 *
 * 根据 TopicSplitResult 创建新 ChatSession 对象，
 * 包含消息归属筛选逻辑。
 *
 * @module components/chat/topic-split-utils
 */

import type { ChatMessage, TopicSplitResult } from '../../types'

/** ChatSession 类型（与 ChatPanel.tsx 中定义一致） */
interface ChatSession {
  id: string
  label: string
  messages: ChatMessage[]
  isTopicSplit?: boolean
  splitFromSessionId?: string
}

/**
 * 根据 TopicSplitResult 创建新的 ChatSession 列表
 *
 * @param result - 话题分离结果
 * @param messages - 原始消息列表
 * @param sourceSessionId - 来源会话 ID
 * @returns 新创建的 ChatSession 列表
 */
export function createSessionsFromTopicSplit(
  result: TopicSplitResult,
  messages: ChatMessage[],
  sourceSessionId: string,
): ChatSession[] {
  const newSessions: ChatSession[] = []

  for (let i = 0; i < result.topics.length; i++) {
    const topic = result.topics[i]!

    // 按 messageIds 筛选消息
    const topicMessages = messages.filter((m) => topic.messageIds.includes(m.id))

    newSessions.push({
      id: `session-split-${Date.now()}-${i}`,
      label: `🔀 ${topic.topicName}`,
      messages: topicMessages,
      isTopicSplit: true,
      splitFromSessionId: sourceSessionId,
    })
  }

  return newSessions
}

/**
 * 计算消息列表的总轮次数
 *
 * @param messages - 消息列表
 * @returns 总轮次数
 */
export function computeTotalRounds(messages: ChatMessage[]): number {
  let roundCount = 0
  for (const msg of messages) {
    if (msg.role === 'user' && !msg.isCompressionSummary) {
      roundCount++
    }
  }
  return roundCount
}