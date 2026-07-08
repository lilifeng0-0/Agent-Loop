/**
 * Stdio MCP 连接实现
 *
 * 通过子进程 + StdioClientTransport 连接 MCP 服务器。
 * 启动子进程作为 MCP Server，通过 stdin/stdout 进行 JSON-RPC 通信。
 *
 * @module mcp/stdio-connection
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { MCPConnectionConfig } from './types.js'
import { MCPConnection } from './connection.js'
import { version } from '../../package.json'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('StdioMCPConnection')

/**
 * Stdio MCP 连接
 *
 * 通过启动子进程并使用 StdioClientTransport 连接 MCP 服务器。
 * 适用于本地 MCP Server（如 npx 启动的工具服务）。
 */
export class StdioMCPConnection extends MCPConnection {
  /** MCP SDK Client 实例 */
  private client: Client | null = null

  /** Stdio 传输层实例 */
  private transport: StdioClientTransport | null = null

  /** stdio 模式启动命令 */
  private readonly command: string

  /** stdio 模式命令参数 */
  private readonly args: string[]

  /** 环境变量 */
  private readonly env: Record<string, string>

  constructor(config: MCPConnectionConfig, command: string, args: string[] = [], env: Record<string, string> = {}) {
    super(config)
    this.command = command
    this.args = args
    this.env = env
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
   * 建立 Stdio MCP 连接
   *
   * 1. 启动子进程
   * 2. 创建 StdioClientTransport
   * 3. 初始化 MCP Client
   * 4. 发送 initialize 请求
   *
   * @param _authToken OAuth Token（stdio 连接不使用，忽略）
   */
  async connect(_authToken?: string): Promise<void> {
    // 创建 Stdio 传输层（启动子进程）
    this.transport = new StdioClientTransport({
      command: this.command,
      args: this.args,
      env: this.env,
      stderr: 'pipe', // 捕获 stderr 输出
    })

    // 监听子进程 stderr 输出，避免缓冲区满导致进程阻塞
    const stderr = this.transport.stderr
    if (stderr) {
      stderr.on('data', (data: Buffer) => {
        logger.debug(`MCP 服务器 "${this.serverName}" stderr: ${data.toString().trimEnd()}`)
      })
    }

    // 创建 MCP Client
    this.client = new Client(
      { name: 'skill-canvas', version },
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
   * 断开 Stdio MCP 连接
   *
   * 关闭 Client 和 Transport，终止子进程。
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
        await this.transport.close()
        this.transport = null
      }
    } catch (err) {
      logger.warn(`MCP 服务器 "${this.serverName}" 关闭 Transport 时出错:`, err)
    }
  }
}
