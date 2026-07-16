/**
 * Advisor 策略审查面板
 *
 * 显示 Advisor 的配置、审查历史和当前审查状态：
 * - 配置开关和参数（enabled, reviewerModel, triggers 开关, maxAdvicePerSession, timeout）
 * - 审查历史列表（verdict, reasoning, riskLevel, timestamp）
 * - 当前审查状态
 * - 手动触发审查按钮
 *
 * 样式规范：
 * - 使用 CSS 自定义属性 / design tokens
 * - 使用 inline style 对象（非 Tailwind className）
 * - hover/active 状态通过 JavaScript state 处理
 * - 使用 settings/shared.ts 共享样式工具
 *
 * @module components/AdvisorPanel
 */

import { useState, useEffect, useCallback } from 'react'
import { useAdvisorStore } from '../store/useAdvisorStore'
import { s } from './settings/shared'
import { Toggle } from './settings/Toggle'
import type {
  AdvisorConfig,
  AdvisorTriggerType,
  AdvisorVerdict,
  AdvisorRiskLevel,
  AdvisorHistoryEntry,
  AdvisorAdvice,
  AdvisorReviewStatus,
} from '../store/useAdvisorStore'

// ===== 常量 =====

/** 触发场景标签映射 */
const TRIGGER_LABELS: Record<AdvisorTriggerType, string> = {
  preCommit: '提交前审查',
  preComplete: '完成前审查',
  onError: '错误时审查',
  onApproachChange: '方法变更审查',
  onToolFailure: '工具失败审查',
  onUserDissatisfaction: '用户不满审查',
}

/** 触发场景图标映射 */
const TRIGGER_ICONS: Record<AdvisorTriggerType, string> = {
  preCommit: '📋',
  preComplete: '✅',
  onError: '❌',
  onApproachChange: '🔄',
  onToolFailure: '🔧',
  onUserDissatisfaction: '😤',
}

/** 裁决标签映射 */
const VERDICT_LABELS: Record<AdvisorVerdict, string> = {
  proceed: '继续',
  revise: '修正',
  abort: '中止',
  escalate: '上报',
}

/** 裁决颜色映射 */
const VERDICT_COLORS: Record<AdvisorVerdict, { bg: string; color: string }> = {
  proceed: { bg: 'rgba(0, 188, 125, 0.12)', color: 'var(--color-mint)' },
  revise: { bg: 'rgba(254, 154, 0, 0.12)', color: 'var(--color-amber)' },
  abort: { bg: 'rgba(236, 0, 63, 0.12)', color: 'var(--color-crimson)' },
  escalate: { bg: 'rgba(97, 95, 255, 0.12)', color: 'var(--color-signal-violet)' },
}

/** 风险等级标签映射 */
const RISK_LABELS: Record<AdvisorRiskLevel, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '严重',
}

/** 风险等级颜色映射 */
const RISK_COLORS: Record<AdvisorRiskLevel, string> = {
  low: 'var(--color-mint)',
  medium: 'var(--color-amber)',
  high: 'var(--color-rust)',
  critical: 'var(--color-crimson)',
}

/** 审查状态标签映射 */
const STATUS_LABELS: Record<AdvisorReviewStatus, string> = {
  idle: '空闲',
  reviewing: '审查中...',
  success: '审查完成',
  error: '审查失败',
}

/** 审查状态图标映射 */
const STATUS_ICONS: Record<AdvisorReviewStatus, string> = {
  idle: '⏸',
  reviewing: '🔍',
  success: '✅',
  error: '⚠️',
}

/** 所有触发场景键列表 */
const ALL_TRIGGERS: AdvisorTriggerType[] = [
  'preCommit',
  'preComplete',
  'onError',
  'onApproachChange',
  'onToolFailure',
  'onUserDissatisfaction',
]

// ===== 子组件 =====

