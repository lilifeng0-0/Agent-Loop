/**
 * 规则设置区域
 *
 * 管理上下文文件（CLAUDE.md / DESIGN.md / DEVELOP.md）和规则列表。
 * @module components/settings/RulesSection
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import {
  X, FileText, PencilSimple, Code,
  Plus, Check, Prohibit, Warning,
  GearSix, ArrowsClockwise, Trash,
  ShieldCheck,
} from '@phosphor-icons/react'
import { useV2Store } from '../../store/useV2Store'
import type { ContextFileStatus, ParsedRule } from '../../types/v2'
import { Toggle } from './Toggle'
import { s, API_BASE } from './shared'
import { useAnimationState, scaleFadeIn, scaleFadeOut, fadeIn, fadeOut, DURATION } from './animation-utils'

/* ---- 上下文文件卡片 ---- */
function ContextFileCard({ file, onEdit }: { file: ContextFileStatus; onEdit: () => void }) {
  const fileName = file.filePath?.split('/').pop() ?? file.type

  return (
    <button onClick={onEdit} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 6, ...s.surface, border: 'none', cursor: 'pointer', textAlign: 'left' }}>
      <FileText size={19} style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
      <span style={{ ...s.textSm, ...s.text, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fileName}</span>
      {file.truncated && <span style={{ ...s.text2xs, ...s.warning }}>截断</span>}
      <span style={{ ...s.text2xs, ...s.textTertiary }}>{(file.size / 1024).toFixed(1)}KB</span>
    </button>
  )
}

