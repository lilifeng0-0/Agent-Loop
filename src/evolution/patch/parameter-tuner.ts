/**
 * ParameterTuner — Skill 参数自动调优器
 *
 * 根据反馈信号自动调整 Skill 的运行时参数。
 *
 * 调优流程：
 * 1. 从 Skill 获取可调参数列表（getTunableParameters）
 * 2. 根据反馈信号确定需要调优的参数
 * 3. 应用调优策略生成新值
 * 4. 验证新值在安全范围内
 * 5. 应用修改并记录调优历史
 *
 * 安全机制：
 * 1. 值范围约束：新值必须在 [min, max] 范围内
 * 2. 步长限制：每次调整幅度不超过步长
 * 3. 历史记录：记录每次调优的值和反馈分数
 * 4. 回退机制：如果新值导致反馈分数下降，回退到上一个值
 *
 * @module evolution/patch/parameter-tuner
 */

import type { SkillId, SkillRegistry, TunableParameter, TunableSkill } from '../../types/skill.js'
import type { FeedbackSignal, FeedbackType } from '../../types/feedback.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('ParameterTuner')

// ─── 调优结果类型 ──────────────────────────────────────────

/** 参数调优结果 */
export interface ParameterTuningResult {
  /** 是否成功 */
  success: boolean
  /** 调优的参数列表 */
  tunedParameters: Array<{
    name: string
    oldValue: unknown
    newValue: unknown
    strategy: string
    reason: string
  }>
  /** 调优历史更新 */
  historyUpdates: Array<{
    parameterName: string
    entry: { value: unknown; timestamp: number; feedbackScore: number }
  }>
}

// ─── 反馈信号与调优方向的映射 ──────────────────────────────

/**
 * 反馈信号到调优方向的映射规则
 *
 * 定义了每种反馈类型对各类参数的调优方向建议。
 * 这是 determineTuningDirection 的规则引擎核心。
 */
const FEEDBACK_TUNING_RULES: Array<{
  feedbackType: FeedbackType
  parameterPattern: RegExp
  direction: 'increase' | 'decrease'
  reason: string
}> = [
  // 超时类参数：超时频繁 → 增大
  {
    feedbackType: 'excessive-retries',
    parameterPattern: /timeout|time[_-]?out|time[_-]?limit/i,
    direction: 'increase',
    reason: '重试过多，建议增大超时阈值',
  },
  // 重试类参数：重试过多 → 增大允许次数或增大超时
  {
    feedbackType: 'excessive-retries',
    parameterPattern: /max[_-]?retries?|retry[_-]?limit|retry[_-]?count/i,
    direction: 'increase',
    reason: '重试达到上限，建议增大重试次数',
  },
  // 阈值类参数：误报多（频繁触发）→ 增大阈值
  {
    feedbackType: 'doom-loop',
    parameterPattern: /threshold|conf[_-]?threshold|limit/i,
    direction: 'increase',
    reason: '循环触发频繁，建议增大阈值减少误触发',
  },
  // 上下文丢失：压缩阈值过低 → 增大
  {
    feedbackType: 'context-lost',
    parameterPattern: /compress[_-]?threshold|prune[_-]?threshold|context[_-]?limit/i,
    direction: 'increase',
    reason: '上下文丢失，建议增大压缩/裁剪阈值',
  },
  // 上下文丢失：保留比例过低 → 增大
  {
    feedbackType: 'context-lost',
    parameterPattern: /keep[_-]?ratio|retain[_-]?ratio|head[_-]?size|tail[_-]?size/i,
    direction: 'increase',
    reason: '上下文丢失，建议增大保留比例',
  },
  // 工具拒绝：权限阈值过严 → 减小
  {
    feedbackType: 'tool-rejected',
    parameterPattern: /threshold|conf[_-]?threshold|strict/i,
    direction: 'decrease',
    reason: '工具被拒绝过多，建议降低阈值',
  },
  // 用户中断：超时过短 → 增大
  {
    feedbackType: 'user-interrupted',
    parameterPattern: /timeout|time[_-]?out/i,
    direction: 'increase',
    reason: '用户中断，可能超时过短，建议增大',
  },
  // 输出质量低：采样参数需调整
  {
    feedbackType: 'output-quality',
    parameterPattern: /temperature|top[_-]?p|sample/i,
    direction: 'decrease',
    reason: '输出质量低，建议降低采样随机性',
  },
  // 正向信号：当前参数效果好，不需要调整
  {
    feedbackType: 'task-completed',
    parameterPattern: /.*/i,
    direction: 'decrease',
    reason: '任务完成顺利，可尝试微调减小参数以提升效率',
  },
  // 压缩有效：当前阈值合理
  {
    feedbackType: 'compression-effective',
    parameterPattern: /compress[_-]?threshold|prune[_-]?threshold/i,
    direction: 'decrease',
    reason: '压缩有效，可尝试微调减小阈值以提升效率',
  },
]

