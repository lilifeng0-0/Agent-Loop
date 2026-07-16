/**
 * A/B 测试可视化面板
 *
 * 显示 A/B 测试的配置、运行状态和结果：
 * - 测试配置（对照组/实验组选择）
 * - 运行状态和进度
 * - 结果展示：指标对比表、统计显著性、效应量
 * - 建议：adopt / reject / inconclusive
 *
 * @module components/ABTestPanel
 */

import { useState, useEffect, useCallback } from 'react'
import { wsClient } from '../services/ws-client'
import { useABTestStore } from '../store/useABTestStore'
import { DiffModal } from './DiffModal'
import type { ABTestResultData, ABTestVariantInfo, TestRecommendation, SkillListItem } from '../types/evolution'

/** A/B 测试相关事件类型（与后端协议对齐） */
const ABTestEvents = {
  RESULT: 'abtest:result',
} as const

/** 安全的 toFixed 调用，防止 null/undefined 导致崩溃 */
function safeToFixed(value: number | null | undefined, digits: number = 1): string {
  if (value == null || typeof value !== 'number' || isNaN(value)) return '--'
  return value.toFixed(digits)
}

// ===== 子组件 =====

/** 建议徽章 */
function RecommendationBadge({ recommendation }: { recommendation: TestRecommendation }) {
  const config: Record<TestRecommendation, { label: string; icon: string; style: React.CSSProperties }> = {
    adopt: { label: '采纳', icon: '✅', style: { background: 'rgba(34, 197, 94, 0.15)', color: 'var(--color-success)', borderColor: 'rgba(34, 197, 94, 0.3)' } },
    reject: { label: '拒绝', icon: '❌', style: { background: 'rgba(239, 68, 68, 0.15)', color: 'var(--color-danger)', borderColor: 'rgba(239, 68, 68, 0.3)' } },
    inconclusive: { label: '不明确', icon: '⚠️', style: { background: 'rgba(245, 158, 11, 0.15)', color: 'var(--color-warning)', borderColor: 'rgba(245, 158, 11, 0.3)' } },
  }

  const c = config[recommendation]

  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      padding: '6px 12px',
      borderRadius: 6,
      borderWidth: 1,
      borderStyle: 'solid',
      fontSize: 14,
      fontWeight: 500,
      ...c.style,
    }}>
      <span>{c.icon}</span>
      <span>{c.label}</span>
    </span>
  )
}

/** 指标对比条 */
function MetricBar({
  label,
  valueA,
  valueB,
  format,
}: {
  label: string
  valueA: number | null | undefined
  valueB: number | null | undefined
  format?: 'percent' | 'number' | 'time'
}) {
  const safeA = valueA ?? 0
  const safeB = valueB ?? 0
  const maxVal = Math.max(safeA, safeB, 0.001)
  const formatVal = (v: number | null | undefined) => {
    switch (format) {
      case 'percent': return `${safeToFixed(v != null ? v * 100 : null, 1)}%`
      case 'time': return `${safeToFixed(v, 0)}ms`
      default: return safeToFixed(v)
    }
  }

  const isBHigher = safeB > safeA

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
        <span style={{ color: 'var(--color-text-secondary)' }}>{label}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ color: 'var(--color-text-secondary)' }}>v1: {formatVal(valueA)}</span>
          <span style={{ color: valueA != null && valueB != null && isBHigher ? 'var(--color-success)' : valueA != null && valueB != null && !isBHigher ? 'var(--color-danger)' : 'var(--color-text-secondary)' }}>
            v2: {formatVal(valueB)}
          </span>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 4, height: 8 }}>
        <div style={{ flex: 1, background: 'var(--color-canvas)', borderRadius: 6, overflow: 'hidden' }}>
          <div
            style={{
              height: '100%',
              background: 'var(--color-accent)',
              borderRadius: 6,
              transition: 'all 0.2s',
              width: `${(safeA / maxVal) * 100}%`,
            }}
          />
        </div>
        <div style={{ flex: 1, background: 'var(--color-canvas)', borderRadius: 6, overflow: 'hidden' }}>
          <div
            style={{
              height: '100%',
              borderRadius: 6,
              transition: 'all 0.2s',
              background: isBHigher ? 'var(--color-success)' : 'var(--color-danger)',
              width: `${(safeB / maxVal) * 100}%`,
            }}
          />
        </div>
      </div>
    </div>
  )
}

