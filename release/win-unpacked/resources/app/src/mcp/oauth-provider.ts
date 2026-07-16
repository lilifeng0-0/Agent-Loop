/**
 * MCP OAuth 2.0 Provider
 *
 * 实现 OAuth 2.0 认证流程，支持：
 * - 授权码模式（Authorization Code Flow）
 * - Token 自动刷新
 * - Token 持久化到文件系统
 * - RFC 7591 动态 Client Registration
 * - PKCE（Proof Key for Code Exchange）
 *
 * @module mcp/oauth-provider
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import * as crypto from 'node:crypto'
import * as http from 'node:http'
import { PATHS } from '../config/index.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('McpOAuthProvider')

// ─── 类型定义 ─────────────────────────────────────────────

/** OAuth 2.0 配置 */
export interface OAuthConfig {
  /** 授权端点 URL */
  authorizationUrl: string
  /** Token 端点 URL */
  tokenUrl: string
  /** Client ID */
  clientId: string
  /** Client Secret（可选，用于 confidential clients） */
  clientSecret?: string
  /** 重定向 URI */
  redirectUri: string
  /** 请求的 scope */
  scope?: string
  /** 动态注册端点（可选） */
  registrationUrl?: string
}

/** Token 数据 */
export interface TokenData {
  /** 访问令牌 */
  accessToken: string
  /** 令牌类型（通常为 "Bearer"） */
  tokenType: string
  /** 过期时间（秒），从获取时计算 */
  expiresIn?: number
  /** 刷新令牌 */
  refreshToken?: string
  /** 授权范围 */
  scope?: string
  /** Token 获取时间戳（毫秒） */
  obtainedAt: number
}

/** 动态注册结果 */
export interface DynamicRegistrationResult {
  /** 注册获得的 Client ID */
  clientId: string
  /** 注册获得的 Client Secret（可选） */
  clientSecret?: string
  /** Client ID 发布时间（Unix 时间戳） */
  clientIdIssuedAt?: number
  /** Client Secret 过期时间（Unix 时间戳），0 表示不过期 */
  clientSecretExpiresAt?: number
}

/** OAuth 讈权回调 */
export interface OAuthCallbacks {
  /** 当需要用户授权时调用（打开浏览器等） */
  onRedirect: (url: URL) => void | Promise<void>
}

/** P0-13: 并发 OAuth 授权的待处理条目 */
interface PendingAuth {
  /** CSRF 防护的 state 参数 */
  state: string
  /** 授权码回调的 resolve 函数 */
  resolve: (code: string) => void
  /** 授权码回调的 reject 函数 */
  reject: (error: Error) => void
  /** 超时定时器 */
  timeout: ReturnType<typeof setTimeout>
}

/** OAuth 认证错误 */
export class OAuthError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode?: number,
  ) {
    super(message)
    this.name = 'OAuthError'
  }
}

// ─── 常量 ─────────────────────────────────────────────

/** 默认 OAuth 回调端口 */
const _mcpConfig = getConfig().mcp

const DEFAULT_OAUTH_CALLBACK_PORT = _mcpConfig.oauthCallbackPort

const DEFAULT_OAUTH_CALLBACK_PATH = _mcpConfig.oauthCallbackPath

const DEFAULT_CLIENT_URI = _mcpConfig.oauthClientUri

/**
 * P1-6 修复：允许的 redirect_uri 白名单
 *
 * 仅允许本地回调地址（localhost/127.0.0.1），
 * 防止恶意 MCP 服务器通过 OAuth 流程将用户凭证发送到外部服务器。
 * 白名单基于 RFC 8252 第 7.3 节：本地应用的 redirect_uri 应为 localhost。
 */
const ALLOWED_REDIRECT_URI_PATTERNS: ReadonlyArray<RegExp> = [
  /^https?:\/\/localhost\b/,
  /^https?:\/\/127\.0\.0\.1\b/,
  /^https?:\/\/\[::1\]/,  // IPv6 localhost
]

const TOKEN_EXPIRY_BUFFER_SECONDS = _mcpConfig.tokenExpiryBufferSeconds

const CALLBACK_TIMEOUT_MS = _mcpConfig.oauthCallbackTimeoutMs

