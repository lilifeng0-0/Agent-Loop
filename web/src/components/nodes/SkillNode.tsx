/**
 * SkillNode — 策略类型节点
 *
 * 左侧 accent 色条标识策略节点，右上角状态指示器。
 * 当 modelName 不为 null 时显示模型标识。
 * 当 isPlaceholder 为 true 时显示占位样式。
 */

import { memo, type ReactNode } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  ArrowsIn, ArrowClockwise, Wrench, Scroll, LockSimple, Sparkle,
  Brain, Hammer, Dna, ArrowDown, ArrowUp,
  FileText, FloppyDisk, Broom, Package, ShieldChevron, ShieldCheck,
  Plugs, FlowArrow, Users, ArrowsClockwise, Plug, CheckCircle,
} from '@phosphor-icons/react'
import { getSkillDefaults } from '../../config/skill-configs'
import { colorToRgb } from '../../utils/colorUtils'

/** 图标映射表 */
const iconMap: Record<string, ReactNode> = {
  // 旧技能
  compress: <ArrowsIn size={18} />,
  errorRecovery: <ArrowClockwise size={18} />,
  toolExecution: <Wrench size={18} />,
  systemPrompt: <Scroll size={18} />,
  permission: <LockSimple size={18} />,
  postProcess: <Sparkle size={18} />,
  llm: <Brain size={18} />,
  toolSet: <Hammer size={18} />,
  evolution: <Dna size={18} />,
  entry: <ArrowDown size={18} />,
  exit: <ArrowUp size={18} />,
  // 新技能
  promptAssembly: <FileText size={18} />,
  promptCache: <FloppyDisk size={18} />,
  contextHygiene: <Broom size={18} />,
  skillWorkflow: <Package size={18} />,
  behaviorInstitution: <ShieldChevron size={18} />,
  blastRadiusPermission: <ShieldCheck size={18} />,
  hookGovernance: <Plugs size={18} />,
  toolRuntimePipeline: <FlowArrow size={18} />,
  multiAgentOrchestration: <Users size={18} />,
  agentLifecycle: <ArrowsClockwise size={18} />,
  mcpIntegration: <Plug size={18} />,
  verificationAgent: <CheckCircle size={18} />,
}

/** 节点状态 → 颜色映射 */
const statusColors: Record<string, string> = {
  idle: 'var(--color-text-tertiary)',
  running: 'var(--color-warning)',
  success: 'var(--color-success)',
  error: 'var(--color-danger)',
}

function SkillNodeComponent({ data, selected }: NodeProps) {
  const d = data as {
    label: string
    description: string
    icon: string
    color: string
    isActive: boolean
    status: string
    config?: Record<string, unknown>
    enabled?: boolean
    skillType?: string
    inactive?: boolean
    modelName?: string | null
    isPlaceholder?: boolean
    phase?: string
    /** 是否为用户自定义 Skill（显示"用户"角标） */
    isUserSkill?: boolean
    /** Skill 类型：script 时显示"脚本"角标 */
    skillKind?: 'prompt' | 'rules' | 'script'
  }
  const accentColor = d.color || 'var(--color-accent)'
  const isEnabled = d.enabled !== false
  const isPlaceholder = d.isPlaceholder ?? false

  /** 判断是否有自定义配置（非默认值） */
  const hasCustomConfig = (() => {
    if (!d.config || !d.skillType) return false
    const defaults = getSkillDefaults(d.skillType)
    return Object.keys(defaults).some((key) => {
      return key in d.config! && d.config![key] !== defaults[key]
    })
  })()

  /** 渲染图标：通过 iconMap 查找 Phosphor 图标 */
  const iconEl: ReactNode = iconMap[d.icon] ?? <ArrowsIn size={18} style={{ color: accentColor, flexShrink: 0 }} />

  return (
    <div
      className={`node-card ${d.isActive ? 'node-active' : ''} ${d.status === 'running' ? 'node-breathing' : ''}`}
      style={{
        minWidth: 175,
        borderWidth: 1,
        borderStyle: isPlaceholder ? 'dashed' : 'solid',
        borderTopColor: selected ? accentColor : 'var(--color-divider)',
        borderRightColor: selected ? accentColor : 'var(--color-divider)',
        borderBottomColor: selected ? accentColor : 'var(--color-divider)',
        borderLeftColor: accentColor,
        borderLeftWidth: selected ? 4 : 1,
        opacity: isPlaceholder ? 0.5 : (isEnabled ? 1 : 0.5),
        position: 'relative',
        transition: 'opacity 300ms ease, border-color var(--transition-base), border-left-width var(--transition-base)',
        ['--node-accent-rgb' as string]: colorToRgb(accentColor),
      }}
    >
      {/* 禁用遮罩效果 */}
      {!isEnabled && !isPlaceholder && (
        <div style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 'inherit',
          background: 'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(100,100,100,0.08) 4px, rgba(100,100,100,0.08) 8px)',
          pointerEvents: 'none',
          zIndex: 1,
        }} />
      )}

      {/* 目标连接点 */}
      <Handle
        type="target"
        position={Position.Left}
        id="target-left"
        style={{
          width: 10,
          height: 10,
          background: 'var(--color-accent)',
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
      />

      {/* 用户 Skill 角标 */}
      {d.isUserSkill && (
        <div
          style={{
            position: 'absolute',
            top: -8,
            left: -4,
            fontSize: 9,
            padding: '0 4px',
            borderRadius: 3,
            background: 'var(--color-orange-bright)',
            color: 'var(--color-text-on-accent)',
            lineHeight: '14px',
            zIndex: 2,
          }}
        >
          用户
        </div>
      )}

      {/* 脚本 Skill 角标 */}
      {d.skillKind === 'script' && (
        <div
          style={{
            position: 'absolute',
            top: -8,
            right: -4,
            fontSize: 9,
            padding: '0 4px',
            borderRadius: 3,
            background: 'var(--color-success)',
            color: 'var(--color-text-on-accent)',
            lineHeight: '14px',
            zIndex: 2,
          }}
        >
          脚本
        </div>
      )}

      {/* 配置指示器（有自定义配置时显示） */}
      {hasCustomConfig && (
        <div
          style={{
            position: 'absolute',
            top: -3,
            right: 10,
            width: 8,
            height: 8,
            borderRadius: '50%',
            backgroundColor: 'var(--color-accent)',
            border: '1px solid var(--color-canvas)',
            zIndex: 2,
          }}
        />
      )}

      {/* 内容区：图标 + 标签水平排列 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 15px',
      }}>
        {iconEl}
        <div style={{ flex: 1, minWidth: 0 }}>
          <span style={{
            fontSize: 13,
            fontWeight: 500,
            color: isEnabled ? 'var(--color-text)' : 'var(--color-text-tertiary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            textDecoration: isEnabled ? 'none' : 'line-through',
            display: 'block',
          }}>
            {d.label}
          </span>
          {/* 模型标识（当 modelName 不为 null 时显示） */}
          {d.modelName && (
            <span style={{
              fontSize: 10,
              color: 'var(--color-text-tertiary)',
              display: 'block',
              marginTop: 2,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
              🤖 {d.modelName}
            </span>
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
          background: 'var(--color-accent)',
          border: '2px solid var(--color-canvas)',
        }}
      />
    </div>
  )
}

export const SkillNode = memo(SkillNodeComponent)
