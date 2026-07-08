/**
 * 智能体角色管理区域
 *
 * 展示所有已定义的角色列表（卡片形式），支持创建、编辑、删除用户角色。
 * 内置角色只读展示，不可编辑或删除。
 * @module components/settings/AgentSection
 */

import { useState, useEffect, useCallback } from 'react'
import {
  X, Plus, PencilSimple, Trash, ShieldCheck, User,
} from '@phosphor-icons/react'
import { s, API_BASE } from './shared'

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
  color: 'var(--color-blue)',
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

  /* ---- 加载角色列表 ---- */
  const fetchRoles = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/agent-roles`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setRoles(Array.isArray(data) ? data : data.roles ?? [])
    } catch (err: any) {
      setError('加载角色列表失败: ' + (err.message ?? String(err)))
      setRoles([])
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchRoles()
  }, [fetchRoles])

  /* ---- 打开创建表单 ---- */
  const handleOpenCreate = () => {
    setEditingRoleId(null)
    setForm({ ...EMPTY_FORM })
    setFormError(null)
    setShowForm(true)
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
    setShowForm(true)
  }

  /* ---- 保存角色（创建或更新） ---- */
  const handleSave = async () => {
    if (!form.id.trim() || !form.name.trim() || !form.prompt.trim()) {
      setFormError('ID、名称和提示词为必填项')
      return
    }

    setSaving(true)
    setFormError(null)

    try {
      const payload: Record<string, any> = {
        id: form.id.trim(),
        name: form.name.trim(),
        description: form.description.trim(),
        mode: form.mode,
        color: form.color,
        prompt: form.prompt.trim(),
        hidden: false,
        toolPermissions: {},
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
        throw new Error(errBody.error ?? `HTTP ${res.status}`)
      }

      // 刷新列表并关闭表单
      await fetchRoles()
      setShowForm(false)
      setEditingRoleId(null)
      setForm({ ...EMPTY_FORM })
    } catch (err: any) {
      setFormError('保存失败: ' + (err.message ?? String(err)))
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
        throw new Error(errBody.error ?? `HTTP ${res.status}`)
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
      {showForm && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ width: 520, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}>
            {/* 标题 */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>
                {editingRoleId ? '编辑角色' : '创建角色'}
              </div>
              <button onClick={() => setShowForm(false)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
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
                onClick={() => { setShowForm(false); setEditingRoleId(null); setFormError(null) }}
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