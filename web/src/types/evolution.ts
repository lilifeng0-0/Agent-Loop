/**
 * 进化相关类型定义
 *
 * 前端用于进化可视化面板的类型。
 * 与后端 WsMessage 协议对齐。
 *
 * @module types/evolution
 */

// ===== WebSocket 消息格式 =====

/** 统一 WebSocket 消息 */
export interface WsMessage<T = unknown> {
  type: string
  data: T
}

// ===== 归因结果 =====

export interface AttributionResult {
  type: 'skill-changing' | 'execution-lapse'
  confidence: number
  reasoning: string
  targetSkillId?: string
  suggestedFix?: string
}

// ===== 诊断结果 =====

export interface DiagnosisResult {
  id: string
  skillId: string
  problem: string
  category: string
  severity: number
  suggestedFix: string
}

// ===== Patch 数据 =====

export interface PatchData {
  id: string
  skillId: string
  baseVersion: number
  type: string
  changes: Array<{
    path: string
    operation: 'add' | 'delete' | 'replace'
    oldValue?: unknown
    newValue: unknown
    description: string
  }>
  editMagnitude: number
  /** 完整的原始 SKILL.md 内容（供全文对比使用） */
  fullOriginalContent?: string
  /** 完整的进化后 SKILL.md 内容（供全文对比使用） */
  fullEvolvedContent?: string
}

// ===== 验证结果 =====

export interface ValidationResult {
  passed: boolean
  score: number
  failureReason?: string
  hasRegression: boolean
}

// ===== Self-Harness 聚类分析结果 =====

/** 反馈信号类型（与后端 FeedbackType 对齐） */
export type FeedbackType =
  | 'repeat-question'
  | 'repeated-edit'
  | 'tool-rejected'
  | 'excessive-retries'
  | 'context-lost'
  | 'user-interrupted'
  | 'doom-loop'
  | 'task-completed'
  | 'tool-adopted'
  | 'compression-effective'
  | 'error-recovered'
  | 'output-quality'
  | 'user-positive'
  | 'user-negative'

/** 反馈信号（与后端 FeedbackSignal 对齐） */
export interface FeedbackSignal {
  type: FeedbackType
  source: 'implicit' | 'explicit'
  signal: string
  confidence: number
  relatedSkillIds: string[]
  context: {
    evidence?: string
    sourceEvent?: string
    timestamp?: number
  }
  timestamp?: number
}

/** 失败聚类 — 对应 Self-Harness 的 Weakness Mining 输出 */
export interface FailureCluster {
  /** 聚类 ID */
  id: string
  /** 错误签名（用于聚类的 key） */
  signature: string
  /** 失败模式描述（错误签名） */
  pattern: string
  /** 聚类中的反馈信号列表 */
  signals: FeedbackSignal[]
  /** 包含的失败信号数量 */
  count: number
  /** 平均置信度 (0-1) */
  avgConfidence: number
  /** 严重程度 (1-5) */
  severity: number
  /** 主要的反馈类型 */
  dominantType: FeedbackType
}

/** 证据包 — 聚类分析结果汇总 */
export interface EvidenceBundle {
  /** 聚类列表（按严重程度降序排列） */
  clusters: FailureCluster[]
  /** 总失败信号数 */
  totalSignals: number
  /** 聚类数 */
  clusterCount: number
  /** 聚类分析摘要 */
  summary: string
}

// ===== 进化状态 =====

export type EvolveStage = 'idle' | 'attribution' | 'diagnosis' | 'patch' | 'validation' | 'done'

export interface EvolveStatus {
  skillId: string
  stage: EvolveStage
  isRunning: boolean
  progress: number
}

// ===== A/B 测试结果 =====

export type TestRecommendation = 'adopt' | 'reject' | 'inconclusive'

/** A/B 测试变体信息 */
export interface ABTestVariantInfo {
  /** 版本号 */
  version: number
  /** 标签，如 "v1 (对照组)" */
  label: string
  /** 成功率 */
  successRate: number
  /** 平均 Token 用量 */
  avgTokenUsage: number
  /** 平均执行时间（毫秒） */
  avgExecutionTime: number
  /** 错误率 */
  errorRate: number
  /** 工具调用准确率 */
  toolCallAccuracy: number
  /** 修改摘要，如 "原始版本" */
  changesSummary: string
}

