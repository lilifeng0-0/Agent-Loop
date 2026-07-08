/**
 * MCP 服务器设置区域
 *
 * 管理 MCP 服务器导入配置和服务器列表。
 * 支持全局启用/停止开关、编辑服务器配置。
 * @module components/settings/McpSection
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { Circle, Trash, Pencil, Plug } from '@phosphor-icons/react'
import { useV2Store } from '../../store/useV2Store'
import { MCPServerPanel } from '../MCPServerPanel'
import { Toggle } from './Toggle'
import { s, API_BASE } from './shared'
import type { MCPServerConfigForm, MCPTransportType } from '../../types/v2'

// ===== 编辑服务器对话框 =====

/** 编辑 MCP 服务器配置对话框 */
function EditServerDialog({ serverName, onClose }: { serverName: string; onClose: () => void }) {
  const [transportType, setTransportType] = useState<MCPTransportType>('stdio')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  // hover 状态
  const [cancelHover, setCancelHover] = useState(false)
  const [saveHover, setSaveHover] = useState(false)
  const [saveActive, setSaveActive] = useState(false)
  const [stdioHover, setStdioHover] = useState(false)
  const [sseHover, setSseHover] = useState(false)

  // 加载当前服务器配置
  useEffect(() => {
    const loadConfig = async () => {
      try {
        const res = await fetch(`${API_BASE}/mcp/servers/${encodeURIComponent(serverName)}/config`)
        if (res.ok) {
          const config = await res.json()
          if (config.transportType) setTransportType(config.transportType)
          if (config.command) setCommand(config.command)
          if (config.args && Array.isArray(config.args)) setArgs(config.args.join(' '))
          if (config.endpoint) setEndpoint(config.endpoint)
        }
      } catch {
        // 配置加载失败，使用默认值
      }
    }
    loadConfig()
  }, [serverName])

  /** 提交更新服务器配置 */
  const handleSubmit = useCallback(async () => {
    if (!serverName.trim()) return

    setIsSubmitting(true)

    const config: Partial<MCPServerConfigForm> = {
      transportType,
      command: transportType === 'stdio' ? command.trim() : undefined,
      args: transportType === 'stdio' && args.trim() ? args.trim().split(/\s+/) : undefined,
      endpoint: transportType === 'sse' ? endpoint.trim() : undefined,
    }

    try {
      const res = await fetch(`${API_BASE}/mcp/servers/${encodeURIComponent(serverName)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      })

      if (res.ok) {
        onClose()
      }
    } catch {
      console.warn('[McpSection] 更新 MCP 服务器配置失败')
    }

    setIsSubmitting(false)
  }, [serverName, transportType, command, args, endpoint, onClose])

  return (
    <div style={{ position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)' }}>
      <div style={{ width: 360 }}>
        <div style={{ background: 'var(--color-panel)', borderRadius: 6, border: '1px solid var(--color-border)' }}>
          <div style={{ padding: '16px 20px', borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: 'var(--color-border)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text)' }}>编辑 MCP 服务器</span>
            <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)', marginLeft: 4 }}>{serverName}</span>
          </div>

          {/* 表单 */}
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 6 }}>传输方式</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => setTransportType('stdio')}
                  onMouseEnter={() => setStdioHover(true)}
                  onMouseLeave={() => setStdioHover(false)}
                  style={{
                    flex: 1,
                    padding: '10px 12px',
                    borderRadius: 6,
                    fontSize: 13,
                    fontWeight: 500,
                    transition: 'all 150ms ease',
                    cursor: 'pointer',
                    font: 'inherit',
                    ...(transportType === 'stdio'
                      ? { background: 'var(--color-accent-subtle, rgba(59, 130, 246, 0.1))', color: 'var(--color-accent)', border: '1px solid rgba(59, 130, 246, 0.3)' }
                      : { background: 'var(--color-canvas)', color: 'var(--color-text-secondary)', border: stdioHover ? '1px solid rgba(59, 130, 246, 0.5)' : '1px solid var(--color-border)' }),
                  }}
                >
                  stdio
                </button>
                <button
                  onClick={() => setTransportType('sse')}
                  onMouseEnter={() => setSseHover(true)}
                  onMouseLeave={() => setSseHover(false)}
                  style={{
                    flex: 1,
                    padding: '10px 12px',
                    borderRadius: 6,
                    fontSize: 13,
                    fontWeight: 500,
                    transition: 'all 150ms ease',
                    cursor: 'pointer',
                    font: 'inherit',
                    ...(transportType === 'sse'
                      ? { background: 'var(--color-accent-subtle, rgba(59, 130, 246, 0.1))', color: 'var(--color-accent)', border: '1px solid rgba(59, 130, 246, 0.3)' }
                      : { background: 'var(--color-canvas)', color: 'var(--color-text-secondary)', border: sseHover ? '1px solid rgba(59, 130, 246, 0.5)' : '1px solid var(--color-border)' }),
                  }}
                >
                  SSE
                </button>
              </div>
            </div>

            {/* stdio 配置 */}
            {transportType === 'stdio' && (
              <>
                <div>
                  <label style={{ display: 'block', fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 4 }}>启动命令</label>
                  <input
                    type="text"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx"
                    style={{ width: '100%', padding: '10px 16px', borderRadius: 6, background: 'var(--color-canvas)', border: '1px solid var(--color-border)', fontSize: 14, color: 'var(--color-text)', outline: 'none', transition: 'background-color 150ms ease' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 4 }}>命令参数（空格分隔）</label>
                  <input
                    type="text"
                    value={args}
                    onChange={(e) => setArgs(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-memory"
                    style={{ width: '100%', padding: '10px 16px', borderRadius: 6, background: 'var(--color-canvas)', border: '1px solid var(--color-border)', fontSize: 14, color: 'var(--color-text)', outline: 'none', transition: 'background-color 150ms ease' }}
                  />
                </div>
              </>
            )}

            {/* SSE 配置 */}
            {transportType === 'sse' && (
              <div>
                <label style={{ display: 'block', fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 4 }}>端点 URL</label>
                <input
                  type="text"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  placeholder="http://localhost:8080/sse"
                  style={{ width: '100%', padding: '10px 16px', borderRadius: 6, background: 'var(--color-canvas)', border: '1px solid var(--color-border)', fontSize: 14, color: 'var(--color-text)', outline: 'none', transition: 'background-color 150ms ease' }}
                />
              </div>
            )}
          </div>

          {/* 操作按钮 */}
          <div style={{ padding: '16px 20px', borderTop: '1px solid var(--color-border)', display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
            <button
              onClick={onClose}
              onMouseEnter={() => setCancelHover(true)}
              onMouseLeave={() => setCancelHover(false)}
              style={{
                padding: '10px 20px',
                borderRadius: 6,
                fontSize: 13,
                color: cancelHover ? 'var(--color-text)' : 'var(--color-text-secondary)',
                background: 'var(--color-canvas)',
                border: '1px solid var(--color-border)',
                transition: 'all 150ms ease',
                cursor: 'pointer',
                font: 'inherit',
              }}
            >
              取消
            </button>
            <button
              onClick={handleSubmit}
              disabled={isSubmitting}
              onMouseEnter={() => setSaveHover(true)}
              onMouseLeave={() => setSaveHover(false)}
              onMouseDown={() => setSaveActive(true)}
              onMouseUp={() => setSaveActive(false)}
              style={{
                padding: '10px 20px',
                borderRadius: 6,
                fontSize: 13,
                color: 'var(--color-text-on-accent)',
                background: 'var(--color-accent)',
                border: 'none',
                transition: 'all 150ms ease',
                cursor: isSubmitting ? 'not-allowed' : 'pointer',
                font: 'inherit',
                opacity: isSubmitting ? 0.4 : 1,
                filter: saveActive ? 'brightness(0.9)' : saveHover ? 'brightness(1.1)' : 'none',
              }}
            >
              {isSubmitting ? '保存中...' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ===== 主组件 =====

interface MCPToolInfo {
  serverName: string
  toolName: string
  prefixedName: string
  description: string
  enabled: boolean
}

export function McpSection() {
  const mcpServers = useV2Store((s) => s.mcpServers)
  const setMcpServers = useV2Store((s) => s.setMcpServers)
  const mcpEnabled = useV2Store((s) => s.mcpEnabled)
  const setMcpEnabled = useV2Store((s) => s.setMcpEnabled)
  const mcpEditingServer = useV2Store((s) => s.mcpEditingServer)
  const setMcpEditingServer = useV2Store((s) => s.setMcpEditingServer)
  const [importClaudeMcp, setImportClaudeMcp] = useState(true)
  const [importProjectMcp, setImportProjectMcp] = useState(true)
  const [toggleLoading, setToggleLoading] = useState(false)
  const [tools, setTools] = useState<MCPToolInfo[]>([])
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** 获取 MCP 概览（含 enabled 状态和服务器列表） */
  const fetchMcpOverview = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/mcp`)
      if (res.ok) {
        const data = await res.json()
        if (typeof data.enabled === 'boolean') {
          setMcpEnabled(data.enabled)
        }
        const servers = Array.isArray(data.servers) ? data.servers : []
        setMcpServers(servers)
      }
    } catch (err) {
      console.warn('[McpSection] 获取 MCP 概览失败:', err)
    }
  }, [setMcpServers, setMcpEnabled])

  /** 获取 MCP 服务器列表 */
  const fetchMcpServers = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/mcp/servers`)
      if (res.ok) {
        const data = await res.json()
        const servers = Array.isArray(data) ? data : Array.isArray(data.servers) ? data.servers : []
        setMcpServers(servers)
      }
    } catch (err) {
      console.warn('[McpSection] 获取 MCP 服务器列表失败:', err)
    }
  }, [setMcpServers])

  /** 获取 MCP 工具列表 */
  const fetchMcpTools = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/mcp/tools`)
      if (res.ok) {
        const data = await res.json()
        setTools(data.tools ?? [])
      }
    } catch (err) {
      console.warn('[McpSection] 获取 MCP 工具列表失败:', err)
    }
  }, [])

  useEffect(() => {
    fetchMcpOverview()
    fetchMcpTools()
    retryRef.current = setTimeout(() => { fetchMcpOverview(); fetchMcpTools() }, 5000)
    return () => { if (retryRef.current) clearTimeout(retryRef.current) }
  }, [fetchMcpTools])

  /** 切换工具启用/禁用状态 */
  const handleToggleTool = async (tool: MCPToolInfo) => {
    try {
      await fetch(`${API_BASE}/mcp/tools/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolName: tool.prefixedName, enabled: !tool.enabled }),
      })
      fetchMcpTools()
    } catch (err) {
      console.warn('[McpSection] 切换工具状态失败:', err)
    }
  }

  /** 全局 MCP 启用/停止切换 */
  const handleToggleGlobal = useCallback(async (checked: boolean) => {
    if (toggleLoading) return
    setToggleLoading(true)
    try {
      const res = await fetch(`${API_BASE}/mcp/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: checked }),
      })
      if (res.ok) {
        setMcpEnabled(checked)
        // 启用时重新获取服务器列表
        if (checked) {
          setTimeout(() => { fetchMcpServers() }, 1000)
        } else {
          setMcpServers([])
        }
      }
    } catch (err) {
      console.warn('[McpSection] 切换 MCP 全局状态失败:', err)
    }
    setToggleLoading(false)
  }, [setMcpEnabled, setMcpServers, fetchMcpServers])

  /** 删除服务器 */
  const handleDeleteServer = async (serverName: string) => {
    try {
      const res = await fetch(`${API_BASE}/mcp/servers/${encodeURIComponent(serverName)}`, { method: 'DELETE' })
      if (res.ok) {
        fetchMcpServers()
      }
    } catch (err) {
      console.warn('[McpSection] 删除 MCP 服务器失败:', err)
    }
  }

  const handleToggleImportClaude = async (checked: boolean) => {
    setImportClaudeMcp(checked)
    try {
      await fetch(`${API_BASE}/mcp/import-settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'claude', enabled: checked }),
      })
      if (checked) fetchMcpServers()
    } catch (err) {
      console.warn('[McpSection] 切换 Claude MCP 导入失败:', err)
    }
  }

  const handleToggleImportProject = async (checked: boolean) => {
    setImportProjectMcp(checked)
    try {
      await fetch(`${API_BASE}/mcp/import-settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'project', enabled: checked }),
      })
      if (checked) fetchMcpServers()
    } catch (err) {
      console.warn('[McpSection] 切换项目 MCP 导入失败:', err)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 32 }}>
        {/* ─── 全局启用/停止开关 ─── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Plug size={16} style={{ color: mcpEnabled ? 'var(--color-accent)' : 'var(--color-text-tertiary)' }} />
              <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>MCP 功能</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ ...s.text2xs, color: mcpEnabled ? 'var(--color-success)' : 'var(--color-text-tertiary)' }}>
                {toggleLoading ? '切换中...' : mcpEnabled ? '已启用' : '已停止'}
              </span>
              <Toggle checked={mcpEnabled} onChange={handleToggleGlobal} />
            </div>
          </div>
        </div>

        <div style={{ height: 1, background: 'var(--color-border)' }} />

        {/* ─── 导入设置 ─── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>导入设置</div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, opacity: mcpEnabled ? 1 : 0.5, pointerEvents: mcpEnabled ? 'auto' : 'none' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...s.textSm, ...s.textSecondary }}>~/.claude/mcp.json</div>
              <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>用户级 Claude Code MCP 配置文件。</div>
            </div>
            <Toggle checked={importClaudeMcp} onChange={handleToggleImportClaude} />
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, opacity: mcpEnabled ? 1 : 0.5, pointerEvents: mcpEnabled ? 'auto' : 'none' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...s.textSm, ...s.textSecondary }}>项目级 .mcp.json</div>
              <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>项目根目录下的 MCP 配置文件。</div>
            </div>
            <Toggle checked={importProjectMcp} onChange={handleToggleImportProject} />
          </div>
        </div>

        <div style={{ height: 1, background: 'var(--color-border)' }} />

        {/* ─── MCP Servers 列表 ─── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, opacity: mcpEnabled ? 1 : 0.5 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>MCP Servers</div>
            <span style={{ ...s.textSm, ...s.textTertiary }}>{mcpServers.length} 个</span>
          </div>

          {mcpServers.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {mcpServers.map((server) => (
                <div key={server.serverName} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', borderRadius: 6, ...s.surface }}>
                  <Circle
                    size={11}
                    weight="fill"
                    style={{ flexShrink: 0, color: server.status === 'connected' ? 'var(--color-success)' : server.status === 'connecting' ? 'var(--color-warning)' : server.status === 'error' ? 'var(--color-danger)' : 'var(--color-text-tertiary)' }}
                  />
                  <span style={{ ...s.textSm, ...s.text, flex: 1 }}>{server.serverName}</span>
                  <span style={{ ...s.text2xs, ...s.textTertiary }}>{server.toolCount} 工具</span>
                  <span style={{ ...s.text2xs, ...s.textTertiary }}>{server.resourceCount} 资源</span>
                  <button
                    onClick={() => setMcpEditingServer(server.serverName)}
                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 2, display: 'flex', alignItems: 'center' }}
                    title="编辑"
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    onClick={() => handleDeleteServer(server.serverName)}
                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)', padding: 2, display: 'flex', alignItems: 'center' }}
                    title="删除"
                  >
                    <Trash size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ height: 1, background: 'var(--color-border)' }} />

        {/* ─── MCP Tools 列表（能力启用/禁用）── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, opacity: mcpEnabled ? 1 : 0.5 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>MCP Tools</div>
            <span style={{ ...s.textSm, ...s.textTertiary }}>{tools.length} 个</span>
          </div>

          {tools.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {tools.map((tool) => (
                <div key={tool.prefixedName} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', borderRadius: 6, ...s.surface }}>
                  <Circle
                    size={11}
                    weight="fill"
                    style={{ flexShrink: 0, color: tool.enabled ? 'var(--color-success)' : 'var(--color-text-tertiary)' }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ ...s.textSm, ...s.text }}>{tool.toolName}</div>
                    <div style={{ ...s.text2xs, ...s.textTertiary, marginTop: 2 }}>{tool.serverName} - {tool.description?.slice(0, 60)}{tool.description?.length > 60 ? '...' : ''}</div>
                  </div>
                  <button
                    onClick={() => handleToggleTool(tool)}
                    style={{
                      width: 40, height: 22, borderRadius: 11, border: 'none', cursor: 'pointer',
                      background: tool.enabled ? '#4ECDC4' : 'var(--color-border)',
                      position: 'relative', transition: 'background 0.2s',
                    }}
                    title={tool.enabled ? '禁用此工具' : '启用此工具'}
                  >
                    <span style={{
                      width: 18, height: 18, borderRadius: '50%', background: 'white',
                      position: 'absolute', top: 2, left: tool.enabled ? 20 : 2,
                      transition: 'left 0.2s',
                    }} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <MCPServerPanel />
      </div>

      {/* ─── 编辑服务器对话框 ─── */}
      {mcpEditingServer && (
        <EditServerDialog
          serverName={mcpEditingServer}
          onClose={() => {
            setMcpEditingServer(null)
            fetchMcpServers()
          }}
        />
      )}
    </div>
  )
}
