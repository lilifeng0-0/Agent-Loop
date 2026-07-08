/**
 * MCP 资源访问
 *
 * 实现通过 MCP 协议读取 MCP 服务器提供的资源，
 * 以及资源列表获取和订阅机制。
 * 资源读取失败时不阻塞 Agent Loop。
 *
 * @module mcp/resource-access
 */

import type { MCPClientManager } from './client-manager.js'
import type { MCPResource, MCPResourceContent } from './types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('MCPResourceAccess')

/**
 * MCP 资源访问器
 *
 * 提供统一的 MCP 资源读取接口，
 * 支持资源列表获取和资源内容读取。
 * 所有操作失败时返回错误信息，不阻塞 Agent Loop。
 */
export class MCPResourceAccess {
  /** MCP 客户端管理器 */
  private readonly clientManager: MCPClientManager

  /** 资源变更订阅回调映射（uri → callback） */
  private readonly subscriptions: Map<string, Array<(uri: string) => void>> = new Map()

  constructor(clientManager: MCPClientManager) {
    this.clientManager = clientManager
  }

  /**
   * 读取 MCP 资源内容
   *
   * 通过 URI 读取指定 MCP 服务器的资源内容。
   * 资源读取失败时返回错误信息，不阻塞 Agent Loop。
   *
   * @param serverName 服务器名称
   * @param uri 资源 URI
   * @returns 资源内容或错误信息
   */
  async readResource(serverName: string, uri: string): Promise<MCPResourceContent> {
    try {
      const connection = this.clientManager.getConnection(serverName)

      if (!connection) {
        return {
          uri,
          text: `错误：MCP 服务器 "${serverName}" 不存在`,
          mimeType: 'text/plain',
        }
      }

      if (connection.getStatus() !== 'connected') {
        return {
          uri,
          text: `错误：MCP 服务器 "${serverName}" 未连接，当前状态：${connection.getStatus()}`,
          mimeType: 'text/plain',
        }
      }

      const content = await connection.readResource(uri)

      return {
        uri,
        text: content,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.warn(`资源读取失败 [${serverName}/${uri}]: ${message}`)

      return {
        uri,
        text: `资源访问错误: ${message}`,
        mimeType: 'text/plain',
      }
    }
  }

  /**
   * 获取指定 MCP 服务器的资源列表
   *
   * @param serverName 服务器名称
   * @returns 资源列表，失败时返回空数组
   */
  async listResources(serverName: string): Promise<MCPResource[]> {
    try {
      return await this.clientManager.listResources(serverName)
    } catch (error) {
      logger.warn(`资源列表获取失败 [${serverName}]:`, error)
      return []
    }
  }

  /**
   * 获取所有已连接 MCP 服务器的资源列表
   *
   * @returns 所有服务器的资源列表（含服务器名称标识）
   */
  async listAllResources(): Promise<Array<MCPResource & { serverName: string }>> {
    const serverNames = this.clientManager.getConnectedServerNames()

    const results = await Promise.allSettled(
      serverNames.map(async (serverName) => {
        const resources = await this.listResources(serverName)
        return resources.map(resource => ({ ...resource, serverName }))
      }),
    )

    const allResources: Array<MCPResource & { serverName: string }> = []
    for (const result of results) {
      if (result.status === 'fulfilled') {
        allResources.push(...result.value)
      }
    }

    return allResources
  }

  /**
   * 订阅 MCP 资源变更
   *
   * 当资源内容变更时通知 Agent。
   * 注意：订阅功能依赖 MCP 服务器支持资源订阅能力。
   *
   * @param uri 资源 URI
   * @param callback 资源变更回调
   */
  subscribe(uri: string, callback: (uri: string) => void): void {
    const existing = this.subscriptions.get(uri) ?? []
    existing.push(callback)
    this.subscriptions.set(uri, existing)
  }

  /**
   * 取消订阅 MCP 资源变更
   *
   * @param uri 资源 URI
   * @param callback 要移除的回调（不传则移除所有回调）
   */
  unsubscribe(uri: string, callback?: (uri: string) => void): void {
    if (!callback) {
      this.subscriptions.delete(uri)
      return
    }

    const existing = this.subscriptions.get(uri)
    if (existing) {
      const filtered = existing.filter(cb => cb !== callback)
      if (filtered.length === 0) {
        this.subscriptions.delete(uri)
      } else {
        this.subscriptions.set(uri, filtered)
      }
    }
  }

  /**
   * 通知资源变更
   *
   * 由外部调用（如 MCP SDK 的资源变更通知）触发。
   *
   * @param uri 变更的资源 URI
   */
  notifyResourceChange(uri: string): void {
    const callbacks = this.subscriptions.get(uri)
    if (callbacks) {
      for (const callback of callbacks) {
        try {
          callback(uri)
        } catch (error) {
          logger.warn(`资源变更回调执行失败 [${uri}]:`, error)
        }
      }
    }
  }

  /**
   * 清理所有订阅
   */
  clearSubscriptions(): void {
    this.subscriptions.clear()
  }
}