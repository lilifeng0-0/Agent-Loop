/**
 * Checkpoint 可视化面板
 *
 * 显示 Checkpoint 写入进度、完成通知、错误提示和历史时间线，支持：
 * - 实时显示写入进度（WebSocket checkpoint:progress 事件）
 * - 显示完成通知（checkpoint:complete 事件）
 * - 显示错误提示（checkpoint:error 事件）
 * - 显示历史 Checkpoint 时间线
 * - 点击条目展开查看 checkpoint.md、MEMORY.md、notes.md 内容
 * - 手动触发 Checkpoint（调用 POST /api/checkpoint/trigger）
 *
 * @module components/CheckpointPanel
 */

import { useEffect, useCallback } from 'react'
import { useV2Store } from '../store/useV2Store'
import { wsClient } from '../services/ws-client'
import { CheckpointTimeline } from './CheckpointTimeline'
import { s } from './settings/shared'
import type { CheckpointRecord, CheckpointError } from '../types/v2'

// ===== V2 WebSocket 事件常量 =====

const V2_WS_EVENTS = {
  CHECKPOINT_PROGRESS: 'checkpoint:progress',
  CHECKPOINT_COMPLETE: 'checkpoint:complete',
  CHECKPOINT_ERROR: 'checkpoint:error',
} as const

// ===== 骨架屏组件 =====

/** Checkpoint 时间线条目骨架屏 */
function CheckpointTimelineSkeleton() {
  return (
    <div style={{ display: 'flex', gap: 12 }} className="animate-pulse">
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div style={{ width: 12, height: 12, borderRadius: 6, background: 'var(--color-border)' }} />
        <div style={{ width: 2, height: 40, background: 'var(--color-border)' }} />
      </div>
      <div style={{ flex: 1 }}>
        <div style={{ height: 14, width: 128, borderRadius: 6, background: 'var(--color-border)' }} />
      </div>
    </div>
  )
}

// ===== 进度条组件 =====

/** Checkpoint 写入进度条 */
function CheckpointProgressBar() {
  const progress = useV2Store((s) => s.checkpointProgress)
  const isWriting = useV2Store((s) => s.checkpointWriting)

  if (!isWriting || !progress) return null

  return (
    <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div className="animate-pulse" style={{ width: 8, height: 8, borderRadius: 6, ...s.warning, background: 'var(--color-warning)' }} />
        <span style={{ ...s.text2xs, ...s.textSecondary }}>
          正在写入 Checkpoint...
        </span>
        <span style={{ ...s.text2xs, ...s.textTertiary, fontFamily: 'var(--font-mono)' }}>
          {progress.sessionId.slice(0, 8)}
        </span>
        <div style={{ flex: 1, height: 6, ...s.canvas, borderRadius: 6, overflow: 'hidden', marginLeft: 8 }}>
          <div
            style={{ height: '100%', background: 'var(--color-accent)', borderRadius: 6, transition: 'all 150ms ease', width: `${progress.progress}%` }}
          />
        </div>
        <span style={{ ...s.text2xs, ...s.textTertiary }}>{progress.progress}%</span>
      </div>
    </div>
  )
}

// ===== 最近错误提示 =====

/** 最近错误提示 */
function RecentErrorBanner() {
  const errors = useV2Store((s) => s.checkpointErrors)

  // 只显示最近一条错误
  const recentError = errors.length > 0 ? errors[errors.length - 1] : null

  if (!recentError) return null

  // 5秒内的错误才显示
  const isRecent = Date.now() - recentError.timestamp < 5000
  if (!isRecent) return null

  return (
    <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)', background: 'rgba(239, 68, 68, 0.15)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, ...s.text2xs }}>
        <span style={{ ...s.danger }}>❌</span>
        <span style={{ ...s.danger }}>Checkpoint 写入失败</span>
        <span style={{ ...s.textTertiary, marginLeft: 'auto', fontFamily: 'var(--font-mono)' }}>
          {recentError.sessionId.slice(0, 8)}
        </span>
      </div>
      <div style={{ ...s.textXs, color: 'rgba(239, 68, 68, 0.8)', marginTop: 2 }}>
        {recentError.error}
      </div>
    </div>
  )
}

// ===== 主组件 =====

