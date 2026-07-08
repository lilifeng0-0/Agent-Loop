/**
 * MultiAgentPanel — 多 Agent 编排可视化面板
 *
 * 右侧面板，显示当前 Agent 编排状态：
 *   - 主 Agent 卡片：显示名称、状态、7 个拦截点概要
 *   - Fork Agent 卡片列表：每个显示名称、状态、来源拦截点
 *   - 每个 Agent 卡片可展开，显示其拦截点绑定
 *   - 创建 Agent：填写名称、类型、拦截点绑定
 *   - 删除 Agent：在展开区域显示删除按钮
 *
 * @module components/MultiAgentPanel
 */

import { useState, useEffect, useCallback } from 'react'
import { X, CaretDown, CaretRight, GitBranch, User, Robot, Plus, Trash } from '@phosphor-icons/react'
import { useFlowStore } from '../store/useFlowStore'
import { INTERCEPTION_POINT_ORDER } from '../store/useSkillRegistryStore'
import { s } from './settings/shared'
import type { AgentInfo } from '../types'

/* ---- Props ---- */

interface MultiAgentPanelProps {
  /** 关闭回调 */
  onClose: () => void
}

/* ---- Agent 状态 → 颜色映射 ---- */

const agentStatusColors: Record<string, string> = {
  idle: 'var(--color-text-tertiary)',
  running: 'var(--color-blue)',
  completed: 'var(--color-success)',
  failed: 'var(--color-danger)',
}

/* ---- Agent 状态 → 文本映射 ---- */

const agentStatusLabels: Record<string, string> = {
  idle: '空闲',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
}

/* ---- Agent 类型 → 图标 ---- */

function AgentTypeIcon({ type }: { type: AgentInfo['type'] }) {
  switch (type) {
    case 'main':
      return <Robot size={18} style={{ color: 'var(--color-accent)' }} />
    case 'fork':
      return <GitBranch size={18} style={{ color: 'var(--color-warning)' }} />
    case 'sub':
      return <User size={18} style={{ color: 'var(--color-purple)' }} />
    default:
      return <User size={18} />
  }
}

/* ---- Agent 类型 → 标签 ---- */

const agentTypeLabels: Record<string, string> = {
  main: '主 Agent',
  fork: 'Fork Agent',
  sub: '子 Agent',
}

/* ---- 拦截点 ID → 显示名称 ---- */

const interceptionPointLabels: Record<string, string> = {
  preprocess: '请求预处理',
  security: '权限与安全',
  'tool-execution': '工具执行',
  postprocess: '后处理',
  collaboration: '协作与验证',
  // 兼容旧的 7 拦截点模型
  llm: 'LLM',
  execute: '执行',
  decide: '判定',
  output: '输出',
  'error-recovery': '错误恢复',
}

/* ---- 输入框样式 ---- */

const inputStyle: React.CSSProperties = {
  width: '100%',
  fontSize: 12,
  padding: '6px 8px',
  borderRadius: 4,
  border: '1px solid var(--color-border)',
  background: 'var(--color-input)',
  color: 'var(--color-text)',
  outline: 'none',
  boxSizing: 'border-box',
  transition: 'border-color 150ms ease',
}

/* ---- Agent 卡片组件 ---- */

