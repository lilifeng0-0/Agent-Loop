/**
 * CLINode — CLI 工具节点
 *
 * 画布中的 CLI 命令节点，左侧 accent 色条标识功能节点。
 * 包含命令行显示、可折叠输出区域（终端风格）。
 * 状态指示：idle / running / success / error
 */

import { memo, useState, useCallback } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Terminal, CaretDown, CaretRight, Play, Spinner, PencilSimple } from '@phosphor-icons/react'
import { colorToRgb } from '../../utils/colorUtils'
import { useFlowStore } from '../../store/useFlowStore'
import type { CLINodeData } from '../../types'

/** 节点状态 → 颜色映射 */
const statusColors: Record<string, string> = {
  idle: 'var(--color-text-tertiary)',
  running: 'var(--color-warning)',
  success: 'var(--color-success)',
  error: 'var(--color-danger)',
}

/** 节点状态 → 标签映射 */
const statusLabels: Record<string, string> = {
  idle: '就绪',
  running: '运行中',
  success: '完成',
  error: '错误',
}

/** 将命令和参数拼接为完整命令行字符串 */
function buildCommandLine(command: string, args: string[]): string {
  const parts = [command, ...args]
  return parts.join(' ')
}

/** 引号感知的参数分割：支持双引号包裹的参数 */
function splitArgsQuoted(input: string): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (ch === ' ' && !inQuotes) {
      if (current.length > 0) {
        result.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current.length > 0) {
    result.push(current)
  }
  return result
}

