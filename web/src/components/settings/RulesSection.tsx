/**
 * 规则设置区域
 *
 * 管理上下文文件（CLAUDE.md / DESIGN.md / DEVELOP.md）和规则列表。
 * @module components/settings/RulesSection
 */

import { useState, useEffect, useCallback } from 'react'
import {
  X, FileText, PencilSimple, Code,
  Plus, Check, Prohibit, Warning,
  GearSix, ArrowsClockwise,
} from '@phosphor-icons/react'
import { useV2Store } from '../../store/useV2Store'
import type { ContextFileStatus } from '../../types/v2'
import { Toggle } from './Toggle'
import { s, API_BASE } from './shared'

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
  const [includeClaudeMd, setIncludeClaudeMd] = useState(true)
  const [includeDesignMd, setIncludeDesignMd] = useState(true)
  const [includeDevelopMd, setIncludeDevelopMd] = useState(true)
  const [includeSnapshotMd, setIncludeSnapshotMd] = useState(true)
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

  useEffect(() => { fetchContext() }, [])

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
      setShowProfileConfig(false)
    } catch { /* ignore */ }
  }, [profileIncrementalInterval, profileFullInterval])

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
    setEditingFile(null)
    fetchContext()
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
    setShowCreateRule(false)
    setNewRuleName('')
    setNewRuleDesc('')
    setNewRuleBody('')
  }

  const handleToggleContextFile = async (type: string, checked: boolean) => {
    try {
      await fetch(`${API_BASE}/context/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, enabled: checked }),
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
            <Toggle checked={includeClaudeMd} onChange={(v) => { setIncludeClaudeMd(v); handleToggleContextFile('CLAUDE.md', v) }} />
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
            <Toggle checked={includeDesignMd} onChange={(v) => { setIncludeDesignMd(v); handleToggleContextFile('DESIGN.md', v) }} />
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
            <Toggle checked={includeDevelopMd} onChange={(v) => { setIncludeDevelopMd(v); handleToggleContextFile('DEVELOP.md', v) }} />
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
                <Toggle checked={includeSnapshotMd} onChange={(v) => { setIncludeSnapshotMd(v); handleToggleContextFile('Snapshot.md', v) }} />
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
              filteredRules.map((rule) => (
                <div key={rule.filePath} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 6, ...s.surface }}>
                  <span style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: rule.enabled === false ? 'var(--color-text-tertiary)' : rule.isMatched === false ? 'var(--color-warning)' : 'var(--color-success)' }} />
                  <span style={{ ...s.textSm, ...s.text, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rule.description ?? rule.filePath.split('/').pop()}</span>
                  <span style={{ ...s.text2xs, ...s.textTertiary }}>{(rule.size / 1024).toFixed(1)}KB</span>
                </div>
              ))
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
      {editingFile && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ width: 560, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>
                {editingFile.filePath?.split('/').pop() ?? editingFile.type}
              </div>
              <button onClick={() => setEditingFile(null)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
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
              <button onClick={() => setEditingFile(null)} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}>取消</button>
              <button onClick={handleSaveFile} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)' }}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 创建规则对话框 */}
      {showCreateRule && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ width: 480, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>创建{rulesScope === 'global' ? '全局' : '项目'}规则</div>
              <button onClick={() => setShowCreateRule(false)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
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
                onClick={() => { setShowCreateRule(false); setNewRuleName(''); setNewRuleDesc(''); setNewRuleBody('') }}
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
      {showProfileConfig && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ width: 400, padding: 24, borderRadius: 12, ...s.panel, display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>项目画像更新设置</span>
              <button onClick={() => setShowProfileConfig(false)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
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
              <button onClick={() => setShowProfileConfig(false)} style={{ padding: '6px 16px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'transparent', color: 'var(--color-text-secondary)' }}>
                取消
              </button>
              <button onClick={saveProfileConfig} style={{ padding: '6px 16px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)' }}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}