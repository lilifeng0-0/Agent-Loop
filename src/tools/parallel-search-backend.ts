/**
 * 并行聚合搜索后端
 *
 * 使用 Promise.allSettled() 同时请求所有搜索引擎（并行扇出），
 * 然后通过 ResultFusion 跨引擎去重 + 评分合并。
 *
 * 支持的搜索源：
 * - 传统引擎：Google（API + HTML 爬虫）、Bing、百度移动版、DuckDuckGo、CDP 浏览器搜索
 * - 社交源：Reddit JSON API、Hacker News API (Algolia)、GitHub Search API
 *
 * 所有社交源均为免费、无需 API Key，请求失败时静默跳过。
 * Google API 需要 GOOGLE_SEARCH_API_KEY + GOOGLE_SEARCH_CX 环境变量（可选，无则降级为 HTML 爬虫）。
 * CDP 浏览器搜索为可选，CDP Proxy 未连接时自动跳过。
 *
 * 评分公式：score = sourcePriority * 1.0 + crossSourceCount * 2.0
 * 其中 sourcePriority: Google=4, Reddit=3, HN=3, GitHub=2, Bing=2, 百度=2, DDG=1
 * crossSourceCount: 同一 URL 在多少个源中出现
 *
 * 安全机制（SSRF 防护）：
 * - CDP 请求（cdpGet/cdpPost）在发起前进行 SSRF 检查
 * - DNS 解析后检查目标 IP 是否为内网/私有地址
 * - 搜索结果 URL 通过 isSsrfSafe() 过滤私有地址
 *
 * 增强功能：
 * - 引擎健康追踪：连续失败的引擎自动挂起，冷却后恢复
 * - 速率限制：每个引擎每分钟最大请求数限制，防止被封 IP
 * - 搜索结果缓存：相同查询 5 分钟内返回缓存结果，避免重复请求
 *
 * @module tools/parallel-search-backend
 */

import type { SearchBackend, SearchResult } from './web-search.js'
import { lookup } from 'node:dns/promises'
import { createLogger } from '../utils/logger.js'
import { stripHtmlTags } from '../utils/html-utils.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('ParallelSearch')

// ─── 常量配置 ──────────────────────────────────────────

const CDP_PROXY_URL = process.env.CDP_PROXY_URL || 'http://127.0.0.1:3456'

/** SearXNG 本地实例地址（默认 http://127.0.0.1:8888） */
const SEARXNG_URL = process.env.SEARXNG_URL || 'http://127.0.0.1:8888'

/** 本地服务白名单：这些 URL 是用户主动配置的本地服务，豁免 SSRF 检查 */
const LOCAL_SERVICE_WHITELIST = [CDP_PROXY_URL, SEARXNG_URL]

const DEFAULT_TIMEOUT = getConfig().tools.searchBackendTimeout
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
const MOBILE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const REDDIT_USER_AGENT = 'EvoForge/1.0 (search-backend)'

const BING_SEARCH_URL = 'https://www.bing.com/search'
const BAIDU_MOBILE_URL = 'https://m.baidu.com/s'
const BAIDU_PC_URL = 'https://www.baidu.com/s'
const DDG_LITE_URL = 'https://lite.duckduckgo.com/lite/'
const REDDIT_SEARCH_URL = 'https://www.reddit.com/search.json'
const HN_SEARCH_URL = 'https://hn.algolia.com/api/v1/search'
const GITHUB_SEARCH_URL = 'https://api.github.com/search/repositories'

// ─── 搜索选项类型 ──────────────────────────────────────

/** 搜索选项 */
export interface SearchOptions {
  /** 时间范围过滤：day、week、month、year */
  timeRange?: string
  /** 搜索类别：general、news、it、science */
  category?: string
  /** 搜索语言：ISO 639-1 代码如 zh、en、ja */
  language?: string
}

// ─── 源适配器接口 ──────────────────────────────────────

/**
 * 搜索源适配器接口
 *
 * 每个搜索引擎/数据源实现此接口，提供独立的搜索能力。
 * 适配器之间互不依赖，失败时静默跳过。
 */
export interface SearchSourceAdapter {
  /** 适配器名称（用于日志和融合标识） */
  readonly name: string
  /** 优先级权重（用于评分加权，值越高权重越大） */
  readonly priority: number
  /** 执行搜索查询 */
  search(query: string, maxResults: number, options?: SearchOptions): Promise<SearchResult[]>
}

// ─── 引擎健康追踪器 ──────────────────────────────────

/**
 * 引擎健康追踪器
 *
 * 追踪每个搜索引擎的连续失败次数和请求频率：
 * - 连续失败超过阈值时挂起引擎，避免反复请求已故障的引擎
 * - 限制每分钟最大请求数，防止被搜索引擎封 IP
 * - 挂起的引擎在冷却期后自动恢复
 */
class EngineHealthTracker {
  /** 连续失败次数上限，超过后挂起引擎 */
  private static readonly MAX_CONSECUTIVE_FAILURES = 3
  /** 引擎挂起冷却时间（毫秒） */
  private static readonly SUSPENSION_COOLDOWN_MS = 5 * 60 * 1000  // 5 分钟
  /** 每个引擎每分钟最大请求数 */
  private static readonly MAX_REQUESTS_PER_MINUTE = 10

  /** 引擎连续失败计数 */
  private readonly failureCounts = new Map<string, number>()
  /** 引擎挂起时间戳 */
  private readonly suspensionTimes = new Map<string, number>()
  /** 引擎请求时间戳（用于速率限制） */
  private readonly requestTimestamps = new Map<string, number[]>()

  /**
   * 检查引擎是否可用（未挂起且未超频）
   *
   * @param engineName 引擎名称
   * @returns 是否可用
   */
  isAvailable(engineName: string): boolean {
    // 检查是否被挂起
    const suspensionTime = this.suspensionTimes.get(engineName)
    if (suspensionTime !== undefined) {
      const elapsed = Date.now() - suspensionTime
      if (elapsed < EngineHealthTracker.SUSPENSION_COOLDOWN_MS) {
        return false
      }
      // 冷却期已过，自动恢复
      this.suspensionTimes.delete(engineName)
      this.failureCounts.delete(engineName)
      logger.info(`引擎 ${engineName} 挂起冷却期已过，自动恢复`)
    }

    // 检查速率限制
    const timestamps = this.requestTimestamps.get(engineName)
    if (timestamps) {
      const oneMinuteAgo = Date.now() - 60_000
      const recentCount = timestamps.filter(t => t > oneMinuteAgo).length
      if (recentCount >= EngineHealthTracker.MAX_REQUESTS_PER_MINUTE) {
        return false
      }
    }

    return true
  }

