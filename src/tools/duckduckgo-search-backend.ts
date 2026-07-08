/**
 * 多源搜索后端
 *
 * 支持 Bing、CDP 浏览器搜索、百度移动版、DuckDuckGo 四个搜索引擎，
 * 按优先级依次尝试，首个成功即返回。
 *
 * 优先级：Bing > CDP浏览器 > 百度移动版 > DuckDuckGo
 * - Bing：国内可用且稳定，中文搜索质量好
 * - CDP 浏览器：通过 Chrome DevTools Protocol 在真实浏览器中搜索，
 *   天然绕过反爬虫，支持百度/Google 等所有搜索引擎
 * - 百度移动版：中文搜索质量最高，但 URL 提取不稳定
 * - DuckDuckGo：隐私优先，但常被反爬虫拦截
 *
 * CDP 浏览器搜索参考 eze-is/web-access 项目：
 * - 通过 HTTP API 操控用户本地浏览器（Chrome/Edge）
 * - 浏览器需开启远程调试（chrome://inspect/#remote-debugging）
 * - Proxy 地址默认 http://localhost:3456
 *
 * 安全机制（SSRF 防护）：
 * - CDP 请求（cdpGet/cdpPost）在发起前进行 SSRF 检查
 * - DNS 解析后检查目标 IP 是否为内网/私有地址
 * - 拒绝私有 IP 地址的请求，防止 SSRF 攻击
 *
 * @module tools/duckduckgo-search-backend
 */

import type { SearchBackend, SearchResult } from './web-search'
import { lookup } from 'node:dns/promises'
import { createLogger } from '../utils/logger'
import { stripHtmlTags } from '../utils/html-utils.js'
import { getConfig } from '../config/loader'

const logger = createLogger('MultiSourceSearch')

/**
 * 检查 IP 地址是否为内网/私有地址
 *
 * 覆盖以下私有地址范围：
 * - IPv4: 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 0.0.0.0
 * - IPv6: ::1, fc00::/7
 *
 * @param ip IP 地址字符串（IPv4 或 IPv6）
 * @returns 是否为私有地址
 */
function isPrivateIP(ip: string): boolean {
  // IPv6 回环地址
  if (ip === '::1' || ip === '::') return true

  // IPv6 唯一本地地址 fc00::/7
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('FC') || ip.startsWith('FD')) {
    const prefix = parseInt(ip.slice(0, 2), 16)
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
    if (a === 172 && b >= 16 && b <= 31) return true
    // 192.168.0.0/16 — C 类私有
    if (a === 192 && b === 168) return true
    // 169.254.0.0/16 — 链路本地
    if (a === 169 && b === 254) return true
    // 0.0.0.0 — 不可路由
    if (a === 0) return true
    // 224.0.0.0/4 — 组播地址
    if (a >= 224 && a <= 239) return true
    // 240.0.0.0/4 — 保留地址
    if (a >= 240) return true
  }

  return false
}