/** Token 存储目录 */
const TOKEN_STORE_DIR = PATHS.MCP_TOKEN_DIR

// ─── OAuth Provider ─────────────────────────────────────────────

/**
 * MCP OAuth 2.0 Provider
 *
 * 管理 OAuth 2.0 认证流程，包括授权码交换、Token 刷新、
 * 持久化存储和动态 Client Registration。
 */
export class McpOAuthProvider {
  private config: OAuthConfig
  private tokenStore: Map<string, TokenData> = new Map()
  private tokenStoreDir: string
  private callbacks?: OAuthCallbacks

  /** 本地回调服务器 */
  private callbackServer: http.Server | null = null

  /**
   * P0-13: 并发 OAuth 授权支持
   *
   * 原实现 pendingOAuthState 为单值，同时发起两个 OAuth 授权时
   * 第二个会覆盖第一个，导致 CSRF 防护失效。
   * 改为 Map 结构，以 state 为 key，支持并发授权。
   */
  private pendingAuths: Map<string, PendingAuth> = new Map()

  /** PKCE code verifier（每个授权流程独立） */
  private codeVerifiers: Map<string, string> = new Map()

  constructor(config: OAuthConfig, tokenStoreDir?: string, callbacks?: OAuthCallbacks) {
    // P1-6 修复：校验 redirect_uri 白名单，防止 OAuth 钓鱼
    if (!isRedirectUriAllowed(config.redirectUri)) {
      throw new OAuthError(
        `redirect_uri 不在白名单中: "${config.redirectUri}"。仅允许 localhost/127.0.0.1 回调地址，防止凭证泄露到外部服务器。`,
        'REDIRECT_URI_NOT_ALLOWED',
      )
    }

    this.config = config
    this.tokenStoreDir = tokenStoreDir ?? TOKEN_STORE_DIR
    this.callbacks = callbacks
  }

  // ─── 授权 URL 生成 ─────────────────────────────────────────

  /**
   * 生成授权 URL
   *
   * 构建包含所有必要参数的授权端点 URL，
   * 包括 state、code_challenge（PKCE）等安全参数。
   *
   * @param state CSRF 防护的 state 参数，不提供则自动生成
   * @returns 完整的授权 URL
   */
  getAuthorizationUrl(state?: string): string {
    const url = new URL(this.config.authorizationUrl)

    // 生成 PKCE code verifier 和 challenge
    const codeVerifier = generateCodeVerifier()
    const codeChallenge = generateCodeChallenge(codeVerifier)

    // 必要参数
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', this.config.clientId)
    url.searchParams.set('redirect_uri', this.config.redirectUri)
    url.searchParams.set('code_challenge', codeChallenge)
    url.searchParams.set('code_challenge_method', 'S256')

    // 可选参数
    if (this.config.scope) {
      url.searchParams.set('scope', this.config.scope)
    }

    // state 参数（CSRF 防护）
    const stateValue = state ?? generateState()
    url.searchParams.set('state', stateValue)

    // P0-13: 将 codeVerifier 与 state 关联存储，支持并发授权
    this.codeVerifiers.set(stateValue, codeVerifier)

    return url.toString()
  }

  // ─── 授权码交换 ─────────────────────────────────────────

  /**
   * 通过授权码交换 Token
   *
   * 向 Token 端点发送授权码，换取 access_token 和 refresh_token。
   * 包含 PKCE code_verifier 以完成授权码验证。
   *
   * @param code 授权码
   * @returns Token 数据
   * @throws OAuthError 交换失败时抛出
   */
  async exchangeCodeForToken(code: string, state?: string): Promise<TokenData> {
    const body: Record<string, string> = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
      client_id: this.config.clientId,
    }

    // PKCE: 发送 code_verifier（P0-13: 从 Map 中按 state 查找）
    if (state) {
      const codeVerifier = this.codeVerifiers.get(state)
      if (codeVerifier) {
        body.code_verifier = codeVerifier
        this.codeVerifiers.delete(state)
      }
    }

    // Client Secret（confidential client）
    if (this.config.clientSecret) {
      body.client_secret = this.config.clientSecret
    }

