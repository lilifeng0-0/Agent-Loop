/**
 * OutputEvaluator — 输出质量评估器
 *
 * 评估 Skill 执行输出的质量，作为进化引擎的"真实反馈"来源。
 * 解决的核心问题：之前只有行为级反馈（用户做了什么），缺少结果级反馈（输出好不好）。
 *
 * 三层评估：
 * 1. 结构化校验：代码能否编译、JSON 是否合法、工具调用是否成功
 * 2. LLM-as-Judge：用另一个 LLM 评估输出质量（0-10 分）
 * 3. 综合评分：加权组合结构化分数和 LLM 分数
 *
 * @module evolution/evaluation/output-evaluator
 */

import type { SkillResult } from '../../types/context.js'
import type { LLMClient, LLMCallConfig } from '../../engine/llm/types.js'
import { createLogger } from '../../utils/logger.js'
import { QUALITY_THRESHOLDS } from '../../config/index.js'

const logger = createLogger('OutputEvaluator')

/** 输出质量评分 */
export interface QualityScore {
  /** 综合评分 0-1 */
  composite: number
  /** 结构化校验分数 0-1 */
  structure: number
  /** LLM 评估分数 0-1（如果没有 LLM 则为 null） */
  llmScore: number | null
  /** 评估详情 */
  details: QualityDetails
  /** 评估耗时（毫秒） */
  duration: number
}

/** 质量评估详情 */
export interface QualityDetails {
  /** 结构化校验项列表 */
  checks: QualityCheck[]
  /** LLM 评估反馈文本（如果有） */
  llmFeedback?: string
  /** 评估错误（如果评估过程出错） */
  error?: string
}

/** 单个结构化校验项 */
export interface QualityCheck {
  /** 校验名称 */
  name: string
  /** 是否通过 */
  passed: boolean
  /** 校验描述 */
  description: string
}

/** 输出质量评估器配置 */
export interface OutputEvaluatorConfig {
  /** 结构化校验权重（默认 0.4） */
  structureWeight?: number
  /** LLM 评估权重（默认 0.6） */
  llmWeight?: number
  /** 是否启用 LLM 评估（默认 true，无 LLM 客户端时自动禁用） */
  enableLLM?: boolean
  /** LLM 客户端 */
  llmClient?: LLMClient
  /** LLM Provider */
  llmProvider?: 'anthropic' | 'openai'
  /** LLM 模型名称 */
  llmModel?: string
  /** LLM 评估最大 token 数（默认 1024） */
  llmMaxTokens?: number
  /** LLM 评估温度（默认 0） */
  llmTemperature?: number
  /** LLM 调用超时（毫秒，默认 30000） */
  llmTimeout?: number
  /** 质量阈值（低于此值触发进化，默认 0.5） */
  qualityThreshold?: number
}

/** LLM-as-Judge 响应结构 */
interface LLMJudgeResponse {
  score: number
  feedback: string
}

/** LLM-as-Judge prompt 模板 */
const LLM_JUDGE_PROMPT = `你是一个 AI 输出质量评估专家。请评估以下 AI 助手的输出质量。

## 用户任务
{task}

## AI 输出
{output}

## 评分标准
1. 正确性：输出是否正确解决了用户的任务（0-10）
2. 完整性：输出是否完整，没有遗漏关键信息（0-10）
3. 简洁性：输出是否简洁，没有冗余内容（0-10）

## 输出要求
请以 JSON 格式输出：
{
  "score": 0-10 的整数,
  "feedback": "简要说明评分理由和改进建议"
}

只输出 JSON，不要输出其他内容。`

/**
 * 输出质量评估器
 *
 * 评估 Skill 执行输出的质量，提供结构化校验 + LLM-as-Judge + 综合评分三层评估。
 * LLM 调用失败时自动降级到仅结构化校验，不抛出错误。
 */
export class OutputEvaluator {
  /** 结构化校验权重 */
  private readonly structureWeight: number
  /** LLM 评估权重 */
  private readonly llmWeight: number
  /** 是否启用 LLM 评估 */
  private readonly enableLLM: boolean
  /** LLM 客户端 */
  private readonly llmClient?: LLMClient
  /** LLM Provider */
  private readonly llmProvider: 'anthropic' | 'openai'
  /** LLM 模型名称 */
  private readonly llmModel: string
  /** LLM 评估最大 token 数 */
  private readonly llmMaxTokens: number
  /** LLM 评估温度 */
  private readonly llmTemperature: number
  /** LLM 调用超时（毫秒） */
  private readonly llmTimeout: number
  /** 质量阈值 */
  private readonly qualityThreshold: number

