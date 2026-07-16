/**
 * CronScheduler — 定时任务调度器
 *
 * 解析 cron 表达式，定时执行 prompt。
 * 支持 recurring 和 one-shot 两种模式。
 * 持久化到 .claude/scheduled_tasks.json。
 *
 * 画布上体现为"定时触发"节点，可连接任何工作流。
 * 这是 EvoForge 独特价值：定时触发→数据采集→分析→通知串成完整流水线。
 *
 * @module tools/cron-scheduler
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import type {
  CronTask,
  CronMode,

  ParsedCronExpression,
  CronSchedulerConfig,
  CronTaskStore,
} from './cron-types.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('CronScheduler')

const SCHEDULED_TASKS_DIR = '.claude'
const SCHEDULED_TASKS_FILE = 'scheduled_tasks.json'

const _toolsConfig = getConfig().tools
const DEFAULT_TICK_INTERVAL = _toolsConfig.cronTickInterval
const DEFAULT_MAX_CONCURRENCY = _toolsConfig.cronMaxConcurrency

// ─── Cron 表达式解析 ─────────────────────────────────────────

/**
 * 解析 5 字段 cron 表达式
 *
 * 格式: 分 时 日 月 周
 * 支持的语法:
 * - 星号 — 任意值
 * - 数字 — 精确值
 * - 逗号分隔 — 列表 (如 1,3,5)
 * - 短横线 — 范围 (如 1-5)
 * - 星号斜杠数字 — 步进 (如 每5分钟)
 * - 范围斜杠步进 — 范围+步进 (如 1到5每2步)
 *
 * @param expression - 5 字段 cron 表达式
 * @returns 解析结果
 * @throws 表达式格式无效时抛出错误
 */
export function parseCronExpression(expression: string): ParsedCronExpression {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new Error(
      `Cron 表达式 "${expression}" 必须包含 5 个字段（分 时 日 月 周），实际 ${fields.length} 个`,
    )
  }

  const [minuteStr, hourStr, dayOfMonthStr, monthStr, dayOfWeekStr] = fields

  return {
    minute: parseField(minuteStr ?? '', 0, 59, '分钟'),
    hour: parseField(hourStr ?? '', 0, 23, '小时'),
    dayOfMonth: parseField(dayOfMonthStr ?? '', 1, 31, '日'),
    month: parseField(monthStr ?? '', 1, 12, '月'),
    dayOfWeek: parseField(dayOfWeekStr ?? '', 0, 6, '周'),
  }
}

/**
 * 解析单个 cron 字段
 */
function parseField(field: string, min: number, max: number, fieldName: string): number[] {
  const values = new Set<number>()

  // 处理列表（逗号分隔）
  const parts = field.split(',')
  for (const part of parts) {
    const trimmed = part.trim()

    // 步进模式：*/N 或 range/N
    if (trimmed.includes('/')) {
      const [rangeStr, stepStr] = trimmed.split('/')
      const step = parseInt(stepStr ?? '', 10)
      if (isNaN(step) || step <= 0) {
        throw new Error(`Cron ${fieldName}字段步进值无效: "${stepStr}"`)
      }

      let rangeMin = min
      let rangeMax = max

      if (rangeStr !== '*') {
        const [rangeStartStr, rangeEndStr] = (rangeStr ?? '').split('-')
        rangeMin = parseInt(rangeStartStr ?? '', 10)
        rangeMax = rangeEndStr ? parseInt(rangeEndStr, 10) : rangeMin
        if (isNaN(rangeMin) || isNaN(rangeMax)) {
          throw new Error(`Cron ${fieldName}字段范围无效: "${rangeStr}"`)
        }
      }

      for (let i = rangeMin; i <= rangeMax; i += step) {
        if (i >= min && i <= max) {
          values.add(i)
        }
      }
      continue
    }

    // 范围模式：N-M
    if (trimmed.includes('-')) {
      const [startStr, endStr] = trimmed.split('-')
      const start = parseInt(startStr ?? '', 10)
      const end = parseInt(endStr ?? '', 10)
      if (isNaN(start) || isNaN(end)) {
        throw new Error(`Cron ${fieldName}字段范围无效: "${trimmed}"`)
      }
      for (let i = start; i <= end; i++) {
        if (i >= min && i <= max) {
          values.add(i)
        }
      }
      continue
    }

    // 通配符 *
    if (trimmed === '*') {
      for (let i = min; i <= max; i++) {
        values.add(i)
      }
      continue
    }

    // 精确值
    const val = parseInt(trimmed, 10)
    if (isNaN(val)) {
      throw new Error(`Cron ${fieldName}字段值无效: "${trimmed}"`)
    }
    if (val < min || val > max) {
      throw new Error(`Cron ${fieldName}字段值超出范围: ${val}（范围 ${min}-${max}）`)
    }
    values.add(val)
  }

  return Array.from(values).sort((a, b) => a - b)
}