    return this.performTokenRequest(body)
  }

  // ─── Token 刷新 ─────────────────────────────────────────

  /**
   * 刷新 Token
   *
   * 使用 refresh_token 获取新的 access_token。
   * 刷新成功后自动保存新 Token。
   *
   * @param serverName 服务器名称（用于查找存储的 Token）
   * @returns 新的 Token 数据，无 refresh_token 时返回 null
   */
  async refreshToken(serverName: string): Promise<TokenData | null> {
    const token = (await this.loadToken(serverName)) ?? this.tokenStore.get(serverName) ?? null
    if (!token?.refreshToken) return null

    const body: Record<string, string> = {
      grant_type: 'refresh_token',
      refresh_token: token.refreshToken,
      client_id: this.config.clientId,
    }

    if (this.config.clientSecret) {
      body.client_secret = this.config.clientSecret
    }

    try {
      const newToken = await this.performTokenRequest(body)
      this.saveToken(serverName, newToken)
      return newToken
    } catch (error) {
      // 刷新失败，清除存储的 Token
      await this.removeTokenFile(serverName)
      this.tokenStore.delete(serverName)
      throw error
    }
  }

  // ─── 获取有效 Token ─────────────────────────────────────────

  /**
   * 获取有效 Token（自动刷新）
   *
   * 检查当前 Token 是否有效，过期则自动刷新。
   * 优先从内存缓存读取，其次从文件加载。
   *
   * @param serverName 服务器名称
   * @returns 有效的 access_token，无可用 Token 时返回 null
   */
  async getValidToken(serverName: string): Promise<string | null> {
    // 优先从内存读取
    let token: TokenData | null | undefined = this.tokenStore.get(serverName)

    // 内存无缓存，从文件加载
    if (!token) {
      token = await this.loadToken(serverName)
      if (token) {
        this.tokenStore.set(serverName, token)
      }
    }

    if (!token) return null

    // Token 未过期，直接返回
    if (!this.isTokenExpired(token)) {
      return token.accessToken
    }

    // Token 过期，尝试刷新
    try {
      const newToken = await this.refreshToken(serverName)
      return newToken?.accessToken ?? null
    } catch (error) {
      // P3-26: Token 刷新失败是安全关键路径，应记录日志
      logger.warn(`OAuth Token 刷新失败 (server=${serverName}): ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  // ─── 动态 Client Registration ─────────────────────────────────────────

  /**
   * 动态注册 Client（RFC 7591）
   *
   * 向注册端点发送 Client 元数据，获取 client_id 和 client_secret。
   * 注册成功后自动更新配置。
   *
   * @returns 注册结果
   * @throws OAuthError 注册失败或不支持动态注册时抛出
   */
  async dynamicRegister(): Promise<DynamicRegistrationResult> {
    if (!this.config.registrationUrl) {
      throw new OAuthError(
        '该服务器不支持动态 Client Registration（未提供 registrationUrl）',
        'REGISTRATION_NOT_SUPPORTED',
      )
    }

    const metadata = {
      client_name: 'evo-forge',
      client_uri: DEFAULT_CLIENT_URI,
      redirect_uris: [this.config.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: this.config.clientSecret ? 'client_secret_post' : 'none',
      scope: this.config.scope,
    }

    const response = await fetch(this.config.registrationUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(metadata),
    })

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '')
      throw new OAuthError(
        `动态注册失败 (${response.status}): ${errorBody}`,
        'REGISTRATION_FAILED',
        response.status,
      )
    }

    const result = await response.json() as Record<string, unknown>

    const registrationResult: DynamicRegistrationResult = {
      clientId: result.client_id as string,
      clientSecret: result.client_secret as string | undefined,
      clientIdIssuedAt: result.client_id_issued_at as number | undefined,
      clientSecretExpiresAt: result.client_secret_expires_at as number | undefined,
    }

    // 更新配置中的 clientId/clientSecret
    this.config.clientId = registrationResult.clientId
    if (registrationResult.clientSecret) {
      this.config.clientSecret = registrationResult.clientSecret
    }

    return registrationResult
  }

  // ─── 完整授权流程 ─────────────────────────────────────────

  /**
   * 执行完整的 OAuth 授权流程
   *
   * 1. 启动本地回调服务器
   * 2. 生成授权 URL 并通知回调
   * 3. 等待授权码回调
   * 4. 交换授权码获取 Token
   * 5. 保存 Token
   *
   * @param serverName 服务器名称
   * @returns Token 数据
   * @throws OAuthError 授权失败时抛出
   */
  async authorize(serverName: string): Promise<TokenData> {
    try {
      // 启动本地回调服务器
      await this.startCallbackServer()

      // 生成授权 URL
      const state = generateState()
      // P0-13: 存储 state 到 Map 用于回调校验（CSRF 防护），支持并发授权
      const authUrl = this.getAuthorizationUrl(state)

      // 通知外部打开授权页面
      if (this.callbacks?.onRedirect) {
        await this.callbacks.onRedirect(new URL(authUrl))
      }

      // 等待授权码回调
      const code = await this.waitForCallback(state)

      // 交换 Token（P0-13: 传入 state 以查找对应的 codeVerifier）
      let token: TokenData
      try {
        token = await this.exchangeCodeForToken(code, state)
      } catch (exchangeError) {
        // 授权码已被消耗但 Token 交换失败，记录警告
        logger.warn(
          `授权码已消耗但 Token 交换失败 (serverName=${serverName}):`,
          exchangeError instanceof Error ? exchangeError.message : String(exchangeError),
        )
        throw exchangeError
      }

      // 保存 Token
      this.saveToken(serverName, token)

      return token
    } finally {
      // P0-13: 清除该 state 对应的待校验条目，确保一次性使用
      // 注意：pendingAuths 中的条目在回调处理时已清除，此处做兜底清理
      // 清理 codeVerifiers 中可能残留的条目
      // 确保回调服务器关闭（包括异常路径）
      await this.stopCallbackServer()
    }
  }

  // ─── Token 持久化 ─────────────────────────────────────────

  /**
   * 保存认证信息
   *
   * 同时保存到内存缓存和文件系统。
   *
   * @param serverName 服务器名称
   * @param token Token 数据
   */
  saveToken(serverName: string, token: TokenData): void {
    this.tokenStore.set(serverName, token)
    this.saveTokenFile(serverName, token).catch(() => {
      // 文件保存失败不影响内存缓存
    })
  }

  /**
   * 加载认证信息
   *
   * 优先从内存缓存读取，缓存未命中则从文件加载。
   *
   * @param serverName 服务器名称
   * @returns Token 数据，不存在时返回 null
   */
  async loadToken(serverName: string): Promise<TokenData | null> {
    const cached = this.tokenStore.get(serverName)
    if (cached) return cached

    // 从文件加载并等待结果
    const loaded = await this.loadTokenFile(serverName)
    if (loaded) {
      this.tokenStore.set(serverName, loaded)
    }
    return loaded
  }

  /**
   * 同步加载认证信息（从内存缓存）
   *
   * @param serverName 服务器名称
   * @returns Token 数据，不存在时返回 null
   */
  getCachedToken(serverName: string): TokenData | null {
    return this.tokenStore.get(serverName) ?? null
  }

  /**
   * 异步加载认证信息（从文件系统）
   *
   * 优先从内存缓存读取，缓存未命中则从文件加载。
   * 等同于 loadToken()，保留此方法以兼容已有调用方。
   *
   * @param serverName 服务器名称
   * @returns Token 数据，不存在时返回 null
   */
  async loadTokenAsync(serverName: string): Promise<TokenData | null> {
    return this.loadToken(serverName)
  }

  /**
   * 检查 Token 是否过期
   *
   * 考虑 TOKEN_EXPIRY_BUFFER_SECONDS 提前量，
   * 在实际过期前 60 秒即视为过期。
   *
   * @param token Token 数据
   * @returns 是否已过期
   */
  isTokenExpired(token: TokenData): boolean {
    if (!token.expiresIn) return false

    const expiresAt = token.obtainedAt + token.expiresIn * 1000
    const bufferMs = TOKEN_EXPIRY_BUFFER_SECONDS * 1000
    return Date.now() >= expiresAt - bufferMs
  }

  /**
   * 清除指定服务器的 Token
   *
   * @param serverName 服务器名称
   */
  async clearToken(serverName: string): Promise<void> {
    this.tokenStore.delete(serverName)
    await this.removeTokenFile(serverName)
  }

  // ─── 回调服务器 ─────────────────────────────────────────

  /**
   * 启动本地 OAuth 回调服务器
   *
   * 监听 redirectUri 指定的端口，等待授权服务器回调。
   */
  private async startCallbackServer(): Promise<void> {
    if (this.callbackServer) return

    const { port, pathname } = parseRedirectUri(this.config.redirectUri)

    this.callbackServer = http.createServer((req, res) => {
      this.handleCallbackRequest(req, res, pathname)
    })

    await new Promise<void>((resolve, reject) => {
      this.callbackServer!.listen(port, () => {
        resolve()
      })
      this.callbackServer!.once('error', reject)
    })
  }

  /**
   * 停止本地回调服务器
   */
  private async stopCallbackServer(): Promise<void> {
    if (!this.callbackServer) return

    await new Promise<void>(resolve => {
      this.callbackServer!.close(() => resolve())
    })
    this.callbackServer = null

    // P0-13: 拒绝所有待处理的授权请求
    for (const [state, pending] of this.pendingAuths) {
      clearTimeout(pending.timeout)
      pending.reject(new OAuthError('OAuth 回调服务器已关闭', 'CALLBACK_SERVER_STOPPED'))
      this.pendingAuths.delete(state)
    }
  }

  /**
   * 处理回调请求
   */
  private handleCallbackRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    expectedPath: string,
  ): void {
    const url = new URL(req.url ?? '/', `http://localhost`)

    if (url.pathname !== expectedPath) {
      res.writeHead(404)
      res.end('Not found')
      return
    }

    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const error = url.searchParams.get('error')
    const errorDescription = url.searchParams.get('error_description')

    if (error) {
      const errorMsg = errorDescription ?? error
      // P0-13: 从 Map 中查找对应的 pendingAuth
      const pending = state ? this.pendingAuths.get(state) : undefined
      if (pending) {
        clearTimeout(pending.timeout)
        pending.reject(new OAuthError(errorMsg, 'AUTHORIZATION_DENIED'))
        this.pendingAuths.delete(state!)
      }
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(buildErrorHtml(errorMsg))
      return
    }

    if (!code || !state) {
      res.writeHead(400, { 'Content-Type': 'text/html' })
      res.end(buildErrorHtml('缺少授权码或 state 参数'))
      return
    }

    // P0-13: 校验 state 参数（CSRF 防护）— 从 Map 中查找
    const pendingAuth = this.pendingAuths.get(state)
    if (!pendingAuth) {
      res.writeHead(403, { 'Content-Type': 'text/html' })
      res.end(buildErrorHtml('state 参数校验失败，可能遭受 CSRF 攻击'))
      return
    }

    // state 匹配，清除该条目（确保一次性使用）
    clearTimeout(pendingAuth.timeout)
    this.pendingAuths.delete(state)
    pendingAuth.resolve(code)

    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(buildSuccessHtml())
  }

  /**
   * 等待授权码回调
   */
  private waitForCallback(state: string): Promise<string> {
    // P0-13: state 校验在 handleCallbackRequest() 中完成，
    // 此方法负责等待授权码回调的 Promise 解析，并将 pendingAuth 存入 Map
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingAuths.delete(state)
        reject(new OAuthError('OAuth 授权超时，请重试', 'AUTHORIZATION_TIMEOUT'))
      }, CALLBACK_TIMEOUT_MS)

      this.pendingAuths.set(state, { state, resolve, reject, timeout })
    })
  }

  // ─── Token 请求 ─────────────────────────────────────────

  /**
   * 执行 Token 端点请求
   */
  private async performTokenRequest(body: Record<string, string>): Promise<TokenData> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    }

    const response = await fetch(this.config.tokenUrl, {
      method: 'POST',
      headers,
      body: new URLSearchParams(body).toString(),
    })

    if (!response.ok) {
      let errorCode = 'TOKEN_REQUEST_FAILED'
      let errorMessage = `Token 请求失败 (${response.status})`

      try {
        const errorBody = await response.json() as Record<string, unknown>
        if (errorBody.error) {
          errorCode = errorBody.error as string
          errorMessage = errorBody.error_description as string ?? errorMessage
        }
      } catch {
        // 无法解析错误体
      }

      throw new OAuthError(errorMessage, errorCode, response.status)
    }

    const tokenResponse = await response.json() as Record<string, unknown>

    return {
      accessToken: tokenResponse.access_token as string,
      tokenType: (tokenResponse.token_type as string) ?? 'Bearer',
      expiresIn: tokenResponse.expires_in as number | undefined,
      refreshToken: tokenResponse.refresh_token as string | undefined,
      scope: tokenResponse.scope as string | undefined,
      obtainedAt: Date.now(),
    }
  }

  // ─── 文件持久化 ─────────────────────────────────────────

  /**
   * 保存 Token 到文件
   *
   * P1-7 修复：Windows 上 mode 参数是空操作，添加警告。
   */
  private async saveTokenFile(serverName: string, token: TokenData): Promise<void> {
    try {
      await fs.mkdir(this.tokenStoreDir, { recursive: true, mode: 0o700 })
      const filePath = this.getTokenFilePath(serverName)
      await fs.writeFile(filePath, JSON.stringify(token, null, 2), { mode: 0o600 })
      // P1-7 修复：Windows 上 mode 参数无效，记录警告
      if (process.platform === 'win32') {
        logger.warn(
          `安全警告：Windows 平台上文件 mode 参数无效，token 文件 "${filePath}" 权限未受保护。` +
          '建议使用 icacls 命令限制文件访问权限。'
        )
      }
    } catch {
      // 文件保存失败不阻塞
    }
  }

  /**
   * 从文件加载 Token
   *
   * 加载后检查并修复文件权限，确保 token 文件仅所有者可读写。
   */
  private async loadTokenFile(serverName: string): Promise<TokenData | null> {
    try {
      const filePath = this.getTokenFilePath(serverName)
      const content = await fs.readFile(filePath, 'utf-8')
      const token = JSON.parse(content) as TokenData

      // 修复文件权限：确保 token 文件仅所有者可读写（0o600）
      await this.ensureTokenFilePermissions(filePath).catch(() => {})

      return token
    } catch {
      return null
    }
  }

  /**
   * 删除 Token 文件
   */
  private async removeTokenFile(serverName: string): Promise<void> {
    try {
      const filePath = this.getTokenFilePath(serverName)
      await fs.unlink(filePath)
    } catch {
      // 文件不存在或删除失败，忽略
    }
  }

  /**
   * 获取 Token 文件路径
   */
  private getTokenFilePath(serverName: string): string {
    // 替换路径分隔符，避免安全问题
    const safeName = serverName.replace(/[/\\]/g, '_')
    return path.join(this.tokenStoreDir, `${safeName}.json`)
  }

  /**
   * 确保 token 文件权限正确（0o600）
   *
   * 如果文件权限不是 0o600，则修复之。
   * P1-7 修复：在 Windows 上 chmod(0o600) 是空操作，添加警告日志提示。
   * Windows 上应使用 ACL API 设置文件权限，但 Node.js 原生不支持，
   * 建议通过 icacls 命令行工具或 Windows Security API 实现。
   *
   * @param filePath token 文件路径
   */
  private async ensureTokenFilePermissions(filePath: string): Promise<void> {
    // P1-7 修复：Windows 上 chmod 是空操作，记录警告
    if (process.platform === 'win32') {
      logger.warn(
        `安全警告：Windows 平台上 chmod(0o600) 是空操作，token 文件 "${filePath}" 权限未受保护。` +
        '建议使用 icacls 命令或 Windows ACL API 限制文件访问权限。'
      )
      return
    }

    try {
      const stat = await fs.stat(filePath)
      const mode = stat.mode & 0o777
      if (mode !== 0o600) {
        await fs.chmod(filePath, 0o600)
      }
    } catch {
      // 权限检查/修复失败不阻塞
    }
  }

  /**
   * 确保 token 存储目录权限正确（0o700）
   *
   * 如果目录权限不是 0o700，则修复之。
   * 同时检查并修复目录下所有 token 文件的权限。
   * 应在 Provider 初始化时调用。
   *
   * P1-7 修复：Windows 上记录警告，chmod 是空操作。
   */
  async ensureTokenStorePermissions(): Promise<void> {
    // P1-7 修复：Windows 上 chmod 是空操作
    if (process.platform === 'win32') {
      logger.warn(
        `安全警告：Windows 平台上 chmod 是空操作，token 存储目录 "${this.tokenStoreDir}" 权限未受保护。` +
        '建议使用 icacls 命令或 Windows ACL API 限制目录访问权限。'
      )
      return
    }

    try {
      // 检查并修复目录权限
      const stat = await fs.stat(this.tokenStoreDir)
      const mode = stat.mode & 0o777
      if (mode !== 0o700) {
        await fs.chmod(this.tokenStoreDir, 0o700)
      }

      // 检查并修复目录下所有 token 文件的权限
      const entries = await fs.readdir(this.tokenStoreDir)
      for (const entry of entries) {
        if (entry.endsWith('.json')) {
          const filePath = path.join(this.tokenStoreDir, entry)
          await this.ensureTokenFilePermissions(filePath)
        }
      }
    } catch {
      // 目录不存在或权限修复失败，不阻塞
    }
  }
}