  constructor(config?: OutputEvaluatorConfig) {
    this.structureWeight = config?.structureWeight ?? QUALITY_THRESHOLDS.STRUCTURE_WEIGHT
    this.llmWeight = config?.llmWeight ?? QUALITY_THRESHOLDS.LLM_WEIGHT
    this.llmClient = config?.llmClient
    this.llmProvider = config?.llmProvider ?? 'anthropic'
    this.llmModel = config?.llmModel ?? 'claude-sonnet-4-20250514'
    this.llmMaxTokens = config?.llmMaxTokens ?? QUALITY_THRESHOLDS.LLM_MAX_TOKENS
    this.llmTemperature = config?.llmTemperature ?? QUALITY_THRESHOLDS.LLM_TEMPERATURE
    this.llmTimeout = config?.llmTimeout ?? QUALITY_THRESHOLDS.LLM_TIMEOUT
    this.qualityThreshold = config?.qualityThreshold ?? QUALITY_THRESHOLDS.QUALITY_THRESHOLD

    // 无 LLM 客户端时自动禁用 LLM 评估
    this.enableLLM = (config?.enableLLM ?? true) && Boolean(this.llmClient)
  }

  /**
   * 评估 Skill 执行输出的质量
   *
   * 执行结构化校验 + LLM-as-Judge（如果启用），返回综合评分。
   * LLM 调用失败时降级到仅结构化校验，不抛出错误。
   *
   * @param task - 用户任务描述
   * @param output - Skill 执行结果
   * @returns 质量评分
   */
  async evaluate(task: string, output: SkillResult): Promise<QualityScore> {
    const startTime = Date.now()

    try {
      // 第一层：结构化校验
      const structureResult = this.evaluateStructure(output)
      const structureScore = structureResult.structure

      // 第二层：LLM-as-Judge（如果启用）
      let llmScore: number | null = null
      let llmFeedback: string | undefined

      if (this.enableLLM && this.llmClient) {
        try {
          const llmResult = await this.evaluateWithLLM(task, output)
          llmScore = llmResult.score
          llmFeedback = llmResult.feedback
        } catch (err) {
          // LLM 调用失败时降级到仅结构化校验
          logger.warn('LLM 评估失败，降级到仅结构化校验', err)
          structureResult.details.error = `LLM 评估降级: ${err instanceof Error ? err.message : String(err)}`
        }
      }

      // 第三层：综合评分
      const composite = this.computeCompositeScore(structureScore, llmScore)
      const duration = Date.now() - startTime

      return {
        composite,
        structure: structureScore,
        llmScore,
        details: {
          checks: structureResult.details.checks,
          llmFeedback,
          error: structureResult.details.error,
        },
        duration,
      }
    } catch (err) {
      const duration = Date.now() - startTime
      logger.error('输出质量评估异常', err)

      return {
        composite: 0,
        structure: 0,
        llmScore: null,
        details: {
          checks: [],
          error: `评估过程异常: ${err instanceof Error ? err.message : String(err)}`,
        },
        duration,
      }
    }
  }

