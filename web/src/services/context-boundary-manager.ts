/**
 * 上下文边界管理器
 *
 * 维护「有效上下文」与「本地存档」的边界，实现累积排除式压缩策略。
 *
 * 核心不变量：
 * 1. messages 中最多1条 isCompressionSummary=true 的消息
 * 2. 该消息若存在，必在 messages[0]
 * 3. 该消息之前的所有内容已在 IndexedDB 存档，不再参与 LLM 交互
 *
 * 压缩流程：
 * - 双阈值检测（轮次 / 字符数）触发压缩
 * - 将有效上下文中的历史部分存档，替换为摘要消息
 * - 摘要消息始终位于有效上下文最前方
 */

import type { ChatMessage, CompressionBoundary, CompressionResult } from '../types'

/**
 * 上下文边界管理器
 *
 * 提供静态方法管理消息列表中的有效上下文边界，
 * 确保压缩摘要与存档消息的一致性。
 */
export class ContextBoundaryManager {

  /**
   * 获取当前有效上下文的范围
   *
   * 从消息列表中找到摘要消息的位置，摘要及之后的消息为有效上下文。
   * 如果没有摘要消息，全部为有效上下文。
   *
   * @param messages - 完整消息列表
   * @returns 有效上下文的起止索引（闭区间）
   */
  static getEffectiveRange(messages: ChatMessage[]): { start: number; end: number } {
    if (messages.length === 0) {
      return { start: 0, end: -1 }
    }

    const summaryIndex = messages.findIndex((msg) => msg.isCompressionSummary === true)

    // 摘要消息及之后的消息为有效上下文
    if (summaryIndex >= 0) {
      return { start: summaryIndex, end: messages.length - 1 }
    }

    // 没有摘要消息，全部为有效上下文
    return { start: 0, end: messages.length - 1 }
  }

  /**
   * 获取有效上下文消息（排除已存档部分）
   *
   * 根据有效上下文范围截取消息列表，返回参与 LLM 交互的消息子集。
   *
   * @param messages - 完整消息列表
   * @returns 有效上下文消息数组
   */
  static getEffectiveMessages(messages: ChatMessage[]): ChatMessage[] {
    const { start, end } = ContextBoundaryManager.getEffectiveRange(messages)

    if (start > end) {
      return []
    }

    return messages.slice(start, end + 1)
  }

  /**
   * 检查是否需要压缩
   *
   * 双阈值检测：
   * - 轮次阈值：有效上下文中的 user 消息数 >= roundThreshold
   * - 字符数阈值：有效上下文的总字符数 >= charThreshold
   *
   * 任一条件满足即返回 true。
   *
   * @param messages - 完整消息列表
   * @param roundThreshold - 轮次阈值（默认 20）
   * @param charThreshold - 字符数阈值（默认 100000）
   * @returns 是否需要执行压缩
   */
  static shouldCompress(
    messages: ChatMessage[],
    roundThreshold: number = 20,
    charThreshold: number = 100000,
  ): boolean {
    // 消息列表为空时不需要压缩
    if (messages.length === 0) {
      return false
    }

    const stats = ContextBoundaryManager.getEffectiveStats(messages)

    return stats.userMessageCount >= roundThreshold || stats.totalChars >= charThreshold
  }

