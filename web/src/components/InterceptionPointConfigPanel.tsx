/**
 * InterceptionPointConfigPanel — 拦截点配置面板
 *
 * 点击拦截点节点时在右侧弹出，显示拦截点的详细配置：
 *   - 拦截点名称和描述
 *   - 挂载的 Skill 列表（可添加/移除/编辑参数）
 *   - 模型选择（仅 LLM 拦截点）
 *   - 循环条件（仅 decide 拦截点）
 *   - 最大迭代次数（仅 decide 拦截点）
 *
 * 使用 inline style objects，不使用 Tailwind。
 * SkillSelectorModal 和 SkillParamEditor 使用 createPortal 渲染。
 *
 * @module components/InterceptionPointConfigPanel
 */

import { useState, useCallback, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X, FloppyDisk, ArrowCounterClockwise, Plus, PencilSimple, Trash } from '@phosphor-icons/react'
import { useFlowStore } from '../store/useFlowStore'
import { useSkillRegistryStore, INTERCEPTION_POINTS, type InterceptionPointConfig } from '../store/useSkillRegistryStore'
import { s } from './settings/shared'
import { SkillSelectorModal } from './SkillSelectorModal'
import { SkillParamEditor } from './SkillParamEditor'
import type { InterceptionPointNodeData } from '../types'

/* ---- Props ---- */

interface InterceptionPointConfigPanelProps {
  /** 拦截点节点 ID */
  nodeId: string
  /** 关闭回调 */
  onClose: () => void
}

/* ---- 模型列表类型 ---- */

interface ModelOption {
  id: string
  name: string
}

/* ---- 主组件 ---- */

