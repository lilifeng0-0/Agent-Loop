/**
 * A/B 测试报告生成器
 *
 * 生成人类可读的 Markdown 格式测试报告，包含：
 * - 测试概览（Skill、版本、配置）
 * - 指标对比表（A 组 vs B 组）
 * - 统计显著性分析
 * - 效应量解释
 * - 行动建议
 *
 * @module ab-test/reporter
 */

import type { ABTestResult, MetricType, TestRecommendation, StatisticalResult } from './types.js'
import { DEFAULT_METRIC_META } from './types.js'
import { multiMetricTest, extractMetricValues, mean } from './statistics.js'

/**
 * 报告格式
 */
export type ReportFormat = 'markdown' | 'json'

/**
 * 测试报告生成器
 *
 * 将 ABTestResult 转换为人类可读的 Markdown 报告。
 * 报告结构清晰，包含数据表格和统计解释。
 */
export class ABTestReporter {
  /** P2-14 修复：缓存 runner 传入的 metricResults，避免生成报告时重新计算 */
  private cachedMetricResults: Map<MetricType, StatisticalResult> | null = null

  /**
   * 设置缓存的指标统计结果
   *
   * P2-14 修复：由 runner 在测试完成后调用，传入已计算的 metricResults，
   * 避免生成报告时重新运行 multiMetricTest。
   */
  setMetricResults(results: Map<MetricType, StatisticalResult>): void {
    this.cachedMetricResults = results
  }
  /**
   * 生成 Markdown 格式的测试报告
   *
   * @param result - A/B 测试结果
   * @returns Markdown 格式报告
   */
  generateMarkdownReport(result: ABTestResult): string {
    const sections: string[] = []

    // 1. 标题和概览
    sections.push(this.generateOverview(result))

    // 2. 指标对比表
    sections.push(this.generateMetricComparison(result))

    // 3. 统计显著性分析
    sections.push(this.generateStatisticalAnalysis(result))

    // 4. 逐任务详情
    sections.push(this.generateTaskDetails(result))

    // 5. 结论和建议
    sections.push(this.generateConclusion(result))

    return sections.join('\n\n')
  }

  /**
   * 生成 JSON 格式的测试报告
   *
   * @param result - A/B 测试结果
   * @returns JSON 格式报告对象
   */
  generateJsonReport(result: ABTestResult): Record<string, unknown> {
    return {
      testId: result.testId,
      skillId: result.config.skillId,
      variantA: {
        version: result.config.variantA.version,
        successes: result.variantAResults.successes,
        failures: result.variantAResults.failures,
        avgTokenUsage: result.variantAResults.avgTokenUsage,
        avgExecutionTime: result.variantAResults.avgExecutionTime,
        errorRate: result.variantAResults.errorRate,
      },
      variantB: {
        version: result.config.variantB.version,
        successes: result.variantBResults.successes,
        failures: result.variantBResults.failures,
        avgTokenUsage: result.variantBResults.avgTokenUsage,
        avgExecutionTime: result.variantBResults.avgExecutionTime,
        errorRate: result.variantBResults.errorRate,
      },
      statistics: {
        pValue: result.statisticalSignificance.pValue,
        effectSize: result.statisticalSignificance.effectSize,
        confidenceInterval: result.statisticalSignificance.confidenceInterval,
        isSignificant: result.statisticalSignificance.isSignificant,
      },
      recommendation: result.recommendation,
      confidence: result.confidence,
      completedAt: new Date(result.completedAt).toISOString(),
    }
  }

  /**
   * 生成报告（根据格式选择）
   *
   * @param result - A/B 测试结果
   * @param format - 报告格式
   * @returns 报告内容
   */
  generateReport(result: ABTestResult, format: ReportFormat = 'markdown'): string {
    if (format === 'json') {
      return JSON.stringify(this.generateJsonReport(result), null, 2)
    }
    return this.generateMarkdownReport(result)
  }

  // ─── 报告各部分 ─────────────────────────────────────────

  /**
   * 生成概览部分
   */
  private generateOverview(result: ABTestResult): string {
    const { config, completedAt } = result
    const date = new Date(completedAt)

    return [
      `# A/B 测试报告`,
      ``,
      `| 项目 | 值 |`,
      `|------|-----|`,
      `| 测试 ID | ${config.testId} |`,
      `| Skill | ${config.skillId} |`,
      `| 对照组版本 | v${config.variantA.version} |`,
      `| 实验组版本 | v${config.variantB.version} |`,
      `| 测试任务数 | ${config.taskSet.length} |`,
      `| 每组样本数 | ${config.sampleSize} |`,
      `| 评估指标 | ${config.metrics.join(', ')} |`,
      `| 显著性水平 | ${config.significanceLevel} |`,
      `| 运行模式 | ${config.runMode} |`,
      `| 完成时间 | ${date.toLocaleString('zh-CN')} |`,
    ].join('\n')
  }

