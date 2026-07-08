/**
 * WebSocket 服务 — 处理实时通信
 *
 * 管理客户端 WebSocket 连接，分发消息到对应的服务层，
 * 并将服务层的推送事件转发给客户端。
 *
 * V2 扩展：支持 MCP/Rules/Hooks/Context/Fork 相关事件的推送。
 * 交互式确认：支持 ConfirmManager 的确认请求/响应通道。
 *
 * @module server/websocket
 */

import { WebSocketServer, WebSocket } from 'ws'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import type { WsMessage } from './types'
import { ChatEvents, EvolveEvents, V2_WS_EVENTS, InteractiveEvents } from './types'
import type {
  MCPStatusEventData,
  MCPToolsUpdatedEventData,
  HookExecutedEventData,
  ContextLoadedEventData,
  CheckpointProgressEventData,
  CheckpointCompleteEventData,
  CheckpointErrorEventData,
} from './types'
import { AgentLoopService } from './services/agent-loop-service'
import { EvolutionService } from './services/evolution-service'
import { ABTestService } from './services/ab-test-service'
import { ConfirmManager } from '../engine/confirm-manager'
import { validateWsAuth } from './middleware/auth'
import type { SkillRegistry } from '../types/skill'
import type { ToolRegistry } from '../tools/registry'
import type { LLMClient, LLMProvider } from '../engine/llm/types'
import { createLLMClient } from '../engine/llm/client-factory'
import type { MCPClientManager } from '../mcp/client-manager'
import type { EvolutionOrchestrator } from '../evolution/evolution-orchestrator'
import { createLogger } from '../utils/logger'
import { getConfig } from '../config/loader'

const logger = createLogger('WebSocket')
const appConfig = getConfig()

/** 心跳 ping 间隔（毫秒） */
const HEARTBEAT_INTERVAL = appConfig.websocket.heartbeatInterval

/** 心跳超时（毫秒），无 pong 响应则关闭连接 */
const HEARTBEAT_TIMEOUT = appConfig.websocket.heartbeatTimeout

/** 最大 WebSocket 连接数（默认 100） */
const MAX_CONNECTIONS = parseInt(process.env.WS_MAX_CONNECTIONS ?? String(appConfig.server.wsMaxConnections), 10)

/** 最大接收帧大小 */
const MAX_RECEIVED_FRAME_SIZE = appConfig.websocket.maxFrameSize

/** 最大接收消息大小 */
const MAX_RECEIVED_MESSAGE_SIZE = appConfig.websocket.maxMessageSize

/** 速率限制：每秒最多允许的消息数 */
const RATE_LIMIT_MESSAGES_PER_SECOND = appConfig.websocket.rateLimitPerSecond

/** 速率限制：令牌桶最大容量（秒数） */
const RATE_LIMIT_BUCKET_CAPACITY = RATE_LIMIT_MESSAGES_PER_SECOND

/** 速率限制：令牌填充速率（每秒填充数） */
const RATE_LIMIT_REFILL_RATE = RATE_LIMIT_MESSAGES_PER_SECOND

// ===== P1-13: WebSocket 消息运行时校验 =====

/**
 * 消息校验结果
 */
interface ValidationResult {
  valid: boolean
  error?: string
}

/**
 * 运行时校验 WebSocket 消息的 data 字段
 *
 * 对关键消息类型添加基本字段检查，避免直接使用 `as` 类型断言。
 * 校验失败时返回错误信息，调用方应发送错误消息给客户端。
 *
 * @param type - 消息类型
 * @param data - 消息数据（unknown 类型）
 * @returns 校验结果
 */
