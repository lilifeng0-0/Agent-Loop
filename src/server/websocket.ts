/**
 * WebSocket 服务 — 处理实时通信
 *
 * 管理客户端 WebSocket 连接，分发消息到对应的服务层，
 * 并将服务层的推送事件转发给客户端。
 *
 * V2 扩展：支持 MCP/Rules/Hooks/Context/Fork 相关事件的推送。
 * 交互式确认：支持 ConfirmManager 的确认请求/响应通道。
 *
 * P3-6 修复：添加消息处理器注册机制（Map<EventType, Handler>），
 * 新消息类型只需注册处理器，无需修改 handleMessage 的 switch-case。
 *
 * @module server/websocket
 */

import { WebSocketServer, WebSocket } from 'ws'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import type { WsMessage } from './types.js'
import { ChatEvents, EvolveEvents, V2_WS_EVENTS, InteractiveEvents, SandboxEvents } from './types.js'
import type {
  MCPStatusEventData,
  MCPToolsUpdatedEventData,
  HookExecutedEventData,
  ContextLoadedEventData,
  CheckpointProgressEventData,
  CheckpointCompleteEventData,
  CheckpointErrorEventData,
  ChatCompactResultData,
  ChatDoneData,
  SandboxStatusEventData,
} from './types.js'
import { AgentLoopService } from './services/agent-loop-service.js'
import { EvolutionService } from './services/evolution-service.js'
import { ABTestService } from './services/ab-test-service.js'
import { ConfirmManager } from '../engine/confirm-manager.js'
import { validateWsAuth } from './middleware/auth.js'
import type { SkillRegistry } from '../types/skill.js'
import type { ToolRegistry } from '../tools/registry.js'
import type { LLMClient, LLMProvider } from '../engine/llm/types.js'
import { createLLMClient } from '../engine/llm/client-factory.js'
import type { MCPClientManager } from '../mcp/client-manager.js'
import type { EvolutionOrchestrator } from '../evolution/evolution-orchestrator.js'
import type { UserSettingsService } from './services/user-settings.js'

