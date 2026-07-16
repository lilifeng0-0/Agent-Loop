/**
 * 进化可视化面板
 *
 * 显示 Skill 进化的完整过程：
 * - 归因结果：skill-changing / execution-lapse 分类
 * - 诊断结果：三阶段诊断
 * - Patch 对比：diff 视图
 * - 验证结果：通过/拒绝
 * - 版本时间线：版本演进历史
 *
 * @module components/EvolutionPanel
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { wsClient } from '../services/ws-client'
import { useEvolutionStore } from '../store/useEvolutionStore'
import { DiffModal } from './DiffModal'
import type {
  AttributionResult,
  DiagnosisResult,
  PatchData,
  ValidationResult,
  EvolveStage,
  VersionHistoryItem,
  SkillListItem,
  EvidenceBundle,
  FailureCluster,
  FeedbackSignal,
  FeedbackType,
  SkillEvolutionReadiness,
} from '../types/evolution'

/** 进化相关事件类型（与后端协议对齐） */
const EvolveEvents = {
  START: 'evolve:start',
  ATTRIBUTION: 'evolve:attribution',
  DIAGNOSIS: 'evolve:diagnosis',
  PATCH: 'evolve:patch',
  VALIDATION: 'evolve:validation',
  DONE: 'evolve:done',
  ERROR: 'evolve:error',
} as const

// ===== 子组件 =====

/** 归因结果卡片 */
function AttributionCard({ data }: { data: AttributionResult | null }) {
  if (!data) return null

  const isSkillChanging = data.type === 'skill-changing'

  return (
    <div style={{}}>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        fontSize: 13,
        fontWeight: 500,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        background: isSkillChanging ? 'rgba(239, 68, 68, 0.15)' : 'rgba(34, 197, 94, 0.15)',
        color: isSkillChanging ? 'var(--color-danger)' : 'var(--color-success)',
      }}>
        <span>{isSkillChanging ? '🔴' : '🟢'}</span>
        <span>{isSkillChanging ? 'Skill 需要进化' : '执行偏差'}</span>
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-secondary)' }}>
          置信度 {(data.confidence * 100).toFixed(0)}%
        </span>
      </div>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        background: 'var(--color-canvas)',
        fontSize: 13,
        color: 'var(--color-text-secondary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}>
        <div style={{ color: 'var(--color-text-secondary)' }}>推理过程：</div>
        <div style={{ lineHeight: 1.625 }}>{data.reasoning}</div>
        {data.targetSkillId && (
          <div style={{ color: 'var(--color-text-secondary)', marginTop: 4 }}>
            目标 Skill：<span style={{ color: 'var(--color-accent)' }}>{data.targetSkillId}</span>
          </div>
        )}
        {data.suggestedFix && (
          <div style={{ color: 'var(--color-text-secondary)', marginTop: 4 }}>
            建议修复：<span style={{ color: 'var(--color-warning)' }}>{data.suggestedFix}</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** 诊断结果卡片 */
function DiagnosisCard({ data }: { data: DiagnosisResult | null }) {
  if (!data) return null

  const severityColor = data.severity >= 4 ? 'var(--color-danger)' : data.severity >= 2 ? 'var(--color-warning)' : 'var(--color-success)'
  const categoryLabels: Record<string, string> = {
    'threshold-misconfigured': '阈值配置不当',
    'strategy-inappropriate': '策略选择不合适',
    'missing-coverage': '缺少覆盖',
    'incorrect-logic': '逻辑错误',
    'performance-degradation': '性能退化',
  }

  return (
    <div style={{}}>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        background: 'rgba(24, 24, 27, 0.3)',
        fontSize: 13,
        fontWeight: 500,
        color: 'var(--color-accent)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}>
        <span>🔍</span>
        <span>诊断结果</span>
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-secondary)' }}>
          {categoryLabels[data.category] ?? data.category}
        </span>
      </div>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        background: 'var(--color-canvas)',
        fontSize: 13,
        color: 'var(--color-text-secondary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ color: 'var(--color-text-secondary)' }}>严重程度：</span>
          <div style={{ display: 'flex', gap: 2 }}>
            {Array.from({ length: 5 }, (_, i) => (
              <div
                key={i}
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 2,
                  background: i < data.severity ? severityColor : 'var(--color-border)',
                }}
              />
            ))}
          </div>
        </div>
        <div style={{ color: 'var(--color-text-secondary)' }}>问题：</div>
        <div style={{ lineHeight: 1.625 }}>{data.problem}</div>
        <div style={{ color: 'var(--color-text-secondary)', marginTop: 4 }}>建议修复：</div>
        <div style={{ color: 'var(--color-warning)', lineHeight: 1.625 }}>{data.suggestedFix}</div>
      </div>
    </div>
  )
}

