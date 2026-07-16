/**
 * REST API 速率限制中间件
 *
 * 基于滑动窗口的内存级速率限制，按 IP 地址限制请求频率。
 * 防止暴力破解 API Key、DDoS 攻击等。
 *
 * 三层速率限制策略：
 * 1. 完全豁免：基础设施级端点（/health、/sandbox），无速率限制
 * 2. 管理宽松：管理 API 端点（/llm/credentials、/agent-roles、/settings、/mcp、/rules、/skills、/advisor、/ab-test），
 *    使用独立的宽松限制（生产 600 次/分钟，开发 1200 次/分钟）
 * 3. 标准限制：其余所有端点，使用标准限制
 *
 * 配置：
 * - 环境变量 EVO_FORGE_RATE_LIMIT：每 IP 每分钟允许的请求数（默认 60）
 * - 环境变量 EVO_FORGE_RATE_LIMIT_DEV：开发环境下每 IP 每分钟允许的请求数（默认 600）
 * - 环境变量 EVO_FORGE_MGMT_RATE_LIMIT：管理 API 每 IP 每分钟允许的请求数（默认 600）
 * - 环境变量 EVO_FORGE_MGMT_RATE_LIMIT_DEV：开发环境下管理 API 每 IP 每分钟允许的请求数（默认 1200）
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
const DEV_DEFAULT_RATE_LIMIT = 600

/** 管理 API 生产环境默认速率限制（次/分钟） */
const MGMT_DEFAULT_RATE_LIMIT = 600

/** 管理 API 开发环境默认速率限制（次/分钟） */
const MGMT_DEV_DEFAULT_RATE_LIMIT = 1200

/**
 * 完全豁免速率限制的路径前缀
 *
 * 重要：此中间件通过 app.use('/api', rateLimitMiddleware) 挂载，
 * Express 在子路由挂载时 req.path 返回的是相对于挂载点的路径。
 * 例如请求 /api/sandbox/boot，中间件内 req.path 为 /sandbox/boot。
 * 因此豁免前缀不应包含 /api 前缀，否则永远不会匹配。
 *
 * ⚠️ 前缀匹配规则：使用 String.prototype.startsWith() 进行匹配，
 * 因此前缀不应带尾斜杠（trailing slash），否则无法同时匹配父路径和子路径：
 * - '/sandbox' 可匹配 '/sandbox'（概览）和 '/sandbox/boot'（子操作）
 * - '/sandbox/' 只匹配 '/sandbox/boot'，不匹配 '/sandbox'（概览端点丢失）
 *
 * 完全豁免的路径是基础设施级端点，不应受任何速率限制：
 * - /sandbox：沙箱管理（boot/destroy/status/sync），低频且启动依赖此端点，已有独立安全机制
 * - /health：健康检查，高频但轻量，用于存活探测
 */
const RATE_LIMIT_EXEMPT_PREFIXES = [
  '/sandbox',
  '/health',
]

/**
 * 管理 API 路径前缀（使用独立宽松速率限制）
 *
 * 这些路径是管理操作，需要更宽松的限制但不应完全豁免，
 * 以防止攻击者无限制调用这些端点。
 *
 * ⚠️ 前缀匹配规则：使用 String.prototype.startsWith() 进行匹配，
 * 因此前缀不应带尾斜杠（trailing slash），否则无法同时匹配父路径和子路径：
 * - '/llm/credentials' 可匹配 '/llm/credentials'（列表）和 '/llm/credentials/2/activate'（子操作）
 * - '/llm/credentials/' 只匹配 '/llm/credentials/2/activate'，不匹配 '/llm/credentials'（列表端点丢失）
 * - 同理 '/mcp' 可匹配 '/mcp'（概览）和 '/mcp/servers'（子操作）
 *
 * 路径说明：
 * - /llm/credentials：LLM 凭证管理（列表/激活/切换模型）
 * - /agent-roles：智能体角色管理
 * - /settings：用户设置读写
 * - /mcp：MCP 服务器管理（概览/连接/断开）
 * - /rules：规则管理
 * - /skills：Skill 列表查询（设置页面核心数据，高频读取但轻量）
 * - /advisor：Advisor 配置查询和审查触发（设置页面常规管理操作）
 * - /ab-test：A/B 测试管理（设置页面常规管理操作）
 */
