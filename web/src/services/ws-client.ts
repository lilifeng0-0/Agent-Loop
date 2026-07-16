/**
 * WebSocket 客户端服务
 *
 * 管理与后端的 WebSocket 连接，提供：
 * - 自动重连机制
 * - 消息发送/接收
 * - 事件监听器
 * - 优雅降级（后端未启动时不崩溃）
 *
 * @module services/ws-client
 */

import type { WsMessage } from '../types/evolution'
import type { CompressionResult, TopicSplitResult } from '../types'
import { WS_URL } from '../config/env'
import { performanceMonitor } from './performance-monitor'

/** 管道配置响应类型 */
export interface PipelineConfigResponse {

  pipelineOrder: string[]
  skillConfigs: Record<string, Record<string, unknown>>
  disabledSkills: string[]
}

/** 沙箱实例状态类型 */
export type SandboxInstanceStatus = 'booting' | 'ready' | 'busy' | 'error' | 'destroyed' | 'none'

/** 沙箱状态响应类型 */
export interface SandboxStatusResponse {
  status: SandboxInstanceStatus
  instanceId: string | null
  uptime: number
  commandCount: number
  memoryUsage: number
}

/** 沙箱状态变更事件数据 */
export interface SandboxStatusEvent {
  status: SandboxInstanceStatus
  instanceId: string | null
  uptime: number
  commandCount: number
  memoryUsage: number
  timestamp: string
}

/** 沙箱命令执行结果 */
export interface SandboxExecuteResponse {
  stdout: string
  stderr: string
  exitCode: number
  duration: number
}

/** 沙箱文件同步结果 */
export interface SandboxSyncResponse {
  direction: 'host-to-sandbox' | 'sandbox-to-host'
  totalFiles: number
  syncedFiles: number
  skippedFiles: number
  failedFiles: number
  conflictedFiles: number
  duration: number
}

/**
 * 安全解析 fetch 响应为 JSON
 *
 * 检查 res.ok 和 Content-Type，对非 JSON 响应或后端不可达
 * 提供友好的错误消息，避免 "Unexpected end of JSON input" 异常。
 *
 * @param res - fetch Response 对象
 * @param endpoint - API 端点路径，用于错误消息
 * @returns 解析后的 JSON 数据
 * @throws 包含友好消息的 Error
 */
async function safeJsonParse<T>(res: Response, endpoint: string): Promise<T> {
  // 检查 HTTP 状态码
  if (!res.ok) {
    // 尝试读取响应体以获取更多错误信息
    let detail = ''
    try {
      const contentType = res.headers.get('content-type') ?? ''
      if (contentType.includes('application/json')) {
        const errBody = await res.json() as { error?: string; message?: string }
        detail = errBody.error ?? errBody.message ?? ''
      } else {
        const text = await res.text()
        // 截取前 200 字符，避免过长的 HTML 错误页
        detail = text.slice(0, 200)
      }
    } catch {
      // 响应体读取失败，忽略
    }
    const suffix = detail ? `: ${detail}` : ''
    // 区分常见状态码
    if (res.status === 404) {
      throw new Error(`后端服务未启动或路由不存在 (${endpoint})，请检查后端服务是否已启动${suffix}`)
    }
    throw new Error(`请求失败 (${res.status} ${endpoint})${suffix}`)
  }

  // 检查 Content-Type 是否为 JSON
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    // 非 JSON 响应（可能是 HTML 错误页或空响应）
    throw new Error(`后端服务未启动或返回了非 JSON 响应 (${endpoint})，请检查后端服务是否已启动`)
  }

  // 安全解析 JSON
  try {
    return await res.json() as T
  } catch {
    throw new Error(`后端返回了无效的 JSON 响应 (${endpoint})，请检查后端服务是否正常运行`)
  }
}

/** 事件监听器类型 */
type EventListener = (data: unknown) => void

/** 重连回调类型：在 WebSocket 重连成功后需要重新注册的回调 */
type ReconnectCallback = () => void

/** WebSocket 客户端配置 */
interface WsClientConfig {
  /** WebSocket 服务器地址 */
  url?: string
  /** 自动重连间隔（毫秒） */
  reconnectInterval?: number
  /** 最大重连次数 */
  maxReconnectAttempts?: number
}

/**
 * WebSocket 客户端
 *
 * 单例模式，全局共享一个 WebSocket 连接。
 * 支持事件监听、自动重连和优雅降级。
 */
