/**
 * MessageNormalizer — 消息规范化器
 *
 * 修复 DeepSeek/OpenAI API 的常见格式问题：
 * 1. 截断的 JSON 参数修复（流式中途断开时常见）
 * 2. 工具调用配对修复（每个 tool_call 必须有对应的 tool result）
 * 3. 孤立 tool result 消息处理
 * 4. DeepSeek reasoning_content 键必须存在
 *
 * 参考 Reasonix 的 provider.NormalizeMessages() 和 closeTruncatedJSON()
 *
 * @module engine/message-normalizer
 */

import type { Message, MessageContent, ToolUseContent, ToolResultContent } from '../types/message.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('MessageNormalizer')

/**
 * 修复截断的 JSON 字符串
 *
 * 最佳努力补全被截断的 JSON：
 * - 未关闭的字符串（缺少闭合引号）
 * - 未关闭的对象/数组（缺少闭合花括号/方括号）
 * - 悬挂的逗号/冒号
 * - 仍然无效的降级为 '{}'
 *
 * 参考 Reasonix 的 closeTruncatedJSON()
 *
 * @param s - 可能被截断的 JSON 字符串
 * @returns 修复后的有效 JSON 字符串，或 '{}'（无法修复时）
 */
export function closeTruncatedJSON(s: string): string {
  if (!s || s.trim() === '') return '{}'

  // 先尝试直接解析
  try {
    JSON.parse(s)
    return s // 已经是有效 JSON
  } catch {
    // 需要修复
  }

  // 追踪未闭合的括号
  const stack: string[] = []
  let inStr = false
  let esc = false

  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) {
        esc = false
      } else if (c === '\\') {
        esc = true
      } else if (c === '"') {
        inStr = false
      }
      continue
    }
    switch (c) {
      case '"':
        inStr = true
        break
      case '{':
        stack.push('}')
        break
      case '[':
        stack.push(']')
        break
      case '}':
      case ']':
        if (stack.length > 0) stack.pop()
        break
    }
  }

  let out = s
  // 处理未完成的转义
  if (esc) {
    out = out.slice(0, -1)
  }
  // 处理未关闭的字符串
  if (inStr) {
    out += '"'
  }
  // 去除尾部悬挂的逗号和冒号
  let trimmed = out.trimEnd()
  if (trimmed.endsWith(',')) {
    out = trimmed.slice(0, -1)
  } else if (trimmed.endsWith(':')) {
    out = trimmed + 'null'
  }
  // 关闭未闭合的括号
  for (let i = stack.length - 1; i >= 0; i--) {
    out += stack[i]
  }
  // 验证修复结果
  try {
    JSON.parse(out)
    return out
  } catch {
    return '{}'
  }
}

/**
 * 规范化消息列表
 *
 * 修复工具调用配对问题：
 * - 每个 assistant tool_calls 必须有对应的 tool result
 * - 孤立的 tool result 被移除
 * - 截断的工具调用参数被修复
 * - DeepSeek reasoning_content 键必须存在
 *
 * @param messages - 原始消息列表
 * @param isDeepSeek - 是否为 DeepSeek Provider
 * @returns 规范化后的消息列表
 */