const MANAGEMENT_PREFIXES = [
  '/llm/credentials',
  '/agent-roles',
  '/settings',
  '/mcp',
  '/rules',
  '/skills',
  '/advisor',
  '/ab-test',
]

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
 * 开发环境下自动放宽限制（默认 600 次/分钟），避免 React 19 StrictMode
 * 双重执行 effects + 多组件同时加载触发 429 恶性循环。
 *
 * @returns Express 中间件函数（附带 close 方法用于清理定时器）
 */
export function createRateLimitMiddleware() {
  const isDev = isDevEnvironment()

  // --- 标准速率限制配置 ---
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

  // --- 管理 API 速率限制配置 ---
  // 管理 API 使用独立的宽松限制，防止完全豁免带来的安全风险
  const managementMaxRequests = isDev
    ? parseInt(
        process.env.EVO_FORGE_MGMT_RATE_LIMIT_DEV ?? String(MGMT_DEV_DEFAULT_RATE_LIMIT),
        10,
      )
    : parseInt(
        process.env.EVO_FORGE_MGMT_RATE_LIMIT ?? String(MGMT_DEFAULT_RATE_LIMIT),
        10,
      )

  // 开发环境启动时打印提示
  if (isDev) {
    logger.info(
      `开发环境速率限制已放宽：标准 ${maxRequests} 次/分钟，管理 API ${managementMaxRequests} 次/分钟（生产环境为 ${appConfig.server.rateLimit} 次/分钟 / ${MGMT_DEFAULT_RATE_LIMIT} 次/分钟）`,
    )
  }

  // IP → 请求记录映射（标准限制）
  const requestLogs = new Map<string, RequestLog>()
  // IP → 请求记录映射（管理 API 宽松限制）
  const managementRequestLogs = new Map<string, RequestLog>()

  // 定期清理过期的请求记录（每 5 分钟）
  const cleanupInterval = setInterval(() => {
    const now = Date.now()
    // 清理标准限制记录
    for (const [ip, log] of requestLogs) {
      log.timestamps = log.timestamps.filter(t => now - t < WINDOW_MS)
      if (log.timestamps.length === 0) {
        requestLogs.delete(ip)
      }
    }
    // 清理管理 API 限制记录
    for (const [ip, log] of managementRequestLogs) {
      log.timestamps = log.timestamps.filter(t => now - t < WINDOW_MS)
      if (log.timestamps.length === 0) {
        managementRequestLogs.delete(ip)
      }
    }
  }, CLEANUP_INTERVAL_MS)

  // 确保进程退出时清理定时器
  if (cleanupInterval.unref) {
    cleanupInterval.unref()
  }

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    const requestPath = req.path ?? req.originalUrl ?? ''

    // 第一层：完全豁免检查（基础设施级端点，无速率限制）
    if (RATE_LIMIT_EXEMPT_PREFIXES.some(prefix => requestPath.startsWith(prefix))) {
      next()
      return
    }

    // 第二层：管理 API 检查（使用独立宽松限制）
    const isManagementPath = MANAGEMENT_PREFIXES.some(prefix => requestPath.startsWith(prefix))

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

    // 根据路径类型选择对应的请求记录和限制阈值
    const activeLimit = isManagementPath ? managementMaxRequests : maxRequests
    const activeLogs = isManagementPath ? managementRequestLogs : requestLogs

    const now = Date.now()
    let log = activeLogs.get(ip)

    if (!log) {
      log = { timestamps: [] }
      activeLogs.set(ip, log)
    }

    // 移除窗口外的旧请求记录
    log.timestamps = log.timestamps.filter(t => now - t < WINDOW_MS)

    // 检查是否超出限制
    if (log.timestamps.length >= activeLimit) {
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
    managementRequestLogs.clear()
  }

  return middleware
}