/**
 * WebSearch 工具 — 网络搜索
 *
 * 通过可配置的搜索后端执行网络搜索，
 * 用户必须注入自定义 SearchBackend（如 Google、Bing、SearXNG 等）。
 *
 * @module tools/web-search
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { truncateOutput } from '../utils/truncate.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('WebSearch')

const DEFAULT_MAX_RESULTS = getConfig().tools.webSearchMaxResults

/** 最近搜索查询缓存（去重），key 为小写查询词，value 为时间戳 */
const recentQueries: Map<string, number> = new Map()
/** 去重窗口：60秒内相同查询视为重复 */
const QUERY_DEDUP_WINDOW = 60000
/** P3-25 修复：缓存上限（默认 100 条），超过时 LRU 淘汰最旧的条目 */
const MAX_RECENT_QUERIES = 100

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
  /** 发布日期（ISO 8601 格式，如 "2026-07-13T00:00:00+00:00"），可能为空 */
  publishedDate?: string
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
   * @param options 搜索选项
   * @param options.timeRange 时间范围过滤（可选）：day、week、month、year
   * @param options.category 搜索类别（可选）：general、news、it、science
   * @param options.language 搜索语言（可选）：ISO 639-1 代码如 zh、en、ja
   * @returns 搜索结果列表
   */
  search(query: string, maxResults: number, options?: { timeRange?: string; category?: string; language?: string }): Promise<SearchResult[]>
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
      timeRange: {
        type: 'string',
        description: '时间范围过滤，仅返回指定时间范围内的结果。可选值：day（最近一天）、week（最近一周）、month（最近一个月）、year（最近一年）。搜索新闻或最新信息时建议使用 week 或 month。',
        enum: ['day', 'week', 'month', 'year'],
      },
      category: {
        type: 'string',
        description: '搜索类别，指定搜索结果的来源类型。可选值：news（新闻搜索，结果按时间排序）、general（通用网页搜索）、it（IT/技术搜索）、science（学术/科学搜索）。搜索新闻资讯时建议使用 news，搜索技术问题时建议使用 it。',
        enum: ['general', 'news', 'it', 'science'],
      },
      language: {
        type: 'string',
        description: '搜索语言，指定搜索结果的语言偏好。使用 ISO 639-1 语言代码，如 zh（中文）、en（英文）、ja（日文）、de（德文）、fr（法文）等。不指定时由搜索引擎自动判断。',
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
    const timeRange = input.timeRange as string | undefined
    const category = input.category as string | undefined
    const language = input.language as string | undefined

    // 参数验证：query
    if (!query || typeof query !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 query',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 搜索去重：检查是否在去重窗口内已搜索过相同查询
    // 防止 LLM 在搜索无结果时反复调用 web_search 而不生成文字回复
    const queryKey = query.toLowerCase().trim()
    const lastTime = recentQueries.get(queryKey)
    if (lastTime && Date.now() - lastTime < QUERY_DEDUP_WINDOW) {
      return {
        success: false,
        output: `搜索查询 "${query}" 在最近60秒内已执行过，请勿重复搜索。请基于已有信息生成回复，或换一个完全不同的搜索查询。`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 记录本次查询
    recentQueries.set(queryKey, Date.now())

    // P3-25 修复：LRU 淘汰 — 缓存超过上限时移除最旧的条目
    if (recentQueries.size > MAX_RECENT_QUERIES) {
      // 找到最旧的条目并删除
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, timestamp] of recentQueries) {
        if (timestamp < oldestTime) {
          oldestTime = timestamp
          oldestKey = key
        }
      }
      if (oldestKey) {
        recentQueries.delete(oldestKey)
      }
    }

    // 清理过期的缓存条目（避免内存泄漏）
    const now = Date.now()
    for (const [key, timestamp] of recentQueries) {
      if (now - timestamp > QUERY_DEDUP_WINDOW) {
        recentQueries.delete(key)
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
      const results = await this.backend.search(query, maxResults, { timeRange, category, language })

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

      // 清洗搜索结果（移除 URL、截断摘要、限制数量），减少触发 API 内容安全过滤的概率
      output = this.sanitizeSearchOutput(output)

      // 截断超长输出
      output = truncateOutput(output, context.maxOutputLength)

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
    const dateStr = result.publishedDate ? ` [${result.publishedDate.split('T')[0]}]` : ''
    return `${index}. ${result.title}${dateStr}\n   ${result.url}\n   ${result.snippet}`
  }

  /**
   * 清洗搜索结果输出
   *
   * 对搜索结果进行清洗，减少触发 API 内容安全过滤器的概率：
   * 1. 移除 URL（对 LLM 回答帮助不大，但可能触发过滤）
   * 2. 截断每条结果的摘要（限制 150 字符）
   * 3. 限制结果数量（最多 5 条）
   *
   * @param output - 原始格式化的搜索结果字符串
   * @param maxResults - 最大保留结果数（默认 5）
   * @returns 清洗后的搜索结果字符串
   */
  private sanitizeSearchOutput(output: string, maxResults: number = 5): string {
    // 按空行分割各条结果
    const resultBlocks = output.split(/\n\n+/)
    const sanitizedBlocks: string[] = []
    let resultCount = 0

    for (const block of resultBlocks) {
      // 检查是否是结果条目（以数字开头，如 "1. " 或 "2. "）
      const isResultItem = /^\d+\.\s/.test(block.trim())

      if (isResultItem) {
        resultCount++
        if (resultCount > maxResults) continue // 超过数量限制，跳过

        // 移除 URL 行（以 http:// 或 https:// 开头的行）
        const lines = block.split('\n')
        const filteredLines = lines.filter(line => {
          const trimmed = line.trim()
          return !trimmed.startsWith('http://') && !trimmed.startsWith('https://')
        })

        // 截断摘要（每行最多 150 字符）
        const truncatedLines = filteredLines.map(line => {
          if (line.length > 150) {
            return line.slice(0, 150) + '...'
          }
          return line
        })

        sanitizedBlocks.push(truncatedLines.join('\n'))
      } else {
        // 非结果条目（如 "共 N 条结果"），保留但调整数字
        sanitizedBlocks.push(block)
      }
    }

    // 更新结果计数
    const result = sanitizedBlocks.join('\n\n').replace(
      /共 \d+ 条结果/,
      `共 ${Math.min(resultCount, maxResults)} 条结果（已清洗，移除了 URL 和过长内容）`
    )

    return result
  }
}