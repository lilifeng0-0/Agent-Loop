/**
 * SkillParamEditor — Skill 参数编辑器
 *
 * 在拦截点展开状态下，点击某个 Skill 名称后弹出，
 * 显示该 Skill 的可配置参数，支持多种输入控件类型。
 *
 * 支持的参数类型：
 *   - string → 文本输入框
 *   - number → 数字输入框
 *   - boolean → 开关
 *   - select → 下拉选择
 *   - json → 文本区域（JSON 编辑）
 *
 * 支持两个 Tab：
 *   - 参数配置：编辑 Skill 的可配置参数
 *   - 内容编辑：编辑 Skill 的 prompt/rules 文本内容
 *
 * 支持恢复默认功能：将参数和内容都恢复为默认值
 *
 * @module components/SkillParamEditor
 */

import { useState, useCallback, useEffect } from 'react'
import { X, FloppyDisk, ArrowCounterClockwise, FileText, File, SlidersHorizontal, Info, ClockCounterClockwise } from '@phosphor-icons/react'
import { useFlowStore } from '../store/useFlowStore'
import type { SkillFileVersion, SkillContentVersion } from '../store/useFlowStore'
import { s } from './settings/shared'
import { getSkillConfig, getSkillDefaults } from '../config/skill-configs'
import { useSkillRegistryStore } from '../store/useSkillRegistryStore'
import type { SkillParamDef } from '../types'

/* ---- Props ---- */

interface SkillParamEditorProps {
  /** Skill ID（用于获取/更新参数） */
  skillId: string
  /** Skill 显示名称 */
  skillName: string
  /** 关闭回调 */
  onClose: () => void
}

/* ---- Tab 类型 ---- */

type EditorTab = 'params' | 'content'

/* ---- Skill 文件接口 ---- */

interface SkillFile {
  path: string
  content: string
  isMain: boolean
}

/* ---- 辅助函数：本地 skill-configs 降级 ---- */


/** 映射 ConfigType 到 SkillParamDef type */
function mapConfigTypeToParamType(type: string): SkillParamDef['type'] {
  switch (type) {
    case 'toggle': return 'boolean'
    case 'select': return 'select'
    case 'slider':
    case 'number': return 'number'
    case 'text': return 'string'
    case 'textarea': return 'json'
    default: return 'string'
  }
}

/** 从本地 skill-configs 获取参数定义列表 */
function getParamDefsFromLocalConfig(skillId: string): SkillParamDef[] {
  const config = getSkillConfig(skillId)
  if (config && config.fields.length > 0) {
    return config.fields.map((field) => ({
      key: field.key,
      label: field.label,
      type: mapConfigTypeToParamType(field.type),
      defaultValue: field.defaultValue,
      description: field.description,
      options: field.options,
      min: field.min,
      max: field.max,
      step: field.step,
    }))
  }
  return []
}

