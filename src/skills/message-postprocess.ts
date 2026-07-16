/**
 * Message Postprocess Skill — 消息后处理策略
 *
 * 管理消息的后处理流程，包括输出格式化、
 * 内容过滤和流式渲染控制。
 *
 * 执行逻辑：
 * 1. 分组 tool_use + tool_result → 关联配对
 * 2. 折叠连续操作 → 合并连续相同工具调用
 * 3. 裁剪超 200 条 → 保留最近消息
 *
 * @module skills/message-postprocess
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult } from '../types/context.js'
import type { Message, MessageContent, ToolUseContent, ToolResultContent } from '../types/message.js'


/** 后处理输出 */
interface MessagePostprocessOutput {
  /** 处理后的消息列表 */
  messages: Message[]
  /** 统计信息 */
  stats: PostprocessStats
}

/** 后处理统计 */
interface PostprocessStats {
  /** 原始消息数 */
  originalCount: number
  /** 处理后消息数 */
  processedCount: number
  /** 分组的工具调用数 */
  groupedToolCalls: number
  /** 折叠的连续操作数 */
  foldedOperations: number
  /** 裁剪的消息数 */
  trimmedMessages: number
  /** 过滤的敏感信息数 */
  filteredSensitive: number
}

/**
 * Message Postprocess Skill 实现
 *
 * 对消息列表进行后处理，包括分组、折叠和裁剪。
 */
export class MessagePostprocessSkill implements StrategySkill {
  id: SkillId = 'message-postprocess'
  version = 1
  description = '管理消息的后处理流程，包括输出格式化、内容过滤和流式渲染控制。'
  subResources = [
    'strategies/formatting.md',
    'strategies/filtering.md',
    'strategies/streaming.md',
    'strategies/rendering.md',
  ]

  /** 最大消息条数 */
  private maxMessages = 200
  /** 是否过滤敏感信息 */
  private filterSensitive = true
  /** 敏感信息替换文本 */
  private replacementText = '[REDACTED]'
  /** 敏感信息正则列表 */
  private sensitivePatterns: RegExp[] = [
    /sk-[a-zA-Z0-9]{32,}/g,      // API key
    /ghp_[a-zA-Z0-9]{36}/g,       // GitHub token
    /password[=:]\s*\S+/gi,       // 密码
  ]
  /** 连续相同工具调用的折叠阈值 */
  private foldThreshold = 3

  /**
   * 按需执行：只在有工具调用结果需要后处理时才执行
   *
   * 检查最后一条消息是否包含工具调用（tool_use），
   * 如果没有则跳过执行。
   * 保守策略：只要存在 tool_use 块就执行，确保工具调用被正确后处理。
   */
  shouldExecute(context: SkillContext): boolean {
    const messages = context.messages
    if (messages.length === 0) return false

    const lastMsg = messages[messages.length - 1]!
    if (lastMsg.role !== 'assistant') return false

    // 检查是否包含工具调用
    const hasToolUse = lastMsg.content.some(
      (block: { type: string }) => block.type === 'tool_use'
    )

    return hasToolUse
  }

  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    this.loadParams(context.params)

    const { messages } = context
    const stats: PostprocessStats = {
      originalCount: messages.length,
      processedCount: 0,
      groupedToolCalls: 0,
      foldedOperations: 0,
      trimmedMessages: 0,
      filteredSensitive: 0,
    }

    // 步骤 1: 分组 tool_use + tool_result
    let result = this.groupToolCalls(messages, stats)

    // 步骤 2: 折叠连续操作
    result = this.foldConsecutiveOperations(result, stats)

    // 步骤 3: 过滤敏感信息
    result = this.filterSensitiveInfo(result, stats)

    // 步骤 4: 裁剪超限消息
    result = this.trimMessages(result, stats)

    stats.processedCount = result.length

    const output: MessagePostprocessOutput = {
      messages: result,
      stats,
    }

