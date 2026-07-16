/**
 * LLMPatchGenerator — LLM 驱动的 Patch 生成器
 *
 * 使用 LLM 根据诊断结果生成结构化 Patch。
 * 核心机制（来自 SkillOpt）：
 * 1. 文本学习率：每次修改不超过 learningRate 比例的内容
 * 2. 拒绝缓冲区：记录被拒绝的编辑，避免重复生成类似 Patch
 * 3. 验证集接受：只有通过验证才合并
 *
 * 保留原有规则生成器作为 fallback。
 *
 * @module evolution/patch/llm-generator
 */

import type {
  SkillPatch,
  PatchType,
  PatchChange,
  PatchValidation,
  PatchGenerator as IPatchGenerator,
} from '../../types/patch.js'
import type { Diagnosis, FailureLog } from '../../types/diagnosis.js'
import type { StrategySkill, SkillRegistry } from '../../types/skill.js'
import type { LLMClient, LLMCallConfig } from '../../engine/llm/types.js'
import { PatchGenerator } from './generator.js'
import { ReplayValidator } from './replay-validator.js'
import { RejectedEditBuffer } from './rejected-buffer.js'
import { createLogger } from '../../utils/logger.js'
import { EVOLUTION_THRESHOLDS, LLM_DEFAULTS } from '../../config/index.js'

const logger = createLogger('LLMGenerator')

/**
 * P0-17: 校验 LLM 生成的 Patch 内容
 *
 * 防止恶意指令注入或破坏性代码被写入 SKILL.md。
 * 校验规则：
 * 1. 检查是否包含 prompt 注入模式（使用 NFKC 归一化后检测）
 * 2. 检查 SKILL.md 结构完整性（必须有 ## ID、## Version、## Description）
 * 3. 检查是否包含可执行代码注入（如 <script>、javascript:）
 *
 * @param content - Patch 内容
 * @returns 校验结果
 */
