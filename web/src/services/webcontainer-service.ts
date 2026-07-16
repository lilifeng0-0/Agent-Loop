/**
 * WebContainerService — 渲染进程中的 WebContainer 服务
 *
 * 负责：
 * 1. 管理 WebContainer 实例生命周期（boot / teardown）
 * 2. 接收主进程转发的沙箱请求（sandbox:request）
 * 3. 在 WebContainer 中执行命令（spawn）
 * 4. 管理虚拟文件系统（readFile / writeFile / readdir）
 * 5. 处理文件同步请求（host-to-sandbox / sandbox-to-host）
 *
 * IPC 通信架构：
 *   前端 → window.evoForge.sandbox.boot/execute/destroy/syncFiles
 *       → ipcRenderer.invoke('sandbox:*') → 主进程 ipcMain.handle
 *       → 主进程 webContents.send('sandbox:request') → 渲染进程
 *       → WebContainerService.handleRequest() → 执行操作
 *       → window.evoForge.sandbox.sendResponse() → ipcRenderer.send('sandbox:response')
 *       → 主进程 ipcMain.on('sandbox:response') → resolve pending promise
 *
 * @module services/webcontainer-service
 */

import { WebContainer } from '@webcontainer/api'

// ─── 类型定义 ───────────────────────────────────────────

/** WebContainer 进程输出 */
export interface WebContainerProcessOutput {
  /** 标准输出内容（ANSI 转义序列已剥离） */
  stdout: string
  /** 标准错误内容（ANSI 转义序列已剥离） */
  stderr: string
  /** 进程退出码 */
  exitCode: number
}

/** 命令执行选项 */
export interface SpawnOptions {
  /** 工作目录（相对于 WebContainer 根目录） */
  cwd?: string
  /** 环境变量 */
  env?: Record<string, string>
  /** 执行超时（毫秒），超时后终止进程 */
  timeout?: number
}

/** 文件同步条目 */
export interface FileSyncEntry {
  /** 文件路径（相对于 WebContainer 根目录） */
  path: string
  /** 文件内容 */
  content: string
}

/** 文件同步结果 */
export interface FileSyncResult {
  /** 成功同步的文件数 */
  synced: number
  /** 同步失败的文件数 */
  failed: number
}

/** 沙箱请求结构（与主进程 main.cjs 中的请求格式对齐） */
export interface SandboxRequest {
  /** 请求唯一 ID（由主进程 generateRequestId() 生成） */
  id: string
  /** 请求方法：boot / execute / destroy / sync */
  method: string
  /** 执行命令（仅 method=execute 时存在） */
  command?: string
  /** 执行选项（仅 method=execute 时存在） */
  options?: SpawnOptions
  /** 同步方向（仅 method=sync 时存在） */
  direction?: string
  /** 同步文件列表（仅 method=sync 时存在） */
  files?: FileSyncEntry[]
}

/** 沙箱响应结构（与主进程 main.cjs 中的响应格式对齐） */
export interface SandboxResponse {
  /** 对应请求的 ID */
  id: string
  /** 操作结果（成功时） */
  result?: unknown
  /** 错误消息（失败时） */
  error?: string
}

/** 沙箱实例状态（与后端 SandboxManager 保持一致） */
export type SandboxStatus = 'none' | 'booting' | 'ready' | 'busy' | 'error' | 'destroyed'

/** preload.cjs 暴露的 evoForge.sandbox 命名空间类型 */
interface EvoForgeSandboxBridge {
  /** 监听主进程转发的沙箱请求 */
  onRequest?: (callback: (request: SandboxRequest) => void) => () => void
  /** 发送沙箱响应到主进程 */
  sendResponse?: (response: SandboxResponse) => void
  /** 推送沙箱状态变更到主进程 */
  sendStatusUpdate?: (status: string) => void
}

/** window.evoForge 全局对象类型 */
interface EvoForgeGlobal {
  sandbox?: EvoForgeSandboxBridge
}

// ─── 常量 ───────────────────────────────────────────────


