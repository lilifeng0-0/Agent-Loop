/**
 * A/B 测试核心类型定义
 *
 * 提供 Skill 进化效果验证所需的全部类型：
 * 测试配置、测试任务、评估指标、测试结果、统计分析结果。
 *
 * 设计原则：
 * - 科学严谨：统计检验必须正确，不能有假阳性
 * - 自动化：进化后自动触发验证，不需要人工干预
 * - 可配置：显著性水平、样本数、指标选择都可配置
 *
 * @module ab-test/types
 */

import type { SkillVersion } from '../types/version.js'
import type { SkillId } from '../types/skill.js'
import type { Message } from '../types/message.js'
import type { TokenUsage } from '../types/context.js'

// ─── 评估指标 ─────────────────────────────────────────────

/**
 * 评估指标类型
 *
 * 定义 A/B 测试中可用的评估维度。
 * 每个指标对应一个具体的量化度量。
 */
export type MetricType =
  | 'success_rate'          // 成功率：任务是否成功完成
  | 'token_efficiency'      // Token 效率：单位产出的 token 消耗
  | 'tool_call_accuracy'    // 工具调用准确率：工具调用是否合理
  | 'error_rate'            // 错误率：执行过程中出错的频率
  | 'execution_time'        // 执行时间：任务完成耗时
  | 'user_satisfaction'     // 用户满意度：主观评价（预留）

/**
 * 指标方向：越高越好 or 越低越好
 *
 * 用于效应量计算时确定改进方向。
 */
export type MetricDirection = 'higher_is_better' | 'lower_is_better'

/**
 * 指标元数据
 *
 * 描述每个指标的方向和权重，用于综合评估。
 */
export interface MetricMeta {
  /** 指标类型 */
  type: MetricType
  /** 指标方向 */
  direction: MetricDirection
  /** 权重（用于综合评分，默认 1.0） */
  weight: number
}

// ─── 测试任务 ─────────────────────────────────────────────

/**
 * 测试任务
 *
 * 一个独立的测试用例，包含输入消息和预期结果描述。
 * A/B 测试会对每个任务分别运行 variantA 和 variantB。
 */
export interface TestTask {
  /** 任务唯一标识 */
  taskId: string
  /** 任务描述（供报告使用） */
  description: string
  /** 输入消息列表 */
  input: Message[]
  /** 预期结果描述（用于判断成功/失败） */
  expectedOutcome?: string
  /** 超时时间（毫秒），默认 30000 */
  timeout: number
}

// ─── 测试配置 ─────────────────────────────────────────────

/**
 * 运行模式
 *
 * parallel：两组变体同时运行（更快，但资源消耗更大）
 * sequential：先运行 A 组，再运行 B 组（更稳定）
 */
export type RunMode = 'parallel' | 'sequential'

/**
 * A/B 测试配置
 *
 * 定义一次 A/B 测试的完整参数，包括被测 Skill、
 * 两个变体版本、测试任务集、评估指标和统计参数。
 */
export interface ABTestConfig {
  /** 测试唯一标识 */
  testId: string
  /** 被测试的 Skill ID */
  skillId: SkillId
  /** 对照组（当前版本） */
  variantA: SkillVersion
  /** 实验组（进化后版本） */
  variantB: SkillVersion
  /** 测试任务集 */
  taskSet: TestTask[]
  /** 每组样本数（每个任务运行的次数，默认 1） */
  sampleSize: number
  /** 评估指标列表 */
  metrics: MetricType[]
  /** 显著性水平（默认 0.05） */
  significanceLevel: number
  /** 运行模式（默认 parallel） */
  runMode: RunMode
}

// ─── 测试结果 ─────────────────────────────────────────────

/**
 * 单个任务的执行结果
 *
 * 记录一次 Skill 执行的详细指标数据。
 */
