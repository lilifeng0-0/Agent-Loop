import { useState, useRef, useEffect, useCallback, type KeyboardEvent, type ReactNode } from 'react'
import { PaperPlaneTilt, Wrench, CaretDown, CaretRight, Sparkle, StopCircle, CheckCircle, XCircle, Plus, PencilSimple, Trash, Export, Shield, Lock, LockOpen, Lightning, Scissors, ArrowCounterClockwise } from '@phosphor-icons/react'
import { useFlowStore } from '../store/useFlowStore'
import type { PermissionMode } from '../store/useFlowStore'
import { useCompressionStore } from '../store/compressionStore'
import { startFlowExecution } from '../services/flowEngine'
import { wsClient } from '../services/ws-client'
import { optimizePrompt } from '../services/promptOptimizer'
import { sanitizeToolOutput } from '../services/sanitize'
import { performanceMonitor } from '../services/performance-monitor'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ArchiveViewerModal } from './ArchiveViewerModal'
import { FeedbackButtons } from './chat/FeedbackButtons'
import { UndoButton } from './chat/UndoButton'
import { UndoConfirmDialog } from './chat/UndoConfirmDialog'
import { SplitOverlay } from './chat/SplitOverlay'
import { computeRoundIndices } from '../store/useFlowStore'
import { createSessionsFromTopicSplit } from './chat/topic-split-utils'
import { s } from './settings/shared'
import type { ChatMessage, ToolCallInfo, PendingConfirmation, TopicSplitResult } from '../types'

/* ---- localStorage keys ---- */
const LS_SESSIONS = 'evo-forge-sessions'

/** P3-42: localStorage 配额检查 + LRU 清理 */
const LS_MAX_SESSIONS = 20
const LS_MAX_MESSAGES_PER_SESSION = 500

/** 清理超出限制的旧会话数据（LRU 策略：保留最近活跃的会话） */
function pruneSessionData(sessions: ChatSession[], activeId: string): ChatSession[] {
  // 1. 裁剪每个会话的消息数量上限
  const pruned = sessions.map((s) => {
    if (s.messages.length > LS_MAX_MESSAGES_PER_SESSION) {
      // 保留最近的消息
      return { ...s, messages: s.messages.slice(-LS_MAX_MESSAGES_PER_SESSION) }
    }
    return s
  })

  // 2. 如果会话数量超过上限，移除最旧的非活跃会话
  if (pruned.length > LS_MAX_SESSIONS) {
    // 按最后消息时间排序，保留活跃会话 + 最近的 N-1 个会话
    const active = pruned.find((s) => s.id === activeId)
    const others = pruned
      .filter((s) => s.id !== activeId)
      .sort((a, b) => {
        const aTime = a.messages[a.messages.length - 1]?.timestamp ?? 0
        const bTime = b.messages[b.messages.length - 1]?.timestamp ?? 0
        return bTime - aTime
      })
      .slice(0, LS_MAX_SESSIONS - 1)
    return active ? [active, ...others] : others
  }

  return pruned
}

/* ---- 凭证类型（对应后端返回的脱敏凭证，与 ModelSection.tsx 一致）---- */
interface CredentialItem {
  id: number
  provider: string
  providerLabel: string
  model: string
  baseURL: string
  apiKeyHint: string
}

/* ---- 会话数据结构 ---- */
interface ChatSession {
  id: string       // 如 'session-1', 'session-2'
  label: string    // 如 '1', '2', '3'
  messages: ChatMessage[]
  /** 是否为话题分离产生的会话 */
  isTopicSplit?: boolean
  /** 话题分离来源会话 ID */
  splitFromSessionId?: string
}

/** 会话存储格式 */
interface SessionStore {
  sessions: ChatSession[]
  activeSessionId: string
}


/** 根据消息内容生成会话名称（取前 20 字符，去除换行） */
function generateSessionNameFromContent(content: string): string {
  const cleaned = content.replace(/\n/g, ' ').trim()
  if (cleaned.length <= 20) return cleaned
  return cleaned.slice(0, 20) + '…'
}

/** 将前端 provider 标签映射为系统提示词策略的 provider 值（与 ModelSection.tsx 一致） */
function toPromptProvider(provider: string): string {
  switch (provider) {
    case 'Anthropic': return 'anthropic'
    case 'OpenAI': return 'openai'
    case 'DeepSeek': return 'deepseek'
    case 'Google': return 'gemini'
    default: return 'default'
  }
}

/* ---- 管道步骤条相关类型与组件 ---- */

/** 管道步骤状态 */
type StepStatus = 'pending' | 'running' | 'success' | 'error'

/** 管道步骤信息 */
interface PipelineStep {
  /** 步骤序号（1-based） */
  index: number
  /** 节点 ID */
  nodeId: string
  /** 节点标签（如 "压缩"、"系统提示"） */
  label: string
  /** 步骤状态 */
  status: StepStatus
  /** 步骤描述（如 "上下文压缩完成"） */
  description: string
}

/** 从 System 消息中解析步骤信息 */
function parseStepFromMessage(msg: ChatMessage): PipelineStep | null {
  if (msg.role !== 'system') return null
  const content = msg.content
  const nodeId = msg.currentNodeId ?? ''

  // 解析状态前缀
  let status: StepStatus = 'pending'
  let description = content
  if (content.startsWith('✅') || content.startsWith('✔')) {
    status = 'success'
    description = content.slice(content.startsWith('✅') ? 1 : 1).trim()
  } else if (content.startsWith('⏳')) {
    status = 'running'
    description = content.slice(1).trim()
  } else if (content.startsWith('❌')) {
    status = 'error'
    description = content.slice(1).trim()
  }

  // 解析标签：格式为 "标签名: 描述"
  const colonIdx = description.indexOf(':')
  const label = colonIdx > 0 ? description.slice(0, colonIdx).trim() : nodeId

  return { index: 0, nodeId, label, status, description }
}

/** 管道步骤条组件 — 将连续的 System 消息合并为横向步骤指示 */
function PipelineStepBar({ steps }: { steps: PipelineStep[] }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        padding: 'var(--space-1) var(--space-2)',
        background: 'var(--color-canvas)',
        borderRadius: 'var(--radius-md)',
      }}
    >
      {steps.map((step, i) => {
        // 根据状态确定样式
        let bgColor = 'var(--color-surface)' // pending: 灰色
        let textColor = 'var(--color-text-tertiary)'
        let content: ReactNode = String(i + 1) // 未开始显示数字

        if (step.status === 'running') {
          bgColor = 'var(--color-warning-subtle, rgba(251, 191, 36, 0.15))'
          textColor = 'var(--color-warning)'
          content = '⏳'
        } else if (step.status === 'success') {
          bgColor = 'var(--color-success-subtle, rgba(34, 197, 94, 0.15))'
          textColor = 'var(--color-success)'
          content = <CheckCircle size={12} weight="fill" />
        } else if (step.status === 'error') {
          bgColor = 'var(--color-error-subtle, rgba(239, 68, 68, 0.15))'
          textColor = 'var(--color-error, #ef4444)'
          content = '❌'
        }

        // Tooltip 内容
        const tooltipText = `${step.nodeId} ${step.label}: ${step.description}`

        return (
          <div
            key={step.nodeId}
            title={tooltipText}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 24,
              height: 24,
              borderRadius: 'var(--radius-sm)',
              background: bgColor,
              color: textColor,
              fontSize: step.status === 'pending' ? 'var(--text-xs)' : 12,
              fontWeight: step.status === 'pending' ? 600 : 400,
              cursor: 'default',
              transition: 'all var(--transition-base)',
              position: 'relative',
            }}
          >
            {content}
          </div>
        )
      })}
    </div>
  )
}

/** 渲染消息列表，将连续的 System 消息合并为步骤条 */
function renderMessages(
  messages: ChatMessage[],
  onUndo?: (roundIndex: number) => void,
  options?: {
    isTaskDone?: boolean
    onTopicSplit?: () => void
    isTopicSplitting?: boolean
    isCompressing?: boolean
  },
) {
  // 找到最后一条 assistant 消息的 id
  let lastAssistantId: string | undefined
  for (let j = messages.length - 1; j >= 0; j--) {
    if (messages[j]!.role === 'assistant' && !messages[j]!.isCompressionSummary) {
      lastAssistantId = messages[j]!.id
      break
    }
  }

  const elements: React.ReactNode[] = []
  let i = 0

  while (i < messages.length) {
    const msg = messages[i]!
    const isLastAssistant = msg.id === lastAssistantId

    const itemProps = {
      message: msg,
      onUndo,
      isLastAssistant,
      isTaskDone: options?.isTaskDone,
      onTopicSplit: options?.onTopicSplit,
      isTopicSplitting: options?.isTopicSplitting,
      isCompressing: options?.isCompressing,
    }

    if (msg.role === 'system') {
      // P2 修复：保留 error 状态的系统消息在聊天流中显示
      // 只有非 error 的系统消息（步骤进度信息）才跳过
      const isError = msg.content.startsWith('❌')
      if (isError) {
        elements.push(<MessageItem key={msg.id} {...itemProps} />)
        i++
      } else {
        // 跳过系统消息（步骤进度信息已在 AgentStatusBar 详情面板中展示）
        while (i < messages.length && messages[i]!.role === 'system') {
          i++
        }
      }
    } else {
      elements.push(<MessageItem key={msg.id} {...itemProps} />)
      i++
    }
  }

  return elements
}

