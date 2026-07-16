/**
 * LLMFailureDiagnostician — LLM 驱动的失败诊断器
 *
 * 使用 LLM 进行三阶段管线诊断：Failure → Diagnosis → Optimization
 * - Stage 1: 分析失败模式（哪一步出错、错误类型）
 * - Stage 2: 根因分析（是 skill 设计问题还是执行环境问题）
 * - Stage 3: 优化建议（具体的修改方向）
 *
 * 保留原有规则诊断器作为 fallback。
 *
 * @module evolution/diagnosis/llm-diagnostician
 */

import type {
  Diagnosis,
  DiagnosisCategory,
  FailureDiagnostician as IFailureDiagnostician,
  FailureLog,
} from '../../types/diagnosis.js'

import type { LLMClient, LLMCallConfig } from '../../engine/llm/types.js'
import { FailureDiagnostician } from './diagnostician.js'
import { createLogger } from '../../utils/logger.js'
import { LLM_DEFAULTS, EVOLUTION_THRESHOLDS } from '../../config/index.js'

const logger = createLogger('LLMDiagnostician')

/** LLM 诊断器的配置 */
export interface LLMDiagnosticianConfig {
  /** LLM 客户端 */
  client: LLMClient
  /** LLM Provider */
  provider: 'anthropic' | 'openai'
  /** 模型名称 */
  model: string
  /** 最大 token 数 */
  maxTokens?: number
  /** 温度 */
  temperature?: number
  /** LLM 调用超时（毫秒） */
  timeout?: number
}

/** Stage 1: 失败模式分析结果 */
interface FailurePattern {
  /** 出错的步骤 */
  failedStep: string
  /** 错误类型 */
  errorType: string
  /** 错误描述 */
  errorDescription: string
}

/** Stage 2: 根因分析结果 */
interface RootCause {
  /** 根因类型：skill-design 或 execution-environment */
  rootCauseType: 'skill-design' | 'execution-environment'
  /** 根因描述 */
  description: string
  /** 置信度 0-1 */
  confidence: number
}

/** Stage 3: 优化建议 */
interface OptimizationSuggestion {
  /** 建议的诊断分类 */
  category: DiagnosisCategory
  /** 严重程度 1-5 */
  severity: number
  /** 具体修改建议 */
  suggestedFix: string
  /** 修改理由 */
  reasoning: string
}


/**
 * LLM 驱动的失败诊断器
 *
 * 通过三阶段 LLM 管线对失败进行深度诊断：
 * 1. 失败模式分析 → 2. 根因分析 → 3. 优化建议
 *
 * 保留规则诊断器作为 fallback，确保 LLM 调用失败时系统仍可运行。
 */
export class LLMFailureDiagnostician implements IFailureDiagnostician {
  /** LLM 客户端 */
  private readonly client: LLMClient
  /** LLM 配置 */
  private readonly config: Required<Pick<LLMDiagnosticianConfig, 'provider' | 'model' | 'maxTokens' | 'temperature' | 'timeout'>>
  /** 规则诊断器（fallback） */
  private readonly fallbackDiagnostician: FailureDiagnostician

  constructor(config: LLMDiagnosticianConfig) {
    this.client = config.client
    this.config = {
      provider: config.provider,
      model: config.model,
      maxTokens: config.maxTokens ?? LLM_DEFAULTS.DIAGNOSTICIAN.maxTokens,
      temperature: config.temperature ?? LLM_DEFAULTS.DIAGNOSTICIAN.temperature,
      timeout: config.timeout ?? LLM_DEFAULTS.DIAGNOSTICIAN.timeout,
    }
    this.fallbackDiagnostician = new FailureDiagnostician()
  }

