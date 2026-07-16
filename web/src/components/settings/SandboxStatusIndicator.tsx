/**
 * 沙箱状态指示器组件
 *
 * 显示沙箱当前状态（None / Booting / Ready / Busy / Error / Destroyed），
 * 使用颜色编码区分状态，提供启动和销毁操作按钮。
 *
 * - Ready = 绿色
 * - Booting / Busy = 黄色
 * - Error = 红色
 * - None / Destroyed = 灰色
 *
 * 使用 inline style + design tokens，hover/active 状态通过 JavaScript state 处理。
 *
 * @module components/settings/SandboxStatusIndicator
 */

import { useState, useEffect, useCallback } from 'react'
import { useV2Store } from '../../store/useV2Store'
import { wsClient } from '../../services/ws-client'
import type { SandboxStatusEvent } from '../../services/ws-client'
import type { SandboxStatusState } from '../../types/v2'
import { s } from './shared'

// ===== 状态配置 =====

/** 沙箱状态类型 */
type SandboxState = 'none' | 'booting' | 'ready' | 'busy' | 'error' | 'destroyed'

/** 状态显示配置 */
interface StateConfig {
  /** 状态标签 */
  label: string
  /** 指示灯颜色 */
  dotColor: string
  /** 标签颜色 */
  labelColor: string
  /** 背景色 */
  bgColor: string
}

/** 各状态对应的显示配置 */
const STATE_CONFIG: Record<SandboxState, StateConfig> = {
  none: {
    label: '未启动',
    dotColor: 'var(--color-text-tertiary)',
    labelColor: 'var(--color-text-tertiary)',
    bgColor: 'var(--color-canvas)',
  },
  booting: {
    label: '启动中',
    dotColor: 'var(--color-warning)',
    labelColor: 'var(--color-warning)',
    bgColor: 'color-mix(in srgb, var(--color-warning) 8%, transparent)',
  },
  ready: {
    label: '就绪',
    dotColor: 'var(--color-success)',
    labelColor: 'var(--color-success)',
    bgColor: 'color-mix(in srgb, var(--color-success) 8%, transparent)',
  },
  busy: {
    label: '繁忙',
    dotColor: 'var(--color-warning)',
    labelColor: 'var(--color-warning)',
    bgColor: 'color-mix(in srgb, var(--color-warning) 8%, transparent)',
  },
  error: {
    label: '错误',
    dotColor: 'var(--color-danger)',
    labelColor: 'var(--color-danger)',
    bgColor: 'color-mix(in srgb, var(--color-danger) 8%, transparent)',
  },
  destroyed: {
    label: '已销毁',
    dotColor: 'var(--color-text-tertiary)',
    labelColor: 'var(--color-text-tertiary)',
    bgColor: 'var(--color-canvas)',
  },
}

/** 状态中文映射（用于 tooltip） */
const STATE_DESCRIPTION: Record<SandboxState, string> = {
  none: '沙箱未启动，点击"启动"按钮创建沙箱实例',
  booting: '沙箱正在启动中，请稍候...',
  ready: '沙箱已就绪，可以执行命令',
  busy: '沙箱正在执行命令',
  error: '沙箱出现错误，请查看错误信息',
  destroyed: '沙箱已销毁',
}

/** 沙箱状态默认值（用于 sandboxStatus 为 null 时的安全展开） */
const DEFAULT_SANDBOX_STATUS: Omit<SandboxStatusState, 'lastError'> = {
  state: 'none' as const,
  instanceCount: 0,
  instanceId: null,
  uptime: 0,
  commandCount: 0,
  memoryUsage: 0,
}

// ===== 组件 =====

/**
 * 沙箱状态指示器
 *
 * 在 HooksSection 中显示沙箱连接状态，提供启动/销毁操作。
 */