export function normalizeMessages(messages: Message[], isDeepSeek?: boolean): Message[] {
  // 快速路径：如果消息格式正确，直接返回
  if (isWellFormed(messages)) {
    return messages
  }

  logger.info('消息格式不规范，开始规范化...')

  // 收集所有 tool_use 的 ID
  const toolUseIds = new Set<string>()
  for (const msg of messages) {
    if (msg.role === 'assistant') {
      for (const block of msg.content) {
        if (block.type === 'tool_use') {
          toolUseIds.add((block as ToolUseContent).id)
        }
      }
    }
  }

  // 收集所有 tool_result 对应的 toolUseId
  const toolResultIds = new Set<string>()
  for (const msg of messages) {
    if (msg.role === 'user') {
      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          toolResultIds.add((block as ToolResultContent).toolUseId)
        }
      }
    }
  }

  const out: Message[] = []
  let i = 0

  while (i < messages.length) {
    const msg = messages[i]!

    // 处理 assistant 消息中的 tool_use
    if (msg.role === 'assistant') {
      const toolUses = msg.content.filter(
        (block): block is ToolUseContent => block.type === 'tool_use',
      )

      if (toolUses.length > 0) {
        // 修复截断的工具调用参数
        const fixedContent: MessageContent[] = msg.content.map(block => {
          if (block.type === 'tool_use') {
            const tu = block as ToolUseContent
            const inputStr = JSON.stringify(tu.input)
            // 检查是否是截断的 JSON
            if (inputStr && !isValidJSON(inputStr)) {
              const fixed = closeTruncatedJSON(inputStr)
              try {
                const parsed = JSON.parse(fixed)
                logger.debug(`修复截断的工具调用参数: toolUseId=${tu.id}, name=${tu.name}`)
                return { ...tu, input: parsed } as ToolUseContent
              } catch {
                logger.warn(`无法修复截断的工具调用参数: toolUseId=${tu.id}, name=${tu.name}，降级为空对象`)
                return { ...tu, input: {} } as ToolUseContent
              }
            }
          }
          return block
        })

        out.push({
          role: msg.role,
          content: fixedContent,
          timestamp: msg.timestamp,
          usage: msg.usage,
          stopReason: msg.stopReason,
          nonCompressible: msg.nonCompressible,
        })

        // 检查后续是否有对应的 tool_result
        // 收集紧跟在 assistant tool_use 后的 user 消息中的 tool_result
        const matchedToolResultIds = new Set<string>()
        let j = i + 1
        while (j < messages.length && messages[j]!.role === 'user') {
          const userMsg = messages[j]!
          const hasToolResult = userMsg.content.some(b => b.type === 'tool_result')
          if (!hasToolResult) break

          // 过滤掉孤立的 tool_result（没有对应的 tool_use）
          const filteredContent = userMsg.content.filter(block => {
            if (block.type === 'tool_result') {
              const tr = block as ToolResultContent
              if (!toolUseIds.has(tr.toolUseId)) {
                logger.debug(`移除孤立的 tool_result: toolUseId=${tr.toolUseId}`)
                return false
              }
              matchedToolResultIds.add(tr.toolUseId)
            }
            return true
          })

          if (filteredContent.length > 0) {
            out.push({
              role: userMsg.role,
              content: filteredContent,
              timestamp: userMsg.timestamp,
              usage: userMsg.usage,
              stopReason: userMsg.stopReason,
              nonCompressible: userMsg.nonCompressible,
            })
          }
          j++
        }

        // 为缺失的 tool_result 回填占位符
        for (const tu of toolUses) {
          if (!matchedToolResultIds.has(tu.id) && !toolResultIds.has(tu.id)) {
            logger.debug(`回填缺失的 tool_result: toolUseId=${tu.id}, name=${tu.name}`)
            out.push({
              role: 'user',
              content: [{
                type: 'tool_result' as const,
                toolUseId: tu.id,
                content: JSON.stringify({ error: '工具调用结果缺失，已被 MessageNormalizer 回填' }),
                isError: true,
              }],
              timestamp: Date.now(),
            })
          }
        }

        i = j
        continue
      }
    }

    // 处理孤立的 tool_result（不在 assistant tool_use 之后的 user 消息中）
    if (msg.role === 'user') {
      const hasOrphanResult = msg.content.some(
        block => block.type === 'tool_result' && !toolUseIds.has((block as ToolResultContent).toolUseId),
      )
      if (hasOrphanResult) {
        const filteredContent = msg.content.filter(block => {
          if (block.type === 'tool_result') {
            const tr = block as ToolResultContent
            if (!toolUseIds.has(tr.toolUseId)) {
              logger.debug(`移除孤立的 tool_result: toolUseId=${tr.toolUseId}`)
              return false
            }
          }
          return true
        })
        if (filteredContent.length > 0) {
          out.push({
            role: msg.role,
            content: filteredContent,
            timestamp: msg.timestamp,
            usage: msg.usage,
            stopReason: msg.stopReason,
            nonCompressible: msg.nonCompressible,
          })
        }
        i++
        continue
      }
    }

    out.push(msg)
    i++
  }

  // DeepSeek reasoning_content 处理
  // skill-canvas 的 ThinkingContent 已经在 content 数组中，
  // OpenAI 客户端在 convertMessages 中需要确保正确传递
  // 此处不做额外处理，由 OpenAI 客户端负责

  logger.info(`消息规范化完成: 输入 ${messages.length} 条，输出 ${out.length} 条`)
  return out
}

/**
 * 检查消息列表是否格式正确（快速路径）
 *
 * 检查：
 * - 工具调用参数是否有效 JSON
 * - 每个 tool_use 是否有对应的 tool_result
 * - 没有孤立的 tool_result
 *
 * @param messages - 消息列表
 * @returns 是否格式正确
 */
function isWellFormed(messages: Message[]): boolean {
  const toolUseIds = new Set<string>()
  const toolResultIds = new Set<string>()

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!
    if (msg.role === 'assistant') {
      const toolUses = msg.content.filter(
        (b): b is ToolUseContent => b.type === 'tool_use',
      )
      if (toolUses.length > 0) {
        // 检查工具调用参数是否有效
        for (const tu of toolUses) {
          toolUseIds.add(tu.id)
          const inputStr = JSON.stringify(tu.input)
          if (inputStr && !isValidJSON(inputStr)) {
            return false
          }
        }

        // 检查后续是否有对应的 tool_result
        if (i + 1 < messages.length && messages[i + 1]!.role === 'user') {
          const nextMsg = messages[i + 1]!
          const results = nextMsg.content.filter(
            (b): b is ToolResultContent => b.type === 'tool_result',
          )
          if (results.length < toolUses.length) {
            return false
          }
          for (const tr of results) {
            toolResultIds.add(tr.toolUseId)
          }
        } else {
          return false
        }
      }
    }

    if (msg.role === 'user') {
      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          toolResultIds.add((block as ToolResultContent).toolUseId)
        }
      }
    }
  }

  // 检查是否有孤立的 tool_result
  for (const trId of toolResultIds) {
    if (!toolUseIds.has(trId)) {
      return false
    }
  }

  return true
}

/**
 * 检查字符串是否是有效 JSON
 *
 * @param s - 要检查的字符串
 * @returns 是否是有效 JSON
 */
function isValidJSON(s: string): boolean {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}

/**
 * 为 DeepSeek 思考模式准备消息
 *
 * DeepSeek 思考模式要求：
 * - assistant tool_calls 轮次中 reasoning_content 键必须存在
 * - 缺失会 400，空字符串可以
 *
 * 在 OpenAI API 格式中，这需要确保 assistant 消息中
 * 有 reasoning_content 字段（即使为空字符串）。
 * 此函数在 OpenAI 客户端的 convertMessages 中被调用。
 *
 * @param messages - 原始消息列表
 * @returns 处理后的消息列表（确保 thinking 内容被保留）
 */
export function prepareDeepSeekThinkingMessages(messages: Message[]): Message[] {
  // skill-canvas 的 Message 类型中，thinking 内容块已经在 content 数组中
  // OpenAI 客户端需要正确处理 ThinkingContent 块
  // 当前实现中，thinking 块已经在 content 数组中，无需额外处理
  return messages
}
