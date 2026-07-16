import { memo } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from '@xyflow/react'
import { ElectronFlowParticles } from './shared-edge-animations'

/**
 * MessageEdge — 深色主题消息连线
 * - 默认颜色: var(--color-text-tertiary)，低调不抢视觉
 * - 流动时颜色: var(--color-accent)，品牌强调色
 * - 流动动画更克制: dasharray "6 4"，圆点 3px
 * - 标签适配深色主题
 *
 * 注意：SVG filter/marker 定义已迁移到 SharedSvgDefs（在 FlowCanvas 中全局渲染），
 * 此组件不再重复渲染 <defs>。
 */
function MessageEdgeComponent({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  label,
  style,
  markerEnd,
}: EdgeProps) {
  const isFlowing = (data as { isFlowing?: boolean } | undefined)?.isFlowing ?? false
  const isInactive = (data as { enabled?: boolean } | undefined)?.enabled === false

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  })

  return (
    <>
      {/* 基础连线 */}
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={isFlowing ? 'url(#arrowhead-accent)' : markerEnd}
        style={{
          ...style,
          strokeWidth: isFlowing ? 2 : 1,
          stroke: isFlowing
            ? 'var(--color-accent)'
            : (style?.stroke as string ?? 'var(--color-text-tertiary)'),
          opacity: isInactive ? 0.2 : 1,
          transition: 'opacity var(--transition-slow)',
        }}
      />

      {/* 流动虚线叠加层 — dasharray "6 4" 更明显的流动感 */}
      {isFlowing && !isInactive && (
        <path
          d={edgePath}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth={1.5}
          strokeDasharray="6 4"
          className="edge-flowing"
          opacity={0.5}
        />
      )}

      {/* 电子流粒子 — 3 个粒子错开运动 + 辉光尾迹 */}
      {isFlowing && !isInactive && (
        <ElectronFlowParticles edgePath={edgePath} />
      )}

      {/* 边标签 */}
      {label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all',
              fontSize: 11,
              background: 'var(--color-surface)',
              color: 'var(--color-text-secondary)',
              padding: '2px 8px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--color-border)',
              whiteSpace: 'nowrap',
              opacity: isInactive ? 0.3 : 1,
              transition: 'opacity var(--transition-slow)',
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const MessageEdge = memo(MessageEdgeComponent)