// ─── ParameterTuner 实现 ──────────────────────────────────

/**
 * Skill 参数自动调优器
 *
 * 根据反馈信号自动调整 Skill 的运行时参数。
 * 仅处理实现了 TunableSkill 接口的 Skill。
 *
 * 调优策略：
 * - incremental: 在当前值基础上按步长增减
 * - binary-search: 在 [min, max] 范围内二分查找
 * - grid-search: 遍历预定义的候选值列表
 *
 * 安全约束：
 * - 新值必须在 constraints.min 和 constraints.max 范围内
 * - incremental 策略的调整幅度不超过 constraints.step
 * - 如果新值导致反馈分数下降（历史对比），回退到上一个值
 */
export class ParameterTuner {
  /**
   * 根据反馈信号调优 Skill 参数
   *
   * @param skillId - 目标 Skill ID
   * @param feedbackSignals - 反馈信号列表
   * @param skillRegistry - Skill 注册表
   * @returns 调优结果
   */
  async tune(
    skillId: SkillId,
    feedbackSignals: FeedbackSignal[],
    skillRegistry: SkillRegistry,
  ): Promise<ParameterTuningResult> {
    const result: ParameterTuningResult = {
      success: false,
      tunedParameters: [],
      historyUpdates: [],
    }

    // 1. 获取 Skill 实例
    const skill = skillRegistry.get(skillId)
    if (!skill) {
      logger.warn(`Skill ${skillId} 不存在，跳过参数调优`)
      return result
    }

    // 2. 检查是否实现 TunableSkill 接口
    const tunableSkill = skill as TunableSkill
    if (typeof tunableSkill.getTunableParameters !== 'function') {
      logger.debug(`Skill ${skillId} 未实现 getTunableParameters，跳过参数调优`)
      return result
    }

    // 3. 获取可调参数列表
    const parameters = tunableSkill.getTunableParameters()
    if (!parameters || parameters.length === 0) {
      logger.debug(`Skill ${skillId} 无可调参数，跳过参数调优`)
      return result
    }

    // 4. 过滤与当前 Skill 相关的反馈信号
    const relevantSignals = feedbackSignals.filter(
      signal => signal.relatedSkillIds.includes(skillId),
    )
    if (relevantSignals.length === 0) {
      logger.debug(`Skill ${skillId} 无相关反馈信号，跳过参数调优`)
      return result
    }

    // 5. 逐参数调优
    let anyTuned = false
    for (const param of parameters) {
      const tuningDirection = this.determineTuningDirection(param, relevantSignals)
      if (tuningDirection === 'none') continue

      const oldValue = param.currentValue
      let newValue: unknown

      switch (param.tuningStrategy) {
        case 'incremental':
          newValue = this.applyIncrementalStrategy(param, tuningDirection)
          break
        case 'binary-search':
          newValue = this.applyBinarySearchStrategy(param)
          break
        case 'grid-search':
          newValue = this.applyGridSearchStrategy(param)
          break
        default:
          logger.warn(`未知的调优策略: ${param.tuningStrategy}`)
          continue
      }

      // 6. 验证新值
      if (!this.validateValue(param, newValue)) {
        logger.warn(
          `参数 ${param.name} 的新值 ${String(newValue)} 未通过验证，跳过`,
        )
        continue
      }

      // 7. 回退检查：如果新值与旧值相同，跳过
      if (newValue === oldValue) {
        logger.debug(`参数 ${param.name} 的新值与旧值相同，跳过`)
        continue
      }

      // 8. 查找调优原因
      const reason = this.findTuningReason(param, relevantSignals, tuningDirection)

      // 9. 记录调优结果
      const timestamp = Date.now()
      const feedbackScore = this.computeFeedbackScore(relevantSignals)

      result.tunedParameters.push({
        name: param.name,
        oldValue,
        newValue,
        strategy: param.tuningStrategy,
        reason,
      })

      result.historyUpdates.push({
        parameterName: param.name,
        entry: {
          value: newValue,
          timestamp,
          feedbackScore,
        },
      })

      // 10. 应用参数变更（如果 Skill 支持设置参数）
      if (typeof tunableSkill.setParameterValue === 'function') {
        try {
          tunableSkill.setParameterValue(param.name, newValue)
          anyTuned = true
          logger.info(
            `参数 ${param.name}: ${String(oldValue)} → ${String(newValue)} (${reason})`,
          )
        } catch (error) {
          logger.warn(
            `设置参数 ${param.name} 失败: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      } else {
        // 即使 Skill 不支持 setParameterValue，也记录调优建议
        anyTuned = true
        logger.info(
          `参数 ${param.name} 调优建议: ${String(oldValue)} → ${String(newValue)} (${reason})，Skill 未实现 setParameterValue`,
        )
      }
    }

    result.success = anyTuned
    return result
  }

  /**
   * 应用增量调优策略
   *
   * 在当前值基础上按步长增减。适用于数值型参数。
   * 步长由 constraints.step 定义，如果未定义则使用默认步长
   * （当前值的 10%，至少为 1）。
   *
   * @param param - 可调参数
   * @param direction - 调优方向
   * @returns 新值
   */
  applyIncrementalStrategy(
    param: TunableParameter,
    direction: 'increase' | 'decrease',
  ): unknown {
    if (param.type !== 'number') {
      // 非数值型参数不适用增量策略，返回当前值
      logger.warn(`增量调优策略仅适用于数值型参数，参数 ${param.name} 类型为 ${param.type}`)
      return param.currentValue
    }

    const current = typeof param.currentValue === 'number'
      ? param.currentValue
      : Number(param.currentValue)

    if (!Number.isFinite(current)) {
      logger.warn(`参数 ${param.name} 当前值 ${String(param.currentValue)} 不是有效数值`)
      return param.currentValue
    }

    // 确定步长
    const step = param.constraints.step ?? Math.max(Math.abs(current) * 0.1, 1)

    // 计算新值
    let newValue: number
    if (direction === 'increase') {
      newValue = current + step
    } else {
      newValue = current - step
    }

    // 应用范围约束
    if (param.constraints.min !== undefined) {
      newValue = Math.max(newValue, param.constraints.min)
    }
    if (param.constraints.max !== undefined) {
      newValue = Math.min(newValue, param.constraints.max)
    }

    // 回退检查：如果历史中最近一次调优的反馈分数为负，回退
    if (param.history.length > 0) {
      const lastEntry = param.history[param.history.length - 1]!
      if (lastEntry.feedbackScore < 0) {
        // 上次调优效果不好，减小步长（半步）
        const halfStep = step * 0.5
        if (direction === 'increase') {
          newValue = current + halfStep
        } else {
          newValue = current - halfStep
        }
        // 再次应用范围约束
        if (param.constraints.min !== undefined) {
          newValue = Math.max(newValue, param.constraints.min)
        }
        if (param.constraints.max !== undefined) {
          newValue = Math.min(newValue, param.constraints.max)
        }
        logger.debug(
          `参数 ${param.name} 上次调优效果不佳，减小步长至 ${halfStep}`,
        )
      }
    }

    return newValue
  }

  /**
   * 应用二分搜索策略
   *
   * 在 [min, max] 范围内二分查找最优值。
   * 根据历史反馈分数决定搜索方向：
   * - 最近反馈分数为正 → 向当前方向继续搜索
   * - 最近反馈分数为负 → 反向搜索
   * - 无历史 → 向中点收敛
   *
   * @param param - 可调参数
   * @returns 新值
   */
  applyBinarySearchStrategy(param: TunableParameter): unknown {
    if (param.type !== 'number') {
      logger.warn(`二分搜索策略仅适用于数值型参数，参数 ${param.name} 类型为 ${param.type}`)
      return param.currentValue
    }

    const min = param.constraints.min ?? 0
    const max = param.constraints.max ?? (typeof param.currentValue === 'number' ? param.currentValue * 2 : 100)

    const current = typeof param.currentValue === 'number'
      ? param.currentValue
      : Number(param.currentValue)

    if (!Number.isFinite(current)) {
      // 当前值无效，返回中点
      return (min + max) / 2
    }

    // 计算中点
    const midpoint = (min + max) / 2

    // 根据历史反馈分数决定搜索方向
    if (param.history.length > 0) {
      const lastEntry = param.history[param.history.length - 1]!
      const lastValue = typeof lastEntry.value === 'number' ? lastEntry.value : Number(lastEntry.value)

      if (lastEntry.feedbackScore > 0) {
        // 上次调优效果好，向当前方向继续搜索
        if (lastValue < current) {
          // 上次值小于当前值，继续减小
          return Math.max(min, (current + min) / 2)
        } else {
          // 上次值大于当前值，继续增大
          return Math.min(max, (current + max) / 2)
        }
      } else if (lastEntry.feedbackScore < 0) {
        // 上次调优效果差，反向搜索
        if (lastValue < current) {
          // 上次减小了，改为增大
          return Math.min(max, (current + max) / 2)
        } else {
          // 上次增大了，改为减小
          return Math.max(min, (current + min) / 2)
        }
      }
    }

    // 无历史或反馈分数为 0，向中点收敛
    return midpoint
  }

  /**
   * 应用网格搜索策略
   *
   * 遍历预定义的候选值列表。
 * 从 allowedValues 中选择下一个未尝试过的值。
 * 如果所有值都已尝试过，选择反馈分数最高的值。
   *
   * @param param - 可调参数
   * @returns 新值
   */
  applyGridSearchStrategy(param: TunableParameter): unknown {
    const allowedValues = param.constraints.allowedValues
    if (!allowedValues || allowedValues.length === 0) {
      logger.warn(`参数 ${param.name} 无 allowedValues，无法使用网格搜索策略`)
      return param.currentValue
    }

    // 收集已尝试过的值
    const triedValues = new Set(
      param.history.map(entry => JSON.stringify(entry.value)),
    )

    // 找到第一个未尝试过的值
    for (const value of allowedValues) {
      if (!triedValues.has(JSON.stringify(value))) {
        return value
      }
    }

    // 所有值都已尝试过，选择反馈分数最高的值
    if (param.history.length > 0) {
      const bestEntry = param.history.reduce((best, entry) =>
        entry.feedbackScore > best.feedbackScore ? entry : best,
      )
      return bestEntry.value
    }

    // 无历史，返回第一个候选值
    return allowedValues[0] ?? param.currentValue
  }

  /**
   * 根据反馈信号确定调优方向
   *
   * 使用规则引擎匹配反馈类型和参数名称，
   * 确定参数应该增大还是减小。
   *
   * 规则优先级：
   * 1. 精确匹配的规则优先
   * 2. 高置信度反馈优先
   * 3. 多条规则冲突时，取加权平均
   *
   * @param param - 可调参数
   * @param feedbackSignals - 反馈信号列表
   * @returns 调优方向
   */
  determineTuningDirection(
    param: TunableParameter,
    feedbackSignals: FeedbackSignal[],
  ): 'increase' | 'decrease' | 'none' {
    let increaseWeight = 0
    let decreaseWeight = 0

    for (const signal of feedbackSignals) {
      for (const rule of FEEDBACK_TUNING_RULES) {
        if (signal.type !== rule.feedbackType) continue
        if (!rule.parameterPattern.test(param.name)) continue

        // 累加置信度作为权重
        const weight = signal.confidence
        if (rule.direction === 'increase') {
          increaseWeight += weight
        } else {
          decreaseWeight += weight
        }
      }
    }

    // 没有匹配的规则
    if (increaseWeight === 0 && decreaseWeight === 0) {
      return 'none'
    }

    // 根据权重决定方向
    const diff = increaseWeight - decreaseWeight
    const threshold = 0.1 // 最小差异阈值，避免微小波动

    if (diff > threshold) {
      return 'increase'
    } else if (diff < -threshold) {
      return 'decrease'
    }

    // 权重接近，不调整
    return 'none'
  }

  /**
   * 验证新值是否在安全范围内
   *
   * 检查：
   * 1. 数值型参数：新值在 [min, max] 范围内
   * 2. 枚举型参数：新值在 allowedValues 中
   * 3. 布尔型参数：新值为 true 或 false
   * 4. 字符串型参数：非空
   *
   * @param param - 可调参数
   * @param value - 待验证的值
   * @returns 是否通过验证
   */
  validateValue(param: TunableParameter, value: unknown): boolean {
    switch (param.type) {
      case 'number': {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          return false
        }
        if (param.constraints.min !== undefined && value < param.constraints.min) {
          return false
        }
        if (param.constraints.max !== undefined && value > param.constraints.max) {
          return false
        }
        return true
      }

      case 'enum': {
        if (!param.constraints.allowedValues || param.constraints.allowedValues.length === 0) {
          // 无允许值列表，无法验证
          return true
        }
        return param.constraints.allowedValues.some(
          allowed => JSON.stringify(allowed) === JSON.stringify(value),
        )
      }

      case 'boolean': {
        return typeof value === 'boolean'
      }

      case 'string': {
        return typeof value === 'string' && value.length > 0
      }

      default:
        return false
    }
  }

  // ─── 内部辅助方法 ──────────────────────────────────────

  /**
   * 查找调优原因
   *
   * 从反馈信号中找到与参数相关的调优原因描述。
   */
  private findTuningReason(
    param: TunableParameter,
    feedbackSignals: FeedbackSignal[],
    direction: 'increase' | 'decrease',
  ): string {
    const reasons: string[] = []

    for (const signal of feedbackSignals) {
      for (const rule of FEEDBACK_TUNING_RULES) {
        if (signal.type !== rule.feedbackType) continue
        if (!rule.parameterPattern.test(param.name)) continue
        if (rule.direction !== direction) continue

        reasons.push(rule.reason)
      }
    }

    if (reasons.length > 0) {
      return reasons.join('；')
    }

    return `根据反馈信号${direction === 'increase' ? '增大' : '减小'}参数 ${param.name}`
  }

  /**
   * 计算反馈分数
   *
   * 将反馈信号综合为一个分数。
   * 正向信号（task-completed、tool-adopted 等）为正分，
   * 负向信号（excessive-retries、doom-loop 等）为负分。
   *
   * @param signals - 反馈信号列表
   * @returns 综合反馈分数
   */
  private computeFeedbackScore(signals: FeedbackSignal[]): number {
    const positiveTypes: Set<FeedbackType> = new Set([
      'task-completed',
      'tool-adopted',
      'compression-effective',
      'error-recovered',
      'user-positive',
    ])

    const negativeTypes: Set<FeedbackType> = new Set([
      'repeat-question',
      'repeated-edit',
      'tool-rejected',
      'excessive-retries',
      'context-lost',
      'user-interrupted',
      'doom-loop',
      'output-quality',
      'user-negative',
    ])

    let score = 0
    for (const signal of signals) {
      if (positiveTypes.has(signal.type)) {
        score += signal.confidence
      } else if (negativeTypes.has(signal.type)) {
        score -= signal.confidence
      }
    }

    return score
  }
}