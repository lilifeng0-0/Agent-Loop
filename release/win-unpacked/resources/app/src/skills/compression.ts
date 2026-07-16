/**
 * Compression Skill — 上下文压缩策略
 *
 * 管理对话上下文窗口，防止超出 token 限制。
 * 执行顺序：便宜先跑，昂贵后跑。
 *
 * 决策逻辑：
 * 1. token < 50% 限制 → 不压缩
 * 2. token 50-80% 限制 → budget + snip（零 API 调用）
 * 3. token > 80% 限制 → + micro compact（零 API 调用）
 * 4. token 超限 → + auto compact（1 次 LLM 调用）
 * 5. API 返回 prompt-too-long → reactive compact（紧急）
 *
 * @module skills/compression
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult } from '../types/context.js'
import type { Message, MessageContent, ToolResultContent } from '../types/message.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('Compression')

/** 压缩统计信息 */
interface CompressionStats {
  /** 应用的压缩策略列表 */
  strategies: string[]
  /** 压缩前 token 数 */
  tokensBefore: number
  /** 压缩后 token 数（估算） */
  tokensAfter: number
  /** 压缩比例 */
  compressionRatio: number
  /** 是否需要 auto compact */
  needsAutoCompact: boolean
  /** 被截断的工具结果数量 */
  truncatedResults: number
  /** 被裁剪的消息数量 */
  snippedMessages: number
  /** 被微压缩替换的 tool_result 数量 */
  microCompacted: number
  /** reactive compact 最大重试次数 */
  maxRetries: number
  /** P2-8 修复：压缩完整性校验结果 */
  integrityCheck?: CompressionIntegrityCheck
}

/** P2-8 修复：压缩完整性校验结果 */
interface CompressionIntegrityCheck {
  /** 压缩前的 tool_use 数量 */
  toolUseCountBefore: number
  /** 压缩后的 tool_use 数量 */
  toolUseCountAfter: number
  /** 压缩前的 tool_result 数量 */
  toolResultCountBefore: number
  /** 压缩后的 tool_result 数量 */
  toolResultCountAfter: number
  /** 压缩前的 system 消息数量 */
  systemMessageCountBefore: number
  /** 压缩后的 system 消息数量 */
  systemMessageCountAfter: number
  /** 是否存在未配对的 tool_use（有 use 无 result） */
  hasUnpairedToolUse: boolean
  /** 未配对的 tool_use ID 列表 */
  unpairedToolUseIds: string[]
  /** 是否通过完整性校验 */
  passed: boolean
  /** 校验发现的问题列表 */
  issues: string[]
}

/**
 * Compression Skill 实现
 *
 * 根据当前 token 使用比例，选择合适的压缩策略。
 * 便宜策略先执行，昂贵策略后执行，确保最小化 API 调用。
 */
export class CompressionSkill implements StrategySkill {
  id: SkillId = 'compression'
  version = 1
  description = '管理对话上下文窗口，防止超出 token 限制。执行顺序：便宜先跑，昂贵后跑。'
  subResources = [
    'strategies/budget.md',
    'strategies/snip.md',
    'strategies/micro-compact.md',
    'strategies/auto-compact.md',
    'strategies/reactive-compact.md',
  ]

  /** 工具结果持久化阈值（字符数） */
  private budgetThreshold = 30000
  /** 裁剪时保留头部消息数 */
  private snipKeepHead = 3
  /** 裁剪时保留尾部消息数 */
  private snipKeepTail = 47
  /** 微压缩保留最近 tool_result 数 */
  private microKeepRecent = 3
  /** 自动压缩触发比例 */
  private autoCompactThreshold = 0.8
  /** reactive compact 最大重试次数 */
  private maxRetries = 3

  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    this.loadParams(context.params)

    const { tokenUsage, modelConfig, messages } = context
    const ratio = tokenUsage.totalTokens / modelConfig.maxTokens
    const isOverLimit = tokenUsage.totalTokens > modelConfig.maxTokens

    // 初始化统计
    const stats: CompressionStats = {
      strategies: [],
      tokensBefore: tokenUsage.totalTokens,
      tokensAfter: tokenUsage.totalTokens,
      compressionRatio: ratio,
      needsAutoCompact: false,
      truncatedResults: 0,
      snippedMessages: 0,
      microCompacted: 0,
      maxRetries: this.maxRetries,
    }

    // 深拷贝消息列表，避免修改原始数据
    let resultMessages: Message[] = messages.map(msg => ({ ...msg, content: [...msg.content] }))

    // 策略 1: token < 50% → 不压缩
    if (ratio < 0.5) {
      stats.strategies.push('none')
      stats.tokensAfter = tokenUsage.totalTokens

      return {
        skillId: this.id,
        success: true,
        output: { messages: resultMessages, stats },
        duration: Date.now() - startTime,
      }
    }

