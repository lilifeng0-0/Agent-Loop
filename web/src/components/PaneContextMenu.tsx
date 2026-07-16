/**
 * 画布空白处右键菜单
 *
 * 右键画布空白区域时弹出上下文菜单，提供保存为模板、粘贴节点、全选节点操作。
 * 深色主题，跟随鼠标位置，与 NodeContextMenu 保持一致的视觉风格。
 * @module components/PaneContextMenu
 */

import { useEffect, useRef, useState } from 'react'
import { FloppyDisk, Clipboard, SquaresFour, ArrowClockwise } from '@phosphor-icons/react'
import { s } from './settings/shared'

/* ---- Props ---- */

export interface PaneContextMenuProps {
  /** 菜单显示的 X 坐标（屏幕坐标） */
  x: number
  /** 菜单显示的 Y 坐标（屏幕坐标） */
  y: number
  /** 关闭菜单回调 */
  onClose: () => void
  /** 保存为模板回调 */
  onSaveAsTemplate: () => void
  /** 粘贴节点回调 */
  onPasteNode: () => void
  /** 全选节点回调 */
  onSelectAll: () => void
  /** 剪贴板是否为空（控制粘贴按钮禁用状态） */
  isClipboardEmpty: boolean
  /** 刷新工作流回调 */
  onRefresh: () => void
}

/* ---- 菜单项定义 ---- */

interface MenuItemDef {
  key: string
  label: string
  icon: typeof FloppyDisk
  disabled?: boolean
  action: () => void
}

/* ---- 主组件 ---- */

export function PaneContextMenu({ x, y, onClose, onSaveAsTemplate, onPasteNode, onSelectAll, isClipboardEmpty, onRefresh }: PaneContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)

  // 点击外部关闭 & Escape 键关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // 使用 setTimeout 避免当前右键事件立即触发关闭
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside)
      document.addEventListener('keydown', handleKeyDown)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose])

  // 菜单项
  const menuItems: MenuItemDef[] = [
    {
      key: 'refresh',
      label: '刷新',
      icon: ArrowClockwise,
      action: () => {
        onRefresh()
        onClose()
      },
    },
    {
      key: 'saveAsTemplate',
      label: '保存为模板',
      icon: FloppyDisk,
      action: () => {
        onSaveAsTemplate()
        onClose()
      },
    },
    {
      key: 'pasteNode',
      label: '粘贴节点',
      icon: Clipboard,
      disabled: isClipboardEmpty,
      action: () => {
        onPasteNode()
        onClose()
      },
    },
    {
      key: 'selectAll',
      label: '全选节点',
      icon: SquaresFour,
      action: () => {
        onSelectAll()
        onClose()
      },
    },
  ]

  return (
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        left: x,
        top: y,
        zIndex: 100,
        minWidth: 160,
        ...s.panel,
        borderRadius: 8,
        border: '1px solid var(--color-border)',
        boxShadow: '0 4px 20px rgba(0,0,0,0.4)',
        padding: '4px 0',
        overflow: 'hidden',
      }}
    >
      {menuItems.map((item) => {
        const Icon = item.icon
        const isHovered = hoveredKey === item.key
        return (
          <button
            key={item.key}
            onClick={item.disabled ? undefined : item.action}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              border: 'none',
              background: isHovered && !item.disabled ? 'var(--color-hover)' : 'transparent',
              color: 'var(--color-text)',
              fontSize: 14,
              cursor: item.disabled ? 'not-allowed' : 'pointer',
              opacity: item.disabled ? 0.4 : 1,
              transition: 'background 100ms ease',
              textAlign: 'left',
            }}
            onMouseEnter={() => setHoveredKey(item.key)}
            onMouseLeave={() => setHoveredKey(null)}
          >
            <Icon size={18} />
            <span>{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}