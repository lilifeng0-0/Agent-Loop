/**
 * 用户技能管理区域
 *
 * 以 Tab 布局展示"内置 Skill"和"用户 Skill"两个标签页。
 * 内置 Skill 展示从 API 获取的列表，用户 Skill 支持从 URL 安装、
 * 本地上传、编辑和删除。
 *
 * @module components/settings/SkillSection
 */

import { useState, useEffect, useCallback } from 'react'
import {
  DownloadSimple, ShieldCheck, Sparkle, CheckCircle, Warning, X,
  CloudArrowUp, PencilSimple, Trash,
} from '@phosphor-icons/react'
import { s, API_BASE, safeManagementFetch } from './shared'
import { slideInDown, useStaggerAnimation, transitions } from './animation-utils'
import { SkillUploadDialog } from '../SkillUploadDialog'
import { SkillContentEditor } from '../SkillContentEditor'
import { useSkillRegistryStore } from '../../store/useSkillRegistryStore'
import { Toggle } from './Toggle'

/* ---- Skill 数据类型 ---- */
interface SkillItem {
  id: string
  description: string
  version?: string
  source: 'builtin' | 'user' | 'mcp'
  disabled?: boolean
  label?: string
  type?: 'prompt' | 'rules' | 'script'
  category?: string
  phase?: string
  subType?: string
  icon?: string
  mcpServerName?: string
}

/* ---- API 响应类型（与后端 SkillListItemResponse 对齐） ---- */
interface SkillListItemResponse {
  id: string
  version: number
  type: 'prompt' | 'rules' | 'script'
  label: string
  description: string
  category: 'strategy' | 'function' | 'entry' | 'exit'
  source: 'builtin' | 'user' | 'mcp'
  phase: string
  orderInPhase: number
  subType: string
  disabled: boolean
  icon?: string
  mcpServerName?: string
}

/** 加载失败类型 — 区分"无数据"和"加载失败" */
type LoadErrorType = 'network' | 'rateLimit' | 'server' | 'parse' | null

/* ---- 安装结果类型 ---- */
interface InstallResult {
  success: boolean
  message: string
}

/* ---- Tab 类型 ---- */
type TabId = 'builtin' | 'user'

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

