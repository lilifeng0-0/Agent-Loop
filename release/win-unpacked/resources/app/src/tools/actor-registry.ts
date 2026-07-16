/**
 * ActorRegistry — Actor 注册表 + Task 生命周期框架
 *
 * 跟踪所有子 Agent（Actor）的生命周期状态，
 * 提供注册、查询、状态转换、并发控制和清理功能。
 *
 * A1/A10 增强：
 * - Task 接口和 TaskStateBase 基类
 * - 统一注册表，支持多种 Task 类型注册
 * - 通知机制（onTaskStateChange 回调）
 * - 进度追踪（recentActivities, summary）
 * - 后台/前台切换（isBackgrounded）
 * - 驱逐策略（evictAfter）
 *
 * 核心设计：
 * - 内存版实现，不依赖 SQLite（后续可迁移）
 * - Actor 状态机：pending → running → completed/failed/cancelled
 * - 并发控制：限制同时运行的 Actor 数量
 * - AbortController 集成：支持取消正在运行的 Actor
 * - 异步竞态安全：状态转换使用不可变更新模式
 *
 * @module tools/actor-registry
 */

/** Actor 状态 */
export type ActorState = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

// ─── Task 生命周期框架 (A1/A10) ──────────────────────────────

/** Task 状态变更回调 */
export type TaskStateChangeCallback = (
  taskId: string,
  oldState: ActorState,
  newState: ActorState,
  record: ActorSnapshot,
) => void

/** Task 进度信息 */
export interface TaskProgress {
  /** 进度百分比 0-100 */
  percent: number
  /** 进度描述 */
  message?: string
  /** 已完成步骤数 */
  completedSteps?: number
  /** 总步骤数 */
  totalSteps?: number
}

/** Task 活动记录 */
export interface TaskActivity {
  /** 时间戳 */
  timestamp: number
  /** 活动描述 */
  description: string
  /** 状态变更（如有） */
  stateChange?: { from: ActorState; to: ActorState }
}

/** Task 摘要信息 */
export interface TaskSummary {
  /** 总 Task 数 */
  total: number
  /** 各状态计数 */
  byState: Record<ActorState, number>
  /** 最近完成时间 */
  lastCompletedAt?: number
  /** 平均执行时长（毫秒） */
  avgDurationMs?: number
}

/** Task 接口 — 统一的生命周期管理 */
export interface Task {
  /** Task 唯一标识 */
  id: string
  /** Task 类型 */
  type: string
  /** 当前状态 */
  state: ActorState
  /** 进度信息 */
  progress: TaskProgress
  /** 终止 Task */
  kill(): void
  /** 获取 Task 输出 */
  getOutput(): string | undefined
}

/** TaskStateBase — Task 状态管理基类 */
export abstract class TaskStateBase implements Task {
  abstract id: string
  abstract type: string

  private _state: ActorState = 'pending'
  private _progress: TaskProgress = { percent: 0 }
  private _output?: string
  private _error?: string
  private _abortController: AbortController = new AbortController()
  private _onStateChange?: TaskStateChangeCallback

  /** 设置状态变更回调 */
  setOnStateChange(cb: TaskStateChangeCallback): void {
    this._onStateChange = cb
  }

  get state(): ActorState {
    return this._state
  }

  get progress(): TaskProgress {
    return { ...this._progress }
  }

  get output(): string | undefined {
    return this._output
  }

  get error(): string | undefined {
    return this._error
  }

  get signal(): AbortSignal {
    return this._abortController.signal
  }

  /** 转换状态（带通知） */
  protected transitionTo(newState: ActorState): void {
    const oldState = this._state
    if (oldState === newState) return
    const terminalStates: ReadonlySet<ActorState> = new Set(['completed', 'failed', 'cancelled'])
    if (terminalStates.has(oldState)) return

    this._state = newState
    this._onStateChange?.(this.id, oldState, newState, this.toSnapshot())
  }

  /** 更新进度 */
  updateProgress(progress: Partial<TaskProgress>): void {
    this._progress = { ...this._progress, ...progress }
  }

  /** 标记完成 */
  complete(output: string): void {
    this._output = output
    this._progress = { percent: 100, message: '完成' }
    this.transitionTo('completed')
  }

  /** 标记失败 */
  fail(error: string): void {
    this._error = error
    this.transitionTo('failed')
  }

  /** 终止 Task */
  kill(): void {
    this._abortController.abort()
    this.transitionTo('cancelled')
  }

