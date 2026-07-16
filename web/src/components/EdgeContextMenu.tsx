/**
 * 连线右键菜单
 *
 * 右键连线时弹出上下文菜单，提供删除连线和编辑标签操作。
 * 深色主题，跟随鼠标位置，与其他上下文菜单保持一致的视觉风格。
 * @module components/EdgeContextMenu
 */

import { useEffect, useRef, useState } from 'react'
import { Trash, PencilSimple } from '@phosphor-icons/react'
import { s } from './settings/shared'

/* ---- Props ---- */

export interface EdgeContextMenuProps {
  /** 菜单显示的 X 坐标（屏幕坐标） */
  x: number
  /** 菜单显示的 Y 坐标（屏幕坐标） */
  y: number
  /** 连线 ID */
  edgeId: string
  /** 关闭菜单回调 */
  onClose: () => void
  /** 删除连线回调 */
  onDeleteEdge: (edgeId: string) => void
  /** 编辑标签回调 */
  onEditLabel: (edgeId: string) => void
}

/* ---- 菜单项定义 ---- */

interface MenuItemDef {
  key: string
  label: string
  icon: typeof Trash
  danger?: boolean
  action: () => void
}

/* ---- 主组件 ---- */

export function EdgeContextMenu({ x, y, edgeId, onClose, onDeleteEdge, onEditLabel }: EdgeContextMenuProps) {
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
      key: 'editLabel',
      label: '编辑标签',
      icon: PencilSimple,
      action: () => {
        onEditLabel(edgeId)
        onClose()
      },
    },
    {
      key: 'deleteEdge',
      label: '删除连线',
      icon: Trash,
      danger: true,
      action: () => {
        onDeleteEdge(edgeId)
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
            onClick={item.action}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              border: 'none',
              background: isHovered
                ? (item.danger ? 'rgba(239, 68, 68, 0.1)' : 'var(--color-hover)')
                : 'transparent',
              color: item.danger ? 'var(--color-danger)' : 'var(--color-text)',
              fontSize: 14,
              cursor: 'pointer',
              transition: 'background var(--transition-fast)',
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