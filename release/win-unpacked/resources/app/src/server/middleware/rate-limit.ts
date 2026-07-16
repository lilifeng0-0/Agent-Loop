/**
 * REST API 速率限制中间件
 *
 * 基于滑动窗口的内存级速率限制，按 IP 地址限制请求频率。
 * 防止暴力破解 API Key、DDoS 攻击等。
 *
 * 配置：
 * - 环境变量 EVO_FORGE_RATE_LIMIT：每 IP 每分钟允许的请求数（默认 60）
 * - 环境变量 EVO_FORGE_RATE_LIMIT_DEV：开发环境下每 IP 每分钟允许的请求数（默认 300）
 * - 开发环境（NODE_ENV !== 'production'）自动使用放宽的限制，避免 React 19 StrictMode
 *   双重执行 effects + 多组件同时加载触发 429
 * - 超出限制返回 429 Too Many Requests
 * - config.json 中 server.trustProxy 控制是否信任 X-Forwarded-For 头
 * - config.json 中 server.trustedProxies 指定可信代理 IP 列表（P1-3 修复）
 * - 仅当请求直连 IP 在 trustedProxies 列表中时，才从 X-Forwarded-For 提取客户端 IP
 *
 * 注意：此为单进程内存实现，多实例部署需使用 Redis 等共享存储。
 *
 * @module server/middleware/rate-limit
 */

import type { Request, Response, NextFunction } from 'express'
import { getConfig } from '../../config/loader.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('RateLimit')
const appConfig = getConfig()

/** 速率限制窗口（毫秒） */
const WINDOW_MS = 60_000 // 1 分钟

/** 清理间隔（5 分钟） */
const CLEANUP_INTERVAL_MS = 5 * 60_000

/** 开发环境默认速率限制（次/分钟） */
const DEV_DEFAULT_RATE_LIMIT = 300

/** 请求记录条目 */
interface RequestLog {
  /** 请求时间戳数组 */
  timestamps: number[]
}

/**
 * 判断当前是否为开发环境
 *
 * 优先使用 NODE_ENV 环境变量，其次使用配置文件中的 server.nodeEnv。
 */
function isDevEnvironment(): boolean {
  const nodeEnv = process.env.NODE_ENV ?? appConfig.server.nodeEnv
  return nodeEnv !== 'production'
}

/**
 * 创建速率限制中间件
 *
 * 使用滑动窗口算法，每 IP 地址在时间窗口内的请求数不超过限制。
 * 超出限制时返回 429 Too Many Requests。
 *
 * 开发环境下自动放宽限制（默认 300 次/分钟），避免 React 19 StrictMode
 * 双重执行 effects + 多组件同时加载触发 429 恶性循环。
 *
 * @returns Express 中间件函数（附带 close 方法用于清理定时器）
 */
export function createRateLimitMiddleware() {
  const isDev = isDevEnvironment()

  // 从环境变量读取配置：开发环境优先使用 EVO_FORGE_RATE_LIMIT_DEV
  const maxRequests = isDev
    ? parseInt(
        process.env.EVO_FORGE_RATE_LIMIT_DEV ?? String(DEV_DEFAULT_RATE_LIMIT),
        10,
      )
    : parseInt(
        process.env.EVO_FORGE_RATE_LIMIT ?? String(appConfig.server.rateLimit),
        10,
      )

  // 开发环境启动时打印提示
  if (isDev) {
    logger.info(
      `开发环境速率限制已放宽：${maxRequests} 次/分钟（生产环境为 ${appConfig.server.rateLimit} 次/分钟）`,
    )
  }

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
    // P1-3 修复：安全的 IP 识别策略
    // 默认不信任 X-Forwarded-For 头，直接使用 socket 远程地址
    // 仅当 trustProxy=true 且请求来自可信代理时，才从 X-Forwarded-For 提取客户端 IP
    const trustProxy = appConfig.server.trustProxy ?? false
    const trustedProxies = appConfig.server.trustedProxies ?? []
    let ip: string

    if (trustProxy) {
      const directIp = req.socket.remoteAddress ?? 'unknown'

      // 检查直连 IP 是否为可信代理
      const isTrustedProxy = trustedProxies.length === 0 || trustedProxies.includes(directIp)

      if (isTrustedProxy) {
        // 仅从可信代理的请求中提取 X-Forwarded-For
        const forwardedFor = req.headers['x-forwarded-for']
        if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
          // X-Forwarded-For 可能有多个 IP（逗号分隔），取第一个（最左边的客户端 IP）
          ip = forwardedFor.split(',')[0]!.trim()
        } else if (Array.isArray(forwardedFor) && forwardedFor.length > 0) {
          ip = forwardedFor[0]!.split(',')[0]!.trim()
        } else {
          ip = directIp
        }

        // 安全兜底：如果提取的 IP 为空或无效，回退到直连 IP
        if (!ip || ip === '') {
          ip = directIp
        }
      } else {
        // 请求不是来自可信代理，忽略 X-Forwarded-For，使用直连 IP
        ip = directIp
      }
    } else {
      // 不信任代理头，直接使用 socket 远程地址
      ip = req.socket.remoteAddress ?? 'unknown'
    }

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