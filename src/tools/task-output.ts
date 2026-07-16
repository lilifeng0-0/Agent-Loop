/**
 * TaskOutputTool — 后台任务输出查询工具
 *
 * 让 LLM 可以查询后台任务的状态和结果。
 * 支持三种操作：
 * - status：查询任务当前状态
 * - result：获取任务结果（需任务已完成）
 * - wait：等待任务完成并获取结果（带超时）
 *
 * 安全设计：
 * - concurrentSafe = true（只读操作）
 * - 查询不存在的任务返回错误信息
 * - wait 操作有默认超时保护（60 秒）
 *
 * @module tools/task-output
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import type { ForkAgentManager } from '../fork/agent-manager.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('TaskOutput')

/**
 * 后台任务输出查询工具
 *
 * 让 LLM 可以查询 fire-and-forget 模式子 Agent 的状态和结果。
 * 属于只读操作，并发安全。
 */
export class TaskOutputTool implements ToolExecutor {
  name = 'task_output'
  description = '查询后台任务的状态和结果。支持 status（查询状态）、result（获取结果）、wait（等待完成）三种操作。'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      task_id: {
        type: 'string',
        description: '后台任务 ID',
      },
      action: {
        type: 'string',
        enum: ['status', 'result', 'wait'],
        description: '查询状态/获取结果/等待完成',
      },
      timeout: {
        type: 'number',
        description: '等待超时（毫秒，默认 60000）',
      },
    },
    required: ['task_id', 'action'],
  }

  /** ForkAgentManager 实例（用于查询后台任务） */
  private manager: ForkAgentManager

  constructor(manager: ForkAgentManager) {
    this.manager = manager
  }

  async execute(input: Record<string, unknown>, _context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const taskId = input.task_id as string | undefined
    const action = input.action as string | undefined
    const timeout = (input.timeout as number | undefined) ?? 60_000

    // 参数验证
    if (!taskId || typeof taskId !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 task_id',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (!action || !['status', 'result', 'wait'].includes(action)) {
      return {
        success: false,
        output: '错误：action 必须为 status、result 或 wait',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    switch (action) {
      case 'status':
        return this.handleStatus(taskId, startTime)
      case 'result':
        return this.handleResult(taskId, startTime)
      case 'wait':
        return this.handleWait(taskId, timeout, startTime)
      default:
        return {
          success: false,
          output: `错误：未知的 action "${action}"`,
          isError: true,
          duration: Date.now() - startTime,
        }
    }
  }

  /**
   * 查询任务状态
   */
  private handleStatus(taskId: string, startTime: number): ToolExecutionResult {
    const task = this.manager.getBackgroundTask(taskId)

    if (!task) {
      return {
        success: false,
        output: `后台任务 "${taskId}" 不存在`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    const statusInfo = [
      `任务 ID: ${task.taskId}`,
      `描述: ${task.description}`,
      `状态: ${task.status}`,
      `启动时间: ${new Date(task.startedAt).toISOString()}`,
      task.completedAt ? `完成时间: ${new Date(task.completedAt).toISOString()}` : '',
      task.error ? `错误: ${task.error}` : '',
    ].filter(Boolean).join('\n')

    return {
      success: true,
      output: statusInfo,
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 获取任务结果
   */
  private handleResult(taskId: string, startTime: number): ToolExecutionResult {
    const task = this.manager.getBackgroundTask(taskId)

    if (!task) {
      return {
        success: false,
        output: `后台任务 "${taskId}" 不存在`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (task.status === 'running') {
      return {
        success: false,
        output: `后台任务 "${taskId}" 仍在运行中，请使用 wait 操作等待完成`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (task.status === 'error' || task.status === 'timeout') {
      return {
        success: false,
        output: `后台任务 "${taskId}" 执行失败：${task.error ?? '未知错误'}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // completed
    return {
      success: true,
      output: task.result ?? '（任务完成但无输出）',
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 等待任务完成并获取结果
   */
  private async handleWait(taskId: string, timeout: number, startTime: number): Promise<ToolExecutionResult> {
    try {
      const task = await this.manager.waitForBackgroundTask(taskId, timeout)

      if (task.status === 'error' || task.status === 'timeout') {
        return {
          success: false,
          output: `后台任务 "${taskId}" 执行失败：${task.error ?? '未知错误'}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      return {
        success: true,
        output: task.result ?? '（任务完成但无输出）',
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        success: false,
        output: `等待后台任务失败：${error instanceof Error ? error.message : String(error)}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }
}