function CLINodeComponent({ data, selected, id }: NodeProps) {
  const d = data as CLINodeData
  const accentColor = d.color || 'var(--color-success)'
  const commandLine = buildCommandLine(d.command ?? '', d.args ?? [])
  const hasOutput = (d.output ?? '').length > 0

  // 折叠状态：优先使用 data.isOutputExpanded，否则默认折叠
  const [isOutputExpanded, setIsOutputExpanded] = useState(
    d.isOutputExpanded ?? false
  )
  // hover 状态
  const [isHovered, setIsHovered] = useState(false)
  const [isOutputHeaderHovered, setIsOutputHeaderHovered] = useState(false)
  const [isExecButtonHovered, setIsExecButtonHovered] = useState(false)
  const [isEditIconHovered, setIsEditIconHovered] = useState(false)
  // 编辑模式状态
  const [isEditing, setIsEditing] = useState(false)
  const [editCommand, setEditCommand] = useState(d.command ?? '')
  const [editArgs, setEditArgs] = useState((d.args ?? []).join(' '))
  const [editWorkingDir, setEditWorkingDir] = useState(d.workingDir ?? '')
  // input focus 状态（用于 focus 样式）
  const [focusedInput, setFocusedInput] = useState<string | null>(null)

  const handleToggleOutput = useCallback(() => {
    const newValue = !isOutputExpanded
    setIsOutputExpanded(newValue)
    // 同步折叠状态到 useFlowStore，确保持久化
    if (id) {
      useFlowStore.getState().setNodeData(id, { isOutputExpanded: newValue })
    }
  }, [isOutputExpanded, id])

  const handleExecute = useCallback(() => {
    if (d.status === 'running' || !id) return
    useFlowStore.getState().executeCLI(id)
  }, [d.status, id])

  /** 进入编辑模式 */
  const handleStartEdit = useCallback(() => {
    if (d.status === 'running') return
    setEditCommand(d.command ?? '')
    setEditArgs((d.args ?? []).join(' '))
    setEditWorkingDir(d.workingDir ?? '')
    setIsEditing(true)
  }, [d.command, d.args, d.workingDir, d.status])

  /** 保存编辑 */
  const handleSaveEdit = useCallback(() => {
    if (!editCommand.trim()) return
    const argsArray = editArgs.trim() ? splitArgsQuoted(editArgs.trim()) : []
    useFlowStore.getState().setNodeData(id, {
      command: editCommand.trim(),
      args: argsArray,
      workingDir: editWorkingDir.trim(),
    })
    setIsEditing(false)
    setFocusedInput(null)
  }, [id, editCommand, editArgs, editWorkingDir])

  /** 取消编辑 */
  const handleCancelEdit = useCallback(() => {
    setEditCommand(d.command ?? '')
    setEditArgs((d.args ?? []).join(' '))
    setEditWorkingDir(d.workingDir ?? '')
    setIsEditing(false)
    setFocusedInput(null)
  }, [d.command, d.args, d.workingDir])

  /** input 键盘事件 */
  const handleInputKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSaveEdit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      handleCancelEdit()
    }
  }, [handleSaveEdit, handleCancelEdit])

  return (
    <div
      className={`node-card ${d.isActive ? 'node-active' : ''} ${d.status === 'running' ? 'node-breathing' : ''}`}
      style={{
        minWidth: 240,
        maxWidth: 320,
        borderWidth: 1,
        borderStyle: 'solid',
        borderTopColor: selected ? accentColor : 'var(--color-divider)',
        borderRightColor: selected ? accentColor : 'var(--color-divider)',
        borderBottomColor: selected ? accentColor : 'var(--color-divider)',
        borderLeftColor: accentColor,
        borderLeftWidth: selected ? 4 : 1,
        position: 'relative',
        transition: 'opacity var(--transition-slow), border-color var(--transition-base), border-left-width var(--transition-spring), box-shadow var(--transition-slow)',
        ['--node-accent-rgb' as string]: colorToRgb(accentColor),
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* 目标连接点（左侧输入） */}
      <Handle
        type="target"
        position={Position.Left}
        id="target-left"
        style={{
          width: 10,
          height: 10,
          background: accentColor,
          border: '2px solid var(--color-canvas)',
        }}
      />

      {/* 右上角状态指示器 */}
      <div
        style={{
          position: 'absolute',
          top: -3,
          right: -3,
          width: 8,
          height: 8,
          borderRadius: '50%',
          backgroundColor: statusColors[d.status] ?? 'var(--color-text-tertiary)',
          border: '1px solid var(--color-canvas)',
          ...(d.status === 'running' ? { animation: 'statusPulse calc(var(--transition-status-pulse) * var(--animation-enabled)) cubic-bezier(0.4, 0, 0.6, 1) infinite' } : {}),
        }}
        title={statusLabels[d.status] ?? d.status}
      />

      {/* === 头部区域：图标 + 标签 + 状态 === */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 15px',
      }}>
        {/* Terminal 图标 */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 28,
          height: 28,
          borderRadius: 'var(--radius-sm)',
          background: `${accentColor}18`,
          flexShrink: 0,
        }}>
          {d.status === 'running' ? (
            <Spinner size={16} style={{ color: accentColor, animation: 'spin 1s linear infinite' }} />
          ) : (
            <Terminal size={16} style={{ color: accentColor }} />
          )}
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          {/* 标签行 */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}>
            <span style={{
              fontSize: 13,
              fontWeight: 500,
              color: 'var(--color-text)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
              {d.label || 'CLI 工具'}
            </span>
            {/* 编辑图标（非编辑模式显示） */}
            {!isEditing && d.status !== 'running' && (
              <PencilSimple
                size={13}
                weight="regular"
                onClick={handleStartEdit}
                onMouseEnter={() => setIsEditIconHovered(true)}
                onMouseLeave={() => setIsEditIconHovered(false)}
                style={{
                  color: isEditIconHovered ? 'var(--color-accent)' : 'var(--color-text-tertiary)',
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'color 150ms ease',
                }}
              />
            )}
            {/* 状态标签 */}
            <span style={{
              fontSize: 10,
              padding: '1px 5px',
              borderRadius: 3,
              background: `${statusColors[d.status] ?? 'var(--color-text-tertiary)'}20`,
              color: statusColors[d.status] ?? 'var(--color-text-tertiary)',
              flexShrink: 0,
              lineHeight: '14px',
            }}>
              {statusLabels[d.status] ?? d.status}
            </span>
          </div>

          {/* 命令行（非编辑模式） */}
          {!isEditing && (
            <div
              onDoubleClick={handleStartEdit}
              style={{
                fontSize: 12,
                fontFamily: 'var(--font-mono)',
                color: 'var(--color-text-secondary)',
                marginTop: 3,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                cursor: d.status !== 'running' ? 'text' : 'default',
                userSelect: 'none',
              }}
              title="双击编辑命令"
            >
              $ {commandLine || '(未设置)'}
            </div>
          )}

          {/* 编辑表单（编辑模式） */}
          {isEditing && (
            <div style={{
              marginTop: 6,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}>
              {/* 命令 input */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label style={{
                  fontSize: 11,
                  color: 'var(--color-text-secondary)',
                  flexShrink: 0,
                  width: 36,
                }}>
                  命令:
                </label>
                <input
                  value={editCommand}
                  onChange={(e) => setEditCommand(e.target.value)}
                  onFocus={() => setFocusedInput('command')}
                  onBlur={() => setFocusedInput(null)}
                  onKeyDown={handleInputKeyDown}
                  autoFocus
                  placeholder="如 claude"
                  style={{
                    width: '100%',
                    padding: '4px 8px',
                    fontSize: 12,
                    fontFamily: 'var(--font-mono)',
                    background: 'var(--color-input)',
                    border: `1px solid ${focusedInput === 'command' ? 'var(--color-accent)' : 'var(--color-border)'}`,
                    borderRadius: 4,
                    color: 'var(--color-text)',
                    outline: 'none',
                    transition: 'border-color 150ms ease',
                  }}
                />
              </div>
              {/* 参数 input */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label style={{
                  fontSize: 11,
                  color: 'var(--color-text-secondary)',
                  flexShrink: 0,
                  width: 36,
                }}>
                  参数:
                </label>
                <input
                  value={editArgs}
                  onChange={(e) => setEditArgs(e.target.value)}
                  onFocus={() => setFocusedInput('args')}
                  onBlur={() => setFocusedInput(null)}
                  onKeyDown={handleInputKeyDown}
                  placeholder="如 --model sonnet"
                  style={{
                    width: '100%',
                    padding: '4px 8px',
                    fontSize: 12,
                    fontFamily: 'var(--font-mono)',
                    background: 'var(--color-input)',
                    border: `1px solid ${focusedInput === 'args' ? 'var(--color-accent)' : 'var(--color-border)'}`,
                    borderRadius: 4,
                    color: 'var(--color-text)',
                    outline: 'none',
                    transition: 'border-color 150ms ease',
                  }}
                />
              </div>
              {/* 工作目录 input */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label style={{
                  fontSize: 11,
                  color: 'var(--color-text-secondary)',
                  flexShrink: 0,
                  width: 36,
                }}>
                  目录:
                </label>
                <input
                  value={editWorkingDir}
                  onChange={(e) => setEditWorkingDir(e.target.value)}
                  onFocus={() => setFocusedInput('workingDir')}
                  onBlur={() => setFocusedInput(null)}
                  onKeyDown={handleInputKeyDown}
                  placeholder="如 /path/to/project"
                  style={{
                    width: '100%',
                    padding: '4px 8px',
                    fontSize: 12,
                    fontFamily: 'var(--font-mono)',
                    background: 'var(--color-input)',
                    border: `1px solid ${focusedInput === 'workingDir' ? 'var(--color-accent)' : 'var(--color-border)'}`,
                    borderRadius: 4,
                    color: 'var(--color-text)',
                    outline: 'none',
                    transition: 'border-color 150ms ease',
                  }}
                />
              </div>
              <div style={{
                fontSize: 10,
                color: 'var(--color-text-tertiary)',
                marginTop: 2,
              }}>
                Enter 保存 · Escape 取消
              </div>
            </div>
          )}
        </div>

        {/* 执行按钮 */}
        <button
          onClick={handleExecute}
          disabled={d.status === 'running'}
          onMouseEnter={() => setIsExecButtonHovered(true)}
          onMouseLeave={() => setIsExecButtonHovered(false)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 10px',
            borderRadius: 4,
            border: '1px solid var(--color-success)',
            background: isExecButtonHovered && d.status !== 'running'
              ? 'var(--color-success)'
              : 'transparent',
            color: isExecButtonHovered && d.status !== 'running'
              ? 'var(--color-text-on-accent)'
              : 'var(--color-success)',
            fontSize: 11,
            cursor: d.status === 'running' ? 'not-allowed' : 'pointer',
            opacity: d.status === 'running' ? 0.5 : 1,
            transition: 'all 150ms ease',
            flexShrink: 0,
            outline: 'none',
          }}
        >
          {d.status === 'running' ? (
            <Spinner size={12} style={{ animation: 'spin 1s linear infinite' }} />
          ) : (
            <Play size={12} weight="fill" />
          )}
          <span>
            {d.status === 'running'
              ? '执行中...'
              : d.status === 'success' || d.status === 'error'
                ? '重新执行'
                : '执行'}
          </span>
        </button>
      </div>

      {/* === 描述区域（可选） === */}
      {d.description && (
        <div style={{
          fontSize: 12,
          color: 'var(--color-text-tertiary)',
          padding: '0 15px 8px',
          lineHeight: 1.4,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
        }}>
          {d.description}
        </div>
      )}

      {/* === 参数配置区域（非编辑模式下，当有环境变量或工作目录时显示） === */}
      {!isEditing && (d.workingDir || (d.env && Object.keys(d.env).length > 0)) && (
        <div style={{
          borderTop: '1px solid var(--color-divider)',
          padding: '6px 15px',
        }}>
          {d.workingDir && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
              fontFamily: 'var(--font-mono)',
            }}>
              <span style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}>cwd:</span>
              <span style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {d.workingDir}
              </span>
            </div>
          )}
          {d.env && Object.keys(d.env).length > 0 && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
              fontFamily: 'var(--font-mono)',
              marginTop: d.workingDir ? 3 : 0,
            }}>
              <span style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}>env:</span>
              <span style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {Object.keys(d.env).join(', ')}
              </span>
            </div>
          )}
        </div>
      )}

      {/* === 可折叠输出区域 === */}
      {hasOutput && (
        <div style={{
          borderTop: '1px solid var(--color-divider)',
        }}>
          {/* 输出区域标题栏（可点击折叠/展开） */}
          <div
            onClick={handleToggleOutput}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 15px',
              cursor: 'pointer',
              background: isOutputHeaderHovered ? 'var(--color-hover)' : 'transparent',
              transition: 'background var(--transition-base)',
              userSelect: 'none',
            }}
            onMouseEnter={() => setIsOutputHeaderHovered(true)}
            onMouseLeave={() => setIsOutputHeaderHovered(false)}
          >
            {isOutputExpanded ? (
              <CaretDown size={12} style={{ color: 'var(--color-text-tertiary)' }} />
            ) : (
              <CaretRight size={12} style={{ color: 'var(--color-text-tertiary)' }} />
            )}
            <span style={{
              fontSize: 11,
              fontWeight: 500,
              color: 'var(--color-text-secondary)',
              textTransform: 'uppercase',
              letterSpacing: 0.05,
            }}>
              输出
            </span>
          </div>

          {/* 终端风格输出内容 */}
          {isOutputExpanded && (
            <div style={{
              margin: '0 10px 10px',
              padding: '8px 10px',
              background: 'var(--color-terminal-bg)',
              borderRadius: 'var(--radius-sm)',
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
              lineHeight: 1.5,
              color: 'var(--color-terminal-text)',
              maxHeight: 160,
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}>
              {/* 命令回显 */}
              <div style={{ color: 'var(--color-terminal-command)' }}>
                $ {commandLine}
              </div>
              {/* 输出内容 */}
              <div style={{
                color: d.status === 'error' ? 'var(--color-terminal-error)' : 'var(--color-terminal-text)',
                marginTop: 4,
              }}>
                {d.output}
              </div>
              {/* 运行中光标 */}
              {d.status === 'running' && (
                <span className="typing-cursor" />
              )}
            </div>
          )}
        </div>
      )}

      {/* 源连接点（右侧输出） */}
      <Handle
        type="source"
        position={Position.Right}
        id="source-right"
        style={{
          width: 10,
          height: 10,
          background: accentColor,
          border: '2px solid var(--color-canvas)',
        }}
      />
    </div>
  )
}

export const CLINode = memo(CLINodeComponent)