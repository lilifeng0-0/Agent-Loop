/**
 * Skill 选择器弹窗组件
 *
 * 从 NodePanel 拖拽通用 Skill 节点到画布后弹出，
 * 用于选择具体 Skill（内置+用户+MCP）和指定 LLM 模型。
 *
 * 当 API 不可达导致 entries 为空时，从 INTERCEPTION_POINTS
 * 构建降级 skill 列表，确保用户仍能选择和添加 skill。
 *
 * 使用 inline style objects，不使用 Tailwind。
 *
 * @module components/SkillSelectorModal
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { X, MagnifyingGlass, Sparkle, ArrowClockwise } from '@phosphor-icons/react'
import { useSkillRegistryStore, PHASE_CONFIGS, PHASE_ORDER, INTERCEPTION_POINTS, type AgentLoopPhase, type SkillEntry } from '../store/useSkillRegistryStore'

/* ---- Props ---- */

interface SkillSelectorModalProps {
  /** 占位节点 ID */
  placeholderNodeId: string
  /** 锚点位置（屏幕坐标，弹窗根据 anchorAlign 相对锚点定位） */
  position: { x: number; y: number }
  /** 弹窗相对于锚点的对齐方式：'right' 弹窗在锚点右侧，'left' 弹窗在锚点左侧 */
  anchorAlign?: 'left' | 'right'
  /** 关闭回调（未选择 Skill 时调用） */
  onClose: () => void
  /** 选择确认回调 */
  onSelect: (skillType: string, modelName: string | null) => void
}

/* ---- 模型列表类型 ---- */

interface ModelOption {
  id: string
  name: string
}

/* ---- 降级 Skill 列表生成 ---- */

/** 从 INTERCEPTION_POINTS 构建降级 skill 列表 */
function buildFallbackEntries(): SkillEntry[] {
  return INTERCEPTION_POINTS.flatMap((ip) =>
    ip.defaultSkillIds.map((sid) => ({
      manifest: {
        id: sid,
        version: 1,
        type: 'prompt' as const,
        label: sid,
        description: `${ip.label} 拦截点默认 Skill`,
        category: 'strategy' as const,
        phase: (PHASE_CONFIGS.find((pc) => pc.label === ip.label)?.phase ?? 'postprocess') as AgentLoopPhase,
      },
      source: 'builtin' as const,
      disabled: false,
    }))
  )
}

/* ---- 主组件 ---- */

/** 弹窗宽度 */
const MODAL_WIDTH = 360
/** 弹窗与锚点的间距 */
const ANCHOR_GAP = 4