/** 工具调用可展开行 */
function ToolCallItem({ toolCall }: { toolCall: ToolCallInfo }) {
  const [expanded, setExpanded] = useState(toolCall.isExpanded ?? false)
  return (
    <div className="expandable-row">
      <button
        className="expandable-row-header"
        onClick={() => setExpanded(!expanded)}
      >
        <Wrench size={14} style={{ color: 'var(--color-success)' }} />
        <span style={{ ...s.textSm, ...s.medium, color: 'var(--color-text-secondary)' }}>
          {toolCall.name}
        </span>
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-tertiary)' }}>
          {expanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
        </span>
      </button>
      {expanded && (
        <div className="expandable-row-body" style={{ ...s.textSm }}>
          <div style={{ marginBottom: 'var(--space-1)' }}>
            <span style={{ color: 'var(--color-text-tertiary)' }}>Args: </span>
            <code style={{ color: 'var(--color-success)' }}>{sanitizeToolOutput(toolCall.arguments)}</code>
          </div>
          {toolCall.result && (
            <div>
              <span style={{ color: 'var(--color-text-tertiary)' }}>Result: </span>
              <code style={{ color: 'var(--color-warning)' }}>{sanitizeToolOutput(toolCall.result)}</code>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** 消息气泡 — user / assistant / compression-summary 三种角色背景区分 */
function MessageItem({ message, onUndo, isLastAssistant, isTaskDone, onTopicSplit, isTopicSplitting, isCompressing }: {
  message: ChatMessage
  onUndo?: (roundIndex: number) => void
  /** 是否为会话中最后一条 assistant 消息 */
  isLastAssistant?: boolean
  /** 当前任务是否已结束（Agent Loop 未运行） */
  isTaskDone?: boolean
  /** 话题分离回调 */
  onTopicSplit?: () => void
  /** 是否正在话题分离 */
  isTopicSplitting?: boolean
  /** 是否正在压缩 */
  isCompressing?: boolean
}) {
  // P2-47: 后端消息格式降级处理 — 确保必需字段存在
  const safeMessage: ChatMessage = {
    id: message?.id ?? `msg-${crypto.randomUUID()}`,
    role: message?.role ?? 'assistant',
    content: typeof message?.content === 'string' ? message.content : String(message?.content ?? ''),
    timestamp: message?.timestamp ?? Date.now(),
    ...(message?.currentNodeId != null && { currentNodeId: message.currentNodeId }),
    ...(message?.toolCalls && Array.isArray(message.toolCalls) && { toolCalls: message.toolCalls }),
    ...(message?.isStreaming != null && { isStreaming: message.isStreaming }),
    ...(message?.isCompressionSummary != null && { isCompressionSummary: message.isCompressionSummary }),
    ...(message?.compressionBoundary != null && { compressionBoundary: message.compressionBoundary }),
    ...(message?.roundIndex != null && { roundIndex: message.roundIndex }),
  }

  const isUser = safeMessage.role === 'user'
  const [archiveHovered, setArchiveHovered] = useState(false)
  const [isRowHovered, setIsRowHovered] = useState(false)
  const agentLoop = useFlowStore((s) => s.agentLoop)

  // 根据角色确定气泡样式
  const getBubbleStyle = (): React.CSSProperties => {
    if (safeMessage.isCompressionSummary) {
      return {
        maxWidth: '90%',
        borderRadius: 'var(--radius-lg)',
        padding: 'var(--space-2) var(--space-3)',
        lineHeight: 'var(--leading-normal)',
        fontSize: 'var(--text-sm)',
        background: 'var(--color-canvas)',
        color: 'var(--color-text-secondary)',
        borderLeft: '3px solid var(--color-accent)',
      }
    }
    if (isUser) {
      return {
        maxWidth: '85%',
        borderRadius: 'var(--radius-lg)',
        borderBottomLeftRadius: 'var(--radius-sm)',
        padding: 'var(--space-2) var(--space-3)',
        lineHeight: 'var(--leading-normal)',
        fontSize: 'var(--text-base)',
        background: 'var(--color-accent)',
        color: 'var(--color-text-on-accent)',
      }
    }
    // Assistant
    return {
      maxWidth: '85%',
      borderRadius: 'var(--radius-lg)',
      borderBottomRightRadius: 'var(--radius-sm)',
      padding: 'var(--space-2) var(--space-3)',
      lineHeight: 'var(--leading-normal)',
      fontSize: 'var(--text-base)',
      background: 'var(--color-surface)',
      color: 'var(--color-text)',
    }
  }

  return (
    <div
      className="msg-animate"
      style={{
        display: 'flex',
        justifyContent: isUser ? 'flex-end' : 'flex-start',
        alignItems: 'center',
        gap: 4,
      }}
      onMouseEnter={() => setIsRowHovered(true)}
      onMouseLeave={() => setIsRowHovered(false)}
    >
      {/* 用户消息左侧：撤销按钮（悬浮整行时显示） */}
      {isUser && onUndo && safeMessage.roundIndex !== undefined && safeMessage.roundIndex > 0 && (
        <UndoButton
          roundIndex={safeMessage.roundIndex}
          isDisabled={agentLoop.isRunning}
          onUndo={onUndo}
          isVisible={isRowHovered}
        />
      )}
      <div style={getBubbleStyle()}>
        {/* 压缩摘要消息头部 */}
        {safeMessage.isCompressionSummary && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginBottom: 4,
            }}
          >
            <span>📋</span>
            <span style={{ ...s.textSm, ...s.semibold, color: 'var(--color-accent)' }}>
              对话摘要
            </span>
            {safeMessage.compressionBoundary && (
              <span style={{ ...s.textXs, color: 'var(--color-text-tertiary)' }}>
                （{safeMessage.compressionBoundary.archivedCount} 条消息，约 {safeMessage.compressionBoundary.archivedTokens} tokens）
              </span>
            )}
            {safeMessage.compressionBoundary && (
              <button
                onClick={() => {
                  const openArchiveViewer = useCompressionStore.getState().openArchiveViewer
                  const sessionId = useFlowStore.getState().activeSessionId ?? ''
                  openArchiveViewer(sessionId, safeMessage.compressionBoundary!.batchId)
                }}
                onMouseEnter={() => setArchiveHovered(true)}
                onMouseLeave={() => setArchiveHovered(false)}
                style={{
                  marginLeft: 'auto',
                  padding: '0 4px',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  background: archiveHovered ? 'var(--color-accent-subtle)' : 'transparent',
                  color: 'var(--color-accent)',
                  cursor: 'pointer',
                  fontSize: 'var(--text-xs)',
                  transition: 'background var(--transition-base)',
                }}
              >
                查看原文
              </button>
            )}
          </div>
        )}

        {/* Assistant 消息头部 — 显示 "Assistant" 标签 + 节点 ID tag */}
        {!isUser && !safeMessage.isCompressionSummary && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginBottom: 2,
            }}
          >
            <span style={{ ...s.textSm, ...s.semibold, color: 'var(--color-accent)' }}>
              Assistant
            </span>
            {safeMessage.currentNodeId && (
              <span
                className="tag"
                style={{ background: 'var(--color-canvas)', color: 'var(--color-text-tertiary)' }}
              >
                {safeMessage.currentNodeId}
              </span>
            )}
          </div>
        )}

        {/* 消息内容 */}
        {safeMessage.role === 'assistant' || safeMessage.isCompressionSummary ? (
          <MarkdownRenderer content={safeMessage.content.replace(/^[✅✔][^\n]*\n?/gm, '').replace(/\n{2,}/g, '\n').trim()} isStreaming={safeMessage.isStreaming} />
        ) : (
          <div className={safeMessage.isStreaming ? 'typing-cursor' : ''}>
            {safeMessage.content}
          </div>
        )}

        {/* 工具调用列表 */}
        {safeMessage.toolCalls && safeMessage.toolCalls.length > 0 && (
          <div style={{ marginTop: 'var(--space-1)' }}>
            {safeMessage.toolCalls.map((tc) => (
              <ToolCallItem key={tc.id} toolCall={tc} />
            ))}
          </div>
        )}

        {/* 最后一条 assistant 消息底部：话题分离 + 赞踩反馈（仅任务结束时显示） */}
        {isLastAssistant && isTaskDone && !isUser && !safeMessage.isCompressionSummary && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 4,
              marginTop: 'var(--space-2)',
              paddingTop: 'var(--space-1)',
              borderTop: '1px solid var(--color-divider)',
            }}
          >
            {/* 话题分离按钮（赞踩左侧） */}
            {!isTopicSplitting && onTopicSplit && (
              <button
                onClick={onTopicSplit}
                disabled={isCompressing}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 24,
                  height: 24,
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  background: 'transparent',
                  color: isCompressing ? 'var(--color-text-tertiary)' : 'var(--color-text-secondary)',
                  cursor: isCompressing ? 'not-allowed' : 'pointer',
                  opacity: isCompressing ? 0.4 : 1,
                  transition: 'all var(--transition-base)',
                  padding: 0,
                }}
                title="话题分离"
              >
                <Scissors size={14} />
              </button>
            )}

            {/* 分隔线 */}
            <div style={{ width: 1, height: 14, background: 'var(--color-divider)' }} />

            {/* 赞踩反馈按钮 */}
            <FeedbackButtons
              messageId={safeMessage.id}
              currentNodeId={safeMessage.currentNodeId}
              disabled={false}
            />
          </div>
        )}

      </div>

    </div>
  )
}