/** Patch 对比卡片 */
function PatchCard({ data }: { data: PatchData | null }) {
  if (!data) return null

  const typeLabels: Record<string, string> = {
    'parameter-update': '参数更新',
    'strategy-update': '策略更新',
    'code-update': '代码更新',
    'resource-add': '添加资源',
    'resource-remove': '移除资源',
  }

  return (
    <div style={{}}>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        background: 'rgba(34, 197, 94, 0.15)',
        fontSize: 13,
        fontWeight: 500,
        color: 'var(--color-success)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}>
        <span>📝</span>
        <span>Patch 生成</span>
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-secondary)' }}>
          {typeLabels[data.type] ?? data.type} · 幅度 {(data.editMagnitude * 100).toFixed(0)}%
        </span>
      </div>
      <div style={{ background: 'var(--color-canvas)' }}>
        {data.changes.map((change, i) => (
          <div key={i} style={{
            padding: '0 12px',
            paddingTop: 8,
            paddingBottom: 8,
            fontSize: 13,
            borderTop: i === 0 ? 'none' : '1px solid var(--color-border)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <span style={{
                padding: '2px 6px',
                borderRadius: 6,
                fontSize: 13,
                fontWeight: 500,
                background: change.operation === 'add' ? 'rgba(34, 197, 94, 0.15)' :
                  change.operation === 'delete' ? 'rgba(239, 68, 68, 0.15)' :
                  'var(--color-accent-subtle)',
                color: change.operation === 'add' ? 'var(--color-success)' :
                  change.operation === 'delete' ? 'var(--color-danger)' :
                  'var(--color-accent)',
              }}>
                {change.operation === 'add' ? '新增' : change.operation === 'delete' ? '删除' : '替换'}
              </span>
              <span style={{ color: 'var(--color-text-secondary)', fontFamily: 'var(--font-mono)' }}>{change.path}</span>
            </div>
            <div style={{ display: 'flex', gap: 8, fontSize: 14 }}>
              {change.oldValue !== undefined && (
                <div style={{
                  flex: 1,
                  background: 'rgba(239, 68, 68, 0.15)',
                  border: '1px solid rgba(239, 68, 68, 0.2)',
                  borderRadius: 6,
                  padding: '0 8px',
                  paddingTop: 4,
                  paddingBottom: 4,
                  fontFamily: 'var(--font-mono)',
                  color: 'rgba(239, 68, 68, 0.8)',
                  textDecoration: 'line-through',
                }}>
                  {String(change.oldValue)}
                </div>
              )}
              <div style={{
                flex: 1,
                background: 'rgba(34, 197, 94, 0.05)',
                border: '1px solid rgba(34, 197, 94, 0.2)',
                borderRadius: 6,
                padding: '0 8px',
                paddingTop: 4,
                paddingBottom: 4,
                fontFamily: 'var(--font-mono)',
                color: 'rgba(34, 197, 94, 0.8)',
              }}>
                {String(change.newValue)}
              </div>
            </div>
            <div style={{ color: 'var(--color-text-tertiary)', marginTop: 4 }}>{change.description}</div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 验证结果卡片 */
function ValidationCard({ data }: { data: ValidationResult | null }) {
  if (!data) return null

  return (
    <div style={{}}>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        fontSize: 13,
        fontWeight: 500,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        background: data.passed ? 'rgba(34, 197, 94, 0.15)' : 'rgba(239, 68, 68, 0.15)',
        color: data.passed ? 'var(--color-success)' : 'var(--color-danger)',
      }}>
        <span>{data.passed ? '✅' : '❌'}</span>
        <span>{data.passed ? '验证通过' : '验证未通过'}</span>
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-secondary)' }}>
          分数 {data.score.toFixed(2)}
        </span>
      </div>
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        background: 'var(--color-canvas)',
        fontSize: 13,
        color: 'var(--color-text-secondary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}>
        {data.hasRegression && (
          <div style={{ color: 'var(--color-warning)' }}>⚠️ 检测到回退</div>
        )}
        {data.failureReason && (
          <div style={{ color: 'var(--color-danger)' }}>失败原因：{data.failureReason}</div>
        )}
        {!data.hasRegression && data.passed && (
          <div style={{ color: 'var(--color-success)' }}>无回退，Patch 可以合并</div>
        )}
      </div>
    </div>
  )
}

/** 运行时校验：确认后端返回的 EvidenceBundle 结构完整 */
function validateEvidenceBundle(raw: unknown): EvidenceBundle | null {
  if (!raw || typeof raw !== 'object') return null
  const bundle = raw as Record<string, unknown>
  if (!Array.isArray(bundle.clusters)) return null
  if (typeof bundle.clusterCount !== 'number') return null
  if (typeof bundle.totalSignals !== 'number') return null
  // 校验每个聚类的关键字段
  for (const c of bundle.clusters) {
    if (!c || typeof c !== 'object') return null
    const cluster = c as Record<string, unknown>
    if (typeof cluster.id !== 'string') return null
    if (typeof cluster.pattern !== 'string') return null
    if (typeof cluster.count !== 'number') return null
    if (typeof cluster.avgConfidence !== 'number') return null
    if (typeof cluster.severity !== 'number') return null
    // signals 必须存在且为数组
    if (!Array.isArray(cluster.signals)) return null
  }
  return bundle as unknown as EvidenceBundle
}

/** Self-Harness 聚类分析卡片 — 增强可视化 */
function ClusterAnalysisCard({ data }: { data: EvidenceBundle | null }) {
  const validated = validateEvidenceBundle(data)
  if (!validated || validated.clusterCount === 0) return null

  const [expandedCluster, setExpandedCluster] = useState<string | null>(null)

  const getSeverityColor = (severity: number) => {
    if (severity >= 4) return 'var(--color-danger)'
    if (severity >= 2) return 'var(--color-warning)'
    return 'var(--color-success)'
  }

  const getSeverityLabel = (severity: number) => {
    if (severity >= 4) return '严重'
    if (severity >= 2) return '中等'
    return '轻微'
  }

  const getTypeLabel = (type: FeedbackType): string => {
    const labels: Record<FeedbackType, string> = {
      'repeat-question': '重复提问',
      'repeated-edit': '反复编辑',
      'tool-rejected': '工具拒绝',
      'excessive-retries': '过度重试',
      'context-lost': '上下文丢失',
      'user-interrupted': '用户中断',
      'doom-loop': '死亡循环',
      'task-completed': '任务完成',
      'tool-adopted': '工具采纳',
      'compression-effective': '压缩有效',
      'error-recovered': '错误恢复',
      'output-quality': '输出质量',
      'user-positive': '用户正反馈',
      'user-negative': '用户负反馈',
    }
    return labels[type] ?? type
  }

  // 计算严重度分布（用于柱状图）
  const severityDistribution = [1, 2, 3, 4, 5].map(sev => ({
    severity: sev,
    count: validated.clusters.filter(c => c.severity === sev).length,
    color: getSeverityColor(sev),
  }))
  const maxSeverityCount = Math.max(...severityDistribution.map(d => d.count), 1)

  // 计算每个聚类的信号类型分布
  const getTypeDistribution = (cluster: FailureCluster) => {
    const typeCount = new Map<string, number>()
    for (const signal of cluster.signals) {
      typeCount.set(signal.type, (typeCount.get(signal.type) ?? 0) + 1)
    }
    const total = cluster.signals.length
    return Array.from(typeCount.entries())
      .map(([type, cnt]) => ({ type, count: cnt, pct: cnt / total }))
      .sort((a, b) => b.count - a.count)
  }

  return (
    <div style={{
      border: '1px solid rgba(99, 102, 241, 0.3)',
      borderRadius: 8,
      overflow: 'hidden',
    }}>
      {/* 头部 */}
      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        fontSize: 13,
        fontWeight: 500,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        background: 'rgba(99, 102, 241, 0.15)',
        color: 'var(--color-accent)',
      }}>
        <span>🧩</span>
        <span>失败轨迹聚类（Self-Harness Weakness Mining）</span>
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-secondary)' }}>
          {validated.clusterCount} 个模式 / {validated.totalSignals} 个信号
        </span>
      </div>

      <div style={{
        padding: '0 12px',
        paddingTop: 8,
        paddingBottom: 8,
        background: 'var(--color-canvas)',
        fontSize: 13,
        color: 'var(--color-text-secondary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}>
        {/* 摘要 */}
        <div style={{ lineHeight: 1.625, whiteSpace: 'pre-wrap' }}>{validated.summary}</div>

        {/* 严重度分布柱状图 */}
        {validated.clusters.length > 1 && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginBottom: 6 }}>
              严重度分布
            </div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'flex-end', height: 48 }}>
              {severityDistribution.map(d => (
                <div
                  key={d.severity}
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 2,
                  }}
                >
                  <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>{d.count}</span>
                  <div
                    title={`严重度 ${d.severity}: ${d.count} 个聚类`}
                    style={{
                      width: '100%',
                      maxWidth: 36,
                      height: Math.max(4, (d.count / maxSeverityCount) * 28),
                      borderRadius: 3,
                      background: d.color,
                      transition: 'height 200ms ease',
                    }}
                  />
                  <span style={{ fontSize: 10, color: 'var(--color-text-tertiary)' }}>S{d.severity}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 聚类列表 */}
        {validated.clusters.length > 0 && (
          <div>
            <div style={{ color: 'var(--color-text-secondary)', marginBottom: 4 }}>聚类模式：</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {validated.clusters.map((cluster, index) => {
                const isExpanded = expandedCluster === cluster.id
                const typeDist = getTypeDistribution(cluster)
                const totalSig = cluster.signals.length

                return (
                  <div key={cluster.id} style={{
                    border: '1px solid var(--color-border)',
                    borderRadius: 6,
                    overflow: 'hidden',
                    cursor: 'pointer',
                    transition: 'all 150ms ease',
                  }}>
                    {/* 聚类头部 — 可点击展开 */}
                    <div
                      onClick={() => setExpandedCluster(isExpanded ? null : cluster.id)}
                      style={{
                        padding: '8px 10px',
                        borderLeftWidth: 3,
                        borderLeftStyle: 'solid',
                        borderLeftColor: getSeverityColor(cluster.severity),
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 12,
                        background: 'rgba(0, 0, 0, 0.05)',
                      }}
                    >
                      <span style={{ fontWeight: 500, color: 'var(--color-text)' }}>{index + 1}.</span>

                      {/* 严重度标签 */}
                      <span style={{
                        padding: '1px 6px',
                        borderRadius: 4,
                        fontSize: 11,
                        fontWeight: 500,
                        color: getSeverityColor(cluster.severity),
                        background: `${getSeverityColor(cluster.severity)}15`,
                      }}>
                        {getSeverityLabel(cluster.severity)}
                      </span>

                      {/* 主导类型标签（top-2） */}
                      {typeDist.slice(0, 2).map((t, ti) => (
                        <span
                          key={t.type}
                          style={{
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontSize: 11,
                            background: ti === 0
                              ? 'var(--color-accent-subtle)'
                              : 'rgba(0,0,0,0.08)',
                            color: ti === 0
                              ? 'var(--color-accent)'
                              : 'var(--color-text-tertiary)',
                          }}
                        >
                          {getTypeLabel(t.type as FeedbackType)}
                        </span>
                      ))}

                      {/* 模式描述 */}
                      <span style={{
                        flex: 1,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        color: 'var(--color-text)',
                      }}>
                        {cluster.pattern}
                      </span>

                      {/* 统计信息 */}
                      <span style={{ color: 'var(--color-text-tertiary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                        {totalSig} 个信号 · 置信度 {(cluster.avgConfidence * 100).toFixed(0)}%
                      </span>

                      {/* 展开/收起 */}
                      <span style={{ color: 'var(--color-text-tertiary)', fontSize: 11 }}>
                        {isExpanded ? '▲' : '▼'}
                      </span>
                    </div>

                    {/* 展开详情 */}
                    {isExpanded && (
                      <div style={{
                        padding: '8px 10px 10px 10px',
                        borderTop: '1px solid var(--color-border)',
                        fontSize: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}>
                        {/* 信号类型分布 */}
                        {typeDist.length > 1 && (
                          <div>
                            <div style={{ color: 'var(--color-text-tertiary)', marginBottom: 4 }}>
                              信号类型分布（{totalSig} 个）
                            </div>
                            <div style={{ display: 'flex', gap: 2, height: 16 }}>
                              {typeDist.map(t => (
                                <div
                                  key={t.type}
                                  title={`${getTypeLabel(t.type as FeedbackType)}: ${t.count} 个`}
                                  style={{
                                    flex: t.pct,
                                    borderRadius: 3,
                                    background: t.type === cluster.dominantType
                                      ? getSeverityColor(cluster.severity)
                                      : 'var(--color-border)',
                                    minWidth: 4,
                                  }}
                                />
                              ))}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', marginTop: 4 }}>
                              {typeDist.map(t => (
                                <span key={t.type} style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                                  <span style={{
                                    display: 'inline-block',
                                    width: 8,
                                    height: 8,
                                    borderRadius: 2,
                                    marginRight: 4,
                                    background: t.type === cluster.dominantType
                                      ? getSeverityColor(cluster.severity)
                                      : 'var(--color-border)',
                                  }} />
                                  {getTypeLabel(t.type as FeedbackType)}: {t.count}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* 信号详情列表 — 按置信度降序排列 */}
                        <div>
                          <div style={{ color: 'var(--color-text-tertiary)', marginBottom: 4 }}>
                            信号详情（高置信度优先）
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {[...cluster.signals]
                              .sort((a, b) => b.confidence - a.confidence)
                              .slice(0, 8)
                              .map((sig, si) => (
                              <div
                                key={si}
                                style={{
                                  padding: '4px 6px',
                                  borderRadius: 4,
                                  background: 'rgba(0, 0, 0, 0.08)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  fontSize: 11,
                                }}
                              >
                                {/* 置信度指示条 */}
                                <div
                                  title={`置信度 ${(sig.confidence * 100).toFixed(0)}%`}
                                  style={{
                                    width: 3,
                                    height: 24,
                                    borderRadius: 2,
                                    background: sig.confidence >= 0.8
                                      ? 'var(--color-danger)'
                                      : sig.confidence >= 0.5
                                        ? 'var(--color-warning)'
                                        : 'var(--color-success)',
                                    opacity: 0.5 + sig.confidence * 0.5,
                                    flexShrink: 0,
                                  }}
                                />
                                <span style={{
                                  padding: '1px 4px',
                                  borderRadius: 3,
                                  fontSize: 10,
                                  background: 'var(--color-accent-subtle)',
                                  color: 'var(--color-accent)',
                                  flexShrink: 0,
                                }}>
                                  {getTypeLabel(sig.type)}
                                </span>
                                <span style={{
                                  color: 'var(--color-text-tertiary)',
                                  flexShrink: 0,
                                  fontSize: 10,
                                }}>
                                  {(sig.confidence * 100).toFixed(0)}%
                                </span>
                                {sig.context.evidence && (
                                  <span style={{
                                    color: 'var(--color-text-tertiary)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}>
                                    {sig.context.evidence.slice(0, 60)}
                                  </span>
                                )}
                                <span style={{
                                  color: 'var(--color-text-tertiary)',
                                  fontSize: 10,
                                  marginLeft: 'auto',
                                  flexShrink: 0,
                                }}>
                                  {sig.source === 'explicit' ? '显式' : '隐式'}
                                </span>
                              </div>
                            ))}
                            {cluster.signals.length > 8 && (
                              <div style={{
                                textAlign: 'center',
                                color: 'var(--color-text-tertiary)',
                                fontSize: 11,
                                padding: 4,
                              }}>
                                ...还有 {cluster.signals.length - 8} 个信号
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** 版本时间线 */
function VersionTimeline({ versions }: { versions: VersionHistoryItem[] }) {
  if (!Array.isArray(versions) || versions.length === 0) {
    return (
      <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)', fontSize: 13, padding: '16px 0' }}>
        暂无版本历史
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {versions.map((v, i) => {
        const isActive = v.status === 'active'
        const isSuperseded = v.status === 'superseded'
        const isLast = i === versions.length - 1

        return (
          <div key={v.version} style={{ display: 'flex', gap: 12 }}>
            {/* 时间线轴 */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <div style={{
                width: 12,
                height: 12,
                borderRadius: 6,
                borderWidth: 2,
                borderStyle: 'solid',
                background: isActive ? 'var(--color-success)' :
                  isSuperseded ? 'var(--color-border)' :
                  'var(--color-danger)',
                borderColor: isActive ? 'var(--color-success)' :
                  isSuperseded ? 'var(--color-accent)' :
                  'var(--color-danger)',
              }} />
              {!isLast && (
                <div style={{ width: 2, flex: 1, background: 'var(--color-border)' }} />
              )}
            </div>

            {/* 版本信息 */}
            <div style={{ flex: 1, paddingBottom: isLast ? 0 : 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text)' }}>v{v.version}</span>
                <span style={{
                  fontSize: 13,
                  padding: '2px 6px',
                  borderRadius: 6,
                  background: isActive ? 'rgba(34, 197, 94, 0.15)' :
                    isSuperseded ? 'var(--color-accent-subtle)' :
                    'rgba(239, 68, 68, 0.15)',
                  color: isActive ? 'var(--color-success)' :
                    isSuperseded ? 'var(--color-accent)' :
                    'var(--color-danger)',
                }}>
                  {isActive ? '活跃' : isSuperseded ? '已替换' : '已拒绝'}
                </span>
                <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>
                  成功率 {(v.metrics.successRate * 100).toFixed(0)}%
                </span>
              </div>
              {v.evolutionTrigger && (
                <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 2, lineHeight: 1.625 }}>
                  {v.evolutionTrigger.diagnosisProblem}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ===== 进化检查子组件 =====

/** 反馈类型标签映射 */
const FEEDBACK_TYPE_LABELS: Record<string, string> = {
  'repeat-question': '重复提问',
  'repeated-edit': '反复编辑',
  'tool-rejected': '工具拒绝',
  'excessive-retries': '过度重试',
  'context-lost': '上下文丢失',
  'user-interrupted': '用户中断',
  'doom-loop': '死亡循环',
  'task-completed': '任务完成',
  'tool-adopted': '工具采纳',
  'compression-effective': '压缩有效',
  'error-recovered': '错误恢复',
  'output-quality': '输出质量',
  'user-positive': '用户正反馈',
  'user-negative': '用户负反馈',
}

/** 单个技能的进化就绪状态行 */
function SkillReadinessItem({ skill, onSelect }: {
  skill: SkillEvolutionReadiness
  onSelect: (skillId: string) => void
}) {
  const [hovered, setHovered] = useState(false)

  return (
    <div
      onClick={() => skill.canEvolve && onSelect(skill.skillId)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        padding: '8px 12px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 13,
        cursor: skill.canEvolve ? 'pointer' : 'default',
        background: hovered && skill.canEvolve
          ? 'var(--color-hover)'
          : skill.canEvolve
            ? 'rgba(34, 197, 94, 0.05)'
            : 'transparent',
        borderLeftWidth: 3,
        borderLeftStyle: 'solid',
        borderLeftColor: skill.canEvolve ? 'var(--color-success)' : 'var(--color-border)',
        transition: 'all 150ms ease',
      }}
    >
      {/* 状态图标 */}
      <span style={{ flexShrink: 0 }}>
        {skill.canEvolve ? '✅' : '❌'}
      </span>

      {/* 技能名称 */}
      <span style={{
        fontWeight: 500,
        color: skill.canEvolve ? 'var(--color-text)' : 'var(--color-text-tertiary)',
        minWidth: 80,
      }}>
        {skill.skillId}
      </span>

      {/* 信号统计 */}
      <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
        <span style={{ color: 'var(--color-success)' }}>+{skill.positiveSignalCount}</span>
        {' / '}
        <span style={{ color: 'var(--color-danger)' }}>-{skill.negativeSignalCount}</span>
      </span>

      {/* 主要反馈类型 */}
      {skill.dominantSignalTypes.slice(0, 2).map((dt) => (
        <span
          key={dt.type}
          style={{
            padding: '1px 6px',
            borderRadius: 3,
            fontSize: 11,
            background: 'var(--color-accent-subtle)',
            color: 'var(--color-accent)',
          }}
        >
          {FEEDBACK_TYPE_LABELS[dt.type] ?? dt.type} {dt.count}
        </span>
      ))}

      {/* 置信度 */}
      {skill.effectiveSignalCount > 0 && (
        <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
          置信度 {(skill.avgConfidence * 100).toFixed(0)}%
        </span>
      )}

      {/* 不可进化原因 */}
      {!skill.canEvolve && skill.reason && (
        <span style={{
          fontSize: 11,
          color: 'var(--color-text-tertiary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          marginLeft: 'auto',
        }}>
          {skill.reason}
        </span>
      )}

      {/* 可进化提示 */}
      {skill.canEvolve && (
        <span style={{
          fontSize: 11,
          color: 'var(--color-accent)',
          marginLeft: 'auto',
        }}>
          点击选择 →
        </span>
      )}
    </div>
  )
}

// ===== 进化阶段指示器 =====

const EVOLVE_STAGES: Array<{ key: EvolveStage; label: string; icon: string }> = [
  { key: 'attribution', label: '归因', icon: '🎯' },
  { key: 'diagnosis', label: '诊断', icon: '🔍' },
  { key: 'patch', label: 'Patch', icon: '📝' },
  { key: 'validation', label: '验证', icon: '✅' },
  { key: 'done', label: '完成', icon: '🎉' },
]

function StageIndicator({ currentStage, progress }: { currentStage: EvolveStage; progress: number }) {
  const currentIdx = EVOLVE_STAGES.findIndex((s) => s.key === currentStage)

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {EVOLVE_STAGES.map((stage, i) => {
        const isActive = stage.key === currentStage
        const isCompleted = i < currentIdx
        const isPending = i > currentIdx

        return (
          <div key={stage.key} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              borderRadius: 6,
              fontSize: 13,
              fontWeight: 500,
              transition: 'all 150ms ease',
              background: isActive ? 'var(--color-accent-subtle)' :
                isCompleted ? 'rgba(34, 197, 94, 0.15)' :
                'var(--color-canvas)',
              color: isActive ? 'var(--color-accent)' :
                isCompleted ? 'var(--color-success)' :
                'var(--color-text-tertiary)',
            }}>
              <span>{isCompleted ? '✓' : stage.icon}</span>
              <span>{stage.label}</span>
            </div>
            {i < EVOLVE_STAGES.length - 1 && (
              <div style={{
                width: 16,
                height: 2,
                background: i < currentIdx ? 'var(--color-success)' : 'var(--color-border)',
              }} />
            )}
          </div>
        )
      })}
      {/* 进度条 */}
      <div style={{ flex: 1, height: 4, background: 'var(--color-canvas)', borderRadius: 6, overflow: 'hidden', marginLeft: 8 }}>
        <div
          style={{
            height: '100%',
            background: 'var(--color-accent)',
            borderRadius: 6,
            transition: 'all 150ms ease',
            width: `${progress}%`,
          }}
        />
      </div>
    </div>
  )
}

// ===== 主组件 =====

export function EvolutionPanel() {
  // 全局状态（来自 Zustand store，组件卸载后不丢失）
  const selectedSkillId = useEvolutionStore((s) => s.selectedSkillId)
  const setSelectedSkillId = useEvolutionStore((s) => s.setSelectedSkillId)
  const skillList = useEvolutionStore((s) => s.skillList)
  const setSkillList = useEvolutionStore((s) => s.setSkillList)
  const evolveStage = useEvolutionStore((s) => s.evolveStage)
  const setEvolveStage = useEvolutionStore((s) => s.setEvolveStage)
  const progress = useEvolutionStore((s) => s.progress)
  const setProgress = useEvolutionStore((s) => s.setProgress)
  const attribution = useEvolutionStore((s) => s.attribution)
  const setAttribution = useEvolutionStore((s) => s.setAttribution)
  const diagnosis = useEvolutionStore((s) => s.diagnosis)
  const setDiagnosis = useEvolutionStore((s) => s.setDiagnosis)
  const patch = useEvolutionStore((s) => s.patch)
  const setPatch = useEvolutionStore((s) => s.setPatch)
  const validation = useEvolutionStore((s) => s.validation)
  const setValidation = useEvolutionStore((s) => s.setValidation)
  const versionHistory = useEvolutionStore((s) => s.versionHistory)
  const setVersionHistory = useEvolutionStore((s) => s.setVersionHistory)
  const isRunning = useEvolutionStore((s) => s.isRunning)
  const setIsRunning = useEvolutionStore((s) => s.setIsRunning)
  const error = useEvolutionStore((s) => s.error)
  const setError = useEvolutionStore((s) => s.setError)
  const originalContent = useEvolutionStore((s) => s.originalContent)
  const setOriginalContent = useEvolutionStore((s) => s.setOriginalContent)
  const evolvedContent = useEvolutionStore((s) => s.evolvedContent)
  const setEvolvedContent = useEvolutionStore((s) => s.setEvolvedContent)
  const evidenceBundle = useEvolutionStore((s) => s.evidenceBundle)
  const setEvidenceBundle = useEvolutionStore((s) => s.setEvidenceBundle)
  const resetEvolution = useEvolutionStore((s) => s.resetEvolution)
  const evolutionCheckResult = useEvolutionStore((s) => s.evolutionCheckResult)
  const isCheckingEvolution = useEvolutionStore((s) => s.isCheckingEvolution)
  const setEvolutionCheckResult = useEvolutionStore((s) => s.setEvolutionCheckResult)
  const setIsCheckingEvolution = useEvolutionStore((s) => s.setIsCheckingEvolution)

  // 本地 UI 状态
  const [showSkillSelector, setShowSkillSelector] = useState(false)
  const [showDiffModal, setShowDiffModal] = useState(false)
  /** 跟踪 ERROR 事件是否已设置错误（避免 DONE 事件覆盖） */
  const errorSetByErrorHandler = useRef(false)

  // hover 状态
  const [selectorHovered, setSelectorHovered] = useState(false)
  const [skillItemHovered, setSkillItemHovered] = useState<string | null>(null)
  const [evolveBtnHovered, setEvolveBtnHovered] = useState(false)
  const [evolveBtnActive, setEvolveBtnActive] = useState(false)
  const [checkBtnHovered, setCheckBtnHovered] = useState(false)
  const [helpHovered, setHelpHovered] = useState(false)

  // 加载 Skill 列表
  useEffect(() => {
    fetchSkillList()
  }, [])

  // 注册 WebSocket 事件监听
  useEffect(() => {
    // P3-43: 事件序列号 — 确保乱序到达的事件按正确顺序处理
    let eventSequence = 0
    const pendingEvents: Array<{ seq: number; handler: () => void }> = []
    let processedSeq = 0

    /** 按序列号顺序执行事件处理器 */
    const processOrdered = (seq: number, handler: () => void) => {
      if (seq <= processedSeq) return // 已处理过的更旧事件，忽略
      pendingEvents.push({ seq, handler })
      pendingEvents.sort((a, b) => a.seq - b.seq)
      // 按序执行所有可执行的事件
      while (pendingEvents.length > 0 && pendingEvents[0]!.seq <= processedSeq + 1) {
        const next = pendingEvents.shift()!
        next.handler()
        processedSeq = next.seq
      }
    }

    const unsubs = [
      wsClient.on(EvolveEvents.START, (data) => {
        const d = data as { skillId: string; mode: string; seq?: number }
        const seq = d.seq ?? ++eventSequence
        processOrdered(seq, () => {
          if (d.skillId === selectedSkillId) {
            resetEvolution()
            setIsRunning(true)
            setEvolveStage('attribution')
            setProgress(5)
            errorSetByErrorHandler.current = false
            processedSeq = 0
            eventSequence = 0
          }
        })
      }),
      wsClient.on(EvolveEvents.ATTRIBUTION, (data) => {
        const d = data as AttributionResult & { seq?: number }
        const seq = ((d as unknown) as Record<string, unknown>).seq as number | undefined ?? ++eventSequence
        processOrdered(seq, () => {
          setAttribution(d)
          setEvolveStage('diagnosis')
          setProgress(25)
        })
      }),
      wsClient.on(EvolveEvents.DIAGNOSIS, (data) => {
        const d = data as DiagnosisResult & { seq?: number }
        const seq = ((d as unknown) as Record<string, unknown>).seq as number | undefined ?? ++eventSequence
        processOrdered(seq, () => {
          setDiagnosis(d)
          setEvolveStage('patch')
          setProgress(50)
        })
      }),
      wsClient.on(EvolveEvents.PATCH, (data) => {
        const d = data as PatchData & { seq?: number }
        const seq = ((d as unknown) as Record<string, unknown>).seq as number | undefined ?? ++eventSequence
        processOrdered(seq, () => {
          setPatch(d)
          setEvolveStage('validation')
          setProgress(75)
          // 存储完整内容供全文对比使用
          if (d.fullOriginalContent !== undefined) {
            setOriginalContent(d.fullOriginalContent)
          }
          if (d.fullEvolvedContent !== undefined) {
            setEvolvedContent(d.fullEvolvedContent)
          }
        })
      }),
      wsClient.on(EvolveEvents.VALIDATION, (data) => {
        const d = data as ValidationResult & { seq?: number }
        const seq = (d as unknown as Record<string, unknown>).seq as number | undefined ?? ++eventSequence
        processOrdered(seq, () => {
          setValidation(d)
          setProgress(90)
        })
      }),
      wsClient.on(EvolveEvents.DONE, (data) => {
        const d = data as {
          skillId: string
          evolved: boolean
          newVersion?: number
          skipReason?: string
          errors?: Array<{ stage: string; error: string }>
          hasAttributions?: boolean
          hasDiagnoses?: boolean
          hasPatches?: boolean
          hasValidations?: boolean
          evidenceBundle?: EvidenceBundle | null
          seq?: number
        }
        const seq = d.seq ?? ++eventSequence
        processOrdered(seq, () => {
          setEvolveStage('done')
          setProgress(100)
          setIsRunning(false)

          if (d.evidenceBundle !== undefined) {
            setEvidenceBundle(d.evidenceBundle)
          }

          // 如果没有进化成功且没有归因/诊断/Patch/验证结果，显示原因
          if (!d.evolved && !d.hasAttributions && !d.hasDiagnoses && !d.hasPatches) {
            // 不覆盖 ERROR 事件已设置的更有意义的错误信息（使用 ref 避免 stale state）
            if (!errorSetByErrorHandler.current) {
              const reason = d.skipReason || d.errors?.map(e => e.error).join('; ') || '未知原因'
              setError(`进化未产生变更：${reason}`)
            }
          }

          // 刷新版本历史
          if (d.skillId) {
            fetchVersionHistory(d.skillId)
          }
        })
      }),
      wsClient.on('evolve:error', (data) => {
        const d = data as { skillId: string; stage: string; error: string }
        // 错误事件立即处理，不排队
        setError(d.error)
        errorSetByErrorHandler.current = true
        setIsRunning(false)
        setEvolveStage('idle')
      }),
    ]

    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [selectedSkillId])

  // 加载 Skill 列表
  const fetchSkillList = useCallback(async () => {
    try {
      const res = await fetch('/api/skills')
      if (res.ok) {
        const data = await res.json()
        setSkillList(data)
        if (!selectedSkillId && data.length > 0) {
          setSelectedSkillId(data[0].id)
          fetchVersionHistory(data[0].id)
        }
      }
    } catch {
      // 后端不可用，保持空列表
      console.warn('Skill 列表加载失败，后端不可用')
      setSkillList([])
    }
  }, [])

  // 加载版本历史
  const fetchVersionHistory = useCallback(async (skillId: string) => {
    try {
      const res = await fetch(`/api/skills/${skillId}/versions`)
      if (res.ok) {
        const data = await res.json()
        setVersionHistory(Array.isArray(data.versions) ? data.versions : [])
      }
    } catch {
      // 后端不可用，保持空列表
      console.warn('版本历史加载失败，后端不可用')
      setVersionHistory([])
    }
  }, [])

  // 触发进化
  const handleEvolve = useCallback(() => {
    if (!selectedSkillId || isRunning) return

    // 通过 WebSocket 触发进化
    wsClient.send(EvolveEvents.START, { skillId: selectedSkillId })

    // 同时通过 REST API 触发（确保后端收到）
    fetch(`/api/evolve/${selectedSkillId}`, { method: 'POST' }).catch(() => {
      // 后端不可用，不降级到模拟
      console.warn('进化触发失败，后端不可用')
    })
  }, [selectedSkillId, isRunning])

  // 检查可进化技能
  const handleCheckEvolution = useCallback(async () => {
    if (isCheckingEvolution) return
    setIsCheckingEvolution(true)
    try {
      const res = await fetch('/api/evolve/check', { method: 'POST' })
      if (res.ok) {
        const data = await res.json()
        setEvolutionCheckResult(data)
      } else {
        setError('进化检查失败：后端返回错误')
      }
    } catch {
      setError('进化检查失败：后端不可用')
    } finally {
      setIsCheckingEvolution(false)
    }
  }, [isCheckingEvolution, setIsCheckingEvolution, setEvolutionCheckResult, setError])

  // 选择 Skill
  const handleSelectSkill = useCallback((skillId: string) => {
    resetEvolution()
    setSelectedSkillId(skillId)
    setShowSkillSelector(false)
    fetchVersionHistory(skillId)
  }, [fetchVersionHistory, resetEvolution, setSelectedSkillId])

  // 还原到原始版本
  const handleRestore = useCallback(async () => {
    if (!selectedSkillId || !originalContent) return

    try {
      const res = await fetch(`/api/skills/${selectedSkillId}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: originalContent }),
      })

      if (res.ok) {
        setError(null)
        // 刷新版本历史
        fetchVersionHistory(selectedSkillId)
      } else {
        setError('版本还原失败：后端返回错误')
      }
    } catch {
      setError('版本还原失败：后端不可用')
    }
  }, [selectedSkillId, originalContent, fetchVersionHistory, setError])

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
        <span style={{ color: 'var(--color-text)' }}>进化</span>
        <span style={{ color: 'var(--color-text-tertiary)' }}>Evolution</span>
        {/* 帮助图标按钮 + Tooltip */}
        <div
          onMouseEnter={() => setHelpHovered(true)}
          onMouseLeave={() => setHelpHovered(false)}
          style={{ position: 'relative', marginLeft: 'auto' }}
        >
          <button
            style={{
              width: 16,
              height: 16,
              borderRadius: 8,
              border: `1px solid ${helpHovered ? 'var(--color-accent)' : 'var(--color-border)'}`,
              background: helpHovered ? 'var(--color-hover)' : 'var(--color-canvas)',
              color: 'var(--color-text-secondary)',
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0,
              lineHeight: 1,
              transition: 'all 150ms ease',
            }}
          >
            ?
          </button>
          {helpHovered && (
            <div style={{
              position: 'absolute',
              top: '100%',
              right: 0,
              marginTop: 8,
              width: 360,
              background: 'var(--color-panel)',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.5)',
              zIndex: 20,
              padding: 12,
              fontSize: 13,
              lineHeight: 1.6,
              color: 'var(--color-text-secondary)',
            }}>
              <div style={{ fontWeight: 600, color: 'var(--color-text)', marginBottom: 8 }}>
                进化反馈信号说明
              </div>

              {/* 第一部分：哪些反馈信号能触发进化 */}
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 500, color: 'var(--color-text)', marginBottom: 4 }}>
                  1. 哪些反馈信号能触发进化？
                </div>
                <div style={{ marginBottom: 4 }}>
                  进化需要负反馈信号。系统从执行日志中自动检测以下信号：
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 4 }}>
                  <div>🔴 重复提问 — 用户二次提出相同问题（→ compression, system-prompt）</div>
                  <div>🔴 反复编辑 — 同一文件被编辑4次以上（→ tool-execution）</div>
                  <div>🔴 工具拒绝 — 工具调用被权限系统拒绝（→ permission）</div>
                  <div>🔴 过度重试 — 连续重试超过阈值（→ error-recovery）</div>
                  <div>🔴 上下文丢失 — LLM 表示无法回忆之前的内容（→ compression）</div>
                  <div>🔴 用户中断 — 用户在任务执行中中断（→ system-prompt）</div>
                  <div>🔴 死亡循环 — 连续4次以上相同的工具调用（→ tool-execution）</div>
                  <div>🔴 输出质量 — 输出质量评分低于阈值</div>
                  <div>🔴 用户负反馈 — 用户主动给出负面评价</div>
                </div>
                <div style={{ marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                  正反馈信号（任务完成、工具采纳等）不会触发进化，但会覆盖低置信度的负反馈。
                </div>
              </div>

              {/* 第二部分：反馈信号存储在哪里 */}
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 500, color: 'var(--color-text)', marginBottom: 4 }}>
                  2. 反馈信号存储在哪里？
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 4 }}>
                  <div>• 执行日志：<code style={{ fontFamily: 'var(--font-mono)', fontSize: 12, background: 'var(--color-canvas)', padding: '1px 4px', borderRadius: 3 }}>~/.evo-forge/history/*.jsonl</code></div>
                  <div>• 执行日志存储：<code style={{ fontFamily: 'var(--font-mono)', fontSize: 12, background: 'var(--color-canvas)', padding: '1px 4px', borderRadius: 3 }}>~/.evo-forge/data/execution-log.jsonl</code></div>
                  <div>• 反馈信号从执行事件中实时提取，不单独持久化</div>
                </div>
              </div>

              {/* 第三部分：如何产生更多反馈信号 */}
              <div>
                <div style={{ fontWeight: 500, color: 'var(--color-text)', marginBottom: 4 }}>
                  3. 如何产生更多反馈信号？
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 4 }}>
                  <div>• 多运行 Agent 任务，产生更多执行数据</div>
                  <div>• 在聊天中对回复给出👍/👎反馈（显式反馈）</div>
                  <div>• 如果总是"正反馈覆盖负反馈"，说明当前 Skill 表现良好，无需进化</div>
                </div>
              </div>

              {/* 第四部分：信号是如何收集的 */}
              <div style={{ marginTop: 12 }}>
                <div style={{ fontWeight: 500, color: 'var(--color-text)', marginBottom: 4 }}>
                  4. 信号是如何收集的？
                </div>
                <div style={{ marginBottom: 4 }}>
                  系统从三个来源合并反馈信号：
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 4 }}>
                  <div>• 活跃会话 — 当前正在运行的 Agent 任务（实时）</div>
                  <div>• 推模式缓存 — 任务结束时的执行事件（内存缓存）</div>
                  <div>• 历史日志 — <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12, background: 'var(--color-canvas)', padding: '1px 4px', borderRadius: 3 }}>~/.evo-forge/history/*.jsonl</code>（按信号密度选取 Top 20 文件）</div>
                </div>
                <div style={{ marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                  注意：历史日志只加载信号密度最高的 20 个会话文件，分散在低密度文件中的信号可能被遗漏。
                </div>
              </div>
            </div>
          )}
        </div>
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
              border: selectorHovered ? '1px solid var(--color-accent)' : '1px solid var(--color-border)',
              fontSize: 14,
              color: 'var(--color-text)',
              transition: 'all 150ms ease',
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
            <span style={{ color: 'var(--color-text-tertiary)', fontSize: 13 }}>
              {skillList.find((s) => s.id === selectedSkillId)?.version != null && `v${skillList.find((s) => s.id === selectedSkillId)?.version}`}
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
              border: '1px solid var(--color-border)',
              borderRadius: 6,
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.5)',
              zIndex: 10,
              maxHeight: 192,
              overflowY: 'auto',
            }}>
              {skillList.map((skill) => (
                <button
                  key={skill.id}
                  onClick={() => handleSelectSkill(skill.id)}
                  onMouseEnter={() => setSkillItemHovered(skill.id)}
                  onMouseLeave={() => setSkillItemHovered(null)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 12px',
                    fontSize: 13,
                    textAlign: 'left',
                    transition: 'all 150ms ease',
                    cursor: 'pointer',
                    background: skill.id === selectedSkillId
                      ? 'var(--color-accent-subtle)'
                      : skillItemHovered === skill.id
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

      {/* 进化检查按钮 */}
      <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
        <button
          onClick={handleCheckEvolution}
          disabled={isCheckingEvolution}
          onMouseEnter={() => setCheckBtnHovered(true)}
          onMouseLeave={() => setCheckBtnHovered(false)}
          style={{
            width: '100%',
            padding: '6px 12px',
            borderRadius: 6,
            fontSize: 13,
            border: checkBtnHovered ? '1px solid var(--color-accent)' : '1px solid var(--color-border)',
            background: checkBtnHovered ? 'var(--color-accent-subtle)' : 'var(--color-canvas)',
            color: checkBtnHovered ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            cursor: isCheckingEvolution ? 'wait' : 'pointer',
            transition: 'all 150ms ease',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
          }}
        >
          {isCheckingEvolution ? '🔍 检查中...' : '🔍 检查可进化技能'}
        </button>
      </div>

      {/* 进化阶段指示器 */}
      {(isRunning || evolveStage !== 'idle') && (
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)' }}>
          <StageIndicator currentStage={evolveStage} progress={progress} />
        </div>
      )}

      {/* 进化结果摘要 */}
      {evolveStage === 'done' && !isRunning && (
        <div style={{
          padding: '10px 12px',
          background: attribution || diagnosis || patch || validation
            ? 'rgba(34, 197, 94, 0.12)'
            : 'rgba(245, 158, 11, 0.12)',
          border: attribution || diagnosis || patch || validation
            ? '1px solid rgba(34, 197, 94, 0.3)'
            : '1px solid rgba(245, 158, 11, 0.3)',
          borderRadius: 6,
          fontSize: 13,
          color: attribution || diagnosis || patch || validation
            ? 'var(--color-success)'
            : 'var(--color-warning)',
          lineHeight: 1.5,
        }}>
          {attribution || diagnosis || patch || validation ? (
            <div>
              ✅ 进化完成
              {attribution && <span style={{ marginLeft: 8 }}>归因 ✓</span>}
              {diagnosis && <span style={{ marginLeft: 8 }}>诊断 ✓</span>}
              {patch && <span style={{ marginLeft: 8 }}>Patch ✓</span>}
              {validation && <span style={{ marginLeft: 8 }}>验证 ✓</span>}
            </div>
          ) : (
            <div>
              ⚠️ 进化未产生变更
              {error ? <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 4 }}>{error}</div> : null}
            </div>
          )}
        </div>
      )}

      {/* 主内容区 */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        padding: '12px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}>
        {/* 错误提示 */}
        {error && (
          <div style={{
            padding: '10px 12px',
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            borderRadius: 6,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            fontSize: 13,
            color: 'var(--color-danger)',
            lineHeight: 1.5,
          }}>
            <span style={{ flexShrink: 0, marginTop: 1 }}>❌</span>
            <div>
              <div style={{ fontWeight: 500 }}>进化失败</div>
              <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 2 }}>
                {error}
              </div>
            </div>
          </div>
        )}

        {/* 进化检查结果 */}
        {evolutionCheckResult && (
          <div style={{
            border: '1px solid var(--color-border)',
            borderRadius: 8,
            overflow: 'hidden',
          }}>
            {/* 摘要头部 */}
            <div style={{
              padding: '8px 12px',
              background: evolutionCheckResult.evolvableCount > 0
                ? 'rgba(34, 197, 94, 0.15)'
                : 'rgba(245, 158, 11, 0.15)',
              fontSize: 13,
              fontWeight: 500,
              color: evolutionCheckResult.evolvableCount > 0
                ? 'var(--color-success)'
                : 'var(--color-warning)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}>
              <span>{evolutionCheckResult.evolvableCount > 0 ? '✅' : '⚠️'}</span>
              <span>发现 {evolutionCheckResult.evolvableCount}/{evolutionCheckResult.totalSkills} 个技能可进化</span>
            </div>

            {/* 信号汇总行 */}
            {(() => {
              const totalRawSignals = evolutionCheckResult.skills.reduce((sum, s) => sum + s.rawSignalCount, 0)
              const totalEffectiveSignals = evolutionCheckResult.skills.reduce((sum, s) => sum + s.effectiveSignalCount, 0)
              const totalPositiveSignals = evolutionCheckResult.skills.reduce((sum, s) => sum + s.positiveSignalCount, 0)
              const totalNegativeSignals = evolutionCheckResult.skills.reduce((sum, s) => sum + s.negativeSignalCount, 0)
              const totalEvents = evolutionCheckResult.skills.reduce((sum, s) => sum + s.totalEvents, 0)
              return (
                <div style={{
                  padding: '6px 12px',
                  background: 'var(--color-canvas)',
                  fontSize: 12,
                  color: 'var(--color-text-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  borderBottom: '1px solid var(--color-border)',
                }}>
                  <span>📊 信号汇总</span>
                  <span style={{ color: 'var(--color-danger)' }}>负反馈 {totalNegativeSignals}</span>
                  <span style={{ color: 'var(--color-success)' }}>正反馈 {totalPositiveSignals}</span>
                  <span>有效信号 {totalEffectiveSignals}</span>
                  <span style={{ color: 'var(--color-text-tertiary)' }}>原始 {totalRawSignals}</span>
                  <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>执行事件 {totalEvents}</span>
                </div>
              )
            })()}

            {/* 技能列表 */}
            <div style={{ padding: '4px 0' }}>
              {evolutionCheckResult.skills.map((skill) => (
                <SkillReadinessItem
                  key={skill.skillId}
                  skill={skill}
                  onSelect={(skillId) => {
                    setSelectedSkillId(skillId)
                    fetchVersionHistory(skillId)
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {/* Self-Harness 聚类分析结果 */}
        <ClusterAnalysisCard data={evidenceBundle} />

        {/* 归因结果 */}
        <AttributionCard data={attribution} />

        {/* 诊断结果 */}
        <DiagnosisCard data={diagnosis} />

        {/* Patch 对比 */}
        <PatchCard data={patch} />

        {/* Patch 操作区：查看全文对比 + 还原版本 */}
        {patch && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 12px',
            background: 'var(--color-canvas)',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
          }}>
            <button
              onClick={() => setShowDiffModal(true)}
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
                transition: 'all 150ms ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--color-hover)'
                e.currentTarget.style.borderColor = 'var(--color-accent)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'var(--color-canvas)'
                e.currentTarget.style.borderColor = 'var(--color-border)'
              }}
            >
              📝 查看全文对比
            </button>
            {originalContent && evolveStage === 'done' && !isRunning && (
              <button
                onClick={handleRestore}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  fontSize: 12,
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                  cursor: 'pointer',
                  background: 'rgba(239, 68, 68, 0.08)',
                  color: 'var(--color-danger)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  transition: 'all 150ms ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'rgba(239, 68, 68, 0.15)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'rgba(239, 68, 68, 0.08)'
                }}
              >
                ↩️ 还原到原始版本
              </button>
            )}
          </div>
        )}

        {/* 验证结果 */}
        <ValidationCard data={validation} />

        {/* 版本时间线 */}
        <div style={{}}>
          <div style={{
            padding: '8px 12px',
            background: 'rgba(30, 30, 30, 0.5)',
            fontSize: 13,
            fontWeight: 500,
            color: 'var(--color-text-secondary)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}>
            <span>📊</span>
            <span>版本时间线</span>
            <span style={{ marginLeft: 'auto', color: 'var(--color-text-tertiary)' }}>{versionHistory.length} 个版本</span>
          </div>
          <div style={{ padding: '12px 12px', background: 'var(--color-canvas)' }}>
            <VersionTimeline versions={versionHistory} />
          </div>
        </div>

        {/* 空状态 */}
        {!attribution && !diagnosis && !patch && !validation && !error && evolveStage === 'idle' && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160 }}>
            <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
              <div style={{ fontSize: 24, marginBottom: 8 }}>🧬</div>
              <div style={{ fontSize: 14 }}>选择一个 Skill 并点击进化</div>
              <div style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-tertiary)' }}>
                进化将自动执行归因→诊断→Patch→验证
              </div>

            </div>
          </div>
        )}
      </div>

      {/* 底部操作栏 */}
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--color-border)' }}>
        <button
          onClick={handleEvolve}
          disabled={!selectedSkillId || isRunning}
          onMouseEnter={() => setEvolveBtnHovered(true)}
          onMouseLeave={() => { setEvolveBtnHovered(false); setEvolveBtnActive(false) }}
          onMouseDown={() => setEvolveBtnActive(true)}
          onMouseUp={() => setEvolveBtnActive(false)}
          style={{
            width: '100%',
            paddingTop: 12,
            paddingBottom: 12,
            borderRadius: 6,
            fontSize: 14,
            fontWeight: 500,
            transition: 'all 150ms ease',
            cursor: isRunning ? 'not-allowed' : 'pointer',
            border: 'none',
            background: isRunning
              ? 'var(--color-surface)'
              : evolveBtnActive
                ? 'var(--color-accent-hover)'
                : evolveBtnHovered
                  ? 'var(--color-accent-hover)'
                  : 'var(--color-accent)',
            color: isRunning ? 'var(--color-text-tertiary)' : 'var(--color-text-on-accent)',
            filter: !isRunning && evolveBtnActive ? 'brightness(0.9)' : 'none',
          }}
        >
          {isRunning ? '进化中...' : '开始进化'}
        </button>
      </div>

      {/* 全文对比弹窗 */}
      <DiffModal
        open={showDiffModal}
        onClose={() => setShowDiffModal(false)}
        contentA={originalContent || (patch?.changes[0]?.oldValue ? String(patch.changes[0].oldValue) : '')}
        contentB={evolvedContent || (patch?.changes[0]?.newValue ? String(patch.changes[0].newValue) : '')}
        title="进化前后对比"
        labelA="原始版本"
        labelB="进化版本"
      />
    </div>
  )
}

