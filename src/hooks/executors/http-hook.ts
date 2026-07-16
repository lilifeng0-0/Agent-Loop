/**
 * HttpHookExecutor — HTTP 类型 Hook 执行器
 *
 * 在触发时发送 HTTP POST 请求，解析响应为 Hook 决策。
 * 超时控制默认 30 秒，使用 AbortSignal.timeout 实现。
 *
 * P2-20 修复：检测 fetch API 可用性，在 Node < 18 环境下记录警告。
 *
 * HTTP 响应格式约定：
 * - 响应体为 JSON，包含 decision 字段（allow/deny/modify/none）
 * - deny 时包含 reason 字段
 * - modify 时包含 modifiedContent 字段
 *
 * @module hooks/executors/http-hook
 */

import type { HookConfig, HookExecutionContext, HookResult } from '../types.js'
import { getConfig } from '../../config/loader.js'
import { isUrlAllowed } from '../../utils/ssrf-protection.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('HttpHook')

const DEFAULT_HTTP_TIMEOUT = getConfig().hooks.httpTimeout

/**
 * P2-20 修复：检测 fetch API 可用性
 *
 * Node.js 18+ 原生支持 fetch API，低于 18 的版本不可用。
 * 在不可用时记录警告，而不是静默失败。
 */
let fetchAvailableChecked = false
let fetchAvailable = false

function checkFetchAvailability(): boolean {
  if (fetchAvailableChecked) return fetchAvailable
  fetchAvailableChecked = true
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  fetchAvailable = typeof globalThis.fetch === 'function'
  if (!fetchAvailable) {
    logger.warn(
      'fetch API 不可用（需要 Node.js >= 18），HTTP Hook 将无法执行。' +
      '建议升级 Node.js 版本或安装 node-fetch 降级方案。'
    )
  }
  return fetchAvailable
}

/**
 * HTTP Hook 执行器
 *
 * 向配置的 URL 发送 HTTP POST 请求，将 Hook 上下文作为请求体，
 * 解析响应为 Hook 决策。目标不可达时跳过该 hook。
 */
export class HttpHookExecutor {
  /**
   * 执行 HTTP 类型 Hook
   *
   * @param hook - Hook 配置
   * @param context - Hook 执行上下文
   * @param timeout - 超时时间（毫秒）
   * @returns Hook 执行结果
   */
  async execute(
    hook: HookConfig,
    context: HookExecutionContext,
    timeout?: number,
  ): Promise<HookResult> {
    const actualTimeout = timeout
      ?? hook.http?.timeout
      ?? DEFAULT_HTTP_TIMEOUT

    const startTime = Date.now()

    // P2-20 修复：检查 fetch API 可用性
    if (!checkFetchAvailability()) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'HTTP Hook 不可用：fetch API 未找到（需要 Node.js >= 18）',
      }
    }

    if (!hook.http?.url) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'http 类型 Hook 缺少 url 配置',
      }
    }

    // P0 #4 修复：SSRF 防护 — 校验目标 URL 是否为内网/受限地址
    const urlValidation = await isUrlAllowed(hook.http.url)
    if (!urlValidation.allowed) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: `SSRF 防护：${urlValidation.reason}`,
      }
    }

    try {
      const response = await this.sendRequest(
        hook.http.url,
        hook.http.headers,
        context,
        actualTimeout,
      )

      return this.parseResponse(response, Date.now() - startTime)
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const duration = Date.now() - startTime

      // 超时错误
      if (error instanceof Error && (error.name === 'TimeoutError' || error.message.includes('timed out') || error.message.includes('abort'))) {
        return {
          decision: 'none',
          duration,
          timedOut: true,
          error: `http hook 执行超时（${actualTimeout}ms）`,
        }
      }

      // 目标不可达
      return {
        decision: 'none',
        duration,
        timedOut: false,
        error: `http hook 目标不可达：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 发送 HTTP POST 请求
   */
  private async sendRequest(
    url: string,
    headers: Record<string, string> | undefined,
    context: HookExecutionContext,
    timeout: number,
  ): Promise<unknown> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({
          event: context.event,
          toolName: context.toolName,
          toolInput: context.toolInput,
          toolResult: context.toolResult,
          userMessage: context.userMessage,
          agentResponse: context.agentResponse,
          error: context.error,
          sessionId: context.sessionId,
          workingDirectory: context.workingDirectory,
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`)
      }

      return await response.json()
    } catch (err) {
      // 铁律5 修复：处理 AbortController 超时和 Node.js fetch 网络错误
      // 根因：Node.js fetch 在 DNS 解析失败、连接拒绝等场景下抛出 TypeError: fetch failed，
      // 原始错误消息不友好，需要提取 cause.message 提供更详细的错误信息
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error(`Hook HTTP 请求超时（${timeout}ms）`)
      }
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`Hook HTTP 请求网络失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   * 解析 HTTP 响应为 Hook 决策
   *
   * 约定响应体为 JSON，包含 decision 字段。
   */
  private parseResponse(data: unknown, duration: number): HookResult {
    const response = data as Record<string, unknown>
    const decisionStr = String(response.decision ?? 'none').toLowerCase()

    let decision: HookResult['decision'] = 'none'
    if (decisionStr === 'allow') {
      decision = 'allow'
    } else if (decisionStr === 'deny') {
      decision = 'deny'
    } else if (decisionStr === 'modify') {
      decision = 'modify'
    }

    const hookResult: HookResult = {
      decision,
      duration,
      timedOut: false,
    }

    // deny 时提取拒绝原因
    if (decision === 'deny' && response.reason) {
      hookResult.error = String(response.reason)
    }

    // modify 时提取修改内容
    if (decision === 'modify' && response.modifiedContent) {
      hookResult.modifiedContent = String(response.modifiedContent)
    }

    return hookResult
  }
}