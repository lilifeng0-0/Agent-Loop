/**
 * TodoStore — 任务数据存储
 *
 * 管理任务列表的 CRUD 操作，使用内存 Map 存储，支持 JSON 文件持久化。
 * 为 TodoTool 提供底层数据支撑。
 *
 * @module tools/todo-store
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('TodoStore')

/** 任务状态 */
export type TodoStatus = 'pending' | 'in_progress' | 'completed'

/** 任务优先级 */
export type TodoPriority = 'high' | 'medium' | 'low'

/** 任务项 */
export interface TodoItem {
  /** 任务 ID */
  id: string
  /** 任务内容 */
  content: string
  /** 任务状态 */
  status: TodoStatus
  /** 优先级 */
  priority: TodoPriority
  /** 创建时间（时间戳） */
  createdAt: number
  /** 更新时间（时间戳） */
  updatedAt: number
}

/** ID 生成计数器 */
let idCounter = 0

/**
 * 生成唯一任务 ID
 *
 * 格式：`todo-{timestamp}-{counter}`
 *
 * @returns 唯一的任务 ID 字符串
 */
function generateId(): string {
  return `todo-${Date.now()}-${idCounter++}`
}

/** 优先级排序权重映射（数值越小优先级越高） */
const PRIORITY_WEIGHT: Record<TodoPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

/** 状态排序权重映射（pending → in_progress → completed） */
const STATUS_WEIGHT: Record<TodoStatus, number> = {
  pending: 0,
  in_progress: 1,
  completed: 2,
}

/**
 * 任务存储
 *
 * 使用内存 Map 管理任务列表，提供完整的 CRUD 操作。
 * 支持 JSON 文件持久化：构造时加载，变更时自动保存。
 * 列表输出按优先级和状态排序。
 */
export class TodoStore {
  /** 任务映射（id → TodoItem） */
  private items: Map<string, TodoItem> = new Map()

  /** 持久化文件路径（可选） */
  private filePath: string | undefined

  constructor(filePath?: string) {
    this.filePath = filePath
    if (filePath) {
      this.load().catch(err => {
        logger.warn('加载持久化数据失败:', err)
      })
    }
  }

  /**
   * 从 JSON 文件加载任务
   */
  private async load(): Promise<void> {
    if (!this.filePath) return
    try {
      if (!existsSync(this.filePath)) return
      const content = await readFile(this.filePath, 'utf-8')
      const data = JSON.parse(content) as TodoItem[]
      if (!Array.isArray(data)) return
      for (const item of data) {
        if (item.id && item.content) {
          this.items.set(item.id, item)
        }
      }
      // 恢复 ID 计数器
      let maxCounter = 0
      for (const item of this.items.values()) {
        const match = item.id.match(/^todo-\d+-(\d+)$/)
        if (match) {
          const counter = parseInt(match[1]!, 10)
          if (counter > maxCounter) maxCounter = counter
        }
      }
      idCounter = Math.max(idCounter, maxCounter)
    } catch (err) {
      logger.warn('加载持久化数据失败:', err)
    }
  }

  /**
   * 保存任务到 JSON 文件
   */
  private async save(): Promise<void> {
    if (!this.filePath) return
    try {
      const dir = dirname(this.filePath)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }
      const data = Array.from(this.items.values())
      await writeFile(this.filePath, JSON.stringify(data, null, 2), 'utf-8')
    } catch (err) {
      logger.warn('保存持久化数据失败:', err)
    }
  }

  /**
   * 创建新任务
   *
   * @param content 任务内容
   * @param priority 优先级，默认 medium
   * @returns 新创建的任务项
   */
  create(content: string, priority: TodoPriority = 'medium'): TodoItem {
    const now = Date.now()
    const item: TodoItem = {
      id: generateId(),
      content,
      status: 'pending',
      priority,
      createdAt: now,
      updatedAt: now,
    }
    this.items.set(item.id, item)
    this.save()
    return item
  }

  /**
   * 更新任务
   *
   * @param id 任务 ID
   * @param updates 要更新的字段（content、status、priority）
   * @returns 更新后的任务项，任务不存在则返回 null
   */
  update(id: string, updates: Partial<Pick<TodoItem, 'content' | 'status' | 'priority'>>): TodoItem | null {
    const item = this.items.get(id)
    if (!item) {
      return null
    }

    // 应用更新
    if (updates.content !== undefined) {
      item.content = updates.content
    }
    if (updates.status !== undefined) {
      item.status = updates.status
    }
    if (updates.priority !== undefined) {
      item.priority = updates.priority
    }
    item.updatedAt = Date.now()

    this.save()
    return item
  }

  /**
   * 获取所有任务列表
   *
   * 按优先级（high → medium → low）和状态（pending → in_progress → completed）排序。
   *
   * @returns 排序后的任务列表
   */
  list(): TodoItem[] {
    return Array.from(this.items.values()).sort((a, b) => {
      // 先按状态排序
      const statusDiff = STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status]
      if (statusDiff !== 0) return statusDiff
      // 再按优先级排序
      const priorityDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
      if (priorityDiff !== 0) return priorityDiff
      // 最后按创建时间排序
      return a.createdAt - b.createdAt
    })
  }

  /**
   * 删除任务
   *
   * @param id 任务 ID
   * @returns 是否删除成功
   */
  delete(id: string): boolean {
    const deleted = this.items.delete(id)
    if (deleted) this.save()
    return deleted
  }

  /**
   * 获取单个任务
   *
   * @param id 任务 ID
   * @returns 任务项，不存在则返回 undefined
   */
  get(id: string): TodoItem | undefined {
    return this.items.get(id)
  }

  /**
   * 清空所有任务
   */
  clear(): void {
    this.items.clear()
    this.save()
  }

  /**
   * 获取任务数量
   */
  get size(): number {
    return this.items.size
  }
}