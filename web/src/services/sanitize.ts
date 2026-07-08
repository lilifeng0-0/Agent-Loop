/**
 * HTML 清洗工具
 *
 * 提供 XSS 防护功能，清洗用户输入和工具输出中的危险 HTML 内容。
 * 当必须渲染 HTML 时，使用 sanitizeHtml 清洗后再渲染。
 *
 * 安全原则：
 * 1. 优先使用 React 文本渲染（自动转义），避免渲染 HTML
 * 2. 禁止使用 dangerouslySetInnerHTML 渲染未清洗的内容
 * 3. 如果必须渲染 HTML，必须先通过 sanitizeHtml 清洗
 *
 * P1-1 修复：增加 HTML 实体解码步骤，防止通过 &#111;nerror= 等编码绕过
 * 正则无法匹配 HTML 实体编码的属性名，因此先解码再清洗。
 *
 * @module services/sanitize
 */

/** 危险 HTML 标签列表（完全移除） */
const DANGEROUS_TAGS = [
  'script', 'iframe', 'object', 'embed', 'applet',
  'form', 'input', 'textarea', 'select', 'button',
  'link', 'meta', 'base', 'style',
  'svg', 'math',
] as const

/** 危险属性模式（匹配 on* 事件处理器） */
const DANGEROUS_ATTR_PATTERN = /\bon\w+\s*=/gi

/** 危险属性值模式（匹配 javascript: / vbscript: / data: 协议） */
const DANGEROUS_ATTR_VALUE_PATTERN = /\b(href|src|action|formaction|data|dynsrc|lowsrc)\s*=\s*["']?\s*(javascript|vbscript|data)\s*:/gi

/**
 * 解码 HTML 实体编码
 *
 * P1-1 修复：攻击者可通过 HTML 实体编码绕过正则匹配，
 * 例如 &#111;nerror=alert(1) 会被浏览器解析为 onerror=alert(1)。
 * 此函数将常见的 HTML 实体（十进制/十六进制/命名）解码为原始字符，
 * 以便后续正则能正确匹配危险属性。
 *
 * @param html - 包含 HTML 实体的字符串
 * @returns 解码后的字符串
 */
function decodeHtmlEntities(html: string): string {
  // 使用 DOMParser 进行安全解码，避免手动正则遗漏
  // 在 Node.js 环境中 DOMParser 不可用时，使用正则解码
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return doc.documentElement.textContent ?? html
    } catch {
      // DOMParser 失败时回退到正则解码
    }
  }

  // 正则解码：处理 &#NNN; &#xHHH; 和常见命名实体
  return html
    // 十六进制实体 &#xHH;
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => {
      const code = parseInt(hex, 16)
      return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : ''
    })
    // 十进制实体 &#NNN;
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = parseInt(dec, 10)
      return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : ''
    })
    // 常见命名实体
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
}

/**
 * 清洗 HTML 字符串，移除危险的标签和属性
 *
 * 处理步骤：
 * 1. 解码 HTML 实体编码（P1-1 修复：防止编码绕过）
 * 2. 移除危险标签及其内容（script, iframe, object 等）
 * 3. 移除事件处理器属性（onclick, onerror 等）
 * 4. 移除危险协议链接（javascript:, vbscript:, data:）
 * 5. 移除 HTML 注释
 *
 * @param html - 待清洗的 HTML 字符串
 * @returns 清洗后的安全 HTML 字符串
 */
export function sanitizeHtml(html: string): string {
  if (!html || typeof html !== 'string') return ''

  // P1-1 修复：先解码 HTML 实体，防止 &#111;nerror= 等编码绕过正则
  let result = decodeHtmlEntities(html)

  // 1. 移除危险标签及其全部内容
  for (const tag of DANGEROUS_TAGS) {
    // 匹配开标签、内容和闭标签
    const openClosePattern = new RegExp(
      `<${tag}[^>]*>[\\s\\S]*?<\\/${tag}>`,
      'gi',
    )
    result = result.replace(openClosePattern, '')

    // 匹配自闭合标签
    const selfClosePattern = new RegExp(
      `<${tag}[^>]*\\/?>`,
      'gi',
    )
    result = result.replace(selfClosePattern, '')

    // 匹配未闭合的开标签（没有对应闭标签的情况）
    const openOnlyPattern = new RegExp(
      `<${tag}[^>]*>[\\s\\S]*`,
      'gi',
    )
    result = result.replace(openOnlyPattern, '')
  }

  // 2. 移除事件处理器属性（onclick, onerror, onload 等）
  // P1-1 修复：经过 decodeHtmlEntities 后，&#111;nerror= 已被解码为 onerror=，
  // 可被此正则正确匹配
  result = result.replace(DANGEROUS_ATTR_PATTERN, '')

  // 3. 移除危险协议链接（javascript:, vbscript:, data:）
  result = result.replace(DANGEROUS_ATTR_VALUE_PATTERN, '')

  // 4. 移除 HTML 注释（可能包含条件注释攻击）
  result = result.replace(/<!--[\s\S]*?-->/g, '')

  return result
}

/**
 * 转义 HTML 特殊字符
 *
 * 将 &, <, >, ", ' 转义为 HTML 实体，
 * 防止用户输入被解析为 HTML 标签。
 *
 * 这是 React 文本渲染的等价操作，
 * 当需要在非 React 上下文中渲染文本时使用。
 *
 * @param text - 待转义的文本
 * @returns 转义后的安全文本
 */
export function escapeHtml(text: string): string {
  if (!text || typeof text !== 'string') return ''

  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
}

/**
 * 清洗工具调用参数/结果中的潜在危险内容
 *
 * 工具调用参数和结果可能包含用户输入或命令输出，
 * 其中可能嵌入 HTML/JS 代码。此函数确保在 <code> 标签中
 * 渲染时不会执行恶意代码。
 *
 * 注意：React 的文本渲染（{variable}）已经自动转义，
 * 此函数用于额外的防御层或在非 React 上下文中使用。
 *
 * @param text - 工具调用参数或结果文本
 * @returns 清洗后的安全文本
 */
export function sanitizeToolOutput(text: string): string {
  // 工具输出在 <code> 标签中渲染，主要风险是 </code> 注入
  // 移除可能闭合 <code> 标签的模式
  return escapeHtml(text)
}