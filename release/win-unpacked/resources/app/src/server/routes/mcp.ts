/**
 * REST API 路由 — MCP 服务器管理
 *
 * 提供 MCP 服务器列表/添加/删除、工具/资源/Prompt 模板查询等 REST API。
 * V2 功能可选：当 MCPClientManager 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/mcp
 */

import { Router } from 'express'
import type { Request, Response, NextFunction } from 'express'
import * as path from 'node:path'
import type { MCPClientManager } from '../../mcp/client-manager.js'
import type { MCPServerConfig } from '../../mcp/types.js'
import type { UserSettingsService } from '../services/user-settings.js'
import { createLogger } from '../../utils/logger.js'
import { getConfig } from '../../config/loader.js'
import { timingSafeEqual } from '../middleware/auth.js'

const logger = createLogger('MCPRoute')
const appConfig = getConfig()

/** stdio 模式允许的 command 列表（仅命令名） */
const ALLOWED_STDIO_COMMANDS = new Set([
  'node', 'npx', 'npm', 'yarn', 'pnpm',
  'python3', 'python', 'pip', 'pip3',
  'uvx', 'uv',
  'deno', 'bun',
  'java', 'go',
])

/** P0 修复：stdio 模式允许的命令绝对路径白名单 */
const ALLOWED_STDIO_COMMAND_PATHS = new Set([
  '/usr/bin/node', '/usr/local/bin/node',
  '/usr/bin/python3', '/usr/local/bin/python3',
  '/usr/bin/python', '/usr/local/bin/python',
  '/usr/bin/npx', '/usr/local/bin/npx',
  '/usr/bin/npm', '/usr/local/bin/npm',
  '/usr/bin/uvx', '/usr/local/bin/uvx',
  '/usr/bin/uv', '/usr/local/bin/uv',
  '/usr/bin/deno', '/usr/local/bin/deno',
  '/usr/bin/bun', '/usr/local/bin/bun',
  '/usr/bin/java', '/usr/local/bin/java',
  '/usr/bin/go', '/usr/local/bin/go',
])

/** P0+P1 修复：环境变量白名单前缀和允许的安全变量 */
const ALLOWED_ENV_PREFIXES = ['MCP_']
const ALLOWED_ENV_VARS = new Set([
  'NODE_ENV', 'HOME', 'PATH', 'LANG', 'TERM',
  'NPM_CONFIG_REGISTRY', 'PYTHONPATH', 'PYTHONIOENCODING',
  'UV_CACHE_DIR', 'DENO_DIR',
])

/** P0+P1 修复：危险环境变量黑名单（即使前缀匹配也拒绝） */
const DANGEROUS_ENV_VARS = new Set([
  'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
  'LD_DEBUG', 'LD_TRACE_LOADED_OBJECTS',
  '__CF_USER_TEXT_ENCODING',
  'EVO_FORGE_API_KEY', 'EVO_FORGE_ENCRYPTION_KEY',
  'LLM_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY',
])

