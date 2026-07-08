/**
 * SSRF 防护工具模块
 *
 * 提供 URL 安全校验功能，阻止对内网地址、回环地址、链路本地地址和
 * 云元数据端点的请求，防止服务器端请求伪造（SSRF）攻击。
 *
 * 防护范围：
 * - 私有 IP 地址段：10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
 * - 回环地址：127.0.0.0/8, ::1
 * - 链路本地地址：169.254.0.0/16, fe80::/10
 * - 云元数据端点：169.254.169.254
 *
 * 注意：此模块使用 URL 解析而非正则匹配，并考虑 DNS 重绑定攻击场景。
 * 对于 DNS 重绑定防护，建议在 DNS 解析后再次校验 IP 地址。
 *
 * @module utils/ssrf-protection
 */

import * as dns from 'node:dns/promises'

/** URL 校验结果 */
export interface UrlValidationResult {
  /** 是否允许访问 */
  allowed: boolean
  /** 拒绝原因（allowed 为 false 时提供） */
  reason?: string
}

/**
 * 检查 IPv4 地址是否属于私有/受限地址段
 *
 * @param ip - IPv4 地址字符串（如 "192.168.1.1"）
 * @returns 如果属于受限地址段，返回拒绝原因；否则返回 null
 */
function checkRestrictedIPv4(ip: string): string | null {
  const octets = ip.split('.').map(Number)

  if (octets.length !== 4 || octets.some(o => isNaN(o) || o < 0 || o > 255)) {
    return null // 无法解析的 IP 格式，交由后续逻辑处理
  }

  const [a, b] = octets

  // 10.0.0.0/8 — A 类私有地址
  if (a === 10) {
    return `私有 IP 地址段 10.0.0.0/8: ${ip}`
  }

  // 172.16.0.0/12 — B 类私有地址
  if (a === 172 && b >= 16 && b <= 31) {
    return `私有 IP 地址段 172.16.0.0/12: ${ip}`
  }

  // 192.168.0.0/16 — C 类私有地址
  if (a === 192 && b === 168) {
    return `私有 IP 地址段 192.168.0.0/16: ${ip}`
  }

  // 127.0.0.0/8 — 回环地址
  if (a === 127) {
    return `回环地址 127.0.0.0/8: ${ip}`
  }

  // 169.254.0.0/16 — 链路本地地址（含云元数据端点 169.254.169.254）
  if (a === 169 && b === 254) {
    if (octets[2] === 169 && octets[3] === 254) {
      return `云元数据端点 169.254.169.254: ${ip}`
    }
    return `链路本地地址 169.254.0.0/16: ${ip}`
  }

  // 0.0.0.0/8 — 当前网络
  if (a === 0) {
    return `当前网络地址 0.0.0.0/8: ${ip}`
  }

  return null
}

/**
 * 检查 IPv6 地址是否属于私有/受限地址段
 *
 * @param ip - IPv6 地址字符串（如 "::1"）
 * @returns 如果属于受限地址段，返回拒绝原因；否则返回 null
 */
function checkRestrictedIPv6(ip: string): string | null {
  // 标准化为小写
  const normalized = ip.toLowerCase()

  // ::1 — 回环地址
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
    return `IPv6 回环地址 ::1: ${ip}`
  }

  // fe80::/10 — 链路本地地址
  if (normalized.startsWith('fe80:') || normalized.startsWith('fe81:') ||
      normalized.startsWith('fe82:') || normalized.startsWith('fe83:') ||
      normalized.startsWith('fe84:') || normalized.startsWith('fe85:') ||
      normalized.startsWith('fe86:') || normalized.startsWith('fe87:') ||
      normalized.startsWith('fe88:') || normalized.startsWith('fe89:') ||
      normalized.startsWith('fe8a:') || normalized.startsWith('fe8b:') ||
      normalized.startsWith('fe8c:') || normalized.startsWith('fe8d:') ||
      normalized.startsWith('fe8e:') || normalized.startsWith('fe8f:')) {
    return `IPv6 链路本地地址 fe80::/10: ${ip}`
  }

  // fc00::/7 — 唯一本地地址（IPv6 私有地址）
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return `IPv6 唯一本地地址 fc00::/7: ${ip}`
  }

  // ::ffff:127.x.x.x — IPv4 映射的回环地址
  if (normalized.includes('::ffff:127.')) {
    return `IPv4 映射的回环地址: ${ip}`
  }

  // ::ffff:10.x.x.x 等 — IPv4 映射的私有地址
  if (normalized.includes('::ffff:')) {
    const ipv4Part = normalized.split('::ffff:')[1]
    if (ipv4Part) {
      const v4Check = checkRestrictedIPv4(ipv4Part)
      if (v4Check) return `IPv4 映射的受限地址: ${ip} (${v4Check})`
    }
  }

  return null
}

/**
 * 校验主机名是否为受限地址
 *
 * 先尝试直接解析为主机名（可能是 IP 地址），然后检查是否属于受限地址段。
 *
 * @param hostname - URL 主机名
 * @returns 如果属于受限地址，返回拒绝原因；否则返回 null
 */
