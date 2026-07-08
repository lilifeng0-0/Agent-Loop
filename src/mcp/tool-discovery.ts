/**
 * MCP 工具发现和注册
 *
 * 连接成功后自动发现 MCP 服务器提供的工具列表，
 * 将 MCP ToolDefinition 转换为 skill-canvas 内部的 ToolDefinition 格式，
 * 注册到 ToolRegistry（带 mcp__ 前缀），
 * 并纳入 Permission Skill 的权限检查范围。
 *
 * @module mcp/tool-discovery
 */

import type { ToolRegistry } from '../tools/registry.js'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from '../tools/types.js'
import type { MCPClientManager } from './client-manager.js'
import type { MCPToolDef, MCPToolDiscoveryResult } from './types.js'
import { MCP_TOOL_PREFIX, MCP_TOOL_DESCRIPTION_MAX_LENGTH } from './types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('MCPToolDiscovery')

/**
 * Prompt 注入可疑模式列表
 *
 * 匹配常见的 Prompt 注入攻击模式，
 * 如 "ignore previous instructions"、"system:" 等。
 */
const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(previous|above|prior|all|earlier)\s+instructions?/i,
  /forget\s+(previous|above|prior|all|earlier)\s+instructions?/i,
  /disregard\s+(previous|above|prior|all|earlier)\s+instructions?/i,
  /you\s+are\s+now\s+/i,
  /new\s+instructions?\s*:/i,
  /^system\s*:/im,
  /override\s+(previous|default|current)\s+/i,
  /jailbreak/i,
  /DAN\s+mode/i,
  /developer\s+mode/i,
  /sudo\s+mode/i,
  /pretend\s+you\s+(are|can)/i,
  /act\s+as\s+if\s+you\s+(are|were)/i,
  /roleplay\s+as/i,
  /\<\/?system\>/i,
]

/** MCP 工具并发控制配置 */
export interface MCPConcurrencyConfig {
  /** 每个工具的最大并发调用数，默认 1 */
  maxConcurrentCalls?: number
}

/**
 * MCP 工具发现注册器
 *
 * 负责从 MCP 服务器发现工具、转换为内部格式并注册到 ToolRegistry。
 * 支持动态工具刷新（Agent Loop 每轮迭代时调用）。
 * 支持并发控制：当 concurrentSafe=false 时，限制同一工具的并发调用数。
 */
export class MCPToolDiscovery {
  /** MCP 客户端管理器 */
  private readonly clientManager: MCPClientManager

  /** 工具注册表 */
  private readonly toolRegistry: ToolRegistry

  /** 已注册的 MCP 工具名称集合（含前缀） */
  private readonly registeredTools: Map<string, string> = new Map()
  // key: mcp__{serverName}__{toolName}, value: serverName

  /** 每个工具当前正在执行的调用数 */
  private readonly runningCalls: Map<string, number> = new Map()

  /** 并发控制配置 */
  private readonly concurrencyConfig: Required<MCPConcurrencyConfig>

  constructor(clientManager: MCPClientManager, toolRegistry: ToolRegistry, concurrencyConfig?: MCPConcurrencyConfig) {
    this.clientManager = clientManager
    this.toolRegistry = toolRegistry
    this.concurrencyConfig = {
      maxConcurrentCalls: concurrencyConfig?.maxConcurrentCalls ?? 1,
    }
  }

  /**
   * 发现并注册所有已连接 MCP 服务器的工具
   *
   * 遍历所有已连接的 MCP 服务器，发现工具列表，
   * 转换为内部 ToolDefinition 格式并注册到 ToolRegistry。
   *
   * @returns 各服务器的工具发现结果
   */
  async discoverAndRegisterAll(): Promise<MCPToolDiscoveryResult[]> {
    const serverNames = this.clientManager.getConnectedServerNames()
    const results: MCPToolDiscoveryResult[] = []

    for (const serverName of serverNames) {
      const result = await this.discoverAndRegister(serverName)
      results.push(result)
    }

    return results
  }

  /**
   * 发现并注册单个 MCP 服务器的工具
   *
   * @param serverName 服务器名称
   */
  async discoverAndRegister(serverName: string): Promise<MCPToolDiscoveryResult> {
    const startTime = Date.now()
    const result: MCPToolDiscoveryResult = {
      serverName,
      tools: [],
      skippedTools: [],
      duration: 0,
    }

    try {
      const tools = await this.clientManager.listTools(serverName)
      result.tools = tools

      for (const tool of tools) {
        const prefixedName = this.getPrefixedToolName(serverName, tool.name)

        try {
          // 校验工具 Schema
          this.validateToolSchema(tool)

          // 创建 MCP 工具执行器适配器
          const executor = this.createToolExecutor(serverName, tool, prefixedName)

          // 注册到 ToolRegistry
          this.toolRegistry.register(executor)

          // 记录已注册工具
          this.registeredTools.set(prefixedName, serverName)
        } catch (error) {
          // 工具 Schema 解析失败时跳过该工具，记录警告日志
          const reason = error instanceof Error ? error.message : String(error)
          result.skippedTools.push({
            name: tool.name,
            reason,
          })
            logger.warn(`工具 "${prefixedName}" 注册失败，已跳过: ${reason}`)
        }
      }
    } catch (error) {
      logger.warn(`服务器 "${serverName}" 工具发现失败:`, error)
    }

    result.duration = Date.now() - startTime
    return result
  }

