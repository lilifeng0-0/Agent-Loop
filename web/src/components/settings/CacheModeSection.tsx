/**
 * 缓存模式设置区域
 *
 * 管理 Cache-First 成本优化配置，包括：
 * - 缓存策略模式切换（balanced / aggressive）
 * - 缓存命中率统计展示
 * - 前缀重建次数展示
 * - 模式说明和风险提示
 *
 * @module components/settings/CacheModeSection
 */

import { useState, useCallback, useEffect } from 'react'
import { Lightning, Info, Warning, ChartBar } from '@phosphor-icons/react'
import { s, API_BASE, isRateLimitStatus, delay } from './shared'
import { slideInDown, transitions } from './animation-utils'
import { Toggle } from './Toggle'

/* ---- 缓存模式类型（与后端 prompt-composer.ts 的 CacheMode 保持同步） ---- */
type CacheMode = 'balanced' | 'aggressive'

/* ---- 缓存设置状态 ---- */
interface CacheSettings {
  mode: CacheMode
  showCacheStats: boolean
}

/* ---- 缓存统计数据 ---- */
interface CacheStats {
  cacheHitRate: number
  cacheHitTokens: number
  prefixRebuildCount: number
}

/* ---- 配置行样式 ---- */
const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '12px 0',
  borderBottom: '1px solid var(--color-divider)',
}

/* ---- 模式描述 ---- */
const MODE_DESCRIPTIONS: Record<CacheMode, string> = {
  balanced:
    '系统提示词允许低频重建。行为规则和 Skill 变更会立即生效，但缓存命中率较低。适合需要频繁调整配置的场景。',
  aggressive:
    '系统提示词在会话内完全不可变，动态内容通过用户消息前缀注入。DeepSeek 前缀缓存命中率可达 90%+，输入 Token 费用节省约 70%。适合长时间编码会话。',
}

/* ---- 模式标签 ---- */
const MODE_LABELS: Record<CacheMode, string> = {
  balanced: '平衡模式',
  aggressive: '积极缓存',
}