  /**
   * 仅执行结构化校验（不调用 LLM，快速）
   *
   * 执行以下检查项：
   * - success-check: Skill 执行是否成功
   * - error-check: 是否有错误
   * - output-non-empty: 输出是否非空
   * - json-valid: 如果输出是 JSON，是否合法
   * - tool-success: 如果输出包含工具调用结果，工具是否执行成功
   * - code-compilable: 如果输出是代码，是否可以基本解析
   *
   * @param output - Skill 执行结果
   * @returns 质量评分（仅结构化部分）
   */
  evaluateStructure(output: SkillResult): QualityScore {
    const checks: QualityCheck[] = []

    // 1. success-check: Skill 执行是否成功
    checks.push({
      name: 'success-check',
      passed: output.success,
      description: 'Skill 执行是否成功',
    })

    // 2. error-check: 是否有错误
    checks.push({
      name: 'error-check',
      passed: !output.error,
      description: '执行过程是否有错误',
    })

    // 3. output-non-empty: 输出是否非空
    const outputNonEmpty = this.isOutputNonEmpty(output.output)
    checks.push({
      name: 'output-non-empty',
      passed: outputNonEmpty,
      description: '输出是否非空',
    })

    // 4. json-valid: 如果输出是 JSON，是否合法
    const jsonValid = this.isJsonValid(output.output)
    checks.push({
      name: 'json-valid',
      passed: jsonValid.passed,
      description: jsonValid.description,
    })

    // 5. tool-success: 如果输出包含工具调用结果，工具是否执行成功
    const toolSuccess = this.isToolCallSuccessful(output.output)
    checks.push({
      name: 'tool-success',
      passed: toolSuccess.passed,
      description: toolSuccess.description,
    })

    // 6. code-compilable: 如果输出是代码，是否可以基本解析
    const codeCompilable = this.isCodeParsable(output.output)
    checks.push({
      name: 'code-compilable',
      passed: codeCompilable.passed,
      description: codeCompilable.description,
    })

    // 计算结构化分数
    const passedCount = checks.filter(c => c.passed).length
    const structureScore = checks.length > 0 ? passedCount / checks.length : 0

    return {
      composite: structureScore, // 仅结构化时，综合分数等于结构化分数
      structure: structureScore,
      llmScore: null,
      details: {
        checks,
      },
      duration: 0,
    }
  }

