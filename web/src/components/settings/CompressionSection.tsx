/**
 * 压缩设置区域
 *
 * 管理会话智能压缩的配置项，包括：
 * - 自动压缩开关
 * - 轮次阈值 / 字符数阈值
 * - 保留最近轮数
 * - 保留原始历史 / 显示压缩提示
 * - 手动触发压缩 / 重置为默认
 *
 * @module components/settings/CompressionSection
 */

import { useState, useCallback, useEffect } from 'react'
import { ArrowsIn, ArrowCounterClockwise, Play, CheckCircle, Warning } from '@phosphor-icons/react'
import { s } from './shared'
import { slideInDown, transitions } from './animation-utils'
import { Toggle } from './Toggle'
import { useCompressionStore } from '../../store/compressionStore'
import { useFlowStore } from '../../store/useFlowStore'

/* ---- 数字输入框样式 ---- */
const numberInputStyle: React.CSSProperties = {
  width: 100,
  padding: '6px 10px',
  borderRadius: 6,
  background: 'var(--color-input)',
  border: '1px solid var(--color-border)',
  fontSize: 15,
  color: 'var(--color-text)',
  outline: 'none',
  textAlign: 'right',
  fontFamily: 'var(--font-mono)',
}

/* ---- 按钮基础样式 ---- */
const buttonBaseStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '8px 16px',
  borderRadius: 6,
  fontSize: 14,
  border: 'none',
  cursor: 'pointer',
  fontFamily: 'var(--font-sans)',
  transition: transitions.fast,
}

/* ---- 配置行样式 ---- */
const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '12px 0',
  borderBottom: '1px solid var(--color-divider)',
}

