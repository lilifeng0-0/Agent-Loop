/**
 * 上下文裁剪器（Prune）
 *
 * 裁剪大型工具输出，保留关键信息，减少 token 消耗。
 * 与 Compaction（需要 LLM）不同，Prune 是纯文本操作，同步执行。
 *
 * 两级裁剪策略：
 * - soft-trim：截断大型工具输出，保留头尾
 * - hard-prune：删除非必要内容，仅保留 user/assistant 文本 + 最近工具调用
 *
 * 参考 MiMo Code opencode 的 prune.ts 实现。
 *
 * @module engine/context-pruner
 */

import type { Message, MessageContent, ToolResultContent } from '../types/message.js'
import type { PressureLevel } from './token-counter.js'
import { PRUNING_THRESHOLDS } from '../config/thresholds.js'

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/** Prune 策略级别 */
export type PruneLevel = 'soft' | 'hard'

/** Prune 结果 */
export interface PruneResult {
  /** 裁剪后的消息列表 */
  messages: Message[]
  /** 被裁剪的内容块数量 */
  prunedCount: number
  /** 裁剪级别 */
  level: PruneLevel
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** soft-trim：工具输出超过此字符数时截断（默认 5000） */
const DEFAULT_MAX_TOOL_OUTPUT_CHARS = PRUNING_THRESHOLDS.MAX_TOOL_OUTPUT_CHARS

/** soft-trim：保留输出头部字符数 */
const SOFT_TRIM_KEEP_HEAD = PRUNING_THRESHOLDS.SOFT_TRIM_KEEP_HEAD

/** soft-trim：保留输出尾部字符数 */
const SOFT_TRIM_KEEP_TAIL = PRUNING_THRESHOLDS.SOFT_TRIM_KEEP_TAIL

/** soft-trim：截断标记 */
const TRUNCATION_MARKER = '\n\n[...truncated — kept first 2K and last 1K of {total} chars...]\n\n'

/** hard-prune：保留最近的工具调用轮数 */
const HARD_PRUNE_KEEP_RECENT_TURNS = PRUNING_THRESHOLDS.HARD_PRUNE_KEEP_RECENT_TURNS

// ═══════════════════════════════════════════════════════════════
// ContextPruner
// ═══════════════════════════════════════════════════════════════

/**
 * 上下文裁剪器 — 裁剪大型工具输出，保留关键信息
 *
 * 两级裁剪策略：
 * - **soft-trim**：工具输出超过 maxToolOutputChars 时，保留前 2000 字 +
 *   "...[truncated]..." + 后 1000 字。保留 tool_use 调用和 tool_result 的对应关系。
 * - **hard-prune**：删除所有工具输出（保留 tool_use 调用但移除 tool_result），
 *   删除 reasoning 块，仅保留 user/assistant 文本。
 *
 * 裁剪是同步操作，不需要 LLM，适合在 compaction 之前或 LLM 调用前快速释放空间。
 */
export class ContextPruner {
  /**
   * soft-trim：截断大型工具输出，保留头尾
   *
   * 遍历所有消息，对超过 maxToolOutputChars 的 tool_result 内容
   * 进行截断，保留头部 SOFT_TRIM_KEEP_HEAD 字符和
   * 尾部 SOFT_TRIM_KEEP_TAIL 字符，中间用截断标记替代。
   *
   * 不会修改原始消息，返回新的消息列表。
   *
   * @param messages - 消息列表
   * @param maxToolOutputChars - 工具输出最大字符数（默认 5000）
   * @returns 裁剪结果
   */
  softTrim(messages: Message[], maxToolOutputChars: number = DEFAULT_MAX_TOOL_OUTPUT_CHARS): PruneResult {
    let prunedCount = 0

    const trimmedMessages = messages.map(message => {
      const trimmedContent = message.content.map((content): MessageContent => {
        if (content.type !== 'tool_result') return content

        // P1-C 同类修复：content.content 可能是 string 或 Array<ContentBlock>
        // 当为数组时，序列化为 JSON 后再裁剪
        const contentStr = typeof content.content === 'string'
          ? content.content
          : JSON.stringify(content.content)

        if (contentStr.length <= maxToolOutputChars) return content

        // 截断大型工具输出
        prunedCount++
        const total = contentStr.length
        const head = contentStr.slice(0, SOFT_TRIM_KEEP_HEAD)
        const tail = contentStr.slice(-SOFT_TRIM_KEEP_TAIL)
        const marker = TRUNCATION_MARKER.replace('{total}', String(total))

        return {
          ...content,
          content: head + marker + tail,
        } satisfies ToolResultContent
      })

      return {
        ...message,
        content: trimmedContent,
      }
    })

    return {
      messages: trimmedMessages,
      prunedCount,
      level: 'soft',
    }
  }