/**
 * 计算 cron 表达式的下次执行时间
 *
 * @param parsed - 解析后的 cron 表达式
 * @param after - 起始时间戳（毫秒），默认当前时间
 * @returns 下次执行时间戳（毫秒）
 */
export function getNextRunTime(parsed: ParsedCronExpression, after: number = Date.now()): number {
  // P2-16 修复：预检查空集合，避免 while 循环无限搜索
  // 如果任一字段为空数组，说明 cron 表达式永远不会匹配任何时间，
  // 直接返回 Infinity 而不是进入无意义的搜索循环
  if (
    parsed.minute.length === 0 ||
    parsed.hour.length === 0 ||
    parsed.dayOfMonth.length === 0 ||
    parsed.month.length === 0 ||
    parsed.dayOfWeek.length === 0
  ) {
    return Infinity
  }

  const startDate = new Date(after + 1000) // 从下一秒开始查找
  let current = new Date(startDate)

  // 最大搜索 2 年（避免极端 cron 表达式导致长时间搜索）
  const maxDate = new Date(after + 2 * 365 * 24 * 60 * 60 * 1000)

  while (current <= maxDate) {
    // 检查月
    if (!parsed.month.includes(current.getMonth() + 1)) {
      // 跳到下一个有效月
      current.setMonth(current.getMonth() + 1)
      current.setDate(1)
      current.setHours(0, 0, 0, 0)
      continue
    }

    // 检查日
    if (!parsed.dayOfMonth.includes(current.getDate())) {
      current.setDate(current.getDate() + 1)
      current.setHours(0, 0, 0, 0)
      continue
    }

    // 检查周几
    if (!parsed.dayOfWeek.includes(current.getDay())) {
      current.setDate(current.getDate() + 1)
      current.setHours(0, 0, 0, 0)
      continue
    }

    // 检查小时
    if (!parsed.hour.includes(current.getHours())) {
      current.setHours(current.getHours() + 1, 0, 0, 0)
      continue
    }

    // 检查分钟
    if (!parsed.minute.includes(current.getMinutes())) {
      current.setMinutes(current.getMinutes() + 1, 0, 0)
      continue
    }

    // 所有字段都匹配
    return current.getTime()
  }

  // 未找到有效时间，返回 Infinity
  return Infinity
}

// ─── CronScheduler 实现 ──────────────────────────────────────────

/**
 * 定时任务调度器
 *
 * 解析 cron 表达式，定时执行 prompt。
 * 支持 recurring 和 one-shot 两种模式。
 * 持久化到 .claude/scheduled_tasks.json。
 *
 * @example
 * const scheduler = new CronScheduler({
 *   projectRoot: '/path/to/project',
 *   onExecute: async (task) => {
 *     return { taskId: task.id, executedAt: Date.now(), success: true, duration: 100 }
 *   },
 * })
 *
 * const taskId = scheduler.addTask({
 *   expression: '0 * * * *',
 *   prompt: '检查服务状态',
 *   mode: 'recurring',
 * })
 *
 * scheduler.start()
 */
export class CronScheduler {
  /** 配置 */
  private readonly config: Required<CronSchedulerConfig>

  /** 已注册的任务映射（taskId → CronTask） */
  private readonly tasks: Map<string, CronTask> = new Map()

  /** 解析后的 cron 表达式缓存（taskId → ParsedCronExpression） */
  private readonly parsedExpressions: Map<string, ParsedCronExpression> = new Map()

  /** 调度定时器 */
  private tickTimer: ReturnType<typeof setInterval> | null = null

  /** 是否正在运行 */
  private running = false

  /** P1-11 修复：正在执行中的任务 ID 集合，防止重叠执行 */
  private executingTaskIds: Set<string> = new Set()

  /** 自增任务 ID 计数器 */
  private taskCounter = 0

  constructor(config: CronSchedulerConfig) {
    this.config = {
      projectRoot: config.projectRoot,
      onExecute: config.onExecute,
      tickInterval: config.tickInterval ?? DEFAULT_TICK_INTERVAL,
      maxConcurrency: config.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
    }
  }

  // ─── 生命周期管理 ─────────────────────────────────────

  /**
   * 启动调度器
   *
   * 加载持久化的任务，启动定时检查循环。
   */
  async start(): Promise<void> {
    if (this.running) return

    // 加载持久化的任务
    await this.loadTasks()

    // 计算所有任务的下次执行时间
    for (const [taskId, task] of this.tasks) {
      if (task.status === 'active') {
        this.updateNextRunTime(taskId)
      }
    }

    // 启动定时检查
    this.running = true
    this.tickTimer = setInterval(() => {
      this.tick().catch(err => {
        logger.warn('tick 执行失败:', err)
      })
    }, this.config.tickInterval)
  }