/* ---- 组件 ---- */
export function CompressionSection() {
  const config = useCompressionStore((state) => state.config)
  const updateConfig = useCompressionStore((state) => state.updateConfig)
  const resetConfig = useCompressionStore((state) => state.resetConfig)
  const isCompressing = useCompressionStore((state) => state.isCompressing)
  const error = useCompressionStore((state) => state.error)
  const clearError = useCompressionStore((state) => state.clearError)
  const triggerCompression = useCompressionStore((state) => state.triggerCompression)
  const initFromBackend = useCompressionStore((state) => state.initFromBackend)

  /* ---- 初始化时从后端加载配置 ---- */
  useEffect(() => {
    initFromBackend()
  }, [initFromBackend])

  /* ---- 手动压缩反馈状态 ---- */
  const [manualResult, setManualResult] = useState<{ success: boolean; message: string } | null>(null)

  /* ---- 重置确认状态 ---- */
  const [resetHover, setResetHover] = useState(false)

  /* ---- 手动触发压缩按钮 hover 状态 ---- */
  const [compressHover, setCompressHover] = useState(false)

  /* ---- 数字输入变更处理 ---- */
  const handleNumberChange = useCallback(
    (key: 'roundThreshold' | 'charThreshold' | 'tailKeepCount', value: string) => {
      const num = Number(value)
      if (isNaN(num)) return

      // 根据字段校验范围
      let clamped = num
      switch (key) {
        case 'roundThreshold':
          clamped = Math.min(50, Math.max(10, num))
          break
        case 'charThreshold':
          clamped = Math.min(500000, Math.max(50000, num))
          break
        case 'tailKeepCount':
          clamped = Math.min(50, Math.max(5, num))
          break
      }

      updateConfig({ [key]: clamped })
    },
    [updateConfig],
  )

  /* ---- 手动触发压缩 ---- */
  const handleManualCompress = useCallback(async () => {
    setManualResult(null)
    clearError()

    const sessionId = useFlowStore.getState().activeSessionId
    const messages = useFlowStore.getState().messages

    if (!sessionId) {
      setManualResult({ success: false, message: '无活跃会话，请先创建或选择一个会话' })
      return
    }

    if (messages.length === 0) {
      setManualResult({ success: false, message: '当前会话没有消息，无需压缩' })
      return
    }

    try {
      const newMessages = await triggerCompression(sessionId, messages, true)
      if (newMessages !== messages) {
        useFlowStore.setState({ messages: newMessages })
        setManualResult({ success: true, message: '压缩成功！历史消息已替换为摘要' })
      } else {
        setManualResult({ success: true, message: '当前对话未达到压缩阈值，无需压缩' })
      }
    } catch (err) {
      setManualResult({ success: false, message: `压缩失败: ${err instanceof Error ? err.message : String(err)}` })
    }
  }, [triggerCompression, clearError])

  /* ---- 重置为默认 ---- */
  const handleReset = useCallback(() => {
    resetConfig()
    setManualResult(null)
    clearError()
  }, [resetConfig, clearError])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 24 }}>
        {/* 标题 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ArrowsIn size={20} style={{ color: 'var(--color-accent)' }} />
            <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>压缩设置</span>
          </div>
          <div style={{ ...s.textSm, ...s.textTertiary }}>
            管理会话智能压缩的触发阈值和存档行为，当对话超出阈值时自动压缩历史消息以保持上下文窗口高效。
          </div>
        </div>

        {/* 错误提示 */}
        {error && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8,
            padding: '10px 14px', borderRadius: 6, fontSize: 13,
            color: 'var(--color-danger)', background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.2)',
            ...slideInDown,
          }}>
            <Warning size={16} weight="fill" style={{ flexShrink: 0 }} />
            <span style={{ flex: 1 }}>{error}</span>
          </div>
        )}

        {/* 手动压缩结果提示 */}
        {manualResult && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8,
            padding: '10px 14px', borderRadius: 6, fontSize: 13,
            color: manualResult.success ? 'var(--color-success)' : 'var(--color-danger)',
            background: manualResult.success ? 'rgba(34, 197, 94, 0.1)' : 'rgba(239, 68, 68, 0.1)',
            border: `1px solid ${manualResult.success ? 'rgba(34, 197, 94, 0.2)' : 'rgba(239, 68, 68, 0.2)'}`,
            ...slideInDown,
          }}>
            {manualResult.success
              ? <CheckCircle size={16} weight="fill" style={{ flexShrink: 0 }} />
              : <Warning size={16} weight="fill" style={{ flexShrink: 0 }} />
            }
            <span style={{ flex: 1 }}>{manualResult.message}</span>
          </div>
        )}

        {/* ===== 配置项区域 ===== */}
        <div style={{
          padding: '16px 20px',
          borderRadius: 8,
          border: '1px solid var(--color-border)',
          ...s.surface,
          display: 'flex',
          flexDirection: 'column',
        }}>
          {/* 自动压缩 */}
          <div style={rowStyle}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>自动压缩</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>当对话超出阈值时自动压缩历史消息</span>
            </div>
            <Toggle
              checked={config.autoCompress}
              onChange={(v) => updateConfig({ autoCompress: v })}
            />
          </div>

          {/* 轮次阈值 */}
          <div style={rowStyle}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>轮次阈值</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>对话轮次超过此值时触发压缩（10-50）</span>
            </div>
            <input
              type="number"
              min={10}
              max={50}
              value={config.roundThreshold}
              onChange={(e) => handleNumberChange('roundThreshold', e.target.value)}
              onBlur={(e) => {
                // 失焦时确保值在范围内
                const num = Number(e.target.value)
                if (isNaN(num) || num < 10) updateConfig({ roundThreshold: 10 })
                else if (num > 50) updateConfig({ roundThreshold: 50 })
              }}
              style={numberInputStyle}
            />
          </div>

          {/* 字符数阈值 */}
          <div style={rowStyle}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>字符数阈值</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>消息总字符数超过此值时触发压缩（50,000-500,000）</span>
            </div>
            <input
              type="number"
              min={50000}
              max={500000}
              step={10000}
              value={config.charThreshold}
              onChange={(e) => handleNumberChange('charThreshold', e.target.value)}
              onBlur={(e) => {
                const num = Number(e.target.value)
                if (isNaN(num) || num < 50000) updateConfig({ charThreshold: 50000 })
                else if (num > 500000) updateConfig({ charThreshold: 500000 })
              }}
              style={numberInputStyle}
            />
          </div>

          {/* 保留最近轮数 */}
          <div style={rowStyle}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>保留最近轮数</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>压缩时保留最近的对话轮数（5-50）</span>
            </div>
            <input
              type="number"
              min={5}
              max={50}
              value={config.tailKeepCount}
              onChange={(e) => handleNumberChange('tailKeepCount', e.target.value)}
              onBlur={(e) => {
                const num = Number(e.target.value)
                if (isNaN(num) || num < 5) updateConfig({ tailKeepCount: 5 })
                else if (num > 50) updateConfig({ tailKeepCount: 50 })
              }}
              style={numberInputStyle}
            />
          </div>

          {/* 保留原始历史 */}
          <div style={rowStyle}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>保留原始历史</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>将压缩前的原始消息存档到 IndexedDB，可随时查看</span>
            </div>
            <Toggle
              checked={config.keepArchive}
              onChange={(v) => updateConfig({ keepArchive: v })}
            />
          </div>

          {/* 显示压缩提示 */}
          <div style={{ ...rowStyle, borderBottom: 'none' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>显示压缩提示</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>压缩发生时在聊天界面显示提示信息</span>
            </div>
            <Toggle
              checked={config.showCompressionNotice}
              onChange={(v) => updateConfig({ showCompressionNotice: v })}
            />
          </div>
        </div>

        {/* ===== 操作按钮区域 ===== */}
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          {/* 手动触发压缩 */}
          <button
            onClick={handleManualCompress}
            disabled={isCompressing}
            style={{
              ...buttonBaseStyle,
              background: compressHover ? 'var(--color-accent-hover, var(--color-accent))' : 'var(--color-accent)',
              color: 'var(--color-text-on-accent)',
              opacity: isCompressing ? 0.5 : 1,
            }}
            onMouseEnter={() => setCompressHover(true)}
            onMouseLeave={() => setCompressHover(false)}
          >
            <Play size={16} weight="fill" />
            {isCompressing ? '压缩中...' : '手动触发压缩'}
          </button>

          {/* 重置为默认 */}
          <button
            onClick={handleReset}
            style={{
              ...buttonBaseStyle,
              background: resetHover ? 'var(--color-active)' : 'var(--color-surface)',
              color: 'var(--color-text-secondary)',
              border: '1px solid var(--color-border)',
            }}
            onMouseEnter={() => setResetHover(true)}
            onMouseLeave={() => setResetHover(false)}
          >
            <ArrowCounterClockwise size={16} />
            重置为默认
          </button>
        </div>

        {/* ===== 当前配置摘要 ===== */}
        <div style={{
          padding: '12px 16px',
          borderRadius: 8,
          background: 'var(--color-canvas)',
          border: '1px solid var(--color-divider)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}>
          <span style={{ ...s.text2xs, ...s.semibold, ...s.textTertiary }}>当前配置摘要</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <ConfigBadge label="自动压缩" value={config.autoCompress ? '开启' : '关闭'} />
            <ConfigBadge label="轮次阈值" value={String(config.roundThreshold)} />
            <ConfigBadge label="字符阈值" value={formatNumber(config.charThreshold)} />
            <ConfigBadge label="保留轮数" value={String(config.tailKeepCount)} />
            <ConfigBadge label="存档" value={config.keepArchive ? '保留' : '不保留'} />
            <ConfigBadge label="提示" value={config.showCompressionNotice ? '显示' : '隐藏'} />
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---- 配置徽章子组件 ---- */

/** 配置摘要徽章 */
function ConfigBadge({ label, value }: { label: string; value: string }) {
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      padding: '3px 8px',
      borderRadius: 4,
      fontSize: 12,
      fontFamily: 'var(--font-mono)',
      background: 'var(--color-surface)',
      color: 'var(--color-text-secondary)',
      border: '1px solid var(--color-divider)',
    }}>
      <span style={{ color: 'var(--color-text-tertiary)' }}>{label}</span>
      <span style={{ color: 'var(--color-text)', fontWeight: 500 }}>{value}</span>
    </span>
  )
}

/* ---- 工具函数 ---- */

/** 格式化数字（添加千位分隔符） */
function formatNumber(num: number): string {
  return num.toLocaleString('en-US')
}