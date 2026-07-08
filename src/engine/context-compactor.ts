/**
 * 上下文压缩器（Compaction）
 *
 * 当 token 接近模型上下文窗口时，用 LLM 生成摘要替换历史消息，
 * 保留最近 N 轮对话，避免长对话溢出。
 *
 * 压缩流程：
 * 1. 检查 shouldCompact() — token 使用率超过阈值
 * 2. 分割消息：保留最近 tailTurns 轮，其余为"历史"
 * 3. 用 LLM 对历史消息生成摘要（一条 system 消息）
 * 4. 返回：[摘要 system 消息] + [最近 tailTurns 轮消息]
 *
 * 参考 MiMo Code opencode 的 compaction.ts 实现。
 *
 * @module engine/context-compactor
 */

import type { Message } from '../types/message'
import type { LLMClient, LLMCallConfig } from './llm/types'
import type { LLMCaller } from './llm-caller'
import { TokenCounter } from './token-counter'
import { groupByTurns } from './utils/message-utils'
import { createLogger } from '../utils/logger'
import { COMPACTION_MODEL, LLM_DEFAULTS } from '../config/llm'
import { getConfig } from '../config/loader'

const logger = createLogger('ContextCompactor')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/**
 * Compaction 配置
 */
export interface CompactionConfig {
  /** 触发压缩的 token 阈值（默认 0.8 * maxTokens） */
  triggerThreshold: number
  /** 压缩后保留的最近 N 轮对话（默认 2） */
  tailTurns: number
  /** 压缩提示词模板 */
  compactionPrompt: string
  /** P2-16: 压缩使用的模型名（默认 claude-sonnet-4-20250514） */
  compactionModel?: string
}

/**
 * Compaction 结果
 */
export interface CompactionResult {
  /** 压缩后的消息列表 */
  messages: Message[]
  /** 被压缩的原始消息数 */
  compactedCount: number
  /** 压缩摘要 */
  summary: string
  /** 压缩前 token 数 */
  tokensBefore: number
  /** 压缩后 token 数 */
  tokensAfter: number
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认压缩提示词 */
const DEFAULT_COMPACTION_PROMPT = `请对以下对话历史生成简洁的摘要，保留关键信息供后续对话使用。

摘要应包含以下部分：
1. **目标** — 用户试图完成什么
2. **关键指令** — 用户给出的重要指示
3. **已发现** — 对话中发现的重要信息
4. **已完成** — 已完成的工作和仍在进行的工作
5. **相关文件** — 涉及的文件和目录

请用简洁的中文总结，保留所有关键细节。`

/** 默认压缩模型 */
const DEFAULT_COMPACTION_MODEL = COMPACTION_MODEL

/** 默认保留的最近对话轮数 */
const DEFAULT_TAIL_TURNS = getConfig().context.compactorTailTurns

/** 摘要消息的角色标记 */
const SUMMARY_ROLE = 'system' as const

/** 摘要消息的前缀 */
const SUMMARY_PREFIX = '[对话摘要] '

// ═══════════════════════════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════════════════════════

// P2-24: groupByTurns 已提取到 ./utils/message-utils.ts

/**
 * 将消息列表序列化为 LLM 可读的文本
 *
 * @param messages - 消息列表
 * @returns 序列化后的文本
 */
function serializeMessages(messages: Message[]): string {
  const parts: string[] = []

  for (const message of messages) {
    const roleLabel = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '系统'
    const contentParts: string[] = []

    for (const content of message.content) {
      switch (content.type) {
        case 'text':
          contentParts.push(content.text)
          break
        case 'tool_use':
          contentParts.push(`[工具调用: ${content.name}(${JSON.stringify(content.input)})]`)
          break
        case 'tool_result':
          contentParts.push(`[工具结果: ${content.content}]`)
          break
        case 'thinking':
          // 思考内容通常很长且对摘要不重要，跳过
          break
      }
    }

    parts.push(`[${roleLabel}]: ${contentParts.join('\n')}`)
  }

  return parts.join('\n\n')
}

/**
 * 创建摘要 system 消息
 *
 * @param summary - 摘要文本
 * @returns system 角色的摘要消息
 */
function createSummaryMessage(summary: string): Message {
  return {
    role: SUMMARY_ROLE,
    content: [{
      type: 'text',
      text: SUMMARY_PREFIX + summary,
    }],
    timestamp: Date.now(),
  }
}

// ═══════════════════════════════════════════════════════════════
// ContextCompactor
// ═══════════════════════════════════════════════════════════════

/**
 * 上下文压缩器 — 当 token 接近模型窗口时，用 LLM 生成摘要替换历史消息
 *
 * 压缩流程：
 * 1. shouldCompact() 检查 token 使用率是否超过阈值
 * 2. 分割消息为"历史"和"尾部"两部分
 * 3. 用 LLM 对历史消息生成摘要
 * 4. 返回 [摘要 system 消息] + [最近 tailTurns 轮消息]
 *
 * 错误处理：LLM 摘要失败时回退到 hard-prune（直接丢弃历史消息，
 * 仅保留尾部消息），确保不会因压缩失败而阻塞对话。
 */
export class ContextCompactor {
  /** 压缩配置 */
  private config: CompactionConfig
  /** P1-8: LLMCaller 实例（确保费用控制和 Prompt 净化生效） */
  private llmCaller: LLMCaller
  /** LLM 客户端（降级回退：当 LLMCaller 不可用时直接调用） */
  private llmClient: LLMClient | null

