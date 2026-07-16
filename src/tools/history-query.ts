/**
 * History 查询工具 — 从 JSONL 执行日志中搜索历史记录
 *
 * 从 ~/.evo-forge/history/ 目录下的 JSONL 文件读取历史执行日志，
 * 支持搜索、列出会话和查看详情三种操作。
 * 如果 JSONL 文件不存在，返回空结果（不阻塞系统）。
 *
 * @module tools/history-query
 */

import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { PATHS } from '../config/index.js'
import { truncateOutput } from '../utils/truncate.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('HistoryQuery')

const VALID_ACTIONS = ['search', 'sessions', 'detail'] as const
type HistoryAction = typeof VALID_ACTIONS[number]

const DEFAULT_HISTORY_DIR = () => PATHS.HISTORY_DIR

const MAX_SCAN_LINES = 5000

const DEFAULT_LIMIT = getConfig().tools.historyQueryLimit

/** 历史事件结构 */
interface HistoryEvent {
  timestamp?: number
  sessionId?: string
  eventType?: string
  skillId?: string
  toolName?: string
  content?: string
  [key: string]: unknown
}

/** 会话摘要结构 */
interface SessionSummary {
  sessionId: string
  eventCount: number
  startTime: number | null
  endTime: number | null
  skillIds: Set<string>
}

/** History 查询工具输入参数 */
export interface HistoryQueryInput {
  action: HistoryAction
  query?: string
  session_id?: string
  limit?: number
  since?: number
  tool_name?: string
}

/**
 * History 查询工具实现
 *
 * 从 JSONL 文件读取历史执行日志，支持搜索、列出会话和查看详情。
 * 只读操作，并发安全。
 */