  /** 获取输出 */
  getOutput(): string | undefined {
    return this._output
  }

  /** 转换为快照 */
  abstract toSnapshot(): ActorSnapshot
}

// ─── Actor 记录 ──────────────────────────────────────────────

/** Actor 记录 */
export interface ActorRecord {
  /** 唯一标识 */
  id: string
  /** 所属 session */
  sessionId: string
  /** Agent 类型 */
  agentType: string
  /** 任务描述 */
  description?: string
  /** 原始 prompt */
  prompt: string
  /** 当前状态 */
  state: ActorState
  /** 执行结果 */
  result?: string
  /** 错误信息 */
  error?: string
  /** 创建时间 */
  createdAt: number
  /** 开始执行时间 */
  startedAt?: number
  /** 完成时间 */
  completedAt?: number
  /** 取消控制器 */
  abortController?: AbortController
  /** A1/A10: 进度信息 */
  progress?: TaskProgress
  /** A1/A10: 是否后台运行 */
  isBackgrounded?: boolean
  /** A1/A10: 驱逐超时（毫秒），超时后自动清理 */
  evictAfter?: number
  /** A1/A10: 最近活动记录 */
  recentActivities?: TaskActivity[]
}

/** Actor 注册表查询选项 */
export interface ActorListOptions {
  /** 按 sessionId 过滤 */
  sessionId?: string
  /** 按状态过滤 */
  state?: ActorState
  /** A1/A10: 按 agentType 过滤 */
  agentType?: string
  /** A1/A10: 是否只包含后台 Task */
  backgroundOnly?: boolean
}

/** Actor 状态快照（不包含 AbortController） */
export interface ActorSnapshot {
  id: string
  sessionId: string
  agentType: string
  description?: string
  prompt: string
  state: ActorState
  result?: string
  error?: string
  createdAt: number
  startedAt?: number
  completedAt?: number
  /** A1/A10: 进度信息 */
  progress?: TaskProgress
  /** A1/A10: 是否后台运行 */
  isBackgrounded?: boolean
  /** A1/A10: 驱逐超时 */
  evictAfter?: number
  /** A1/A10: 最近活动记录 */
  recentActivities?: TaskActivity[]
}

/** 默认最大并发数 */
import { getConfig } from '../config/loader.js'

const _toolsConfig = getConfig().tools

const DEFAULT_MAX_CONCURRENT = _toolsConfig.actorMaxConcurrent

const DEFAULT_MAX_AGE = _toolsConfig.actorMaxAge


/** 最近活动记录最大条数 */
const MAX_RECENT_ACTIVITIES = 50

/** Actor ID 计数器 */
let actorIdCounter = 0

/**
 * 生成唯一 Actor ID
 *
 * 格式：actor-{agentType}-{递增序号}
 */
function generateActorId(agentType: string): string {
  actorIdCounter++
  return `${agentType}-${actorIdCounter}`
}

/**
 * 将 ActorRecord 转换为 ActorSnapshot（去除 AbortController）
 */
function toSnapshot(record: ActorRecord): ActorSnapshot {
  return {
    id: record.id,
    sessionId: record.sessionId,
    agentType: record.agentType,
    description: record.description,
    prompt: record.prompt,
    state: record.state,
    result: record.result,
    error: record.error,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    progress: record.progress,
    isBackgrounded: record.isBackgrounded,
    evictAfter: record.evictAfter,
    recentActivities: record.recentActivities
      ? [...record.recentActivities]
      : undefined,
  }
}

/** 终态集合 */
const TERMINAL_STATES: ReadonlySet<ActorState> = new Set(['completed', 'failed', 'cancelled'])

/**
 * Actor 注册表
 *
 * 跟踪所有子 Agent 的状态，提供生命周期管理和并发控制。
 * 内存版实现，不依赖外部存储。
 *
 * A1/A10 增强：
 * - 通知机制：onTaskStateChange 回调
 * - 进度追踪：recentActivities, summary
 * - 后台/前台切换：isBackgrounded
 * - 驱逐策略：evictAfter
 * - 多种 Task 类型注册支持
 *
 * 使用方式：
 * ```ts
 * const registry = new ActorRegistry({ maxConcurrent: 5 })
 * const actor = registry.register({ id: '...', sessionId: '...', ... })
 * registry.start(actor.id)
 * // ... 异步执行子 Agent ...
 * registry.complete(actor.id, '结果文本')
 * ```
 */
