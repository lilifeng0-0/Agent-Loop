/**
 * AttributionClassifier — 归因分类器
 *
 * 对反馈信号进行归因分类，区分 skill-changing 和 execution-lapse。
 * 这是进化管线中最关键的步骤——错误的归因会导致错误的进化。
 *
 * 核心逻辑（来自 EmbodiSkill）：
 * - 负反馈 → 判断 skill-changing vs execution-lapse
 * - repeat-question → 检查压缩是否丢失信息 → skill-changing(compression) 或 execution-lapse
 * - repeated-edit → 检查工具输出质量 → skill-changing(tool-execution) 或 execution-lapse
 * - context-lost → 总是 skill-changing(compression)
 * - doom-loop → skill-changing(tool-execution)
 * - 正反馈 → execution-lapse（不需要进化）
 *
 * @module evolution/attribution/classifier
 */

import type {
  AttributionResult,

  AttributionEvidence,
  AttributionClassifier as IAttributionClassifier,
} from '../../types/attribution.js'
import type { FeedbackSignal, FeedbackType } from '../../types/feedback.js'
import type { ExecutionEvent } from '../../types/context.js'
import type { SkillId } from '../../types/skill.js'

/**
 * 归因类别：skill-changing 的子类别
 *
 * 描述 Skill 需要进化的具体方向。
 */
export type AttributionCategory =
  | 'compression'
  | 'tool-execution'
  | 'permission'
  | 'error-recovery'
  | 'system-prompt'

/**
 * 归因分类器配置
 *
 * 支持从外部传入自定义的错误类型→归因类别映射，
 * 无参数时使用默认映射（保持向后兼容）。
 */
export interface AttributionConfig {
  /** 错误类型 → 归因类别的映射表 */
  typeMappings?: Record<FeedbackType, AttributionCategory | null>
  /** 默认归因类别（未知信号类型时使用，null 表示 execution-lapse） */
  defaultCategory?: AttributionCategory | null
  /** 过度重试阈值（默认 5） */
  excessiveRetryThreshold?: number
}

/**
 * 判断事件是否为 Skill 执行完成事件（兼容新旧事件类型）
 *
 * 旧事件类型 `skill-execute-end` 已不再产生，但旧 JSONL 日志中仍存在；
 * 新事件类型 `skill-execute` 合并了 start/end，包含 input、output、duration。
 * 此辅助函数确保下游消费者同时匹配两种事件类型。
 */
function isSkillExecuteEnd(e: ExecutionEvent): boolean {
  return e.eventType === 'skill-execute-end' || e.eventType === 'skill-execute'
}

/**
 * 默认的错误类型→归因类别映射
 *
 * 与原始硬编码逻辑一致，确保向后兼容。
 */
const DEFAULT_TYPE_MAPPINGS: Record<FeedbackType, AttributionCategory | null> = {
  'repeat-question': 'compression',
  'repeated-edit': 'tool-execution',
  'context-lost': 'compression',
  'doom-loop': 'tool-execution',
  'tool-rejected': 'permission',
  'excessive-retries': 'error-recovery',
  'user-interrupted': 'system-prompt',
  'output-quality': 'tool-execution',
  'user-negative': null, // 需要进一步分析
  // 正反馈类型 → null（不需要进化）
  'task-completed': null,
  'tool-adopted': null,
  'compression-effective': null,
  'error-recovered': null,
  'user-positive': null,
}

/**
 * 归因分类器实现
 *
 * 根据反馈信号类型和执行日志，判断问题是 Skill 本身的问题
 * 还是执行环境/参数的问题。
 *
 * 支持可配置的映射表，允许运行时扩展和自定义归因逻辑。
 */
export class AttributionClassifier implements IAttributionClassifier {
  /** 错误类型 → 归因类别映射表 */
  private readonly typeMappings: Record<FeedbackType, AttributionCategory | null>
  /** 默认归因类别 */
  private readonly defaultCategory: AttributionCategory | null
  /** 过度重试阈值 */
  private readonly excessiveRetryThreshold: number

