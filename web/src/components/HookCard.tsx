/**
 * Hook 卡片组件
 *
 * 显示单个 Hook 配置的摘要信息，点击可展开查看详细配置。
 *
 * @module components/HookCard
 */

import { useState } from 'react'
import { useV2Store } from '../store/useV2Store'
import type { HookConfig, HookEvent, HookType, HookExecutionMode, HookDecision } from '../types/v2'

/** 生命周期事件标签 */
const EVENT_LABELS: Record<HookEvent, string> = {
  PreToolUse: '🔧 工具调用前',
  PostToolUse: '🔧 工具调用后',
  Notification: '🔔 通知',
  Stop: '⏹ 停止',
  SubagentStop: '⏹ 子Agent停止',
  SessionStart: '🚀 会话开始',
  SessionEnd: '🏁 会话结束',
  UserPromptSubmit: '💬 用户提交',
  AgentResponseComplete: '🤖 响应完成',
  ErrorOccurred: '❌ 错误发生',
}

/** Hook 类型标签和颜色 */
const TYPE_CONFIG: Record<HookType, { label: string; color: string; bg: string }> = {
  command: { label: 'Command', color: 'var(--color-accent)', bg: 'rgba(97, 95, 255, 0.1)' },
  prompt: { label: 'Prompt', color: 'var(--color-success)', bg: 'rgba(34, 197, 94, 0.1)' },
  http: { label: 'HTTP', color: 'var(--color-warning)', bg: 'rgba(245, 158, 11, 0.1)' },
  agent: { label: 'Agent', color: 'var(--color-purple-light)', bg: 'rgba(192, 132, 252, 0.1)' },
}

/** 执行模式标签 */
const MODE_LABELS: Record<HookExecutionMode, string> = {
  sync: '同步',
  async: '异步',
  asyncRewake: '异步重唤醒',
}

/** 决策标签和颜色 */
const DECISION_CONFIG: Record<HookDecision, { label: string; color: string; bg: string }> = {
  allow: { label: '允许', color: 'var(--color-success)', bg: 'rgba(34, 197, 94, 0.1)' },
  deny: { label: '拒绝', color: 'var(--color-danger)', bg: 'rgba(239, 68, 68, 0.1)' },
  modify: { label: '修改', color: 'var(--color-warning)', bg: 'rgba(245, 158, 11, 0.1)' },
  none: { label: '无', color: 'var(--color-text-secondary)', bg: 'rgba(156, 163, 175, 0.1)' },
}

/** Hook 卡片属性 */
interface HookCardProps {
  /** Hook 配置 */
  hook: HookConfig
  /** 索引 */
  index: number
}

