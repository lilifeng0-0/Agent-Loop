/**
 * ExecutionLog 映射器 — 将 ExecutionLogger 事件映射为 ExecutionLogStore 条目
 *
 * ExecutionLogger 使用 eventType: 'skill-execute'（合并后的单条事件），
 * ExecutionLogStore 使用 event: 'skill_complete'。
 * 此模块完成格式转换，保持两个类的独立性。
 *
 * 兼容说明：旧版 'skill-execute-start' 和 'skill-execute-end' 仍保留映射，
 * 确保下游消费者在过渡期内同时支持新旧事件类型。
 *
 * @module engine/execution-log-mapper
 */

import type { ExecutionEvent } from '../types/context.js'
import type { ExecutionLogEntry } from '../evolution/execution-log-store.js'

/** eventType → event 映射表 */
const EVENT_TYPE_MAP: Record<string, ExecutionLogEntry['event']> = {
  'skill-execute-start': 'skill_start',
  'skill-execute-end': 'skill_complete',
  'skill-execute': 'skill_complete',
  'skill-error': 'skill_error',
  'tool-call': 'tool_call',
  'tool-result': 'tool_result',
  'llm-call-start': 'tool_call',
  'llm-call-end': 'tool_result',
}

/**
 * 将 ExecutionLogger 事件映射为 ExecutionLogStore 条目格式
 *
 * @param event - ExecutionLogger 事件
 * @param sessionId - 会话 ID
 * @returns ExecutionLogStore 条目（不含 id 和 timestamp，由 log() 自动生成）
 */
export function mapToLogStoreEntry(
  event: ExecutionEvent,
  sessionId: string,
): Omit<ExecutionLogEntry, 'id' | 'timestamp'> {
  const mappedEvent = EVENT_TYPE_MAP[event.eventType ?? ''] ?? 'skill_start'

  // 从 output 中提取 success 和 error 信息
  const output = event.output as Record<string, unknown> | undefined
  const success = output?.success as boolean | undefined
  const errorMessage = output?.error ? String(output.error) : undefined

  // 从 input 或 output 中提取 data
  const data = ((event.input ?? event.output ?? {}) as Record<string, unknown>) ?? {}

  return {
    sessionId,
    skillId: event.skillId ?? '',
    event: mappedEvent,
    data,
    durationMs: event.duration,
    success,
    errorMessage,
  }
}