  /**
   * 记录请求（用于速率限制计数）
   *
   * @param engineName 引擎名称
   */
  recordRequest(engineName: string): void {
    const now = Date.now()
    const timestamps = this.requestTimestamps.get(engineName) ?? []
    const oneMinuteAgo = now - 60_000
    // 只保留最近 1 分钟的时间戳
    const recent = timestamps.filter(t => t > oneMinuteAgo)
    recent.push(now)
    this.requestTimestamps.set(engineName, recent)
  }

  /**
   * 记录成功
   *
   * 成功时重置连续失败计数。
   *
   * @param engineName 引擎名称
   */
  recordSuccess(engineName: string): void {
    this.failureCounts.delete(engineName)
  }

  /**
   * 记录失败，连续失败超过阈值时挂起引擎
   *
   * @param engineName 引擎名称
   */
  recordFailure(engineName: string): void {
    const currentCount = this.failureCounts.get(engineName) ?? 0
    const newCount = currentCount + 1
    this.failureCounts.set(engineName, newCount)

    if (newCount >= EngineHealthTracker.MAX_CONSECUTIVE_FAILURES) {
      this.suspensionTimes.set(engineName, Date.now())
      logger.warn(`引擎 ${engineName} 连续失败 ${newCount} 次，已挂起 ${EngineHealthTracker.SUSPENSION_COOLDOWN_MS / 1000} 秒`)
    }
  }

  /**
   * 获取引擎状态描述（用于日志）
   *
   * @param engineName 引擎名称
   * @returns 状态描述字符串
   */
  getStatus(engineName: string): string {
    const failures = this.failureCounts.get(engineName) ?? 0
    const suspensionTime = this.suspensionTimes.get(engineName)
    const timestamps = this.requestTimestamps.get(engineName) ?? []
    const oneMinuteAgo = Date.now() - 60_000
    const recentRequests = timestamps.filter(t => t > oneMinuteAgo).length

    if (suspensionTime !== undefined) {
      const remainingMs = EngineHealthTracker.SUSPENSION_COOLDOWN_MS - (Date.now() - suspensionTime)
      const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000))
      return `挂起中（剩余 ${remainingSec} 秒，连续失败 ${failures} 次）`
    }

    if (recentRequests >= EngineHealthTracker.MAX_REQUESTS_PER_MINUTE) {
      return `速率受限（${recentRequests}/${EngineHealthTracker.MAX_REQUESTS_PER_MINUTE} 次/分钟）`
    }

    return `正常（连续失败 ${failures} 次，${recentRequests}/${EngineHealthTracker.MAX_REQUESTS_PER_MINUTE} 次/分钟）`
  }
}

// ─── 搜索结果缓存 ────────────────────────────────────

/** 缓存条目 */
interface CacheEntry {
  /** 缓存的搜索结果 */
  results: SearchResult[]
  /** 缓存时间戳 */
  timestamp: number
}

/**
 * 搜索结果缓存
 *
 * 缓存相同查询的搜索结果，避免重复请求搜索引擎：
 * - 默认缓存有效期 5 分钟
 * - 最大缓存条目数 200，超出时淘汰最旧的条目
 * - 缓存键由查询词 + 搜索选项组合生成
 */
class SearchResultCache {
  /** 缓存有效期（毫秒），默认 5 分钟 */
  private static readonly TTL_MS = 5 * 60 * 1000
  /** 最大缓存条目数，防止内存泄漏 */
  private static readonly MAX_ENTRIES = 200

  private readonly cache = new Map<string, CacheEntry>()

  /**
   * 生成缓存键（查询 + 选项的组合）
   *
   * @param query 搜索查询
   * @param options 搜索选项
   * @returns 缓存键字符串
   */
  private makeKey(query: string, options?: SearchOptions): string {
    return `${query}::${options?.timeRange ?? ''}::${options?.category ?? ''}::${options?.language ?? ''}`
  }

  /**
   * 获取缓存结果，过期返回 null
   *
   * @param query 搜索查询
   * @param options 搜索选项
   * @returns 缓存的搜索结果，或 null（未命中/已过期）
   */
  get(query: string, options?: SearchOptions): SearchResult[] | null {
    const key = this.makeKey(query, options)
    const entry = this.cache.get(key)
    if (!entry) return null
    if (Date.now() - entry.timestamp > SearchResultCache.TTL_MS) {
      this.cache.delete(key)
      return null
    }
    return entry.results
  }

  /**
   * 存入缓存，超过最大条目时淘汰最旧的
   *
   * @param query 搜索查询
   * @param options 搜索选项
   * @param results 搜索结果
   */
  set(query: string, options: SearchOptions | undefined, results: SearchResult[]): void {
    const key = this.makeKey(query, options)
    // LRU 淘汰：超过最大条目时删除最旧的
    if (this.cache.size >= SearchResultCache.MAX_ENTRIES) {
      let oldestKey = ''
      let oldestTime = Infinity
      for (const [k, v] of this.cache) {
        if (v.timestamp < oldestTime) {
          oldestTime = v.timestamp
          oldestKey = k
        }
      }
      if (oldestKey) this.cache.delete(oldestKey)
    }
    this.cache.set(key, { results, timestamp: Date.now() })
  }

  /**
   * 清除所有缓存
   */
  clear(): void {
    this.cache.clear()
  }

  /**
   * 获取缓存统计信息
   *
   * @returns 缓存统计
   */
  getStats(): { size: number; maxEntries: number; ttlMs: number } {
    return { size: this.cache.size, maxEntries: SearchResultCache.MAX_ENTRIES, ttlMs: SearchResultCache.TTL_MS }
  }
}

// ─── SSRF 防护工具函数 ─────────────────────────────────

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
 * 本地服务白名单中的 URL 豁免 SSRF 检查。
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

// ─── 通用工具函数 ──────────────────────────────────────

/**
 * SSRF 安全检查（hostname 层面，不做 DNS 解析）
 *
 * 用于搜索结果 URL 过滤，避免将指向内网的 URL 传递给后续处理。
 * 完整的 SSRF 防护（含 DNS rebinding 防御）由 checkSSRF() 提供。
 *
 * @param url 待检查的 URL
 * @returns 是否为 SSRF 安全的 URL（true = 安全，false = 可能指向内网）
 */