  /**
   * @param config - 可选的归因配置，支持自定义映射
   */
  constructor(config?: AttributionConfig) {
    this.typeMappings = {
      ...DEFAULT_TYPE_MAPPINGS,
      ...(config?.typeMappings ?? {}),
    }
    this.defaultCategory = config?.defaultCategory ?? null
    this.excessiveRetryThreshold = config?.excessiveRetryThreshold ?? 5
  }

  /**
   * 运行时添加类型映射
   *
   * 允许在不重建分类器的情况下扩展映射表。
   *
   * @param errorType - 反馈信号类型
   * @param category - 归因类别，null 表示 execution-lapse
   */
  addTypeMapping(errorType: FeedbackType, category: AttributionCategory | null): void {
    this.typeMappings[errorType] = category
  }

  /**
   * 获取当前映射表（只读副本）
   *
   * @returns 当前类型映射表
   */
  getTypeMappings(): Readonly<Record<FeedbackType, AttributionCategory | null>> {
    return { ...this.typeMappings }
  }
  /**
   * 对单个反馈信号进行归因分类
   *
   * 这是归因分类的核心方法，根据反馈信号类型
   * 和执行日志中的证据，判断归因类型。
   *
   * 使用可配置的映射表决定默认归因类别，
   * 然后通过详细分析方法进一步确认。
   *
   * @param signal - 反馈信号
   * @param logs - 执行事件列表
   * @returns 归因分类结果
   */
  classify(signal: FeedbackSignal, logs: ExecutionEvent[]): AttributionResult {
    // 查找映射表中的归因类别
    const mappedCategory = this.typeMappings[signal.type] ?? this.defaultCategory

    // ─── 需要详细分析的信号类型（映射表提供默认方向，但需要进一步确认） ───

    switch (signal.type) {
      case 'repeat-question':
        return this.classifyRepeatQuestion(signal, logs)

      case 'repeated-edit':
        return this.classifyRepeatedEdit(signal, logs)

      case 'tool-rejected':
        return this.classifyToolRejected(signal, logs)

      case 'excessive-retries':
        return this.classifyExcessiveRetries(signal, logs)

      case 'user-interrupted':
        return this.classifyUserInterrupted(signal, logs)

      case 'user-negative':
        return this.classifyUserNegative(signal, logs)

      // ─── 确定性映射（不需要进一步分析） ───

      case 'context-lost':
        // context-lost → 总是 skill-changing，使用映射表中的类别
        return this.createSkillChangingResult(
          signal,
          mappedCategory ?? 'compression',
          '压缩策略丢失了关键上下文信息，需要改进压缩策略',
          `检测到上下文丢失：${signal.context.evidence}`,
          this.buildCompressionEvidence(signal, logs),
        )

      case 'doom-loop':
        // doom-loop → 总是 skill-changing，使用映射表中的类别
        return this.createSkillChangingResult(
          signal,
          mappedCategory ?? 'tool-execution',
          '工具执行策略陷入死循环，需要改进并发控制和重试逻辑',
          `检测到死循环：${signal.context.evidence}`,
          this.buildDoomLoopEvidence(signal, logs),
        )

      // ─── 正反馈：不需要进化 ───

      case 'task-completed':
      case 'tool-adopted':
      case 'compression-effective':
      case 'error-recovered':
      case 'user-positive':
        return this.createExecutionLapseResult(
          signal,
          '正反馈信号，当前 Skill 配置有效，不需要进化',
          `正向信号：${signal.type}`,
        )

      default: {
        // 未知信号类型 → 根据映射表决定
        if (mappedCategory !== null) {
          return this.createSkillChangingResult(
            signal,
            mappedCategory,
            `未知反馈信号类型，根据映射表归因为 ${mappedCategory}`,
            `未知信号类型：${signal.type}`,
            [],
          )
        }
        // 偏向 execution-lapse（保守策略）
        return this.createExecutionLapseResult(
          signal,
          '未知反馈信号类型，保守地归因为执行偏差',
          `未知信号类型：${signal.type}`,
        )
      }
    }
  }