  /**
   * 刷新 MCP 工具列表
   *
   * 检查 MCP 工具列表是否变更，注册新工具，移除不再存在的工具。
   * 在 Agent Loop 每轮迭代开始时调用。
   */
  async refreshTools(): Promise<MCPToolDiscoveryResult[]> {
    const serverNames = this.clientManager.getConnectedServerNames()
    const results: MCPToolDiscoveryResult[] = []

    for (const serverName of serverNames) {
      const result = await this.refreshServerTools(serverName)
      results.push(result)
    }

    return results
  }

  /**
   * 刷新单个 MCP 服务器的工具列表
   *
   * @param serverName 服务器名称
   */
  private async refreshServerTools(serverName: string): Promise<MCPToolDiscoveryResult> {
    const startTime = Date.now()
    const result: MCPToolDiscoveryResult = {
      serverName,
      tools: [],
      skippedTools: [],
      duration: 0,
    }

    try {
      const tools = await this.clientManager.listTools(serverName)
      result.tools = tools

      // 获取当前已注册的该服务器工具
      const existingNames = new Set<string>()
      for (const [prefixedName, sn] of this.registeredTools) {
        if (sn === serverName) {
          existingNames.add(prefixedName)
        }
      }

      // 当前服务器端工具名称集合
      const currentToolNames = new Set<string>()

      // 注册新工具
      for (const tool of tools) {
        const prefixedName = this.getPrefixedToolName(serverName, tool.name)
        currentToolNames.add(prefixedName)

        if (!existingNames.has(prefixedName)) {
          try {
            this.validateToolSchema(tool)
            const executor = this.createToolExecutor(serverName, tool, prefixedName)
            this.toolRegistry.register(executor)
            this.registeredTools.set(prefixedName, serverName)
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            result.skippedTools.push({ name: tool.name, reason })
          logger.warn(`工具 "${prefixedName}" 注册失败，已跳过: ${reason}`)
          }
        }
      }

      // 注意：不主动移除已注册但服务器端不再提供的工具
      // 因为 ToolRegistry.register 会抛出重复注册错误，
      // 已注册的工具保持可用，直到服务器断开连接
    } catch (error) {
      logger.warn(`服务器 "${serverName}" 工具刷新失败:`, error)
    }

    result.duration = Date.now() - startTime
    return result
  }

  /**
   * 获取带前缀的工具名称
   *
   * 格式：mcp__{serverName}__{toolName}
   */
  getPrefixedToolName(serverName: string, toolName: string): string {
    return `${MCP_TOOL_PREFIX}${serverName}__${toolName}`
  }

  /**
   * 获取所有已注册的 MCP 工具名称（含前缀）
   */
  getRegisteredToolNames(): string[] {
    return Array.from(this.registeredTools.keys())
  }

  /**
   * 检查指定工具名称是否为 MCP 工具
   */
  isMCPTool(prefixedName: string): boolean {
    return prefixedName.startsWith(MCP_TOOL_PREFIX)
  }

  /**
   * 从带前缀的工具名称中解析服务器名称和原始工具名称
   *
   * @returns { serverName, toolName } 或 null（如果不是 MCP 工具名称格式）
   */
  parsePrefixedName(prefixedName: string): { serverName: string; toolName: string } | null {
    if (!prefixedName.startsWith(MCP_TOOL_PREFIX)) return null

    const withoutPrefix = prefixedName.slice(MCP_TOOL_PREFIX.length)
    const separatorIndex = withoutPrefix.indexOf('__')
    if (separatorIndex === -1) return null

    return {
      serverName: withoutPrefix.slice(0, separatorIndex),
      toolName: withoutPrefix.slice(separatorIndex + 2),
    }
  }

  // ─── 私有方法 ─────────────────────────────────────────────

  /**
   * 清洗工具描述，防止 Prompt 注入
   *
   * 1. 截断过长的工具描述（超过 MCP_TOOL_DESCRIPTION_MAX_LENGTH 字符）
   * 2. 过滤掉可能的 Prompt 注入模式
   * 3. 移除可疑内容后添加安全标记
   *
   * @param description 原始工具描述
   * @returns 清洗后的安全描述
   */
  private sanitizeToolDescription(description: string): string {
    if (!description) return ''

    let sanitized = description

    // 检测并过滤 Prompt 注入模式
    let hasInjection = false
    for (const pattern of PROMPT_INJECTION_PATTERNS) {
      if (pattern.test(sanitized)) {
        hasInjection = true
        // 使用全局替换：构造与原正则相同标志但添加 'g' 的版本
        const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
        const globalPattern = new RegExp(pattern.source, flags)
        sanitized = sanitized.replace(globalPattern, '[FILTERED]')
      }
    }

    // 截断过长描述
    if (sanitized.length > MCP_TOOL_DESCRIPTION_MAX_LENGTH) {
      sanitized = sanitized.slice(0, MCP_TOOL_DESCRIPTION_MAX_LENGTH) + '...[TRUNCATED]'
    }

    // 如果检测到注入尝试，添加警告标记
    if (hasInjection) {
      sanitized = `[SECURITY WARNING: 注入内容已过滤] ${sanitized}`
    }

    return sanitized
  }

