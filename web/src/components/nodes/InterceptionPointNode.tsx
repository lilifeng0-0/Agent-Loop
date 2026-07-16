/**
 * InterceptionPointNode — Agent Loop 拦截点节点
 *
 * 每个拦截点是 Agent Loop 的一个阶段，Skill 挂载在拦截点上。
 * 支持展开/收起两种状态：
 *   - 收起：显示拦截点名称 + Skill 数量徽章 + 运行时状态圆点
 *   - 展开：显示挂载的 Skill 列表 + 运行时统计徽章 + 专项状态面板
 *
 * 迭代1新增功能：
 *   - 运行时状态显示（状态圆点 + 统计徽章 + 脉冲动画）
 *   - 拖拽 Skill 到拦截点（高亮 + 自动展开）
 *   - checkpoint/fork 可视化（postprocess + error-recovery）
 *   - 判定拦截点条件分支（decide 循环条件 + 迭代状态）
 */

import { memo, useState, useEffect, useCallback, type ReactNode, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Handle, Position, useReactFlow, type NodeProps } from '@xyflow/react'
import {
  Funnel, Brain, Wrench, Sparkle, GitBranch, Users, ArrowClockwise,
  Plus, CaretDown, CaretRight, X, Scroll, PencilSimple, Robot,
  ShieldCheck,
} from '@phosphor-icons/react'
import { colorToRgb } from '../../utils/colorUtils'
import type { InterceptionPointNodeData, InterceptionPointRuntimeState, InterceptionPointLogEntry } from '../../types'
import { useFlowStore } from '../../store/useFlowStore'
import { useSkillRegistryStore } from '../../store/useSkillRegistryStore'
import { SkillParamEditor } from '../SkillParamEditor'
import { SkillSelectorModal } from '../SkillSelectorModal'
import { InterceptionPointLogPanel } from '../InterceptionPointLogPanel'
import { MultiAgentPanel } from '../MultiAgentPanel'

/** 拦截点图标映射表（与 shared-icon-map.tsx 独立，因 key 命名和语义不同） */
const interceptionPointIconMap: Record<string, ReactNode> = {
  filter: <Funnel size={20} />,
  brain: <Brain size={20} />,
  wrench: <Wrench size={20} />,
  sparkle: <Sparkle size={20} />,
  fork: <GitBranch size={20} />,
  users: <Users size={20} />,
  'arrow-clockwise': <ArrowClockwise size={20} />,
  shield: <ShieldCheck size={20} />,
}

/** 节点状态 → 颜色映射 */
const statusColors: Record<string, string> = {
  idle: 'var(--color-text-tertiary)',
  running: 'var(--color-blue)',
  success: 'var(--color-success)',
  error: 'var(--color-danger)',
}

/** Agent 状态 → 颜色映射 */
const agentStatusColors: Record<string, string> = {
  idle: 'var(--color-text-tertiary)',
  running: 'var(--color-blue)',
  completed: 'var(--color-success)',
  failed: 'var(--color-danger)',
}

/** checkpoint 状态 → 显示文本和颜色 */
const checkpointStatusConfig: Record<string, { text: string; color: string; animate?: boolean }> = {
  idle: { text: '', color: '' },
  pending: { text: '准备写入...', color: 'var(--color-warning)', animate: true },
  writing: { text: '写入中...', color: 'var(--color-blue)', animate: true },
  completed: { text: '✓ 已写入', color: 'var(--color-success)' },
  failed: { text: '✗ 写入失败', color: 'var(--color-danger)' },
}

/** fork agent 状态 → 显示文本和颜色 */
const forkAgentStatusConfig: Record<string, { text: string; color: string; animate?: boolean }> = {
  idle: { text: '', color: '' },
  running: { text: '子 Agent 运行中...', color: 'var(--color-blue)', animate: true },
  completed: { text: '✓ 恢复成功', color: 'var(--color-success)' },
  failed: { text: '✗ 恢复失败', color: 'var(--color-danger)' },
}

