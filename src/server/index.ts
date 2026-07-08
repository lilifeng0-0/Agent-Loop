/**
 * Skill Canvas 后端 API 服务器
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
import { WsServer } from './websocket'
import { createAuthMiddleware } from './middleware/auth'
import { createRateLimitMiddleware } from './middleware/rate-limit'
import { createSkillsRouter } from './routes/skills'
import { createChatRouter } from './routes/chat'
import { createEvolveRouter } from './routes/evolve'
import { createABTestRouter } from './routes/ab-test'
import { createMCPRouter } from './routes/mcp'
import { createHooksRouter } from './routes/hooks'
import { createRulesRouter } from './routes/rules'
import { createCheckpointRouter } from './routes/checkpoint'
import { createDreamRouter } from './routes/dream'
import { createFilesRouter } from './routes/files'
import { createContextRouter } from './routes/context'
import { createProfileRouter } from './routes/project-profile'
import { createPipelineRouter } from './routes/pipeline'
import { createLLMRouter } from './routes/llm'
import { createSkillParamsRouter } from './routes/skill-params'
import { createWorkflowRouter } from './routes/workflow'
import { createAgentsRouter, createAgentRolesRouter } from './routes/agents'
import { createSessionsRouter } from './routes/sessions'
import { createTemplatesRouter } from './routes/templates'
import { createModelsRouter } from './routes/models'
import { TemplateGenerator } from './services/template-generator'

import { ToolRegistry } from '../tools/registry'
import { MCPClientManager } from '../mcp/client-manager'
import { loadAllMcpConfigs } from '../mcp/config-loader'
import { HookRegistry } from '../hooks/registry'
import { RulesLoader } from '../rules/loader'
import { ForkAgentManager } from '../fork/agent-manager'
import { EvolutionOrchestrator } from '../evolution/evolution-orchestrator'
import { AgentRoleLoader, initializeRoleRegistry } from '../agent/role-loader'
import { createStore } from '../storage'

import { bootstrap } from '../skills/bootstrap'
import type { LLMClient } from '../engine/llm/types'
import { createLogger } from '../utils/logger'
import { AGENT_LOOP_THRESHOLDS, DEFAULT_BASE_URL, printConfigSummary } from '../config'
import { getConfig } from '../config/loader'
import { version } from '../../package.json'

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

  // JSON 解析
  app.use(express.json())

  // ─── API Key 认证中间件 ─────────────────────────────────

  const authMiddleware = createAuthMiddleware()

  // 启动时一次性提示：API Key 未设置（开发模式）
  if (!process.env.SKILL_CANVAS_API_KEY && (process.env.NODE_ENV ?? appConfig.server.nodeEnv) !== 'production') {
    logger.info('认证：SKILL_CANVAS_API_KEY 未设置，开发模式下认证已跳过。生产环境请设置此环境变量。')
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

  // MCP 客户端管理器（可选，从配置文件 + 环境变量加载）
  let mcpClientManager: MCPClientManager | undefined
  try {
    let servers: import('../mcp/types').MCPServerConfig[] = []

    // 1. 从配置文件加载（~/.claude/mcp.json + 项目级 .mcp.json）
    const fileServers = await loadAllMcpConfigs(workingDirectory)
    servers.push(...fileServers)

    // 2. 从环境变量加载（向后兼容，优先级更高）
    const mcpServersEnv = process.env.MCP_SERVERS
    if (mcpServersEnv) {
      const envServers = JSON.parse(mcpServersEnv) as import('../mcp/types').MCPServerConfig[]
      // 环境变量中的同名服务器覆盖文件配置
      const envNames = new Set(envServers.map(s => s.serverName))
      servers = servers.filter(s => !envNames.has(s.serverName))
      servers.push(...envServers)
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
  try {
    forkAgentManager = new ForkAgentManager({
      checkpointConfig: {
        enabled: true,
        tokenThreshold: AGENT_LOOP_THRESHOLDS.MAX_TOTAL_TOKENS,
        interval: 300_000,
      },
    })
  } catch {
    // Fork 初始化失败，不可用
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
      loadCredentials()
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

  // ─── 初始化 WebSocket 服务 ─────────────────────────────

  /** 项目 skills 目录 */
  const skillsDir = path.resolve(process.cwd(), 'skills')

  const wsServer = new WsServer(server, {
    skillsDir,
    workingDirectory,
    toolRegistry,
    llmClient,
    mcpClientManager,
    evolutionOrchestrator,
  })

  // Skill 注册中心（V2：通过 bootstrap 初始化，扫描内置/用户 Skill + MCP 桥接）
  // 必须在 wsServer 创建之后调用，因为 bootstrap 需要 wsServer 进行 MCP 状态通知
  const skillRegistry = await bootstrap(process.cwd(), { mcpClientManager, wsServer })

  // 将 bootstrap 创建的完整技能注册表（含用户技能）注入到 AgentLoopService
  // 这样 AgentLoop 就能看到用户技能，而不仅仅是 SkillLoader 的硬编码列表
  wsServer.getAgentLoopService().updateSkillRegistry(skillRegistry)

  // 将 bootstrap 创建的 Skill 注册表注入到 EvolutionService
  // 因为 EvolutionService 创建时 skillRegistry 尚未初始化
  wsServer.getEvolutionService().updateSkillRegistry(skillRegistry)

  // Agent 角色注册中心（V3：加载内置默认角色 + 用户自定义角色）
  const roleRegistry = await initializeRoleRegistry(workingDirectory)
  const roleLoader = new AgentRoleLoader(workingDirectory)

  // P2-18: SQLite 存储实例（Session/Message 分页查询）
  const dataDir = path.resolve(workingDirectory, '.skill-canvas')
  const store = createStore(dataDir)

  // 存储 WsServer 实例（供 REST API 使用，支持按 sessionId 路由消息到正确的 WebSocket 客户端）
  app.set('wsServer', wsServer)

  // ─── REST API 路由 ─────────────────────────────────

  // Skill 相关（V2：对接真实 SkillRegistry）
  app.use('/api/skills', createSkillsRouter(skillRegistry))

  // Chat 相关
  app.use('/api/chat', createChatRouter({ agentLoopService: wsServer.getAgentLoopService() }))

  // 进化相关
  app.use('/api/evolve', createEvolveRouter(wsServer.getEvolutionService()))

  // A/B 测试相关
  app.use('/api/ab-test', createABTestRouter(wsServer.getABTestService()))

  // ─── V2 REST API 路由 ─────────────────────────────────

  // MCP 服务器管理（V2 功能可选，不可用时返回 501）
  app.use('/api/mcp', createMCPRouter({ mcpClientManager }))

  // Hooks 配置（V2 功能可选，不可用时返回 501）
  app.use('/api/hooks', createHooksRouter({ hookRegistry }))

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
  app.use('/api/context', createContextRouter({ workingDirectory }))

  // 项目画像（Snapshot.md）
  app.use('/api/profile', createProfileRouter({ workingDirectory, llmClient }))

  // Pipeline 管道配置（画布配置应用到 AgentLoop）
  app.use('/api/pipeline', createPipelineRouter(wsServer.getAgentLoopService()))

  // LLM 配置动态更新（运行时切换 Provider/ApiKey/BaseURL/Model）
  app.use('/api/llm', createLLMRouter(wsServer))

  // 模型列表查询（SkillConfigPanel / InterceptionPointConfigPanel 使用）
  app.use('/api/models', createModelsRouter())

  // ─── V3 REST API 路由 ─────────────────────────────────

  // Skill 参数查询/修改（V3：参数面板 + ConfigMerger 写入）
  app.use('/api/skills', createSkillParamsRouter(skillRegistry))

  // 工作流导出/导入（V3：拦截点 + Skill 挂载 + 参数 + 边线序列化）
  app.use('/api/workflow', createWorkflowRouter(skillRegistry))

  // 多 Agent 编排（V3：主 Agent + Fork Agent 拦截点绑定管理）
  app.use('/api/agents', createAgentsRouter({ registry: skillRegistry, forkAgentManager, agentLoopService: wsServer.getAgentLoopService() }))

  // Agent 角色管理（V3：角色定义 CRUD）
  app.use('/api/agent-roles', createAgentRolesRouter({ roleRegistry, roleLoader }))

  // Session/Message 管理（P2-18：支持分页查询）
  app.use('/api/sessions', createSessionsRouter({ store }))

  // ─── V4 REST API 路由 ─────────────────────────────────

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

  // ─── V2 功能可用性查询 ─────────────────────────────────

  app.get('/api/capabilities', (_req, res) => {
    res.json({
      hooks: hookRegistry !== undefined,
      checkpoint: forkAgentManager !== undefined,
      mcp: mcpClientManager !== undefined,
      dream: evolutionOrchestrator !== undefined,
      llm: llmClient !== undefined,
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
║  Skill Canvas API Server                     ║
║  ─────────────────────────────────────────── ║
║  REST API:    http://localhost:${PORT}/api      ║
║  WebSocket:   ws://localhost:${PORT}/ws         ║
║  Health:      http://localhost:${PORT}/api/health║
║  CORS:        ${corsOrigins.join(', ')}
║  Auth:        ${process.env.SKILL_CANVAS_API_KEY ? '已启用' : '未启用（开发模式）'}
╚══════════════════════════════════════════════╝
    `)

    printConfigSummary(logger)
  })

  // ─── 优雅关闭 ──────────────────────────────────────

  const shutdown = async () => {
    logger.info('\n正在关闭服务器...')
    // 清理速率限制定时器
    if (typeof rateLimitMiddleware.close === 'function') {
      rateLimitMiddleware.close()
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