/**
 * MCP 连接抽象基类
 *
 * 定义 MCP 服务器连接的抽象接口和通用逻辑，
 * 包括连接状态管理、自动重连机制、超时处理和 OAuth 认证。
 * 具体的传输方式（stdio/SSE）由子类实现。
 *
 * @module mcp/connection
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type {
  MCPConnectionConfig,
  MCPConnectionStatus,
  MCPToolDef,
  MCPResource,
  MCPPromptTemplate,
  MCPOAuthConfig,
  ElicitRequest,
  ElicitResult,
} from './types.js'
import { McpOAuthProvider, type OAuthCallbacks, OAuthError } from './oauth-provider.js'
import type { ElicitationHandler } from './elicitation-handler.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const appConfig = getConfig()


/** 默认 OAuth 回调 URL（优先环境变量 > config.json > 硬编码默认值） */
const DEFAULT_OAUTH_REDIRECT_URI =
  process.env.MCP_OAUTH_REDIRECT_URI ?? appConfig.mcp.oauthRedirectUri

/** 默认最大重连次数 */
const DEFAULT_MAX_RECONNECT_ATTEMPTS = appConfig.mcp.maxReconnectAttempts

/** 默认重连最大间隔（毫秒） */
const DEFAULT_MAX_RECONNECT_INTERVAL = appConfig.mcp.maxReconnectInterval

const logger = createLogger('MCPConnection')

/**
 * MCP 连接抽象基类
 *
 * 提供连接状态管理、自动重连、超时控制和 OAuth 认证的通用逻辑。
 * 子类需实现具体的传输层连接方法。
 */
export abstract class MCPConnection {
  /** 服务器名称 */
  readonly serverName: string

  /** 连接配置 */
  protected readonly config: MCPConnectionConfig

  /** 当前连接状态 */
  protected status: MCPConnectionStatus = 'disconnected'

  /** 当前重试次数 */
  protected retryCount = 0

  /** 当前重连次数（断线后累计） */
  protected reconnectAttemptCount = 0

  /** 上次成功连接的时间戳（毫秒） */
  protected lastConnectedAt: number | null = null

  /** 已发现的工具数量 */
  protected toolCount = 0

  /** 已发现的资源数量 */
  protected resourceCount = 0

  /** 已发现的 Prompt 模板数量 */
  protected promptCount = 0

  /** 状态变更回调 */
  protected onStatusChange?: (status: MCPConnectionStatus, serverName: string) => void

  /** 重连定时器 */
  protected reconnectTimer: ReturnType<typeof setTimeout> | null = null

  /** 连接是否已主动关闭 */
  protected intentionallyClosed = false

  /** OAuth Provider 实例（可选） */
  protected oauthProvider: McpOAuthProvider | null = null

  /** 当前 OAuth Token */
  protected currentToken: string | null = null

  /** Elicitation Handler 实例（可选，用于处理交互式确认请求） */
  protected elicitationHandler: ElicitationHandler | null = null

  /** 最大重连次数（默认 10） */
  protected readonly maxReconnectAttempts: number

  /** 重连最大间隔（毫秒，默认 60000） */
  protected readonly maxReconnectInterval: number

  constructor(config: MCPConnectionConfig) {
    this.serverName = config.serverName
    this.config = config
    this.maxReconnectAttempts = config.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS
    this.maxReconnectInterval = config.maxReconnectInterval ?? DEFAULT_MAX_RECONNECT_INTERVAL

    // 初始化 OAuth Provider（如果配置了 OAuth）
    if (config.oauth) {
      this.oauthProvider = this.createOAuthProvider(config.oauth)
    }
  }

  /**
   * 创建 OAuth Provider 实例
   *
   * 可被子类覆写以自定义 OAuth 行为。
   */
  protected createOAuthProvider(oauthConfig: MCPOAuthConfig): McpOAuthProvider {
    const fullConfig = {
      authorizationUrl: oauthConfig.authorizationUrl,
      tokenUrl: oauthConfig.tokenUrl,
      clientId: oauthConfig.clientId ?? '',
      clientSecret: oauthConfig.clientSecret,
      redirectUri: oauthConfig.redirectUri ?? DEFAULT_OAUTH_REDIRECT_URI,
      scope: oauthConfig.scope,
      registrationUrl: oauthConfig.registrationUrl,
    }

    return new McpOAuthProvider(fullConfig)
  }