/** Agent 运行状态栏 */
function AgentStatusBar() {
  const agentLoop = useFlowStore((s) => s.agentLoop)
  const messages = useFlowStore((s) => s.messages)
  const [isExpanded, setIsExpanded] = useState(false)
  const [isHovered, setIsHovered] = useState(false)

  if (!agentLoop.isRunning && agentLoop.completedNodeIds.length === 0) return null

  const completedSteps = isExpanded
    ? messages
        .filter((m) => m.role === 'system' && (m.content.startsWith('✅') || m.content.startsWith('✔')))
        .map((m) => {
          const step = parseStepFromMessage(m)
          return step ? { nodeId: step.nodeId, label: step.label, description: step.description } : null
        })
        .filter((s): s is { nodeId: string; label: string; description: string } => s !== null)
    : []

  return (
    <div style={{ flexShrink: 0, position: 'relative' }}>
      <div style={{ maxHeight: isExpanded ? 300 : 0, overflow: 'hidden', transition: 'max-height 300ms ease', background: 'var(--color-surface)', borderTop: '1px solid var(--color-border)' }}>
        <div style={{ padding: 'var(--space-2) var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
          {completedSteps.map((step) => (
            <div key={step.nodeId} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: '2px 0' }}>
              <CheckCircle size={12} weight="fill" style={{ color: 'var(--color-success)', flexShrink: 0 }} />
              <span style={{ ...s.textXs, color: 'var(--color-text-secondary)', fontWeight: 600 }}>{step.label}</span>
              {step.description && <span style={{ ...s.textXs, color: 'var(--color-text-tertiary)' }}>{step.description}</span>}
            </div>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', height: 24, padding: '0 var(--space-2)', background: 'var(--color-surface)', borderTop: '1px solid var(--color-border)' }}>
        <div className={agentLoop.isRunning ? 'status-pulse' : ''} style={{ width: 6, height: 6, borderRadius: '50%', background: agentLoop.isRunning ? 'var(--color-warning)' : 'var(--color-success)' }} />
        {agentLoop.isRunning ? (
          <span style={{ ...s.textSm, color: 'var(--color-text-secondary)' }}>运行中: {agentLoop.currentNodeId ?? '...'}</span>
        ) : (
          <span onClick={() => setIsExpanded(!isExpanded)} onMouseEnter={() => setIsHovered(true)} onMouseLeave={() => setIsHovered(false)} style={{ ...s.textSm, color: 'var(--color-text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none', transition: 'color var(--transition-base)', ...(isHovered ? { color: 'var(--color-accent)' } : {}) }}>
            {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
            完成 ({agentLoop.completedNodeIds.length})
          </span>
        )}
        <div style={{ flex: 1, marginLeft: 'var(--space-1)', overflow: 'hidden', height: 4, background: 'var(--color-canvas)', borderRadius: 2 }}>
          <div style={{ height: '100%', background: 'var(--color-accent)', borderRadius: 2, width: `${Math.max(5, (agentLoop.completedNodeIds.length / 9) * 100)}%`, transition: 'width 300ms ease' }} />
        </div>
      </div>
    </div>
  )
}


/** ChatToolbar：权限模式 + LLM 状态指示器 + 模型选择器 */
function ChatToolbar() {
  // ---- LLM 状态 ----
  const [llmStatus, setLlmStatus] = useState<{
    isRealLLM: boolean
    model: string
    provider: string
  } | null>(null)
  const activeModelName = useFlowStore((s) => s.activeModelName)

  // ---- 模型选择（后端 API） ----
  const [credentials, setCredentials] = useState<CredentialItem[]>([])
  const [activeCredentialId, setActiveCredentialId] = useState<number | null>(null)
  const [llmConfigured, setLlmConfigured] = useState(false)
  const setActiveModelName = useFlowStore((s) => s.setActiveModelName)
  const modelTestResult = useFlowStore((s) => s.modelTestResult)
  const setModelTestResult = useFlowStore((s) => s.setModelTestResult)
  const modelTesting = useFlowStore((s) => s.modelTesting)
  const setModelTesting = useFlowStore((s) => s.setModelTesting)

  // 模型测试结果 2 秒后自动消失
  useEffect(() => {
    if (modelTestResult && !modelTesting) {
      const timer = setTimeout(() => setModelTestResult(null), 2000)
      return () => clearTimeout(timer)
    }
  }, [modelTestResult, modelTesting, setModelTestResult])





  // ---- 初始化：从后端 API 加载凭证列表和 LLM 配置 ----
  useEffect(() => {
    wsClient.getLLMCredentials().then((result) => {
      setCredentials(result.credentials)
      if (result.activeCredentialId != null) {
        setActiveCredentialId(result.activeCredentialId)
      }
      const currentActiveId = result.activeCredentialId ?? activeCredentialId
      if (currentActiveId !== null) {
        const exists = result.credentials.some((c: CredentialItem) => c.id === currentActiveId)
        if (!exists) {
          setActiveCredentialId(null)
        }
      }
    }).catch((err) => {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ChatToolbar] 获取凭证列表失败:', err)
    })
    wsClient.getLLMConfig().then((config) => {
      setLlmConfigured(config.configured)
    }).catch((err) => {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ChatToolbar] 获取 LLM 配置失败:', err)
    })
  }, [])

  // ---- 监听凭证变更事件（来自 ModelSection）----
  useEffect(() => {
    const handler = () => {
      wsClient.getLLMCredentials().then((result) => {
        setCredentials(result.credentials)
        if (result.activeCredentialId != null) {
          setActiveCredentialId(result.activeCredentialId)
        }
      }).catch((err) => {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[ChatToolbar] 凭证变更后刷新失败:', err)
      })
      wsClient.getLLMConfig().then((config) => {
        setLlmConfigured(config.configured)
      }).catch((err) => {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[ChatToolbar] 凭证变更后获取 LLM 配置失败:', err)
      })
    }
    window.addEventListener('llm-credentials-changed', handler)
    return () => window.removeEventListener('llm-credentials-changed', handler)
  }, [])

  // ---- 获取 LLM 连接状态 ----
  useEffect(() => {
    wsClient.getLLMConfig().then((config) => {
      setLlmStatus({
        isRealLLM: config.isRealLLM,
        model: config.model,
        provider: config.provider,
      })
    }).catch(() => {
      setLlmStatus(null)
    })
  }, [activeModelName])


  // ---- 连接状态指示点颜色 ----
  let dotColor = 'var(--color-text-tertiary)' // 灰色：无模型
  if (llmStatus?.isRealLLM) {
    dotColor = 'var(--color-success)' // 绿色：后端已连接 LLM
  } else if (activeModelName) {
    dotColor = 'var(--color-warning)' // 黄色：有模型但未连接后端
  }

  // ---- 凭证切换 ----
  const handleCredentialChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newId = Number(e.target.value)
    if (isNaN(newId)) return
    setActiveCredentialId(newId)
    setModelTestResult(null)

    const cred = credentials.find((c) => c.id === newId)
    if (cred) {
      setActiveModelName(cred.model)
      try {
        await wsClient.activateCredential(cred.id)
      } catch (err: any) {
        setModelTestResult({
          success: false,
          message: `切换失败: ${err.message ?? String(err)}`,
        })
        return
      }
      try {
        await wsClient.setPromptProvider(toPromptProvider(cred.providerLabel))
      } catch (err) {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[ChatToolbar] 提示词策略切换失败:', err)
      }
      setModelTestResult({
        success: true,
        message: `已切换到 ${cred.model}`,
      })
    }
  }, [credentials, setActiveModelName])


  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        height: 32,
        padding: '0 var(--space-2)',
        background: 'var(--color-surface)',
        borderTop: '1px solid var(--color-border)',
        fontSize: 'var(--text-xs)',
        gap: 'var(--space-2)',
        position: 'relative',
      }}
    >
      {/* 左侧：权限模式选择器 */}
      <PermissionModeSelector />

      {/* 右侧：连接状态指示点 + 模型下拉框 + Toast */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', position: 'relative' }}>
        {/* 模型测试 Toast（浮在模型选择器上方） */}
        {(modelTesting || modelTestResult) && (
          <div style={{
            position: 'absolute', bottom: '100%', right: 0, marginBottom: 4, zIndex: 100,
            padding: '4px 10px', borderRadius: 4, fontSize: 11, fontFamily: 'var(--font-sans)',
            boxShadow: '0 2px 8px rgba(0,0,0,0.3)', maxWidth: 260,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            ...(modelTesting
              ? { background: 'rgba(245, 158, 11, 0.15)', color: 'var(--color-warning)', border: '1px solid rgba(245, 158, 11, 0.3)' }
              : modelTestResult!.success
                ? { background: 'rgba(34, 197, 94, 0.15)', color: 'var(--color-success)', border: '1px solid rgba(34, 197, 94, 0.3)' }
                : { background: 'rgba(239, 68, 68, 0.15)', color: 'var(--color-danger)', border: '1px solid rgba(239, 68, 68, 0.3)' }),
          }}>
            {modelTesting ? '测试中...' : modelTestResult!.message}
          </div>
        )}
        <div
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: modelTesting
              ? 'var(--color-warning)'
              : modelTestResult
                ? (modelTestResult.success ? 'var(--color-success)' : 'var(--color-danger)')
                : dotColor,
            flexShrink: 0,
          }}
        />
        {!llmConfigured || credentials.length === 0 ? (
          <span style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--text-xs)' }}>
            未配置模型
          </span>
        ) : (
          <select
            value={activeCredentialId ?? ''}
            onChange={handleCredentialChange}
            disabled={modelTesting}
            style={{
              height: 20,
              padding: '0 var(--space-1)',
              background: 'var(--color-canvas)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-sm)',
              fontSize: 'var(--text-xs)',
              color: 'var(--color-text)',
              outline: 'none',
              cursor: modelTesting ? 'wait' : 'pointer',
              opacity: modelTesting ? 0.7 : 1,
            }}
          >
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>{c.providerLabel} / {c.model}</option>
            ))}
          </select>
        )}
      </div>
    </div>
  )
}