  /**
   * 生成指标对比表
   */
  private generateMetricComparison(result: ABTestResult): string {
    const { variantAResults, variantBResults, config } = result
    const versionA = config.variantA.version
    const versionB = config.variantB.version

    // 计算各指标的均值
    const metricRows: string[] = []

    for (const metric of config.metrics) {
      const valuesA = extractMetricValues(variantAResults.taskResults, metric)
      const valuesB = extractMetricValues(variantBResults.taskResults, metric)
      const meanA = mean(valuesA)
      const meanB = mean(valuesB)
      const delta = meanB - meanA
      const deltaPercent = meanA !== 0 ? (delta / Math.abs(meanA) * 100).toFixed(1) : 'N/A'
      const meta = DEFAULT_METRIC_META[metric]

      // 判断改进方向
      const isImprovement =
        (meta.direction === 'higher_is_better' && delta > 0) ||
        (meta.direction === 'lower_is_better' && delta < 0)
      const trend = delta === 0 ? '→' : isImprovement ? '↑' : '↓'

      metricRows.push(
        `| ${formatMetricName(metric)} | ${formatNumber(meanA)} | ${formatNumber(meanB)} | ${trend} ${formatNumber(delta)} (${deltaPercent}%) |`,
      )
    }

    return [
      `## 指标对比`,
      ``,
      `| 指标 | v${versionA} | v${versionB} | 变化 |`,
      `|------|-----------|-----------|------|`,
      ...metricRows,
      ``,
      `> ↑ 表示改进，↓ 表示退化，→ 表示无变化`,
    ].join('\n')
  }

  /**
   * 生成统计显著性分析
   */
  private generateStatisticalAnalysis(result: ABTestResult): string {
    const { statisticalSignificance, config } = result
    const { pValue, effectSize, confidenceInterval, isSignificant, method } = statisticalSignificance

    // P2-14 修复：优先使用缓存的 metricResults，避免重新计算
    const metricResults = this.cachedMetricResults ?? multiMetricTest(
      result.variantAResults.taskResults,
      result.variantBResults.taskResults,
      config.metrics,
      config.significanceLevel,
    )

    const metricRows: string[] = []
    for (const [metric, statResult] of metricResults) {
      const effectInterpretation = interpretEffectSize(statResult.effectSize, metric)
      metricRows.push(
        `| ${formatMetricName(metric)} | ${statResult.pValue.toFixed(4)} | ${statResult.isSignificant ? '是 ✅' : '否 ❌'} | ${statResult.effectSize.toFixed(3)} | ${effectInterpretation} | [${statResult.confidenceInterval[0].toFixed(3)}, ${statResult.confidenceInterval[1].toFixed(3)}] |`,
      )
    }

    return [
      `## 统计显著性分析`,
      ``,
      `### 主指标`,
      ``,
      `| 项目 | 值 |`,
      `|------|-----|`,
      `| 检验方法 | ${method} |`,
      `| p 值 | ${pValue.toFixed(4)} |`,
      `| 是否显著 | ${isSignificant ? '是 ✅' : '否 ❌'} |`,
      `| 效应量 (Cohen's d) | ${effectSize.toFixed(3)} |`,
      `| 效应量解释 | ${interpretEffectSize(effectSize)} |`,
      `| 置信区间 | [${confidenceInterval[0].toFixed(3)}, ${confidenceInterval[1].toFixed(3)}] |`,
      ``,
      `### 各指标详情`,
      ``,
      `| 指标 | p 值 | 显著 | Cohen's d | 效应解释 | 95% CI |`,
      `|------|------|------|-----------|----------|--------|`,
      ...metricRows,
      ``,
      `> Cohen's d 解释：|d| < 0.2 微小，0.2-0.5 小，0.5-0.8 中等，≥ 0.8 大`,
    ].join('\n')
  }

