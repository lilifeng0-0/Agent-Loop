/**
 * UndoButton — 撤销按钮组件
 *
 * 嵌入用户消息气泡左侧，鼠标悬浮气泡时显示。
 * 点击后触发链式回退，撤销该轮及之后的所有对话。
 *
 * @module components/chat/UndoButton
 */

import { useState } from 'react'
import { ArrowCounterClockwise } from '@phosphor-icons/react'

/** UndoButton 组件 Props */
interface UndoButtonProps {
  /** 轮次索引 */
  roundIndex: number
  /** 是否禁用（Agent 运行中时禁用） */
  isDisabled: boolean
  /** 撤销回调 */
  onUndo: (roundIndex: number) => void
  /** 是否可见（由父级消息行的 hover 状态控制） */
  isVisible?: boolean
}

/** 撤销按钮 */
export function UndoButton({ roundIndex, isDisabled, onUndo, isVisible }: UndoButtonProps) {
  const [isHovered, setIsHovered] = useState(false)
  const [isPressed, setIsPressed] = useState(false)

  if (isDisabled) return null

  // 按钮可见性由父级消息行的 hover 状态控制
  const shouldShow = isVisible || isHovered || isPressed

  const iconColor = isPressed
    ? 'var(--color-accent)'
    : isHovered
      ? 'var(--color-text-secondary)'
      : 'var(--color-text-tertiary)'
  const bgColor = isPressed
    ? 'var(--color-accent-subtle)'
    : isHovered
      ? 'var(--color-hover)'
      : 'transparent'

  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        onUndo(roundIndex)
      }}
      title="撤销此轮及后续对话"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 24,
        height: 24,
        border: 'none',
        borderRadius: 'var(--radius-sm)',
        background: bgColor,
        color: iconColor,
        cursor: 'pointer',
        transition: 'all var(--transition-base)',
        padding: 0,
        flexShrink: 0,
        opacity: shouldShow ? 1 : 0,
        animation: shouldShow ? 'undoIconFadeIn 150ms ease-out' : undefined,
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => {
        setIsHovered(false)
        setIsPressed(false)
      }}
      onMouseDown={() => setIsPressed(true)}
      onMouseUp={() => setIsPressed(false)}
    >
      <ArrowCounterClockwise size={14} />
    </button>
  )
}