export class ActorRegistry {
  /** Actor 记录映射 */
  private actors: Map<string, ActorRecord> = new Map()

  /** 最大并发 Actor 数 */
  private maxConcurrent: number

  /** A1/A10: 状态变更回调列表 */
  private stateChangeCallbacks: TaskStateChangeCallback[] = []

  /** A1/A10: Task 类型注册表（taskType → factory） */
  private taskTypeRegistry: Map<string, new (id: string, record: ActorRecord) => TaskStateBase> = new Map()

  /** A1/A10: 活跃的 Task 实例映射 */
  private taskInstances: Map<string, TaskStateBase> = new Map()

  /** A1/A10: 驱逐定时器映射 */
  private evictTimers: Map<string, ReturnType<typeof setTimeout>> = new Map()

  constructor(options?: { maxConcurrent?: number }) {
    this.maxConcurrent = options?.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
  }

  // ─── 通知机制 (A1/A10) ───────────────────────────────────

  /**
   * 注册状态变更回调
   *
   * 当任何 Actor 的状态发生变更时，触发所有已注册的回调。
   *
   * @param cb - 状态变更回调函数
   */
  onTaskStateChange(cb: TaskStateChangeCallback): void {
    this.stateChangeCallbacks.push(cb)
  }

  /**
   * 移除状态变更回调
   *
   * @param cb - 要移除的回调函数
   */
  offTaskStateChange(cb: TaskStateChangeCallback): void {
    const idx = this.stateChangeCallbacks.indexOf(cb)
    if (idx !== -1) {
      this.stateChangeCallbacks.splice(idx, 1)
    }
  }

  /**
   * 触发状态变更通知
   */
  private notifyStateChange(id: string, oldState: ActorState, newState: ActorState): void {
    const record = this.actors.get(id)
    if (!record) return

    const snapshot = toSnapshot(record)
    for (const cb of this.stateChangeCallbacks) {
      try {
        cb(id, oldState, newState, snapshot)
      } catch {
        // 回调异常不阻塞主流程
      }
    }
  }

  /**
   * 记录活动
   */
  private addActivity(id: string, description: string, stateChange?: { from: ActorState; to: ActorState }): void {
    const record = this.actors.get(id)
    if (!record) return

    if (!record.recentActivities) {
      record.recentActivities = []
    }

    record.recentActivities.push({
      timestamp: Date.now(),
      description,
      stateChange,
    })

    // 限制活动记录数量
    if (record.recentActivities.length > MAX_RECENT_ACTIVITIES) {
      record.recentActivities = record.recentActivities.slice(-MAX_RECENT_ACTIVITIES)
    }
  }

  // ─── Task 类型注册 (A1/A10) ──────────────────────────────

  /**
   * 注册 Task 类型
   *
   * 允许注册自定义的 Task 类型，用于扩展 Actor 的行为。
   *
   * @param taskType - Task 类型名称
   * @param factory - Task 工厂类
   */
  registerTaskType(taskType: string, factory: new (id: string, record: ActorRecord) => TaskStateBase): void {
    this.taskTypeRegistry.set(taskType, factory)
  }

  /**
   * 获取 Task 实例
   *
   * 如果 Actor 对应的 Task 类型已注册，返回 Task 实例。
   *
   * @param id - Actor ID
   * @returns Task 实例，不存在则返回 undefined
   */
  getTask(id: string): Task | undefined {
    // 先检查已有实例
    const existing = this.taskInstances.get(id)
    if (existing) return existing

    // 尝试创建新实例
    const record = this.actors.get(id)
    if (!record) return undefined

    const Factory = this.taskTypeRegistry.get(record.agentType)
    if (!Factory) return undefined

    const instance = new Factory(id, record)
    this.taskInstances.set(id, instance)
    return instance
  }

  // ─── 进度追踪 (A1/A10) ──────────────────────────────────

  /**
   * 更新 Actor 进度
   *
   * @param id - Actor ID
   * @param progress - 进度信息
   */
  updateProgress(id: string, progress: Partial<TaskProgress>): void {
    const record = this.actors.get(id)
    if (!record) return

    record.progress = { ...record.progress ?? { percent: 0 }, ...progress }
    this.addActivity(id, `进度更新: ${progress.percent ?? record.progress.percent}%`)
  }

