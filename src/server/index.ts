/**
 * EvoForge 后端 API 服务器
 *
 * Express + WebSocket 服务器，桥接前端 Web UI 与核心引擎。
 *
 * 功能：
 * - REST API：Skill 列表/详情/版本、Chat、进化、A/B 测试
 * - WebSocket：实时流式通信（Chat 流式响应、进化进度、A/B 测试结果）
 *
 * 启动方式：npx tsx src/server/index.ts
 *
 * @module server
 */

import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import path from 'node:path'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { WsServer } from './websocket.js'
import { createAuthMiddleware } from './middleware/auth.js'
import { createRateLimitMiddleware } from './middleware/rate-limit.js'
import { createSkillsRouter } from './routes/skills.js'
import { createChatRouter } from './routes/chat.js'
import { createEvolveRouter } from './routes/evolve.js'
import { createABTestRouter } from './routes/ab-test.js'
import { createMCPRouter } from './routes/mcp.js'
import { createHooksRouter } from './routes/hooks.js'
import { createRulesRouter } from './routes/rules.js'
import { createCheckpointRouter } from './routes/checkpoint.js'
import { createDreamRouter } from './routes/dream.js'
import { createFilesRouter } from './routes/files.js'
import { createContextRouter } from './routes/context.js'
import { createProfileRouter } from './routes/project-profile.js'
import { createPipelineRouter } from './routes/pipeline.js'
import { createLLMRouter } from './routes/llm.js'
import { createSkillParamsRouter } from './routes/skill-params.js'
import { createWorkflowRouter } from './routes/workflow.js'
import { createAgentsRouter, createAgentRolesRouter } from './routes/agents.js'
import { createSessionsRouter } from './routes/sessions.js'
import { createTemplatesRouter } from './routes/templates.js'
import { createModelsRouter } from './routes/models.js'
import { createAdvisorRouter } from './routes/advisor.js'
import { TemplateGenerator } from './services/template-generator.js'
import { UserSettingsService } from './services/user-settings.js'
import { createSettingsRouter } from './routes/settings.js'
import { createCliRouter } from './routes/cli.js'
import { createSandboxRouter } from './routes/sandbox.js'


import { ToolRegistry } from '../tools/registry.js'
import { MCPClientManager } from '../mcp/client-manager.js'
import { loadAllMcpConfigs } from '../mcp/config-loader.js'
import { HookRegistry } from '../hooks/registry.js'
import { RulesLoader } from '../rules/loader.js'
import { ForkAgentManager } from '../fork/agent-manager.js'
import { EvolutionOrchestrator } from '../evolution/evolution-orchestrator.js'
import { AgentRoleLoader, initializeRoleRegistry } from '../agent/role-loader.js'
import { createStore } from '../storage/index.js'
import { SandboxableCommandJudge } from '../sandbox/sandboxable-judge.js'
import { SandboxAuditLogger } from '../sandbox/sandbox-audit-logger.js'
import { SandboxManager } from '../sandbox/sandbox-manager.js'
import { ExecutionRouter } from '../sandbox/execution-router.js'
import type { UserSettingsReader } from '../sandbox/execution-router.js'
import { PATHS } from '../config/paths.js'

import { bootstrap } from '../skills/bootstrap.js'
import type { LLMClient } from '../engine/llm/types.js'
import { createLogger } from '../utils/logger.js'
import { AGENT_LOOP_THRESHOLDS, DEFAULT_BASE_URL, printConfigSummary } from '../config/index.js'
import { getConfig } from '../config/loader.js'
import pkg from '../../package.json' with { type: 'json' }
const { version } = pkg

const logger = createLogger('Server')

const appConfig = getConfig()

/** 服务器端口（优先环境变量 > config.json > 默认值） */
const PORT = parseInt(process.env.PORT ?? String(appConfig.server.port), 10)

/** CORS origin（优先环境变量 > config.json > 默认值） */
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? appConfig.server.corsOrigin

/** 端口等待最大时间（毫秒） */
const DEFAULT_MAX_WAIT_MS = appConfig.server.portWaitTimeout

/** 端口轮询间隔（毫秒） */
const PORT_POLL_INTERVAL_MS = appConfig.server.portPollInterval

/** 解析 CORS origin 列表 */
const corsOrigins = CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean)

/**
 * 检测端口是否被占用
 * 使用 Node.js 原生 net 模块，避免 execSync 命令注入风险（P2-3 安全改造）
 */
async function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createNetServer()
    server.once('error', () => resolve(true))
    server.once('listening', () => {
      server.close()
      resolve(false)
    })
    server.listen(port)
  })
}

/**
 * 等待端口释放
 * 轮询检测端口是否可用，不主动 kill 占用进程（更安全的做法）
 */