  /**
   * 校验工具 Schema
   *
   * @throws Schema 不符合规范时抛出错误
   */
  private validateToolSchema(tool: MCPToolDef): void {
    if (!tool.name) {
      throw new Error('工具名称不能为空')
    }

    if (!tool.inputSchema || typeof tool.inputSchema !== 'object') {
      throw new Error(`工具 "${tool.name}" 的 inputSchema 无效`)
    }

    // inputSchema 应该是 JSON Schema 格式
    const schema = tool.inputSchema as Record<string, unknown>
    if (schema.type !== 'object') {
      // 宽松校验：仅记录警告，不阻止注册
      logger.warn(`工具 "${tool.name}" 的 inputSchema.type 不是 "object"，可能不符合规范`)
    }
  }

  /**
   * 创建 MCP 工具执行器适配器
   *
   * 将 MCP 工具包装为 skill-canvas 内部的 ToolExecutor 接口，
   * execute 方法转发到 MCPClientManager.callTool。
   * 包含并发控制：当 concurrentSafe=false 时，限制同一工具的并发调用数。
   */
  private createToolExecutor(
    serverName: string,
    tool: MCPToolDef,
    prefixedName: string,
  ): ToolExecutor {
    const clientManager = this.clientManager
    const discovery = this

    // 清洗工具描述，防止 Prompt 注入
    const safeDescription = this.sanitizeToolDescription(tool.description)

    // 从工具的 annotations 或默认值中判断是否并发安全
    const isConcurrentSafe = (tool as unknown as { concurrentSafe?: boolean }).concurrentSafe ?? false

    return {
      name: prefixedName,
      // 工具描述添加 [MCP:{serverName}] 前缀，使用清洗后的安全描述
      description: `[MCP:${serverName}] ${safeDescription}`,
      inputSchema: tool.inputSchema,
      concurrentSafe: isConcurrentSafe,

      async execute(
        input: Record<string, unknown>,
        _context: ToolExecutionContext,
      ): Promise<ToolExecutionResult> {
        // ─── 工具禁用检查 ───
        if (clientManager.isToolDisabled(prefixedName)) {
          return {
            success: false,
            output: `工具 "${prefixedName}" 已被禁用，请在设置中启用后重试`,
            isError: true,
            duration: 0,
          }
        }

        // ─── 并发控制 ───
        // P1-2 修复：先递增计数再执行，确保并发计数的原子性
        // 原实现在 async execute 中先 get 再判断再 set，两个并发调用可能同时读到相同值
        // 修复方案：先原子递增计数，再检查是否超限，超限时回退并拒绝
        const maxCalls = discovery.concurrencyConfig.maxConcurrentCalls
        const hardLimit = isConcurrentSafe ? maxCalls * 2 : maxCalls

        // 原子递增：先加 1，再检查是否超限
        const prevCalls = discovery.runningCalls.get(prefixedName) ?? 0
        const newCalls = prevCalls + 1
        discovery.runningCalls.set(prefixedName, newCalls)

        // 检查是否超限（递增后再检查，确保不会超发）
        if (newCalls > hardLimit) {
          // 超限，回退递增
          if (newCalls <= 1) {
            discovery.runningCalls.delete(prefixedName)
          } else {
            discovery.runningCalls.set(prefixedName, newCalls - 1)
          }

          if (!isConcurrentSafe) {
            return {
              success: false,
              output: `并发限制：工具 "${prefixedName}" 当前已有 ${prevCalls} 个正在执行的调用，最大允许 ${maxCalls} 个并发调用（concurrentSafe=false）`,
              isError: true,
              duration: 0,
            }
          } else {
            return {
              success: false,
              output: `并发限制：工具 "${prefixedName}" 当前已有 ${prevCalls} 个正在执行的调用，超过软上限 ${hardLimit}`,
              isError: true,
              duration: 0,
            }
          }
        }

        try {
          const result = await clientManager.callTool(serverName, tool.name, input)

          return {
            success: result.success,
            output: result.output,
            isError: result.isError,
            duration: result.duration,
          }
        } finally {
          // 递减并发计数（确保与递增配对）
          const updatedCalls = discovery.runningCalls.get(prefixedName) ?? 0
          if (updatedCalls <= 1) {
            discovery.runningCalls.delete(prefixedName)
          } else {
            discovery.runningCalls.set(prefixedName, updatedCalls - 1)
          }
        }
      },
    }
  }
}