  /**
   * 批量归因
   *
   * 对多个反馈信号进行归因分类。
   *
   * @param signals - 反馈信号列表
   * @param logs - 执行事件列表
   * @returns 归因分类结果列表
   */
  classifyBatch(signals: FeedbackSignal[], logs: ExecutionEvent[]): AttributionResult[] {
    return signals.map(signal => this.classify(signal, logs))
  }

  /**
   * 归因分类：repeat-question
   *
   * 用户重复提问 → 检查压缩是否丢失信息
   * - 如果压缩后丢失了相关信息 → skill-changing(compression)
   * - 如果压缩没有丢失信息 → execution-lapse（可能是 LLM 理解问题）
   */
  private classifyRepeatQuestion(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionResult {

    // 检查压缩是否丢失了信息
    const hasCompressionLoss = this.checkCompressionInfoLoss(logs, signal)

    if (hasCompressionLoss) {
      return this.createSkillChangingResult(
        signal,
        'compression',
        '压缩策略丢失了用户提问相关的上下文信息，导致 LLM 无法正确回答，用户需要重复提问',
        `用户重复提问且检测到压缩信息丢失：${signal.context.evidence}`,
        this.buildCompressionEvidence(signal, logs),
      )
    }

    // 压缩没有丢失信息 → 可能是 LLM 理解问题或 system-prompt 不够清晰
    return this.createExecutionLapseResult(
      signal,
      '用户重复提问但压缩未丢失信息，可能是 LLM 理解偏差或 system-prompt 不够清晰',
      `用户重复提问，压缩未丢失信息：${signal.context.evidence}`,
    )
  }

  /**
   * 归因分类：repeated-edit
   *
   * 用户反复编辑 → 检查工具输出质量
   * - 如果工具输出质量差 → skill-changing(tool-execution)
   * - 如果工具输出质量正常 → execution-lapse（可能是用户需求不明确）
   */
  private classifyRepeatedEdit(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionResult {
    // 检查工具输出质量
    const hasPoorToolOutput = this.checkToolOutputQuality(logs)

    if (hasPoorToolOutput) {
      return this.createSkillChangingResult(
        signal,
        'tool-execution',
        '工具执行输出质量不够好，用户需要反复编辑修正',
        `用户反复编辑且检测到工具输出质量问题：${signal.context.evidence}`,
        this.buildToolExecutionEvidence(signal, logs),
      )
    }

    return this.createExecutionLapseResult(
      signal,
      '用户反复编辑但工具输出质量正常，可能是用户需求不明确',
      `用户反复编辑，工具输出质量正常：${signal.context.evidence}`,
    )
  }

  /**
   * 归因分类：tool-rejected
   *
   * 工具被权限拒绝 → 检查权限配置是否合理
   * - 如果权限配置过于严格 → skill-changing(permission)
   * - 如果权限配置合理 → execution-lapse（工具调用了不该调用的操作）
   */
  private classifyToolRejected(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionResult {
    // 检查被拒绝的工具是否应该被允许
    const isOverlyRestrictive = this.checkPermissionConfig(logs)

    if (isOverlyRestrictive) {
      return this.createSkillChangingResult(
        signal,
        'permission',
        '权限配置过于严格，阻止了合理的工具调用',
        `工具被拒绝且权限配置可能过于严格：${signal.context.evidence}`,
        this.buildPermissionEvidence(signal, logs),
      )
    }

    return this.createExecutionLapseResult(
      signal,
      '工具被权限拒绝但配置合理，可能是工具调用了不该调用的操作',
      `工具被拒绝，权限配置合理：${signal.context.evidence}`,
    )
  }

  /**
   * 归因分类：excessive-retries
   *
   * 过度重试 → 检查错误恢复策略
   * - 如果重试策略配置不当 → skill-changing(error-recovery)
   * - 如果重试策略合理但环境问题 → execution-lapse
   */
  private classifyExcessiveRetries(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionResult {
    // 检查错误恢复策略是否合理
    const hasBadRetryStrategy = this.checkRetryStrategy(logs)

    if (hasBadRetryStrategy) {
      return this.createSkillChangingResult(
        signal,
        'error-recovery',
        '错误恢复策略配置不当，导致过度重试',
        `过度重试且检测到恢复策略问题：${signal.context.evidence}`,
        this.buildErrorRecoveryEvidence(signal, logs),
      )
    }

    return this.createExecutionLapseResult(
      signal,
      '过度重试但恢复策略合理，可能是环境问题',
      `过度重试，恢复策略合理：${signal.context.evidence}`,
    )
  }

  /**
   * 归因分类：user-interrupted
   *
   * 用户中断 → 需要分析中断原因
   * - 如果是执行方向错误 → skill-changing(system-prompt)
   * - 如果是用户主动改变主意 → execution-lapse
   */
  private classifyUserInterrupted(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionResult {
    // 检查中断前的执行方向
    const isWrongDirection = this.checkExecutionDirection(logs)

    if (isWrongDirection) {
      return this.createSkillChangingResult(
        signal,
        'system-prompt',
        '系统提示词未能引导 LLM 朝正确方向执行，用户被迫中断',
        `用户中断且执行方向可能错误：${signal.context.evidence}`,
        this.buildSystemPromptEvidence(signal, logs),
      )
    }

    return this.createExecutionLapseResult(
      signal,
      '用户中断但执行方向正常，可能是用户主动改变主意',
      `用户中断，执行方向正常：${signal.context.evidence}`,
    )
  }

  /**
   * 归因分类：user-negative
   *
   * 用户显式负反馈 → 需要进一步分析
   * - 检查最近的 Skill 执行是否有问题
   */
  private classifyUserNegative(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionResult {
    // 查找最近失败的 Skill（兼容 skill-execute-end 和 skill-execute 事件类型）
    const recentFailures = logs.filter(
      e => isSkillExecuteEnd(e) &&
      typeof e.output === 'object' && e.output !== null &&
      'success' in (e.output as Record<string, unknown>) &&
      (e.output as Record<string, unknown>).success === false,
    )

    if (recentFailures.length > 0) {
      // 找到最近失败的 Skill，归因为 skill-changing
      const lastFailure = recentFailures[recentFailures.length - 1]!
      return this.createSkillChangingResult(
        signal,
        'tool-execution',
        `用户负反馈，且检测到 Skill ${lastFailure.skillId} 执行失败`,
        `用户负反馈：${signal.context.evidence}`,
        [{
          type: 'skill-changing',
          description: `Skill ${lastFailure.skillId} 执行失败`,
          skillId: lastFailure.skillId,
          input: lastFailure.input,
          output: lastFailure.output,
        }],
      )
    }

    return this.createExecutionLapseResult(
      signal,
      '用户负反馈但未检测到 Skill 执行失败',
      `用户负反馈：${signal.context.evidence}`,
    )
  }

  // ─── 辅助方法 ───────────────────────────────────────────────

  /**
   * 创建 skill-changing 归因结果
   */
  private createSkillChangingResult(
    signal: FeedbackSignal,
    targetSkillId: SkillId,
    reasoning: string,
    suggestedFix: string,
    evidence: AttributionEvidence[],
  ): AttributionResult {
    return {
      type: 'skill-changing',
      confidence: signal.confidence,
      reasoning,
      feedbackSignal: signal,
      targetSkillId,
      suggestedFix,
      evidence,
    }
  }

  /**
   * 创建 execution-lapse 归因结果
   */
  private createExecutionLapseResult(
    signal: FeedbackSignal,
    reasoning: string,
    description: string,
  ): AttributionResult {
    return {
      type: 'execution-lapse',
      confidence: signal.confidence,
      reasoning,
      feedbackSignal: signal,
      evidence: [{
        type: 'execution-lapse',
        description,
      }],
    }
  }

  // ─── 检查方法 ───────────────────────────────────────────────

  /**
   * 检查压缩是否丢失了信息
   *
   * 如果压缩事件后，LLM 无法正确引用之前的对话内容，
   * 说明压缩策略丢失了关键信息。
   */
  private checkCompressionInfoLoss(
    logs: ExecutionEvent[],
    signal: FeedbackSignal,
  ): boolean {
    // 查找压缩事件（兼容 skill-execute-end 和 skill-execute 事件类型）
    const compressionEvents = logs.filter(
      e => e.skillId === 'compression' && isSkillExecuteEnd(e),
    )

    if (compressionEvents.length === 0) return false

    // 检查压缩后的消息数是否显著减少
    for (const event of compressionEvents) {
      const output = event.output as Record<string, unknown> | undefined
      if (output && typeof output === 'object' && 'stats' in output) {
        const stats = output.stats as Record<string, unknown>
        // 如果裁剪了大量消息，可能丢失了信息
        if (
          (typeof stats.snippedMessages === 'number' && stats.snippedMessages > 5) ||
          (typeof stats.microCompacted === 'number' && stats.microCompacted > 3)
        ) {
          return true
        }
      }
    }

    // 如果信号置信度很高（> 0.8），倾向于认为压缩有问题
    return signal.confidence > 0.8
  }

  /**
   * 检查工具输出质量
   *
   * 如果工具执行结果中包含错误或截断，说明输出质量差。
   */
  private checkToolOutputQuality(logs: ExecutionEvent[]): boolean {
    const toolEvents = logs.filter(
      e => e.skillId === 'tool-execution' && isSkillExecuteEnd(e),
    )

    for (const event of toolEvents) {
      const output = event.output as Record<string, unknown> | undefined
      if (output && typeof output === 'object') {
        // 检查是否有失败的工具调用
        if ('failureCount' in output && typeof output.failureCount === 'number' && output.failureCount > 0) {
          return true
        }
        // 检查是否有截断的结果
        if ('results' in output && Array.isArray(output.results)) {
          for (const result of output.results as Array<Record<string, unknown>>) {
            if (result.isError === true) return true
            if (typeof result.result === 'string' && result.result.includes('[truncated]')) {
              return true
            }
          }
        }
      }
    }

    return false
  }

  /**
   * 检查权限配置是否过于严格
   *
   * 如果大量合理的工具调用被拒绝，说明权限配置过于严格。
   */
  private checkPermissionConfig(logs: ExecutionEvent[]): boolean {
    const permissionEvents = logs.filter(
      e => e.skillId === 'permission' && isSkillExecuteEnd(e),
    )

    for (const event of permissionEvents) {
      const output = event.output as Record<string, unknown> | undefined
      if (output && typeof output === 'object') {
        const denied = output.denied as string[] | undefined
        const confirmRequired = output.confirmRequired as string[] | undefined

        // 如果有被拒绝的调用，检查是否合理
        if (denied && denied.length > 0) {
          // 简化判断：如果有被拒绝的调用，倾向于认为可能过于严格
          return true
        }

        // 如果需要确认的调用很多，也可能说明配置不够灵活
        if (confirmRequired && confirmRequired.length > 3) {
          return true
        }
      }
    }

    return false
  }

  /**
   * 检查重试策略是否合理
   *
   * 如果重试次数超过配置但仍在重试，说明策略有问题。
   */
  private checkRetryStrategy(logs: ExecutionEvent[]): boolean {
    const retryEvents = logs.filter(
      e => e.eventType === 'error-recovery-retry',
    )

    // 如果重试次数超过阈值，策略可能有问题
    return retryEvents.length > this.excessiveRetryThreshold
  }

  /**
   * 检查执行方向是否错误
   *
   * 如果 LLM 的响应与用户意图不符，说明执行方向错误。
   */
  private checkExecutionDirection(logs: ExecutionEvent[]): boolean {
    // 查找 system-prompt 事件（兼容 skill-execute-end 和 skill-execute 事件类型）
    const promptEvents = logs.filter(
      e => e.skillId === 'system-prompt' && isSkillExecuteEnd(e),
    )

    // 如果 system-prompt 执行有问题，可能导致方向错误
    for (const event of promptEvents) {
      const output = event.output as Record<string, unknown> | undefined
      if (output && typeof output === 'object' && 'truncated' in output && output.truncated === true) {
        return true
      }
    }

    return false
  }

  // ─── 证据构建方法 ───────────────────────────────────────────

  /**
   * 构建压缩相关证据
   */
  private buildCompressionEvidence(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionEvidence[] {
    const evidence: AttributionEvidence[] = [{
      type: 'skill-changing',
      description: signal.context.evidence,
      skillId: 'compression',
    }]

    // 添加压缩事件的输入/输出作为证据（兼容 skill-execute-end 和 skill-execute 事件类型）
    const compressionEvents = logs.filter(
      e => e.skillId === 'compression' && isSkillExecuteEnd(e),
    )

    for (const event of compressionEvents) {
      evidence.push({
        type: 'skill-changing',
        description: `压缩 Skill 执行结果`,
        skillId: 'compression',
        input: event.input,
        output: event.output,
      })
    }

    return evidence
  }

  /**
   * 构建工具执行相关证据
   */
  private buildToolExecutionEvidence(
    signal: FeedbackSignal,
    logs: ExecutionEvent[],
  ): AttributionEvidence[] {
    const evidence: AttributionEvidence[] = [{
      type: 'skill-changing',
      description: signal.context.evidence,
      skillId: 'tool-execution',
    }]

    const toolEvents = logs.filter(
      e => e.skillId === 'tool-execution' && isSkillExecuteEnd(e),
    )

    for (const event of toolEvents) {
      evidence.push({
        type: 'skill-changing',
        description: `工具执行 Skill 执行结果`,
        skillId: 'tool-execution',
        input: event.input,
        output: event.output,
      })
    }

    return evidence
  }

  /**
   * 构建死循环相关证据
   */
  private buildDoomLoopEvidence(
    signal: FeedbackSignal,
    _logs: ExecutionEvent[],
  ): AttributionEvidence[] {
    return [{
      type: 'skill-changing',
      description: signal.context.evidence,
      skillId: 'tool-execution',
      input: signal.context.nodeInput,
      output: signal.context.nodeOutput,
    }]
  }

  /**
   * 构建权限相关证据
   */
  private buildPermissionEvidence(
    signal: FeedbackSignal,
    _logs: ExecutionEvent[],
  ): AttributionEvidence[] {
    return [{
      type: 'skill-changing',
      description: signal.context.evidence,
      skillId: 'permission',
      input: signal.context.nodeInput,
      output: signal.context.nodeOutput,
    }]
  }

  /**
   * 构建错误恢复相关证据
   */
  private buildErrorRecoveryEvidence(
    signal: FeedbackSignal,
    _logs: ExecutionEvent[],
  ): AttributionEvidence[] {
    return [{
      type: 'skill-changing',
      description: signal.context.evidence,
      skillId: 'error-recovery',
      input: signal.context.nodeInput,
      output: signal.context.nodeOutput,
    }]
  }

  /**
   * 构建系统提示词相关证据
   */
  private buildSystemPromptEvidence(
    signal: FeedbackSignal,
    _logs: ExecutionEvent[],
  ): AttributionEvidence[] {
    return [{
      type: 'skill-changing',
      description: signal.context.evidence,
      skillId: 'system-prompt',
      input: signal.context.nodeInput,
      output: signal.context.nodeOutput,
    }]
  }
}