export function HookCard({ hook, index }: HookCardProps) {
  const expandedIndex = useV2Store((s) => s.hooksExpandedIndex)
  const setExpandedIndex = useV2Store((s) => s.setHooksExpandedIndex)

  const isExpanded = expandedIndex === index
  const typeCfg = TYPE_CONFIG[hook.type]

  // 悬停状态
  const [isHovered, setIsHovered] = useState(false)

  // 点击展开/折叠
  const handleToggle = () => {
    setExpandedIndex(isExpanded ? null : index)
  }

  return (
    <div>
      <button
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onClick={handleToggle}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          textAlign: 'left',
          background: isHovered ? 'rgba(24, 24, 27, 0.5)' : 'transparent',
          transition: 'background-color 150ms ease',
          border: 'none',
          cursor: 'pointer',
          font: 'inherit',
        }}
      >
        {/* 事件图标 */}
        <span style={{ fontSize: 13, flexShrink: 0 }}>
          {EVENT_LABELS[hook.event]?.split(' ')[0] ?? '🔗'}
        </span>

        {/* 事件名称 */}
        <span style={{
          fontSize: 14,
          fontWeight: 500,
          color: 'var(--color-text)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          flex: 1,
        }}>
          {hook.event}
        </span>

        {/* Hook 类型标签 */}
        <span style={{
          fontSize: 13,
          padding: '2px 6px',
          borderRadius: 6,
          background: typeCfg.bg,
          color: typeCfg.color,
          flexShrink: 0,
        }}>
          {typeCfg.label}
        </span>

        {/* matcher */}
        {hook.matcher && (
          <span style={{
            fontSize: 13,
            color: 'var(--color-text-tertiary)',
            fontFamily: 'var(--font-mono)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            maxWidth: 60,
            flexShrink: 0,
          }}>
            {hook.matcher}
          </span>
        )}

        {/* 展开/折叠箭头 */}
        <span style={{ color: 'var(--color-text-tertiary)', fontSize: 13, flexShrink: 0 }}>
          {isExpanded ? '▼' : '▶'}
        </span>
      </button>

      {/* 展开详情 */}
      {isExpanded && (
        <div style={{ borderTop: '1px solid var(--color-border)' }}>
          {/* 详细配置 */}
          <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
            {/* 生命周期事件 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ color: 'var(--color-text-secondary)' }}>事件：</span>
              <span style={{ color: 'var(--color-text)' }}>{EVENT_LABELS[hook.event] ?? hook.event}</span>
            </div>

            {/* Hook 类型 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ color: 'var(--color-text-secondary)' }}>类型：</span>
              <span style={{ color: typeCfg.color }}>{typeCfg.label}</span>
            </div>

            {/* Matcher */}
            {hook.matcher && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--color-text-secondary)' }}>匹配：</span>
                <code style={{ color: 'var(--color-success)', fontSize: 14, background: 'var(--color-canvas)', padding: '2px 6px', borderRadius: 6 }}>
                  {hook.matcher}
                </code>
              </div>
            )}

            {/* 执行模式 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ color: 'var(--color-text-secondary)' }}>执行模式：</span>
              <span style={{ color: 'var(--color-text)' }}>
                {MODE_LABELS[hook.executionMode ?? 'sync']}
              </span>
            </div>

            {/* Command 配置 */}
            {hook.type === 'command' && hook.command && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ color: 'var(--color-text-secondary)' }}>命令脚本：</div>
                <pre style={{
                  fontSize: 14,
                  color: 'var(--color-text-secondary)',
                  background: 'var(--color-canvas)',
                  borderRadius: 6,
                  padding: 12,
                  overflowX: 'auto',
                  whiteSpace: 'pre-wrap',
                  maxHeight: 128,
                  overflowY: 'auto',
                  fontFamily: 'var(--font-mono)',
                  margin: 0,
                }}>
                  {hook.command.script}
                </pre>
                {hook.command.timeout && (
                  <div style={{ color: 'var(--color-text-tertiary)' }}>
                    超时：{hook.command.timeout}ms
                  </div>
                )}
              </div>
            )}

            {/* Prompt 配置 */}
            {hook.type === 'prompt' && hook.prompt && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ color: 'var(--color-text-secondary)' }}>LLM 评估提示词：</div>
                <pre style={{
                  fontSize: 14,
                  color: 'var(--color-text-secondary)',
                  background: 'var(--color-canvas)',
                  borderRadius: 6,
                  padding: 12,
                  overflowX: 'auto',
                  whiteSpace: 'pre-wrap',
                  maxHeight: 128,
                  overflowY: 'auto',
                  fontFamily: 'var(--font-mono)',
                  margin: 0,
                }}>
                  {hook.prompt.prompt}
                </pre>
                {hook.prompt.timeout && (
                  <div style={{ color: 'var(--color-text-tertiary)' }}>
                    超时：{hook.prompt.timeout}ms
                  </div>
                )}
              </div>
            )}

            {/* HTTP 配置 */}
            {hook.type === 'http' && hook.http && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: 'var(--color-text-secondary)' }}>URL：</span>
                  <code style={{ color: 'var(--color-success)', fontSize: 14, background: 'var(--color-canvas)', padding: '2px 6px', borderRadius: 6 }}>
                    {hook.http.url}
                  </code>
                </div>
                {hook.http.timeout && (
                  <div style={{ color: 'var(--color-text-tertiary)' }}>
                    超时：{hook.http.timeout}ms
                  </div>
                )}
              </div>
            )}

            {/* Agent 配置 */}
            {hook.type === 'agent' && hook.agent && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ color: 'var(--color-text-secondary)' }}>子 Agent 指令：</div>
                <pre style={{
                  fontSize: 14,
                  color: 'var(--color-text-secondary)',
                  background: 'var(--color-canvas)',
                  borderRadius: 6,
                  padding: 12,
                  overflowX: 'auto',
                  whiteSpace: 'pre-wrap',
                  maxHeight: 128,
                  overflowY: 'auto',
                  fontFamily: 'var(--font-mono)',
                  margin: 0,
                }}>
                  {hook.agent.instruction}
                </pre>
                {hook.agent.timeout && (
                  <div style={{ color: 'var(--color-text-tertiary)' }}>
                    超时：{hook.agent.timeout}ms
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ===== Hook 执行日志条目 =====

/** Hook 执行日志条目属性 */
interface HookLogEntryProps {
  /** 日志数据 */
  log: {
    hookEvent: HookEvent
    hookType: HookType
    decision: HookDecision
    duration: number
    timedOut: boolean
    error?: string
    timestamp: number
  }
}

/** Hook 执行日志条目组件 */
export function HookLogEntry({ log }: HookLogEntryProps) {
  const decisionCfg = DECISION_CONFIG[log.decision] ?? DECISION_CONFIG.none
  const typeCfg = TYPE_CONFIG[log.hookType]

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      padding: '10px 12px',
      borderRadius: 6,
      background: 'rgba(13, 13, 13, 0.5)',
      fontSize: 13,
    }}>
      {/* 时间 */}
      <span style={{ color: 'var(--color-text-tertiary)', flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 13 }}>
        {new Date(log.timestamp).toLocaleTimeString()}
      </span>

      {/* 事件 */}
      <span style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}>{log.hookEvent}</span>

      {/* 类型 */}
      <span style={{ color: typeCfg.color, flexShrink: 0 }}>{typeCfg.label}</span>

      {/* 决策 */}
      <span style={{
        padding: '2px 6px',
        borderRadius: 6,
        background: decisionCfg.bg,
        color: decisionCfg.color,
        flexShrink: 0,
      }}>
        {decisionCfg.label}
      </span>

      {/* 耗时 */}
      <span style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}>
        {log.duration}ms
      </span>

      {/* 超时标记 */}
      {log.timedOut && (
        <span style={{ color: 'var(--color-danger)', flexShrink: 0 }}>⏱ 超时</span>
      )}

      {/* 错误信息 */}
      {log.error && (
        <span style={{
          color: 'var(--color-danger)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          flex: 1,
        }} title={log.error}>
          {log.error}
        </span>
      )}
    </div>
  )
}
