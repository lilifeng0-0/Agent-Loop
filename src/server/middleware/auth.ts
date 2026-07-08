/**
 * API Key 认证中间件
 *
 * 从 `Authorization: Bearer <key>` 或 `?apiKey=<key>` 读取 API Key，
 * 通过环境变量 `SKILL_CANVAS_API_KEY` 配置。
 *
 * 安全特性：
 * - 使用恒定时间比较（timingSafeEqual）防止时序攻击
 * - 无论密钥是否匹配，都遍历完整长度，不提前返回
 * - 生产环境（NODE_ENV=production）必须设置 SKILL_CANVAS_API_KEY，否则拒绝请求
 * - 优先从 Authorization header 读取 API Key，URL 查询参数已废弃
 *
 * @module server/middleware/auth
 */

import type { Request, Response, NextFunction } from 'express'
import { getConfig } from '../../config/loader'
import { createLogger } from '../../utils/logger'

const logger = createLogger('Auth')
const appConfig = getConfig()


/**
 * 恒定时间字符串比较
 *
 * 使用 XOR 操作逐字符比较两个字符串，无论是否匹配都遍历完整长度，
 * 防止攻击者通过响应时间差异推断密钥内容（时序攻击）。
 *
 * 注意：当两个字符串长度不同时，仍然会比较到较长字符串的末尾，
 * 但最终结果一定为不相等。
 *
 * @param a - 第一个字符串
 * @param b - 第二个字符串
 * @returns 两个字符串是否相等
 */
export function timingSafeEqual(a: string, b: string): boolean {
  // 长度不同时，结果一定为 false，但仍然需要恒定时间
  // 使用 XOR 累积差异，避免提前返回
  let result = a.length ^ b.length

  const maxLen = Math.max(a.length, b.length)
  for (let i = 0; i < maxLen; i++) {
    // 超出范围的字符用 0 代替，确保循环次数恒定
    const charA = i < a.length ? a.charCodeAt(i) : 0
    const charB = i < b.length ? b.charCodeAt(i) : 0
    result |= charA ^ charB
  }

  return result === 0
}

/**
 * 创建 API Key 认证中间件
 *
 * 认证逻辑：
 * 1. 如果 `SKILL_CANVAS_API_KEY` 环境变量未设置：
 *    - 生产环境（NODE_ENV=production）→ 拒绝请求，返回 503
 *    - 开发环境 → 跳过认证，每次请求打印警告
 * 2. 优先从 `Authorization: Bearer <key>` 头读取 API Key
 * 3. 如果头中没有，从 `?apiKey=<key>` 查询参数读取（已废弃，向后兼容）
 * 4. 比对 API Key，不匹配返回 401
 *
 * @returns Express 中间件函数
 */
export function createAuthMiddleware() {
  const configuredKey = process.env.SKILL_CANVAS_API_KEY
  const isProduction = (process.env.NODE_ENV ?? appConfig.server.nodeEnv) === 'production'
  let authWarningLogged = false

  return (req: Request, res: Response, next: NextFunction): void => {
    // 环境变量未设置时的处理
    if (!configuredKey) {
      if (isProduction) {
        // P0-2: 生产环境必须设置 API Key，否则拒绝请求
        res.status(503).json({
          error: '服务暂不可用：SKILL_CANVAS_API_KEY must be set in production environment',
        })
        return
      }

      // 开发模式：跳过认证，仅在首次请求时打印警告
      if (!authWarningLogged) {
        logger.warn(
          'SKILL_CANVAS_API_KEY 环境变量未设置，认证已跳过（开发模式）。' +
          '生产环境请务必设置此环境变量。',
        )
        authWarningLogged = true
      }
      next()
      return
    }

    // P1-6: 优先从 Authorization 头读取
    const authHeader = req.headers.authorization
    let providedKey: string | undefined

    if (authHeader?.startsWith('Bearer ')) {
      providedKey = authHeader.slice(7).trim()
    }

    // P1-6: 从查询参数读取（已废弃，向后兼容）
    if (!providedKey && typeof req.query.apiKey === 'string') {
      providedKey = req.query.apiKey

      // P2-10 修复：增强废弃警告，使用 DEPRECATED 标记和更详细的说明
      // URL 查询参数中的 API Key 会被浏览器历史记录、服务器日志、Referrer 头等记录
      // 存在凭据泄露风险，应在下个大版本移除此兼容路径
      logger.warn(
        '[DEPRECATED] API Key 通过 URL 查询参数传输已被废弃，存在凭据泄露风险。' +
        '请使用 Authorization: Bearer <key> 头替代。' +
        `来源 IP: ${req.socket.remoteAddress ?? 'unknown'}, 路径: ${req.path}`
      )
    }

    // 校验（使用恒定时间比较防止时序攻击）
    if (!providedKey || !timingSafeEqual(providedKey, configuredKey)) {
      res.status(401).json({
        error: '认证失败：API Key 无效或缺失',
        hint: '请通过 Authorization: Bearer <key> 头提供有效的 API Key（URL 查询参数方式已废弃）',
      })
      return
    }

    next()
  }
}

/**
 * 验证 WebSocket 升级请求的 API Key
 *
 * P1-6: 优先从 WebSocket 协议 header 读取 API Key，
 * URL 查询参数保留但标记为已废弃。
 *
 * 如果环境变量未设置：
 * - 生产环境 → 拒绝连接
 * - 开发环境 → 允许所有连接
 *
 * @param searchParams - WebSocket 升级请求 URL 的查询参数
 * @param headers - WebSocket 升级请求的 HTTP headers
 * @returns 是否通过认证
 */
export function validateWsAuth(
  searchParams: URLSearchParams,
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const configuredKey = process.env.SKILL_CANVAS_API_KEY
  const isProduction = (process.env.NODE_ENV ?? appConfig.server.nodeEnv) === 'production'

  // 环境变量未设置时的处理
  if (!configuredKey) {
    if (isProduction) {
      // P0-2: 生产环境必须设置 API Key
      return false
    }
    // 开发模式：允许所有
    return true
  }

  let providedKey: string | undefined

  // P1-6: 优先从 Authorization header 读取
  const authHeader = headers.authorization
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    providedKey = authHeader.slice(7).trim()
  }

  // P1-6: 从查询参数读取（已废弃，向后兼容）
  if (!providedKey) {
    const queryKey = searchParams.get('apiKey')
    if (queryKey) {
      providedKey = queryKey
      // P2-10 修复：增强废弃警告
      logger.warn(
        '[DEPRECATED] WebSocket API Key 通过 URL 查询参数传输已被废弃，存在凭据泄露风险。' +
        '请使用 Authorization: Bearer <key> 头替代。'
      )
    }
  }

  // 使用恒定时间比较防止时序攻击
  if (!providedKey || !timingSafeEqual(providedKey, configuredKey)) {
    return false
  }

  return true
}
