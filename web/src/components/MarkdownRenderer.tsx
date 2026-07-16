import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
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

/**
 * P2-44 修复：更严格的 sanitize schema
 *
 * 默认 schema 过于宽松，允许 script/iframe/form 等危险标签。
 * 自定义 schema 在 defaultSchema 基础上：
 * - 禁止 script/iframe/form/object/embed/applet/base/meta/link/style 等标签
 * - 禁止所有事件处理属性 (on*)
 * - 禁止 javascript: vbscript: data: 协议的 href/src
 * - 仅允许安全的 CSS 属性
 */
const strictSanitizeSchema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter(
    (tag) => ![
      'script', 'iframe', 'form', 'object', 'embed', 'applet',
      'base', 'meta', 'link', 'style', 'noscript', 'template',
      'frame', 'frameset', 'input', 'button', 'select', 'textarea',
    ].includes(tag)
  ),
  attributes: {
    ...defaultSchema.attributes,
    '*': [
      // 允许 class 和 id（用于样式）
      'className', 'class', 'id',
      // 允许 aria-* 和 data-* 属性
      ...(defaultSchema.attributes?.['*'] ?? []).filter(
        (attr) => typeof attr === 'string' && !attr.startsWith('on')
      ),
    ],
    a: [
      'href', 'title', 'target', 'rel',
      ...(defaultSchema.attributes?.a ?? []).filter(
        (attr) => typeof attr === 'string' && !attr.startsWith('on')
      ),
    ],
    img: [
      'src', 'alt', 'title', 'width', 'height',
      ...(defaultSchema.attributes?.img ?? []).filter(
        (attr) => typeof attr === 'string' && !attr.startsWith('on')
      ),
    ],
    code: ['language', 'className', 'class'],
    pre: ['language', 'className', 'class'],
    span: ['className', 'class'],
    div: ['className', 'class'],
    td: ['align', 'className', 'class'],
    th: ['align', 'className', 'class'],
    table: ['className', 'class'],
    tr: ['className', 'class'],
  },
}

/** rehype 插件：XSS 安全过滤（P2-44: 使用更严格的 sanitize schema） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rehypePlugins: any[] = [rehypeSanitize(strictSanitizeSchema)]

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