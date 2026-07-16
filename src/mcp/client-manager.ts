/**
 * MCP 客户端管理器
 *
 * 管理多个 MCP 服务器连接的生命周期，
 * 包括初始化、连接、断开、工具调用、资源读取、Prompt 模板获取等。
 * 支持同时连接多个 MCP 服务器，工具名称冲突时添加 mcp__{serverName}__ 前缀。
 * MCP 服务器不可用时 Agent Loop 不阻塞，降级为无 MCP 工具模式。
 *
 * @module mcp/client-manager
 */

import type {
  MCPServerConfig,
  MCPServerInfo,
  MCPClientManagerConfig,
  MCPToolDef,
  MCPResource,
  MCPPromptTemplate,
  MCPToolCallResponse,
  MCPConnectionStatus,
  MCPServerApprovalInfo,
  ElicitRequest,
  ElicitResult,
} from './types.js'
import { DEFAULT_CONNECT_TIMEOUT, DEFAULT_MAX_RETRIES, DEFAULT_RETRY_INTERVAL } from './types.js'
import { MCPConnection } from './connection.js'
import { StdioMCPConnection } from './stdio-connection.js'
import { SSEMCPConnection } from './sse-connection.js'
import { isCommandSuspicious } from './config-loader.js'
import { ElicitationHandler, type ElicitationCallbacks } from './elicitation-handler.js'
import { isUrlAllowedSync } from '../utils/ssrf-protection.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('MCPClientManager')

/**
 * MCP 客户端管理器
 *
 * 集中管理多个 MCP 服务器连接，
 * 提供统一的工具调用、资源读取和 Prompt 模板获取接口。
 */
export class MCPClientManager {
  /** 已建立的连接映射（serverName → MCPConnection） */
  private readonly connections: Map<string, MCPConnection> = new Map()

  /** 已批准的服务器名称集合 */
  private readonly approvedServers: Set<string> = new Set()

  /** 待审批的服务器映射（serverName → MCPServerApprovalInfo） */
  private readonly pendingApprovals: Map<string, MCPServerApprovalInfo> = new Map()

  /** Elicitation Handler 实例 */
  private readonly elicitationHandler: ElicitationHandler

  /** 禁用的工具名称集合（格式：mcp__{serverName}__{toolName}） */
  private readonly disabledTools: Set<string> = new Set()

  /** 管理器配置 */
  private readonly config: {
    servers: MCPServerConfig[]
    connectTimeout: number
    maxRetries: number
    retryInterval: number
    onStatusChange?: (info: MCPServerInfo) => void
  }

  /**
   * 获取管理器配置的只读副本
   *
   * 用于外部模块（如 WsServer）读取配置中的回调等，
   * 返回配置对象的引用但不允许直接修改。
   */
  get managerConfig(): Readonly<typeof this.config> {
    return this.config
  }

  /**
   * 更新状态变更回调
   *
   * 允许外部模块（如 WsServer）替换 onStatusChange 回调，
   * 同时保留原始回调的引用以便链式调用。
   *
   * @param callback - 新的状态变更回调
   */
  setOnStatusChange(callback: ((info: MCPServerInfo) => void) | undefined): void {
    this.config.onStatusChange = callback
  }

  /** 是否已初始化 */
  private initialized = false

  /** 是否已停止（全局开关关闭） */
  private stopped = false

  constructor(config: MCPClientManagerConfig) {
    this.config = {
      servers: config.servers,
      connectTimeout: config.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT,
      maxRetries: config.maxRetries ?? DEFAULT_MAX_RETRIES,
      retryInterval: config.retryInterval ?? DEFAULT_RETRY_INTERVAL,
      onStatusChange: config.onStatusChange,
    }

    // 初始化 Elicitation Handler
    const elicitationCallbacks: ElicitationCallbacks = {
      onRequest: (request) => {
        // 触发外部回调通知
        this.config.onStatusChange?.({
          serverName: request.serverName,
          status: 'connected',
          toolCount: 0,
          resourceCount: 0,
          promptCount: 0,
          lastConnectedAt: null,
          retryCount: 0,
        })
      },
    }
    this.elicitationHandler = new ElicitationHandler(elicitationCallbacks)
  }

