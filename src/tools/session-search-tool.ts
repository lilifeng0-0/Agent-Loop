/**
 * SessionSearchTool — 会话全文搜索工具
 *
 * 让 Agent 可以搜索历史会话内容，获取跨会话上下文。
 * 这是进化引擎 Dream/Distill 的数据输入通道。
 *
 * @module tools/session-search-tool
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import type { SqliteStore } from '../storage/sqlite-store.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('SessionSearchTool')

/**
 * 会话全文搜索工具实现
 *
 * 基于 FTS5 全文搜索引擎，搜索历史会话中的文本内容。
 * 只读操作，并发安全。
 */
export class SessionSearchTool implements ToolExecutor {
  readonly name = 'session_search'
  readonly description = '搜索历史会话内容，获取跨会话上下文'
  readonly concurrentSafe = true
  readonly inputSchema = {
    type: 'object' as const,
    properties: {
      query: {
        type: 'string' as const,
        description: '搜索关键词',
      },
      limit: {
        type: 'number' as const,
        description: '最大返回条数（默认 20）',
      },
      sessionId: {
        type: 'string' as const,
        description: '限定会话 ID（可选）',
      },
      role: {
        type: 'string' as const,
        description: '限定角色 user/assistant（可选）',
      },
    },
    required: ['query'],
  }

  private readonly store: SqliteStore

  constructor(store: SqliteStore) {
    this.store = store
  }

  async execute(input: Record<string, unknown>, _context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const query = input.query as string | undefined
    const limit = input.limit as number | undefined
    const sessionId = input.sessionId as string | undefined
    const role = input.role as string | undefined

    // 参数校验
    if (!query?.trim()) {
      return {
        success: false,
        output: '错误：搜索关键词不能为空',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      const results = this.store.searchMessages(query, {
        limit,
        sessionId,
        role,
      })

      // 格式化结果
      if (results.length === 0) {
        return {
          success: true,
          output: `未找到匹配 "${query}" 的会话内容`,
          isError: false,
          duration: Date.now() - startTime,
        }
      }

      const lines = results.map((row, i) => {
        const content = row.content.length > 100
          ? row.content.slice(0, 100) + '...'
          : row.content
        return `[${i + 1}] 会话: ${row.session_id} | 角色: ${row.role} | 相关度: ${row.rank.toFixed(2)} | 内容: ${content}`
      })

      const output = `找到 ${results.length} 条匹配记录：\n${lines.join('\n')}`

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        output: `搜索失败：${message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }
}