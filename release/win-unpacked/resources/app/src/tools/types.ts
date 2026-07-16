/**
 * 工具执行器类型定义
 *
 * 定义工具执行器接口、执行结果和执行上下文，
 * 是所有工具实现的基础契约。
 *
 * @module tools/types
 */

import type { TodoStore } from './todo-store.js'
import type { MessageBus } from '../engine/message-bus.js'

/** 工具执行结果 */
export interface ToolExecutionResult {
  /** 是否成功 */
  success: boolean
  /** 输出内容 */
  output: string
  /** 是否为错误 */
  isError: boolean
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否需要用户确认后才能执行（用于危险操作） */
  requiresConfirmation?: boolean
}

/** 工具执行器接口 */
export interface ToolExecutor {
  /** 工具名称 */
  name: string
  /** 工具描述 */
  description: string
  /** 输入 Schema */
  inputSchema: Record<string, unknown>
  /** 是否为并发安全工具（只读） */
  concurrentSafe: boolean
  /** 执行工具 */
  execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult>
}

/** 工具执行上下文 */
export interface ToolExecutionContext {
  /** 工作目录 */
  workingDirectory: string
  /** 会话 ID */
  sessionId: string
  /** 最大输出长度（字符） */
  maxOutputLength: number
  /** Todo 存储（可选，供 TodoTool 使用） */
  todoStore?: TodoStore
  /** MessageBus 实例（可选，供工具发布/订阅消息） */
  messageBus?: MessageBus
}