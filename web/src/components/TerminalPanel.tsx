/**
 * 终端面板组件
 *
 * 显示 Bash 工具的命令执行历史和输出。
 * 支持滚动查看、状态显示（运行中/完成/错误）和清屏。
 *
 * @module components/TerminalPanel
 */

import { useEffect, useRef, memo } from 'react'

// ===== Props 类型定义 =====

export interface TerminalLine {
  /** 行类型 */
  type: 'command' | 'output' | 'error'
  /** 内容 */
  content: string
  /** 时间戳 */
  timestamp: number
}

export interface TerminalPanelProps {
  /** 终端输出行 */
  lines: TerminalLine[]
  /** 清屏回调 */
  onClear?: () => void
}

// ===== 单行输出组件 =====

interface TerminalLineItemProps {
  line: TerminalLine
}

const TerminalLineItem = memo(function TerminalLineItem({ line }: TerminalLineItemProps) {
  /** 根据类型选择颜色 */
  const colorClass =
    line.type === 'command'
      ? 'text-[var(--success)]'   // 命令行：绿色
      : line.type === 'error'
        ? 'text-[var(--danger)]'  // 错误：红色
        : 'text-[#d4d4d4]'  // 输出：白色

  /** 命令行前缀 */
  const prefix = line.type === 'command' ? '$ ' : ''

  /** 时间格式化 */
  const time = new Date(line.timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

  return (
    <div className={`flex gap-2 ${colorClass} font-mono text-[10px] leading-5`}>
      {/* 时间戳 */}
      <span className="text-[var(--text-tertiary)] flex-shrink-0 select-none w-16 text-right">{time}</span>

      {/* 内容 */}
      <pre className="whitespace-pre-wrap break-all flex-1 min-w-0">{prefix}{line.content}</pre>
    </div>
  )
})

// ===== 状态指示器 =====

interface StatusIndicatorProps {
  lines: TerminalLine[]
}

function StatusIndicator({ lines }: StatusIndicatorProps) {
  if (lines.length === 0) return null

  const lastLine = lines[lines.length - 1]

  // 判断最后一条命令的状态
  let status: 'running' | 'success' | 'error' | 'idle' = 'idle'
  let statusText = '空闲'
  let statusColor = 'bg-gray-500'

  // 查找最后一条命令
  let lastCommandIdx = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (line && line.type === 'command') {
      lastCommandIdx = i
      break
    }
  }

  if (lastCommandIdx >= 0) {
    // 检查命令之后是否有错误
    const hasError = lines.slice(lastCommandIdx + 1).some((l) => l.type === 'error')
    const hasOutput = lines.slice(lastCommandIdx + 1).some((l) => l.type === 'output' || l.type === 'error')

    if (hasError) {
      status = 'error'
      statusText = '执行出错'
      statusColor = 'bg-[var(--danger)]'
    } else if (hasOutput) {
      status = 'success'
      statusText = '执行完成'
      statusColor = 'bg-[var(--success)]'
    } else {
      status = 'running'
      statusText = '运行中...'
      statusColor = 'bg-[var(--warning)] animate-pulse'
    }
  }

  return (
    <div className="flex items-center gap-2 text-[10px] text-[var(--text-secondary)]">
      <div className={`w-2 h-2 rounded-[var(--radius)] ${statusColor}`} />
      <span>{statusText}</span>
    </div>
  )
}

// ===== 主组件 =====

export function TerminalPanel({ lines, onClear }: TerminalPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  /** 自动滚动到底部 */
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [lines])

  return (
    <div className="flex flex-col h-full bg-[#0d1117]">
      {/* 标题栏 */}
      <div className="px-3 py-1.5 bg-[var(--panel)] border-b border-[var(--border)] flex items-center gap-2">
        <span className="text-[10px] font-semibold text-[var(--text)]">⬛ 终端</span>

        {/* 状态指示 */}
        <StatusIndicator lines={lines} />

        {/* 行数 */}
        <span className="text-[10px] text-[var(--text-tertiary)] ml-auto">
          {lines.length} 行
        </span>

        {/* 清屏按钮 */}
        {onClear && (
          <button
            onClick={onClear}
            className="text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] px-1.5 py-0.5 rounded hover:bg-[var(--canvas)] transition-colors"
            title="清屏"
          >
            🗑️ 清屏
          </button>
        )}
      </div>

      {/* 终端输出区域 */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-3 py-2 font-mono"
      >
        {lines.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-center text-[var(--text-tertiary)]">
              <div className="text-lg mb-1">⬛</div>
              <div className="text-[10px]">等待命令执行...</div>
            </div>
          </div>
        ) : (
          <div className="space-y-0.5">
            {lines.map((line, i) => (
              <TerminalLineItem key={`${line.timestamp}-${i}`} line={line} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}