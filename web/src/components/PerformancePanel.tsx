/**
 * PerformancePanel — 性能监控面板
 *
 * 右侧面板，显示所有拦截点的性能统计：
 * - 总执行时间、循环迭代次数、错误率
 * - 每个拦截点的执行时间占比（进度条）
 * - 上下文使用趋势图（纯 SVG 绘制）
 * - 错误分布统计
 *
 * @module components/PerformancePanel
 */

import { type CSSProperties } from 'react'
import { X } from '@phosphor-icons/react'
import { useFlowStore } from '../store/useFlowStore'
import { INTERCEPTION_POINTS, INTERCEPTION_POINT_ORDER, type InterceptionPointId } from '../store/useSkillRegistryStore'
import type { InterceptionPointPerformance, ContextUsageDataPoint } from '../types'

/** 组件属性 */
interface PerformancePanelProps {
  /** 关闭面板回调 */
  onClose: () => void
}

/** 拦截点 ID → 显示序号映射 */
const IP_ORDER_MAP: Record<string, number> = {
  preprocess: 1,
  llm: 2,
  execute: 3,
  postprocess: 4,
  decide: 5,
  output: 6,
  'error-recovery': 7,
}

/** 拦截点 ID → 显示名称映射 */
const IP_LABEL_MAP: Record<string, string> = Object.fromEntries(
  INTERCEPTION_POINTS.map((ip) => [ip.id, ip.label]),
)

/** 拦截点 ID → 颜色映射 */
const IP_COLOR_MAP: Record<string, string> = Object.fromEntries(
  INTERCEPTION_POINTS.map((ip) => [ip.id, ip.color]),
)

export function PerformancePanel({ onClose }: PerformancePanelProps) {
  const performanceStats = useFlowStore((s) => s.performanceStats)
  const contextUsageTrend = useFlowStore((s) => s.contextUsageTrend)
  const interceptionPointStates = useFlowStore((s) => s.interceptionPointStates)

  // 计算汇总数据
  const totalDuration = performanceStats.reduce((sum, s) => sum + s.totalDuration, 0)
  const totalErrors = performanceStats.reduce((sum, s) => sum + s.errorCount, 0)
  const totalExecutions = performanceStats.reduce((sum, s) => sum + s.executionCount, 0)
  const iterationCount = interceptionPointStates['decide']?.iterationCount ?? 0
  const overallErrorRate = totalExecutions + totalErrors > 0
    ? Math.round((totalErrors / (totalExecutions + totalErrors)) * 100)
    : 0

  return (
    <div style={panelStyle}>
      {/* 头部 */}
      <div style={headerStyle}>
        <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text)' }}>
          性能监控
        </span>
        <button onClick={onClose} style={closeBtnStyle}>
          <X size={14} />
        </button>
      </div>

      {/* 汇总统计 */}
      <div style={summaryStyle}>
        <div style={summaryItemStyle}>
          <span style={summaryLabelStyle}>总执行时间</span>
          <span style={summaryValueStyle}>{formatDuration(totalDuration)}</span>
        </div>
        <div style={summaryItemStyle}>
          <span style={summaryLabelStyle}>循环迭代</span>
          <span style={summaryValueStyle}>{iterationCount} 次</span>
        </div>
        <div style={summaryItemStyle}>
          <span style={summaryLabelStyle}>错误率</span>
          <span style={{
            ...summaryValueStyle,
            color: overallErrorRate > 20 ? 'var(--color-danger)' : overallErrorRate > 5 ? 'var(--color-warning)' : 'var(--color-success)',
          }}>
            {overallErrorRate}%
          </span>
        </div>
      </div>

      {/* 拦截点性能列表 */}
      <div style={sectionStyle}>
        <div style={sectionTitleStyle}>拦截点性能</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {INTERCEPTION_POINT_ORDER.map((ipId) => {
            const stat = performanceStats.find((s) => s.interceptionPointId === ipId)
            if (!stat) return null
            return (
              <InterceptionPointBar
                key={ipId}
                stat={stat}
                order={IP_ORDER_MAP[ipId] ?? 0}
                label={IP_LABEL_MAP[ipId] ?? ipId}
                color={IP_COLOR_MAP[ipId] ?? 'var(--color-accent)'}
              />
            )
          })}
        </div>
      </div>

      {/* 上下文使用趋势图 */}
      <div style={sectionStyle}>
        <div style={sectionTitleStyle}>上下文使用趋势</div>
        <ContextUsageChart data={contextUsageTrend} />
      </div>

      {/* 错误分布 */}
      <div style={sectionStyle}>
        <div style={sectionTitleStyle}>错误分布</div>
        <ErrorDistribution stats={performanceStats} />
      </div>
    </div>
  )
}