  /**
   * 批量初始化所有配置的 MCP 服务器连接
   *
   * P2-19 修复：改为异步初始化，不阻塞服务器启动。
   * 原实现 await Promise.allSettled() 会阻塞直到所有连接完成或超时，
   * 如果某个 MCP 服务器连接超时（默认 5s），会延迟整个服务器启动。
   *
   * 修复后：
   * - 立即返回，不等待连接完成
   * - 连接在后台异步进行
   * - 单个服务器连接失败不影响其他服务器
   * - MCP 服务器不可用时降级为无 MCP 工具模式
   */
  async initialize(): Promise<void> {
    if (this.initialized) return

    this.initialized = true

    // 后台异步连接所有服务器，不阻塞
    for (const serverConfig of this.config.servers) {
      this.connect(serverConfig).catch(error => {
        // 单个服务器连接失败不阻塞其他服务器
        logger.warn(`连接失败:`, error)
      })
    }
  }

  /**
   * 连接单个 MCP 服务器
   *
   * 根据配置创建对应传输方式的连接实例，
   * 建立连接后自动发现工具列表。
   * 如果服务器配置 requiresApproval 为 true（默认）且未被批准，
   * 将服务器添加到待审批列表并抛出错误。
   *
   * @param config MCP 服务器配置
   * @throws 配置校验失败或需要审批时抛出错误
   */
  async connect(config: MCPServerConfig): Promise<void> {
    // 校验配置
    this.validateConfig(config)

    // 安全校验：检查 requiresApproval
    const needsApproval = config.requiresApproval !== false // 默认为 true
    const suspicious = config.transportType === 'stdio'
      ? isCommandSuspicious(config.command ?? '', config.args)
      : false

    // 可疑命令强制需要审批
    if (suspicious && !needsApproval) {
      // 即使配置声明不需要审批，可疑命令仍需审批
    }

    const requiresApproval = needsApproval || suspicious

    if (requiresApproval && !this.approvedServers.has(config.serverName)) {
      // 添加到待审批列表
      this.pendingApprovals.set(config.serverName, {
        serverName: config.serverName,
        config: { ...config, requiresApproval: true, _isSuspicious: suspicious },
        status: 'pending',
        isSuspicious: suspicious,
        createdAt: Date.now(),
      })

      const reason = suspicious
        ? `MCP 服务器 "${config.serverName}" 使用可疑命令 (${config.command} ${(config.args ?? []).join(' ')})，需要用户确认后才能连接`
        : `MCP 服务器 "${config.serverName}" 需要首次连接确认，请调用 approveServer() 批准后再连接`

      throw new Error(reason)
    }

    // 如果已有同名连接，先断开
    if (this.connections.has(config.serverName)) {
      await this.disconnect(config.serverName)
    }

    // 将配置添加到 servers 列表（如果尚不存在）
    const existingIdx = this.config.servers.findIndex((c) => c.serverName === config.serverName)
    if (existingIdx >= 0) {
      this.config.servers[existingIdx] = config
    } else {
      this.config.servers.push(config)
    }

    // 创建连接实例
    const connection = this.createConnection(config)

    // 设置状态变更回调
    connection.setStatusChangeCallback((status, serverName) => {
      this.handleStatusChange(status, serverName)
    })

    // 设置 Elicitation Handler（支持交互式确认请求）
    connection.setElicitationHandler(this.elicitationHandler)

    // 注册连接
    this.connections.set(config.serverName, connection)

    // 带重连的连接
    await connection.connectWithRetry()
  }

  /**
   * 断开指定 MCP 服务器
   *
   * @param serverName 服务器名称
   */
  async disconnect(serverName: string): Promise<void> {
    const connection = this.connections.get(serverName)
    if (!connection) return

    await connection.close()
    this.connections.delete(serverName)
  }