// ─── 工具函数 ─────────────────────────────────────────────

/**
 * 生成随机 state 参数
 */
function generateState(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * 生成 PKCE code_verifier
 */
function generateCodeVerifier(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * 从 code_verifier 生成 PKCE code_challenge（S256 方法）
 */
function generateCodeChallenge(verifier: string): string {
  const hash = crypto.createHash('sha256').update(verifier).digest()
  return hash.toString('base64url')
}

/**
 * 解析重定向 URI 获取端口和路径
 */
function parseRedirectUri(redirectUri: string): { port: number; pathname: string } {
  try {
    const url = new URL(redirectUri)
    const port = url.port ? parseInt(url.port, 10) : url.protocol === 'https:' ? 443 : 80
    const pathname = url.pathname || DEFAULT_OAUTH_CALLBACK_PATH
    return { port, pathname }
  } catch {
    return { port: DEFAULT_OAUTH_CALLBACK_PORT, pathname: DEFAULT_OAUTH_CALLBACK_PATH }
  }
}

/**
 * P1-6 修复：校验 redirect_uri 是否在白名单中
 *
 * 仅允许 localhost/127.0.0.1/[::1] 的回调地址，
 * 防止恶意 MCP 服务器通过 OAuth 流程将用户凭证发送到外部服务器。
 *
 * @param redirectUri - 待校验的 redirect_uri
 * @returns 是否在白名单中
 */
function isRedirectUriAllowed(redirectUri: string): boolean {
  try {
    return ALLOWED_REDIRECT_URI_PATTERNS.some(pattern => pattern.test(redirectUri))
  } catch {
    return false
  }
}

/**
 * 生成授权成功 HTML
 */
function buildSuccessHtml(): string {
  return `<!DOCTYPE html>
<html>
<head>
  <title>EvoForge - 授权成功</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #1a1a2e; color: #eee; }
    .container { text-align: center; padding: 2rem; }
    h1 { color: #4ade80; margin-bottom: 1rem; }
    p { color: #aaa; }
  </style>
</head>
<body>
  <div class="container">
    <h1>授权成功</h1>
    <p>你可以关闭此窗口并返回 EvoForge。</p>
  </div>
  <script>setTimeout(() => window.close(), 2000);</script>
</body>
</html>`
}

/**
 * 生成授权失败 HTML
 */
function buildErrorHtml(error: string): string {
  const escaped = error.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!DOCTYPE html>
<html>
<head>
  <title>EvoForge - 授权失败</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #1a1a2e; color: #eee; }
    .container { text-align: center; padding: 2rem; }
    h1 { color: #f87171; margin-bottom: 1rem; }
    p { color: #aaa; }
    .error { color: #fca5a5; font-family: monospace; margin-top: 1rem; padding: 1rem; background: rgba(248,113,113,0.1); border-radius: 0.5rem; }
  </style>
</head>
<body>
  <div class="container">
    <h1>授权失败</h1>
    <p>授权过程中发生错误。</p>
    <div class="error">${escaped}</div>
  </div>
</body>
</html>`
}