export function SkillSelectorModal({ placeholderNodeId, position, anchorAlign = 'right', onClose, onSelect }: SkillSelectorModalProps) {
  const [search, setSearch] = useState('')
  const [selectedSkillType, setSelectedSkillType] = useState<string | null>(null)
  const [selectedModelName, setSelectedModelName] = useState<string | null>(null)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsError, setModelsError] = useState(false)

  // 拖拽偏移量
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const dragStartRef = useRef<{ x: number; y: number; offsetX: number; offsetY: number } | null>(null)

  const panelRef = useRef<HTMLDivElement>(null)

  // 拖拽开始
  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      offsetX: dragOffset.x,
      offsetY: dragOffset.y,
    }
    document.body.style.cursor = 'move'
    document.body.style.userSelect = 'none'

    const handleDragMove = (e: MouseEvent) => {
      if (!dragStartRef.current) return
      const dx = e.clientX - dragStartRef.current.x
      const dy = e.clientY - dragStartRef.current.y
      setDragOffset({
        x: dragStartRef.current.offsetX + dx,
        y: dragStartRef.current.offsetY + dy,
      })
    }

    const handleDragEnd = () => {
      dragStartRef.current = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('mousemove', handleDragMove)
      document.removeEventListener('mouseup', handleDragEnd)
    }

    document.addEventListener('mousemove', handleDragMove)
    document.addEventListener('mouseup', handleDragEnd)
  }, [dragOffset.x, dragOffset.y])

  // 从 useSkillRegistryStore 获取可用 Skill 列表（不在 selector 中 .filter()，避免无限循环）
  const allEntries = useSkillRegistryStore((s) => s.entries)
  const entries = useMemo(() => allEntries.filter((e) => !e.disabled), [allEntries])
  const loadingStatus = useSkillRegistryStore((s) => s.loadingStatus)
  const initialize = useSkillRegistryStore((s) => s.initialize)

  // 当 entries 为空时使用降级列表
  const effectiveEntries = useMemo(() => {
    return entries.length > 0 ? entries : buildFallbackEntries()
  }, [entries])

  const isUsingFallback = entries.length === 0

  // 获取可用模型列表
  useEffect(() => {
    const fetchModels = async () => {
      try {
        const response = await fetch('/api/models')
        if (!response.ok) throw new Error(`API 返回 ${response.status}`)
        const data = await response.json()
        setModels(Array.isArray(data) ? data : [])
      } catch {
        setModelsError(true)
        setModels([])
      }
    }
    fetchModels()
  }, [])

  // ESC 关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    // 延迟绑定避免立即触发
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside)
    }, 100)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [onClose])

  // 重试加载
  const handleRetry = useCallback(async () => {
    await initialize()
  }, [initialize])

  // 按阶段分组
  const phaseGroups = new Map<AgentLoopPhase, SkillEntry[]>()
  for (const phase of PHASE_ORDER) {
    phaseGroups.set(phase, [])
  }

  for (const entry of effectiveEntries) {
    const phase = entry.manifest.phase ?? 'postprocess'
    const group = phaseGroups.get(phase) ?? []
    group.push(entry)
    phaseGroups.set(phase, group)
  }

  // 搜索过滤
  const filteredPhaseGroups = new Map<AgentLoopPhase, SkillEntry[]>()
  for (const [phase, group] of phaseGroups) {
    const filtered = search
      ? group.filter((e) =>
          e.manifest.label.toLowerCase().includes(search.toLowerCase()) ||
          e.manifest.description.toLowerCase().includes(search.toLowerCase()) ||
          e.manifest.id.toLowerCase().includes(search.toLowerCase())
        )
      : group
    if (filtered.length > 0) {
      filteredPhaseGroups.set(phase, filtered)
    }
  }

  // 确认选择
  const handleConfirm = useCallback(() => {
    if (selectedSkillType) {
      onSelect(selectedSkillType, selectedModelName)
    }
  }, [selectedSkillType, selectedModelName, onSelect])

  // 计算面板位置（根据 anchorAlign 和拖拽偏移量）
  const baseLeft = anchorAlign === 'left'
    ? (position.x - MODAL_WIDTH - ANCHOR_GAP >= 0
        ? position.x - MODAL_WIDTH - ANCHOR_GAP
        : Math.min(position.x + ANCHOR_GAP, window.innerWidth - MODAL_WIDTH - 20))
    : Math.min(position.x, window.innerWidth - MODAL_WIDTH - 20)

  const panelStyle: React.CSSProperties = {
    position: 'fixed',
    left: baseLeft + dragOffset.x,
    top: Math.min(position.y, window.innerHeight - 500) + dragOffset.y,
    width: MODAL_WIDTH,
    maxHeight: 480,
    background: 'var(--color-panel)',
    border: '1px solid var(--color-border)',
    borderRadius: 8,
    boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
    zIndex: 100,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  }

  return (
    <div ref={panelRef} style={panelStyle}>
      {/* 头部（可拖拽） */}
      <div
        onMouseDown={handleDragStart}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          borderBottom: '1px solid var(--color-border)',
          flexShrink: 0,
          cursor: 'move',
          userSelect: 'none',
          position: 'relative',
        }}
      >
        {/* 拖拽把手指示器 */}
        <div style={{
          position: 'absolute',
          top: 4,
          left: '50%',
          transform: 'translateX(-50%)',
          width: 32,
          height: 3,
          borderRadius: 2,
          background: 'var(--color-text-tertiary)',
          opacity: 0.4,
        }} />
        <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-text)' }}>
          选择 Skill
        </span>
        <button
          onClick={onClose}
          style={{
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--color-text-tertiary)',
            padding: 2,
          }}
        >
          <X size={18} />
        </button>
      </div>

      {/* 降级提示 + 重试按钮 */}
      {isUsingFallback && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          background: 'var(--color-warning)10',
          borderBottom: '1px solid var(--color-border)',
          flexShrink: 0,
        }}>
          <span style={{ fontSize: 12, color: 'var(--color-warning)' }}>
            API 不可达，显示内置 Skill 列表
          </span>
          <button
            onClick={handleRetry}
            disabled={loadingStatus === 'loading'}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              borderRadius: 4,
              border: '1px solid var(--color-warning)40',
              background: 'transparent',
              color: 'var(--color-warning)',
              fontSize: 11,
              cursor: loadingStatus === 'loading' ? 'not-allowed' : 'pointer',
            }}
          >
            <ArrowClockwise size={12} />
            重试
          </button>
        </div>
      )}

      {/* 搜索框 */}
      <div style={{ padding: '8px 14px', flexShrink: 0 }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          height: 32,
          padding: '0 10px',
          background: 'var(--color-input)',
          border: '1px solid var(--color-border)',
          borderRadius: 6,
        }}>
          <MagnifyingGlass size={14} style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 Skill..."
            autoFocus
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--color-text)',
              fontSize: 14,
              fontFamily: 'inherit',
              lineHeight: 1,
            }}
          />
        </div>
      </div>

      {/* Skill 列表（按阶段分组） */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 0' }}>
        {filteredPhaseGroups.size === 0 && (
          <div style={{
            padding: '24px 14px',
            textAlign: 'center',
            color: 'var(--color-text-tertiary)',
            fontSize: 14,
          }}>
            暂无可用 Skill
          </div>
        )}

        {PHASE_CONFIGS.map((phaseConfig) => {
          const group = filteredPhaseGroups.get(phaseConfig.phase)
          if (!group || group.length === 0) return null

          return (
            <div key={phaseConfig.phase}>
              {/* 阶段标题 */}
              <div style={{
                padding: '6px 14px',
                fontSize: 11,
                fontWeight: 600,
                color: phaseConfig.color,
                textTransform: 'uppercase',
                letterSpacing: 0.5,
              }}>
                {phaseConfig.label}
              </div>

              {/* 阶段内 Skill 列表 */}
              {group.map((entry) => {
                const skillType = entry.subType ?? entry.manifest.id
                const isSelected = selectedSkillType === skillType

                return (
                  <div
                    key={entry.manifest.id}
                    onClick={() => setSelectedSkillType(skillType)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 14px',
                      cursor: 'pointer',
                      transition: 'background 100ms ease',
                      background: isSelected
                        ? 'var(--color-active)'
                        : 'transparent',
                    }}
                    onMouseEnter={(e) => {
                      if (!isSelected) {
                        (e.currentTarget as HTMLDivElement).style.background = 'var(--color-hover)'
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (!isSelected) {
                        (e.currentTarget as HTMLDivElement).style.background = 'transparent'
                      }
                    }}
                  >
                    {/* 图标 */}
                    <span style={{ color: phaseConfig.color, display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                      <Sparkle size={16} />
                    </span>

                    {/* 标签 + 描述 */}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: 'var(--color-text)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}>
                        {entry.manifest.label}
                      </div>
                      {entry.manifest.description && (
                        <div style={{
                          fontSize: 11,
                          color: 'var(--color-text-tertiary)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          marginTop: 2,
                        }}>
                          {entry.manifest.description}
                        </div>
                      )}
                    </div>

                    {/* 来源标识 */}
                    {entry.source === 'mcp' && (
                      <span style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 3,
                        background: 'var(--color-surface)',
                        color: 'var(--color-text-tertiary)',
                        flexShrink: 0,
                      }}>
                        MCP{entry.mcpServerName ? `: ${entry.mcpServerName}` : ''}
                      </span>
                    )}
                    {entry.source === 'user' && (
                      <span style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 3,
                        background: 'var(--color-surface)',
                        color: 'var(--color-text-tertiary)',
                        flexShrink: 0,
                      }}>
                        用户
                      </span>
                    )}

                    {/* 选中指示器 */}
                    {isSelected && (
                      <span style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: phaseConfig.color,
                        flexShrink: 0,
                      }} />
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      {/* 模型选择 + 确认按钮 */}
      <div style={{
        borderTop: '1px solid var(--color-border)',
        padding: '10px 14px',
        flexShrink: 0,
      }}>
        {/* 模型选择下拉框 */}
        <div style={{ marginBottom: 10 }}>
          <label style={{
            fontSize: 12,
            fontWeight: 500,
            color: 'var(--color-text-secondary)',
            display: 'block',
            marginBottom: 4,
          }}>
            模型（可选）
          </label>
          {modelsError ? (
            <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
              无法加载模型列表
            </span>
          ) : (
            <select
              value={selectedModelName ?? ''}
              onChange={(e) => setSelectedModelName(e.target.value || null)}
              style={{
                width: '100%',
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--color-border)',
                background: 'var(--color-input)',
                color: 'var(--color-text)',
                fontSize: 13,
                outline: 'none',
                cursor: 'pointer',
              }}
            >
              <option value="">系统默认模型</option>
              {models.map((model) => (
                <option key={model.id} value={model.name}>
                  {model.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* 确认/取消按钮 */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            onClick={onClose}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: '1px solid var(--color-border)',
              background: 'transparent',
              color: 'var(--color-text-secondary)',
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            取消
          </button>
          <button
            onClick={handleConfirm}
            disabled={!selectedSkillType}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: 'none',
              background: selectedSkillType ? 'var(--color-accent)' : 'var(--color-border)',
              color: selectedSkillType ? 'var(--color-text-on-accent)' : 'var(--color-text-tertiary)',
              fontSize: 13,
              fontWeight: 600,
              cursor: selectedSkillType ? 'pointer' : 'not-allowed',
            }}
          >
            确认
          </button>
        </div>
      </div>
    </div>
  )
}