  /**
   * 调用 MCP 工具
   *
   * 将工具调用请求转发到对应的 MCP 服务器。
   * 工具名称使用 mcp__{serverName}__{toolName} 格式。
   *
   * @param serverName 服务器名称
   * @param toolName 工具名称（MCP Server 端的原始名称）
   * @param args 工具调用参数
   */
  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<MCPToolCallResponse> {
    const startTime = Date.now()

    // 基本参数校验
    if (!serverName || typeof serverName !== 'string') {
      return {
        success: false,
        output: 'serverName 必须是非空字符串',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (!toolName || typeof toolName !== 'string') {
      return {
        success: false,
        output: 'toolName 必须是非空字符串',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (args === null || args === undefined) {
      return {
        success: false,
        output: 'args 不能为 null 或 undefined',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (typeof args !== 'object' || Array.isArray(args)) {
      return {
        success: false,
        output: 'args 必须是对象（Record<string, unknown>）',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    const connection = this.connections.get(serverName)

    if (!connection) {
      return {
        success: false,
        output: `MCP 服务器 "${serverName}" 不存在`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (connection.getStatus() !== 'connected') {
      return {
        success: false,
        output: `MCP 服务器 "${serverName}" 未连接，当前状态：${connection.getStatus()}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      const result = await connection.callTool(toolName, args)

      // 解析 MCP SDK 返回的结果
      const output = this.extractToolOutput(result)

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        success: false,
        output: `MCP 工具调用失败: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 读取 MCP 资源
   *
   * @param serverName 服务器名称
   * @param uri 资源 URI
   */
  async readResource(serverName: string, uri: string): Promise<string> {
    const connection = this.connections.get(serverName)

    if (!connection) {
      throw new Error(`MCP 服务器 "${serverName}" 不存在`)
    }

    if (connection.getStatus() !== 'connected') {
      throw new Error(`MCP 服务器 "${serverName}" 未连接，当前状态：${connection.getStatus()}`)
    }

    return connection.readResource(uri)
  }

  /**
   * 获取指定服务器的 Prompt 模板列表
   *
   * @param serverName 服务器名称
   */
  async listPrompts(serverName: string): Promise<MCPPromptTemplate[]> {
    const connection = this.connections.get(serverName)

    if (!connection || connection.getStatus() !== 'connected') {
      return []
    }

    try {
      return await connection.listPrompts()
    } catch (error) {
      // P3-26: MCP 连接失败应记录日志
      logger.warn(`MCP listPrompts 失败 (server=${serverName}): ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /**
   * 获取指定服务器的 Prompt 模板内容
   *
   * @param serverName 服务器名称
   * @param name 模板名称
   * @param args 模板参数
   */
  async getPrompt(serverName: string, name: string, args?: Record<string, string>): Promise<string> {
    const connection = this.connections.get(serverName)

    if (!connection) {
      throw new Error(`MCP 服务器 "${serverName}" 不存在`)
    }

    if (connection.getStatus() !== 'connected') {
      throw new Error(`MCP 服务器 "${serverName}" 未连接`)
    }

    return connection.getPrompt(name, args)
  }

  /**
   * 获取指定服务器的工具列表
   *
   * @param serverName 服务器名称
   */
  async listTools(serverName: string): Promise<MCPToolDef[]> {
    const connection = this.connections.get(serverName)

    if (!connection || connection.getStatus() !== 'connected') {
      return []
    }

    try {
      return await connection.listTools()
    } catch (error) {
      // P3-26: MCP 连接失败应记录日志
      logger.warn(`MCP listTools 失败 (server=${serverName}): ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /**
   * 获取指定服务器的资源列表
   *
   * @param serverName 服务器名称
   */
  async listResources(serverName: string): Promise<MCPResource[]> {
    const connection = this.connections.get(serverName)

    if (!connection || connection.getStatus() !== 'connected') {
      return []
    }

    try {
      return await connection.listResources()
    } catch (error) {
      // P3-26: MCP 连接失败应记录日志
      logger.warn(`MCP listResources 失败 (server=${serverName}): ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /**
   * 获取所有服务器状态信息
   */
  getServerInfos(): MCPServerInfo[] {
    const infos: MCPServerInfo[] = []

    for (const [serverName, connection] of this.connections) {
      infos.push({
        serverName,
        status: connection.getStatus(),
        toolCount: connection.getToolCount(),
        resourceCount: connection.getResourceCount(),
        promptCount: connection.getPromptCount(),
        lastConnectedAt: connection.getLastConnectedAt(),
        retryCount: connection.getRetryCount(),
      })
    }

    return infos
  }

  /**
   * 获取指定服务器的连接
   */
  getConnection(serverName: string): MCPConnection | undefined {
    return this.connections.get(serverName)
  }

  /**
   * 获取所有已连接的服务器名称列表
   */
  getConnectedServerNames(): string[] {
    const names: string[] = []
    for (const [name, connection] of this.connections) {
      if (connection.getStatus() === 'connected') {
        names.push(name)
      }
    }
    return names
  }

  /**
   * 关闭所有连接
   */
  async close(): Promise<void> {
    const closePromises = Array.from(this.connections.entries()).map(
      ([, connection]) => connection.close().catch(() => {}),
    )

    await Promise.allSettled(closePromises)
    this.connections.clear()
    this.approvedServers.clear()
    this.pendingApprovals.clear()
    this.initialized = false
  }

  /**
   * 停止所有 MCP 服务器连接（全局开关关闭）
   *
   * 断开所有现有连接，但保留服务器配置，
   * 以便后续 start() 时重新连接。
   */
  async stop(): Promise<void> {
    const closePromises = Array.from(this.connections.entries()).map(
      ([, connection]) => connection.close().catch(() => {}),
    )
    await Promise.allSettled(closePromises)
    this.connections.clear()
    this.stopped = true
    this.initialized = false
  }

  /**
   * 重新启动所有 MCP 服务器连接（全局开关开启）
   *
   * 从配置中重新连接所有服务器。
   */
  async start(): Promise<void> {
    if (!this.stopped) return
    this.stopped = false
    await this.initialize()
  }

  /**
   * MCP 全局开关是否已停止
   */
  isStopped(): boolean {
    return this.stopped
  }

  /**
   * 获取禁用的工具名称列表
   */
  getDisabledTools(): string[] {
    return Array.from(this.disabledTools)
  }

  /**
   * 检查指定工具是否被禁用
   *
   * @param prefixedToolName 带前缀的工具名称（格式：mcp__{serverName}__{toolName}）
   */
  isToolDisabled(prefixedToolName: string): boolean {
    return this.disabledTools.has(prefixedToolName)
  }

  /**
   * 禁用指定工具
   *
   * @param prefixedToolName 带前缀的工具名称
   */
  disableTool(prefixedToolName: string): void {
    this.disabledTools.add(prefixedToolName)
  }

  /**
   * 启用指定工具
   *
   * @param prefixedToolName 带前缀的工具名称
   */
  enableTool(prefixedToolName: string): void {
    this.disabledTools.delete(prefixedToolName)
  }

  /**
   * 切换指定工具的启用/禁用状态
   *
   * @param prefixedToolName 带前缀的工具名称
   * @param enabled 是否启用（true = 启用，false = 禁用）
   */
  toggleTool(prefixedToolName: string, enabled: boolean): void {
    if (enabled) {
      this.enableTool(prefixedToolName)
    } else {
      this.disableTool(prefixedToolName)
    }
  }

  /**
   * 获取指定服务器的配置
   *
   * @param serverName 服务器名称
   * @returns 服务器配置，不存在时返回 undefined
   */
  getServerConfig(serverName: string): MCPServerConfig | undefined {
    return this.config.servers.find((c) => c.serverName === serverName)
  }

  /**
   * 获取所有服务器的配置
   */
  getAllServerConfigs(): MCPServerConfig[] {
    return [...this.config.servers]
  }

  /**
   * 更新指定服务器的配置
   *
   * 断开旧连接，更新配置，重新连接。
   *
   * @param serverName 服务器名称
   * @param newConfig 新配置
   */
  async updateServerConfig(serverName: string, newConfig: MCPServerConfig): Promise<void> {
    // 断开旧连接
    await this.disconnect(serverName).catch(() => {})

    // 更新配置列表中的项
    const idx = this.config.servers.findIndex((c) => c.serverName === serverName)
    if (idx >= 0) {
      this.config.servers[idx] = newConfig
    } else {
      this.config.servers.push(newConfig)
    }

    // 重新连接
    await this.connect(newConfig).catch((error) => {
      logger.warn(`更新后重连失败:`, error)
    })
  }

  // ─── 审批管理 ─────────────────────────────────────────────

  /**
   * 批准指定 MCP 服务器连接
   *
   * 将服务器从待审批列表移至已批准集合，
   * 批准后可正常调用 connect() 建立连接。
   *
   * @param serverName 服务器名称
   * @throws 服务器不在待审批列表时抛出错误
   */
  approveServer(serverName: string): void {
    const approval = this.pendingApprovals.get(serverName)
    if (!approval) {
      throw new Error(`MCP 服务器 "${serverName}" 不在待审批列表中`)
    }

    approval.status = 'approved'
    this.approvedServers.add(serverName)
    this.pendingApprovals.delete(serverName)
  }

  /**
   * 拒绝指定 MCP 服务器连接
   *
   * 将服务器标记为已拒绝，阻止后续连接尝试。
   *
   * @param serverName 服务器名称
   */
  rejectServer(serverName: string): void {
    const approval = this.pendingApprovals.get(serverName)
    if (approval) {
      approval.status = 'rejected'
    }
    this.pendingApprovals.delete(serverName)
    // 从已批准集合中也移除（如果之前被批准过）
    this.approvedServers.delete(serverName)
  }

  /**
   * 获取所有待审批的服务器列表
   *
   * @returns 待审批的服务器审批信息列表
   */
  getPendingApprovals(): MCPServerApprovalInfo[] {
    return Array.from(this.pendingApprovals.values())
  }

  /**
   * 检查指定服务器是否已被批准
   *
   * @param serverName 服务器名称
   */
  isServerApproved(serverName: string): boolean {
    return this.approvedServers.has(serverName)
  }

  /**
   * 撤销已批准的服务器
   *
   * 将服务器从已批准集合移除，后续连接需重新审批。
   *
   * @param serverName 服务器名称
   */
  revokeApproval(serverName: string): void {
    this.approvedServers.delete(serverName)
  }

  // ─── Elicitation 管理 ─────────────────────────────────────────

  /**
   * 获取 Elicitation Handler 实例
   *
   * 外部可通过此方法获取 Handler 来响应 Elicitation 请求。
   */
  getElicitationHandler(): ElicitationHandler {
    return this.elicitationHandler
  }

  /**
   * 响应 Elicitation 请求
   *
   * 便捷方法，委托给 ElicitationHandler.respond()。
   *
   * @param requestId - 请求 ID
   * @param result - 用户响应结果
   */
  respondElicitation(requestId: string, result: ElicitResult): void {
    this.elicitationHandler.respond(requestId, result)
  }

  /**
   * 获取所有待处理的 Elicitation 请求
   */
  getPendingElicitations(): ElicitRequest[] {
    return this.elicitationHandler.getPendingRequests()
  }

  /**
   * 处理 Elicitation 请求
   *
   * 通过指定服务器连接处理 Elicitation 请求。
   *
   * @param serverName - 服务器名称
   * @param request - Elicitation 请求
   */
  async handleElicitation(serverName: string, request: ElicitRequest): Promise<ElicitResult> {
    const connection = this.connections.get(serverName)
    if (!connection) {
      return {
        requestId: request.id,
        action: 'cancel',
        comment: `MCP 服务器 "${serverName}" 不存在`,
      }
    }

    return connection.handleElicitation(request)
  }

  // ─── 私有方法 ─────────────────────────────────────────────

  /**
   * 校验 MCP 服务器配置
   *
   * @throws 配置校验失败时抛出错误
   */
  private validateConfig(config: MCPServerConfig): void {
    if (!config.serverName) {
      throw new Error('MCP 服务器名称不能为空')
    }

    // serverName 不可包含双下划线
    if (config.serverName.includes('__')) {
      throw new Error(`MCP 服务器名称 "${config.serverName}" 不可包含双下划线 "__"`)
    }

    if (config.transportType === 'stdio' && !config.command) {
      throw new Error(`stdio 模式的 MCP 服务器 "${config.serverName}" 必须提供 command`)
    }

    if ((config.transportType === 'sse' || config.transportType === 'streamable-http') && !config.endpoint) {
      throw new Error(`${config.transportType} 模式的 MCP 服务器 "${config.serverName}" 必须提供 endpoint`)
    }

    // P0-9 修复：SSE/streamable-http 模式的 endpoint 必须通过 SSRF 防护检查
    if ((config.transportType === 'sse' || config.transportType === 'streamable-http') && config.endpoint) {
      // 本地服务白名单：localhost 地址是用户主动配置的本机服务，豁免 SSRF 检查
      // 仅豁免 localhost/127.0.0.1/::1，其他私有地址（10.x, 192.168.x, 169.254.169.254）仍需检查
      let isLocalhostEndpoint = false
      try {
        const endpointUrl = new URL(config.endpoint)
        const hostname = endpointUrl.hostname.toLowerCase()
        isLocalhostEndpoint = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
          || hostname === '[::1]'
      } catch {
        // URL 解析失败，继续 SSRF 检查
      }

      if (!isLocalhostEndpoint) {
        const ssrfResult = isUrlAllowedSync(config.endpoint)
        if (!ssrfResult.allowed) {
          throw new Error(
            `MCP 服务器 "${config.serverName}" 的 endpoint 未通过 SSRF 防护检查: ${ssrfResult.reason}`,
          )
        }
      }
    }
  }

  /**
   * 根据配置创建对应传输方式的连接实例
   */
  private createConnection(config: MCPServerConfig): MCPConnection {
    const connectionConfig = {
      serverName: config.serverName,
      transportType: config.transportType,
      connectTimeout: this.config.connectTimeout,
      maxRetries: this.config.maxRetries,
      retryInterval: this.config.retryInterval,
    }

    switch (config.transportType) {
      case 'stdio':
        return new StdioMCPConnection(
          connectionConfig,
          config.command!,
          config.args,
          config.env,
        )
      case 'sse':
      case 'streamable-http':
        return new SSEMCPConnection(
          connectionConfig,
          config.endpoint!,
          config.headers,
        )
      default:
        throw new Error(`不支持的传输方式: ${config.transportType}`)
    }
  }

  /**
   * 处理连接状态变更
   */
  private handleStatusChange(status: MCPConnectionStatus, serverName: string): void {
    // 缓存引用，避免 Map 在多次 get 调用间被修改导致不一致
    const connection = this.connections.get(serverName)

    // 触发外部回调
    this.config.onStatusChange?.({
      serverName,
      status,
      toolCount: connection?.getToolCount() ?? 0,
      resourceCount: connection?.getResourceCount() ?? 0,
      promptCount: connection?.getPromptCount() ?? 0,
      lastConnectedAt: connection?.getLastConnectedAt() ?? null,
      retryCount: connection?.getRetryCount() ?? 0,
    })
  }

  /**
   * 从 MCP SDK 工具调用结果中提取文本输出
   */
  private extractToolOutput(result: unknown): string {
    if (typeof result === 'string') {
      return result
    }

    // MCP SDK 返回的结构化结果
    const record = result as Record<string, unknown>
    if (record && typeof record === 'object' && 'content' in record) {
      const content = record.content as Array<Record<string, unknown>>
      if (Array.isArray(content)) {
        const texts: string[] = []
        for (const block of content) {
          if (block.type === 'text' && typeof block.text === 'string') {
            texts.push(block.text)
          }
        }
        if (texts.length > 0) {
          return texts.join('\n')
        }
      }
    }

    // 降级为 JSON 序列化
    return JSON.stringify(result, null, 2)
  }
}