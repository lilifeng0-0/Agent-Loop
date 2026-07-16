/**
 * McpSkillAdapter — MCP 工具 → Skill 桥接适配器
 *
 * 管理 MCP 工具到 Skill 的注册/注销桥接。
 * 将 MCP 服务器发现的工具包装为 SkillEntry 注册到 SkillRegistry，
 * 并在 MCP 服务器断开连接时注销对应的 Skill。
 *
 * MCP Skill ID 格式：mcp:{serverName}:{toolName}
 * MCP Skill 默认分配到 tool-execution 阶段。
 *
 * @module skills/mcp-skill-adapter
 */

import type { MCPClientManager } from '../mcp/client-manager.js'
import type { MCPServerInfo } from '../mcp/types.js'
import type { SkillRegistryImpl, SkillEntry } from './skill-registry.js'
import type { AgentLoopPhase } from './skill-manifest.js'
import { DEFAULT_MCP_PHASE } from './builtin-phase-map.js'
import { computeSubType, camelToKebab } from './skill-id-utils.js'
import { McpToolSkillProxy, sanitizeMcpContent } from './mcp-tool-skill-proxy.js'
import type { WsServer } from '../server/websocket.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('McpSkillAdapter')

/**
 * MCP Skill 桥接适配器
 *
 * 监听 MCP 连接状态变更，将 MCP 工具包装为 Skill 注册到 SkillRegistry，
 * 并通过 WsServer 广播 MCP 状态变更事件。
 */
export class McpSkillAdapter {
  constructor(
    private readonly mcpManager: MCPClientManager,
    private readonly registry: SkillRegistryImpl,
    private readonly wsServer?: WsServer,
  ) {}

