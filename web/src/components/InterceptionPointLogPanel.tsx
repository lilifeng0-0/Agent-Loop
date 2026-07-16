/**
 * InterceptionPointLogPanel — 拦截点执行日志面板（右侧抽屉）
 *
 * 显示指定拦截点的详细执行日志，按时间倒序排列。
 * 每条日志显示时间、类型图标、摘要，点击可展开详情。
 * 底部有"清空日志"按钮。
 */

import { useState, type CSSProperties } from 'react'
import { X, Clock, CheckCircle, Warning, Lightning, GearSix, Trash } from '@phosphor-icons/react'
import type { InterceptionPointLogEntry } from '../types'
import { useFlowStore } from '../store/useFlowStore'

/** 日志类型 → 图标和颜色 */
const logTypeConfig: Record<string, { icon: React.ReactNode; color: string; label: string }> = {
  'step-start': { icon: <Clock size={14} />, color: 'var(--color-blue)', label: '开始' },
  'step-complete': { icon: <CheckCircle size={14} />, color: 'var(--color-success)', label: '完成' },
  'step-error': { icon: <Warning size={14} />, color: 'var(--color-danger)', label: '错误' },
  'skill-execute': { icon: <Lightning size={14} />, color: 'var(--color-warning)', label: 'Skill 执行' },
  'skill-complete': { icon: <CheckCircle size={14} />, color: 'var(--color-success)', label: 'Skill 完成' },
  'skill-error': { icon: <Warning size={14} />, color: 'var(--color-danger)', label: 'Skill 错误' },
}

interface InterceptionPointLogPanelProps {
  /** 拦截点 ID */
  interceptionPointId: string
  /** 拦截点名称 */
  interceptionPointLabel: string
  /** 关闭面板回调 */
  onClose: () => void
}

/** 稳定的空数组引用，避免 zustand selector 每次返回新 [] 导致无限重渲染 */
const EMPTY_LOGS: InterceptionPointLogEntry[] = []

/** 检查 details 是否有有效内容（非空对象且至少有一个非 undefined 值） */
const hasValidDetails = (details?: Record<string, unknown>): boolean => {
  if (!details) return false
  return Object.values(details).some(v => v !== undefined)
}