function isSsrfSafe(url: string): boolean {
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

/**
 * 检查 URL 是否为搜索引擎内部页面
 *
 * @param url 待检查的 URL
 * @returns 是否为内部 URL
 */
function isInternalUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname
    return hostname.includes('baidu.com')
      || hostname.includes('duckduckgo')
      || hostname.includes('bing.com')
      || hostname.includes('microsoft.com')
      || hostname.includes('reddit.com')
      || hostname.includes('algolia.com')
      || hostname.includes('google.com')
      || hostname.includes('googleapis.com')
      || hostname.includes('googleusercontent.com')
  } catch {
    return false
  }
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
function decodeBingRedirectUrl(url: string): string {
  try {
    const urlObj = new URL(url)
    if (!urlObj.hostname.includes('bing.com')) return url
    const uParam = urlObj.searchParams.get('u')
    if (!uParam) return url

    // Bing 的 u 参数格式为「前缀 + base64 编码的 URL」
    // 前缀如 a1 表示 https，a0 表示 http
    // 必须先去掉前缀再 base64 解码，否则解码结果为乱码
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

/**
 * 解码百度重定向 URL，提取实际目标 URL
 *
 * 百度搜索结果的 URL 可能是重定向 URL，格式如：
 * https://www.baidu.com/link?url=https%3A%2F%2Fwww.example.com%2F
 * 或 https://www.baidu.com/link?url=xxxxx（不可解码的 opaque token）
 *
 * @param url 可能是百度重定向的 URL
 * @returns 解码后的真实 URL，或原始 URL
 */
function decodeBaiduRedirectUrl(url: string): string {
  try {
    const urlObj = new URL(url)
    if (!urlObj.hostname.includes('baidu.com')) return url
    if (urlObj.pathname !== '/link') return url

    const urlParam = urlObj.searchParams.get('url')
    if (!urlParam) return url

    if (urlParam.startsWith('http://') || urlParam.startsWith('https://')) {
      return urlParam
    }
  } catch {
    // 解码失败，返回原始 URL
  }
  return url
}

/**
 * 解码 DuckDuckGo 重定向 URL
 *
 * DuckDuckGo 搜索结果的 URL 是重定向 URL，格式如：
 * //duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.com%2F
 *
 * @param redirectUrl 可能是 DuckDuckGo 重定向的 URL
 * @returns 解码后的真实 URL，或原始 URL
 */
function decodeDuckDuckGoUrl(redirectUrl: string): string {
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

// ─── 查询预处理 ──────────────────────────────────────

/**
 * 分析搜索查询中的时间词，返回简化查询和建议的 timeRange
 *
 * 当查询包含"最新"、"最近"、"今天"等时间词时：
 * - 从查询中移除这些词（避免查询过于具体导致 0 结果）
 * - 返回对应的 timeRange 参数（让搜索引擎按时间过滤）
 *
 * @param query 原始搜索查询
 * @returns 简化后的查询和建议的时间范围
 */
function analyzeTimeRange(query: string): { simplifiedQuery: string; timeRange?: string } {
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

  // 继续去除 LLM 添加的具体日期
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
 * @param query 原始搜索查询
 * @returns 建议的搜索类别（可能为空）
 */
function analyzeCategory(query: string): string | undefined {
  if (/新闻|消息|报道|资讯|快讯|公告|声明|发布|宣布|breaking|news|headline|announcement/i.test(query)) {
    return 'news'
  }
  if (/代码|编程|开发|bug|error|exception|框架|库|API|SDK|github|stackoverflow/i.test(query)) {
    return 'it'
  }
  if (/论文|研究|学术|实验|期刊|paper|research|study|journal|arxiv|doi/i.test(query)) {
    return 'science'
  }
  return undefined
}

/**
 * 从查询文本推断搜索语言
 *
 * 如果查询主要包含中文字符，推断为 zh；日文字符推断为 ja；韩文字符推断为 ko。
 * 否则不指定语言，让搜索引擎自动判断。
 *
 * @param query 搜索查询
 * @returns 推断的 ISO 639-1 语言代码（可能为空）
 */
function detectLanguage(query: string): string | undefined {
  let cjkCount = 0
  let latinCount = 0

  for (const char of query) {
    const code = char.codePointAt(0) ?? 0
    if ((code >= 0x4E00 && code <= 0x9FFF) || (code >= 0x3400 && code <= 0x4DBF) || (code >= 0xF900 && code <= 0xFAFF)) {
      cjkCount++
    } else if ((code >= 0x3040 && code <= 0x309F) || (code >= 0x30A0 && code <= 0x30FF)) {
      cjkCount++
    } else if (code >= 0xAC00 && code <= 0xD7AF) {
      cjkCount++
    } else if ((code >= 0x0041 && code <= 0x007A) || (code >= 0x00C0 && code <= 0x024F)) {
      latinCount++
    }
  }

  const totalChars = cjkCount + latinCount
  if (totalChars === 0) return undefined
  if (cjkCount / totalChars > 0.3) return 'zh'
  return undefined
}

// ─── Bing 搜索适配器 ──────────────────────────────────

/** Bing 搜索适配器 */
class BingSearchAdapter implements SearchSourceAdapter {
  readonly name = 'Bing'
  readonly priority = 2

  async search(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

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
      const results = parseBingResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('Bing 解析无结果')
      }
      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`Bing 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * 解析 Bing 搜索结果 HTML
 *
 * @param html Bing 返回的 HTML
 * @param maxResults 最大结果数
 * @returns 搜索结果列表
 */
function parseBingResults(html: string, maxResults: number): SearchResult[] {
  const results: SearchResult[] = []

  const h2Regex = /<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/gi
  let match: RegExpExecArray | null

  while ((match = h2Regex.exec(html)) !== null && results.length < maxResults) {
    let url = match[1] ?? ''
    const title = stripHtmlTags(match[2] ?? '')

    if (!url.startsWith('http')) continue

    // HTML 中的 URL 包含 &amp; 实体，必须先解码为 &
    url = url.replace(/&amp;/g, '&')

    // 解码 Bing 重定向 URL，提取真实目标 URL
    url = decodeBingRedirectUrl(url)

    // 解码后的 URL 先通过 SSRF 安全检查
    if (!isSsrfSafe(url)) {
      continue
    }

    if (isInternalUrl(url)) continue

    const snippet = extractBingSnippet(html, match.index)

    results.push({ title, url, snippet })
  }

  return results
}

/**
 * 从 Bing 搜索结果 HTML 中提取摘要
 *
 * @param html 完整 HTML
 * @param titleIndex 标题在 HTML 中的位置
 * @returns 摘要文本
 */
function extractBingSnippet(html: string, titleIndex: number): string {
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

// ─── 百度移动版搜索适配器 ──────────────────────────────

/** 百度移动版搜索适配器 */
class BaiduMobileSearchAdapter implements SearchSourceAdapter {
  readonly name = 'BaiduMobile'
  readonly priority = 2

  async search(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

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
        logger.warn('百度移动版被安全验证拦截')
        throw new Error('百度移动版被安全验证拦截')
      }

      const results = parseBaiduMobileResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('百度移动版解析无结果')
      }
      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`百度 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * 解析百度移动版搜索结果 HTML
 *
 * @param html 百度移动版返回的 HTML
 * @param maxResults 最大结果数
 * @returns 搜索结果列表
 */
function parseBaiduMobileResults(html: string, maxResults: number): SearchResult[] {
  const results: SearchResult[] = []
  const seen = new Set<string>()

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

// ─── DuckDuckGo 搜索适配器 ────────────────────────────

/** DuckDuckGo 搜索适配器 */
class DuckDuckGoSearchAdapter implements SearchSourceAdapter {
  readonly name = 'DuckDuckGo'
  readonly priority = 1

  async search(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const maxRetries = 2
    const retryDelayMs = 1500

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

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
        const results = parseDuckDuckGoLiteResults(html, maxResults)
        if (results.length === 0) {
          throw new Error('DuckDuckGo 解析无结果')
        }
        return results
      } catch (err) {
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
function decodeHtmlEntities(html: string): string {
  return html
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
}

/**
 * 解析 DuckDuckGo Lite 搜索结果 HTML
 *
 * @param html DuckDuckGo Lite 返回的 HTML
 * @param maxResults 最大结果数
 * @returns 搜索结果列表
 */
function parseDuckDuckGoLiteResults(html: string, maxResults: number): SearchResult[] {
  const results: SearchResult[] = []
  const seen = new Set<string>()

  // P1 修复：DuckDuckGo Lite HTML 解析增强
  // 问题1：HTML href 属性中的 &amp; 实体未解码，导致 URL 解析失败
  // 问题2：兜底正则要求 https?:// 开头，无法匹配 // 协议相对 URL
  // 问题3：DuckDuckGo 可能移除或更改 result-link class
  // 修复：添加 HTML 实体解码、支持协议相对 URL、增加 nofollow 策略

  // 策略1：匹配含 class='result-link' 或 class="result-link" 的 <a> 标签
  const resultLinkRegex = /<a\s[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null

  while ((match = resultLinkRegex.exec(html)) !== null && results.length < maxResults) {
    const fullTag = match[0] ?? ''
    const title = stripHtmlTags(match[1] ?? '').trim()

    const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
    if (!hrefMatch) continue

    // P1 修复：解码 HTML 实体（&amp; → &），确保 URL 可正确解析
    const rawHref = decodeHtmlEntities(hrefMatch[1] ?? '')
    const url = decodeDuckDuckGoUrl(rawHref)
    if (url && url.startsWith('http') && !seen.has(url) && title.length >= 3) {
      seen.add(url)
      results.push({ title, url, snippet: '' })
    }
  }

  // 如果策略1有结果，尝试提取对应 snippet
  if (results.length > 0) {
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

  // 策略2：尝试 class="result__a" 选择器
  const resultARegex = /<a\s[^>]*class=['"]result__a['"][^>]*>([\s\S]*?)<\/a>/gi
  const resultAEntries: { url: string; title: string }[] = []

  while ((match = resultARegex.exec(html)) !== null && resultAEntries.length < maxResults) {
    const fullTag = match[0] ?? ''
    const title = stripHtmlTags(match[1] ?? '').trim()

    const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
    if (!hrefMatch) continue

    // P1 修复：解码 HTML 实体
    const rawHref = decodeHtmlEntities(hrefMatch[1] ?? '')
    const url = decodeDuckDuckGoUrl(rawHref)
    if (url && url.startsWith('http') && !seen.has(url)) {
      seen.add(url)
      resultAEntries.push({ url, title })
    }
  }

  if (resultAEntries.length > 0) {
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

  // 策略3：尝试 class="result__url" 选择器
  const resultUrlRegex = /<a\s[^>]*class=['"]result__url['"][^>]*>([\s\S]*?)<\/a>/gi
  while ((match = resultUrlRegex.exec(html)) !== null && results.length < maxResults) {
    const fullTag = match[0] ?? ''
    const title = stripHtmlTags(match[1] ?? '').trim()

    const hrefMatch = fullTag.match(/href=["']([^"']+)["']/i)
    if (!hrefMatch) continue

    // P1 修复：解码 HTML 实体
    const rawHref = decodeHtmlEntities(hrefMatch[1] ?? '')
    const url = decodeDuckDuckGoUrl(rawHref)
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

    const rawHref = decodeHtmlEntities(hrefMatch[1] ?? '')
    const url = decodeDuckDuckGoUrl(rawHref)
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

  // 策略5：兜底 — 按 <tr> 行解析
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
  // P1 修复：兼容协议相对 URL（// 开头）和 HTML 实体
  const linkInRowRegex = /<a[^>]+href=["']((?:https?:)?\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i
  const snippetInRowRegex = /<td[^>]+class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i

  while ((match = rowRegex.exec(html)) !== null && results.length < maxResults) {
    const row = match[1] ?? ''
    const linkMatch = row.match(linkInRowRegex)
    if (!linkMatch) continue

    // P1 修复：解码 HTML 实体后再解析 URL
    const rawHref = decodeHtmlEntities(linkMatch[1] ?? '')
    const url = decodeDuckDuckGoUrl(rawHref)
    const title = stripHtmlTags(linkMatch[2] ?? '')
    if (!url.startsWith('http') || isInternalUrl(url) || seen.has(url)) continue

    seen.add(url)
    const snippetMatch = row.match(snippetInRowRegex)
    const snippet = snippetMatch ? stripHtmlTags(snippetMatch[1] ?? '') : ''

    results.push({ title, url, snippet })
  }

  return results
}

// ─── CDP 浏览器搜索适配器 ──────────────────────────────

/** CDP 浏览器搜索适配器（可选，CDP Proxy 未连接时自动跳过） */
class CDPSearchAdapter implements SearchSourceAdapter {
  readonly name = 'CDP'
  readonly priority = 2

  async search(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const health = await cdpGet('/health') as Record<string, unknown> | null
    if (!health?.connected) {
      // P1 修复：CDP Proxy 未连接时给出更明确的降级提示
      throw new Error('CDP Proxy 未连接浏览器。如需使用 CDP 搜索，请确保已启动 CDP Proxy 并开启浏览器远程调试。当前将降级到其他搜索引擎。')
    }

    const searchUrl = `${BAIDU_PC_URL}?wd=${encodeURIComponent(query)}&rn=${maxResults}`

    const newResult = await cdpPost('/new', searchUrl) as Record<string, unknown> | null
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

      const evalResult = await cdpPost(`/eval?target=${targetId}`, extractJs) as Record<string, unknown> | null
      const resultsJson = evalResult?.value

      if (!resultsJson) {
        throw new Error('CDP 提取搜索结果为空')
      }

      const rawResults = JSON.parse(resultsJson as string) as Array<{ title: string; url: string; snippet: string }>
      const results: SearchResult[] = []

      for (const r of rawResults) {
        // 先解码百度重定向 URL，再检查 isInternalUrl
        const decodedUrl = decodeBaiduRedirectUrl(r.url)
        if (isInternalUrl(decodedUrl)) continue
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
      await cdpGet(`/close?target=${targetId}`).catch(() => {})
    }
  }
}

/**
 * CDP GET 请求
 *
 * @param path CDP Proxy 路径
 * @returns 响应数据
 */
async function cdpGet(path: string): Promise<unknown> {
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

/**
 * CDP POST 请求
 *
 * @param path CDP Proxy 路径
 * @param body 请求体
 * @returns 响应数据
 */
async function cdpPost(path: string, body: string): Promise<unknown> {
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

// ─── Reddit 搜索适配器 ────────────────────────────────

/** Reddit JSON API 响应类型 */
interface RedditSearchResponse {
  kind: string
  data: {
    children: RedditPost[]
    after: string | null
    before: string | null
  }
}

/** Reddit 帖子数据 */
interface RedditPost {
  kind: string
  data: {
    title: string
    url: string
    selftext: string
    created_utc: number
    subreddit: string
    permalink: string
    score: number
    num_comments: number
    over_18: boolean
  }
}

/** Reddit 搜索适配器（免费，无需 API Key） */
class RedditSearchAdapter implements SearchSourceAdapter {
  readonly name = 'Reddit'
  readonly priority = 3

  async search(query: string, maxResults: number, options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

    try {
      // 构建时间范围参数
      let timeParam = 'all'
      if (options?.timeRange) {
        const timeRangeMap: Record<string, string> = {
          day: 'day',
          week: 'week',
          month: 'month',
          year: 'year',
        }
        timeParam = timeRangeMap[options.timeRange] ?? 'all'
      }

      const url = `${REDDIT_SEARCH_URL}?q=${encodeURIComponent(query)}&limit=${maxResults}&sort=relevance&t=${timeParam}`
      const response = await fetch(url, {
        headers: {
          'User-Agent': REDDIT_USER_AGENT,
          'Accept': 'application/json',
        },
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`Reddit HTTP ${response.status}`)
      }

      const data = await response.json() as RedditSearchResponse
      const results: SearchResult[] = []
      const seen = new Set<string>()

      for (const child of data.data.children) {
        if (results.length >= maxResults) break

        const post = child.data
        // 过滤 NSFW 内容
        if (post.over_18) continue

        // Reddit 帖子的 url 可能指向图片/视频等非网页内容
        // 如果 url 指向 reddit 自身（permalink），使用完整 permalink
        let resultUrl = post.url
        if (!resultUrl || !resultUrl.startsWith('http')) {
          resultUrl = `https://www.reddit.com${post.permalink}`
        }

        // 跳过重复 URL
        if (seen.has(resultUrl)) continue
        seen.add(resultUrl)

        // 使用 selftext 作为 snippet，截取前 300 字符
        const snippet = post.selftext
          ? post.selftext.substring(0, 300).replace(/\n/g, ' ').trim()
          : ''

        // 转换 created_utc 为 ISO 8601 格式
        const publishedDate = post.created_utc
          ? new Date(post.created_utc * 1000).toISOString()
          : undefined

        results.push({
          title: post.title,
          url: resultUrl,
          snippet,
          publishedDate,
        })
      }

      if (results.length === 0) {
        throw new Error('Reddit 解析无结果')
      }

      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`Reddit 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}

// ─── Hacker News 搜索适配器 ───────────────────────────

/** HN Search API (Algolia) 响应类型 */
interface HNSearchResponse {
  hits: HNHit[]
  nbHits: number
  page: number
  nbPages: number
  hitsPerPage: number
}

/** HN 单条搜索结果 */
interface HNHit {
  objectID: string
  title: string
  url: string
  story_text: string | null
  created_at: string
  created_at_i: number
  points: number
  num_comments: number
  author: string
}

/** Hacker News 搜索适配器（免费，无需 API Key） */
class HackerNewsSearchAdapter implements SearchSourceAdapter {
  readonly name = 'HackerNews'
  readonly priority = 3

  async search(query: string, maxResults: number, options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

    try {
      // 构建查询 URL
      let url = `${HN_SEARCH_URL}?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${maxResults}`

      // 支持时间范围过滤
      if (options?.timeRange) {
        const now = Math.floor(Date.now() / 1000)
        const timeRangeSeconds: Record<string, number> = {
          day: 86400,
          week: 604800,
          month: 2592000,
          year: 31536000,
        }
        const seconds = timeRangeSeconds[options.timeRange]
        if (seconds) {
          const minTimestamp = now - seconds
          url += `&numericFilters=created_at_i>${minTimestamp}`
        }
      }

      const response = await fetch(url, {
        headers: {
          'Accept': 'application/json',
        },
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`HackerNews HTTP ${response.status}`)
      }

      const data = await response.json() as HNSearchResponse
      const results: SearchResult[] = []
      const seen = new Set<string>()

      for (const hit of data.hits) {
        if (results.length >= maxResults) break

        // HN 帖子可能没有外部 URL（Ask HN 类帖子）
        let resultUrl = hit.url
        if (!resultUrl || !resultUrl.startsWith('http')) {
          resultUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`
        }

        if (seen.has(resultUrl)) continue
        seen.add(resultUrl)

        // 使用 story_text 作为 snippet，去除 HTML 标签
        const snippet = hit.story_text
          ? stripHtmlTags(hit.story_text).substring(0, 300).trim()
          : ''

        // created_at 已是 ISO 8601 格式
        const publishedDate = hit.created_at || undefined

        results.push({
          title: hit.title,
          url: resultUrl,
          snippet,
          publishedDate,
        })
      }

      if (results.length === 0) {
        throw new Error('HackerNews 解析无结果')
      }

      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`HackerNews 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}

// ─── GitHub 搜索适配器 ────────────────────────────────

/** GitHub Search API 响应类型 */
interface GitHubSearchResponse {
  total_count: number
  incomplete_results: boolean
  items: GitHubRepo[]
}

/** GitHub 仓库搜索结果 */
interface GitHubRepo {
  id: number
  full_name: string
  html_url: string
  description: string | null
  stargazers_count: number
  forks_count: number
  language: string | null
  updated_at: string
  created_at: string
  topics: string[]
}

/** GitHub 搜索适配器（免费，无需 API Key） */
class GitHubSearchAdapter implements SearchSourceAdapter {
  readonly name = 'GitHub'
  readonly priority = 2

  async search(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

    try {
      const url = `${GITHUB_SEARCH_URL}?q=${encodeURIComponent(query)}&per_page=${maxResults}&sort=stars`
      const response = await fetch(url, {
        headers: {
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': REDDIT_USER_AGENT,
        },
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`GitHub HTTP ${response.status}`)
      }

      const data = await response.json() as GitHubSearchResponse
      const results: SearchResult[] = []
      const seen = new Set<string>()

      for (const repo of data.items) {
        if (results.length >= maxResults) break

        if (seen.has(repo.html_url)) continue
        seen.add(repo.html_url)

        // 使用 full_name 作为 title，附加 star 数和语言信息
        const starInfo = repo.stargazers_count > 0 ? ` ⭐${repo.stargazers_count}` : ''
        const langInfo = repo.language ? ` [${repo.language}]` : ''
        const title = `${repo.full_name}${starInfo}${langInfo}`

        // 使用 description 作为 snippet
        const snippet = repo.description || ''

        // 使用 updated_at 作为发布日期
        const publishedDate = repo.updated_at || undefined

        results.push({
          title,
          url: repo.html_url,
          snippet,
          publishedDate,
        })
      }

      if (results.length === 0) {
        throw new Error('GitHub 解析无结果')
      }

      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`GitHub 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}

// ─── Google 搜索适配器 ────────────────────────────────

/** Google Custom Search JSON API 响应类型 */
interface GoogleSearchResponse {
  items?: GoogleSearchItem[]
  searchInformation?: {
    totalResults?: string
  }
}

/** Google Custom Search 单条结果 */
interface GoogleSearchItem {
  title: string
  link: string
  snippet: string
  formattedUrl?: string
  pagemap?: {
    metatags?: Array<Record<string, string>>
  }
}

/**
 * Google 搜索适配器
 *
 * 支持两种模式（优先 API，降级爬虫）：
 * - 模式 A：Google Custom Search JSON API（需要 API Key + CX）
 *   环境变量：GOOGLE_SEARCH_API_KEY 和 GOOGLE_SEARCH_CX
 *   免费额度：100 次查询/天
 * - 模式 B：Google HTML 爬虫（降级方案，无需 API Key）
 *   注意：Google HTML 结构经常变化，这是脆弱的降级方案
 */
class GoogleSearchAdapter implements SearchSourceAdapter {
  readonly name = 'Google'
  readonly priority = 4  // 最高优先级

  private readonly apiKey: string | undefined
  private readonly cx: string | undefined

  constructor() {
    this.apiKey = process.env.GOOGLE_SEARCH_API_KEY
    this.cx = process.env.GOOGLE_SEARCH_CX
  }

  async search(query: string, maxResults: number, options?: SearchOptions): Promise<SearchResult[]> {
    // 如果有 API Key 和 CX，优先使用 Google Custom Search API
    if (this.apiKey && this.cx) {
      return this.searchViaApi(query, maxResults, options)
    }
    // 降级到 HTML 爬虫
    return this.searchViaHtml(query, maxResults, options)
  }

  /**
   * 通过 Google Custom Search JSON API 搜索
   *
   * @param query 搜索查询
   * @param maxResults 最大结果数
   * @param _options 搜索选项（暂未使用）
   * @returns 搜索结果列表
   */
  private async searchViaApi(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

    try {
      const url = `https://www.googleapis.com/customsearch/v1?key=${this.apiKey}&cx=${this.cx}&q=${encodeURIComponent(query)}&num=${maxResults}`
      const response = await fetch(url, {
        headers: {
          'Accept': 'application/json',
        },
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`Google API HTTP ${response.status}`)
      }

      const data = await response.json() as GoogleSearchResponse

      if (!data.items || data.items.length === 0) {
        throw new Error('Google API 解析无结果')
      }

      const results: SearchResult[] = []
      const seen = new Set<string>()

      for (const item of data.items) {
        if (results.length >= maxResults) break

        const resultUrl = item.link
        if (!resultUrl || !resultUrl.startsWith('http') || seen.has(resultUrl)) continue
        if (!isSsrfSafe(resultUrl)) continue
        if (isInternalUrl(resultUrl)) continue

        seen.add(resultUrl)

        // 尝试从 pagemap.metatags 提取发布日期
        const publishedDate = this.extractPublishedDate(item)

        results.push({
          title: item.title,
          url: resultUrl,
          snippet: item.snippet || '',
          publishedDate,
        })
      }

      if (results.length === 0) {
        throw new Error('Google API 无有效结果')
      }

      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`Google API 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 从 Google Search Item 提取发布日期
   *
   * @param item Google 搜索结果条目
   * @returns ISO 8601 格式的发布日期，或 undefined
   */
  private extractPublishedDate(item: GoogleSearchItem): string | undefined {
    try {
      const metatags = item.pagemap?.metatags
      if (!metatags || metatags.length === 0) return undefined

      const firstMeta = metatags[0]
      if (!firstMeta) return undefined

      // 尝试常见的日期 meta 标签
      const dateStr = firstMeta['article:published_time']
        ?? firstMeta['og:article:published_time']
        ?? firstMeta['datePublished']
        ?? firstMeta['date']

      if (dateStr) {
        const parsed = new Date(dateStr)
        if (!isNaN(parsed.getTime())) {
          return parsed.toISOString()
        }
      }
    } catch {
      // 日期提取失败，忽略
    }
    return undefined
  }

  /**
   * 通过 Google HTML 爬虫搜索（降级方案）
   *
   * 注意：Google HTML 结构经常变化，这是脆弱的降级方案。
   * 解析失败时返回空数组，不抛异常。
   *
   * @param query 搜索查询
   * @param maxResults 最大结果数
   * @param _options 搜索选项（暂未使用）
   * @returns 搜索结果列表
   */
  private async searchViaHtml(query: string, maxResults: number, _options?: SearchOptions): Promise<SearchResult[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT)

    try {
      const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&num=${maxResults}&hl=en`
      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
        redirect: 'follow',
      })

      if (!response.ok) {
        throw new Error(`Google HTML HTTP ${response.status}`)
      }

      const html = await response.text()

      // 检测是否被 Google 拦截（验证码/异常流量检测）
      if (html.includes('captcha') || html.includes('CAPTCHA') || html.includes('unusual traffic') || html.length < 2000) {
        logger.warn('Google HTML 搜索被反爬拦截')
        throw new Error('Google HTML 搜索被反爬拦截')
      }

      const results = this.parseGoogleHtmlResults(html, maxResults)
      if (results.length === 0) {
        throw new Error('Google HTML 解析无结果')
      }
      return results
    } catch (err) {
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`Google HTML 网络请求失败: ${cause?.message ?? err.message}`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 解析 Google 搜索结果 HTML
   *
   * Google 搜索结果页面的关键结构：
   * - 结果容器：<div class="g">
   * - 标题链接：<h3> 内的 <a href="/url?q=...">
   * - 摘要：<div class="VwiC3b"> 或 <span class="st">
   *
   * 注意：Google HTML 结构经常变化，解析失败时返回空数组，不抛异常。
   *
   * @param html Google 返回的 HTML
   * @param maxResults 最大结果数
   * @returns 搜索结果列表
   */
  private parseGoogleHtmlResults(html: string, maxResults: number): SearchResult[] {
    const results: SearchResult[] = []
    const seen = new Set<string>()

    try {
      // 策略1：解析 /url?q= 重定向 URL + <h3> 标题组合
      // Google 搜索结果的 URL 通常以 /url?q= 开头
      const urlRegex = /href="\/url\?q=(https?:[^&"]+)&[^"]*"/g
      const titleRegex = /<h3[^>]*>(.*?)<\/h3>/g
      const snippetRegex = /<div class="VwiC3b[^"]*"[^>]*>(.*?)<\/div>/gs

      // 收集所有 URL
      const urls: string[] = []
      let urlMatch: RegExpExecArray | null
      while ((urlMatch = urlRegex.exec(html)) !== null) {
        const rawUrl = urlMatch[1] ?? ''
        const decodedUrl = decodeURIComponent(rawUrl)
        if (decodedUrl.startsWith('http') && isSsrfSafe(decodedUrl) && !isInternalUrl(decodedUrl)) {
          urls.push(decodedUrl)
        }
      }

      // 收集所有标题
      const titles: string[] = []
      let titleMatch: RegExpExecArray | null
      while ((titleMatch = titleRegex.exec(html)) !== null) {
        const title = stripHtmlTags(titleMatch[1] ?? '').trim()
        if (title.length >= 3) {
          titles.push(title)
        }
      }

      // 收集所有摘要
      const snippets: string[] = []
      let snippetMatch: RegExpExecArray | null
      while ((snippetMatch = snippetRegex.exec(html)) !== null) {
        snippets.push(stripHtmlTags(snippetMatch[1] ?? '').trim())
      }

      // 组合结果：URL、标题、摘要按顺序配对
      const count = Math.min(urls.length, titles.length, maxResults)
      for (let i = 0; i < count; i++) {
        const url = urls[i]
        const title = titles[i]
        if (!url || !title || seen.has(url)) continue
        seen.add(url)
        results.push({
          title,
          url,
          snippet: snippets[i] ?? '',
        })
      }

      // 策略2：如果策略1结果不足，尝试从 <div class="g"> 容器解析
      if (results.length < maxResults) {
        const containerRegex = /<div class="g"[^>]*>([\s\S]*?)<\/div>\s*(?=<div class="g"|<div id="foot")/gi
        let containerMatch: RegExpExecArray | null
        while ((containerMatch = containerRegex.exec(html)) !== null && results.length < maxResults) {
          const container = containerMatch[1] ?? ''

          // 提取链接
          const linkMatch = container.match(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>/i)
          if (!linkMatch) continue
          const url = linkMatch[1] ?? ''
          if (!url || seen.has(url) || !isSsrfSafe(url) || isInternalUrl(url)) continue

          // 提取标题
          const h3Match = container.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)
          const title = h3Match ? stripHtmlTags(h3Match[1] ?? '').trim() : ''
          if (title.length < 3) continue

          // 提取摘要
          const snippetContainerMatch = container.match(/<span class="st[^"]*"[^>]*>([\s\S]*?)<\/span>/i)
            ?? container.match(/<div class="VwiC3b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
          const snippet = snippetContainerMatch ? stripHtmlTags(snippetContainerMatch[1] ?? '').trim() : ''

          seen.add(url)
          results.push({ title, url, snippet })
        }
      }
    } catch (err) {
      // Google HTML 解析失败时返回已收集的结果，不抛异常
      logger.warn(`Google HTML 解析异常: ${err instanceof Error ? err.message : String(err)}`)
    }

    return results
  }
}

// ─── 结果融合器 ──────────────────────────────────────

/** 融合结果条目（带评分） */
interface FusedResult {
  /** 标准化后的 URL（用于去重） */
  normalizedUrl: string
  /** 原始搜索结果 */
  result: SearchResult
  /** 融合评分 */
  score: number
  /** 跨源出现次数 */
  crossSourceCount: number
  /** 合并后的 snippet（取最长的） */
  mergedSnippet: string
}

/**
 * 结果融合器
 *
 * 跨引擎去重 + 评分合并。同一 URL 在多个引擎出现时分数更高。
 *
 * 评分公式：score = sourcePriority * 1.0 + crossSourceCount * 2.0
 */
class ResultFusion {
  /**
   * 融合多个搜索源的结果
   *
   * @param resultSets 各搜索源的结果集
   * @param maxResults 最大返回结果数
   * @returns 融合后的排序结果
   */
  fuse(resultSets: Array<{ source: string; priority: number; results: SearchResult[] }>, maxResults: number): SearchResult[] {
    // URL 标准化 → 融合条目映射
    const fusedMap = new Map<string, FusedResult>()

    for (const resultSet of resultSets) {
      for (const result of resultSet.results) {
        const normalizedUrl = normalizeUrl(result.url)
        if (!normalizedUrl) continue

        // 过滤内部 URL 和 SSRF 不安全的 URL
        if (isInternalUrl(result.url)) continue
        if (!isSsrfSafe(result.url)) continue

        const existing = fusedMap.get(normalizedUrl)
        if (existing) {
          // 同一 URL 已存在：增加跨源计数，合并 snippet（取最长的）
          existing.crossSourceCount += 1
          if (result.snippet.length > existing.mergedSnippet.length) {
            existing.mergedSnippet = result.snippet
          }
        } else {
          // 新 URL：创建融合条目
          fusedMap.set(normalizedUrl, {
            normalizedUrl,
            result,
            score: 0,
            crossSourceCount: 1,
            mergedSnippet: result.snippet,
          })
        }
      }
    }

    // 计算评分
    const fusedResults = Array.from(fusedMap.values())

    // 需要回溯每个融合条目的源优先级
    // 由于同一 URL 可能来自多个源，取最高优先级
    const sourcePriorityMap = new Map<string, number>()
    for (const resultSet of resultSets) {
      for (const result of resultSet.results) {
        const normalizedUrl = normalizeUrl(result.url)
        if (!normalizedUrl) continue
        const current = sourcePriorityMap.get(normalizedUrl) ?? 0
        if (resultSet.priority > current) {
          sourcePriorityMap.set(normalizedUrl, resultSet.priority)
        }
      }
    }

    for (const fused of fusedResults) {
      const sourcePriority = sourcePriorityMap.get(fused.normalizedUrl) ?? 1
      fused.score = sourcePriority * 1.0 + fused.crossSourceCount * 2.0
    }

    // 按分数降序排序
    fusedResults.sort((a, b) => b.score - a.score)

    // 截取 maxResults 条，构建最终结果
    return fusedResults.slice(0, maxResults).map(fused => ({
      title: fused.result.title,
      url: fused.result.url,
      snippet: fused.mergedSnippet,
      publishedDate: fused.result.publishedDate,
    }))
  }
}

/**
 * URL 标准化（用于去重）
 *
 * - 去掉尾部斜杠
 * - 去掉 fragment（#...）
 * - 排序 query 参数
 * - 统一为小写 hostname
 *
 * @param url 原始 URL
 * @returns 标准化后的 URL，或空字符串（如果 URL 无效）
 */
function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url)

    // 统一 hostname 为小写
    parsed.hostname = parsed.hostname.toLowerCase()

    // 去掉 fragment
    parsed.hash = ''

    // 排序 query 参数
    parsed.searchParams.sort()

    // 去掉尾部斜杠（路径为 / 的情况除外）
    if (parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1)
    }

    return parsed.toString()
  } catch {
    return ''
  }
}

// ─── 并行聚合搜索后端 ──────────────────────────────────

/**
 * 并行聚合搜索后端
 *
 * 使用 Promise.allSettled() 同时请求所有搜索引擎（并行扇出），
 * 然后通过 ResultFusion 跨引擎去重 + 评分合并。
 *
 * 所有搜索源都是可选的：请求失败时静默跳过，不影响其他源。
 * CDP 浏览器搜索在 CDP Proxy 未连接时自动跳过。
 *
 * 增强功能：
 * - 引擎健康追踪：连续失败的引擎自动挂起，冷却后恢复
 * - 速率限制：每个引擎每分钟最大请求数限制，防止被封 IP
 * - 搜索结果缓存：相同查询 5 分钟内返回缓存结果，避免重复请求
 */
export class ParallelSearchBackend implements SearchBackend {
  private readonly adapters: SearchSourceAdapter[]
  private readonly fusion: ResultFusion
  private readonly healthTracker: EngineHealthTracker
  private readonly cache: SearchResultCache

  /**
   * 创建并行聚合搜索后端
   *
   * @param adapters 搜索源适配器列表（可选，默认使用所有内置适配器）
   */
  constructor(adapters?: SearchSourceAdapter[]) {
    this.adapters = adapters ?? [
      new GoogleSearchAdapter(),       // 最高优先级
      new RedditSearchAdapter(),
      new HackerNewsSearchAdapter(),
      new GitHubSearchAdapter(),
      new BaiduMobileSearchAdapter(),
      new BingSearchAdapter(),
      new CDPSearchAdapter(),
      new DuckDuckGoSearchAdapter(),
    ]
    this.fusion = new ResultFusion()
    this.healthTracker = new EngineHealthTracker()
    this.cache = new SearchResultCache()
  }

  async search(query: string, maxResults: number, options?: { timeRange?: string; category?: string; language?: string }): Promise<SearchResult[]> {
    const searchOptions: SearchOptions = {
      timeRange: options?.timeRange,
      category: options?.category,
      language: options?.language,
    }

    // 查询预处理
    const { simplifiedQuery, timeRange: detectedTimeRange } = analyzeTimeRange(query)
    const detectedCategory = analyzeCategory(query)
    const detectedLanguage = detectLanguage(query)

    // 优先使用 LLM 传入的参数，其次使用查询中检测到的参数
    const effectiveOptions: SearchOptions = {
      timeRange: searchOptions.timeRange ?? detectedTimeRange,
      category: searchOptions.category ?? detectedCategory,
      language: searchOptions.language ?? detectedLanguage,
    }

    if (simplifiedQuery !== query) {
      logger.info(`查询简化: "${query}" → "${simplifiedQuery}"`)
    }

    // 1. 先查缓存
    const cached = this.cache.get(simplifiedQuery, effectiveOptions)
    if (cached) {
      logger.info(`缓存命中: "${simplifiedQuery}" (${cached.length} 条结果)`)
      return cached
    }

    // 2. 过滤不可用的适配器（挂起或超频的引擎跳过）
    const availableAdapters = this.adapters.filter(adapter =>
      this.healthTracker.isAvailable(adapter.name)
    )

    if (availableAdapters.length === 0) {
      logger.warn('所有搜索引擎均被挂起，等待冷却...')
      return [{
        title: '搜索服务暂不可用',
        url: '',
        snippet: `所有搜索引擎均被挂起（连续失败过多或请求频率过高），请稍后重试。原始查询: "${query}"`,
      }]
    }

    // 输出被挂起的引擎信息
    const suspendedAdapters = this.adapters.filter(adapter =>
      !this.healthTracker.isAvailable(adapter.name)
    )
    if (suspendedAdapters.length > 0) {
      const suspendedInfo = suspendedAdapters.map(a => `${a.name}(${this.healthTracker.getStatus(a.name)})`).join(', ')
      logger.warn(`以下引擎被挂起: ${suspendedInfo}`)
    }

    // 3. 并行扇出（只使用可用适配器）
    const adapterPromises = availableAdapters.map(async (adapter) => {
      // 记录请求（用于速率限制）
      this.healthTracker.recordRequest(adapter.name)

      try {
        const results = await adapter.search(simplifiedQuery, maxResults, effectiveOptions)
        this.healthTracker.recordSuccess(adapter.name)
        logger.info(`${adapter.name} 返回 ${results.length} 条结果`)
        return { source: adapter.name, priority: adapter.priority, results, error: null as string | null }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.healthTracker.recordFailure(adapter.name)
        logger.warn(`${adapter.name} 搜索失败: ${msg}`)
        return { source: adapter.name, priority: adapter.priority, results: [] as SearchResult[], error: msg }
      }
    })

    const settled = await Promise.allSettled(adapterPromises)

    // 4. 收集成功的结果集
    const resultSets: Array<{ source: string; priority: number; results: SearchResult[] }> = []
    const errors: string[] = []

    for (const result of settled) {
      if (result.status === 'fulfilled') {
        const { source, priority, results, error } = result.value
        if (error) {
          errors.push(`${source}: ${error}`)
        }
        if (results.length > 0) {
          resultSets.push({ source, priority, results })
        }
      } else {
        // Promise 本身被 reject（不应发生，因为内部已 catch）
        const msg = result.reason instanceof Error ? result.reason.message : String(result.reason)
        errors.push(`未知错误: ${msg}`)
      }
    }

    // 5. 融合去重评分
    const fusedResults = this.fusion.fuse(resultSets, maxResults)

    // 6. 存入缓存
    if (fusedResults.length > 0) {
      this.cache.set(simplifiedQuery, effectiveOptions, fusedResults)
    }

    // 7. 返回排序后的结果
    if (fusedResults.length === 0) {
      // 所有搜索引擎都失败时返回包含失败原因的伪结果
      logger.warn(`所有搜索引擎均失败: ${errors.join('; ')}，返回错误信息结果`)
      return [{
        title: '搜索服务暂不可用',
        url: '',
        snippet: `所有搜索引擎均未返回结果。建议：1) 简化搜索关键词；2) 稍后重试；3) 不要重复使用相同的搜索查询。原始查询: "${query}"`,
      }]
    }

    logger.info(`融合后返回 ${fusedResults.length} 条结果（来自 ${resultSets.length} 个源）`)
    return fusedResults
  }
}