import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'
import { ContextCompactor, type CompactionConfig, type CompactionResult } from '../engine/context-compactor.js'
import { LLMCaller } from '../engine/llm-caller.js'
import { ExecutionLogger } from '../engine/execution-logger.js'
import { inferModelInfo, LLM_DEFAULTS } from '../config/llm.js'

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
      // P2-8 修复：区分 content 缺失/非字符串 和 纯空白字符 两种情况
      // 根因：纯空白字符（空格/制表符/换行符）被 trim() 后变成空字符串，
      // 统一报"需要非空 content"对用户来说不够明确，容易困惑
      if (typeof obj.content !== 'string') {
        return { valid: false, error: 'chat:message 消息需要 content 字段（字符串类型）' }
      }
      if (obj.content.trim().length === 0) {
        return { valid: false, error: '消息内容不能为空白字符（空格、制表符、换行符等），请输入有效内容' }
      }
      // P2-9 根因修复：消息长度限制
      // 此限制是防止极端输入的第一道防线（防止 JSON 解析和内存问题）。
      // 真正的 token 溢出防护在 LLMCaller.call() 中通过 InputTooLargeError 实现，
      // 不再依赖降低此上限来解决超时问题。
      // 100,000 字符约 25,000-50,000 tokens，已足够正常对话使用
      const MAX_CONTENT_LENGTH = 100_000
      if (obj.content.length > MAX_CONTENT_LENGTH) {
        return { valid: false, error: `消息内容过长（${obj.content.length} 字符），限制 ${MAX_CONTENT_LENGTH} 字符。请缩短消息或分多次发送` }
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
      // roleId 可选字段校验
      if (obj.roleId !== undefined && typeof obj.roleId !== 'string') {
        return { valid: false, error: 'chat:message 消息的 roleId 必须是字符串' }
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

    // 上下文压缩请求：需要 sessionId 字段
    case ChatEvents.COMPACT: {
      if (typeof obj.sessionId !== 'string' || obj.sessionId.trim().length === 0) {
        return { valid: false, error: 'chat:compact 消息需要非空 sessionId 字段' }
      }
      if (obj.tailKeepCount !== undefined && (typeof obj.tailKeepCount !== 'number' || obj.tailKeepCount < 0)) {
        return { valid: false, error: 'chat:compact 消息的 tailKeepCount 必须是非负数' }
      }
      break
    }

    // 赞踩反馈：需要 messageId 和 feedbackType 字段
    case 'chat:feedback': {
      if (typeof obj.messageId !== 'string' || obj.messageId.trim().length === 0) {
        return { valid: false, error: 'chat:feedback 消息需要非空 messageId 字段' }
      }
      if (obj.feedbackType !== null && obj.feedbackType !== 'user-positive' && obj.feedbackType !== 'user-negative') {
        return { valid: false, error: 'chat:feedback 消息的 feedbackType 必须是 user-positive、user-negative 或 null' }
      }
      break
    }

    // 撤销：需要 targetRound 和 removedMessageIds 字段
    case 'chat:undo': {
      if (typeof obj.targetRound !== 'number' || obj.targetRound < 1) {
        return { valid: false, error: 'chat:undo 消息需要 targetRound >= 1' }
      }
      if (!Array.isArray(obj.removedMessageIds) || obj.removedMessageIds.length === 0) {
        return { valid: false, error: 'chat:undo 消息需要非空的 removedMessageIds 数组' }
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
  /** 用户设置服务（依赖注入，用于检查开关状态） */
  userSettingsService?: UserSettingsService
  /** 默认权限模式（P0 修复：默认 'strict'） */
  defaultPermissionMode?: 'strict' | 'default' | 'auto'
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
  /** 正在执行压缩的 session 集合（防止同一 session 并发压缩） */
  private compactingSessions: Set<string> = new Set()
  /** 用户设置服务（用于读取缓存模式等开关状态） */
  private userSettingsService?: UserSettingsService

  /** P3-6 修复：自定义消息处理器注册表（eventType → handler） */
  private messageHandlers: Map<string, (ws: WebSocket, data: Record<string, unknown>) => Promise<void> | void> = new Map()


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
    this.userSettingsService = config.userSettingsService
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
      // 注入用户设置服务，用于检查开关状态
      userSettingsService: config.userSettingsService,
      // P0 修复：默认权限模式，从配置传入
      defaultPermissionMode: config.defaultPermissionMode,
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
    // P1-3 修复：Skill 注销/注册逻辑已内聚到 McpSkillAdapter.initialize()，
    // 此处仅保留 WebSocket 广播逻辑
    if (config.mcpClientManager) {
      const originalOnStatusChange = config.mcpClientManager.managerConfig.onStatusChange

      // 设置新的状态变更回调
      config.mcpClientManager.setOnStatusChange((info: import('../mcp/types.js').MCPServerInfo) => {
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
   * P1 修复：统一清理客户端相关的所有映射
   *
   * 在 close/error 事件中统一调用，避免三个 Map 分别清理导致竞态。
   * 同时清理 confirmOrigins 中该客户端发起的确认请求映射，
   * 防止断开客户端的确认请求残留在内存中。
   *
   * @param ws - 需要清理的 WebSocket 连接
   */
  private removeClient(ws: WebSocket): void {
    const sessionId = this.clientSessions.get(ws)

    // 清理三个 Map
    this.clientSessions.delete(ws)
    this.clientLastPong.delete(ws)
    this.clientRateLimits.delete(ws)

    // 清理 confirmOrigins 中该客户端发起的确认请求
    if (sessionId) {
      for (const [requestId, originSessionId] of this.confirmOrigins) {
        if (originSessionId === sessionId) {
          this.confirmOrigins.delete(requestId)
        }
      }

      // 停止该 session 的 AgentLoop
      this.agentLoopService.stop(sessionId)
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

    // BUG-005 修复：发送 chat:ready 事件，让前端知道连接已就绪可以发送消息
    // 根因：首次连接时前端不知道服务端是否准备好处理聊天请求，
    // 导致在连接未完全就绪时发送消息，增加响应延迟感知
    this.send(ws, {
      type: ChatEvents.READY,
      data: { sessionId, message: '聊天服务已就绪' },
    })

    // 监听消息
    ws.on('message', (raw) => {
      // ─── 速率限制检查 ───
      if (!this.checkRateLimit(ws)) {
        logger.warn(`速率限制触发，断开连接 (sessionId=${sessionId})`)
        ws.close(1008, '速率限制：消息发送过于频繁')
        return
      }

      let message: WsMessage
      try {
        message = JSON.parse(raw.toString()) as WsMessage
      } catch (error) {
        logger.error('消息解析失败:', error)
        this.send(ws, {
          type: 'error',
          data: { message: '消息格式错误，需要 JSON 格式' },
        })
        return
      }

      // P0 修复：handleMessage 是 async 方法，必须捕获其 Promise 拒绝
      // 根因：原代码直接调用 this.handleMessage() 未 await，async 函数内的异常
      // 会变成 unhandledRejection，在 Node.js v15+ 中默认导致进程退出
      this.handleMessage(ws, message).catch((error: unknown) => {
        logger.error(
          `WebSocket 消息处理未捕获异常 (sessionId=${sessionId}, type=${message.type}):`,
          error instanceof Error ? error.message : String(error),
        )
        // 向客户端发送错误通知（如果连接仍然可用）
        this.send(ws, {
          type: 'error',
          data: {
            message: `消息处理失败: ${error instanceof Error ? error.message : '未知错误'}`,
          },
        })
        // 如果是 chat:message 处理失败，发送 chat:done 防止前端无限等待
        if (message.type === ChatEvents.MESSAGE) {
          this.send(ws, {
            type: ChatEvents.DONE,
            data: {
              sessionId,
              fullContent: '',
              iterations: 0,
              completed: false,
            } satisfies ChatDoneData,
          })
        }
      })
    })

    // 监听 pong（心跳响应）
    ws.on('pong', () => {
      this.clientLastPong.set(ws, Date.now())
    })

    // 监听断开
    ws.on('close', () => {
      logger.info(`客户端断开连接 (sessionId=${sessionId})`)
      // P1 修复：使用统一清理方法，避免 Map 竞态和 confirmOrigins 泄漏
      this.removeClient(ws)
    })

    // 监听错误
    ws.on('error', (error) => {
      logger.error(`连接错误 (sessionId=${sessionId}):`, error)
      // P1 修复：使用统一清理方法，避免 Map 竞态和 confirmOrigins 泄漏
      this.removeClient(ws)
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
      // P0 修复（D91）：当 chat:message 校验失败时，发送 chat:done 事件通知前端会话结束
      // 根因：前端等待 chat:done 事件来判断会话是否结束，校验失败后未发送此事件导致前端一直等待
      if (type === ChatEvents.MESSAGE) {
        const sessionId = this.clientSessions.get(ws)
        this.send(ws, {
          type: ChatEvents.DONE,
          data: {
            sessionId: sessionId ?? '',
            fullContent: '',
            iterations: 0,
            completed: false,
          } satisfies ChatDoneData,
        })
      }
      return
    }

    // 校验通过后安全地使用 data
    const obj = data as Record<string, unknown>

    switch (type) {
      // ─── Chat 相关 ─────────────────────────────────
      case ChatEvents.MESSAGE: {
        // BUG-005 修复：收到消息后立即发送 chat:ack 确认
        // 根因：首次请求可能因 LLM 冷启动导致长时间等待，前端无反馈不知道请求是否已被接收
        // chat:ack 让前端知道消息已到达服务端，正在处理中
        const ackSessionId = this.clientSessions.get(ws)
        this.send(ws, {
          type: ChatEvents.ACK,
          data: { sessionId: ackSessionId ?? '', timestamp: Date.now() },
        })

        // sessionId 宽容处理：始终使用连接绑定的 sessionId
        // 即使客户端传入的 sessionId 不匹配，也仅记录警告而非拒绝处理
        // 根因：客户端可能发送过期的 sessionId（如页面刷新后重连），拒绝会导致用户无法对话
        const clientSessionId = obj.sessionId as string | undefined
        const wsSessionId = this.clientSessions.get(ws)
        const permissionMode = obj.permissionMode as string | undefined
        const roleId = obj.roleId as string | undefined

        // 校验并记录不匹配警告（不再拒绝）
        this.validateSessionOwnership(ws, clientSessionId)

        const chatData = { 
          content: obj.content as string, 
          sessionId: wsSessionId!,
          permissionMode: permissionMode as 'strict' | 'default' | 'auto' | 'bypassPermissions' | undefined,
          roleId,
        }
        await this.agentLoopService.run(chatData.content, ws, chatData.sessionId, chatData.permissionMode, chatData.roleId)
        break
      }

      // ─── Chat 会话删除 ─────────────────────────────
      case 'chat:session_delete': {
        const deleteSessionId = obj.sessionId as string | undefined
        // sessionId 宽容处理：校验并记录不匹配警告，使用连接绑定的 sessionId
        this.validateSessionOwnership(ws, deleteSessionId)
        const wsDeleteSessionId = this.clientSessions.get(ws)
        if (wsDeleteSessionId) {
          this.agentLoopService.stop(wsDeleteSessionId)
        }
        break
      }

      // ─── Chat 上下文压缩 ─────────────────────────────
      case ChatEvents.COMPACT: {
        const compactSessionId = obj.sessionId as string
        // sessionId 宽容处理：始终使用连接绑定的 sessionId
        this.validateSessionOwnership(ws, compactSessionId)
        const wsCompactSessionId = this.clientSessions.get(ws)!
        const tailKeepCount = obj.tailKeepCount as number | undefined
        const keepCount = tailKeepCount ?? 20

        // 并发安全：同一 session 不允许同时执行两次压缩
        if (this.compactingSessions.has(wsCompactSessionId)) {
          this.send(ws, {
            type: ChatEvents.COMPACT_RESULT,
            data: {
              batchId: '',
              summary: '',
              compactedCount: 0,
              tokensBefore: 0,
              tokensAfter: 0,
              skipped: true,
              skipReason: '该会话正在执行压缩，请稍后再试',
            } satisfies ChatCompactResultData,
          })
          break
        }

        this.compactingSessions.add(wsCompactSessionId)
        try {
          // 1. 获取该 session 的当前消息列表
          const messages = this.agentLoopService.getSessionMessages(wsCompactSessionId)

          if (!messages || messages.length === 0) {
            this.send(ws, {
              type: ChatEvents.COMPACT_RESULT,
              data: {
                batchId: '',
                summary: '',
                compactedCount: 0,
                tokensBefore: 0,
                tokensAfter: 0,
                skipped: true,
                skipReason: '无消息可压缩',
              } satisfies ChatCompactResultData,
            })
            break
          }

          // 2. 获取 LLM 客户端（压缩需要 LLM 生成摘要）
          const llmClient = this.agentLoopService.getLLMClient()
          if (!llmClient) {
            this.send(ws, {
              type: ChatEvents.COMPACT_RESULT,
              data: {
                batchId: '',
                summary: '',
                compactedCount: 0,
                tokensBefore: 0,
                tokensAfter: 0,
                skipped: true,
                skipReason: 'LLM 未配置，无法执行上下文压缩',
              } satisfies ChatCompactResultData,
            })
            break
          }

          // 3. 创建 ContextCompactor 实例
          const modelInfo = inferModelInfo(this.agentLoopService.getLLMStatus().model)
          const maxTokens = modelInfo.maxContextTokens ?? 128000
          const compactionConfig: CompactionConfig = {
            triggerThreshold: Math.floor(maxTokens * 0.5), // 前端主动触发时降低阈值（0.5 vs 默认 0.8）
            tailTurns: keepCount,
            compactionPrompt: `请对以下对话历史生成简洁的摘要，保留关键信息供后续对话使用。

摘要应包含以下部分：
1. **目标** — 用户试图完成什么
2. **关键指令** — 用户给出的重要指示
3. **已发现** — 对话中发现的重要信息
4. **已完成** — 已完成的工作和仍在进行的工作
5. **相关文件** — 涉及的文件和目录

请用简洁的中文总结，保留所有关键细节。`,
            // Cache-First: 从用户设置读取缓存模式，aggressive 模式下启用延迟压缩
            cacheMode: this.userSettingsService?.getSettings().cache.mode ?? 'balanced',
          }

          // 创建 LLMCaller（ContextCompactor 依赖）
          const executionLogger = new ExecutionLogger({ enablePersistence: false })
          const llmCaller = new LLMCaller(llmClient, {
            modelConfig: {
              model: this.agentLoopService.getLLMStatus().model,
              maxTokens: LLM_DEFAULTS.COMPACTION.maxTokens,
            },
            stream: false,
            circuitBreaker: appConfig.circuitBreaker,
          }, executionLogger)

          const compactor = new ContextCompactor(compactionConfig, llmCaller, llmClient)

          // 4. 执行压缩
          const result: CompactionResult = await compactor.compact(messages)

          // 5. 更新 session 的消息列表
          this.agentLoopService.updateSessionMessages(wsCompactSessionId, result.messages)

          // 6. 返回压缩结果
          const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          this.send(ws, {
            type: ChatEvents.COMPACT_RESULT,
            data: {
              batchId,
              summary: result.summary,
              compactedCount: result.compactedCount,
              tokensBefore: result.tokensBefore,
              tokensAfter: result.tokensAfter,
              skipped: false,
            } satisfies ChatCompactResultData,
          })
        } catch (error) {
          logger.error(`上下文压缩失败 (sessionId=${wsCompactSessionId}):`, error)
          this.send(ws, {
            type: ChatEvents.COMPACT_RESULT,
            data: {
              batchId: '',
              summary: '',
              compactedCount: 0,
              tokensBefore: 0,
              tokensAfter: 0,
              skipped: true,
              skipReason: `压缩失败: ${error instanceof Error ? error.message : String(error)}`,
            } satisfies ChatCompactResultData,
          })
        } finally {
          this.compactingSessions.delete(wsCompactSessionId)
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
        const abTestData = { skillId: obj.skillId as string, metrics: obj.metrics as import('../ab-test/types.js').MetricType[] | undefined }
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

      // ─── 赞踩反馈 ───────────────────────────────
      case 'chat:feedback': {
        const feedbackSessionId = obj.sessionId as string | undefined
        // sessionId 宽容处理：校验并记录不匹配警告，使用连接绑定的 sessionId
        this.validateSessionOwnership(ws, feedbackSessionId)
        const wsFeedbackSessionId = this.clientSessions.get(ws)
        const messageId = obj.messageId as string
        const feedbackType = obj.feedbackType as 'user-positive' | 'user-negative' | null
        const currentNodeId = obj.currentNodeId as string | undefined

        // 获取 FeedbackCollector 并添加用户反馈
        if (feedbackType !== null && wsFeedbackSessionId) {
          try {
            const collector = this.agentLoopService.getFeedbackCollector(wsFeedbackSessionId)
            if (collector) {
              const feedbackParams: {
                feedbackType: 'user-positive' | 'user-negative'
                sessionId: string
                messageId: string
                currentNodeId?: string
              } = {
                feedbackType,
                sessionId: wsFeedbackSessionId,
                messageId,
              }
              if (currentNodeId) {
                feedbackParams.currentNodeId = currentNodeId
              }
              collector.addUserFeedback(feedbackParams)
            }
          } catch (err) {
            logger.warn('处理用户反馈失败:', err instanceof Error ? err.message : String(err))
          }
        }

        // 发送确认
        this.send(ws, {
          type: 'chat:feedback_ack',
          data: { messageId, feedbackType, success: true },
        })
        break
      }

      // ─── 撤销 ───────────────────────────────
      case 'chat:undo': {
        const undoSessionId = obj.sessionId as string
        // sessionId 宽容处理：校验并记录不匹配警告，使用连接绑定的 sessionId
        this.validateSessionOwnership(ws, undoSessionId)
        const wsUndoSessionId = this.clientSessions.get(ws)!
        const undoTargetRound = obj.targetRound as number

        // 更新后端会话消息列表
        // 基于 targetRound 在后端重新计算轮次边界，按轮次截断
        // 与前端 computeRoundIndices 逻辑一致：
        //   用户消息从 roundIndex=1 开始递增，assistant 消息跟随前一条用户消息的 roundIndex
        try {
          const currentMessages = this.agentLoopService.getSessionMessages(wsUndoSessionId)
          if (currentMessages && currentMessages.length > 0) {
            // 计算每条消息的 roundIndex
            let roundCounter = 0
            const messagesWithRounds = currentMessages.map((msg) => {
              if (msg.role === 'user') {
                roundCounter++
                return { msg, roundIndex: roundCounter }
              }
              // assistant / system 消息跟随前一条用户消息的 roundIndex
              return { msg, roundIndex: roundCounter }
            })

            // 移除所有 roundIndex >= targetRound 的消息
            const remainingMessages = messagesWithRounds
              .filter((entry) => entry.roundIndex < undoTargetRound)
              .map((entry) => entry.msg)

            this.agentLoopService.updateSessionMessages(wsUndoSessionId, remainingMessages)
          }
        } catch (err) {
          logger.warn('处理撤销操作失败:', err instanceof Error ? err.message : String(err))
        }

        // 发送确认
        this.send(ws, {
          type: 'chat:undo_ack',
          data: { sessionId: wsUndoSessionId, targetRound: undoTargetRound, success: true },
        })
        break
      }

      // ─── 沙箱状态查询 ───────────────────────────────
      case SandboxEvents.STATUS: {
        // 客户端请求沙箱状态时，返回当前状态
        // 实际状态由 SandboxManager 驱动，此处仅做事件中转
        // 沙箱状态变更通过 emitSandboxStatus 主动推送
        logger.debug('收到沙箱状态查询请求')
        break
      }

      default: {
        // P3-6 修复：优先查找自定义消息处理器
        const handler = this.messageHandlers.get(type)
        if (handler) {
          try {
            await handler(ws, obj)
          } catch (err) {
            logger.warn(`自定义消息处理器执行失败 (type=${type}):`, err instanceof Error ? err.message : String(err))
            this.send(ws, {
              type: 'error',
              data: { message: `消息处理器执行失败: ${err instanceof Error ? err.message : String(err)}` },
            })
          }
        } else {
          logger.warn(`未知消息类型: ${type}`)
          this.send(ws, {
            type: 'error',
            data: { message: `未知消息类型: ${type}` },
          })
        }
      }
    }
  }

  /**
   * P3-6 修复：注册自定义消息处理器
   *
   * 新消息类型只需注册处理器，无需修改 handleMessage 的 switch-case。
   * 如果 eventType 已存在注册处理器，会覆盖旧处理器并记录警告。
   *
   * @param eventType - 消息类型（如 'custom:action'）
   * @param handler - 消息处理函数，接收 WebSocket 和 data 对象
   */
  registerMessageHandler(eventType: string, handler: (ws: WebSocket, data: Record<string, unknown>) => Promise<void> | void): void {
    if (this.messageHandlers.has(eventType)) {
      logger.warn(`消息处理器已存在，将被覆盖: ${eventType}`)
    }
    this.messageHandlers.set(eventType, handler)
    logger.info(`已注册消息处理器: ${eventType}`)
  }

  /**
   * P3-6 修复：注销自定义消息处理器
   *
   * @param eventType - 要注销的消息类型
   * @returns 是否成功注销（true 表示之前存在该处理器）
   */
  unregisterMessageHandler(eventType: string): boolean {
    const removed = this.messageHandlers.delete(eventType)
    if (removed) {
      logger.info(`已注销消息处理器: ${eventType}`)
    }
    return removed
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
   * BUG-005 修复：LLM 连接预热
   *
   * 委托给 AgentLoopService.warmup()，
   * 在服务启动时调用，预热 LLM 连接以减少首次请求延迟。
   *
   * @returns 预热是否成功
   */
  async warmupLLM(): Promise<boolean> {
    return this.agentLoopService.warmup()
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
   * P1 修复：事务式更新 — 先验证所有配置，再一次性更新所有服务。
   * 如果任一服务更新失败，回滚所有已更新的服务，确保三个服务的 LLM 客户端一致。
   *
   * @param config - LLM 配置参数
   * @returns 更新后的模型名称
   * @throws LLM 客户端创建失败时抛出错误
   */
  updateLLMConfig(config: {
    provider: LLMProvider
    apiKey: string
    baseURL?: string
    model?: string
  }): string {
    // 1. 先验证：尝试创建新的 LLM 客户端，失败则提前报错
    const newClient = createLLMClient(config.provider, config.apiKey, config.baseURL)
    if (!newClient) {
      throw new Error(`无法创建 LLM 客户端 (provider=${config.provider})`)
    }

    // 2. 保存旧配置用于回滚
    const oldStatus = this.agentLoopService.getLLMStatus()
    let agentLoopUpdated = false
    let evolutionUpdated = false

    // 3. 更新 AgentLoopService
    let modelName: string
    try {
      modelName = this.agentLoopService.updateLLMClient(config)
      agentLoopUpdated = true
    } catch (error) {
      logger.error('更新 AgentLoopService LLM 客户端失败:', error)
      throw error
    }

    // 4. 同步到进化/A/B服务（事务式：任一失败则回滚）
    try {
      this.evolutionService.updateLLMClient(newClient, config.provider, modelName)
      evolutionUpdated = true
    } catch (error) {
      logger.error('同步 LLM 客户端到进化服务失败:', error)
      // 回滚 AgentLoopService
      if (agentLoopUpdated) {
        try {
          this.agentLoopService.updateLLMClient({
            provider: oldStatus.provider as LLMProvider,
            apiKey: oldStatus.apiKey ?? '',
            baseURL: oldStatus.baseURL,
            model: oldStatus.model,
          })
        } catch (rollbackError) {
          logger.error('回滚 AgentLoopService LLM 客户端失败:', rollbackError)
        }
      }
      throw error
    }

    try {
      this.abTestService.updateLLMClient(newClient, config.provider, modelName)
    } catch (error) {
      logger.error('同步 LLM 客户端到 A/B 测试服务失败:', error)
      // 回滚进化服务
      if (evolutionUpdated) {
        try {
          const oldClient = createLLMClient(
            oldStatus.provider as LLMProvider,
            oldStatus.apiKey ?? '',
            oldStatus.baseURL,
          )
          if (oldClient) {
            this.evolutionService.updateLLMClient(oldClient, oldStatus.provider as LLMProvider, oldStatus.model)
          }
        } catch (rollbackError) {
          logger.error('回滚进化服务 LLM 客户端失败:', rollbackError)
        }
      }
      // 回滚 AgentLoopService
      if (agentLoopUpdated) {
        try {
          this.agentLoopService.updateLLMClient({
            provider: oldStatus.provider as LLMProvider,
            apiKey: oldStatus.apiKey ?? '',
            baseURL: oldStatus.baseURL,
            model: oldStatus.model,
          })
        } catch (rollbackError) {
          logger.error('回滚 AgentLoopService LLM 客户端失败:', rollbackError)
        }
      }
      throw error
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
    this.compactingSessions.clear()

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
          // P1 修复：使用统一清理方法
          this.removeClient(ws)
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
          // P1 修复：使用统一清理方法
          this.removeClient(ws)
        }
      }

      // 同时清理 clientSessions 中已关闭但未从其他 Map 清理的条目
      for (const [ws] of this.clientSessions) {
        if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          // P1 修复：使用统一清理方法
          this.removeClient(ws)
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
   * P1-4 修复 + sessionId 宽容处理：校验客户端传入的 sessionId
   *
   * 原逻辑：sessionId 不匹配时返回 false，导致客户端收到错误。
   * 修复后：sessionId 不匹配时自动使用连接绑定的 sessionId，仅记录警告。
   * 根因：客户端可能发送过期的 sessionId（如页面刷新后 WebSocket 重连），
   * 此时拒绝处理会导致用户无法继续对话，而使用连接绑定的 sessionId 是安全的，
   * 因为 WebSocket 连接本身已经通过了认证。
   *
   * @param ws - WebSocket 连接
   * @param clientSessionId - 客户端传入的 sessionId
   * @returns 校验是否通过（始终通过，但会记录不匹配警告）
   */
  private validateSessionOwnership(ws: WebSocket, clientSessionId: string | undefined): boolean {
    if (!clientSessionId) return true // 未提供 sessionId 时放行（使用连接绑定的 sessionId）
    const wsSessionId = this.clientSessions.get(ws)
    if (clientSessionId !== wsSessionId) {
      logger.warn(
        `sessionId 不匹配，自动使用连接绑定的 sessionId (wsSessionId=${wsSessionId}, clientSessionId=${clientSessionId})`,
      )
      // 不再拒绝，仅记录警告；调用方会使用连接绑定的 wsSessionId
    }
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

  /**
   * 推送沙箱状态变更事件
   *
   * @param data - 沙箱状态变更数据
   */
  emitSandboxStatus(data: SandboxStatusEventData): void {
    this.broadcast({
      type: V2_WS_EVENTS.SANDBOX_STATUS,
      data,
    })
  }
}