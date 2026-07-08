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