// ===== 子组件 =====

/** 拦截点性能进度条 */
function InterceptionPointBar({
  stat,
  order,
  label,
  color,
}: {
  stat: InterceptionPointPerformance
  order: number
  label: string
  color: string
}) {
  const barWidth = Math.max(stat.timePercentage, 2) // 最小宽度 2%
  const durationText = stat.totalDuration >= 1000
    ? `${(stat.totalDuration / 1000).toFixed(1)}s`
    : `${Math.round(stat.totalDuration)}ms`

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      {/* 序号圆圈 */}
      <span style={{
        width: 18,
        height: 18,
        borderRadius: '50%',
        background: `${color}20`,
        color,
        fontSize: 10,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}>
        {order}
      </span>

      {/* 标签 */}
      <span style={{
        fontSize: 11,
        color: 'var(--color-text-secondary)',
        width: 56,
        flexShrink: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}>
        {label}
      </span>

      {/* 进度条 */}
      <div style={{
        flex: 1,
        height: 8,
        borderRadius: 4,
        background: 'var(--color-surface)',
        overflow: 'hidden',
        position: 'relative',
      }}>
        <div style={{
          height: '100%',
          width: `${barWidth}%`,
          borderRadius: 4,
          background: color,
          transition: 'width 300ms ease',
        }} />
      </div>

      {/* 时间 + 百分比 */}
      <span style={{
        fontSize: 10,
        color: 'var(--color-text-tertiary)',
        width: 32,
        textAlign: 'right',
        flexShrink: 0,
      }}>
        {durationText}
      </span>
      <span style={{
        fontSize: 10,
        color: 'var(--color-text-tertiary)',
        width: 28,
        textAlign: 'right',
        flexShrink: 0,
      }}>
        {stat.timePercentage}%
      </span>
    </div>
  )
}

/** 上下文使用趋势图（纯 SVG 绘制） */
function ContextUsageChart({ data }: { data: ContextUsageDataPoint[] }) {
  if (data.length === 0) {
    return (
      <div style={{
        height: 100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: 'var(--color-text-tertiary)',
        fontSize: 11,
      }}>
        暂无数据
      </div>
    )
  }

  const chartWidth = 260
  const chartHeight = 80
  const padding = { top: 10, right: 10, bottom: 20, left: 30 }
  const plotWidth = chartWidth - padding.left - padding.right
  const plotHeight = chartHeight - padding.top - padding.bottom

  // 计算 Y 轴范围
  const maxUsage = Math.max(100, ...data.map((d) => d.usage))

  // 生成折线路径
  const points = data.map((d, i) => {
    const x = padding.left + (data.length > 1 ? (i / (data.length - 1)) * plotWidth : plotWidth / 2)
    const y = padding.top + plotHeight - (d.usage / maxUsage) * plotHeight
    return { x, y, ...d }
  })

  // 折线路径
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')

  // 面积路径
  const areaPath = `${linePath} L ${points[points.length - 1]!.x} ${padding.top + plotHeight} L ${points[0]!.x} ${padding.top + plotHeight} Z`

  // Y 轴刻度
  const yTicks = [0, 25, 50, 75, 100].filter((v) => v <= maxUsage)

  return (
    <svg width={chartWidth} height={chartHeight} style={{ display: 'block' }}>
      {/* Y 轴刻度 */}
      {yTicks.map((tick) => {
        const y = padding.top + plotHeight - (tick / maxUsage) * plotHeight
        return (
          <g key={tick}>
            <line
              x1={padding.left}
              y1={y}
              x2={chartWidth - padding.right}
              y2={y}
              stroke="var(--color-border)"
              strokeWidth={0.5}
              strokeDasharray="2 2"
            />
            <text
              x={padding.left - 4}
              y={y + 3}
              textAnchor="end"
              fill="var(--color-text-tertiary)"
              fontSize={8}
            >
              {tick}%
            </text>
          </g>
        )
      })}

      {/* 面积填充 */}
      <path
        d={areaPath}
        fill="rgba(139, 92, 246, 0.1)"
      />

      {/* 折线 */}
      <path
        d={linePath}
        fill="none"
        stroke="var(--color-purple)"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />

      {/* 数据点 */}
      {points.map((p, i) => (
        <circle
          key={i}
          cx={p.x}
          cy={p.y}
          r={2.5}
          fill="var(--color-purple)"
          stroke="var(--color-canvas)"
          strokeWidth={1}
        />
      ))}

      {/* X 轴标签 */}
      {points.map((p, i) => {
        // 只显示部分标签避免拥挤
        const showLabel = data.length <= 10 || i % Math.ceil(data.length / 5) === 0
        if (!showLabel) return null
        return (
          <text
            key={i}
            x={p.x}
            y={chartHeight - 4}
            textAnchor="middle"
            fill="var(--color-text-tertiary)"
            fontSize={8}
          >
            {p.iteration}
          </text>
        )
      })}
    </svg>
  )
}

/** 错误分布 */
function ErrorDistribution({ stats }: { stats: InterceptionPointPerformance[] }) {
  const errorsWithIp = stats
    .filter((s) => s.errorCount > 0)
    .sort((a, b) => b.errorCount - a.errorCount)

  if (errorsWithIp.length === 0) {
    return (
      <div style={{
        color: 'var(--color-text-tertiary)',
        fontSize: 11,
        padding: '4px 0',
      }}>
        无错误记录
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {errorsWithIp.map((stat) => (
        <div key={stat.interceptionPointId} style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 11,
        }}>
          <span style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: IP_COLOR_MAP[stat.interceptionPointId] ?? 'var(--color-danger)',
            flexShrink: 0,
          }} />
          <span style={{ color: 'var(--color-text-secondary)', flex: 1 }}>
            {IP_LABEL_MAP[stat.interceptionPointId] ?? stat.interceptionPointId}阶段
          </span>
          <span style={{ color: 'var(--color-danger)', fontWeight: 500 }}>
            {stat.errorCount} 次
          </span>
        </div>
      ))}
    </div>
  )
}

// ===== 样式 =====

const panelStyle: CSSProperties = {
  position: 'absolute',
  top: 48,
  right: 12,
  width: 320,
  maxHeight: 'calc(100% - 60px)',
  background: 'var(--color-panel)',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)',
  zIndex: 20,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
}

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 14px',
  borderBottom: '1px solid var(--color-border)',
}

const closeBtnStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 24,
  height: 24,
  borderRadius: 4,
  border: 'none',
  background: 'transparent',
  color: 'var(--color-text-tertiary)',
  cursor: 'pointer',
  transition: 'all 150ms ease',
}

const summaryStyle: CSSProperties = {
  display: 'flex',
  gap: 12,
  padding: '10px 14px',
  borderBottom: '1px solid var(--color-border)',
}

const summaryItemStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  flex: 1,
}

const summaryLabelStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--color-text-tertiary)',
}

const summaryValueStyle: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--color-text)',
}

const sectionStyle: CSSProperties = {
  padding: '10px 14px',
  borderBottom: '1px solid var(--color-border)',
}

const sectionTitleStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--color-text-tertiary)',
  marginBottom: 8,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
}

// ===== 工具函数 =====

/** 格式化持续时间 */
function formatDuration(ms: number): string {
  if (ms === 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}