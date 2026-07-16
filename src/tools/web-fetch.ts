/**
 * WebFetch 工具 — 获取 URL 内容
 *
 * 使用 Node.js 原生 fetch 获取指定 URL 的内容，
 * 支持 Markdown/Text/HTML 格式转换、超时控制和内容大小限制。
 *
 * 安全机制（SSRF 防护）：
 * - DNS 解析后检查目标 IP 是否为内网/私有地址
 * - 手动处理重定向，对重定向目标也做 SSRF 检查
 * - 限制最大重定向次数为 5
 *
 * @module tools/web-fetch
 */

import { lookup } from 'node:dns/promises'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { truncateOutput } from '../utils/truncate.js'
import { stripHtmlTags } from '../utils/html-utils.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('WebFetch')

const DEFAULT_TIMEOUT = getConfig().tools.webFetchTimeout

/** 最大内容大小（1MB） */
const MAX_CONTENT_SIZE = 1024 * 1024

/** 最大重定向次数 */
const MAX_REDIRECTS = 5

/** 内容格式类型 */
type ContentFormat = 'markdown' | 'text' | 'html'

/**
 * 检查 IP 地址是否为内网/私有地址
 *
 * 覆盖以下私有地址范围：
 * - IPv4: 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16
 * - IPv6: ::1, fc00::/7
 *
 * @param ip IP 地址字符串（IPv4 或 IPv6）
 * @returns 是否为私有地址
 */
function isPrivateIP(ip: string): boolean {
  // IPv6 回环地址
  if (ip === '::1' || ip === '::') return true

  // IPv6 唯一本地地址 fc00::/7（包括 fc00:: 和 fd00::）
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('FC') || ip.startsWith('FD')) {
    const prefix = parseInt(ip.slice(0, 2), 16)
    // fc00::/7: 第一个字节的最高位为 1（即 0xfc 或 0xfd）
    if ((prefix & 0x80) !== 0) return true
  }

  // IPv4-mapped IPv6 地址 (::ffff:10.x.x.x 等)
  const ipv4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  const ipv4Str = ipv4Mapped ? ipv4Mapped[1] : (ip.includes('.') ? ip : null)

  if (ipv4Str) {
    const parts = ipv4Str.split('.').map(Number)
    if (parts.length !== 4 || parts.some(p => isNaN(p) || p < 0 || p > 255)) {
      return false
    }

    const [a, b] = parts

    // 127.0.0.0/8 — 回环地址
    if (a === 127) return true
    // 10.0.0.0/8 — A 类私有
    if (a === 10) return true
    // 172.16.0.0/12 — B 类私有
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true
    // 192.168.0.0/16 — C 类私有
    if (a === 192 && b === 168) return true
    // 169.254.0.0/16 — 链路本地
    if (a === 169 && b === 254) return true
    // 0.0.0.0 — 不可路由
    if (a === 0) return true
    // 224.0.0.0/4 — 组播地址
    if (a !== undefined && a >= 224 && a <= 239) return true
    // 240.0.0.0/4 — 保留地址
    if (a !== undefined && a >= 240) return true
  }

  return false
}

/**
 * 对 URL 进行 SSRF 检查
 *
 * 通过 DNS 解析获取目标 IP，检查是否为私有地址。
 *
 * @param url 待检查的 URL
 * @returns 校验结果
 */
async function checkSSRF(url: string): Promise<{ safe: true } | { safe: false; error: string }> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { safe: false, error: `无效的 URL 格式 — ${url}` }
  }

  const hostname = parsed.hostname

  // DNS 解析
  let resolvedIp: string
  try {
    const result = await lookup(hostname)
    resolvedIp = result.address
  } catch {
    return { safe: false, error: `DNS 解析失败 — ${hostname}` }
  }

  // 检查解析后的 IP 是否为私有地址
  if (isPrivateIP(resolvedIp)) {
    return { safe: false, error: `SSRF 防护：目标地址 ${hostname}（${resolvedIp}）为内网/私有地址，禁止访问` }
  }

  return { safe: true }
}

/**
 * WebFetch 工具实现
 *
 * 获取指定 URL 的内容并按指定格式返回。
 * 只读操作，并发安全。
 */