async function waitForPort(port: number, maxWaitMs = DEFAULT_MAX_WAIT_MS): Promise<void> {
  const startTime = Date.now()
  while (Date.now() - startTime < maxWaitMs) {
    if (!(await isPortInUse(port))) return
    await new Promise((r) => setTimeout(r, PORT_POLL_INTERVAL_MS))
  }
  throw new Error(`端口 ${port} 在 ${maxWaitMs}ms 后仍被占用`)
}

/**
 * 创建并启动服务器
 */
async function startServer(): Promise<void> {
  // ─── 全局未处理异常防护 ──────────────────────────────────
  // 根因：Node.js fetch 在 DNS 解析失败、连接超时等场景下抛出的 TypeError
  // 可能穿透路由的 try-catch，成为 unhandledRejection 导致进程崩溃。
  //
  // P0 修复策略：
  // 1. unhandledRejection：降级为日志记录，不退出进程。
  //    大多数 unhandledRejection 是可恢复的网络/IO 错误（如 fetch TypeError），
  //    不应导致整个服务器崩溃。真正的根因修复在各 async 调用点的 .catch() 处理。
  // 2. uncaughtException：同步异常后进程状态不可预测，必须优雅退出。
  //    参考：https://nodejs.org/api/process.html#event-uncaughtexception
  process.on('unhandledRejection', (reason) => {
    // P0 修复：只记录日志，不退出进程。
    // 根因分析：2-3 个 WebSocket LLM 请求后服务器崩溃，是因为 handleMessage
    // 是 async 方法但调用方未 await，异常穿透为 unhandledRejection。
    // Node.js v15+ 默认 unhandledRejection 会导致进程退出。
    // 真正的修复在 websocket.ts 的 ws.on('message') 回调中添加 .catch()。
    // 此处是最后一道防线，防止其他未预见的 unhandledRejection 导致崩溃。
    logger.error('未处理的 Promise 拒绝（已捕获，不会崩溃）:', reason)
  })

  let isShuttingDown = false
  process.on('uncaughtException', (error) => {
    if (isShuttingDown) return // 防止关闭过程中重复触发
    isShuttingDown = true
    logger.error('未捕获的异常（严重，进程将优雅关闭）:', error)
    // 设置退出码，让进程在当前事件循环完成后退出
    // 不立即 process.exit()，给正在处理的请求一个完成窗口
    process.exitCode = 1
    // 5秒后强制退出（防止某些请求永远不完成）
    setTimeout(() => {
      logger.error('优雅关闭超时，强制退出')
      process.exit(1)
    }, 5000).unref()
  })

  // ─── 端口占用检测（P2-3: 改用原生 net 模块，不再使用 execSync） ──
  try {
    if (await isPortInUse(PORT)) {
      logger.warn(`端口 ${PORT} 已被占用，等待释放...`)
      try {
        await waitForPort(PORT)
        logger.info(`端口 ${PORT} 已释放`)
      } catch {
        logger.error(`端口 ${PORT} 等待超时仍被占用，服务器无法启动。请手动释放端口（如：lsof -i :${PORT} 或 netstat -ano | findstr ${PORT}）后重试。`)
        process.exit(1)
      }
    }
  } catch {
    // 端口检测失败，继续启动（server.listen 会报错）
  }

  const app = express()

  // ─── 中间件 ────────────────────────────────────────

  // CORS：允许配置的来源访问
  app.use(cors({
    origin: corsOrigins,
    credentials: true,
  }))

  // JSON 解析（P1 修复：限制请求体大小，防止超大请求导致 OOM）
  const bodyLimit = appConfig.server.bodyLimit ?? '1mb'
  app.use(express.json({ limit: bodyLimit }))

  // ─── API Key 认证中间件 ─────────────────────────────────

  const authMiddleware = createAuthMiddleware()

  // 启动时一次性提示：API Key 未设置（开发模式）
  if (!process.env.EVO_FORGE_API_KEY && (process.env.NODE_ENV ?? appConfig.server.nodeEnv) !== 'production') {
    logger.info('认证：EVO_FORGE_API_KEY 未设置，开发模式下认证已跳过。生产环境请设置此环境变量。')
  }

  app.use('/api', authMiddleware)

  // ─── REST API 速率限制中间件 ─────────────────────────────

  const rateLimitMiddleware = createRateLimitMiddleware()
  app.use('/api', rateLimitMiddleware)

  // ─── 创建 HTTP 服务器 ──────────────────────────────

  const server = createHttpServer(app)

  // ─── 初始化共享核心引擎实例 ─────────────────────────────

  const workingDirectory = process.cwd()

  const toolRegistry = new ToolRegistry()
  toolRegistry.registerDefaults()

  // 用户设置持久化服务
  const userSettingsService = new UserSettingsService(workingDirectory)

  // MCP 客户端管理器（可选，从配置文件 + 环境变量加载）
  let mcpClientManager: MCPClientManager | undefined
  try {
    let servers: import('../mcp/types.js').MCPServerConfig[] = []

    // 1. 从配置文件加载（~/.claude/mcp.json + 项目级 .mcp.json）
    const fileServers = await loadAllMcpConfigs(workingDirectory, userSettingsService)
    servers.push(...fileServers)

    // 2. 从环境变量加载（向后兼容，优先级更高）
    // P0-9 修复：JSON.parse 添加 try-catch 防止崩溃，解析失败时记录错误并跳过
    const mcpServersEnv = process.env.MCP_SERVERS
    if (mcpServersEnv) {
      let envServers: import('../mcp/types.js').MCPServerConfig[]
      try {
        envServers = JSON.parse(mcpServersEnv) as import('../mcp/types.js').MCPServerConfig[]
      } catch (parseError) {
        logger.error(
          `MCP_SERVERS 环境变量 JSON 解析失败，已跳过: ${
            parseError instanceof Error ? parseError.message : String(parseError)
          }`,
        )
        envServers = []
      }

      // P0-9 修复：校验环境变量中的 MCP 配置，过滤无效/不安全的条目
      const validatedServers: import('../mcp/types.js').MCPServerConfig[] = []
      for (const server of envServers) {
        // 基本结构校验
        if (!server || typeof server !== 'object') {
          logger.warn(`MCP_SERVERS: 跳过无效配置（非对象）: ${JSON.stringify(server)}`)
          continue
        }
        if (!server.serverName || typeof server.serverName !== 'string') {
          logger.warn(`MCP_SERVERS: 跳过无效配置（缺少 serverName）: ${JSON.stringify(server)}`)
          continue
        }
        if (!server.transportType || typeof server.transportType !== 'string') {
          logger.warn(`MCP_SERVERS: 跳过无效配置（缺少 transportType）: ${server.serverName}`)
          continue
        }
        // SSE/streamable-http 模式必须提供 endpoint
        if ((server.transportType === 'sse' || server.transportType === 'streamable-http') && !server.endpoint) {
          logger.warn(`MCP_SERVERS: 跳过无效配置（${server.transportType} 模式缺少 endpoint）: ${server.serverName}`)
          continue
        }
        // stdio 模式必须提供 command
        if (server.transportType === 'stdio' && !server.command) {
          logger.warn(`MCP_SERVERS: 跳过无效配置（stdio 模式缺少 command）: ${server.serverName}`)
          continue
        }
        // serverName 不可包含双下划线
        if (server.serverName.includes('__')) {
          logger.warn(`MCP_SERVERS: 跳过无效配置（serverName 包含双下划线）: ${server.serverName}`)
          continue
        }
        validatedServers.push(server)
      }

      // 环境变量中的同名服务器覆盖文件配置
      const envNames = new Set(validatedServers.map(s => s.serverName))
      servers = servers.filter(s => !envNames.has(s.serverName))
      servers.push(...validatedServers)
    }

    if (servers.length > 0) {
      mcpClientManager = new MCPClientManager({ servers })
      // 启动时自动连接所有 MCP 服务器
      // 配置文件中的非可疑服务器 requiresApproval=false，无需审批即可直接连接
      await mcpClientManager.initialize()
      logger.info(`MCP 客户端管理器已初始化，共 ${servers.length} 个服务器配置`)
    }
  } catch (error) {
    logger.warn('MCP 配置加载失败，MCP 功能不可用:', error instanceof Error ? error.message : String(error))
  }

  // Hook 注册表（始终初始化，无配置文件时返回空列表）
  let hookRegistry: HookRegistry | undefined
  try {
    hookRegistry = new HookRegistry()
    // 传入 userSettingsService 以检查 importClaude 开关
    hookRegistry.setUserSettingsService(userSettingsService)
    // 异步加载配置文件
    const hooksConfigPath = process.env.HOOKS_CONFIG_PATH ?? path.resolve(workingDirectory, 'hooks.json')
    hookRegistry.loadFromFile(hooksConfigPath).catch(() => {
      // hooks.json 不存在或格式错误，不影响启动
    })
    // 加载 Claude Code 兼容配置
    hookRegistry.loadFromClaudeSettings().catch(() => {
      // settings.json 不存在或格式错误，不影响启动
    })
  } catch {
    // Hook 初始化失败，不可用
    hookRegistry = undefined
  }

  // Rules 加载器
  const rulesLoader = new RulesLoader({ workingDirectory })

  // Fork Agent 管理器（始终初始化，使用默认配置）
  let forkAgentManager: ForkAgentManager | undefined
  let forkInitError: string | undefined
  try {
    forkAgentManager = new ForkAgentManager({
      checkpointConfig: {
        enabled: true,
        tokenThreshold: AGENT_LOOP_THRESHOLDS.MAX_TOTAL_TOKENS,
        interval: 300_000,
      },
    })
  } catch (error) {
    forkInitError = error instanceof Error ? error.message : String(error)
    logger.warn('ForkAgentManager 初始化失败，Checkpoint 功能不可用:', forkInitError)
    forkAgentManager = undefined
  }

  // 进化编排器
  const evolutionOrchestrator = new EvolutionOrchestrator({
    mode: (process.env.EVOLUTION_MODE as 'llm' | 'rule' | 'hybrid') ?? (appConfig.evolution.mode as 'llm' | 'rule' | 'hybrid'),
    learningRate: parseFloat(process.env.EVOLUTION_LEARNING_RATE ?? String(appConfig.evolution.learningRate)),
  })

  // LLM 客户端（优先从环境变量配置，其次从凭证存储加载，均未配置时降级为不可用）
  let llmClient: LLMClient | undefined
  try {
    const provider = process.env.LLM_PROVIDER as 'anthropic' | 'openai' | undefined
    const apiKey = process.env.LLM_API_KEY
    if (provider && apiKey) {
      const { AnthropicClient } = await import('../engine/llm/anthropic-client.js')
      const { OpenAIClient } = await import('../engine/llm/openai-client.js')
      llmClient = provider === 'openai'
        ? new OpenAIClient(apiKey, DEFAULT_BASE_URL)
        : new AnthropicClient(apiKey, DEFAULT_BASE_URL)
    } else {
      // 环境变量未配置，尝试从凭证存储加载
      const { loadCredentials, getAllCredentials } = await import('./utils/credential-store.js')
      await loadCredentials()
      const allCreds = getAllCredentials()
      if (allCreds.size > 0) {
        const firstCred = allCreds.values().next().value!
        const { AnthropicClient } = await import('../engine/llm/anthropic-client.js')
        const { OpenAIClient } = await import('../engine/llm/openai-client.js')
        llmClient = firstCred.provider === 'openai'
          ? new OpenAIClient(firstCred.apiKey, firstCred.baseURL || undefined)
          : new AnthropicClient(firstCred.apiKey, firstCred.baseURL || undefined)
        logger.info(`从凭证存储加载 LLM 配置: ${firstCred.providerLabel} / ${firstCred.model}`)
      } else {
        logger.info('LLM 客户端未配置，可通过环境变量（LLM_PROVIDER/LLM_API_KEY）或前端设置面板配置')
      }
    }
  } catch (error) {
    logger.warn('LLM 客户端初始化失败，Chat/进化等功能不可用:', error instanceof Error ? error.message : String(error))
  }

  // P1-10 修复：将 LLM 客户端注入到进化编排器
  // 如果 LLM 未配置，编排器会标记为降级模式
  if (llmClient) {
    evolutionOrchestrator.setLLMClient(
      llmClient,
      (process.env.LLM_PROVIDER as 'anthropic' | 'openai') ?? 'anthropic',
      process.env.LLM_MODEL ?? 'claude-sonnet-4-20250514',
    )
  }

  // ─── 初始化 WebSocket 服务 ─────────────────────────────

  /** 项目 skills 目录 */
  const skillsDir = path.resolve(process.cwd(), 'skills')

  // P1-21 修复：先创建 store（SQLite），再创建 WsServer
  // 根因：WsServer 内部的 AgentLoopService 等组件可能需要 store（如 SessionSearchTool），
  // 如果 store 在 WsServer 之后创建，启动时这些组件无法获取 store 实例
  // 修复：将 store 创建提前到 WsServer 之前，并添加就绪检查
  const dataDir = path.resolve(workingDirectory, '.evo-forge')
  const store = createStore(dataDir)
  logger.info('P1-21: SQLite 存储实例已创建（在 WsServer 之前）')

  const wsServer = new WsServer(server, {
    skillsDir,
    workingDirectory,
    toolRegistry,
    llmClient,
    mcpClientManager,
    evolutionOrchestrator,
    userSettingsService,
    // P0 修复：从配置读取默认权限模式
    defaultPermissionMode: appConfig.skills.defaultPermissionMode,
  })

  // P1-10 修复：LLM 未配置时广播降级通知
  if (evolutionOrchestrator.isDegraded()) {
    const configuredMode = evolutionOrchestrator.getMode()
    const effectiveMode = evolutionOrchestrator.getEffectiveMode()
    logger.warn(
      `P1-10: 进化引擎处于降级模式 — 配置模式 "${configuredMode}" 已降级为 "${effectiveMode}"。` +
      'LLM 相关功能（Chat、LLM 驱动进化等）不可用。' +
      '请通过环境变量（LLM_PROVIDER/LLM_API_KEY）或前端设置面板配置 LLM。'
    )
    // 延迟广播降级事件（等客户端连接后）
    // 使用 setImmediate 确保在服务器启动完成后发送
    setImmediate(() => {
      wsServer.broadcastToAll('system:degraded', {
        module: 'evolution',
        configuredMode,
        effectiveMode,
        reason: 'LLM 客户端未配置',
        message: `进化引擎处于降级模式：${configuredMode} → ${effectiveMode}。LLM 驱动进化不可用，已降级为规则引擎模式。请配置 LLM_PROVIDER 和 LLM_API_KEY。`,
      })
    })
  }

  // Skill 注册中心（V2：通过 bootstrap 初始化，扫描内置/用户 Skill + MCP 桥接）
  // 必须在 wsServer 创建之后调用，因为 bootstrap 需要 wsServer 进行 MCP 状态通知
  const skillRegistry = await bootstrap(process.cwd(), { mcpClientManager, wsServer, toolRegistry })

  // 从 user-settings.json 恢复 Skill 禁用状态
  // 必须在 bootstrap 之后（registry 已注册所有 Skill）、注入 AgentLoopService 之前执行
  try {
    const savedSettings = userSettingsService.getSettings()
    const disabledIds = savedSettings.skills.disabledIds
    if (Array.isArray(disabledIds) && disabledIds.length > 0) {
      for (const id of disabledIds) {
        skillRegistry.disable(id, 'user-settings')
      }
      logger.info(`已从 user-settings.json 恢复 ${disabledIds.length} 个 Skill 的禁用状态: ${disabledIds.join(', ')}`)
    }
  } catch (restoreErr) {
    logger.warn('恢复 Skill 禁用状态失败:', restoreErr instanceof Error ? restoreErr.message : String(restoreErr))
  }

  // 将 bootstrap 创建的完整技能注册表（含用户技能）注入到 AgentLoopService
  // 这样 AgentLoop 就能看到用户技能，而不仅仅是 SkillLoader 的硬编码列表
  wsServer.getAgentLoopService().updateSkillRegistry(skillRegistry)

  // 将 bootstrap 创建的 Skill 注册表注入到 EvolutionService
  // 因为 EvolutionService 创建时 skillRegistry 尚未初始化
  wsServer.getEvolutionService().updateSkillRegistry(skillRegistry)

  // Agent 角色注册中心（V3：加载内置默认角色 + 用户自定义角色）
  const roleRegistry = await initializeRoleRegistry(workingDirectory)
  const roleLoader = new AgentRoleLoader(workingDirectory)

  // P3-11 修复：将 roleRegistry 注入到 AgentLoopService
  // roleRegistry 在 WsServer 创建之后才初始化，需要延迟注入
  wsServer.getAgentLoopService().updateRoleRegistry(roleRegistry)

  // ─── 沙箱子系统初始化 ──────────────────────────────────────
  // 实例化完整的沙箱子系统并注入到所有消费者：
  // 1. SandboxableCommandJudge — 判断命令是否可在沙箱中执行
  // 2. SandboxAuditLogger — 审计日志记录器
  // 3. SandboxManager — 沙箱实例管理器
  // 4. ExecutionRouter — 命令执行路由器（沙箱/本地分流）
  // 5. 注入到 BashTool、CommandHookExecutor（通过 AgentLoopService）、
  //    BlastRadiusPermissionSkill、EvolutionOrchestrator

  const sandboxConfig = appConfig.sandbox
  const sandboxableJudge = new SandboxableCommandJudge(sandboxConfig)
  const sandboxAuditLogger = new SandboxAuditLogger(
    path.join(PATHS.DATA_DIR, 'sandbox-audit.jsonl'),
  )
  const sandboxManager = new SandboxManager(sandboxConfig)

  // UserSettingsReader 实现：从 UserSettingsService 读取 hookRunMode
  const userSettingsReader: UserSettingsReader = {
    getHookRunMode(): 'sandbox' | 'local' {
      const settings = userSettingsService.getSettings()
      return settings.hooks.runMode ?? 'local'
    },
  }

  const executionRouter = new ExecutionRouter({
    judge: sandboxableJudge,
    sandboxManager,
    auditLogger: sandboxAuditLogger,
    settingsReader: userSettingsReader,
  })

  // 注入到 BashTool：使 bash 命令支持沙箱分流
  const bashTool = toolRegistry.get('bash')
  if (bashTool && 'setExecutionRouter' in bashTool) {
    (bashTool as { setExecutionRouter: (router: ExecutionRouter | null) => void }).setExecutionRouter(executionRouter)
    logger.info('ExecutionRouter 已注入到 BashTool')
  }

  // 注入到 CommandHookExecutor（通过 AgentLoopService → AgentLoop → HookExecutor → CommandHookExecutor）
  wsServer.getAgentLoopService().setExecutionRouter(executionRouter)
  logger.info('ExecutionRouter 已注入到 AgentLoopService（CommandHookExecutor 沙箱分流已启用）')

  // 注入到 BlastRadiusPermissionSkill：sandbox-fast-path 策略
  const blastRadiusSkill = skillRegistry.get('blast-radius-permission')
  if (blastRadiusSkill && 'setSandboxableJudge' in blastRadiusSkill) {
    ;(blastRadiusSkill as unknown as { setSandboxableJudge: (judge: SandboxableCommandJudge) => void }).setSandboxableJudge(sandboxableJudge)
    // 从用户设置读取 hookRunMode 注入到 BlastRadiusPermissionSkill
    const hookRunMode = userSettingsReader.getHookRunMode()
    ;(blastRadiusSkill as unknown as { setHookRunMode: (mode: 'sandbox' | 'local') => void }).setHookRunMode(hookRunMode)
    logger.info(`SandboxableJudge 和 hookRunMode=${hookRunMode} 已注入到 BlastRadiusPermissionSkill`)
  }

  // 注入到 EvolutionOrchestrator：进化引擎优先使用沙箱执行
  evolutionOrchestrator.setExecutionRouter(executionRouter)
  evolutionOrchestrator.setSandboxAuditLogger(sandboxAuditLogger)
  logger.info('ExecutionRouter 和 SandboxAuditLogger 已注入到 EvolutionOrchestrator')

  logger.info('沙箱子系统初始化完成（SandboxManager + ExecutionRouter + 全部消费者注入）')

  // P1-21 修复：store 已在 WsServer 之前创建，此处不再重复创建
  // 原：const dataDir = path.resolve(workingDirectory, '.evo-forge')
  //     const store = createStore(dataDir)
  // 修复后 store 在 WsServer 创建前已初始化，确保 WsServer 内部组件可访问

  // 存储 WsServer 实例（供 REST API 使用，支持按 sessionId 路由消息到正确的 WebSocket 客户端）
  app.set('wsServer', wsServer)

  // ─── REST API 路由 ─────────────────────────────────

  // Skill 相关（V2：对接真实 SkillRegistry）
  app.use('/api/skills', createSkillsRouter(skillRegistry, userSettingsService))

  // Chat 相关
  app.use('/api/chat', createChatRouter({ agentLoopService: wsServer.getAgentLoopService() }))

  // 进化相关
  app.use('/api/evolve', createEvolveRouter(wsServer.getEvolutionService()))

  // A/B 测试相关
  app.use('/api/ab-test', createABTestRouter(wsServer.getABTestService()))

  // ─── V2 REST API 路由 ─────────────────────────────────

  // MCP 服务器管理（V2 功能可选，不可用时返回 501）
  app.use('/api/mcp', createMCPRouter({ mcpClientManager, userSettingsService }))

  // 用户设置（UI 开关状态持久化）
  app.use('/api/settings', createSettingsRouter({ userSettingsService }))

  // Hooks 配置（V2 功能可选，不可用时返回 501）
  app.use('/api/hooks', createHooksRouter({ hookRegistry, userSettingsService }))

  // Rules 规则（V2 功能可选，不可用时返回 501）
  app.use('/api/rules', createRulesRouter({
    rulesLoader,
    workingDirectory,
  }))

  // Checkpoint 状态查询和手动触发（V2 功能可选，不可用时返回 501）
  app.use('/api/checkpoint', createCheckpointRouter({ forkAgentManager }))

  // Dream/Distill 记忆整理和模式固化（V2 功能可选，不可用时返回 501）
  app.use('/api/dream', createDreamRouter({ evolutionOrchestrator }))

  // 文件系统 API — FileTree/CodeEditor 支持
  app.use('/api/files', createFilesRouter({ workingDirectory }))

  // Context 上下文文件（CLAUDE.md / DESIGN.md / DEVELOP.md）
  app.use('/api/context', createContextRouter({ workingDirectory, userSettingsService }))

  // 项目画像（Snapshot.md）
  app.use('/api/profile', createProfileRouter({ workingDirectory, llmClient }))

  // Pipeline 管道配置（画布配置应用到 AgentLoop）
  app.use('/api/pipeline', createPipelineRouter(wsServer.getAgentLoopService()))

  // LLM 配置动态更新（运行时切换 Provider/ApiKey/BaseURL/Model）
  app.use('/api/llm', await createLLMRouter(wsServer))

  // 模型列表查询（SkillConfigPanel / InterceptionPointConfigPanel 使用）
  app.use('/api/models', createModelsRouter())

  // ─── V3 REST API 路由 ─────────────────────────────────

  // Skill 参数查询/修改（V3：参数面板 + ConfigMerger 写入）
  // P3-12 修复：从 /api/skills 移到 /api/skill-params，避免与 createSkillsRouter 路由冲突
  app.use('/api/skill-params', createSkillParamsRouter(skillRegistry))

  // 工作流导出/导入（V3：拦截点 + Skill 挂载 + 参数 + 边线序列化）
  app.use('/api/workflow', createWorkflowRouter(skillRegistry))

  // 多 Agent 编排（V3：主 Agent + Fork Agent 拦截点绑定管理）
  app.use('/api/agents', createAgentsRouter({ registry: skillRegistry, forkAgentManager, agentLoopService: wsServer.getAgentLoopService() }))

  // Agent 角色管理（V3：角色定义 CRUD）
  app.use('/api/agent-roles', createAgentRolesRouter({ roleRegistry, roleLoader }))

  // Session/Message 管理（P2-18：支持分页查询）
  app.use('/api/sessions', createSessionsRouter({ store }))

  // ─── V4 REST API 路由 ─────────────────────────────────

  // Advisor 策略审查（配置查询/更新、手动触发审查、审查历史）
  app.use('/api/advisor', createAdvisorRouter({ skillRegistry }))

  // 模板生成（V4：基于 LLM 的智能模板生成，LLM 未配置时返回 503）
  const templateGenerator = llmClient
    ? new TemplateGenerator(llmClient, skillRegistry, workingDirectory)
    : undefined
  app.use('/api/templates', createTemplatesRouter({
    templateGenerator,
    getLLMClient: () => wsServer.getAgentLoopService().getLLMClient(),
    getModelName: () => wsServer.getAgentLoopService().getLLMStatus().model,
    skillRegistry,
    workingDirectory,
  }))

  // ─── V5 REST API 路由 ─────────────────────────────────

  // CLI 命令执行（V5：安全白名单命令执行，支持超时和输出限制）
  app.use('/api/cli', createCliRouter())

  // ─── V6 REST API 路由 ─────────────────────────────────

  // 沙箱管理（V6：沙箱实例状态查询、命令执行、实例销毁、文件同步）
  app.use('/api/sandbox', createSandboxRouter({ sandboxManager }))

  // ─── V2 功能可用性查询 ─────────────────────────────────

  app.get('/api/capabilities', (_req, res) => {
    res.json({
      hooks: hookRegistry !== undefined,
      checkpoint: forkAgentManager !== undefined,
      mcp: mcpClientManager !== undefined,
      dream: evolutionOrchestrator !== undefined,
      llm: llmClient !== undefined,
      sandbox: sandboxManager !== undefined,
      diagnostics: {
        checkpoint: forkAgentManager
          ? 'ok'
          : forkInitError
            ? `ForkAgentManager 初始化失败: ${forkInitError}`
            : 'ForkAgentManager 未配置',
      },
    })
  })

  // ─── 健康检查 ──────────────────────────────────────

  app.get('/api/health', (_req, res) => {
    // P2-11 修复：从 wsServer 获取实际 WebSocket 连接数
    // 原实现硬编码 connections: 0，无法反映真实连接状态
    const activeClients = wsServer.getActiveClients()
    res.json({
      status: 'ok',
      version,
      uptime: process.uptime(),
      websocket: {
        path: '/ws',
        connections: activeClients.length,
      },
    })
  })

  // ─── 生产模式：托管前端静态文件 ──────────────────────

  const nodeEnv = process.env.NODE_ENV ?? appConfig.server.nodeEnv
  // 托管前端：生产模式，或显式设置 EVO_FORGE_SERVE_FRONTEND=true（桌面应用打包场景）
  const serveFrontend = nodeEnv === 'production' || process.env.EVO_FORGE_SERVE_FRONTEND === 'true'
  if (serveFrontend) {
    // 优先使用 Electron 主进程传入的前端目录（打包环境），否则回退到项目内 web/dist
    const frontendDist = process.env.EVO_FORGE_FRONTEND_DIST ?? path.resolve(workingDirectory, 'web', 'dist')
    const fs = await import('node:fs')
    if (fs.existsSync(frontendDist)) {
      logger.info(`生产模式：托管前端静态文件 ${frontendDist}`)
      app.use(express.static(frontendDist))
      // SPA fallback：非 API/WS 的 GET 请求返回 index.html，支持前端路由
      // Express 5 的 path-to-regexp 不再支持 '*' 字符串路由，改用中间件实现
      app.use((req, res, next) => {
        if (req.method !== 'GET') return next()
        if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next()
        res.sendFile(path.join(frontendDist, 'index.html'))
      })
    } else {
      logger.warn(`生产模式：前端静态文件目录不存在 ${frontendDist}，请先构建前端 (cd web && npm run build)`)
    }
  }

  // ─── 搜索引擎就绪 ──────────────────────────────────
  logger.info('并行搜索引擎已就绪（7 sources: Reddit, HN, GitHub, 百度, Bing, CDP, DDG）')

  // ─── 启动服务器 ────────────────────────────────────

  // 监听 HTTP server error 事件，捕获 EADDRINUSE 等错误，防止未处理异常导致进程崩溃
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      logger.error(`端口 ${PORT} 已被占用，服务器无法启动。请手动释放端口（如：lsof -i :${PORT} 或 netstat -ano | findstr ${PORT}）后重试。`)
      process.exit(1)
    } else {
      logger.error('服务器启动失败:', error.message)
      process.exit(1)
    }
  })

  server.listen(PORT, () => {
    logger.info(`
╔══════════════════════════════════════════════╗
║  EvoForge API Server                        ║
║  ─────────────────────────────────────────── ║
║  REST API:    http://localhost:${PORT}/api      ║
║  WebSocket:   ws://localhost:${PORT}/ws         ║
║  Health:      http://localhost:${PORT}/api/health║
║  Search:      ParallelSearch (7 sources)
║  CORS:        ${corsOrigins.join(', ')}
║  Auth:        ${process.env.EVO_FORGE_API_KEY ? '已启用' : '未启用（开发模式）'}
╚══════════════════════════════════════════════╝
    `)

    printConfigSummary(logger)

    // ─── BUG-005 修复：LLM 连接预热 ──────────────────
    // 服务启动后立即发送轻量级请求预热 LLM 连接，
    // 避免首次用户请求因 LLM 冷启动（连接初始化、TLS 握手等）导致长时间等待
    // 异步执行，不阻塞服务器启动
    ;(async () => {
      try {
        const warmupSuccess = await wsServer.warmupLLM()
        if (warmupSuccess) {
          logger.info('LLM 连接预热成功，首次请求延迟将降低')
        }
      } catch (error) {
        logger.warn('LLM 连接预热失败（不影响正常服务）:', error instanceof Error ? error.message : String(error))
      }
    })()

    // ─── 启动后自动同步项目画像 ──────────────────────
    // 确保服务器启动时 Snapshot.md 与代码库实际状态一致
    // 异步执行，不阻塞服务器启动
    ;(async () => {
      try {
        const { SnapshotScanner } = await import('../context/snapshot-scanner.js')
        const { generate: generateSnapshot } = await import('../context/snapshot-generator.js')
        const scanner = new SnapshotScanner(process.cwd())
        const scanResult = await scanner.scan()

        // 读取现有 Snapshot.md（保留动态区域）
        let existingContent: string | undefined
        try {
          const fs = await import('node:fs/promises')
          const path = await import('node:path')
          existingContent = await fs.readFile(path.join(process.cwd(), 'Snapshot.md'), 'utf-8')
        } catch { /* 文件不存在，首次生成 */ }

        const result = generateSnapshot(scanResult, existingContent)
        const fs = await import('node:fs/promises')
        const path = await import('node:path')
        await fs.writeFile(path.join(process.cwd(), 'Snapshot.md'), result.content, 'utf-8')

        logger.info(`项目画像已自动同步（自动生成 ${result.autoGeneratedLines} 行，动态区域 ${result.dynamicLines} 行）`)
      } catch (error) {
        logger.warn('项目画像自动同步失败:', error instanceof Error ? error.message : String(error))
      }
    })()
  })

  // ─── 优雅关闭 ──────────────────────────────────────

  const shutdown = async () => {
    logger.info('\n正在关闭服务器...')
    // 清理速率限制定时器
    if (typeof rateLimitMiddleware.close === 'function') {
      rateLimitMiddleware.close()
    }

    // 关闭沙箱审计日志，刷写剩余日志
    try {
      await sandboxAuditLogger.close()
      logger.info('沙箱审计日志已关闭')
    } catch (error) {
      logger.error('沙箱审计日志关闭失败:', error instanceof Error ? error.message : String(error))
    }

    // 销毁沙箱实例
    try {
      await sandboxManager.destroy()
      logger.info('沙箱实例已销毁')
    } catch (error) {
      logger.error('沙箱实例销毁失败:', error instanceof Error ? error.message : String(error))
    }

    await wsServer.close()
    // P0-14: 关闭 SQLite 存储，确保 WAL 文件 checkpoint
    // 必须在 server.close() 之前关闭数据库（先停止新请求，再关闭数据库）
    try {
      store.close()
      logger.info('SQLite 存储已关闭（WAL checkpoint 完成）')
    } catch (error) {
      // store.close() 失败时记录错误但不阻止关闭
      logger.error('SQLite 存储关闭失败:', error instanceof Error ? error.message : String(error))
    }
    server.close()
    logger.info('服务器已关闭')
    process.exit(0)
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

// 启动服务器
startServer().catch((error) => {
  logger.error('启动失败:', error)
  process.exit(1)
})