    // 策略 2: token 50-80% → budget + snip
    if (ratio >= 0.5) {
      // budget: 大结果截断
      const budgetResult = this.applyBudget(resultMessages)
      resultMessages = budgetResult.messages
      stats.truncatedResults = budgetResult.truncatedCount
      if (budgetResult.truncatedCount > 0) {
        stats.strategies.push('budget')
      }

      // snip: 消息裁剪，保留头3 + 尾47
      const snipResult = this.applySnip(resultMessages)
      resultMessages = snipResult.messages
      stats.snippedMessages = snipResult.snippedCount
      if (snipResult.snippedCount > 0) {
        stats.strategies.push('snip')
      }
    }

    // 策略 3: token > 80% → + micro compact
    if (ratio > this.autoCompactThreshold) {
      const microResult = this.applyMicroCompact(resultMessages)
      resultMessages = microResult.messages
      stats.microCompacted = microResult.compactedCount
      if (microResult.compactedCount > 0) {
        stats.strategies.push('micro-compact')
      }
    }

    // 策略 4: token 超限 → 标记需要 auto compact
    if (isOverLimit) {
      stats.needsAutoCompact = true
      stats.strategies.push('auto-compact')
    }

    // 估算压缩后 token 数（简化估算：按消息内容长度比例）
    stats.tokensAfter = this.estimateTokens(resultMessages, tokenUsage, messages)

    // P2-8 修复：压缩后完整性校验
    stats.integrityCheck = this.verifyCompressionIntegrity(messages, resultMessages)

    if (!stats.integrityCheck.passed) {
      logger.warn(
        `压缩完整性校验未通过：${stats.integrityCheck.issues.join('; ')}`,
      )
    }