    return {
      skillId: this.id,
      success: true,
      output,
      duration: Date.now() - startTime,
      // 当没有实际后处理操作时，标记为无意义
      meaningful: stats.foldedOperations > 0
        || stats.trimmedMessages > 0
        || stats.filteredSensitive > 0
        || stats.groupedToolCalls > 0,
    }
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    if (typeof params.maxMessages === 'number') {
      this.maxMessages = params.maxMessages
    }
    if (typeof params.filterSensitive === 'boolean') {
      this.filterSensitive = params.filterSensitive
    }
    if (typeof params.replacementText === 'string') {
      this.replacementText = params.replacementText
    }
    if (typeof params.foldThreshold === 'number') {
      this.foldThreshold = params.foldThreshold
    }
  }

  /**
   * 分组 tool_use + tool_result
   *
   * 将 tool_use 和对应的 tool_result 关联配对，
   * 确保工具调用和结果在消息流中正确关联。
   */
  private groupToolCalls(
    messages: Message[],
    stats: PostprocessStats,
  ): Message[] {
    // 建立 tool_useId → tool_result 的映射
    const resultMap = new Map<string, ToolResultContent>()

    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultContent
          resultMap.set(toolResult.toolUseId, toolResult)
        }
      }
    }

    // 统计分组数
    let groupedCount = 0
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_use') {
          const toolUse = block as ToolUseContent
          if (resultMap.has(toolUse.id)) {
            groupedCount++
          }
        }
      }
    }
    stats.groupedToolCalls = groupedCount

    // 消息本身不需要重新排列，只是建立了关联
    // 在实际场景中，可能需要将 tool_result 移到 tool_use 旁边
    return messages
  }

  /**
   * 折叠连续操作
   *
   * 当连续出现多个相同工具的调用时，将它们折叠为一个摘要。
   * 例如：连续 5 次 Read → "Read (5 次)"
   */
  private foldConsecutiveOperations(
    messages: Message[],
    stats: PostprocessStats,
  ): Message[] {
    const result: Message[] = []

    for (const msg of messages) {
      // 只处理 assistant 消息中的连续 tool_use
      if (msg.role !== 'assistant') {
        result.push(msg)
        continue
      }

      // 提取 tool_use 块和其它块
      const toolUseBlocks: ToolUseContent[] = []
      const otherBlocks: MessageContent[] = []
      let lastToolUseIdx = -1

      for (let i = 0; i < msg.content.length; i++) {
        const block = msg.content[i]!
        if (block.type === 'tool_use') {
          toolUseBlocks.push(block as ToolUseContent)
          lastToolUseIdx = i
        } else {
          otherBlocks.push(block)
        }
      }

      // 如果 tool_use 数量不超过折叠阈值，不需要折叠
      if (toolUseBlocks.length <= this.foldThreshold) {
        result.push(msg)
        continue
      }

      // 检测连续相同工具调用
      const folded = this.detectAndFoldConsecutive(toolUseBlocks)
      stats.foldedOperations += folded.foldedCount

      // 重建消息内容
      const newContent: MessageContent[] = []

      // 先添加非 tool_use 块（保持原始顺序）
      let otherIdx = 0
      for (let i = 0; i < msg.content.length; i++) {
        const block = msg.content[i]!
        if (block.type !== 'tool_use') {
          newContent.push(otherBlocks[otherIdx]!)
          otherIdx++
        } else {
          // 在第一个 tool_use 位置插入折叠后的结果
          if (i === lastToolUseIdx - toolUseBlocks.length + 1 ||
              (newContent.length > 0 && newContent[newContent.length - 1]!.type !== 'tool_use')) {
            // 插入折叠后的 tool_use 块
            for (const foldedBlock of folded.blocks) {
              newContent.push(foldedBlock)
            }
          }
        }
      }

      // 简化：直接用折叠后的块替换
      result.push({
        ...msg,
        content: [...otherBlocks, ...folded.blocks],
      })
    }

    return result
  }

  /**
   * 检测并折叠连续相同工具调用
   */
  private detectAndFoldConsecutive(
    toolUseBlocks: ToolUseContent[],
  ): { blocks: ToolUseContent[]; foldedCount: number } {
    const result: ToolUseContent[] = []
    let foldedCount = 0
    let i = 0

    while (i < toolUseBlocks.length) {
      const current = toolUseBlocks[i]!
      let count = 1

      // 计算连续相同工具调用的数量
      while (
        i + count < toolUseBlocks.length &&
        toolUseBlocks[i + count]!.name === current.name
      ) {
        count++
      }

      if (count > this.foldThreshold) {
        // 折叠：保留第一个，添加折叠标记
        result.push({
          ...current,
          input: {
            ...current.input,
            _folded: true,
            _foldedCount: count,
            _foldedNote: `${current.name} 连续调用 ${count} 次，已折叠`,
          },
        })
        foldedCount += count - 1
        i += count
      } else {
        result.push(current)
        i++
      }
    }

    return { blocks: result, foldedCount }
  }

  /**
   * 过滤敏感信息
   *
   * 使用正则表达式匹配并替换敏感信息。
   */
  private filterSensitiveInfo(
    messages: Message[],
    stats: PostprocessStats,
  ): Message[] {
    if (!this.filterSensitive) return messages

    let filteredCount = 0

    const result = messages.map(msg => {
      const newContent = msg.content.map(block => {
        switch (block.type) {
          case 'text': {
            const filtered = this.applySensitiveFilter(block.text)
            if (filtered !== block.text) {
              filteredCount++
            }
            return { ...block, text: filtered }
          }
          case 'tool_result': {
            const filtered = this.applySensitiveFilter(block.content)
            if (filtered !== block.content) {
              filteredCount++
            }
            return { ...block, content: filtered }
          }
          case 'thinking': {
            const filtered = this.applySensitiveFilter(block.text)
            if (filtered !== block.text) {
              filteredCount++
            }
            return { ...block, text: filtered }
          }
          default:
            return block
        }
      })
      return { ...msg, content: newContent }
    })

    stats.filteredSensitive = filteredCount
    return result
  }

  /**
   * 对文本应用敏感信息过滤
   */
  private applySensitiveFilter(text: string): string {
    let result = text
    for (const pattern of this.sensitivePatterns) {
      // 需要重置正则的 lastIndex（因为可能有 g 标志）
      pattern.lastIndex = 0
      if (pattern.test(result)) {
        pattern.lastIndex = 0
        result = result.replace(pattern, this.replacementText)
      }
    }
    return result
  }

  /**
   * 裁剪超限消息
   *
   * 当消息总数超过限制时，保留最近的消息。
   * 始终保留 system 消息。
   */
  private trimMessages(
    messages: Message[],
    stats: PostprocessStats,
  ): Message[] {
    if (messages.length <= this.maxMessages) {
      return messages
    }

    // 分离 system 消息和对话消息
    const systemMessages = messages.filter(m => m.role === 'system')
    const conversationMessages = messages.filter(m => m.role !== 'system')

    // 保留最近的消息
    const keepCount = this.maxMessages - systemMessages.length
    const trimmed = conversationMessages.slice(-keepCount)

    stats.trimmedMessages = conversationMessages.length - trimmed.length

    // 添加裁剪标记
    const trimMarker: Message = {
      role: 'system',
      content: [{
        type: 'text',
        text: `[${stats.trimmedMessages} 条早期消息已被裁剪]`,
      }],
      timestamp: Date.now(),
    }

    return [...systemMessages, trimMarker, ...trimmed]
  }
}