  /**
   * 诊断单个失败
   *
   * 通过三阶段 LLM 管线分析失败，如果归因为 execution-lapse 返回 null。
   * LLM 调用失败时降级到规则诊断器。
   *
   * @param failure - 失败日志
   * @returns 诊断结果，或 null（如果是 execution-lapse）
   */
  async diagnose(failure: FailureLog): Promise<Diagnosis | null> {
    // 如果归因为 execution-lapse，不需要诊断
    if (failure.attribution.type === 'execution-lapse') {
      return null
    }

    try {
      // 三阶段管线
      const stage1Result = await this.stage1_analyzeFailurePattern(failure)
      const stage2Result = await this.stage2_rootCauseAnalysis(failure, stage1Result)

      // 如果根因分析表明是执行环境问题，不需要进化
      if (stage2Result.rootCauseType === 'execution-environment' && stage2Result.confidence > EVOLUTION_THRESHOLDS.ROOT_CAUSE_CONFIDENCE) {
        return null
      }

      const stage3Result = await this.stage3_optimizationSuggestion(failure, stage1Result, stage2Result)

      // 构建诊断结果
      return {
        id: `diagnosis-llm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        skillId: failure.skillId,
        problem: stage1Result.errorDescription,
        category: stage3Result.category,
        severity: stage3Result.severity,
        suggestedFix: stage3Result.suggestedFix,
        evidence: failure.attribution.evidence,
        feedbackSignals: failure.attribution.feedbackSignal
          ? [failure.attribution.feedbackSignal]
          : [],
      }
    } catch (error) {
      // LLM 调用失败，降级到规则诊断器
      logger.warn(
        `LLM 调用失败，降级到规则诊断器: ${error instanceof Error ? error.message : String(error)}`,
      )
      return this.fallbackDiagnostician.diagnose(failure)
    }
  }

  /**
   * 批量诊断
   *
   * 使用并发控制（最多 3 个并发）执行诊断，
   * 通过 Promise.allSettled 确保单个失败不影响整体。
   *
   * @param failures - 失败日志列表
   * @returns 诊断结果列表（过滤掉 null）
   */
  async diagnoseBatch(failures: FailureLog[]): Promise<Diagnosis[]> {
    const maxConcurrency = 3
    const results: (Diagnosis | null)[] = []

    // 使用并发池控制并发数
    for (let i = 0; i < failures.length; i += maxConcurrency) {
      const batch = failures.slice(i, i + maxConcurrency)
      const batchResults = await Promise.allSettled(
        batch.map(failure => this.diagnose(failure)),
      )

      for (const settled of batchResults) {
        if (settled.status === 'fulfilled') {
          results.push(settled.value)
        } else {
          // 单个诊断失败不阻塞其他诊断
          logger.warn(
            `诊断失败: ${settled.reason instanceof Error ? settled.reason.message : String(settled.reason)}`,
          )
          results.push(null)
        }
      }
    }

    return results.filter((r): r is Diagnosis => r !== null)
  }

  // ─── Stage 1: 失败模式分析 ──────────────────────────────────

  /**
   * Stage 1: 分析失败模式
   *
   * 识别哪一步出错、错误类型是什么。
   */
  private async stage1_analyzeFailurePattern(failure: FailureLog): Promise<FailurePattern> {
    const prompt = `你是一个 Skill 进化系统的失败分析专家。

## 任务
分析以下 Skill 执行失败，识别失败模式：哪一步出错、错误类型是什么。

## 失败信息
- Skill ID: ${failure.skillId}
- 失败描述: ${failure.failure}
- 输入: ${this.truncateForPrompt(failure.input)}
- 输出: ${this.truncateForPrompt(failure.output)}
${failure.expectedOutput ? `- 预期输出: ${this.truncateForPrompt(failure.expectedOutput)}` : ''}

## 执行事件（最近 10 条）
${this.formatEvents(failure.events.slice(-10))}

## 归因信息
- 归因类型: ${failure.attribution.type}
- 归因推理: ${failure.attribution.reasoning}

## 输出要求
请以 JSON 格式输出：
{
  "failedStep": "出错的步骤描述",
  "errorType": "错误类型（如：参数错误、逻辑错误、超时、权限拒绝等）",
  "errorDescription": "错误的详细描述"
}

只输出 JSON，不要输出其他内容。`

    const raw = await this.callLLM(prompt)
    return this.parseJSON<FailurePattern>(raw, ['failedStep', 'errorType', 'errorDescription'])
  }

  // ─── Stage 2: 根因分析 ──────────────────────────────────────

  /**
   * Stage 2: 根因分析
   *
   * 判断是 Skill 设计问题还是执行环境问题。
   */
  private async stage2_rootCauseAnalysis(
    failure: FailureLog,
    stage1: FailurePattern,
  ): Promise<RootCause> {
    const prompt = `你是一个 Skill 进化系统的根因分析专家。

## 任务
基于失败模式分析，判断这次失败的根本原因是 **skill-design**（Skill 设计问题）还是 **execution-environment**（执行环境问题）。

## 失败模式分析
- 出错步骤: ${stage1.failedStep}
- 错误类型: ${stage1.errorType}
- 错误描述: ${stage1.errorDescription}

## 上下文信息
- Skill ID: ${failure.skillId}
- 失败描述: ${failure.failure}
- 归因类型: ${failure.attribution.type}
- 归因推理: ${failure.attribution.reasoning}

## 判断原则
1. 如果错误与 Skill 的策略、参数、逻辑设计有关 → skill-design
2. 如果错误与运行时环境、临时条件、外部依赖有关 → execution-environment
3. 如果不确定，偏向 execution-environment（保守策略）

## 输出要求
请以 JSON 格式输出：
{
  "rootCauseType": "skill-design" 或 "execution-environment",
  "description": "根因的详细描述",
  "confidence": 0-1 之间的数字
}

只输出 JSON，不要输出其他内容。`

    const raw = await this.callLLM(prompt)
    return this.parseJSON<RootCause>(raw, ['rootCauseType', 'description', 'confidence'])
  }

  // ─── Stage 3: 优化建议 ──────────────────────────────────────

  /**
   * Stage 3: 优化建议
   *
   * 给出具体的修改方向和建议。
   */
  private async stage3_optimizationSuggestion(
    failure: FailureLog,
    stage1: FailurePattern,
    stage2: RootCause,
  ): Promise<OptimizationSuggestion> {
    const prompt = `你是一个 Skill 进化系统的优化建议专家。

## 任务
基于失败模式分析和根因分析，给出具体的优化建议。

## 失败模式分析
- 出错步骤: ${stage1.failedStep}
- 错误类型: ${stage1.errorType}
- 错误描述: ${stage1.errorDescription}

## 根因分析
- 根因类型: ${stage2.rootCauseType}
- 根因描述: ${stage2.description}
- 置信度: ${stage2.confidence}

## 上下文信息
- Skill ID: ${failure.skillId}
- 失败描述: ${failure.failure}

## 诊断分类选项
- threshold-misconfigured: 阈值参数配置不当
- strategy-inappropriate: 策略选择不合适
- missing-coverage: 缺少对某种情况的处理
- incorrect-logic: 逻辑错误
- performance-degradation: 性能退化

## 输出要求
请以 JSON 格式输出：
{
  "category": "上述分类之一",
  "severity": 1-5 的整数（1=轻微，5=严重）,
  "suggestedFix": "具体的修改建议，要可操作",
  "reasoning": "为什么这样修改的理由"
}

只输出 JSON，不要输出其他内容。`

    const raw = await this.callLLM(prompt)
    return this.parseJSON<OptimizationSuggestion>(raw, ['category', 'severity', 'suggestedFix', 'reasoning'])
  }

  // ─── 辅助方法 ───────────────────────────────────────────────

  /**
   * 调用 LLM
   */
  private async callLLM(prompt: string): Promise<string> {
    const callConfig: LLMCallConfig = {
      provider: this.config.provider,
      model: this.config.model,
      maxTokens: this.config.maxTokens,
      temperature: this.config.temperature,
      requestTimeout: this.config.timeout,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: prompt }],
        },
      ],
    }

    const result = await this.client.call(callConfig)

    const textContent = result.message.content.find(c => c.type === 'text')
    if (!textContent || textContent.type !== 'text') {
      throw new Error('LLM 返回结果中没有文本内容')
    }

    return textContent.text
  }

  /**
   * 解析 LLM 输出的 JSON
   */
  private parseJSON<T>(raw: string, requiredFields: string[]): T {
    const jsonMatch = raw.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new Error(`LLM 输出不是有效的 JSON: ${raw.slice(0, 200)}`)
    }

    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>

    // 验证必要字段
    for (const field of requiredFields) {
      if (!(field in parsed)) {
        throw new Error(`LLM 输出缺少必要字段: ${field}`)
      }
    }

    return parsed as T
  }

  /**
   * 格式化执行事件
   */
  private formatEvents(events: Array<{ skillId: string; eventType: string; input?: unknown; output?: unknown; duration?: number }>): string {
    return events
      .map((e, i) => `${i + 1}. [${e.skillId}] ${e.eventType}${e.duration ? ` (${e.duration}ms)` : ''}`)
      .join('\n')
  }

  /**
   * 截断过长的数据
   */
  private truncateForPrompt(data: unknown, maxLength: number = 300): string {
    if (data === undefined || data === null) return String(data)

    const str = typeof data === 'string' ? data : JSON.stringify(data)
    if (str.length <= maxLength) return str

    return str.slice(0, maxLength) + '...[truncated]'
  }
}