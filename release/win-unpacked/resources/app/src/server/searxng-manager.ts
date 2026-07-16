/**
 * SearXNG 子进程管理器
 *
 * 管理 SearXNG 本地实例的生命周期：
 * - 自动启动 SearXNG 子进程（使用 waitress WSGI 服务器）
 * - 健康检查（等待 SearXNG 就绪）
 * - 优雅关闭
 *
 * SearXNG 是本地部署的元搜索引擎，聚合 Google/Bing/DuckDuckGo 等多个搜索引擎结果，
 * 为 EvoForge 提供高质量的搜索服务。
 *
 * @module server/searxng-manager
 */

import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SearXNG')

/** SearXNG 默认配置 */
const SEARXNG_DEFAULT_PORT = 8888
const SEARXNG_DEFAULT_HOST = '127.0.0.1'
const SEARXNG_HEALTH_CHECK_INTERVAL_MS = 1000
const SEARXNG_HEALTH_CHECK_TIMEOUT_MS = 30000

/**
 * SearXNG 子进程管理器
 *
 * 负责 SearXNG 实例的启动、健康检查和关闭。
 * SearXNG 作为子进程运行，使用 Python waitress WSGI 服务器。
 */
export class SearXNGManager {
  private process: ChildProcess | null = null
  private readonly searxngDir: string
  private readonly venvPython: string
  private readonly host: string
  private readonly port: number

  /**
   * 创建 SearXNG 管理器
   *
   * @param workingDirectory 项目工作目录
   * @param options 可选配置
   */
  constructor(
    workingDirectory: string,
    options?: {
      host?: string
      port?: number
    },
  ) {
    this.searxngDir = path.join(workingDirectory, 'searxng')
    this.venvPython = process.platform === 'win32'
      ? path.join(this.searxngDir, 'venv', 'Scripts', 'python.exe')
      : path.join(this.searxngDir, 'venv', 'bin', 'python')
    this.host = options?.host ?? SEARXNG_DEFAULT_HOST
    this.port = options?.port ?? SEARXNG_DEFAULT_PORT
  }

