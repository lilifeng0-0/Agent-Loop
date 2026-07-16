/**
 * FeedbackButtons — 赞/踩反馈按钮组
 *
 * 嵌入 assistant 消息气泡底部，支持赞/踩操作。
 * 点击赞：高亮绿色，取消踩；点击踩：高亮红色，取消赞。
 * 再次点击已选中：取消反馈。
 *
 * @module components/chat/FeedbackButtons
 */

import { useState } from 'react'
import { ThumbsUp, ThumbsDown } from '@phosphor-icons/react'
import { useFlowStore } from '../../store/useFlowStore'
import { wsClient } from '../../services/ws-client'
import type { FeedbackAction } from '../../types'

/** FeedbackButtons 组件 Props */
interface FeedbackButtonsProps {
  /** 消息 ID */
  messageId: string
  /** 当前节点 ID（用于归因） */
  currentNodeId?: string
  /** 是否禁用 */
  disabled?: boolean
}

/** 赞踩反馈按钮组 */
export function FeedbackButtons({ messageId, currentNodeId, disabled }: FeedbackButtonsProps) {
  const messageFeedbacks = useFlowStore((s) => s.messageFeedbacks)
  const setMessageFeedback = useFlowStore((s) => s.setMessageFeedback)
  const activeSessionId = useFlowStore((s) => s.activeSessionId)

  const [thumbUpHovered, setThumbUpHovered] = useState(false)
  const [thumbDownHovered, setThumbDownHovered] = useState(false)

  const currentFeedback: FeedbackAction = messageFeedbacks[messageId] ?? null

  /** 处理反馈点击 */
  const handleFeedback = (feedback: 'positive' | 'negative') => {
    if (disabled) return

    // 更新本地状态
    setMessageFeedback(messageId, feedback)

    // 构造 WebSocket 事件数据
    const feedbackType = currentFeedback === feedback ? null : feedback
    const wsFeedbackType = feedbackType === 'positive'
      ? 'user-positive'
      : feedbackType === 'negative'
        ? 'user-negative'
        : null

    // 发送到后端
    wsClient.send('chat:feedback', {
      sessionId: activeSessionId,
      messageId,
      feedbackType: wsFeedbackType,
      currentNodeId,
    })
  }

  // 赞按钮样式
  const isPositive = currentFeedback === 'positive'
  const thumbUpColor = isPositive
    ? 'var(--color-success)'
    : thumbUpHovered
      ? 'var(--color-success)'
      : 'var(--color-text-tertiary)'
  const thumbUpBg = isPositive
    ? 'rgba(34, 197, 94, 0.15)'
    : thumbUpHovered
      ? 'rgba(34, 197, 94, 0.1)'
      : 'transparent'

  // 踩按钮样式
  const isNegative = currentFeedback === 'negative'
  const thumbDownColor = isNegative
    ? 'var(--color-danger)'
    : thumbDownHovered
      ? 'var(--color-danger)'
      : 'var(--color-text-tertiary)'
  const thumbDownBg = isNegative
    ? 'rgba(239, 68, 68, 0.15)'
    : thumbDownHovered
      ? 'rgba(239, 68, 68, 0.1)'
      : 'transparent'

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        marginTop: 4,
      }}
    >
      <button
        onClick={() => handleFeedback('positive')}
        disabled={disabled}
        title="赞"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          border: 'none',
          borderRadius: 'var(--radius-sm)',
          background: thumbUpBg,
          color: thumbUpColor,
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.4 : 1,
          transition: 'all var(--transition-base)',
          padding: 0,
        }}
        onMouseEnter={() => setThumbUpHovered(true)}
        onMouseLeave={() => setThumbUpHovered(false)}
      >
        <ThumbsUp size={14} weight={isPositive ? 'fill' : 'regular'} />
      </button>
      <button
        onClick={() => handleFeedback('negative')}
        disabled={disabled}
        title="踩"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          border: 'none',
          borderRadius: 'var(--radius-sm)',
          background: thumbDownBg,
          color: thumbDownColor,
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.4 : 1,
          transition: 'all var(--transition-base)',
          padding: 0,
        }}
        onMouseEnter={() => setThumbDownHovered(true)}
        onMouseLeave={() => setThumbDownHovered(false)}
      >
        <ThumbsDown size={14} weight={isNegative ? 'fill' : 'regular'} />
      </button>
    </div>
  )
}