  /**
   * 使用 LLM-as-Judge 评估输出质量
   *
   * 通过 LLM 对输出进行正确性、完整性、简洁性三维度评估。
   * 返回 0-1 的归一化分数和反馈文本。
   *
   * @param task - 用户任务描述
   * @param output - Skill 执行结果
   * @returns LLM 评估结果（score 归一化到 0-1）
   */
  async evaluateWithLLM(task: string, output: SkillResult): Promise<{ score: number; feedback: string }> {
    if (!this.llmClient) {
      throw new Error('LLM 客户端未配置，无法执行 LLM 评估')
    }

    // 构造评估 prompt
    const outputText = this.serializeOutput(output.output)
    const prompt = LLM_JUDGE_PROMPT
      .replace('{task}', task)
      .replace('{output}', outputText)

    // 构造 LLM 调用配置
    const callConfig: LLMCallConfig = {
      provider: this.llmProvider,
      model: this.llmModel,
      maxTokens: this.llmMaxTokens,
      temperature: this.llmTemperature,
      requestTimeout: this.llmTimeout,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: prompt }],
        },
      ],
    }

    logger.debug('调用 LLM-as-Judge', { model: this.llmModel, task: task.substring(0, 100) })

    const result = await this.llmClient.call(callConfig)

    // 解析 LLM 响应
    const responseText = this.extractTextFromMessage(result.message)
    const parsed = this.parseLLMJudgeResponse(responseText)

    // 归一化分数到 0-1
    const normalizedScore = Math.max(0, Math.min(1, parsed.score / 10))

    return {
      score: normalizedScore,
      feedback: parsed.feedback,
    }
  }

  /**
   * 判断质量是否低于阈值（应触发进化）
   *
   * @param score - 质量评分
   * @returns 是否低于阈值
   */
  isLowQuality(score: QualityScore): boolean {
    return score.composite < this.qualityThreshold
  }

  /**
   * 计算综合评分
   *
   * 加权组合结构化分数和 LLM 分数：
   * - 有 LLM 分数时：composite = structureWeight * structure + llmWeight * llmScore
   * - 无 LLM 分数时：composite = structure
   *
   * @param structureScore - 结构化校验分数
   * @param llmScore - LLM 评估分数（可能为 null）
   * @returns 综合评分
   */
  private computeCompositeScore(structureScore: number, llmScore: number | null): number {
    if (llmScore !== null) {
      return this.structureWeight * structureScore + this.llmWeight * llmScore
    }
    return structureScore
  }

  /**
   * 检查输出是否非空
   */
  private isOutputNonEmpty(output: unknown): boolean {
    if (output === null || output === undefined) return false
    if (typeof output === 'string') return output.trim().length > 0
    if (Array.isArray(output)) return output.length > 0
    if (typeof output === 'object') return Object.keys(output as Record<string, unknown>).length > 0
    if (typeof output === 'number' || typeof output === 'boolean') return true
    return false
  }

  /**
   * 检查输出是否为合法 JSON
   *
   * 如果输出看起来像 JSON（以 { 或 [ 开头），则验证其合法性。
   * 如果输出不是 JSON 格式，则跳过此检查（通过）。
   */
  private isJsonValid(output: unknown): { passed: boolean; description: string } {
    const text = this.serializeOutput(output)

    // 检测是否看起来像 JSON
    const trimmed = text.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return { passed: true, description: '输出不是 JSON 格式，跳过校验' }
    }

    try {
      JSON.parse(trimmed)
      return { passed: true, description: 'JSON 格式合法' }
    } catch {
      return { passed: false, description: 'JSON 格式不合法' }
    }
  }

  /**
   * 检查工具调用是否成功
   *
   * 如果输出包含工具调用结果（tool_result 或类似结构），
   * 检查是否有失败的调用。
   * 如果输出不包含工具调用结果，则跳过此检查（通过）。
   */
  private isToolCallSuccessful(output: unknown): { passed: boolean; description: string } {
    if (output === null || output === undefined) {
      return { passed: true, description: '输出不包含工具调用结果，跳过校验' }
    }

    // 处理对象类型的输出
    if (typeof output === 'object' && !Array.isArray(output)) {
      const obj = output as Record<string, unknown>

      // 检查是否有 toolResults 字段
      if (obj.toolResults && Array.isArray(obj.toolResults)) {
        const hasFailure = (obj.toolResults as Array<Record<string, unknown>>).some(
          (r) => r.success === false || r.error !== undefined
        )
        return {
          passed: !hasFailure,
          description: hasFailure ? '存在失败的工具调用' : '所有工具调用成功',
        }
      }

      // 检查是否有 toolCalls 字段
      if (obj.toolCalls && Array.isArray(obj.toolCalls)) {
        const hasFailure = (obj.toolCalls as Array<Record<string, unknown>>).some(
          (r) => r.success === false || r.error !== undefined
        )
        return {
          passed: !hasFailure,
          description: hasFailure ? '存在失败的工具调用' : '所有工具调用成功',
        }
      }

      // 检查是否有 results 字段
      if (obj.results && Array.isArray(obj.results)) {
        const hasFailure = (obj.results as Array<Record<string, unknown>>).some(
          (r) => r.success === false || r.error !== undefined
        )
        return {
          passed: !hasFailure,
          description: hasFailure ? '存在失败的工具调用' : '所有工具调用成功',
        }
      }
    }

    // 处理字符串类型的输出（尝试解析为 JSON）
    if (typeof output === 'string') {
      const trimmed = output.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed)
          return this.isToolCallSuccessful(parsed)
        } catch {
          // JSON 解析失败，不是工具调用结果
          console.debug('[OutputEvaluator] String looks like JSON but parse failed, treating as non-tool-call output')
        }
      }
    }

    return { passed: true, description: '输出不包含工具调用结果，跳过校验' }
  }

  /**
   * 检查代码是否可以基本解析
   *
   * 如果输出看起来像代码（包含常见代码模式），则做基本的括号匹配检查。
   * 不实际编译，只做语法层面的快速检查。
   * 如果输出不是代码格式，则跳过此检查（通过）。
   */
  private isCodeParsable(output: unknown): { passed: boolean; description: string } {
    const text = this.serializeOutput(output)

    // 检测是否看起来像代码
    if (!this.looksLikeCode(text)) {
      return { passed: true, description: '输出不是代码格式，跳过校验' }
    }

    // 基本括号匹配检查
    const bracketResult = this.checkBracketBalance(text)
    if (!bracketResult.balanced) {
      return { passed: false, description: `代码括号不匹配: ${bracketResult.reason}` }
    }

    return { passed: true, description: '代码基本解析通过' }
  }

  /**
   * 检测文本是否看起来像代码
   *
   * 通过常见代码模式判断：函数定义、类定义、import 语句、括号块等。
   */
  private looksLikeCode(text: string): boolean {
    const codePatterns = [
      /\bfunction\b/,
      /\bclass\b/,
      /\bimport\b/,
      /\bexport\b/,
      /\bconst\b/,
      /\blet\b/,
      /\bvar\b/,
      /\bdef\b/,
      /\breturn\b/,
      /=>/,
      /\{[\s\S]*\}/,
    ]

    const matchCount = codePatterns.filter(p => p.test(text)).length
    return matchCount >= 2
  }

  /**
   * 检查括号是否平衡
   *
   * 检查圆括号、方括号、花括号的匹配情况。
   * 忽略字符串和注释中的括号。
   */
  private checkBracketBalance(text: string): { balanced: boolean; reason: string } {
    const pairs: Record<string, string> = {
      '(': ')',
      '[': ']',
      '{': '}',
    }
    const openBrackets = Object.keys(pairs)
    const closeBrackets = Object.values(pairs)

    const stack: string[] = []
    let inString: string | null = null
    let escaped = false

    for (let i = 0; i < text.length; i++) {
      const char = text[i]!

      // 处理转义字符
      if (escaped) {
        escaped = false
        continue
      }

      if (char === '\\') {
        escaped = true
        continue
      }

      // 处理字符串
      if (char === '"' || char === "'" || char === '`') {
        if (inString === char) {
          inString = null
        } else if (inString === null) {
          inString = char
        }
        continue
      }

      // 在字符串内跳过
      if (inString !== null) continue

      // 处理括号
      if (openBrackets.includes(char)) {
        stack.push(char)
      } else if (closeBrackets.includes(char)) {
        if (stack.length === 0) {
          return { balanced: false, reason: `多余的闭合括号 '${char}'` }
        }
        const lastOpen = stack.pop()!
        if (pairs[lastOpen] !== char) {
          return { balanced: false, reason: `括号不匹配: '${lastOpen}' 与 '${char}'` }
        }
      }
    }

    if (stack.length > 0) {
      return { balanced: false, reason: `未闭合的括号: ${stack.map(b => `'${b}'`).join(', ')}` }
    }

    return { balanced: true, reason: '' }
  }

  /**
   * 序列化输出为字符串
   *
   * 将各种类型的输出转换为字符串表示，用于 prompt 构造和文本检查。
   */
  private serializeOutput(output: unknown): string {
    if (output === null) return 'null'
    if (output === undefined) return 'undefined'
    if (typeof output === 'string') return output
    if (typeof output === 'number' || typeof output === 'boolean') return String(output)
    try {
      return JSON.stringify(output, null, 2)
    } catch {
      return String(output)
    }
  }

  /**
   * 从 Message 中提取文本内容
   */
  private extractTextFromMessage(message: { content: unknown }): string {
    if (typeof message.content === 'string') {
      return message.content
    }

    // 处理 content block 数组
    if (Array.isArray(message.content)) {
      return message.content
        .filter((block: unknown) => typeof block === 'object' && block !== null && 'text' in (block as Record<string, unknown>))
        .map((block: unknown) => (block as { text: string }).text)
        .join('')
    }

    return String(message.content)
  }

  /**
   * 解析 LLM-as-Judge 的 JSON 响应
   *
   * 尝试从 LLM 响应中提取 JSON 格式的评分结果。
   * 支持直接 JSON 和被 markdown 代码块包裹的 JSON。
   */
  private parseLLMJudgeResponse(text: string): LLMJudgeResponse {
    // 尝试提取 markdown 代码块中的 JSON
    const codeBlockMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/)
    const jsonText = codeBlockMatch ? (codeBlockMatch[1] ?? '').trim() : text.trim()

    try {
      const parsed = JSON.parse(jsonText)
      const score = typeof parsed.score === 'number'
        ? Math.max(0, Math.min(10, Math.round(parsed.score)))
        : 5
      const feedback = typeof parsed.feedback === 'string'
        ? parsed.feedback
        : 'LLM 未提供反馈'

      return { score, feedback }
    } catch {
      // JSON 解析失败，尝试从文本中提取分数
      const scoreMatch = text.match(/"score"\s*:\s*(\d+)/)
      const feedbackMatch = text.match(/"feedback"\s*:\s*"([^"]*)"/)

      if (scoreMatch) {
        return {
          score: Math.max(0, Math.min(10, parseInt(scoreMatch[1] ?? '5', 10))),
          feedback: feedbackMatch ? (feedbackMatch[1] ?? 'LLM 响应格式异常，已提取部分结果') : 'LLM 响应格式异常，已提取部分结果',
        }
      }

      logger.warn('无法解析 LLM-as-Judge 响应，使用默认分数', { text: text.substring(0, 200) })
      return {
        score: 5,
        feedback: 'LLM 响应格式异常，使用默认中间分数',
      }
    }
  }
}