  /**
   * 设置 OAuth 回调
   *
   * 设置当需要用户授权时的回调（如打开浏览器）。
   * 必须在连接前设置，否则 OAuth 流程无法完成。
   *
   * @param callbacks OAuth 回调
   */
  setOAuthCallbacks(callbacks: OAuthCallbacks): void {
    if (this.oauthProvider) {
      // 重新创建带有回调的 Provider
      const config = this.config.oauth!
      this.oauthProvider = new McpOAuthProvider(
        {
          authorizationUrl: config.authorizationUrl,
          tokenUrl: config.tokenUrl,
          clientId: config.clientId ?? '',
          clientSecret: config.clientSecret,
          redirectUri: config.redirectUri ?? DEFAULT_OAUTH_REDIRECT_URI,
          scope: config.scope,
          registrationUrl: config.registrationUrl,
        },
        undefined,
        callbacks,
      )
    }
  }

  /**
   * 获取当前 OAuth Token
   *
   * 返回当前有效的 access_token，用于请求头注入。
   * 子类在创建 Transport 时可使用此方法获取 Token。
   */
  protected async getOAuthToken(): Promise<string | null> {
    if (!this.oauthProvider) return null

    // 优先使用缓存的 Token
    if (this.currentToken) {
      return this.currentToken
    }

    // 尝试获取已存储的有效 Token
    return this.oauthProvider.getValidToken(this.serverName)
  }

  /**
   * 设置当前 OAuth Token
   *
   * 由子类在 Token 更新时调用。
   */
  protected setOAuthToken(token: string | null): void {
    this.currentToken = token
  }

  /**
   * 检查是否需要 OAuth 认证
   */
  hasOAuth(): boolean {
    return this.oauthProvider !== null
  }

  /**
   * 设置状态变更回调
   */
  setStatusChangeCallback(callback: (status: MCPConnectionStatus, serverName: string) => void): void {
    this.onStatusChange = callback
  }

  /**
   * 设置 Elicitation Handler
   *
   * 设置后，MCP 服务器发起的交互式确认请求将通过此 Handler 处理。
   * 必须在连接前设置，否则 Elicitation 请求无法被处理。
   *
   * @param handler - Elicitation Handler 实例
   */
  setElicitationHandler(handler: ElicitationHandler): void {
    this.elicitationHandler = handler
  }

  /**
   * 处理 Elicitation 请求
   *
   * 当 MCP 服务器发起交互式确认请求时调用。
   * 如果未设置 ElicitationHandler，返回取消结果。
   *
   * @param request - Elicitation 请求
   * @returns 用户响应结果
   */
  async handleElicitation(request: ElicitRequest): Promise<ElicitResult> {
    if (!this.elicitationHandler) {
      // 没有 Handler，自动取消
      return {
        requestId: request.id,
        action: 'cancel',
        comment: `MCP 服务器 "${this.serverName}" 未配置 ElicitationHandler，请求已自动取消`,
      }
    }

    return this.elicitationHandler.handleRequest(request)
  }

  /**
   * 获取当前连接状态
   */
  getStatus(): MCPConnectionStatus {
    return this.status
  }

  /**
   * 获取已发现的工具数量
   */
  getToolCount(): number {
    return this.toolCount
  }

  /**
   * 获取已发现的资源数量
   */
  getResourceCount(): number {
    return this.resourceCount
  }

  /**
   * 获取已发现的 Prompt 模板数量
   */
  getPromptCount(): number {
    return this.promptCount
  }

  /**
   * 获取上次成功连接时间戳
   */
  getLastConnectedAt(): number | null {
    return this.lastConnectedAt
  }

  /**
   * 获取当前重试次数
   */
  getRetryCount(): number {
    return this.retryCount
  }

  // ─── 抽象方法（子类必须实现） ─────────────────────────────

  /**
   * 建立 MCP 服务器连接
   *
   * 子类实现具体的传输层连接逻辑，
   * 包括创建 Transport、初始化 Client、发送 initialize 请求。
   *
   * @param authToken OAuth Token（可选，用于认证）
   * @throws 连接失败或超时时抛出错误
   */
  abstract connect(authToken?: string): Promise<void>

  /**
   * 断开 MCP 服务器连接
   *
   * 子类实现具体的传输层断开逻辑，
   * 包括关闭 Transport、清理资源。
   */
  abstract disconnect(): Promise<void>

  /**
   * 获取 MCP Client 实例
   *
   * 子类返回各自持有的 Client 实例，供基类共享方法使用。
   */
  protected abstract getClient(): Client | null

  // ─── 共享方法（从 SSE/Stdio 子类上提） ──────────────────────

