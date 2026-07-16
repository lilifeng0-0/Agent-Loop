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
 * - 运营商级 NAT：100.64.0.0/10（RFC 6598）
 * - 基准测试地址：198.18.0.0/15（RFC 2544）
 * - 当前网络：0.0.0.0/8
 * - 组播地址：224.0.0.0/4
 * - 保留地址：240.0.0.0/4
 * - IPv6 唯一本地地址：fc00::/7
 * - IPv4 映射的 IPv6 地址（::ffff:x.x.x.x）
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

  const a = octets[0]!
  const b = octets[1]!

  // 0.0.0.0/8 — 当前网络
  if (a === 0) {
    return `当前网络地址 0.0.0.0/8: ${ip}`
  }

  // 10.0.0.0/8 — A 类私有地址
  if (a === 10) {
    return `私有 IP 地址段 10.0.0.0/8: ${ip}`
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

  // 172.16.0.0/12 — B 类私有地址
  if (a === 172 && b! >= 16 && b! <= 31) {
    return `私有 IP 地址段 172.16.0.0/12: ${ip}`
  }

  // 192.168.0.0/16 — C 类私有地址
  if (a === 192 && b === 168) {
    return `私有 IP 地址段 192.168.0.0/16: ${ip}`
  }

  // 100.64.0.0/10 — 运营商级 NAT（RFC 6598，可用于内网探测）
  if (a === 100 && b! >= 64 && b! <= 127) {
    return `运营商级 NAT 地址段 100.64.0.0/10: ${ip}`
  }

  // 198.18.0.0/15 — 基准测试地址（RFC 2544，某些云环境使用）
  if (a === 198 && (b === 18 || b === 19)) {
    return `基准测试地址段 198.18.0.0/15: ${ip}`
  }

  // 224.0.0.0/4 — 组播地址（D 类）
  if (a >= 224 && a <= 239) {
    return `组播地址段 224.0.0.0/4: ${ip}`
  }

  // 240.0.0.0/4 — 保留地址（E 类，含 255.255.255.255 广播地址）
  if (a >= 240) {
    return `保留地址段 240.0.0.0/4: ${ip}`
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

  // :: — 未指定地址（等价于 0.0.0.0）
  if (normalized === '::' || normalized === '0:0:0:0:0:0:0:0') {
    return `IPv6 未指定地址 ::: ${ip}`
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

  // ff00::/8 — IPv6 组播地址
  if (normalized.startsWith('ff')) {
    return `IPv6 组播地址 ff00::/8: ${ip}`
  }

  // ::ffff:x.x.x.x — IPv4 映射地址（必须检查映射的 IPv4 地址）
  // 支持多种格式：::ffff:127.0.0.1, ::ffff:7f00:1, 0:0:0:0:0:ffff:7f00:1
  if (normalized.includes('::ffff:') || normalized.includes(':ffff:')) {
    // 尝试提取 IPv4 部分（点分十进制格式）
    const ipv4DotMatch = normalized.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/)
    if (ipv4DotMatch?.[1]) {
      const v4Check = checkRestrictedIPv4(ipv4DotMatch[1])
      if (v4Check) return `IPv4 映射的受限地址: ${ip} (${v4Check})`
    }

    // 尝试提取 IPv4 部分（十六进制格式，如 ::ffff:7f00:1）
    const ipv4HexMatch = normalized.match(/:ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (ipv4HexMatch) {
      const high = parseInt(ipv4HexMatch[1]!, 16)
      const low = parseInt(ipv4HexMatch[2]!, 16)
      const a = (high >> 8) & 0xff
      const b = high & 0xff
      const c = (low >> 8) & 0xff
      const d = low & 0xff
      const reconstructed = `${a}.${b}.${c}.${d}`
      const v4Check = checkRestrictedIPv4(reconstructed)
      if (v4Check) return `IPv4 映射的受限地址: ${ip} (${v4Check})`
    }
  }

  // 64:ff9b::/96 — NAT64 映射地址（IPv4 映射到 IPv6）
  if (normalized.startsWith('64:ff9b:')) {
    return `NAT64 映射地址 64:ff9b::/96: ${ip}`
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
    return checkRestrictedIPv6(ipv6Match[1] ?? '')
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

  // 以 .local, .internal, .localhost, .home, .lan, .intranet 结尾的域名
  if (lowerHostname.endsWith('.local') ||
      lowerHostname.endsWith('.internal') ||
      lowerHostname.endsWith('.localhost') ||
      lowerHostname.endsWith('.home') ||
      lowerHostname.endsWith('.lan') ||
      lowerHostname.endsWith('.intranet')) {
    return `内网域名: ${hostname}`
  }

  // 主机名直接是 IP 地址的十进制/八进制/十六进制变体（绕过防护）
  // 检查纯数字主机名（十进制 IP 表示，如 2130706433 = 127.0.0.1）
  if (/^\d+$/.test(hostname)) {
    const decimalIp = parseInt(hostname, 10)
    if (decimalIp >= 0 && decimalIp <= 0xffffffff) {
      const a = (decimalIp >> 24) & 0xff
      const b = (decimalIp >> 16) & 0xff
      const c = (decimalIp >> 8) & 0xff
      const d = decimalIp & 0xff
      const reconstructed = `${a}.${b}.${c}.${d}`
      const v4Check = checkRestrictedIPv4(reconstructed)
      if (v4Check) return `十进制 IP 表示的内网地址: ${hostname} → ${reconstructed}`
    }
  }

  // 检查八进制 IP 表示（如 0177.0.0.1 = 127.0.0.1）
  if (/^0[0-7]+(\.0[0-7]+){0,3}$/.test(hostname)) {
    const octets = hostname.split('.').map(o => parseInt(o, 8))
    if (octets.length === 4 && octets.every(o => o >= 0 && o <= 255)) {
      const reconstructed = octets.join('.')
      const v4Check = checkRestrictedIPv4(reconstructed)
      if (v4Check) return `八进制 IP 表示的内网地址: ${hostname} → ${reconstructed}`
    }
  }

  // 检查十六进制 IP 表示（如 0x7f000001 = 127.0.0.1）
  if (/^0x[0-9a-f]+$/i.test(hostname)) {
    const decimalIp = parseInt(hostname, 16)
    if (decimalIp >= 0 && decimalIp <= 0xffffffff) {
      const a = (decimalIp >> 24) & 0xff
      const b = (decimalIp >> 16) & 0xff
      const c = (decimalIp >> 8) & 0xff
      const d = decimalIp & 0xff
      const reconstructed = `${a}.${b}.${c}.${d}`
      const v4Check = checkRestrictedIPv4(reconstructed)
      if (v4Check) return `十六进制 IP 表示的内网地址: ${hostname} → ${reconstructed}`
    }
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