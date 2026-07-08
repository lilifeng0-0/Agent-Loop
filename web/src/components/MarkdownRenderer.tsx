import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeSanitize from 'rehype-sanitize'
import { LinkRenderer } from './LinkRenderer'
import { InlineCodeRenderer } from './InlineCodeRenderer'
import { CodeBlockRenderer } from './CodeBlockRenderer'

/** MarkdownRenderer Props */
interface MarkdownRendererProps {
  /** 待渲染的 Markdown 文本内容 */
  content: string
  /** 是否处于流式输出状态 */
  isStreaming?: boolean
}

/** remark 插件：GFM 扩展（表格、删除线、任务列表） */
const remarkPlugins = [remarkGfm]

/** rehype 插件：XSS 安全过滤（使用默认 schema） */
const rehypePlugins = [rehypeSanitize]

/** components 覆盖：自定义渲染逻辑 */
const components = {
  code: InlineCodeRenderer,
  pre: CodeBlockRenderer,
  a: LinkRenderer,
}

/** 纯文本降级样式 */
const fallbackStyle: React.CSSProperties = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
}

/**
 * Markdown 渲染核心组件
 * - 使用 ReactMarkdown + remarkGfm + rehypeSanitize
 * - 解析失败降级: try-catch，回退纯文本
 * - 容器 div 使用 .markdown-body CSS 类
 * - isStreaming 时添加 typing-cursor 类
 * - 使用 React.memo 包裹，避免无关 props 变化导致重渲染
 */
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
}: MarkdownRendererProps) {
  const containerClassName = `markdown-body${isStreaming ? ' typing-cursor' : ''}`

  try {
    return (
      <div className={containerClassName}>
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </div>
    )
  } catch (error) {
    // 解析异常 → 回退纯文本渲染（保持 markdown-body 类名确保样式一致）
    console.error('[MarkdownRenderer] Parse error:', error)
    return (
      <div className={`markdown-body${isStreaming ? ' typing-cursor' : ''}`} style={fallbackStyle}>
        {content}
      </div>
    )
  }
})