function checkHostname(hostname: string): string | null {
  // 检查是否为 IPv4 地址
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    return checkRestrictedIPv4(hostname)
  }

  // 检查是否为 IPv6 地址（包含在方括号中）
  const ipv6Match = hostname.match(/^\[(.+)\]$/)
  if (ipv6Match) {
    return checkRestrictedIPv6(ipv6Match[1])
  }

  // 检查是否为裸 IPv6 地址
  if (hostname.includes(':')) {
    return checkRestrictedIPv6(hostname)
  }

  // 检查常见内网主机名
  const lowerHostname = hostname.toLowerCase()
  if (lowerHostname === 'localhost') {
    return `本地主机名: ${hostname}`
  }

  // 以 .local, .internal, .localhost 结尾的域名
  if (lowerHostname.endsWith('.local') ||
      lowerHostname.endsWith('.internal') ||
      lowerHostname.endsWith('.localhost')) {
    return `内网域名: ${hostname}`
  }

  return null
}

/**
 * 校验 URL 是否允许访问（SSRF 防护）
 *
 * 使用 URL 解析而非正则匹配，校验目标 URL 是否指向内网/受限地址。
 * 支持 DNS 解析后二次校验以防御 DNS 重绑定攻击。
 *
 * @param urlString - 待校验的 URL 字符串
 * @param options - 可选配置
 * @param options.checkDns - 是否执行 DNS 解析后二次校验（默认 true）
 * @returns 校验结果，包含是否允许和拒绝原因
 *
 * @example
 * ```typescript
 * const result = isUrlAllowed('https://example.com/api')
 * if (!result.allowed) {
 *   throw new Error(`SSRF 防护：${result.reason}`)
 * }
 * ```
 */
export async function isUrlAllowed(
  urlString: string,
  options?: { checkDns?: boolean },
): Promise<UrlValidationResult> {
  const shouldCheckDns = options?.checkDns ?? true

  // 阶段1：URL 解析校验
  let parsedUrl: URL
  try {
    parsedUrl = new URL(urlString)
  } catch {
    return {
      allowed: false,
      reason: `无效的 URL 格式: ${urlString}`,
    }
  }

  // 仅允许 http 和 https 协议
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `不允许的协议: ${parsedUrl.protocol}（仅允许 http/https）`,
    }
  }

  // 检查主机名是否为受限地址
  const hostnameCheck = checkHostname(parsedUrl.hostname)
  if (hostnameCheck) {
    return {
      allowed: false,
      reason: `SSRF 防护：目标地址被拒绝 — ${hostnameCheck}`,
    }
  }

  // 阶段2：DNS 解析后二次校验（防御 DNS 重绑定攻击）
  if (shouldCheckDns) {
    try {
      const dnsResult = await dns.resolve4(parsedUrl.hostname)
      for (const resolvedIp of dnsResult) {
        const ipCheck = checkRestrictedIPv4(resolvedIp)
        if (ipCheck) {
          return {
            allowed: false,
            reason: `SSRF 防护：DNS 解析地址被拒绝 — ${ipCheck}（域名 ${parsedUrl.hostname} 解析为 ${resolvedIp}）`,
          }
        }
      }

      // 同时检查 IPv6 解析结果
      try {
        const dnsV6Result = await dns.resolve6(parsedUrl.hostname)
        for (const resolvedIp of dnsV6Result) {
          const ipCheck = checkRestrictedIPv6(resolvedIp)
          if (ipCheck) {
            return {
              allowed: false,
              reason: `SSRF 防护：DNS 解析地址被拒绝 — ${ipCheck}（域名 ${parsedUrl.hostname} 解析为 ${resolvedIp}）`,
            }
          }
        }
      } catch {
        // 无 AAAA 记录是正常的，忽略
      }
    } catch {
      // DNS 解析失败（可能是无效域名），不阻止请求
      // 让后续的 HTTP 请求自然失败即可
    }
  }

  return { allowed: true }
}

/**
 * 同步版本的 URL 校验（不执行 DNS 解析）
 *
 * 仅执行基于 URL 解析的校验，不进行 DNS 解析。
 * 适用于需要同步校验的场景，但防护能力弱于异步版本。
 *
 * @param urlString - 待校验的 URL 字符串
 * @returns 校验结果
 */
export function isUrlAllowedSync(urlString: string): UrlValidationResult {
  // URL 解析校验
  let parsedUrl: URL
  try {
    parsedUrl = new URL(urlString)
  } catch {
    return {
      allowed: false,
      reason: `无效的 URL 格式: ${urlString}`,
    }
  }

  // 仅允许 http 和 https 协议
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `不允许的协议: ${parsedUrl.protocol}（仅允许 http/https）`,
    }
  }

  // 检查主机名是否为受限地址
  const hostnameCheck = checkHostname(parsedUrl.hostname)
  if (hostnameCheck) {
    return {
      allowed: false,
      reason: `SSRF 防护：目标地址被拒绝 — ${hostnameCheck}`,
    }
  }

  return { allowed: true }
}