/* ---- 组件 ---- */
export function SkillSection() {
  const [userSkills, setUserSkills] = useState<SkillItem[]>([])
  const [builtinSkills, setBuiltinSkills] = useState<SkillItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [errorType, setErrorType] = useState<LoadErrorType>(null)

  /* 列表项交错动画 */
  const getBuiltinSkillStyle = useStaggerAnimation(builtinSkills.length)
  const getUserSkillStyle = useStaggerAnimation(userSkills.length)

  /* Tab 状态 */
  const [activeTab, setActiveTab] = useState<TabId>('builtin')

  /* 从 URL 安装状态 */
  const [installUrl, setInstallUrl] = useState('')
  const [installing, setInstalling] = useState(false)
  const [installResult, setInstallResult] = useState<InstallResult | null>(null)

  /* 上传/编辑状态 */
  const [showUploadDialog, setShowUploadDialog] = useState(false)
  const [editingSkill, setEditingSkill] = useState<{ id: string; name: string; content: string } | null>(null)
  const [editingLoading, setEditingLoading] = useState(false)
  const [editingError, setEditingError] = useState<string | null>(null)

  /* Store 方法 */
  const removeUserSkill = useSkillRegistryStore((s) => s.removeUserSkill)
  const getUserSkillContent = useSkillRegistryStore((s) => s.getUserSkillContent)
  const updateUserSkillContent = useSkillRegistryStore((s) => s.updateUserSkillContent)

  /* ---- 加载 Skill 列表 ---- */

  /**
   * 将后端 SkillListItemResponse 映射为前端 SkillItem
   *
   * 类型安全转换：后端 version 为 number，前端为 string?
   */
  const mapToSkillItem = (item: SkillListItemResponse): SkillItem => ({
    id: item.id,
    description: item.description,
    version: item.version != null ? String(item.version) : undefined,
    source: item.source,
    disabled: item.disabled,
    label: item.label,
    type: item.type,
    category: item.category,
    phase: item.phase,
    subType: item.subType,
    icon: item.icon,
    mcpServerName: item.mcpServerName,
  })

  /**
   * 安全解析 API 响应
   *
   * 兼容两种格式：
   * 1. 直接数组 [{ id, ... }, ...]
   * 2. 对象包装 { skills: [{ id, ... }, ...] }
   *
   * 同时进行类型安全的字段映射
   */
  const parseSkillResponse = (data: unknown): SkillItem[] => {
    let items: SkillListItemResponse[]
    if (Array.isArray(data)) {
      items = data as SkillListItemResponse[]
    } else if (data && typeof data === 'object' && 'skills' in data) {
      const skillsArr = (data as { skills: unknown }).skills
      items = Array.isArray(skillsArr) ? skillsArr as SkillListItemResponse[] : []
    } else {
      items = []
    }
    return items.map(mapToSkillItem)
  }

  const fetchSkills = useCallback(async () => {
    setLoading(true)
    setError(null)
    setErrorType(null)
    try {
      const [userResult, allResult] = await Promise.all([
        safeManagementFetch<SkillListItemResponse[]>(`${API_BASE}/skills?source=user`),
        safeManagementFetch<SkillListItemResponse[]>(`${API_BASE}/skills`),
      ])

      // 检查是否有失败
      if (!userResult.ok || !allResult.ok) {
        const failed = !userResult.ok ? userResult : allResult
        if (failed.status === 429) {
          setError('请求过于频繁，请稍后重试')
          setErrorType('rateLimit')
        } else if (failed.status === 0) {
          // status === 0 表示网络异常（fetch 本身抛出错误）
          setError('无法连接到服务器，请确认后端服务已启动')
          setErrorType('network')
        } else {
          setError(failed.error ?? `加载 Skill 列表失败 (HTTP ${failed.status})`)
          setErrorType('server')
        }
        setUserSkills([])
        setBuiltinSkills([])
        setLoading(false)
        return
      }

      const userList: SkillItem[] = parseSkillResponse(userResult.data)
      const allList: SkillItem[] = parseSkillResponse(allResult.data)

      setUserSkills(userList)

      // 内置 = 全部 - 用户
      const userIds = new Set(userList.map((s: SkillItem) => s.id))
      setBuiltinSkills(allList.filter((s: SkillItem) => !userIds.has(s.id)))
    } catch (err: any) {
      setError('加载 Skill 列表失败: ' + (err.message ?? String(err)))
      setErrorType('network')
      setUserSkills([])
      setBuiltinSkills([])
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchSkills()
  }, [fetchSkills])

  /* ---- 从 URL 安装 Skill ---- */
  const handleInstall = async () => {
    if (!installUrl.trim()) return

    setInstalling(true)
    setInstallResult(null)

    try {
      const res = await fetch(`${API_BASE}/skills/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: installUrl.trim() }),
      })

      if (res.status === 404) {
        setInstallResult({
          success: false,
          message: '安装端点尚未就绪（后端任务 4 未完成），请稍后再试',
        })
      } else if (!res.ok) {
        const errBody = await res.json().catch(() => ({}))
        setInstallResult({
          success: false,
          message: errBody.error ?? `安装失败 (HTTP ${res.status})`,
        })
      } else {
        const data = await res.json()
        setInstallResult({
          success: true,
          message: data.message ?? `Skill「${data.id ?? '未知'}」安装成功`,
        })
        // 刷新列表
        await fetchSkills()
        setInstallUrl('')
      }
    } catch (err: any) {
      setInstallResult({
        success: false,
        message: '安装失败: ' + (err.message ?? String(err)),
      })
    }

    setInstalling(false)
  }

  /* ---- 处理上传 Skill ---- */
  const handleUploadSkill = async (skillData: { id: string; label: string; description: string; content: string; fileName: string }) => {
    // 先注册到前端 store（保持即时响应）
    useSkillRegistryStore.getState().registerSkill({
      manifest: {
        id: skillData.id,
        version: 1,
        type: 'prompt',
        label: skillData.label,
        description: skillData.description,
        category: 'strategy',
      },
      source: 'user',
      disabled: false,
    })
    useSkillRegistryStore.getState().updateUserSkillContent(skillData.id, skillData.content)

    // 持久化到后端
    try {
      const res = await fetch(`${API_BASE}/skills/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: skillData.id,
          label: skillData.label,
          description: skillData.description,
          content: skillData.content,
        }),
      })

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}))
        console.warn('[SkillSection] 上传 Skill 到后端失败:', (errBody as Record<string, string>).error ?? `HTTP ${res.status}`)
      }
    } catch (err) {
      console.warn('[SkillSection] 上传 Skill 到后端失败:', err)
    }

    setShowUploadDialog(false)
  }

  /* ---- 处理编辑保存 ---- */
  const handleEditSave = async (content: string) => {
    if (editingSkill) {
      updateUserSkillContent(editingSkill.id, content)
      try {
        await fetch(`${API_BASE}/skills/${encodeURIComponent(editingSkill.id)}/content`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: 'SKILL.md', content }),
        })
      } catch (err) {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[SkillSection] 保存 Skill 内容到后端失败:', err)
      }
      setEditingSkill(null)
    }
  }

  /* ---- 处理删除用户 Skill ---- */
  const handleDeleteUserSkill = async (id: string) => {
    if (window.confirm(`确定要删除用户 Skill「${id}」吗？`)) {
      removeUserSkill(id)
      try {
        await fetch(`${API_BASE}/skills/${encodeURIComponent(id)}`, { method: 'DELETE' })
      } catch (err) {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[SkillSection] 删除用户 Skill 失败:', err)
      }
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 标题 — 固定在顶部，不在滚动区域内 */}
      <div style={{ padding: '24px 24px 0', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>技能管理</div>
          <div style={{ ...s.textSm, ...s.textTertiary }}>
            管理已安装的 Skill，或上传新 Skill。
          </div>
        </div>

        {/* 错误提示 — 区分"加载失败"和"无数据" */}
        {error && (
          <div style={{
            padding: '10px 12px', borderRadius: 6, fontSize: 13,
            color: 'var(--color-danger)', background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.2)',
            display: 'flex', alignItems: 'center', gap: 8,
            ...slideInDown,
          }}>
            <Warning size={14} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1 }}>
              {errorType === 'rateLimit'
                ? '请求过于频繁，请稍后重试'
                : errorType === 'network'
                ? '无法连接到服务器，请确认后端服务已启动'
                : error}
            </span>
            <button
              onClick={() => fetchSkills()}
              style={{
                padding: '2px 10px', borderRadius: 4, fontSize: 12,
                border: '1px solid rgba(239, 68, 68, 0.3)',
                background: 'rgba(239, 68, 68, 0.1)',
                color: 'var(--color-danger)', cursor: 'pointer',
                fontFamily: 'var(--font-sans)',
                whiteSpace: 'nowrap', flexShrink: 0,
              }}
            >
              重试
            </button>
          </div>
        )}
      </div>

      {/* Tab 栏 — 固定在顶部，使用硬编码颜色确保可见 */}
      <div style={{
        display: 'flex',
        borderRadius: 8,
        overflow: 'hidden',
        border: '1px solid var(--color-border-tab)',
        background: 'var(--color-surface)',
        margin: '12px 24px 0',
        flexShrink: 0,
      }}>
        <button
          onClick={() => setActiveTab('builtin')}
          style={{
            flex: 1,
            padding: '10px 0',
            background: activeTab === 'builtin' ? 'var(--color-tab-active)' : 'var(--color-tab-inactive)',
            color: activeTab === 'builtin' ? 'var(--color-text-on-accent)' : 'var(--color-text-secondary)',
            border: 'none',
            borderRight: '1px solid var(--color-border-tab)',
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: activeTab === 'builtin' ? 600 : 400,
            fontFamily: 'var(--font-sans)',
            transition: transitions.fast,
          }}
        >
          内置 Skill
        </button>
        <button
          onClick={() => setActiveTab('user')}
          style={{
            flex: 1,
            padding: '10px 0',
            background: activeTab === 'user' ? 'var(--color-tab-active)' : 'var(--color-tab-inactive)',
            color: activeTab === 'user' ? 'var(--color-text-on-accent)' : 'var(--color-text-secondary)',
            border: 'none',
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: activeTab === 'user' ? 600 : 400,
            fontFamily: 'var(--font-sans)',
            transition: transitions.fast,
          }}
        >
          用户 Skill
        </button>
      </div>

      {/* 内容区域 — 只有内容在滚动区域内 */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px 24px', display: 'flex', flexDirection: 'column', gap: 32 }}>
        {/* 加载状态 */}
        {loading && (
          <div style={{ ...s.textSm, ...s.textTertiary, textAlign: 'center', padding: '24px 0' }}>
            加载中...
          </div>
        )}

        {!loading && (
          <>
            {/* ===== 内置 Skill Tab ===== */}
            {activeTab === 'builtin' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={16} style={{ color: 'var(--color-text-tertiary)' }} />
                  <span style={{ ...s.textSm, ...s.medium, ...s.textTertiary }}>内置 Skill</span>
                  <span style={{ ...s.text2xs, ...s.textTertiary }}>({builtinSkills.length})</span>
                </div>

                {builtinSkills.length === 0 ? (
                  <div style={{ ...s.textSm, ...s.textTertiary, padding: '24px 0', textAlign: 'center' }}>
                    {error
                       ? 'Skill 列表加载失败，请尝试上方重试按钮'
                       : '未找到已注册的 Skill。请确认 skills/ 目录存在且包含有效的 SKILL.md 文件'}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {builtinSkills.map((skill, index) => (
                      <div key={skill.id} style={getBuiltinSkillStyle(index)}>
                        <SkillCard skill={skill} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ===== 用户 Skill Tab ===== */}
            {activeTab === 'user' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                {/* 从 URL 安装 */}
                <div style={{
                  padding: '16px',
                  borderRadius: 8,
                  border: '1px solid var(--color-border)',
                  ...s.surface,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 12 }}>
                    <DownloadSimple size={18} style={{ color: 'var(--color-accent)' }} />
                    <span style={{ ...s.textSm, ...s.semibold, ...s.text }}>从 URL 安装 Skill</span>
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="text"
                      value={installUrl}
                      onChange={(e) => setInstallUrl(e.target.value)}
                      placeholder="https://github.com/user/skill-repo"
                      style={{ ...inputStyle, flex: 1 }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && installUrl.trim() && !installing) {
                          handleInstall()
                        }
                      }}
                    />
                    <button
                      onClick={handleInstall}
                      disabled={!installUrl.trim() || installing}
                      style={{
                        padding: '6px 16px', borderRadius: 6, fontSize: 15,
                        border: 'none', cursor: 'pointer',
                        background: 'var(--color-accent)', color: 'var(--color-text-on-accent)',
                        opacity: !installUrl.trim() || installing ? 0.4 : 1,
                        whiteSpace: 'nowrap', flexShrink: 0,
                      }}
                    >
                      {installing ? '安装中...' : '安装'}
                    </button>
                  </div>

                  {/* 安装结果 */}
                  {installResult && (
                    <div style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      marginTop: 10, padding: '8px 10px', borderRadius: 6,
                      background: installResult.success
                        ? 'rgba(34, 197, 94, 0.1)'
                        : 'rgba(239, 68, 68, 0.1)',
                      border: `1px solid ${
                        installResult.success
                          ? 'rgba(34, 197, 94, 0.2)'
                          : 'rgba(239, 68, 68, 0.2)'
                      }`,
                      ...slideInDown,
                    }}>
                      {installResult.success
                        ? <CheckCircle size={14} style={{ color: 'var(--color-success)', flexShrink: 0 }} />
                        : <Warning size={14} style={{ color: 'var(--color-danger)', flexShrink: 0 }} />
                      }
                      <span style={{
                        ...s.textXs,
                        color: installResult.success ? 'var(--color-success)' : 'var(--color-danger)',
                        flex: 1,
                      }}>
                        {installResult.message}
                      </span>
                      <button
                        onClick={() => setInstallResult(null)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          padding: 0, border: 'none', background: 'transparent',
                          color: installResult.success ? 'var(--color-success)' : 'var(--color-danger)',
                          cursor: 'pointer', flexShrink: 0,
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}
                </div>

                {/* 本地上传按钮 */}
                <div>
                  <button
                    onClick={() => setShowUploadDialog(true)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '10px 16px',
                      background: 'var(--color-surface)',
                      border: '1px dashed var(--color-border)',
                      borderRadius: 8,
                      color: 'var(--color-text-secondary)',
                      fontSize: 14,
                      cursor: 'pointer',
                      fontFamily: 'var(--font-sans)',
                      width: '100%',
                      justifyContent: 'center',
                      transition: transitions.fast,
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.background = 'var(--color-active)'
                      e.currentTarget.style.borderColor = 'var(--color-accent)'
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = 'var(--color-surface)'
                      e.currentTarget.style.borderColor = 'var(--color-border)'
                    }}
                  >
                    <CloudArrowUp size={18} style={{ color: 'var(--color-accent)' }} />
                    本地上传
                  </button>
                </div>

                {/* 分隔线 */}
                <div style={{ height: 1, background: 'var(--color-border)' }} />

                {/* 用户 Skill 列表 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Sparkle size={16} style={{ color: 'var(--color-accent)' }} />
                    <span style={{ ...s.textSm, ...s.medium, ...s.textTertiary }}>已安装的 Skill</span>
                    <span style={{ ...s.text2xs, ...s.textTertiary }}>({userSkills.length})</span>
                  </div>

                  {userSkills.length === 0 ? (
                    <div style={{ ...s.textSm, ...s.textTertiary, padding: '16px 0', textAlign: 'center' }}>
                      暂无用户自定义 Skill。可通过 URL 安装或本地上传添加
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {userSkills.map((skill, index) => (
                         <div key={skill.id} style={getUserSkillStyle(index)}>
                           <UserSkillCard
                            key={skill.id}
                            skill={skill}
                            editingLoading={editingLoading}
                            onEdit={async () => {
                            // 快速路径：从 store 读取
                            const cached = getUserSkillContent(skill.id)
                            if (cached !== undefined) {
                              setEditingSkill({ id: skill.id, name: skill.id, content: cached })
                              return
                            }

                            // 慢路径：从 API 异步获取
                            setEditingLoading(true)
                            setEditingError(null)
                            try {
                              const res = await fetch(`${API_BASE}/skills/${encodeURIComponent(skill.id)}/content`)
                              if (res.ok) {
                                const data = await res.json() as {
                                  type?: string
                                  source?: string
                                  files?: { path: string; content: string; isMain: boolean }[]
                                }
                                // 提取主文件（SKILL.md）内容
                                let content = ''
                                if (data.files && data.files.length > 0) {
                                  const mainFile = data.files.find((f) => f.isMain) ?? data.files[0]
                                  content = mainFile?.content ?? ''
                                }
                                // 缓存到 store
                                updateUserSkillContent(skill.id, content)
                                setEditingSkill({ id: skill.id, name: skill.id, content })
                              } else {
                                // API 返回错误，仍打开编辑器但内容为空
                                setEditingSkill({ id: skill.id, name: skill.id, content: '' })
                                setEditingError(`获取技能内容失败 (HTTP ${res.status})`)
                              }
                            } catch (err: any) {
                              // 网络异常，仍打开编辑器但内容为空
                              setEditingSkill({ id: skill.id, name: skill.id, content: '' })
                              setEditingError('获取技能内容失败: ' + (err.message ?? String(err)))
                            }
                            setEditingLoading(false)
                          }}
                           onDelete={() => handleDeleteUserSkill(skill.id)}
                            onToggle={(enabled) => {
                               useSkillRegistryStore.getState().toggleSkill(skill.id, enabled)
                               // 同步更新本地 userSkills 状态，确保 Toggle 视觉即时响应
                               setUserSkills(prev => prev.map(s =>
                                 s.id === skill.id ? { ...s, disabled: !enabled } : s
                               ))
                            }}
                          />
                         </div>
                       ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* 上传对话框 */}
      {showUploadDialog && (
        <SkillUploadDialog
          onClose={() => setShowUploadDialog(false)}
          onUpload={handleUploadSkill}
        />
      )}

      {/* 编辑加载状态 */}
      {editingLoading && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.3)',
        }}>
          <div style={{
            padding: '16px 24px', borderRadius: 8,
            background: 'var(--color-panel)', color: 'var(--color-text)',
            fontSize: 14, fontFamily: 'var(--font-sans)',
          }}>
            加载技能内容中...
          </div>
        </div>
      )}

      {/* 编辑错误提示 */}
      {editingError && (
        <div style={{
          position: 'fixed', bottom: 20, right: 20, zIndex: 9999,
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '10px 14px', borderRadius: 8,
          background: 'rgba(239, 68, 68, 0.1)',
          border: '1px solid rgba(239, 68, 68, 0.2)',
          color: 'var(--color-danger)', fontSize: 13,
          fontFamily: 'var(--font-sans)',
        }}>
          <Warning size={14} style={{ flexShrink: 0 }} />
          <span>{editingError}</span>
          <button
            onClick={() => setEditingError(null)}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: 0, border: 'none', background: 'transparent',
              color: 'var(--color-danger)', cursor: 'pointer', flexShrink: 0,
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* 编辑对话框 */}
      {editingSkill && (
        <SkillContentEditor
          skillId={editingSkill.id}
          skillName={editingSkill.name}
          content={editingSkill.content}
          onSave={handleEditSave}
          onClose={() => {
            setEditingSkill(null)
            setEditingError(null)
          }}
        />
      )}
    </div>
  )
}

/* ---- 内置 Skill 卡片子组件 ---- */
function SkillCard({ skill }: { skill: SkillItem }) {
  const isBuiltin = skill.source === 'builtin'

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10,
      padding: '10px 12px', borderRadius: 6, ...s.surface,
    }}>
      {/* 图标 */}
      <span style={{
        width: 6, height: 6, borderRadius: 3, flexShrink: 0,
        background: isBuiltin ? 'var(--color-text-tertiary)' : 'var(--color-accent)',
      }} />

      {/* ID */}
      <span style={{
        ...s.textSm, ...s.text, flex: 1,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>
        {skill.id}
      </span>

      {/* 描述 */}
      {skill.description && (
        <span style={{
          ...s.text2xs, color: 'var(--color-text-secondary)',
          maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {skill.description}
        </span>
      )}

      {/* 版本号 */}
      {skill.version && (
        <span style={{
          ...s.text2xs, padding: '2px 6px', borderRadius: 4,
          background: 'var(--color-canvas)', color: 'var(--color-text-tertiary)',
        }}>
          v{skill.version}
        </span>
      )}

      {/* 来源角标 */}
      <span style={{
        ...s.text2xs, padding: '2px 6px', borderRadius: 4,
        background: isBuiltin ? 'rgba(139, 92, 246, 0.1)' : 'rgba(234, 179, 8, 0.1)',
        color: isBuiltin ? 'var(--color-purple)' : 'var(--color-warning)',
      }}>
        {isBuiltin ? '内置' : '用户'}
      </span>
    </div>
  )
}

/* ---- 用户 Skill 卡片子组件（带编辑/删除按钮） ---- */
function UserSkillCard({ skill, editingLoading, onEdit, onDelete, onToggle }: {
  skill: SkillItem
  editingLoading: boolean
  onEdit: () => void
  onDelete: () => void
  onToggle: (enabled: boolean) => void
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10,
      padding: '10px 12px', borderRadius: 6, ...s.surface,
    }}>
      {/* 图标 */}
      <span style={{
        width: 6, height: 6, borderRadius: 3, flexShrink: 0,
        background: 'var(--color-accent)',
      }} />

      {/* ID */}
      <span style={{
        ...s.textSm, ...s.text, flex: 1,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>
        {skill.id}
      </span>

      {/* 描述 */}
      {skill.description && (
        <span style={{
          ...s.text2xs, color: 'var(--color-text-secondary)',
          maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {skill.description}
        </span>
      )}

      {/* 版本号 */}
      {skill.version && (
        <span style={{
          ...s.text2xs, padding: '2px 6px', borderRadius: 4,
          background: 'var(--color-canvas)', color: 'var(--color-text-tertiary)',
        }}>
          v{skill.version}
        </span>
      )}

      {/* 用户角标 */}
      <span style={{
        ...s.text2xs, padding: '2px 6px', borderRadius: 4,
        background: 'rgba(234, 179, 8, 0.1)',
        color: 'var(--color-warning)',
      }}>
        用户
      </span>

      {/* 启用/禁用开关 */}
      <Toggle
        checked={!skill.disabled}
        onChange={(enabled) => onToggle(enabled)}
      />

      {/* 编辑按钮 */}
      <button
        onClick={(e) => {
          e.stopPropagation()
          if (!editingLoading) onEdit()
        }}
        disabled={editingLoading}
        title={editingLoading ? '加载中...' : '编辑'}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 28, height: 28, borderRadius: 4,
          background: 'transparent', border: 'none',
          cursor: editingLoading ? 'not-allowed' : 'pointer',
          color: editingLoading ? 'var(--color-text-tertiary)' : 'var(--color-text-tertiary)',
          opacity: editingLoading ? 0.4 : 1,
          flexShrink: 0, padding: 0,
          transition: transitions.fast,
        }}
        onMouseEnter={(e) => {
          if (!editingLoading) {
            e.currentTarget.style.background = 'var(--color-active)'
            e.currentTarget.style.color = 'var(--color-text)'
          }
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.style.color = 'var(--color-text-tertiary)'
        }}
      >
        <PencilSimple size={16} />
      </button>

      {/* 删除按钮 */}
      <button
        onClick={(e) => {
          e.stopPropagation()
          onDelete()
        }}
        title="删除"
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 28, height: 28, borderRadius: 4,
          background: 'transparent', border: 'none',
          cursor: 'pointer', color: 'var(--color-text-tertiary)',
          flexShrink: 0, padding: 0,
          transition: transitions.fast,
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = 'rgba(239, 68, 68, 0.1)'
          e.currentTarget.style.color = 'var(--color-danger)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.style.color = 'var(--color-text-tertiary)'
        }}
      >
        <Trash size={16} />
      </button>
    </div>
  )
}