/** 空日志数组常量（稳定引用，避免 getSnapshot 无限循环） */
const EMPTY_LOGS: InterceptionPointLogEntry[] = []


/** 根据 skill ID（kebab-case）查找显示标签 */
function getSkillLabel(skillId: string): string {
  const entry = useSkillRegistryStore.getState().entries.find(
    (e) => e.manifest.id === skillId || (e.subType ?? e.manifest.id) === skillId
  )
  return entry?.manifest.label ?? skillId
}

function InterceptionPointNodeComponent({ data, selected, id }: NodeProps) {
  const d = data as InterceptionPointNodeData
  const accentColor = d.color || 'var(--color-accent)'
  const isEnabled = d.enabled !== false
  const [isExpanded, setIsExpanded] = useState(d.isExpanded ?? false)

  // React Flow viewport（用于计算节点屏幕坐标）
  const { getViewport } = useReactFlow()

  // 正在编辑参数的 Skill ID（用于打开 SkillParamEditor）
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null)
  const [editingSkillName, setEditingSkillName] = useState<string>('')

  // 是否显示 Skill 选择器弹窗
  const [showSkillSelector, setShowSkillSelector] = useState(false)

  // 计算 SkillSelectorModal 的位置（节点屏幕坐标）
  const getSelectorPosition = useCallback(() => {
    const viewport = getViewport()
    const node = useFlowStore.getState().nodes.find(n => n.id === id)
    if (!node) return { x: 100, y: 100 }

    // 转换为屏幕坐标
    const screenX = node.position.x * viewport.zoom + viewport.x
    const screenY = node.position.y * viewport.zoom + viewport.y

    return { x: screenX, y: screenY }
  }, [id, getViewport])

  // 是否显示日志面板
  const [showLogPanel, setShowLogPanel] = useState(false)

  // 是否显示多 Agent 编排面板
  const [showMultiAgentPanel, setShowMultiAgentPanel] = useState(false)

  // 从 store 获取 Agent 列表
  const agents = useFlowStore((s) => s.agents)


  // 同步 store 中的 isExpanded 到本地 state
  useEffect(() => {
    setIsExpanded(d.isExpanded ?? false)
  }, [d.isExpanded])

  // 从 store 获取运行时状态
  const runtimeState = useFlowStore(
    (s) => s.interceptionPointStates[d.interceptionPointId]
  )
  const rs: InterceptionPointRuntimeState = runtimeState ?? {
    status: 'idle',
    iterationCount: 0,
    contextWindowUsage: null,
    toolCallCount: 0,
    errorCount: 0,
    lastExecutedAt: null,
    checkpointStatus: null,
    forkAgentStatus: null,
  }

  // 从 store 获取执行日志（使用稳定引用避免 getSnapshot 无限循环）
  const logs = useFlowStore(
    (s) => s.interceptionPointLogs[d.interceptionPointId]
  )
  const safeLogs: InterceptionPointLogEntry[] = logs ?? EMPTY_LOGS

  // Store 方法
  const removeSkillFromInterceptionPoint = useFlowStore((s) => s.removeSkillFromInterceptionPoint)
  const setNodeData = useFlowStore((s) => s.setNodeData)

  /** 渲染拦截点图标 */
  const iconEl: ReactNode = interceptionPointIconMap[d.icon] ?? <Funnel size={20} style={{ color: accentColor, flexShrink: 0 }} />

  /** Skill 数量 */
  const skillCount = d.mountedSkills?.length ?? 0

  /** 当前运行状态 */
  const currentStatus = rs.status

  /** 是否处于拖拽悬停状态 */
  const isDragOver = d.isDragOver ?? false

  /** 点击切换展开/收起 */
  const handleToggleExpand = (e: React.MouseEvent) => {
    e.stopPropagation()
    const nextExpanded = !isExpanded
    setIsExpanded(nextExpanded)
    setNodeData(id, { isExpanded: nextExpanded })
  }

  /** 移除 Skill */
  const handleRemoveSkill = (e: React.MouseEvent, skillId: string) => {
    e.stopPropagation()
    removeSkillFromInterceptionPoint(d.interceptionPointId, skillId)
  }

  /** 拖拽进入拦截点区域 */
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // 只对 Skill 拖拽生效（检查 application/reactflow 或 text/plain）
    const hasSkillData = e.dataTransfer.types.includes('application/reactflow') || e.dataTransfer.types.includes('text/plain')
    if (hasSkillData && !isDragOver) {
      setNodeData(id, { isDragOver: true })
    }
  }

  /** 拖拽离开拦截点区域 */
  const handleDragLeave = (e: React.DragEvent) => {
    e.stopPropagation()
    if (isDragOver) {
      setNodeData(id, { isDragOver: false })
    }
  }

  /** 拖拽释放到拦截点 */
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // 清除高亮
    setNodeData(id, { isDragOver: false })

    const dataStr = e.dataTransfer.getData('application/reactflow') || e.dataTransfer.getData('text/plain')
    if (!dataStr) return

    try {
      const template = JSON.parse(dataStr)
      // P2-46: 拖拽数据格式校验
      if (!template || typeof template !== 'object' || typeof template.subType !== 'string') {
        console.warn('[InterceptionPointNode] 拖拽数据格式校验失败，缺少 subType 字段')
        return
      }
      if (template && template.subType) {
        // subType 是 camelCase，需要查找对应的 manifest.id（kebab-case）
        const entry = useSkillRegistryStore.getState().entries.find(
          (e) => (e.subType ?? e.manifest.id) === template.subType
        )
        const skillId = entry?.manifest.id ?? template.subType
        useFlowStore.getState().addSkillToInterceptionPoint(d.interceptionPointId, skillId)
      }
    } catch {
      // 解析失败，忽略
    }
  }

  /** 判定条件变更 */
  const handleLoopConditionChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setNodeData(id, { loopCondition: e.target.value })
  }

  /** 最大迭代次数变更 */
  const handleMaxIterationsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10)
    if (!isNaN(val) && val > 0) {
      setNodeData(id, { maxIterations: val })
    } else {
      // 拒绝非法值，回滚到当前有效值
      const currentMaxIter = d.maxIterations ?? 10
      setNodeData(id, { maxIterations: currentMaxIter })
    }
  }

  // ===== 渲染运行时统计徽章 =====

  /** 渲染状态徽章（展开时显示） */
  const renderStatusBadge = (): ReactNode => {
    const badges: ReactNode[] = []

    if (d.interceptionPointId === 'preprocess' && rs.contextWindowUsage !== null) {
      badges.push(
        <span key="ctx" style={badgeStyle(accentColor)}>
          上下文: {Math.round(rs.contextWindowUsage)}%
        </span>
      )
    }

    if (d.interceptionPointId === 'execute' && rs.toolCallCount > 0) {
      badges.push(
        <span key="tool" style={badgeStyle(accentColor)}>
          工具调用: {rs.toolCallCount}次
        </span>
      )
    }

    if (d.interceptionPointId === 'decide' && rs.iterationCount > 0) {
      const maxIter = d.maxIterations ?? 10
      badges.push(
        <span key="iter" style={badgeStyle(accentColor)}>
          迭代: 第{rs.iterationCount}轮/{maxIter}
        </span>
      )
    }

    if (d.interceptionPointId === 'error-recovery' && rs.errorCount > 0) {
      badges.push(
        <span key="err" style={badgeStyle(accentColor)}>
          错误: {rs.errorCount}次
        </span>
      )
    }

    if (badges.length === 0) return null
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
        {badges}
      </div>
    )
  }

  // ===== 渲染专项面板 =====

  /** postprocess 拦截点：checkpoint 可视化 */
  const renderCheckpointPanel = (): ReactNode => {
    if (d.interceptionPointId !== 'postprocess') return null

    const cpStatus = rs.checkpointStatus ?? 'idle'
    const config = checkpointStatusConfig[cpStatus]
    if (!config || !config.text) return null

    return (
      <div style={{
        marginTop: 6,
        padding: '4px 8px',
        borderRadius: 4,
        background: `${config.color}15`,
        border: `1px solid ${config.color}30`,
        fontSize: 11,
        color: config.color,
        display: 'flex',
        alignItems: 'center',
        gap: 4,
            animation: config.animate ? 'ip-blink calc(var(--transition-status-pulse) * var(--animation-enabled)) ease-in-out infinite' : undefined,
      }}>
        {config.text}
      </div>
    )
  }

  /** error-recovery 拦截点：fork agent 可视化 + 错误历史 */
  const renderForkAgentPanel = (): ReactNode => {
    if (d.interceptionPointId !== 'error-recovery') return null

    const faStatus = rs.forkAgentStatus ?? 'idle'
    const faConfig = forkAgentStatusConfig[faStatus]
    const errorHistory = d.errorHistory ?? []

    return (
      <div style={{ marginTop: 6 }}>
        {/* fork agent 状态 */}
        {faConfig && faConfig.text && (
          <div style={{
            padding: '4px 8px',
            borderRadius: 4,
            background: `${faConfig.color}15`,
            border: `1px solid ${faConfig.color}30`,
            fontSize: 11,
            color: faConfig.color,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            animation: faConfig.animate ? 'ip-blink calc(var(--transition-status-pulse) * var(--animation-enabled)) ease-in-out infinite' : undefined,
          }}>
            {faConfig.text}
          </div>
        )}

        {/* 错误历史列表（最近 5 条） */}
        {errorHistory.length > 0 && (
          <div style={{ marginTop: 6 }}>
            <div style={{
              fontSize: 10,
              color: 'var(--color-text-tertiary)',
              marginBottom: 3,
              fontWeight: 600,
            }}>
              错误历史
            </div>
            {errorHistory.slice(-5).reverse().map((err, idx) => (
              <div
                key={`err-${idx}-${err.timestamp}`}
                style={{
                  fontSize: 10,
                  color: 'var(--color-danger)',
                  padding: '2px 6px',
                  borderRadius: 3,
                  background: 'var(--color-surface)',
                  marginBottom: 2,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={err.message}
              >
                {err.message}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  /** decide 拦截点：循环条件配置 + 迭代状态 */
  const renderDecidePanel = (): ReactNode => {
    if (d.interceptionPointId !== 'decide') return null

    const maxIter = d.maxIterations ?? 10
    const loopCondition = d.loopCondition ?? 'LLM 响应包含工具调用 → 继续循环'

    return (
      <div style={{ marginTop: 6 }}>
        {/* 迭代状态 */}
        {rs.iterationCount > 0 && (
          <div style={{
            fontSize: 11,
            color: 'var(--color-text-secondary)',
            marginBottom: 6,
            padding: '3px 6px',
            borderRadius: 4,
            background: 'var(--color-surface)',
          }}>
            第 {rs.iterationCount}/{maxIter} 轮
            {d.lastContinueReason && (
              <div style={{
                fontSize: 10,
                color: 'var(--color-text-tertiary)',
                marginTop: 2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                继续原因: {d.lastContinueReason}
              </div>
            )}
          </div>
        )}

        {/* 循环条件配置 */}
        <div style={{ marginBottom: 4 }}>
          <label style={{
            fontSize: 10,
            color: 'var(--color-text-tertiary)',
            display: 'block',
            marginBottom: 2,
            fontWeight: 600,
          }}>
            循环条件
          </label>
          <input
            type="text"
            value={loopCondition}
            onChange={handleLoopConditionChange}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              fontSize: 11,
              padding: '3px 6px',
              borderRadius: 4,
              border: '1px solid var(--color-border)',
              background: 'var(--color-input)',
              color: 'var(--color-text)',
              outline: 'none',
              boxSizing: 'border-box',
            }}
          />
        </div>

        {/* 最大迭代次数 */}
        <div>
          <label style={{
            fontSize: 10,
            color: 'var(--color-text-tertiary)',
            display: 'block',
            marginBottom: 2,
            fontWeight: 600,
          }}>
            最大迭代次数
          </label>
          <input
            type="number"
            value={maxIter}
            onChange={handleMaxIterationsChange}
            onClick={(e) => e.stopPropagation()}
            min={1}
            max={100}
            style={{
              width: 80,
              fontSize: 11,
              padding: '3px 6px',
              borderRadius: 4,
              border: '1px solid var(--color-border)',
              background: 'var(--color-input)',
              color: 'var(--color-text)',
              outline: 'none',
            }}
          />
        </div>
      </div>
    )
  }

  /** output 拦截点：多 Agent 编排可视化 */
  const renderMultiAgentPanel = (): ReactNode => {
    if (d.interceptionPointId !== 'output') return null

    // 过滤出活跃的 fork/sub Agent
    const forkAgents = agents.filter((a) => a.type === 'fork' || a.type === 'sub')
    if (forkAgents.length === 0) return null

    return (
      <div style={{ marginTop: 6 }}>
        <div style={{
          fontSize: 10,
          color: 'var(--color-text-tertiary)',
          marginBottom: 4,
          fontWeight: 600,
        }}>
          多 Agent 编排
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {forkAgents.map((agent) => {
            const statusColor = agentStatusColors[agent.status] ?? 'var(--color-text-tertiary)'
            return (
              <div
                key={agent.id}
                onClick={(e) => {
                  e.stopPropagation()
                  setShowMultiAgentPanel(true)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 8px',
                  borderRadius: 4,
                  background: 'var(--color-surface)',
                  cursor: 'pointer',
                  transition: 'background 150ms ease',
                  border: '1px solid transparent',
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLDivElement).style.background = `${accentColor}15`
                  ;(e.currentTarget as HTMLDivElement).style.borderColor = `${accentColor}30`
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLDivElement).style.background = 'var(--color-surface)'
                  ;(e.currentTarget as HTMLDivElement).style.borderColor = 'transparent'
                }}
              >
                <Robot size={12} style={{ color: 'var(--color-warning)', flexShrink: 0 }} />
                <span style={{
                  fontSize: 11,
                  color: 'var(--color-text-secondary)',
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {agent.name}
                </span>
                {/* 状态指示器 */}
                <span style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: statusColor,
                  flexShrink: 0,
                  animation: agent.status === 'running' ? 'ip-dot-pulse calc(var(--transition-status-pulse) * var(--animation-enabled)) ease-in-out infinite' : undefined,
                }} />
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  // ===== 节点容器样式计算 =====

  /** 运行中脉冲动画（由 node-breathing class 驱动，不再使用 inline ip-pulse） */

  /** 拖拽悬停高亮 */
  const dragOverStyle: CSSProperties = isDragOver
    ? {
        borderTopColor: accentColor,
        borderRightColor: accentColor,
        borderBottomColor: accentColor,
        borderLeftWidth: 4,
        transform: 'scale(1.03)',
        boxShadow: `0 0 12px ${accentColor}40`,
      }
    : {
        transform: 'scale(1)',
        boxShadow: 'none',
      }

  return (
    <div
      className={`node-card ${d.isActive ? 'node-active' : ''} ${d.status === 'running' ? 'node-breathing' : ''}`}
      style={{
        minWidth: 200,
        maxWidth: 280,
        borderWidth: 1,
        borderStyle: 'solid',
        borderTopColor: selected ? accentColor : 'var(--color-divider)',
        borderRightColor: selected ? accentColor : 'var(--color-divider)',
        borderBottomColor: selected ? accentColor : 'var(--color-divider)',
        borderLeftColor: accentColor,
        borderLeftWidth: selected ? 4 : 1,
        position: 'relative',
        opacity: isEnabled ? 1 : 0.5,
        transition: 'opacity var(--transition-slow), border-color var(--transition-base), border-left-width var(--transition-spring), box-shadow var(--transition-slow)',
        cursor: 'pointer',
        ['--node-accent-rgb' as string]: colorToRgb(accentColor),
        ...dragOverStyle,
      }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 禁用遮罩效果 */}
      {!isEnabled && (
        <div style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 'inherit',
          background: 'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(100,100,100,0.08) 4px, rgba(100,100,100,0.08) 8px)',
          pointerEvents: 'none',
          zIndex: 1,
        }} />
      )}

      {/* 目标连接点（输入端口） */}
      <Handle
        type="target"
        position={Position.Left}
        id="target-left"
        style={{
          width: 10,
          height: 10,
          background: accentColor,
          border: '2px solid var(--color-canvas)',
          transition: 'all 150ms ease',
        }}
      />

      {/* 源连接点（输出端口） */}
      <Handle
        type="source"
        position={Position.Right}
        id="source-right"
        style={{
          width: 10,
          height: 10,
          background: accentColor,
          border: '2px solid var(--color-canvas)',
          transition: 'all 150ms ease',
        }}
      />

      {/* 右上角状态指示器圆点 */}
      <div
        style={{
          position: 'absolute',
          top: -3,
          right: -3,
          width: 8,
          height: 8,
          borderRadius: '50%',
          backgroundColor: statusColors[currentStatus] ?? 'var(--color-text-tertiary)',
          border: '1px solid var(--color-canvas)',
          transition: 'background-color var(--transition-base)',
          animation: currentStatus === 'running' ? 'ip-dot-pulse calc(var(--transition-status-pulse) * var(--animation-enabled)) ease-in-out infinite' : undefined,
        }}
      />

      {/* 头部：图标 + 名称 + Skill 数量徽章 + 日志按钮 + 展开按钮 */}
      <div
        onClick={handleToggleExpand}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 14px',
          cursor: 'pointer',
        }}
      >
        {/* 展开/收起箭头 */}
        <span style={{ display: 'flex', alignItems: 'center', color: 'var(--color-text-tertiary)', flexShrink: 0 }}>
          {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
        </span>

        {/* 拦截点图标 */}
        <span style={{ color: accentColor, display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          {iconEl}
        </span>

        {/* 拦截点名称 */}
        <span style={{
          fontSize: 13,
          fontWeight: 600,
          color: 'var(--color-text)',
          flex: 1,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}>
          {d.label}
        </span>

        {/* Skill 数量徽章 */}
        <span style={{
          fontSize: 11,
          fontWeight: 500,
          color: accentColor,
          background: `${accentColor}20`,
          padding: '1px 6px',
          borderRadius: 8,
          flexShrink: 0,
          whiteSpace: 'nowrap',
        }}>
          {skillCount} Skill{skillCount !== 1 ? 's' : ''}
        </span>

        {/* 已禁用标识 */}
        {!isEnabled && (
          <span style={{
            fontSize: 10,
            color: 'var(--color-danger)',
            background: 'var(--color-danger)15',
            padding: '1px 6px',
            borderRadius: 4,
            flexShrink: 0,
          }}>
            已禁用
          </span>
        )}

        {/* 日志按钮 */}
        <span
          onClick={(e) => {
            e.stopPropagation()
            // 直接打开日志面板（不再通过 setNodeData 中转）
            setShowLogPanel(true)
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 22,
            height: 22,
            borderRadius: 4,
            cursor: 'pointer',
            color: safeLogs.length > 0 ? accentColor : 'var(--color-text-tertiary)',
            background: 'transparent',
            flexShrink: 0,
            transition: 'all 150ms ease',
            position: 'relative',
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLSpanElement).style.background = `${accentColor}15`
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLSpanElement).style.background = 'transparent'
          }}
          title="查看执行日志"
        >
          <Scroll size={14} />
          {/* 日志数量角标 */}
          {safeLogs.length > 0 && (
            <span style={{
              position: 'absolute',
              top: -2,
              right: -2,
              minWidth: 12,
              height: 12,
              borderRadius: 6,
              background: accentColor,
              color: 'var(--color-text-on-accent)',
              fontSize: 8,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '0 2px',
            }}>
              {safeLogs.length > 99 ? '99+' : safeLogs.length}
            </span>
          )}
        </span>
      </div>

      {/* 展开状态：Skill 列表 + 运行时状态 */}
      {isExpanded && (
        <div style={{
          borderTop: '1px solid var(--color-border)',
          padding: '6px 14px 10px',
          maxHeight: 300,
          overflowY: 'auto',
        }}>
          {/* 描述 */}
          <div style={{
            fontSize: 11,
            color: 'var(--color-text-tertiary)',
            marginBottom: 8,
            lineHeight: 1.4,
          }}>
            {d.description}
          </div>

          {/* 运行时统计徽章 */}
          {renderStatusBadge()}

          {/* Skill 列表 */}
          {d.mountedSkills && d.mountedSkills.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {d.mountedSkills.map((skillId, index) => {
                // 查找该 Skill 最近的执行日志
                const latestSkillLog = [...safeLogs]
                  .reverse()
                  .find((log) => log.skillId === skillId)

                return (
                  <div
                    key={`${skillId}-${index}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      padding: '3px 6px',
                      borderRadius: 4,
                      fontSize: 12,
                      color: 'var(--color-text-secondary)',
                      background: 'var(--color-surface)',
                      transition: 'background 150ms ease',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => {
                      (e.currentTarget as HTMLDivElement).style.background = `${accentColor}15`
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget as HTMLDivElement).style.background = 'var(--color-surface)'
                    }}
                    onClick={(e) => {
                      e.stopPropagation()
                      // 点击 Skill 名称打开参数编辑器
                      setEditingSkillId(skillId)
                      setEditingSkillName(getSkillLabel(skillId))
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{
                        width: 4,
                        height: 4,
                        borderRadius: '50%',
                        background: accentColor,
                        flexShrink: 0,
                      }} />
                      <span style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        flex: 1,
                      }}>
                        {getSkillLabel(skillId)}
                      </span>
                      {/* 编辑参数按钮 */}
                      <span
                        onClick={(e) => {
                          e.stopPropagation()
                          setEditingSkillId(skillId)
                          setEditingSkillName(getSkillLabel(skillId))
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 16,
                          height: 16,
                          borderRadius: 3,
                          cursor: 'pointer',
                          color: 'var(--color-text-tertiary)',
                          flexShrink: 0,
                          transition: 'all 150ms ease',
                        }}
                        onMouseEnter={(e) => {
                          const el = e.currentTarget as HTMLSpanElement
                          el.style.color = accentColor
                          el.style.background = `${accentColor}15`
                        }}
                        onMouseLeave={(e) => {
                          const el = e.currentTarget as HTMLSpanElement
                          el.style.color = 'var(--color-text-tertiary)'
                          el.style.background = 'transparent'
                        }}
                        title="编辑参数"
                      >
                        <PencilSimple size={10} />
                      </span>
                      {/* 移除 Skill 按钮 */}
                      <span
                        onClick={(e) => handleRemoveSkill(e, skillId)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 16,
                          height: 16,
                          borderRadius: 3,
                          cursor: 'pointer',
                          color: 'var(--color-text-tertiary)',
                          flexShrink: 0,
                          transition: 'all 150ms ease',
                        }}
                        onMouseEnter={(e) => {
                          const el = e.currentTarget as HTMLSpanElement
                          el.style.color = 'var(--color-danger)'
                          el.style.background = 'var(--color-surface)'
                        }}
                        onMouseLeave={(e) => {
                          const el = e.currentTarget as HTMLSpanElement
                          el.style.color = 'var(--color-text-tertiary)'
                          el.style.background = 'transparent'
                        }}
                        title="移除 Skill"
                      >
                        <X size={10} weight="bold" />
                      </span>
                    </div>
                    {/* 最近一条执行日志 */}
                    {latestSkillLog && (
                      <div style={{
                        fontSize: 10,
                        color: latestSkillLog.type.endsWith('error') ? 'var(--color-danger)' : 'var(--color-text-tertiary)',
                        paddingLeft: 10,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}>
                        {latestSkillLog.summary}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={{
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
              fontStyle: 'italic',
              padding: '4px 0',
            }}>
              无挂载 Skill
            </div>
          )}

          {/* LLM 拦截点显示模型标识 */}
          {d.interceptionPointId === 'llm' && d.modelName && (
            <div style={{
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
              marginTop: 6,
              padding: '3px 6px',
              borderRadius: 4,
              background: 'var(--color-surface)',
            }}>
              🤖 {d.modelName}
            </div>
          )}

          {/* 专项面板：postprocess checkpoint */}
          {renderCheckpointPanel()}

          {/* 专项面板：error-recovery fork agent */}
          {renderForkAgentPanel()}

          {/* 专项面板：decide 循环条件 */}
          {renderDecidePanel()}

          {/* 专项面板：output 多 Agent 编排 */}
          {renderMultiAgentPanel()}

          {/* 添加 Skill 按钮 */}
          <button
            onClick={(e) => {
              e.stopPropagation()
              // 弹出 Skill 选择器，选择后将 Skill 挂载到当前拦截点
              setShowSkillSelector(true)
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              marginTop: 8,
              padding: '4px 8px',
              borderRadius: 4,
              border: `1px dashed ${accentColor}40`,
              background: 'transparent',
              color: accentColor,
              fontSize: 11,
              cursor: 'pointer',
              width: '100%',
              justifyContent: 'center',
              transition: 'all 150ms ease',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = `${accentColor}10`
              ;(e.currentTarget as HTMLButtonElement).style.borderColor = accentColor
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
              ;(e.currentTarget as HTMLButtonElement).style.borderColor = `${accentColor}40`
            }}
          >
            <Plus size={12} />
            添加 Skill
          </button>
        </div>
      )}

      {/* 源连接点（输出端口） */}
      <Handle
        type="source"
        position={Position.Right}
        id="source-right"
        style={{
          width: 10,
          height: 10,
          background: accentColor,
          border: '2px solid var(--color-canvas)',
          transition: 'all 150ms ease',
        }}
      />

      {/* Skill 参数编辑器模态框 */}
      {editingSkillId && createPortal(
        <SkillParamEditor
          skillId={editingSkillId}
          skillName={editingSkillName}
          onClose={() => {
            setEditingSkillId(null)
            setEditingSkillName('')
          }}
        />,
        document.body
      )}

      {/* 多 Agent 编排面板 */}
      {showMultiAgentPanel && createPortal(
        <MultiAgentPanel
          onClose={() => setShowMultiAgentPanel(false)}
        />,
        document.body
      )}

      {/* Skill 选择器弹窗（添加 Skill 到拦截点） */}
      {showSkillSelector && createPortal(
        <SkillSelectorModal
          placeholderNodeId={id}
          position={getSelectorPosition()}
          anchorAlign="left"
          onClose={() => setShowSkillSelector(false)}
          onSelect={(skillType: string, _modelName: string | null) => {
            // skillType 是 camelCase（如 promptAssembly），需要转换为 kebab-case 的 manifest.id
            const entry = useSkillRegistryStore.getState().entries.find(
              (e) => (e.subType ?? e.manifest.id) === skillType
            )
            const skillId = entry?.manifest.id ?? skillType
            useFlowStore.getState().addSkillToInterceptionPoint(d.interceptionPointId, skillId)
            setShowSkillSelector(false)
          }}
        />,
        document.body
      )}

      {/* 拦截点执行日志面板 */}
      {showLogPanel && createPortal(
        <InterceptionPointLogPanel
          interceptionPointId={d.interceptionPointId}
          interceptionPointLabel={d.label}
          onClose={() => setShowLogPanel(false)}
        />,
        document.body
      )}
    </div>
  )
}

/** 徽章样式工厂 */
function badgeStyle(accentColor: string): CSSProperties {
  return {
    fontSize: 10,
    fontWeight: 500,
    color: accentColor,
    background: `${accentColor}15`,
    padding: '1px 6px',
    borderRadius: 6,
    whiteSpace: 'nowrap',
  }
}

export const InterceptionPointNode = memo(InterceptionPointNodeComponent)