/** 获取 Skill 的类型（prompt / rules / script） */
function getSkillType(skillId: string): 'prompt' | 'rules' | 'script' {
  const entry = useSkillRegistryStore.getState().getSkillById(skillId)
  return entry?.manifest.type ?? 'prompt'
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

/* ---- 参数控件渲染 ---- */

function ParamFieldControl({
  param,
  value,
  onChange,
}: {
  param: SkillParamDef
  value: unknown
  onChange: (key: string, value: unknown) => void
}) {
  const handleChange = (newValue: unknown) => {
    onChange(param.key, newValue)
  }

  switch (param.type) {
    case 'string':
      return (
        <input
          type="text"
          value={String(value ?? param.defaultValue)}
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

    case 'number':
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <input
            type="number"
            min={param.min}
            max={param.max}
            step={param.step ?? 1}
            value={Number(value ?? param.defaultValue)}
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
        </div>
      )

    case 'boolean':
      return (
        <ToggleControl
          value={Boolean(value ?? param.defaultValue)}
          onChange={(v) => handleChange(v)}
        />
      )

    case 'select':
      return (
        <select
          value={String(value ?? param.defaultValue)}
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
          {param.options?.map((opt) => (
            <option key={String(opt.value)} value={String(opt.value)}>
              {opt.label}
            </option>
          ))}
        </select>
      )

    case 'json':
      return (
        <textarea
          value={(() => {
            try {
              return typeof value === 'string' ? value : JSON.stringify(value ?? param.defaultValue, null, 2)
            } catch {
              return String(value ?? param.defaultValue)
            }
          })()}
          onChange={(e) => {
            // 尝试解析 JSON，如果失败则存储原始字符串
            try {
              const parsed = JSON.parse(e.target.value)
              handleChange(parsed)
            } catch {
              handleChange(e.target.value)
            }
          }}
          rows={5}
          style={{
            width: '100%',
            padding: '6px 10px',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
            background: 'var(--color-input)',
            color: 'var(--color-text)',
            fontSize: 13,
            outline: 'none',
            resize: 'vertical',
            fontFamily: 'monospace',
          }}
        />
      )

    default:
      return null
  }
}

/* ---- 确认对话框 ---- */

function ConfirmDialog({
  message,
  onConfirm,
  onCancel,
}: {
  message: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(0, 0, 0, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 10,
        borderRadius: 12,
      }}
    >
      <div style={{
        background: 'var(--color-panel)',
        border: '1px solid var(--color-border)',
        borderRadius: 8,
        padding: 20,
        maxWidth: 320,
        width: '100%',
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
      }}>
        <p style={{ ...s.textSm, ...s.text, margin: '0 0 16px 0' }}>
          {message}
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            onClick={onCancel}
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
            onClick={onConfirm}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: 'none',
              background: 'var(--color-danger)',
              color: 'var(--color-text-on-accent)',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            确认恢复
          </button>
        </div>
      </div>
    </div>
  )
}

/* ---- 主组件 ---- */

