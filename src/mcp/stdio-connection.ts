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
import pkg from '../../package.json' with { type: 'json' }
const { version } = pkg
import { createLogger } from '../utils/logger.js'

const logger = createLogger('StdioMCPConnection')

/** P0 修复：单个参数最大字符长度 */
const MAX_ARG_LENGTH = 10000

/** P0 修复：shell 元字符正则（用于参数内容过滤） */
const SHELL_METACHAR_PATTERN = /[;&|`$(){}!<>\\\n\r]/

/**
 * P0 修复：校验 stdio 命令参数安全性
 *
 * - args 数组中每个元素必须是字符串
 * - 单个参数最大长度限制
 * - 拒绝包含 shell 元字符的参数
 *
 * @param args - 命令参数数组
 * @returns 校验结果，valid 为 true 表示通过
 */
function validateArgs(args: unknown[]): { valid: boolean; error?: string } {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]

    // 类型检查：每个参数必须是字符串
    if (typeof arg !== 'string') {
      return {
        valid: false,
        error: `命令参数 args[${i}] 必须是字符串，实际类型: ${typeof arg}`,
      }
    }

    // 长度检查：单个参数最大长度
    if (arg.length > MAX_ARG_LENGTH) {
      return {
        valid: false,
        error: `命令参数 args[${i}] 长度超过限制 (${arg.length} > ${MAX_ARG_LENGTH})`,
      }
    }

    // 内容检查：拒绝包含 shell 元字符的参数
    if (SHELL_METACHAR_PATTERN.test(arg)) {
      return {
        valid: false,
        error: `命令参数 args[${i}] 包含不允许的 shell 元字符`,
      }
    }
  }

  return { valid: true }
}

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

  /** P2-18 修复：进程崩溃计数器 */
  private crashCount = 0

  /** P2-18 修复：最大自动重启次数 */
  private static readonly MAX_AUTO_RESTART = 3

  /** P2-18 修复：自动重启冷却时间（毫秒） */
  private static readonly RESTART_COOLDOWN_MS = 5000

  /** P2-18 修复：最近的 stderr 输出（用于崩溃诊断） */
  private lastStderrOutput: string | null = null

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
    // P0 修复：在创建子进程前校验命令参数安全性
    const argsValidation = validateArgs(this.args)
    if (!argsValidation.valid) {
      throw new Error(`MCP 服务器 "${this.serverName}" 参数校验失败: ${argsValidation.error}`)
    }

    // 检查命令是否可用
    const commandAvailable = await this.checkCommandAvailable()
    if (!commandAvailable) {
      throw new Error(
        `MCP 服务器 "${this.serverName}" 启动命令 "${this.command}" 不可用。` +
        `请确认该命令已安装并在 PATH 中。` +
        (this.command === 'uvx' ? ' 提示：uvx 是 uv 工具的一部分，可通过 `pip install uv` 或访问 https://docs.astral.sh/uv/ 安装。' : '') +
        (this.command === 'npx' ? ' 提示：npx 是 Node.js 的一部分，请确认 Node.js 已安装。' : '')
      )
    }

    // 清理旧 transport 的 onclose 回调，防止旧回调在新 transport 创建后仍触发
    if (this.transport) {
      this.transport.onclose = undefined
    }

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
        const output = data.toString().trimEnd()
        logger.debug(`MCP 服务器 "${this.serverName}" stderr: ${output}`)
        // 保存最近的 stderr 输出（截取最后 500 字符），用于崩溃诊断
        this.lastStderrOutput = output.slice(-500)
      })
    }

    // 创建 MCP Client
    this.client = new Client(
      { name: 'evo-forge', version },
      { capabilities: {} },
    )

    // 设置传输层关闭回调
    this.transport.onclose = () => {
      // P2-18 修复：进程崩溃检测 + 自动重启
      this.handleProcessCrash()
    }

    // 连接 Client 到 Transport（自动发送 initialize 请求）
    await this.client.connect(this.transport)

    // 更新工具/资源/Prompt 计数
    await this.refreshCounts()
  }

  /**
   * 检查启动命令是否可用
   *
   * 在 Windows 上使用 `where` 命令，在其他平台使用 `which` 命令。
   * 如果命令不可用，返回 false。
   */
  private async checkCommandAvailable(): Promise<boolean> {
    const checkCmd = process.platform === 'win32' ? 'where' : 'which'
    try {
      const { execFile } = await import('node:child_process')
      const { promisify } = await import('node:util')
      const execFileAsync = promisify(execFile)
      await execFileAsync(checkCmd, [this.command], { timeout: 5000 })
      return true
    } catch {
      return false
    }
  }

  /**
   * P2-18 修复：处理 MCP 服务器进程崩溃
   *
   * 当子进程意外退出时：
   * 1. 记录崩溃事件
   * 2. 检查是否超过最大重启次数
   * 3. 未超过则延迟后自动重启
   * 4. 超过则标记为 error 状态并通知上层
   */
  private handleProcessCrash(): void {
    if (this.intentionallyClosed) {
      return
    }

    // 防止状态已为 error 时仍处理崩溃事件（避免崩溃计数器无限递增和重复日志）
    if (this.status === 'error') {
      return
    }

    this.crashCount++

    // 首次崩溃时输出命令诊断信息
    if (this.crashCount === 1) {
      logger.warn(
        `P2-18: MCP 服务器 "${this.serverName}" 首次崩溃诊断: command="${this.command}", args=[${this.args.join(', ')}]`
      )
    }

    logger.warn(
      `P2-18: MCP 服务器 "${this.serverName}" 进程崩溃（第 ${this.crashCount} 次）`
    )

    // 崩溃时将最近的 stderr 输出提升到 warn 级别，便于诊断崩溃原因
    if (this.lastStderrOutput) {
      logger.warn(`P2-18: MCP 服务器 "${this.serverName}" 崩溃前 stderr 输出: ${this.lastStderrOutput}`)
      this.lastStderrOutput = null
    }

    // 通知上层状态变更
    this.updateStatus('disconnected')

    if (this.crashCount > StdioMCPConnection.MAX_AUTO_RESTART) {
      logger.error(
        `P2-18: MCP 服务器 "${this.serverName}" 崩溃次数超过上限（${StdioMCPConnection.MAX_AUTO_RESTART}），停止自动重启`
      )
      this.updateStatus('error')
      return
    }

    // 延迟后自动重启
    logger.info(
      `P2-18: ${StdioMCPConnection.RESTART_COOLDOWN_MS}ms 后自动重启 MCP 服务器 "${this.serverName}"...`
    )
    setTimeout(() => {
      this.attemptAutoRestart().catch(err => {
        logger.warn(`P2-18: 自动重启失败: ${err instanceof Error ? err.message : String(err)}`)
        this.updateStatus('error')
      })
    }, StdioMCPConnection.RESTART_COOLDOWN_MS)
  }

  /**
   * P2-18 修复：尝试自动重启 MCP 服务器
   */
  private async attemptAutoRestart(): Promise<void> {
    // 清理旧连接
    try {
      if (this.client) {
        await this.client.close().catch(() => {})
        this.client = null
      }
      if (this.transport) {
        // 先清理 onclose 回调，防止 close() 触发旧回调再次调用 handleProcessCrash()
        this.transport.onclose = undefined
        await this.transport.close().catch(() => {})
        this.transport = null
      }
    } catch {
      // 清理失败不影响重启
    }

    // 重新连接
    await this.connectWithRetry()

    // 重启成功，重置崩溃计数
    if (this.getStatus() === 'connected') {
      this.crashCount = 0
      logger.info(`P2-18: MCP 服务器 "${this.serverName}" 自动重启成功`)
    }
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
        // 先清理 onclose 回调，防止 close() 触发回调再次调用 handleProcessCrash()
        this.transport.onclose = undefined
        await this.transport.close()
        this.transport = null
      }
    } catch (err) {
      logger.warn(`MCP 服务器 "${this.serverName}" 关闭 Transport 时出错:`, err)
    }
  }
}
