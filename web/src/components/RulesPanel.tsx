/**
 * Rules 编辑器面板
 *
 * 显示当前加载的规则列表，支持：
 * - 显示规则文件路径、优先级、描述
 * - 显示条件匹配状态（paths glob 模式是否匹配当前 CWD）
 * - 点击规则卡片展开查看完整内容
 * - 显示跳过的规则及原因
 *
 * @module components/RulesPanel
 */

import { useEffect, useCallback } from 'react'
import { useV2Store } from '../store/useV2Store'
import { RuleCard } from './RuleCard'
import type { ParsedRule, SkippedRule } from '../types/v2'
import { RULE_PRIORITY_LABELS } from '../types/v2'

// ===== 骨架屏组件 =====

/** 规则卡片骨架屏 */
function RuleCardSkeleton() {
  return (
    <div className="animate-pulse">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px' }}>
        <div style={{ width: 8, height: 8, borderRadius: 6, background: 'var(--color-border)' }} />
        <div style={{ height: 14, width: 128, borderRadius: 6, background: 'var(--color-border)' }} />
        <div style={{ marginLeft: 'auto', height: 16, width: 48, borderRadius: 6, background: 'var(--color-border)' }} />
      </div>
    </div>
  )
}

// ===== 跳过规则卡片 =====

/** 跳过的规则卡片 */
function SkippedRuleCard({ skipped }: { skipped: SkippedRule }) {
  const fileName = skipped.rule.filePath?.split('/').pop() ?? '未知文件'

  return (
    <div style={{ borderColor: 'var(--color-danger)' }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)' }}>
          <span style={{ color: 'var(--color-danger)' }}>⚠️</span>
          <span
            style={{
              fontSize: 14,
              fontFamily: 'var(--font-mono)',
              color: 'var(--color-text-secondary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
            }}
          >
            {fileName}
          </span>
          <span
            style={{
              fontSize: 13,
              padding: '2px 6px',
              borderRadius: 6,
              background: 'rgba(239, 68, 68, 0.15)',
              color: 'var(--color-danger)',
              flexShrink: 0,
            }}
          >
            已跳过
          </span>
        </div>
        {skipped.reason && (
          <div style={{ padding: '6px 12px', fontSize: 13, color: 'rgba(239, 68, 68, 0.8)', background: 'var(--color-canvas)' }}>
            {skipped.reason}
          </div>
        )}
      </div>
    </div>
  )
}

// ===== 主组件 =====

export function RulesPanel() {
  const rulesLoaded = useV2Store((s) => s.rulesLoaded)
  const rulesSkipped = useV2Store((s) => s.rulesSkipped)
  const rulesLoading = useV2Store((s) => s.rulesLoading)
  const setRulesLoaded = useV2Store((s) => s.setRulesLoaded)
  const setRulesSkipped = useV2Store((s) => s.setRulesSkipped)
  const setRulesLoading = useV2Store((s) => s.setRulesLoading)

  // 初始化加载规则列表
  useEffect(() => {
    fetchRules()
  }, [])

  /** 加载规则列表 */
  const fetchRules = useCallback(async () => {
    setRulesLoading(true)
    try {
      const res = await fetch('/api/rules')
      if (res.ok) {
        const data = await res.json()
        setRulesLoaded(data.loadedRules ?? [])
        setRulesSkipped(data.skippedRules ?? [])
      }
    } catch {
      // 后端不可用，保持空状态
      console.warn('规则列表加载失败，后端不可用')
    }
    setRulesLoading(false)
  }, [setRulesLoading, setRulesLoaded, setRulesSkipped])

  // 按优先级分组
  const rulesByPriority = rulesLoaded.reduce<Record<number, ParsedRule[]>>(
    (acc, rule) => {
      const key = rule.priority
      if (!acc[key]) acc[key] = []
      acc[key]!.push(rule)
      return acc
    },
    {}
  )

  // 统计信息
  const matchedCount = rulesLoaded.filter((r) => r.isMatched !== false).length
  const unmatchedCount = rulesLoaded.filter((r) => r.isMatched === false).length
  const disabledCount = rulesLoaded.filter((r) => r.enabled === false).length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 标题栏 */}
      <div
        style={{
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
        }}
      >
        <span style={{ color: 'var(--color-text)' }}>Rules</span>
        <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>
          {rulesLoaded.length} 条规则
        </span>
      </div>

      {/* 统计信息 */}
      {!rulesLoading && rulesLoaded.length > 0 && (
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--color-border)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            fontSize: 13,
          }}
        >
          <span style={{ color: 'var(--color-success)' }}>✓ 匹配 {matchedCount}</span>
          {unmatchedCount > 0 && (
            <span style={{ color: 'var(--color-warning)' }}>✗ 不匹配 {unmatchedCount}</span>
          )}
          {disabledCount > 0 && (
            <span style={{ color: 'var(--color-text-tertiary)' }}>⊘ 禁用 {disabledCount}</span>
          )}
          {rulesSkipped.length > 0 && (
            <span style={{ color: 'var(--color-danger)' }}>⚠ 跳过 {rulesSkipped.length}</span>
          )}
        </div>
      )}

      {/* 规则列表 */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* 骨架屏加载模式 */}
        {rulesLoading ? (
          <>
            <RuleCardSkeleton />
            <RuleCardSkeleton />
            <RuleCardSkeleton />
            <RuleCardSkeleton />
          </>
        ) : rulesLoaded.length === 0 && rulesSkipped.length === 0 ? (
          /* 空状态 */
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
            <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
              <div style={{ fontSize: 22, marginBottom: 8 }}>📋</div>
              <div style={{ fontSize: 14 }}>暂无规则</div>
              <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                在 .skill-canvas/rules/ 目录下添加规则文件
              </div>
            </div>
          </div>
        ) : (
          /* 按优先级分组显示 */
          Object.entries(rulesByPriority)
            .sort(([a], [b]) => Number(b) - Number(a)) // 高优先级在前
            .map(([priority, rules]) => (
              <div key={priority}>
                {/* 优先级分组标题 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: 'var(--color-text-tertiary)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                    }}
                  >
                    {RULE_PRIORITY_LABELS[Number(priority) as keyof typeof RULE_PRIORITY_LABELS]}
                  </span>
                  <div style={{ flex: 1, height: 1, background: 'var(--color-border)' }} />
                  <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)' }}>{rules.length}</span>
                </div>

                {/* 该优先级下的规则卡片 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {rules.map((rule) => (
                    <RuleCard key={rule.filePath} rule={rule} />
                  ))}
                </div>
              </div>
            ))
        )}

        {/* 跳过的规则 */}
        {rulesSkipped.length > 0 && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: 'var(--color-danger)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                }}
              >
                跳过的规则
              </span>
              <div style={{ flex: 1, height: 1, background: 'rgba(239, 68, 68, 0.15)' }} />
              <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)' }}>{rulesSkipped.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {rulesSkipped.map((skipped, i) => (
                <SkippedRuleCard key={i} skipped={skipped} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
