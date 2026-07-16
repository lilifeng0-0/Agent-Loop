/**
 * FailureClusterer — 失败轨迹聚类器 (Weakness Mining)
 *
 * 从 Self-Harness 论文 (arXiv:2606.09498) 借鉴的核心思想：
 * 将执行轨迹按失败模式聚类，避免为孤立偶发错误生成不必要的 Patch。
 * 聚类后的模式用于归因分析，确保每个 Patch 针对一个具体的、反复出现的失败机制。
 *
 * 工作流程：
 * 1. 接收 FeedbackSignal[] + ExecutionEvent[]
 * 2. 为每个信号计算错误签名（基于事件类型、工具调用序列、错误文本）
 * 3. 按签名分组 → 形成 FailureCluster
 * 4. 每个聚类包含：失败模式描述、信号列表、严重度、频次
 *
 * @module evolution/mining/failure-clusterer
 */

import type { FeedbackSignal, FeedbackType } from '../../types/feedback.js'
import type { ExecutionEvent } from '../../types/context.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('FailureClusterer')

// ─── 类型定义 ───────────────────────────────────────────────

/**
 * 失败聚类 — 一组具有相同错误模式的反馈信号
 *
 * 对应 Self-Harness 论文中的 "failure pattern"（失败模式），
 * 是 Weakness Mining 阶段的输出单元。
 */
export interface FailureCluster {
  /** 聚类唯一标识 */
  id: string
  /** 错误签名（用于聚类的 key） */
  signature: string
  /** 失败模式描述（自然语言描述该聚类的共同失败模式） */
  pattern: string
  /** 该聚类中的反馈信号列表 */
  signals: FeedbackSignal[]
  /** 信号数量 */
  count: number
  /** 平均置信度 */
  avgConfidence: number
  /** 严重程度（基于聚类规模和信号类型综合计算，1-5） */
  severity: number
  /** 主要的反馈类型 */
  dominantType: FeedbackType
}

/** 失败证据包 — 对应 Self-Harness 的 BuildEvidenceBundle 输出 */
export interface EvidenceBundle {
  /** 聚类列表（按严重程度降序排列） */
  clusters: FailureCluster[]
  /** 总失败信号数 */
  totalSignals: number
  /** 聚类数 */
  clusterCount: number
  /** 生成的失败模式数量摘要 */
  summary: string
}

/** 聚类器配置 */
export interface FailureClustererConfig {
  /** 最小聚类大小（少于该值视为偶发错误，不生成 Patch，默认 2） */
  minClusterSize?: number
  /** 关键词相似度阈值（0-1，默认 0.4） */
  similarityThreshold?: number
  /** 最大聚类数（防止过度分裂，默认 10） */
  maxClusters?: number
}

// ─── 默认值 ─────────────────────────────────────────────────

const DEFAULT_MIN_CLUSTER_SIZE = 2
const DEFAULT_SIMILARITY_THRESHOLD = 0.4
const DEFAULT_MAX_CLUSTERS = 10

/** 高严重度信号类型列表 */
const HIGH_SEVERITY_TYPES: Set<FeedbackType> = new Set([
  'doom-loop',
  'context-lost',
  'tool-rejected',
  'output-quality',
  'user-negative',
])

/** 中严重度信号类型列表 */
const MEDIUM_SEVERITY_TYPES: Set<FeedbackType> = new Set([
  'excessive-retries',
  'user-interrupted',
  'repeated-edit',
  'repeat-question',
])

// ─── FailureClusterer ─────────────────────────────────────

/**
 * 失败轨迹聚类器
 *
 * 将反馈信号按错误模式聚类，供后续归因和 Patch 生成使用。
 * 核心假设：相同签名 = 相同根因 = 只需一个 Patch。
 *
 * **Self-Harness 对应**：Weakness Mining 阶段的失败模式挖掘。
 * 论文中通过聚类避免"每个孤立错误都生成一个 Patch"的问题。
 */
export class FailureClusterer {
  private readonly minClusterSize: number
  private readonly similarityThreshold: number
  private readonly maxClusters: number

  constructor(config?: FailureClustererConfig) {
    this.minClusterSize = config?.minClusterSize ?? DEFAULT_MIN_CLUSTER_SIZE
    this.similarityThreshold = config?.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD
    this.maxClusters = config?.maxClusters ?? DEFAULT_MAX_CLUSTERS
  }