  /**
   * 停止调度器
   *
   * 停止定时检查，持久化当前任务状态。
   */
  async stop(): Promise<void> {
    if (!this.running) return

    this.running = false

    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }

    // 清理防抖保存定时器，避免 stop 后仍触发保存
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    // 持久化当前任务状态
    await this.saveTasks()
  }

  /**
   * 检查调度器是否正在运行
   */
  isRunning(): boolean {
    return this.running
  }

  // ─── 任务管理 ─────────────────────────────────────────

  /**
   * 添加定时任务
   *
   * @param options - 任务选项
   * @returns 任务 ID
   */
  addTask(options: {
    /** 5 字段 cron 表达式 */
    expression: string
    /** 要执行的 prompt */
    prompt: string
    /** 任务模式 */
    mode?: CronMode
    /** 是否持久化 */
    durable?: boolean
    /** 任务标签 */
    tags?: string[]
    /** 关联的画布 ID */
    canvasId?: string
    /** 关联的工作流 ID */
    workflowId?: string
    /** 最大执行次数 */
    maxExecutions?: number
    /** 任务描述 */
    description?: string
  }): string {
    // 验证 prompt 非空
    if (!options.prompt || options.prompt.trim().length === 0) {
      throw new Error('prompt 不能为空')
    }

    const id = this.generateTaskId()
    const now = Date.now()

    // 解析 cron 表达式（校验）
    const parsed = parseCronExpression(options.expression)
    this.parsedExpressions.set(id, parsed)

    const task: CronTask = {
      id,
      expression: options.expression,
      prompt: options.prompt,
      mode: options.mode ?? 'recurring',
      durable: options.durable ?? true,
      status: 'active',
      lastRunAt: null,
      nextRunAt: null,
      createdAt: now,
      updatedAt: now,
      tags: options.tags,
      canvasId: options.canvasId,
      workflowId: options.workflowId,
      maxExecutions: options.maxExecutions,
      executionCount: 0,
      description: options.description,
    }

    // 计算下次执行时间
    task.nextRunAt = getNextRunTime(parsed, now)

    this.tasks.set(id, task)

    // 持久化
    if (task.durable) {
      this.debouncedSave()
    }

    return id
  }

  /**
   * 移除定时任务
   */
  removeTask(taskId: string): boolean {
    const removed = this.tasks.delete(taskId)
    this.parsedExpressions.delete(taskId)

    if (removed) {
      this.debouncedSave()
    }

    return removed
  }

  /**
   * 暂停定时任务
   */
  pauseTask(taskId: string): boolean {
    const task = this.tasks.get(taskId)
    if (!task) return false

    task.status = 'paused'
    task.nextRunAt = null
    task.updatedAt = Date.now()

    this.debouncedSave()
    return true
  }

  /**
   * 恢复定时任务
   */
  resumeTask(taskId: string): boolean {
    const task = this.tasks.get(taskId)
    if (!task || task.status !== 'paused') return false

    task.status = 'active'
    task.updatedAt = Date.now()
    this.updateNextRunTime(taskId)

    this.debouncedSave()
    return true
  }

  /**
   * 获取所有任务
   */
  getTasks(): CronTask[] {
    return Array.from(this.tasks.values())
  }

  /**
   * 获取指定任务
   */
  getTask(taskId: string): CronTask | undefined {
    return this.tasks.get(taskId)
  }

  /**
   * 获取活跃任务数量
   */
  getActiveTaskCount(): number {
    let count = 0
    for (const task of this.tasks.values()) {
      if (task.status === 'active') count++
    }
    return count
  }

  // ─── 定时检查 ─────────────────────────────────────────

  /**
   * 定时检查并执行到期任务
   *
   * P1-11 修复：添加"执行中"标记，跳过正在执行的任务，
   * 防止 tick 间隔内任务未完成时重复触发。
   */
  private async tick(): Promise<void> {
    if (!this.running) return

    const now = Date.now()
    const dueTasks: CronTask[] = []

    // 查找到期任务（排除正在执行中的任务）
    for (const task of this.tasks.values()) {
      if (task.status !== 'active') continue
      // P1-11 修复：跳过正在执行中的任务
      if (this.executingTaskIds.has(task.id)) continue
      if (task.nextRunAt !== null && task.nextRunAt <= now) {
        dueTasks.push(task)
      }
    }

    // 执行到期任务（限制并发）
    const batch = dueTasks.slice(0, this.config.maxConcurrency)
    const promises = batch.map(task => this.executeTask(task.id))
    await Promise.allSettled(promises)
  }

  /**
   * 执行单个任务
   *
   * P1-11 修复：添加"执行中"标记，防止重叠执行。
   */
  private async executeTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId)
    if (!task || task.status !== 'active') return

    // P1-11 修复：标记任务为执行中
    this.executingTaskIds.add(taskId)

    const startTime = Date.now()

    try {
      // 调用执行回调
      const result = await this.config.onExecute(task)

      // 更新任务状态
      task.lastRunAt = startTime
      task.executionCount++
      task.lastResult = result
      task.updatedAt = Date.now()

      // one-shot 模式：执行一次后完成
      if (task.mode === 'one-shot') {
        task.status = 'completed'
        task.nextRunAt = null
      } else {
        // recurring 模式：计算下次执行时间
        // 检查是否达到最大执行次数
        if (task.maxExecutions !== undefined && task.executionCount >= task.maxExecutions) {
          task.status = 'completed'
          task.nextRunAt = null
        } else {
          this.updateNextRunTime(taskId)
        }
      }
    } catch (error) {
      // 执行失败
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      task.lastRunAt = startTime
      task.executionCount++
      task.lastResult = {
        taskId,
        executedAt: startTime,
        success: false,
        error: error instanceof Error ? error.message : String(error),
        duration: Date.now() - startTime,
      }
      task.updatedAt = Date.now()

      // 计算下次执行时间（即使失败也继续调度）
      if (task.mode === 'recurring') {
        this.updateNextRunTime(taskId)
      } else {
        task.status = 'error'
        task.nextRunAt = null
      }
    }

    // 持久化
    if (task.durable) {
      this.debouncedSave()
    }

    // P1-11 修复：移除执行中标记
    this.executingTaskIds.delete(taskId)
  }

  /**
   * 更新任务的下次执行时间
   */
  private updateNextRunTime(taskId: string): void {
    const task = this.tasks.get(taskId)
    const parsed = this.parsedExpressions.get(taskId)

    if (!task || !parsed) return

    task.nextRunAt = getNextRunTime(parsed, Date.now())
    task.updatedAt = Date.now()
  }

  // ─── 持久化 ─────────────────────────────────────────

  /** 保存防抖定时器 */
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * 防抖保存
   */
  private debouncedSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
    }

    this.saveTimer = setTimeout(() => {
      this.saveTasks().catch(err => {
        logger.warn('保存失败:', err)
      })
      this.saveTimer = null
    }, 1000)
  }

  /**
   * 从文件加载任务
   */
  private async loadTasks(): Promise<void> {
    const filePath = this.getTasksFilePath()

    try {
      if (!existsSync(filePath)) return

      const content = await readFile(filePath, 'utf-8')
      const store = JSON.parse(content) as CronTaskStore

      if (!store || !Array.isArray(store.tasks)) return

      for (const task of store.tasks) {
        if (this.isValidTask(task)) {
          this.tasks.set(task.id, task as CronTask)

          // 重新解析 cron 表达式
          try {
            const parsed = parseCronExpression(task.expression)
            this.parsedExpressions.set(task.id, parsed)
          } catch {
            // 表达式无效，跳过此任务
            task.status = 'error'
          }

          // 更新任务计数器
          const counterPart = task.id.split('__').pop()
          if (counterPart) {
            const num = parseInt(counterPart, 10)
            if (!isNaN(num) && num > this.taskCounter) {
              this.taskCounter = num
            }
          }
        }
      }
    } catch {
      // 文件读取或解析失败，忽略
    }
  }

  /**
   * 保存任务到文件
   */
  private async saveTasks(): Promise<void> {
    const filePath = this.getTasksFilePath()

    try {
      // 确保目录存在
      const dir = dirname(filePath)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }

      const store: CronTaskStore = {
        version: 1,
        tasks: Array.from(this.tasks.values()).filter(task => task.durable),
      }

      await writeFile(filePath, JSON.stringify(store, null, 2), 'utf-8')
    } catch (err) {
      logger.warn(`保存到 ${filePath} 失败:`, err)
    }
  }

  /**
   * 获取任务文件路径
   */
  private getTasksFilePath(): string {
    return join(this.config.projectRoot, SCHEDULED_TASKS_DIR, SCHEDULED_TASKS_FILE)
  }

  /**
   * 生成唯一任务 ID
   */
  private generateTaskId(): string {
    this.taskCounter++
    return `cron__${Date.now()}__${this.taskCounter}`
  }

  /**
   * 校验任务对象是否有效
   */
  private isValidTask(task: unknown): task is CronTask {
    if (typeof task !== 'object' || task === null) return false
    const obj = task as Record<string, unknown>

    if (typeof obj.id !== 'string' || obj.id.length === 0) return false
    if (typeof obj.expression !== 'string') return false
    if (typeof obj.prompt !== 'string') return false
    if (obj.mode !== 'recurring' && obj.mode !== 'one-shot') return false
    if (typeof obj.executionCount !== 'number') return false

    return true
  }
}