  /**
   * 确保连接已建立
   *
   * @throws 连接未建立时抛出错误
   */
  protected ensureConnected(): void {
    const client = this.getClient()
    if (!client || this.status !== 'connected') {
      throw new Error(`MCP 服务器 "${this.serverName}" 未连接，当前状态：${this.status}`)
    }
  }

  /**
   * 获取 MCP 服务器提供的工具列表
   */
  async listTools(): Promise<MCPToolDef[]> {
    this.ensureConnected()

    const client = this.getClient()!
    const result = await client.listTools()

    return result.tools.map(tool => ({
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema as Record<string, unknown>,
    }))
  }

  /**
   * 调用 MCP 工具
   *
   * @param name 工具名称（MCP Server 端的原始名称）
   * @param args 工具调用参数
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    this.ensureConnected()

    const client = this.getClient()!
    const result = await client.callTool({ name, arguments: args })
    return result
  }

  /**
   * 获取 MCP 服务器提供的资源列表
   */
  async listResources(): Promise<MCPResource[]> {
    this.ensureConnected()

    const client = this.getClient()!
    const result = await client.listResources()

    return result.resources.map(resource => ({
      uri: resource.uri,
      name: resource.name,
      description: resource.description,
      mimeType: resource.mimeType,
    }))
  }

  /**
   * 读取 MCP 资源
   *
   * @param uri 资源 URI
   */
  async readResource(uri: string): Promise<string> {
    this.ensureConnected()

    const client = this.getClient()!
    const result = await client.readResource({ uri })

    // 拼接所有内容块的文本
    const texts: string[] = []
    for (const content of result.contents) {
      if ('text' in content) {
        texts.push(content.text)
      } else if ('blob' in content) {
        texts.push(`[binary resource: ${content.uri}, mimeType: ${content.mimeType ?? 'unknown'}]`)
      }
    }

    return texts.join('\n')
  }

  /**
   * 获取 MCP 服务器提供的 Prompt 模板列表
   */
  async listPrompts(): Promise<MCPPromptTemplate[]> {
    this.ensureConnected()

    const client = this.getClient()!
    const result = await client.listPrompts()

    return result.prompts.map(prompt => ({
      name: prompt.name,
      description: prompt.description,
      arguments: prompt.arguments?.map(arg => ({
        name: arg.name,
        description: arg.description,
        required: arg.required,
      })),
    }))
  }

  /**
   * 获取 MCP Prompt 模板内容
   *
   * @param name 模板名称
   * @param args 模板参数
   */
  async getPrompt(name: string, args?: Record<string, string>): Promise<string> {
    this.ensureConnected()

    const client = this.getClient()!
    const result = await client.getPrompt({ name, arguments: args })

    // 拼接所有消息的文本内容
    const texts: string[] = []
    for (const message of result.messages) {
      const content = message.content
      if (content.type === 'text') {
        texts.push(content.text)
      }
    }

    return texts.join('\n')
  }

  /**
   * 刷新工具/资源/Prompt 计数
   */
  protected async refreshCounts(): Promise<void> {
    try {
      const client = this.getClient()!
      const [tools, resources, prompts] = await Promise.all([
        client.listTools().catch(() => ({ tools: [] })),
        client.listResources().catch(() => ({ resources: [] })),
        client.listPrompts().catch(() => ({ prompts: [] })),
      ])

      this.updateCounts(tools.tools.length, resources.resources.length, prompts.prompts.length)
    } catch {
      // 计数刷新失败不影响连接状态
    }
  }

  // ─── 通用连接管理逻辑 ─────────────────────────────────

  /**
   * 带超时和重连的连接
   *
   * 封装连接逻辑，添加超时控制、自动重连机制和 OAuth 认证。
   * 连接超时 5 秒，自动重连 3 次，间隔 5 秒。
   * 3 次重试失败后降级为 error 状态，不阻塞调用方。
   * 当服务器返回 needs_auth 错误时，切换到 needs_auth 状态并尝试 OAuth 认证。
   */
  async connectWithRetry(): Promise<void> {
    this.intentionallyClosed = false

    try {
      await this.connectWithTimeout()
      this.retryCount = 0
      this.reconnectAttemptCount = 0
      this.updateStatus('connected')
      this.lastConnectedAt = Date.now()
    } catch (error) {
      // 增强诊断：区分不同类型的连接失败
      const errorMessage = error instanceof Error ? error.message : String(error)

      if (errorMessage.includes('Connection closed') || errorMessage.includes('-32000')) {
        logger.warn(
          `MCP 服务器 "${this.serverName}" 连接立即关闭，可能原因：` +
          `1) 启动命令不可用或不在 PATH 中；` +
          `2) MCP 服务器进程启动后立即崩溃；` +
          `3) MCP 服务器版本不兼容。` +
          `原始错误: ${errorMessage}`
        )
      } else if (errorMessage.includes('连接超时')) {
        logger.warn(
          `MCP 服务器 "${this.serverName}" 连接超时，可能原因：` +
          `1) MCP 服务器启动缓慢；` +
          `2) 网络问题（SSE 连接）；` +
          `3) 服务器进程挂起。` +
          `原始错误: ${errorMessage}`
        )
      } else {
        logger.warn('操作失败', { error: errorMessage })
      }

      if (this.isNeedsAuthError(error)) {
        await this.handleNeedsAuth()
        return
      }

      // 首次连接失败，启动重连机制
      await this.attemptReconnect()
    }
  }