/**
 * 对 URL 进行 SSRF 检查
 *
 * 通过 DNS 解析获取目标 IP，检查是否为私有地址。
 * 参考 WebFetchTool 的 SSRF 防护实现。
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

const BING_SEARCH_URL = 'https://www.bing.com/search'
const BAIDU_MOBILE_URL = 'https://m.baidu.com/s'
const BAIDU_PC_URL = 'https://www.baidu.com/s'
const DDG_LITE_URL = 'https://lite.duckduckgo.com/lite/'

const CDP_PROXY_URL = process.env.CDP_PROXY_URL || 'http://127.0.0.1:3456'

const DEFAULT_TIMEOUT = getConfig().tools.searchBackendTimeout
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
const MOBILE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

export class DuckDuckGoSearchBackend implements SearchBackend {
  private timeout: number

  constructor(timeout = DEFAULT_TIMEOUT) {
    this.timeout = timeout
  }

  async search(query: string, maxResults: number): Promise<SearchResult[]> {
    const errors: string[] = []

    for (const [name, fn] of [
      ['Bing', () => this.searchBing(query, maxResults)],
      ['CDP浏览器', () => this.searchViaCDP(query, maxResults)],
      ['百度', () => this.searchBaiduMobile(query, maxResults)],
      ['DuckDuckGo', () => this.searchDuckDuckGo(query, maxResults)],
    ] as const) {
      try {
        const results = await fn()
        if (results.length > 0) return results
        errors.push(`${name}: 解析无结果`)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        errors.push(`${name}: ${msg}`)
        logger.warn(`${name} 搜索失败:`, msg)
      }
    }

    // P1 修复：所有搜索引擎都失败时返回包含失败原因的结果，而非空数组
    // 返回一条包含错误信息的"伪结果"，让 LLM 知道搜索失败的具体原因
    // 避免 LLM 收到空结果后不断重试
    logger.warn(`所有搜索引擎均失败: ${errors.join('; ')}，返回错误信息结果`)
    return [{
      title: '搜索服务暂时不可用',
      url: '',
      snippet: `所有搜索引擎（${errors.join('；')}）均无法返回结果。请不要重试搜索，直接告知用户无法获取网络信息。`,
    }]
  }

  // ─── CDP 浏览器搜索 ────────────────────────────────────

  private async searchViaCDP(query: string, maxResults: number): Promise<SearchResult[]> {
    const health = await this.cdpGet('/health') as Record<string, unknown> | null
    if (!health?.connected) {
      throw new Error('CDP Proxy 未连接浏览器')
    }

    const searchUrl = `${BAIDU_PC_URL}?wd=${encodeURIComponent(query)}&rn=${maxResults}`

    const newResult = await this.cdpPost('/new', searchUrl) as Record<string, unknown> | null
    if (!newResult?.targetId) {
      throw new Error('CDP 创建 tab 失败')
    }

    const targetId = newResult.targetId as string

    try {
      await new Promise(r => setTimeout(r, 2000))

      const extractJs = `
        (function() {
          var results = [];
          var containers = document.querySelectorAll('.result.c-container, .c-container.new-pmd');
          containers.forEach(function(c, i) {
            if (i >= ${maxResults}) return;
            var mu = c.getAttribute('mu') || '';
            var h3 = c.querySelector('h3 a, h3 a');
            var title = h3 ? h3.textContent.trim() : '';
            var href = h3 ? h3.getAttribute('href') : '';
            var url = mu && mu.startsWith('http') ? mu : href;
            if (title && url) {
              var absEl = c.querySelector('.c-abstract, .c-color-text');
              var snippet = absEl ? absEl.textContent.trim() : '';
              results.push({title: title, url: url, snippet: snippet});
            }
          });
          if (results.length === 0) {
            var h3s = document.querySelectorAll('h3 a');
            h3s.forEach(function(a, i) {
              if (i >= ${maxResults}) return;
              var title = a.textContent.trim();
              var url = a.getAttribute('href') || '';
              if (title && url && !url.includes('baidu.com')) {
                results.push({title: title, url: url, snippet: ''});
              }
            });
          }
          return JSON.stringify(results);
        })()
      `

      const evalResult = await this.cdpPost(`/eval?target=${targetId}`, extractJs) as Record<string, unknown> | null
      const resultsJson = evalResult?.value

      if (!resultsJson) {
        throw new Error('CDP 提取搜索结果为空')
      }

      const rawResults = JSON.parse(resultsJson as string) as Array<{ title: string; url: string; snippet: string }>
      const results: SearchResult[] = []

      for (const r of rawResults) {
        if (this.isInternalUrl(r.url)) continue
        results.push({
          title: r.title,
          url: r.url,
          snippet: r.snippet || '',
        })
      }

      if (results.length === 0) {
        throw new Error('CDP 解析无有效结果')
      }

      return results
    } finally {
      await this.cdpGet(`/close?target=${targetId}`).catch(() => {})
    }
  }

  private async cdpGet(path: string): Promise<unknown> {
    try {
      const url = `${CDP_PROXY_URL}${path}`

      // SSRF 防护：DNS 解析检查目标 IP 是否为私有地址
      const ssrfCheck = await checkSSRF(url)
      if (!ssrfCheck.safe) {
        logger.warn(`SSRF 防护拦截: ${ssrfCheck.error}`)
        return null
      }

      const response = await fetch(url, {
        signal: AbortSignal.timeout(5000),
      })
      return await response.json()
    } catch {
      return null
    }
  }

  private async cdpPost(path: string, body: string): Promise<unknown> {
    try {
      const url = `${CDP_PROXY_URL}${path}`

      // SSRF 防护：DNS 解析检查目标 IP 是否为私有地址
      const ssrfCheck = await checkSSRF(url)
      if (!ssrfCheck.safe) {
        logger.warn(`SSRF 防护拦截: ${ssrfCheck.error}`)
        return null
      }

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
        signal: AbortSignal.timeout(15000),
      })
      return await response.json()
    } catch {
      return null
    }
  }

  // ─── 百度移动版搜索 ────────────────────────────────────

  private async searchBaiduMobile(query: string, maxResults: number): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeout)

    try {
      const url = `${BAIDU_MOBILE_URL}?wd=${encodeURIComponent(query)}&rn=${maxResults}`
      const response = await fetch(url, {
        headers: {
          'User-Agent': MOBILE_USER_AGENT,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Accept': 'text/html',
        },
        signal: controller.signal,
        redirect: 'follow',
      })

      if (!response.ok) {
        throw new Error(`百度移动版 HTTP ${response.status}`)
      }

      const html = await response.text()

      if (html.includes('百度安全验证') || html.length < 5000) {
        throw new Error('百度移动版被安全验证拦截')
      }

      const results = this.parseBaiduMobileResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('百度移动版解析无结果')
      }
      return results
    } finally {
      clearTimeout(timer)
    }
  }

  private parseBaiduMobileResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []

    const aRegex = /<a[^>]+href="(https?:\/\/(?!m\.baidu\.com|www\.baidu\.com|baidu\.com|bcebos\.com|wappass)[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    let match: RegExpExecArray | null
    const seen = new Set<string>()

    while ((match = aRegex.exec(html)) !== null && results.length < maxResults) {
      const url = match[1]!.replace(/&amp;/g, '&')
      const title = match[2]!.replace(/<[^>]*>/g, '').trim()

      if (!title || title.length < 3 || seen.has(url)) continue

      seen.add(url)
      results.push({ title, url, snippet: '' })
    }

    return results
  }

  // ─── Bing 搜索 ────────────────────────────────────────

  private async searchBing(query: string, maxResults: number): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeout)

    try {
      const url = `${BING_SEARCH_URL}?q=${encodeURIComponent(query)}&count=${maxResults}`
      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Accept': 'text/html,application/xhtml+xml',
        },
        signal: controller.signal,
        redirect: 'follow',
      })

      if (!response.ok) {
        throw new Error(`Bing HTTP ${response.status}`)
      }

      const html = await response.text()
      const results = this.parseBingResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('Bing 解析无结果')
      }
      return results
    } finally {
      clearTimeout(timer)
    }
  }

  private parseBingResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []

    const h2Regex = /<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/gi
    let match: RegExpExecArray | null

    while ((match = h2Regex.exec(html)) !== null && results.length < maxResults) {
      const url = match[1]!
      const title = stripHtmlTags(match[2]!)

      if (!url.startsWith('http') || this.isInternalUrl(url)) continue

      const snippet = this.extractBingSnippet(html, match.index)

      results.push({ title, url, snippet })
    }

    return results
  }

  private extractBingSnippet(html: string, titleIndex: number): string {
    const afterTitle = html.slice(titleIndex, titleIndex + 2000)

    const pMatch = afterTitle.match(/<p[^>]*>([\s\S]*?)<\/p>/i)
    if (pMatch) {
      const text = stripHtmlTags(pMatch[1]!)
      if (text.length > 10) return text
    }

    const captionMatch = afterTitle.match(/class="b_caption"[^>]*>([\s\S]*?)<\/div>/i)
    if (captionMatch) {
      return stripHtmlTags(captionMatch[1]!)
    }

    return ''
  }

  // ─── DuckDuckGo 搜索 ──────────────────────────────────

  private async searchDuckDuckGo(query: string, maxResults: number): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeout)

    try {
      const url = `${DDG_LITE_URL}?q=${encodeURIComponent(query)}`
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml',
        },
        signal: controller.signal,
        redirect: 'follow',
      })

      if (!response.ok) {
        throw new Error(`DuckDuckGo HTTP ${response.status}`)
      }

      const html = await response.text()
      const results = this.parseDuckDuckGoLiteResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('DuckDuckGo 解析无结果')
      }
      return results
    } finally {
      clearTimeout(timer)
    }
  }

  private parseDuckDuckGoLiteResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []

    const linkRegex = /<a[^>]+class="result-link"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    let match: RegExpExecArray | null
    const entries: { url: string; title: string }[] = []

    while ((match = linkRegex.exec(html)) !== null && entries.length < maxResults) {
      const url = this.decodeDuckDuckGoUrl(match[1]!)
      const title = stripHtmlTags(match[2]!)
      if (url && url.startsWith('http')) {
        entries.push({ url, title })
      }
    }

    if (entries.length > 0) {
      const snippetRegex = /<td[^>]+class="result-snippet"[^>]*>([\s\S]*?)<\/td>/gi
      const snippets: string[] = []
      while ((match = snippetRegex.exec(html)) !== null && snippets.length < maxResults) {
        snippets.push(stripHtmlTags(match[1]!))
      }

      for (let i = 0; i < entries.length; i++) {
        results.push({
          title: entries[i]!.title,
          url: entries[i]!.url,
          snippet: snippets[i] ?? '',
        })
      }
      return results
    }

    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
    const linkInRowRegex = /<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i
    const snippetInRowRegex = /<td[^>]*class="result-snippet"[^>]*>([\s\S]*?)<\/td>/i

    while ((match = rowRegex.exec(html)) !== null && results.length < maxResults) {
      const row = match[1]!
      const linkMatch = row.match(linkInRowRegex)
      if (!linkMatch) continue

      const url = linkMatch[1]!
      const title = stripHtmlTags(linkMatch[2]!)
      if (!url.startsWith('http') || this.isInternalUrl(url)) continue

      const snippetMatch = row.match(snippetInRowRegex)
      const snippet = snippetMatch ? stripHtmlTags(snippetMatch[1]!) : ''

      results.push({ title, url, snippet })
    }

    return results
  }

  private decodeDuckDuckGoUrl(redirectUrl: string): string {
    try {
      const url = new URL(redirectUrl, 'https://duckduckgo.com')
      if (url.hostname === 'duckduckgo.com' && url.pathname === '/l/') {
        const uddg = url.searchParams.get('uddg')
        if (uddg) return uddg
      }
      return redirectUrl
    } catch {
      return redirectUrl
    }
  }

  // ─── 通用工具 ─────────────────────────────────────────

  private isInternalUrl(url: string): boolean {
    try {
      const hostname = new URL(url).hostname
      return hostname.includes('baidu.com')
        || hostname.includes('duckduckgo')
        || hostname.includes('bing.com')
        || hostname.includes('microsoft.com')
    } catch {
      return false
    }
  }


}