  /**
   * 获取 Task 摘要
   *
   * @param sessionId - 可选，按 session 过滤
   * @returns Task 摘要信息
   */
  getSummary(sessionId?: string): TaskSummary {
    let records = Array.from(this.actors.values())
    if (sessionId) {
      records = records.filter(r => r.sessionId === sessionId)
    }

    const byState: Record<ActorState, number> = {
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
    }

    let totalDuration = 0
    let durationCount = 0
    let lastCompletedAt: number | undefined

    for (const r of records) {
      byState[r.state]++
      if (r.state === 'completed' && r.completedAt && r.startedAt) {
        totalDuration += r.completedAt - r.startedAt
        durationCount++
        if (!lastCompletedAt || r.completedAt > lastCompletedAt) {
          lastCompletedAt = r.completedAt
        }
      }
    }

    return {
      total: records.length,
      byState,
      lastCompletedAt,
      avgDurationMs: durationCount > 0 ? Math.round(totalDuration / durationCount) : undefined,
    }
  }

  /**
   * 获取指定 Actor 的最近活动记录
   *
   * @param id - Actor ID
   * @param limit - 最大返回条数，默认 20
   */
  getRecentActivities(id: string, limit: number = 20): TaskActivity[] {
    const record = this.actors.get(id)
    if (!record?.recentActivities) return []
    return record.recentActivities.slice(-limit)
  }

  // ─── 后台/前台切换 (A1/A10) ──────────────────────────────

  /**
   * 将 Actor 切换到后台
   *
   * 后台 Actor 不会占用并发槽位。
   *
   * @param id - Actor ID
   */
  setBackground(id: string): void {
    const record = this.actors.get(id)
    if (!record) return
    record.isBackgrounded = true
    this.addActivity(id, '切换到后台模式')
  }

  /**
   * 将 Actor 切换到前台
   *
   * @param id - Actor ID
   */
  setForeground(id: string): void {
    const record = this.actors.get(id)
    if (!record) return
    record.isBackgrounded = false
    this.addActivity(id, '切换到前台模式')
  }

  // ─── 驱逐策略 (A1/A10) ──────────────────────────────────

  /**
   * 设置驱逐超时
   *
   * Actor 完成后超过此时间将被自动清理。
   *
   * @param id - Actor ID
   * @param evictAfter - 驱逐超时（毫秒），0 表示不驱逐
   */
  setEvictAfter(id: string, evictAfter: number): void {
    const record = this.actors.get(id)
    if (!record) return

    record.evictAfter = evictAfter

    // 如果已在终态，启动驱逐定时器
    if (TERMINAL_STATES.has(record.state) && evictAfter > 0) {
      this.scheduleEviction(id, evictAfter)
    }
  }