/** 统计显著性展示 */
function StatisticalResult({ data }: { data: ABTestResultData }) {
  const isSignificant = (data.pValue ?? 1) < 0.05
  const absEffect = Math.abs(data.effectSize ?? 0)
  const effectLabel = absEffect < 0.2 ? '极小' :
    absEffect < 0.5 ? '小' :
    absEffect < 0.8 ? '中等' : '大'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* p 值 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>p 值</span>
        <span style={{
          fontSize: 13,
          fontFamily: 'var(--font-mono)',
          color: isSignificant ? 'var(--color-success)' : 'var(--color-text-secondary)',
        }}>
          {safeToFixed(data.pValue, 4)} {isSignificant ? '✓' : ''}
        </span>
      </div>

      {/* 效应量 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>效应量 (Cohen's d)</span>
        <span style={{ fontSize: 13, fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
          {safeToFixed(data.effectSize, 3)} ({effectLabel})
        </span>
      </div>

      {/* 置信度 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>置信度</span>
        <span style={{ fontSize: 13, fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
          {safeToFixed(data.confidence != null ? data.confidence * 100 : null, 1)}%
        </span>
      </div>

      {/* 显著性指示 */}
      <div style={{
        marginTop: 8,
        padding: '8px 12px',
        borderRadius: 6,
        fontSize: 13,
        textAlign: 'center',
        ...(isSignificant
          ? { background: 'rgba(34, 197, 94, 0.15)', color: 'var(--color-success)' }
          : { background: 'rgba(245, 158, 11, 0.15)', color: 'var(--color-warning)' }),
      }}>
        {isSignificant ? '✓ 统计显著 (p < 0.05)' : '⚠ 未达统计显著 (p ≥ 0.05)'}
      </div>
    </div>
  )
}

/** 变体指标行 */
function VariantMetric({ label, value, highlight }: { label: string; value: string; highlight?: 'good' | 'bad' }) {
  const color = highlight === 'good' ? 'var(--color-success)' : highlight === 'bad' ? 'var(--color-danger)' : 'var(--color-text-secondary)'
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
      <span style={{ color: 'var(--color-text-tertiary)' }}>{label}</span>
      <span style={{ color, fontFamily: 'var(--font-mono)' }}>{value}</span>
    </div>
  )
}

