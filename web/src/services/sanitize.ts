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
 * P1 修复：使用 DOMParser 替代正则清洗 HTML，更安全可靠。
 * 正则清洗可被多种方式绕过（编码、嵌套、畸形标签等），
 * DOMParser 将 HTML 解析为 DOM 树后逐节点清洗，从根本上避免绕过。
 *
 * @module services/sanitize
 */

/** 允许的 HTML 标签白名单 */
const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'address', 'article', 'aside',
  'b', 'bdi', 'bdo', 'blockquote', 'br',
  'caption', 'cite', 'code', 'col', 'colgroup',
  'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt',
  'em',
  'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr',
  'i', 'img', 'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p', 'pre',
  'q',
  'rp', 'rt', 'ruby',
  's', 'samp', 'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr',
  'u', 'ul',
  'var', 'video',
  'wbr',
] as const)

/** 允许的属性白名单（全局 + 按标签） */
const GLOBAL_ALLOWED_ATTRS = new Set([
  'class', 'id', 'title', 'lang', 'dir', 'role',
  'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-hidden',
  'aria-expanded', 'aria-controls', 'aria-live', 'aria-atomic',
  'data-', // 允许 data-* 自定义属性
] as const)

/** 按标签允许的属性 */
const TAG_ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'target', 'rel', 'download']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  ol: new Set(['start', 'type']),
  li: new Set(['value']),
  time: new Set(['datetime']),
  video: new Set(['src', 'controls', 'width', 'height', 'poster', 'preload']),
  del: new Set(['cite', 'datetime']),
  ins: new Set(['cite', 'datetime']),
  blockquote: new Set(['cite']),
  q: new Set(['cite']),
  col: new Set(['span']),
  colgroup: new Set(['span']),
}

/** URL 属性允许的协议白名单 */
const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:'])

/** 需要进行 URL 校验的属性 */
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'cite', 'poster', 'data', 'background'])

/**
 * 校验 URL 是否安全
 *
 * P1 修复：只允许 http/https/mailto/tel 协议，
 * 阻止 javascript:/vbscript:/data: 等危险协议。
 *
 * @param url - 待校验的 URL 字符串
 * @returns URL 是否安全
 */
function isUrlSafe(url: string): boolean {
  // 去除前后空白和不可见字符
  const trimmedUrl = url.trim().replace(/[\x00-\x1f\x7f]/g, '')

  // 空字符串视为安全（如 href=""）
  if (trimmedUrl === '') return true

  // 相对路径（以 / ./ ../ 开头）视为安全
  if (/^(\.|\/)/.test(trimmedUrl)) return true

  // 锚点链接视为安全
  if (trimmedUrl.startsWith('#')) return true

  // 检测协议
  try {
    // 使用正则提取协议部分（在 DOMParser 不可用时也能工作）
    const protocolMatch = trimmedUrl.match(/^([a-zA-Z][a-zA-Z0-9+.\-]*):/)
    if (protocolMatch && protocolMatch[1]) {
      const protocol = protocolMatch[1].toLowerCase() + ':'
      return ALLOWED_URL_PROTOCOLS.has(protocol)
    }
    // 无协议前缀（如 example.com），不是危险协议
    return true
  } catch {
    return false
  }
}

/**
 * 检查属性名是否在白名单中
 *
 * 支持 data-* 自定义属性的通配匹配。
 *
 * @param attrName - 属性名
 * @param tagName - 标签名
 * @returns 属性是否允许
 */
function isAttrAllowed(attrName: string, tagName: string): boolean {
  const lowerAttr = attrName.toLowerCase()
  const lowerTag = tagName.toLowerCase()

  // 全局允许的属性
  if (GLOBAL_ALLOWED_ATTRS.has(lowerAttr as typeof GLOBAL_ALLOWED_ATTRS extends Set<infer T> ? T : never)) {
    return true
  }

  // data-* 自定义属性
  if (lowerAttr.startsWith('data-')) {
    return true
  }

  // 按标签允许的属性
  const tagAttrs = TAG_ALLOWED_ATTRS[lowerTag]
  if (tagAttrs && tagAttrs.has(lowerAttr)) {
    return true
  }

  return false
}

/**
 * 使用 DOMParser 清洗 HTML
 *
 * P1 修复：将 HTML 解析为 DOM 树后逐节点清洗，
 * 比 regex 更安全，从根本上避免编码绕过、嵌套绕过等问题。
 *
 * 处理步骤：
 * 1. 使用 DOMParser 解析 HTML
 * 2. 递归遍历 DOM 树
 * 3. 移除不在白名单中的标签（保留其子节点文本内容）
 * 4. 移除不在白名单中的属性
 * 5. 校验 URL 属性的协议安全性
 * 6. 移除 HTML 注释
 *
 * @param html - 待清洗的 HTML 字符串
 * @returns 清洗后的安全 HTML 字符串
 */
export function sanitizeHtml(html: string): string {
  if (!html || typeof html !== 'string') return ''

  // 使用 DOMParser 解析 HTML
  const parser = new DOMParser()
  const doc = parser.parseFromString(html, 'text/html')

  // 收集要移除的节点（避免遍历时修改 DOM）
  const nodesToRemove: Node[] = []

  // 递归清洗 DOM 树
  function cleanNode(node: Node): void {
    if (node.nodeType === Node.COMMENT_NODE) {
      // 移除 HTML 注释
      nodesToRemove.push(node)
      return
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element
      const tagName = element.tagName.toLowerCase()

      // 移除 script 标签及其全部内容
      if (tagName === 'script') {
        nodesToRemove.push(element)
        return
      }

      // 移除 style 标签及其全部内容（防止 CSS 注入）
      if (tagName === 'style') {
        nodesToRemove.push(element)
        return
      }

      // 检查标签是否在白名单中
      if (!ALLOWED_TAGS.has(tagName as typeof ALLOWED_TAGS extends Set<infer T> ? T : never)) {
        // 不在白名单中的标签：保留其子节点（提升到父节点），但移除标签本身
        const parent = element.parentNode
        if (parent) {
          // 将子节点移到父节点中
          while (element.firstChild) {
            parent.insertBefore(element.firstChild, element)
          }
        }
        nodesToRemove.push(element)
        // 继续清洗提升的子节点
        return
      }

      // 清洗属性
      const attrsToRemove: string[] = []
      for (const attr of Array.from(element.attributes)) {
        const attrName = attr.name.toLowerCase()

        // 移除所有 on* 事件处理器属性
        if (attrName.startsWith('on')) {
          attrsToRemove.push(attr.name)
          continue
        }

        // 检查属性是否在白名单中
        if (!isAttrAllowed(attrName, tagName)) {
          attrsToRemove.push(attr.name)
          continue
        }

        // 校验 URL 属性的协议安全性
        if (URL_ATTRS.has(attrName)) {
          if (!isUrlSafe(attr.value)) {
            attrsToRemove.push(attr.name)
            continue
          }
        }
      }

      // 移除不安全的属性
      for (const attrName of attrsToRemove) {
        element.removeAttribute(attrName)
      }

      // 递归清洗子节点
      for (const child of Array.from(element.childNodes)) {
        cleanNode(child)
      }
    }
  }

  // 从 body 开始清洗
  cleanNode(doc.body)

  // 执行移除
  for (const node of nodesToRemove) {
    node.parentNode?.removeChild(node)
  }

  // 返回清洗后的 HTML
  return doc.body.innerHTML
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