export function RulesSection() {
  const rulesLoaded = useV2Store((s) => s.rulesLoaded)
  const rulesSkipped = useV2Store((s) => s.rulesSkipped)
  const contextGroups = useV2Store((s) => s.contextGroups)
  const contextLoading = useV2Store((s) => s.contextLoading)
  const setContextGroups = useV2Store((s) => s.setContextGroups)
  const setContextLoading = useV2Store((s) => s.setContextLoading)
  const addRule = useV2Store((s) => s.addRule)
  const [contextScope, setContextScope] = useState<'global' | 'project'>('global')
  const [rulesScope, setRulesScope] = useState<'global' | 'project'>('global')
  const rulesGlobalIncludeClaudeMd = useV2Store((s) => s.rulesGlobalIncludeClaudeMd)
  const rulesGlobalIncludeDesignMd = useV2Store((s) => s.rulesGlobalIncludeDesignMd)
  const rulesGlobalIncludeDevelopMd = useV2Store((s) => s.rulesGlobalIncludeDevelopMd)
  const rulesGlobalIncludeSnapshotMd = useV2Store((s) => s.rulesGlobalIncludeSnapshotMd)
  const rulesProjectIncludeClaudeMd = useV2Store((s) => s.rulesProjectIncludeClaudeMd)
  const rulesProjectIncludeDesignMd = useV2Store((s) => s.rulesProjectIncludeDesignMd)
  const rulesProjectIncludeDevelopMd = useV2Store((s) => s.rulesProjectIncludeDevelopMd)
  const rulesProjectIncludeSnapshotMd = useV2Store((s) => s.rulesProjectIncludeSnapshotMd)
  const saveUserSettings = useV2Store((s) => s.saveUserSettings)

  const [editingFile, setEditingFile] = useState<ContextFileStatus | null>(null)
  const [editFileBody, setEditFileBody] = useState('')
  const [showCreateRule, setShowCreateRule] = useState(false)
  const [newRuleName, setNewRuleName] = useState('')
  const [newRuleDesc, setNewRuleDesc] = useState('')
  const [newRuleBody, setNewRuleBody] = useState('')
  const [showProfileConfig, setShowProfileConfig] = useState(false)
  const [profileIncrementalInterval, setProfileIncrementalInterval] = useState(5)
  const [profileFullInterval, setProfileFullInterval] = useState(25)
  const [regenerating, setRegenerating] = useState(false)

  /* 规则编辑/删除状态 */
  const [editingRule, setEditingRule] = useState<ParsedRule | null>(null)
  const [editRuleBody, setEditRuleBody] = useState('')
  const [editRuleDesc, setEditRuleDesc] = useState('')
  const [deletingRule, setDeletingRule] = useState<ParsedRule | null>(null)

  /* 规则验证状态 */
  const [verifyingRule, setVerifyingRule] = useState<string | null>(null)
  const [verifyResult, setVerifyResult] = useState<{
    filePath: string
    loaded: boolean
    enabled: boolean
    matched: boolean
    bodyPreview: string
    errors: string[]
  } | null>(null)
  const verifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /* 对话框入场/退场动画 */
  const { isVisible: editFileVisible, shouldRender: editFileShouldRender, triggerExit: triggerEditFileExit, triggerEnter: triggerEditFileEnter } = useAnimationState(false)
  const { isVisible: createRuleVisible, shouldRender: createRuleShouldRender, triggerExit: triggerCreateRuleExit, triggerEnter: triggerCreateRuleEnter } = useAnimationState(false)
  const { isVisible: profileConfigVisible, shouldRender: profileConfigShouldRender, triggerExit: triggerProfileConfigExit, triggerEnter: triggerProfileConfigEnter } = useAnimationState(false)
  const { isVisible: editRuleVisible, shouldRender: editRuleShouldRender, triggerExit: triggerEditRuleExit, triggerEnter: triggerEditRuleEnter } = useAnimationState(false)
  const { isVisible: deleteConfirmVisible, shouldRender: deleteConfirmShouldRender, triggerExit: triggerDeleteConfirmExit, triggerEnter: triggerDeleteConfirmEnter } = useAnimationState(false)

  // 当 editingFile 变化时触发入场动画
  useEffect(() => {
    if (editingFile) {
      triggerEditFileEnter()
    }
  }, [editingFile, triggerEditFileEnter])

  // 当 showCreateRule 变化时触发入场动画
  useEffect(() => {
    if (showCreateRule) {
      triggerCreateRuleEnter()
    }
  }, [showCreateRule, triggerCreateRuleEnter])

  // 当 showProfileConfig 变化时触发入场动画
  useEffect(() => {
    if (showProfileConfig) {
      triggerProfileConfigEnter()
    }
  }, [showProfileConfig, triggerProfileConfigEnter])

  // 当 editingRule 变化时触发入场动画
  useEffect(() => {
    if (editingRule) {
      triggerEditRuleEnter()
    }
  }, [editingRule, triggerEditRuleEnter])

  // 当 deletingRule 变化时触发入场动画
  useEffect(() => {
    if (deletingRule) {
      triggerDeleteConfirmEnter()
    }
  }, [deletingRule, triggerDeleteConfirmEnter])

  // 组件卸载时清除验证定时器
  useEffect(() => {
    return () => {
      if (verifyTimerRef.current) {
        clearTimeout(verifyTimerRef.current)
      }
    }
  }, [])

  /** 关闭文件编辑对话框 */
  const handleEditFileClose = useCallback(() => {
    triggerEditFileExit()
    setTimeout(() => setEditingFile(null), DURATION.fast)
  }, [triggerEditFileExit])

  /** 关闭创建规则对话框 */
  const handleCreateRuleClose = useCallback(() => {
    triggerCreateRuleExit()
    setTimeout(() => {
      setShowCreateRule(false)
      setNewRuleName('')
      setNewRuleDesc('')
      setNewRuleBody('')
    }, DURATION.fast)
  }, [triggerCreateRuleExit])

  /** 关闭画像配置对话框 */
  const handleProfileConfigClose = useCallback(() => {
    triggerProfileConfigExit()
    setTimeout(() => setShowProfileConfig(false), DURATION.fast)
  }, [triggerProfileConfigExit])

  /** 关闭规则编辑对话框 */
  const handleEditRuleClose = useCallback(() => {
    triggerEditRuleExit()
    setTimeout(() => {
      setEditingRule(null)
      setEditRuleBody('')
      setEditRuleDesc('')
    }, DURATION.fast)
  }, [triggerEditRuleExit])

  /** 关闭删除确认对话框 */
  const handleDeleteConfirmClose = useCallback(() => {
    triggerDeleteConfirmExit()
    setTimeout(() => setDeletingRule(null), DURATION.fast)
  }, [triggerDeleteConfirmExit])


  const fetchContext = useCallback(async () => {
    setContextLoading(true)
    try {
      const res = await fetch(`${API_BASE}/context`)
      if (res.ok) {
        const data = await res.json()
        setContextGroups(data.groups ?? [])
      }
    } catch {
      setContextGroups([])
    }
    setContextLoading(false)
  }, [setContextGroups, setContextLoading])

  useEffect(() => {
    fetchContext()
  }, [fetchContext])

  const filteredRules = rulesScope === 'global'
    ? rulesLoaded.filter((r) => r.priority === 0 || r.priority === 1)
    : rulesLoaded.filter((r) => r.priority === 2 || r.priority === 3)

  const matchedCount = filteredRules.filter((r) => r.isMatched !== false && r.enabled !== false).length
  const unmatchedCount = filteredRules.filter((r) => r.isMatched === false).length
  const disabledCount = filteredRules.filter((r) => r.enabled === false).length

  const claudeMdGroup = contextGroups.find((g) => g.type === 'CLAUDE.md')
  const designMdGroup = contextGroups.find((g) => g.type === 'DESIGN.md')
  const developMdGroup = contextGroups.find((g) => g.type === 'DEVELOP.md')
  const snapshotMdGroup = contextGroups.find((g) => g.type === 'Snapshot.md')

  /** 获取画像配置 */
  const fetchProfileConfig = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/profile/config`)
      if (res.ok) {
        const data = await res.json()
        setProfileIncrementalInterval(data.incrementalUpdateInterval ?? 5)
        setProfileFullInterval(data.fullUpdateInterval ?? 25)
      }
    } catch { /* ignore */ }
  }, [])

  /** 保存画像配置 */
  const saveProfileConfig = useCallback(async () => {
    try {
      await fetch(`${API_BASE}/profile/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          incrementalUpdateInterval: profileIncrementalInterval,
          fullUpdateInterval: profileFullInterval,
        }),
      })
      triggerProfileConfigExit()
      setTimeout(() => setShowProfileConfig(false), DURATION.fast)
    } catch { /* ignore */ }
  }, [profileIncrementalInterval, profileFullInterval, triggerProfileConfigExit])

  /** 重新检索画像 */
  const handleRegenerate = useCallback(async () => {
    setRegenerating(true)
    try {
      await fetch(`${API_BASE}/profile/regenerate`, { method: 'POST' })
    } catch { /* ignore */ }
    setRegenerating(false)
  }, [])

  /** 切换全局/项目作用域时，在项目作用域下加载画像配置 */
  const handleContextScopeChange = useCallback((sc: 'global' | 'project') => {
    setContextScope(sc)
    if (sc === 'project') {
      fetchProfileConfig()
    }
  }, [fetchProfileConfig])

  const scopedClaudeMd = claudeMdGroup?.files.filter((f) => f.scope === contextScope) ?? []
  const scopedDesignMd = designMdGroup?.files.filter((f) => f.scope === contextScope) ?? []
  const scopedDevelopMd = developMdGroup?.files.filter((f) => f.scope === contextScope) ?? []
  const scopedSnapshotMd = snapshotMdGroup?.files.filter((f) => f.scope === contextScope) ?? []

  const handleSaveFile = async () => {
    if (!editingFile) return
    try {
      await fetch(`${API_BASE}/context`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: editingFile.filePath,
          content: editFileBody,
          type: editingFile.type,
          scope: editingFile.scope,
        }),
      })
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[RulesSection] 保存上下文文件失败:', err)
    }
    triggerEditFileExit()
    setTimeout(() => {
      setEditingFile(null)
      fetchContext()
    }, DURATION.fast)
  }

  const handleCreateRule = async () => {
    if (!newRuleName.trim() || !newRuleBody.trim()) return
    const rule = {
      filePath: `/${rulesScope === 'global' ? '.claude' : '.project'}/${newRuleName.trim()}.md`,
      priority: (rulesScope === 'global' ? 1 : 2) as import('../../types/v2').RulePriority,
      description: newRuleDesc.trim() || undefined,
      body: newRuleBody.trim(),
      size: new Blob([newRuleBody]).size,
      enabled: true,
      isMatched: true,
    }
    addRule(rule)
    try {
      await fetch(`${API_BASE}/rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rule),
      })
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[RulesSection] 创建规则失败:', err)
    }
    triggerCreateRuleExit()
    setTimeout(() => {
      setShowCreateRule(false)
      setNewRuleName('')
      setNewRuleDesc('')
      setNewRuleBody('')
    }, DURATION.fast)
  }

  /** 保存编辑后的规则 */
  const handleSaveRule = async () => {
    if (!editingRule) return
    try {
      const res = await fetch(`${API_BASE}/rules/${encodeURIComponent(editingRule.filePath)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          body: editRuleBody,
          description: editRuleDesc || undefined,
        }),
      })
      if (res.ok) {
        // 更新本地 store 中的规则
        const updatedRules = useV2Store.getState().rulesLoaded.map((r) =>
          r.filePath === editingRule.filePath
            ? { ...r, body: editRuleBody, description: editRuleDesc || undefined }
            : r
        )
        useV2Store.getState().setRulesLoaded(updatedRules)
      }
    } catch (err) {
      console.warn('[RulesSection] 更新规则失败:', err)
    }
    triggerEditRuleExit()
    setTimeout(() => {
      setEditingRule(null)
      setEditRuleBody('')
      setEditRuleDesc('')
    }, DURATION.fast)
  }

  /** 删除规则 */
  const handleDeleteRule = async () => {
    if (!deletingRule) return
    try {
      const res = await fetch(`${API_BASE}/rules/${encodeURIComponent(deletingRule.filePath)}`, {
        method: 'DELETE',
      })
      if (res.ok) {
        // 从本地 store 中移除规则
        const updatedRules = useV2Store.getState().rulesLoaded.filter(
          (r) => r.filePath !== deletingRule.filePath
        )
        useV2Store.getState().setRulesLoaded(updatedRules)
      }
    } catch (err) {
      console.warn('[RulesSection] 删除规则失败:', err)
    }
    triggerDeleteConfirmExit()
    setTimeout(() => setDeletingRule(null), DURATION.fast)
  }

  /** 切换规则启用/禁用 */
  const handleToggleRule = async (rule: ParsedRule) => {
    try {
      const res = await fetch(`${API_BASE}/rules/toggle/${encodeURIComponent(rule.filePath)}`, {
        method: 'PUT',
      })
      if (res.ok) {
        const data = await res.json()
        // 更新本地 store 中的规则状态
        const updatedRules = useV2Store.getState().rulesLoaded.map((r) =>
          r.filePath === rule.filePath
            ? { ...r, enabled: data.enabled }
            : r
        )
        useV2Store.getState().setRulesLoaded(updatedRules)
      }
    } catch (err) {
      console.warn('[RulesSection] 切换规则状态失败:', err)
    }
  }

  /** 验证规则是否生效 */
  const handleVerifyRule = useCallback(async (rule: ParsedRule) => {
    // 清除之前的定时器
    if (verifyTimerRef.current) {
      clearTimeout(verifyTimerRef.current)
      verifyTimerRef.current = null
    }

    setVerifyingRule(rule.filePath)
    setVerifyResult(null)

    try {
      const res = await fetch(`${API_BASE}/rules/verify/${encodeURIComponent(rule.filePath)}`)
      if (res.ok) {
        const data = await res.json()
        setVerifyResult(data)

        // 5 秒后自动清除验证结果
        verifyTimerRef.current = setTimeout(() => {
          setVerifyResult(null)
          setVerifyingRule(null)
          verifyTimerRef.current = null
        }, 5000)
      }
    } catch (err) {
      console.warn('[RulesSection] 验证规则失败:', err)
      setVerifyResult({
        filePath: rule.filePath,
        loaded: false,
        enabled: false,
        matched: false,
        bodyPreview: '',
        errors: ['网络请求失败'],
      })

      // 5 秒后自动清除
      verifyTimerRef.current = setTimeout(() => {
        setVerifyResult(null)
        setVerifyingRule(null)
        verifyTimerRef.current = null
      }, 5000)
    }
  }, [])

  const handleToggleContextFile = async (type: string, checked: boolean) => {
    try {
      await fetch(`${API_BASE}/context/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, enabled: checked, scope: contextScope }),
      })
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[RulesSection] 切换上下文文件失败:', err)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 32 }}>
        {/* 上下文文件 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>上下文文件</div>

          {/* Scope 切换 */}
          <div style={{ display: 'flex', borderBottom: '1px solid var(--color-border)' }}>
            {(['global', 'project'] as const).map((sc) => (
              <button
                key={sc}
                onClick={() => handleContextScopeChange(sc)}
                style={{
                  flex: 1, padding: '6px 0', fontSize: 15, fontWeight: 500,
                  transition: 'all 150ms ease', cursor: 'pointer',
                  background: 'transparent',
                  borderTopWidth: 0, borderRightWidth: 0, borderLeftWidth: 0, borderTopStyle: 'solid', borderRightStyle: 'solid', borderLeftStyle: 'solid', borderTopColor: 'transparent', borderRightColor: 'transparent', borderLeftColor: 'transparent',
                  ...(contextScope === sc
                    ? { color: 'var(--color-text)', borderBottomWidth: 2, borderBottomStyle: 'solid', borderBottomColor: 'var(--color-accent)' }
                    : { color: 'var(--color-text-tertiary)', borderBottomWidth: 0, borderBottomStyle: 'solid', borderBottomColor: 'transparent' }),
                }}
              >
                {sc === 'global' ? '全局' : '项目'}
              </button>
            ))}
          </div>

          {/* CLAUDE.md */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...s.textSm, ...(scopedClaudeMd.length > 0 ? s.textSecondary : s.textTertiary) }}>CLAUDE.md</div>
              {scopedClaudeMd.length > 0 ? (
                <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>{contextScope === 'global' ? '~/.claude/CLAUDE.md' : '从项目根目录向上遍历加载'}，始终注入上下文。</div>
              ) : !contextLoading ? (
                <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>文件不存在</div>
              ) : null}
            </div>
            <Toggle checked={contextScope === 'global' ? rulesGlobalIncludeClaudeMd : rulesProjectIncludeClaudeMd} onChange={(v) => {
              if (contextScope === 'global') {
                useV2Store.getState().setRulesGlobalIncludeClaudeMd(v)
              } else {
                useV2Store.getState().setRulesProjectIncludeClaudeMd(v)
              }
              handleToggleContextFile('CLAUDE.md', v)
              saveUserSettings(contextScope === 'global' ? 'rules.global' : 'rules.project', { includeClaudeMd: v })
            }} />
          </div>

          {scopedClaudeMd.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 4 }}>
              {scopedClaudeMd.map((file) => (
                <ContextFileCard key={file.filePath ?? `${file.type}-${file.scope}`} file={file} onEdit={() => { setEditingFile(file); setEditFileBody(file.body ?? '') }} />
              ))}
            </div>
          )}

          <div style={{ height: 1, background: 'var(--color-border)' }} />

          {/* DESIGN.md */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <PencilSimple size={19} style={{ color: 'var(--color-accent)' }} />
                <span style={{ ...s.textSm, ...(scopedDesignMd.length > 0 ? s.textSecondary : s.textTertiary) }}>DESIGN.md</span>
              </div>
              {scopedDesignMd.length > 0 ? (
                <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>{contextScope === 'global' ? '~/.claude/DESIGN.md' : '项目根目录/DESIGN.md'}，仅在用户消息包含 UI/交互关键词时条件加载。</div>
              ) : !contextLoading ? (
                <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>文件不存在</div>
              ) : null}
            </div>
            <Toggle checked={contextScope === 'global' ? rulesGlobalIncludeDesignMd : rulesProjectIncludeDesignMd} onChange={(v) => {
              if (contextScope === 'global') {
                useV2Store.getState().setRulesGlobalIncludeDesignMd(v)
              } else {
                useV2Store.getState().setRulesProjectIncludeDesignMd(v)
              }
              handleToggleContextFile('DESIGN.md', v)
              saveUserSettings(contextScope === 'global' ? 'rules.global' : 'rules.project', { includeDesignMd: v })
            }} />
          </div>

          {scopedDesignMd.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 4 }}>
              {scopedDesignMd.map((file) => (
                <ContextFileCard key={file.filePath ?? `${file.type}-${file.scope}`} file={file} onEdit={() => { setEditingFile(file); setEditFileBody(file.body ?? '') }} />
              ))}
            </div>
          )}

          <div style={{ height: 1, background: 'var(--color-border)' }} />

          {/* DEVELOP.md */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Code size={19} style={{ color: 'var(--color-success)' }} />
                <span style={{ ...s.textSm, ...(scopedDevelopMd.length > 0 ? s.textSecondary : s.textTertiary) }}>DEVELOP.md</span>
              </div>
              {scopedDevelopMd.length > 0 ? (
                <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>{contextScope === 'global' ? '~/.claude/DEVELOP.md' : '项目根目录/DEVELOP.md'}，仅在用户消息包含编码/开发关键词时条件加载。</div>
              ) : !contextLoading ? (
                <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>文件不存在</div>
              ) : null}
            </div>
            <Toggle checked={contextScope === 'global' ? rulesGlobalIncludeDevelopMd : rulesProjectIncludeDevelopMd} onChange={(v) => {
              if (contextScope === 'global') {
                useV2Store.getState().setRulesGlobalIncludeDevelopMd(v)
              } else {
                useV2Store.getState().setRulesProjectIncludeDevelopMd(v)
              }
              handleToggleContextFile('DEVELOP.md', v)
              saveUserSettings(contextScope === 'global' ? 'rules.global' : 'rules.project', { includeDevelopMd: v })
            }} />
          </div>

          {scopedDevelopMd.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 4 }}>
              {scopedDevelopMd.map((file) => (
                <ContextFileCard key={file.filePath ?? `${file.type}-${file.scope}`} file={file} onEdit={() => { setEditingFile(file); setEditFileBody(file.body ?? '') }} />
              ))}
            </div>
          )}

          <div style={{ height: 1, background: 'var(--color-border)' }} />

          {/* Snapshot.md — 仅项目级 */}
          {contextScope === 'project' && (
            <>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FileText size={19} style={{ color: 'var(--color-accent)' }} />
                    <span style={{ ...s.textSm, ...(scopedSnapshotMd.length > 0 ? s.textSecondary : s.textTertiary) }}>Snapshot.md</span>
                  </div>
                  {scopedSnapshotMd.length > 0 ? (
                    <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>项目根目录/Snapshot.md，始终注入上下文。</div>
                  ) : !contextLoading ? (
                    <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>文件不存在</div>
                  ) : null}
                </div>
                <button
                  onClick={() => handleRegenerate()}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 4, display: 'flex', alignItems: 'center' }}
                  title="重新检索"
                >
                  <ArrowsClockwise size={18} />
                </button>
                <button
                  onClick={() => setShowProfileConfig(true)}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 4, display: 'flex', alignItems: 'center' }}
                  title="更新设置"
                >
                  <GearSix size={18} />
                </button>
                <Toggle checked={rulesProjectIncludeSnapshotMd} onChange={(v) => {
                  useV2Store.getState().setRulesProjectIncludeSnapshotMd(v)
                  handleToggleContextFile('Snapshot.md', v)
                  saveUserSettings('rules.project', { includeSnapshotMd: v })
                }} />
              </div>

              {scopedSnapshotMd.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 4 }}>
                  {scopedSnapshotMd.map((file) => (
                    <ContextFileCard key={file.filePath ?? `${file.type}-${file.scope}`} file={file} onEdit={() => { setEditingFile(file); setEditFileBody(file.body ?? '') }} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div style={{ height: 1, background: 'var(--color-border)' }} />

        {/* 规则 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>规则</div>
            <button
              onClick={() => setShowCreateRule(true)}
              style={{
                display: 'flex', alignItems: 'center', gap: 4,
                padding: '4px 10px', borderRadius: 6,
                fontSize: 15, border: 'none', cursor: 'pointer',
                background: 'var(--color-accent)', color: 'var(--color-text-on-accent)',
              }}
            >
              <Plus size={16} />
              创建
            </button>
          </div>

          <div style={{ display: 'flex', borderBottom: '1px solid var(--color-border)' }}>
            {(['global', 'project'] as const).map((sc) => (
              <button
                key={sc}
                onClick={() => setRulesScope(sc)}
                style={{
                  flex: 1, padding: '6px 0', fontSize: 15, fontWeight: 500,
                  transition: 'all 150ms ease', cursor: 'pointer',
                  background: 'transparent',
                  borderTopWidth: 0, borderRightWidth: 0, borderLeftWidth: 0, borderTopStyle: 'solid', borderRightStyle: 'solid', borderLeftStyle: 'solid', borderTopColor: 'transparent', borderRightColor: 'transparent', borderLeftColor: 'transparent',
                  ...(rulesScope === sc
                    ? { color: 'var(--color-text)', borderBottomWidth: 2, borderBottomStyle: 'solid', borderBottomColor: 'var(--color-accent)' }
                    : { color: 'var(--color-text-tertiary)', borderBottomWidth: 0, borderBottomStyle: 'solid', borderBottomColor: 'transparent' }),
                }}
              >
                {sc === 'global' ? '全局' : '项目'}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 20, fontSize: 15 }}>
            {matchedCount > 0 && <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--color-success)' }}><Check size={16} weight="bold" /> {matchedCount}</span>}
            {unmatchedCount > 0 && <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--color-warning)' }}><X size={16} weight="bold" /> {unmatchedCount}</span>}
            {disabledCount > 0 && <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--color-text-tertiary)' }}><Prohibit size={16} /> {disabledCount}</span>}
            {rulesSkipped.length > 0 && <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--color-danger)' }}><Warning size={16} /> {rulesSkipped.length}</span>}
            {matchedCount === 0 && unmatchedCount === 0 && disabledCount === 0 && rulesSkipped.length === 0 && (
              <span style={{ ...s.textSm, ...s.textTertiary }}>暂无规则数据</span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {filteredRules.length === 0 ? (
              <div style={{ ...s.textSm, ...s.textTertiary, padding: '24px 0', textAlign: 'center' }}>暂无{rulesScope === 'global' ? '全局' : '项目'}级规则</div>
            ) : (
              filteredRules.map((rule) => {
                const isVerifying = verifyingRule === rule.filePath
                const result = verifyResult?.filePath === rule.filePath ? verifyResult : null

                // 计算验证结果状态文本和颜色
                let verifyStatusText = ''
                let verifyStatusColor = ''
                let verifyIcon: React.ReactNode = null

                if (result) {
                  if (result.loaded && result.enabled && result.matched) {
                    verifyStatusText = '规则已生效'
                    verifyStatusColor = 'var(--color-success)'
                    verifyIcon = <Check size={12} weight="bold" />
                  } else if (result.loaded && !result.enabled) {
                    verifyStatusText = '规则已加载但未启用'
                    verifyStatusColor = 'var(--color-warning)'
                    verifyIcon = <Warning size={12} />
                  } else if (result.loaded && result.enabled && !result.matched) {
                    verifyStatusText = '规则已启用但条件不匹配'
                    verifyStatusColor = 'var(--color-warning)'
                    verifyIcon = <Warning size={12} />
                  } else {
                    verifyStatusText = '规则未加载'
                    verifyStatusColor = 'var(--color-danger)'
                    verifyIcon = <X size={12} weight="bold" />
                  }
                }

                return (
                  <div key={rule.filePath} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 6, ...s.surface }}>
                      <span style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: rule.enabled === false ? 'var(--color-text-tertiary)' : rule.isMatched === false ? 'var(--color-warning)' : 'var(--color-success)' }} />
                      <span style={{ ...s.textSm, ...s.text, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rule.description ?? rule.filePath.split('/').pop()}</span>
                      <span style={{ ...s.text2xs, ...s.textTertiary }}>{(rule.size / 1024).toFixed(1)}KB</span>
                      <button
                        onClick={() => handleVerifyRule(rule)}
                        disabled={isVerifying}
                        style={{
                          background: 'transparent', border: 'none', cursor: isVerifying ? 'wait' : 'pointer',
                          color: isVerifying ? 'var(--color-accent)' : 'var(--color-text-tertiary)',
                          padding: 2, display: 'flex', alignItems: 'center',
                        }}
                        title="验证规则"
                      >
                        <ShieldCheck size={14} weight={isVerifying ? 'fill' : 'regular'} />
                      </button>
                      <button
                        onClick={() => { setEditingRule(rule); setEditRuleBody(rule.body ?? ''); setEditRuleDesc(rule.description ?? '') }}
                        style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 2, display: 'flex', alignItems: 'center' }}
                        title="编辑"
                      >
                        <PencilSimple size={14} />
                      </button>
                      <button
                        onClick={() => setDeletingRule(rule)}
                        style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 2, display: 'flex', alignItems: 'center' }}
                        title="删除"
                      >
                        <Trash size={14} />
                      </button>
                      <Toggle
                        checked={rule.enabled !== false}
                        onChange={() => handleToggleRule(rule)}
                      />
                    </div>
                    {result && (
                      <div style={{
                        display: 'flex', flexDirection: 'column', gap: 4,
                        padding: '6px 12px 6px 26px',
                        borderRadius: 4,
                        background: verifyStatusColor === 'var(--color-success)' ? 'rgba(34, 197, 94, 0.08)'
                          : verifyStatusColor === 'var(--color-warning)' ? 'rgba(234, 179, 8, 0.08)'
                          : 'rgba(239, 68, 68, 0.08)',
                        animation: 'fadeIn 150ms ease',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, ...s.text2xs, color: verifyStatusColor }}>
                          {verifyIcon}
                          <span style={{ fontWeight: 500 }}>{verifyStatusText}</span>
                        </div>
                        {result.errors.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {result.errors.map((err, i) => (
                              <span key={i} style={{ ...s.text2xs, color: 'var(--color-text-tertiary)' }}>• {err}</span>
                            ))}
                          </div>
                        )}
                        {result.bodyPreview && (
                          <div style={{
                            ...s.text2xs, color: 'var(--color-text-tertiary)',
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            fontFamily: 'var(--font-mono)', maxWidth: '100%',
                          }}>
                            {result.bodyPreview}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>

        {rulesSkipped.length > 0 && (
          <>
            <div style={{ height: 1, background: 'var(--color-border)' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ ...s.textSm, ...s.medium, ...s.danger }}>跳过的规则</div>
              {rulesSkipped.map((skipped, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 6, background: 'rgba(239, 68, 68, 0.1)' }}>
                  <Warning size={16} style={{ color: 'var(--color-danger)', flexShrink: 0 }} />
                  <span style={{ ...s.textSm, ...s.textSecondary, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{skipped.rule.filePath ?? '未知'}</span>
                  <span style={{ ...s.text2xs, ...s.danger }}>{skipped.reason}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* 文件预览/编辑弹窗 */}
      {editFileShouldRender && editingFile && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', ...(editFileVisible ? fadeIn : fadeOut) }}>
          <div style={{ width: 560, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', ...(editFileVisible ? scaleFadeIn : scaleFadeOut) }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>
                {editingFile.filePath?.split('/').pop() ?? editingFile.type}
              </div>
              <button onClick={handleEditFileClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>
            <div style={{ ...s.textSm, ...s.textTertiary }}>{editingFile.filePath}</div>
            <textarea
              value={editFileBody}
              onChange={(e) => setEditFileBody(e.target.value)}
              rows={12}
              style={{ width: '100%', padding: '8px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 14, color: 'var(--color-text)', outline: 'none', resize: 'vertical', fontFamily: 'var(--font-mono)', lineHeight: 1.6 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={handleEditFileClose} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}>取消</button>
              <button onClick={handleSaveFile} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)' }}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 创建规则对话框 */}
      {createRuleShouldRender && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', ...(createRuleVisible ? fadeIn : fadeOut) }}>
          <div style={{ width: 480, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', ...(createRuleVisible ? scaleFadeIn : scaleFadeOut) }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>创建{rulesScope === 'global' ? '全局' : '项目'}规则</div>
              <button onClick={handleCreateRuleClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>规则名称</label>
              <input
                type="text"
                value={newRuleName}
                onChange={(e) => setNewRuleName(e.target.value)}
                placeholder="规则名称"
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>规则描述</label>
              <input
                type="text"
                value={newRuleDesc}
                onChange={(e) => setNewRuleDesc(e.target.value)}
                placeholder="简要描述规则用途（可选）"
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>规则正文</label>
              <textarea
                value={newRuleBody}
                onChange={(e) => setNewRuleBody(e.target.value)}
                placeholder="输入规则正文内容..."
                rows={6}
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', resize: 'vertical', fontFamily: 'inherit' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
              <button
                onClick={handleCreateRuleClose}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}
              >
                取消
              </button>
              <button
                onClick={handleCreateRule}
                disabled={!newRuleName.trim() || !newRuleBody.trim()}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)', opacity: newRuleName.trim() && newRuleBody.trim() ? 1 : 0.4 }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 画像更新配置对话框 ─── */}
      {profileConfigShouldRender && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', ...(profileConfigVisible ? fadeIn : fadeOut) }}>
          <div style={{ width: 400, padding: 24, borderRadius: 12, ...s.panel, display: 'flex', flexDirection: 'column', gap: 20, ...(profileConfigVisible ? scaleFadeIn : scaleFadeOut) }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>项目画像更新设置</span>
              <button onClick={handleProfileConfigClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 14, color: 'var(--color-text-secondary)' }}>增量更新间隔（轮次）</label>
              <input
                type="number" min={1} max={100}
                value={profileIncrementalInterval}
                onChange={(e) => setProfileIncrementalInterval(parseInt(e.target.value, 10) || 5)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 6, border: '1px solid var(--color-border)', ...s.input, fontSize: 15 }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 14, color: 'var(--color-text-secondary)' }}>全量/压缩更新间隔（轮次）</label>
              <input
                type="number" min={5} max={500}
                value={profileFullInterval}
                onChange={(e) => setProfileFullInterval(parseInt(e.target.value, 10) || 25)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 6, border: '1px solid var(--color-border)', ...s.input, fontSize: 15 }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={handleProfileConfigClose} style={{ padding: '6px 16px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'transparent', color: 'var(--color-text-secondary)' }}>
                取消
              </button>
              <button onClick={saveProfileConfig} style={{ padding: '6px 16px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)' }}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 编辑规则对话框 ─── */}
      {editRuleShouldRender && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', ...(editRuleVisible ? fadeIn : fadeOut) }}>
          <div style={{ width: 560, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', ...(editRuleVisible ? scaleFadeIn : scaleFadeOut) }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>
                编辑规则
              </div>
              <button onClick={handleEditRuleClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>
            <div style={{ ...s.textSm, ...s.textTertiary }}>{editingRule?.filePath}</div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>规则描述</label>
              <input
                type="text"
                value={editRuleDesc}
                onChange={(e) => setEditRuleDesc(e.target.value)}
                placeholder="简要描述规则用途（可选）"
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>规则正文</label>
              <textarea
                value={editRuleBody}
                onChange={(e) => setEditRuleBody(e.target.value)}
                rows={12}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 14, color: 'var(--color-text)', outline: 'none', resize: 'vertical', fontFamily: 'var(--font-mono)', lineHeight: 1.6 }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={handleEditRuleClose} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}>取消</button>
              <button onClick={handleSaveRule} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)' }}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 删除确认对话框 ─── */}
      {deleteConfirmShouldRender && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', ...(deleteConfirmVisible ? fadeIn : fadeOut) }}>
          <div style={{ width: 400, padding: 24, borderRadius: 8, ...s.panel, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', ...(deleteConfirmVisible ? scaleFadeIn : scaleFadeOut) }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.danger }}>确认删除</div>
              <button onClick={handleDeleteConfirmClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>
            <div style={{ ...s.textSm, ...s.textSecondary }}>
              确定要删除规则「{deletingRule?.description ?? deletingRule?.filePath.split('/').pop()}」吗？此操作不可撤销。
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={handleDeleteConfirmClose} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}>取消</button>
              <button onClick={handleDeleteRule} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-danger)', color: '#fff' }}>删除</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}