import { memo, type ReactNode } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Brain } from '@phosphor-icons/react'
import { colorToRgb } from '../../utils/colorUtils'
import { createIconMap } from './shared-icon-map'

/** 图标映射表（FunctionNode 使用 22px 图标） */
const iconMap = createIconMap(22)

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

/**
 * FunctionNode — 功能类型节点
 * 左侧 success 色条标识功能节点，包含描述文字
 * 激活时 box-shadow 使用 success 色
 */
function FunctionNodeComponent({ data, selected }: NodeProps) {
  const d = data as {
    label: string
    description: string
    icon: string
    color: string
    isActive: boolean
    status: string
    enabled?: boolean
  }
  const accentColor = d.color || 'var(--color-success)'
  const isEnabled = d.enabled !== false

  /** 渲染图标：通过 iconMap 查找 Phosphor 图标 */
  const iconEl: ReactNode = iconMap[d.icon] ?? <Brain size={22} weight="regular" style={{ color: accentColor, flexShrink: 0, marginTop: 1 }} />

  return (
    <div
      className={`node-card ${d.isActive ? 'node-active' : ''} ${d.status === 'running' ? 'node-breathing' : ''}`}
      style={{
        minWidth: 220,
        borderWidth: 1,
        borderStyle: 'solid',
        borderTopColor: selected ? accentColor : 'var(--color-divider)',
        borderRightColor: selected ? accentColor : 'var(--color-divider)',
        borderBottomColor: selected ? accentColor : 'var(--color-divider)',
        borderLeftColor: accentColor,
        borderLeftWidth: selected ? 4 : 1,
        opacity: isEnabled ? 1 : 0.3,
        transition: 'opacity var(--transition-slow), border-color var(--transition-base), border-left-width var(--transition-spring), box-shadow var(--transition-slow)',
        ['--node-accent-rgb' as string]: colorToRgb(accentColor),
      }}
    >
      {/* 目标连接点 */}
      <Handle
        type="target"
        position={Position.Left}
        id="target-left"
        style={{
          width: 10,
          height: 10,
          background: 'var(--color-success)',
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
          transition: 'background-color var(--transition-base)',
          ...(d.status === 'running' ? { animation: 'statusPulse calc(var(--transition-status-pulse) * var(--animation-enabled)) cubic-bezier(0.4, 0, 0.6, 1) infinite' } : {}),
        }}
        title={statusLabels[d.status] ?? d.status}
      />

      {/* 内容区：图标 + 标签/描述垂直排列 */}
      <div style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 13,
        padding: '13px 18px',
      }}>
        {iconEl}
        <div style={{ minWidth: 0 }}>
          <div style={{
            fontSize: 13,
            fontWeight: 500,
            color: 'var(--color-text)',
            letterSpacing: -0.01,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
            {d.label}
          </div>
          {d.description && (
            <div style={{
              fontSize: 12,
              color: 'var(--color-text-tertiary)',
              marginTop: 2,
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
        </div>
      </div>

      {/* 源连接点 */}
      <Handle
        type="source"
        position={Position.Right}
        id="source-right"
        style={{
          width: 10,
          height: 10,
          background: 'var(--color-success)',
          border: '2px solid var(--color-canvas)',
        }}
      />
    </div>
  )
}

export const FunctionNode = memo(FunctionNodeComponent)
