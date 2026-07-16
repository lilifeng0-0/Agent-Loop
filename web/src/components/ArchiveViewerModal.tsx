/**
 * 存档查看器模态框组件
 *
 * 允许用户查看当前会话的所有压缩存档段，点击某个存档段查看其原始消息，
 * 并支持搜索原始消息内容。
 *
 * 功能：
 * - 加载并展示当前会话的所有压缩存档段
 * - 点击"查看原文"展开某个存档段的原始消息
 * - 前端搜索过滤原始消息内容
 * - 紧凑的消息气泡布局
 * - 空状态提示
 *
 * 使用 inline style + CSS 变量，不使用 Tailwind。
 *
 * @module components/ArchiveViewerModal
 */

import { useState, useEffect, useCallback, useMemo } from 'react'
import { X, MagnifyingGlass, CaretDown, CaretRight, User, Robot } from '@phosphor-icons/react'
import { historyStorage } from '../services/history-storage'
import type { ArchivedSegment, ChatMessage } from '../types'

/* ---- Props ---- */

/** 存档查看器模态框属性 */
interface ArchiveViewerModalProps {
  /** 是否显示 */
  isOpen: boolean
  /** 关闭回调 */
  onClose: () => void
  /** 当前会话 ID */
  sessionId: string
}

/* ---- 辅助函数 ---- */

/**
 * 格式化时间戳为可读的日期时间字符串
 *
 * @param timestamp - 毫秒级时间戳
 * @returns 格式化后的日期时间字符串，如 "2026-07-11 22:30"
 */
function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}

/**
 * 格式化 token 数量为可读字符串
 *
 * @param tokens - token 数量
 * @returns 格式化后的字符串，如 "35,000"
 */
function formatTokens(tokens: number): string {
  return tokens.toLocaleString()
}

/* ---- 子组件：存档段卡片 ---- */

/** 存档段卡片属性 */
interface SegmentCardProps {
  /** 存档段序号（1-based） */
  index: number
  /** 存档段数据 */
  segment: ArchivedSegment
  /** 是否已展开 */
  isExpanded: boolean
  /** 展开/收起回调 */
  onToggle: () => void
}

/**
 * 存档段卡片
 *
 * 展示单个压缩存档段的摘要信息，点击"查看原文"可展开原始消息。
 */
function SegmentCard({ index, segment, isExpanded, onToggle }: SegmentCardProps) {
  const [isHovered, setIsHovered] = useState(false)

  const tokensSaved = segment.tokensBefore - segment.tokensAfter

  return (
    <div style={{
      borderBottom: '1px solid var(--color-border)',
      padding: 'var(--space-3) var(--space-4)',
    }}>
      {/* 摘要信息行 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--space-2)',
      }}>
        {/* 序号 */}
        <span style={{
          fontSize: 'var(--text-sm)',
          fontWeight: 600,
          color: 'var(--color-text-tertiary)',
          minWidth: 24,
        }}>
          #{index}
        </span>

        {/* 时间 */}
        <span style={{
          fontSize: 'var(--text-sm)',
          color: 'var(--color-text-secondary)',
        }}>
          {formatTimestamp(segment.compressedAt)}
        </span>

        {/* 弹性占位 */}
        <div style={{ flex: 1 }} />

        {/* 查看原文按钮 */}
        <button
          onClick={onToggle}
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '2px 8px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--color-border)',
            background: isHovered ? 'var(--color-hover)' : 'transparent',
            color: isHovered ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            cursor: 'pointer',
            fontSize: 'var(--text-xs)',
            fontWeight: 500,
            transition: 'background 150ms ease, color 150ms ease',
          }}
        >
          {isExpanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
          查看原文
        </button>
      </div>

      {/* 压缩统计 */}
      <div style={{
        marginTop: 'var(--space-1)',
        marginLeft: 24,
        fontSize: 'var(--text-xs)',
        color: 'var(--color-text-tertiary)',
        display: 'flex',
        gap: 'var(--space-3)',
      }}>
        <span>压缩 {segment.originalMessages.length} 条消息</span>
        <span>节省 {formatTokens(tokensSaved)} tokens</span>
      </div>
    </div>
  )
}

/* ---- 子组件：紧凑消息气泡 ---- */

/** 紧凑消息气泡属性 */
interface CompactMessageBubbleProps {
  /** 消息数据 */
  message: ChatMessage
  /** 搜索关键词（用于高亮） */
  searchKeyword: string
}

/**
 * 紧凑消息气泡
 *
 * 复用 ChatPanel 中类似的消息气泡样式，但使用更紧凑的布局。
 * 支持搜索关键词高亮。
 */