/** 行级 diff 视图 */
function DiffView({ contentA, contentB }: { contentA: string; contentB: string }) {
  const linesA = contentA.split('\n')
  const linesB = contentB.split('\n')

  // 简单的逐行 diff：双指针算法
  const diffLines: Array<{ type: 'unchanged' | 'removed' | 'added'; text: string }> = []

  let iA = 0
  let iB = 0
  while (iA < linesA.length || iB < linesB.length) {
    if (iA < linesA.length && iB < linesB.length && linesA[iA] === linesB[iB]) {
      diffLines.push({ type: 'unchanged', text: linesA[iA] })
      iA++
      iB++
    } else {
      // 查找 A 中被删除的行
      if (iA < linesA.length && !linesB.includes(linesA[iA])) {
        diffLines.push({ type: 'removed', text: linesA[iA] })
        iA++
      }
      // 查找 B 中新增的行
      else if (iB < linesB.length && !linesA.includes(linesB[iB])) {
        diffLines.push({ type: 'added', text: linesB[iB] })
        iB++
      }
      // 行内容变了（A 和 B 都有但不同）
      else {
        if (iA < linesA.length) {
          diffLines.push({ type: 'removed', text: linesA[iA] })
          iA++
        }
        if (iB < linesB.length) {
          diffLines.push({ type: 'added', text: linesB[iB] })
          iB++
        }
      }
    }
  }

  // 只显示有变化的行及其上下文（上下各 1 行）
  const contextLines = 1
  const visibleIndices = new Set<number>()
  for (let i = 0; i < diffLines.length; i++) {
    if (diffLines[i].type !== 'unchanged') {
      for (let j = Math.max(0, i - contextLines); j <= Math.min(diffLines.length - 1, i + contextLines); j++) {
        visibleIndices.add(j)
      }
    }
  }

  // 如果所有行都未变化，显示前 5 行
  if (visibleIndices.size === 0) {
    for (let i = 0; i < Math.min(5, diffLines.length); i++) {
      visibleIndices.add(i)
    }
  }

  const visibleLines = diffLines
    .map((line, index) => ({ ...line, index }))
    .filter((line) => visibleIndices.has(line.index))

  // 统计变化
  const addedCount = diffLines.filter(l => l.type === 'added').length
  const removedCount = diffLines.filter(l => l.type === 'removed').length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {/* 变化统计 */}
      <div style={{ display: 'flex', gap: 12, fontSize: 12, color: 'var(--color-text-tertiary)' }}>
        <span style={{ color: 'var(--color-success)' }}>+{addedCount} 行</span>
        <span style={{ color: 'var(--color-danger)' }}>-{removedCount} 行</span>
      </div>
      {/* 无差异警告 */}
      {addedCount === 0 && removedCount === 0 && (
        <div style={{
          padding: '8px 12px',
          background: 'rgba(245, 158, 11, 0.12)',
          border: '1px solid rgba(245, 158, 11, 0.3)',
          borderRadius: 6,
          fontSize: 12,
          color: 'var(--color-warning)',
          lineHeight: 1.5,
        }}>
          ⚠️ 两个版本内容相同，无法进行有效对比。可能未找到 SKILL.md 文件，请在设置→模型中配置 LLM 后重试。
        </div>
      )}
      {/* Diff 行 */}
      <div style={{
        background: 'var(--color-canvas)',
        borderRadius: 4,
        padding: 8,
        fontFamily: 'var(--font-mono)',
        fontSize: 11,
        lineHeight: 1.6,
        overflowX: 'auto',
        maxHeight: 300,
        overflowY: 'auto',
      }}>
        {visibleLines.map((line, idx) => {
          const isAdded = line.type === 'added'
          const isRemoved = line.type === 'removed'
          return (
            <div key={idx} style={{
              padding: '0 4px',
              background: isAdded ? 'rgba(34, 197, 94, 0.1)' : isRemoved ? 'rgba(239, 68, 68, 0.1)' : 'transparent',
              color: isAdded ? 'var(--color-success)' : isRemoved ? 'var(--color-danger)' : 'var(--color-text-tertiary)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}>
              <span style={{ display: 'inline-block', width: 16, textAlign: 'center', flexShrink: 0 }}>
                {isAdded ? '+' : isRemoved ? '-' : ' '}
              </span>
              {line.text}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 变体对比卡片 */
function VariantCompareCard({ result, onViewFullDiff }: { result: ABTestResultData; onViewFullDiff?: () => void }) {
  // 降级：用现有数据构造变体信息（兼容旧格式数据）
  const vA: ABTestVariantInfo = result.variantA ?? {
    version: 1,
    label: 'v1 (对照组)',
    successRate: result.variantASuccessRate,
    avgTokenUsage: 0,
    avgExecutionTime: 0,
    errorRate: 0,
    toolCallAccuracy: 0,
    changesSummary: '原始版本',
  }
  const vB: ABTestVariantInfo = result.variantB ?? {
    version: 2,
    label: 'v2 (实验组)',
    successRate: result.variantBSuccessRate,
    avgTokenUsage: 0,
    avgExecutionTime: 0,
    errorRate: 0,
    toolCallAccuracy: 0,
    changesSummary: '进化后版本',
  }

  const hasDiff = result.contentA && result.contentB
  const isContentIdentical = result.contentA === result.contentB

  return (
    <div>
      {/* 标题栏 */}
      <div style={{
        padding: '8px 12px',
        background: 'rgba(148, 163, 184, 0.5)',
        fontSize: 13,
        fontWeight: 500,
        color: 'var(--color-text-secondary)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}>
        <span>🔄</span>
        <span>变体对比</span>
      </div>
      {/* 内容相同时：显示无法对比提示 */}
      {isContentIdentical ? (
        <div style={{
          padding: '16px 12px',
          background: 'var(--color-canvas)',
          textAlign: 'center',
          color: 'var(--color-text-tertiary)',
          fontSize: 13,
          lineHeight: 1.6,
        }}>
          <div style={{ fontSize: 24, marginBottom: 8 }}>⚠️</div>
          <div style={{ fontWeight: 500, color: 'var(--color-warning)', marginBottom: 4 }}>无法进行有效对比</div>
          <div>两个版本内容完全相同，可能未找到 SKILL.md 文件。</div>
          <div>请在 设置→模型 中配置 LLM 后重试。</div>
        </div>
      ) : (
        <>
          {/* 左右两列 */}
          <div style={{
            display: 'flex',
            gap: 1,
            background: 'var(--color-border)',
          }}>
            {/* 对照组 A */}
            <div style={{
              flex: 1,
              background: 'var(--color-canvas)',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}>
              <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-secondary)' }}>
                {vA.label}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4, fontSize: 12 }}>
                <VariantMetric label="成功率" value={`${safeToFixed(vA.successRate != null ? vA.successRate * 100 : null, 1)}%`} />
                <VariantMetric label="Token" value={safeToFixed(vA.avgTokenUsage, 0)} />
                <VariantMetric label="耗时" value={`${safeToFixed(vA.avgExecutionTime, 0)}ms`} />
                <VariantMetric label="错误率" value={`${safeToFixed(vA.errorRate != null ? vA.errorRate * 100 : null, 1)}%`} />
                <VariantMetric label="工具准确率" value={`${safeToFixed(vA.toolCallAccuracy != null ? vA.toolCallAccuracy * 100 : null, 1)}%`} />
              </div>
            </div>
            {/* 实验组 B */}
            <div style={{
              flex: 1,
              background: 'var(--color-canvas)',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}>
              <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-accent)' }}>
                {vB.label}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4, fontSize: 12 }}>
                <VariantMetric label="成功率" value={`${safeToFixed(vB.successRate != null ? vB.successRate * 100 : null, 1)}%`} highlight={(vB.successRate ?? 0) > (vA.successRate ?? 0) ? 'good' : 'bad'} />
                <VariantMetric label="Token" value={safeToFixed(vB.avgTokenUsage, 0)} highlight={(vB.avgTokenUsage ?? 0) < (vA.avgTokenUsage ?? 0) ? 'good' : 'bad'} />
                <VariantMetric label="耗时" value={`${safeToFixed(vB.avgExecutionTime, 0)}ms`} highlight={(vB.avgExecutionTime ?? 0) < (vA.avgExecutionTime ?? 0) ? 'good' : 'bad'} />
                <VariantMetric label="错误率" value={`${safeToFixed(vB.errorRate != null ? vB.errorRate * 100 : null, 1)}%`} highlight={(vB.errorRate ?? 0) < (vA.errorRate ?? 0) ? 'good' : 'bad'} />
                <VariantMetric label="工具准确率" value={`${safeToFixed(vB.toolCallAccuracy != null ? vB.toolCallAccuracy * 100 : null, 1)}%`} highlight={(vB.toolCallAccuracy ?? 0) > (vA.toolCallAccuracy ?? 0) ? 'good' : 'bad'} />
              </div>
            </div>
          </div>
          {/* Diff 视图 */}
          {hasDiff && (
            <div style={{
              marginTop: 1,
              background: 'var(--color-canvas)',
              padding: 12,
              borderTop: '1px solid var(--color-border)',
            }}>
              <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
                📝 内容差异
              </div>
              <DiffView contentA={result.contentA!} contentB={result.contentB!} />
              {/* 查看全文对比按钮 */}
              {!isContentIdentical && onViewFullDiff && (
                <button
                  onClick={onViewFullDiff}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    fontSize: 12,
                    border: '1px solid var(--color-border)',
                    cursor: 'pointer',
                    background: 'var(--color-canvas)',
                    color: 'var(--color-text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    marginTop: 8,
                  }}
                >
                  📝 查看全文对比
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ===== 主组件 =====

export function ABTestPanel() {
  // 全局状态（来自 Zustand store，组件卸载后不丢失）
  const selectedSkillId = useABTestStore((s) => s.selectedSkillId)
  const setSelectedSkillId = useABTestStore((s) => s.setSelectedSkillId)
  const skillList = useABTestStore((s) => s.skillList)
  const setSkillList = useABTestStore((s) => s.setSkillList)
  const result = useABTestStore((s) => s.result)
  const setResult = useABTestStore((s) => s.setResult)
  const isRunning = useABTestStore((s) => s.isRunning)
  const setIsRunning = useABTestStore((s) => s.setIsRunning)
  const progress = useABTestStore((s) => s.progress)
  const setProgress = useABTestStore((s) => s.setProgress)

  // 本地 UI 状态
  const [adopting, setAdopting] = useState(false)
  const [showSkillSelector, setShowSkillSelector] = useState(false)
  const [showDiffModal, setShowDiffModal] = useState(false)

  // hover 状态
  const [selectorHovered, setSelectorHovered] = useState(false)
  const [runButtonHovered, setRunButtonHovered] = useState(false)
  const [runButtonActive, setRunButtonActive] = useState(false)
  const [hoveredSkillId, setHoveredSkillId] = useState<string | null>(null)

  // 加载 Skill 列表
  useEffect(() => {
    fetchSkillList()
  }, [])

  // 注册 WebSocket 事件监听
  useEffect(() => {
    const unsub = wsClient.on(ABTestEvents.RESULT, (data) => {
      setResult(data as ABTestResultData)
      setIsRunning(false)
      setProgress(100)
    })

    return () => unsub()
  }, [])

  // 加载 Skill 列表
  const fetchSkillList = useCallback(async () => {
    try {
      const res = await fetch('/api/skills')
      if (res.ok) {
        const data = await res.json()
        setSkillList(data)
        if (!selectedSkillId && data.length > 0) {
          setSelectedSkillId(data[0].id)
        }
      }
    } catch {
      // 后端不可用，保持空列表
      console.warn('Skill 列表加载失败，后端不可用')
      setSkillList([])
    }
  }, [])

  // 运行 A/B 测试
  const handleRunTest = useCallback(() => {
    if (!selectedSkillId || isRunning) return

    setIsRunning(true)
    setProgress(0)
    setResult(null)

    // 通过 WebSocket 触发
    wsClient.send('abtest:run', { skillId: selectedSkillId })

    // 同时通过 REST API 触发
    fetch(`/api/ab-test/${selectedSkillId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).catch(() => {
      // 后端不可用，不降级到模拟
      console.warn('A/B 测试触发失败，后端不可用')
    })
  }, [selectedSkillId, isRunning])

  // 采纳实验组
  const handleAdopt = useCallback(async () => {
    if (!selectedSkillId || !result || adopting) return
    setAdopting(true)
    try {
      const res = await fetch(`/api/ab-test/${selectedSkillId}/adopt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testId: result.testId }),
      })
      if (res.ok) {
        // 采纳成功，清空结果
        setResult(null)
        setProgress(0)
      }
    } catch {
      console.warn('采纳失败，后端不可用')
    }
    setAdopting(false)
  }, [selectedSkillId, result, adopting])

  // 选择 Skill
  const handleSelectSkill = useCallback((skillId: string) => {
    setSelectedSkillId(skillId)
    setShowSkillSelector(false)
    setResult(null)
    setProgress(0)
  }, [])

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
        <span style={{ color: 'var(--color-text)' }}>A/B 测试</span>
        <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>AB Test</span>
      </div>

      {/* Skill 选择器 */}
      <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setShowSkillSelector(!showSkillSelector)}
            onMouseEnter={() => setSelectorHovered(true)}
            onMouseLeave={() => setSelectorHovered(false)}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 12px',
              borderRadius: 6,
              background: 'var(--color-canvas)',
              borderWidth: 1,
              borderStyle: 'solid',
              borderColor: selectorHovered ? 'var(--color-accent)' : 'var(--color-border)',
              fontSize: 14,
              color: 'var(--color-text)',
              transition: 'border-color 0.2s',
              cursor: 'pointer',
            }}
          >
            <span style={{ color: 'var(--color-accent)' }}>📌</span>
            <span style={{
              flex: 1,
              textAlign: 'left',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
              {selectedSkillId ? (skillList.find((s) => s.id === selectedSkillId)?.label || selectedSkillId) : '选择 Skill'}
            </span>
            <span style={{ color: 'var(--color-text-tertiary)' }}>{showSkillSelector ? '▲' : '▼'}</span>
          </button>

          {showSkillSelector && (
            <div style={{
              position: 'absolute',
              top: '100%',
              left: 0,
              right: 0,
              marginTop: 4,
              background: 'var(--color-panel)',
              borderWidth: 1,
              borderStyle: 'solid',
              borderColor: 'var(--color-border)',
              borderRadius: 6,
              boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1), 0 2px 4px -2px rgba(0,0,0,0.1)',
              zIndex: 10,
              maxHeight: 192,
              overflowY: 'auto',
            }}>
              {skillList.map((skill) => (
                <button
                  key={skill.id}
                  onClick={() => handleSelectSkill(skill.id)}
                  onMouseEnter={() => setHoveredSkillId(skill.id)}
                  onMouseLeave={() => setHoveredSkillId(null)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 12px',
                    fontSize: 13,
                    textAlign: 'left',
                    transition: 'background-color 0.2s',
                    cursor: 'pointer',
                    background: skill.id === selectedSkillId
                      ? 'var(--color-accent-subtle)'
                      : hoveredSkillId === skill.id
                        ? 'var(--color-surface)'
                        : 'transparent',
                    color: skill.id === selectedSkillId
                      ? 'var(--color-accent)'
                      : 'var(--color-text-secondary)',
                    border: 'none',
                  }}
                >
                  <span style={{
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}>{skill.label || skill.id}</span>
                  {skill.source === 'user' && (
                    <span style={{
                      fontSize: 10,
                      padding: '2px 6px',
                      borderRadius: 3,
                      background: 'var(--color-surface)',
                      color: 'var(--color-text-tertiary)',
                      flexShrink: 0,
                    }}>
                      用户
                    </span>
                  )}
                  <span style={{ color: 'var(--color-text-tertiary)', fontSize: 12, marginLeft: 4 }}>{skill.id}</span>
                  {skill.version != null && <span style={{ color: 'var(--color-text-tertiary)' }}>v{skill.version}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 运行进度 */}
      {isRunning && (
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div className="animate-pulse" style={{
              width: 8,
              height: 8,
              borderRadius: 6,
              background: 'var(--color-warning)',
            }} />
            <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>测试运行中...</span>
            <div style={{
              flex: 1,
              height: 4,
              background: 'var(--color-canvas)',
              borderRadius: 6,
              overflow: 'hidden',
              marginLeft: 8,
            }}>
              <div
                style={{
                  height: '100%',
                  background: 'var(--color-accent)',
                  borderRadius: 6,
                  transition: 'all 0.2s',
                  width: `${progress}%`,
                }}
              />
            </div>
            <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)' }}>{progress}%</span>
          </div>
        </div>
      )}

      {/* 主内容区 */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}>
        {result ? (
          <>
            {/* 建议徽章 */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '8px 0' }}>
              <RecommendationBadge recommendation={result.recommendation} />
            </div>

            {/* 测试失败：只显示失败提示，不显示任何模拟指标 */}
            {result.isSimulated && result.contentA === result.contentB ? (
              <div style={{
                padding: '20px 16px',
                background: 'var(--color-canvas)',
                borderRadius: 8,
                textAlign: 'center',
                color: 'var(--color-text-tertiary)',
                fontSize: 13,
                lineHeight: 1.8,
                border: '1px solid var(--color-border)',
              }}>
                <div style={{ fontSize: 32, marginBottom: 12 }}>❌</div>
                <div style={{ fontWeight: 500, color: 'var(--color-danger)', fontSize: 15, marginBottom: 8 }}>
                  A/B 测试失败
                </div>
                {result.failureReason === 'file-not-found' ? (
                  <>
                    <div>未找到该技能的 SKILL.md 文件。</div>
                    <div style={{ marginTop: 4 }}>请检查 skills/ 和 user-skills/ 目录下是否存在对应的 SKILL.md 文件。</div>
                  </>
                ) : result.failureReason === 'llm-not-configured' ? (
                  <>
                    <div>LLM 未配置，无法生成进化版本进行对比。</div>
                    <div style={{ marginTop: 4 }}>请在 设置→模型 中配置 LLM 后重试。</div>
                  </>
                ) : (
                  <>
                    <div>无法进行有效的 A/B 测试。</div>
                    <div style={{ marginTop: 4 }}>请检查技能文件和 LLM 配置是否正确。</div>
                  </>
                )}
              </div>
            ) : (
              <>
                {/* 模拟数据提示 */}
                {result.isSimulated && (
                  <div style={{
                    padding: '10px 12px',
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.3)',
                    borderRadius: 6,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    fontSize: 13,
                    color: 'var(--color-warning)',
                    lineHeight: 1.5,
                  }}>
                    <span style={{ flexShrink: 0, marginTop: 1 }}>⚠️</span>
                    <div>
                      <div style={{ fontWeight: 500 }}>模拟测试结果</div>
                      <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 2 }}>
                        当前 A/B 测试使用模拟数据，成功率、p 值等指标为预设值，不代表真实测试结果。
                        内容差异为自动生成的模拟修改。请在 设置→模型 中配置 LLM 后重试。
                      </div>
                    </div>
                  </div>
                )}

                {/* 变体对比 */}
                <VariantCompareCard result={result} onViewFullDiff={() => setShowDiffModal(true)} />

                {/* 指标对比 */}
                <div>
                  <div style={{
                    padding: '8px 12px',
                    background: 'rgba(148, 163, 184, 0.5)',
                    fontSize: 13,
                    fontWeight: 500,
                    color: 'var(--color-text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}>
                    <span>📈</span>
                    <span>指标对比</span>
                    {result.isSimulated && (
                      <span style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 3,
                        background: 'rgba(245, 158, 11, 0.15)',
                        color: 'var(--color-warning)',
                      }}>
                        模拟
                      </span>
                    )}
                  </div>
                  <div style={{
                    padding: 12,
                    background: 'var(--color-canvas)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}>
                    <MetricBar
                      label="成功率"
                      valueA={result.variantASuccessRate}
                      valueB={result.variantBSuccessRate}
                      format="percent"
                    />
                  </div>
                </div>

                {/* 统计显著性 */}
                <div>
                  <div style={{
                    padding: '8px 12px',
                    background: 'rgba(148, 163, 184, 0.5)',
                    fontSize: 13,
                    fontWeight: 500,
                    color: 'var(--color-text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}>
                    <span>🔬</span>
                    <span>统计显著性</span>
                    {result.isSimulated && (
                      <span style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 3,
                        background: 'rgba(245, 158, 11, 0.15)',
                        color: 'var(--color-warning)',
                      }}>
                        模拟
                      </span>
                    )}
                  </div>
                  <div style={{
                    padding: 12,
                    background: 'var(--color-canvas)',
                  }}>
                    <StatisticalResult data={result} />
                  </div>
                </div>

                {/* 测试详情 */}
                <div>
                  <div style={{
                    padding: '8px 12px',
                    background: 'rgba(148, 163, 184, 0.5)',
                    fontSize: 13,
                    fontWeight: 500,
                    color: 'var(--color-text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}>
                    <span>📋</span>
                    <span>测试详情</span>
                  </div>
                  <div style={{
                    padding: 12,
                    background: 'var(--color-canvas)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 13,
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--color-text-secondary)' }}>测试 ID</span>
                      <span style={{ color: 'var(--color-text-secondary)', fontFamily: 'var(--font-mono)' }}>{result.testId}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--color-text-secondary)' }}>对照组成功率</span>
                      <span style={{ color: 'var(--color-text-secondary)' }}>{safeToFixed(result.variantASuccessRate != null ? result.variantASuccessRate * 100 : null, 1)}%</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--color-text-secondary)' }}>实验组成功率</span>
                      <span style={{ color: 'var(--color-success)' }}>{safeToFixed(result.variantBSuccessRate != null ? result.variantBSuccessRate * 100 : null, 1)}%</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--color-text-secondary)' }}>提升幅度</span>
                      <span style={{ color: 'var(--color-success)' }}>
                        +{safeToFixed(result.variantASuccessRate != null && result.variantBSuccessRate != null ? (result.variantBSuccessRate - result.variantASuccessRate) * 100 : null, 1)}%
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </>
        ) : (
          /* 空状态 */
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
            <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
              <div style={{ fontSize: 24, marginBottom: 8 }}>📊</div>
              <div style={{ fontSize: 14 }}>选择 Skill 并运行 A/B 测试</div>
              <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                对比新旧版本的表现差异
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 底部操作栏 */}
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--color-border)', display: 'flex', gap: 8 }}>
        {/* 采纳按钮：只在有结果且建议采纳时显示 */}
        {result && result.recommendation === 'adopt' && !(result.isSimulated && result.contentA === result.contentB) && (
          <button
            onClick={handleAdopt}
            disabled={adopting}
            style={{
              padding: '12px 0',
              borderRadius: 6,
              fontSize: 14,
              fontWeight: 500,
              flex: 1,
              cursor: adopting ? 'not-allowed' : 'pointer',
              border: 'none',
              background: 'var(--color-success)',
              color: 'var(--color-text-on-accent)',
              opacity: adopting ? 0.6 : 1,
            }}
          >
            {adopting ? '采纳中...' : result.isSimulated ? '✓ 采纳模拟结果' : '✓ 采纳实验组'}
          </button>
        )}
        <button
          onClick={handleRunTest}
          disabled={!selectedSkillId || isRunning}
          onMouseEnter={() => setRunButtonHovered(true)}
          onMouseLeave={() => { setRunButtonHovered(false); setRunButtonActive(false) }}
          onMouseDown={() => setRunButtonActive(true)}
          onMouseUp={() => setRunButtonActive(false)}
          style={{
            flex: 1,
            padding: '12px 0',
            borderRadius: 6,
            fontSize: 14,
            fontWeight: 500,
            transition: 'all 0.2s',
            cursor: isRunning ? 'not-allowed' : 'pointer',
            border: 'none',
            ...(isRunning
              ? { background: 'var(--color-surface)', color: 'var(--color-text-tertiary)' }
              : {
                  background: 'var(--color-accent)',
                  color: 'var(--color-text-on-accent)',
                  filter: runButtonActive
                    ? 'brightness(0.9)'
                    : runButtonHovered
                      ? 'brightness(1.1)'
                      : 'none',
                }),
          }}
        >
          {isRunning ? '测试运行中...' : '运行 A/B 测试'}
        </button>
      </div>

      {/* 全文对比弹窗 */}
      <DiffModal
        open={showDiffModal}
        onClose={() => setShowDiffModal(false)}
        contentA={result?.contentA ?? ''}
        contentB={result?.contentB ?? ''}
        title="A/B 版本对比"
        labelA="对照组 (v1)"
        labelB="实验组 (v2)"
      />
    </div>
  )
}

