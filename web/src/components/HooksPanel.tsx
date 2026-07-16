/**
 * Hooks 配置面板
 *
 * 显示当前 Hook 配置列表和执行日志，支持：
 * - 显示 Hook 配置（事件、类型、matcher、执行模式）
 * - 实时显示 Hook 执行结果日志（WebSocket hook:executed 事件）
 * - 点击 Hook 卡片展开查看详细配置
 * - 显示执行耗时、是否超时、决策结果
 *
 * @module components/HooksPanel
 */

import { useEffect, useCallback, useState, useRef } from 'react'
import { useV2Store } from '../store/useV2Store'
import { wsClient } from '../services/ws-client'
import { HookCard, HookLogEntry } from './HookCard'
import type { HookConfig, HookExecutionLog } from '../types/v2'

// ===== V2 WebSocket 事件常量 =====

const V2_WS_EVENTS = {
  HOOK_EXECUTED: 'hook:executed',
} as const

// ===== 骨架屏组件 =====

/** Hook 卡片骨架屏 */
function HookCardSkeleton() {
  return (
    <div className="animate-pulse">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px' }}>
        <div style={{ width: 12, height: 12, borderRadius: 6, background: 'var(--color-border)' }} />
        <div style={{ height: 14, width: 112, borderRadius: 6, background: 'var(--color-border)' }} />
        <div style={{ marginLeft: 'auto', height: 16, width: 56, borderRadius: 6, background: 'var(--color-border)' }} />
      </div>
    </div>
  )
}

// ===== 主组件 =====