/** 格式化日志详情（结构化展示，替代纯 JSON） */
const renderDetails = (details: Record<string, unknown>): React.ReactNode => {
  const entries = Object.entries(details).filter(([_, v]) => v !== undefined)
  if (entries.length === 0) return null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {entries.map(([key, value]) => {
        // 特殊处理：textPreview — 用引号包裹，突出显示
        if (key === 'textPreview') {
          return (
            <div key={key}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>LLM 回复预览</span>
              <div style={{
                marginTop: 2,
                padding: '2px 6px',
                background: 'var(--color-surface)',
                borderRadius: 3,
                fontSize: 11,
                color: 'var(--color-text-secondary)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}>
                &ldquo;{String(value)}&rdquo;
              </div>
            </div>
          )
        }

        // 特殊处理：toolCalls / toolInputs — 列表化展示
        if ((key === 'toolCalls' || key === 'toolInputs') && Array.isArray(value)) {
          return (
            <div key={key}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>
                {key === 'toolCalls' ? '工具调用' : '工具输入'}
              </span>
              {(value as Array<{ name: string; inputPreview?: string }>).map((item, i) => (
                <div key={i} style={{
                  marginTop: 2,
                  padding: '2px 6px',
                  background: 'var(--color-surface)',
                  borderRadius: 3,
                  fontSize: 11,
                }}>
                  <span style={{ color: 'var(--color-warning)', fontWeight: 500 }}>{item.name}</span>
                  {item.inputPreview && (
                    <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 4 }}>
                      {item.inputPreview}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )
        }

        // 特殊处理：rejectedTools — 用红色标签展示
        if (key === 'rejectedTools' && Array.isArray(value) && value.length > 0) {
          return (
            <div key={key}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>被拒绝的工具</span>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                {(value as string[]).map((name, i) => (
                  <span key={i} style={{
                    fontSize: 10,
                    color: 'var(--color-danger)',
                    background: 'color-mix(in srgb, var(--color-danger) 12%, transparent)',
                    padding: '1px 6px',
                    borderRadius: 3,
                  }}>
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )
        }

        // 特殊处理：loadedSkillIds — 标签化展示
        if (key === 'loadedSkillIds' && Array.isArray(value)) {
          return (
            <div key={key}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>已加载 Skill</span>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                {(value as string[]).map((id, i) => (
                  <span key={i} style={{
                    fontSize: 10,
                    color: 'var(--color-blue)',
                    background: 'color-mix(in srgb, var(--color-blue) 12%, transparent)',
                    padding: '1px 6px',
                    borderRadius: 3,
                  }}>
                    {id}
                  </span>
                ))}
              </div>
            </div>
          )
        }

        // 特殊处理：布尔值 — 用 ✓/✗ 图标
        if (typeof value === 'boolean') {
          return (
            <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>
                {key === 'compressionTriggered' ? '触发压缩' : key === 'denied' ? '被拒绝' : key}
              </span>
              <span style={{ color: value ? 'var(--color-success)' : 'var(--color-text-tertiary)', fontSize: 11 }}>
                {value ? '✓' : '✗'}
              </span>
            </div>
          )
        }

        // 特殊处理：resultPreview — 类似 textPreview
        if (key === 'resultPreview') {
          return (
            <div key={key}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>执行结果预览</span>
              <div style={{
                marginTop: 2,
                padding: '2px 6px',
                background: 'var(--color-surface)',
                borderRadius: 3,
                fontSize: 11,
                color: 'var(--color-text-secondary)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}>
                {String(value)}
              </div>
            </div>
          )
        }

        // 特殊处理：errorMessage — 用红色展示
        if (key === 'errorMessage') {
          return (
            <div key={key}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>错误信息</span>
              <div style={{
                marginTop: 2,
                padding: '2px 6px',
                background: 'var(--color-danger)',
                opacity: 0.08,
                borderRadius: 3,
                fontSize: 11,
                color: 'var(--color-danger)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}>
                {String(value)}
              </div>
            </div>
          )
        }

        // 特殊处理：executionResult — 用颜色标签
        if (key === 'executionResult') {
          const isSuccess = value === 'success'
          return (
            <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>执行结果</span>
              <span style={{
                fontSize: 10,
                fontWeight: 500,
                color: isSuccess ? 'var(--color-success)' : 'var(--color-danger)',
              }}>
                {String(value)}
              </span>
            </div>
          )
        }

        // 特殊处理：responseType — 用颜色标签
        if (key === 'responseType') {
          const isToolUse = String(value).includes('tool_use')
          return (
            <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>响应类型</span>
              <span style={{
                fontSize: 10,
                fontWeight: 500,
                color: isToolUse ? 'var(--color-warning)' : 'var(--color-success)',
              }}>
                {String(value)}
              </span>
            </div>
          )
        }

        // 特殊处理：stopReason — 用标签展示
        if (key === 'stopReason') {
          return (
            <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10 }}>停止原因</span>
              <span style={{
                fontSize: 10,
                fontWeight: 500,
                color: 'var(--color-text-secondary)',
                background: 'var(--color-surface)',
                padding: '0 4px',
                borderRadius: 3,
              }}>
                {String(value)}
              </span>
            </div>
          )
        }

        // 通用字段：key-value 一行展示
        // 数字类型加单位
        let displayValue = String(value)
        if (key === 'inputTokens' || key === 'outputTokens') {
          displayValue = `${Number(value).toLocaleString()} tokens`
        } else if (key === 'duration') {
          displayValue = `${value}ms`
        } else if (key === 'contextWindowUsage') {
          displayValue = `${value}%`
        } else if (key === 'toolCallCount' || key === 'skillCount' || key === 'errorCount' || key === 'iterationCount') {
          displayValue = String(value)
        } else if (Array.isArray(value) && value.every(v => typeof v === 'string')) {
          displayValue = (value as string[]).join(', ')
        }

        // 中文 key 映射
        const keyLabelMap: Record<string, string> = {
          model: '模型',
          inputTokens: '输入 Token',
          outputTokens: '输出 Token',
          duration: '耗时',
          toolCallCount: '工具调用数',
          toolNames: '工具名称',
          skillCount: 'Skill 数量',
          contextWindowUsage: '上下文使用率',
          errorCount: '错误数',
          recoveryStrategy: '恢复策略',
          iterationCount: '迭代次数',
          continueReason: '继续原因',
          checkpointStatus: '检查点状态',
          agentCount: 'Agent 数量',
          verificationResult: '验证结果',
        }
        const label = keyLabelMap[key] ?? key

        return (
          <div key={key} style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ color: 'var(--color-text-tertiary)', fontSize: 10, flexShrink: 0 }}>{label}</span>
            <span style={{ color: 'var(--color-text-secondary)', fontSize: 11, wordBreak: 'break-all' }}>
              {displayValue}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export function InterceptionPointLogPanel({
  interceptionPointId,
  interceptionPointLabel,
  onClose,
}: InterceptionPointLogPanelProps) {
  const logs = useFlowStore((s) => s.interceptionPointLogs[interceptionPointId] ?? EMPTY_LOGS)
  const clearLogs = useFlowStore((s) => s.clearInterceptionPointLogs)

  /** 展开的日志索引 */
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null)

  /** 格式化时间戳 */
  const formatTime = (ts: number): string => {
    const d = new Date(ts)
    return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      + '.' + String(d.getMilliseconds()).padStart(3, '0')
  }

  /** 截断文本 */
  const truncate = (text: string, max: number): string => {
    return text.length > max ? text.slice(0, max) + '...' : text
  }

  // 按时间倒序
  const sortedLogs = [...logs].reverse()

  return (
    <>
      {/* 遮罩层 */}
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.3)',
          zIndex: 39,
        }}
        onClick={onClose}
      />
      {/* 面板主体 */}
      <div style={{
        position: 'fixed',
        top: 0,
        right: 0,
        height: '100%',
        width: 380,
        background: 'var(--color-panel)',
        borderLeft: '1px solid var(--color-border)',
        zIndex: 40,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '-4px 0 16px rgba(0,0,0,0.2)',
      }}>
      {/* 头部 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '12px 16px',
        borderBottom: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <span style={{
          fontSize: 14,
          fontWeight: 600,
          color: 'var(--color-text)',
          flex: 1,
        }}>
          {interceptionPointLabel} 执行日志
        </span>
        <span style={{
          fontSize: 11,
          color: 'var(--color-text-tertiary)',
          background: 'var(--color-surface)',
          padding: '1px 8px',
          borderRadius: 8,
        }}>
          {logs.length} 条
        </span>
        <button
          onClick={onClose}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 24,
            height: 24,
            borderRadius: 4,
            border: 'none',
            background: 'transparent',
            color: 'var(--color-text-tertiary)',
            cursor: 'pointer',
            flexShrink: 0,
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-surface)'
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
          }}
        >
          <X size={16} />
        </button>
      </div>

      {/* 日志列表 */}
      <div style={{
        flex: 1,
        overflow: 'auto',
        padding: '8px 0',
      }}>
        {sortedLogs.length === 0 ? (
          <div style={{
            padding: '32px 16px',
            textAlign: 'center',
            color: 'var(--color-text-tertiary)',
            fontSize: 13,
          }}>
            暂无执行日志
          </div>
        ) : (
          sortedLogs.map((log, idx) => {
            const config = logTypeConfig[log.type] ?? logTypeConfig['step-start']!
            const isExpanded = expandedIndex === idx

            return (
              <div key={`${log.timestamp}-${idx}`}>
                <div
                  onClick={() => setExpandedIndex(isExpanded ? null : idx)}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '6px 16px',
                    cursor: hasValidDetails(log.details) ? 'pointer' : 'default',
                    transition: 'background 150ms ease',
                  }}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLDivElement).style.background = 'var(--color-surface)'
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLDivElement).style.background = 'transparent'
                  }}
                >
                  {/* 类型图标 */}
                  <span style={{
                    color: config.color,
                    display: 'flex',
                    alignItems: 'center',
                    flexShrink: 0,
                    marginTop: 1,
                  }}>
                    {config.icon}
                  </span>

                  {/* 内容 */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginBottom: 2,
                    }}>
                      <span style={{
                        fontSize: 10,
                        color: 'var(--color-text-tertiary)',
                        flexShrink: 0,
                      }}>
                        {formatTime(log.timestamp)}
                      </span>
                      <span style={{
                        fontSize: 10,
                        fontWeight: 500,
                        color: config.color,
                        background: `${config.color}15`,
                        padding: '0 4px',
                        borderRadius: 3,
                        flexShrink: 0,
                      }}>
                        {config.label}
                      </span>
                      {log.skillId && (
                        <span style={{
                          fontSize: 10,
                          color: 'var(--color-warning)',
                          background: 'var(--color-warning)', opacity: 0.08,
                          padding: '0 4px',
                          borderRadius: 3,
                          flexShrink: 0,
                        }}>
                          {truncate(log.skillId, 20)}
                        </span>
                      )}
                      {log.duration !== undefined && (
                        <span style={{
                          fontSize: 10,
                          color: 'var(--color-text-tertiary)',
                          flexShrink: 0,
                        }}>
                          {log.duration}ms
                        </span>
                      )}
                    </div>
                    <div style={{
                      fontSize: 12,
                      color: 'var(--color-text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: isExpanded ? 'normal' : 'nowrap',
                    }}>
                      {log.summary}
                    </div>
                  </div>
                </div>

                {/* 展开的详情 */}
                {isExpanded && hasValidDetails(log.details) && (
                  <div style={{
                    margin: '0 16px 6px',
                    padding: '6px 10px',
                    background: 'var(--color-canvas)',
                    borderRadius: 4,
                    border: '1px solid var(--color-border)',
                    fontSize: 11,
                    color: 'var(--color-text-tertiary)',
                    maxHeight: 200,
                    overflow: 'auto',
                  }}>
                    {renderDetails(log.details!)}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* 底部操作栏 */}
      <div style={{
        padding: '8px 16px',
        borderTop: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        <button
          onClick={() => clearLogs(interceptionPointId)}
          disabled={logs.length === 0}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '6px 12px',
            borderRadius: 4,
            border: '1px solid var(--color-border)',
            background: 'transparent',
            color: logs.length === 0 ? 'var(--color-text-tertiary)' : 'var(--color-danger)',
            fontSize: 12,
            cursor: logs.length === 0 ? 'not-allowed' : 'pointer',
            opacity: logs.length === 0 ? 0.5 : 1,
            transition: 'all 150ms ease',
          }}
          onMouseEnter={(e) => {
            if (logs.length > 0) {
              (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-danger)10'
            }
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
          }}
        >
          <Trash size={14} />
          清空日志
        </button>
      </div>
      </div>
    </>
  )
}