/** 待确认消息（P2-40: 断连期间消息缓冲 + 重连后重传） */
interface PendingMessage {
  /** 消息 ID（用于确认匹配） */
  id: string
  /** 消息类型 */
  type: string
  /** 消息数据 */
  data: unknown
  /** 发送时间戳 */
  timestamp: number
  /** 重试次数 */
  retryCount: number
}

class WsClient {
  /** WebSocket 实例 */
  private ws: WebSocket | null = null
  /** 服务器地址 */
  private url: string
  /** 自动重连间隔 */
  private reconnectInterval: number
  /** 最大重连次数 */
  private maxReconnectAttempts: number
  /** 当前重连次数 */
  private reconnectAttempts = 0
  /** 重连定时器 */
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  /** 事件监听器映射 */
  private listeners: Map<string, Set<EventListener>> = new Map()
  /** 是否已主动关闭 */
  private intentionalClose = false
  /** 是否为首次连接（首次连接失败时降低日志级别） */
  private isFirstConnect = true
  /** 连接状态 */
  private _connected = false
  /** 重连后需要重新注册的回调列表 */
  private reconnectCallbacks: ReconnectCallback[] = []

  // P2-40: 消息队列 + 重传机制
  /** 待确认消息队列（断连期间缓冲 + 重连后重传） */
  private pendingQueue: PendingMessage[] = []
  /** 消息队列最大容量（防止内存泄漏） */
  private readonly MAX_PENDING_QUEUE_SIZE = 200
  /** 消息最大重试次数 */
  private readonly MAX_MESSAGE_RETRIES = 3
  /** 消息过期时间（毫秒，超过此时间的待确认消息不再重传） */
  private readonly MESSAGE_EXPIRY_MS = 60_000

  constructor(config: WsClientConfig = {}) {
    this.url = config.url ?? WS_URL
    this.reconnectInterval = config.reconnectInterval ?? 1000
    this.maxReconnectAttempts = config.maxReconnectAttempts ?? 10
  }

  /** 是否已连接 */
  get connected(): boolean {
    return this._connected
  }

