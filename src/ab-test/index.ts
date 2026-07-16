/**
 * A/B 测试框架 — 模块导出
 *
 * 提供 Skill 进化效果验证的完整 A/B 测试框架，包括：
 * - 核心类型定义
 * - 统计分析器（Welch's t-test、Cohen's d、Bonferroni 校正）
 * - 测试运行器（支持 parallel/sequential 模式）
 * - 进化效果验证器（自动生成测试任务、集成进化管线）
 * - 测试报告生成器（Markdown/JSON 格式）
 *
 * @module ab-test
 */

// ─── 类型导出 ─────────────────────────────────────────────

export type {
  MetricType,
  MetricDirection,
  MetricMeta,
  TestTask,
  RunMode,
  ABTestConfig,
  TaskResult,
  VariantResult,
  StatisticalResult,
  TestRecommendation,
  ABTestResult,
  ValidationResult,
} from './types.js'

export {
  DEFAULT_METRIC_META,
} from './types.js'

// ─── 统计分析导出 ─────────────────────────────────────────

export {
  // 基础统计函数
  mean,
  variance,
  standardDeviation,
  standardError,
  // 特殊函数
  gammaFunction,
  logGamma,
  regularizedIncompleteBeta,
  tDistributionCDF,
  // 核心检验
  welchTTest,
  cohensD,
  confidenceInterval,
  findTCritical,
  bonferroniCorrection,
  // 综合分析
  extractMetricValues,
  multiMetricTest,
  makeRecommendation,
  computeConfidence,
} from './statistics.js'

// ─── 测试运行器导出 ─────────────────────────────────────────

export {
  ABTestRunner,
  DefaultSkillExecutor,
} from './runner.js'

export type {
  SkillExecutor,
  SkillExecutionOutput,
} from './runner.js'

// ─── 进化验证器导出 ─────────────────────────────────────────

export {
  EvolutionValidator,
  InMemoryHistoryProvider,
  DEFAULT_VALIDATOR_CONFIG,
} from './evolution-validator.js'

export type {
  ExecutionHistoryEntry,
  HistoryProvider,
  EvolutionValidatorConfig,
} from './evolution-validator.js'

// ─── 报告生成器导出 ─────────────────────────────────────────

export {
  ABTestReporter,
} from './reporter.js'

export type {
  ReportFormat,
} from './reporter.js'