/** 选中节点提示标签 */
function SelectedNodeIndicator({ label }: { label: string }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: 'var(--space-1) var(--space-3)',
        background: 'var(--color-accent-subtle)',
        borderBottom: '1px solid var(--color-border)',
      }}
    >
      <span style={{ fontSize: 'var(--text-xs)' }}>📍</span>
      <span style={{ ...s.textXs, color: 'var(--color-text-secondary)' }}>
        已选中: {label}
      </span>
    </div>
  )
}

/** 确认请求对话框 */
function ConfirmDialog({ confirmation }: { confirmation: PendingConfirmation }) {
  const confirmAction = useFlowStore((s) => s.confirmAction)
  const [hoveredBtn, setHoveredBtn] = useState<'approve' | 'deny' | null>(null)

  const handleApprove = useCallback(() => {
    confirmAction(confirmation.requestId, true)
  }, [confirmAction, confirmation.requestId])

  const handleDeny = useCallback(() => {
    confirmAction(confirmation.requestId, false)
  }, [confirmAction, confirmation.requestId])

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.5)',
        zIndex: 100,
      }}
    >
      <div
        style={{
          background: 'var(--color-surface)',
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-lg)',
          padding: 'var(--space-4)',
          maxWidth: 360,
          width: '90%',
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)',
        }}
      >
        {/* 标题 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
            marginBottom: 'var(--space-3)',
          }}
        >
          <span style={{ fontSize: 16 }}>⚠️</span>
          <span style={{ ...s.textBase, ...s.semibold, color: 'var(--color-text)' }}>
            操作确认
          </span>
        </div>

        {/* 消息内容 */}
        <div
          style={{
            ...s.textSm,
            color: 'var(--color-text-secondary)',
            marginBottom: 'var(--space-4)',
            lineHeight: 'var(--leading-normal)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {confirmation.message}
        </div>

        {/* 选项列表 */}
        {confirmation.options && confirmation.options.length > 0 && (
          <div
            style={{
              marginBottom: 'var(--space-3)',
              padding: 'var(--space-2)',
              background: 'var(--color-canvas)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            {confirmation.options.map((opt, i) => (
              <div
                key={i}
                style={{
                  ...s.textXs,
                  color: 'var(--color-text-tertiary)',
                  padding: '2px 0',
                }}
              >
                • {opt}
              </div>
            ))}
          </div>
        )}

        {/* 按钮区域 */}
        <div style={{ display: 'flex', gap: 'var(--space-2)', justifyContent: 'flex-end' }}>
          <button
            onClick={handleDeny}
            onMouseEnter={() => setHoveredBtn('deny')}
            onMouseLeave={() => setHoveredBtn(null)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 12px',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              background: hoveredBtn === 'deny' ? 'var(--color-canvas)' : 'transparent',
              color: 'var(--color-text-secondary)',
              ...s.textSm,
              cursor: 'pointer',
              transition: 'background var(--transition-base)',
            }}
          >
            <XCircle size={14} />
            拒绝
          </button>
          <button
            onClick={handleApprove}
            onMouseEnter={() => setHoveredBtn('approve')}
            onMouseLeave={() => setHoveredBtn(null)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 12px',
              border: 'none',
              borderRadius: 'var(--radius-md)',
              background: hoveredBtn === 'approve' ? 'var(--color-accent-hover, #3b82f6)' : 'var(--color-accent)',
              color: 'var(--color-text-on-accent)',
              ...s.textSm,
              cursor: 'pointer',
              transition: 'background var(--transition-base)',
            }}
          >
            <CheckCircle size={14} />
            允许
          </button>
        </div>
      </div>
    </div>
  )
}

/** 权限模式选项配置 */
const PERMISSION_MODE_OPTIONS: { mode: PermissionMode; icon: string; label: string; description: string }[] = [
  { mode: 'strict', icon: '🔒', label: '严格', description: '所有非低风险操作需确认，最安全' },
  { mode: 'default', icon: '⚖️', label: '默认', description: '基于风险配置的决策矩阵，平衡安全与便利' },
  { mode: 'auto', icon: '⚡', label: '自动', description: '低风险自动允许，中风险需确认，推荐日常使用' },
  { mode: 'bypassPermissions', icon: '🔓', label: '全部放通', description: '跳过所有权限检查，最便利' },
]

