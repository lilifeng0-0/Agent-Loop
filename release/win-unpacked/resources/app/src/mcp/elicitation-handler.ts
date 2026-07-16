/**
 * MCP Elicitation Handler — 交互式确认请求处理器
 *
 * 处理 MCP 服务器发起的交互式确认请求（Elicitation），
 * 支持 form 模式（表单输入）和 url 模式（浏览器跳转确认）。
 *
 * 核心职责：
 * 1. 管理待处理的 Elicitation 请求队列
 * 2. 为每个请求创建 Promise，等待用户响应
 * 3. 支持请求超时自动取消
 * 4. 提供查询和取消接口
 *
 * @module mcp/elicitation-handler
 */

import type {
  ElicitRequest,
  ElicitResult,
  ElicitQueueEntry,
  ElicitRequestMode,
  ElicitFormField,
} from './types.js'
import { getConfig } from '../config/loader.js'
import { randomUUID } from 'node:crypto'

const DEFAULT_ELICIT_TIMEOUT = getConfig().mcp.elicitationTimeout

/**
 * Elicitation 事件回调
 *
 * 当新的 Elicitation 请求到达时通知外部（如 UI 层）。
 */
export interface ElicitationCallbacks {
  /** 新请求到达回调 — 通知 UI 展示确认对话框 */
  onRequest?: (request: ElicitRequest) => void
  /** 请求被取消/超时回调 */
  onExpired?: (requestId: string) => void
}

/**
 * MCP Elicitation Handler
 *
 * 管理 MCP 服务器发起的交互式确认请求队列，
 * 为每个请求创建 Promise 等待用户响应。
 *
 * @example
 * ```typescript
 * const handler = new ElicitationHandler({
 *   onRequest: (req) => showElicitDialog(req),
 * })
 *
 * // MCP 服务器发起请求
 * const result = await handler.handleRequest({
 *   id: 'req-1',
 *   serverName: 'github',
 *   mode: 'form',
 *   title: '授权 GitHub 访问',
 *   fields: [
 *     { name: 'token', type: 'password', label: 'Access Token', required: true },
 *   ],
 *   createdAt: Date.now(),
 * })
 *
 * // 用户响应
 * handler.respond('req-1', { requestId: 'req-1', action: 'approve', formValues: { token: 'xxx' } })
 * ```
 */
export class ElicitationHandler {
  /** 待处理的 Elicitation 请求队列（requestId → QueueEntry） */
  private readonly queue: Map<string, ElicitQueueEntry> = new Map()

  /** 事件回调 */
  private readonly callbacks: ElicitationCallbacks


  constructor(callbacks: ElicitationCallbacks = {}) {
    this.callbacks = callbacks
  }

  /**
   * 处理 Elicitation 请求
   *
   * 创建 Promise 等待用户响应，同时将请求加入队列。
   * 如果请求超时未响应，自动取消并 reject。
   *
   * @param request - Elicitation 请求
   * @returns 用户响应结果
   * @throws 请求超时或被取消时抛出错误
   */
  async handleRequest(request: ElicitRequest): Promise<ElicitResult> {
    // 校验请求
    this.validateRequest(request)

    return new Promise<ElicitResult>((resolve, reject) => {
      const timeout = request.timeout ?? DEFAULT_ELICIT_TIMEOUT

      // 设置超时定时器
      const timeoutTimer = setTimeout(() => {
        this.queue.delete(request.id)
        this.callbacks.onExpired?.(request.id)
        reject(new Error(
          `Elicitation 请求 "${request.title}"（ID: ${request.id}）超时（${timeout}ms）`,
        ))
      }, timeout)

      // 加入队列
      const entry: ElicitQueueEntry = {
        request,
        resolve,
        reject,
        timeoutTimer,
      }
      this.queue.set(request.id, entry)

      // 通知外部
      this.callbacks.onRequest?.(request)
    })
  }

  /**
   * 用户响应 Elicitation 请求
   *
   * 将用户操作结果传递给等待中的 Promise。
   *
   * @param requestId - 请求 ID
   * @param result - 用户响应结果
   * @throws 请求不存在时抛出错误
   */
  respond(requestId: string, result: ElicitResult): void {
    const entry = this.queue.get(requestId)
    if (!entry) {
      throw new Error(`Elicitation 请求 "${requestId}" 不存在或已过期`)
    }

    // 清除超时定时器
    if (entry.timeoutTimer !== null) {
      clearTimeout(entry.timeoutTimer)
    }

    // 从队列移除
    this.queue.delete(requestId)

    // 解析 Promise
    entry.resolve(result)
  }