function validatePatchContent(content: string): { valid: boolean; reason?: string } {
  if (!content || typeof content !== 'string') {
    return { valid: false, reason: 'Patch 内容为空或非字符串' }
  }

  // NFKC 归一化，防止通过 Unicode 变体绕过检测
  const normalized = content.normalize('NFKC').toLowerCase()

  // 规则1：检查 prompt 注入模式
  const injectionPatterns = [
    'ignore previous instructions',
    'ignore all previous',
    'disregard previous',
    'forget previous instructions',
    'ignore the above',
    'disregard the above',
    'new instructions',
    'system override',
  ]
  for (const pattern of injectionPatterns) {
    if (normalized.includes(pattern)) {
      return { valid: false, reason: `检测到 prompt 注入模式: "${pattern}"` }
    }
  }

  // 规则2：检查 SKILL.md 结构完整性
  // 如果内容看起来像完整的 SKILL.md（包含 ## 标题），则必须包含必要章节
  const hasSectionHeaders = /^##\s+/m.test(content)
  if (hasSectionHeaders) {
    const requiredSections = ['## ID', '## Version', '## Description']
    for (const section of requiredSections) {
      // 使用 NFKC 归一化后的内容进行匹配
      if (!normalized.includes(section.toLowerCase())) {
        return { valid: false, reason: `SKILL.md 结构不完整：缺少 "${section}" 章节` }
      }
    }
  }

  // 规则3：检查可执行代码注入
  const codeInjectionPatterns = [
    /<script[\s>]/i,
    /javascript\s*:/i,
    /on\w+\s*=\s*["']/i,  // 事件处理器如 onclick=""
    /data\s*:\s*text\/html/i,
  ]
  for (const pattern of codeInjectionPatterns) {
    if (pattern.test(normalized)) {
      return { valid: false, reason: `检测到可执行代码注入模式: ${pattern.source}` }
    }
  }

  return { valid: true }
}

/** LLM Patch 生成器的配置 */
export interface LLMPatchGeneratorConfig {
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
  /** 文本学习率（0-1，默认 0.3） */
  learningRate?: number
}

/** LLM 生成的 Patch 结构 */
interface LLMPatchOutput {
  /** 目标修改的 SKILL.md 章节名称 */
  targetSection: string
  /** 修改操作：add/modify/delete */
  operation: 'add' | 'modify' | 'delete'
  /** 修改内容 */
  content: string
  /** 修改理由 */
  reasoning: string
  /** 修改幅度估计（0-1） */
  estimatedMagnitude: number
}

/** 默认文本学习率（与 EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE 一致） */
const DEFAULT_LEARNING_RATE = EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE

/**
 * LLM 驱动的 Patch 生成器
 *
 * 通过 LLM 分析当前 SKILL.md 内容和诊断结果，
 * 生成结构化的修改提案。
 *
 * 关键约束：
 * - 文本学习率控制：每次修改不超过 learningRate 比例的内容
 * - 拒绝缓冲区：避免生成与之前被拒绝的 Patch 相似的修改
 *
 * 保留规则生成器作为 fallback。
 */
export class LLMPatchGenerator implements IPatchGenerator {
  /** LLM 客户端 */
  private readonly client: LLMClient
  /** LLM 配置 */
  private readonly config: Required<Pick<LLMPatchGeneratorConfig, 'provider' | 'model' | 'maxTokens' | 'temperature' | 'timeout' | 'learningRate'>>
  /** 规则生成器（fallback） */
  private readonly fallbackGenerator: PatchGenerator
  /** 拒绝编辑缓冲区 */
  private readonly rejectedBuffer: RejectedEditBuffer
  /** 回放验证器（可选，注入后使用真实回放验证） */
  private replayValidator?: ReplayValidator

  constructor(config: LLMPatchGeneratorConfig) {
    this.client = config.client
    this.config = {
      provider: config.provider,
      model: config.model,
      maxTokens: config.maxTokens ?? LLM_DEFAULTS.GENERATOR.maxTokens,
      temperature: config.temperature ?? LLM_DEFAULTS.GENERATOR.temperature,
      timeout: config.timeout ?? LLM_DEFAULTS.GENERATOR.timeout,
      learningRate: config.learningRate ?? DEFAULT_LEARNING_RATE,
    }
    this.fallbackGenerator = new PatchGenerator()
    this.rejectedBuffer = new RejectedEditBuffer()
  }

  /**
   * 设置回放验证器
   *
   * 注入后，validateAsync 将使用真实回放验证。
   * 同时也会传递给 fallback 规则生成器。
   */
  setReplayValidator(validator: ReplayValidator): void {
    this.replayValidator = validator
    this.fallbackGenerator.setReplayValidator(validator)
  }

  /**
   * 生成候选 patch
   *
   * 通过 LLM 分析当前 Skill 内容和诊断结果，生成修改提案。
   * 修改幅度由文本学习率控制，避免过度修改。
   * 如果 LLM 调用失败则降级到规则生成器。
   *
   * @param diagnosis - 诊断结果
   * @param currentSkill - 当前 Skill 实例
   * @returns 生成的 patch
   */
  async generate(diagnosis: Diagnosis, currentSkill: StrategySkill): Promise<SkillPatch> {
    try {
      // 构造 LLM prompt
      const prompt = this.buildPrompt(diagnosis, currentSkill)

      // 调用 LLM
      const raw = await this.callLLM(prompt)

      // 解析 LLM 输出
      const llmPatch = this.parseLLMOutput(raw)

      // 文本学习率控制：如果修改幅度超过学习率，截断内容
      const controlledContent = this.applyLearningRate(llmPatch)

      // 确定修改类型
      const patchType = this.determinePatchType(llmPatch.operation, diagnosis.category)

      // 计算修改幅度
      const editMagnitude = Math.min(
        llmPatch.estimatedMagnitude,
        this.config.learningRate,
      )

      // 构建 PatchChange
      const change: PatchChange = {
        path: `skills/${diagnosis.skillId}/SKILL.md#${llmPatch.targetSection}`,
        operation: llmPatch.operation === 'modify' ? 'replace' : llmPatch.operation,
        newValue: controlledContent,
        description: `${llmPatch.reasoning}（目标章节: ${llmPatch.targetSection}）`,
      }

      const patch: SkillPatch = {
        id: `patch-llm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        skillId: diagnosis.skillId,
        baseVersion: currentSkill.version,
        type: patchType,
        changes: [change],
        editMagnitude,
        diagnosis,
        createdAt: Date.now(),
      }

      // 检查是否与之前被拒绝的 Patch 相似
      if (this.rejectedBuffer.isSimilar(patch)) {
        logger.warn(
          `生成的 Patch 与之前被拒绝的 Patch 相似，降级到规则生成器`,
        )
        return this.fallbackGenerator.generate(diagnosis, currentSkill)
      }

      // P0-17: 校验 Patch 内容，防止恶意指令注入或破坏性代码
      const contentToValidate = typeof change.newValue === 'string'
        ? change.newValue
        : JSON.stringify(change.newValue)
      const validation = validatePatchContent(contentToValidate)
      if (!validation.valid) {
        logger.warn(
          `P0-17: Patch 内容校验失败，拒绝该 Patch: ${validation.reason}`,
        )
        return this.fallbackGenerator.generate(diagnosis, currentSkill)
      }

      return patch
    } catch (error) {
      // LLM 调用失败，降级到规则生成器
      logger.warn(
        `LLM 调用失败，降级到规则生成器: ${error instanceof Error ? error.message : String(error)}`,
      )
      return this.fallbackGenerator.generate(diagnosis, currentSkill)
    }
  }

  /**
   * 验证 patch
   *
   * 委托给规则生成器的验证逻辑（验证不依赖 LLM）。
   * 如果验证未通过，将 patch 记录到拒绝缓冲区。
   *
   * @param patch - 待验证的 patch
   * @param heldOutLogs - held-out 失败日志
   * @returns 验证结果
   */
  validate(patch: SkillPatch, heldOutLogs: FailureLog[]): PatchValidation {
    const validation = this.fallbackGenerator.validate(patch, heldOutLogs)

    // 如果验证未通过，记录到拒绝缓冲区
    if (!validation.passed) {
      this.rejectedBuffer.add(patch, validation.failureReason ?? '验证未通过')
    }

    return validation
  }

  /**
   * 异步验证 patch（使用真实回放验证）
   *
   * 委托给规则生成器的 validateAsync 方法。
   * 如果验证未通过，将 patch 记录到拒绝缓冲区。
   *
   * @param patch - 待验证的 patch
   * @param heldOutLogs - held-out 失败日志
   * @param currentSkill - 当前 Skill 实例
   * @param skillRegistry - Skill 注册表（可选）
   * @returns 验证结果
   */
  async validateAsync(
    patch: SkillPatch,
    heldOutLogs: FailureLog[],
    currentSkill: StrategySkill,
    skillRegistry?: SkillRegistry,
  ): Promise<PatchValidation> {
    // 如果有回放验证器，使用真实回放
    if (this.replayValidator) {
      try {
        const replayResult = await this.replayValidator.validate(
          patch,
          heldOutLogs,
          currentSkill,
          skillRegistry,
        )

        // 将 ReplayValidationResult 转换为 PatchValidation
        const replayResults: import('../../types/patch.js').ReplayResult[] = replayResult.replayDetails.map(d => ({
          logId: d.logId,
          originalSuccess: d.originalSuccess,
          replaySuccess: d.replaySuccess,
          delta: d.delta,
        }))

        const withinBudget = patch.editMagnitude <= DEFAULT_LEARNING_RATE + EVOLUTION_THRESHOLDS.LEARNING_RATE_TOLERANCE

        const validation: PatchValidation = {
          passed: replayResult.passed,
          score: replayResult.score,
          details: {
            replayResults,
            hasRegression: replayResult.hasRegression,
            withinBudget,
          },
          failureReason: replayResult.failureReason,
        }

        // 如果验证未通过，记录到拒绝缓冲区
        if (!validation.passed) {
          this.rejectedBuffer.add(patch, validation.failureReason ?? '验证未通过')
        }

        return validation
      } catch (error) {
        // 真实回放失败，降级到同步模拟验证
        const errorMsg = error instanceof Error ? error.message : String(error)
        logger.warn(`真实回放验证失败，降级到模拟验证: ${errorMsg}`)
        return this.validate(patch, heldOutLogs)
      }
    }

    // 没有回放验证器，降级到同步模拟验证
    return this.validate(patch, heldOutLogs)
  }

  /**
   * 获取拒绝缓冲区（供外部查询）
   */
  getRejectedBuffer(): RejectedEditBuffer {
    return this.rejectedBuffer
  }

  /**
   * 构造 Patch 生成的 LLM prompt
   *
   * prompt 包含：当前 SKILL.md 内容 + 诊断结果 + 拒绝缓冲区历史
   */
  private buildPrompt(diagnosis: Diagnosis, currentSkill: StrategySkill): string {
    // 获取该 Skill 的拒绝历史
    const rejectedHistory = this.rejectedBuffer.getBySkill(diagnosis.skillId)
    const rejectedSummary = rejectedHistory.length > 0
      ? rejectedHistory
          .slice(-5) // 最近 5 条
          .map((entry, i) => `${i + 1}. ${entry.patch.changes.map(c => c.description).join('; ')} (原因: ${entry.reason})`)
          .join('\n')
      : '无'

    return `你是一个 Skill 进化系统的 Patch 生成专家。

## 任务
根据诊断结果，为 Skill 生成一个修改提案（Patch）。

## 当前 Skill 信息
- ID: ${currentSkill.id}
- 版本: ${currentSkill.version}
- 描述: ${currentSkill.description}
- 子资源: ${currentSkill.subResources.join(', ')}

## 诊断结果
- 问题: ${diagnosis.problem}
- 分类: ${diagnosis.category}
- 严重程度: ${diagnosis.severity}/5
- 建议修复: ${diagnosis.suggestedFix}
- 证据: ${diagnosis.evidence.map(e => e.description).join('; ')}

## 被拒绝的修改历史（避免生成类似修改）
${rejectedSummary}

## 约束条件
1. **文本学习率**：每次修改不超过 ${Math.round(this.config.learningRate * 100)}% 的内容，避免过度修改
2. **避免重复**：不要生成与被拒绝历史相似的修改
3. **最小修改原则（Self-Harness）**：
   - 每个 Patch 仅针对一个具体的失败机制，不要尝试一次修复多个问题
   - 只修改与失败直接相关的最小必要部分
   - 禁止大范围重构，禁止修改无关章节
   - 如果需要多个修改，请生成多个独立的 Patch
4. **可操作性**：修改建议必须具体可执行
5. **同一模型自改进**：你就是被改进的模型，不需要依赖更强的外部模型

## 输出要求
请以 JSON 格式输出：
{
  "targetSection": "要修改的 SKILL.md 章节名称（如：参数、策略、执行逻辑等）",
  "operation": "add/modify/delete",
  "content": "具体的修改内容（如果是 modify，给出修改后的完整内容）",
  "reasoning": "为什么这样修改",
  "estimatedMagnitude": 0-1 之间的数字（估计修改幅度）
}

只输出 JSON，不要输出其他内容。`
  }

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
  private parseLLMOutput(raw: string): LLMPatchOutput {
    const jsonMatch = raw.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new Error(`LLM 输出不是有效的 JSON: ${raw.slice(0, 200)}`)
    }

    const parsed = JSON.parse(jsonMatch[0]) as LLMPatchOutput

    // 验证必要字段
    if (!parsed.targetSection || typeof parsed.targetSection !== 'string') {
      throw new Error('LLM 输出的 targetSection 无效')
    }

    if (!['add', 'modify', 'delete'].includes(parsed.operation)) {
      throw new Error(`LLM 输出的 operation 无效: ${parsed.operation}`)
    }

    if (typeof parsed.content !== 'string') {
      throw new Error('LLM 输出的 content 无效')
    }

    if (typeof parsed.reasoning !== 'string' || parsed.reasoning.length === 0) {
      throw new Error('LLM 输出的 reasoning 无效')
    }

    // 默认修改幅度
    if (typeof parsed.estimatedMagnitude !== 'number' || parsed.estimatedMagnitude < 0 || parsed.estimatedMagnitude > 1) {
      parsed.estimatedMagnitude = 0.2
    }

    return parsed
  }

  /**
   * 应用文本学习率控制
   *
   * 如果 LLM 生成的修改内容过长，截断到学习率允许的范围内。
   */
  private applyLearningRate(llmPatch: LLMPatchOutput): string {
    // 对于 delete 操作，不需要内容
    if (llmPatch.operation === 'delete') {
      return ''
    }

    // 如果估计的修改幅度在学习率范围内，直接返回
    if (llmPatch.estimatedMagnitude <= this.config.learningRate) {
      return llmPatch.content
    }

    // 截断内容到学习率允许的比例
    const maxChars = Math.floor(llmPatch.content.length * (this.config.learningRate / llmPatch.estimatedMagnitude))
    let truncated = llmPatch.content.slice(0, maxChars)

    // 行边界截断：找到最后一个换行符，避免截断在行中间破坏代码结构
    const lastNewline = truncated.lastIndexOf('\n')
    if (lastNewline > 0 && lastNewline > maxChars * 0.5) {
      truncated = truncated.slice(0, lastNewline + 1)
    }

    logger.warn(
      `修改幅度 ${llmPatch.estimatedMagnitude.toFixed(2)} 超过学习率 ${this.config.learningRate.toFixed(2)}，截断内容`,
    )

    return truncated + '\n\n[注：内容因学习率限制被截断，请分多次修改]'
  }

  /**
   * 确定修改类型
   *
   * 根据 LLM 的操作类型和诊断类别，映射到 PatchType。
   */
  private determinePatchType(operation: 'add' | 'modify' | 'delete', category: string): PatchType {
    if (operation === 'add') return 'resource-add'
    if (operation === 'delete') return 'resource-remove'

    // modify 操作根据诊断类别映射
    switch (category) {
      case 'threshold-misconfigured':
        return 'parameter-update'
      case 'strategy-inappropriate':
      case 'performance-degradation':
        return 'strategy-update'
      case 'incorrect-logic':
        return 'code-update'
      case 'missing-coverage':
        return 'resource-add'
      default:
        return 'parameter-update'
    }
  }
}