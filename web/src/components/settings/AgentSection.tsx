/**
 * 智能体角色管理区域
 *
 * 展示所有已定义的角色列表（卡片形式），支持创建、编辑、删除用户角色。
 * 内置角色只读展示，不可编辑或删除。
 * @module components/settings/AgentSection
 */

import { useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  X, Plus, PencilSimple, Trash, ShieldCheck, User,
} from '@phosphor-icons/react'
import { s, API_BASE, isRateLimitError, isRateLimitStatus, delay } from './shared'
import { useAnimationState, scaleFadeIn, scaleFadeOut, fadeIn, fadeOut, DURATION } from './animation-utils'

/* ---- 角色数据类型 ---- */
interface AgentRoleDefinition {
  id: string
  name: string
  description: string
  mode: 'primary' | 'subagent'
  hidden: boolean
  model?: string
  color: string
  toolPermissions: Record<string, boolean>
  prompt: string
  source: 'builtin' | 'user'
}

/* ---- 预设角色信息 ---- */
interface PresetRoleInfo {
  id: string
  name: string
  description: string
  color: string
  mode?: 'primary' | 'subagent'
  model?: string
  prompt: string
}

/* ---- 创建/编辑表单字段 ---- */
interface RoleFormData {
  id: string
  name: string
  description: string
  mode: 'primary' | 'subagent'
  color: string
  model: string
  prompt: string
}

/** 空表单默认值 */
const EMPTY_FORM: RoleFormData = {
  id: '',
  name: '',
  description: '',
  mode: 'subagent',
  color: '#3B82F6',
  model: '',
  prompt: '',
}

/* ---- 输入框样式 ---- */
const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 12px',
  borderRadius: 6,
  background: 'var(--color-input)',
  border: '1px solid var(--color-border)',
  fontSize: 15,
  color: 'var(--color-text)',
  outline: 'none',
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  ...s.textSm,
  ...s.textTertiary,
  marginBottom: 4,
}

/* ---- 预设角色 Combobox 组件 ---- */

/** Combobox 选项 */
interface ComboboxOption {
  id: string
  name: string
  description: string
  color: string
}