  /**
   * 启动 SearXNG 子进程
   *
   * 如果 searxng/ 目录或虚拟环境不存在，则跳过启动（降级为不使用 SearXNG）。
   * 启动后等待健康检查通过，超时则记录警告但不阻塞服务器启动。
   *
   * @returns 是否成功启动并就绪
   */
  async start(): Promise<boolean> {
    // 检查 SearXNG 目录是否存在
    try {
      const fs = await import('node:fs')
      if (!fs.existsSync(this.searxngDir)) {
        logger.info('SearXNG 目录不存在，跳过启动（搜索将降级为其他引擎）')
        return false
      }
      if (!fs.existsSync(this.venvPython)) {
        logger.info('SearXNG 虚拟环境不存在，跳过启动（搜索将降级为其他引擎）')
        return false
      }
    } catch {
      logger.warn('检查 SearXNG 目录失败，跳过启动')
      return false
    }

    logger.info(`正在启动 SearXNG 子进程... (${this.host}:${this.port})`)

    const env = {
      ...process.env,
      SEARXNG_SETTINGS_PATH: path.join(this.searxngDir, 'settings.yml'),
      // P1-15 修复：从环境变量读取 SearXNG Secret，移除硬编码值
      // 硬编码密钥是严重安全漏洞，任何获得源码的人都能伪造请求
      SEARXNG_SECRET: process.env.SEARXNG_SECRET ?? '',
    }

    // P1-15 修复：未配置 SEARXNG_SECRET 时记录警告
    if (!process.env.SEARXNG_SECRET) {
      logger.warn(
        'SEARXNG_SECRET 环境变量未设置。SearXNG 可能无法正常工作。' +
        '请在 .env 文件中设置 SEARXNG_SECRET=<your-secret-key>'
      )
    }

    try {
      this.process = spawn(
        this.venvPython,
        ['-m', 'waitress', `--host=${this.host}`, `--port=${this.port}`, 'searx.webapp:app'],
        {
          cwd: this.searxngDir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )

      // 监听进程事件
      this.process.on('error', (err) => {
        logger.warn(`SearXNG 启动失败: ${err.message}`)
        this.process = null
      })

      this.process.on('exit', (code, signal) => {
        if (code !== null && code !== 0) {
          logger.warn(`SearXNG 进程异常退出: code=${code}, signal=${signal}`)
        }
        this.process = null
      })

      // 捕获 stderr 输出（SearXNG 的日志输出到 stderr）
      if (this.process.stderr) {
        this.process.stderr.on('data', (data: Buffer) => {
          const msg = data.toString().trim()
          // 仅记录 WARNING 及以上级别的日志
          if (msg.includes('ERROR') || msg.includes('WARNING') || msg.includes('CRITICAL')) {
            logger.info(`[SearXNG] ${msg.substring(0, 200)}`)
          }
        })
      }

      // 等待健康检查通过
      const healthy = await this.waitForHealthy()
      if (healthy) {
        logger.info(`SearXNG 已启动并就绪 (http://${this.host}:${this.port})`)
      } else {
        logger.warn(`SearXNG 启动超时，搜索将降级为其他引擎`)
      }
      return healthy
    } catch (error) {
      logger.warn(`SearXNG 启动异常: ${error instanceof Error ? error.message : String(error)}`)
      this.process = null
      return false
    }
  }

  /**
   * 等待 SearXNG 健康检查通过
   *
   * 轮询 SearXNG 根路径，直到返回 200 或超时。
   *
   * @returns 是否健康就绪
   */
  private async waitForHealthy(): Promise<boolean> {
    const startTime = Date.now()
    const url = `http://${this.host}:${this.port}/`

    while (Date.now() - startTime < SEARXNG_HEALTH_CHECK_TIMEOUT_MS) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(3000),
        })
        if (response.ok) {
          // 预热：发送一个简单查询来预热搜索引擎
          // SearXNG 的搜索引擎在首次请求时需要建立连接和缓存，
          // 如果不预热，首次实际搜索可能因引擎超时返回空结果
          try {
            const warmupUrl = `http://${this.host}:${this.port}/search?q=hello&format=json`
            const warmupResponse = await fetch(warmupUrl, { signal: AbortSignal.timeout(30000) })
            if (warmupResponse.ok) {
              logger.info('SearXNG 搜索引擎预热完成')
            }
          } catch (err) {
            logger.warn(`SearXNG 预热查询失败（不影响后续使用）: ${err instanceof Error ? err.message : String(err)}`)
          }
          return true
        }
      } catch {
        // SearXNG 尚未就绪，继续等待
      }
      await new Promise(r => setTimeout(r, SEARXNG_HEALTH_CHECK_INTERVAL_MS))
    }

    return false
  }

  /**
   * 关闭 SearXNG 子进程
   *
   * 发送 SIGTERM 信号优雅关闭，超时后强制杀死。
   */
  async close(): Promise<void> {
    if (!this.process) return

    logger.info('正在关闭 SearXNG 子进程...')

    return new Promise((resolve) => {
      const proc = this.process
      if (!proc) {
        resolve()
        return
      }

      const timeout = setTimeout(() => {
        logger.warn('SearXNG 优雅关闭超时，强制终止')
        proc.kill('SIGKILL')
        this.process = null
        resolve()
      }, 5000)

      proc.on('exit', () => {
        clearTimeout(timeout)
        this.process = null
        logger.info('SearXNG 子进程已关闭')
        resolve()
      })

      // Windows 上不支持 SIGTERM，使用 taskkill
      if (process.platform === 'win32') {
        proc.kill()
      } else {
        proc.kill('SIGTERM')
      }
    })
  }

  /**
   * 获取 SearXNG 是否正在运行
   */
  get isRunning(): boolean {
    return this.process !== null && !this.process.killed
  }

  /**
   * 获取 SearXNG 服务 URL
   */
  get url(): string {
    return `http://${this.host}:${this.port}`
  }
}