function AgentCard({ agent, onDelete }: { agent: AgentInfo; onDelete: (id: string) => void }) {
  const [isExpanded, setIsExpanded] = useState(false)
  const statusColor = agentStatusColors[agent.status] ?? 'var(--color-text-tertiary)'
  const statusLabel = agentStatusLabels[agent.status] ?? agent.status

  return (
    <div style={{
      borderRadius: 8,
      border: '1px solid var(--color-border)',
      background: 'var(--color-surface)',
      overflow: 'hidden',
    }}>
      {/* 卡片头部 */}
      <div
        onClick={() => setIsExpanded(!isExpanded)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 12px',
          cursor: 'pointer',
          transition: 'background 150ms ease',
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLDivElement).style.background = 'var(--color-hover)'
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLDivElement).style.background = 'transparent'
        }}
      >
        {/* 展开/收起箭头 */}
        <span style={{ display: 'flex', alignItems: 'center', color: 'var(--color-text-tertiary)', flexShrink: 0 }}>
          {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
        </span>

        {/* Agent 类型图标 */}
        <AgentTypeIcon type={agent.type} />

        {/* Agent 名称 */}
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ ...s.textXs, ...s.semibold, ...s.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {agent.name}
            </span>
            <span style={{
              fontSize: 10,
              fontWeight: 500,
              color: 'var(--color-text-tertiary)',
              background: 'var(--color-panel)',
              padding: '1px 6px',
              borderRadius: 4,
              flexShrink: 0,
            }}>
              {agentTypeLabels[agent.type] ?? agent.type}
            </span>
          </div>
        </div>

        {/* 状态指示器 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <span style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: statusColor,
            animation: agent.status === 'running' ? 'ip-dot-pulse 1.5s ease-in-out infinite' : undefined,
          }} />
          <span style={{ fontSize: 11, color: statusColor, fontWeight: 500 }}>
            {statusLabel}
          </span>
        </div>
      </div>

      {/* 展开内容：拦截点绑定 + 删除按钮 */}
      {isExpanded && (
        <div style={{
          borderTop: '1px solid var(--color-border)',
          padding: '8px 12px 12px',
        }}>
          {/* 来源拦截点（仅 fork/sub 类型显示） */}
          {agent.parentId && (
            <div style={{
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
              marginBottom: 8,
              padding: '4px 8px',
              borderRadius: 4,
              background: 'var(--color-panel)',
            }}>
              来源 Agent: {agent.parentId}
            </div>
          )}

          {/* 拦截点绑定列表 */}
          <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 4, fontWeight: 600 }}>
            拦截点绑定
          </div>
          {Object.entries(agent.interceptionPointBindings).length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {Object.entries(agent.interceptionPointBindings).map(([ipId, skillIds]) => (
                <div
                  key={ipId}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    padding: '4px 8px',
                    borderRadius: 4,
                    background: 'var(--color-panel)',
                  }}
                >
                  <span style={{ fontSize: 11, color: 'var(--color-text)', fontWeight: 500 }}>
                    {interceptionPointLabels[ipId] ?? ipId}
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {(skillIds as string[]).length > 0 ? (
                      (skillIds as string[]).map((skillId) => (
                        <span
                          key={skillId}
                          style={{
                            fontSize: 10,
                            color: 'var(--color-accent)',
                            background: 'var(--color-accent)15',
                            padding: '1px 6px',
                            borderRadius: 4,
                          }}
                        >
                          {skillId}
                        </span>
                      ))
                    ) : (
                      <span style={{ fontSize: 10, color: 'var(--color-text-tertiary)', fontStyle: 'italic' }}>
                        无绑定 Skill
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)', fontStyle: 'italic' }}>
              无拦截点绑定
            </span>
          )}

          {/* 删除 Agent 按钮（仅 fork/sub 类型显示） */}
          {agent.type !== 'main' && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onDelete(agent.id)
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                marginTop: 10,
                padding: '6px 10px',
                borderRadius: 4,
                border: '1px solid var(--color-danger)40',
                background: 'transparent',
                color: 'var(--color-danger)',
                fontSize: 12,
                cursor: 'pointer',
                width: '100%',
                justifyContent: 'center',
                transition: 'all 150ms ease',
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-danger)15'
                ;(e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--color-danger)'
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                ;(e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--color-danger)40'
              }}
            >
              <Trash size={14} />
              删除 Agent
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/* ---- 主组件 ---- */