  /**
   * 启动驱逐定时器
   */
  private scheduleEviction(id: string, delay: number): void {
    // 清除已有定时器
    const existingTimer = this.evictTimers.get(id)
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer)
    }

    const timer = setTimeout(() => {
      this.actors.delete(id)
      this.taskInstances.delete(id)
      this.evictTimers.delete(id)
    }, delay)

    // 避免驱逐定时器阻止进程退出
    if (timer.unref) {
      timer.unref()
    }

    this.evictTimers.set(id, timer)
  }

  // ─── 核心方法（保持向后兼容） ─────────────────────────────

  /**
   * 注册新 Actor
   *
   * 创建 pending 状态的 Actor 记录，分配 AbortController。
   * 如果未提供 id，自动生成唯一 ID。
   *
   * @param input - Actor 注册信息（不含 state 和 createdAt）
   * @returns 注册后的 ActorRecord
   * @throws 如果 id 已存在
   */
  register(input: Omit<ActorRecord, 'state' | 'createdAt' | 'abortController' | 'id'> & { id?: string }): ActorRecord {
    const id = input.id ?? generateActorId(input.agentType)

    if (this.actors.has(id)) {
      throw new Error(`Actor "${id}" 已注册，不能重复注册`)
    }

    const record: ActorRecord = {
      id,
      sessionId: input.sessionId,
      agentType: input.agentType,
      description: input.description,
      prompt: input.prompt,
      state: 'pending',
      createdAt: Date.now(),
      abortController: new AbortController(),
      progress: { percent: 0 },
      isBackgrounded: input.isBackgrounded ?? false,
      evictAfter: input.evictAfter,
      recentActivities: [],
    }

    this.actors.set(id, record)

    // 记录初始活动
    this.addActivity(id, `注册 Actor (type=${input.agentType})`)

    return { ...record }
  }

  /**
   * 获取 Actor 记录
   *
   * @param id - Actor ID
   * @returns ActorRecord 的快照（不包含 AbortController），不存在则返回 undefined
   */
  get(id: string): ActorSnapshot | undefined {
    const record = this.actors.get(id)
    return record ? toSnapshot(record) : undefined
  }

  /**
   * 获取 Actor 原始记录（包含 AbortController）
   *
   * 内部使用，不对外暴露 AbortController。
   *
   * @param id - Actor ID
   * @returns ActorRecord，不存在则返回 undefined
   */
  getRaw(id: string): ActorRecord | undefined {
    return this.actors.get(id)
  }

  /**
   * 查询 Actor 列表
   *
   * 支持按 sessionId、state 和 agentType 过滤。
   *
   * @param options - 查询选项
   * @returns ActorSnapshot 数组
   */
  list(options?: ActorListOptions): ActorSnapshot[] {
    let records = Array.from(this.actors.values())

    if (options?.sessionId) {
      records = records.filter(r => r.sessionId === options.sessionId)
    }

    if (options?.state) {
      records = records.filter(r => r.state === options.state)
    }

    if (options?.agentType) {
      records = records.filter(r => r.agentType === options.agentType)
    }

    if (options?.backgroundOnly) {
      records = records.filter(r => r.isBackgrounded === true)
    }

    return records.map(toSnapshot)
  }

  /**
   * 启动 Actor
   *
   * 将 Actor 状态从 pending 转换为 running。
   * 记录 startedAt 时间。
   *
   * @param id - Actor ID
   * @throws 如果 Actor 不存在或状态不允许转换
   */
  start(id: string): void {
    const record = this.actors.get(id)
    if (!record) {
      throw new Error(`Actor "${id}" 不存在`)
    }

    if (record.state !== 'pending') {
      throw new Error(`Actor "${id}" 状态为 ${record.state}，无法启动（需要 pending 状态）`)
    }

    const oldState = record.state
    record.state = 'running'
    record.startedAt = Date.now()
    record.progress = { percent: 0, message: '运行中' }

    this.addActivity(id, '启动 Actor', { from: oldState, to: 'running' })
    this.notifyStateChange(id, oldState, 'running')
  }

  /**
   * 完成 Actor
   *
   * 将 Actor 状态转换为 completed，记录结果。
   *
   * @param id - Actor ID
   * @param result - 执行结果
   * @throws 如果 Actor 不存在或状态不允许转换
   */
  complete(id: string, result: string): void {
    const record = this.actors.get(id)
    if (!record) {
      throw new Error(`Actor "${id}" 不存在`)
    }

    if (record.state !== 'running' && record.state !== 'pending') {
      throw new Error(`Actor "${id}" 状态为 ${record.state}，无法完成（需要 running 或 pending 状态）`)
    }

    const oldState = record.state
    record.state = 'completed'
    record.result = result
    record.completedAt = Date.now()
    record.progress = { percent: 100, message: '完成' }

    this.addActivity(id, `完成: ${result.substring(0, 100)}`, { from: oldState, to: 'completed' })
    this.notifyStateChange(id, oldState, 'completed')

    // 如果设置了驱逐超时，启动定时器
    if (record.evictAfter && record.evictAfter > 0) {
      this.scheduleEviction(id, record.evictAfter)
    }
  }

  /**
   * 标记 Actor 失败
   *
   * 将 Actor 状态转换为 failed，记录错误信息。
   *
   * @param id - Actor ID
   * @param error - 错误信息
   * @throws 如果 Actor 不存在或状态不允许转换
   */
  fail(id: string, error: string): void {
    const record = this.actors.get(id)
    if (!record) {
      throw new Error(`Actor "${id}" 不存在`)
    }

    if (TERMINAL_STATES.has(record.state)) {
      throw new Error(`Actor "${id}" 状态为 ${record.state}，无法标记失败（已在终态）`)
    }

    const oldState = record.state
    record.state = 'failed'
    record.error = error
    record.completedAt = Date.now()
    record.progress = { percent: record.progress?.percent ?? 0, message: '失败' }

    this.addActivity(id, `失败: ${error.substring(0, 100)}`, { from: oldState, to: 'failed' })
    this.notifyStateChange(id, oldState, 'failed')

    // 如果设置了驱逐超时，启动定时器
    if (record.evictAfter && record.evictAfter > 0) {
      this.scheduleEviction(id, record.evictAfter)
    }
  }

  /**
   * 取消 Actor
   *
   * 将 Actor 状态转换为 cancelled，触发 AbortController。
   * 幂等操作：对已取消的 Actor 无副作用。
   *
   * @param id - Actor ID
   * @throws 如果 Actor 不存在
   */
  cancel(id: string): void {
    const record = this.actors.get(id)
    if (!record) {
      throw new Error(`Actor "${id}" 不存在`)
    }

    // 已在终态，幂等返回
    if (TERMINAL_STATES.has(record.state)) {
      return
    }

    const oldState = record.state

    // 触发 AbortController
    record.abortController?.abort()

    record.state = 'cancelled'
    record.completedAt = Date.now()
    record.progress = { percent: record.progress?.percent ?? 0, message: '已取消' }

    this.addActivity(id, '取消 Actor', { from: oldState, to: 'cancelled' })
    this.notifyStateChange(id, oldState, 'cancelled')

    // 如果设置了驱逐超时，启动定时器
    if (record.evictAfter && record.evictAfter > 0) {
      this.scheduleEviction(id, record.evictAfter)
    }
  }

  /**
   * 获取当前正在运行的 Actor 数量
   *
   * A1/A10: 后台 Actor 不计入并发槽位。
   */
  getRunningCount(): number {
    let count = 0
    for (const record of this.actors.values()) {
      if (record.state === 'running' && !record.isBackgrounded) count++
    }
    return count
  }

  /**
   * 检查是否可以 spawn 新 Actor
   *
   * 当正在运行的 Actor 数量未达到 maxConcurrent 时返回 true。
   */
  canSpawn(): boolean {
    return this.getRunningCount() < this.maxConcurrent
  }

  /**
   * 清理过期的已完成 Actor
   *
   * 移除所有终态且超过 maxAge 的 Actor 记录。
   * 同时清理驱逐定时器。
   *
   * @param maxAge - 最大存活时间（毫秒），默认 1 小时
   */
  cleanup(maxAge?: number): void {
    const age = maxAge ?? DEFAULT_MAX_AGE
    const cutoff = Date.now() - age

    for (const [id, record] of this.actors) {
      if (
        TERMINAL_STATES.has(record.state) &&
        record.completedAt !== undefined &&
        record.completedAt < cutoff
      ) {
        // 清除驱逐定时器
        const timer = this.evictTimers.get(id)
        if (timer !== undefined) {
          clearTimeout(timer)
          this.evictTimers.delete(id)
        }
        this.actors.delete(id)
        this.taskInstances.delete(id)
      }
    }
  }

  /**
   * 获取 Actor 的 AbortSignal
   *
   * 用于传递给 SubAgentRunner 以支持取消。
   *
   * @param id - Actor ID
   * @returns AbortSignal，不存在则返回 undefined
   */
  getSignal(id: string): AbortSignal | undefined {
    const record = this.actors.get(id)
    return record?.abortController?.signal
  }

  /**
   * 获取指定 sessionId 下所有活跃 Actor 的快照
   *
   * 活跃 = pending 或 running 状态。
   *
   * @param sessionId - Session ID
   * @returns ActorSnapshot 数组
   */
  getActiveActors(sessionId: string): ActorSnapshot[] {
    return this.list({ sessionId }).filter(
      a => a.state === 'pending' || a.state === 'running',
    )
  }

  /**
   * 取消指定 sessionId 下所有活跃 Actor
   *
   * 父 Agent 取消时，所有子 Actor 也应取消。
   *
   * @param sessionId - Session ID
   */
  cancelAll(sessionId: string): void {
    for (const record of this.actors.values()) {
      if (record.sessionId === sessionId && !TERMINAL_STATES.has(record.state)) {
        const oldState = record.state
        record.abortController?.abort()
        record.state = 'cancelled'
        record.completedAt = Date.now()
        this.addActivity(record.id, '批量取消', { from: oldState, to: 'cancelled' })
        this.notifyStateChange(record.id, oldState, 'cancelled')
      }
    }
  }

  /**
   * 销毁注册表
   *
   * 清理所有驱逐定时器、取消所有等待者。
   */
  destroy(): void {
    for (const [, timer] of this.evictTimers) {
      clearTimeout(timer)
    }
    this.evictTimers.clear()
    this.actors.clear()
    this.taskInstances.clear()
    this.stateChangeCallbacks.length = 0
  }
}
