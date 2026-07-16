/**
 * IPC 沙箱传输层实现
 *
 * 通过 Electron IPC 与渲染进程中的 WebContainer 通信，
 * 实现 SandboxTransport 接口。
 *
 * 通信路径：
 * IpcSandboxTransport → sendIpc → ipcMain → webContents → WebContainer
 *
 * 用法：
 * ```ts
 * const transport = new IpcSandboxTransport(
 *   (channel, ...args) => ipcMain.invoke(channel, ...args)
 * )
 * manager.setTransport(transport)
 * ```
 *
 * @module sandbox/ipc-transport
 */

import type {
  SandboxExecutionOptions,
  SandboxExecutionResult,
  FileSyncDirection,
  FileSyncItem,
} from './types.js'
import type { SandboxTransport } from './sandbox-manager.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('IpcSandboxTransport')

/**
 * IPC 沙箱传输层
 *
 * 通过 Electron IPC 与渲染进程中的 WebContainer 通信。
 * 构造时注入 sendIpc 函数，由 Electron 主进程提供。
 *
 * 支持的 IPC 通道：
 * - sandbox:boot — 启动沙箱实例
 * - sandbox:execute — 在沙箱中执行命令
 * - sandbox:destroy — 销毁沙箱实例
 * - sandbox:sync — 同步文件
 */
export class IpcSandboxTransport implements SandboxTransport {
  /** IPC 发送函数（由 Electron 主进程注入） */
  private sendIpc: (channel: string, ...args: unknown[]) => Promise<unknown>

  /**
   * @param sendIpc - IPC 发送函数，由 Electron 主进程提供
   */
  constructor(sendIpc: (channel: string, ...args: unknown[]) => Promise<unknown>) {
    this.sendIpc = sendIpc
  }

  /**
   * 启动沙箱实例
   *
   * 通过 IPC 通知渲染进程启动 WebContainer，
   * 返回实例 ID。
   *
   * @returns 实例 ID
   */
  async boot(): Promise<{ instanceId: string }> {
    logger.debug('通过 IPC 启动沙箱实例')
    const result = await this.sendIpc('sandbox:boot') as { instanceId: string }
    logger.info(`沙箱实例已启动: ${result.instanceId}`)
    return result
  }

  /**
   * 在沙箱中执行命令
   *
   * 通过 IPC 将命令发送到渲染进程中的 WebContainer 执行。
   *
   * @param command - 要执行的命令字符串
   * @param options - 执行选项（工作目录、环境变量、超时等）
   * @returns 执行结果（stdout、stderr、exitCode、duration）
   */
  async execute(command: string, options: SandboxExecutionOptions): Promise<SandboxExecutionResult> {
    logger.debug(`通过 IPC 执行沙箱命令: ${command.substring(0, 50)}`)
    const result = await this.sendIpc('sandbox:execute', command, options) as SandboxExecutionResult
    return result
  }

  /**
   * 销毁沙箱实例
   *
   * 通过 IPC 通知渲染进程销毁 WebContainer。
   */
  async destroy(): Promise<void> {
    logger.debug('通过 IPC 销毁沙箱实例')
    await this.sendIpc('sandbox:destroy')
    logger.info('沙箱实例已销毁')
  }

  /**
   * 同步文件
   *
   * 通过 IPC 在宿主机和沙箱之间同步文件。
   *
   * @param direction - 同步方向（host-to-sandbox 或 sandbox-to-host）
   * @param files - 要同步的文件列表
   * @returns 同步结果（成功数和失败数）
   */
  async syncFiles(direction: FileSyncDirection, files: FileSyncItem[]): Promise<{ synced: number; failed: number }> {
    logger.debug(`通过 IPC 同步文件: ${direction}, ${files.length} 个文件`)
    const result = await this.sendIpc('sandbox:sync', direction, files) as { synced: number; failed: number }
    return result
  }
}