  /**
   * 初始化：获取已连接服务器工具并注册，并注册状态变更回调
   *
   * 遍历所有已连接的 MCP 服务器，将其工具注册为 Skill。
   * 单个服务器连接失败不阻塞其他服务器的工具注册。
   *
   * P1-3 修复：将 MCP 状态监听逻辑从 WsServer 内聚到 Adapter 自身。
   * 通过 MCPClientManager.setOnStatusChange 注册回调，
   * 在 MCP 服务器断开/重连时自动注销/注册对应的 Skill。
   * 由于 setOnStatusChange 是覆盖式（非追加式），需要链式调用已有回调
   * 以保留 WsServer 的广播逻辑。
   */
  async initialize(): Promise<void> {
    const serverNames = this.mcpManager.getConnectedServerNames()

    for (const serverName of serverNames) {
      try {
        await this.registerServerTools(serverName)
      } catch (error) {
        // 单个 MCP 服务器连接失败不阻塞其他 Skill 加载
        logger.warn(
          `服务器 "${serverName}" 工具注册失败: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    // P1-3 修复：注册 MCP 状态变更回调，内聚 Skill 注销/注册逻辑
    // 保存已有回调（WsServer 的广播回调），以便链式调用
    const existingCallback = this.mcpManager.managerConfig.onStatusChange

    this.mcpManager.setOnStatusChange((info: MCPServerInfo) => {
      // 处理 Skill 注销/注册
      if (info.status === 'disconnected' || info.status === 'error') {
        try {
          this.unregisterServerTools(info.serverName)
        } catch (err) {
          logger.warn(
            `MCP Skill 注销失败 (serverName=${info.serverName}):`,
            err instanceof Error ? err.message : String(err),
          )
        }
      } else if (info.status === 'connected') {
        // registerServerTools 是 async 方法，在同步回调中用 fire-and-forget 模式调用
        this.registerServerTools(info.serverName).catch((err: unknown) => {
          logger.warn(
            `MCP Skill 注册失败 (serverName=${info.serverName}):`,
            err instanceof Error ? err.message : String(err),
          )
        })
      }

      // 链式调用已有回调（WsServer 的广播逻辑等）
      existingCallback?.(info)
    })
  }

  /**
   * 注册指定 MCP 服务器的所有工具为 Skill
   *
   * 遍历 MCP 服务器的工具列表，为每个工具创建 McpToolSkillProxy
   * 并注册到 SkillRegistry。
   *
   * P1-5 修复：MCP 连接失败时降级为无工具模式而非完全失败。
   * 当 listTools 抛出异常时，注册一个占位 Skill 标记该服务器
   * 处于降级模式，而不是让整个注册流程失败。
   *
   * @param serverName - MCP 服务器名称
   */
  async registerServerTools(serverName: string): Promise<void> {
    let tools: Array<{ name: string; description?: string }>

    try {
      tools = await this.mcpManager.listTools(serverName)
    } catch (error) {
      // P1-5 修复：MCP 连接失败时降级为无工具模式
      logger.warn(
        `服务器 "${serverName}" 工具列表获取失败，降级为无工具模式: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )

      // 注册降级占位 Skill，标记该服务器处于降级模式
      const degradedSkillId = this.buildMcpSkillId(serverName, '_degraded')
      const degradedEntry: SkillEntry = {
        skill: {
          id: degradedSkillId,
          version: 1,
          description: `MCP 服务器 "${serverName}" 处于降级模式（连接失败，无可用工具）`,
          subResources: [],
          execute: async () => ({
            skillId: degradedSkillId,
            success: false,
            output: null,
            duration: 0,
            error: {
              code: 'MCP_SERVER_DEGRADED',
              message: `MCP 服务器 "${serverName}" 处于降级模式，无法执行工具调用`,
              recoverable: true,
            },
          }),
        },
        manifest: {
          id: degradedSkillId,
          version: 1,
          type: 'prompt',
          label: `[降级] ${serverName}`,
          description: `MCP 服务器 "${serverName}" 连接失败，处于降级模式`,
          category: 'strategy',
          icon: 'mcp-degraded',
          phase: DEFAULT_MCP_PHASE,
          orderInPhase: this.getNextOrderInPhase(DEFAULT_MCP_PHASE),
        },
        source: 'mcp',
        disabled: false,
        mcpServerName: serverName,
      }

      // 使用 tryRegister 避免异常
      const result = this.registry.tryRegister(degradedEntry)
      if (!result.success) {
        logger.warn(`MCP 降级 Skill "${degradedSkillId}" 注册失败: ${result.message}`)
      }

      // 广播降级事件
      this.wsServer?.emitMCPToolsUpdated({
        serverName,
        tools: [],
        action: 'degraded',
      })

      return
    }

    for (const tool of tools) {
      const skillId = this.buildMcpSkillId(serverName, tool.name)
      const subType = computeSubType(skillId)

      const proxy = new McpToolSkillProxy(serverName, tool.name, this.mcpManager)

      // S16: sanitize MCP 工具描述，移除可执行代码块
      const safeDescription = sanitizeMcpContent(tool.description ?? tool.name)

      const entry: SkillEntry = {
        skill: proxy,
        manifest: {
          id: skillId,
          version: 1,
          type: 'prompt',
          label: safeDescription,
          description: safeDescription,
          category: 'strategy',
          icon: subType,
          phase: DEFAULT_MCP_PHASE,
          orderInPhase: this.getNextOrderInPhase(DEFAULT_MCP_PHASE),
        },
        source: 'mcp',
        disabled: false,
        mcpServerName: serverName,
      }

      // P1-3 修复：register() 现在会在失败时抛出异常，使用 tryRegister() 获取非抛异常结果
      const result = this.registry.tryRegister(entry)
      if (!result.success) {
        logger.warn(`MCP 工具 "${skillId}" 注册失败: ${result.message}`)
      }
    }

    // 广播 MCP 工具更新事件
    this.wsServer?.emitMCPToolsUpdated({
      serverName,
      tools: tools.map(t => ({ name: t.name, description: t.description ?? t.name })),
      action: 'registered',
    })

    logger.info(`服务器 "${serverName}" 注册了 ${tools.length} 个 MCP 工具 Skill`)
  }

  /**
   * 注销指定 MCP 服务器的所有工具 Skill
   *
   * 遍历 SkillRegistry，移除所有属于指定 MCP 服务器的 Skill。
   *
   * @param serverName - MCP 服务器名称
   */
  unregisterServerTools(serverName: string): void {
    const entries = this.registry.listEntries()
    let unregisteredCount = 0

    for (const [id, entry] of entries) {
      if (entry.source === 'mcp' && entry.mcpServerName === serverName) {
        this.registry.unregister(id)
        unregisteredCount++
      }
    }

    // 广播 MCP 工具更新事件
    this.wsServer?.emitMCPToolsUpdated({
      serverName,
      tools: [],
      action: 'unregistered',
    })

    logger.info(`服务器 "${serverName}" 注销了 ${unregisteredCount} 个 MCP 工具 Skill`)
  }

  /**
   * 构建 MCP Skill ID
   *
   * 格式: mcp:{serverName}:{toolName}
   * 工具名称中的大写字母会被转换为 kebab-case 格式。
   *
   * @param serverName - MCP 服务器名称
   * @param toolName - 工具名称（可能包含大写字母）
   * @returns MCP Skill ID
   */
  buildMcpSkillId(serverName: string, toolName: string): string {
    // serverName/toolName 中的危险字符替换为下划线（防止注入，与 McpToolSkillProxy 保持一致）
    const safeServerName = serverName.replace(/[:/\\]/g, '_')
    const normalizedToolName = camelToKebab(toolName).replace(/[:/\\]/g, '_')
    return `mcp:${safeServerName}:${normalizedToolName}`
  }

  /**
   * 获取指定阶段的下一个 orderInPhase
   *
   * 查找当前阶段中最大的 orderInPhase 值，返回 +1。
   *
   * @param phase - Agent Loop 阶段
   * @returns 下一个排序值
   */
  private getNextOrderInPhase(phase: AgentLoopPhase): number {
    const entries = this.registry.listAvailable()
    const phaseEntries = entries.filter(e => e.manifest.phase === phase)
    // P1-11 修复：空数组时 Math.max(0, ...[]) 返回 0，但 map 结果含 undefined 则返回 NaN
    // 添加空数组检查，确保 map 结果不含 undefined
    if (phaseEntries.length === 0) {
      return 1
    }
    const orders = phaseEntries.map(e => e.manifest.orderInPhase ?? 0)
    const maxOrder = Math.max(0, ...orders)
    return maxOrder + 1
  }
}