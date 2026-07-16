import { memo } from 'react'
import type { AlignmentGuide } from '../utils/alignment-utils'

interface AlignmentGuidesProps {
  /** 当前检测到的对齐线列表 */
  guides: AlignmentGuide[]
  /** React Flow 的视口变换信息（用于将画布坐标转换为屏幕坐标） */
  viewport: { x: number; y: number; zoom: number }
}

/** 判断对齐类型是否为垂直线 */
function isVerticalLine(type: AlignmentGuide['type']): boolean {
  return type === 'left' || type === 'right' || type === 'centerX'
}

function AlignmentGuidesComponent({ guides, viewport }: AlignmentGuidesProps) {
  if (guides.length === 0) return null

  const { x: vpX, y: vpY, zoom } = viewport

  return (
    <svg
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 5,
      }}
    >
      {guides.map((guide, index) => {
        const vertical = isVerticalLine(guide.type)

        if (vertical) {
          // 垂直线
          const x = guide.position * zoom + vpX
          const y1 = guide.start * zoom + vpY
          const y2 = guide.end * zoom + vpY
          return (
            <g key={`${guide.type}-${guide.targetNodeId}`}>
              <line
                x1={x} y1={y1} x2={x} y2={y2}
                stroke="var(--color-accent)"
                strokeWidth={1}
                strokeDasharray="4 3"
                opacity={0.7}
              />
              {/* 端点圆点 */}
              <circle cx={x} cy={y1} r={3} fill="var(--color-accent)" opacity={0.7} />
              <circle cx={x} cy={y2} r={3} fill="var(--color-accent)" opacity={0.7} />
            </g>
          )
        } else {
          // 水平线
          const y = guide.position * zoom + vpY
          const x1 = guide.start * zoom + vpX
          const x2 = guide.end * zoom + vpX
          return (
            <g key={`${guide.type}-${guide.targetNodeId}`}>
              <line
                x1={x1} y1={y} x2={x2} y2={y}
                stroke="var(--color-accent)"
                strokeWidth={1}
                strokeDasharray="4 3"
                opacity={0.7}
              />
              {/* 端点圆点 */}
              <circle cx={x1} cy={y} r={3} fill="var(--color-accent)" opacity={0.7} />
              <circle cx={x2} cy={y} r={3} fill="var(--color-accent)" opacity={0.7} />
            </g>
          )
        }
      })}
    </svg>
  )
}

export const AlignmentGuides = memo(AlignmentGuidesComponent)