  /**
   * @param config - 压缩配置
   * @param llmCaller - LLMCaller 实例，确保费用控制和 Prompt 净化（P1-8）
   * @param llmClient - LLM 客户端（可选，降级回退用）
   */
  constructor(config: CompactionConfig, llmCaller: LLMCaller, llmClient?: LLMClient) {
    this.config = config
    this.llmCaller = llmCaller
    this.llmClient = llmClient ?? null
  }

  /**
   * 检查是否需要压缩
   *
   * 当消息列表的 token 估算值超过 triggerThreshold 时返回 true。
   *
   * @param messages - 消息列表
   * @returns 是否需要压缩
   */
  shouldCompact(messages: Message[]): boolean {
    const estimated = TokenCounter.estimateMessages(messages)
    return estimated >= this.config.triggerThreshold
  }

  /**
   * 执行压缩
   *
   * 1. 分割消息：保留最近 tailTurns 轮，其余为"历史"
   * 2. 用 LLM 对历史消息生成摘要
   * 3. 返回 [摘要 system 消息] + [最近 tailTurns 轮消息]
   *
   * LLM 摘要失败时回退到 hard-prune：直接丢弃历史消息，
   * 仅保留尾部消息，确保不会因压缩失败而阻塞对话。
   *
   * @param messages - 消息列表
   * @returns 压缩结果
   */
  async compact(messages: Message[]): Promise<CompactionResult> {
    const tokensBefore = TokenCounter.estimateMessages(messages)

    // 分割消息为历史和尾部
    const { head, tail } = this.splitMessages(messages)

    // 如果没有历史消息可压缩，直接返回
    if (head.length === 0) {
      return {
        messages,
        compactedCount: 0,
        summary: '',
        tokensBefore,
        tokensAfter: tokensBefore,
      }
    }

    // 尝试用 LLM 生成摘要
    let summary: string
    try {
      summary = await this.generateSummary(head)
    } catch (error) {
      // LLM 摘要失败，回退到 hard-prune
      logger.warn(
        'LLM 摘要生成失败，回退到 hard-prune:',
        error instanceof Error ? error.message : String(error),
      )
      // hard-prune：直接丢弃历史消息，仅保留尾部
      const fallbackMessages = tail.length > 0 ? tail : messages.slice(-2)
      const tokensAfter = TokenCounter.estimateMessages(fallbackMessages)
      return {
        messages: fallbackMessages,
        compactedCount: head.length,
        summary: '[压缩失败，历史消息已丢弃]',
        tokensBefore,
        tokensAfter,
      }
    }

    // 构建压缩后的消息列表
    const summaryMessage = createSummaryMessage(summary)
    const compactedMessages = [summaryMessage, ...tail]
    const tokensAfter = TokenCounter.estimateMessages(compactedMessages)

    return {
      messages: compactedMessages,
      compactedCount: head.length,
      summary,
      tokensBefore,
      tokensAfter,
    }
  }