function PresetCombobox({
  options,
  value,
  onChange,
  disabled,
  loading,
  error,
  onRefresh,
}: {
  options: ComboboxOption[]
  value: string
  onChange: (id: string) => void
  disabled?: boolean
  loading?: boolean
  error?: string | null
  onRefresh?: () => void
}) {
  const [query, setQuery] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const [highlightIndex, setHighlightIndex] = useState(-1)
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({})
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // 计算下拉列表位置（Portal 到 document.body，fixed 定位相对于视口）
  useLayoutEffect(() => {
    if (isOpen && inputRef.current) {
      const rect = inputRef.current.getBoundingClientRect()
      setDropdownStyle({
        top: rect.bottom + 4,
        left: rect.left,
        width: rect.width,
      })
    }
  }, [isOpen])

  // 当前选中的选项
  const selectedOption = value && value !== '__custom__'
    ? options.find(o => o.id === value)
    : null

  // 过滤后的选项列表（始终包含「自定义」在首位）
  const filteredOptions = useMemo(() => {
    const customOption: ComboboxOption = { id: '__custom__', name: '自定义', description: '手动填写角色信息', color: '#6B7280' }
    if (!query.trim()) return [customOption, ...options]
    const q = query.toLowerCase()
    const matched = options.filter(o =>
      o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q)
    )
    return [customOption, ...matched]
  }, [options, query])

  // 点击外部关闭（下拉列表使用 fixed 定位，需同时检查 containerRef 和 listRef）
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        containerRef.current && !containerRef.current.contains(target) &&
        listRef.current && !listRef.current.contains(target)
      ) {
        setIsOpen(false)
        setQuery('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // 键盘导航
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        setIsOpen(true)
        e.preventDefault()
      }
      return
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlightIndex(prev => Math.min(prev + 1, filteredOptions.length - 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlightIndex(prev => Math.max(prev - 1, 0))
        break
      case 'Enter':
        e.preventDefault()
        if (highlightIndex >= 0 && highlightIndex < filteredOptions.length) {
          const selected = filteredOptions[highlightIndex]
          if (selected) {
            onChange(selected.id)
            setIsOpen(false)
            setQuery('')
          }
        }
        break
      case 'Escape':
        setIsOpen(false)
        setQuery('')
        break
    }
  }

  // 滚动到高亮项
  useEffect(() => {
    if (highlightIndex >= 0 && listRef.current) {
      const items = listRef.current.children
      if (items[highlightIndex]) {
        items[highlightIndex].scrollIntoView({ block: 'nearest' })
      }
    }
  }, [highlightIndex])

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <div style={{ display: 'flex', gap: 4 }}>
        <input
          ref={inputRef}
          type="text"
          value={isOpen ? query : (selectedOption?.name ?? (value === '__custom__' ? '自定义' : ''))}
          onChange={(e) => {
            setQuery(e.target.value)
            if (!isOpen) setIsOpen(true)
          }}
          onFocus={() => {
            if (!disabled) {
              setIsOpen(true)
              setQuery('')
            }
          }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          placeholder={loading ? '加载预设中...' : '搜索或选择预设角色...'}
          style={{
            ...inputStyle,
            flex: 1,
            cursor: disabled ? 'not-allowed' : 'text',
            opacity: disabled ? 0.6 : 1,
          }}
        />
        {onRefresh && (
          <button
            onClick={onRefresh}
            disabled={loading}
            title="刷新预设列表"
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 32, height: 32, borderRadius: 6, flexShrink: 0,
              border: '1px solid var(--color-border)', cursor: loading ? 'not-allowed' : 'pointer',
              background: 'var(--color-surface)', color: 'var(--color-text-secondary)',
              transition: 'all 150ms ease',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--color-accent)'
              ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-accent)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--color-border)'
              ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-secondary)'
            }}
          >
            ↻
          </button>
        )}
      </div>

      {/* 下拉列表 - 通过 Portal 渲染到 document.body */}
      {isOpen && !disabled && createPortal(
        <div
          ref={listRef}
          style={{
            position: 'fixed',
            top: dropdownStyle.top,
            left: dropdownStyle.left,
            width: dropdownStyle.width,
            zIndex: 9999,
            maxHeight: 240,
            overflowY: 'auto',
            background: 'var(--color-panel)',
            border: '1px solid var(--color-border)',
            borderRadius: 6,
            boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
          }}
        >
          {filteredOptions.length === 0 ? (
            <div style={{ padding: '8px 12px', ...s.textSm, ...s.textTertiary, textAlign: 'center' }}>
              无匹配预设
            </div>
          ) : (
            filteredOptions.map((option, index) => {
              const isSelected = option.id === value
              const isHighlighted = index === highlightIndex
              const isCustom = option.id === '__custom__'

              // 高亮匹配文本
              const renderName = () => {
                if (isCustom || !query.trim()) return option.name
                const q = query.toLowerCase()
                const nameLower = option.name.toLowerCase()
                const matchStart = nameLower.indexOf(q)
                if (matchStart === -1) return option.name
                const before = option.name.slice(0, matchStart)
                const match = option.name.slice(matchStart, matchStart + query.length)
                const after = option.name.slice(matchStart + query.length)
                return (
                  <>
                    {before}
                    <span style={{ background: 'var(--color-accent)40', color: 'var(--color-accent)' }}>{match}</span>
                    {after}
                  </>
                )
              }

              return (
                <div
                  key={option.id}
                  onClick={() => {
                    onChange(option.id)
                    setIsOpen(false)
                    setQuery('')
                  }}
                  onMouseEnter={() => setHighlightIndex(index)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 12px',
                    cursor: 'pointer',
                    background: isHighlighted
                      ? 'var(--color-hover)'
                      : isSelected
                        ? 'var(--color-accent)15'
                        : 'transparent',
                    transition: 'background 100ms ease',
                    borderBottom: '1px solid var(--color-border)',
                  }}
                >
                  {/* 颜色标记 */}
                  {!isCustom && (
                    <span style={{
                      width: 6, height: 6, borderRadius: '50%',
                      background: option.color, flexShrink: 0,
                    }} />
                  )}
                  {/* 名称 */}
                  <span style={{
                    ...s.textSm,
                    ...s.text,
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}>
                    {renderName()}
                  </span>
                  {/* ID（仅非自定义选项显示） */}
                  {!isCustom && (
                    <span style={{
                      ...s.text2xs,
                      ...s.textTertiary,
                      flexShrink: 0,
                    }}>
                      {option.id}
                    </span>
                  )}
                </div>
              )
            })
          )}
          {/* 空数据/错误状态提示 */}
          {options.length === 0 && !loading && (
            <div style={{
              padding: '8px 12px',
              borderTop: '1px solid var(--color-border)',
              ...s.text2xs,
              ...(error ? { color: 'var(--color-danger)' } : s.textTertiary),
            }}>
              {error ?? '暂无预设角色可用'}
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}

/* ---- 组件 ---- */
export function AgentSection() {
  const [roles, setRoles] = useState<AgentRoleDefinition[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  /* 创建/编辑表单状态 */
  const [showForm, setShowForm] = useState(false)
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null)
  const [form, setForm] = useState<RoleFormData>({ ...EMPTY_FORM })
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  /* 预设角色 */
  const [presets, setPresets] = useState<PresetRoleInfo[]>([])
  const [selectedPresetId, setSelectedPresetId] = useState<string>('__custom__')
  const [presetsLoading, setPresetsLoading] = useState(false)
  const [presetsError, setPresetsError] = useState<string | null>(null)

  /* 对话框入场/退场动画 */
  const { isVisible: formVisible, shouldRender: formShouldRender, triggerExit: triggerFormExit, triggerEnter: triggerFormEnter } = useAnimationState(false)

  // 当 showForm 变为 true 时触发入场动画
  useEffect(() => {
    if (showForm) {
      triggerFormEnter()
    }
  }, [showForm, triggerFormEnter])

  /** 关闭表单对话框（先播放退场动画） */
  const handleFormClose = useCallback(() => {
    triggerFormExit()
    setTimeout(() => {
      setShowForm(false)
      setEditingRoleId(null)
      setFormError(null)
      setSelectedPresetId('__custom__')
      setPresetsError(null)
    }, DURATION.fast)
  }, [triggerFormExit])

  /* ---- 加载角色列表 ---- */
  const fetchRoles = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/agent-roles`)
      if (!res.ok) {
        // 429 特殊处理：自动重试一次
        if (isRateLimitStatus(res.status)) {
          await delay(2000)
          const retryRes = await fetch(`${API_BASE}/agent-roles`)
          if (retryRes.ok) {
            const retryData = await retryRes.json()
            setRoles(Array.isArray(retryData) ? retryData : retryData.roles ?? [])
            setLoading(false)
            return
          }
        }
        throw new Error(`HTTP ${res.status}`)
      }
      const data = await res.json()
      setRoles(Array.isArray(data) ? data : data.roles ?? [])
    } catch (err: any) {
      // 将技术性错误消息转换为用户友好的提示
      if (isRateLimitError(err)) {
        setError('加载角色列表过于频繁，请稍后重试')
      } else {
        setError('加载角色列表失败: ' + (err.message ?? String(err)))
      }
      setRoles([])
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchRoles()
  }, [fetchRoles])

  /* ---- 加载预设角色列表 ---- */
  const fetchPresets = useCallback(async () => {
    setPresetsLoading(true)
    setPresetsError(null)
    try {
      const res = await fetch(`${API_BASE}/agent-roles/presets`)
      if (res.ok) {
        const data = await res.json()
        setPresets(Array.isArray(data?.presets) ? data.presets : [])
      } else {
        let errorMsg = '加载预设角色失败'
        try {
          const errBody = await res.json()
          if (errBody?.error) errorMsg = errBody.error
        } catch { /* 响应体非 JSON，使用默认错误信息 */ }
        setPresetsError(errorMsg)
        setPresets([])
      }
    } catch {
      setPresetsError('无法连接服务器，请确认后端服务已启动')
      setPresets([])
    }
    setPresetsLoading(false)
  }, [])

  /* ---- 打开创建表单 ---- */
  const handleOpenCreate = () => {
    setEditingRoleId(null)
    setForm({ ...EMPTY_FORM })
    setFormError(null)
    setSelectedPresetId('__custom__')
    setPresetsError(null)
    setShowForm(true)
    fetchPresets()
  }

  /* ---- 打开编辑表单 ---- */
  const handleOpenEdit = (role: AgentRoleDefinition) => {
    setEditingRoleId(role.id)
    setForm({
      id: role.id,
      name: role.name,
      description: role.description,
      mode: role.mode,
      color: role.color,
      model: role.model ?? '',
      prompt: role.prompt,
    })
    setFormError(null)
    setSelectedPresetId('__custom__')
    setShowForm(true)
  }

  /* ---- 检测表单是否有用户输入 ---- */
  const isFormDirty = useCallback((): boolean => {
    return form.id.trim() !== '' || form.name.trim() !== '' || form.description.trim() !== '' || form.prompt.trim() !== ''
  }, [form])

  /* ---- 处理预设角色选择 ---- */
  const handlePresetSelect = useCallback((presetId: string) => {
    // 如果表单已有内容且不是选择「自定义」，弹出确认
    if (presetId !== '__custom__' && isFormDirty() && selectedPresetId !== presetId) {
      if (!confirm('选择预设角色将覆盖当前表单内容，是否继续？')) {
        return
      }
    }

    setSelectedPresetId(presetId)

    if (presetId === '__custom__') {
      setForm({ ...EMPTY_FORM })
      return
    }

    const preset = presets.find(p => p.id === presetId)
    if (preset) {
      setForm({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        mode: preset.mode ?? 'subagent',
        color: preset.color,
        model: preset.model ?? '',
        prompt: preset.prompt,
      })
    }
  }, [presets, isFormDirty, selectedPresetId])

  /* ---- 保存角色（创建或更新） ---- */
  const handleSave = async () => {
    if (!form.id.trim() || !form.name.trim() || !form.prompt.trim()) {
      setFormError('ID、名称和提示词为必填项')
      return
    }

    // 校验 ID 格式（kebab-case）
    if (!/^[a-z][a-z0-9-]*$/.test(form.id.trim())) {
      setFormError('角色 ID 必须为 kebab-case 格式（小写字母开头，仅含小写字母、数字和连字符）')
      return
    }

    setSaving(true)
    setFormError(null)

    const doSave = async (): Promise<boolean> => {
      try {
        const payload: Record<string, any> = {
          id: form.id.trim(),
          name: form.name.trim(),
          description: form.description.trim(),
          mode: form.mode,
          color: form.color,
          prompt: form.prompt.trim(),
          hidden: false,
          toolPermissions: { '*': true },
        }
        if (form.model.trim()) payload.model = form.model.trim()

        let res: Response
        if (editingRoleId) {
          // 更新已有角色
          res = await fetch(`${API_BASE}/agent-roles/${encodeURIComponent(editingRoleId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        } else {
          // 创建新角色
          res = await fetch(`${API_BASE}/agent-roles`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        }

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}))
          // 429 特殊处理：自动重试一次
          if (isRateLimitStatus(res.status)) {
            await delay(3000)
            const retryRes = editingRoleId
              ? await fetch(`${API_BASE}/agent-roles/${encodeURIComponent(editingRoleId)}`, {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                })
              : await fetch(`${API_BASE}/agent-roles`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                })
            if (retryRes.ok) return true
            const retryErrBody = await retryRes.json().catch(() => ({}))
            throw new Error(retryErrBody.message ?? retryErrBody.error ?? `HTTP ${retryRes.status}`)
          }
          throw new Error(errBody.message ?? errBody.error ?? `HTTP ${res.status}`)
        }

        return true
      } catch (err: any) {
        // 将技术性错误消息转换为用户友好的提示
        if (isRateLimitError(err)) {
          setFormError('操作过于频繁，请等待几秒后重试')
        } else {
          setFormError('保存失败: ' + (err.message ?? String(err)))
        }
        return false
      }
    }

    const success = await doSave()
    if (success) {
      // 刷新列表并关闭表单
      await fetchRoles()
      handleFormClose()
    }
    setSaving(false)
  }

  /* ---- 删除角色 ---- */
  const handleDelete = async (role: AgentRoleDefinition) => {
    if (role.source === 'builtin') return
    if (!confirm(`确定删除角色「${role.name}」？`)) return

    try {
      const res = await fetch(`${API_BASE}/agent-roles/${encodeURIComponent(role.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}))
        throw new Error(errBody.message ?? errBody.error ?? `HTTP ${res.status}`)
      }
      await fetchRoles()
    } catch (err: any) {
      setError('删除失败: ' + (err.message ?? String(err)))
    }
  }

  /* ---- 分组：内置 / 用户 ---- */
  const builtinRoles = roles.filter((r) => r.source === 'builtin')
  const userRoles = roles.filter((r) => r.source === 'user')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 32 }}>
        {/* 标题 + 添加按钮 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>智能体角色</div>
          <button
            onClick={handleOpenCreate}
            style={{
              display: 'flex', alignItems: 'center', gap: 4,
              padding: '4px 10px', borderRadius: 6,
              fontSize: 15, border: 'none', cursor: 'pointer',
              background: 'var(--color-accent)', color: 'var(--color-text-on-accent)',
            }}
          >
            <Plus size={16} />
            添加角色
          </button>
        </div>

        {/* 错误提示 */}
        {error && (
          <div style={{
            padding: '8px 12px', borderRadius: 6, fontSize: 13,
            color: 'var(--color-danger)', background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.2)',
          }}>
            {error}
          </div>
        )}

        {/* 加载状态 */}
        {loading && (
          <div style={{ ...s.textSm, ...s.textTertiary, textAlign: 'center', padding: '24px 0' }}>
            加载中...
          </div>
        )}

        {!loading && (
          <>
            {/* ---- 内置角色 ---- */}
            {builtinRoles.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={16} style={{ color: 'var(--color-text-tertiary)' }} />
                  <span style={{ ...s.textSm, ...s.medium, ...s.textTertiary }}>内置角色</span>
                  <span style={{ ...s.text2xs, ...s.textTertiary }}>({builtinRoles.length})</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {builtinRoles.map((role) => (
                    <RoleCard key={role.id} role={role} onEdit={undefined} onDelete={undefined} />
                  ))}
                </div>
              </div>
            )}

            {/* 分隔线 */}
            {builtinRoles.length > 0 && userRoles.length > 0 && (
              <div style={{ height: 1, background: 'var(--color-border)' }} />
            )}

            {/* ---- 用户角色 ---- */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <User size={16} style={{ color: 'var(--color-text-tertiary)' }} />
                <span style={{ ...s.textSm, ...s.medium, ...s.textTertiary }}>用户角色</span>
                <span style={{ ...s.text2xs, ...s.textTertiary }}>({userRoles.length})</span>
              </div>
              {userRoles.length === 0 ? (
                <div style={{ ...s.textSm, ...s.textTertiary, padding: '16px 0', textAlign: 'center' }}>
                  暂无自定义角色，点击上方「添加角色」创建
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {userRoles.map((role) => (
                    <RoleCard
                      key={role.id}
                      role={role}
                      onEdit={() => handleOpenEdit(role)}
                      onDelete={() => handleDelete(role)}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* 空状态 */}
            {roles.length === 0 && (
              <div style={{ ...s.textSm, ...s.textTertiary, padding: '24px 0', textAlign: 'center' }}>
                暂无角色数据，请确认后端服务已启动
              </div>
            )}
          </>
        )}
      </div>

      {/* ---- 创建/编辑角色对话框 ---- */}
      {formShouldRender && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', ...(formVisible ? fadeIn : fadeOut) }}>
          <div style={{ width: 520, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', ...(formVisible ? scaleFadeIn : scaleFadeOut) }}>
            {/* 标题 */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>
                {editingRoleId ? '编辑角色' : '创建角色'}
              </div>
              <button onClick={handleFormClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>

            {/* 表单错误 */}
            {formError && (
              <div style={{
                padding: '6px 12px', borderRadius: 6, fontSize: 13,
                color: 'var(--color-danger)', background: 'rgba(239, 68, 68, 0.1)',
              }}>
                {formError}
              </div>
            )}

            {/* 预设角色选择 */}
            <div>
              <label style={labelStyle}>预设角色</label>
              <PresetCombobox
                options={presets.map(p => ({ id: p.id, name: p.name, description: p.description, color: p.color }))}
                value={selectedPresetId}
                onChange={handlePresetSelect}
                disabled={!!editingRoleId}
                loading={presetsLoading}
                error={presetsError}
                onRefresh={fetchPresets}
              />
            </div>

            {/* ID */}
            <div>
              <label style={labelStyle}>角色 ID</label>
              <input
                type="text"
                value={form.id}
                onChange={(e) => setForm({ ...form, id: e.target.value })}
                placeholder="kebab-case，如 triage"
                disabled={!!editingRoleId}
                style={{
                  ...inputStyle,
                  opacity: editingRoleId ? 0.6 : 1,
                  cursor: editingRoleId ? 'not-allowed' : 'text',
                }}
              />
            </div>

            {/* 名称 */}
            <div>
              <label style={labelStyle}>显示名称</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="角色显示名称"
                style={inputStyle}
              />
            </div>

            {/* 描述 */}
            <div>
              <label style={labelStyle}>角色描述</label>
              <input
                type="text"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="简要描述角色用途"
                style={inputStyle}
              />
            </div>

            {/* 模式 */}
            <div>
              <label style={labelStyle}>角色模式</label>
              <select
                value={form.mode}
                onChange={(e) => setForm({ ...form, mode: e.target.value as 'primary' | 'subagent' })}
                style={{ ...inputStyle, cursor: 'pointer' }}
              >
                <option value="primary">Primary（主智能体）</option>
                <option value="subagent">Subagent（子智能体）</option>
              </select>
            </div>

            {/* 颜色 + 模型 */}
            <div style={{ display: 'flex', gap: 12 }}>
              <div style={{ flex: 1 }}>
                <label style={labelStyle}>颜色</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="color"
                    value={form.color}
                    onChange={(e) => setForm({ ...form, color: e.target.value })}
                    style={{ width: 36, height: 32, padding: 2, border: '1px solid var(--color-border)', borderRadius: 4, background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    type="text"
                    value={form.color}
                    onChange={(e) => setForm({ ...form, color: e.target.value })}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                </div>
              </div>
              <div style={{ flex: 1 }}>
                <label style={labelStyle}>模型（可选）</label>
                <input
                  type="text"
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder="如 deepseek-chat"
                  style={inputStyle}
                />
              </div>
            </div>

            {/* 提示词 */}
            <div>
              <label style={labelStyle}>角色提示词</label>
              <textarea
                value={form.prompt}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                placeholder="定义角色的行为和指令..."
                rows={6}
                style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
              />
            </div>

            {/* 按钮 */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
              <button
                onClick={handleFormClose}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}
              >
                取消
              </button>
              <button
                onClick={handleSave}
                disabled={saving || !form.id.trim() || !form.name.trim() || !form.prompt.trim()}
                style={{
                  padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer',
                  background: 'var(--color-accent)', color: 'var(--color-text-on-accent)',
                  opacity: saving || !form.id.trim() || !form.name.trim() || !form.prompt.trim() ? 0.4 : 1,
                }}
              >
                {saving ? '保存中...' : editingRoleId ? '更新' : '创建'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ---- 角色卡片子组件 ---- */
function RoleCard({
  role,
  onEdit,
  onDelete,
}: {
  role: AgentRoleDefinition
  onEdit?: () => void
  onDelete?: () => void
}) {
  const isBuiltin = role.source === 'builtin'

  return (
    <div
      style={{
        padding: '14px 16px',
        borderRadius: 8,
        border: `1px solid ${role.color}30`,
        background: `${role.color}08`,
        transition: 'all 150ms ease',
      }}
    >
      {/* 头部：名称 + 标签 + 操作 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        {/* 颜色标记 */}
        <span style={{
          width: 8, height: 8, borderRadius: '50%',
          background: role.color, flexShrink: 0,
        }} />
        {/* 名称 */}
        <span style={{ ...s.textSm, ...s.semibold, ...s.text, flex: 1 }}>
          {role.name}
        </span>
        {/* 模式标签 */}
        <span style={{
          ...s.text2xs,
          padding: '2px 6px', borderRadius: 4,
          background: role.mode === 'primary' ? 'rgba(59, 130, 246, 0.1)' : 'rgba(34, 197, 94, 0.1)',
          color: role.mode === 'primary' ? 'var(--color-accent)' : 'var(--color-success)',
        }}>
          {role.mode === 'primary' ? 'Primary' : 'Subagent'}
        </span>
        {/* 来源角标 */}
        <span style={{
          ...s.text2xs,
          padding: '2px 6px', borderRadius: 4,
          background: isBuiltin ? 'rgba(139, 92, 246, 0.1)' : 'rgba(234, 179, 8, 0.1)',
          color: isBuiltin ? 'var(--color-purple)' : 'var(--color-warning)',
        }}>
          {isBuiltin ? '内置' : '用户'}
        </span>
        {/* 操作按钮 */}
        {onEdit && (
          <button
            onClick={onEdit}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 28, height: 28, borderRadius: 6,
              border: '1px solid var(--color-border)', cursor: 'pointer',
              background: 'var(--color-surface)', color: 'var(--color-text-secondary)',
              transition: 'all 150ms ease', flexShrink: 0,
            }}
          >
            <PencilSimple size={14} />
          </button>
        )}
        {onDelete && (
          <button
            onClick={onDelete}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 28, height: 28, borderRadius: 6,
              border: '1px solid var(--color-border)', cursor: 'pointer',
              background: 'var(--color-surface)', color: 'var(--color-danger)',
              transition: 'all 150ms ease', flexShrink: 0,
            }}
          >
            <Trash size={14} />
          </button>
        )}
      </div>

      {/* 描述 */}
      <div style={{ ...s.textXs, color: 'var(--color-text-secondary)', marginBottom: 8, lineHeight: 1.5 }}>
        {role.description || '无描述'}
      </div>

      {/* 底部信息 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
          ID: {role.id}
        </span>
        {role.model && (
          <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
            模型: {role.model}
          </span>
        )}
        {role.hidden && (
          <span style={{ fontSize: 11, color: 'var(--color-warning)' }}>
            已隐藏
          </span>
        )}
      </div>
    </div>
  )
}