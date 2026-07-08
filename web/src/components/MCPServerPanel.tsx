/**
 * MCP 服务器管理面板
 *
 * 显示已连接的 MCP 服务器列表，支持：
 * - 实时状态更新（WebSocket mcp:status 事件）
 * - 添加 MCP 服务器配置（stdio/SSE 两种传输方式）
 * - 移除 MCP 服务器
 * - 点击服务器卡片展开工具列表
 *
 * @module components/MCPServerPanel
 */

import { useState, useEffect, useCallback } from 'react'
import { useV2Store } from '../store/useV2Store'
import { wsClient } from '../services/ws-client'
import { MCPServerCard } from './MCPServerCard'
import type { MCPServerConfigForm, MCPTransportType } from '../types/v2'

// ===== V2 WebSocket 事件常量 =====

const V2_WS_EVENTS = {
  MCP_STATUS: 'mcp:status',
  MCP_TOOLS_UPDATED: 'mcp:tools_updated',
} as const

// ===== 骨架屏组件 =====

/** MCP 服务器卡片骨架屏 */
function MCPServerCardSkeleton() {
  return (
    <div className="animate-pulse" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px' }}>
      <div style={{ width: 8, height: 8, borderRadius: 6, background: 'var(--color-border)' }} />
      <div style={{ height: 14, width: 96, borderRadius: 6, background: 'var(--color-border)' }} />
      <div style={{ marginLeft: 'auto', height: 16, width: 40, borderRadius: 6, background: 'var(--color-border)' }} />
      <div style={{ height: 16, width: 32, borderRadius: 6, background: 'var(--color-border)' }} />
    </div>
  )
}

// ===== 添加服务器对话框 =====