  /**
   * 取消 Elicitation 请求
   *
   * @param requestId - 请求 ID
   * @param reason - 取消原因
   */
  cancel(requestId: string, reason?: string): void {
    const entry = this.queue.get(requestId)
    if (!entry) return

    // 清除超时定时器
    if (entry.timeoutTimer !== null) {
      clearTimeout(entry.timeoutTimer)
    }

    // 从队列移除
    this.queue.delete(requestId)

    // 拒绝 Promise
    entry.reject(new Error(
      reason ?? `Elicitation 请求 "${requestId}" 已被取消`,
    ))
  }

  /**
   * 获取所有待处理的 Elicitation 请求
   */
  getPendingRequests(): ElicitRequest[] {
    return Array.from(this.queue.values()).map(entry => entry.request)
  }

  /**
   * 获取待处理请求数量
   */
  getPendingCount(): number {
    return this.queue.size
  }

  /**
   * 检查指定请求是否存在
   */
  hasRequest(requestId: string): boolean {
    return this.queue.has(requestId)
  }

  /**
   * 生成唯一请求 ID
   *
   * P2-9 修复：改用 crypto.randomUUID() 替代 Date.now()+自增计数器
   * 原实现使用 Date.now()+requestCounter 生成 ID，可预测且可能碰撞
   * UUID v4 基于随机数生成，不可预测且碰撞概率极低
   */
  generateRequestId(serverName: string): string {
    return `elicit__${serverName}__${randomUUID()}`
  }

  /**
   * 创建 form 模式的 Elicitation 请求
   *
   * @param serverName - 服务器名称
   * @param title - 请求标题
   * @param fields - 表单字段
   * @param options - 可选配置
   */
  createFormRequest(
    serverName: string,
    title: string,
    fields: ElicitFormField[],
    options?: { description?: string; timeout?: number },
  ): ElicitRequest {
    return {
      id: this.generateRequestId(serverName),
      serverName,
      mode: 'form',
      title,
      description: options?.description,
      fields,
      timeout: options?.timeout,
      createdAt: Date.now(),
    }
  }

  /**
   * 创建 url 模式的 Elicitation 请求
   *
   * @param serverName - 服务器名称
   * @param title - 请求标题
   * @param url - 确认 URL
   * @param options - 可选配置
   */
  createUrlRequest(
    serverName: string,
    title: string,
    url: string,
    options?: { description?: string; timeout?: number },
  ): ElicitRequest {
    return {
      id: this.generateRequestId(serverName),
      serverName,
      mode: 'url',
      title,
      description: options?.description,
      url,
      timeout: options?.timeout,
      createdAt: Date.now(),
    }
  }

  /**
   * 清理所有待处理请求
   */
  clearAll(reason?: string): void {
    for (const [_requestId, entry] of this.queue) {
      if (entry.timeoutTimer !== null) {
        clearTimeout(entry.timeoutTimer)
      }
      entry.reject(new Error(reason ?? '所有 Elicitation 请求已被清理'))
    }
    this.queue.clear()
  }

  /**
   * 校验 Elicitation 请求
   */
  private validateRequest(request: ElicitRequest): void {
    if (!request.id) {
      throw new Error('Elicitation 请求 ID 不能为空')
    }
    if (!request.serverName) {
      throw new Error('Elicitation 请求 serverName 不能为空')
    }
    if (!request.title) {
      throw new Error('Elicitation 请求 title 不能为空')
    }

    const validModes: ElicitRequestMode[] = ['form', 'url']
    if (!validModes.includes(request.mode)) {
      throw new Error(`Elicitation 请求 mode 无效: ${request.mode}，仅支持 ${validModes.join('/')}`)
    }

    if (request.mode === 'form' && (!request.fields || request.fields.length === 0)) {
      throw new Error('form 模式的 Elicitation 请求必须包含至少一个字段')
    }

    if (request.mode === 'url' && !request.url) {
      throw new Error('url 模式的 Elicitation 请求必须提供 url')
    }
  }
}