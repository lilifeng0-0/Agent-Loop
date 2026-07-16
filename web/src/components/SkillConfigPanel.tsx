/**
 * Skill 配置面板
 *
 * 双击 Skill 节点时弹出，显示该 Skill 的可配置参数。
 * 固定在画布右侧，宽度 360px，深色主题。
 * 包含模型选择区域（T15）。
 * @module components/SkillConfigPanel
 */

import { useState, useCallback, useEffect } from 'react'
import { X, FloppyDisk, ArrowCounterClockwise } from '@phosphor-icons/react'
import { getSkillConfig, getSkillDefaults, type ConfigField } from '../config/skill-configs'
import { useFlowStore } from '../store/useFlowStore'
import { s } from './settings/shared'

/* ---- Props ---- */

interface SkillConfigPanelProps {
  nodeId: string
  skillType: string
  onClose: () => void
}

/* ---- 模型列表类型 ---- */

interface ModelOption {
  id: string
  name: string
}

/* ---- Toggle 开关 ---- */

function ToggleControl({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!value)}
      style={{
        width: 40,
        height: 22,
        borderRadius: 11,
        border: 'none',
        cursor: 'pointer',
        position: 'relative',
        transition: 'background 150ms ease',
        background: value ? 'var(--color-accent)' : 'var(--color-border)',
        flexShrink: 0,
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 3,
          left: value ? 21 : 3,
          width: 16,
          height: 16,
          borderRadius: '50%',
          background: 'var(--color-text)',
          transition: 'left 150ms ease',
        }}
      />
    </button>
  )
}

/* ---- 配置项控件渲染 ---- */

function ConfigFieldControl({
  field,
  value,
  onChange,
}: {
  field: ConfigField
  value: unknown
  onChange: (key: string, value: unknown) => void
}) {
  const handleChange = (newValue: unknown) => {
    onChange(field.key, newValue)
  }

  switch (field.type) {
    case 'toggle':
      return (
        <ToggleControl
          value={Boolean(value)}
          onChange={(v) => handleChange(v)}
        />
      )

    case 'select':
      return (
        <select
          value={String(value ?? field.defaultValue)}
          onChange={(e) => handleChange(e.target.value)}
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
          {field.options?.map((opt) => (
            <option key={String(opt.value)} value={String(opt.value)}>
              {opt.label}
            </option>
          ))}
        </select>
      )

    case 'slider':
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
          <input
            type="range"
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            value={Number(value ?? field.defaultValue)}
            onChange={(e) => handleChange(Number(e.target.value))}
            style={{
              flex: 1,
              accentColor: 'var(--color-accent)',
              cursor: 'pointer',
            }}
          />
          <span style={{
            minWidth: 48,
            textAlign: 'right',
            fontSize: 14,
            fontWeight: 500,
            color: 'var(--color-text)',
            fontVariantNumeric: 'tabular-nums',
          }}>
            {String(value ?? field.defaultValue)}{field.unit ?? ''}
          </span>
        </div>
      )

    case 'text':
      return (
        <input
          type="text"
          value={String(value ?? field.defaultValue)}
          onChange={(e) => handleChange(e.target.value)}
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
      )

    case 'textarea':
      return (
        <textarea
          value={String(value ?? field.defaultValue)}
          onChange={(e) => handleChange(e.target.value)}
          rows={3}
          style={{
            width: '100%',
            padding: '6px 10px',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
            background: 'var(--color-input)',
            color: 'var(--color-text)',
            fontSize: 14,
            outline: 'none',
            resize: 'vertical',
            fontFamily: 'inherit',
          }}
        />
      )

    case 'number':
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <input
            type="number"
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            value={Number(value ?? field.defaultValue)}
            onChange={(e) => handleChange(Number(e.target.value))}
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
          {field.unit && (
            <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)', flexShrink: 0 }}>
              {field.unit}
            </span>
          )}
        </div>
      )

    default:
      return null
  }
}

/* ---- 主组件 ---- */