export function HooksPanel() {
  const hookConfigs = useV2Store((s) => s.hookConfigs)
  const hookLogs = useV2Store((s) => s.hookLogs)
  const hooksLoading = useV2Store((s) => s.hooksLoading)
  const hooksAvailable = useV2Store((s) => s.hooksAvailable)
  const setHookConfigs = useV2Store((s) => s.setHookConfigs)
  const addHookLog = useV2Store((s) => s.addHookLog)
  const setHooksLoading = useV2Store((s) => s.setHooksLoading)
  const setHooksAvailable = useV2Store((s) => s.setHooksAvailable)

  // 显示日志区域
  const [showLogs, setShowLogs] = useState(false)

  // Tab 按钮悬停状态
  const [hoveredTab, setHoveredTab] = useState<'config' | 'logs' | null>(null)

  // P2-45: 日志区域自动滚动到底部
  const logsContainerRef = useRef<HTMLDivElement>(null)
  const shouldAutoScrollRef = useRef(true)

  // 日志更新时自动滚动到底部
  useEffect(() => {
    if (showLogs && shouldAutoScrollRef.current && logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight
    }
  }, [hookLogs, showLogs])

  // 初始化加载 Hook 配置
  useEffect(() => {
    fetchHookConfigs()
  }, [])

  // 注册 WebSocket 事件监听
  useEffect(() => {
    const unsub = wsClient.on(V2_WS_EVENTS.HOOK_EXECUTED, (data) => {
      const d = data as {
        event: string
        decision: string
        duration: number
        timedOut: boolean
      }

      // 添加执行日志
      const log: HookExecutionLog = {
        hookEvent: d.event as HookExecutionLog['hookEvent'],
        hookType: 'command', // 默认值，实际应从配置中获取
        decision: d.decision as HookExecutionLog['decision'],
        duration: d.duration,
        timedOut: d.timedOut,
        timestamp: Date.now(),
      }
      addHookLog(log)
    })

    return () => unsub()
  }, [addHookLog])

  /** 加载 Hook 配置列表 */
  const fetchHookConfigs = useCallback(async () => {
    // 已知功能不可用，跳过请求避免控制台 501 错误
    if (!useV2Store.getState().hooksAvailable) {
      setHooksLoading(false)
      return
    }

    setHooksLoading(true)
    try {
      const res = await fetch('/api/hooks')
      if (res.status === 501) {
        setHooksAvailable(false)
        setHooksLoading(false)
        return
      }
      if (res.ok) {
        const data = await res.json()
        // 后端返回 hooksByEvent（按事件分组），需扁平化为数组
        if (data.hooksByEvent) {
          const allHooks: HookConfig[] = []
          for (const hooks of Object.values(data.hooksByEvent) as HookConfig[][]) {
            allHooks.push(...hooks)
          }
          setHookConfigs(allHooks)
        } else if (data.hooks) {
          // 兼容旧格式
          setHookConfigs(data.hooks)
        }
      }
    } catch {
      // 后端不可用，保持空状态
      console.warn('Hook 配置加载失败，后端不可用')
    }
    setHooksLoading(false)
  }, [setHooksLoading, setHookConfigs, addHookLog, setHooksAvailable])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 标题栏 */}
      <div style={{
        height: 40,
        padding: '0 8px',
        borderBottom: '1px solid var(--color-border)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        background: 'var(--color-panel)',
        fontSize: 16,
        fontWeight: 500,
        color: 'var(--color-text)',
        flexShrink: 0,
      }}>
        <span style={{ color: 'var(--color-text)' }}>Hooks</span>
        <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>
          {hookConfigs.length} 个 Hook
        </span>
      </div>

      {/* 配置/日志切换 */}
      <div style={{ display: 'flex', borderBottom: '1px solid var(--color-border)' }}>
        <button
          onClick={() => setShowLogs(false)}
          onMouseEnter={() => setHoveredTab('config')}
          onMouseLeave={() => setHoveredTab(null)}
          style={{
            flex: 1,
            padding: '8px 0',
            fontSize: 13,
            fontWeight: 500,
            transition: 'background-color 150ms ease',
            border: 'none',
            cursor: 'pointer',
            font: 'inherit',
            background: !showLogs ? 'rgba(24, 24, 27, 0.5)' : 'transparent',
            color: !showLogs ? 'var(--color-text)' : 'var(--color-text-secondary)',
            borderBottom: !showLogs ? '2px solid var(--color-accent)' : '2px solid transparent',
            ...(hoveredTab === 'config' && showLogs ? { color: 'var(--color-text-secondary)' } : {}),
          }}
        >
          配置 ({hookConfigs.length})
        </button>
        <button
          onClick={() => setShowLogs(true)}
          onMouseEnter={() => setHoveredTab('logs')}
          onMouseLeave={() => setHoveredTab(null)}
          style={{
            flex: 1,
            padding: '8px 0',
            fontSize: 13,
            fontWeight: 500,
            transition: 'background-color 150ms ease',
            border: 'none',
            cursor: 'pointer',
            font: 'inherit',
            background: showLogs ? 'rgba(24, 24, 27, 0.5)' : 'transparent',
            color: showLogs ? 'var(--color-text)' : 'var(--color-text-secondary)',
            borderBottom: showLogs ? '2px solid var(--color-accent)' : '2px solid transparent',
            ...(hoveredTab === 'logs' && !showLogs ? { color: 'var(--color-text-secondary)' } : {}),
          }}
        >
          日志 ({hookLogs.length})
        </button>
      </div>

      {/* 内容区 */}
      <div
        ref={showLogs ? logsContainerRef : undefined}
        onScroll={showLogs ? (e) => {
          // P2-45: 用户手动上滚时暂停自动滚动，滚到底部时恢复
          const el = e.currentTarget
          const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30
          shouldAutoScrollRef.current = isAtBottom
        } : undefined}
        style={{ flex: 1, overflowY: 'auto', padding: '12px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}
      >
        {!showLogs ? (
          /* Hook 配置列表 */
          <>
            {!hooksAvailable ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
                <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
                  <div style={{ fontSize: 22, marginBottom: 8 }}>🪝</div>
                  <div style={{ fontSize: 14 }}>Hooks 功能未启用</div>
                  <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                    后端 HookRegistry 未配置
                  </div>
                </div>
              </div>
            ) : hooksLoading ? (
              <>
                <HookCardSkeleton />
                <HookCardSkeleton />
                <HookCardSkeleton />
              </>
            ) : hookConfigs.length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
                <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
                  <div style={{ fontSize: 22, marginBottom: 8 }}>🪝</div>
                  <div style={{ fontSize: 14 }}>暂无 Hook 配置</div>
                  <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                    在 hooks.json 中添加 Hook 配置
                  </div>
                </div>
              </div>
            ) : (
              hookConfigs.map((hook, i) => (
                <HookCard key={i} hook={hook} index={i} />
              ))
            )}
          </>
        ) : (
          /* 执行日志列表 */
          <>
            {hookLogs.length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
                <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
                  <div style={{ fontSize: 22, marginBottom: 8 }}>📋</div>
                  <div style={{ fontSize: 14 }}>暂无执行日志</div>
                  <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                    Hook 执行后将在此显示日志
                  </div>
                </div>
              </div>
            ) : (
              // 按时间倒序显示
              [...hookLogs].reverse().map((log, i) => (
                <HookLogEntry key={i} log={log} />
              ))
            )}
          </>
        )}
      </div>
    </div>
  )
}