export function InterceptionPointConfigPanel({ nodeId, onClose }: InterceptionPointConfigPanelProps) {
  // 从 store 获取节点数据
  const node = useFlowStore((s) => s.nodes.find((n) => n.id === nodeId))
  const nodeData = node?.data as InterceptionPointNodeData | undefined
  const setNodeData = useFlowStore((s) => s.setNodeData)
  const removeSkillFromInterceptionPoint = useFlowStore((s) => s.removeSkillFromInterceptionPoint)
  const addSkillToInterceptionPoint = useFlowStore((s) => s.addSkillToInterceptionPoint)

  // 从 Skill 注册表获取 Skill 信息
  const entries = useSkillRegistryStore((s) => s.entries)

  // 查找拦截点配置
  const interceptionPointConfig: InterceptionPointConfig | undefined = INTERCEPTION_POINTS.find(
    (ip) => ip.id === nodeData?.interceptionPointId
  )

  // 本地编辑状态
  const [localLoopCondition, setLocalLoopCondition] = useState<string>(
    nodeData?.loopCondition ?? 'LLM 响应包含工具调用 → 继续循环'
  )
  const [localMaxIterations, setLocalMaxIterations] = useState<number>(
    nodeData?.maxIterations ?? 10
  )
  const [localModelName, setLocalModelName] = useState<string | null>(
    nodeData?.modelName ?? null
  )

  // 模型选择状态
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsError, setModelsError] = useState(false)

  // Skill 选择器状态
  const [showSkillSelector, setShowSkillSelector] = useState(false)

  // Skill 参数编辑器状态
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null)
  const [editingSkillName, setEditingSkillName] = useState<string>('')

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

  /** 根据 skill ID 查找显示标签 */
  const getSkillLabel = useCallback((skillId: string): string => {
    const entry = entries.find(
      (e) => e.manifest.id === skillId || (e.subType ?? e.manifest.id) === skillId
    )
    return entry?.manifest.label ?? skillId
  }, [entries])

  /** 根据 skill ID 查找描述 */
  const getSkillDescription = useCallback((skillId: string): string => {
    const entry = entries.find(
      (e) => e.manifest.id === skillId || (e.subType ?? e.manifest.id) === skillId
    )
    return entry?.manifest.description ?? ''
  }, [entries])

  /** 移除 Skill */
  const handleRemoveSkill = useCallback((skillId: string) => {
    if (nodeData?.interceptionPointId) {
      removeSkillFromInterceptionPoint(nodeData.interceptionPointId, skillId)
    }
  }, [nodeData?.interceptionPointId, removeSkillFromInterceptionPoint])

  /** 添加 Skill 确认回调 */
  const handleSkillSelect = useCallback((skillType: string, _modelName: string | null) => {
    if (nodeData?.interceptionPointId) {
      // skillType 是 subType（camelCase），需要查找 manifest.id（kebab-case）
      const entry = entries.find(
        (e) => (e.subType ?? e.manifest.id) === skillType
      )
      const skillId = entry?.manifest.id ?? skillType
      addSkillToInterceptionPoint(nodeData.interceptionPointId, skillId)
    }
    setShowSkillSelector(false)
  }, [nodeData?.interceptionPointId, addSkillToInterceptionPoint, entries])

  /** 保存配置 */
  const handleSave = useCallback(() => {
    if (!nodeId) return
    const updates: Record<string, unknown> = {}
    if (nodeData?.interceptionPointId === 'decide') {
      updates.loopCondition = localLoopCondition
      updates.maxIterations = localMaxIterations
    }
    if (nodeData?.interceptionPointId === 'llm') {
      updates.modelName = localModelName
    }
    setNodeData(nodeId, updates)
    onClose()
  }, [nodeId, nodeData?.interceptionPointId, localLoopCondition, localMaxIterations, localModelName, setNodeData, onClose])

  /** 重置配置 */
  const handleReset = useCallback(() => {
    if (nodeData?.interceptionPointId === 'decide') {
      setLocalLoopCondition('LLM 响应包含工具调用 → 继续循环')
      setLocalMaxIterations(10)
    }
    if (nodeData?.interceptionPointId === 'llm') {
      setLocalModelName(null)
    }
  }, [nodeData?.interceptionPointId])

  // 安全检查
  if (!nodeData) {
    return (
      <div style={{
        position: 'fixed',
        right: 0,
        top: 0,
        width: 360,
        height: '100%',
        ...s.panel,
        borderLeft: '1px solid var(--color-border)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 40,
        boxShadow: '-4px 0 20px rgba(0,0,0,0.3)',
      }}>
        <span style={{ ...s.textSecondary, ...s.textSm }}>未找到拦截点数据</span>
      </div>
    )
  }

  const accentColor = nodeData.color || 'var(--color-accent)'
  const isLlm = nodeData.interceptionPointId === 'llm'
  const isDecide = nodeData.interceptionPointId === 'decide'
  const mountedSkills = nodeData.mountedSkills ?? []

  return (
    <div style={{
      position: 'fixed',
      right: 0,
      top: 0,
      width: 360,
      height: '100%',
      ...s.panel,
      borderLeft: '1px solid var(--color-border)',
      display: 'flex',
      flexDirection: 'column',
      zIndex: 40,
      boxShadow: '-4px 0 20px rgba(0,0,0,0.3)',
    }}>
      {/* 头部 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 16px',
        height: 48,
        borderBottom: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <span style={{ ...s.textBase, ...s.semibold, ...s.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {nodeData.label}
          </span>
        </div>
        <button
          onClick={onClose}
          style={{
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--color-text-tertiary)',
            padding: 4,
          }}
        >
          <X size={20} />
        </button>
      </div>

      {/* 描述 */}
      <div style={{
        padding: '12px 16px',
        borderBottom: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <span style={{ ...s.textXs, ...s.textSecondary }}>
          {interceptionPointConfig?.description ?? nodeData.description}
        </span>
      </div>

      {/* 配置项列表 */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        padding: '12px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}>
        {/* 挂载 Skill 列表 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
              挂载 Skill
            </label>
            <span style={{ ...s.text2xs, ...s.textTertiary }}>
              {mountedSkills.length} 个
            </span>
          </div>

          {/* Skill 列表 */}
          {mountedSkills.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {mountedSkills.map((skillId) => {
                const label = getSkillLabel(skillId)
                const desc = getSkillDescription(skillId)
                return (
                  <div
                    key={skillId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: 'var(--color-surface)',
                      border: '1px solid var(--color-border)',
                    }}
                  >
                    {/* Skill 名称 + 描述 */}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: 'var(--color-text)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}>
                        {label}
                      </div>
                      {desc && (
                        <div style={{
                          fontSize: 11,
                          color: 'var(--color-text-tertiary)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          marginTop: 1,
                        }}>
                          {desc}
                        </div>
                      )}
                    </div>

                    {/* 编辑参数按钮 */}
                    <button
                      onClick={() => {
                        setEditingSkillId(skillId)
                        setEditingSkillName(label)
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 24,
                        height: 24,
                        borderRadius: 4,
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: 'var(--color-text-tertiary)',
                        flexShrink: 0,
                        transition: 'all 150ms ease',
                      }}
                      onMouseEnter={(e) => {
                        (e.currentTarget as HTMLButtonElement).style.color = accentColor
                        ;(e.currentTarget as HTMLButtonElement).style.background = `${accentColor}15`
                      }}
                      onMouseLeave={(e) => {
                        (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-tertiary)'
                        ;(e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                      }}
                      title="编辑参数"
                    >
                      <PencilSimple size={14} />
                    </button>

                    {/* 移除按钮 */}
                    <button
                      onClick={() => handleRemoveSkill(skillId)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 24,
                        height: 24,
                        borderRadius: 4,
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: 'var(--color-text-tertiary)',
                        flexShrink: 0,
                        transition: 'all 150ms ease',
                      }}
                      onMouseEnter={(e) => {
                        (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-danger)'
                        ;(e.currentTarget as HTMLButtonElement).style.background = 'var(--color-surface)'
                      }}
                      onMouseLeave={(e) => {
                        (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-tertiary)'
                        ;(e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                      }}
                      title="移除 Skill"
                    >
                      <Trash size={14} />
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={{
              padding: '8px 0',
              fontSize: 13,
              color: 'var(--color-text-tertiary)',
              fontStyle: 'italic',
            }}>
              无挂载 Skill
            </div>
          )}

          {/* 添加 Skill 按钮 */}
          <button
            onClick={() => setShowSkillSelector(true)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px dashed ${accentColor}40`,
              background: 'transparent',
              color: accentColor,
              fontSize: 13,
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
            <Plus size={14} />
            添加 Skill
          </button>
        </div>

        {/* 分隔线 */}
        <div style={{ borderBottom: '1px solid var(--color-border)' }} />

        {/* 模型选择（仅 LLM 拦截点） */}
        {isLlm && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
                模型
              </label>
            </div>
            <span style={{ ...s.text2xs, ...s.textTertiary }}>
              此拦截点使用的 LLM 模型，留空使用系统默认
            </span>
            {modelsError ? (
              <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
                无法加载模型列表
              </span>
            ) : (
              <select
                value={localModelName ?? ''}
                onChange={(e) => setLocalModelName(e.target.value || null)}
                style={{
                  width: '100%',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-input)',
                  color: 'var(--color-text)',
                  fontSize: 14,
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
        )}

        {/* 循环条件（仅 decide 拦截点） */}
        {isDecide && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
              循环条件
            </label>
            <span style={{ ...s.text2xs, ...s.textTertiary }}>
              决定是否继续循环的条件表达式
            </span>
            <input
              type="text"
              value={localLoopCondition}
              onChange={(e) => setLocalLoopCondition(e.target.value)}
              style={{
                width: '100%',
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--color-border)',
                background: 'var(--color-input)',
                color: 'var(--color-text)',
                fontSize: 14,
                outline: 'none',
              }}
            />
          </div>
        )}

        {/* 最大迭代次数（仅 decide 拦截点） */}
        {isDecide && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
              最大迭代次数
            </label>
            <span style={{ ...s.text2xs, ...s.textTertiary }}>
              循环的最大迭代次数，超过后自动停止
            </span>
            <input
              type="number"
              value={localMaxIterations}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10)
                if (!isNaN(val) && val > 0) {
                  setLocalMaxIterations(val)
                }
              }}
              min={1}
              max={100}
              style={{
                width: '100%',
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--color-border)',
                background: 'var(--color-input)',
                color: 'var(--color-text)',
                fontSize: 14,
                outline: 'none',
                fontVariantNumeric: 'tabular-nums',
              }}
            />
          </div>
        )}
      </div>

      {/* 底部操作栏 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
        padding: '12px 16px',
        borderTop: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <button
          onClick={handleReset}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 14px',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
            background: 'transparent',
            color: 'var(--color-text-secondary)',
            fontSize: 14,
            cursor: 'pointer',
            transition: 'all 150ms ease',
          }}
        >
          <ArrowCounterClockwise size={16} />
          重置
        </button>
        <button
          onClick={handleSave}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 14px',
            borderRadius: 6,
            border: 'none',
            background: 'var(--color-accent)',
            color: 'var(--color-text-on-accent)',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
            transition: 'all 150ms ease',
          }}
        >
          <FloppyDisk size={16} />
          保存
        </button>
      </div>

      {/* Skill 选择器弹窗（使用 createPortal 渲染） */}
      {showSkillSelector && createPortal(
        <SkillSelectorModal
          placeholderNodeId={nodeId}
          position={{ x: 100, y: 100 }}
          onClose={() => setShowSkillSelector(false)}
          onSelect={handleSkillSelect}
        />,
        document.body
      )}

      {/* Skill 参数编辑器（使用 createPortal 渲染） */}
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
    </div>
  )
}