  /**
   * 生成逐任务详情
   */
  private generateTaskDetails(result: ABTestResult): string {
    const { variantAResults, variantBResults, config } = result
    const versionA = config.variantA.version
    const versionB = config.variantB.version

    // 按任务 ID 分组
    const taskIds = [...new Set(variantAResults.taskResults.map(r => r.taskId))]

    const rows: string[] = []
    for (const taskId of taskIds) {
      const taskA = variantAResults.taskResults.find(r => r.taskId === taskId)
      const taskB = variantBResults.taskResults.find(r => r.taskId === taskId)

      if (taskA && taskB) {
        const taskDesc = config.taskSet.find(t => t.taskId === taskId)?.description ?? taskId
        rows.push(
          `| ${taskDesc} | ${taskA.success ? '✅' : '❌'} | ${taskB.success ? '✅' : '❌'} | ${taskA.executionTime}ms | ${taskB.executionTime}ms | ${taskA.tokenUsage.totalTokens} | ${taskB.tokenUsage.totalTokens} |`,
        )
      }
    }

    return [
      `## 逐任务详情`,
      ``,
      `| 任务 | v${versionA} | v${versionB} | 耗时(A) | 耗时(B) | Token(A) | Token(B) |`,
      `|------|-----------|-----------|---------|---------|----------|----------|`,
      ...rows,
    ].join('\n')
  }

  /**
   * 生成结论和建议
   */
  private generateConclusion(result: ABTestResult): string {
    const { recommendation, confidence, statisticalSignificance, config } = result
    const versionA = config.variantA.version
    const versionB = config.variantB.version

    const recommendationEmoji: Record<TestRecommendation, string> = {
      adopt: '✅',
      reject: '❌',
      inconclusive: '⚠️',
    }

    const recommendationText: Record<TestRecommendation, string> = {
      adopt: `建议采纳 v${versionB}，新版本在统计上显著优于 v${versionA}`,
      reject: `建议拒绝 v${versionB}，新版本在统计上显著劣于 v${versionA}`,
      inconclusive: `结果不明确，无法确定 v${versionB} 是否优于 v${versionA}，建议增加样本量或调整指标`,
    }

    const emoji = recommendationEmoji[recommendation]
    const text = recommendationText[recommendation]

    return [
      `## 结论`,
      ``,
      `### ${emoji} ${text}`,
      ``,
      `| 项目 | 值 |`,
      `|------|-----|`,
      `| 建议 | ${emoji} ${recommendation} |`,
      `| 置信度 | ${(confidence * 100).toFixed(1)}% |`,
      `| p 值 | ${statisticalSignificance.pValue.toFixed(4)} |`,
      `| Cohen's d | ${statisticalSignificance.effectSize.toFixed(3)} |`,
      ``,
      generateNextSteps(recommendation, confidence),
    ].join('\n')
  }
}

// ─── 辅助函数 ─────────────────────────────────────────────

/**
 * 格式化指标名称
 */
function formatMetricName(metric: MetricType): string {
  const names: Record<MetricType, string> = {
    success_rate: '成功率',
    token_efficiency: 'Token 效率',
    tool_call_accuracy: '工具调用准确率',
    error_rate: '错误率',
    execution_time: '执行时间',
    user_satisfaction: '用户满意度',
  }
  return names[metric] ?? metric
}

/**
 * 格式化数值
 */
function formatNumber(value: number): string {
  if (Number.isInteger(value)) return value.toString()
  if (Math.abs(value) < 0.01) return value.toExponential(2)
  return value.toFixed(2)
}

/**
 * 解释效应量
 *
 * 基于 Cohen's d 的大小给出定性解释。
 */
function interpretEffectSize(d: number, _metric?: MetricType): string {
  const absD = Math.abs(d)

  if (absD < 0.2) return '微小效应'
  if (absD < 0.5) return '小效应'
  if (absD < 0.8) return '中等效应'
  return '大效应'
}

/**
 * 生成后续步骤建议
 */
function generateNextSteps(recommendation: TestRecommendation, confidence: number): string {
  switch (recommendation) {
    case 'adopt':
      if (confidence > 0.8) {
        return '> 💡 置信度较高，可以直接采纳新版本并部署到生产环境。'
      }
      return '> 💡 置信度中等，建议先在小范围灰度发布，观察线上表现。'

    case 'reject':
      return '> ⚠️ 新版本表现不佳，建议回滚到旧版本并分析退化原因。'

    case 'inconclusive':
      return [
        '> 📋 结果不明确，建议采取以下措施：',
        '> 1. 增加样本量（当前每组可能不足）',
        '> 2. 增加测试任务的多样性',
        '> 3. 检查是否有异常值影响结果',
        '> 4. 考虑调整显著性水平',
      ].join('\n')
  }
}