  /**
   * hard-prune：删除非必要内容，仅保留 user/assistant 文本 + 最近工具调用
   *
   * 策略：
   * 1. 删除所有 thinking 内容块
   * 2. 删除所有 tool_result 内容块（但保留对应的 tool_use 调用）
   * 3. 保留最近的 HARD_PRUNE_KEEP_RECENT_TURNS 轮中的工具调用和结果
   * 4. 保留所有 user/assistant 的文本内容
   *
   * P2 修复：ContextPruner 裁剪后消息引用断裂 — 添加引用完整性检查，
   * 确保保留的 tool_result 都有对应的 tool_use，删除孤立的 tool_use（无对应 tool_result）
   * 时在 tool_use 块中添加标记，让 LLM 知道结果已被裁剪。
   *
   * 不会修改原始消息，返回新的消息列表。
   *
   * @param messages - 消息列表
   * @returns 裁剪结果
   */
  hardPrune(messages: Message[]): PruneResult {
    let prunedCount = 0

    // 找到最近轮的边界
    const recentBoundary = this.findRecentTurnBoundary(messages, HARD_PRUNE_KEEP_RECENT_TURNS)

    // 收集最近轮中的 toolUseId，这些工具的结果需要保留
    const recentToolUseIds = new Set<string>()
    for (let i = recentBoundary; i < messages.length; i++) {
      const message = messages[i]
      if (!message) continue
      for (const content of message.content) {
        if (content.type === 'tool_use') {
          recentToolUseIds.add(content.id)
        }
      }
    }

    // P2 修复：ContextPruner 裁剪后消息引用断裂 — 收集所有保留的 tool_result 的 toolUseId
    // 用于检查引用完整性
    const retainedToolResultIds = new Set<string>()

    const prunedMessages = messages.map((message, index) => {
      const isRecent = index >= recentBoundary
      const filteredContent: MessageContent[] = []

      for (const content of message.content) {
        // 始终保留文本内容
        if (content.type === 'text') {
          filteredContent.push(content)
          continue
        }

        // 始终删除 thinking 内容
        if (content.type === 'thinking') {
          prunedCount++
          continue
        }

        // 保留 tool_use 调用（无论是否在最近轮）
        if (content.type === 'tool_use') {
          filteredContent.push(content)
          continue
        }

        // tool_result：仅保留最近轮中的
        if (content.type === 'tool_result') {
          if (isRecent && recentToolUseIds.has(content.toolUseId)) {
            filteredContent.push(content)
            // P2 修复：记录保留的 tool_result 的 toolUseId
            retainedToolResultIds.add(content.toolUseId)
          } else {
            prunedCount++
          }
          continue
        }
      }

      return {
        ...message,
        content: filteredContent,
      }
    })

    // P2 修复：ContextPruner 裁剪后消息引用断裂 — 引用完整性检查
    // 对于保留的 tool_use，如果其对应的 tool_result 被裁剪了，
    // 添加一条提示性 tool_result，防止 LLM 引用断裂
    const finalMessages = prunedMessages.map(message => {
      const patchedContent: MessageContent[] = []

      for (const content of message.content) {
        if (content.type === 'tool_use' && !retainedToolResultIds.has(content.id)) {
          // tool_use 存在但对应的 tool_result 被裁剪了
          // 保留 tool_use，并在其后添加一条裁剪提示的 tool_result
          patchedContent.push(content)
          patchedContent.push({
            type: 'tool_result',
            toolUseId: content.id,
            content: `[此工具调用的结果因上下文裁剪已被移除]`,
            isError: false,
          })
          prunedCount++ // 计入裁剪数
        } else {
          patchedContent.push(content)
        }
      }

      return {
        ...message,
        content: patchedContent,
      }
    })

    // 过滤掉内容为空的消息（但保留 user 消息，即使内容为空）
    const resultMessages = finalMessages.filter(message => {
      if (message.role === 'user') return true
      return message.content.length > 0
    })

    return {
      messages: resultMessages,
      prunedCount,
      level: 'hard',
    }
  }

  /**
   * 自动选择裁剪级别并执行
   *
   * 根据压力等级选择裁剪策略：
   * - normal: 不裁剪，返回原消息
   * - soft:   执行 soft-trim
   * - hard:   执行 hard-prune
   *
   * @param messages - 消息列表
   * @param pressureLevel - 压力等级
   * @returns 裁剪结果
   */
  autoPrune(messages: Message[], pressureLevel: PressureLevel): PruneResult {
    switch (pressureLevel) {
      case 'normal':
        return {
          messages,
          prunedCount: 0,
          level: 'soft',
        }
      case 'soft':
        return this.softTrim(messages)
      case 'hard':
        return this.hardPrune(messages)
    }
  }

  /**
   * 找到最近 N 轮的消息索引边界
   *
   * 从后往前扫描，找到最近 N 个 user 消息的起始位置。
   *
   * @param messages - 消息列表
   * @param turns - 保留的轮数
   * @returns 最近 N 轮的起始消息索引
   */
  private findRecentTurnBoundary(messages: Message[], turns: number): number {
    let userCount = 0

    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (!message) continue
      if (message.role === 'user') {
        userCount++
        if (userCount >= turns) {
          return i
        }
      }
    }

    // 轮数不足，从第一条消息开始
    return 0
  }
}