/** ANSI 转义序列正则（用于剥离终端颜色码） */
const ANSI_ESCAPE_REGEX = /\x1b\[[0-9;]*m/g

/** ANSI 红色错误标记正则 */
const ANSI_RED_PREFIX = '\x1b[1;31m'

// ─── WebContainerService 类 ─────────────────────────────

/**
 * 渲染进程中的 WebContainer 服务
 *
 * 单例模式，管理 WebContainer 实例的完整生命周期。
 * 通过 IPC 桥接接收主进程转发的沙箱请求，在渲染进程中执行 WebContainer 操作，
 * 然后将结果返回给主进程。
 *
 * 使用方式：
 * ```typescript
 * // 在应用入口（如 App.tsx）中初始化
 * const service = new WebContainerService()
 * // 服务自动注册 IPC 监听器，等待主进程转发请求
 * ```
 */
export class WebContainerService {
  /** WebContainer 实例 */
  private instance: WebContainer | null = null
  /** 实例唯一 ID（在 boot 成功后生成） */
  private instanceId: string | null = null
  /** 当前沙箱状态 */
  private status: SandboxStatus = 'none'
  /** IPC 请求监听器取消订阅函数 */
  private unsubscribeIpc: (() => void) | null = null
  /** 是否已销毁（防止重复 teardown） */
  private destroyed = false
  /** 活跃输出流的 AbortController（用于 teardown 时中断 pipeTo） */
  private activeStreamControllers: Set<AbortController> = new Set()

  constructor() {
    this.registerIpcListener()
  }

  // ─── 公共方法 ──────────────────────────────────────────

  /**
   * 创建并初始化 WebContainer 实例
   *
   * 如果已有实例则直接返回其 ID，不会重复创建。
   * WebContainer.boot() 会下载运行时资源，首次调用可能较慢。
   *
   * @returns 包含实例 ID 的对象
   * @throws 如果 boot 过程中发生错误
   */
  async boot(): Promise<{ instanceId: string }> {
    if (this.instance) {
      return { instanceId: this.instanceId! }
    }

    this.setStatus('booting')

    try {
      this.instance = await WebContainer.boot()
      this.instanceId = crypto.randomUUID()

      // 监听 WebContainer 实例级错误
      this.instance.on('error', (error) => {
        console.error('[WebContainerService] 实例错误:', error)
        this.setStatus('error')
      })

      this.setStatus('ready')
      console.info(`[WebContainerService] 实例已启动, id=${this.instanceId}`)

      return { instanceId: this.instanceId }
    } catch (error) {
      this.setStatus('error')
      const message = error instanceof Error ? error.message : String(error)
      console.error('[WebContainerService] 启动失败:', message)
      throw error
    }
  }

  /**
   * 在 WebContainer 中执行命令
   *
   * 将命令字符串拆分为程序名和参数，调用 WebContainer.spawn()。
   * 输出流中的 ANSI 转义序列会被自动剥离。
   * 红色输出（\x1b[1;31m 前缀）被归类为 stderr。
   *
   * @param command - 要执行的命令（如 "npm install" 或 "node server.js"）
   * @param options - 执行选项（工作目录、环境变量、超时）
   * @returns 进程输出结果
   * @throws 如果 WebContainer 未启动或执行过程中发生错误
   */
  async spawn(command: string, options?: SpawnOptions): Promise<WebContainerProcessOutput> {
    if (!this.instance) {
      throw new Error('WebContainer not booted')
    }

    // 将命令字符串拆分为程序名和参数
    // 使用简单的空格分割，不支持引号内的空格（与任务规格一致）
    const args = command.split(' ')
    const cmd = args[0]
    if (!cmd) {
      throw new Error('Command string is empty')
    }
    const cmdArgs = args.slice(1)

    const process = await this.instance.spawn(cmd, cmdArgs, {
      cwd: options?.cwd,
      env: options?.env,
    })

    let stdout = ''
    let stderr = ''

    // 使用 AbortController 控制 pipeTo 的中断
    const streamAbortController = new AbortController()
    this.activeStreamControllers.add(streamAbortController)

    // 消费输出流：红色输出归入 stderr，其余归入 stdout
    process.output.pipeTo(
      new WritableStream({
        write(data: string) {
          if (data.startsWith(ANSI_RED_PREFIX)) {
            stderr += data.replace(ANSI_ESCAPE_REGEX, '')
          } else {
            stdout += data.replace(ANSI_ESCAPE_REGEX, '')
          }
        },
      }),
      { signal: streamAbortController.signal }
    ).catch(() => {
      // pipeTo 中断（AbortError）或流关闭时忽略，防止 unhandled rejection
    }).finally(() => {
      this.activeStreamControllers.delete(streamAbortController)
    })

    // 等待进程退出，支持超时终止
    const exitCode = await this.waitForExit(process.exit, options?.timeout)

    return { stdout, stderr, exitCode }
  }

  /**
   * 销毁 WebContainer 实例
   *
   * 释放所有资源，移除 IPC 监听器。
   * 销毁后服务不可再使用（需重新创建实例）。
   */
  async teardown(): Promise<void> {
    if (this.destroyed) {
      return
    }

    this.destroyed = true

    // 中断所有活跃的输出流消费
    for (const controller of this.activeStreamControllers) {
      controller.abort()
    }
    this.activeStreamControllers.clear()

    // 移除 IPC 监听器
    if (this.unsubscribeIpc) {
      this.unsubscribeIpc()
      this.unsubscribeIpc = null
    }

    // 释放 WebContainer 实例
    // 注意：WebContainer API 目前没有显式的 destroy 方法，
    // 将引用置空让 GC 回收即可
    this.instance = null
    this.instanceId = null

    this.setStatus('destroyed')
    console.info('[WebContainerService] 实例已销毁')
  }

  /**
   * 读取虚拟文件系统中的文件
   *
   * @param path - 文件路径（相对于 WebContainer 根目录）
   * @returns 文件内容（UTF-8 编码）
   * @throws 如果 WebContainer 未启动或文件不存在
   */
  async readFile(path: string): Promise<string> {
    if (!this.instance) {
      throw new Error('WebContainer not booted')
    }
    return await this.instance.fs.readFile(path, 'utf-8')
  }

  /**
   * 写入文件到虚拟文件系统
   *
   * 如果文件不存在会自动创建，但父目录必须已存在。
   *
   * @param path - 文件路径（相对于 WebContainer 根目录）
   * @param content - 文件内容
   * @throws 如果 WebContainer 未启动或写入失败
   */
  async writeFile(path: string, content: string): Promise<void> {
    if (!this.instance) {
      throw new Error('WebContainer not booted')
    }
    await this.instance.fs.writeFile(path, content)
  }

  /**
   * 列出虚拟文件系统目录内容
   *
   * @param path - 目录路径（相对于 WebContainer 根目录）
   * @returns 目录中的文件和子目录名称列表
   * @throws 如果 WebContainer 未启动或目录不存在
   */
  async readdir(path: string): Promise<string[]> {
    if (!this.instance) {
      throw new Error('WebContainer not booted')
    }
    return await this.instance.fs.readdir(path)
  }

  /**
   * 获取当前沙箱状态
   *
   * @returns 当前状态字符串
   */
  getStatus(): SandboxStatus {
    return this.status
  }

  /**
   * 获取 WebContainer 实例 ID
   *
   * @returns 实例 ID，未启动时返回 null
   */
  getInstanceId(): string | null {
    return this.instanceId
  }

  // ─── IPC 通信 ──────────────────────────────────────────

  /**
   * 注册 IPC 请求监听器
   *
   * 优先使用 preload.cjs 暴露的 window.evoForge.sandbox.onRequest/sendResponse
   * 进行正式的 Electron IPC 通信。
   *
   * 如果 preload 中尚未暴露这些方法（例如 preload 未更新），
   * 则降级到 DOM CustomEvent 桥接方案：
   * - 监听 window 的 'sandbox:request' CustomEvent 接收请求
   * - 通过 window 的 'sandbox:response' CustomEvent 发送响应
   *
   * 注意：DOM CustomEvent 方案需要额外的桥接层将 Electron IPC 事件
   * 转换为 DOM 事件，后续应切换到正式的 IPC 通道。
   */
  private registerIpcListener(): void {
    const bridge = this.getIpcBridge()

    if (bridge.onRequest && bridge.sendResponse) {
      // 正式 IPC 通道：通过 preload 暴露的 API
      this.unsubscribeIpc = bridge.onRequest((request: SandboxRequest) => {
        this.handleRequest(request)
      })
      console.info('[WebContainerService] 已注册 IPC 请求监听器（正式通道）')
    } else {

      // 降级方案：当 preload.cjs 未正确加载时（如开发模式热重载），使用 DOM CustomEvent 桥接
      const handler = ((event: CustomEvent<SandboxRequest>) => {
        this.handleRequest(event.detail)
      }) as EventListener

      window.addEventListener('sandbox:request', handler)
      this.unsubscribeIpc = () => {
        window.removeEventListener('sandbox:request', handler)
      }
      console.warn(
        '[WebContainerService] 使用 DOM CustomEvent 降级方案，' +
          '请更新 preload.cjs 以启用正式 IPC 通道'
      )
    }
  }

  /**
   * 获取 IPC 桥接对象
   *
   * 从 window.evoForge.sandbox 中获取 onRequest / sendResponse 方法。
   *
   * @returns IPC 桥接对象
   */
  private getIpcBridge(): EvoForgeSandboxBridge {
    try {
      const evoForge = (window as unknown as { evoForge?: EvoForgeGlobal }).evoForge
      return evoForge?.sandbox ?? {}
    } catch {
      return {}
    }
  }

  /**
   * 处理主进程转发来的沙箱请求
   *
   * 根据请求的 method 字段分发到对应的处理方法，
   * 执行完成后通过 IPC 将结果返回给主进程。
   *
   * @param request - 沙箱请求对象
   */
  private async handleRequest(request: SandboxRequest): Promise<void> {
    console.info(`[WebContainerService] 收到请求: method=${request.method}, id=${request.id}`)

    try {
      let result: unknown

      switch (request.method) {
        case 'boot':
          result = await this.boot()
          break

        case 'execute':
          if (!request.command) {
            throw new Error('Missing command for execute request')
          }
          result = await this.spawn(request.command, request.options)
          break

        case 'destroy':
          await this.teardown()
          result = undefined
          break

        case 'sync':
          if (!request.direction || !request.files) {
            throw new Error('Missing direction or files for sync request')
          }
          result = await this.handleSync(request.direction, request.files)
          break

        default:
          throw new Error(`Unknown sandbox method: ${request.method}`)
      }

      this.sendResponse({ id: request.id, result })
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      console.error(`[WebContainerService] 请求处理失败: ${errorMessage}`)
      this.sendResponse({ id: request.id, error: errorMessage })
    }
  }

  /**
   * 发送响应到主进程
   *
   * 优先使用 preload 暴露的 sendResponse 方法（正式 IPC 通道），
   * 否则降级到 DOM CustomEvent 方案。
   *
   * @param response - 沙箱响应对象
   */
  private sendResponse(response: SandboxResponse): void {
    const bridge = this.getIpcBridge()

    if (bridge.sendResponse) {
      // 正式 IPC 通道
      bridge.sendResponse(response)
    } else {

      // 降级方案：当 preload.cjs 未正确加载时（如开发模式热重载），使用 DOM CustomEvent 桥接
      window.dispatchEvent(
        new CustomEvent('sandbox:response', {
          detail: response,
        })
      )
    }
  }

  // ─── 文件同步 ──────────────────────────────────────────

  /**
   * 处理文件同步请求
   *
   * - host-to-sandbox：将宿主机文件写入 WebContainer 虚拟文件系统
   * - sandbox-to-host：标记需要从 WebContainer 读取的文件
   *   （实际内容需调用方通过 readFile 获取）
   *
   * @param direction - 同步方向
   * @param files - 文件列表
   * @returns 同步结果统计
   * @throws 如果 WebContainer 未启动
   */
  private async handleSync(
    direction: string,
    files: FileSyncEntry[]
  ): Promise<FileSyncResult> {
    if (!this.instance) {
      throw new Error('WebContainer not booted')
    }

    let synced = 0
    let failed = 0

    if (direction === 'host-to-sandbox') {
      // 将宿主机文件写入 WebContainer 虚拟文件系统
      for (const file of files) {
        try {
          await this.instance.fs.writeFile(file.path, file.content)
          synced++
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          console.warn(`[WebContainerService] 文件同步失败: ${file.path}, 原因: ${msg}`)
          failed++
        }
      }
    } else {
      // sandbox-to-host：标记文件列表
      // 实际文件内容由调用方通过 readFile 逐个获取
      synced = files.length
    }

    return { synced, failed }
  }

  // ─── 内部工具方法 ──────────────────────────────────────

  /**
   * 等待进程退出，支持超时终止
   *
   * 如果指定了超时时间，在超时后进程仍未退出则返回退出码 -1。
   * WebContainer API 目前不支持强制终止进程，超时后仅停止等待。
   *
   * @param exitPromise - 进程退出 Promise
   * @param timeoutMs - 超时时间（毫秒），undefined 表示无限等待
   * @returns 进程退出码
   */
  private async waitForExit(exitPromise: Promise<number>, timeoutMs?: number): Promise<number> {
    if (timeoutMs === undefined || timeoutMs <= 0) {
      return await exitPromise
    }

    // 使用 Promise.race 实现超时
    const timeoutPromise = new Promise<number>((resolve) => {
      setTimeout(() => {
        console.warn(`[WebContainerService] 进程执行超时 (${timeoutMs}ms)`)
        resolve(-1)
      }, timeoutMs)
    })

    return await Promise.race([exitPromise, timeoutPromise])
  }

  /**
   * 更新沙箱状态并通知主进程
   *
   * @param newStatus - 新状态
   */
  private setStatus(newStatus: SandboxStatus): void {
    const oldStatus = this.status
    this.status = newStatus

    if (oldStatus !== newStatus) {
      console.info(`[WebContainerService] 状态变更: ${oldStatus} → ${newStatus}`)

      // 通知主进程状态变更
      const bridge = this.getIpcBridge()
      if (bridge.sendStatusUpdate) {
        bridge.sendStatusUpdate(newStatus)
      }
    }
  }
}

// ─── 懒加载单例导出 ──────────────────────────────────────

/** 全局 WebContainerService 实例（懒加载，避免模块加载时访问 window.evoForge） */
let _webcontainerService: WebContainerService | null = null

/** 获取 WebContainerService 单例（首次调用时创建） */
export function getWebcontainerService(): WebContainerService {
  if (!_webcontainerService) {
    _webcontainerService = new WebContainerService()
  }
  return _webcontainerService
}