export interface TaskResult {
  /** 任务 ID */
  taskId: string
  /** 是否成功 */
  success: boolean
  /** Token 使用情况 */
  tokenUsage: TokenUsage
  /** 执行时间（毫秒） */
  executionTime: number
  /** 工具调用次数 */
  toolCallCount: number
  /** 工具调用成功次数 */
  toolCallSuccessCount: number
  /** 错误消息列表 */
  errorMessages: string[]
}

/**
 * 变体结果汇总
 *
 * 一个变体（A 或 B）在所有任务上的汇总统计。
 */
export interface VariantResult {
  /** 成功次数 */
  successes: number
  /** 失败次数 */
  failures: number
  /** 平均 Token 使用量 */
  avgTokenUsage: number
  /** 平均执行时间（毫秒） */
  avgExecutionTime: number
  /** 错误率 */
  errorRate: number
  /** 工具调用准确率 */
  toolCallAccuracy: number
  /** 逐任务详细结果 */
  taskResults: TaskResult[]
}

/**
 * 统计分析结果
 *
 * 对两个变体之间差异的统计检验结果，
 * 包含 p 值、效应量和置信区间。
 */
export interface StatisticalResult {
  /** p 值（零假设成立的概率） */
  pValue: number
  /** 效应量（Cohen's d） */
  effectSize: number
  /** 置信区间（效应量的 95% CI） */
  confidenceInterval: [number, number]
  /** 是否统计显著 */
  isSignificant: boolean
  /** 使用的检验方法 */
  method: string
}

/**
 * 测试建议
 *
 * 基于统计检验结果给出的行动建议。
 */
export type TestRecommendation = 'adopt' | 'reject' | 'inconclusive'

/**
 * A/B 测试完整结果
 *
 * 包含两个变体的结果、统计分析、建议和置信度。
 */
export interface ABTestResult {
  /** 测试 ID */
  testId: string
  /** 对照组结果 */
  variantAResults: VariantResult
  /** 实验组结果 */
  variantBResults: VariantResult
  /** 统计显著性分析 */
  statisticalSignificance: StatisticalResult
  /** 行动建议 */
  recommendation: TestRecommendation
  /** 置信度（0-1） */
  confidence: number
  /** 测试配置 */
  config: ABTestConfig
  /** 测试完成时间 */
  completedAt: number
  /** 是否为模拟数据（无 LLM 时使用硬编码基线数据，前端应明确标识） */
  isSimulated?: boolean
}

// ─── 进化验证 ─────────────────────────────────────────────

/**
 * 进化验证结果
 *
 * 对一次 Skill 进化的效果验证结果，
 * 决定是否应该采纳新版本。
 */
export interface ValidationResult {
  /** 被验证的 Skill ID */
  skillId: SkillId
  /** 旧版本号 */
  oldVersion: number
  /** 新版本号 */
  newVersion: number
  /** 是否应该采纳新版本 */
  shouldAdopt: boolean
  /** A/B 测试结果 */
  testResult: ABTestResult
  /** 验证摘要 */
  summary: string
  /** 验证时间 */
  validatedAt: number
}

// ─── 指标元数据注册表 ─────────────────────────────────────

/**
 * 默认指标元数据映射
 *
 * 定义每个指标的方向和默认权重。
 */
export const DEFAULT_METRIC_META: Record<MetricType, MetricMeta> = {
  success_rate: { type: 'success_rate', direction: 'higher_is_better', weight: 1.0 },
  token_efficiency: { type: 'token_efficiency', direction: 'lower_is_better', weight: 0.5 },
  tool_call_accuracy: { type: 'tool_call_accuracy', direction: 'higher_is_better', weight: 0.7 },
  error_rate: { type: 'error_rate', direction: 'lower_is_better', weight: 0.8 },
  execution_time: { type: 'execution_time', direction: 'lower_is_better', weight: 0.3 },
  user_satisfaction: { type: 'user_satisfaction', direction: 'higher_is_better', weight: 0.2 },
}