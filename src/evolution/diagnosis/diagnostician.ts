/**
 * FailureDiagnostician — 失败诊断器
 *
 * 对失败日志进行诊断，生成 Diagnosis。
 * 实现 SkillForge 的三阶段管线：Failure → Diagnosis → Optimization
 *
 * @module evolution/diagnosis/diagnostician
 */

import type {
  Diagnosis,
  DiagnosisCategory,
  FailureDiagnostician as IFailureDiagnostician,
  FailureLog,
} from '../../types/diagnosis.js'
import type { AttributionResult } from '../../types/attribution.js'
import { getConfig } from '../../config/loader.js'

const DEFAULT_SEVERITY = getConfig().evolution.defaultSeverity


/**
 * 失败诊断器实现
 *
 * 根据归因结果和失败日志，识别问题类别和严重程度，
 * 并给出建议的修复方向。
 */
export class FailureDiagnostician implements IFailureDiagnostician {
  /**
   * 诊断单个失败
   *
   * 分析失败日志，结合归因结果，生成诊断报告。
   * 如果归因为 execution-lapse（不是 Skill 的问题），返回 null。
   *
   * @param failure - 失败日志
   * @returns 诊断结果，或 null（如果是 execution-lapse）
   */
  diagnose(failure: FailureLog): Diagnosis | null {
    // 如果归因为 execution-lapse，不需要诊断
    if (failure.attribution.type === 'execution-lapse') {
      return null
    }

    // 根据归因结果和失败信息，识别问题类别
    const category = this.identifyCategory(failure)
    const severity = this.assessSeverity(failure)
    const suggestedFix = this.suggestFix(failure, category)

    return {
      id: `diagnosis-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      skillId: failure.skillId,
      problem: failure.failure,
      category,
      severity,
      suggestedFix,
      evidence: failure.attribution.evidence,
      feedbackSignals: failure.attribution.feedbackSignal
        ? [failure.attribution.feedbackSignal]
        : [],
    }
  }

  /**
   * 批量诊断
   *
   * @param failures - 失败日志列表
   * @returns 诊断结果列表（过滤掉 null）
   */
  diagnoseBatch(failures: FailureLog[]): Diagnosis[] {
    return failures
      .map(f => this.diagnose(f))
      .filter((d): d is Diagnosis => d !== null)
  }

  /**
   * 识别问题类别
   *
   * 根据失败日志和归因结果，将问题归类到具体的类别。
   */
  private identifyCategory(failure: FailureLog): DiagnosisCategory {
    const { attribution, failure: failureDesc } = failure
    const failureLower = failureDesc.toLowerCase()

    // P2-14 修复：增加更多关键词和分类规则，提高类别识别准确度

    // 检查阈值参数配置不当（扩展关键词）
    if (
      failureLower.includes('threshold') ||
      failureLower.includes('阈值') ||
      failureLower.includes('limit') ||
      failureLower.includes('限制') ||
      failureLower.includes('quota') ||
      failureLower.includes('配额') ||
      failureLower.includes('cap') ||
      failureLower.includes('上限') ||
      failureLower.includes('ceiling') ||
      failureLower.includes('floor') ||
      failureLower.includes('下限') ||
      failureLower.includes('max_') ||
      failureLower.includes('min_') ||
      failureLower.includes('exceeded') ||
      failureLower.includes('超出') ||
      failureLower.includes('overflow') ||
      failureLower.includes('溢出') ||
      this.isThresholdRelated(attribution)
    ) {
      return 'threshold-misconfigured'
    }

    // 检查缺少对某种情况的处理（扩展关键词）
    if (
      failureLower.includes('missing') ||
      failureLower.includes('缺少') ||
      failureLower.includes('unhandled') ||
      failureLower.includes('未处理') ||
      failureLower.includes('not covered') ||
      failureLower.includes('未覆盖') ||
      failureLower.includes('unsupported') ||
      failureLower.includes('不支持') ||
      failureLower.includes('not implemented') ||
      failureLower.includes('未实现') ||
      failureLower.includes('no handler') ||
      failureLower.includes('no match') ||
      failureLower.includes('no fallback') ||
      failureLower.includes('edge case') ||
      failureLower.includes('边界情况') ||
      failureLower.includes('corner case') ||
      this.isCoverageRelated(attribution)
    ) {
      return 'missing-coverage'
    }

    // 检查逻辑错误（扩展关键词）
    if (
      failureLower.includes('logic') ||
      failureLower.includes('逻辑') ||
      failureLower.includes('incorrect') ||
      failureLower.includes('错误') ||
      failureLower.includes('wrong') ||
      failureLower.includes('miscalculat') ||
      failureLower.includes('计算错误') ||
      failureLower.includes('off-by-one') ||
      failureLower.includes('差一错误') ||
      failureLower.includes('invalid state') ||
      failureLower.includes('无效状态') ||
      failureLower.includes('assertion') ||
      failureLower.includes('断言') ||
      this.isLogicRelated(attribution)
    ) {
      return 'incorrect-logic'
    }

    // 检查性能退化（扩展关键词）
    if (
      failureLower.includes('performance') ||
      failureLower.includes('性能') ||
      failureLower.includes('slow') ||
      failureLower.includes('慢') ||
      failureLower.includes('timeout') ||
      failureLower.includes('超时') ||
      failureLower.includes('oom') ||
      failureLower.includes('out of memory') ||
      failureLower.includes('内存不足') ||
      failureLower.includes('stack overflow') ||
      failureLower.includes('栈溢出') ||
      failureLower.includes('cpu') ||
      failureLower.includes('bottleneck') ||
      failureLower.includes('瓶颈') ||
      failureLower.includes('unresponsive') ||
      failureLower.includes('无响应')
    ) {
      return 'performance-degradation'
    }

    // 检查策略选择不合适（扩展关键词，放在最后作为兜底）
    if (
      failureLower.includes('strategy') ||
      failureLower.includes('策略') ||
      failureLower.includes('approach') ||
      failureLower.includes('方法') ||
      failureLower.includes('inappropriate') ||
      failureLower.includes('不合适') ||
      failureLower.includes('suboptimal') ||
      failureLower.includes('次优') ||
      failureLower.includes('wrong choice') ||
      failureLower.includes('选择错误') ||
      this.isStrategyRelated(attribution)
    ) {
      return 'strategy-inappropriate'
    }

    // 默认归为策略选择不合适
    return 'strategy-inappropriate'
  }

  /**
   * 评估严重程度
   *
   * 根据失败的影响范围和频率，评估严重程度（1-5）。
   */
  private assessSeverity(failure: FailureLog): number {
    let severity = DEFAULT_SEVERITY

    // 根据归因置信度调整
    if (failure.attribution.confidence > 0.9) {
      severity += 1
    } else if (failure.attribution.confidence < 0.5) {
      severity -= 1
    }

    // 根据事件数量调整（更多事件 = 更严重）
    if (failure.events.length > 10) {
      severity += 1
    }

    // 确保在 1-5 范围内
    return Math.max(1, Math.min(5, severity))
  }

  /**
   * 建议修复方向
   *
   * 根据问题类别和失败信息，给出具体的修复建议。
   */
  private suggestFix(failure: FailureLog, category: DiagnosisCategory): string {
    const skillId = failure.skillId

    switch (category) {
      case 'threshold-misconfigured':
        return `调整 ${skillId} 的阈值参数。当前阈值可能导致过早或过晚触发策略。建议根据实际 token 使用模式调整阈值。`

      case 'strategy-inappropriate':
        return `修改 ${skillId} 的策略选择逻辑。当前策略可能不适合当前场景，建议增加策略分支或调整策略优先级。`

      case 'missing-coverage':
        return `为 ${skillId} 添加对未覆盖情况的处理。当前缺少对 "${failure.failure}" 的处理逻辑，建议添加对应的处理分支。`

      case 'incorrect-logic':
        return `修正 ${skillId} 的执行逻辑。当前逻辑在特定条件下产生错误结果，建议检查条件判断和分支逻辑。`

      case 'performance-degradation':
        return `优化 ${skillId} 的性能。当前存在性能瓶颈，建议优化算法复杂度或增加缓存机制。`

      default:
        return `检查并改进 ${skillId} 的实现。`
    }
  }

  /**
   * 判断是否与阈值相关
   * P2-14 修复：扩展证据关键词匹配
   */
  private isThresholdRelated(attribution: AttributionResult): boolean {
    const evidence = attribution.evidence
    return evidence.some(e => {
      const desc = e.description.toLowerCase()
      return desc.includes('threshold') || desc.includes('阈值') ||
        desc.includes('limit') || desc.includes('限制') ||
        desc.includes('quota') || desc.includes('配额') ||
        desc.includes('cap') || desc.includes('上限') ||
        desc.includes('exceeded') || desc.includes('超出')
    })
  }

  /**
   * 判断是否与策略相关
   */
  private isStrategyRelated(attribution: AttributionResult): boolean {
    // doom-loop 和 context-lost 通常是策略问题
    return attribution.feedbackSignal.type === 'doom-loop' ||
      attribution.feedbackSignal.type === 'context-lost'
  }

  /**
   * 判断是否与覆盖范围相关
   * P2-14 修复：扩展证据关键词匹配
   */
  private isCoverageRelated(attribution: AttributionResult): boolean {
    const evidence = attribution.evidence
    return evidence.some(e => {
      const desc = e.description.toLowerCase()
      return desc.includes('missing') || desc.includes('缺少') ||
        desc.includes('unhandled') || desc.includes('未处理') ||
        desc.includes('unsupported') || desc.includes('不支持') ||
        desc.includes('not implemented') || desc.includes('未实现') ||
        desc.includes('edge case') || desc.includes('边界情况')
    })
  }

  /**
   * 判断是否与逻辑相关
   * P2-14 修复：扩展证据关键词匹配
   */
  private isLogicRelated(attribution: AttributionResult): boolean {
    const evidence = attribution.evidence
    return evidence.some(e => {
      const desc = e.description.toLowerCase()
      return desc.includes('logic') || desc.includes('逻辑') ||
        desc.includes('incorrect') || desc.includes('错误') ||
        desc.includes('miscalculat') || desc.includes('计算错误') ||
        desc.includes('off-by-one') || desc.includes('差一错误') ||
        desc.includes('invalid state') || desc.includes('无效状态') ||
        desc.includes('assertion') || desc.includes('断言')
    })
  }
}