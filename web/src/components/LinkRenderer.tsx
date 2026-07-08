import { useState, type ReactNode } from 'react'

/**
 * 校验链接协议安全性（白名单策略）
 * 仅允许 http/https/mailto 协议、锚点和相对路径
 * 移除控制字符和空白后检查，防止绕过
 */
function isSafeHref(href: string | undefined): boolean {
  if (!href) return false
  // 移除所有控制字符和空白后检查
  const sanitized = href.replace(/[\x00-\x20\x7f]/g, '').toLowerCase()
  // 允许锚点和相对路径
  if (sanitized.startsWith('#') || sanitized.startsWith('/')) return true
  // 仅允许 http/https/mailto 协议
  return /^https?:\/\//i.test(sanitized) || /^mailto:/i.test(sanitized)
}

/** LinkRenderer Props — 覆盖 react-markdown 的 a 元素渲染 */
interface LinkRendererProps {
  href?: string
  children?: ReactNode
}

/**
 * 安全链接渲染组件
 * - 白名单策略过滤不安全链接，渲染为纯文本
 * - 安全链接在新窗口打开，添加 rel="noopener noreferrer"
 * - hover 状态通过 JS state 管理
 */
export function LinkRenderer({ href, children }: LinkRendererProps) {
  const [isHovered, setIsHovered] = useState(false)

  // 不安全链接 → 渲染为纯文本
  if (!isSafeHref(href)) {
    return <span>{children}</span>
  }

  // 安全链接渲染
  const linkStyle: React.CSSProperties = {
    color: isHovered
      ? 'var(--color-accent-hover, #7c7fff)'
      : 'var(--color-accent, #615fff)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    transition: 'color var(--transition-base, 150ms ease)',
    cursor: 'pointer',
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={linkStyle}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {children}
    </a>
  )
}