/** shell 管道/重定向危险字符正则 */
const SHELL_DANGEROUS_PATTERN = /[|;&$`<>(){}\\\n!]/

/**
 * 校验 MCP 服务器配置安全性
 *
 * P0+P1 修复：
 * - 使用 path.basename() 提取命令名（防止路径前缀绕过白名单）
 * - 添加命令绝对路径白名单校验
 * - 添加环境变量白名单（MCP_ 前缀 + 安全变量）
 * - 阻止危险环境变量（LD_PRELOAD、LD_LIBRARY_PATH 等）
 *
 * @param config - MCP 服务器配置
 * @returns 校验结果，valid 为 true 表示通过，否则包含错误信息
 */
function validateMcpServerConfig(config: Partial<MCPServerConfig>): { valid: boolean; error?: string } {
  // stdio 模式：command 必须在允许列表中
  if (config.transportType === 'stdio' && config.command) {
    // P0 修复：使用 path.basename() 替代 split('/').pop()，防止路径前缀绕过白名单
    // 例如 /usr/bin/node 通过 split('/').pop() 提取为 'node' 可以通过，
    // 但 /usr/local/evil/node 也会被提取为 'node'，造成绕过
    const commandName = path.basename(config.command)

    // 检查命令名是否在允许列表中
    if (!ALLOWED_STDIO_COMMANDS.has(commandName)) {
      return {
        valid: false,
        error: `stdio 模式下 command "${config.command}" 不在允许列表中。允许的命令: ${[...ALLOWED_STDIO_COMMANDS].join(', ')}`,
      }
    }

    // P0 修复：如果 command 包含路径分隔符，必须匹配绝对路径白名单
    // 纯命令名（如 "node"）直接通过，带路径的（如 "/usr/bin/node"）需额外校验
    if (config.command.includes('/') || config.command.includes('\\')) {
      const normalizedCommand = path.normalize(config.command)
      if (!ALLOWED_STDIO_COMMAND_PATHS.has(normalizedCommand)) {
        return {
          valid: false,
          error: `stdio 模式下 command 绝对路径 "${config.command}" 不在允许列表中。允许的路径: ${[...ALLOWED_STDIO_COMMAND_PATHS].join(', ')}`,
        }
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

  // P0+P1 修复：环境变量白名单校验
  if (config.env && typeof config.env === 'object') {
    for (const key of Object.keys(config.env)) {
      // 危险变量黑名单检查（优先级最高）
      if (DANGEROUS_ENV_VARS.has(key)) {
        return {
          valid: false,
          error: `环境变量 "${key}" 为危险变量，禁止设置。危险变量包括: ${[...DANGEROUS_ENV_VARS].join(', ')}`,
        }
      }

      // 白名单检查：允许 MCP_ 前缀或安全变量
      const isAllowedByPrefix = ALLOWED_ENV_PREFIXES.some(prefix => key.startsWith(prefix))
      const isAllowedByName = ALLOWED_ENV_VARS.has(key)

      if (!isAllowedByPrefix && !isAllowedByName) {
        return {
          valid: false,
          error: `环境变量 "${key}" 不在允许列表中。允许的变量: MCP_* 前缀, ${[...ALLOWED_ENV_VARS].join(', ')}`,
        }
      }
    }
  }

  return { valid: true }
}

/**
 * P0-1 修复：审批端点专用认证中间件
 *
 * approve/reject 是高权限操作，即使在开发模式下也需要明确的认证检查。
 * 此中间件作为深度防御层，确保：
 * 1. 生产环境：必须提供有效的 API Key
 * 2. 开发环境：API Key 未设置时记录警告但允许通过（与全局认证中间件一致）
 * 3. API Key 已设置但提供的 Key 无效时，返回 401
 *
 * 支持从以下位置读取 API Key：
 * - Authorization: Bearer <key> 头（推荐）
 * - X-API-Key 头（兼容）
 */
function requireApprovalAuth(req: Request, res: Response, next: NextFunction): void {
  const configuredKey = process.env.EVO_FORGE_API_KEY || process.env.SKILL_CANVAS_API_KEY
  const isProduction = (process.env.NODE_ENV ?? appConfig.server.nodeEnv) === 'production'

  // 环境变量未设置时的处理
  if (!configuredKey) {
    if (isProduction) {
      res.status(503).json({
        error: '服务暂不可用：API Key must be set in production environment',
      })
      return
    }
    // 开发模式：跳过认证，记录警告
    logger.warn(
      'P0-1 审批认证：EVO_FORGE_API_KEY / SKILL_CANVAS_API_KEY 环境变量未设置，' +
      '审批端点认证已跳过（开发模式）。生产环境请务必设置此环境变量。',
    )
    next()
    return
  }

  // 从 Authorization: Bearer <key> 或 X-API-Key 头读取
  const authHeader = req.headers.authorization
  let providedKey: string | undefined

  if (authHeader?.startsWith('Bearer ')) {
    providedKey = authHeader.slice(7).trim()
  } else if (typeof req.headers['x-api-key'] === 'string') {
    providedKey = req.headers['x-api-key'] as string
  }

  // 校验（使用恒定时间比较防止时序攻击）
  if (!providedKey || !timingSafeEqual(providedKey, configuredKey)) {
    res.status(401).json({
      error: '认证失败：审批操作需要有效的 API Key',
      hint: '请通过 Authorization: Bearer <key> 或 X-API-Key 头提供有效的 API Key',
    })
    return
  }

  next()
}

/** MCP 路由依赖项 */
export interface MCPRouterDeps {
  /** MCP 客户端管理器实例（可选，不可用时返回 501） */
  mcpClientManager?: MCPClientManager
  /** 用户设置持久化服务实例 */
  userSettingsService: UserSettingsService
}

/** 创建 MCP 服务器管理路由 */
export function createMCPRouter(deps: MCPRouterDeps): Router {
  const router = Router()
  const { mcpClientManager, userSettingsService } = deps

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

  // ─── GET /api/mcp/import-settings — 获取导入配置状态 ──────
  // D-022 修复：此端点已废弃，建议使用 GET /api/settings 获取 mcp 分组。
  // 保留此端点以向后兼容，内部委托 UserSettingsService（与 settings API 共享同一数据源）。

  router.get('/import-settings', (_req, res) => {
    try {
      const settings = userSettingsService.getSettings()
      res.json({
        claude: settings.mcp.importClaude,
        project: settings.mcp.importProject,
        /** @deprecated 请使用 GET /api/settings 的 mcp 分组 */
        _deprecated: '请使用 GET /api/settings 获取 mcp 分组设置',
      })
    } catch (error) {
      logger.error('获取导入配置失败:', error)
      res.status(500).json({
        error: `获取导入配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/import-settings — 切换导入配置源 ──────
  // D-022 修复：此端点已废弃，建议使用 PUT /api/settings 更新 mcp 分组。
  // 保留此端点以向后兼容，内部委托 UserSettingsService.updateSection（与 settings API 共享同一数据源）。

  router.post('/import-settings', async (req, res) => {
    try {
      const { source, enabled } = req.body as { source?: string; enabled?: boolean }

      if (!source || typeof source !== 'string') {
        res.status(400).json({ error: 'source 字段必填且为字符串' })
        return
      }

      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled 字段必填且为布尔值' })
        return
      }

      // 仅支持 claude 和 project 两种配置源
      if (source !== 'claude' && source !== 'project') {
        res.status(400).json({ error: `不支持的配置源 "${source}"，仅支持 "claude" 和 "project"` })
        return
      }

      // D-022 修复：委托 UserSettingsService.updateSection，与 PUT /api/settings 使用同一代码路径
      const fieldKey = source === 'claude' ? 'importClaude' : 'importProject'
      userSettingsService.updateSection('mcp', { [fieldKey]: enabled })

      res.json({
        success: true,
        source,
        enabled,
        message: `${source} 导入已${enabled ? '启用' : '禁用'}`,
        /** @deprecated 请使用 PUT /api/settings 更新 mcp 分组 */
        _deprecated: '请使用 PUT /api/settings 更新 mcp 分组设置',
      })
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

      // requiresApproval 字段：默认为 true，显式设为 false 时跳过审批
      const requiresApproval = config.requiresApproval === false ? false : true

      const serverConfig: MCPServerConfig = {
        serverName: config.serverName,
        transportType: config.transportType,
        command: config.command,
        args: config.args,
        env: config.env,
        endpoint: config.endpoint,
        headers: config.headers,
        requiresApproval,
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
        message: requiresApproval
          ? `MCP 服务器 "${config.serverName}" 已添加。注意：新添加的服务器需要手动启用（requiresApproval 机制）`
          : `MCP 服务器 "${config.serverName}" 已添加并自动启用`,
        serverName: config.serverName,
        requiresApproval,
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

  // ─── POST /api/mcp/servers/:name/toggle — 单服务器启用/禁用 ──

  router.post('/servers/:name/toggle', async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const { name } = req.params
      const { enabled } = req.body as { enabled?: boolean }

      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled 字段必填且为布尔值' })
        return
      }

      // 检查服务器是否存在
      const config = mcpClientManager.getServerConfig(name)
      if (!config) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不存在` })
        return
      }

      if (enabled) {
        // 启用：重新连接该服务器
        await mcpClientManager.connect(config)
      } else {
        // 禁用：断开该服务器
        await mcpClientManager.disconnect(name)
      }

      res.json({
        serverName: name,
        enabled,
        message: `MCP 服务器 "${name}" 已${enabled ? '启用' : '禁用'}`,
      })
    } catch (error) {
      logger.error('切换服务器状态失败:', error)
      res.status(500).json({
        error: `切换 MCP 服务器状态失败: ${error instanceof Error ? error.message : String(error)}`,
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
        requiresApproval: config.requiresApproval ?? true,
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

  // ─── GET /api/mcp/pending-approvals — 获取待审批的 MCP 服务器列表 ──

  router.get('/pending-approvals', async (_req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const pendingApprovals = mcpClientManager.getPendingApprovals()
      res.json(pendingApprovals)
    } catch (error) {
      logger.error('获取待审批列表失败:', error)
      res.status(500).json({
        error: `获取待审批列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/servers/:name/approve — 批准 MCP 服务器连接 ──
  // P0-1 修复：审批端点添加路由级认证中间件（深度防御）

  router.post('/servers/:name/approve', requireApprovalAuth, async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const name = req.params.name as string

      // 检查服务器是否在待审批列表中
      const pendingApprovals = mcpClientManager.getPendingApprovals()
      const pendingApproval = pendingApprovals.find(a => a.serverName === name)

      if (!pendingApproval) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不在待审批列表中` })
        return
      }

      // 批准服务器
      mcpClientManager.approveServer(name)

      // 批准后尝试连接
      try {
        await mcpClientManager.connect(pendingApproval.config)
      } catch (connectError) {
        logger.warn(
          `服务器 "${name}" 批准后连接失败:`,
          connectError instanceof Error ? connectError.message : String(connectError),
        )
        // 连接失败不影响审批结果，返回成功但附带警告
        res.json({
          message: `MCP 服务器 "${name}" 已批准，但连接失败: ${connectError instanceof Error ? connectError.message : String(connectError)}`,
          serverName: name,
          status: 'approved_but_connection_failed',
        })
        return
      }

      res.json({
        message: `MCP 服务器 "${name}" 已批准并成功连接`,
        serverName: name,
        status: 'approved',
      })
    } catch (error) {
      logger.error('批准服务器失败:', error)
      res.status(500).json({
        error: `批准 MCP 服务器失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/mcp/servers/:name/reject — 拒绝 MCP 服务器连接 ──
  // P0-1 修复：审批端点添加路由级认证中间件（深度防御）

  router.post('/servers/:name/reject', requireApprovalAuth, async (req, res) => {
    try {
      if (!mcpClientManager) {
        res.status(501).json({ error: 'MCP 功能未启用' })
        return
      }

      const name = req.params.name as string

      // 检查服务器是否在待审批列表中
      const pendingApprovals = mcpClientManager.getPendingApprovals()
      const exists = pendingApprovals.some(a => a.serverName === name)

      if (!exists) {
        res.status(404).json({ error: `MCP 服务器 "${name}" 不在待审批列表中` })
        return
      }

      // P1-2 修复：先断开可能存在的连接，防止拒绝后连接仍存留成为僵尸连接
      try {
        await mcpClientManager.disconnect(name)
      } catch {
        // 忽略断开失败的错误（服务器可能尚未建立连接）
      }

      // 拒绝服务器
      mcpClientManager.rejectServer(name)

      res.json({
        message: `MCP 服务器 "${name}" 已拒绝`,
        serverName: name,
        status: 'rejected',
      })
    } catch (error) {
      logger.error('拒绝服务器失败:', error)
      res.status(500).json({
        error: `拒绝 MCP 服务器失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}