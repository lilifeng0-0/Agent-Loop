/**
 * 代码编辑器组件
 *
 * 在画布中嵌入代码编辑器，支持语法高亮、编辑保存、只读模式和主题切换。
 *
 * 依赖说明：
 * - 推荐安装 @monaco-editor/react 以获得完整的代码编辑体验：
 *   npm install @monaco-editor/react
 * - 如果 @monaco-editor/react 未安装，将自动降级为 textarea 方案
 *
 * @module components/CodeEditor
 */

import { useState, useCallback, useRef, useEffect } from 'react'

// ===== Props 类型定义 =====

export interface CodeEditorProps {
  /** 文件路径 */
  filePath: string
  /** 文件内容 */
  content: string
  /** 是否只读 */
  readOnly?: boolean
  /** 保存回调 */
  onSave?: (filePath: string, content: string) => void
  /** 主题 */
  theme?: 'vs-dark' | 'light'
}

// ===== 语言检测工具 =====

/** 根据文件扩展名检测语言 */
function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  const langMap: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    md: 'markdown',
    py: 'python',
    rs: 'rust',
    go: 'go',
    css: 'css',
    html: 'html',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    sh: 'shell',
    bash: 'shell',
    sql: 'sql',
    xml: 'xml',
    svg: 'xml',
  }
  return langMap[ext] ?? 'plaintext'
}

// ===== Monaco Editor 动态加载 =====

/** Monaco Editor 组件类型 */
type MonacoEditorComponent = React.ComponentType<{
  height: string | number
  language: string
  theme: string
  value: string
  onChange?: (value: string | undefined) => void
  options: Record<string, unknown>
  onMount?: (editor: unknown) => void
}>

/**
 * 尝试动态加载 Monaco Editor
 *
 * 使用动态 import() 在运行时尝试加载 @monaco-editor/react。
 * 如果模块不存在则返回 null，组件将降级为 textarea。
 */
async function loadMonacoEditor(): Promise<MonacoEditorComponent | null> {
  try {
    // @ts-ignore -- @monaco-editor/react 可能未安装，动态加载允许失败
    const mod = await import('@monaco-editor/react')
    const Component = mod.default ?? mod
    return Component as MonacoEditorComponent
  } catch {
    // @monaco-editor/react 未安装，返回 null 以使用 textarea 降级
    return null
  }
}

// ===== Textarea 降级组件 =====

function TextareaFallback({
  content,
  onChange,
  readOnly,
  language,
  theme,
}: {
  content: string
  onChange: (value: string) => void
  readOnly: boolean
  language: string
  theme: 'vs-dark' | 'light'
}) {
  const isDark = theme === 'vs-dark'

  return (
    <textarea
      value={content}
      onChange={(e) => onChange(e.target.value)}
      readOnly={readOnly}
      spellCheck={false}
      className={`
        w-full h-full resize-none p-4 font-mono text-[11px] leading-relaxed
        outline-none border-0
        ${isDark
          ? 'bg-[#1e1e1e] text-[#d4d4d4] placeholder-gray-600'
          : 'bg-white text-gray-900 placeholder-gray-400'
        }
      `}
      placeholder={`// ${language} 文件内容`}
    />
  )
}

// ===== 主组件 =====