export function SandboxStatusIndicator() {
  const sandboxStatus = useV2Store((state) => state.sandboxStatus)
  const updateSandboxStatus = useV2Store((state) => state.updateSandboxStatus)

  const [hoveredButton, setHoveredButton] = useState<'boot' | 'destroy' | null>(null)
  const [activeButton, setActiveButton] = useState<'boot' | 'destroy' | null>(null)
  const [actionLoading, setActionLoading] = useState(false)

  // ─── WebSocket 事件监听 ────────────────────────────────
  useEffect(() => {
    const unsubscribe = wsClient.onSandboxStatusChange((data: SandboxStatusEvent) => {
      // 竞态防护：只接受比当前状态更新的更新
      const now = Date.now()
      if (!sandboxStatus || now > (sandboxStatus.lastUpdated ?? 0)) {
        updateSandboxStatus({
          state: data.status,
          instanceCount: data.instanceId ? 1 : 0,
          instanceId: data.instanceId,
          uptime: data.uptime,
          commandCount: data.commandCount,
          memoryUsage: data.memoryUsage,
          lastUpdated: now,
        })
      }
    })

    return () => {
      unsubscribe()
    }
  }, [sandboxStatus, updateSandboxStatus])

  // ─── 初始获取沙箱状态 ────────────────────────────────
  const fetchInitialStatus = useCallback(async () => {
    try {
      const response = await wsClient.getSandboxStatus()
      const now = Date.now()
      // 竞态防护：只接受比当前状态更新的更新
      if (!sandboxStatus || now > (sandboxStatus.lastUpdated ?? 0)) {
        updateSandboxStatus({
          state: response.status,
          instanceCount: response.instanceId ? 1 : 0,
          instanceId: response.instanceId,
          uptime: response.uptime,
          commandCount: response.commandCount,
          memoryUsage: response.memoryUsage,
          lastUpdated: now,
        })
      }
    } catch (err) {
      // 后端不可用时保持 null 状态，不崩溃
      console.warn('[SandboxStatusIndicator] 获取沙箱状态失败:', err)
    }
  }, [sandboxStatus, updateSandboxStatus])

  useEffect(() => {
    fetchInitialStatus()
  }, [fetchInitialStatus])

  // ─── WebSocket 重连后刷新沙箱状态 ────────────────────────────────
  useEffect(() => {
    const removeReconnectCallback = wsClient.addReconnectCallback(() => {
      fetchInitialStatus()
    })

    return () => {
      removeReconnectCallback()
    }
  }, [fetchInitialStatus])

  // ─── 操作处理 ────────────────────────────────────────
  const handleBoot = useCallback(async () => {
    setActionLoading(true)
    try {
      // 调用独立的 boot 端点启动沙箱
      await wsClient.bootSandbox()
    } catch (err) {
      console.warn('[SandboxStatusIndicator] 启动沙箱失败:', err)
      updateSandboxStatus({
        ...(sandboxStatus ?? DEFAULT_SANDBOX_STATUS),
        state: 'error',
        lastError: err instanceof Error ? err.message : '启动沙箱失败',
      })
    } finally {
      setActionLoading(false)
    }
  }, [sandboxStatus, updateSandboxStatus])

  const handleDestroy = useCallback(async () => {
    setActionLoading(true)
    try {
      await wsClient.destroySandbox()
      updateSandboxStatus({
        state: 'destroyed',
        instanceCount: 0,
        instanceId: null,
        uptime: 0,
        commandCount: 0,
        memoryUsage: 0,
      })
    } catch (err) {
      console.warn('[SandboxStatusIndicator] 销毁沙箱失败:', err)
      updateSandboxStatus({
        ...(sandboxStatus ?? DEFAULT_SANDBOX_STATUS),
        state: 'error',
        lastError: err instanceof Error ? err.message : '销毁沙箱失败',
      })
    } finally {
      setActionLoading(false)
    }
  }, [sandboxStatus, updateSandboxStatus])

  // ─── 渲染 ──────────────────────────────────────────
  const currentState: SandboxState = sandboxStatus?.state ?? 'none'
  const config = STATE_CONFIG[currentState]
  const canBoot = currentState === 'none' || currentState === 'destroyed' || currentState === 'error'
  const canDestroy = currentState === 'ready' || currentState === 'busy' || currentState === 'booting'

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '8px 12px',
        borderRadius: 'var(--radius-md, 6px)',
        background: config.bgColor,
        border: '1px solid var(--color-border)',
      }}
    >
      {/* 状态指示灯 + 标签 */}
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 8 }}
        title={STATE_DESCRIPTION[currentState]}
      >
        <span
          role="status"
          aria-label={`沙箱状态: ${config.label}`}
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            flexShrink: 0,
            background: config.dotColor,
            // booting/busy 状态添加脉冲动画效果
            ...(currentState === 'booting' || currentState === 'busy'
              ? { boxShadow: `0 0 0 2px ${config.dotColor}33` }
              : {}),
            transition: 'background 200ms ease',
          }}
        />
        <span style={{ ...s.textSm, color: config.labelColor, fontWeight: 500 }}>
          沙箱: {config.label}
        </span>
        {sandboxStatus && sandboxStatus.instanceCount > 0 && (
          <span
            style={{
              ...s.text2xs,
              padding: '1px 6px',
              borderRadius: 4,
              background: 'var(--color-surface)',
              color: 'var(--color-text-secondary)',
            }}
          >
            {sandboxStatus.instanceCount} 实例
          </span>
        )}
      </div>

      {/* 错误信息 */}
      {sandboxStatus?.lastError && (
        <span
          style={{
            ...s.text2xs,
            color: 'var(--color-danger)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            maxWidth: 200,
          }}
          title={sandboxStatus.lastError}
        >
          {sandboxStatus.lastError}
        </span>
      )}

      {/* 操作按钮 */}
      <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
        {canBoot && (
          <button
            onClick={handleBoot}
            disabled={actionLoading}
            aria-label="启动沙箱"
            onMouseEnter={() => setHoveredButton('boot')}
            onMouseLeave={() => { setHoveredButton(null); setActiveButton(null) }}
            onMouseDown={() => setActiveButton('boot')}
            onMouseUp={() => setActiveButton(null)}
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              fontSize: 13,
              fontWeight: 500,
              border: '1px solid var(--color-border)',
              cursor: actionLoading ? 'not-allowed' : 'pointer',
              transition: 'all 150ms ease',
              outline: 'none',
              ...(activeButton === 'boot'
                ? { background: 'var(--color-accent)', color: 'var(--color-text-on-accent)', borderColor: 'var(--color-accent)' }
                : hoveredButton === 'boot'
                  ? { background: 'var(--color-hover)', color: 'var(--color-text)', borderColor: 'var(--color-accent)' }
                  : { background: 'var(--color-surface)', color: 'var(--color-text-secondary)', borderColor: 'var(--color-border)' }),
              ...(actionLoading ? { opacity: 0.6 } : {}),
            }}
          >
            {actionLoading ? '启动中...' : '启动沙箱'}
          </button>
        )}
        {canDestroy && (
          <button
            onClick={handleDestroy}
            disabled={actionLoading}
            aria-label="销毁沙箱"
            onMouseEnter={() => setHoveredButton('destroy')}
            onMouseLeave={() => { setHoveredButton(null); setActiveButton(null) }}
            onMouseDown={() => setActiveButton('destroy')}
            onMouseUp={() => setActiveButton(null)}
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              fontSize: 13,
              fontWeight: 500,
              border: '1px solid var(--color-border)',
              cursor: actionLoading ? 'not-allowed' : 'pointer',
              transition: 'all 150ms ease',
              outline: 'none',
              ...(activeButton === 'destroy'
                ? { background: 'var(--color-danger)', color: 'var(--color-text-on-danger, #fff)', borderColor: 'var(--color-danger)' }
                : hoveredButton === 'destroy'
                  ? { background: 'color-mix(in srgb, var(--color-danger) 10%, transparent)', color: 'var(--color-danger)', borderColor: 'var(--color-danger)' }
                  : { background: 'var(--color-surface)', color: 'var(--color-text-secondary)', borderColor: 'var(--color-border)' }),
              ...(actionLoading ? { opacity: 0.6 } : {}),
            }}
          >
            {actionLoading && canDestroy ? '销毁中...' : '销毁沙箱'}
          </button>
        )}
      </div>
    </div>
  )
}