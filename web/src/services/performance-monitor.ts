/**
 * PerformanceMonitor — 前端性能监控服务
 *
 * 提供统一的性能计时和事件标记机制，支持：
 * - startMeasure / endMeasure 高精度计时
 * - markEvent 事件标记
 * - 开发模式下自动输出慢操作警告（>100ms）
 * - 获取所有计时记录用于分析
 *
 * @module services/performance-monitor
 */

/** 计时记录 */
interface PerformanceMeasure {
  /** 标签名称 */
  label: string
  /** 开始时间（毫秒） */
  startTime: number
  /** 结束时间（毫秒），-1 表示尚未结束 */
  endTime: number
  /** 持续时间（毫秒），-1 表示尚未结束 */
  duration: number
}

/** 事件标记记录 */
interface PerformanceEvent {
  /** 事件名称 */
  name: string
  /** 事件数据 */
  data?: Record<string, unknown>
  /** 时间戳（毫秒） */
  timestamp: number
}

/** PerformanceMonitor 配置 */
interface PerformanceMonitorConfig {
  /** 慢操作阈值（毫秒，默认 100） */
  slowThreshold?: number
  /** 是否在开发模式下输出慢操作警告（默认 true） */
  enableSlowWarning?: boolean
  /** 最大计时记录数量（默认 100） */
  maxMeasures?: number
  /** 最大事件记录数量（默认 200） */
  maxEvents?: number
}

/**
 * 前端性能监控器
 *
 * 单例模式，全局共享一个性能监控实例。
 * 使用 performance.now() 提供高精度计时。
 */
class PerformanceMonitor {
  /** 慢操作阈值 */
  private slowThreshold: number
  /** 是否输出慢操作警告 */
  private enableSlowWarning: boolean
  /** 最大计时记录数 */
  private maxMeasures: number
  /** 最大事件记录数 */
  private maxEvents: number
  /** 正在进行的计时（label → startTime） */
  private pendingMeasures: Map<string, number> = new Map()
  /** 已完成的计时记录 */
  private measures: PerformanceMeasure[] = []
  /** 事件标记记录 */
  private events: PerformanceEvent[] = []

  constructor(config: PerformanceMonitorConfig = {}) {
    this.slowThreshold = config.slowThreshold ?? 100
    this.enableSlowWarning = config.enableSlowWarning ?? true
    this.maxMeasures = config.maxMeasures ?? 100
    this.maxEvents = config.maxEvents ?? 200
  }

  /**
   * 开始计时
   *
   * @param label - 计时标签（用于配对 endMeasure）
   */
  startMeasure(label: string): void {
    const startTime = this.getHighResTime()
    this.pendingMeasures.set(label, startTime)
  }

  /**
   * 结束计时并记录
   *
   * 如果该标签没有对应的 startMeasure，记录警告并忽略。
   * 开发模式下，超过慢操作阈值时自动输出警告。
   *
   * @param label - 计时标签（与 startMeasure 配对）
   * @returns 计时记录，如果标签不存在返回 null
   */
  endMeasure(label: string): PerformanceMeasure | null {
    const endTime = this.getHighResTime()
    const startTime = this.pendingMeasures.get(label)

    if (startTime === undefined) {
      console.warn(`[PerformanceMonitor] endMeasure("${label}") 没有对应的 startMeasure`)
      return null
    }

    this.pendingMeasures.delete(label)

    const duration = endTime - startTime
    const measure: PerformanceMeasure = {
      label,
      startTime,
      endTime,
      duration,
    }

    // 记录到历史
    this.addMeasure(measure)

    // 开发模式下输出慢操作警告
    if (this.enableSlowWarning && duration > this.slowThreshold) {
      console.warn(
        `[PerformanceMonitor] 慢操作检测: "${label}" 耗时 ${duration.toFixed(2)}ms（阈值 ${this.slowThreshold}ms）`
      )
    }

    return measure
  }

