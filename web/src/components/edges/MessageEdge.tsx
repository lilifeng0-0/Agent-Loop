import { memo } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from '@xyflow/react'

/**
 * MessageEdge — 深色主题消息连线
 * - 默认颜色: var(--color-text-tertiary)，低调不抢视觉
 * - 流动时颜色: var(--color-accent)，品牌强调色
 * - 流动动画更克制: dasharray "6 3"，圆点 3px
 * - 标签适配深色主题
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
  const isInactive = (data as { inactive?: boolean } | undefined)?.inactive ?? false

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
      {/* SVG 箭头 marker 定义 + 电子流辉光滤镜 */}
      <svg style={{ position: 'absolute', width: 0, height: 0 }}>
        <defs>
          <marker
            id="arrowhead"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#71717a" />
          </marker>
          <marker
            id="arrowhead-accent"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#FFD700" />
          </marker>
          <filter id="electron-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
      </svg>

      {/* 基础连线 */}
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={isFlowing ? 'url(#arrowhead-accent)' : markerEnd}
        style={{
          ...style,
          strokeWidth: isFlowing ? 2 : 1.5,
          stroke: isFlowing
            ? 'var(--color-accent)'
            : (style?.stroke as string ?? 'var(--color-text-tertiary)'),
          opacity: isInactive ? 0.2 : 1,
          transition: 'opacity 300ms ease',
        }}
      />

      {/* 流动虚线叠加层（更密集的 dasharray） */}
      {isFlowing && !isInactive && (
        <path
          d={edgePath}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth={1.5}
          strokeDasharray="4 6"
          className="edge-flowing"
          opacity={0.4}
        />
      )}

      {/* 电子流粒子 — 3 个粒子错开运动 + 辉光尾迹 */}
      {isFlowing && !isInactive && (
        <>
          <circle r={3} fill="#FFD700" opacity={0.9} filter="url(#electron-glow)">
            <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="0s" />
          </circle>
          <circle r={2.5} fill="#FFD700" opacity={0.7} filter="url(#electron-glow)">
            <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="0.6s" />
          </circle>
          <circle r={2} fill="#FFD700" opacity={0.5} filter="url(#electron-glow)">
            <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="1.2s" />
          </circle>
        </>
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
              transition: 'opacity 300ms ease',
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
