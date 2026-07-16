/**
 * 多源搜索后端
 *
 * 支持 SearXNG、Bing、CDP 浏览器搜索、百度移动版、DuckDuckGo 五个搜索引擎，
 * 按优先级依次尝试，首个成功即返回。
 *
 * TODO(P3-19): DuckDuckGo 搜索存在多套 HTML 解析器（Lite 版和常规版），
 * 逻辑重叠且维护成本高。建议统一为单一解析器，使用更稳定的 API 接口。
 *
 * 优先级：SearXNG > 百度移动版 > Bing > CDP浏览器 > DuckDuckGo
 * - SearXNG：本地部署的元搜索引擎，聚合 Google/Bing/DuckDuckGo 等多个搜索引擎结果，
 *   质量高且稳定，无反爬虫问题（本机通信）
 * - 百度移动版：中文搜索质量最高，但 URL 提取不稳定
 * - Bing：国内可用且稳定，中文搜索质量好
 * - CDP 浏览器：通过 Chrome DevTools Protocol 在真实浏览器中搜索，
 *   天然绕过反爬虫，支持百度/Google 等所有搜索引擎

 * - DuckDuckGo：隐私优先，但常被反爬虫拦截
 *
 * SearXNG 集成：
 * - 本地部署 SearXNG 实例（默认 http://127.0.0.1:8888）
 * - 通过 JSON API 查询搜索结果
 * - 由 Node.js 后端自动管理 SearXNG 子进程的生命周期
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

import type { SearchBackend, SearchResult } from './web-search.js'
import { lookup } from 'node:dns/promises'
import { createLogger } from '../utils/logger.js'
import { stripHtmlTags } from '../utils/html-utils.js'
import { getConfig } from '../config/loader.js'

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

  // 白名单检查：用户配置的本地服务豁免 SSRF 检查
  for (const whitelistUrl of LOCAL_SERVICE_WHITELIST) {
    try {
      const whitelistParsed = new URL(whitelistUrl)
      // 比较 hostname 和端口（含默认端口推导）
      const whitelistPort = whitelistParsed.port || (whitelistParsed.protocol === 'https:' ? '443' : '80')
      const urlPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
      if (parsed.hostname === whitelistParsed.hostname && urlPort === whitelistPort) {
        return { safe: true }
      }
    } catch {
      // 白名单 URL 格式无效，跳过
    }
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

/** SearXNG 本地实例地址（默认 http://127.0.0.1:8888） */
const SEARXNG_URL = process.env.SEARXNG_URL || 'http://127.0.0.1:8888'

/** 本地服务白名单：这些 URL 是用户主动配置的本地服务，豁免 SSRF 检查 */
const LOCAL_SERVICE_WHITELIST = [
  SEARXNG_URL,      // SearXNG 本地实例
  CDP_PROXY_URL,    // CDP Proxy 本地服务
]

const DEFAULT_TIMEOUT = getConfig().tools.searchBackendTimeout
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
const MOBILE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

export class DuckDuckGoSearchBackend implements SearchBackend {
  private timeout: number

  constructor(timeout = DEFAULT_TIMEOUT) {
    this.timeout = timeout
  }

