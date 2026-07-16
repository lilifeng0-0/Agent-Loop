/**
 * Todo 工具 — 任务管理
 *
 * 提供任务的创建、更新、列表和删除操作，
 * 让 Agent 具备自主规划和追踪任务的能力。
 *
 * @module tools/todo
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { TodoStore } from './todo-store.js'
import type { TodoItem, TodoPriority, TodoStatus } from './todo-store.js'

/** 合法的 action 值 */
const VALID_ACTIONS = ['create', 'update', 'list', 'delete'] as const
type TodoAction = typeof VALID_ACTIONS[number]

/** 合法的 status 值 */
const VALID_STATUSES: TodoStatus[] = ['pending', 'in_progress', 'completed']

/** 合法的 priority 值 */
const VALID_PRIORITIES: TodoPriority[] = ['high', 'medium', 'low']

/** 状态显示标记 */
const STATUS_ICON: Record<TodoStatus, string> = {
  pending: '⏳',
  in_progress: '🔄',
  completed: '✅',
}

/** 优先级显示标记 */
const PRIORITY_ICON: Record<TodoPriority, string> = {
  high: '🔴',
  medium: '🟡',
  low: '🟢',
}

/**
 * Todo 工具实现
 *
 * 支持四个 action：create、update、list、delete。
 * 属于写操作，不并发安全。
 */
export class TodoTool implements ToolExecutor {
  name = 'todo'
  description = '任务管理工具：创建、更新、列出和删除任务，支持状态追踪和优先级管理'
  concurrentSafe = false
  inputSchema = {
    type: 'object' as const,
    properties: {
      action: {
        type: 'string' as const,
        enum: VALID_ACTIONS,
        description: '要执行的操作',
      },
      id: {
        type: 'string' as const,
        description: '任务 ID（update/delete 时必需）',
      },
      content: {
        type: 'string' as const,
        description: '任务内容（create 时必需）',
      },
      status: {
        type: 'string' as const,
        enum: VALID_STATUSES,
        description: '任务状态（update 时使用）',
      },
      priority: {
        type: 'string' as const,
        enum: VALID_PRIORITIES,
        description: '任务优先级（create 时可选，默认 medium）',
      },
    },
    required: ['action'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const store = this.getStore(context)

    // 提取参数
    const action = input.action as string | undefined

    // 参数验证：action 必需
    if (!action || !VALID_ACTIONS.includes(action as TodoAction)) {
      return {
        success: false,
        output: `错误：无效的 action "${action ?? ''}"，合法值为：${VALID_ACTIONS.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 分发到对应的 action 处理
    let result: ToolExecutionResult

    switch (action as TodoAction) {
      case 'create':
        result = this.handleCreate(input, store, startTime)
        break
      case 'update':
        result = this.handleUpdate(input, store, startTime)
        break
      case 'list':
        result = this.handleList(store, startTime)
        break
      case 'delete':
        result = this.handleDelete(input, store, startTime)
        break
    }

    return result
  }

  /**
   * 处理 create 操作
   */
  private handleCreate(input: Record<string, unknown>, store: TodoStore, startTime: number): ToolExecutionResult {
    const content = input.content as string | undefined

    // content 必需
    if (!content || typeof content !== 'string' || content.trim().length === 0) {
      return {
        success: false,
        output: '错误：create 操作缺少必需参数 content（任务内容不能为空）',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // priority 可选，默认 medium
    const priority = input.priority as string | undefined
    if (priority && !VALID_PRIORITIES.includes(priority as TodoPriority)) {
      return {
        success: false,
        output: `错误：无效的 priority "${priority}"，合法值为：${VALID_PRIORITIES.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    const item = store.create(content.trim(), (priority as TodoPriority) ?? 'medium')

    return {
      success: true,
      output: this.formatItem(item, true),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 update 操作
   */
  private handleUpdate(input: Record<string, unknown>, store: TodoStore, startTime: number): ToolExecutionResult {
    const id = input.id as string | undefined

    // id 必需
    if (!id || typeof id !== 'string') {
      return {
        success: false,
        output: '错误：update 操作缺少必需参数 id',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 验证 status（如果提供）
    const status = input.status as string | undefined
    if (status && !VALID_STATUSES.includes(status as TodoStatus)) {
      return {
        success: false,
        output: `错误：无效的 status "${status}"，合法值为：${VALID_STATUSES.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 验证 priority（如果提供）
    const priority = input.priority as string | undefined
    if (priority && !VALID_PRIORITIES.includes(priority as TodoPriority)) {
      return {
        success: false,
        output: `错误：无效的 priority "${priority}"，合法值为：${VALID_PRIORITIES.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 至少提供一个更新字段
    const content = input.content as string | undefined
    if (!content && !status && !priority) {
      return {
        success: false,
        output: '错误：update 操作至少需要提供一个更新字段（content、status 或 priority）',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 构建更新对象
    const updates: Partial<Pick<TodoItem, 'content' | 'status' | 'priority'>> = {}
    if (content) updates.content = content.trim()
    if (status) updates.status = status as TodoStatus
    if (priority) updates.priority = priority as TodoPriority

    const updated = store.update(id, updates)

    if (!updated) {
      return {
        success: false,
        output: `错误：任务 "${id}" 不存在`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    return {
      success: true,
      output: this.formatItem(updated, true),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 list 操作
   */
  private handleList(store: TodoStore, startTime: number): ToolExecutionResult {
    const items = store.list()

    if (items.length === 0) {
      return {
        success: true,
        output: '（暂无任务）',
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    const lines = items.map((item, index) => this.formatItem(item, false, index + 1))
    const summary = `\n共 ${items.length} 个任务（待办 ${items.filter(i => i.status === 'pending').length} / 进行中 ${items.filter(i => i.status === 'in_progress').length} / 已完成 ${items.filter(i => i.status === 'completed').length}）`

    return {
      success: true,
      output: lines.join('\n') + summary,
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 delete 操作
   */
  private handleDelete(input: Record<string, unknown>, store: TodoStore, startTime: number): ToolExecutionResult {
    const id = input.id as string | undefined

    // id 必需
    if (!id || typeof id !== 'string') {
      return {
        success: false,
        output: '错误：delete 操作缺少必需参数 id',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    const deleted = store.delete(id)

    if (!deleted) {
      return {
        success: false,
        output: `错误：任务 "${id}" 不存在`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    return {
      success: true,
      output: `已删除任务 ${id}`,
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 获取 TodoStore 实例
   *
   * 优先从 context 中获取共享实例，否则创建新的实例。
   */
  private getStore(context: ToolExecutionContext): TodoStore {
    return context.todoStore ?? new TodoStore()
  }

  /**
   * 格式化单个任务项
   *
   * @param item 任务项
   * @param verbose 是否输出详细信息（包含 ID 和时间戳）
   * @param index 序号（列表显示时使用）
   */
  private formatItem(item: TodoItem, verbose: boolean, index?: number): string {
    const prefix = index !== undefined ? `${index}. ` : ''
    const statusIcon = STATUS_ICON[item.status]
    const priorityIcon = PRIORITY_ICON[item.priority]

    let line = `${prefix}${statusIcon} [${item.status}] ${priorityIcon} ${item.content}`

    if (verbose) {
      line += `\n   ID: ${item.id} | 优先级: ${item.priority} | 创建: ${new Date(item.createdAt).toISOString()} | 更新: ${new Date(item.updatedAt).toISOString()}`
    }

    return line
  }
}