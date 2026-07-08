/**
 * REST API 速率限制中间件
 *
 * 基于滑动窗口的内存级速率限制，按 IP 地址限制请求频率。
 * 防止暴力破解 API Key、DDoS 攻击等。
 *
 * 配置：
 * - 环境变量 SKILL_CANVAS_RATE_LIMIT：每 IP 每分钟允许的请求数（默认 60）
 * - 超出限制返回 429 Too Many Requests
 *
 * 注意：此为单进程内存实现，多实例部署需使用 Redis 等共享存储。
 *
 * @module server/middleware/rate-limit
 */

import type { Request, Response, NextFunction } from 'express'
import { getConfig } from '../../config/loader'

const appConfig = getConfig()

/** 速率限制窗口（毫秒） */
const WINDOW_MS = 60_000 // 1 分钟

/** 清理间隔（5 分钟） */
const CLEANUP_INTERVAL_MS = 5 * 60_000


/** 请求记录条目 */
interface RequestLog {
  /** 请求时间戳数组 */
  timestamps: number[]
}

/**
 * 创建速率限制中间件
 *
 * 使用滑动窗口算法，每 IP 地址在时间窗口内的请求数不超过限制。
 * 超出限制时返回 429 Too Many Requests。
 *
 * @returns Express 中间件函数（附带 close 方法用于清理定时器）
 */
export function createRateLimitMiddleware() {
  // 从环境变量读取配置
  const maxRequests = parseInt(
    process.env.SKILL_CANVAS_RATE_LIMIT ?? String(appConfig.server.rateLimit),
    10,
  )

  // IP → 请求记录映射
  const requestLogs = new Map<string, RequestLog>()

  // 定期清理过期的请求记录（每 5 分钟）
  const cleanupInterval = setInterval(() => {
    const now = Date.now()
    for (const [ip, log] of requestLogs) {
      // 移除窗口外的请求记录
      log.timestamps = log.timestamps.filter(t => now - t < WINDOW_MS)
      // 如果没有有效记录，删除整个条目
      if (log.timestamps.length === 0) {
        requestLogs.delete(ip)
      }
    }
  }, CLEANUP_INTERVAL_MS)

  // 确保进程退出时清理定时器
  if (cleanupInterval.unref) {
    cleanupInterval.unref()
  }

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    // P1-4 修复：使用 req.socket.remoteAddress 替代 req.ip
    // req.ip 可能被伪造的 X-Forwarded-For 头覆盖（当 trust proxy 未正确配置时）
    // 直接使用 socket 远程地址更安全，不受代理头影响
    const ip = req.socket.remoteAddress ?? 'unknown'

    const now = Date.now()
    let log = requestLogs.get(ip)

    if (!log) {
      log = { timestamps: [] }
      requestLogs.set(ip, log)
    }

    // 移除窗口外的旧请求记录
    log.timestamps = log.timestamps.filter(t => now - t < WINDOW_MS)

    // 检查是否超出限制
    if (log.timestamps.length >= maxRequests) {
      res.status(429).json({
        error: '请求过于频繁，请稍后再试',
        retryAfter: Math.ceil((log.timestamps[0]! + WINDOW_MS - now) / 1000),
      })
      return
    }

    // 记录本次请求
    log.timestamps.push(now)

    next()
  }

  /**
   * 清理定时器和请求记录
   *
   * 服务器关闭时应调用此方法，显式清理定时器资源。
   */
  middleware.close = (): void => {
    clearInterval(cleanupInterval)
    requestLogs.clear()
  }

  return middleware
}