/** 添加 MCP 服务器对话框 */
function AddServerDialog() {
  const setMcpShowAddDialog = useV2Store((s) => s.setMcpShowAddDialog)


  // 表单状态
  const [serverName, setServerName] = useState('')
  const [transportType, setTransportType] = useState<MCPTransportType>('stdio')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  // hover 状态
  const [cancelHover, setCancelHover] = useState(false)
  const [addHover, setAddHover] = useState(false)
  const [addActive, setAddActive] = useState(false)
  const [stdioHover, setStdioHover] = useState(false)
  const [sseHover, setSseHover] = useState(false)

  /** 提交添加服务器 */
  const handleSubmit = useCallback(async () => {
    if (!serverName.trim()) return
    if (transportType === 'stdio' && !command.trim()) return
    if (transportType === 'sse' && !endpoint.trim()) return

    setIsSubmitting(true)

    const config: MCPServerConfigForm = {
      serverName: serverName.trim(),
      transportType,
      command: transportType === 'stdio' ? command.trim() : undefined,
      args: transportType === 'stdio' && args.trim() ? args.trim().split(/\s+/) : undefined,
      endpoint: transportType === 'sse' ? endpoint.trim() : undefined,
    }

    try {
      // 通知后端
      const res = await fetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      })

      if (res.ok) {
        // 后端成功添加，状态将通过 WebSocket 事件更新
      }
    } catch {
      // 后端不可用，无法添加 MCP 服务器
      console.warn('[MCPServerPanel] 后端不可用，无法添加 MCP 服务器')
    }

    setIsSubmitting(false)
    setMcpShowAddDialog(false)
  }, [serverName, transportType, command, args, endpoint, setMcpShowAddDialog])

  const isDisabled = isSubmitting || !serverName.trim()

  return (
    <div style={{ position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)' }}>
      <div style={{ width: 360 }}>
        <div style={{ background: 'var(--color-panel)', borderRadius: 6, border: '1px solid var(--color-border)' }}>
          <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text)' }}>添加 MCP 服务器</span>
          </div>

          {/* 表单 */}
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 6 }}>服务器名称</label>
              <input
                type="text"
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
                placeholder="my-server"
                style={{ width: '100%', padding: '10px 16px', borderRadius: 6, background: 'var(--color-canvas)', border: '1px solid var(--color-border)', fontSize: 14, color: 'var(--color-text)', outline: 'none', transition: 'background-color 150ms ease' }}
              />
            </div>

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
              onClick={() => setMcpShowAddDialog(false)}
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
              disabled={isDisabled}
              onMouseEnter={() => setAddHover(true)}
              onMouseLeave={() => setAddHover(false)}
              onMouseDown={() => setAddActive(true)}
              onMouseUp={() => setAddActive(false)}
              style={{
                padding: '10px 20px',
                borderRadius: 6,
                fontSize: 13,
                color: 'var(--color-text-on-accent)',
                background: 'var(--color-accent)',
                border: 'none',
                transition: 'all 150ms ease',
                cursor: isDisabled ? 'not-allowed' : 'pointer',
                font: 'inherit',
                opacity: isDisabled ? 0.4 : 1,
                filter: addActive ? 'brightness(0.9)' : addHover ? 'brightness(1.1)' : 'none',
              }}
            >
              {isSubmitting ? '添加中...' : '添加'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ===== 主组件 =====

export function MCPServerPanel() {
  const mcpServers = useV2Store((s) => s.mcpServers)
  const mcpLoading = useV2Store((s) => s.mcpLoading)
  const mcpShowAddDialog = useV2Store((s) => s.mcpShowAddDialog)
  const mcpEnabled = useV2Store((s) => s.mcpEnabled)
  const setMcpLoading = useV2Store((s) => s.setMcpLoading)
  const setMcpServers = useV2Store((s) => s.setMcpServers)
  const setMcpServerTools = useV2Store((s) => s.setMcpServerTools)
  const updateMcpServerStatus = useV2Store((s) => s.updateMcpServerStatus)
  const setMcpShowAddDialog = useV2Store((s) => s.setMcpShowAddDialog)

  // 添加按钮 hover/active 状态
  const [addBtnHover, setAddBtnHover] = useState(false)
  const [addBtnActive, setAddBtnActive] = useState(false)

  // 初始化加载 MCP 服务器列表
  useEffect(() => {
    fetchMCPServers()
  }, [])

  // 注册 WebSocket 事件监听
  useEffect(() => {
    const unsubs = [
      // MCP 服务器状态变更
      wsClient.on(V2_WS_EVENTS.MCP_STATUS, (data) => {
        const d = data as {
          serverName: string
          status: string
          toolCount: number
          resourceCount: number
          promptCount: number
        }
        updateMcpServerStatus(
          d.serverName,
          d.status as 'connecting' | 'connected' | 'disconnected' | 'error',
          d.toolCount,
          d.resourceCount,
          d.promptCount
        )
      }),

      // MCP 工具列表更新
      wsClient.on(V2_WS_EVENTS.MCP_TOOLS_UPDATED, (data) => {
        const d = data as {
          serverName: string
          tools: Array<{ name: string; description: string }>
        }
        setMcpServerTools(d.serverName, d.tools)
      }),
    ]

    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [updateMcpServerStatus, setMcpServerTools])

  /** 加载 MCP 服务器列表 */
  const fetchMCPServers = useCallback(async () => {
    setMcpLoading(true)
    try {
      const res = await fetch('/api/mcp/servers')
      if (res.ok) {
        const data = await res.json()
        // /api/mcp/servers 返回裸数组，/api/mcp 返回 {servers:[], enabled:boolean}
        const servers = Array.isArray(data) ? data : Array.isArray(data.servers) ? data.servers : []
        setMcpServers(servers)
      }
    } catch {
      // 后端不可用，保持空状态
      console.warn('[MCPServerPanel] 后端不可用，无法获取 MCP 服务器列表')
      setMcpServers([])
    }
    setMcpLoading(false)
  }, [setMcpLoading, setMcpServers, setMcpServerTools])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 标题栏 */}
      <div style={{ height: 40, padding: '0 8px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: 8, background: 'var(--color-panel)', fontSize: 16, fontWeight: 500, color: 'var(--color-text)', flexShrink: 0 }}>
        <span style={{ color: 'var(--color-text)' }}>MCP</span>
        <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>
          {mcpServers.length} 个服务器
        </span>
      </div>

      {/* 服务器列表 */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {/* 骨架屏加载模式 */}
        {mcpLoading ? (
          <>
            <MCPServerCardSkeleton />
            <MCPServerCardSkeleton />
            <MCPServerCardSkeleton />
          </>
        ) : mcpServers.length === 0 ? (
          /* 空状态 */
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
            <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
              <div style={{ fontSize: 22, marginBottom: 8 }}>🔌</div>
              <div style={{ fontSize: 14 }}>暂无 MCP 服务器</div>
              <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                点击下方按钮添加 MCP 服务器
              </div>
            </div>
          </div>
        ) : (
          /* 服务器卡片列表 */
          mcpServers.map((server) => (
            <MCPServerCard key={server.serverName} server={server} />
          ))
        )}
      </div>

      {/* 底部操作栏 */}
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--color-border)', opacity: mcpEnabled ? 1 : 0.5 }}>
        <button
          onClick={() => mcpEnabled && setMcpShowAddDialog(true)}
          onMouseEnter={() => setAddBtnHover(true)}
          onMouseLeave={() => setAddBtnHover(false)}
          onMouseDown={() => setAddBtnActive(true)}
          onMouseUp={() => setAddBtnActive(false)}
          disabled={!mcpEnabled}
          style={{
            width: '100%',
            padding: '12px 0',
            borderRadius: 6,
            fontSize: 14,
            fontWeight: 500,
            background: 'var(--color-accent)',
            color: 'var(--color-text-on-accent)',
            border: 'none',
            cursor: mcpEnabled ? 'pointer' : 'not-allowed',
            font: 'inherit',
            transition: 'all 150ms ease',
            filter: addBtnActive ? 'brightness(0.9)' : addBtnHover ? 'brightness(1.1)' : 'none',
          }}
        >
          添加服务器
        </button>
      </div>

      {/* 添加服务器对话框 */}
      {mcpShowAddDialog && <AddServerDialog />}
    </div>
  )
}