/** 权限模式选择器 — 盾牌图标按钮 + 下拉菜单 */
function PermissionModeSelector() {
  const permissionMode = useFlowStore((s) => s.permissionMode)
  const setPermissionMode = useFlowStore((s) => s.setPermissionMode)
  const [isOpen, setIsOpen] = useState(false)
  const [isHovered, setIsHovered] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)

  // 点击外部关闭下拉菜单
  useEffect(() => {
    if (!isOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isOpen])

  const currentOption = PERMISSION_MODE_OPTIONS.find((o) => o.mode === permissionMode) ?? PERMISSION_MODE_OPTIONS[1]!

  return (
    <div ref={dropdownRef} style={{ position: 'relative' }}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        title={`权限模式: ${currentOption.label} — ${currentOption.description}`}
        className="icon-btn"
        style={{
          background: isOpen
            ? 'var(--color-accent-subtle)'
            : isHovered
              ? 'var(--color-hover)'
              : 'transparent',
          color: isOpen ? 'var(--color-accent)' : 'var(--color-text-secondary)',
        }}
      >
        {permissionMode === 'strict' && <Lock size={16} />}
        {permissionMode === 'default' && <Shield size={16} />}
        {permissionMode === 'auto' && <Lightning size={16} />}
        {permissionMode === 'bypassPermissions' && <LockOpen size={16} />}
      </button>

      {/* 下拉菜单 */}
      {isOpen && (
        <div
          style={{
            position: 'absolute',
            bottom: '100%',
            left: 0,
            marginBottom: 4,
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)',
            padding: '4px 0',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
            zIndex: 200,
            minWidth: 200,
          }}
        >
          {PERMISSION_MODE_OPTIONS.map((option) => {
            const isSelected = option.mode === permissionMode
            return (
              <button
                key={option.mode}
                onClick={() => {
                  setPermissionMode(option.mode)
                  setIsOpen(false)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  padding: '6px 12px',
                  border: 'none',
                  background: isSelected ? 'var(--color-accent-subtle)' : 'transparent',
                  color: isSelected ? 'var(--color-accent)' : 'var(--color-text)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'background var(--transition-base)',
                }}
                onMouseEnter={(e) => {
                  if (!isSelected) e.currentTarget.style.background = 'var(--color-hover)'
                }}
                onMouseLeave={(e) => {
                  if (!isSelected) e.currentTarget.style.background = 'transparent'
                }}
              >
                <span style={{ fontSize: 14, flexShrink: 0 }}>{option.icon}</span>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: 'var(--text-sm)', fontWeight: isSelected ? 600 : 400 }}>{option.label}</span>
                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-tertiary)', lineHeight: 1.3 }}>{option.description}</span>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 会话选择上拉面板 */
function SessionPickerPanel({
  sessions,
  activeSessionId,
  onSwitchSession,
  onCreateSession,
  onRenameSession,
  onDeleteSession,
  onExportSession,
  onClose,
}: {
  sessions: ChatSession[]
  activeSessionId: string
  onSwitchSession: (sessionId: string) => void
  onCreateSession: () => void
  onRenameSession: (sessionId: string, newLabel: string) => void
  onDeleteSession: (sessionId: string) => void
  onExportSession: (session: ChatSession) => void
  onClose: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [hoveredSessionId, setHoveredSessionId] = useState<string | null>(null)

  // 点击外部关闭面板
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    // 延迟绑定，避免当前点击事件立即触发关闭
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [onClose])

  // 开始改名
  const handleStartRename = useCallback((session: ChatSession) => {
    setRenamingSessionId(session.id)
    setRenameValue(session.label)
  }, [])

  // 确认改名
  const handleConfirmRename = useCallback(() => {
    if (renamingSessionId && renameValue.trim()) {
      onRenameSession(renamingSessionId, renameValue.trim())
    }
    setRenamingSessionId(null)
    setRenameValue('')
  }, [renamingSessionId, renameValue, onRenameSession])

  // 取消改名
  const handleCancelRename = useCallback(() => {
    setRenamingSessionId(null)
    setRenameValue('')
  }, [])

  // 改名输入框键盘事件
  const handleRenameKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleConfirmRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      handleCancelRename()
    }
  }, [handleConfirmRename, handleCancelRename])

  return (
    <div
      ref={panelRef}
      style={{
        position: 'absolute',
        bottom: '100%',
        left: 0,
        marginBottom: 4,
        width: 280,
        maxHeight: 320,
        background: 'var(--color-surface)',
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
        zIndex: 200,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* 历史会话列表（可滚动） */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 0' }}>
        {sessions.map((session, index) => {
          const isActive = session.id === activeSessionId
          const isHovered = session.id === hoveredSessionId
          const isRenaming = session.id === renamingSessionId
          // 编号从下至上为 1, 2, 3...（最新会话 = 1）
          const positionNumber = sessions.length - index

          return (
            <div
              key={session.id}
              onClick={() => {
                if (!isRenaming) {
                  onSwitchSession(session.id)
                  onClose()
                }
              }}
              onMouseEnter={() => setHoveredSessionId(session.id)}
              onMouseLeave={() => setHoveredSessionId(null)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 10px',
                cursor: isRenaming ? 'default' : 'pointer',
                background: isActive ? 'var(--color-accent-subtle)' : 'transparent',
                transition: 'background var(--transition-base)',
              }}
            >
              {/* 位置编号 */}
              <span style={{
                fontSize: 'var(--text-xs)',
                color: 'var(--color-text-tertiary)',
                width: 20,
                flexShrink: 0,
                textAlign: 'right',
              }}>
                {positionNumber}.
              </span>

              {/* 话题分离标识 */}
              {session.isTopicSplit && (
                <span style={{ fontSize: 12, flexShrink: 0 }} title="话题分离产生的会话">
                  🔀
                </span>
              )}

              {/* 会话名称 / 改名输入框 */}
              {isRenaming ? (
                <input
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={handleRenameKeyDown}
                  onBlur={handleConfirmRename}
                  autoFocus
                  style={{
                    flex: 1,
                    border: '1px solid var(--color-accent)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '2px 4px',
                    fontSize: 'var(--text-sm)',
                    background: 'var(--color-canvas)',
                    color: 'var(--color-text)',
                    outline: 'none',
                  }}
                />
              ) : (
                <span style={{
                  flex: 1,
                  fontSize: 'var(--text-sm)',
                  color: isActive ? 'var(--color-accent)' : 'var(--color-text)',
                  fontWeight: 400,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {session.label}
                </span>
              )}

              {/* 操作按钮（悬浮时显示） */}
              {(isHovered || isRenaming) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      handleStartRename(session)
                    }}
                    title="改名"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 22,
                      height: 22,
                      border: 'none',
                      borderRadius: 'var(--radius-sm)',
                      background: 'transparent',
                      color: 'var(--color-text-tertiary)',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = 'var(--color-text-secondary)'
                      e.currentTarget.style.background = 'var(--color-hover)'
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = 'var(--color-text-tertiary)'
                      e.currentTarget.style.background = 'transparent'
                    }}
                  >
                    <PencilSimple size={13} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      if (sessions.length > 1) {
                        onDeleteSession(session.id)
                      }
                    }}
                    title="删除"
                    disabled={sessions.length <= 1}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 22,
                      height: 22,
                      border: 'none',
                      borderRadius: 'var(--radius-sm)',
                      background: 'transparent',
                      color: 'var(--color-text-tertiary)',
                      cursor: sessions.length <= 1 ? 'not-allowed' : 'pointer',
                      opacity: sessions.length <= 1 ? 0.4 : 1,
                    }}
                    onMouseEnter={(e) => {
                      if (sessions.length > 1) {
                        e.currentTarget.style.color = 'var(--color-danger)'
                        e.currentTarget.style.background = 'var(--color-hover)'
                      }
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = 'var(--color-text-tertiary)'
                      e.currentTarget.style.background = 'transparent'
                    }}
                  >
                    <Trash size={13} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      onExportSession(session)
                    }}
                    title="导出"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 22,
                      height: 22,
                      border: 'none',
                      borderRadius: 'var(--radius-sm)',
                      background: 'transparent',
                      color: 'var(--color-text-tertiary)',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = 'var(--color-text-secondary)'
                      e.currentTarget.style.background = 'var(--color-hover)'
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = 'var(--color-text-tertiary)'
                      e.currentTarget.style.background = 'transparent'
                    }}
                  >
                    <Export size={13} />
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* 分割线 */}
      <div style={{ borderTop: '1px solid var(--color-border)' }} />

      {/* 新建会话按钮 */}
      <div
        onClick={() => {
          onCreateSession()
          onClose()
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = 'var(--color-hover)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          cursor: 'pointer',
          transition: 'background var(--transition-base)',
        }}
      >
        <Sparkle size={14} style={{ color: 'var(--color-accent)' }} />
        <span style={{ fontSize: 'var(--text-sm)', color: 'var(--color-accent)', fontWeight: 500 }}>
          新建会话
        </span>
      </div>
    </div>
  )
}

/** 压缩状态提示条 */
function CompressionStatusBar() {
  const isCompressing = useCompressionStore((s) => s.isCompressing)
  const lastResult = useCompressionStore((s) => s.lastResult)
  const error = useCompressionStore((s) => s.error)
  const config = useCompressionStore((s) => s.config)
  const clearError = useCompressionStore((s) => s.clearError)
  const openArchiveViewer = useCompressionStore((s) => s.openArchiveViewer)
  const [showResult, setShowResult] = useState(false)

  // 3秒后自动隐藏结果提示
  useEffect(() => {
    if (lastResult && !isCompressing) {
      setShowResult(true)
      const timer = setTimeout(() => setShowResult(false), 5000)
      return () => clearTimeout(timer)
    }
  }, [lastResult, isCompressing])

  // 错误提示3秒后自动消失
  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => clearError(), 5000)
      return () => clearTimeout(timer)
    }
  }, [error, clearError])

  if (!isCompressing && !showResult && !error) return null

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      padding: '4px var(--space-2)',
      fontSize: 'var(--text-xs)',
      ...(isCompressing
        ? { background: 'var(--color-accent-subtle)', color: 'var(--color-accent)' }
        : error
          ? { background: 'rgba(239, 68, 68, 0.1)', color: 'var(--color-danger)' }
          : { background: 'rgba(34, 197, 94, 0.1)', color: 'var(--color-success)' }),
      borderTopWidth: 1,
      borderTopStyle: 'solid',
      borderColor: isCompressing
        ? 'var(--color-accent-muted)'
        : error
          ? 'rgba(239, 68, 68, 0.2)'
          : 'rgba(34, 197, 94, 0.2)',
    }}>
      {isCompressing && (
        <>
          <Sparkle size={12} weight="fill" className="loading-spin" />
          <span>正在压缩对话历史...</span>
        </>
      )}
      {!isCompressing && error && (
        <span>压缩失败: {error}</span>
      )}
      {!isCompressing && showResult && lastResult && !lastResult.skipped && (
        <>
          <CheckCircle size={12} weight="fill" />
          <span>对话历史已压缩：{lastResult.compactedCount} 条消息 → 摘要（节省约 {lastResult.tokensBefore - lastResult.tokensAfter} tokens）</span>
          {config.keepArchive && (
            <button
              onClick={() => openArchiveViewer(useFlowStore.getState().activeSessionId ?? '')}
              style={{
                marginLeft: 4,
                padding: '0 4px',
                border: 'none',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(34, 197, 94, 0.15)',
                color: 'var(--color-success)',
                cursor: 'pointer',
                fontSize: 'var(--text-xs)',
              }}
            >
              查看原文
            </button>
          )}
        </>
      )}
    </div>
  )
}

