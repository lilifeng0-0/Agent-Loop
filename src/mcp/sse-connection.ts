/**
 * SSE MCP 连接实现
 *
 * 通过 SSEClientTransport 连接 MCP 服务器。
 * 使用 Server-Sent Events 接收消息，HTTP POST 发送消息。
 * 支持 OAuth 2.0 Token 注入用于需要认证的远程 MCP 服务器。
 *
 * @module mcp/sse-connection
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { MCPConnectionConfig } from './types.js'
import { MCPConnection } from './connection.js'
import pkg from '../../package.json' with { type: 'json' }
const { version } = pkg
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SSEMCPConnection')

/**
 * SSE MCP 连接
 *
 * 通过 SSE（Server-Sent Events）连接远程 MCP 服务器。
 * 适用于部署在远程的 MCP Server。
 * 支持 OAuth 2.0 认证，Token 通过 Authorization 请求头注入。
 */
export class SSEMCPConnection extends MCPConnection {
  /** MCP SDK Client 实例 */
  private client: Client | null = null

  /** SSE 传输层实例 */
  private transport: SSEClientTransport | null = null

  /** SSE 端点 URL */
  private readonly endpoint: string

  /** SSE 请求头 */
  private readonly headers: Record<string, string>

  constructor(config: MCPConnectionConfig, endpoint: string, headers: Record<string, string> = {}) {
    super(config)
    this.endpoint = endpoint
    this.headers = headers
  }

  /**
   * 获取 MCP Client 实例
   *
   * 供基类共享方法使用。
   */
  protected getClient(): Client | null {
    return this.client
  }

  /**
   * 建立 SSE MCP 连接
   *
   * 1. 创建 SSEClientTransport（可选注入 OAuth Token）
   * 2. 初始化 MCP Client
   * 3. 发送 initialize 请求
   *
   * @param authToken OAuth Token（可选，用于 Authorization 请求头）
   */
  async connect(authToken?: string): Promise<void> {
    // 创建 SSE 传输层
    const url = new URL(this.endpoint)

    // 构建 SSE 请求选项
    const sseOptions: ConstructorParameters<typeof SSEClientTransport>[1] = {}

    // 合并自定义请求头和 OAuth Token
    const mergedHeaders: Record<string, string> = { ...this.headers }

    if (authToken) {
      mergedHeaders['Authorization'] = `Bearer ${authToken}`
      this.setOAuthToken(authToken)
    }

    // 如果有自定义请求头，通过 requestInit 注入
    if (Object.keys(mergedHeaders).length > 0) {
      sseOptions.requestInit = {
        headers: mergedHeaders,
      }
    }

    this.transport = new SSEClientTransport(url, sseOptions)

    // 创建 MCP Client
    this.client = new Client(
      { name: 'evo-forge', version },
      { capabilities: {} },
    )

    // 设置传输层关闭回调
    this.transport.onclose = () => {
      this.handleDisconnection()
    }

    // 连接 Client 到 Transport（自动发送 initialize 请求）
    await this.client.connect(this.transport)

    // 更新工具/资源/Prompt 计数
    await this.refreshCounts()
  }

  /**
   * 断开 SSE MCP 连接
   *
   * 关闭 Client 和 Transport。
   */
  async disconnect(): Promise<void> {
    try {
      if (this.client) {
        await this.client.close()
        this.client = null
      }
    } catch (err) {
      logger.warn(`MCP 服务器 "${this.serverName}" 关闭 Client 时出错:`, err)
    }

    try {
      if (this.transport) {
        // 先清理 onclose 回调，防止 close() 触发回调再次调用 handleDisconnection()
        this.transport.onclose = undefined
        await this.transport.close()
        this.transport = null
      }
    } catch (err) {
      logger.warn(`MCP 服务器 "${this.serverName}" 关闭 Transport 时出错:`, err)
    }
  }
}
