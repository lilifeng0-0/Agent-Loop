/**
 * 工具执行模块
 *
 * 提供工具调用提取、工具结果验证和变更检测等工具执行相关逻辑。
 * 从 agent-loop.ts 提取，职责单一化。
 *
 * 核心功能：
 * - extractToolCalls() — 从 LLM 响应中提取工具调用
 * - shouldVerify() — 判断工具执行结果是否需要验证
 * - getChangedFiles() — 从工具执行结果中提取变更文件列表
 * - buildToolResultContents() — 构建工具结果消息内容
 * - buildParseErrorResults() — 构建参数解析错误结果
 *
 * @module engine/tool-executor
 */

import type { Message, ToolUseContent, ToolResultContent } from '../types/message.js'
import type { SkillResult } from '../types/context.js'
import { TOOL_THRESHOLDS } from '../config/thresholds.js'

/**
 * 从 LLM 响应中提取工具调用
 *
 * @param message - LLM 响应消息
 * @returns 工具调用列表
 */
export function extractToolCalls(message: Message): ToolUseContent[] {
  return message.content.filter(
    (block): block is ToolUseContent => block.type === 'tool_use',
  )
}

/**
 * 检测 tool_use.input 解析错误
 *
 * P1-4: 检测参数解析错误的工具调用，返回需要向 LLM 报告的错误列表。
 *
 * @param toolCalls - 工具调用列表
 * @returns 参数解析错误的工具调用列表
 */
export function findParseErrorCalls(toolCalls: ToolUseContent[]): ToolUseContent[] {
  return toolCalls.filter(call => call.input && call.input._parseError === true)
}

/**
 * 构建参数解析错误结果
 *
 * P1-4: 对参数解析错误的工具调用，生成错误消息让 LLM 重新生成。
 *
 * @param parseErrorCalls - 参数解析错误的工具调用列表
 * @returns 工具结果内容列表
 */
export function buildParseErrorResults(parseErrorCalls: ToolUseContent[]): ToolResultContent[] {
  return parseErrorCalls.map(call => ({
    type: 'tool_result' as const,
    toolUseId: call.id,
    content: `[参数解析错误] 工具 "${call.name}" 的参数 JSON 解析失败。原始参数: ${(call.input as { rawArguments?: string }).rawArguments ?? '无'}。请检查参数格式并重新生成有效的 JSON。`,
    isError: true,
  }))
}

/**
 * 构建工具结果消息内容
 *
 * 从工具执行输出中提取结果，构建 ToolResultContent 列表。
 *
 * 支持两种输出格式：
 * 1. ToolExecutionSkill 输出格式：{ results: ToolResultItem[] }
 * 2. ToolRuntimePipelineSkill 输出格式：{ results: ToolPipelineResultItem[], totalDuration: number, pipelineSteps: string[] }
 *
 * @param toolOutput - 工具执行输出（已通过 isValidToolOutput 验证）
 * @returns 工具结果内容列表
 */
export function buildToolResultContents(toolOutput: { results: Array<{ toolUseId: string; toolName: string; result: string; isError: boolean }> }): ToolResultContent[] {
  return toolOutput.results.map(r => ({
    type: 'tool_result' as const,
    toolUseId: r.toolUseId,
    content: r.result,
    isError: r.isError,
  }))
}

/**
 * 构建计划模式结果
 *
 * Plan Mode 下不实际执行工具，生成计划描述。
 *
 * @param allowedCalls - 允许执行的工具调用列表
 * @returns 计划模式下的工具结果内容列表
 */
export function buildPlanModeResults(allowedCalls: ToolUseContent[]): ToolResultContent[] {
  return allowedCalls.map(call => ({
    type: 'tool_result' as const,
    toolUseId: call.id,
    content: `[Plan Mode] 计划执行工具 ${call.name}，参数: ${JSON.stringify(call.input)}。等待用户确认后执行。`,
    isError: false,
  }))
}

/**
 * 判断工具执行结果是否需要验证
 *
 * V3 协作层：当工具执行结果涉及非平凡变更时触发验证智能体。
 * 触发条件：3+ 文件编辑操作（Write/Edit 工具调用）。
 *
 * @param toolResult - 工具执行结果
 * @returns 是否需要验证
 */
export function shouldVerify(toolResult: SkillResult): boolean {
  if (!toolResult.success || !toolResult.output) return false
  // 安全：通过类型守卫检查 results 字段
  const output = toolResult.output
  if (typeof output !== 'object' || output === null || !('results' in output)) return false
  const results = (output as Record<string, unknown>).results
  if (!Array.isArray(results)) return false

  // 非平凡实现：3+ 文件编辑、后端/API 变更
  const writeTools = results.filter((r: unknown) => {
    if (typeof r === 'object' && r !== null && 'toolName' in r) {
      const name = (r as Record<string, unknown>).toolName
      return name === 'Write' || name === 'Edit'
    }
    return false
  })
  return writeTools.length >= TOOL_THRESHOLDS.WRITE_TOOL_CONCURRENCY
}

/**
 * 从工具执行结果中提取变更文件列表
 *
 * V3 协作层：提取被 Write/Edit 工具修改的文件路径，
 * 传递给验证智能体进行变更验证。
 *
 * @param toolResult - 工具执行结果
 * @returns 变更文件路径列表
 */
export function getChangedFiles(toolResult: SkillResult): string[] {
  if (!toolResult.success || !toolResult.output) return []
  // 安全：通过类型守卫检查 results 字段
  const rawOutput = toolResult.output
  if (typeof rawOutput !== 'object' || rawOutput === null || !('results' in rawOutput)) return []
  const results = (rawOutput as Record<string, unknown>).results
  if (!Array.isArray(results)) return []

  const changedFiles: string[] = []
  for (const r of results) {
    if (typeof r === 'object' && r !== null && 'toolName' in r) {
      const item = r as Record<string, unknown>
      const toolName = item.toolName
      if (toolName === 'Write' || toolName === 'Edit') {
        // 从工具输入中提取文件路径
        const toolInput = item.toolInput as Record<string, unknown> | undefined
        const filePath = toolInput?.['filePath'] ?? toolInput?.['file_path']
        if (typeof filePath === 'string') {
          changedFiles.push(filePath)
        }
      }
    }
  }
  return changedFiles
}

/**
 * 获取最后一条用户消息
 *
 * 用于 ContextInjector 判断是否加载 DESIGN.md。
 *
 * @param messages - 消息列表
 * @returns 最后一条用户消息的文本内容
 */
export function getLastUserMessage(messages: Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg && msg.role === 'user') {
      // 提取文本内容
      const textParts: string[] = []
      for (const block of msg.content) {
        if (block.type === 'text') {
          textParts.push(block.text)
        }
      }
      return textParts.join('\n') || undefined
    }
  }
  return undefined
}