export interface ABTestResultData {
  testId: string
  variantASuccessRate: number
  variantBSuccessRate: number
  pValue: number
  effectSize: number
  recommendation: TestRecommendation
  confidence: number
  /** 对照组变体信息（可选，兼容旧数据） */
  variantA?: ABTestVariantInfo
  /** 实验组变体信息（可选，兼容旧数据） */
  variantB?: ABTestVariantInfo
  /** 对照组内容（SKILL.md 原文） */
  contentA?: string
  /** 实验组内容（进化后 SKILL.md） */
  contentB?: string
  /** 是否为模拟数据 */
  isSimulated?: boolean
}

// ===== 版本历史 =====

export interface VersionHistoryItem {
  version: number
  parentVersion?: number
  createdAt: number
  status: 'active' | 'superseded' | 'rejected'
  metrics: {
    successRate: number
    avgDuration: number
    avgTokenCost: number
    sampleSize: number
    lastUpdated: number
  }
  evolutionTrigger?: {
    attributionType: string
    diagnosisProblem: string
    patchType: string
  }
}

// ===== Skill 详情 =====

export interface SkillDetail {
  id: string
  version: number
  description: string
  subResources: string[]
  metrics: {
    successRate: number
    avgDuration: number
    avgTokenCost: number
    sampleSize: number
    lastUpdated: number
  }
  status: 'active' | 'superseded' | 'rejected'
}

// ===== Skill 列表项 =====

/** Skill 列表项（与后端 SkillListItemResponse 对齐） */
export interface SkillListItem {
  /** Skill 唯一标识（kebab-case） */
  id: string
  /** 版本号 */
  version?: number
  /** 策略类型 */
  type?: 'prompt' | 'rules'
  /** 前端显示名称 */
  label: string
  /** 功能描述 */
  description: string
  /** 节点分类 */
  category?: 'strategy' | 'function' | 'entry' | 'exit'
  /** 图标标识 */
  icon?: string
  /** Skill 来源 */
  source: 'builtin' | 'user' | 'mcp'
  /** 是否被禁用 */
  disabled: boolean
  /** Agent Loop 阶段 */
  phase?: string
  /** 阶段内排序 */
  orderInPhase?: number
  /** 后端计算的 subType */
  subType?: string
  /** MCP 服务器名称（source='mcp' 时） */
  mcpServerName?: string
}

// ===== 进化面板完整状态 =====

export interface EvolutionState {
  /** 当前选中的 Skill ID */
  selectedSkillId: string | null
  /** 进化状态 */
  evolveStatus: EvolveStatus | null
  /** 归因结果 */
  attribution: AttributionResult | null
  /** 诊断结果 */
  diagnosis: DiagnosisResult | null
  /** Patch 数据 */
  patch: PatchData | null
  /** 验证结果 */
  validation: ValidationResult | null
  /** 版本历史 */
  versionHistory: VersionHistoryItem[]
  /** Skill 详情 */
  skillDetail: SkillDetail | null
  /** Skill 列表 */
  skillList: SkillListItem[]
  /** 是否正在加载 */
  isLoading: boolean
  /** 错误信息 */
  error: string | null
}

// ===== A/B 测试面板状态 =====

export interface ABTestPanelState {
  /** 当前选中的 Skill ID */
  selectedSkillId: string | null
  /** A/B 测试结果 */
  result: ABTestResultData | null
  /** 是否正在运行 */
  isRunning: boolean
  /** 进度 */
  progress: number
  /** 错误信息 */
  error: string | null
}

// ===== 进化检查 =====

/** 单个 Skill 的进化就绪状态 */
export interface SkillEvolutionReadiness {
  /** Skill ID */
  skillId: string
  /** Skill 来源 */
  source: 'builtin' | 'user'
  /** 是否有有效反馈信号（可进化） */
  canEvolve: boolean
  /** 不可进化原因 */
  reason?: string
  /** 执行事件总数 */
  totalEvents: number
  /** 原始反馈信号数量 */
  rawSignalCount: number
  /** 矛盾处理后的有效信号数量 */
  effectiveSignalCount: number
  /** 正反馈数量 */
  positiveSignalCount: number
  /** 负反馈数量 */
  negativeSignalCount: number
  /** 主要反馈类型（按数量降序排列，最多 3 个） */
  dominantSignalTypes: Array<{ type: string; count: number }>
  /** 最高置信度 */
  maxConfidence: number
  /** 平均置信度 */
  avgConfidence: number
}

/** 进化检查结果 */
export interface EvolutionCheckResult {
  /** 检查时间戳 */
  checkedAt: number
  /** 总 Skill 数量 */
  totalSkills: number
  /** 可进化的 Skill 数量 */
  evolvableCount: number
  /** 各 Skill 的进化就绪状态 */
  skills: SkillEvolutionReadiness[]
}