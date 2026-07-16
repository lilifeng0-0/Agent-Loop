/**
 * Skill 与 MCP 集成
 *
 * 将 MCP 工具注册到 ToolRegistry，使 Tool Execution Skill 可调用 MCP 工具，
 * 并提供 MCP 工具定义列表供 Agent Loop 使用。
 *
 * 核心功能：
 * - 连接所有 MCP 服务器并注册工具到 ToolRegistry
 * - MCP 工具使用 mcp__{serverName}__{toolName} 命名格式
 * - MCP 工具描述添加 [MCP:{serverName}] 前缀
 * - MCP 工具被调用时通过 MCP Client 转发到对应 MCP Server
 * - MCP 工具纳入 Permission Skill 的权限检查范围
 * - MCP 服务器连接状态变更时通过回调通知
 * - MCP Server 在工具调用时断开，返回工具调用失败结果
 *
 * @module integration/skill-mcp
 */

import type { MCPServerConfig, MCPServerInfo, MCPToolDef } from '../mcp/types.js'
import { MCP_TOOL_PREFIX } from '../mcp/types.js'
import type { MCPClientManager } from '../mcp/client-manager.js'
import type { MCPToolDiscovery } from '../mcp/tool-discovery.js'
import type { ToolRegistry } from '../tools/registry.js'
import type { ToolDefinition } from '../types/message.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SkillMCP')

// ─── 类型定义 ─────────────────────────────────────────────────

/**
 * MCP 工具更新回调
 *
 * 当 MCP 工具列表更新时触发的回调函数。
 */
export type MCPToolsUpdateCallback = (serverName: string, tools: MCPToolDef[]) => void

/**
 * MCP 服务器状态变更回调
 *
 * 当 MCP 服务器连接状态变更时触发的回调函数。
 */
export type MCPServerStatusCallback = (info: MCPServerInfo) => void

/**
 * SkillMCPIntegration 配置
 */
export interface SkillMCPIntegrationConfig {
  /** MCP 服务器配置列表 */
  servers: MCPServerConfig[]
  /** MCP 工具列表更新回调（供 WebSocket 推送使用） */
  onToolsUpdate?: MCPToolsUpdateCallback
  /** MCP 服务器状态变更回调（供 WebSocket 推送使用） */
  onServerStatusChange?: MCPServerStatusCallback
}

// ─── SkillMCPIntegration ──────────────────────────────────────

/**
 * Skill 与 MCP 集成类
 *
 * 将 MCP 工具注册到 ToolRegistry，使 Tool Execution Skill 可调用 MCP 工具，
 * 并提供 MCP 工具定义列表供 Agent Loop 使用。
 */
export class SkillMCPIntegration {
  /** MCP 客户端管理器 */
  private readonly mcpManager: MCPClientManager
  /** 工具注册表 */
  private readonly toolRegistry: ToolRegistry
  /** MCP 工具发现注册器 */
  private readonly toolDiscovery: MCPToolDiscovery
  /** 配置 */
  private readonly config: SkillMCPIntegrationConfig
  /** 是否已初始化 */
  private initialized = false

  constructor(
    mcpManager: MCPClientManager,
    toolRegistry: ToolRegistry,
    toolDiscovery: MCPToolDiscovery,
    config: SkillMCPIntegrationConfig,
  ) {
    this.mcpManager = mcpManager
    this.toolRegistry = toolRegistry
    this.toolDiscovery = toolDiscovery
    this.config = config
  }