  /**
   * 执行压缩：将有效上下文中的历史部分存档，替换为摘要
   *
   * 流程：
   * 1. 识别当前摘要（如果存在），记录 replacedSummary
   * 2. 从非摘要消息中，保留最近 tailKeepCount 轮，其余为 toArchive
   * 3. 构建新摘要消息（isCompressionSummary=true, compressionBoundary 填充）
   * 4. 返回：新消息列表 + 被存档的消息 + 被替代的旧摘要文本
   *
   * @param messages - 完整消息列表
   * @param tailKeepCount - 保留最近几轮对话
   * @param summary - 压缩生成的摘要文本
   * @param compressionResult - 压缩操作结果
   * @returns 新消息列表、被存档的消息、被替代的旧摘要文本
   */
  static applyCompression(
    messages: ChatMessage[],
    tailKeepCount: number,
    summary: string,
    compressionResult: CompressionResult,
  ): {
    newMessages: ChatMessage[]
    archivedMessages: ChatMessage[]
    replacedSummary: string | null
  } {
    // 步骤 1：找到现有摘要消息，提取 replacedSummary
    let replacedSummary: string | null = null
    const nonSummaryMessages: ChatMessage[] = []

    for (const msg of messages) {
      if (msg.isCompressionSummary === true) {
        replacedSummary = msg.content
      } else {
        nonSummaryMessages.push(msg)
      }
    }

    // 步骤 2：从非摘要消息中，从后往前找 tailKeepCount 个 user 消息的位置作为分割点
    const splitIndex = ContextBoundaryManager.findTailSplitIndex(nonSummaryMessages, tailKeepCount)

    // 消息数不足 tailKeepCount 时，不存档任何消息
    if (splitIndex <= 0) {
      return {
        newMessages: [...messages],
        archivedMessages: [],
        replacedSummary: null,
      }
    }

    // 步骤 3：分割消息
    const toArchive = nonSummaryMessages.slice(0, splitIndex)
    const toKeep = nonSummaryMessages.slice(splitIndex)

    // 步骤 4：构建新摘要消息
    const summaryMessage: ChatMessage = {
      id: `msg-summary-${compressionResult.batchId}`,
      role: 'system',
      content: `[对话摘要] ${summary}`,
      timestamp: Date.now(),
      isCompressionSummary: true,
      compressionBoundary: {
        batchId: compressionResult.batchId,
        compressedAt: Date.now(),
        archivedCount: compressionResult.compactedCount,
        archivedTokens: compressionResult.tokensBefore,
      },
    }

    // 步骤 5：新消息列表 = 摘要 + 保留的消息
    const newMessages: ChatMessage[] = [summaryMessage, ...toKeep]

    return {
      newMessages,
      archivedMessages: toArchive,
      replacedSummary,
    }
  }

  /**
   * 计算有效上下文的统计信息
   *
   * @param messages - 完整消息列表
   * @returns user 消息数、总字符数、总消息数
   */
  static getEffectiveStats(messages: ChatMessage[]): {
    userMessageCount: number
    totalChars: number
    totalMessages: number
  } {
    const effectiveMessages = ContextBoundaryManager.getEffectiveMessages(messages)

    let userMessageCount = 0
    let totalChars = 0

    for (const msg of effectiveMessages) {
      if (msg.role === 'user') {
        userMessageCount++
      }
      totalChars += msg.content.length
    }

    return {
      userMessageCount,
      totalChars,
      totalMessages: effectiveMessages.length,
    }
  }

  /**
   * 验证消息列表的不变量
   *
   * 用于调试和测试，检查以下规则：
   * - 最多1条 isCompressionSummary 消息
   * - 摘要消息在列表最前方
   * - 摘要之前无其他消息
   *
   * @param messages - 完整消息列表
   * @returns 验证结果，包含是否有效和错误信息列表
   */
  static validateInvariant(messages: ChatMessage[]): { valid: boolean; errors: string[] } {
    const errors: string[] = []

    // 收集所有摘要消息的索引
    const summaryIndices: number[] = []
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!
      if (msg.isCompressionSummary === true) {
        summaryIndices.push(i)
      }
    }

    // 检查：最多1条摘要消息
    if (summaryIndices.length > 1) {
      errors.push(
        `不变量违反：存在 ${summaryIndices.length} 条摘要消息（最多允许 1 条），` +
        `索引位置：${summaryIndices.join(', ')}`
      )
    }

    // 检查：摘要消息必须在列表最前方（索引 0）
    if (summaryIndices.length === 1 && summaryIndices[0] !== 0) {
      errors.push(
        `不变量违反：摘要消息不在列表最前方，当前索引为 ${summaryIndices[0]}（期望 0）`
      )
    }

    return {
      valid: errors.length === 0,
      errors,
    }
  }

  // ===== 私有辅助方法 =====

  /**
   * 从后往前查找分割点索引
   *
   * 从非摘要消息列表末尾向前扫描，找到 tailKeepCount 个 user 消息的起始位置。
   * 该位置即为分割点：之前的消息将被存档，该位置及之后的消息将被保留。
   *
   * @param nonSummaryMessages - 非摘要消息列表
   * @param tailKeepCount - 保留的最近轮数（user 消息数）
   * @returns 分割点索引（0 表示不存档任何消息）
   */
  private static findTailSplitIndex(
    nonSummaryMessages: ChatMessage[],
    tailKeepCount: number,
  ): number {
    if (nonSummaryMessages.length === 0 || tailKeepCount <= 0) {
      return 0
    }

    // 从后往前计数 user 消息
    let userCount = 0
    for (let i = nonSummaryMessages.length - 1; i >= 0; i--) {
      const msg = nonSummaryMessages[i]!
      if (msg.role === 'user') {
        userCount++
        // 找到足够的 user 消息后，分割点为当前 user 消息的位置
        if (userCount === tailKeepCount) {
          return i
        }
      }
    }

    // user 消息总数不足 tailKeepCount，不存档任何消息
    return 0
  }
}