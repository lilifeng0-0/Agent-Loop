/**
 * WebSearch 工具 — 网络搜索
 *
 * 通过可配置的搜索后端执行网络搜索，
 * 用户必须注入自定义 SearchBackend（如 Google、Bing、SearXNG 等）。
 *
 * @module tools/web-search
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types'
import { truncateOutput } from '../utils/truncate.js'
import { getConfig } from '../config/loader'

const DEFAULT_MAX_RESULTS = getConfig().tools.webSearchMaxResults

/**
 * 搜索结果条目
 */
export interface SearchResult {
  /** 结果标题 */
  title: string
  /** 结果 URL */
  url: string
  /** 结果摘要 */
  snippet: string
}

/**
 * 搜索后端接口
 *
 * 定义搜索服务的抽象契约，
 * 用户可注入自定义实现（如 Google、Bing、SearXNG 等）。
 */
export interface SearchBackend {
  /**
   * 执行搜索查询
   *
   * @param query 搜索查询词
   * @param maxResults 最大结果数
   * @returns 搜索结果列表
   */
  search(query: string, maxResults: number): Promise<SearchResult[]>
}

/**

 * WebSearch 工具实现
 *
 * 通过配置的搜索后端执行网络搜索并返回结果。
 * 只读操作，并发安全。
 */
export class WebSearchTool implements ToolExecutor {
  name = 'web_search'
  description = '网络搜索，通过配置的搜索 API 返回搜索结果'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      query: {
        type: 'string',
        description: '搜索查询词',
      },
      maxResults: {
        type: 'number',
        description: '最大结果数（默认 10）',
      },
    },
    required: ['query'],
  }

  /** 搜索后端实例（可选，未配置时工具降级为不可用） */
  private backend: SearchBackend | undefined

  /**
   * 创建 WebSearchTool 实例
   *
   * @param backend 搜索后端（可选，未提供时工具降级为不可用状态）
   */
  constructor(backend?: SearchBackend) {
    this.backend = backend
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()

    // 未配置搜索后端时降级返回不可用提示
    if (!this.backend) {
      return {
        success: false,
        output: '错误：WebSearch 工具未配置搜索后端，请在环境变量中配置搜索服务',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    const query = input.query as string | undefined
    const maxResults = (input.maxResults as number | undefined) ?? DEFAULT_MAX_RESULTS

    // 参数验证：query
    if (!query || typeof query !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 query',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 参数验证：maxResults
    if (typeof maxResults !== 'number' || maxResults <= 0) {
      return {
        success: false,
        output: `错误：无效的参数 maxResults=${maxResults}，必须为正数`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      const results = await this.backend.search(query, maxResults)

      // 格式化输出
      let output: string
      if (results.length === 0) {
        // P1 修复：空结果时返回更友好的提示，而非简单的"无结果"
        // 告诉 LLM 搜索失败的原因和建议，避免 LLM 无限重试
        output = `搜索 "${query}" 无结果。可能的原因：\n` +
          '1. 搜索引擎暂时不可用或被反爬虫拦截\n' +
          '2. 查询词过于特殊或包含不常见字符\n' +
          '3. 网络连接问题\n\n' +
          '建议：请不要重试相同的搜索，直接告知用户无法获取相关信息，或尝试用你的知识回答用户的问题。'
      } else {
        output = results
          .map((result, index) => this.formatResult(result, index + 1))
          .join('\n\n')
        output += `\n\n共 ${results.length} 条结果`
      }

      // 截断超长输出
      output = truncateOutput(output, context.maxOutputLength)

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        output: `错误：搜索失败 — ${message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 格式化单条搜索结果
   *
   * @param result 搜索结果
   * @param index 结果序号
   * @returns 格式化后的字符串
   */
  private formatResult(result: SearchResult, index: number): string {
    return `${index}. ${result.title}\n   ${result.url}\n   ${result.snippet}`
  }


}