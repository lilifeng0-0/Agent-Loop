/**
 * ErrorReporter — 前端错误上报服务
 *
 * 提供统一的错误上报机制，支持：
 * - 手动上报错误（reportError）
 * - 全局 window.onerror / onunhandledrejection 捕获
 * - 配置远程端点批量上报
 * - console.error 后备
 *
 * @module services/error-reporter
 */

/** 错误上报条目 */
interface ErrorReportEntry {
  /** 错误消息 */
  message: string
  /** 错误堆栈（可选） */
  stack?: string
  /** 错误类型 */
  errorType: string
  /** 附加上下文 */
  context?: Record<string, unknown>
  /** 用户标识 */
  userId?: string
  /** 时间戳 */
  timestamp: number
  /** 页面 URL */
  url: string
}

/** ErrorReporter 配置 */
interface ErrorReporterConfig {
  /** 远程上报端点 URL */
  endpoint?: string
  /** 用户标识 */
  userId?: string
  /** 批量上报间隔（毫秒，默认 5000） */
  flushInterval?: number
  /** 队列最大容量（默认 20） */
  maxQueueSize?: number
  /** 是否启用全局错误捕获（默认 true） */
  enableGlobalHandler?: boolean
}

/**
 * 前端错误上报器
 *
 * 单例模式，全局共享一个错误上报实例。
 * 支持手动上报、全局捕获和远程批量上报。
 */
class ErrorReporter {
  /** 远程上报端点 */
  private endpoint: string | null = null
  /** 用户标识 */
  private userId: string | null = null
  /** 错误队列 */
  private queue: ErrorReportEntry[] = []
  /** 批量上报定时器 */
  private flushTimer: ReturnType<typeof setInterval> | null = null
  /** 批量上报间隔 */
  private flushInterval: number
  /** 队列最大容量 */
  private maxQueueSize: number
  /** 是否已安装全局处理器 */
  private globalHandlerInstalled = false
  /** 保存原始的 onerror / onunhandledrejection */
  private originalOnError: OnErrorEventHandler | null = null
  private originalOnUnhandledRejection: ((ev: PromiseRejectionEvent) => void) | null = null

  constructor(config: ErrorReporterConfig = {}) {
    this.flushInterval = config.flushInterval ?? 5000
    this.maxQueueSize = config.maxQueueSize ?? 20

    if (config.endpoint) {
      this.endpoint = config.endpoint
    }
    if (config.userId) {
      this.userId = config.userId
    }

    // 安装全局错误捕获
    if (config.enableGlobalHandler !== false) {
      this.installGlobalHandlers()
    }

    // 启动定时刷新
    this.startFlushTimer()
  }

  /**
   * 上报错误
   *
   * @param error - 错误对象
   * @param context - 附加上下文信息
   */
  reportError(error: Error, context?: Record<string, unknown>): void {
    const entry: ErrorReportEntry = {
      message: error.message,
      stack: error.stack,
      errorType: error.name || 'Error',
      context,
      userId: this.userId ?? undefined,
      timestamp: Date.now(),
      url: typeof window !== 'undefined' ? window.location.href : '',
    }

    this.enqueue(entry)

    // 始终使用 console.error 作为后备
    console.error('[ErrorReporter]', error, context ?? '')
  }

  /**
   * 设置远程上报端点
   *
   * @param url - 端点 URL
   */
  setEndpoint(url: string): void {
    this.endpoint = url
  }

  /**
   * 设置用户标识
   *
   * @param userId - 用户 ID
   */
  setUserId(userId: string): void {
    this.userId = userId
  }

  /**
   * 手动刷新队列，立即上报所有待发送错误
   */
  async flush(): Promise<void> {
    if (this.queue.length === 0) return

    // 取出队列中的所有条目
    const entries = this.queue.splice(0, this.queue.length)

    // 如果没有配置端点，仅 console 后备（已在 reportError 中输出）
    if (!this.endpoint) {
      return
    }

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ errors: entries }),
      })

      if (!response.ok) {
        // 上报失败，将条目放回队列（如果队列未满）
        console.warn('[ErrorReporter] 上报失败，HTTP 状态:', response.status)
        this.requeue(entries)
      }
    } catch (fetchError) {
      // 网络错误等，将条目放回队列
      console.warn('[ErrorReporter] 上报请求失败:', fetchError)
      this.requeue(entries)
    }
  }

  /**
   * 销毁上报器，清理定时器和全局处理器
   */
  destroy(): void {
    this.stopFlushTimer()
    this.uninstallGlobalHandlers()
    // 最后一次刷新
    this.flush()
  }

  // ─── 内部方法 ─────────────────────────────────────────

  /**
   * 将错误条目加入队列
   */
  private enqueue(entry: ErrorReportEntry): void {
    if (this.queue.length >= this.maxQueueSize) {
      // 队列已满，丢弃最旧的条目
      this.queue.shift()
    }
    this.queue.push(entry)
  }

  /**
   * 将条目重新放回队列（上报失败时）
   */
  private requeue(entries: ErrorReportEntry[]): void {
    for (const entry of entries) {
      if (this.queue.length < this.maxQueueSize) {
        this.queue.push(entry)
      }
    }
  }

  /**
   * 启动定时刷新
   */
  private startFlushTimer(): void {
    if (this.flushTimer) return
    this.flushTimer = setInterval(() => {
      this.flush()
    }, this.flushInterval)
  }

  /**
   * 停止定时刷新
   */
  private stopFlushTimer(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer)
      this.flushTimer = null
    }
  }

  /**
   * 安装全局错误捕获处理器
   */
  private installGlobalHandlers(): void {
    if (this.globalHandlerInstalled) return
    if (typeof window === 'undefined') return

    // 保存原始处理器
    this.originalOnError = window.onerror
    this.originalOnUnhandledRejection = window.onunhandledrejection

    // 全局 onerror 处理器
    window.onerror = (message, source, lineno, colno, error) => {
      if (error) {
        this.reportError(error, {
          source: source ?? '',
          lineno: lineno ?? 0,
          colno: colno ?? 0,
        })
      } else {
        // 非 Error 对象的错误
        this.reportError(new Error(String(message)), {
          source: source ?? '',
          lineno: lineno ?? 0,
          colno: colno ?? 0,
        })
      }

      // 调用原始处理器
      if (typeof this.originalOnError === 'function') {
        return this.originalOnError(message, source, lineno, colno, error)
      }
      return false
    }

    // 全局 unhandledrejection 处理器
    window.onunhandledrejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason
      if (reason instanceof Error) {
        this.reportError(reason, { type: 'unhandledrejection' })
      } else {
        this.reportError(new Error(String(reason)), { type: 'unhandledrejection' })
      }

      // 调用原始处理器
      if (typeof this.originalOnUnhandledRejection === 'function') {
        this.originalOnUnhandledRejection(event)
      }
    }

    this.globalHandlerInstalled = true
  }

  /**
   * 卸载全局错误捕获处理器
   */
  private uninstallGlobalHandlers(): void {
    if (!this.globalHandlerInstalled) return
    if (typeof window === 'undefined') return

    window.onerror = this.originalOnError
    window.onunhandledrejection = this.originalOnUnhandledRejection
    this.globalHandlerInstalled = false
  }
}

/** 全局 ErrorReporter 实例 */
export const errorReporter = new ErrorReporter()