  /**
   * 建立 WebSocket 连接
   */
  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return
    }

    this.intentionalClose = false

    try {
      this.ws = new WebSocket(this.url)

      this.ws.onopen = () => {
        const isReconnect = this.reconnectAttempts > 0
        this.isFirstConnect = false  // 标记首次连接已完成
        console.info(isReconnect ? '[WsClient] 重连成功' : '[WsClient] 连接成功')
        this._connected = true
        this.reconnectAttempts = 0
        this.emit('connected', { connected: true })
        // 重连成功时触发 reconnected 事件，供 store 重置状态
        if (isReconnect) {
          this.emit('reconnected', { connected: true })
          // P0 修复：重连后重新注册所有 reconnectCallbacks
          // 确保 flowEngine 等模块的事件监听器在重连后恢复
          for (const callback of this.reconnectCallbacks) {
            try {
              callback()
            } catch (error) {
              console.error('[WsClient] 重连回调执行失败:', error)
            }
          }
          // P2-40 修复：重连后重传未确认消息
          this.flushPendingQueue()
        }
      }

      this.ws.onmessage = (event) => {
        performanceMonitor.startMeasure('ws:message-process')
        try {
          const message = JSON.parse(event.data as string) as WsMessage
          this.emit(message.type, message.data)
          // 同时触发通用 message 事件
          this.emit('message', message)
        } catch (error) {
          console.warn('[WsClient] 消息解析失败:', error)
        } finally {
          performanceMonitor.endMeasure('ws:message-process')
        }
      }

      this.ws.onclose = () => {
        if (this.isFirstConnect) {
          console.debug('[WsClient] 首次连接关闭，等待后端就绪后重连')
        } else {
          console.info('[WsClient] 连接关闭')
        }
        this._connected = false
        this.emit('disconnected', { connected: false })

        // 自动重连
        if (!this.intentionalClose) {
          this.scheduleReconnect()
        }
      }

      this.ws.onerror = (error) => {
        if (this.isFirstConnect) {
          console.debug('[WsClient] 首次连接失败，等待后端就绪后重连')
        } else {
          console.warn('[WsClient] 连接错误:', error)
        }
        this._connected = false
      }
    } catch (error) {
      console.warn('[WsClient] 连接失败:', error)
      this._connected = false
      this.scheduleReconnect()
    }
  }

  /**
   * 断开连接
   */
  disconnect(): void {
    this.intentionalClose = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
    this._connected = false
    // 断开连接时移除所有事件监听器，防止内存泄漏
    this.removeAllListeners()
    // 断开连接时清理重连回调
    this.clearReconnectCallbacks()
    // P2-40: 主动断开时清空待确认消息队列
    this.pendingQueue = []
  }

  /**
   * 发送消息
   *
   * P2-40 修复：断连期间消息缓冲 + 重连后重传
   * - 已连接时：直接发送，同时加入待确认队列
   * - 未连接时：加入待确认队列，重连后自动重传
   * - 超过队列容量时丢弃最旧消息
   *
   * @param type - 消息类型
   * @param data - 消息数据
   */
  send(type: string, data: unknown): void {
    const messageId = crypto.randomUUID()
    const pending: PendingMessage = {
      id: messageId,
      type,
      data,
      timestamp: Date.now(),
      retryCount: 0,
    }

    // 加入待确认队列
    this.enqueuePending(pending)

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      // 未连接：消息已在队列中，重连后会自动重传
      console.warn(`[WsClient] 未连接，消息已缓冲 (${type})，队列长度: ${this.pendingQueue.length}`)
      return
    }

    // 已连接：直接发送
    const message: WsMessage = { type, data }
    try {
      this.ws.send(JSON.stringify(message))
    } catch (error) {
      console.warn(`[WsClient] 消息发送失败，将在重连后重传 (${type}):`, error)
    }
  }

  /**
   * 将消息加入待确认队列
   *
   * 超过队列容量时丢弃最旧消息，防止内存泄漏。
   */
  private enqueuePending(pending: PendingMessage): void {
    // 超过容量时丢弃最旧消息
    if (this.pendingQueue.length >= this.MAX_PENDING_QUEUE_SIZE) {
      const dropped = this.pendingQueue.shift()
      console.warn(`[WsClient] 消息队列已满，丢弃最旧消息: ${dropped?.type}`)
    }
    this.pendingQueue.push(pending)
  }

  /**
   * 重连后重传未确认消息
   *
   * P2-40 修复：重连成功后，将队列中的待确认消息重新发送。
   * 过期消息（超过 MESSAGE_EXPIRY_MS）不再重传。
   */
  private flushPendingQueue(): void {
    if (this.pendingQueue.length === 0) return

    const now = Date.now()
    const remaining: PendingMessage[] = []

    for (const pending of this.pendingQueue) {
      // 过期消息不再重传
      if (now - pending.timestamp > this.MESSAGE_EXPIRY_MS) {
        console.warn(`[WsClient] 丢弃过期消息: ${pending.type} (${Math.round((now - pending.timestamp) / 1000)}s ago)`)
        continue
      }

      // 超过最大重试次数不再重传
      if (pending.retryCount >= this.MAX_MESSAGE_RETRIES) {
        console.warn(`[WsClient] 消息重试次数耗尽，丢弃: ${pending.type}`)
        continue
      }

      // 尝试重传
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const message: WsMessage = { type: pending.type, data: pending.data }
        try {
          this.ws.send(JSON.stringify(message))
          pending.retryCount++
          remaining.push(pending)
        } catch (error) {
          console.warn(`[WsClient] 重传消息失败: ${pending.type}`, error)
          pending.retryCount++
          if (pending.retryCount < this.MAX_MESSAGE_RETRIES) {
            remaining.push(pending)
          }
        }
      } else {
        // 连接又断了，保留在队列中
        remaining.push(pending)
      }
    }

    this.pendingQueue = remaining
    if (remaining.length > 0) {
      console.info(`[WsClient] 重传完成，剩余待确认消息: ${remaining.length}`)
    }
  }

  /**
   * 注册事件监听器
   *
   * @param event - 事件类型
   * @param listener - 监听器函数
   * @returns 取消监听函数
   */
  on(event: string, listener: EventListener): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set())
    }
    this.listeners.get(event)!.add(listener)

    // 返回取消监听函数
    return () => {
      this.listeners.get(event)?.delete(listener)
    }
  }

  /**
   * 移除事件监听器
   */
  off(event: string, listener: EventListener): void {
    this.listeners.get(event)?.delete(listener)
  }

  /**
   * 添加重连回调
   *
   * P0 修复：注册在 WebSocket 重连成功后需要重新执行的回调。
   * 用于 flowEngine 等模块在重连后重新绑定事件监听器。
   *
   * @param callback - 重连后执行的回调函数
   * @returns 取消注册函数
   */
  addReconnectCallback(callback: ReconnectCallback): () => void {
    this.reconnectCallbacks.push(callback)
    return () => {
      const index = this.reconnectCallbacks.indexOf(callback)
      if (index !== -1) {
        this.reconnectCallbacks.splice(index, 1)
      }
    }
  }

  /**
   * 移除所有重连回调
   */
  clearReconnectCallbacks(): void {
    this.reconnectCallbacks = []
  }

  /**
   * 移除指定事件的所有监听器
   *
   * @param event - 事件类型
   */
  removeListener(event: string): void {
    this.listeners.delete(event)
  }

  /**
   * 移除所有事件监听器
   *
   * 在组件卸载或断开连接时调用，防止内存泄漏。
   */
  removeAllListeners(): void {
    this.listeners.clear()
  }

  /**
   * 触发事件
   */
  private emit(event: string, data: unknown): void {
    const listeners = this.listeners.get(event)
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(data)
        } catch (error) {
          console.error(`[WsClient] 事件处理器错误 (${event}):`, error)
        }
      }
    }
  }

  /**
   * 安排重连
   *
   * P2-10 修复：实现指数退避 + 随机 jitter，防止多标签页同时重连形成重连风暴
   * 基础间隔 1s，每次翻倍，最大 30s，加上 ±25% 的随机 jitter
   */
  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.warn('[WsClient] 达到最大重连次数，停止重连')
      this.emit('reconnect_failed', { attempts: this.reconnectAttempts })
      return
    }

    this.reconnectAttempts++
    // P2-10 修复：指数退避 + 随机 jitter
    const baseDelay = Math.min(
      this.reconnectInterval * Math.pow(2, this.reconnectAttempts - 1),
      30_000, // 最大 30 秒
    )
    // ±25% 随机 jitter
    const jitter = baseDelay * 0.25 * (Math.random() * 2 - 1)
    const delay = Math.round(baseDelay + jitter)

    if (this.isFirstConnect) {
      console.debug(`[WsClient] ${(delay / 1000).toFixed(1)}s 后重连 (${this.reconnectAttempts}/${this.maxReconnectAttempts})`)
    } else {
      console.info(`[WsClient] ${(delay / 1000).toFixed(1)}s 后重连 (${this.reconnectAttempts}/${this.maxReconnectAttempts})`)
    }

    this.reconnectTimer = setTimeout(() => {
      this.connect()
    }, delay)
  }

  // ─── Pipeline 管道配置 API ─────────────────────────────

  /**
   * 更新管道配置
   *
   * 将画布上的管道配置变更传导到后端 AgentLoop。
   */
  async updatePipelineConfig(config: {
    pipelineOrder?: string[]
    skillConfigs?: Record<string, Record<string, unknown>>
    disabledSkills?: string[]

  }): Promise<void> {
    const res = await fetch('/api/pipeline/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    })
    if (!res.ok) {
      // updatePipelineConfig 不需要返回值，但仍需检查 res.ok
      // 以便在配置更新失败时抛出有意义的错误
      let detail = ''
      try {
        const contentType = res.headers.get('content-type') ?? ''
        if (contentType.includes('application/json')) {
          const errBody = await res.json() as { error?: string; message?: string }
          detail = errBody.error ?? errBody.message ?? ''
        } else {
          const text = await res.text()
          detail = text.slice(0, 200)
        }
      } catch (err) {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[WsClient] 读取 updatePipelineConfig 错误响应体失败:', err)
      }
      const suffix = detail ? `: ${detail}` : ''
      if (res.status === 404) {
        throw new Error(`后端服务未启动或路由不存在 (/api/pipeline/config)，请检查后端服务是否已启动${suffix}`)
      }
      throw new Error(`更新管道配置失败 (${res.status})${suffix}`)
    }
  }

  /**
   * 更新单个 Skill 配置
   *
   * 将指定 Skill 的配置参数变更传导到后端。
   */
  async updateSkillConfig(skillType: string, config: Record<string, unknown>): Promise<void> {
    const res = await fetch(`/api/pipeline/skill/${skillType}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config }),
    })
    if (!res.ok) {
      let detail = ''
      try {
        const contentType = res.headers.get('content-type') ?? ''
        if (contentType.includes('application/json')) {
          const errBody = await res.json() as { error?: string; message?: string }
          detail = errBody.error ?? errBody.message ?? ''
        } else {
          const text = await res.text()
          detail = text.slice(0, 200)
        }
      } catch (err) {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[WsClient] 读取 updateSkillConfig 错误响应体失败:', err)
      }
      const suffix = detail ? `: ${detail}` : ''
      if (res.status === 404) {
        throw new Error(`后端服务未启动或路由不存在 (/api/pipeline/skill/${skillType}/config)，请检查后端服务是否已启动${suffix}`)
      }
      throw new Error(`更新 Skill 配置失败 (${res.status})${suffix}`)
    }
  }

  /**
   * 获取当前管道配置
   *
   * 从后端获取最新的管道配置状态。
   */
  async getPipelineConfig(): Promise<PipelineConfigResponse> {
    const res = await fetch('/api/pipeline/config')
    return safeJsonParse<PipelineConfigResponse>(res, '/api/pipeline/config')
  }

  // ─── LLM 配置 API ─────────────────────────────

  /**
   * 更新 LLM 配置到后端
   *
   * 将模型配置（provider、apiKey、baseURL、model）同步到后端，
   * 后端会根据配置切换实际的 LLM 实现。
   */
  async updateLLMConfig(config: {
    provider: string
    apiKey: string
    baseURL: string
    model: string
  }): Promise<{ success: boolean; provider: string; model: string }> {
    const res = await fetch('/api/llm/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    })
    return safeJsonParse<{ success: boolean; provider: string; model: string }>(res, '/api/llm/config')
  }

  /**
   * 获取当前 LLM 配置状态
   *
   * 从后端获取当前生效的 LLM 配置，包含 provider、model、
   * apiKeyHint（脱敏）、isRealLLM 标识和 configured 字段。
   */
  async getLLMConfig(): Promise<{
    provider: string
    model: string
    baseURL: string
    apiKeyHint: string
    isRealLLM: boolean
    configured: boolean
  }> {
    const res = await fetch('/api/llm/config')
    return safeJsonParse<{
      provider: string
      model: string
      baseURL: string
      apiKeyHint: string
      isRealLLM: boolean
      configured: boolean
    }>(res, '/api/llm/config')
  }

  /**
   * 测试 LLM 连接（通过后端 API）
   *
   * 使用后端当前配置的 LLM 发送测试请求，验证连接和认证是否正常。
   * 支持通过 credentialId 测试指定凭证，或直接传入参数测试（不保存凭证）。
   */
  async testLLMConnection(credentialId?: number): Promise<{
    success: boolean
    message: string
    model?: string
  }> {
    const res = await fetch('/api/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentialId !== undefined ? { credentialId } : {}),
    })
    return safeJsonParse<{
      success: boolean
      message: string
      model?: string
    }>(res, '/api/llm/test')
  }

  /**
   * 直接传入参数测试 LLM 连接（不保存凭证）
   *
   * 用于"添加模型"表单中的连接测试，测试失败不会留下残留凭证。
   */
  async testLLMConnectionDirect(params: {
    provider: string
    apiKey: string
    baseURL?: string
    model?: string
  }): Promise<{
    success: boolean
    message: string
    model?: string
  }> {
    const res = await fetch('/api/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    })
    return safeJsonParse<{
      success: boolean
      message: string
      model?: string
    }>(res, '/api/llm/test')
  }

  // ─── LLM 凭证管理 API（P2-2: API Key 后端存储） ─────────────────

  /**
   * 保存 LLM 凭证到后端
   *
   * API Key 存储在后端内存中，前端不再接触完整 Key，
   * 避免 XSS 攻击窃取 API Key。
   */
  async saveLLMCredentials(config: {
    provider: string
    apiKey: string
    baseURL?: string
    model?: string
    providerLabel?: string
  }): Promise<{ success: boolean; id: number; apiKeyHint: string }> {
    const res = await fetch('/api/llm/credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    })
    return safeJsonParse<{ success: boolean; id: number; apiKeyHint: string }>(res, '/api/llm/credentials')
  }

  /**
   * 获取已保存的 LLM 凭证列表（脱敏）
   *
   * 返回后端存储的所有凭证，API Key 只显示脱敏后的前4位 + ***
   */
  async getLLMCredentials(): Promise<{
    credentials: Array<{
      id: number
      provider: string
      providerLabel: string
      model: string
      baseURL: string
      apiKeyHint: string
    }>
    activeCredentialId: number | null
  }> {
    const res = await fetch('/api/llm/credentials')
    return safeJsonParse<{
      credentials: Array<{
        id: number
        provider: string
        providerLabel: string
        model: string
        baseURL: string
        apiKeyHint: string
      }>
      activeCredentialId: number | null
    }>(res, '/api/llm/credentials')
  }

  /**
   * 删除指定的 LLM 凭证
   *
   * @param id - 凭证 ID
   */
  async deleteLLMCredential(id: number): Promise<{ success: boolean }> {
    const res = await fetch(`/api/llm/credentials/${id}`, {
      method: 'DELETE',
    })
    return safeJsonParse<{ success: boolean }>(res, `/api/llm/credentials/${id}`)
  }

  /**
   * 激活指定凭证（切换当前使用的模型，不触发连接测试）
   */
  async activateCredential(id: number): Promise<{ success: boolean; model: string; providerLabel: string }> {
    const res = await fetch(`/api/llm/credentials/${id}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    return safeJsonParse<{ success: boolean; model: string; providerLabel: string }>(res, `/api/llm/credentials/${id}/activate`)
  }

  // ─── 系统提示词 Provider 切换 API ─────────────────────────────

  /**
   * 通知后端切换系统提示词的 Provider
   *
   * 当用户在前端切换模型时，联动通知后端 SystemPromptSkill
   * 切换到对应 Provider 的策略文件目录。
   *
   * @param provider - Provider 标识（anthropic/openai/deepseek/gemini/default）
   */
  async setPromptProvider(provider: string): Promise<void> {
    await this.updateSkillConfig('system-prompt', { provider })
  }

  // ─── 会话压缩 API ─────────────────────────────

  /**
   * 请求后端执行上下文压缩
   *
   * 通过 WebSocket 发送 chat:compact 事件，请求后端 ContextCompactor
   * 对当前会话的消息执行压缩，生成摘要替换历史消息。
   * 监听 chat:compact_result 事件获取压缩结果。
   *
   * @param sessionId - 当前会话 ID
   * @param tailKeepCount - 保留最近N轮不压缩（默认 20）
   * @returns 压缩结果（含 skipped 字段表示后端跳过了压缩）
   * @throws WebSocket 未连接时抛出错误
   * @throws 压缩请求超时（30秒）时抛出错误
   */
  async compressMessages(sessionId: string, tailKeepCount: number = 20): Promise<CompressionResult> {
    // 检查 WebSocket 连接状态
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket 未连接，无法发送压缩请求')
    }

    return new Promise<CompressionResult>((resolve, reject) => {
      // 设置超时（30秒）
      const timeout = setTimeout(() => {
        this.off('chat:compact_result', handler)
        reject(new Error('压缩请求超时（30秒）'))
      }, 30_000)

      // 注册一次性事件监听
      const handler = (data: unknown) => {
        clearTimeout(timeout)
        this.off('chat:compact_result', handler)

        // 运行时类型校验：防止后端格式变更或返回错误结构时前端静默使用错误数据
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          reject(new Error('压缩结果格式错误：期望对象'))
          return
        }
        const obj = data as Record<string, unknown>
        if (typeof obj.batchId !== 'string' || typeof obj.summary !== 'string') {
          reject(new Error('压缩结果缺少必需字段（batchId/summary）'))
          return
        }
        if (typeof obj.compactedCount !== 'number' || typeof obj.tokensBefore !== 'number' || typeof obj.tokensAfter !== 'number') {
          reject(new Error('压缩结果缺少必需字段（compactedCount/tokensBefore/tokensAfter）'))
          return
        }

        const result = data as CompressionResult
        resolve(result)
      }

      this.on('chat:compact_result', handler)

      // 发送压缩请求
      this.send('chat:compact', { sessionId, tailKeepCount })
    })
  }

  // ─── 聊天交互 API（反馈/撤销/话题分离） ─────────────────────────────

  /**
   * 发送赞/踩反馈
   *
   * 通过 WebSocket 发送 chat:feedback 事件，
   * 后端 FeedbackCollector 将反馈信号写入进化引擎。
   *
   * @param data - 反馈事件数据
   */
  sendFeedback(data: {
    sessionId: string
    messageId: string
    feedbackType: 'user-positive' | 'user-negative' | null
    currentNodeId?: string
  }): void {
    this.send('chat:feedback', data)
  }

  /**
   * 发送撤销通知
   *
   * 通过 WebSocket 发送 chat:undo 事件，
   * 后端更新会话上下文窗口，确保后续 LLM 调用不包含被撤销的内容。
   *
   * @param data - 撤销事件数据
   */
  sendUndo(data: {
    sessionId: string
    targetRound: number
    removedMessageIds: string[]
  }): void {
    this.send('chat:undo', data)
  }

  /**
   * 话题分离（REST API）
   *
   * 调用后端 LLM 分析当前会话消息，识别不同话题，
   * 返回话题分类结果，由前端创建新会话。
   *
   * @param data - 话题分离请求数据
   * @returns 话题分离结果
   */
  async topicSplit(data: {
    sessionId: string
    messages: Array<{ id: string; role: string; content: string }>
  }): Promise<TopicSplitResult> {
    const res = await fetch('/api/chat/topic-split', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    return safeJsonParse<TopicSplitResult>(res, '/api/chat/topic-split')
  }

  // ─── 沙箱管理 API ─────────────────────────────

  /**
   * 监听沙箱状态变更事件
   *
   * 注册 sandbox:status WebSocket 事件监听器，
   * 当后端沙箱实例状态发生变更时（创建、就绪、繁忙、错误、销毁等），
   * 前端通过此回调接收实时状态更新。
   *
   * @param listener - 沙箱状态变更回调函数
   * @returns 取消监听函数
   */
  onSandboxStatusChange(listener: (data: SandboxStatusEvent) => void): () => void {
    return this.on('sandbox:status', listener as EventListener)
  }

  /**
   * 启动沙箱实例（REST API）
   *
   * 调用后端 POST /api/sandbox/boot 启动沙箱实例。
   * 与 executeInSandbox 不同，此方法仅负责启动沙箱，不执行任何命令。
   *
   * @returns 启动结果（包含 instanceId）
   */
  async bootSandbox(): Promise<{ success: boolean; instanceId: string; message: string }> {
    const res = await fetch('/api/sandbox/boot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    return safeJsonParse<{ success: boolean; instanceId: string; message: string }>(res, '/api/sandbox/boot')
  }

  /**
   * 获取沙箱实例状态（REST API）
   *
   * 调用后端 GET /api/sandbox/status 获取当前沙箱实例状态。
   *
   * @returns 沙箱状态信息
   */
  async getSandboxStatus(): Promise<SandboxStatusResponse> {
    const res = await fetch('/api/sandbox/status')
    return safeJsonParse<SandboxStatusResponse>(res, '/api/sandbox/status')
  }

  /**
   * 在沙箱中执行命令（REST API）
   *
   * 调用后端 POST /api/sandbox/execute 在沙箱实例中执行命令。
   * 自动获取或创建沙箱实例。
   *
   * @param command - 要执行的命令
   * @param cwd - 工作目录
   * @param options - 可选参数（环境变量、超时）
   * @returns 执行结果
   */
  async executeInSandbox(command: string, cwd: string, options?: {
    env?: Record<string, string>
    timeout?: number
  }): Promise<SandboxExecuteResponse> {
    const res = await fetch('/api/sandbox/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command, cwd, ...options }),
    })
    return safeJsonParse<SandboxExecuteResponse>(res, '/api/sandbox/execute')
  }

  /**
   * 销毁沙箱实例（REST API）
   *
   * 调用后端 POST /api/sandbox/destroy 销毁当前沙箱实例。
   */
  async destroySandbox(): Promise<{ success: boolean; message: string }> {
    const res = await fetch('/api/sandbox/destroy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    return safeJsonParse<{ success: boolean; message: string }>(res, '/api/sandbox/destroy')
  }

  /**
   * 触发沙箱文件同步（REST API）
   *
   * 调用后端 POST /api/sandbox/sync 触发文件同步。
   *
   * @param direction - 同步方向
   * @param sourceDir - 源目录路径（host-to-sandbox 时为宿主机项目目录，可选）
   * @returns 同步结果
   */
  async syncSandboxFiles(direction: 'host-to-sandbox' | 'sandbox-to-host', sourceDir?: string): Promise<SandboxSyncResponse> {
    const res = await fetch('/api/sandbox/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction, sourceDir }),
    })
    return safeJsonParse<SandboxSyncResponse>(res, '/api/sandbox/sync')
  }
}

/** 全局 WebSocket 客户端实例 */
export const wsClient = new WsClient()