export function SkillParamEditor({ skillId, skillName, onClose }: SkillParamEditorProps) {
  const skillParams = useFlowStore((s) => s.skillParams[skillId])
  const fetchSkillParams = useFlowStore((s) => s.fetchSkillParams)
  const updateSkillParams = useFlowStore((s) => s.updateSkillParams)

  // 当前 Tab
  const [activeTab, setActiveTab] = useState<EditorTab>('params')

  // 本地编辑状态
  const [localParams, setLocalParams] = useState<Record<string, unknown>>(() => {
    const defaults = getSkillDefaults(skillId)
    return { ...defaults, ...skillParams }
  })

  // 参数定义（从 API 获取或使用默认空列表）
  const [paramDefs, setParamDefs] = useState<SkillParamDef[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 内容编辑状态
  const [skillContentType, setSkillContentType] = useState<'prompt' | 'rules' | 'script'>(() => getSkillType(skillId))
  const [skillFiles, setSkillFiles] = useState<SkillFile[]>([])
  const [activeFilePath, setActiveFilePath] = useState<string>('')
  const [originalFiles, setOriginalFiles] = useState<Map<string, string>>(new Map())
  const [contentLoading, setContentLoading] = useState(true)
  const [contentSaving, setContentSaving] = useState(false)

  // 版本历史状态
  const [showVersionHistory, setShowVersionHistory] = useState(false)
  const [versionHistory, setVersionHistory] = useState<SkillContentVersion[]>([])

  // 恢复默认确认对话框
  const [showResetConfirm, setShowResetConfirm] = useState(false)

  // 当前活跃文件
  const activeFile = skillFiles.find((f) => f.path === activeFilePath)
  const activeFileContent = activeFile?.content ?? ''

  // 获取参数定义和当前值
  useEffect(() => {
    const loadParams = async () => {
      setLoading(true)
      setError(null)
      try {
        // D-005 修复：优先获取 schema 端点，404 时降级使用 params 端点
        const schemaResponse = await fetch(`/api/skills/${encodeURIComponent(skillId)}/params/schema`)
        if (schemaResponse.ok) {
          const schema = await schemaResponse.json() as SkillParamDef[]
          if (schema.length > 0) {
            setParamDefs(schema)
          } else {
            // API 返回空定义，使用本地 skill-configs 降级
            setParamDefs(getParamDefsFromLocalConfig(skillId))
          }
        } else if (schemaResponse.status === 404) {
          // D-005 修复：schema 端点不存在，降级使用 /params 端点
          // 从 /params 返回的 SkillParamDef[] 中提取参数定义
          const paramsResponse = await fetch(`/api/skills/${encodeURIComponent(skillId)}/params`)
          if (paramsResponse.ok) {
            const paramsData = await paramsResponse.json() as { params: Array<{
              name: string
              type: 'string' | 'number' | 'boolean' | 'select' | 'json'
              label: string
              description: string
              defaultValue: unknown
              currentValue: unknown
              required: boolean
              options?: Array<{ label: string; value: string }>
            }> }
            if (paramsData.params && paramsData.params.length > 0) {
              // 将后端 SkillParamDef 格式映射为前端 SkillParamDef 格式
              const mappedDefs: SkillParamDef[] = paramsData.params.map(p => ({
                key: p.name,
                label: p.label,
                type: p.type,
                defaultValue: p.defaultValue,
                description: p.description || undefined,
                options: p.options?.map(o => ({ label: o.label, value: o.value })),
              }))
              setParamDefs(mappedDefs)
            } else {
              setParamDefs(getParamDefsFromLocalConfig(skillId))
            }
          } else {
            // /params 端点也不可用，使用本地 skill-configs 降级
            setParamDefs(getParamDefsFromLocalConfig(skillId))
          }
        } else {
          // API 不可达，使用本地 skill-configs 降级
          setParamDefs(getParamDefsFromLocalConfig(skillId))
        }
        // 获取当前参数值
        await fetchSkillParams(skillId)
      } catch {
        // 降级处理：使用本地 skill-configs
        setParamDefs(getParamDefsFromLocalConfig(skillId))
      } finally {
        setLoading(false)
      }
    }
    loadParams()
  }, [skillId, fetchSkillParams])

  // 获取 Skill 内容
  useEffect(() => {
    const loadContent = async () => {
      setContentLoading(true)
      try {
        // 1. 优先从本地覆盖获取
        const override = useFlowStore.getState().getSkillContent(skillId)
        if (override) {
          // 覆盖是 JSON 字符串，包含所有文件的覆盖
          try {
            const overrideFiles = JSON.parse(override) as SkillFile[]
            setSkillFiles(overrideFiles)
            if (overrideFiles.length > 0) setActiveFilePath(overrideFiles[0]!.path)
          } catch {
            // 旧格式兼容：单个字符串内容
            setSkillFiles([{ path: 'SKILL.md', content: override, isMain: true }])
            setActiveFilePath('SKILL.md')
          }
          setContentLoading(false)
          return
        }

        // 2. 从 API 获取
        const response = await fetch(`/api/skills/${encodeURIComponent(skillId)}/content`)
        if (response.ok) {
          const data = await response.json() as { type?: string; files?: SkillFile[]; source?: string }
          if (data.type) setSkillContentType(data.type as 'prompt' | 'rules' | 'script')
          if (data.files && data.files.length > 0) {
            setSkillFiles(data.files)
            setActiveFilePath(data.files[0]!.path)
            // 保存原始内容用于恢复默认
            const original = new Map<string, string>()
            for (const f of data.files) {
              original.set(f.path, f.content)
            }
            setOriginalFiles(original)
            setContentLoading(false)
            return
          }
        }

        // 3. API 不可达
        setSkillFiles([])
      } catch {
        setSkillFiles([])
      }
      setContentLoading(false)
    }
    loadContent()
  }, [skillId])

  // 当 store 中的参数更新时同步本地状态
  useEffect(() => {
    if (skillParams) {
      setLocalParams((prev) => ({ ...prev, ...skillParams }))
    }
  }, [skillParams])

  // ESC 关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // 更新单个参数
  const handleChange = useCallback((key: string, value: unknown) => {
    setLocalParams((prev) => ({ ...prev, [key]: value }))
  }, [])

  // 保存参数
  const handleSave = useCallback(async () => {
    setSaving(true)
    setError(null)
    try {
      // 保存参数
      await updateSkillParams(skillId, localParams)

      // 保存内容
      if (activeTab === 'content') {
        setContentSaving(true)
        try {
          // 保存前先创建版本快照
          useFlowStore.getState().saveSkillContentVersion(skillId)
          // 保存到本地 store（确保持久化），内部会尝试同步后端
          useFlowStore.getState().updateSkillContent(skillId, JSON.stringify(skillFiles))
        } catch {
          setError('保存内容失败')
        }
        setContentSaving(false)
      }

      if (!error) onClose()
    } catch (err) {
      setError('保存失败，请重试')
    } finally {
      setSaving(false)
      setContentSaving(false)
    }
  }, [skillId, localParams, skillFiles, activeTab, updateSkillParams, onClose, error])

  // 重置参数为默认值（仅参数 Tab 的重置按钮）
  const handleReset = useCallback(() => {
    const defaults: Record<string, unknown> = {}
    for (const param of paramDefs) {
      defaults[param.key] = param.defaultValue
    }
    setLocalParams(defaults)
  }, [paramDefs])

  // 恢复默认（参数 + 内容全部恢复）
  const handleRestoreDefaults = useCallback(() => {
    // 恢复参数默认值
    const defaults: Record<string, unknown> = {}
    for (const param of paramDefs) {
      defaults[param.key] = param.defaultValue
    }
    setLocalParams(defaults)
    // 恢复内容：从原始文件恢复
    if (originalFiles.size > 0) {
      const restored = skillFiles.map((f) => ({
        ...f,
        content: originalFiles.get(f.path) ?? f.content,
      }))
      setSkillFiles(restored)
    }
    // 移除本地覆盖
    useFlowStore.getState().removeSkillContentOverride(skillId)
    setShowResetConfirm(false)
  }, [paramDefs, originalFiles, skillFiles, skillId])

  // 点击遮罩关闭
  const handleOverlayClick = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onClose()
  }, [onClose])

  // 打开版本历史
  const handleOpenVersionHistory = useCallback(() => {
    const history = useFlowStore.getState().getSkillContentHistory(skillId)
    setVersionHistory(history)
    setShowVersionHistory((prev) => !prev)
  }, [skillId])

  // 恢复到指定版本
  const handleRestoreVersion = useCallback((timestamp: number) => {
    useFlowStore.getState().restoreSkillContentVersion(skillId, timestamp)
    // 重新加载覆盖后的内容
    const override = useFlowStore.getState().getSkillContent(skillId)
    if (override) {
      try {
        const overrideFiles = JSON.parse(override) as SkillFile[]
        setSkillFiles(overrideFiles)
        if (overrideFiles.length > 0) setActiveFilePath(overrideFiles[0]!.path)
      } catch {
        // 忽略解析错误
      }
    }
    setShowVersionHistory(false)
  }, [skillId])

  // Tab 样式
  const tabStyle = (isActive: boolean): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '8px 14px',
    fontSize: 13,
    fontWeight: isActive ? 600 : 400,
    color: isActive ? 'var(--color-accent)' : 'var(--color-text-secondary)',
    background: 'transparent',
    border: 'none',
    borderBottom: isActive ? '2px solid var(--color-accent)' : '2px solid transparent',
    cursor: 'pointer',
    transition: 'all 150ms ease',
  })

  return (
    <div
      onClick={handleOverlayClick}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(0, 0, 0, 0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
      }}
    >
      <div style={{
        width: 680,
        maxHeight: '80vh',
        ...s.panel,
        borderRadius: 12,
        border: '1px solid var(--color-border)',
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 8px 40px rgba(0, 0, 0, 0.4)',
        position: 'relative',
      }}>
        {/* 确认对话框 */}
        {showResetConfirm && (
          <ConfirmDialog
            message="确定要恢复默认设置吗？这将重置所有参数和内容为默认值。"
            onConfirm={handleRestoreDefaults}
            onCancel={() => setShowResetConfirm(false)}
          />
        )}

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
              {skillName} 编辑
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

        {/* Tab 切换 */}
        <div style={{
          display: 'flex',
          borderBottom: '1px solid var(--color-border)',
          flexShrink: 0,
        }}>
          <button
            onClick={() => setActiveTab('params')}
            style={tabStyle(activeTab === 'params')}
          >
            <SlidersHorizontal size={14} />
            参数配置
          </button>
          <button
            onClick={() => setActiveTab('content')}
            style={tabStyle(activeTab === 'content')}
          >
            <FileText size={14} />
            内容编辑
          </button>
        </div>

        {/* 内容区域 */}
        <div style={{
          flex: 1,
          overflowY: 'auto',
          padding: '12px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}>
          {/* 参数配置 Tab */}
          {activeTab === 'params' && (
            <>
              {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                  <span style={{ ...s.textSm, ...s.textTertiary }}>加载参数中...</span>
                </div>
              ) : paramDefs.length === 0 ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                  <span style={{ ...s.textSm, ...s.textTertiary }}>该 Skill 暂无可配置参数</span>
                </div>
              ) : (
                paramDefs.map((param) => (
                  <div key={param.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <label style={{ ...s.textXs, ...s.medium, ...s.text }}>
                        {param.label}
                      </label>
                      {param.type === 'boolean' && (
                        <ToggleControl
                          value={Boolean(localParams[param.key] ?? param.defaultValue)}
                          onChange={(v) => handleChange(param.key, v)}
                        />
                      )}
                    </div>
                    {param.description && (
                      <span style={{ ...s.text2xs, ...s.textTertiary }}>
                        {param.description}
                      </span>
                    )}
                    {param.type !== 'boolean' && (
                      <ParamFieldControl
                        param={param}
                        value={localParams[param.key]}
                        onChange={handleChange}
                      />
                    )}
                  </div>
                ))
              )}
            </>
          )}

          {/* 内容编辑 Tab */}
          {activeTab === 'content' && (
            <>
              {contentLoading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                  <span style={{ ...s.textSm, ...s.textTertiary }}>加载内容中...</span>
                </div>
              ) : skillFiles.length > 0 ? (
                <>
                  {/* Skill 类型显示 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ ...s.textXs, ...s.medium, ...s.textTertiary }}>
                      Skill 类型：
                    </span>
                    <span style={{
                      ...s.textXs,
                      ...s.medium,
                      padding: '2px 8px',
                      borderRadius: 4,
                      background: 'var(--color-surface)',
                      color: skillContentType === 'prompt' ? 'var(--color-accent)' : skillContentType === 'rules' ? 'var(--color-warning)' : 'var(--color-success)',
                    }}>
                      {skillContentType === 'prompt' ? 'Prompt' : skillContentType === 'rules' ? 'Rules' : 'Script'}
                    </span>
                  </div>

                  {/* 内容来源提示 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 6, background: 'var(--color-surface)', fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                    <Info size={12} />
                    {useFlowStore.getState().getSkillContent(skillId)
                      ? '已自定义修改（点击"恢复默认"可还原）'
                      : '默认内容（修改后保存将覆盖原始内容）'}
                  </div>

                  {/* 左右分栏：文件列表 + 编辑区域 */}
                  <div style={{ display: 'flex', flex: 1, minHeight: 300, borderRadius: 6, border: '1px solid var(--color-border)', overflow: 'hidden' }}>
                    {/* 文件列表 */}
                    <div style={{ width: 180, borderRight: '1px solid var(--color-border)', overflowY: 'auto', flexShrink: 0 }}>
                      {skillFiles.map((f) => (
                        <button
                          key={f.path}
                          onClick={() => setActiveFilePath(f.path)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '6px 10px',
                            border: 'none',
                            cursor: 'pointer',
                            fontSize: 12,
                            fontFamily: 'var(--font-sans)',
                            background: activeFilePath === f.path ? 'var(--color-active)' : 'transparent',
                            color: activeFilePath === f.path ? 'var(--color-text)' : 'var(--color-text-secondary)',
                            textAlign: 'left',
                          }}
                        >
                          {f.isMain ? <FileText size={12} /> : <File size={12} />}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {f.path.replace('strategies/', '')}
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* 编辑区域 */}
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, padding: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
                          {activeFilePath}
                        </span>
                        {activeFile?.isMain && (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: 'var(--color-blue)', color: 'var(--color-blue)', opacity: 0.12 }}>
                            主文件
                          </span>
                        )}
                      </div>
                      <textarea
                        value={activeFileContent}
                        onChange={(e) => {
                          // 更新对应文件的内容
                          setSkillFiles((prev) => prev.map((f) =>
                            f.path === activeFilePath ? { ...f, content: e.target.value } : f
                          ))
                        }}
                        style={{
                          width: '100%',
                          flex: 1,
                          padding: '10px 12px',
                          borderRadius: 6,
                          border: '1px solid var(--color-border)',
                          background: 'var(--color-input)',
                          color: 'var(--color-text)',
                          fontSize: 13,
                          lineHeight: 1.6,
                          outline: 'none',
                          resize: 'none',
                          fontFamily: "'Consolas', 'Monaco', 'Courier New', monospace",
                          minHeight: 260,
                        }}
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ padding: '24px 0', textAlign: 'center', ...s.textSm, ...s.textTertiary }}>
                  无法加载 Skill 内容，请确认后端服务已启动。
                </div>
              )}
            </>
          )}

          {/* 错误提示 */}
          {error && (
            <div style={{
              padding: '8px 12px',
              borderRadius: 6,
              background: 'var(--color-danger)15',
              border: '1px solid var(--color-danger)30',
              color: 'var(--color-danger)',
              fontSize: 13,
            }}>
              {error}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '12px 16px',
          borderTop: '1px solid var(--color-border)',
          flexShrink: 0,
          position: 'relative',
        }}>
          {/* 版本历史弹窗 */}
          {showVersionHistory && (
            <div style={{
              position: 'absolute',
              bottom: 60,
              left: 16,
              width: 280,
              maxHeight: 200,
              overflowY: 'auto',
              background: 'var(--color-panel)',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
              padding: 12,
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
              zIndex: 20,
            }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, color: 'var(--color-text)' }}>
                版本历史
              </div>
              {versionHistory.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', textAlign: 'center', padding: '12px 0' }}>
                  暂无保存版本
                </div>
              ) : (
                versionHistory.map((v) => (
                  <button
                    key={v.timestamp}
                    onClick={() => handleRestoreVersion(v.timestamp)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 8px',
                      border: 'none',
                      borderRadius: 4,
                      cursor: 'pointer',
                      fontSize: 12,
                      background: 'transparent',
                      color: 'var(--color-text)',
                      textAlign: 'left',
                    }}
                  >
                    <span>{new Date(v.timestamp).toLocaleString('zh-CN')}</span>
                    <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                      {v.files.length} 个文件
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {/* 左侧：恢复默认 + 版本历史 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              onClick={() => setShowResetConfirm(true)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 14px',
                borderRadius: 6,
                border: '1px solid var(--color-danger)40',
                background: 'transparent',
                color: 'var(--color-danger)',
                fontSize: 13,
                cursor: 'pointer',
                transition: 'all 150ms ease',
              }}
            >
              <ArrowCounterClockwise size={16} />
              恢复默认
            </button>
            {activeTab === 'content' && (
              <button
                onClick={handleOpenVersionHistory}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: '1px solid var(--color-border)',
                  background: 'transparent',
                  color: 'var(--color-text-secondary)',
                  fontSize: 13,
                  cursor: 'pointer',
                  transition: 'all 150ms ease',
                }}
              >
                <ClockCounterClockwise size={16} />
                版本历史
              </button>
            )}
          </div>

          {/* 右侧：重置 + 保存 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {activeTab === 'params' && (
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
                重置参数
              </button>
            )}
            <button
              onClick={handleSave}
              disabled={saving || contentSaving}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 14px',
                borderRadius: 6,
                border: 'none',
                background: (saving || contentSaving) ? 'var(--color-border)' : 'var(--color-accent)',
                color: 'var(--color-text-on-accent)',
                fontSize: 14,
                fontWeight: 600,
                cursor: (saving || contentSaving) ? 'not-allowed' : 'pointer',
                transition: 'all 150ms ease',
              }}
            >
              <FloppyDisk size={16} />
              {(saving || contentSaving) ? '保存中...' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
