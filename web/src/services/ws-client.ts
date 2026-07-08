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
import { WS_URL } from '../config/env'
import { performanceMonitor } from './performance-monitor'

/** 管道配置响应类型 */
export interface PipelineConfigResponse {

  pipelineOrder: string[]
  skillConfigs: Record<string, Record<string, unknown>>
  disabledSkills: string[]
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
  /** 连接状态 */
  private _connected = false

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
        console.log(isReconnect ? '[WsClient] 重连成功' : '[WsClient] 连接成功')
        this._connected = true
        this.reconnectAttempts = 0
        this.emit('connected', { connected: true })
        // 重连成功时触发 reconnected 事件，供 store 重置状态
        if (isReconnect) {
          this.emit('reconnected', { connected: true })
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
        console.log('[WsClient] 连接关闭')
        this._connected = false
        this.emit('disconnected', { connected: false })

        // 自动重连
        if (!this.intentionalClose) {
          this.scheduleReconnect()
        }
      }

      this.ws.onerror = (error) => {
        console.warn('[WsClient] 连接错误:', error)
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
  }

  /**
   * 发送消息
   *
   * @param type - 消息类型
   * @param data - 消息数据
   */
  send(type: string, data: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[WsClient] 未连接，消息已丢弃:', type)
      return
    }

    const message: WsMessage = { type, data }
    this.ws.send(JSON.stringify(message))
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

    console.log(`[WsClient] ${(delay / 1000).toFixed(1)}s 后重连 (${this.reconnectAttempts}/${this.maxReconnectAttempts})`)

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
}

/** 全局 WebSocket 客户端实例 */
export const wsClient = new WsClient()