  /**
   * 分割消息为历史（head）和尾部（tail）
   *
   * P1 修复：ContextCompactor 截断策略过于激进 — 改进截断策略：
   * 优先保留 system prompt 和最近的消息，按消息重要性权重截断。
   *
   * 改进点：
   * 1. system 角色消息始终保留（包含系统指令和摘要）
   * 2. 最近 tailTurns 轮对话保留
   * 3. 历史消息按重要性排序（user > assistant 含工具调用 > assistant 纯文本）
   *
   * @param messages - 消息列表
   * @returns 分割结果
   */
  private splitMessages(messages: Message[]): { head: Message[]; tail: Message[] } {
    // P1 修复：先提取所有 system 消息，它们始终保留
    const systemMessages: Message[] = []
    const nonSystemMessages: Message[] = []
    for (const msg of messages) {
      if (msg.role === 'system') {
        systemMessages.push(msg)
      } else {
        nonSystemMessages.push(msg)
      }
    }

    const turns = groupByTurns(nonSystemMessages)

    // 如果轮数不足，全部作为尾部
    if (turns.length <= this.config.tailTurns) {
      return { head: [], tail: [...systemMessages, ...nonSystemMessages] }
    }

    // 保留最近 tailTurns 轮
    const tailTurns = turns.slice(-this.config.tailTurns)
    const headTurns = turns.slice(0, -this.config.tailTurns)

    // P1 修复：从历史消息中提取高重要性消息（含工具调用的 assistant 消息）
    // 这些消息包含关键的操作上下文，不应被简单丢弃
    const headFlat = headTurns.flat()
    const importantHeadMessages: Message[] = []
    const regularHeadMessages: Message[] = []

    for (const msg of headFlat) {
      const hasToolUse = msg.content.some(b => b.type === 'tool_use')
      const hasToolResult = msg.content.some(b => b.type === 'tool_result')
      if (hasToolUse || hasToolResult) {
        importantHeadMessages.push(msg)
      } else {
        regularHeadMessages.push(msg)
      }
    }

    // 保留最近的重要消息（最多保留最近 5 条含工具调用的消息）
    const keptImportant = importantHeadMessages.slice(-5)

    return {
      head: regularHeadMessages,
      tail: [...systemMessages, ...keptImportant, ...tailTurns.flat()],
    }
  }

  /**
   * 用 LLM 生成历史消息的摘要
   *
   * P1-8: 通过 LLMCaller 调用，确保费用统计和 Prompt 净化生效。
   * P2-16: 使用配置中的 compactionModel，而非硬编码模型名。
   *
   * @param headMessages - 历史消息列表
   * @returns 摘要文本
   */
  private async generateSummary(headMessages: Message[]): Promise<string> {
    const historyText = serializeMessages(headMessages)

    // P2-16: 从配置中获取压缩模型名，默认使用 claude-sonnet-4-20250514
    const model = this.config.compactionModel ?? DEFAULT_COMPACTION_MODEL

    const systemPrompt = '你是一个对话摘要助手。你的任务是对对话历史生成简洁但完整的摘要，保留所有关键信息。'
    const userMessage: Message = {
      role: 'user',
      content: [{
        type: 'text',
        text: `${this.config.compactionPrompt}\n\n---\n\n${historyText}`,
      }],
      timestamp: Date.now(),
    }

    // P1-8: 优先通过 LLMCaller 调用，确保费用统计和 Prompt 净化生效
    try {
      const result = await this.llmCaller.call(systemPrompt, [userMessage])

      // 提取文本内容
      const textParts: string[] = []
      for (const content of result.message.content) {
        if (content.type === 'text') {
          textParts.push(content.text)
        }
      }

      return textParts.join('\n')
    } catch (error) {
      // LLMCaller 调用失败时，如果有原始 LLMClient 则降级回退
      if (this.llmClient) {
        logger.warn('LLMCaller 调用失败，降级到直接 LLM 调用:', error instanceof Error ? error.message : String(error))

        const callConfig: LLMCallConfig = {
          provider: LLM_DEFAULTS.COMPACTION.provider,
          model,
          maxTokens: LLM_DEFAULTS.COMPACTION.maxTokens,
          temperature: LLM_DEFAULTS.COMPACTION.temperature,
          systemPrompt,
          messages: [userMessage],
          stream: false,
        }

        const result = await this.llmClient.call(callConfig)

        const textParts: string[] = []
        for (const content of result.message.content) {
          if (content.type === 'text') {
            textParts.push(content.text)
          }
        }

        return textParts.join('\n')
      }

      // 没有 LLMClient 降级路径，重新抛出错误
      throw error
    }
  }

  /**
   * 创建默认配置
   *
   * @param maxTokens - 模型上下文窗口大小
   * @returns 默认压缩配置
   */
  static createDefaultConfig(maxTokens: number): CompactionConfig {
    return {
      triggerThreshold: Math.floor(maxTokens * 0.8),
      tailTurns: DEFAULT_TAIL_TURNS,
      compactionPrompt: DEFAULT_COMPACTION_PROMPT,
    }
  }
}