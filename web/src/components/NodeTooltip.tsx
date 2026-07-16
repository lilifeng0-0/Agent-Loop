/**
 * NodeTooltip — 节点富文本 Tooltip 组件
 *
 * 在 hover 时显示节点详细信息，包含标题、作用描述和使用方法。
 * Tooltip 跟随鼠标位置，自动避让视口边界，支持延迟显示/隐藏。
 *
 * @module components/NodeTooltip
 */

import { type ReactNode, useState, useRef, useCallback, useEffect } from 'react'
import type { NodeTooltipContent } from '../config/node-tooltip-descriptions'

/** 显示延迟（ms），避免快速划过时闪烁 */
const SHOW_DELAY_MS = 400

/** 隐藏延迟（ms），给用户移动到 tooltip 上的时间 */
const HIDE_DELAY_MS = 150

/** Tooltip 最大宽度 */
const TOOLTIP_MAX_WIDTH = 320

/** Tooltip 与鼠标光标的间距 */
const CURSOR_GAP = 12

/** Tooltip 与视口边界的最小间距 */
const VIEWPORT_MARGIN = 8

interface NodeTooltipProps {
  /** Tooltip 内容 */
  content: NodeTooltipContent
  /** 主题颜色（用于标题和分隔线，可选） */
  color?: string
  /** 包裹的子元素 */
  children: ReactNode
}

/** Tooltip 定位信息 */
interface TooltipPosition {
  left: number
  top: number
}

export function NodeTooltip({ content, color, children }: NodeTooltipProps) {
  const [visible, setVisible] = useState(false)
  const [position, setPosition] = useState<TooltipPosition>({ left: 0, top: 0 })
  const tooltipRef = useRef<HTMLDivElement>(null)
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 最新鼠标坐标（用于延迟显示时获取准确位置） */
  const mouseCoordRef = useRef({ x: 0, y: 0 })

  /** 清理所有定时器 */
  const clearTimers = useCallback(() => {
    if (showTimerRef.current !== null) {
      clearTimeout(showTimerRef.current)
      showTimerRef.current = null
    }
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  /** 根据鼠标坐标计算 tooltip 定位（避让视口边界） */
  const calculatePosition = useCallback((mouseX: number, mouseY: number): TooltipPosition => {
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight

    // 估算 tooltip 高度（标题 + 分隔线 + 两个内容区）
    const estimatedHeight = 200

    // 默认显示在鼠标右下方
    let left = mouseX + CURSOR_GAP
    let top = mouseY + CURSOR_GAP

    // 右侧空间不足时，显示在鼠标左侧
    if (left + TOOLTIP_MAX_WIDTH > viewportWidth - VIEWPORT_MARGIN) {
      left = mouseX - TOOLTIP_MAX_WIDTH - CURSOR_GAP
    }

    // 下方空间不足时，向上偏移
    if (top + estimatedHeight > viewportHeight - VIEWPORT_MARGIN) {
      top = mouseY - estimatedHeight - CURSOR_GAP
    }

    // 确保不超出左边界和上边界
    if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN
    if (top < VIEWPORT_MARGIN) top = VIEWPORT_MARGIN

    return { left, top }
  }, [])

  /** 鼠标移动：实时追踪坐标，若 tooltip 已可见则跟随 */
  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    mouseCoordRef.current = { x: e.clientX, y: e.clientY }
    if (visible) {
      const pos = calculatePosition(e.clientX, e.clientY)
      setPosition(pos)
    }
  }, [visible, calculatePosition])

  /** 鼠标进入：延迟显示 */
  const handleMouseEnter = useCallback(() => {
    clearTimers()
    showTimerRef.current = setTimeout(() => {
      const pos = calculatePosition(mouseCoordRef.current.x, mouseCoordRef.current.y)
      setPosition(pos)
      setVisible(true)
    }, SHOW_DELAY_MS)
  }, [calculatePosition, clearTimers])

  /** 鼠标离开：延迟隐藏 */
  const handleMouseLeave = useCallback(() => {
    clearTimers()
    hideTimerRef.current = setTimeout(() => {
      setVisible(false)
    }, HIDE_DELAY_MS)
  }, [clearTimers])

  /** Tooltip 自身的鼠标事件：保持显示 */
  const handleTooltipMouseEnter = useCallback(() => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const handleTooltipMouseLeave = useCallback(() => {
    hideTimerRef.current = setTimeout(() => {
      setVisible(false)
    }, HIDE_DELAY_MS)
  }, [])

  // 组件卸载时清理定时器
  useEffect(() => {
    return () => {
      clearTimers()
    }
  }, [clearTimers])

  // 分隔线颜色：使用传入的主题色，默认使用边框色
  const dividerColor = color ?? 'var(--color-border)'

  return (
    <>
      {/* 触发区域 */}
      <div
        onMouseEnter={handleMouseEnter}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        style={{ display: 'contents' }}
      >
        {children}
      </div>

      {/* Tooltip 浮层 */}
      {visible && (
        <div
          ref={tooltipRef}
          onMouseEnter={handleTooltipMouseEnter}
          onMouseLeave={handleTooltipMouseLeave}
          style={{
            position: 'fixed',
            left: position.left,
            top: position.top,
            zIndex: 9999,
            maxWidth: TOOLTIP_MAX_WIDTH,
            background: 'var(--color-panel)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow-lg)',
            padding: 'var(--space-3)',
            pointerEvents: 'auto',
            overflow: 'hidden',
            transition: 'left 80ms ease, top 80ms ease',
          }}
        >
          {/* 标题行 */}
          <div style={{
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
            color: color ?? 'var(--color-text)',
            marginBottom: 'var(--space-2)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}>
            {content.title}
          </div>

          {/* 分隔线 */}
          <div style={{
            height: 1,
            background: dividerColor,
            opacity: 0.3,
            marginBottom: 'var(--space-2)',
          }} />

          {/* 作用描述 */}
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <div style={{
              fontSize: 'var(--font-size-2xs)',
              fontWeight: 600,
              color: 'var(--color-text-secondary)',
              marginBottom: 'calc(var(--space-1) * 0.8)',
            }}>
              作用
            </div>
            <div style={{
              fontSize: 'var(--text-xs)',
              color: 'var(--color-text)',
              lineHeight: 1.5,
              wordBreak: 'break-word',
            }}>
              {content.purpose}
            </div>
          </div>

          {/* 使用方法 */}
          <div>
            <div style={{
              fontSize: 'var(--font-size-2xs)',
              fontWeight: 600,
              color: 'var(--color-text-secondary)',
              marginBottom: 'calc(var(--space-1) * 0.8)',
            }}>
              使用方法
            </div>
            <div style={{
              fontSize: 'var(--text-xs)',
              color: 'var(--color-text)',
              lineHeight: 1.5,
              wordBreak: 'break-word',
            }}>
              {content.usage}
            </div>
          </div>
        </div>
      )}
    </>
  )
}