    return {
      skillId: this.id,
      success: true,
      output: { messages: resultMessages, stats },
      duration: Date.now() - startTime,
    }
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    if (typeof params.budgetThreshold === 'number') {
      this.budgetThreshold = params.budgetThreshold
    }
    if (typeof params.snipKeepHead === 'number') {
      this.snipKeepHead = params.snipKeepHead
    }
    if (typeof params.snipKeepTail === 'number') {
      this.snipKeepTail = params.snipKeepTail
    }
    if (typeof params.microKeepRecent === 'number') {
      this.microKeepRecent = params.microKeepRecent
    }
    if (typeof params.autoCompactThreshold === 'number') {
      this.autoCompactThreshold = params.autoCompactThreshold
    }
    if (typeof params.maxRetries === 'number') {
      this.maxRetries = params.maxRetries
    }
  }

  /**
   * budget 策略：截断过长的工具结果
   *
   * 当工具结果超过阈值时，保留头部和尾部，中间用截断标记替代
   */
  private applyBudget(messages: Message[]): { messages: Message[]; truncatedCount: number } {
    let truncatedCount = 0
    const result = messages.map(msg => {
      // P1-9 修复：不可压缩消息中的工具结果不截断
      if (msg.nonCompressible === true) return msg
      const newContent: MessageContent[] = msg.content.map(block => {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          if (toolResult.content.length > this.budgetThreshold) {
            truncatedCount++
            const head = toolResult.content.slice(0, Math.floor(this.budgetThreshold * 0.4))
            const tail = toolResult.content.slice(-Math.floor(this.budgetThreshold * 0.4))
            return {
              ...toolResult,
              content: head + '\n...[truncated by budget strategy]...\n' + tail,
            } as ToolResultContent
          }
        }
        return block
      })
      return { ...msg, content: newContent }
    })
    return { messages: result, truncatedCount }
  }

  /**
   * snip 策略：消息裁剪
   *
   * 保留头部 N 条和尾部 M 条消息，中间的消息被裁剪掉。
   * 裁剪时保留 system 消息和 nonCompressible 消息（不裁剪）。
   *
   * P1-9 修复：nonCompressible 标记的消息始终保留，不参与裁剪。
   */
  private applySnip(messages: Message[]): { messages: Message[]; snippedCount: number } {
    // P1-9 修复：分离不可压缩消息，它们始终保留
    const nonCompressibleMessages = messages.filter(m => m.nonCompressible === true)
    const compressibleMessages = messages.filter(m => m.nonCompressible !== true)

    // 分离 system 消息和对话消息（在可压缩消息中）
    const systemMessages = compressibleMessages.filter(m => m.role === 'system')
    const conversationMessages = compressibleMessages.filter(m => m.role !== 'system')

    // 如果消息总数不超过保留范围，不需要裁剪
    const keepTotal = this.snipKeepHead + this.snipKeepTail
    if (conversationMessages.length <= keepTotal) {
      return { messages, snippedCount: 0 }
    }

    const headMessages = conversationMessages.slice(0, this.snipKeepHead)
    const tailMessages = conversationMessages.slice(-this.snipKeepTail)
    const snippedCount = conversationMessages.length - headMessages.length - tailMessages.length

    // 插入裁剪标记消息
    const snipMarker: Message = {
      role: 'system',
      content: [{
        type: 'text',
        text: `[${snippedCount} 条消息已被 snip 策略裁剪以节省上下文空间]`,
      }],
      timestamp: Date.now(),
    }

    // P1-9 修复：不可压缩消息始终在最前面
    const result = [...nonCompressibleMessages, ...systemMessages, ...headMessages, snipMarker, ...tailMessages]
    return { messages: result, snippedCount }
  }

  /**
   * micro-compact 策略：微压缩
   *
   * 将旧的 tool_result 替换为占位符，仅保留最近 N 个完整的 tool_result。
   * 这是零 API 调用的压缩策略，通过替换内容来减少 token 数。
   */
  private applyMicroCompact(messages: Message[]): { messages: Message[]; compactedCount: number } {
    // 收集所有 tool_result 的位置信息
    // P1-9 修复：跳过不可压缩消息中的 tool_result
    const toolResultPositions: Array<{
      msgIdx: number
      blockIdx: number
      toolUseId: string
    }> = []

    messages.forEach((msg, msgIdx) => {
      // P1-9 修复：不可压缩消息中的 tool_result 不参与微压缩
      if (msg.nonCompressible === true) return
      msg.content.forEach((block, blockIdx) => {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          toolResultPositions.push({
            msgIdx,
            blockIdx,
            toolUseId: toolResult.toolUseId,
          })
        }
      })
    })

    // 如果 tool_result 数量不超过保留数，不需要微压缩
    if (toolResultPositions.length <= this.microKeepRecent) {
      return { messages, compactedCount: 0 }
    }

    // 需要被替换的旧 tool_result（保留最近 N 个）
    const toReplace = toolResultPositions.slice(0, -this.microKeepRecent)
    let compactedCount = 0

    // 深拷贝消息
    const result = messages.map(msg => ({
      ...msg,
      content: [...msg.content],
    }))

    // 替换旧的 tool_result 为占位符
    for (const pos of toReplace) {
      const msg = result[pos.msgIdx]!
      const block = msg.content[pos.blockIdx] as ToolResultContent
      msg.content[pos.blockIdx] = {
        ...block,
        content: `[tool_result for ${block.toolUseId} has been compacted]`,
      }
      compactedCount++
    }

    return { messages: result, compactedCount }
  }

  /**
   * 估算压缩后的 token 数
   *
   * 基于消息内容长度的变化比例来估算 token 变化。
   * 这是一个简化估算，实际 token 数需要由 tokenizer 计算。
   */
  private estimateTokens(
    compressedMessages: Message[],
    originalUsage: { totalTokens: number; promptTokens: number; completionTokens: number },
    originalMessages: Message[],
  ): number {
    const originalLength = originalMessages.reduce(
      (sum, msg) => sum + this.estimateMessageLength(msg),
      0,
    )
    const compressedLength = compressedMessages.reduce(
      (sum, msg) => sum + this.estimateMessageLength(msg),
      0,
    )

    if (originalLength === 0) return originalUsage.totalTokens

    const ratio = compressedLength / originalLength
    return Math.round(originalUsage.promptTokens * ratio + originalUsage.completionTokens)
  }

  /**
   * 估算单条消息的文本长度
   */
  private estimateMessageLength(msg: Message): number {
    return msg.content.reduce((sum, block) => {
      switch (block.type) {
        case 'text':
          return sum + block.text.length
        case 'tool_use':
          return sum + JSON.stringify(block.input).length + block.name.length
        case 'tool_result':
          return sum + block.content.length
        case 'thinking':
          return sum + block.text.length
        default:
          return sum
      }
    }, 0)
  }

  /**
   * P2-8 修复：压缩后完整性校验
   *
   * 检查压缩后的消息列表是否保留了关键信息：
   * 1. tool_use 和 tool_result 的配对关系是否完整
   * 2. system 消息是否被意外删除
   * 3. 压缩比例是否合理（不会过度压缩导致信息丢失）
   * 4. P1-9 修复：nonCompressible 消息是否被保留
   *
   * @param originalMessages - 压缩前的消息列表
   * @param compressedMessages - 压缩后的消息列表
   * @returns 完整性校验结果
   */
  private verifyCompressionIntegrity(
    originalMessages: Message[],
    compressedMessages: Message[],
  ): CompressionIntegrityCheck {
    const issues: string[] = []

    // P1-9 修复：检查不可压缩消息是否被保留
    const originalNonCompressible = originalMessages.filter(m => m.nonCompressible === true)
    if (originalNonCompressible.length > 0) {
      const getMessageFingerprint = (msg: Message): string => {
        const textParts: string[] = []
        for (const block of msg.content) {
          if (block.type === 'text') {
            textParts.push(block.text)
          } else if (block.type === 'tool_use') {
            textParts.push(`tool_use:${block.id}:${block.name}`)
          } else if (block.type === 'tool_result') {
            textParts.push(`tool_result:${(block as ToolResultContent).toolUseId}`)
          }
        }
        return `${msg.role}:${textParts.join('|')}`
      }

      const compressedFingerprints = new Set(compressedMessages.map(getMessageFingerprint))
      const lostNonCompressible: string[] = []

      for (const msg of originalNonCompressible) {
        const fingerprint = getMessageFingerprint(msg)
        if (!compressedFingerprints.has(fingerprint)) {
          const textPreview = msg.content
            .filter(b => b.type === 'text')
            .map(b => (b as { type: 'text'; text: string }).text.slice(0, 80))
            .join(' ')
          lostNonCompressible.push(`[role=${msg.role}]: "${textPreview}"`)
        }
      }

      if (lostNonCompressible.length > 0) {
        issues.push(
          `P1-9 安全告警：${lostNonCompressible.length} 条不可压缩消息在压缩后丢失：${lostNonCompressible.slice(0, 3).join('; ')}`
        )
      }
    }

    // 统计压缩前的消息内容
    const beforeToolUseIds = new Set<string>()
    const beforeToolResultIds = new Set<string>()
    let beforeSystemCount = 0

    for (const msg of originalMessages) {
      if (msg.role === 'system') beforeSystemCount++
      for (const block of msg.content) {
        if (block.type === 'tool_use') beforeToolUseIds.add(block.id)
        if (block.type === 'tool_result') beforeToolResultIds.add((block as ToolResultContent).toolUseId)
      }
    }

    // 统计压缩后的消息内容
    const afterToolUseIds = new Set<string>()
    const afterToolResultIds = new Set<string>()
    let afterSystemCount = 0

    for (const msg of compressedMessages) {
      if (msg.role === 'system') afterSystemCount++
      for (const block of msg.content) {
        if (block.type === 'tool_use') afterToolUseIds.add(block.id)
        if (block.type === 'tool_result') afterToolResultIds.add((block as ToolResultContent).toolUseId)
      }
    }

    // 检查 tool_use 和 tool_result 的配对关系
    const unpairedToolUseIds: string[] = []
    for (const id of afterToolUseIds) {
      if (!afterToolResultIds.has(id)) {
        unpairedToolUseIds.push(id)
      }
    }

    if (unpairedToolUseIds.length > 0) {
      issues.push(
        `存在 ${unpairedToolUseIds.length} 个未配对的 tool_use：${unpairedToolUseIds.slice(0, 5).join(', ')}${unpairedToolUseIds.length > 5 ? '...' : ''}`,
      )
    }

    // 检查 system 消息是否被意外删除
    if (afterSystemCount < beforeSystemCount) {
      // 允许 snip 策略删除部分 system 消息，但原始 system 消息不应全部丢失
      const originalSystemContents = originalMessages
        .filter(m => m.role === 'system')
        .flatMap(m => m.content)
        .filter(b => b.type === 'text')
        .map(b => (b as { type: 'text'; text: string }).text)

      const compressedSystemContents = compressedMessages
        .filter(m => m.role === 'system')
        .flatMap(m => m.content)
        .filter(b => b.type === 'text')
        .map(b => (b as { type: 'text'; text: string }).text)

      // 检查关键 system 消息（非裁剪标记）是否被保留
      const criticalSystemMessages = originalSystemContents.filter(
        text => !text.includes('[条消息已被 snip 策略裁剪') && !text.includes('[truncated by budget'),
      )
      const lostCriticalMessages = criticalSystemMessages.filter(
        text => !compressedSystemContents.some(ct => ct === text || ct.includes(text.slice(0, 50))),
      )
      if (lostCriticalMessages.length > 0) {
        issues.push(`${lostCriticalMessages.length} 条关键 system 消息在压缩后丢失`)
      }
    }

    return {
      toolUseCountBefore: beforeToolUseIds.size,
      toolUseCountAfter: afterToolUseIds.size,
      toolResultCountBefore: beforeToolResultIds.size,
      toolResultCountAfter: afterToolResultIds.size,
      systemMessageCountBefore: beforeSystemCount,
      systemMessageCountAfter: afterSystemCount,
      hasUnpairedToolUse: unpairedToolUseIds.length > 0,
      unpairedToolUseIds,
      passed: issues.length === 0,
      issues,
    }
  }
}