  async search(query: string, maxResults: number, options?: { timeRange?: string; category?: string; language?: string }): Promise<SearchResult[]> {
    const { timeRange, category, language } = options ?? {}
    const errors: string[] = []

    for (const [name, fn] of [
      ['SearXNG', () => this.searchSearXNG(query, maxResults, timeRange, category, language)],
      ['百度', () => this.searchBaiduMobile(query, maxResults)],
      ['Bing', () => this.searchBing(query, maxResults)],
      ['CDP浏览器', () => this.searchViaCDP(query, maxResults)],
      ['DuckDuckGo', () => this.searchDuckDuckGo(query, maxResults)],
    ] as const) {
      try {
        const results = await fn()
        if (results.length > 0) return results
        errors.push(`${name}: 解析无结果`)

        // SearXNG 返回空结果时，尝试用简化查询重试
        if (name === 'SearXNG') {
          const { simplifiedQuery, timeRange: detectedTimeRange } = this.analyzeTimeRange(query)
          // 优先使用 LLM 传入的 timeRange，其次使用查询中检测到的 timeRange
          const effectiveTimeRange = timeRange ?? detectedTimeRange
          if (simplifiedQuery !== query) {
            logger.info(`SearXNG 原始查询无结果，尝试简化查询: "${query}" → "${simplifiedQuery}"`)
            try {
              const retryResults = await this.searchSearXNG(simplifiedQuery, maxResults, effectiveTimeRange, category, language)
              if (retryResults.length > 0) {
                return retryResults
              }
            } catch (retryErr) {
              const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr)
              logger.warn(`SearXNG 简化查询重试失败: ${retryMsg}`)
            }
          }
        }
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
      title: '搜索服务暂不可用',
      url: '',
      snippet: `所有搜索引擎均未返回结果。建议：1) 简化搜索关键词；2) 稍后重试；3) 不要重复使用相同的搜索查询。原始查询: "${query}"`,
    }]
  }

  // ─── 查询预处理 ──────────────────────────────────────

  /**
   * 分析搜索查询中的时间词，返回简化查询和建议的 timeRange
   *
   * 当查询包含"最新"、"最近"、"今天"等时间词时：
   * - 从查询中移除这些词（避免查询过于具体导致 0 结果）
   * - 返回对应的 timeRange 参数（让 SearXNG 按时间过滤）
   *
   * @param query 原始搜索查询
   * @returns { simplifiedQuery: 简化后的查询, timeRange: 建议的时间范围（可能为空） }
   */
  private analyzeTimeRange(query: string): { simplifiedQuery: string; timeRange?: string } {
    let timeRange: string | undefined
    let simplified = query

    // 检测"最新"、"最近"等时间词 → time_range=month
    if (/最新|最近|近期|latest|recent|new/i.test(query)) {
      timeRange = 'month'
      simplified = simplified.replace(/最新|最近|近期|latest|recent|new/gi, '')
    }
    // 检测"今天"、"今日"等 → time_range=day
    else if (/今天|今日|today/i.test(query)) {
      timeRange = 'day'
      simplified = simplified.replace(/今天|今日|today/gi, '')
    }
    // 检测"本周"、"这周"等 → time_range=week
    else if (/本周|这周|this week/i.test(query)) {
      timeRange = 'week'
      simplified = simplified.replace(/本周|这周|this week/gi, '')
    }
    // 检测"本月"、"这个月"等 → time_range=month
    else if (/本月|这个月|this month/i.test(query)) {
      timeRange = 'month'
      simplified = simplified.replace(/本月|这个月|this month/gi, '')
    }
    // 检测"今年"、"本年度"等 → time_range=year
    else if (/今年|本年度|this year/i.test(query)) {
      timeRange = 'year'
      simplified = simplified.replace(/今年|本年度|this year/gi, '')
    }

    // 继续去除 LLM 添加的具体日期（这些无法映射到 time_range，直接删除）
    simplified = simplified
      .replace(/\d{4}年\d{1,2}月\d{1,2}日/g, '')
      .replace(/\d{4}年\d{1,2}月/g, '')
      .replace(/\d{1,2}月\d{1,2}日/g, '')
      .replace(/\d{4}[-\/]\d{1,2}[-\/]\d{1,2}/g, '')
      .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+\d{1,2},?\s+\d{4}\b/gi, '')
      .replace(/当前|目前|现在/g, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (!simplified || simplified.length < 2) {
      simplified = query
    }

    return { simplifiedQuery: simplified, timeRange }
  }

  /**
   * 分析搜索查询中的类别关键词，返回建议的搜索类别
   *
   * 当查询包含"新闻"、"消息"、"报道"等关键词时，建议使用 news 类别，
   * 让 SearXNG 启用 Google News/Bing News 等新闻引擎，结果按时间排序。
   *
   * @param query 原始搜索查询
   * @returns 建议的搜索类别（可能为空，表示使用默认的 general）
   */
  private analyzeCategory(query: string): string | undefined {
    // 检测新闻类关键词 → categories=news
    if (/新闻|消息|报道|资讯|快讯|公告|声明|发布|宣布|breaking|news|headline|announcement/i.test(query)) {
      return 'news'
    }
    // 检测技术类关键词 → categories=it
    if (/代码|编程|开发|bug|error|exception|框架|库|API|SDK|github|stackoverflow/i.test(query)) {
      return 'it'
    }
    // 检测学术类关键词 → categories=science
    if (/论文|研究|学术|实验|期刊|paper|research|study|journal|arxiv|doi/i.test(query)) {
      return 'science'
    }
    return undefined
  }

  /**
   * 从查询文本推断搜索语言
   *
   * 如果查询主要包含中文字符，推断为 zh；日文字符推断为 ja；韩文字符推断为 ko。
   * 否则不指定语言，让搜索引擎自动判断。这个推断是近似的，但足以改善搜索结果的语言相关性。
   *
   * @param query 搜索查询
   * @returns 推断的 ISO 639-1 语言代码（可能为空，表示不指定语言）
   */
  private detectLanguage(query: string): string | undefined {
    // 统计不同类型字符的数量
    let cjkCount = 0  // 中日韩字符
    let latinCount = 0  // 拉丁字符

    for (const char of query) {
      const code = char.codePointAt(0) ?? 0
      // CJK Unified Ideographs: U+4E00..U+9FFF
      // CJK Unified Ideographs Extension: U+3400..U+4DBF
      // CJK Compatibility Ideographs: U+F900..U+FAFF
      if ((code >= 0x4E00 && code <= 0x9FFF) || (code >= 0x3400 && code <= 0x4DBF) || (code >= 0xF900 && code <= 0xFAFF)) {
        cjkCount++
      }
      // Hiragana: U+3040..U+309F, Katakana: U+30A0..U+30FF
      else if ((code >= 0x3040 && code <= 0x309F) || (code >= 0x30A0 && code <= 0x30FF)) {
        cjkCount++  // 日文字符也算 CJK
      }
      // Hangul: U+AC00..U+D7AF
      else if (code >= 0xAC00 && code <= 0xD7AF) {
        cjkCount++  // 韩文字符也算 CJK
      }
      // Latin: Basic + Extended
      else if ((code >= 0x0041 && code <= 0x007A) || (code >= 0x00C0 && code <= 0x024F)) {
        latinCount++
      }
    }

    // 如果 CJK 字符占比超过 30%，推断为中文
    const totalChars = cjkCount + latinCount
    if (totalChars === 0) return undefined
    if (cjkCount / totalChars > 0.3) return 'zh'
    return undefined  // 拉丁字符为主，不指定语言（让搜索引擎自动判断）
  }

  // ─── SearXNG 搜索 ──────────────────────────────────────

  /**
   * 通过 SearXNG 本地实例搜索
   *
   * SearXNG 是元搜索引擎，聚合 Google/Bing/DuckDuckGo 等多个搜索引擎结果。
   * 本地部署的 SearXNG 实例通过 JSON API 提供搜索服务。
   *
   * 优势：
   * - 聚合多个搜索引擎，结果质量高
   * - 本机通信，无反爬虫问题
   * - JSON API 返回结构化数据，解析可靠
   *
   * @param query 搜索查询词
   * @param maxResults 最大结果数
   * @param timeRange 时间范围过滤（可选）
   * @param category 搜索类别（可选）：general、news、it、science
   * @param language 搜索语言（可选）：ISO 639-1 代码如 zh、en、ja
   * @returns 搜索结果列表
   */
  private async searchSearXNG(query: string, maxResults: number, timeRange?: string, category?: string, language?: string): Promise<SearchResult[]> {
    // 预处理：分析查询中的时间词，将时间词转为 timeRange 参数而非简单删除
    const { simplifiedQuery, timeRange: detectedTimeRange } = this.analyzeTimeRange(query)
    // 优先使用 LLM 传入的 timeRange，其次使用查询中检测到的 timeRange
    const effectiveTimeRange = timeRange ?? detectedTimeRange
    if (simplifiedQuery !== query) {
      logger.info(`SearXNG 查询简化: "${query}" → "${simplifiedQuery}"`)
    }
    if (effectiveTimeRange) {
      logger.info(`SearXNG 时间过滤: time_range=${effectiveTimeRange}`)
    }

    // 类别检测：优先使用 LLM 传入的 category，其次使用查询中检测到的 category
    const detectedCategory = this.analyzeCategory(query)
    const effectiveCategory = category ?? detectedCategory
    if (effectiveCategory) {
      logger.info(`SearXNG 类别过滤: categories=${effectiveCategory}`)
    }

    // 语言检测：优先使用 LLM 传入的 language，其次使用查询文本推断的语言
    const detectedLanguage = this.detectLanguage(query)
    const effectiveLanguage = language ?? detectedLanguage
    if (effectiveLanguage) {
      logger.info(`SearXNG 语言过滤: language=${effectiveLanguage}`)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000) // 15秒超时（首次查询需更长时间）

    try {
      const timeRangeParam = effectiveTimeRange ? `&time_range=${encodeURIComponent(effectiveTimeRange)}` : ''
      const categoryParam = effectiveCategory ? `&categories=${encodeURIComponent(effectiveCategory)}` : ''
      const languageParam = effectiveLanguage ? `&language=${encodeURIComponent(effectiveLanguage)}` : ''
      const url = `${SEARXNG_URL}/search?q=${encodeURIComponent(simplifiedQuery)}&format=json&pageno=1${timeRangeParam}${categoryParam}${languageParam}`

      const response = await fetch(url, {
        headers: {
          'Accept': 'application/json',
          'X-Forwarded-For': '127.0.0.1',
          'X-Real-IP': '127.0.0.1',
        },
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`SearXNG HTTP ${response.status}`)
      }

      const data = await response.json() as SearXNGResponse

      if (!data.results || !Array.isArray(data.results) || data.results.length === 0) {
        throw new Error('SearXNG 解析无结果')
      }

      const results: SearchResult[] = []
      const seen = new Set<string>()

      for (const item of data.results) {
        if (results.length >= maxResults) break

        const itemUrl = item.url ?? ''
        const itemTitle = item.title ?? ''
        const itemContent = item.content ?? ''

        // 过滤无效结果
        if (!itemUrl || !itemTitle || !itemUrl.startsWith('http')) continue
        if (seen.has(itemUrl)) continue

        // 过滤内部 URL（搜索引擎自身页面）
        if (this.isInternalUrl(itemUrl)) continue

        seen.add(itemUrl)
        results.push({
          title: itemTitle,
          url: itemUrl,
          snippet: itemContent,
          publishedDate: item.publishedDate ?? undefined,
        })
      }

      if (results.length === 0) {
        throw new Error('SearXNG 过滤后无有效结果')
      }

      logger.info(`SearXNG 返回 ${results.length} 条结果（原始 ${data.results.length} 条）`)
      return results
    } catch (err) {
      // 铁律5 修复：处理 Node.js fetch 网络错误（TypeError: fetch failed）
      // 根因：Node.js fetch 在 DNS 解析失败、连接拒绝等场景下抛出 TypeError，
      // 原始错误消息 "fetch failed" 不友好，需要提取 cause.message 提供更详细信息
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`SearXNG 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  // ─── CDP 浏览器搜索 ────────────────────────────────────

  private async searchViaCDP(query: string, maxResults: number): Promise<SearchResult[]> {
    const health = await this.cdpGet('/health') as Record<string, unknown> | null
    if (!health?.connected) {
      // P1 修复：CDP Proxy 未连接时给出更明确的降级提示
      // 区分 SSRF 拦截和 Proxy 未运行两种情况
      throw new Error('CDP Proxy 未连接浏览器。如需使用 CDP 搜索，请确保：1) 已启动 CDP Proxy (默认端口 3456)；2) 浏览器已开启远程调试。当前将降级到其他搜索引擎。')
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
        // P1-4 修复：先解码百度重定向 URL，再检查 isInternalUrl
        // 百度搜索结果的 URL 可能是重定向 URL（www.baidu.com/link?url=...），
        // 直接检查 isInternalUrl 会因 hostname 包含 baidu.com 而误判为内部 URL，
        // 但实际这些 URL 指向外部站点
        const decodedUrl = this.decodeBaiduRedirectUrl(r.url)
        if (this.isInternalUrl(decodedUrl)) continue
        results.push({
          title: r.title,
          url: decodedUrl,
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
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
          'Cache-Control': 'no-cache',
          'Pragma': 'no-cache',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          'Sec-Fetch-User': '?1',
          'Upgrade-Insecure-Requests': '1',
        },
        signal: controller.signal,
        redirect: 'follow',
      })

      if (!response.ok) {
        throw new Error(`百度移动版 HTTP ${response.status}`)
      }

      const html = await response.text()

      // 检测安全验证拦截或页面过短（可能是验证页）
      if (html.includes('百度安全验证') || html.includes('验证码') || html.length < 5000) {
        logger.warn('百度移动版被安全验证拦截，将降级到其他搜索引擎')
        throw new Error('百度移动版被安全验证拦截')
      }

      const results = this.parseBaiduMobileResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('百度移动版解析无结果')
      }
      return results
    } catch (err) {
      // 铁律5 修复：处理 Node.js fetch 网络错误（TypeError: fetch failed）
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`百度 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  private parseBaiduMobileResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []
    const seen = new Set<string>()

    // P0-4 修复：百度移动版搜索结果的 HTML 结构变化
    // 旧版：搜索结果的 <a> 标签 href 直接指向外部 URL
    // 新版：所有 <a> 标签的 href 都指向百度内部域名（m.baidu.com 等），
    //       真实 URL 存储在父级 <div> 的 mu 属性中
    // 修复方案：优先从 mu 属性提取真实 URL，再从 <a> 标签提取标题

    // 策略1：从 mu 属性提取真实 URL（新版百度移动版）
    const muRegex = /<div[^>]+mu="(https?:\/\/(?!m\.baidu\.com|www\.baidu\.com|baidu\.com|bcebos\.com|wappass|senode\.baidu\.com)[^"]+)"[^>]*>([\s\S]*?)<\/div>/gi
    let match: RegExpExecArray | null

    while ((match = muRegex.exec(html)) !== null && results.length < maxResults) {
      const url = (match[1] ?? '').replace(/&amp;/g, '&')
      const container = match[2] ?? ''

      // 从容器中提取标题
      const h3Match = container.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)
      const title = h3Match
        ? (h3Match[1] ?? '').replace(/<[^>]*>/g, '').trim()
        : container.replace(/<[^>]*>/g, '').trim().substring(0, 100)

      if (!url || !title || title.length < 3 || seen.has(url)) continue

      // 提取摘要
      const absMatch = container.match(/class="[^"]*c-abstract[^"]*"[^>]*>([\s\S]*?)</i)
        ?? container.match(/class="[^"]*c-color-text[^"]*"[^>]*>([\s\S]*?)</i)
      const snippet = absMatch
        ? (absMatch[1] ?? '').replace(/<[^>]*>/g, '').trim()
        : ''

      seen.add(url)
      results.push({ title, url, snippet })
    }

    if (results.length > 0) return results

    // 策略2：旧版解析（从 <a> 标签 href 直接提取外部 URL）
    const aRegex = /<a[^>]+href=["'](https?:\/\/(?!m\.baidu\.com|www\.baidu\.com|baidu\.com|bcebos\.com|wappass)[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi

    while ((match = aRegex.exec(html)) !== null && results.length < maxResults) {
      const url = (match[1] ?? '').replace(/&amp;/g, '&')
      const title = (match[2] ?? '').replace(/<[^>]*>/g, '').trim()

      if (!url || !title || title.length < 3 || seen.has(url)) continue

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
    } catch (err) {
      // 铁律5 修复：处理 Node.js fetch 网络错误（TypeError: fetch failed）
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`Bing 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  private parseBingResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []

    const h2Regex = /<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/gi
    let match: RegExpExecArray | null

    while ((match = h2Regex.exec(html)) !== null && results.length < maxResults) {
      let url = match[1] ?? ''
      const title = stripHtmlTags(match[2] ?? '')

      if (!url.startsWith('http')) continue

      // P0-4 修复：HTML 中的 URL 包含 &amp; 实体，必须先解码为 &
      // 否则 new URL() 无法正确解析参数（如 &amp;u=xxx 不会被识别为 u 参数）
      url = url.replace(/&amp;/g, '&')

      // 解码 Bing 重定向 URL，提取真实目标 URL
      url = this.decodeBingRedirectUrl(url)

      // P0-3 修复：解码后的 URL 先通过 SSRF 安全检查
      // 防止恶意构造的 u 参数指向内网地址
      if (!this.isSsrfSafe(url)) {
        continue
      }

      if (this.isInternalUrl(url)) continue

      const snippet = this.extractBingSnippet(html, match.index)

      results.push({ title, url, snippet })
    }

    return results
  }

  /**
   * 解码 Bing 重定向 URL，提取实际目标 URL
   *
   * Bing 搜索结果的 URL 是重定向 URL，格式如：
   * https://www.bing.com/ck/a?...&u=a1aHR0cHM6Ly93d3cuZXhhbXBsZS5jb20v
   * 其中 u 参数是 base64 编码的实际目标 URL，前缀 a1 表示 https
   *
   * @param url 可能是 Bing 重定向的 URL
   * @returns 解码后的真实 URL，或原始 URL（如果不是重定向 URL）
   */
  private decodeBingRedirectUrl(url: string): string {
    try {
      const urlObj = new URL(url)
      // 仅处理 Bing 重定向 URL
      if (!urlObj.hostname.includes('bing.com')) return url
      const uParam = urlObj.searchParams.get('u')
      if (!uParam) return url

      // P0-4 修复：Bing 的 u 参数格式为「前缀 + base64 编码的 URL」
      // 前缀如 a1 表示 https，a0 表示 http
      // 必须先去掉前缀再 base64 解码，否则解码结果为乱码
      // 错误做法：Buffer.from(uParam, 'base64') → 乱码 → replace(/^[a-z]\d/, '')
      // 正确做法：先 replace(/^[a-z]\d/, '') 去掉前缀 → Buffer.from(base64Part, 'base64')
      const base64Part = uParam.replace(/^[a-z]\d/, '')
      const decoded = Buffer.from(base64Part, 'base64').toString('utf-8')
      if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
        return decoded
      }
    } catch {
      // 解码失败，返回原始 URL
    }
    return url
  }

  private extractBingSnippet(html: string, titleIndex: number): string {
    const afterTitle = html.slice(titleIndex, titleIndex + 2000)

    const pMatch = afterTitle.match(/<p[^>]*>([\s\S]*?)<\/p>/i)
    if (pMatch) {
      const text = stripHtmlTags(pMatch[1] ?? '')
      if (text.length > 10) return text
    }

    const captionMatch = afterTitle.match(/class="b_caption"[^>]*>([\s\S]*?)<\/div>/i)
    if (captionMatch) {
      return stripHtmlTags(captionMatch[1] ?? '')
    }

    return ''
  }

  // ─── DuckDuckGo 搜索 ──────────────────────────────────

  private async searchDuckDuckGo(query: string, maxResults: number): Promise<SearchResult[]> {
    const maxRetries = 2
    const retryDelayMs = 1500

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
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

        // 202 表示异步处理中，需要重试
        if (response.status === 202) {
          if (attempt < maxRetries) {
            logger.info(`DuckDuckGo 返回 202，第 ${attempt + 1} 次重试...`)
            await new Promise(r => setTimeout(r, retryDelayMs))
            continue
          }
          throw new Error('DuckDuckGo 持续返回 202，重试耗尽')
        }

        if (!response.ok) {
          throw new Error(`DuckDuckGo HTTP ${response.status}`)
        }

        const html = await response.text()
        const results = this.parseDuckDuckGoLiteResults(html, maxResults)
        if (results.length === 0) {
          throw new Error('DuckDuckGo 解析无结果')
        }
        return results
      } catch (err) {
        // 铁律5 修复：处理 Node.js fetch 网络错误（TypeError: fetch failed）
        if (err instanceof TypeError) {
          const cause = (err as TypeError & { cause?: Error }).cause
          throw new Error(`DuckDuckGo 网络请求失败: ${cause?.message ?? err.message}`)
        }
        throw err
      } finally {
        clearTimeout(timer)
      }
    }

    throw new Error('DuckDuckGo 重试耗尽')
  }

  private parseDuckDuckGoLiteResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []
    const seen = new Set<string>()

    // P1 修复：DuckDuckGo Lite HTML 解析增强
    // 问题1：HTML href 属性中的 &amp; 实体未解码，导致 URL 解析失败
    // 问题2：策略4 兜底正则要求 https?:// 开头，无法匹配 // 协议相对 URL
    // 问题3：DuckDuckGo 可能移除或更改 result-link class
    // 修复：添加 HTML 实体解码、支持协议相对 URL、增加 nofollow 策略

    // 策略1：匹配含 class='result-link' 或 class="result-link" 的 <a> 标签
    // 不区分属性顺序和引号类型
    const resultLinkRegex = /<a\s[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/gi
    let match: RegExpExecArray | null

    while ((match = resultLinkRegex.exec(html)) !== null && results.length < maxResults) {
      const fullTag = match[0] ?? ''
      const title = stripHtmlTags(match[1] ?? '').trim()

      // 从整个 <a> 标签中提取 href（不区分引号类型）
      const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
      if (!hrefMatch) continue

      // P1 修复：解码 HTML 实体（&amp; → &），确保 URL 可正确解析
      const rawHref = this.decodeHtmlEntities(hrefMatch[1] ?? '')
      const url = this.decodeDuckDuckGoUrl(rawHref)
      if (url && url.startsWith('http') && !seen.has(url) && title.length >= 3) {
        seen.add(url)
        results.push({ title, url, snippet: '' })
      }
    }

    // 如果策略1有结果，尝试提取对应 snippet
    if (results.length > 0) {
      // snippet 的 class 也用单引号，需要兼容
      const snippetRegex = /<td[^>]+class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi
      const snippets: string[] = []
      while ((match = snippetRegex.exec(html)) !== null && snippets.length < maxResults) {
        snippets.push(stripHtmlTags(match[1] ?? ''))
      }
      for (let i = 0; i < results.length; i++) {
        const existing = results[i]
        if (!existing) continue
        results[i] = { title: existing.title, url: existing.url, snippet: snippets[i] ?? '' }
      }
      return results
    }

    // 策略2：尝试 class="result__a" 选择器（新版 DuckDuckGo，不区分引号和属性顺序）
    const resultARegex = /<a\s[^>]*class=['"]result__a['"][^>]*>([\s\S]*?)<\/a>/gi
    const resultAEntries: { url: string; title: string }[] = []

    while ((match = resultARegex.exec(html)) !== null && resultAEntries.length < maxResults) {
      const fullTag = match[0] ?? ''
      const title = stripHtmlTags(match[1] ?? '').trim()

      const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
      if (!hrefMatch) continue

      // P1 修复：解码 HTML 实体
      const rawHref = this.decodeHtmlEntities(hrefMatch[1] ?? '')
      const url = this.decodeDuckDuckGoUrl(rawHref)
      if (url && url.startsWith('http') && !seen.has(url)) {
        seen.add(url)
        resultAEntries.push({ url, title })
      }
    }

    if (resultAEntries.length > 0) {
      // 尝试提取 class="result__snippet" 的 snippet
      const snippetARegex = /<[a-z]+[^>]+class=['"]result__snippet['"][^>]*>([\s\S]*?)<\/[a-z]+>/gi
      const snippetsA: string[] = []
      while ((match = snippetARegex.exec(html)) !== null && snippetsA.length < maxResults) {
        snippetsA.push(stripHtmlTags(match[1] ?? ''))
      }
      for (let i = 0; i < resultAEntries.length; i++) {
        const entry = resultAEntries[i]
        if (!entry) continue
        results.push({
          title: entry.title,
          url: entry.url,
          snippet: snippetsA[i] ?? '',
        })
      }
      return results
    }

    // 策略3：尝试 class="result__url" 选择器（不区分引号和属性顺序）
    const resultUrlRegex = /<a\s[^>]*class=['"]result__url['"][^>]*>([\s\S]*?)<\/a>/gi
    while ((match = resultUrlRegex.exec(html)) !== null && results.length < maxResults) {
      const fullTag = match[0] ?? ''
      const title = stripHtmlTags(match[1] ?? '').trim()

      const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
      if (!hrefMatch) continue

      // P1 修复：解码 HTML 实体
      const rawHref = this.decodeHtmlEntities(hrefMatch[1] ?? '')
      const url = this.decodeDuckDuckGoUrl(rawHref)
      if (url && url.startsWith('http') && !seen.has(url)) {
        seen.add(url)
        results.push({ title, url, snippet: '' })
      }
    }

    if (results.length > 0) return results

    // 策略4：P1 新增 — 匹配 rel="nofollow" 的 <a> 标签
    // DuckDuckGo Lite 对搜索结果链接使用 rel="nofollow"，这是最稳定的标识
    const nofollowRegex = /<a\s[^>]*rel=['"]nofollow['"][^>]*>([\s\S]*?)<\/a>/gi
    while ((match = nofollowRegex.exec(html)) !== null && results.length < maxResults) {
      const fullTag = match[0] ?? ''
      const title = stripHtmlTags(match[1] ?? '').trim()

      const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
      if (!hrefMatch) continue

      // 解码 HTML 实体
      const rawHref = this.decodeHtmlEntities(hrefMatch[1] ?? '')
      const url = this.decodeDuckDuckGoUrl(rawHref)
      if (url && url.startsWith('http') && !seen.has(url) && title.length >= 3) {
        seen.add(url)
        results.push({ title, url, snippet: '' })
      }
    }

    if (results.length > 0) {
      // 尝试提取对应 snippet
      const snippetRegex = /<td[^>]+class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi
      const snippets: string[] = []
      let snippetMatch: RegExpExecArray | null
      while ((snippetMatch = snippetRegex.exec(html)) !== null && snippets.length < maxResults) {
        snippets.push(stripHtmlTags(snippetMatch[1] ?? ''))
      }
      for (let i = 0; i < results.length; i++) {
        const existing = results[i]
        if (!existing) continue
        results[i] = { title: existing.title, url: existing.url, snippet: snippets[i] ?? existing.snippet }
      }
      return results
    }

    // 策略5：兜底 — 按 <tr> 行解析（兼容无明确 class 的页面结构）
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
    // P1 修复：兼容协议相对 URL（// 开头）和 HTML 实体
    const linkInRowRegex = /<a[^>]+href=["']((?:https?:)?\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i
    const snippetInRowRegex = /<td[^>]+class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i

    while ((match = rowRegex.exec(html)) !== null && results.length < maxResults) {
      const row = match[1] ?? ''
      const linkMatch = row.match(linkInRowRegex)
      if (!linkMatch) continue

      // P1 修复：解码 HTML 实体后再解析 URL
      const rawHref = this.decodeHtmlEntities(linkMatch[1] ?? '')
      const url = this.decodeDuckDuckGoUrl(rawHref)
      const title = stripHtmlTags(linkMatch[2] ?? '')
      if (!url.startsWith('http') || this.isInternalUrl(url) || seen.has(url)) continue

      seen.add(url)
      const snippetMatch = row.match(snippetInRowRegex)
      const snippet = snippetMatch ? stripHtmlTags(snippetMatch[1] ?? '') : ''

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

  /**
   * 解码 HTML 实体
   *
   * 从 HTML 属性中提取的 URL 可能包含 HTML 实体（如 &amp; &lt; &gt; &quot;），
   * 必须先解码才能正确解析 URL。
   *
   * @param html HTML 属性值（可能包含实体）
   * @returns 解码后的纯文本
   */
  private decodeHtmlEntities(html: string): string {
    return html
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x27;/g, "'")
  }

  // ─── 通用工具 ─────────────────────────────────────────

  /**
   * P0-3 修复：SSRF 安全检查
   *
   * 对 URL 进行简单的私有 IP 地址检查，防止恶意构造的 Bing u 参数
   * 指向内网地址（SSRF 攻击）。
   *
   * 注意：此方法仅做 hostname 层面的简单检查，不做 DNS 解析。
   * 完整的 SSRF 防护（含 DNS rebinding 防御）由 checkSSRF() 提供，
   * 用于实际发起 HTTP 请求的场景。此处用于搜索结果 URL 过滤，
   * 避免将指向内网的 URL 传递给后续处理。
   *
   * @param url 待检查的 URL
   * @returns 是否为 SSRF 安全的 URL（true = 安全，false = 可能指向内网）
   */
  private isSsrfSafe(url: string): boolean {
    try {
      const hostname = new URL(url).hostname.toLowerCase()
      // 回环地址
      if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
        return false
      }
      // A 类私有：10.0.0.0/8
      if (hostname.startsWith('10.')) {
        return false
      }
      // B 类私有：172.16.0.0/12（172.16.x.x ~ 172.31.x.x）
      if (hostname.startsWith('172.')) {
        const secondOctet = parseInt(hostname.split('.')[1] ?? '', 10)
        if (!isNaN(secondOctet) && secondOctet >= 16 && secondOctet <= 31) {
          return false
        }
      }
      // C 类私有：192.168.0.0/16
      if (hostname.startsWith('192.168.')) {
        return false
      }
      // 链路本地：169.254.0.0/16
      if (hostname.startsWith('169.254.')) {
        return false
      }
      // IPv6 回环
      if (hostname === '::1' || hostname === '::') {
        return false
      }
      // IPv6 唯一本地地址 fc00::/7
      if (hostname.startsWith('fc') || hostname.startsWith('fd') || hostname.startsWith('FC') || hostname.startsWith('FD')) {
        return false
      }
      return true
    } catch {
      return false
    }
  }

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

  /**
   * 解码百度重定向 URL，提取实际目标 URL
   *
   * 百度搜索结果的 URL 可能是重定向 URL，格式如：
   * https://www.baidu.com/link?url=https%3A%2F%2Fwww.example.com%2F
   * 或 https://www.baidu.com/link?url=xxxxx（不可解码的 opaque token）
   *
   * 当 url 参数包含可解码的 http/https 目标 URL 时，返回解码后的 URL；
   * 否则返回原始 URL（由 isInternalUrl 判定为内部 URL 并过滤）。
   *
   * @param url 可能是百度重定向的 URL
   * @returns 解码后的真实 URL，或原始 URL（如果不是可解码的重定向 URL）
   */
  private decodeBaiduRedirectUrl(url: string): string {
    try {
      const urlObj = new URL(url)
      // 仅处理百度重定向 URL
      if (!urlObj.hostname.includes('baidu.com')) return url
      if (urlObj.pathname !== '/link') return url

      const urlParam = urlObj.searchParams.get('url')
      if (!urlParam) return url

      // 百度重定向 URL 的 url 参数可能包含实际目标 URL
      if (urlParam.startsWith('http://') || urlParam.startsWith('https://')) {
        return urlParam
      }
    } catch {
      // 解码失败，返回原始 URL
    }
    return url
  }
}

/**
 * SearXNG JSON API 响应类型
 *
 * 参考：https://docs.searxng.org/dev/search_api.html
 */
interface SearXNGResponse {
  /** 搜索查询词 */
  query: string
  /** 结果总数 */
  number_of_results: number
  /** 搜索结果列表 */
  results: SearXNGResult[]
  /** 建议词 */
  suggestions: string[]
  /** 不正确的查询词修正 */
  corrections: string[]
  /** 无限滚动下一页 URL */
  next_page: string | null
}

/** SearXNG 单条搜索结果 */
interface SearXNGResult {
  /** 结果 URL */
  url: string
  /** 结果标题 */
  title: string
  /** 结果摘要 */
  content: string
  /** 来源引擎 */
  engine: string
  /** 相关性评分 */
  score: number
  /** 结果类别（general, images, news 等） */
  category: string
  /** 发布日期 */
  publishedDate: string | null
}
