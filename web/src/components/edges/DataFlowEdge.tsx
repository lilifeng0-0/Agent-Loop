/**
 * DataFlowEdge — 数据流预览连线
 *
 * 在连线中间显示数据流摘要标签，标签有背景色，
 * 根据 dataType 不同颜色不同。
 * 标签最多显示 50 字符，超出截断 + "..."
 * 运行时标签有淡入动画。
 */

import { memo } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from '@xyflow/react'
import { useFlowStore } from '../../store/useFlowStore'
import type { EdgeFlowSummary } from '../../types'

/** dataType → 背景色和文字色 */
const dataTypeColors: Record<string, { bg: string; text: string }> = {
  'prompt': { bg: 'var(--color-purple)', text: 'var(--color-purple)' },
  'llm-response': { bg: 'var(--color-green-light)', text: 'var(--color-green-light)' },
  'tool-call': { bg: 'var(--color-blue)', text: 'var(--color-blue)' },
  'tool-result': { bg: 'var(--color-emerald)', text: 'var(--color-emerald)' },
  'message': { bg: 'var(--color-warning)', text: 'var(--color-warning)' },
  'error': { bg: 'var(--color-danger)', text: 'var(--color-danger)' },
}

/** 截断文本到指定长度 */
function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '...' : text
}

function DataFlowEdgeComponent({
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
  animated,
}: EdgeProps) {
  const isFlowing = (data as { isFlowing?: boolean } | undefined)?.isFlowing ?? false
  const isInactive = (data as { inactive?: boolean } | undefined)?.inactive ?? false

  // 从 store 获取数据流摘要
  const flowSummary = useFlowStore((s) => s.edgeFlowSummaries[id])

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  })

  // 数据流标签文本
  const flowLabel = flowSummary ? truncate(flowSummary.summary, 50) : null
  const flowColors = flowSummary ? (dataTypeColors[flowSummary.dataType] ?? dataTypeColors['message']!) : null

  // 最终显示的标签：优先数据流摘要，否则使用原始 label
  const displayLabel = flowLabel ?? (typeof label === 'string' ? label : null)
  const isDataFlowLabel = flowLabel !== null

  return (
    <>
      {/* SVG 电子流辉光滤镜 */}
      <svg style={{ position: 'absolute', width: 0, height: 0 }}>
        <defs>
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
        markerEnd={markerEnd}
        style={{
          ...style,
          strokeWidth: isFlowing ? 2.5 : 1.5,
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
      {displayLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all',
              fontSize: isDataFlowLabel ? 10 : 11,
              background: isDataFlowLabel && flowColors
                ? flowColors.bg
                : 'var(--color-surface)',
              color: isDataFlowLabel && flowColors
                ? flowColors.text
                : 'var(--color-text-secondary)',
              padding: '2px 8px',
              borderRadius: isDataFlowLabel ? 6 : 'var(--radius-sm)',
              border: isDataFlowLabel
                ? `1px solid ${flowColors?.text ?? 'var(--color-border)'}30`
                : '1px solid var(--color-border)',
              whiteSpace: 'nowrap',
              opacity: isInactive ? 0.3 : 1,
              transition: 'opacity 300ms ease',
              fontWeight: isDataFlowLabel ? 500 : 400,
              maxWidth: 200,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              ...(isDataFlowLabel ? {
                animation: 'dataflow-fadein 400ms ease-out',
              } : {}),
            }}
          >
            {displayLabel}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

// 注入淡入动画样式（全局只注入一次）
let dataFlowStyleInjected = false
if (typeof document !== 'undefined' && !dataFlowStyleInjected) {
  const style = document.createElement('style')
  style.id = 'dataflow-edge-animation'
  style.textContent = `
    @keyframes dataflow-fadein {
      0% { opacity: 0; transform: translate(-50%, -50%) scale(0.9); }
      100% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
    }
  `
  document.head.appendChild(style)
  dataFlowStyleInjected = true
}

export const DataFlowEdge = memo(DataFlowEdgeComponent)