function validateMessage(type: string, data: unknown): ValidationResult {
  // type 必须是非空字符串
  if (typeof type !== 'string' || type.trim().length === 0) {
    return { valid: false, error: '消息 type 必须是非空字符串' }
  }

  // data 必须是非 null 对象（大部分消息类型要求）
  if (data === null || data === undefined) {
    return { valid: false, error: `消息 data 不能为 null/undefined (type=${type})` }
  }

  if (typeof data !== 'object') {
    return { valid: false, error: `消息 data 必须是对象 (type=${type})` }
  }

  const obj = data as Record<string, unknown>

  switch (type) {
    // Chat 消息：需要 content 字段
    case ChatEvents.MESSAGE: {
      if (typeof obj.content !== 'string' || obj.content.trim().length === 0) {
        return { valid: false, error: 'chat:message 消息需要非空 content 字段' }
      }
      if (obj.sessionId !== undefined && typeof obj.sessionId !== 'string') {
        return { valid: false, error: 'chat:message 消息的 sessionId 必须是字符串' }
      }
      if (obj.permissionMode !== undefined) {
        const validModes = ['strict', 'default', 'auto', 'bypassPermissions']
        if (typeof obj.permissionMode !== 'string' || !validModes.includes(obj.permissionMode)) {
          return { valid: false, error: `chat:message 消息的 permissionMode 必须是 ${validModes.join(' | ')} 之一` }
        }
      }
      break
    }

    // Evolution 开始：需要 skillId 字段
    case EvolveEvents.START: {
      if (typeof obj.skillId !== 'string' || obj.skillId.trim().length === 0) {
        return { valid: false, error: 'evolve:start 消息需要非空 skillId 字段' }
      }
      break
    }

    // A/B Test 运行：需要 skillId 字段
    case 'abtest:run': {
      if (typeof obj.skillId !== 'string' || obj.skillId.trim().length === 0) {
        return { valid: false, error: 'abtest:run 消息需要非空 skillId 字段' }
      }
      if (obj.metrics !== undefined && !Array.isArray(obj.metrics)) {
        return { valid: false, error: 'abtest:run 消息的 metrics 必须是数组' }
      }
      break
    }

    // 交互式确认响应：需要 requestId 和 decision 字段
    case InteractiveEvents.CONFIRM_RESPONSE: {
      if (typeof obj.requestId !== 'string' || obj.requestId.trim().length === 0) {
        return { valid: false, error: 'interactive:confirm_response 消息需要非空 requestId 字段' }
      }
      if (obj.decision !== 'allow' && obj.decision !== 'deny') {
        return { valid: false, error: 'interactive:confirm_response 消息的 decision 必须是 allow 或 deny' }
      }
      break
    }

    // 其他已知消息类型：基本结构校验通过即可
    // 放宽校验：不再限制只有4种消息类型，但确保 data 是对象
    default:
      // 对于未知消息类型，data 已通过上方的对象类型检查，允许通过
      break
  }

  return { valid: true }
}

/**
 * 每连接速率限制状态
 *
 * 使用令牌桶算法实现简单的速率限制。
 */
interface RateLimitState {
  /** 当前令牌数 */
  tokens: number
  /** 上次填充时间戳（毫秒） */
  lastRefillTime: number
}

/** WebSocket 服务配置 */
export interface WsServerConfig {
  /** 进化服务配置 */
  skillsDir?: string
  /** 工作目录 */
  workingDirectory?: string
  /** Skill 注册表（依赖注入，支持 SkillLoader 或 SkillRegistryImpl） */
  skillRegistry?: SkillRegistry
  /** 工具注册表（依赖注入） */
  toolRegistry?: ToolRegistry
  /** LLM 客户端（依赖注入） */
  llmClient?: LLMClient
  /** MCP 客户端管理器（依赖注入） */
  mcpClientManager?: MCPClientManager
  /** 进化编排器（依赖注入） */
  evolutionOrchestrator?: EvolutionOrchestrator
}

/**
 * WebSocket 服务器
 *
 * 处理所有 WebSocket 连接和消息分发。
 * 统一消息格式：{ type: string, data: any }
 */
