import { ReactFlowProvider } from '@xyflow/react'
import { useState, useEffect, useCallback } from 'react'
import {
  ChatCircle,
  Circle,
  CaretRight,
  CaretLeft,
} from '@phosphor-icons/react'
import { NodePanel } from './components/NodePanel'
import { FlowCanvas } from './components/FlowCanvas'
import { ChatPanel } from './components/ChatPanel'
import { SettingsPanel } from './components/SettingsPanel'
import { wsClient } from './services/ws-client'
import { errorReporter } from './services/error-reporter'
import { initSkillConfigsSubscription } from './config/skill-configs'
import { useSkillRegistryStore } from './store/useSkillRegistryStore'
import { useV2Store } from './store/useV2Store'
import { useFlowStore, initWsListeners, cleanupWsListeners } from './store/useFlowStore'
import { WORKFLOW_TEMPLATES, templateColors } from './components/settings/TemplateSection'

export default function App() {
  const [wsConnected, setWsConnected] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [rightPanelVisible, setRightPanelVisible] = useState(true)
  const activeTemplateId = useFlowStore((s) => s.activeTemplateId)
  const userTemplates = useFlowStore((s) => s.userTemplates)

  // ---- 角色选择 ----
  const [roles, setRoles] = useState<Array<{ id: string; name: string; color: string }>>([])
  const [showRoleDropdown, setShowRoleDropdown] = useState(false)
  const [selectedRoleId, setSelectedRoleIdLocal] = useState(useFlowStore.getState().selectedRoleId)

  const fetchRoles = useCallback(async () => {
    try {
      const res = await fetch('/api/agent-roles')
      if (res.ok) {
        const data = await res.json()
        const list = Array.isArray(data) ? data : data.roles ?? []
        setRoles(list.map((r: any) => ({ id: r.id, name: r.name, color: r.color })))
      }
    } catch {
      // 角色加载失败不阻塞
    }
  }, [])

  useEffect(() => {
    fetchRoles()
  }, [fetchRoles])

  // 监听 store 中 selectedRoleId 变化
  useEffect(() => {
    const unsub = useFlowStore.subscribe((state) => {
      setSelectedRoleIdLocal(state.selectedRoleId)
    })
    return unsub
  }, [])

  // 点击外部关闭角色下拉框
  useEffect(() => {
    if (!showRoleDropdown) return
    const handleClickOutside = () => setShowRoleDropdown(false)
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [showRoleDropdown])

  // 三栏宽度状态
  const [leftWidth, setLeftWidth] = useState(220)
  const [rightWidth, setRightWidth] = useState(340)
  const [resizing, setResizing] = useState<'left' | 'right' | null>(null)

  useEffect(() => {
    // 初始化错误上报器（全局 onerror / onunhandledrejection 已在构造时安装）
    // 可在此设置远程端点：errorReporter.setEndpoint('/api/errors')

    // 初始化 skill-configs 与 useSkillRegistryStore 的订阅关系
    initSkillConfigsSubscription()

    // 初始化 Skill 注册表（从后端 API 加载）
    useSkillRegistryStore.getState().initialize()

    // 初始化用户设置（从后端加载持久化的开关状态）
    useV2Store.getState().fetchUserSettings()

    // P2-11 修复：按需初始化 WebSocket 事件监听器（而非 import 时自动注册）
    initWsListeners()

    wsClient.connect()
    const unsub = wsClient.on('connected', () => setWsConnected(true))
    const unsub2 = wsClient.on('disconnected', () => setWsConnected(false))
    return () => { unsub(); unsub2(); wsClient.disconnect(); errorReporter.destroy(); cleanupWsListeners() }
  }, [])

  // 拖动分隔条逻辑
  const handleResizeStart = (e: React.MouseEvent, side: 'left' | 'right') => {
    e.preventDefault()
    setResizing(side)

    const startX = e.clientX
    const startLeft = leftWidth
    const startRight = rightWidth

    const handleMouseMove = (e: MouseEvent) => {
      if (side === 'left') {
        const delta = e.clientX - startX
        const newWidth = Math.min(360, Math.max(160, startLeft + delta))
        setLeftWidth(newWidth)
      } else {
        const delta = startX - e.clientX
        const newWidth = Math.min(500, Math.max(240, startRight + delta))
        setRightWidth(newWidth)
      }
    }

    const handleMouseUp = () => {
      setResizing(null)
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }

  return (
    <ReactFlowProvider>
      <div className="flex w-full h-full bg-canvas">
        {/* 左栏 - 节点仓库 */}
        <aside
          style={{ width: leftWidth }}
          className="h-full bg-panel border-r border-border flex-shrink-0 overflow-hidden"
        >
          <NodePanel onOpenSettings={() => setSettingsOpen(true)} />
        </aside>

        {/* 分隔条1 - 左栏与中栏之间 */}
        <div className="resizer" onMouseDown={(e) => handleResizeStart(e, 'left')} />

        {/* 中栏 - 画布 */}
        <main className="flex-1 h-full min-w-[300px] relative">
          <FlowCanvas />
        </main>

        {/* 分隔条2 - 中栏与右栏之间 */}
        <div className="resizer" onMouseDown={(e) => handleResizeStart(e, 'right')} />

        {/* 右栏 - AI 对话 */}
        {rightPanelVisible ? (
          <aside
            style={{ width: rightWidth }}
            className="h-full bg-panel border-l border-border flex-shrink-0 flex flex-col overflow-hidden"
          >
            {/* 右栏头部 */}
            <div className="panel-header" style={{ position: 'relative' }}>
              <div
                style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
                onClick={(e) => { e.stopPropagation(); setShowRoleDropdown(!showRoleDropdown) }}
              >
                <ChatCircle size={15} weight="fill" className="text-accent" />
                <span className="text-sm font-medium text-text">
                  {selectedRoleId ? (roles.find(r => r.id === selectedRoleId)?.name ?? 'Chat') : 'Chat'}
                </span>
                {showRoleDropdown && (
                  <div
                    style={{
                      position: 'absolute', top: '100%', left: 0, marginTop: 4,
                      minWidth: 200, maxHeight: 280, overflowY: 'auto',
                      background: 'var(--color-panel)', border: '1px solid var(--color-border)',
                      borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,0.3)', zIndex: 200,
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div
                      onClick={() => { useFlowStore.getState().setSelectedRoleId(''); setShowRoleDropdown(false) }}
                      style={{
                        padding: '8px 12px', cursor: 'pointer', fontSize: 13,
                        background: !selectedRoleId ? 'var(--color-hover)' : 'transparent',
                        color: 'var(--color-text)',
                      }}
                    >
                      默认（无角色）
                    </div>
                    {roles.map(role => (
                      <div
                        key={role.id}
                        onClick={() => { useFlowStore.getState().setSelectedRoleId(role.id); setShowRoleDropdown(false) }}
                        style={{
                          padding: '8px 12px', cursor: 'pointer', fontSize: 13,
                          display: 'flex', alignItems: 'center', gap: 8,
                          background: selectedRoleId === role.id ? 'var(--color-hover)' : 'transparent',
                          color: 'var(--color-text)',
                        }}
                      >
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: role.color, flexShrink: 0 }} />
                        {role.name}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="ml-auto flex items-center gap-2">
                {(() => {
                  if (!activeTemplateId) return null
                  const allTemplates = [...WORKFLOW_TEMPLATES, ...userTemplates]
                  const tpl = allTemplates.find(t => t.id === activeTemplateId)
                  if (!tpl) return null
                  const color = templateColors[activeTemplateId] ?? 'var(--color-accent)'
                  return (
                    <span
                      style={{
                        fontSize: 11,
                        padding: '1px 6px',
                        borderRadius: 3,
                        background: color,
                        color: 'var(--color-bg)',
                        opacity: 0.85,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {tpl.name}
                    </span>
                  )
                })()}
                <div title={wsConnected ? 'Connected' : 'Disconnected'}>
                  <Circle size={6} weight="fill" className={wsConnected ? 'text-success' : 'text-danger'} />
                </div>
              </div>
              <button
                onClick={() => setRightPanelVisible(false)}
                className="flex items-center justify-center w-6 h-6 rounded hover:bg-hover text-text-secondary hover:text-text"
                title="隐藏右侧栏"
                style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)' }}
              >
                <CaretRight size={14} weight="bold" />
              </button>
            </div>
            <section className="flex-1 overflow-hidden">
              <ChatPanel />
            </section>
          </aside>
        ) : (
          <div className="h-full border-l border-border flex-shrink-0 flex flex-col bg-panel w-10">
            <div className="panel-header flex items-center justify-end px-2">
              <button
                onClick={() => setRightPanelVisible(true)}
                className="flex items-center justify-center w-6 h-6 rounded hover:bg-hover text-text-secondary hover:text-text"
                title="展现右侧栏"
              >
                <CaretLeft size={14} weight="bold" />
              </button>
            </div>
          </div>
        )}
      </div>
      {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
    </ReactFlowProvider>
  )
}