/** 右侧 AI 对话面板 */
export function ChatPanel() {
  const [input, setInput] = useState('')
  const [isOptimizing, setIsOptimizing] = useState(false)
  const [optimizeError, setOptimizeError] = useState<string | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // ---- 撤销确认状态 ----
  const [undoConfirmState, setUndoConfirmState] = useState<{
    targetRound: number
    affectedRounds: number
  } | null>(null)

  // ---- 话题分离状态 ----
  const [isTopicSplitting, setIsTopicSplitting] = useState(false)
  const [topicSplitProgress, setTopicSplitProgress] = useState<string>('')

  // ---- 会话管理 ----
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      const raw = localStorage.getItem(LS_SESSIONS)
      if (raw) {
        const parsed = JSON.parse(raw) as SessionStore
        if (parsed.sessions && parsed.sessions.length > 0) {
          return parsed.sessions
        }
      }
    } catch (err) {
      console.warn('[ChatPanel] 读取 evo-forge-sessions 失败:', err)
    }
    const defaultSession: ChatSession = { id: 'session-1', label: '1', messages: [] }
    return [defaultSession]
  })

  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    try {
      const raw = localStorage.getItem(LS_SESSIONS)
      if (raw) {
        const parsed = JSON.parse(raw) as SessionStore
        if (parsed.activeSessionId) return parsed.activeSessionId
      }
    } catch (err) {
      console.warn('[ChatPanel] 读取 activeSessionId 失败:', err)
    }
    return 'session-1'
  })

  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const activeSessionIdRef = useRef(activeSessionId)
  activeSessionIdRef.current = activeSessionId
  // 修复根因1：标记初始化是否完成，防止 auto-save 在初始化前用空 messages 覆盖 localStorage
  const isInitializedRef = useRef(false)

  const [showSessionPicker, setShowSessionPicker] = useState(false)



  const messages = useFlowStore((s) => s.messages)
  const agentLoop = useFlowStore((s) => s.agentLoop)
  const nodes = useFlowStore((s) => s.nodes)
  const pendingConfirmation = useFlowStore((s) => s.pendingConfirmation)
  const cancelExecution = useFlowStore((s) => s.cancelExecution)
  const modelTesting = useFlowStore((s) => s.modelTesting)
  const modelTestResult = useFlowStore((s) => s.modelTestResult)

  // ---- 压缩状态 ----
  const isCompressing = useCompressionStore((s) => s.isCompressing)
  const lastResult = useCompressionStore((s) => s.lastResult)
  const compressionError = useCompressionStore((s) => s.error)
  const clearError = useCompressionStore((s) => s.clearError)
  const archiveViewer = useCompressionStore((s) => s.archiveViewer)
  const closeArchiveViewer = useCompressionStore((s) => s.closeArchiveViewer)

  // 获取当前选中节点
  const selectedNode = nodes.find((n) => n.selected)
  const selectedNodeLabel = selectedNode
    ? (selectedNode.data as Record<string, unknown>)?.label as string
    : null

  // 消息列表自动滚动
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // ---- 初始化：同步 activeSessionId 到 useFlowStore，恢复活跃会话消息 ----
  useEffect(() => {
    useFlowStore.setState({ activeSessionId })
    const activeSession = sessions.find((s) => s.id === activeSessionId)
    if (activeSession) {
      useFlowStore.setState({ messages: activeSession.messages })
    }
    // 修复根因1：标记初始化完成，防止 auto-save 在初始化前用空 messages 覆盖 localStorage
    isInitializedRef.current = true
  }, []) // 仅初始化时执行一次

  // ---- 保存会话到 localStorage ----
  const saveSessions = useCallback((newSessions: ChatSession[], newActiveId: string) => {
    try {
      // P3-42: 保存前先裁剪超出限制的数据
      const prunedSessions = pruneSessionData(newSessions, newActiveId)
      localStorage.setItem(LS_SESSIONS, JSON.stringify({
        sessions: prunedSessions,
        activeSessionId: newActiveId,
      } satisfies SessionStore))
    } catch (err) {
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        console.warn('[ChatPanel] localStorage 已满！尝试 LRU 清理后重试...')
        try {
          // P3-42: 配额溢出时，激进清理：活跃会话保留最近 100 条消息
          // 修复根因6：非活跃会话保留最近 50 条消息，而非全部删除，避免消息完全丢失
          const aggressivePruned = newSessions.map((s) =>
            s.id === newActiveId
              ? { ...s, messages: s.messages.slice(-100) }
              : { ...s, messages: s.messages.slice(-50) }
          )
          localStorage.setItem(LS_SESSIONS, JSON.stringify({
            sessions: aggressivePruned,
            activeSessionId: newActiveId,
          } satisfies SessionStore))
          console.warn('[ChatPanel] 激进清理后保存成功')
        } catch (retryErr) {
          console.error('[ChatPanel] 激进清理后仍无法保存:', retryErr)
        }
      } else {
        console.warn('[ChatPanel] 保存会话到 localStorage 失败:', err)
      }
    }
  }, [])

  // ---- 活跃会话消息自动保存（防抖 500ms）----
  useEffect(() => {
    const timer = setTimeout(() => {
      // 修复根因1：初始化完成前不保存，避免空 messages 覆盖 localStorage
      if (!isInitializedRef.current) return

      // 修复根因3：使用 zustand store 的最新 messages，而非闭包捕获的旧值
      // 依赖数组仍包含 messages 以触发重新调度，但 timeout 内部读取最新值
      const currentMessages = useFlowStore.getState().messages
      const currentSessions = sessionsRef.current
      const currentActiveId = activeSessionIdRef.current

      if (currentSessions.length === 0) return

      // 修复根因2：如果 zustand store 的 messages 为空，但 localStorage 中活跃会话有消息，
      // 说明是 workflow 操作（switchWorkflow/createWorkflow/deleteWorkflow/importWorkflow）
      // 清空了 messages，不应覆盖 localStorage 中已保存的消息
      const activeSession = currentSessions.find((s) => s.id === currentActiveId)
      if (currentMessages.length === 0 && activeSession && activeSession.messages.length > 0) {
        return // 不保存，防止 workflow 操作清空 messages 覆盖 localStorage
      }

      const updatedSessions = currentSessions.map((s) =>
        s.id === currentActiveId ? { ...s, messages: currentMessages } : s,
      )
      saveSessions(updatedSessions, currentActiveId)
    }, 500)
    return () => clearTimeout(timer)
  }, [messages, sessions, saveSessions])

  // ---- 页面关闭/刷新时强制保存活跃会话消息 ----
  useEffect(() => {
    const handleBeforeUnload = () => {
      // 修复根因4：初始化完成前不保存，避免空 sessions 导致消息丢失
      if (!isInitializedRef.current) return

      const currentMessages = useFlowStore.getState().messages
      const currentSessions = sessionsRef.current
      const currentActiveId = activeSessionIdRef.current

      if (currentSessions.length === 0) return

      // 修复根因2：空 messages 不覆盖有消息的会话，防止 workflow 操作清空 messages 覆盖 localStorage
      const activeSession = currentSessions.find((s) => s.id === currentActiveId)
      if (currentMessages.length === 0 && activeSession && activeSession.messages.length > 0) {
        return
      }

      const updatedSessions = currentSessions.map((s) =>
        s.id === currentActiveId ? { ...s, messages: currentMessages } : s,
      )
      saveSessions(updatedSessions, currentActiveId)
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [saveSessions])

  // ---- 切换会话 ----
  const handleSwitchSession = useCallback((sessionId: string) => {
    if (sessionId === activeSessionId) return

    const currentMessages = useFlowStore.getState().messages
    const updatedSessions = sessions.map((s) => {
      if (s.id === activeSessionId) {
        // 修复根因5：空 messages 不覆盖有消息的会话，防止 workflow 操作清空 messages 覆盖 localStorage
        if (currentMessages.length === 0 && s.messages.length > 0) {
          return s // 保留原有消息
        }
        return { ...s, messages: currentMessages }
      }
      return s
    })

    const targetSession = updatedSessions.find((s) => s.id === sessionId)
    if (!targetSession) return

    setSessions(updatedSessions)
    setActiveSessionId(sessionId)
    saveSessions(updatedSessions, sessionId)

    useFlowStore.setState({
      messages: targetSession.messages,
      agentLoop: { isRunning: false, currentNodeId: null, completedNodeIds: [], flowingEdgeIds: [] },
      pendingConfirmation: null,
      activeSessionId: sessionId,
    })
  }, [activeSessionId, sessions, saveSessions])

  // ---- 创建新会话 ----
  const handleCreateSession = useCallback(() => {
    const currentMessages = useFlowStore.getState().messages
    const updatedSessions = sessions.map((s) => {
      if (s.id === activeSessionId) {
        // 修复：空 messages 不覆盖有消息的会话，防止 workflow 操作清空 messages 覆盖 localStorage
        if (currentMessages.length === 0 && s.messages.length > 0) {
          return s
        }
        return { ...s, messages: currentMessages }
      }
      return s
    })

    const nextLabel = '新会话'
    const newSession: ChatSession = {
      id: `session-${crypto.randomUUID()}`,
      label: nextLabel,
      messages: [],
    }

    const allSessions = [...updatedSessions, newSession]
    setSessions(allSessions)
    setActiveSessionId(newSession.id)
    saveSessions(allSessions, newSession.id)

    useFlowStore.setState({
      messages: [],
      agentLoop: { isRunning: false, currentNodeId: null, completedNodeIds: [], flowingEdgeIds: [] },
      pendingConfirmation: null,
      activeSessionId: newSession.id,
    })
  }, [sessions, activeSessionId, saveSessions])

  // ---- 删除会话 ----
  const handleDeleteSession = useCallback((sessionId: string) => {
    if (sessions.length <= 1) return

    const currentMessages = useFlowStore.getState().messages

    let updatedSessions = sessions.map((s) => {
      if (s.id === activeSessionId) {
        // 修复：空 messages 不覆盖有消息的会话，防止 workflow 操作清空 messages 覆盖 localStorage
        if (currentMessages.length === 0 && s.messages.length > 0) {
          return s
        }
        return { ...s, messages: currentMessages }
      }
      return s
    })

    updatedSessions = updatedSessions.filter((s) => s.id !== sessionId)
    if (updatedSessions.length === 0) return

    let newActiveId = activeSessionId
    let newMessages = currentMessages
    if (sessionId === activeSessionId) {
      const firstRemaining = updatedSessions[0]!
      newActiveId = firstRemaining.id
      newMessages = firstRemaining.messages
    }

    setSessions(updatedSessions)
    setActiveSessionId(newActiveId)
    saveSessions(updatedSessions, newActiveId)

    useFlowStore.setState({
      messages: newMessages,
      agentLoop: { isRunning: false, currentNodeId: null, completedNodeIds: [], flowingEdgeIds: [] },
      pendingConfirmation: null,
      activeSessionId: newActiveId,
    })

    wsClient.send('chat:session_delete', { sessionId })
  }, [sessions, activeSessionId, saveSessions])

  // ---- 改名会话 ----
  const handleRenameSession = useCallback((sessionId: string, newLabel: string) => {
    const updatedSessions = sessions.map((s) =>
      s.id === sessionId ? { ...s, label: newLabel } : s,
    )
    setSessions(updatedSessions)
    saveSessions(updatedSessions, activeSessionId)
  }, [sessions, activeSessionId, saveSessions])

  // ---- 导出会话（Markdown 格式）----
  const handleExportSession = useCallback((session: ChatSession) => {
    const lines: string[] = []
    lines.push(`# ${session.label}`)
    lines.push('')
    for (const msg of session.messages) {
      if (msg.role === 'user') {
        lines.push('## 👤 用户')
        lines.push('')
        lines.push(msg.content)
        lines.push('')
      } else if (msg.role === 'assistant') {
        lines.push('## 🤖 助手')
        lines.push('')
        lines.push(msg.content)
        lines.push('')
      }
    }
    const mdContent = lines.join('\n')
    const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `session-${session.label}-${Date.now()}.md`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, [])

  // ---- 撤销处理 ----
  const handleUndo = useCallback((roundIndex: number) => {
    // 计算受影响的轮次数
    const messagesWithRounds = computeRoundIndices(messages)
    const maxRound = Math.max(...messagesWithRounds.map((m) => m.roundIndex ?? 0))
    const affectedRounds = maxRound - roundIndex + 1

    setUndoConfirmState({ targetRound: roundIndex, affectedRounds })
  }, [messages])

  const handleUndoConfirm = useCallback(() => {
    if (!undoConfirmState) return

    const { targetRound } = undoConfirmState
    const undoContent = useFlowStore.getState().undoToRound(targetRound)

    // 回填用户输入到输入框
    if (undoContent) {
      setInput(undoContent)
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto'
        textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 100)}px`
      }
    }

    // 更新 sessions 和 localStorage
    const currentMessages = useFlowStore.getState().messages
    const updatedSessions = sessions.map((s) =>
      s.id === activeSessionId ? { ...s, messages: currentMessages } : s,
    )
    setSessions(updatedSessions)
    saveSessions(updatedSessions, activeSessionId)

    setUndoConfirmState(null)
  }, [undoConfirmState, sessions, activeSessionId, saveSessions])

  // ---- 话题分离处理 ----
  const handleTopicSplit = useCallback(async () => {
    // 校验：消息数 < 2
    if (messages.length < 2) {
      useFlowStore.getState().addMessage({
        id: `msg-system-${crypto.randomUUID()}`,
        role: 'assistant',
        content: '⚠️ 消息太少，无法进行话题分离。至少需要 2 条消息。',
        timestamp: Date.now(),
      })
      return
    }

    // 校验：Agent Loop 运行中
    if (agentLoop.isRunning) {
      useFlowStore.getState().addMessage({
        id: `msg-system-${crypto.randomUUID()}`,
        role: 'assistant',
        content: '⚠️ 请等待当前任务完成后再进行话题分离。',
        timestamp: Date.now(),
      })
      return
    }

    setIsTopicSplitting(true)
    setTopicSplitProgress('正在分析话题...')

    try {
      // 构造请求数据
      const requestMessages = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ id: m.id, role: m.role, content: m.content }))

      const result = await wsClient.topicSplit({
        sessionId: activeSessionId,
        messages: requestMessages,
      })

      if (!result.needsSplit || result.topics.length < 2) {
        // 话题统一，无需分离
        useFlowStore.getState().addMessage({
          id: `msg-system-${crypto.randomUUID()}`,
          role: 'assistant',
          content: result.reason ?? '话题统一，无需分离。',
          timestamp: Date.now(),
        })
        setIsTopicSplitting(false)
        setTopicSplitProgress('')
        return
      }

      // 更新动效文字
      setTopicSplitProgress('正在创建新会话...')

      // 创建新会话
      const newSessions = createSessionsFromTopicSplit(result, messages, activeSessionId)

      // 更新 sessions 和 localStorage
      const currentMessages = useFlowStore.getState().messages
      const updatedSessions = sessions.map((s) => {
        if (s.id === activeSessionId) {
          // 修复：空 messages 不覆盖有消息的会话，防止 workflow 操作清空 messages 覆盖 localStorage
          if (currentMessages.length === 0 && s.messages.length > 0) {
            return s
          }
          return { ...s, messages: currentMessages }
        }
        return s
      })
      const allSessions = [...updatedSessions, ...newSessions]
      setSessions(allSessions)

      // 切换到第一个新会话
      const firstNewSession = newSessions[0]!
      setActiveSessionId(firstNewSession.id)
      saveSessions(allSessions, firstNewSession.id)

      useFlowStore.setState({
        messages: firstNewSession.messages,
        agentLoop: { isRunning: false, currentNodeId: null, completedNodeIds: [], flowingEdgeIds: [] },
        pendingConfirmation: null,
        activeSessionId: firstNewSession.id,
      })
    } catch (err) {
      console.warn('[ChatPanel] 话题分离失败:', err)
      useFlowStore.getState().addMessage({
        id: `msg-error-${crypto.randomUUID()}`,
        role: 'assistant',
        content: `⚠️ 话题分离失败：${err instanceof Error ? err.message : '请检查网络连接后重试'}`,
        timestamp: Date.now(),
      })
    } finally {
      setIsTopicSplitting(false)
      setTopicSplitProgress('')
    }
  }, [messages, agentLoop.isRunning, activeSessionId, sessions, saveSessions])

  // 发送消息
  const handleSend = useCallback(async () => {
    const content = input.trim()
    if (!content || agentLoop.isRunning || isCompressing) return

    // 检查是否配置了模型（通过后端 API）
    let hasModel = false
    try {
      const config = await wsClient.getLLMConfig()
      hasModel = config.configured
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志（后端不可用时静默忽略，但记录日志）
      console.warn('[ChatPanel] 检查 LLM 配置失败:', err)
    }
    if (!hasModel) {
      // 添加提示消息
      useFlowStore.getState().addMessage({
        id: `msg-error-${crypto.randomUUID()}`,
        role: 'assistant',
        content: '⚠️ 请先在设置中配置模型 API Key 和端点，才能开始对话。\n\n点击右上角 ⚙️ 图标 → 模型 → 添加模型',
        timestamp: Date.now(),
      })
      return
    }

    setInput('')

    performanceMonitor.startMeasure('skill-load')
    performanceMonitor.markEvent('chat:send', { contentLength: content.length })
    startFlowExecution(content)
    if (textareaRef.current) textareaRef.current.style.height = 'auto'

    // 自动重命名：若当前会话仍为默认名称，则根据首条消息内容命名
    const currentSession = sessions.find((s) => s.id === activeSessionId)
    if (currentSession && (currentSession.label === '新会话' || /^会话 \d+$/.test(currentSession.label) || /^\d+$/.test(currentSession.label))) {
      const newLabel = generateSessionNameFromContent(content)
      const updatedSessions = sessions.map((s) =>
        s.id === activeSessionId ? { ...s, label: newLabel } : s,
      )
      setSessions(updatedSessions)
      saveSessions(updatedSessions, activeSessionId)
    }
  }, [input, agentLoop.isRunning, isCompressing, activeSessionId, sessions, saveSessions])

  // 优化提示词
  const handleOptimize = useCallback(async () => {
    const content = input.trim()
    if (!content || isOptimizing) return
    setIsOptimizing(true)
    setOptimizeError(null)
    try {
      const optimized = await optimizePrompt(content)
      if (optimized === content) {
        // 优化结果与原文相同，说明 LLM 优化失败
        setOptimizeError('优化未生效，LLM 可能暂时不可用')
        setTimeout(() => setOptimizeError(null), 3000)
      } else {
        setInput(optimized)
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto'
          textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 100)}px`
        }
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ChatPanel] 优化提示词失败:', err)
      setOptimizeError('优化失败，请稍后重试')
      setTimeout(() => setOptimizeError(null), 3000)
    } finally {
      setIsOptimizing(false)
    }
  }, [input, isOptimizing])

  // 回车发送
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  // 输入框自适应高度
  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value)
    const t = e.target
    t.style.height = 'auto'
    t.style.height = `${Math.min(t.scrollHeight, 100)}px`
  }

  // 按钮禁用状态
  const isSendDisabled = !input.trim() || isCompressing
  const isOptimizeDisabled = !input.trim() || isOptimizing || isCompressing

  return (
    <div style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* 消息列表 */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 'var(--space-2)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-2)',
        }}
      >
        {messages.length === 0 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              ...s.textBase,
              color: 'var(--color-text-tertiary)',
            }}
          >
            输入消息开始对话
          </div>
        ) : (
          renderMessages(computeRoundIndices(messages), handleUndo, {
            isTaskDone: !agentLoop.isRunning,
            onTopicSplit: handleTopicSplit,
            isTopicSplitting,
            isCompressing,
          })
        )}
        <div ref={messagesEndRef} />
      </div>


      {/* ChatToolbar：权限模式 + LLM 状态 + 模型选择 */}
      <ChatToolbar />

      {/* Agent 状态栏 */}
      <AgentStatusBar />

      {/* 压缩状态提示 */}
      <CompressionStatusBar />

      {/* 选中节点提示 */}
      {selectedNodeLabel && <SelectedNodeIndicator label={selectedNodeLabel} />}

      {/* 输入区域 */}
      <div
        style={{
          display: 'flex',
          gap: 'var(--space-1)',
          padding: 'var(--space-2)',
          borderTop: '1px solid var(--color-border)',
          position: 'relative',
        }}
      >
        {/* 会话选择器 */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setShowSessionPicker(!showSessionPicker)}
            className="icon-btn"
            style={{
              color: showSessionPicker ? 'var(--color-accent)' : 'var(--color-text-secondary)',
              background: showSessionPicker ? 'var(--color-accent-subtle)' : 'transparent',
            }}
            title="会话管理"
          >
            <Plus size={15} weight="bold" />
          </button>
          {showSessionPicker && (
            <SessionPickerPanel
              sessions={sessions}
              activeSessionId={activeSessionId}
              onSwitchSession={handleSwitchSession}
              onCreateSession={handleCreateSession}
              onRenameSession={handleRenameSession}
              onDeleteSession={handleDeleteSession}
              onExportSession={handleExportSession}
              onClose={() => setShowSessionPicker(false)}
            />
          )}
        </div>

        {/* 输入框容器（relative 以容纳绝对定位进度条） */}
        <div style={{ position: 'relative', flex: 1 }}>
          <textarea
            ref={textareaRef}
            value={input}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            placeholder={
              isCompressing ? '正在压缩...'
                : isOptimizing ? '正在优化提示词...'
                : agentLoop.isRunning ? '运行中...'
                : '输入消息...'
            }
            disabled={agentLoop.isRunning || isOptimizing || isCompressing}
            rows={1}
            style={{
              width: '100%',
              resize: 'none',
              outline: 'none',
              background: 'var(--color-input)',
              borderWidth: 1,
              borderStyle: 'solid',
              borderColor: isOptimizing ? 'var(--color-accent)' : 'var(--color-divider)',
              borderRadius: 'var(--radius-md)',
              padding: '6px var(--space-2)',
              ...s.textBase,
              color: 'var(--color-text)',
              lineHeight: 'var(--leading-normal)',
              transition: 'border-color var(--transition-base)',
              opacity: !isOptimizing && (agentLoop.isRunning || isCompressing) ? 0.4 : 1,
            }}
            onFocus={(e) => { if (!isOptimizing) e.currentTarget.style.borderColor = 'var(--color-accent)' }}
            onBlur={(e) => { if (!isOptimizing) e.currentTarget.style.borderColor = 'var(--color-divider)' }}
          />
          {/* 优化中内嵌进度条 */}
          {isOptimizing && (
            <div style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: '2px',
              overflow: 'hidden',
              borderRadius: '0 0 var(--radius-md) var(--radius-md)',
            }}>
              <div
                className="loading-bar"
                style={{
                  height: '100%',
                  background: 'var(--loading-bar-color)',
                  borderRadius: '2px',
                }}
              />
            </div>
          )}
        </div>
        {/* 取消执行按钮 */}
        {agentLoop.isRunning && (
          <button
            onClick={cancelExecution}
            className="icon-btn"
            style={{ color: 'var(--color-error, #ef4444)' }}
            title="取消执行"
          >
            <StopCircle size={15} weight="fill" />
          </button>
        )}
        {/* 优化提示词按钮 */}
        {!agentLoop.isRunning && (
          <button
            onClick={handleOptimize}
            disabled={isOptimizeDisabled}
            className={`icon-btn${isOptimizing ? ' loading-pulse-glow' : ''}`}
            style={{
              color: isOptimizing ? 'var(--color-accent)' : 'var(--color-warning)',
              opacity: !isOptimizing && isOptimizeDisabled ? 0.4 : 1,
              cursor: isOptimizeDisabled ? 'not-allowed' : 'pointer',
            }}
            title={isOptimizing ? '优化中...' : '优化提示词'}
          >
            <Sparkle size={15} weight="fill" className={isOptimizing ? 'loading-spin' : ''} />
          </button>
        )}

        {/* 发送按钮 */}
        {!agentLoop.isRunning && (
          <button
            onClick={handleSend}
            disabled={isSendDisabled}
            className="icon-btn"
            style={{
              background: 'var(--color-accent)',
              color: 'var(--color-text-on-accent)',
              opacity: isSendDisabled ? 0.4 : 1,
              cursor: isSendDisabled ? 'not-allowed' : 'pointer',
            }}
            title="发送"
          >
            <PaperPlaneTilt size={15} weight="fill" />
          </button>
        )}


      </div>

      {/* 状态提示条 */}
      {(isOptimizing || optimizeError) && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px var(--space-2)',
          fontSize: 'var(--text-xs)',
          background: isOptimizing ? 'var(--color-accent-subtle)' : 'rgba(239, 68, 68, 0.1)',
          color: isOptimizing ? 'var(--color-accent)' : 'var(--color-danger)',
          borderTopWidth: 1,
          borderTopStyle: 'solid',
          borderColor: isOptimizing ? 'var(--color-accent-muted)' : 'rgba(239, 68, 68, 0.2)',
        }}>
          {isOptimizing && (
            <>
              <Sparkle size={12} weight="fill" className="loading-spin" />
              <span>正在优化提示词...</span>
            </>
          )}
          {!isOptimizing && optimizeError && (
            <span>{optimizeError}</span>
          )}
        </div>
      )}

      {/* 确认请求对话框 */}
      {pendingConfirmation && <ConfirmDialog confirmation={pendingConfirmation} />}

      {/* 撤销确认对话框 */}
      {undoConfirmState && (
        <UndoConfirmDialog
          targetRound={undoConfirmState.targetRound}
          affectedRounds={undoConfirmState.affectedRounds}
          onConfirm={handleUndoConfirm}
          onCancel={() => setUndoConfirmState(null)}
        />
      )}

      {/* 话题分离动效遮罩 */}
      <SplitOverlay
        visible={isTopicSplitting}
        progressText={topicSplitProgress}
      />

      {/* 存档查看器 */}
      <ArchiveViewerModal
        isOpen={archiveViewer.isOpen}
        onClose={closeArchiveViewer}
        sessionId={archiveViewer.sessionId ?? ''}
      />
    </div>
  )
}