export class WsServer {
  /** WebSocket 服务器实例 */
  private wss: WebSocketServer
  /** AgentLoop 服务 */
  private agentLoopService: AgentLoopService
  /** 进化服务 */
  private evolutionService: EvolutionService
  /** A/B 测试服务 */
  private abTestService: ABTestService
  /** 交互式确认管理器 */
  private confirmManager: ConfirmManager
  /** 客户端会话映射（WebSocket → sessionId） */
  private clientSessions: Map<WebSocket, string> = new Map()
  /** 确认请求来源映射（requestId → 发起请求的客户端 sessionId） */
  private confirmOrigins: Map<string, string> = new Map()
  /** 心跳定时器 */
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  /** P1-5 修复：定期清理过期连接的定时器 */
  private staleCleanupTimer: ReturnType<typeof setInterval> | null = null
  /** 客户端最后 pong 时间映射 */
  private clientLastPong: Map<WebSocket, number> = new Map()
  /** 每连接速率限制状态映射 */
  private clientRateLimits: Map<WebSocket, RateLimitState> = new Map()

  constructor(server: Server, config: WsServerConfig = {}) {
    // 创建 WebSocket 服务器，挂载到 HTTP 服务器上
    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      // 消息大小限制：防止超大消息耗尽内存
      maxPayload: Math.max(MAX_RECEIVED_FRAME_SIZE, MAX_RECEIVED_MESSAGE_SIZE),
      verifyClient: (info, callback) => {
        // WebSocket 升级认证
        const searchParams = new URL(info.req.url ?? '/', `http://${info.req.headers.host ?? 'localhost'}`).searchParams
        if (!validateWsAuth(searchParams, info.req.headers)) {
          callback(false, 401, '认证失败：API Key 无效或缺失')
          return
        }

        // 连接数限制
        if (this.wss.clients.size >= MAX_CONNECTIONS) {
          callback(false, 503, '连接数已达上限')
          return
        }

        callback(true)
      },
    })

    // 初始化交互式确认管理器
    // sendToClient 回调：点对点发送确认请求到发起请求的客户端
    this.confirmManager = new ConfirmManager((event: WsMessage, requestId?: string) => {
      if (requestId) {
        // 点对点发送：只发送给发起请求的客户端
        const originSessionId = this.confirmOrigins.get(requestId)
        if (originSessionId) {
          for (const [ws, sessionId] of this.clientSessions) {
            if (sessionId === originSessionId && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify(event))
              } catch (err) {
                logger.warn(`确认请求发送失败（客户端可能已断开）: ${err instanceof Error ? err.message : String(err)}`)
              }
            }
          }
        } else {
          // 降级：confirmOrigins 中无映射时广播给所有活跃客户端
          // 这确保确认请求不会因映射缺失而丢失
          logger.warn(`confirmOrigins 中未找到 requestId=${requestId} 的映射，降级为广播`)
          this.broadcast(event)
        }
      } else {
        // fallback：广播（向后兼容）
        this.broadcast(event)
      }
    })

    // 初始化服务层（传入依赖注入的核心引擎实例）
    this.agentLoopService = new AgentLoopService({
      skillsDir: config.skillsDir,
      workingDirectory: config.workingDirectory,
      confirmManager: this.confirmManager,
      skillRegistry: config.skillRegistry,
      toolRegistry: config.toolRegistry,
      llmClient: config.llmClient,
      mcpClientManager: config.mcpClientManager,
      // 注入 WebSocket 广播回调，让 AgentLoop 推送步骤事件到前端画布
      wsBroadcastFn: (event: string, data: unknown) => this.broadcastToAll(event, data),
      // 推模式：AgentLoop cleanup 时自动推送执行事件到 EvolutionService
      onLogsAvailable: (events) => this.evolutionService.pushLogs(events),
    })
    this.evolutionService = new EvolutionService({
      skillsDir: config.skillsDir,
      workingDirectory: config.workingDirectory,
      evolutionOrchestrator: config.evolutionOrchestrator,
      llmClient: config.llmClient,
      skillRegistry: config.skillRegistry,
      // 注入 AgentLoopService 以收集活跃会话的执行数据
      agentLoopService: this.agentLoopService,
    })
    this.abTestService = new ABTestService({
      skillsDir: config.skillsDir,
      workingDirectory: config.workingDirectory,
      llmClient: config.llmClient,
    })

    // 监听连接
    this.wss.on('connection', (ws) => {
      this.handleConnection(ws)
    })

    // 启动心跳定时器
    this.startHeartbeat()

    // P1-5 修复：启动定期清理过期连接的定时器
    this.startStaleCleanup()

    // ─── MCP 状态变更监听 ─────────────────────────────────
    // 集成 MCPClientManager 的 onStatusChange 回调，
    // 自动广播 MCP 服务器连接状态变更事件
    if (config.mcpClientManager) {
      const originalOnStatusChange = config.mcpClientManager.managerConfig.onStatusChange

      // 设置新的状态变更回调
      config.mcpClientManager.setOnStatusChange((info: import('../mcp/types').MCPServerInfo) => {
        // 广播 MCP 状态变更事件
        this.emitMCPStatus({
          serverName: info.serverName,
          status: info.status,
          toolCount: info.toolCount,
          resourceCount: info.resourceCount,
          promptCount: info.promptCount,
        })

        // 调用原始回调
        originalOnStatusChange?.(info)
      })
    }
  }

  /**
   * 处理新的 WebSocket 连接
   */
  private handleConnection(ws: WebSocket): void {
    const sessionId = randomUUID()
    this.clientSessions.set(ws, sessionId)
    this.clientLastPong.set(ws, Date.now())
    // 初始化速率限制状态
    this.clientRateLimits.set(ws, {
      tokens: RATE_LIMIT_BUCKET_CAPACITY,
      lastRefillTime: Date.now(),
    })

    logger.info(`新客户端连接 (sessionId=${sessionId}), 当前连接数: ${this.clientSessions.size}`)

    // 发送连接成功消息
    this.send(ws, {
      type: 'connected',
      data: { message: 'WebSocket 连接成功', sessionId },
    })

    // 监听消息
    ws.on('message', (raw) => {
      // ─── 速率限制检查 ───
      if (!this.checkRateLimit(ws)) {
        logger.warn(`速率限制触发，断开连接 (sessionId=${sessionId})`)
        ws.close(1008, '速率限制：消息发送过于频繁')
        return
      }

      try {
        const message = JSON.parse(raw.toString()) as WsMessage
        this.handleMessage(ws, message)
      } catch (error) {
        logger.error('消息解析失败:', error)
        this.send(ws, {
          type: 'error',
          data: { message: '消息格式错误，需要 JSON 格式' },
        })
      }
    })

    // 监听 pong（心跳响应）
    ws.on('pong', () => {
      this.clientLastPong.set(ws, Date.now())
    })

    // 监听断开
    ws.on('close', () => {
      logger.info(`客户端断开连接 (sessionId=${sessionId})`)
      this.clientSessions.delete(ws)
      this.clientLastPong.delete(ws)
      this.clientRateLimits.delete(ws)
      this.agentLoopService.stop(sessionId)
    })

    // 监听错误
    ws.on('error', (error) => {
      logger.error(`连接错误 (sessionId=${sessionId}):`, error)
      this.clientSessions.delete(ws)
      this.clientLastPong.delete(ws)
      this.clientRateLimits.delete(ws)
      this.agentLoopService.stop(sessionId)
    })
  }

  /**
   * 处理客户端消息
   *
   * 根据消息类型分发到对应的服务层处理。
   */
  private async handleMessage(ws: WebSocket, message: WsMessage): Promise<void> {
    const { type, data } = message

    // P1-13: 运行时校验消息 data 字段
    const validation = validateMessage(type, data)
    if (!validation.valid) {
      logger.warn(`消息校验失败 (type=${type}): ${validation.error}`)
      this.send(ws, {
        type: 'error',
        data: { message: validation.error },
      })
      return
    }

    // 校验通过后安全地使用 data
    const obj = data as Record<string, unknown>

    switch (type) {
      // ─── Chat 相关 ─────────────────────────────────
      case ChatEvents.MESSAGE: {
        // 使用客户端提供的sessionId，如果未提供则使用WebSocket连接的sessionId
        // 修复：当客户端使用 connected 事件的 sessionId 发送第二条消息时，
        // 确保与 AgentLoopService 的历史消息查找使用同一个 sessionId
        const clientSessionId = obj.sessionId as string | undefined
        const wsSessionId = this.clientSessions.get(ws)
        const permissionMode = obj.permissionMode as string | undefined
        const chatData = { 
          content: obj.content as string, 
          sessionId: clientSessionId || wsSessionId,
          permissionMode: permissionMode as 'strict' | 'default' | 'auto' | 'bypassPermissions' | undefined,
        }
        await this.agentLoopService.run(chatData.content, ws, chatData.sessionId, chatData.permissionMode)
        break
      }

      // ─── Chat 会话删除 ─────────────────────────────
      case 'chat:session_delete': {
        const deleteSessionId = obj.sessionId as string | undefined
        if (deleteSessionId) {
          this.agentLoopService.stop(deleteSessionId)
        }
        break
      }

      // ─── Evolution 相关 ─────────────────────────────
      case EvolveEvents.START: {
        const evolveData = { skillId: obj.skillId as string }
        await this.evolutionService.evolve(evolveData.skillId, ws)
        break
      }

      // ─── A/B Test 相关 ─────────────────────────────
      case 'abtest:run': {
        const abTestData = { skillId: obj.skillId as string, metrics: obj.metrics as import('../ab-test/types').MetricType[] | undefined }
        await this.abTestService.runTest(abTestData.skillId, ws, abTestData.metrics)
        break
      }

      // ─── 交互式确认相关 ───────────────────────────
      case InteractiveEvents.CONFIRM_RESPONSE: {
        const confirmData = { requestId: obj.requestId as string, decision: obj.decision as 'allow' | 'deny', comment: obj.comment as string | undefined }
        // 安全校验：确认响应只接受来自同一客户端的响应
        const originSessionId = this.confirmOrigins.get(confirmData.requestId)
        const currentSessionId = this.clientSessions.get(ws)
        if (originSessionId && currentSessionId && originSessionId === currentSessionId) {
          this.confirmManager.handleConfirmResponse(confirmData)
          // 清理来源映射
          this.confirmOrigins.delete(confirmData.requestId)
        } else if (!originSessionId) {
          // P0 修复降级：confirmOrigins 中无映射时，允许确认响应通过
          // 这确保确认请求不会因映射缺失而丢失响应
          logger.warn(
            `[WebSocket] confirmOrigins 中未找到 requestId=${confirmData.requestId} 的映射，降级允许确认响应`,
          )
          this.confirmManager.handleConfirmResponse(confirmData)
        } else {
          logger.warn(
            `[WebSocket] 确认响应来源不匹配 (requestId=${confirmData.requestId}, ` +
            `originSessionId=${originSessionId}, currentSessionId=${currentSessionId})`,
          )
          this.send(ws, {
            type: 'error',
            data: { message: '确认响应来源不匹配，拒绝处理' },
          })
        }
        break
      }

      // ─── 提示词优化 ───────────────────────────────
      case 'prompt:optimize': {
        const content = obj.content as string | undefined
        if (!content || typeof content !== 'string' || content.trim().length === 0) {
          this.send(ws, { type: 'prompt:optimize', data: { optimized: '' } })
          break
        }
        try {
          const llmClient = this.agentLoopService.getLLMClient()
          if (!llmClient) {
            this.send(ws, { type: 'prompt:optimize', data: { optimized: '' } })
            break
          }
          // 从 agentLoopService 获取当前模型名
          const modelName = this.agentLoopService.getLLMStatus().model
          // 简化方案：直接调用 LLM，不依赖 TemplateGenerator
          const result = await llmClient.call({
            provider: 'openai',
            model: modelName,
            maxTokens: 2048,
            temperature: 0.3,
            systemPrompt: `你是一个提示词优化专家。请根据用户输入的类型，直接生成最优化的结果。

🎨 AI绘画/图像生成类（含画、图、少女、风景、人物、写实、油画等关键词）：
直接输出结构化提示词：1.详细画面描述 2.正向提示词（英文关键词） 3.负向提示词（英文关键词） 4.推荐生成参数

📝 其他类型：直接给出优化后的完整提示词，补充角色、任务、格式等结构性要素。

⚠️ 不要生成指令性文本（如"请生成..."），必须直接给出最终结果。`,
            messages: [{
              role: 'user',
              content: [{ type: 'text', text: content.trim() }],
              timestamp: Date.now(),
            }],
          })
          let optimized = ''
          for (const block of result.message.content) {
            if (block.type === 'text') {
              optimized += block.text
            }
          }
          this.send(ws, { type: 'prompt:optimize', data: { optimized: optimized.trim() || content } })
        } catch (err) {
          logger.warn('WebSocket 提示词优化失败:', err instanceof Error ? err.message : String(err))
          this.send(ws, { type: 'prompt:optimize', data: { optimized: content } })
        }
        break
      }

      default:
        logger.warn(`未知消息类型: ${type}`)
        this.send(ws, {
          type: 'error',
          data: { message: `未知消息类型: ${type}` },
        })
    }
  }

  /**
   * 根据 sessionId 查找对应的 WebSocket 客户端
   *
   * 用于 REST API 路由中将消息路由到正确的 WebSocket 客户端，
   * 避免多客户端时消息发送到错误客户端。
   *
   * @param sessionId - 客户端会话 ID
   * @returns 对应的 WebSocket 实例，未找到时返回 undefined
   */
  getClientBySessionId(sessionId: string): WebSocket | undefined {
    for (const [ws, sid] of this.clientSessions) {
      if (sid === sessionId && ws.readyState === WebSocket.OPEN) {
        return ws
      }
    }
    return undefined
  }

  /**
   * 获取所有活跃的 WebSocket 客户端
   *
   * 用于 REST API 路由中广播消息给所有连接的客户端。
   *
   * @returns 活跃的 WebSocket 客户端数组
   */
  getActiveClients(): WebSocket[] {
    const clients: WebSocket[] = []
    for (const [ws] of this.clientSessions) {
      if (ws.readyState === WebSocket.OPEN) {
        clients.push(ws)
      }
    }
    return clients
  }

  /**
   * 获取进化服务实例
   */
  getEvolutionService(): EvolutionService {
    return this.evolutionService
  }

  /**
   * 获取 AgentLoop 服务实例
   */
  getAgentLoopService(): AgentLoopService {
    return this.agentLoopService
  }

  /**
   * 动态更新 LLM 配置
   *
   * 委托给 AgentLoopService.updateLLMClient()，
   * 供 REST API 调用，支持运行时切换 LLM Provider/ApiKey/BaseURL/Model。
   *
   * @param config - LLM 配置参数
   * @returns 更新后的模型名称
   */
  updateLLMConfig(config: {
    provider: LLMProvider
    apiKey: string
    baseURL?: string
    model?: string
  }): string {
    // 1. 更新 AgentLoopService
    const modelName = this.agentLoopService.updateLLMClient(config)

    // 2. 创建 LLM 客户端并同步到进化/A/B服务
    try {
      const newClient = createLLMClient(config.provider, config.apiKey, config.baseURL)
      if (newClient) {
        this.evolutionService.updateLLMClient(newClient, config.provider, modelName)
        this.abTestService.updateLLMClient(newClient, config.provider, modelName)
      }
    } catch {
      logger.warn('同步 LLM 客户端到进化/A/B服务失败')
    }

    return modelName
  }

  /**
   * 获取当前 LLM 状态信息
   *
   * 委托给 AgentLoopService.getLLMStatus()，
   * 供 REST API 查询当前 LLM 配置状态。
   */
  getLLMStatus(): {
    provider: string
    model: string
    baseURL: string
    apiKey: string | undefined
    isRealLLM: boolean
  } {
    return this.agentLoopService.getLLMStatus()
  }

  /**
   * 获取 A/B 测试服务实例
   */
  getABTestService(): ABTestService {
    return this.abTestService
  }

  /**
   * 向所有连接的客户端广播消息
   */
  broadcast(message: WsMessage): void {
    const data = JSON.stringify(message)
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(data)
        } catch (err) {
          // 客户端断开连接时 ws.send() 可能抛出 ECONNABORTED，静默处理
          logger.debug(`广播发送失败（客户端可能已断开）: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
  }

  /**
   * 通过事件名和数据向所有客户端广播
   *
   * 封装 broadcast()，提供 (event, data) 签名，
   * 供 AgentLoop.setWsBroadcast() 注入使用。
   *
   * @param event - 事件名称（如 'agent-loop:step-start'）
   * @param data - 事件数据
   */
  broadcastToAll(event: string, data: unknown): void {
    this.broadcast({ type: event, data })
  }

  /**
   * 发送消息到指定客户端
   */
  private send(ws: WebSocket, message: WsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(message))
      } catch (err) {
        // 客户端断开连接时 ws.send() 可能抛出 ECONNABORTED，静默处理
        logger.debug(`发送失败（客户端可能已断开）: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  /**
   * 关闭 WebSocket 服务器
   */
  close(): Promise<void> {
    // 停止心跳
    this.stopHeartbeat()

    // P1-5 修复：停止过期连接清理定时器
    this.stopStaleCleanup()

    // 清理 ConfirmManager 的 pending 请求
    this.confirmManager.cleanup()

    // 清理确认来源映射
    this.confirmOrigins.clear()

    // 清理客户端映射
    this.clientSessions.clear()
    this.clientLastPong.clear()
    this.clientRateLimits.clear()

    // 关闭所有客户端连接
    for (const client of this.wss.clients) {
      client.close()
    }
    // 关闭服务器
    return new Promise((resolve, reject) => {
      this.wss.close((error) => {
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      })
    })
  }

  /**
   * 启动心跳定时器
   *
   * 每 30 秒向所有客户端发送 ping，
   * 超过 60 秒无 pong 响应的连接将被关闭。
   */
  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now()
      for (const [ws, lastPong] of this.clientLastPong) {
        if (now - lastPong > HEARTBEAT_TIMEOUT) {
          logger.warn(`心跳超时，关闭连接 (sessionId=${this.clientSessions.get(ws) ?? 'unknown'})`)
          ws.terminate()
          this.clientSessions.delete(ws)
          this.clientLastPong.delete(ws)
          this.clientRateLimits.delete(ws)
        } else if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.ping()
          } catch (pingError) {
            logger.debug(`心跳 ping 发送失败（客户端可能已断开）: ${pingError instanceof Error ? pingError.message : String(pingError)}`)
          }
        }
      }
    }, HEARTBEAT_INTERVAL)
  }

  /**
   * 停止心跳定时器
   */
  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  /**
   * P1-5 修复：启动定期清理过期连接的定时器
   *
   * 异常断连可能导致 WebSocket 对象残留在 Map 中但实际已不可用，
   * 定期扫描 clientLastPong 中超时的条目并清理对应的 Map 映射，
   * 防止内存泄漏。
   */
  private startStaleCleanup(): void {
    // 每 2 分钟执行一次清理（与心跳间隔配合）
    const CLEANUP_INTERVAL = Math.max(HEARTBEAT_INTERVAL * 4, 60_000)
    this.staleCleanupTimer = setInterval(() => {
      const now = Date.now()
      const staleThreshold = HEARTBEAT_TIMEOUT * 2 // 超过 2 倍心跳超时视为过期

      for (const [ws, lastPong] of this.clientLastPong) {
        // 连接已关闭或长时间无 pong 响应
        if (ws.readyState !== WebSocket.OPEN || now - lastPong > staleThreshold) {
          const sessionId = this.clientSessions.get(ws) ?? 'unknown'
          logger.warn(`清理过期 WebSocket 连接 (sessionId=${sessionId}, lastPong=${now - lastPong}ms ago)`)
          // 尝试关闭连接（如果还处于 OPEN 状态）
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.terminate()
            } catch (terminateError) {
              logger.debug(`终止过期连接失败: ${terminateError instanceof Error ? terminateError.message : String(terminateError)}`)
            }
          }
          this.clientSessions.delete(ws)
          this.clientLastPong.delete(ws)
          this.clientRateLimits.delete(ws)
        }
      }

      // 同时清理 clientSessions 中已关闭但未从其他 Map 清理的条目
      for (const [ws] of this.clientSessions) {
        if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          this.clientSessions.delete(ws)
          this.clientLastPong.delete(ws)
          this.clientRateLimits.delete(ws)
        }
      }
    }, CLEANUP_INTERVAL)

    // 确保进程退出时清理定时器
    if (this.staleCleanupTimer.unref) {
      this.staleCleanupTimer.unref()
    }
  }

  /**
   * P1-5 修复：停止过期连接清理定时器
   */
  private stopStaleCleanup(): void {
    if (this.staleCleanupTimer) {
      clearInterval(this.staleCleanupTimer)
      this.staleCleanupTimer = null
    }
  }

  /**
   * 令牌桶速率限制检查
   *
   * 每个连接独立的令牌桶，每秒最多允许 RATE_LIMIT_MESSAGES_PER_SECOND 条消息。
   * 超过速率限制时返回 false，调用方应断开该连接。
   *
   * 算法：
   * 1. 根据上次填充时间计算应补充的令牌数
   * 2. 令牌数不超过桶容量
   * 3. 消费一个令牌，不足则拒绝
   *
   * @param ws - WebSocket 连接
   * @returns 是否通过速率限制
   */
  private checkRateLimit(ws: WebSocket): boolean {
    const state = this.clientRateLimits.get(ws)
    if (!state) return true // 无状态时放行（不应发生）

    const now = Date.now()
    // 计算自上次填充以来经过的秒数
    const elapsedSeconds = (now - state.lastRefillTime) / 1000
    // 补充令牌
    state.tokens = Math.min(
      RATE_LIMIT_BUCKET_CAPACITY,
      state.tokens + elapsedSeconds * RATE_LIMIT_REFILL_RATE,
    )
    state.lastRefillTime = now

    // 尝试消费一个令牌
    if (state.tokens < 1) {
      return false
    }

    state.tokens -= 1
    return true
  }

  /**
   * 注册确认请求来源
   *
   * 当 ConfirmManager 发起确认请求时，记录发起请求的客户端 sessionId，
   * 以确保确认响应只接受来自同一客户端。
   *
   * @param requestId - 确认请求 ID
   * @param ws - 发起请求的 WebSocket 连接
   */
  registerConfirmOrigin(requestId: string, ws: WebSocket): void {
    const sessionId = this.clientSessions.get(ws)
    if (sessionId) {
      this.confirmOrigins.set(requestId, sessionId)
    }
  }

  // ─── V2 事件推送方法 ─────────────────────────────────────

  /**
   * 推送 MCP 服务器状态变更事件
   *
   * @param data - MCP 服务器状态数据
   */
  emitMCPStatus(data: MCPStatusEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.MCP_STATUS,
      data,
    })
  }

  /**
   * 推送 MCP 工具列表更新事件
   *
   * @param data - MCP 工具更新数据
   */
  emitMCPToolsUpdated(data: MCPToolsUpdatedEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.MCP_TOOLS_UPDATED,
      data,
    })
  }

  /**
   * 推送 Hook 执行结果事件
   *
   * @param data - Hook 执行结果数据
   */
  emitHookExecuted(data: HookExecutedEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.HOOK_EXECUTED,
      data,
    })
  }

  /**
   * 推送上下文文件加载完成事件
   *
   * @param data - 上下文加载结果数据
   */
  emitContextLoaded(data: ContextLoadedEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.CONTEXT_LOADED,
      data,
    })
  }

  /**
   * 推送 Checkpoint 写入进度事件
   *
   * @param data - Checkpoint 进度数据
   */
  emitCheckpointProgress(data: CheckpointProgressEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.CHECKPOINT_PROGRESS,
      data,
    })
  }

  /**
   * 推送 Checkpoint 写入完成事件
   *
   * @param data - Checkpoint 完成数据
   */
  emitCheckpointComplete(data: CheckpointCompleteEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.CHECKPOINT_COMPLETE,
      data,
    })
  }

  /**
   * 推送 Checkpoint 写入失败事件
   *
   * @param data - Checkpoint 错误数据
   */
  emitCheckpointError(data: CheckpointErrorEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.CHECKPOINT_ERROR,
      data,
    })
  }
}