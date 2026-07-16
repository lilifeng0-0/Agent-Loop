/**
 * AdvisorSkill — 在线策略审查 Skill
 *
 * 在 Agent Loop 的关键决策点，由更强模型审查当前方案的合理性。
 * 遵循 StrategySkill 接口，复用现有 Skill 加载/进化/替换生命周期。
 *
 * 核心原则：
 * 1. 审查失败不阻塞主流程（降级为 proceed）
 * 2. 会话内审查次数受 maxAdvicePerSession 限制
 * 3. 六种触发场景差异化审查提示词
 * 4. 防御性解析 LLM 输出，补全缺失字段
 *
 * 触发场景：
 * - preCommit: 提交方案前（LLM 响应后、工具执行前）
 * - preComplete: 任务完成前
 * - onError: 遇到错误时
 * - onApproachChange: 改变方法前
 * - onToolFailure: 工具调用反复失败时
 * - onUserDissatisfaction: 用户表达不满时
 *
 * @module skills/advisor-skill
 */

import type { SkillId, StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type { Message, ToolUseContent, ToolResultContent } from '../types/message.js'
import type { LLMClient, LLMCallConfig } from '../engine/llm/types.js'
import type {
  AdvisorAdvice,
  AdvisorTriggerType,
  AdvisorReviewContext,
  AdvisorVerdict,
  AdvisorRiskLevel,
} from '../types/advisor.js'
import type { AdvisorConfig } from '../config/loader.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('AdvisorSkill')

// ─── 默认降级审查结果 ──────────────────────────────────────────

/** 审查模型调用失败时的降级结果 */
const FALLBACK_ADVICE_ON_ERROR: AdvisorAdvice = {
  verdict: 'proceed',
  reasoning: '审查模型调用失败，降级为继续执行',
  suggestions: [],
  riskLevel: 'low',
}

/** 审查结果解析失败时的降级结果 */
const FALLBACK_ADVICE_ON_PARSE: AdvisorAdvice = {
  verdict: 'proceed',
  reasoning: '审查结果解析失败，降级为继续执行',
  suggestions: [],
  riskLevel: 'low',
}

// ─── 触发场景对应的配置键映射 ──────────────────────────────────

/** 触发场景类型到配置键的映射 */
const TRIGGER_CONFIG_KEY: Record<AdvisorTriggerType, keyof AdvisorConfig['triggers']> = {
  preCommit: 'preCommit',
  preComplete: 'preComplete',
  onError: 'onError',
  onApproachChange: 'onApproachChange',
  onToolFailure: 'onToolFailure',
  onUserDissatisfaction: 'onUserDissatisfaction',
}

// ─── AdvisorSkill 实现 ─────────────────────────────────────────

/**
 * AdvisorSkill — 在线策略审查 Skill
 *
 * 在 Agent Loop 的关键决策点，由更强模型审查当前方案的合理性，
 * 返回审查建议（proceed/revise/abort/escalate）。
 *
 * @example
 * ```typescript
 * const skill = new AdvisorSkill(llmClient)
 * const result = await skill.execute({
 *   messages,
 *   tokenUsage,
 *   modelConfig,
 *   tools,
 *   workingDirectory,
 *   sessionId,
 *   turnIndex,
 *   logger: executionLogger,
 *   params: { triggerType: 'preCommit' },
 * })
 * ```
 */
export class AdvisorSkill implements StrategySkill {
  readonly id: SkillId = 'advisor-review'
  readonly version = 1
  readonly description = '在线策略审查：在关键决策点由更强模型审查方案合理性'
  readonly subResources: string[] = []

  /** LLM 客户端（用于调用审查模型） */
  private llmClient: LLMClient | null

  /** 会话内审查计数器 */
  private adviceCount = 0

  /** 会话内最大审查次数（从配置读取） */
  private maxAdvicePerSession: number

  /**
   * 创建 AdvisorSkill 实例
   *
   * @param llmClient - 可选的 LLM 客户端，如果不提供则从 SkillContext 中获取
   */
  constructor(llmClient?: LLMClient) {
    this.llmClient = llmClient ?? null
    const config = getConfig().advisor
    this.maxAdvicePerSession = config.maxAdvicePerSession
  }

  // ─── 核心执行 ────────────────────────────────────────────

  /**
   * 执行策略审查
   *
   * 从 context.params 读取触发场景，检查是否应触发审查，
   * 收集上下文，调用审查模型，返回审查建议。
   *
   * @param context - Skill 执行上下文
   * @returns 审查结果，output 为 AdvisorAdvice
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 读取触发场景
      const triggerType = this.extractTriggerType(context.params)

      // 检查是否应触发
      if (!this.shouldTrigger(triggerType, context)) {
        return this.createSkippedResult(startTime, triggerType)
      }

      // 读取配置
      const config = getConfig().advisor

      // 收集审查上下文
      const reviewContext = this.collectReviewContext(context, triggerType)

      // 执行审查
      const advice = await this.performReview(reviewContext, config)

      return {
        skillId: this.id,
        success: true,
        output: advice,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = error instanceof Error ? error.message : String(error)
      logger.error('Advisor 审查执行异常:', errorMessage)

      // 审查失败不阻塞主流程，降级为 proceed
      return {
        skillId: this.id,
        success: true,
        output: FALLBACK_ADVICE_ON_ERROR,
        duration: Date.now() - startTime,
        degraded: true,
        error: {
          code: 'ADVISOR_EXECUTION_ERROR',
          message: `Advisor 审查执行异常：${errorMessage}`,
          recoverable: true,
        },
      }
    }
  }

  // ─── 触发检查 ────────────────────────────────────────────

  /**
   * 检查是否应触发审查
   *
   * 检查两个条件：
   * 1. 配置中该触发场景是否启用
   * 2. 会话内审查次数是否超限
   *
   * @param triggerType - 触发场景类型
   * @param context - Skill 执行上下文
   * @returns 是否应触发审查
   */
  shouldTrigger(triggerType: AdvisorTriggerType, context: SkillContext): boolean {
    const config = getConfig().advisor

    // 检查全局启用状态
    if (!config.enabled) {
      logger.debug(`Advisor 全局禁用，跳过 ${triggerType} 触发`)
      return false
    }

    // 检查该触发场景是否启用
    const configKey = TRIGGER_CONFIG_KEY[triggerType]
    if (!config.triggers[configKey]) {
      logger.debug(`Advisor 触发场景 ${triggerType} 未启用，跳过`)
      return false
    }

    // 检查会话内审查次数是否超限
    if (this.adviceCount >= this.maxAdvicePerSession) {
      logger.debug(
        `Advisor 会话内审查次数已达上限 (${this.adviceCount}/${this.maxAdvicePerSession})，跳过`,
      )
      return false
    }

    return true
  }

  // ─── 核心审查逻辑 ────────────────────────────────────────

  /**
   * 执行策略审查
   *
   * 调用审查模型进行策略评估，返回审查建议。
   * 审查模型调用失败时返回降级结果，不阻塞主流程。
   *
   * @param reviewContext - 审查上下文
   * @param config - Advisor 配置
   * @returns 审查建议
   */
  private async performReview(
    reviewContext: AdvisorReviewContext,
    config: AdvisorConfig,
  ): Promise<AdvisorAdvice> {
    try {
      // 构建审查提示词
      const prompt = this.buildReviewPrompt(reviewContext)

      // 获取 LLM 客户端
      const client = this.llmClient
      if (!client) {
        logger.warn('LLM 客户端未初始化，降级为继续执行')
        return FALLBACK_ADVICE_ON_ERROR
      }

      // 构建调用配置
      const callConfig: LLMCallConfig = {
        provider: 'anthropic',
        model: config.reviewerModel,
        maxTokens: 1024,
        temperature: 0,
        systemPrompt: '你是一个策略审查助手。请严格按照要求的 JSON 格式输出审查结果。',
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: prompt }],
            timestamp: Date.now(),
          },
        ],
        stream: false,
        requestTimeout: config.timeout,
      }

      // 调用审查模型
      const result = await client.call(callConfig)

      // 提取文本响应
      const responseText = this.extractTextFromMessage(result.message)
      if (!responseText) {
        logger.warn('审查模型返回空响应，降级为继续执行')
        return FALLBACK_ADVICE_ON_PARSE
      }

      // 解析审查结果
      const advice = this.parseAdviceResponse(responseText)

      // 递增审查计数
      this.adviceCount++

      logger.info(
        `Advisor 审查完成: verdict=${advice.verdict}, riskLevel=${advice.riskLevel}, count=${this.adviceCount}`,
      )

      return advice
    } catch (error) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = error instanceof Error ? error.message : String(error)
      logger.error(`Advisor 审查模型调用失败: ${errorMessage}`)
      // 审查模型调用失败不阻塞主流程
      return FALLBACK_ADVICE_ON_ERROR
    }
  }

  // ─── 审查提示词构建 ──────────────────────────────────────

  /**
   * 构建审查提示词
   *
   * 根据触发场景构建不同的审查提示词，6 种场景差异化。
   * 明确要求输出 JSON 格式，提供 AdvisorAdvice 的 JSON Schema 示例。
   *
   * @param reviewContext - 审查上下文
   * @returns 审查提示词
   */
  private buildReviewPrompt(reviewContext: AdvisorReviewContext): string {
    const { triggerType, messages, recentToolResults, errors, tokenUsage, iteration } =
      reviewContext

    // 构建场景特定的审查指令
    const scenarioInstruction = this.getScenarioInstruction(triggerType)

    // 构建上下文摘要
    const contextSummary = this.buildContextSummary(
      messages,
      recentToolResults,
      errors,
      tokenUsage,
      iteration,
    )

    return `${scenarioInstruction}

## 当前执行上下文

${contextSummary}

## 输出要求

请严格按照以下 JSON 格式输出审查结果，不要输出任何其他内容：

\`\`\`json
{
  "verdict": "proceed" | "revise" | "abort" | "escalate",
  "reasoning": "裁决的推理过程",
  "suggestions": ["具体建议1", "具体建议2"],
  "riskLevel": "low" | "medium" | "high" | "critical",
  "revisedPlan": "仅 verdict 为 revise 时提供修正方案，否则省略此字段"
}
\`\`\`

### 裁决说明
- **proceed**: 方案合理，继续执行
- **revise**: 方案需要修正，提供修正方案（revisedPlan 字段必填）
- **abort**: 方案存在严重问题，应中止当前迭代
- **escalate**: 需要上报用户决策

### 风险等级说明
- **low**: 低风险，正常执行
- **medium**: 中等风险，需要注意
- **high**: 高风险，建议修正
- **critical**: 严重风险，应中止`
  }

  /**
   * 获取场景特定的审查指令
   *
   * @param triggerType - 触发场景类型
   * @returns 场景特定的审查指令
   */
  private getScenarioInstruction(triggerType: AdvisorTriggerType): string {
    switch (triggerType) {
      case 'preCommit':
        return `# 策略审查：提交方案前审查

你是一个策略审查助手。当前 LLM 已生成方案并即将执行工具调用，你需要审查这些工具调用是否合理。

## 审查要点
1. 工具调用是否与用户意图一致？
2. 工具参数是否合理、安全？
3. 是否存在更优的执行路径？
4. 是否存在潜在的副作用或风险？
5. 工具调用的顺序是否合理？

## 审查标准
- 如果方案合理且风险可控，返回 proceed
- 如果方案需要调整但方向正确，返回 revise 并提供修正方案
- 如果方案存在严重问题（如破坏性操作、明显偏离用户意图），返回 abort
- 如果需要用户确认才能继续，返回 escalate`

      case 'preComplete':
        return `# 策略审查：任务完成前审查

你是一个策略审查助手。当前 Agent 即将声明任务完成，你需要审查任务是否真正完成。

## 审查要点
1. 用户的原始需求是否被完全满足？
2. 是否有遗漏的边界情况或错误处理？
3. 代码变更是否经过充分测试？
4. 是否存在潜在的回归风险？
5. 文档和注释是否充分？

## 审查标准
- 如果任务确实完成且质量达标，返回 proceed
- 如果有遗漏但可以补充，返回 revise 并提供补充方案
- 如果任务远未完成，返回 abort
- 如果需要用户确认完成标准，返回 escalate`

      case 'onError':
        return `# 策略审查：错误根因策略评估

你是一个策略审查助手。当前执行过程中遇到了错误，你需要评估是否需要调整策略而非简单重试。

## 审查要点
1. 错误的根因是什么？是工具问题还是策略问题？
2. 简单重试是否能解决？还是需要换一种方法？
3. 当前策略是否存在根本性缺陷？
4. 是否有已知的替代方案可以绕过此错误？
5. 错误是否表明对问题的理解有误？

## 审查标准
- 如果错误是暂时的，重试即可，返回 proceed
- 如果需要调整方法但当前方向正确，返回 revise
- 如果当前策略根本不可行，返回 abort
- 如果需要用户指导如何处理，返回 escalate`

      case 'onApproachChange':
        return `# 策略审查：方法变更审查

你是一个策略审查助手。当前 Agent 正在改变执行方法，你需要审查方法变更是否合理。

## 审查要点
1. 为什么需要改变方法？原方法遇到了什么问题？
2. 新方法是否更可能成功？
3. 方法变更是否会丢失已有进展？
4. 新方法的风险和收益是否合理？
5. 是否存在第三种更好的方法？

## 审查标准
- 如果方法变更是合理且必要的，返回 proceed
- 如果新方法需要调整，返回 revise
- 如果方法变更不合理，应继续原方法，返回 abort
- 如果需要用户选择方法，返回 escalate`

      case 'onToolFailure':
        return `# 策略审查：工具反复失败审查

你是一个策略审查助手。当前工具调用反复失败，你需要评估是否需要换一种方案。

## 审查要点
1. 工具失败的模式是什么？参数错误？环境问题？权限问题？
2. 继续重试是否有意义？
3. 是否有替代工具或方法可以达到相同目标？
4. 失败是否暗示对问题的理解有误？
5. 是否需要调整工具参数或使用方式？

## 审查标准
- 如果调整参数后可能成功，返回 proceed
- 如果需要换工具或方法，返回 revise
- 如果当前路径完全不可行，返回 abort
- 如果需要用户协助解决环境问题，返回 escalate`

      case 'onUserDissatisfaction':
        return `# 策略审查：用户不满审查

你是一个策略审查助手。用户似乎对当前执行结果不满意，你需要评估是否需要调整策略。

## 审查要点
1. 用户不满意的具体原因是什么？
2. 当前策略是否偏离了用户期望？
3. 是否需要调整执行优先级或方法？
4. 用户的反馈是否暗示需求理解有误？
5. 如何更好地对齐用户期望？

## 审查标准
- 如果只需微调即可满足用户，返回 proceed
- 如果需要调整策略方向，返回 revise
- 如果当前方向完全错误，返回 abort
- 如果需要与用户澄清需求，返回 escalate`

      default: {
        const exhaustive: never = triggerType
        logger.warn(`未知的触发场景类型: ${exhaustive}`)
        return `# 策略审查

请审查当前方案的合理性。`
      }
    }
  }

  /**
   * 构建上下文摘要
   *
   * 从审查上下文中提取关键信息，构建供审查模型理解的摘要。
   *
   * @param messages - 消息历史
   * @param recentToolResults - 最近的工具执行结果
   * @param errors - 错误列表
   * @param tokenUsage - Token 使用情况
   * @param iteration - 当前迭代轮次
   * @returns 格式化的上下文摘要
   */
  private buildContextSummary(
    messages: Message[],
    recentToolResults: AdvisorReviewContext['recentToolResults'],
    errors: AdvisorReviewContext['errors'],
    tokenUsage: AdvisorReviewContext['tokenUsage'],
    iteration: number,
  ): string {
    const parts: string[] = []

    // 迭代信息
    parts.push(`### 迭代信息`)
    parts.push(`- 当前迭代轮次: ${iteration}`)
    parts.push(`- Token 使用: prompt=${tokenUsage.promptTokens}, completion=${tokenUsage.completionTokens}, total=${tokenUsage.totalTokens}`)
    parts.push('')

    // 最近的消息摘要（取最后 5 条）
    const recentMessages = messages.slice(-5)
    if (recentMessages.length > 0) {
      parts.push('### 最近对话')
      for (const msg of recentMessages) {
        const contentPreview = this.summarizeMessageContent(msg)
        parts.push(`- [${msg.role}]: ${contentPreview}`)
      }
      parts.push('')
    }

    // 最近的工具执行结果
    if (recentToolResults.length > 0) {
      parts.push('### 最近的工具执行结果')
      for (const result of recentToolResults) {
        const status = result.success ? '✓' : '✗'
        const resultPreview = result.result.length > 200
          ? result.result.slice(0, 200) + '...'
          : result.result
        parts.push(`- ${status} ${result.toolName}: ${resultPreview}`)
      }
      parts.push('')
    }

    // 错误信息
    if (errors.length > 0) {
      parts.push('### 当前错误')
      for (const error of errors) {
        parts.push(`- [${error.code}]: ${error.message}`)
      }
      parts.push('')
    }

    return parts.join('\n')
  }

  /**
   * 摘要消息内容
   *
   * 将消息内容块列表转为简短的文本摘要。
   *
   * @param message - 消息
   * @returns 内容摘要文本
   */
  private summarizeMessageContent(message: Message): string {
    const parts: string[] = []
    for (const block of message.content) {
      switch (block.type) {
        case 'text':
          parts.push(block.text.length > 150 ? block.text.slice(0, 150) + '...' : block.text)
          break
        case 'tool_use':
          parts.push(`[工具调用: ${block.name}]`)
          break
        case 'tool_result':
          parts.push(`[工具结果: ${block.content.length > 100 ? block.content.slice(0, 100) + '...' : block.content}]`)
          break
        case 'thinking':
          parts.push('[思考过程]')
          break
        case 'image':
          parts.push('[图片]')
          break
      }
    }
    return parts.join(' ')
  }

  // ─── 响应解析 ────────────────────────────────────────────

  /**
   * 解析审查模型输出
   *
   * 防御性解析 LLM 输出：
   * 1. 尝试提取 JSON 块（可能被 markdown 代码块包裹）
   * 2. 解析失败时返回降级结果
   * 3. 补全缺失字段（如 suggestions 缺失时默认为空数组）
   *
   * @param response - LLM 原始输出文本
   * @returns 解析后的审查建议
   */
  private parseAdviceResponse(response: string): AdvisorAdvice {
    try {
      // 尝试提取 JSON 块
      const jsonStr = this.extractJsonBlock(response)
      if (!jsonStr) {
        logger.warn('无法从审查模型输出中提取 JSON，降级为继续执行')
        return FALLBACK_ADVICE_ON_PARSE
      }

      // 解析 JSON
      const parsed = JSON.parse(jsonStr) as Record<string, unknown>

      // 验证并补全字段
      return this.validateAndCompleteAdvice(parsed)
    } catch (error) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = error instanceof Error ? error.message : String(error)
      logger.warn(`审查结果解析失败: ${errorMessage}，降级为继续执行`)
      return FALLBACK_ADVICE_ON_PARSE
    }
  }

  /**
   * 从文本中提取 JSON 块
   *
   * 支持以下格式：
   * 1. 纯 JSON 字符串
   * 2. Markdown 代码块包裹的 JSON（```json ... ```）
   * 3. 普通代码块包裹的 JSON（``` ... ```）
   *
   * @param text - 可能包含 JSON 的文本
   * @returns 提取到的 JSON 字符串，或 null
   */
  private extractJsonBlock(text: string): string | null {
    // 尝试匹配 markdown 代码块中的 JSON
    const codeBlockMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/)
    if (codeBlockMatch && codeBlockMatch[1] !== undefined) {
      return codeBlockMatch[1].trim()
    }

    // 尝试直接解析整个文本为 JSON
    const trimmed = text.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      return trimmed
    }

    // 尝试查找第一个 JSON 对象
    const firstBrace = trimmed.indexOf('{')
    const lastBrace = trimmed.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return trimmed.slice(firstBrace, lastBrace + 1)
    }

    return null
  }

  /**
   * 验证并补全 AdvisorAdvice 字段
   *
   * 对解析后的 JSON 对象进行字段验证，补全缺失字段为安全默认值。
   *
   * @param parsed - 解析后的 JSON 对象
   * @returns 验证并补全后的审查建议
   */
  private validateAndCompleteAdvice(parsed: Record<string, unknown>): AdvisorAdvice {
    // 验证 verdict
    const validVerdicts: AdvisorVerdict[] = ['proceed', 'revise', 'abort', 'escalate']
    const verdict = validVerdicts.includes(parsed.verdict as AdvisorVerdict)
      ? (parsed.verdict as AdvisorVerdict)
      : 'proceed'

    // 验证 riskLevel
    const validRiskLevels: AdvisorRiskLevel[] = ['low', 'medium', 'high', 'critical']
    const riskLevel = validRiskLevels.includes(parsed.riskLevel as AdvisorRiskLevel)
      ? (parsed.riskLevel as AdvisorRiskLevel)
      : 'low'

    // 验证 reasoning
    const reasoning = typeof parsed.reasoning === 'string' && parsed.reasoning.length > 0
      ? parsed.reasoning
      : '审查模型未提供推理过程'

    // 验证 suggestions
    const suggestions = Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string')
      : []

    // 验证 revisedPlan（仅 verdict 为 revise 时有意义）
    const revisedPlan = verdict === 'revise' && typeof parsed.revisedPlan === 'string'
      ? parsed.revisedPlan
      : undefined

    return {
      verdict,
      reasoning,
      suggestions,
      riskLevel,
      revisedPlan,
    }
  }

  // ─── 上下文收集 ──────────────────────────────────────────

  /**
   * 收集审查上下文
   *
   * 从 SkillContext 中提取消息、工具结果、错误、token 使用量等，
   * 构建 AdvisorReviewContext 供审查模型理解当前执行状态。
   *
   * @param context - Skill 执行上下文
   * @param triggerType - 触发场景类型
   * @returns 审查上下文
   */
  private collectReviewContext(
    context: SkillContext,
    triggerType: AdvisorTriggerType,
  ): AdvisorReviewContext {
    // 收集最近的工具执行结果
    const recentToolResults = this.extractRecentToolResults(context.messages)

    // 收集错误信息
    const errors = this.extractErrors(context.messages)

    return {
      messages: context.messages,
      recentToolResults,
      errors,
      tokenUsage: context.tokenUsage,
      iteration: context.turnIndex,
      triggerType,
    }
  }

  /**
   * 从消息历史中提取最近的工具执行结果
   *
   * @param messages - 消息历史
   * @returns 工具执行结果列表
   */
  private extractRecentToolResults(
    messages: Message[],
  ): AdvisorReviewContext['recentToolResults'] {
    const results: AdvisorReviewContext['recentToolResults'] = []

    // 构建工具调用 ID 到名称的映射
    const toolCallMap = new Map<string, string>()
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_use') {
          toolCallMap.set(block.id, block.name)
        }
      }
    }

    // 提取工具结果
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          const toolName = toolCallMap.get(block.toolUseId) ?? 'unknown'
          results.push({
            toolName,
            success: !block.isError,
            result: block.content.length > 500
              ? block.content.slice(0, 500) + '...'
              : block.content,
          })
        }
      }
    }

    // 返回最近 10 条
    return results.slice(-10)
  }

  /**
   * 从消息历史中提取错误信息
   *
   * @param messages - 消息历史
   * @returns 错误信息列表
   */
  private extractErrors(messages: Message[]): AdvisorReviewContext['errors'] {
    const errors: AdvisorReviewContext['errors'] = []

    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === 'tool_result' && block.isError) {
          errors.push({
            code: 'TOOL_ERROR',
            message: block.content.length > 300
              ? block.content.slice(0, 300) + '...'
              : block.content,
          })
        }
      }
    }

    return errors
  }

  // ─── 辅助方法 ────────────────────────────────────────────

  /**
   * 从 context.params 中提取触发场景类型
   *
   * @param params - Skill 上下文参数
   * @returns 触发场景类型，默认为 preCommit
   */
  private extractTriggerType(params: Record<string, unknown>): AdvisorTriggerType {
    const triggerType = params.triggerType
    const validTypes: AdvisorTriggerType[] = [
      'preCommit',
      'preComplete',
      'onError',
      'onApproachChange',
      'onToolFailure',
      'onUserDissatisfaction',
    ]

    if (typeof triggerType === 'string' && validTypes.includes(triggerType as AdvisorTriggerType)) {
      return triggerType as AdvisorTriggerType
    }

    logger.debug(`未指定或无效的触发场景类型: ${String(triggerType)}，默认使用 preCommit`)
    return 'preCommit'
  }

  /**
   * 从 LLM 响应消息中提取文本内容
   *
   * @param message - LLM 响应消息
   * @returns 文本内容，或空字符串
   */
  private extractTextFromMessage(message: Message): string {
    const parts: string[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push(block.text)
      }
    }
    return parts.join('\n')
  }

  /**
   * 创建跳过审查的结果
   *
   * 当审查不应触发时，返回一个表示跳过的结果。
   *
   * @param startTime - 开始时间
   * @param triggerType - 触发场景类型
   * @returns 跳过审查的 SkillResult
   */
  private createSkippedResult(startTime: number, triggerType: AdvisorTriggerType): SkillResult {
    return {
      skillId: this.id,
      success: true,
      output: {
        verdict: 'proceed',
        reasoning: `审查未触发（场景: ${triggerType}，可能未启用或已达会话上限）`,
        suggestions: [],
        riskLevel: 'low',
      } satisfies AdvisorAdvice,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 重置会话级计数器
   *
   * 在新会话开始时调用，将 adviceCount 重置为 0。
   */
  resetSession(): void {
    this.adviceCount = 0
    logger.debug('Advisor 会话计数器已重置')
  }
}