function CompactMessageBubble({ message, searchKeyword }: CompactMessageBubbleProps) {
  const isUser = message.role === 'user'
  const isSystem = message.role === 'system'

  // 系统消息使用居中样式
  if (isSystem) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        padding: 'var(--space-1) 0',
      }}>
        <div style={{
          fontSize: 'var(--text-xs)',
          color: 'var(--color-text-tertiary)',
          fontStyle: 'italic',
          textAlign: 'center',
          maxWidth: '90%',
        }}>
          {message.content}
        </div>
      </div>
    )
  }

  return (
    <div style={{
      display: 'flex',
      justifyContent: isUser ? 'flex-end' : 'flex-start',
      padding: '2px 0',
    }}>
      {/* 助手消息头像 */}
      {!isUser && (
        <div style={{
          flexShrink: 0,
          width: 20,
          height: 20,
          borderRadius: '50%',
          background: 'var(--color-canvas)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: 'var(--space-1)',
          marginTop: 2,
        }}>
          <Robot size={12} style={{ color: 'var(--color-accent)' }} />
        </div>
      )}

      {/* 气泡内容 */}
      <div style={{
        maxWidth: '80%',
        borderRadius: 'var(--radius-md)',
        ...(isUser
          ? {
              borderBottomRightRadius: 'var(--radius-sm)',
              background: 'var(--color-accent)',
              color: 'var(--color-text-on-accent)',
            }
          : {
              borderBottomLeftRadius: 'var(--radius-sm)',
              background: 'var(--color-surface)',
              color: 'var(--color-text)',
              border: '1px solid var(--color-border)',
            }),
        padding: 'var(--space-1) var(--space-2)',
        fontSize: 'var(--text-sm)',
        lineHeight: 1.5,
        wordBreak: 'break-word' as const,
      }}>
        {/* 角色标签（仅助手消息显示） */}
        {!isUser && (
          <div style={{
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
            color: 'var(--color-accent)',
            marginBottom: 2,
          }}>
            助手
          </div>
        )}

        {/* 消息内容（含搜索高亮） */}
        <MessageContent content={message.content} searchKeyword={searchKeyword} />
      </div>

      {/* 用户消息头像 */}
      {isUser && (
        <div style={{
          flexShrink: 0,
          width: 20,
          height: 20,
          borderRadius: '50%',
          background: 'var(--color-accent)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginLeft: 'var(--space-1)',
          marginTop: 2,
        }}>
          <User size={12} style={{ color: 'var(--color-text-on-accent)' }} />
        </div>
      )}
    </div>
  )
}

/* ---- 子组件：消息内容（含搜索高亮） ---- */

/** 消息内容属性 */
interface MessageContentProps {
  /** 消息文本内容 */
  content: string
  /** 搜索关键词 */
  searchKeyword: string
}

/**
 * 消息内容渲染
 *
 * 当存在搜索关键词时，将匹配部分高亮显示。
 */
function MessageContent({ content, searchKeyword }: MessageContentProps) {
  // 无搜索关键词时直接渲染
  if (!searchKeyword.trim()) {
    return <>{content}</>
  }

  // 按搜索关键词分割内容，匹配部分高亮
  const parts = content.split(new RegExp(`(${escapeRegExp(searchKeyword)})`, 'gi'))

  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === searchKeyword.toLowerCase() ? (
          <mark
            key={idx}
            style={{
              background: 'var(--color-warning)',
              color: 'var(--color-text)',
              borderRadius: 2,
              padding: '0 2px',
            }}
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </>
  )
}

/**
 * 转义正则表达式特殊字符
 *
 * @param string - 要转义的字符串
 * @returns 转义后的安全正则字符串
 */