export function MultiAgentPanel({ onClose }: MultiAgentPanelProps) {
  const agents = useFlowStore((s) => s.agents)
  const fetchAgents = useFlowStore((s) => s.fetchAgents)
  const createAgent = useFlowStore((s) => s.createAgent)
  const deleteAgent = useFlowStore((s) => s.deleteAgent)

  // 创建 Agent 表单状态
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [newAgentName, setNewAgentName] = useState('')
  const [newAgentType, setNewAgentType] = useState<'fork' | 'sub'>('fork')
  const [newAgentBindings, setNewAgentBindings] = useState<Record<string, boolean>>({})

  // 初始化时获取 Agent 列表
  useEffect(() => {
    fetchAgents()
  }, [fetchAgents])

  // ESC 关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // 分类 Agent
  const mainAgents = agents.filter((a) => a.type === 'main')
  const forkAgents = agents.filter((a) => a.type === 'fork')
  const subAgents = agents.filter((a) => a.type === 'sub')

  // 刷新 Agent 列表
  const handleRefresh = useCallback(() => {
    fetchAgents()
  }, [fetchAgents])

  /** 处理创建 Agent */
  const handleCreateAgent = useCallback(() => {
    const name = newAgentName.trim()
    if (!name) return

    // 构建拦截点绑定
    const interceptionPointBindings: Record<string, string[]> = {}
    for (const [ipId, checked] of Object.entries(newAgentBindings)) {
      if (checked) {
        interceptionPointBindings[ipId] = []
      }
    }

    createAgent({
      name,
      type: newAgentType,
      status: 'idle',
      interceptionPointBindings,
    })

    // 重置表单
    setNewAgentName('')
    setNewAgentType('fork')
    setNewAgentBindings({})
    setShowCreateForm(false)
  }, [newAgentName, newAgentType, newAgentBindings, createAgent])

  /** 处理删除 Agent */
  const handleDeleteAgent = useCallback((id: string) => {
    deleteAgent(id)
  }, [deleteAgent])

  /** 切换拦截点绑定复选框 */
  const handleToggleBinding = useCallback((ipId: string) => {
    setNewAgentBindings((prev) => ({
      ...prev,
      [ipId]: !prev[ipId],
    }))
  }, [])

  return (
    <div style={{
      position: 'fixed',
      right: 0,
      top: 0,
      width: 400,
      height: '100%',
      ...s.panel,
      borderLeft: '1px solid var(--color-border)',
      display: 'flex',
      flexDirection: 'column',
      zIndex: 40,
      boxShadow: '-4px 0 20px rgba(0,0,0,0.3)',
    }}>
      {/* 头部 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 16px',
        height: 48,
        borderBottom: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <GitBranch size={18} style={{ color: 'var(--color-accent)' }} />
          <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>
            多 Agent 编排
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* 创建 Agent 按钮 */}
          <button
            onClick={() => setShowCreateForm(!showCreateForm)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              background: showCreateForm ? 'var(--color-accent)' : 'transparent',
              border: `1px solid ${showCreateForm ? 'var(--color-accent)' : 'var(--color-border)'}`,
              cursor: 'pointer',
              color: showCreateForm ? 'var(--color-text-on-accent)' : 'var(--color-text-secondary)',
              padding: '4px 8px',
              borderRadius: 4,
              fontSize: 12,
              transition: 'all 150ms ease',
            }}
            onMouseEnter={(e) => {
              if (!showCreateForm) {
                (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--color-accent)'
                ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-accent)'
              }
            }}
            onMouseLeave={(e) => {
              if (!showCreateForm) {
                (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--color-border)'
                ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-secondary)'
              }
            }}
          >
            <Plus size={14} />
            创建
          </button>
          <button
            onClick={handleRefresh}
            style={{
              background: 'transparent',
              border: '1px solid var(--color-border)',
              cursor: 'pointer',
              color: 'var(--color-text-secondary)',
              padding: '4px 8px',
              borderRadius: 4,
              fontSize: 12,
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
            刷新
          </button>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--color-text-tertiary)',
              padding: 4,
            }}
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {/* 创建 Agent 表单 */}
      {showCreateForm && (
        <div style={{
          padding: '12px 16px',
          borderBottom: '1px solid var(--color-border)',
          background: 'var(--color-surface)',
        }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {/* Agent 名称 */}
            <div>
              <label style={{
                fontSize: 11,
                color: 'var(--color-text-tertiary)',
                display: 'block',
                marginBottom: 3,
                fontWeight: 600,
              }}>
                Agent 名称
              </label>
              <input
                type="text"
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                placeholder="输入 Agent 名称"
                style={inputStyle}
                onFocus={(e) => {
                  (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--color-accent)'
                }}
                onBlur={(e) => {
                  (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--color-border)'
                }}
              />
            </div>

            {/* Agent 类型 */}
            <div>
              <label style={{
                fontSize: 11,
                color: 'var(--color-text-tertiary)',
                display: 'block',
                marginBottom: 3,
                fontWeight: 600,
              }}>
                Agent 类型
              </label>
              <select
                value={newAgentType}
                onChange={(e) => setNewAgentType(e.target.value as 'fork' | 'sub')}
                style={{
                  ...inputStyle,
                  cursor: 'pointer',
                }}
              >
                <option value="fork">Fork Agent</option>
                <option value="sub">子 Agent</option>
              </select>
            </div>

            {/* 拦截点绑定 */}
            <div>
              <label style={{
                fontSize: 11,
                color: 'var(--color-text-tertiary)',
                display: 'block',
                marginBottom: 3,
                fontWeight: 600,
              }}>
                拦截点绑定
              </label>
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: '6px 8px',
                borderRadius: 4,
                background: 'var(--color-panel)',
                border: '1px solid var(--color-border)',
              }}>
                {INTERCEPTION_POINT_ORDER.map((ipId) => (
                  <label
                    key={ipId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12,
                      color: 'var(--color-text-secondary)',
                      cursor: 'pointer',
                      padding: '2px 0',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={!!newAgentBindings[ipId]}
                      onChange={() => handleToggleBinding(ipId)}
                      style={{ cursor: 'pointer' }}
                    />
                    {interceptionPointLabels[ipId] ?? ipId}
                  </label>
                ))}
              </div>
            </div>

            {/* 操作按钮 */}
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                onClick={() => {
                  setShowCreateForm(false)
                  setNewAgentName('')
                  setNewAgentType('fork')
                  setNewAgentBindings({})
                }}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: 4,
                  border: '1px solid var(--color-border)',
                  background: 'transparent',
                  color: 'var(--color-text-secondary)',
                  fontSize: 12,
                  cursor: 'pointer',
                  transition: 'all 150ms ease',
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-hover)'
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                }}
              >
                取消
              </button>
              <button
                onClick={handleCreateAgent}
                disabled={!newAgentName.trim()}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: 4,
                  border: '1px solid var(--color-accent)',
                  background: newAgentName.trim() ? 'var(--color-accent)' : 'var(--color-accent)40',
                  color: newAgentName.trim() ? 'var(--color-text-on-accent)' : 'var(--color-text-tertiary)',
                  fontSize: 12,
                  cursor: newAgentName.trim() ? 'pointer' : 'not-allowed',
                  transition: 'all 150ms ease',
                }}
              >
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Agent 列表 */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        padding: '12px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}>
        {agents.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 32, gap: 8 }}>
            <GitBranch size={32} style={{ color: 'var(--color-text-tertiary)', opacity: 0.5 }} />
            <span style={{ ...s.textSm, ...s.textTertiary }}>暂无 Agent 编排信息</span>
            <span style={{ ...s.text2xs, ...s.textTertiary }}>点击"刷新"获取最新状态</span>
          </div>
        ) : (
          <>
            {/* 主 Agent 区域 */}
            {mainAgents.length > 0 && (
              <div>
                <div style={{
                  fontSize: 11,
                  color: 'var(--color-text-tertiary)',
                  fontWeight: 600,
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                }}>
                  主 Agent
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {mainAgents.map((agent) => (
                    <AgentCard key={agent.id} agent={agent} onDelete={handleDeleteAgent} />
                  ))}
                </div>
              </div>
            )}

            {/* Fork Agent 区域 */}
            {forkAgents.length > 0 && (
              <div>
                <div style={{
                  fontSize: 11,
                  color: 'var(--color-text-tertiary)',
                  fontWeight: 600,
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                }}>
                  Fork Agent
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {forkAgents.map((agent) => (
                    <AgentCard key={agent.id} agent={agent} onDelete={handleDeleteAgent} />
                  ))}
                </div>
              </div>
            )}

            {/* 子 Agent 区域 */}
            {subAgents.length > 0 && (
              <div>
                <div style={{
                  fontSize: 11,
                  color: 'var(--color-text-tertiary)',
                  fontWeight: 600,
                  marginBottom: 6,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                }}>
                  子 Agent
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {subAgents.map((agent) => (
                    <AgentCard key={agent.id} agent={agent} onDelete={handleDeleteAgent} />
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* 底部统计 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '8px 16px',
        borderTop: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
          共 {agents.length} 个 Agent
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          {agents.filter((a) => a.status === 'running').length > 0 && (
            <span style={{ fontSize: 11, color: 'var(--color-blue)' }}>
              {agents.filter((a) => a.status === 'running').length} 运行中
            </span>
          )}
          {agents.filter((a) => a.status === 'failed').length > 0 && (
            <span style={{ fontSize: 11, color: 'var(--color-danger)' }}>
              {agents.filter((a) => a.status === 'failed').length} 失败
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
