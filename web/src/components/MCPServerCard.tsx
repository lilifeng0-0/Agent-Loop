/**
 * MCP 服务器卡片组件
 *
 * 显示单个 MCP 服务器的状态信息，点击可展开查看工具列表。
 *
 * @module components/MCPServerCard
 */

import { useState, useMemo } from 'react'
import { Pencil } from '@phosphor-icons/react'
import { useV2Store } from '../store/useV2Store'
import type { MCPServerInfo } from '../types/v2'

/** 连接状态配置 */
const STATUS_CONFIG: Record<string, { label: string; color: string; bgColor: string; dotColor: string; dotAnimate?: string }> = {
  connected: { label: '已连接', color: 'var(--color-success)', bgColor: 'rgba(34, 197, 94, 0.1)', dotColor: 'var(--color-success)' },
  connecting: { label: '连接中', color: 'var(--color-warning)', bgColor: 'rgba(245, 158, 11, 0.1)', dotColor: 'var(--color-warning)', dotAnimate: 'animate-pulse' },
  disconnected: { label: '已断开', color: 'var(--color-text-secondary)', bgColor: 'rgba(156, 163, 175, 0.1)', dotColor: 'rgb(156, 163, 175)' },
  error: { label: '错误', color: 'var(--color-danger)', bgColor: 'rgba(239, 68, 68, 0.1)', dotColor: 'var(--color-danger)' },
}

/** MCP 服务器卡片属性 */
interface MCPServerCardProps {
  /** 服务器信息 */
  server: MCPServerInfo
}

export function MCPServerCard({ server }: MCPServerCardProps) {
  const [expanded, setExpanded] = useState(false)

  // hover 状态
  const [cardHover, setCardHover] = useState(false)
  const [removeHover, setRemoveHover] = useState(false)
  const [editHover, setEditHover] = useState(false)

  // 从 store 获取工具列表和操作方法（不在 selector 中 ?? []，避免无限循环）
  const serverToolsData = useV2Store((s) => s.mcpServerTools[server.serverName])
  const serverTools = useMemo(() => serverToolsData ?? [], [serverToolsData])
  const expandedServer = useV2Store((s) => s.mcpExpandedServer)
  const setExpandedServer = useV2Store((s) => s.setMcpExpandedServer)
  const removeMcpServer = useV2Store((s) => s.removeMcpServer)
  const setMcpEditingServer = useV2Store((s) => s.setMcpEditingServer)

  // 状态配置
  const statusCfg: { label: string; color: string; bgColor: string; dotColor: string; dotAnimate?: string } = STATUS_CONFIG[server.status] ?? STATUS_CONFIG.disconnected!

  // 点击展开/折叠
  const handleToggle = () => {
    const newExpanded = expandedServer === server.serverName ? null : server.serverName
    setExpandedServer(newExpanded)
    setExpanded(!expanded)
  }

  // 移除服务器
  const handleRemove = (e: React.MouseEvent) => {
    e.stopPropagation()
    removeMcpServer(server.serverName)
    // 同时通知后端
    fetch(`/api/mcp/servers/${server.serverName}`, {
      method: 'DELETE',
    }).catch(() => {
      // 后端未启动，仅本地移除
    })
  }

  return (
    <div>
      <button
        onMouseEnter={() => setCardHover(true)}
        onMouseLeave={() => setCardHover(false)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          textAlign: 'left',
          background: cardHover ? 'rgba(24, 24, 27, 0.5)' : 'transparent',
          transition: 'background-color 150ms ease',
          border: 'none',
          cursor: 'pointer',
          font: 'inherit',
        }}
        onClick={handleToggle}
      >
        {/* 连接状态指示灯 */}
        <div
          className={statusCfg.dotAnimate || undefined}
          style={{
            width: 8,
            height: 8,
            borderRadius: 6,
            flexShrink: 0,
            background: statusCfg.dotColor,
          }}
        />

        {/* 服务器名称 */}
        <span style={{
          fontSize: 14,
          fontWeight: 500,
          color: 'var(--color-text)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          flex: 1,
        }}>
          {server.serverName}
        </span>

        {/* 状态标签 */}
        <span style={{
          fontSize: 13,
          padding: '2px 6px',
          borderRadius: 6,
          color: statusCfg.color,
          background: statusCfg.bgColor,
          flexShrink: 0,
        }}>
          {statusCfg.label}
        </span>

        {/* 工具数量 */}
        <span style={{
          fontSize: 13,
          color: 'var(--color-text-tertiary)',
          flexShrink: 0,
        }}>
          🔧 {server.toolCount}
        </span>

        {/* 展开/折叠箭头 */}
        <span style={{
          color: 'var(--color-text-tertiary)',
          fontSize: 13,
          flexShrink: 0,
        }}>
          {expanded ? '▼' : '▶'}
        </span>
      </button>

      {/* 展开详情：工具列表 */}
      {expanded && (
        <div style={{ borderTop: '1px solid var(--color-border)' }}>
          {/* 服务器统计信息 */}
          <div style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, color: 'var(--color-text-secondary)', borderBottom: '1px solid var(--color-border)' }}>
            <span>🔧 工具: {server.toolCount}</span>
            <span>📦 资源: {server.resourceCount}</span>
            <span>📝 Prompt: {server.promptCount}</span>
            {server.lastConnectedAt && (
              <span style={{ marginLeft: 'auto' }}>
                上次连接: {new Date(server.lastConnectedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          {/* 工具列表 */}
          {serverTools.length > 0 ? (
            <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {serverTools.map((tool) => (
                <div
                  key={tool.name}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: 'rgba(13, 13, 13, 0.5)',
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: 'var(--color-success)', flexShrink: 0 }}>⚡</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{
                      color: 'var(--color-text)',
                      fontFamily: 'var(--font-mono)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>{tool.name}</div>
                    {tool.description && (
                      <div style={{
                        color: 'var(--color-text-tertiary)',
                        marginTop: 2,
                        overflow: 'hidden',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                      }}>{tool.description}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ padding: '12px 12px', textAlign: 'center', fontSize: 13, color: 'var(--color-text-tertiary)' }}>
              暂无工具信息
            </div>
          )}

          {/* 操作按钮 */}
          <div style={{ padding: '8px 12px', borderTop: '1px solid var(--color-border)', display: 'flex', gap: 12 }}>
            <button
              onClick={(e) => { e.stopPropagation(); setMcpEditingServer(server.serverName) }}
              onMouseEnter={() => setEditHover(true)}
              onMouseLeave={() => setEditHover(false)}
              style={{
                fontSize: 13,
                color: editHover ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                transition: 'color 150ms ease',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                font: 'inherit',
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Pencil size={13} /> 编辑
            </button>
            <button
              onClick={handleRemove}
              onMouseEnter={() => setRemoveHover(true)}
              onMouseLeave={() => setRemoveHover(false)}
              style={{
                fontSize: 13,
                color: removeHover ? 'rgba(239, 68, 68, 0.8)' : 'var(--color-danger)',
                transition: 'color 150ms ease',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                font: 'inherit',
                padding: 0,
              }}
            >
              🗑️ 移除服务器
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