/** 配置区域 */
function ConfigSection() {
  const { config, updateConfig, loading } = useAdvisorStore()
  const [hoveredSave, setHoveredSave] = useState(false)

  if (!config) {
    return (
      <div style={{
        padding: 16,
        textAlign: 'center',
        ...s.textTertiary,
        fontSize: 13,
      }}>
        加载配置中...
      </div>
    )
  }

  const handleTriggerToggle = (trigger: AdvisorTriggerType, value: boolean) => {
    updateConfig({
      triggers: {
        ...config.triggers,
        [trigger]: value,
      },
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {/* 总开关 */}
      <div style={{
        padding: '12px 16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottom: '1px solid var(--color-border)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 14 }}>🛡️</span>
          <span style={{ fontSize: 14, fontWeight: 500, ...s.text }}>
            Advisor 策略审查
          </span>
        </div>
        <div
          aria-label="启用 Advisor 策略审查"
          style={{
            pointerEvents: loading ? 'none' : 'auto',
            opacity: loading ? 0.5 : 1,
          }}
        >
          <Toggle
            checked={config.enabled}
            onChange={(value) => updateConfig({ enabled: value })}
          />
        </div>
      </div>

      {/* 参数配置 */}
      <div style={{
        padding: '12px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        borderBottom: '1px solid var(--color-border)',
        opacity: config.enabled ? 1 : 0.5,
        pointerEvents: config.enabled ? 'auto' : 'none',
      }}>
        {/* 审查模型 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label style={{ fontSize: 12, fontWeight: 500, ...s.textSecondary }}>
            审查模型
          </label>
          <input
            type="text"
            value={config.reviewerModel}
            onChange={(e) => updateConfig({ reviewerModel: e.target.value })}
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              border: '1px solid var(--color-border)',
              fontSize: 13,
              fontFamily: 'var(--font-mono)',
              ...s.text,
              ...s.input,
              outline: 'none',
              width: '100%',
              boxSizing: 'border-box',
            }}
          />
        </div>

        {/* 参数行 */}
        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ fontSize: 12, fontWeight: 500, ...s.textSecondary }}>
              最大审查次数/会话
            </label>
            <input
              type="number"
              min={0}
              max={50}
              value={config.maxAdvicePerSession}
              onChange={(e) => updateConfig({ maxAdvicePerSession: Number(e.target.value) })}
              style={{
                padding: '6px 8px',
                borderRadius: 6,
                border: '1px solid var(--color-border)',
                fontSize: 13,
                fontFamily: 'var(--font-mono)',
                ...s.text,
                ...s.input,
                outline: 'none',
                width: '100%',
                boxSizing: 'border-box',
              }}
            />
          </div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ fontSize: 12, fontWeight: 500, ...s.textSecondary }}>
              超时时间 (ms)
            </label>
            <input
              type="number"
              min={1000}
              max={120000}
              step={1000}
              value={config.timeout}
              onChange={(e) => updateConfig({ timeout: Number(e.target.value) })}
              style={{
                padding: '6px 8px',
                borderRadius: 6,
                border: '1px solid var(--color-border)',
                fontSize: 13,
                fontFamily: 'var(--font-mono)',
                ...s.text,
                ...s.input,
                outline: 'none',
                width: '100%',
                boxSizing: 'border-box',
              }}
            />
          </div>
        </div>
      </div>

      {/* 触发场景开关 */}
      <div style={{
        padding: '12px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        opacity: config.enabled ? 1 : 0.5,
        pointerEvents: config.enabled ? 'auto' : 'none',
      }}>
        <div style={{ fontSize: 12, fontWeight: 500, ...s.textSecondary, marginBottom: 4 }}>
          触发场景
        </div>
        {ALL_TRIGGERS.map((trigger) => (
          <div
            key={trigger}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 0',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13 }}>{TRIGGER_ICONS[trigger]}</span>
              <span style={{ fontSize: 13, ...s.text }}>
                {TRIGGER_LABELS[trigger]}
              </span>
            </div>
            <div
              aria-label={TRIGGER_LABELS[trigger]}
              style={{
                pointerEvents: loading ? 'none' : 'auto',
                opacity: loading ? 0.5 : 1,
              }}
            >
              <Toggle
                checked={config.triggers[trigger]}
                onChange={(value) => handleTriggerToggle(trigger, value)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 审查状态指示器 */
function ReviewStatusIndicator() {
  const { reviewStatus, lastAdvice, error } = useAdvisorStore()

  const statusColor = (() => {
    switch (reviewStatus) {
      case 'reviewing': return 'var(--color-signal-violet)'
      case 'success': return 'var(--color-mint)'
      case 'error': return 'var(--color-crimson)'
      default: return 'var(--color-text-tertiary)'
    }
  })()

  return (
    <div style={{
      padding: '12px 16px',
      borderBottom: '1px solid var(--color-border)',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    }}>
      {/* 状态行 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 14 }}>{STATUS_ICONS[reviewStatus]}</span>
        <span style={{ fontSize: 13, fontWeight: 500, color: statusColor }}>
          {STATUS_LABELS[reviewStatus]}
        </span>
        {reviewStatus === 'reviewing' && (
          <div style={{
            width: 12,
            height: 12,
            border: '2px solid var(--color-signal-violet)',
            borderTopColor: 'transparent',
            borderRadius: '50%',
            animation: 'advisor-spin 0.8s linear infinite',
          }} />
        )}
      </div>

      {/* 最近审查建议 */}
      {lastAdvice && reviewStatus === 'success' && (
        <div style={{
          padding: '8px 12px',
          borderRadius: 6,
          background: VERDICT_COLORS[lastAdvice.verdict].bg,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{
              fontSize: 12,
              fontWeight: 600,
              padding: '2px 6px',
              borderRadius: 4,
              background: VERDICT_COLORS[lastAdvice.verdict].bg,
              color: VERDICT_COLORS[lastAdvice.verdict].color,
              border: `1px solid ${VERDICT_COLORS[lastAdvice.verdict].color}`,
            }}>
              {VERDICT_LABELS[lastAdvice.verdict]}
            </span>
            <span style={{
              fontSize: 12,
              fontWeight: 500,
              color: RISK_COLORS[lastAdvice.riskLevel],
            }}>
              风险: {RISK_LABELS[lastAdvice.riskLevel]}
            </span>
          </div>
          <div style={{
            fontSize: 12,
            ...s.textSecondary,
            lineHeight: 1.5,
            maxHeight: 60,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
            {lastAdvice.reasoning}
          </div>
        </div>
      )}

      {/* 错误信息 */}
      {error && reviewStatus === 'error' && (
        <div style={{
          padding: '8px 12px',
          borderRadius: 6,
          background: 'rgba(236, 0, 63, 0.08)',
          fontSize: 12,
          color: 'var(--color-crimson)',
          lineHeight: 1.5,
        }}>
          {error}
        </div>
      )}
    </div>
  )
}

/** 手动触发审查区域 */
function TriggerReviewSection() {
  const { config, triggerReview, reviewStatus } = useAdvisorStore()
  const [selectedTrigger, setSelectedTrigger] = useState<AdvisorTriggerType>('preCommit')
  const [hoveredTrigger, setHoveredTrigger] = useState(false)

  const isReviewing = reviewStatus === 'reviewing'
  const isEnabled = config?.enabled ?? false

  return (
    <div style={{
      padding: '12px 16px',
      borderBottom: '1px solid var(--color-border)',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      opacity: isEnabled ? 1 : 0.5,
      pointerEvents: isEnabled ? 'auto' : 'none',
    }}>
      <div style={{ fontSize: 12, fontWeight: 500, ...s.textSecondary }}>
        手动触发审查
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <select
          value={selectedTrigger}
          onChange={(e) => setSelectedTrigger(e.target.value as AdvisorTriggerType)}
          disabled={isReviewing}
          style={{
            flex: 1,
            padding: '6px 8px',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
            fontSize: 13,
            ...s.text,
            ...s.input,
            outline: 'none',
            cursor: isReviewing ? 'not-allowed' : 'pointer',
          }}
        >
          {ALL_TRIGGERS.map((trigger) => (
            <option key={trigger} value={trigger}>
              {TRIGGER_ICONS[trigger]} {TRIGGER_LABELS[trigger]}
            </option>
          ))}
        </select>
        <button
          onClick={() => triggerReview(selectedTrigger)}
          disabled={isReviewing || !isEnabled}
          onMouseEnter={() => setHoveredTrigger(true)}
          onMouseLeave={() => setHoveredTrigger(false)}
          style={{
            padding: '6px 12px',
            borderRadius: 6,
            border: 'none',
            fontSize: 13,
            fontWeight: 500,
            cursor: isReviewing || !isEnabled ? 'not-allowed' : 'pointer',
            background: isReviewing
              ? 'var(--color-active)'
              : hoveredTrigger
                ? 'var(--color-accent)'
                : 'var(--color-accent)',
            color: 'var(--color-text-on-accent)',
            transition: 'background 200ms ease',
            whiteSpace: 'nowrap',
          }}
        >
          {isReviewing ? '审查中...' : '触发审查'}
        </button>
      </div>
    </div>
  )
}

/** 审查历史条目 */
function HistoryEntry({ entry }: { entry: AdvisorHistoryEntry }) {
  const [expanded, setExpanded] = useState(false)
  const [hovered, setHovered] = useState(false)

  const verdictStyle = VERDICT_COLORS[entry.advice.verdict]
  const timeStr = new Date(entry.timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

  return (
    <div
      style={{
        borderBottom: '1px solid var(--color-border)',
        cursor: 'pointer',
        background: hovered ? 'var(--color-hover)' : 'transparent',
        transition: 'background 150ms ease',
      }}
      onClick={() => setExpanded(!expanded)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* 摘要行 */}
      <div style={{
        padding: '8px 16px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}>
        <span style={{ fontSize: 13 }}>{TRIGGER_ICONS[entry.triggerType]}</span>
        <span style={{
          fontSize: 11,
          fontWeight: 600,
          padding: '2px 6px',
          borderRadius: 4,
          background: verdictStyle.bg,
          color: verdictStyle.color,
        }}>
          {VERDICT_LABELS[entry.advice.verdict]}
        </span>
        <span style={{
          fontSize: 11,
          fontWeight: 500,
          color: RISK_COLORS[entry.advice.riskLevel],
        }}>
          {RISK_LABELS[entry.advice.riskLevel]}
        </span>
        <span style={{
          marginLeft: 'auto',
          fontSize: 11,
          ...s.textTertiary,
          fontFamily: 'var(--font-mono)',
        }}>
          {timeStr}
        </span>
        <span style={{
          fontSize: 10,
          color: expanded ? 'var(--color-signal-violet)' : 'var(--color-text-tertiary)',
          transition: 'transform 200ms ease',
          display: 'inline-block',
          transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
        }}>
          ▶
        </span>
      </div>

      {/* 展开详情 */}
      {expanded && (
        <div style={{
          padding: '0 16px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}>
          {/* 触发场景 */}
          <div style={{ fontSize: 12, ...s.textSecondary }}>
            触发场景：<span style={{ ...s.text }}>{TRIGGER_LABELS[entry.triggerType]}</span>
          </div>

          {/* 推理过程 */}
          <div style={{ fontSize: 12, ...s.textSecondary }}>
            推理过程：
          </div>
          <div style={{
            fontSize: 12,
            ...s.text,
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}>
            {entry.advice.reasoning}
          </div>

          {/* 建议列表 */}
          {entry.advice.suggestions.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 12, ...s.textSecondary }}>建议：</div>
              {entry.advice.suggestions.map((suggestion, idx) => (
                <div key={idx} style={{
                  fontSize: 12,
                  ...s.text,
                  paddingLeft: 12,
                  position: 'relative',
                }}>
                  <span style={{
                    position: 'absolute',
                    left: 2,
                    color: 'var(--color-signal-violet)',
                  }}>•</span>
                  {suggestion}
                </div>
              ))}
            </div>
          )}

          {/* 修正方案 */}
          {entry.advice.revisedPlan && (
            <div style={{
              padding: 8,
              borderRadius: 6,
              background: 'rgba(254, 154, 0, 0.08)',
              border: '1px solid rgba(254, 154, 0, 0.2)',
              fontSize: 12,
              ...s.text,
              lineHeight: 1.5,
            }}>
              <span style={{ fontWeight: 500, color: 'var(--color-amber)' }}>修正方案：</span>
              {entry.advice.revisedPlan}
            </div>
          )}

          {/* 耗时 */}
          <div style={{ fontSize: 11, ...s.textTertiary }}>
            耗时 {entry.duration}ms
          </div>
        </div>
      )}
    </div>
  )
}

/** 审查历史列表 */
function HistorySection() {
  const { history } = useAdvisorStore()

  if (history.length === 0) {
    return (
      <div style={{
        padding: '24px 16px',
        textAlign: 'center',
        ...s.textTertiary,
        fontSize: 13,
      }}>
        <div style={{ fontSize: 24, marginBottom: 8 }}>📭</div>
        <div>暂无审查历史</div>
        <div style={{ fontSize: 12, marginTop: 4 }}>
          手动触发审查或等待自动触发
        </div>
      </div>
    )
  }

  return (
    <div>
      {history.map((entry, idx) => (
        <HistoryEntry key={`${entry.timestamp}-${idx}`} entry={entry} />
      ))}
    </div>
  )
}

// ===== 主组件 =====

/**
 * Advisor 策略审查面板
 *
 * 提供完整的 Advisor 配置和审查历史可视化界面。
 */
export function AdvisorPanel() {
  const { fetchConfig, fetchHistory, config, error, clearError } = useAdvisorStore()
  const [activeTab, setActiveTab] = useState<'config' | 'history'>('config')

  // 初始化：加载配置和历史
  useEffect(() => {
    fetchConfig()
    fetchHistory()
  }, [fetchConfig, fetchHistory])

  // 定期刷新历史（每 30 秒）
  useEffect(() => {
    const interval = setInterval(() => {
      fetchHistory()
    }, 30000)
    return () => clearInterval(interval)
  }, [fetchHistory])

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      ...s.canvas,
      fontFamily: 'var(--font-sans)',
    }}>
      {/* 旋转动画样式（审查中指示器） */}
      <style>{`
        @keyframes advisor-spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>

      {/* 标题栏 */}
      <div style={{
        padding: '24px 24px 0',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexShrink: 0,
      }}>
        <span style={{ fontSize: 16 }}>🛡️</span>
        <span style={{
          ...s.textBase,
          ...s.semibold,
          ...s.text,
        }}>
          Advisor 策略审查
        </span>
        {config?.enabled && (
          <span style={{
            fontSize: 10,
            fontWeight: 500,
            padding: '2px 6px',
            borderRadius: 4,
            background: 'rgba(0, 188, 125, 0.12)',
            color: 'var(--color-mint)',
          }}>
            已启用
          </span>
        )}
      </div>

      {/* 描述文字 */}
      <div style={{
        padding: '4px 24px 0',
        ...s.textSm,
        ...s.textTertiary,
      }}>
        配置策略审查规则并查看审查历史
      </div>

      {/* Tab 切换 — 使用 SkillSection 风格的圆角 Tab */}
      <div style={{
        display: 'flex',
        borderRadius: 8,
        overflow: 'hidden',
        border: '1px solid var(--color-border-tab)',
        ...s.surface,
        margin: '12px 24px 0',
        flexShrink: 0,
      }}>
        <button
          onClick={() => setActiveTab('config')}
          style={{
            flex: 1,
            padding: '10px 0',
            background: activeTab === 'config' ? 'var(--color-tab-active)' : 'var(--color-tab-inactive)',
            color: activeTab === 'config' ? 'var(--color-text-on-accent)' : 'var(--color-text-secondary)',
            border: 'none',
            borderRight: '1px solid var(--color-border-tab)',
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: activeTab === 'config' ? 600 : 400,
            fontFamily: 'var(--font-sans)',
            transition: 'all 0.15s ease',
          }}
        >
          ⚙️ 配置
        </button>
        <button
          onClick={() => setActiveTab('history')}
          style={{
            flex: 1,
            padding: '10px 0',
            background: activeTab === 'history' ? 'var(--color-tab-active)' : 'var(--color-tab-inactive)',
            color: activeTab === 'history' ? 'var(--color-text-on-accent)' : 'var(--color-text-secondary)',
            border: 'none',
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: activeTab === 'history' ? 600 : 400,
            fontFamily: 'var(--font-sans)',
            transition: 'all 0.15s ease',
          }}
        >
          📋 历史
        </button>
      </div>

      {/* 审查状态指示器（始终可见） */}
      <ReviewStatusIndicator />

      {/* 手动触发审查（始终可见） */}
      <TriggerReviewSection />

      {/* 内容区域 */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        overflowX: 'hidden',
        padding: '16px 24px 24px',
      }}>
        {activeTab === 'config' ? (
          <ConfigSection />
        ) : (
          <HistorySection />
        )}
      </div>

      {/* 全局错误提示 */}
      {error && activeTab === 'config' && (
        <div style={{
          padding: '8px 16px',
          background: 'rgba(236, 0, 63, 0.08)',
          borderTop: '1px solid rgba(236, 0, 63, 0.2)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}>
          <span style={{ fontSize: 12, color: 'var(--color-crimson)' }}>{error}</span>
          <button
            onClick={clearError}
            style={{
              padding: '2px 8px',
              borderRadius: 4,
              border: '1px solid rgba(236, 0, 63, 0.3)',
              background: 'transparent',
              fontSize: 11,
              color: 'var(--color-crimson)',
              cursor: 'pointer',
            }}
          >
            关闭
          </button>
        </div>
      )}
    </div>
  )
}

export default AdvisorPanel
