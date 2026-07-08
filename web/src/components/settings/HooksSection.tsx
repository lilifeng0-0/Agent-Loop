/**
 * Hooks 设置区域
 *
 * 管理 Hook 配置、执行日志、运行方式等。
 * @module components/settings/HooksSection
 */

import { useState, useEffect, useCallback } from 'react'
import {
  X, Eye, PencilSimple, Trash,
} from '@phosphor-icons/react'
import { useV2Store } from '../../store/useV2Store'
import type { HookEvent, HookConfig } from '../../types/v2'
import { Toggle } from './Toggle'
import { s, HOOK_EVENTS, EVENT_LABELS, API_BASE } from './shared'

export function HooksSection() {
  const hookConfigs = useV2Store((s) => s.hookConfigs)
  const hookLogs = useV2Store((s) => s.hookLogs)
  const addHookConfig = useV2Store((s) => s.addHookConfig)
  const hookRunMode = useV2Store((s) => s.hookRunMode)
  const setHookRunMode = useV2Store((s) => s.setHookRunMode)
  const hooksAvailable = useV2Store((s) => s.hooksAvailable)
  const setHooksAvailable = useV2Store((s) => s.setHooksAvailable)
  const [importClaude, setImportClaude] = useState(true)
  const [hooksEnabled, setHooksEnabled] = useState(true)
  const [showLogs, setShowLogs] = useState(false)
  const [hookScope, setHookScope] = useState<'global' | 'project'>('global')
  const [showHookEditor, setShowHookEditor] = useState(false)
  const [saving, setSaving] = useState(false)


  useEffect(() => { fetchHooksConfig() }, [])

  const fetchHooksConfig = useCallback(async () => {
    // 已知功能不可用，跳过请求避免控制台 501 错误
    if (!useV2Store.getState().hooksAvailable) return

    try {
      const res = await fetch(`${API_BASE}/hooks`)
      if (res.status === 501) {
        setHooksAvailable(false)
        return
      }
      if (res.ok) {
        const data = await res.json()
        if (data.hooksByEvent) {
          const allHooks: HookConfig[] = []
          for (const hooks of Object.values(data.hooksByEvent) as HookConfig[][]) {
            allHooks.push(...hooks)
          }
          useV2Store.getState().setHookConfigs(allHooks)
        }
      }
    } catch (err) {
      console.warn('[HooksSection] 获取 Hook 配置失败:', err)
    }
  }, [])

  // Hook 编辑器表单状态
  const [editorEvent, setEditorEvent] = useState<HookEvent>('PreToolUse')
  const [editorType, setEditorType] = useState<'command' | 'prompt' | 'http' | 'agent'>('command')
  const [editorMatcher, setEditorMatcher] = useState('')
  const [editorExecMode, setEditorExecMode] = useState<'sync' | 'async' | 'asyncRewake'>('sync')
  const [editorScript, setEditorScript] = useState('')
  const [editorPrompt, setEditorPrompt] = useState('')
  const [editorUrl, setEditorUrl] = useState('')
  const [editorInstruction, setEditorInstruction] = useState('')

  const filteredHookConfigs = hookScope === 'global'
    ? hookConfigs.filter((h) => h.scope === 'global' || (!h.scope && (h.event === 'PreToolUse' || h.event === 'PostToolUse' || h.event === 'SessionStart' || h.event === 'SessionEnd')))
    : hookConfigs.filter((h) => h.scope === 'project' || (!h.scope && (h.event === 'Stop' || h.event === 'SubagentStop' || h.event === 'UserPromptSubmit' || h.event === 'AgentResponseComplete' || h.event === 'Notification' || h.event === 'ErrorOccurred')))

  const hooksByEvent = filteredHookConfigs.reduce<Record<string, HookConfig[]>>((acc, h) => {
    if (!acc[h.event]) acc[h.event] = []
    acc[h.event]!.push(h)
    return acc
  }, {})

  const handleSaveHook = async () => {
    const config: HookConfig = {
      event: editorEvent,
      type: editorType,
      matcher: editorMatcher || undefined,
      executionMode: editorExecMode,
      scope: hookScope,
    }
    if (editorType === 'command') config.command = { script: editorScript }
    else if (editorType === 'prompt') config.prompt = { prompt: editorPrompt }
    else if (editorType === 'http') config.http = { url: editorUrl }
    else if (editorType === 'agent') config.agent = { instruction: editorInstruction }

    addHookConfig(config)
    setSaving(true)
    try {
      await fetch(`${API_BASE}/hooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      })
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[HooksSection] 保存 Hook 配置失败:', err)
    }
    setSaving(false)
    setShowHookEditor(false)
    setEditorMatcher('')
    setEditorScript('')
    setEditorPrompt('')
    setEditorUrl('')
    setEditorInstruction('')
  }

  const handleDeleteHook = async (globalIndex: number) => {
    setSaving(true)
    try {
      const res = await fetch(`${API_BASE}/hooks/${globalIndex}`, { method: 'DELETE' })
      if (res.ok) {
        fetchHooksConfig()
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[HooksSection] 删除 Hook 失败:', err)
    }
    setSaving(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: '24px', display: 'flex', flexDirection: 'column', gap: 32 }}>
        {/* 全局/项目 Tab */}
        <div style={{ display: 'flex', borderBottom: '1px solid var(--color-border)' }}>
          {(['global', 'project'] as const).map((sc) => (
            <button
              key={sc}
              onClick={() => setHookScope(sc)}
              style={{
                flex: 1, padding: '6px 0', fontSize: 15, fontWeight: 500,
                transition: 'all 150ms ease', cursor: 'pointer',
                background: 'transparent',
                borderTopWidth: 0, borderRightWidth: 0, borderLeftWidth: 0, borderTopStyle: 'solid', borderRightStyle: 'solid', borderLeftStyle: 'solid', borderTopColor: 'transparent', borderRightColor: 'transparent', borderLeftColor: 'transparent',
                ...(hookScope === sc
                  ? { color: 'var(--color-text)', borderBottomWidth: 2, borderBottomStyle: 'solid', borderBottomColor: 'var(--color-accent)' }
                  : { color: 'var(--color-text-tertiary)', borderBottomWidth: 0, borderBottomStyle: 'solid', borderBottomColor: 'transparent' }),
              }}
            >
              {sc === 'global' ? '全局' : '项目'}
            </button>
          ))}
        </div>

        {/* Toggle 区 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>导入 ~/.claude/settings.json</div>
              <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>从用户根目录中的 Claude Code 配置文件导入 Hooks。</div>
            </div>
            <Toggle checked={importClaude} onChange={setImportClaude} />
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>启用 Hooks</div>
              <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>Agent Loop 在对应生命周期事件触发 Hook。</div>
            </div>
            <button
              onClick={() => setShowHookEditor(true)}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: 32, height: 32, borderRadius: 6,
                border: '1px solid var(--color-border)', cursor: 'pointer',
                background: 'var(--color-surface)', color: 'var(--color-text-secondary)',
                transition: 'all 150ms ease', flexShrink: 0,
              }}
            >
              <PencilSimple size={16} />
            </button>
            <Toggle checked={hooksEnabled} onChange={setHooksEnabled} />
          </div>

          {/* 运行方式 */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>运行方式</div>
              <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>选择 Hook 的执行环境。</div>
            </div>
            <select
              value={hookRunMode}
              onChange={(e) => setHookRunMode(e.target.value as 'sandbox' | 'local')}
              style={{
                padding: '6px 12px',
                borderRadius: 6,
                background: 'var(--color-input)',
                border: '1px solid var(--color-border)',
                fontSize: 15,
                color: 'var(--color-text)',
                outline: 'none',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <option value="sandbox">沙箱运行</option>
              <option value="local">本地自动运行</option>
            </select>
          </div>
        </div>

        {/* 分隔线 */}
        <div style={{ height: 1, background: 'var(--color-border)' }} />

        {/* Hooks 列表 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>已配置的 Hooks</div>
            <button
              onClick={() => setShowLogs(!showLogs)}
              style={{
                display: 'flex', alignItems: 'center', gap: 4,
                padding: '4px 8px', borderRadius: 6,
                fontSize: 15, transition: 'all 150ms ease', border: 'none', cursor: 'pointer',
                ...(showLogs
                  ? { color: 'var(--color-accent)', background: 'var(--color-accent-subtle)' }
                  : { color: 'var(--color-text-secondary)', background: 'transparent' }),
              }}
            >
              <Eye size={18} />
              {showLogs ? '查看配置' : '查看日志'}
            </button>
          </div>

          {!hooksAvailable ? (
            <div style={{ ...s.textSm, ...s.textTertiary, padding: '24px 0', textAlign: 'center' }}>
              Hooks 功能未启用（后端 HookRegistry 未配置）
            </div>
          ) : filteredHookConfigs.length === 0 ? (
            <div style={{ ...s.textSm, ...s.textTertiary, padding: '24px 0', textAlign: 'center' }}>暂无{hookScope === 'global' ? '全局' : '项目'}级 Hook 配置</div>
          ) : !showLogs ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {HOOK_EVENTS.map((event) => {
                const hooks = hooksByEvent[event]
                if (!hooks || hooks.length === 0) return null
                return (
                  <div key={event}>
                    <div style={{ ...s.textSm, ...s.medium, ...s.textTertiary, marginBottom: 6 }}>
                      {EVENT_LABELS[event]} ({hooks.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {hooks.map((hook, i) => (
                         <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 6, ...s.surface }}>
                            <span style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: hook.type === 'command' ? 'var(--color-accent)' : hook.type === 'prompt' ? 'var(--color-success)' : hook.type === 'http' ? 'var(--color-warning)' : 'var(--color-danger)' }} />
                            <span style={{ ...s.textSm, ...s.text, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {hook.type === 'command' ? hook.command?.script : hook.type === 'prompt' ? hook.prompt?.prompt : hook.type === 'http' ? hook.http?.url : hook.agent?.instruction}
                            </span>
                            {hook.matcher && <span style={{ ...s.text2xs, padding: '2px 6px', borderRadius: 4, ...s.canvas, ...s.textTertiary }}>{hook.matcher}</span>}
                            <span style={{ ...s.text2xs, padding: '2px 6px', borderRadius: 4, background: hookRunMode === 'sandbox' ? 'rgba(34, 197, 94, 0.1)' : 'rgba(59, 130, 246, 0.1)', color: hookRunMode === 'sandbox' ? 'var(--color-success)' : 'var(--color-accent)' }}>{hookRunMode === 'sandbox' ? '🛡️ 沙箱' : '💻 本地'}</span>
                            <span style={{ ...s.text2xs, ...s.textTertiary }}>{hook.executionMode ?? 'sync'}</span>
                            <button onClick={() => handleDeleteHook(i)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 2, display: 'flex', alignItems: 'center' }} title="删除"><Trash size={14} /></button>
                          </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {hookLogs.length === 0 ? (
                <div style={{ ...s.textSm, ...s.textTertiary, padding: '24px 0', textAlign: 'center' }}>暂无执行日志</div>
              ) : (
                [...hookLogs].reverse().slice(0, 20).map((log, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 6 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: log.decision === 'allow' ? 'var(--color-success)' : log.decision === 'deny' ? 'var(--color-danger)' : 'var(--color-text-tertiary)' }} />
                    <span style={{ ...s.textSm, ...s.textSecondary }}>{EVENT_LABELS[log.hookEvent] ?? log.hookEvent}</span>
                    <span style={{ ...s.text2xs, ...s.textTertiary }}>{log.duration}ms</span>
                    <span style={{ ...s.text2xs, ...s.textTertiary, marginLeft: 'auto' }}>{log.decision}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Hook 编辑对话框 */}
      {showHookEditor && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ width: 480, maxHeight: '80%', overflowY: 'auto', ...s.panel, borderRadius: 8, border: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 16, padding: 24, boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>编辑 Hook</div>
              <button onClick={() => setShowHookEditor(false)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
                <X size={20} />
              </button>
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>事件类型</label>
              <select
                value={editorEvent}
                onChange={(e) => setEditorEvent(e.target.value as HookEvent)}
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', cursor: 'pointer' }}
              >
                {HOOK_EVENTS.map((ev) => (
                  <option key={ev} value={ev}>{EVENT_LABELS[ev]}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>Hook 类型</label>
              <select
                value={editorType}
                onChange={(e) => setEditorType(e.target.value as 'command' | 'prompt' | 'http' | 'agent')}
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', cursor: 'pointer' }}
              >
                <option value="command">Command</option>
                <option value="prompt">Prompt</option>
                <option value="http">HTTP</option>
                <option value="agent">Agent</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>Matcher</label>
              <input
                type="text"
                value={editorMatcher}
                onChange={(e) => setEditorMatcher(e.target.value)}
                placeholder="工具名称匹配模式（可选）"
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>执行模式</label>
              <select
                value={editorExecMode}
                onChange={(e) => setEditorExecMode(e.target.value as 'sync' | 'async' | 'asyncRewake')}
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', cursor: 'pointer' }}
              >
                <option value="sync">Sync</option>
                <option value="async">Async</option>
                <option value="asyncRewake">Async Rewake</option>
              </select>
            </div>

            {editorType === 'command' && (
              <div>
                <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>脚本命令</label>
                <input
                  type="text"
                  value={editorScript}
                  onChange={(e) => setEditorScript(e.target.value)}
                  placeholder="Shell 脚本命令"
                  style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
                />
              </div>
            )}
            {editorType === 'prompt' && (
              <div>
                <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>Prompt 内容</label>
                <textarea
                  value={editorPrompt}
                  onChange={(e) => setEditorPrompt(e.target.value)}
                  placeholder="Prompt 文本"
                  rows={3}
                  style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', resize: 'vertical', fontFamily: 'inherit' }}
                />
              </div>
            )}
            {editorType === 'http' && (
              <div>
                <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>URL</label>
                <input
                  type="text"
                  value={editorUrl}
                  onChange={(e) => setEditorUrl(e.target.value)}
                  placeholder="https://..."
                  style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
                />
              </div>
            )}
            {editorType === 'agent' && (
              <div>
                <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>Agent 指令</label>
                <textarea
                  value={editorInstruction}
                  onChange={(e) => setEditorInstruction(e.target.value)}
                  placeholder="Agent 执行指令"
                  rows={3}
                  style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', resize: 'vertical', fontFamily: 'inherit' }}
                />
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
              <button
                onClick={() => setShowHookEditor(false)}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}
              >
                取消
              </button>
              <button
                onClick={handleSaveHook}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)' }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}