  /**
   * 对反馈信号执行聚类
   *
   * 1. 为每个信号计算错误签名
   * 2. 按签名分组，形成初始聚类
   * 3. 合并相似聚类（关键词重叠度 >= threshold）
   * 4. 过滤掉小于 minClusterSize 的聚类（偶发错误）
   * 5. 排序输出（按严重度降序）
   *
   * @param signals - 反馈信号列表
   * @param logs - 执行事件列表
   * @returns 证据包（聚类列表 + 摘要）
   */
  cluster(signals: FeedbackSignal[], logs: ExecutionEvent[]): EvidenceBundle {
    if (signals.length === 0) {
      return { clusters: [], totalSignals: 0, clusterCount: 0, summary: '无反馈信号' }
    }

    // Step 1: 为每个信号计算错误签名
    const signatures = signals.map(s => ({
      signal: s,
      signature: this.computeSignature(s, logs),
    }))

    // Step 2: 按签名分组
    const rawClusters = this.groupBySignature(signatures)
    logger.debug(`初始聚类数: ${rawClusters.length}`)

    // Step 3: 合并相似聚类
    const mergedClusters = this.mergeSimilarClusters(rawClusters)
    logger.debug(`合并后聚类数: ${mergedClusters.length}`)

    // Step 4: 过滤小聚类（偶发错误）
    const filteredClusters = mergedClusters.filter(c => c.count >= this.minClusterSize)
    logger.debug(`过滤后聚类数: ${filteredClusters.length} (最小规模: ${this.minClusterSize})`)

    // Step 5: 按严重度降序排列，截断到 maxClusters
    const sorted = filteredClusters
      .sort((a, b) => b.severity - a.severity)
      .slice(0, this.maxClusters)

    const totalClustered = sorted.reduce((sum, c) => sum + c.count, 0)

    const summary = this.buildSummary(sorted, signals.length, totalClustered)

    return {
      clusters: sorted,
      totalSignals: signals.length,
      clusterCount: sorted.length,
      summary,
    }
  }

  // ─── 私有方法 ─────────────────────────────────────────────