export function SkillConfigPanel({ nodeId, skillType, onClose }: SkillConfigPanelProps) {
  const skillConfig = getSkillConfig(skillType)
  const updateNodeConfig = useFlowStore((s) => s.updateNodeConfig)

  // 获取节点当前 config
  const node = useFlowStore((s) => s.nodes.find((n) => n.id === nodeId))
  const currentConfig = (node?.data as Record<string, unknown>)?.config as Record<string, unknown> | undefined
  const currentModelName = (node?.data as Record<string, unknown>)?.modelName as string | null | undefined

  // 本地编辑状态
  const [localConfig, setLocalConfig] = useState<Record<string, unknown>>(() => {
    const defaults = getSkillDefaults(skillType)
    return { ...defaults, ...currentConfig }
  })

  // P2-41: 乐观锁 — 保存时记录版本号，用于并发冲突检测
  const [savedVersion, setSavedVersion] = useState<number>(() => {
    return (node?.data as Record<string, unknown>)?.configVersion as number ?? 0
  })

  // P2-41: 冲突提示状态
  const [conflictError, setConflictError] = useState<string | null>(null)

  // 模型选择状态
  const [localModelName, setLocalModelName] = useState<string | null>(currentModelName ?? null)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsError, setModelsError] = useState(false)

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

  // 更新单个配置项
  const handleChange = useCallback((key: string, value: unknown) => {
    setLocalConfig((prev) => ({ ...prev, [key]: value }))
  }, [])

  // 保存配置
  const handleSave = useCallback(() => {
    // P2-41: 乐观锁 — 读取当前 store 中的版本号与保存时版本号对比
    const latestNodes = useFlowStore.getState().nodes
    const latestNode = latestNodes.find((n) => n.id === nodeId)
    if (!latestNode) return

    const latestData = latestNode.data as Record<string, unknown>
    const currentVersion = (latestData.configVersion as number) ?? 0

    if (currentVersion !== savedVersion) {
      // 版本号不匹配 — 其他保存操作已先到达
      setConflictError(`配置已被其他操作修改（当前版本 ${currentVersion}，你的版本 ${savedVersion}）。请刷新后重试。`)
      return
    }

    // 版本号匹配，执行保存并递增版本号
    const newVersion = currentVersion + 1
    const configWithVersion = { ...localConfig, configVersion: newVersion }

    // 先更新 config
    updateNodeConfig(nodeId, configWithVersion)
    // 再用最新的 store 数据更新 modelName（重新读取而非使用闭包中的旧数据）
    const refreshedNodes = useFlowStore.getState().nodes
    const refreshedNode = refreshedNodes.find((n) => n.id === nodeId)
    if (refreshedNode) {
      useFlowStore.getState().setNodeData(nodeId, {
        ...refreshedNode.data,
        modelName: localModelName,
        configVersion: newVersion,
      })
    }

    // 更新本地版本号
    setSavedVersion(newVersion)
    setConflictError(null)
    onClose()
  }, [nodeId, localConfig, localModelName, updateNodeConfig, onClose, savedVersion])

  // 重置配置
  const handleReset = useCallback(() => {
    const defaults = getSkillDefaults(skillType)
    setLocalConfig(defaults)
    setLocalModelName(null)
  }, [skillType])

  if (!skillConfig) {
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
        <span style={{ ...s.textSecondary, ...s.textSm }}>未找到配置定义</span>
      </div>
    )
  }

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
            {skillConfig.label}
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
          {skillConfig.description}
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
        {/* 模型选择区域（T15） */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
              模型
            </label>
          </div>
          <span style={{ ...s.text2xs, ...s.textTertiary }}>
            此 Skill 使用的 LLM 模型，留空使用系统默认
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

        {/* 分隔线 */}
        <div style={{ borderBottom: '1px solid var(--color-border)' }} />

        {/* 原有配置项 */}
        {skillConfig.fields.map((field) => (
          <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
                {field.label}
              </label>
              {field.type === 'toggle' && (
                <ToggleControl
                  value={Boolean(localConfig[field.key])}
                  onChange={(v) => handleChange(field.key, v)}
                />
              )}
            </div>
            {field.description && (
              <span style={{ ...s.text2xs, ...s.textTertiary }}>
                {field.description}
              </span>
            )}
            {field.type !== 'toggle' && (
              <ConfigFieldControl
                field={field}
                value={localConfig[field.key]}
                onChange={handleChange}
              />
            )}
          </div>
        ))}
      </div>

      {/* 底部操作栏 */}
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '12px 16px',
        borderTop: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        {/* P2-41: 冲突提示 */}
        {conflictError && (
          <div style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            color: 'var(--color-danger)',
            fontSize: 12,
            lineHeight: 1.5,
          }}>
            {conflictError}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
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
      </div>
    </div>
  )
}