import { memo, type ReactNode } from 'react'

/** InlineCodeRenderer Props — 覆盖 react-markdown 的 code 元素渲染 */
interface InlineCodeRendererProps {
  children?: ReactNode
  className?: string
}

/**
 * 行内代码渲染组件
 * - 通过 className 判断是否为代码块内代码（含 language- 前缀则返回 children）
 * - 行内代码: 等宽字体、背景色、圆角等使用 inline style
 * - 颜色: var(--color-accent)
 * - 使用 React.memo 包裹，避免无关 props 变化导致重渲染
 */
export const InlineCodeRenderer = memo(function InlineCodeRenderer({ children, className }: InlineCodeRendererProps) {
  // 如果 className 包含 language- 前缀，说明是代码块内的 code 元素，交给父级 pre 处理
  if (className && className.startsWith('language-')) {
    return <>{children}</>
  }

  // 行内代码样式
  const inlineCodeStyle: React.CSSProperties = {
    fontFamily: 'var(--font-mono, "Geist Mono", "SF Mono", "Fira Code", "Cascadia Code", monospace)',
    fontSize: 'var(--text-sm, 15px)',
    background: 'var(--color-canvas, #0d0d0d)',
    color: 'var(--color-accent, #615fff)',
    padding: '1px 4px',
    borderRadius: 'var(--radius-sm, 5px)',
  }

  return <code style={inlineCodeStyle}>{children}</code>
})