  /**
   * 带超时的连接
   *
   * 在指定超时时间内尝试建立连接。
   */
  protected async connectWithTimeout(): Promise<void> {
    this.updateStatus('connecting')

    // 如果有 OAuth，尝试获取已有 Token
    let authToken: string | undefined
    if (this.oauthProvider) {
      const token = await this.getOAuthToken()
      if (token) {
        authToken = token
      }
    }

    const timeoutMs = this.config.connectTimeout
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      setTimeout(() => {
        reject(new Error(`MCP 服务器 "${this.serverName}" 连接超时（${timeoutMs}ms）`))
      }, timeoutMs)
    })

    await Promise.race([this.connect(authToken), timeoutPromise])
  }

  /**
   * 检查错误是否为 needs_auth
   *
   * MCP 服务器在需要 OAuth 认证时返回特定错误。
   */
  protected isNeedsAuthError(error: unknown): boolean {
    if (!this.oauthProvider) return false

    if (error instanceof Error) {
      // OAuthError 直接判定为需要认证
      if (error instanceof OAuthError) return true

      const message = error.message.toLowerCase()

      // 精确匹配 MCP SDK 返回的 needs_auth 错误标识
      // MCP 规范定义的错误码：needs_auth, unauthorized
      // 避免宽泛匹配（如仅包含 "unauthorized" 的普通 401 错误）
      if (message.includes('needs_auth')) return true

      // 匹配 "unauthorized" 但需要排除误匹配（如 "unauthorized_client"）
      // 仅匹配独立的 "unauthorized" 或 "unauthorized " + 非alphanumeric
      if (/\bunauthorized\b(?!\s*_)/i.test(error.message)) return true

      // 匹配 "authentication required" 短语
      if (message.includes('authentication required')) return true

      // 匹配 HTTP 401 状态码（但需结合 OAuth 上下文）
      // 仅在错误信息明确包含 401 状态码时匹配
      if (/\b401\b/.test(message)) return true
    }

    return false
  }

  /**
   * 处理 needs_auth 状态
   *
   * 1. 切换到 needs_auth 状态
   * 2. 尝试动态注册（如果支持）
   * 3. 执行 OAuth 授权流程
   * 4. 用获取的 Token 重试连接
   */
  protected async handleNeedsAuth(): Promise<void> {
    this.updateStatus('needs_auth')

    if (!this.oauthProvider) {
      // 没有 OAuth 配置，无法处理认证需求
      this.updateStatus('error')
      return
    }

    try {
      // 尝试动态注册（如果配置了 registrationUrl 且没有 clientId）
      const oauthConfig = this.config.oauth!
      if (oauthConfig.registrationUrl && !oauthConfig.clientId) {
        const registration = await this.oauthProvider.dynamicRegister()
        // 更新配置
        oauthConfig.clientId = registration.clientId
        oauthConfig.clientSecret = registration.clientSecret
      }

      // 尝试使用已存储的 Token
      let token = await this.oauthProvider.getValidToken(this.serverName)

      if (!token) {
        // 没有有效 Token，执行完整授权流程
        const tokenData = await this.oauthProvider.authorize(this.serverName)
        token = tokenData.accessToken
      }

      // 用 Token 重试连接
      this.currentToken = token
      await this.connect(token)

      this.retryCount = 0
      this.reconnectAttemptCount = 0
      this.updateStatus('connected')
      this.lastConnectedAt = Date.now()
    } catch (authError) {
      // OAuth 认证失败，降级为 error 状态
      logger.warn(`OAuth 认证失败:`, authError)
      this.updateStatus('error')
    }
  }

  /**
   * 自动重连
   *
   * 连接断开后自动重试，最多 maxRetries 次，间隔 retryInterval 毫秒。
   * 3 次重试失败后降级为 error 状态。
   */
  protected async attemptReconnect(): Promise<void> {
    const maxRetries = this.config.maxRetries
    const retryInterval = this.config.retryInterval

    while (this.retryCount < maxRetries && !this.intentionallyClosed) {
      this.retryCount++

      // 等待重试间隔
      await this.sleep(retryInterval)

      try {
        await this.connectWithTimeout()
        this.retryCount = 0
        this.reconnectAttemptCount = 0
        this.updateStatus('connected')
        this.lastConnectedAt = Date.now()
        // P2-8 修复：重连成功后刷新工具/资源/Prompt 计数
        // 原实现在重连成功后未调用 refreshCounts()，
        // 导致 toolCount/resourceCount/promptCount 仍为断连前的旧值
        await this.refreshCounts()
        return // 重连成功
      } catch (error) {
        // 增强诊断：区分不同类型的连接失败
        const errorMessage = error instanceof Error ? error.message : String(error)

        if (errorMessage.includes('Connection closed') || errorMessage.includes('-32000')) {
          logger.warn(
            `MCP 服务器 "${this.serverName}" 重连失败（连接立即关闭），可能原因：` +
            `1) 启动命令不可用或不在 PATH 中；` +
            `2) MCP 服务器进程启动后立即崩溃；` +
            `3) MCP 服务器版本不兼容。` +
            `原始错误: ${errorMessage}`
          )
        } else if (errorMessage.includes('连接超时')) {
          logger.warn(
            `MCP 服务器 "${this.serverName}" 重连超时，可能原因：` +
            `1) MCP 服务器启动缓慢；` +
            `2) 网络问题（SSE 连接）；` +
            `3) 服务器进程挂起。` +
            `原始错误: ${errorMessage}`
          )
        } else {
          logger.warn('操作失败', { error: errorMessage })
        }

        if (this.isNeedsAuthError(error)) {
          await this.handleNeedsAuth()
          return
        }
        // 继续重试
      }
    }

    // 重连失败，降级为 error 状态
    this.updateStatus('error')
  }

  /**
   * 计算指数退避间隔
   *
   * 基础间隔为 retryInterval，每次重连失败后翻倍，
   * 上限为 maxReconnectInterval。
   *
   * @param attempt 当前重连次数（从 1 开始）
   * @returns 退避间隔（毫秒）
   */
  protected calculateBackoff(attempt: number): number {
    const baseInterval = this.config.retryInterval
    // 指数退避：base * 2^(attempt-1)，上限 maxReconnectInterval
    const backoff = baseInterval * Math.pow(2, attempt - 1)
    return Math.min(backoff, this.maxReconnectInterval)
  }

  /**
   * 处理连接断开
   *
   * 连接意外断开时触发重连机制。
   * 使用指数退避策略，最多重连 maxReconnectAttempts 次。
   * 超过最大重连次数后标记为 error 状态并通知上层。
   * 不会阻塞调用方。
   */
  handleDisconnection(): void {
    if (this.intentionallyClosed) return

    this.updateStatus('disconnected')

    // 检查是否超过最大重连次数
    if (this.reconnectAttemptCount >= this.maxReconnectAttempts) {
      logger.warn(
        `已达到最大重连次数 ${this.maxReconnectAttempts}，停止重连`,
      )
      this.updateStatus('error')
      return
    }

    this.reconnectAttemptCount++

    // 使用指数退避计算重连间隔
    const backoffInterval = this.calculateBackoff(this.reconnectAttemptCount)

    // 异步启动重连，不阻塞调用方
    this.reconnectTimer = setTimeout(() => {
      this.attemptReconnect().catch((err) => {
        logger.warn(`MCP 服务器 "${this.serverName}" 重连异常:`, err)
      })
    }, backoffInterval)
  }

  /**
   * 主动断开连接
   *
   * 标记为主动关闭，不触发重连机制。
   */
  async close(): Promise<void> {
    this.intentionallyClosed = true

    // 清理重连定时器
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }

    await this.disconnect()
    this.updateStatus('disconnected')
  }

  /**
   * 更新连接状态并触发回调
   */
  protected updateStatus(newStatus: MCPConnectionStatus): void {
    if (this.status === newStatus) return

    this.status = newStatus
    this.onStatusChange?.(newStatus, this.serverName)
  }

  /**
   * 更新工具/资源/Prompt 计数
   */
  protected updateCounts(tools: number, resources: number, prompts: number): void {
    this.toolCount = tools
    this.resourceCount = resources
    this.promptCount = prompts
  }

  /**
   * 辅助方法：延迟指定毫秒
   */
  protected sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }
}