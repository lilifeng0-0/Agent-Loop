/**
 * 消息工具函数
 *
 * 提供消息处理相关的共享工具函数，
 * 消除 context-compactor 和 session-resume 中的重复代码。
 *
 * @module engine/utils/message-utils
 */

import type { Message } from '../../types/message.js'

/**
 * 将消息列表按"轮"分组
 *
 * 一轮从 user 消息开始，到下一个 user 消息之前的所有消息。
 * system 消息不计为轮的开始。
 *
 * @param messages - 消息列表
 * @returns 轮列表，每轮包含一组连续的消息
 */
export function groupByTurns(messages: Message[]): Message[][] {
  const turns: Message[][] = []
  let currentTurn: Message[] = []

  for (const message of messages) {
    // user 消息开始新的一轮（第一轮除外）
    if (message.role === 'user' && currentTurn.length > 0) {
      turns.push(currentTurn)
      currentTurn = []
    }
    currentTurn.push(message)
  }

  // 最后一轮
  if (currentTurn.length > 0) {
    turns.push(currentTurn)
  }

  return turns
}