export function CheckpointPanel() {
  const checkpointProgress = useV2Store((s) => s.checkpointProgress)
  const checkpointRecords = useV2Store((s) => s.checkpointRecords)
  const checkpointErrors = useV2Store((s) => s.checkpointErrors)
  const checkpointWriting = useV2Store((s) => s.checkpointWriting)
  const checkpointLoading = useV2Store((s) => s.checkpointLoading)
  const checkpointExpandedSessionId = useV2Store((s) => s.checkpointExpandedSessionId)
  const setCheckpointProgress = useV2Store((s) => s.setCheckpointProgress)
  const addCheckpointRecord = useV2Store((s) => s.addCheckpointRecord)
  const addCheckpointError = useV2Store((s) => s.addCheckpointError)
  const setCheckpointWriting = useV2Store((s) => s.setCheckpointWriting)
  const setCheckpointLoading = useV2Store((s) => s.setCheckpointLoading)
  const setCheckpointExpandedSessionId = useV2Store((s) => s.setCheckpointExpandedSessionId)
  const checkpointAvailable = useV2Store((s) => s.checkpointAvailable)
  const checkpointDiagnostic = useV2Store((s) => s.checkpointDiagnostic)
  const setCheckpointAvailable = useV2Store((s) => s.setCheckpointAvailable)

  // 初始化加载历史记录
  useEffect(() => {
    fetchCheckpointHistory()
  }, [])

  // 注册 WebSocket 事件监听
  useEffect(() => {
    const unsubs = [
      // Checkpoint 写入进度
      wsClient.on(V2_WS_EVENTS.CHECKPOINT_PROGRESS, (data) => {
        const d = data as { sessionId: string; progress: number }
        setCheckpointProgress({ sessionId: d.sessionId, progress: d.progress })
        setCheckpointWriting(true)
      }),

      // Checkpoint 写入完成
      wsClient.on(V2_WS_EVENTS.CHECKPOINT_COMPLETE, (data) => {
        const d = data as {
          sessionId: string
          artifacts: {
            checkpointMd: string
            memoryMd: string
            notesMd: string
          }
        }
        const record: CheckpointRecord = {
          sessionId: d.sessionId,
          completedAt: Date.now(),
          artifacts: d.artifacts,
        }
        addCheckpointRecord(record)
      }),

      // Checkpoint 写入失败
      wsClient.on(V2_WS_EVENTS.CHECKPOINT_ERROR, (data) => {
        const d = data as { sessionId: string; error: string }
        const error: CheckpointError = {
          sessionId: d.sessionId,
          error: d.error,
          timestamp: Date.now(),
        }
        addCheckpointError(error)
      }),
    ]

    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [setCheckpointProgress, addCheckpointRecord, addCheckpointError, setCheckpointWriting])

  /** 加载历史 Checkpoint 记录 */
  const fetchCheckpointHistory = useCallback(async () => {
    // 已知功能不可用，跳过请求避免控制台 501 错误
    if (!useV2Store.getState().checkpointAvailable) {
      setCheckpointLoading(false)
      return
    }

    setCheckpointLoading(true)
    try {
      const res = await fetch('/api/checkpoint/history')
      if (res.status === 501) {
        setCheckpointAvailable(false)
        setCheckpointLoading(false)
        return
      }
      if (res.ok) {
        const data = await res.json()
        for (const record of (data.records ?? []) as CheckpointRecord[]) {
          addCheckpointRecord(record)
        }
        for (const error of (data.errors ?? []) as CheckpointError[]) {
          addCheckpointError(error)
        }
      }
    } catch {
      console.warn('Checkpoint 历史记录加载失败，后端不可用')
    }
    setCheckpointLoading(false)
  }, [setCheckpointLoading, addCheckpointRecord, addCheckpointError, setCheckpointAvailable])

  /** 手动触发 Checkpoint */
  const handleTriggerCheckpoint = useCallback(async () => {
    if (checkpointWriting) return

    setCheckpointWriting(true)
    setCheckpointProgress({ sessionId: `manual-${Date.now()}`, progress: 0 })

    try {
      const res = await fetch('/api/checkpoint/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })

      if (res.ok) {
        // 后端将发送 WebSocket 事件更新进度
      }
    } catch {
      // 后端不可用，不降级到模拟
      console.warn('Checkpoint 触发失败，后端不可用')
    }
  }, [checkpointWriting, setCheckpointWriting, setCheckpointProgress, addCheckpointRecord])

  /** 切换展开 */
  const handleToggleExpand = useCallback((sessionId: string) => {
    setCheckpointExpandedSessionId(
      checkpointExpandedSessionId === sessionId ? null : sessionId
    )
  }, [checkpointExpandedSessionId, setCheckpointExpandedSessionId])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 标题栏 */}
      <div style={{ padding: '24px 24px 0', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>Checkpoint</span>
          <span style={{ ...s.textSm, ...s.textTertiary, marginLeft: 'auto' }}>
            {checkpointRecords.length} 条记录
          </span>
        </div>
        <div style={{ ...s.textSm, ...s.textTertiary, marginTop: 4 }}>
          查看 Checkpoint 写入进度、历史记录与错误信息
        </div>
      </div>

      {/* 写入进度条 */}
      <CheckpointProgressBar />

      {/* 最近错误提示 */}
      <RecentErrorBanner />

      {/* 时间线 */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px 24px' }}>
        {!checkpointAvailable ? (
          <div style={{ ...s.textSm, ...s.textTertiary, textAlign: 'center', padding: '24px 0' }}>
            {checkpointDiagnostic && checkpointDiagnostic !== 'ok'
              ? checkpointDiagnostic
              : 'Checkpoint 功能未启用（后端 ForkAgentManager 未配置）'}
          </div>
        ) : checkpointLoading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <CheckpointTimelineSkeleton />
            <CheckpointTimelineSkeleton />
            <CheckpointTimelineSkeleton />
          </div>
        ) : (
          <CheckpointTimeline
            records={checkpointRecords}
            errors={checkpointErrors}
            expandedSessionId={checkpointExpandedSessionId}
            onToggleExpand={handleToggleExpand}
          />
        )}
      </div>

      {/* 底部操作栏 */}
      <div style={{ padding: '12px 24px', borderTop: '1px solid var(--color-border)' }}>
        <button
          onClick={handleTriggerCheckpoint}
          disabled={checkpointWriting}
          style={{
            width: '100%',
            padding: '12px 0',
            borderRadius: 6,
            ...s.textXs,
            ...s.medium,
            transition: 'all 150ms ease',
            border: 'none',
            cursor: checkpointWriting ? 'not-allowed' : 'pointer',
            background: checkpointWriting ? 'var(--color-surface)' : 'var(--color-accent)',
            color: checkpointWriting ? 'var(--color-text-tertiary)' : 'var(--color-text-on-accent)',
          }}
        >
          {checkpointWriting ? '写入中...' : '手动触发 Checkpoint'}
        </button>
      </div>
    </div>
  )
}