  /**
   * 标记事件
   *
   * @param name - 事件名称
   * @param data - 事件附加数据
   */
  markEvent(name: string, data?: Record<string, unknown>): void {
    const event: PerformanceEvent = {
      name,
      data,
      timestamp: this.getHighResTime(),
    }

    if (this.events.length >= this.maxEvents) {
      this.events.shift()
    }
    this.events.push(event)
  }

  /**
   * 获取所有计时记录
   *
   * @returns 计时记录列表（按时间排序）
   */
  getMeasures(): PerformanceMeasure[] {
    return [...this.measures]
  }

  /**
   * 获取所有事件标记
   *
   * @returns 事件标记列表
   */
  getEvents(): PerformanceEvent[] {
    return [...this.events]
  }

  /**
   * 清除所有记录
   */
  clear(): void {
    this.measures = []
    this.events = []
    this.pendingMeasures.clear()
  }

  /**
   * P3-49: 清理过期的 pendingMeasures
   *
   * 如果 startMeasure 后超过 5 分钟仍未 endMeasure，
   * 视为泄漏，自动清理。
   */
  clearStalePendingMeasures(): void {
    const now = this.getHighResTime()
    const STALE_THRESHOLD_MS = 5 * 60 * 1000 // 5 分钟
    for (const [label, startTime] of this.pendingMeasures) {
      if (now - startTime > STALE_THRESHOLD_MS) {
        console.warn(`[PerformanceMonitor] 清理过期的 pendingMeasure: "${label}"（已等待 ${Math.round((now - startTime) / 1000)}s）`)
        this.pendingMeasures.delete(label)
      }
    }
  }

  /**
   * 获取性能摘要
   *
   * 按标签聚合计时数据，返回每个标签的统计信息。
   */
  getSummary(): Record<string, {
    count: number
    avgDuration: number
    maxDuration: number
    minDuration: number
    totalDuration: number
  }> {
    const summary: Record<string, {
      count: number
      totalDuration: number
      maxDuration: number
      minDuration: number
    }> = {}

    for (const measure of this.measures) {
      if (measure.duration < 0) continue

      if (!summary[measure.label]) {
        summary[measure.label] = {
          count: 0,
          totalDuration: 0,
          maxDuration: -Infinity,
          minDuration: Infinity,
        }
      }

      const s = summary[measure.label]!
      s.count++
      s.totalDuration += measure.duration
      s.maxDuration = Math.max(s.maxDuration, measure.duration)
      s.minDuration = Math.min(s.minDuration, measure.duration)
    }

    // 计算平均值
    const result: Record<string, {
      count: number
      avgDuration: number
      maxDuration: number
      minDuration: number
      totalDuration: number
    }> = {}

    for (const [label, s] of Object.entries(summary)) {
      result[label] = {
        count: s.count,
        avgDuration: s.count > 0 ? s.totalDuration / s.count : 0,
        maxDuration: s.maxDuration === -Infinity ? 0 : s.maxDuration,
        minDuration: s.minDuration === Infinity ? 0 : s.minDuration,
        totalDuration: s.totalDuration,
      }
    }

    return result
  }

  // ─── 内部方法 ─────────────────────────────────────────

  /**
   * 获取高精度时间（毫秒）
   */
  private getHighResTime(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now()
    }
    return Date.now()
  }

  /**
   * 添加计时记录（超出上限时丢弃最旧的）
   */
  private addMeasure(measure: PerformanceMeasure): void {
    if (this.measures.length >= this.maxMeasures) {
      this.measures.shift()
    }
    this.measures.push(measure)
  }
}

/** 全局 PerformanceMonitor 实例 */
export const performanceMonitor = new PerformanceMonitor()

// P3-49: 定期清理过期的 pendingMeasures（防止 startMeasure 后未 endMeasure 导致内存泄漏）
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    performanceMonitor.clearStalePendingMeasures()
  }, 60_000) // 每分钟清理一次
}