export class HistoryQueryTool implements ToolExecutor {
  name = 'history_query'
  description = '从 JSONL 执行日志中搜索历史记录：搜索关键词/列出会话/查看详情'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      action: {
        type: 'string' as const,
        enum: VALID_ACTIONS,
        description: '操作：搜索历史/列出会话/查看详情',
      },
      query: {
        type: 'string',
        description: '搜索关键词',
      },
      session_id: {
        type: 'string',
        description: '会话 ID（detail action 使用）',
      },
      limit: {
        type: 'number',
        description: '最大结果数（默认 10）',
      },
      since: {
        type: 'number',
        description: '起始时间戳（毫秒）',
      },
      tool_name: {
        type: 'string',
        description: '按工具名称过滤',
      },
    },
    required: ['action'],
  }

  /** 历史日志目录路径 */
  private readonly historyDir: string

  /**
   * @param historyDir 历史日志目录路径（默认 ~/.evo-forge/history/）
   */
  constructor(historyDir?: string) {
    this.historyDir = historyDir ?? DEFAULT_HISTORY_DIR()
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const action = input.action as string | undefined

    // 参数验证：action
    if (!action || !VALID_ACTIONS.includes(action as HistoryAction)) {
      return {
        success: false,
        output: `错误：无效的 action "${action ?? ''}"，合法值为：${VALID_ACTIONS.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 检查历史目录是否存在
    if (!existsSync(this.historyDir)) {
      return {
        success: true,
        output: '（暂无历史记录，历史日志目录不存在）',
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    try {
      switch (action as HistoryAction) {
        case 'search':
          return await this.handleSearch(input, context, startTime)
        case 'sessions':
          return await this.handleSessions(input, context, startTime)
        case 'detail':
          return await this.handleDetail(input, context, startTime)
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        output: `错误：查询历史记录失败 — ${message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 处理 search 操作
   *
   * 按关键词搜索历史事件，返回匹配的事件摘要。
   */
  private async handleSearch(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const query = input.query as string | undefined
    const limit = (input.limit as number | undefined) ?? DEFAULT_LIMIT
    const since = input.since as number | undefined
    const toolName = input.tool_name as string | undefined

    if (!query || typeof query !== 'string') {
      return {
        success: false,
        output: '错误：search 操作缺少必需参数 query',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 读取所有 JSONL 文件
    const events = await this.readAllEvents()

    // 过滤
    const queryLower = query.toLowerCase()
    const matched = events.filter(event => {
      // 时间过滤
      if (since && event.timestamp && event.timestamp < since) {
        return false
      }

      // 工具名称过滤
      if (toolName && event.toolName !== toolName) {
        return false
      }

      // 关键词搜索：在 content、toolName、skillId、eventType 中搜索
      const searchable = [
        event.content ?? '',
        event.toolName ?? '',
        event.skillId ?? '',
        event.eventType ?? '',
      ].join(' ').toLowerCase()

      return searchable.includes(queryLower)
    })

    // 限制结果数
    const limited = matched.slice(0, limit)

    // 格式化输出
    let output: string
    if (limited.length === 0) {
      output = `未找到匹配 "${query}" 的历史记录`
    } else {
      const lines = limited.map(event => this.formatEventSummary(event))
      output = `找到 ${matched.length} 条匹配记录（显示前 ${limited.length} 条）：\n${lines.join('\n')}`
    }

    return {
      success: true,
      output: truncateOutput(output, context.maxOutputLength, { mode: 'head-only' }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 sessions 操作
   *
   * 列出所有历史会话。
   */
  private async handleSessions(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const limit = (input.limit as number | undefined) ?? DEFAULT_LIMIT

    // 读取所有事件
    const events = await this.readAllEvents()

    // 按会话分组
    const sessionMap = new Map<string, SessionSummary>()

    for (const event of events) {
      const sid = event.sessionId ?? 'unknown'
      if (!sessionMap.has(sid)) {
        sessionMap.set(sid, {
          sessionId: sid,
          eventCount: 0,
          startTime: event.timestamp ?? null,
          endTime: event.timestamp ?? null,
          skillIds: new Set(),
        })
      }

      const summary = sessionMap.get(sid)!
      summary.eventCount++
      if (event.timestamp) {
        if (summary.startTime === null || event.timestamp < summary.startTime) {
          summary.startTime = event.timestamp
        }
        if (summary.endTime === null || event.timestamp > summary.endTime) {
          summary.endTime = event.timestamp
        }
      }
      if (event.skillId) {
        summary.skillIds.add(event.skillId)
      }
    }

    // 按开始时间降序排序
    const sessions = Array.from(sessionMap.values())
      .sort((a, b) => (b.startTime ?? 0) - (a.startTime ?? 0))
      .slice(0, limit)

    // 格式化输出
    let output: string
    if (sessions.length === 0) {
      output = '（暂无历史会话）'
    } else {
      const lines = sessions.map(s => {
        const start = s.startTime ? new Date(s.startTime).toISOString() : '未知'
        const end = s.endTime ? new Date(s.endTime).toISOString() : '未知'
        const skills = s.skillIds.size > 0 ? Array.from(s.skillIds).join(', ') : '无'
        return `会话 ${s.sessionId} | 事件数: ${s.eventCount} | 开始: ${start} | 结束: ${end} | Skills: ${skills}`
      })
      output = `共 ${sessionMap.size} 个会话（显示前 ${sessions.length} 个）：\n${lines.join('\n')}`
    }

    return {
      success: true,
      output: truncateOutput(output, context.maxOutputLength, { mode: 'head-only' }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 detail 操作
   *
   * 返回指定会话的完整事件列表。
   */
  private async handleDetail(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const sessionId = input.session_id as string | undefined
    const limit = (input.limit as number | undefined) ?? DEFAULT_LIMIT

    if (!sessionId || typeof sessionId !== 'string') {
      return {
        success: false,
        output: '错误：detail 操作缺少必需参数 session_id',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 读取所有事件
    const events = await this.readAllEvents()

    // 过滤指定会话
    const sessionEvents = events.filter(e => e.sessionId === sessionId)

    if (sessionEvents.length === 0) {
      return {
        success: true,
        output: `会话 "${sessionId}" 不存在或没有事件记录`,
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    // 限制结果数
    const limited = sessionEvents.slice(0, limit)

    // 格式化输出
    const lines = limited.map(event => this.formatEventDetail(event))
    const output = `会话 "${sessionId}" 共 ${sessionEvents.length} 个事件（显示前 ${limited.length} 个）：\n${lines.join('\n')}`

    return {
      success: true,
      output: truncateOutput(output, context.maxOutputLength, { mode: 'head-only' }),
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 读取所有 JSONL 文件中的事件
   *
   * 逐文件逐行解析，单次最多扫描 MAX_SCAN_LINES 行。
   */
  private async readAllEvents(): Promise<HistoryEvent[]> {
    const events: HistoryEvent[] = []

    try {
      const entries = await readdir(this.historyDir)
      const jsonlFiles = entries.filter(e => e.endsWith('.jsonl')).sort().reverse()

      let totalLines = 0

      for (const file of jsonlFiles) {
        if (totalLines >= MAX_SCAN_LINES) break

        const filePath = resolve(this.historyDir, file)
        const content = await readFile(filePath, 'utf-8')
        const lines = content.split('\n')

        for (const line of lines) {
          if (totalLines >= MAX_SCAN_LINES) break

          const trimmed = line.trim()
          if (!trimmed) continue

          totalLines++

          try {
            const event = JSON.parse(trimmed) as HistoryEvent
            events.push(event)
          } catch {
            // 跳过无法解析的行
          }
        }
      }
    } catch {
      // 目录读取失败，返回空结果
    }

    return events
  }

  /**
   * 格式化事件摘要
   */
  private formatEventSummary(event: HistoryEvent): string {
    const time = event.timestamp ? new Date(event.timestamp).toISOString() : '未知时间'
    const session = event.sessionId ?? 'unknown'
    const type = event.eventType ?? 'unknown'
    const tool = event.toolName ?? ''
    const content = event.content
      ? (event.content.length > 80 ? event.content.slice(0, 80) + '...' : event.content)
      : ''

    const parts = [`[${time}]`, `会话: ${session}`, `类型: ${type}`]
    if (tool) parts.push(`工具: ${tool}`)
    if (content) parts.push(`内容: ${content}`)

    return parts.join(' | ')
  }

  /**
   * 格式化事件详情
   */
  private formatEventDetail(event: HistoryEvent): string {
    const time = event.timestamp ? new Date(event.timestamp).toISOString() : '未知时间'
    const lines = [`  时间: ${time}`]

    if (event.sessionId) lines.push(`  会话: ${event.sessionId}`)
    if (event.eventType) lines.push(`  类型: ${event.eventType}`)
    if (event.skillId) lines.push(`  Skill: ${event.skillId}`)
    if (event.toolName) lines.push(`  工具: ${event.toolName}`)
    if (event.content) {
      const content = event.content.length > 200
        ? event.content.slice(0, 200) + '...'
        : event.content
      lines.push(`  内容: ${content}`)
    }

    return lines.join('\n')
  }


}