export function CodeEditor({
  filePath,
  content: initialContent,
  readOnly = false,
  onSave,
  theme = 'vs-dark',
}: CodeEditorProps) {
  const [content, setContent] = useState(initialContent)
  const [isModified, setIsModified] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [MonacoComponent, setMonacoComponent] = useState<MonacoEditorComponent | null>(null)
  const editorRef = useRef<unknown>(null)

  // 尝试加载 Monaco Editor
  useEffect(() => {
    let cancelled = false
    loadMonacoEditor().then((component) => {
      if (!cancelled) {
        setMonacoComponent(() => component)
      }
    })
    return () => { cancelled = true }
  }, [])

  // 外部 content 变化时同步
  useEffect(() => {
    setContent(initialContent)
    setIsModified(false)
  }, [initialContent])

  const language = detectLanguage(filePath)

  /** 内容变更处理 */
  const handleChange = useCallback((value: string | undefined) => {
    const newContent = value ?? ''
    setContent(newContent)
    setIsModified(newContent !== initialContent)
  }, [initialContent])

  /** 保存文件 */
  const handleSave = useCallback(async () => {
    if (readOnly || !onSave || isSaving) return

    setIsSaving(true)
    try {
      await onSave(filePath, content)
      setIsModified(false)
    } finally {
      setIsSaving(false)
    }
  }, [filePath, content, onSave, readOnly, isSaving])

  /** 键盘快捷键：Ctrl+S 保存（P3-38: 组件内注册而非全局） */
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault()
        e.stopPropagation()
        handleSave()
      }
    }
    // P3-38: 使用 capture 阶段在组件容器上拦截，而非全局 window
    const container = editorRef.current as HTMLElement | null
    if (container) {
      container.addEventListener('keydown', handleKeyDown as EventListener, true)
      return () => container.removeEventListener('keydown', handleKeyDown as EventListener, true)
    }
    // 降级：如果容器不可用，仍使用 window 但限制在组件挂载期间
    const editorWrapper = document.querySelector('[data-code-editor]')
    if (editorWrapper) {
      editorWrapper.addEventListener('keydown', handleKeyDown as EventListener, true)
      return () => editorWrapper.removeEventListener('keydown', handleKeyDown as EventListener, true)
    }
    // 最终降级：window 监听（仅在组件挂载期间生效）
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleSave])

  /** Monaco Editor 挂载回调 */
  const handleEditorMount = useCallback((editor: unknown) => {
    editorRef.current = editor
  }, [])

  // P3-44: 组件卸载时清理 Monaco Editor 实例，防止内存泄漏
  useEffect(() => {
    return () => {
      const editor = editorRef.current as { dispose?: () => void } | null
      if (editor && typeof editor.dispose === 'function') {
        try {
          editor.dispose()
        } catch {
          // Monaco dispose 可能抛出异常，忽略
        }
      }
      editorRef.current = null
    }
  }, [])

  // 文件名提取
  const fileName = filePath.split('/').pop() ?? filePath

  return (
    <div className="flex flex-col h-full bg-[#1e1e1e]">
      {/* 顶部工具栏 */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--panel)] border-b border-[var(--border)]">
        {/* 文件名 */}
        <span className="text-[10px] text-[var(--text-secondary)] font-mono truncate flex-1">
          {fileName}
        </span>

        {/* 语言标签 */}
        <span className="text-[10px] text-[var(--text-tertiary)] bg-[var(--canvas)] px-1.5 py-0.5 rounded">
          {language}
        </span>

        {/* 修改状态 */}
        {isModified && (
          <span className="text-[10px] text-[var(--warning)]">已修改</span>
        )}

        {/* 只读标记 */}
        {readOnly && (
          <span className="text-[10px] text-[var(--text-tertiary)] bg-[var(--border)] px-1.5 py-0.5 rounded">
            只读
          </span>
        )}

        {/* 保存按钮 */}
        {!readOnly && onSave && (
          <button
            onClick={handleSave}
            disabled={!isModified || isSaving}
            className={`
              text-[10px] px-2 py-0.5 rounded transition-colors
              ${isModified && !isSaving
                ? 'bg-[var(--accent)] text-[var(--text)] hover:bg-[#3a8eef]'
                : 'bg-[var(--border)] text-[var(--text-tertiary)] cursor-not-allowed'
              }
            `}
            title="保存 (Ctrl+S)"
          >
            {isSaving ? '保存中...' : '保存'}
          </button>
        )}
      </div>

      {/* 编辑器区域 */}
      <div className="flex-1 overflow-hidden">
        {MonacoComponent ? (
          <MonacoComponent
            height="100%"
            language={language}
            theme={theme}
            value={content}
            onChange={(value) => handleChange(value)}
            onMount={handleEditorMount}
            options={{
              readOnly,
              minimap: { enabled: false },
              fontSize: 13,
              lineNumbers: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
              wordWrap: 'on',
              padding: { top: 8 },
              renderLineHighlight: 'line',
              smoothScrolling: true,
              cursorBlinking: 'smooth',
              bracketPairColorization: { enabled: true },
            }}
          />
        ) : (
          <TextareaFallback
            content={content}
            onChange={(v) => handleChange(v)}
            readOnly={readOnly}
            language={language}
            theme={theme}
          />
        )}
      </div>
    </div>
  )
}