  /**
   * 计算反馈信号的错误签名
   *
   * 签名用于聚类，包含：
   * - 反馈类型（如 doom-loop、context-lost）
   * - 关联的 Skill ID
   * - 证据文本的关键词（bigram 片段）
   *
   * 相同签名 = 同类失败模式
   */
  private computeSignature(signal: FeedbackSignal, logs: ExecutionEvent[]): string {
    const type = signal.type
    const skillIds = signal.relatedSkillIds.sort().join(',')
    const evidence = signal.context.evidence || ''

    // 提取证据文本中的关键词（取前 30 个字符作为模式片段）
    const evidenceKeywords = evidence
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fff]/g, ' ')
      .split(/\s+/)
      .filter(k => k.length > 1)
      .slice(0, 5)
      .sort()
      .join(',')

    // 查找日志中的工具调用模式
    const toolPattern = this.extractToolPattern(logs)

    return `${type}::${skillIds}::${evidenceKeywords}::${toolPattern}`
  }

  /**
   * 从执行事件中提取工具调用模式
   *
   * 用于区分不同工具使用失败模式。
   */
  private extractToolPattern(logs: ExecutionEvent[]): string {
    const toolEvents = logs.filter(e =>
      e.eventType === 'tool_call' || e.eventType === 'tool_result',
    )
    if (toolEvents.length === 0) return 'no-tools'

    // 取最后 3 个不同的事件类型
    const types = [...new Set(toolEvents.map(e => e.eventType))].slice(-3).join('->')
    return types
  }

  /**
   * 按签名对信号分组
   */
  private groupBySignature(
    items: Array<{ signal: FeedbackSignal; signature: string }>,
  ): FailureCluster[] {
    const groups = new Map<string, FeedbackSignal[]>()

    for (const item of items) {
      const existing = groups.get(item.signature) ?? []
      existing.push(item.signal)
      groups.set(item.signature, existing)
    }

    return Array.from(groups.entries()).map(([signature, signals]) =>
      this.buildCluster(signature, signals),
    )
  }

  /**
   * 从一组具有相同签名的信号构建 FailureCluster
   */
  private buildCluster(signature: string, signals: FeedbackSignal[]): FailureCluster {
    const count = signals.length
    const avgConfidence = signals.reduce((sum, s) => sum + s.confidence, 0) / count
    const types = signals.map(s => s.type)
    const dominantType = this.getDominantType(types)
    const severity = this.calculateSeverity(dominantType, count, avgConfidence)
    const pattern = this.buildPatternDescription(signals)

    return {
      id: `cluster-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      signature,
      pattern,
      signals,
      count,
      avgConfidence,
      severity,
      dominantType,
    }
  }

  /**
   * 合并相似聚类
   *
   * 如果两个聚类的签名有足够的关键词重叠，合并它们。
   * 这解决了"同一根因但有细微差异"的情况。
   */
  private mergeSimilarClusters(clusters: FailureCluster[]): FailureCluster[] {
    if (clusters.length <= 1) return clusters

    const merged: FailureCluster[] = []
    const used = new Set<string>()

    for (let i = 0; i < clusters.length; i++) {
      const clusterI = clusters[i]
      if (!clusterI || used.has(clusterI.id)) continue

      let base = clusterI
      used.add(base.id)

      for (let j = i + 1; j < clusters.length; j++) {
        const clusterJ = clusters[j]
        if (!clusterJ || used.has(clusterJ.id)) continue

        const overlap = this.computeOverlap(base.signature, clusterJ.signature)
        if (overlap >= this.similarityThreshold) {
          // 合并：取所有信号，更新签名
          const mergedSignals = [...base.signals, ...clusterJ.signals]
          const mergedSignature = this.mergeSignatures(base.signature, clusterJ.signature)
          base = this.buildCluster(mergedSignature, mergedSignals)
          used.add(clusterJ.id)
        }
      }

      merged.push(base)
    }

    return merged
  }

  /**
   * 计算两个签名的关键词重叠度
   *
   * 签名格式：type::skillIds::keywords::toolPattern
   * 比较 type 和 keywords 部分的重叠。
   */
  private computeOverlap(sig1: string, sig2: string): number {
    const parts1 = sig1.split('::')
    const parts2 = sig2.split('::')

    // 类型必须相同才能合并
    if (parts1[0] !== parts2[0]) return 0

    // 比较关键词部分
    const keywords1 = (parts1[2] || '').split(',').filter(Boolean)
    const keywords2 = (parts2[2] || '').split(',').filter(Boolean)

    if (keywords1.length === 0 || keywords2.length === 0) return 0

    const set1 = new Set(keywords1)
    let intersect = 0
    for (const kw of keywords2) {
      if (set1.has(kw)) intersect++
    }

    // 使用 Dice 系数
    return (2 * intersect) / (keywords1.length + keywords2.length)
  }

  /**
   * 合并两个签名
   *
   * 取两种签名的关键词并集，类型取第一个。
   */
  private mergeSignatures(sig1: string, sig2: string): string {
    const parts1 = sig1.split('::')
    const parts2 = sig2.split('::')

    const mergedKeywords = new Set([
      ...(parts1[2] || '').split(',').filter(Boolean),
      ...(parts2[2] || '').split(',').filter(Boolean),
    ])

    const mergedToolPattern = parts1[3] && parts2[3] && parts1[3] !== parts2[3]
      ? `${parts1[3]}||${parts2[3]}`
      : (parts1[3] || parts2[3] || 'no-tools')

    return `${parts1[0]}::${parts1[1] || parts2[1]}::${[...mergedKeywords].sort().join(',')}::${mergedToolPattern}`
  }

  /**
   * 构建失败模式的自然语言描述
   *
   * 从聚类中的信号提取共同特征，生成可读的模式说明。
   */
  private buildPatternDescription(signals: FeedbackSignal[]): string {
    if (signals.length === 0) return '未知失败模式'

    // 取信号类型作为主要描述
    const typeCount = new Map<string, number>()
    for (const s of signals) {
      typeCount.set(s.type, (typeCount.get(s.type) ?? 0) + 1)
    }

    const dominant = [...typeCount.entries()].sort((a, b) => b[1] - a[1])[0]

    // 取共同的关键证据文本
    const evidenceTexts = signals
      .map(s => s.context.evidence)
      .filter(Boolean)
      .slice(0, 3)

    const evidenceSummary = evidenceTexts.length > 0
      ? evidenceTexts.join('；')
      : ''

    if (!dominant) return '未知失败模式'
    const typeLabel = this.getTypeLabel(dominant[0] as FeedbackType)

    return `[${typeLabel}] ${evidenceSummary}（共 ${signals.length} 次同类失败）`
  }

  /**
   * 获取反馈类型的中文标签
   */
  private getTypeLabel(type: FeedbackType): string {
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

  /**
   * 计算聚类的严重程度（1-5）
   *
   * 基于：信号类型、聚类规模、平均置信度
   */
  private calculateSeverity(type: FeedbackType, count: number, confidence: number): number {
    let baseSeverity = 2 // 默认中等

    if (HIGH_SEVERITY_TYPES.has(type)) baseSeverity = 4
    else if (MEDIUM_SEVERITY_TYPES.has(type)) baseSeverity = 3

    // 规模加成：每 5 个信号 +0.5，上限 +1
    const sizeBonus = Math.min(1, count / 10)

    // 置信度加成：置信度 > 0.8 时 +0.5
    const confidenceBonus = confidence > 0.8 ? 0.5 : 0

    const final = baseSeverity + sizeBonus + confidenceBonus
    return Math.max(1, Math.min(5, Math.round(final)))
  }

  /**
   * 获取聚类中出现最频繁的信号类型
   */
  private getDominantType(types: FeedbackType[]): FeedbackType {
    const counts = new Map<FeedbackType, number>()
    for (const t of types) {
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1])
    const top = sorted[0]
    if (!top) return types[0] ?? 'task-completed'
    return top[0]
  }

  /**
   * 构建聚类摘要文本
   */
  private buildSummary(
    clusters: FailureCluster[],
    totalSignals: number,
    clusteredCount: number,
  ): string {
    if (clusters.length === 0) {
      return `共 ${totalSignals} 个反馈信号，均为偶发失败（低于聚类阈值），不触发进化`
    }

    const details = clusters
      .map(c => `  - [严重度 ${c.severity}] ${c.pattern}`)
      .join('\n')

    const skipped = totalSignals - clusteredCount

    return (
      `聚类分析完成：${clusters.length} 个失败模式，覆盖 ${clusteredCount}/${totalSignals} 个信号` +
      (skipped > 0 ? `（${skipped} 个偶发失败已过滤）` : '') +
      `\n${details}`
    )
  }
}