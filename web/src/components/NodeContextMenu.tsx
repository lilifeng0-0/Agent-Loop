/**
 * 节点右键菜单
 *
 * 右键节点时弹出上下文菜单，提供配置、启用/禁用、重置配置、删除操作。
 * 深色主题，跟随鼠标位置。
 * @module components/NodeContextMenu
 */

import { useEffect, useRef } from 'react'
import { GearSix, Power, ArrowCounterClockwise, Trash } from '@phosphor-icons/react'
import { useFlowStore } from '../store/useFlowStore'
import { INTERCEPTION_POINTS } from '../store/useSkillRegistryStore'
import { s } from './settings/shared'

/* ---- Props ---- */

export interface NodeContextMenuProps {
  x: number
  y: number
  nodeId: string
  nodeType: string
  onClose: () => void
  onOpenConfig: () => void
  /** 打开拦截点配置面板（展开节点 + Skill 列表编辑） */
  onOpenInterceptionPointConfig?: (nodeId: string) => void
}

/* ---- 菜单项定义 ---- */

interface MenuItemDef {
  key: string
  label: string
  icon: typeof GearSix
  danger?: boolean
  action: () => void
}

/* ---- 主组件 ---- */

export function NodeContextMenu({ x, y, nodeId, nodeType, onClose, onOpenConfig, onOpenInterceptionPointConfig }: NodeContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const nodes = useFlowStore((s) => s.nodes)
  const toggleNodeEnabled = useFlowStore((s) => s.toggleNodeEnabled)
  const resetNodeConfig = useFlowStore((s) => s.resetNodeConfig)
  const setNodeData = useFlowStore((s) => s.setNodeData)
  const onNodesChange = useFlowStore((s) => s.onNodesChange)

  // 查找当前节点
  const node = nodes.find((n) => n.id === nodeId)
  const nodeData = node?.data as Record<string, unknown> | undefined
  const isEnabled = nodeData?.enabled !== false

  // 判断是否为拦截点节点
  const isInterceptionPoint = nodeType === 'interceptionPointNode'

  // 点击外部关闭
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
      key: 'config',
      label: '配置',
      icon: GearSix,
      action: () => {
        if (isInterceptionPoint) {
          // 拦截点节点：展开节点以编辑 Skill 列表
          if (onOpenInterceptionPointConfig) {
            onOpenInterceptionPointConfig(nodeId)
          } else {
            // 降级：直接展开节点
            setNodeData(nodeId, { isExpanded: true })
          }
        } else {
          onOpenConfig()
        }
        onClose()
      },
    },
    {
      key: 'toggle',
      label: isEnabled ? '禁用' : '启用',
      icon: Power,
      action: () => {
        if (isInterceptionPoint) {
          // 拦截点节点：直接切换 enabled 状态
          setNodeData(nodeId, { enabled: !isEnabled })
        } else {
          toggleNodeEnabled(nodeId)
        }
        onClose()
      },
    },
    {
      key: 'reset',
      label: '重置配置',
      icon: ArrowCounterClockwise,
      action: () => {
        if (isInterceptionPoint) {
          // 拦截点节点：重置 mountedSkills 为默认值（直接存储 skill ID，kebab-case）
          const interceptionPointId = nodeData?.interceptionPointId as string | undefined
          if (interceptionPointId) {
            const ipConfig = INTERCEPTION_POINTS.find((ip) => ip.id === interceptionPointId)
            if (ipConfig) {
              setNodeData(nodeId, { mountedSkills: ipConfig.defaultSkillIds, enabled: true })
            }
          }
        } else {
          resetNodeConfig(nodeId)
        }
        onClose()
      },
    },
    {
      key: 'delete',
      label: '删除',
      icon: Trash,
      danger: true,
      action: () => {
        // 使用 ReactFlow 的节点删除机制
        onNodesChange([{ type: 'remove', id: nodeId }])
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
              background: 'transparent',
              color: item.danger ? 'var(--color-danger)' : 'var(--color-text)',
              fontSize: 14,
              cursor: 'pointer',
              transition: 'background 100ms ease',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLElement).style.background = item.danger
                ? 'rgba(239, 68, 68, 0.1)'
                : 'var(--color-hover)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'transparent'
            }}
          >
            <Icon size={18} />
            <span>{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}