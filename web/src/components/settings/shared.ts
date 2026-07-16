/**
 * Settings 子组件共享工具
 *
 * 包含内联样式常量、Toggle 开关组件、API 基地址等。
 * @module components/settings/shared
 */

import type { HookEvent } from '../../types/v2'
import { API_BASE_URL } from '../../config/env'

/* ---- API 基地址 ---- */
export const API_BASE = API_BASE_URL

/* ---- Hook 事件常量 ---- */
export const HOOK_EVENTS: HookEvent[] = [
  'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SubagentStop',
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'AgentResponseComplete', 'ErrorOccurred',
]

export const EVENT_LABELS: Record<string, string> = {
  PreToolUse: '工具调用前',
  PostToolUse: '工具调用后',
  Notification: '通知',
  Stop: 'Agent 停止',
  SubagentStop: '子 Agent 停止',
  SessionStart: '会话开始',
  SessionEnd: '会话结束',
  UserPromptSubmit: '用户提交消息',
  AgentResponseComplete: 'Agent 响应完成',
  ErrorOccurred: '错误发生',
}

/* ---- 内联样式工具 ---- */
export const s = {
  /* 颜色 */
  canvas: { background: 'var(--color-canvas)' },
  panel: { background: 'var(--color-panel)' },
  surface: { background: 'var(--color-surface)' },
  hover: { background: 'var(--color-hover)' },
  active: { background: 'var(--color-active)' },
  input: { background: 'var(--color-input)' },
  border: { borderColor: 'var(--color-border)' },
  divider: { borderColor: 'var(--color-divider)' },
  text: { color: 'var(--color-text)' },
  textSecondary: { color: 'var(--color-text-secondary)' },
  textTertiary: { color: 'var(--color-text-tertiary)' },
  accent: { color: 'var(--color-accent)' },
  success: { color: 'var(--color-success)' },
  warning: { color: 'var(--color-warning)' },
  danger: { color: 'var(--color-danger)' },
  /* 字号 */
  text2xs: { fontSize: 13, lineHeight: 1.5 },
  textXs: { fontSize: 14, lineHeight: 1.5 },
  textSm: { fontSize: 15, lineHeight: 1.5 },
  textBase: { fontSize: 16, lineHeight: 1.5 },
  textLg: { fontSize: 18, lineHeight: 1.5 },
  /* 字重 */
  medium: { fontWeight: 500 },
  semibold: { fontWeight: 600 },
}

/* ---- 429 速率限制错误处理工具 ---- */

/**
 * 检测是否为 429 速率限制错误
 *
 * 通过检查错误消息中的关键字判断是否为速率限制错误，
 * 支持中文/英文/状态码三种匹配模式。
 */
export function isRateLimitError(error: unknown): boolean {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase()
    return msg.includes('429') || msg.includes('请求过于频繁') || msg.includes('rate limit')
  }
  if (typeof error === 'string') {
    const msg = error.toLowerCase()
    return msg.includes('429') || msg.includes('请求过于频繁') || msg.includes('rate limit')
  }
  return false
}

/**
 * 检测 HTTP Response 是否为 429 状态码
 */
export function isRateLimitStatus(status: number): boolean {
  return status === 429
}

/**
 * 判断 HTTP 方法是否为写操作
 *
 * POST / PUT / DELETE / PATCH 为写操作，
 * GET / HEAD / OPTIONS 为读操作。
 *
 * @param method - HTTP 方法字符串（大小写不敏感）
 * @returns 是否为写操作
 */
export function isWriteMethod(method: string | undefined): boolean {
  if (!method) return false
  const upper = method.toUpperCase()
  return upper === 'POST' || upper === 'PUT' || upper === 'DELETE' || upper === 'PATCH'
}

/**
 * 带重试的 fetch 请求（仅对 GET 请求的 429 重试一次）
 *
 * 当首次请求返回 429 时：
 * - **GET 请求**：等待 retryDelayMs 毫秒后自动重试一次
 * - **POST/PUT/DELETE/PATCH 请求**：直接返回 429 响应，不重试
 *
 * ⚠️ 非 GET 请求重试可能导致重复操作（如创建两次角色、删除两次规则），
 * 因此写操作遇到 429 时由调用方自行决定如何处理。
 *
 * @param url - 请求 URL
 * @param options - fetch 选项，无 method 或 method 为 GET 时视为读操作
 * @param retryDelayMs - 重试延迟（毫秒），默认 2000
 * @returns fetch Response 对象
 */
export async function fetchWithRateLimitRetry(
  url: string,
  options?: RequestInit,
  retryDelayMs: number = 2000,
): Promise<Response> {
  const res = await fetch(url, options)
  if (res.status === 429) {
    // 仅对 GET 请求（无 method 或 method 为 GET）重试
    const isGet = !options?.method || options.method.toUpperCase() === 'GET'
    if (isGet) {
      await new Promise(resolve => setTimeout(resolve, retryDelayMs))
      return fetch(url, options)
    }
  }
  return res
}

/**
 * 管理 API 安全 fetch 的返回结构
 */
export interface SafeManagementResult<T> {
  /** 请求是否成功（2xx 状态码） */
  ok: boolean
  /** 成功时解析的响应数据 */
  data?: T
  /** 失败时的错误信息 */
  error?: string
  /** HTTP 状态码 */
  status: number
}

/**
 * 管理 API 的安全 fetch 封装
 *
 * 针对 Settings 面板中的管理 API 调用提供统一的错误处理：
 * - **GET 请求**：遇到 429 自动重试一次（延迟 2 秒）
 * - **写操作（POST/PUT/DELETE/PATCH）**：遇到 429 不重试，返回结构化错误对象
 * - 统一解析响应体中的 error 字段
 *
 * @typeParam T - 成功响应数据的类型
 * @param url - 请求 URL
 * @param options - fetch 选项
 * @param retryDelayMs - GET 请求 429 重试延迟（毫秒），默认 2000
 * @returns 结构化的请求结果，包含 ok / data / error / status
 */
export async function safeManagementFetch<T = unknown>(
  url: string,
  options?: RequestInit,
  retryDelayMs: number = 2000,
): Promise<SafeManagementResult<T>> {
  try {
    const res = await fetchWithRateLimitRetry(url, options, retryDelayMs)

    // 非成功状态码
    if (!res.ok) {
      let errorMessage: string | undefined
      try {
        const body = await res.json()
        errorMessage = body?.error ?? body?.message ?? undefined
      } catch {
        // 响应体非 JSON，忽略解析错误
      }
      return {
        ok: false,
        error: errorMessage ?? `请求失败 (HTTP ${res.status})`,
        status: res.status,
      }
    }

    // 成功：尝试解析 JSON
    let data: T | undefined
    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      data = await res.json() as T
    }
    return { ok: true, data, status: res.status }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      status: 0,
    }
  }
}

/**
 * 延迟指定毫秒数
 */
export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}