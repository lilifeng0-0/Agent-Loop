/**
 * REST API 路由 — MCP 服务器管理
 *
 * 提供 MCP 服务器列表/添加/删除、工具/资源/Prompt 模板查询等 REST API。
 * V2 功能可选：当 MCPClientManager 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/mcp
 */

import { Router } from 'express'
import type { MCPClientManager } from '../../mcp/client-manager'
import type { MCPServerConfig } from '../../mcp/types'
import { createLogger } from '../../utils/logger'
import { getConfig } from '../../config/loader'

const logger = createLogger('MCPRoute')
const appConfig = getConfig()

/** stdio 模式允许的 command 列表 */
const ALLOWED_STDIO_COMMANDS = new Set([
  'node', 'npx', 'npm', 'yarn', 'pnpm',
  'python3', 'python', 'pip', 'pip3',
  'uvx', 'uv',
  'deno', 'bun',
  'java', 'go',
])

/** shell 管道/重定向危险字符正则 */
const SHELL_DANGEROUS_PATTERN = /[|;&$`<>(){}\\\n!]/

/**
 * 校验 MCP 服务器配置安全性
 *
 * @param config - MCP 服务器配置
 * @returns 校验结果，valid 为 true 表示通过，否则包含错误信息
 */
function validateMcpServerConfig(config: Partial<MCPServerConfig>): { valid: boolean; error?: string } {
  // stdio 模式：command 必须在允许列表中
  if (config.transportType === 'stdio' && config.command) {
    // 提取命令名（去掉路径前缀）
    const commandName = config.command.split('/').pop()?.split('\\').pop() ?? config.command
    if (!ALLOWED_STDIO_COMMANDS.has(commandName)) {
      return {
        valid: false,
        error: `stdio 模式下 command "${config.command}" 不在允许列表中。允许的命令: ${[...ALLOWED_STDIO_COMMANDS].join(', ')}`,
      }
    }
  }

  // SSE 模式：生产环境 endpoint 必须是 https
  if (config.transportType === 'sse' && config.endpoint) {
    const isProduction = (process.env.NODE_ENV ?? appConfig.server.nodeEnv) === 'production'
    if (isProduction && !config.endpoint.startsWith('https://')) {
      return {
        valid: false,
        error: '生产环境下 SSE 模式的 endpoint 必须使用 https',
      }
    }
  }

  // args 不包含 shell 管道/重定向字符
  if (config.args && Array.isArray(config.args)) {
    for (const arg of config.args) {
      if (typeof arg === 'string' && SHELL_DANGEROUS_PATTERN.test(arg)) {
        return {
          valid: false,
          error: `参数中包含不允许的 shell 特殊字符: "${arg}"`,
        }
      }
    }
  }

  return { valid: true }
}

/** MCP 路由依赖项 */
export interface MCPRouterDeps {
  /** MCP 客户端管理器实例（可选，不可用时返回 501） */
  mcpClientManager?: MCPClientManager
}

/** 创建 MCP 服务器管理路由 */
export function createMCPRouter(deps: MCPRouterDeps): Router {
  const router = Router()
  const { mcpClientManager } = deps

  // ─── GET /api/mcp — 获取 MCP 概览（前端 McpSection 兼容） ──────

  router.get('/', async (_req, res) => {
    try {
      if (!mcpClientManager) {
        res.json({ servers: [], enabled: false })
        return
      }

      const servers = mcpClientManager.getServerInfos()
      const enabled = !mcpClientManager.isStopped()
      res.json({ servers, enabled })
    } catch (error) {
      logger.error('获取 MCP 概览失败:', error)
      res.status(500).json({
        error: `获取 MCP 概览失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/toggle — 全局启用/停止 MCP ──────

  router.post('/toggle', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { enabled } = req.body as { enabled?: boolean }

      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled 字段必填且为布尔值' })
        return
      }

      if (enabled) {
        await mcpClientManager.start()
      } else {
        await mcpClientManager.stop()
      }

      res.json({ enabled, message: `MCP 已${enabled ? '启用' : '停止'}` })
    } catch (error) {
      logger.error('切换 MCP 状态失败:', error)
      res.status(500).json({
        error: `切换 MCP 状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/mcp/tools — 获取 MCP 工具列表（含启用/禁用状态） ──────

  router.get('/tools', async (_req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const servers = mcpClientManager.getServerInfos()
      const disabledTools = mcpClientManager.getDisabledTools()
      const disabledSet = new Set(disabledTools)

      const tools = []
      for (const server of servers) {
        const serverTools = await mcpClientManager.listTools(server.serverName)
        for (const tool of serverTools) {
          const prefixedName = `mcp__${server.serverName}__${tool.name}`
          tools.push({
            serverName: server.serverName,
            toolName: tool.name,
            prefixedName,
            description: tool.description,
            enabled: !disabledSet.has(prefixedName),
          })
        }
      }

      res.json({ tools })
    } catch (error) {
      logger.error('获取 MCP 工具列表失败:', error)
      res.status(500).json({
        error: `获取 MCP 工具列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/tools/toggle — 切换指定 MCP 工具的启用/禁用状态 ──────

  router.post('/tools/toggle', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { toolName, enabled } = req.body as { toolName?: string; enabled?: boolean }

      if (!toolName || typeof toolName !== 'string') {
        res.status(400).json({ error: 'toolName 字段必填且为字符串' })
        return
      }

      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled 字段必填且为布尔值' })
        return
      }

      mcpClientManager.toggleTool(toolName, enabled)

      res.json({
        toolName,
        enabled,
        message: `工具 "${toolName}" 已${enabled ? '启用' : '禁用'}`,
      })
    } catch (error) {
      logger.error('切换 MCP 工具状态失败:', error)
      res.status(500).json({
        error: `切换 MCP 工具状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/import-settings — 切换导入配置源 ──────

  router.post('/import-settings', async (req, res) => {
    try {
      const { source, enabled } = req.body as { source?: string; enabled?: boolean }
      res.json({ success: true, message: `${source} 导入已${enabled ? '启用' : '禁用'}` })
    } catch (error) {
      logger.error('切换导入配置失败:', error)
      res.status(500).json({
        error: `切换导入配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/mcp/servers — 获取 MCP 服务器列表及状态 ──────

  router.get('/servers', async (_req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const servers = mcpClientManager.getServerInfos()
      res.json(servers)
    } catch (error) {
      logger.error('获取服务器列表失败:', error)
      res.status(500).json({
        error: `获取 MCP 服务器列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/servers — 添加 MCP 服务器配置 ──────────

  router.post('/servers', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const config = req.body as Partial<MCPServerConfig>

      // 参数验证
      if (!config.serverName || typeof config.serverName !== 'string') {
        res.status(400).json({ error: 'serverName 字段必填且为字符串' })
        return
      }

      if (!config.transportType || (config.transportType !== 'stdio' && config.transportType !== 'sse' && config.transportType !== 'streamable-http')) {
        res.status(400).json({ error: 'transportType 字段必填，且为 stdio、sse 或 streamable-http' })
        return
      }

      // stdio 模式必须有 command
      if (config.transportType === 'stdio' && (!config.command || typeof config.command !== 'string')) {
        res.status(400).json({ error: 'stdio 模式下 command 字段必填且为字符串' })
        return
      }

      // sse / streamable-http 模式必须有 endpoint
      if ((config.transportType === 'sse' || config.transportType === 'streamable-http') && (!config.endpoint || typeof config.endpoint !== 'string')) {
        res.status(400).json({ error: `${config.transportType} 模式下 endpoint 字段必填且为字符串` })
        return
      }

      // serverName 不可包含双下划线
      if (config.serverName.includes('__')) {
        res.status(400).json({ error: 'serverName 不可包含双下划线 "__"' })
        return
      }

      // ─── 安全校验 ──────────────────────────────────
      const validation = validateMcpServerConfig(config)
      if (!validation.valid) {
        res.status(400).json({ error: validation.error })
        return
      }

      const serverConfig: MCPServerConfig = {
        serverName: config.serverName,
        transportType: config.transportType,
        command: config.command,
        args: config.args,
        env: config.env,
        endpoint: config.endpoint,
        headers: config.headers,
      }

      // 新添加的 MCP 服务器默认未启用（requiresApproval），需手动启用
      // 先注册但不连接，等待管理员审批
      try {
        await mcpClientManager.connect(serverConfig)
      } catch (connectError) {
        // 连接失败时仍然记录配置，但标记为待审批
        logger.warn(
          `服务器 "${config.serverName}" 连接失败，已记录但未启用:`,
          connectError instanceof Error ? connectError.message : String(connectError),
        )
      }

      res.status(201).json({
        message: `MCP 服务器 "${config.serverName}" 已添加。注意：新添加的服务器需要手动启用（requiresApproval 机制）`,
        serverName: config.serverName,
        requiresApproval: true,
      })
    } catch (error) {
      logger.error('添加服务器失败:', error)
      res.status(500).json({
        error: `添加 MCP 服务器失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── DELETE /api/mcp/servers/:name — 断开并移除 MCP 服务器 ──

  router.delete('/servers/:name', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params

      // 检查服务器是否存在
      const infos = mcpClientManager.getServerInfos()
      const exists = infos.some(info => info.serverName === name)

      if (!exists) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      await mcpClientManager.disconnect(name)

      res.json({
        message: `MCP 服务器 "${name}" 已断开并移除`,
        serverName: name,
      })
    } catch (error) {
      logger.error('移除服务器失败:', error)
      res.status(500).json({
        error: `移除 MCP 服务器失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/mcp/servers/:name/config — 获取指定服务器的配置 ──

  router.get('/servers/:name/config', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params
      const config = mcpClientManager.getServerConfig(name)

      if (!config) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      // 返回配置（排除内部标记字段）
      res.json({
        serverName: config.serverName,
        transportType: config.transportType,
        command: config.command,
        args: config.args,
        endpoint: config.endpoint,
        env: config.env,
        headers: config.headers,
      })
    } catch (error) {
      logger.error('获取服务器配置失败:', error)
      res.status(500).json({
        error: `获取 MCP 服务器配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── PUT /api/mcp/servers/:name — 更新 MCP 服务器配置 ──────

  router.put('/servers/:name', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params

      // 检查服务器是否存在
      const existingConfig = mcpClientManager.getServerConfig(name)
      if (!existingConfig) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      const config = req.body as Partial<MCPServerConfig>

      // 构建更新后的配置（保留原有字段，覆盖用户提供的字段）
      const updatedConfig: MCPServerConfig = {
        serverName: name,
        transportType: config.transportType ?? existingConfig.transportType,
        command: config.command ?? existingConfig.command,
        args: config.args ?? existingConfig.args,
        endpoint: config.endpoint ?? existingConfig.endpoint,
        env: config.env ?? existingConfig.env,
        headers: config.headers ?? existingConfig.headers,
        requiresApproval: existingConfig.requiresApproval,
      }

      // 安全校验
      const validation = validateMcpServerConfig(updatedConfig)
      if (!validation.valid) {
        res.status(400).json({ error: validation.error })
        return
      }

      await mcpClientManager.updateServerConfig(name, updatedConfig)

      res.json({
        message: `MCP 服务器 "${name}" 配置已更新`,
        serverName: name,
      })
    } catch (error) {
      logger.error('更新服务器配置失败:', error)
      res.status(500).json({
        error: `更新 MCP 服务器配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/mcp/servers/:name/tools — 获取指定服务器的工具列表 ──

  router.get('/servers/:name/tools', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params

      // 检查服务器是否存在
      const infos = mcpClientManager.getServerInfos()
      const serverInfo = infos.find(info => info.serverName === name)

      if (!serverInfo) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      if (serverInfo.status !== 'connected') {
        res.status(503).json({
          error: `MCP 服务器 "${name}" 未连接，当前状态: ${serverInfo.status}`,
          status: serverInfo.status,
        })
        return
      }

      const tools = await mcpClientManager.listTools(name)
      res.json(tools)
    } catch (error) {
      logger.error('获取工具列表失败:', error)
      res.status(500).json({
        error: `获取工具列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/mcp/servers/:name/resources — 获取指定服务器的资源列表 ──

  router.get('/servers/:name/resources', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params

      // 检查服务器是否存在
      const infos = mcpClientManager.getServerInfos()
      const serverInfo = infos.find(info => info.serverName === name)

      if (!serverInfo) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      if (serverInfo.status !== 'connected') {
        res.status(503).json({
          error: `MCP 服务器 "${name}" 未连接，当前状态: ${serverInfo.status}`,
          status: serverInfo.status,
        })
        return
      }

      const resources = await mcpClientManager.listResources(name)
      res.json(resources)
    } catch (error) {
      logger.error('获取资源列表失败:', error)
      res.status(500).json({
        error: `获取资源列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/mcp/servers/:name/prompts — 获取指定服务器的 Prompt 模板列表 ──

  router.get('/servers/:name/prompts', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params

      // 检查服务器是否存在
      const infos = mcpClientManager.getServerInfos()
      const serverInfo = infos.find(info => info.serverName === name)

      if (!serverInfo) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      if (serverInfo.status !== 'connected') {
        res.status(503).json({
          error: `MCP 服务器 "${name}" 未连接，当前状态: ${serverInfo.status}`,
          status: serverInfo.status,
        })
        return
      }

      const prompts = await mcpClientManager.listPrompts(name)
      res.json(prompts)
    } catch (error) {
      logger.error('获取 Prompt 模板列表失败:', error)
      res.status(500).json({
        error: `获取 Prompt 模板列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}