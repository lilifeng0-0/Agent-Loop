import { useState, useRef, useEffect, memo, type ReactNode } from 'react'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism'

/** 仅注册常用语言，控制包体积 */
const SUPPORTED_LANGUAGES = [
  'typescript', 'javascript', 'python', 'json', 'bash',
  'css', 'html', 'sql', 'rust', 'go',
]

/** CodeBlockRenderer Props — 覆盖 react-markdown 的 pre 元素渲染 */
interface CodeBlockRendererProps {
  children?: ReactNode
}

/** 语法高亮 customStyle 覆盖，与项目 CSS 变量体系对齐 */
const syntaxHighlighterStyle: React.CSSProperties = {
  background: 'var(--color-canvas, #0d0d0d)',
  fontSize: 'var(--text-sm, 15px)',
  fontFamily: 'var(--font-mono, "Geist Mono", "SF Mono", "Fira Code", "Cascadia Code", monospace)',
  lineHeight: 'var(--leading-relaxed, 1.625)',
  margin: 0,
  padding: 0,
  borderRadius: 0,
}

/** 代码块容器样式 */
const codeBlockContainerStyle: React.CSSProperties = {
  position: 'relative',
  background: 'var(--color-canvas, #0d0d0d)',
  border: '1px solid var(--color-border, #1e1e1e)',
  borderRadius: 'var(--radius-md, 8px)',
  padding: 'var(--space-2, 10px)',
  margin: 'var(--space-2, 10px) 0',
  overflowX: 'auto',
}

/** 纯文本代码块样式（无语言标识或高亮失败时使用） */
const plainCodeStyle: React.CSSProperties = {
  fontFamily: 'var(--font-mono, "Geist Mono", "SF Mono", "Fira Code", "Cascadia Code", monospace)',
  fontSize: 'var(--text-sm, 15px)',
  lineHeight: 'var(--leading-relaxed, 1.625)',
  background: 'transparent',
  color: 'var(--color-text, #e4e4e7)',
  whiteSpace: 'pre',
  display: 'block',
}

/**
 * 从子元素 code 的 className 中提取语言标识
 * 格式: language-xxx
 */
function extractLanguage(children: ReactNode): { language: string | null; code: string } {
  let language: string | null = null
  let code = ''

  if (children && typeof children === 'object' && 'props' in children) {
    const childProps = (children as { props?: { className?: string; children?: ReactNode } }).props
    if (childProps?.className) {
      const match = childProps.className.match(/language-(\w+)/)
      if (match && match[1]) {
        language = match[1]
      }
    }
    // 提取代码文本
    const codeContent = childProps?.children
    if (typeof codeContent === 'string') {
      code = codeContent
    } else if (Array.isArray(codeContent)) {
      code = codeContent.join('')
    } else if (codeContent && typeof codeContent === 'object' && 'props' in codeContent) {
      // 嵌套元素，递归提取文本
      code = extractTextFromNode(codeContent)
    }
  }

  return { language, code }
}

/** 递归提取 ReactNode 中的文本内容（带深度保护防止无限递归） */
function extractTextFromNode(node: unknown, depth = 0): string {
  if (depth > 10) return '' // 防止无限递归
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((n) => extractTextFromNode(n, depth + 1)).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: unknown } }).props
    return extractTextFromNode(props?.children, depth + 1)
  }
  return ''
}

/** 语言标签样式 */
const langTagStyle: React.CSSProperties = {
  position: 'absolute',
  top: '4px',
  right: '8px',
  fontSize: 'var(--text-xs, 14px)',
  color: 'var(--color-text-tertiary, #71717a)',
  fontFamily: 'var(--font-mono, "Geist Mono", "SF Mono", "Fira Code", "Cascadia Code", monospace)',
  textTransform: 'lowercase' as const,
  pointerEvents: 'none' as const,
}

/** 降级纯文本代码块渲染 */
function renderFallback(language: string | null, code: string) {
  return (
    <pre style={codeBlockContainerStyle}>
      {language && <span style={langTagStyle}>{language}</span>}
      <code style={plainCodeStyle}>{code}</code>
    </pre>
  )
}

/**
 * 代码块渲染组件
 * - 从子元素 code 的 className 提取语言标识
 * - 使用 SyntaxHighlighter (Prism 轻量模式 + vs-dark 主题)
 * - 语言标签显示在右上角
 * - 语法高亮失败降级为纯文本代码块
 * - 使用 React.memo 包裹，避免无关 props 变化导致重渲染
 */
export const CodeBlockRenderer = memo(function CodeBlockRenderer({ children }: CodeBlockRendererProps) {
  const { language, code } = extractLanguage(children)
  const [highlightFailed, setHighlightFailed] = useState(false)
  const failedRef = useRef(false)

  // 代码内容变化时重置高亮失败状态（流式输出场景下允许重新尝试高亮）
  useEffect(() => {
    setHighlightFailed(false)
    failedRef.current = false
  }, [code])

  // 无语言标识 → 纯文本代码块
  if (!language) {
    return renderFallback(null, code)
  }

  // 不支持的语言 → 纯文本代码块（带语言标签）
  if (!SUPPORTED_LANGUAGES.includes(language)) {
    return renderFallback(language, code)
  }

  // 语法高亮失败降级（检查 state 和 ref 双重保障）
  if (highlightFailed || failedRef.current) {
    return renderFallback(language, code)
  }

  try {
    return (
      <pre style={codeBlockContainerStyle}>
        <span style={langTagStyle}>{language}</span>
        <SyntaxHighlighter
          language={language}
          style={vscDarkPlus}
          customStyle={syntaxHighlighterStyle}
          PreTag="div"
          CodeTag="code"
        >
          {code}
        </SyntaxHighlighter>
      </pre>
    )
  } catch {
    // 高亮失败 → 使用 ref 记录状态，通过 queueMicrotask 安全调度状态更新
    failedRef.current = true
    queueMicrotask(() => setHighlightFailed(true))
    return renderFallback(language, code)
  }
})
