/**
 * CronType — 定时调度类型定义
 *
 * 定义定时任务调度的核心类型，包括：
 * - CronTask：定时任务定义
 * - CronExpression：5 字段 cron 表达式解析
 * - CronExecutionResult：执行结果
 *
 * 画布上体现为"定时触发"节点，可连接任何工作流。
 * 这是 skill-canvas 独特价值：定时触发→数据采集→分析→通知串成完整流水线。
 *
 * @module tools/cron-types
 */

// ─── 类型定义 ─────────────────────────────────────────────────

/** 定时任务模式 */
export type CronMode = 'recurring' | 'one-shot'

/** 定时任务状态 */
export type CronTaskStatus = 'active' | 'paused' | 'completed' | 'error'

/**
 * 定时任务定义
 *
 * 支持 recurring（循环）和 one-shot（一次性）两种模式。
 * 持久化到 .claude/scheduled_tasks.json。
 */
export interface CronTask {
  /** 任务唯一标识 */
  id: string
  /** 5 字段 cron 表达式（分 时 日 月 周） */
  expression: string
  /** 要执行的 prompt / 任务描述 */
  prompt: string
  /** 任务模式：recurring（循环）/ one-shot（一次性） */
  mode: CronMode
  /** 是否持久化（重启后恢复），默认 true */
  durable: boolean
  /** 任务状态 */
  status: CronTaskStatus
  /** 上次执行时间戳（毫秒），未执行过则为 null */
  lastRunAt: number | null
  /** 下次执行时间戳（毫秒），已停止则为 null */
  nextRunAt: number | null
  /** 创建时间戳（毫秒） */
  createdAt: number
  /** 上次更新时间戳（毫秒） */
  updatedAt: number
  /** 任务标签（用于分类和过滤） */
  tags?: string[]
  /** 关联的画布 ID（可选，用于画布上的"定时触发"节点） */
  canvasId?: string
  /** 关联的工作流 ID（可选，用于触发特定工作流） */
  workflowId?: string
  /** 最大执行次数（可选，达到后自动停止） */
  maxExecutions?: number
  /** 已执行次数 */
  executionCount: number
  /** 上次执行结果 */
  lastResult?: CronExecutionResult
  /** 任务描述（人类可读） */
  description?: string
}

/**
 * 定时任务执行结果
 */
export interface CronExecutionResult {
  /** 任务 ID */
  taskId: string
  /** 执行时间戳（毫秒） */
  executedAt: number
  /** 是否成功 */
  success: boolean
  /** 执行输出 */
  output?: string
  /** 错误信息 */
  error?: string
  /** 执行耗时（毫秒） */
  duration: number
}

/**
 * Cron 表达式解析结果
 */
export interface ParsedCronExpression {
  /** 分钟（0-59） */
  minute: number[]
  /** 小时（0-23） */
  hour: number[]
  /** 日（1-31） */
  dayOfMonth: number[]
  /** 月（1-12） */
  month: number[]
  /** 周几（0-6，0=周日） */
  dayOfWeek: number[]
}

/**
 * CronScheduler 配置
 */
export interface CronSchedulerConfig {
  /** 项目根目录（用于 .claude/scheduled_tasks.json 路径） */
  projectRoot: string
  /** 任务执行回调 */
  onExecute: (task: CronTask) => Promise<CronExecutionResult>
  /** 最小检查间隔（毫秒），默认 1000（1 秒） */
  tickInterval?: number
  /** 最大并发执行数，默认 1 */
  maxConcurrency?: number
}

/**
 * 定时任务持久化存储结构
 */
export interface CronTaskStore {
  /** 存储版本 */
  version: number
  /** 任务列表 */
  tasks: CronTask[]
}