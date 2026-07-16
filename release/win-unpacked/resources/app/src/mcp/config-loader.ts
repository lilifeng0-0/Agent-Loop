import { readFile } from 'node:fs/promises'
import * as path from 'node:path'

import type { MCPServerConfig } from './types.js'
import { PATHS } from '../config/index.js'
import { createLogger } from '../utils/logger.js'
import type { UserSettingsService } from '../server/services/user-settings.js'

const logger = createLogger('MCPConfigLoader')

interface ClaudeMcpConfig {
  mcpServers: Record<string, {
    command?: string
    args?: string[]
    env?: Record<string, string>
    url?: string
    headers?: Record<string, string>
    type?: 'stdio' | 'sse' | 'streamable-http'
  }>
}

/**
 * 检查 stdio 命令是否可疑
 *
 * 检测解释器命令（node/python/perl/ruby 等）配合内联执行标志（-e/-c 等），
 * 这种组合可能执行任意代码，需要用户确认。
 *
 * @param command 启动命令
 * @param args 命令参数
 * @returns 是否为可疑命令
 */
export function isCommandSuspicious(command: string, args: string[] = []): boolean {
  // 已知的解释器命令列表
  const interpreterCommands = [
    'node', 'node.exe',
    'python', 'python3', 'python.exe',
    'perl', 'perl.exe',
    'ruby', 'ruby.exe',
    'bash', 'sh', 'zsh', 'fish',
    'cmd.exe', 'cmd',
    'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
    'deno', 'deno.exe',
    'bun', 'bun.exe',
  ]

  // 内联执行标志（允许直接执行代码字符串的参数）
  // P1-1 修复：添加 Node.js 的 -r/--require/--loader/--import 标志
  // 这些标志可在 Node.js 启动时预加载模块，可能被用于注入恶意代码
  const inlineExecutionFlags = [
    '-e', '-c', '--eval', '--command', '--execute', '-exec',
    '-r', '--require',       // Node.js: 启动时预加载模块
    '--loader',              // Node.js: 自定义 ES module loader
    '--import',              // Node.js: 启动时预导入模块
  ]

  // 提取命令的基本名称（去除路径前缀）
  const baseCommand = command.split(/[/\\]/).pop()?.toLowerCase() ?? command.toLowerCase()

  // 检查是否为解释器命令
  const isInterpreter = interpreterCommands.some(
    interp => baseCommand === interp.toLowerCase(),
  )

  if (!isInterpreter) return false

  // 检查参数中是否包含内联执行标志
  const hasInlineFlag = args.some(arg => {
    const lowerArg = arg.toLowerCase()
    return inlineExecutionFlags.some(flag => lowerArg === flag || lowerArg.startsWith(flag + '=') || lowerArg.startsWith(flag + ' '))
  })

  return hasInlineFlag
}

export async function loadMcpJson(filePath: string): Promise<MCPServerConfig[]> {
  try {
    const content = await readFile(filePath, 'utf-8')
    const config: ClaudeMcpConfig = JSON.parse(content)
    return parseMcpServers(config)
  } catch (error) {
    logger.warn(`加载 MCP 配置失败 (${filePath}):`, error instanceof Error ? error.message : String(error))
    return []
  }
}

export async function loadUserMcpJson(): Promise<MCPServerConfig[]> {
  const userPath = PATHS.MCP_CONFIG
  return loadMcpJson(userPath)
}

export async function loadProjectMcpJson(projectRoot: string): Promise<MCPServerConfig[]> {
  const projectPath = path.join(projectRoot, '.mcp.json')
  return loadMcpJson(projectPath)
}


function parseMcpServers(config: ClaudeMcpConfig): MCPServerConfig[] {
  const servers: MCPServerConfig[] = []

  if (!config.mcpServers || typeof config.mcpServers !== 'object') {
    return servers
  }

  for (const [name, serverConfig] of Object.entries(config.mcpServers)) {
    const transportType = inferTransportType(serverConfig)
    if (!transportType) continue

    // 检测可疑命令
    const suspicious = transportType === 'stdio'
      ? isCommandSuspicious(serverConfig.command ?? '', serverConfig.args)
      : false

    servers.push({
      serverName: name,
      transportType,
      command: serverConfig.command,
      args: serverConfig.args,
      env: serverConfig.env,
      endpoint: serverConfig.url,
      headers: serverConfig.headers,
      // 配置文件中的服务器由用户显式配置，视为已信任，无需审批
      // 可疑命令（解释器 + 内联执行标志）仍强制需要审批
      requiresApproval: suspicious,
      // 内部标记：是否为可疑命令（用于审批信息展示）
      _isSuspicious: suspicious,
    })
  }

  return servers
}

function inferTransportType(
  serverConfig: ClaudeMcpConfig['mcpServers'][string],
): MCPServerConfig['transportType'] | null {
  if (serverConfig.type) {
    if (['stdio', 'sse', 'streamable-http'].includes(serverConfig.type)) {
      return serverConfig.type
    }
  }

  if (serverConfig.command) return 'stdio'
  if (serverConfig.url) return 'sse'

  return null
}

export async function loadAllMcpConfigs(
  projectRoot: string,
  userSettingsService?: UserSettingsService,
): Promise<MCPServerConfig[]> {
  const settings = userSettingsService?.getSettings()

  // 用户级 MCP 配置（~/.claude/mcp.json）— 根据 importClaude 开关决定是否加载
  const userServers = settings?.mcp.importClaude !== false
    ? await loadUserMcpJson()
    : []

  // 项目级 MCP 配置（.mcp.json）— 根据 importProject 开关决定是否加载
  const projectServers = settings?.mcp.importProject !== false
    ? await loadProjectMcpJson(projectRoot)
    : []

  const seen = new Set<string>()
  const merged: MCPServerConfig[] = []

  for (const server of [...userServers, ...projectServers]) {
    if (!seen.has(server.serverName)) {
      seen.add(server.serverName)
      merged.push(server)
    }
  }

  return merged
}