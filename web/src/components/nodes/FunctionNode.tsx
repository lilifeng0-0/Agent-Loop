import { memo, type ReactNode } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  ArrowsIn, ArrowClockwise, Wrench, Scroll, LockSimple, Sparkle,
  Brain, Hammer, Dna, ArrowDown, ArrowUp,
  FileText, FloppyDisk, Broom, Package, ShieldChevron, ShieldCheck,
  Plugs, FlowArrow, Users, ArrowsClockwise, Plug, CheckCircle,
} from '@phosphor-icons/react'
import { colorToRgb } from '../../utils/colorUtils'

/** 图标映射表 */
const iconMap: Record<string, ReactNode> = {
  // 旧技能
  compress: <ArrowsIn size={22} />,
  errorRecovery: <ArrowClockwise size={22} />,
  toolExecution: <Wrench size={22} />,
  systemPrompt: <Scroll size={22} />,
  permission: <LockSimple size={22} />,
  postProcess: <Sparkle size={22} />,
  llm: <Brain size={22} />,
  toolSet: <Hammer size={22} />,
  evolution: <Dna size={22} />,
  entry: <ArrowDown size={22} />,
  exit: <ArrowUp size={22} />,
  // 新技能
  promptAssembly: <FileText size={22} />,
  promptCache: <FloppyDisk size={22} />,
  contextHygiene: <Broom size={22} />,
  skillWorkflow: <Package size={22} />,
  behaviorInstitution: <ShieldChevron size={22} />,
  blastRadiusPermission: <ShieldCheck size={22} />,
  hookGovernance: <Plugs size={22} />,
  toolRuntimePipeline: <FlowArrow size={22} />,
  multiAgentOrchestration: <Users size={22} />,
  agentLifecycle: <ArrowsClockwise size={22} />,
  mcpIntegration: <Plug size={22} />,
  verificationAgent: <CheckCircle size={22} />,
}

/** 节点状态 → 颜色映射 */
const statusColors: Record<string, string> = {
  idle: 'var(--color-text-tertiary)',
  running: 'var(--color-warning)',
  success: 'var(--color-success)',
  error: 'var(--color-danger)',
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
    inactive?: boolean
  }
  const accentColor = d.color || 'var(--color-success)'
  const isInactive = d.inactive ?? false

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
        opacity: isInactive ? 0.3 : 1,
        transition: 'opacity 300ms ease, border-color var(--transition-base), border-left-width var(--transition-base)',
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
        }}
        title={d.status === 'running' ? '处理中...' : d.status}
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