function escapeRegExp(string: string): string {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/* ---- 主组件 ---- */

/**
 * 存档查看器模态框
 *
 * 展示当前会话的所有压缩存档段，支持展开查看原始消息和搜索过滤。
 *
 * @param props - 组件属性
 * @param props.isOpen - 是否显示模态框
 * @param props.onClose - 关闭回调
 * @param props.sessionId - 当前会话 ID
 */
export function ArchiveViewerModal({ isOpen, onClose, sessionId }: ArchiveViewerModalProps) {
  // ─── 状态 ─────────────────────────────────────────

  /** 存档段列表 */
  const [segments, setSegments] = useState<ArchivedSegment[]>([])
  /** 加载中状态 */
  const [isLoading, setIsLoading] = useState(false)
  /** 加载错误信息 */
  const [error, setError] = useState<string | null>(null)
  /** 当前展开的存档段 ID */
  const [expandedSegmentId, setExpandedSegmentId] = useState<string | null>(null)
  /** 展开存档段的原始消息 */
  const [expandedMessages, setExpandedMessages] = useState<ChatMessage[]>([])
  /** 搜索关键词 */
  const [searchKeyword, setSearchKeyword] = useState('')

  // ─── 加载存档段列表 ─────────────────────────────────

  /**
   * 加载当前会话的所有存档段
   *
   * 组件挂载时或 sessionId 变化时触发。
   */
  const loadSegments = useCallback(async () => {
    if (!sessionId) return

    setIsLoading(true)
    setError(null)

    try {
      const result = await historyStorage.getSegmentsBySession(sessionId)
      setSegments(result)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
    } finally {
      setIsLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    if (isOpen) {
      loadSegments()
      // 重置展开状态
      setExpandedSegmentId(null)
      setExpandedMessages([])
      setSearchKeyword('')
    }
  }, [isOpen, loadSegments])

  // ─── 展开存档段 ─────────────────────────────────

  /**
   * 切换展开/收起某个存档段
   *
   * 如果点击的是已展开的存档段，则收起。
   * 如果点击的是新的存档段，则从 IndexedDB 加载原始消息。
   *
   * @param segmentId - 存档段 ID
   */
  const handleToggleSegment = useCallback(async (segmentId: string) => {
    // 如果点击的是已展开的存档段，收起
    if (expandedSegmentId === segmentId) {
      setExpandedSegmentId(null)
      setExpandedMessages([])
      setSearchKeyword('')
      return
    }

    // 展开新的存档段
    try {
      const segment = await historyStorage.getSegment(segmentId)
      if (segment) {
        setExpandedSegmentId(segmentId)
        setExpandedMessages(segment.originalMessages)
        setSearchKeyword('')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[ArchiveViewerModal] 加载存档段原始消息失败:', message)
    }
  }, [expandedSegmentId])

  // ─── 搜索过滤 ─────────────────────────────────

  /** 根据搜索关键词过滤原始消息 */
  const filteredMessages = useMemo(() => {
    if (!searchKeyword.trim()) return expandedMessages

    const keyword = searchKeyword.toLowerCase()
    return expandedMessages.filter((msg) =>
      msg.content.toLowerCase().includes(keyword)
    )
  }, [expandedMessages, searchKeyword])

  // ─── ESC 关闭 & 禁止 body 滚动 ─────────────────────────────────

  useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  useEffect(() => {
    if (isOpen) {
      // 保存当前 overflow 值，关闭时仅在我们设置的值仍存在时才恢复
      const previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => {
        // 仅在当前值是我们设置的 'hidden' 时才恢复
        // 如果其他模态框修改了 overflow，不覆盖
        if (document.body.style.overflow === 'hidden') {
          document.body.style.overflow = previousOverflow || ''
        }
      }
    }
  }, [isOpen])

  // ─── 不显示时返回 null ─────────────────────────────────

  if (!isOpen) return null

  // ─── 渲染 ─────────────────────────────────────────

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      zIndex: 100,
      display: 'flex',
    }}>
      {/* 遮罩层 */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: 'rgba(0, 0, 0, 0.5)',
        }}
        onClick={onClose}
      />

      {/* 模态框主体 */}
      <div style={{
        position: 'relative',
        margin: 'auto',
        width: '640px',
        maxWidth: '90vw',
        maxHeight: '80vh',
        background: 'var(--color-surface)',
        borderRadius: 'var(--radius-lg)',
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 0 60px rgba(0, 0, 0, 0.5)',
        border: '1px solid var(--color-border)',
        overflow: 'hidden',
      }}>
        {/* 标题栏 */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          padding: '0 var(--space-4)',
          height: 48,
          borderBottom: '1px solid var(--color-border)',
          background: 'var(--color-panel)',
          flexShrink: 0,
        }}>
          <span style={{
            fontSize: 'var(--text-base)',
            fontWeight: 600,
            color: 'var(--color-text)',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}>
            📋 对话历史存档
          </span>

          {/* 弹性占位 */}
          <div style={{ flex: 1 }} />

          {/* 关闭按钮 */}
          <button
            onClick={onClose}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 32,
              height: 32,
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              background: 'transparent',
              color: 'var(--color-text-tertiary)',
              cursor: 'pointer',
              transition: 'background 150ms ease, color 150ms ease',
            }}
            onMouseEnter={(e) => {
              const el = e.currentTarget
              el.style.background = 'var(--color-hover)'
              el.style.color = 'var(--color-text)'
            }}
            onMouseLeave={(e) => {
              const el = e.currentTarget
              el.style.background = 'transparent'
              el.style.color = 'var(--color-text-tertiary)'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* 内容区域 */}
        <div style={{
          flex: 1,
          overflow: 'auto',
          display: 'flex',
          flexDirection: 'column',
        }}>
          {/* 加载状态 */}
          {isLoading && (
            <div style={{
              padding: 'var(--space-4)',
              textAlign: 'center',
              color: 'var(--color-text-tertiary)',
              fontSize: 'var(--text-sm)',
            }}>
              加载中...
            </div>
          )}

          {/* 错误状态 */}
          {error && !isLoading && (
            <div style={{
              padding: 'var(--space-4)',
              textAlign: 'center',
              color: 'var(--color-danger)',
              fontSize: 'var(--text-sm)',
            }}>
              加载失败：{error}
            </div>
          )}

          {/* 空状态 */}
          {!isLoading && !error && segments.length === 0 && (
            <div style={{
              padding: 'var(--space-6) var(--space-4)',
              textAlign: 'center',
              color: 'var(--color-text-tertiary)',
              fontSize: 'var(--text-sm)',
            }}>
              暂无压缩存档
            </div>
          )}

          {/* 存档段列表 */}
          {!isLoading && !error && segments.length > 0 && (
            <>
              {/* 列表标题 */}
              <div style={{
                padding: 'var(--space-2) var(--space-4)',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
                color: 'var(--color-text-tertiary)',
                textTransform: 'uppercase' as const,
                letterSpacing: 0.5,
                borderBottom: '1px solid var(--color-border)',
              }}>
                压缩记录：
              </div>

              {/* 存档段卡片列表 */}
              {segments.map((segment, idx) => (
                <SegmentCard
                  key={segment.id}
                  index={idx + 1}
                  segment={segment}
                  isExpanded={expandedSegmentId === segment.id}
                  onToggle={() => handleToggleSegment(segment.id)}
                />
              ))}
            </>
          )}

          {/* 展开的原始消息区域 */}
          {expandedSegmentId && (
            <div style={{
              borderTop: '2px solid var(--color-border)',
              display: 'flex',
              flexDirection: 'column',
            }}>
              {/* 分隔标题 */}
              <div style={{
                padding: 'var(--space-2) var(--space-4)',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
                color: 'var(--color-text-tertiary)',
                textAlign: 'center',
                background: 'var(--color-canvas)',
              }}>
                ─── 原始消息 ───
              </div>

              {/* 搜索框 */}
              <div style={{
                padding: 'var(--space-2) var(--space-4)',
                borderBottom: '1px solid var(--color-border)',
                background: 'var(--color-canvas)',
              }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  background: 'var(--color-surface)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  padding: 'var(--space-1) var(--space-2)',
                }}>
                  <MagnifyingGlass size={14} style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
                  <input
                    type="text"
                    placeholder="搜索消息内容..."
                    value={searchKeyword}
                    onChange={(e) => setSearchKeyword(e.target.value)}
                    style={{
                      flex: 1,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: 'var(--color-text)',
                      fontSize: 'var(--text-sm)',
                      padding: '2px 0',
                    }}
                  />
                  {searchKeyword && (
                    <button
                      onClick={() => setSearchKeyword('')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: 'none',
                        background: 'var(--color-text-tertiary)',
                        color: 'var(--color-surface)',
                        cursor: 'pointer',
                        fontSize: 10,
                        lineHeight: 1,
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
                {/* 搜索结果统计 */}
                {searchKeyword.trim() && (
                  <div style={{
                    marginTop: 'var(--space-1)',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--color-text-tertiary)',
                  }}>
                    找到 {filteredMessages.length} / {expandedMessages.length} 条消息
                  </div>
                )}
              </div>

              {/* 消息列表 */}
              <div style={{
                padding: 'var(--space-2) var(--space-3)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-1)',
                maxHeight: '40vh',
                overflow: 'auto',
              }}>
                {filteredMessages.length === 0 && searchKeyword.trim() ? (
                  <div style={{
                    padding: 'var(--space-4)',
                    textAlign: 'center',
                    color: 'var(--color-text-tertiary)',
                    fontSize: 'var(--text-sm)',
                  }}>
                    未找到匹配的消息
                  </div>
                ) : (
                  filteredMessages.map((msg) => (
                    <CompactMessageBubble
                      key={msg.id}
                      message={msg}
                      searchKeyword={searchKeyword}
                    />
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}