  /**
   * 初始化 MCP 集成
   *
   * 1. 连接所有 MCP 服务器
   * 2. 注册 MCP 工具到 ToolRegistry
   *
   * 单个服务器连接失败不影响其他服务器，
   * MCP 服务器不可用时降级为无 MCP 工具模式。
   *
   * @param servers - MCP 服务器配置列表（可选，默认使用构造函数中的配置）
   */
  async initialize(servers?: MCPServerConfig[]): Promise<void> {
    if (this.initialized) return

    // 使用传入的服务器配置或构造函数中的配置
    const serverConfigs = servers ?? this.config.servers

    // 1. 连接所有 MCP 服务器
    // 使用 MCPClientManager.initialize() 批量连接
    // 如果 mcpManager 已经用 servers 配置创建，直接调用 initialize()
    // 否则需要逐个连接新配置的服务器
    if (serverConfigs.length > 0) {
      try {
        // 逐个连接服务器，以便在连接后立即注册工具
        for (const serverConfig of serverConfigs) {
          try {
            await this.mcpManager.connect(serverConfig)
          } catch (error) {
            // 单个服务器连接失败不阻塞其他服务器
            logger.warn(`MCP 服务器 "${serverConfig.serverName}" 连接失败`, { error: error instanceof Error ? error.message : String(error) })
          }
        }

        // 2. 注册 MCP 工具到 ToolRegistry
        await this.toolDiscovery.discoverAndRegisterAll()
      } catch (error) {
        // MCP 初始化整体失败，降级为无 MCP 工具模式
        logger.warn('MCP 集成初始化失败，降级为无 MCP 工具模式', { error: error instanceof Error ? error.message : String(error) })
      }
    }

    this.initialized = true
  }

  /**
   * 刷新 MCP 工具列表
   *
   * 重新发现并注册工具，在 Agent Loop 每轮迭代开始时调用。
   * 检查 MCP 工具列表是否变更，注册新工具。
   */
  async refreshTools(): Promise<void> {
    if (!this.initialized) return

    try {
      const results = await this.toolDiscovery.refreshTools()

      // 通知工具列表更新
      for (const result of results) {
        if (result.tools.length > 0 && this.config.onToolsUpdate) {
          this.config.onToolsUpdate(result.serverName, result.tools)
        }
      }
    } catch (error) {
      // 刷新失败不阻塞 Agent Loop
      logger.warn('MCP 工具刷新失败', { error: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * 获取 MCP 工具定义列表（供 Agent Loop 使用）
   *
   * 从 ToolRegistry 中筛选出 MCP 工具（以 mcp__ 前缀开头的工具），
   * 返回 ToolDefinition 列表供 Agent Loop 的 getAvailableTools 使用。
   */
  getMCPToolDefinitions(): ToolDefinition[] {
    return this.toolRegistry
      .getToolDefinitions()
      .filter(tool => tool.name.startsWith(MCP_TOOL_PREFIX))
  }

  /**
   * 获取 MCP 客户端管理器
   *
   * 暴露内部的 MCPClientManager 实例，供 LspQueryTool 等需要桥接 MCP 的工具使用。
   */
  getMCPClientManager(): MCPClientManager {
    return this.mcpManager
  }

  /**
   * 确保 MCP 工具已注册到 ToolRegistry
   *
   * 检查 MCP 工具定义是否在 ToolRegistry 中有对应的执行器。
   * 如果缺失（定义可见但调用返回"未知工具"），重新发现并注册。
   * 这是一种防御性保障，防止 refreshTools 内部注册被静默跳过。
   */
  async ensureToolsRegistered(): Promise<void> {
    if (!this.initialized) return

    const mcpToolDefs = this.getMCPToolDefinitions()
    const missingTools: string[] = []

    for (const toolDef of mcpToolDefs) {
      if (!this.toolRegistry.get(toolDef.name)) {
        missingTools.push(toolDef.name)
      }
    }

    if (missingTools.length > 0) {
      console.warn(
        `MCP 工具同步保障：发现 ${missingTools.length} 个工具定义存在但执行器未注册: ${missingTools.join(', ')}，重新注册`,
      )
      try {
        await this.toolDiscovery.discoverAndRegisterAll()
      } catch (error) {
        logger.warn('MCP 工具重新注册失败', { error: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  /**
   * 获取 MCP 服务器状态（供 WebSocket 推送使用）
   *
   * 返回所有 MCP 服务器的当前状态信息。
   */
  getServerInfos(): MCPServerInfo[] {
    return this.mcpManager.getServerInfos()
  }

  /**
   * 检查是否已初始化
   */
  isInitialized(): boolean {
    return this.initialized
  }

  /**
   * 关闭 MCP 集成
   *
   * 断开所有 MCP 服务器连接，清理资源。
   */
  async close(): Promise<void> {
    if (!this.initialized) return

    try {
      await this.mcpManager.close()
    } catch (error) {
      logger.warn('MCP 集成关闭失败', { error: error instanceof Error ? error.message : String(error) })
    }

    this.initialized = false
  }
}