export class WebFetchTool implements ToolExecutor {
  name = 'web_fetch'
  description = '获取指定 URL 的内容，支持 Markdown/Text/HTML 格式转换'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      url: {
        type: 'string',
        description: '要获取的 URL（必须是完整的 HTTP/HTTPS URL）',
      },
      format: {
        type: 'string',
        enum: ['markdown', 'text', 'html'],
        description: '返回格式（默认 markdown）',
      },
      timeout: {
        type: 'number',
        description: '超时时间（毫秒，默认 30000）',
      },
    },
    required: ['url'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const url = input.url as string | undefined
    const format = (input.format as ContentFormat | undefined) ?? 'markdown'
    const timeout = (input.timeout as number | undefined) ?? DEFAULT_TIMEOUT

    // 参数验证：url
    if (!url || typeof url !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 url',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // URL 格式验证
    if (!this.isValidUrl(url)) {
      return {
        success: false,
        output: '错误：URL 必须以 http:// 或 https:// 开头',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 超时参数验证
    if (typeof timeout !== 'number' || timeout <= 0) {
      return {
        success: false,
        output: `错误：无效的超时参数 timeout=${timeout}，必须为正数`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 格式参数验证
    if (!['markdown', 'text', 'html'].includes(format)) {
      return {
        success: false,
        output: `错误：无效的格式参数 format=${format}，可选值：markdown、text、html`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 创建 AbortController 用于超时控制
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    try {
      // SSRF 防护：对初始 URL 做 DNS 解析检查
      const ssrfCheck = await checkSSRF(url)
      if (!ssrfCheck.safe) {
        clearTimeout(timeoutId)
        return {
          success: false,
          output: `错误：${ssrfCheck.error}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 使用 redirect: 'manual' 手动处理重定向，对重定向目标也做 SSRF 检查
      let currentUrl = url
      let redirectCount = 0

      while (redirectCount <= MAX_REDIRECTS) {
        const response = await fetch(currentUrl, {
          signal: controller.signal,
          redirect: 'manual',
        })

        // 检查是否为重定向响应（3xx）
        if (response.status >= 300 && response.status < 400) {
          redirectCount++
          const location = response.headers.get('location')

          if (!location) {
            clearTimeout(timeoutId)
            return {
              success: false,
              output: `错误：重定向响应缺少 Location 头（状态码 ${response.status}）`,
              isError: true,
              duration: Date.now() - startTime,
            }
          }

          // 解析重定向目标 URL（可能是相对路径）
          const redirectUrl = new URL(location, currentUrl).toString()

          // 对重定向目标做 SSRF 检查
          const redirectSsrfCheck = await checkSSRF(redirectUrl)
          if (!redirectSsrfCheck.safe) {
            clearTimeout(timeoutId)
            return {
              success: false,
              output: `错误：重定向目标 ${redirectSsrfCheck.error}`,
              isError: true,
              duration: Date.now() - startTime,
            }
          }

          // 检查重定向次数
          if (redirectCount > MAX_REDIRECTS) {
            clearTimeout(timeoutId)
            return {
              success: false,
              output: `错误：重定向次数超过上限（${MAX_REDIRECTS} 次）`,
              isError: true,
              duration: Date.now() - startTime,
            }
          }

          // 跟随重定向
          currentUrl = redirectUrl
          continue
        }

        // 非 2xx 响应视为错误
        if (!response.ok) {
          clearTimeout(timeoutId)
          return {
            success: false,
            output: `错误：HTTP 请求失败，状态码 ${response.status} ${response.statusText}`,
            isError: true,
            duration: Date.now() - startTime,
          }
        }

        // 读取响应内容
        const content = await response.text()

        // 内容大小限制
        const truncated = content.length > MAX_CONTENT_SIZE
        const limitedContent = truncated
          ? content.slice(0, MAX_CONTENT_SIZE)
          : content

        // 格式转换
        const formatted = this.convertFormat(limitedContent, format)

        // 构建输出
        let output = formatted
        if (truncated) {
          output += `\n\n...[内容已截断，原始大小 ${content.length} 字符，限制 ${MAX_CONTENT_SIZE} 字符]`
        }

        // 截断超长输出（受上下文限制）
        output = truncateOutput(output, context.maxOutputLength)

        return {
          success: true,
          output,
          isError: false,
          duration: Date.now() - startTime,
        }
      } // end while

      // 兜底：理论上不会到达此处（while 循环内必定 return），
      // 但为类型安全添加兜底返回
      clearTimeout(timeoutId)
      return {
        success: false,
        output: `错误：重定向次数超过上限（${MAX_REDIRECTS} 次）`,
        isError: true,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      // 超时错误
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      if (error instanceof DOMException && error.name === 'AbortError') {
        return {
          success: false,
          output: `错误：请求超时（${timeout}ms），已终止`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 网络错误
      if (error instanceof TypeError) {
        return {
          success: false,
          output: `错误：网络请求失败 — ${error.message}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 其他错误
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        output: `错误：获取 URL 内容失败 — ${message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   * 验证 URL 是否为有效的 HTTP/HTTPS URL
   *
   * @param url 待验证的 URL 字符串
   * @returns 是否为有效 URL
   */
  private isValidUrl(url: string): boolean {
    try {
      const parsed = new URL(url)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      return false
    }
  }

  /**
   * 将 HTML 内容转换为指定格式
   *
   * - markdown：去除 HTML 标签，保留文本内容
   * - text：去除 HTML 标签，保留纯文本
   * - html：保留原始 HTML
   *
   * @param content 原始内容
   * @param format 目标格式
   * @returns 转换后的内容
   */
  private convertFormat(content: string, format: ContentFormat): string {
    switch (format) {
      case 'html':
        return content
      case 'text':
        return stripHtmlTags(content)
      case 'markdown':
        return this.htmlToMarkdown(content)
      default:
        return content
    }
  }

  /**

   * 将 HTML 内容简单转换为 Markdown 格式
   *
   * 处理常见的 HTML 元素映射：
   * - 标题 h1-h6 → # ~ ######
   * - 段落、换行 → 文本 + 换行
   * - 链接 → [text](href)
   * - 图片 → ![alt](src)
   * - 粗体 → **text**
   * - 斜体 → *text*
   * - 代码 → `text`
   * - 列表 → - item
   *
   * @param html HTML 内容
   * @returns Markdown 格式内容
   */
  private htmlToMarkdown(html: string): string {
    let md = html

    // 移除 <script> 和 <style> 标签及其内容
    md = md.replace(/<script[\s\S]*?<\/script>/gi, '')
    md = md.replace(/<style[\s\S]*?<\/style>/gi, '')

    // 标题转换
    md = md.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    md = md.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    md = md.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    md = md.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n')
    md = md.replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, '\n##### $1\n')
    md = md.replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, '\n###### $1\n')

    // 链接转换
    md = md.replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')

    // 图片转换
    md = md.replace(/<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*\/?>/gi, '![$2]($1)')
    md = md.replace(/<img[^>]*src="([^"]*)"[^>]*\/?>/gi, '![]($1)')

    // 粗体和斜体
    md = md.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/(strong|b)>/gi, '**$2**')
    md = md.replace(/<(em|i)[^>]*>([\s\S]*?)<\/(em|i)>/gi, '*$2*')

    // 代码
    md = md.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    md = md.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, '\n```\n$1\n```\n')

    // 列表
    md = md.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '- $1\n')

    // 块级元素换行
    md = md.replace(/<\/(p|div|blockquote|table|tr|ul|ol|dl|section|article|header|footer|nav|aside|main|figure|figcaption|details|summary)>/gi, '\n')
    md = md.replace(/<br\s*\/?>/gi, '\n')
    md = md.replace(/<hr\s*\/?>/gi, '\n---\n')

    // 去除剩余 HTML 标签
    md = md.replace(/<[^>]*>/g, '')

    // 解码 HTML 实体
    md = md.replace(/&amp;/g, '&')
    md = md.replace(/&lt;/g, '<')
    md = md.replace(/&gt;/g, '>')
    md = md.replace(/&quot;/g, '"')
    md = md.replace(/&#39;/g, "'")
    md = md.replace(/&nbsp;/g, ' ')

    // 清理多余空白
    md = md.replace(/[ \t]+/g, ' ')
    md = md.replace(/\n\s*\n\s*\n/g, '\n\n')
    md = md.trim()

    return md
  }
}