/* ---- 组件 ---- */
export function CacheModeSection() {
  const [settings, setSettings] = useState<CacheSettings>({
    mode: 'balanced',
    showCacheStats: true, // 与后端 user-settings.ts 默认值一致
  })
  const [stats, setStats] = useState<CacheStats>({
    cacheHitRate: 0,
    cacheHitTokens: 0,
    prefixRebuildCount: 0,
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /* ---- 初始化时从后端加载配置 ---- */
  useEffect(() => {
    let cancelled = false

    async function loadSettings() {
      try {
        setLoading(true)
        setError(null)

        let res = await fetch(`${API_BASE}/settings`)
        // 429 特殊处理：自动重试一次
        if (res.status === 429) {
          await delay(3000)
          res = await fetch(`${API_BASE}/settings`)
        }
        if (!res.ok) {
          // 429 重试后仍失败，显示友好提示而非原始状态码
          if (isRateLimitStatus(res.status)) {
            throw new Error('加载设置过于频繁，请稍后重试')
          }
          throw new Error(`加载设置失败: ${res.status}`)
        }
        const data = await res.json()

        if (!cancelled) {
          setSettings({
            mode: data.cache?.mode ?? 'balanced',
            showCacheStats: data.cache?.showCacheStats ?? true, // 与后端默认值一致
          })
          setStats({
            cacheHitRate: data.cache?.cacheHitRate ?? 0,
            cacheHitTokens: data.cache?.cacheHitTokens ?? 0,
            prefixRebuildCount: data.cache?.prefixRebuildCount ?? 0,
          })
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载设置失败')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    loadSettings()
    return () => {
      cancelled = true
    }
  }, [])

  /* ---- 更新缓存设置到后端 ---- */
  const updateSettings = useCallback(
    async (patch: Partial<CacheSettings>) => {
      // 使用 ref 风格获取当前设置快照（避免 React 批处理导致闭包值过时）
      // 通过 setSettings 的函数式更新同时完成：快照捕获 + 乐观更新
      let snapshot: CacheSettings | null = null
      setSettings(prev => {
        snapshot = { ...prev }
        return { ...prev, ...patch }
      })

      // snapshot 在 setSettings 函数式回调中同步赋值（React 保证函数式更新回调在 setState 调用栈内同步执行）
      const merged: CacheSettings = { ...snapshot!, ...patch }
      setSaving(true)
      setError(null)

      try {
        // 使用后端期望的 { section, values } 格式
        const res = await fetch(`${API_BASE}/settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            section: 'cache',
            values: {
              mode: merged.mode,
              showCacheStats: merged.showCacheStats,
            },
          }),
        })
        if (!res.ok) {
          // 429 是临时性错误，设置本身没有问题，不回滚乐观更新
          if (isRateLimitStatus(res.status)) {
            setError('保存设置过于频繁，请稍后重试')
          } else {
            throw new Error(`保存设置失败: ${res.status}`)
          }
        }
      } catch (err) {
        // 429 不回滚（已在上方处理），其他错误才回滚
        if (!isRateLimitStatus((err as any)?.status ?? 0)) {
          setError(err instanceof Error ? err.message : '保存设置失败')
          // 回滚到更新前的设置
          if (snapshot) {
            setSettings(snapshot)
          }
        }
      } finally {
        setSaving(false)
      }
    },
    [],
  )

  /* ---- 模式切换 hover 状态 ---- */
  const [hoveredMode, setHoveredMode] = useState<CacheMode | null>(null)

  /* ---- 加载中状态 ---- */
  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--color-text-tertiary)', fontSize: 14 }}>
        正在加载缓存设置...
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 24 }}>
        {/* 标题 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Lightning size={20} style={{ color: 'var(--color-accent)' }} />
            <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>缓存优化（Cache-First）</span>
          </div>
          <div style={{ ...s.textSm, ...s.textTertiary }}>
            管理 DeepSeek 前缀缓存策略，通过控制系统提示词的可变性来优化 Token 缓存命中率，降低输入成本。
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

        {/* ===== 模式切换区域 ===== */}
        <div style={{
          padding: '16px 20px',
          borderRadius: 8,
          border: '1px solid var(--color-border)',
          ...s.surface,
          display: 'flex',
          flexDirection: 'column',
        }}>
          {/* 模式选择标签 */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            {(['balanced', 'aggressive'] as const).map((mode) => {
              const isActive = settings.mode === mode
              const isHovered = hoveredMode === mode
              return (
                <button
                  key={mode}
                  onClick={() => updateSettings({ mode })}
                  onMouseEnter={() => setHoveredMode(mode)}
                  onMouseLeave={() => setHoveredMode(null)}
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 6,
                    padding: '14px 16px',
                    borderRadius: 8,
                    fontSize: 14,
                    fontWeight: isActive ? 600 : 400,
                    cursor: 'pointer',
                    border: isActive
                      ? '2px solid var(--color-accent)'
                      : '2px solid var(--color-border)',
                    background: isActive
                      ? 'var(--color-accent-subtle)'
                      : isHovered
                        ? 'var(--color-hover)'
                        : 'var(--color-canvas)',
                    color: isActive
                      ? 'var(--color-accent)'
                      : 'var(--color-text-secondary)',
                    transition: transitions.fast,
                    fontFamily: 'var(--font-sans)',
                  }}
                >
                  <span style={{ ...s.textSm, ...s.semibold }}>{MODE_LABELS[mode]}</span>
                  <span style={{ ...s.text2xs, ...s.textTertiary, textAlign: 'center' }}>
                    {mode === 'balanced' ? '兼容性好' : '最大命中率'}
                  </span>
                </button>
              )
            })}
          </div>

          {/* 当前模式说明 */}
          <div style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            padding: '12px 14px',
            borderRadius: 6,
            background: 'var(--color-canvas)',
            border: '1px solid var(--color-divider)',
          }}>
            <Info size={16} style={{ color: 'var(--color-accent)', flexShrink: 0, marginTop: 2 }} />
            <span style={{ ...s.text2xs, ...s.textSecondary, lineHeight: 1.6 }}>
              {MODE_DESCRIPTIONS[settings.mode]}
            </span>
          </div>

          {/* 积极缓存风险提示 */}
          {settings.mode === 'aggressive' && (
            <div style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '12px 14px',
              borderRadius: 6,
              marginTop: 12,
              background: 'rgba(234, 179, 8, 0.1)',
              border: '1px solid rgba(234, 179, 8, 0.2)',
              ...slideInDown,
            }}>
              <Warning size={16} weight="fill" style={{ color: 'var(--color-warning)', flexShrink: 0, marginTop: 2 }} />
              <span style={{ ...s.text2xs, color: 'var(--color-warning)', lineHeight: 1.6 }}>
                积极缓存模式下，行为规则变更需要重建会话才能生效。Skill 热更新的响应延迟会增加。
              </span>
            </div>
          )}
        </div>

        {/* ===== 缓存统计区域 ===== */}
        {settings.showCacheStats && (
          <div style={{
            padding: '16px 20px',
            borderRadius: 8,
            border: '1px solid var(--color-border)',
            ...s.surface,
            display: 'flex',
            flexDirection: 'column',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
              <ChartBar size={18} style={{ color: 'var(--color-accent)' }} />
              <span style={{ ...s.textSm, ...s.semibold, ...s.text }}>缓存统计</span>
            </div>

            {/* 缓存命中率 */}
            <div style={rowStyle}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ ...s.textSm, ...s.medium, ...s.text }}>缓存命中率</span>
                <span style={{ ...s.text2xs, ...s.textTertiary }}>DeepSeek 前缀缓存命中比例</span>
              </div>
              <span style={{ ...s.textBase, ...s.semibold, color: 'var(--color-accent)', fontFamily: 'var(--font-mono)' }}>
                {stats.cacheHitRate.toFixed(1)}%
              </span>
            </div>

            {/* 累计缓存命中 Token */}
            <div style={rowStyle}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ ...s.textSm, ...s.medium, ...s.text }}>累计缓存命中 Token</span>
                <span style={{ ...s.text2xs, ...s.textTertiary }}>通过缓存复用节省的输入 Token 数</span>
              </div>
              <span style={{ ...s.textBase, ...s.semibold, ...s.text, fontFamily: 'var(--font-mono)' }}>
                {formatNumber(stats.cacheHitTokens)}
              </span>
            </div>

            {/* 前缀重建次数 */}
            <div style={{ ...rowStyle, borderBottom: 'none' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ ...s.textSm, ...s.medium, ...s.text }}>前缀重建次数</span>
                <span style={{ ...s.text2xs, ...s.textTertiary }}>系统提示词变更导致缓存失效的次数</span>
              </div>
              <span style={{ ...s.textBase, ...s.semibold, ...s.text, fontFamily: 'var(--font-mono)' }}>
                {stats.prefixRebuildCount}
              </span>
            </div>
          </div>
        )}

        {/* ===== 显示缓存统计开关 ===== */}
        <div style={{
          padding: '16px 20px',
          borderRadius: 8,
          border: '1px solid var(--color-border)',
          ...s.surface,
          display: 'flex',
          flexDirection: 'column',
        }}>
          <div style={{ ...rowStyle, borderBottom: 'none' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ ...s.textSm, ...s.medium, ...s.text }}>显示缓存统计</span>
              <span style={{ ...s.text2xs, ...s.textTertiary }}>在设置面板中展示缓存命中率和 Token 节省数据</span>
            </div>
            <Toggle
              checked={settings.showCacheStats}
              onChange={(v) => updateSettings({ showCacheStats: v })}
            />
          </div>
        </div>

        {/* ===== 保存状态提示 ===== */}
        {saving && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '8px 14px', borderRadius: 6, fontSize: 13,
            color: 'var(--color-text-tertiary)', background: 'var(--color-canvas)',
            border: '1px solid var(--color-divider)',
            ...slideInDown,
          }}>
            <span style={{ animation: 'pulse 1s infinite' }}>●</span>
            正在保存...
          </div>
        )}
      </div>
    </div>
  )
}

/* ---- 工具函数 ---- */

/** 格式化数字（添加千位分隔符） */
function formatNumber(num: number): string {
  return num.toLocaleString('en-US')
}