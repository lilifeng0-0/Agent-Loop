/**
 * SkillCompose — Skill 组合协议
 *
 * 将多个 Skill 组合成一个复合执行管道，支持：
 * - 串行执行（sequential）：按顺序依次执行
 * - 并行执行（parallel）：同时执行，合并结果
 * - 条件分支（conditional）：根据条件选择执行路径
 * - 管道传递（pipeline）：前一个 Skill 的输出作为后一个的输入
 * - 子画布（subCanvas）：嵌套子画布，工作流可组合、可复用、可递归
 *
 * 设计原则：
 * 1. 组合后的 Skill 仍然是 StrategySkill，可被 SkillRegistry 管理
 * 2. 组合操作不可在 Agent Loop 迭代中途执行，只在任务前/后
 * 3. 管道传递时，前序 Skill 的 output 自动注入后序 Skill 的 params
 * 4. 任一 Skill 执行失败时，根据错误策略决定是否继续
 * 5. 子画布执行时创建独立的执行上下文，输出映射回父画布
 *
 * @module engine/skill-compose
 */

import type { SkillId, StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SkillCompose')

// ─── 组合步骤类型 ────────────────────────────────────────────

/**
 * 组合步骤类型
 *
 * 定义 Skill 组合管道中的步骤类型：
 * - sequential：串行执行，按顺序依次执行
 * - parallel：并行执行，同时执行并合并结果
 * - conditional：条件分支，根据谓词选择执行路径
 * - pipeline：管道传递，前序输出自动注入后序参数
 */
export type ComposeStepType = 'sequential' | 'parallel' | 'conditional' | 'pipeline' | 'subCanvas'

// ─── 错误策略 ────────────────────────────────────────────────

/**
 * 错误策略
 *
 * 当组合管道中某个 Skill 执行失败时的处理策略：
 * - fail-fast：立即中止整个管道，返回失败
 * - fail-safe：跳过失败的 Skill，继续执行后续步骤
 * - fallback：使用回退 Skill 替代失败的 Skill
 */
export type ErrorStrategy = 'fail-fast' | 'fail-safe' | 'fallback'

// ─── 组合步骤定义 ────────────────────────────────────────────

/**
 * 串行步骤
 *
 * 按顺序依次执行每个 Skill，前一个完成后再执行下一个。
 */
export interface SequentialStep {
  /** 步骤类型 */
  type: 'sequential'
  /** 要执行的 Skill ID 列表（按顺序） */
  skillIds: SkillId[]
  /** 错误策略，默认 'fail-fast' */
  errorStrategy?: ErrorStrategy
}

/**
 * 并行步骤
 *
 * 同时执行所有 Skill，等待全部完成后合并结果。
 * 并行执行的 Skill 之间不应有依赖关系。
 */
export interface ParallelStep {
  /** 步骤类型 */
  type: 'parallel'
  /** 要并行执行的 Skill ID 列表 */
  skillIds: SkillId[]
  /** 错误策略，默认 'fail-safe' */
  errorStrategy?: ErrorStrategy
}

/**
 * 条件分支步骤
 *
 * 根据谓词函数的返回值选择执行路径。
 * 谓词接收当前上下文，返回 true 执行 ifBranch，false 执行 elseBranch。
 */
export interface ConditionalStep {
  /** 步骤类型 */
  type: 'conditional'
  /** 条件谓词：返回 true 执行 ifBranch，false 执行 elseBranch（支持异步） */
  predicate: (context: SkillContext) => boolean | Promise<boolean>
  /** 条件为 true 时执行的 Skill ID */
  ifBranch: SkillId
  /** 条件为 false 时执行的 Skill ID（可选） */
  elseBranch?: SkillId
  /** 错误策略，默认 'fail-fast' */
  errorStrategy?: ErrorStrategy
}

/**
 * 管道步骤
 *
 * 按顺序执行 Skill，前一个 Skill 的 output 自动注入
 * 后一个 Skill 的 params（key 为 `_pipelineInput`）。
 */
export interface PipelineStep {
  /** 步骤类型 */
  type: 'pipeline'
  /** 要管道传递执行的 Skill ID 列表（按顺序） */
  skillIds: SkillId[]
  /** 管道输入参数的 key，默认 '_pipelineInput' */
  inputKey?: string
  /** 错误策略，默认 'fail-fast' */
  errorStrategy?: ErrorStrategy
}

// ─── 子画布定义 ────────────────────────────────────────────

/**
 * 输入映射条目
 *
 * 将父画布上下文中的值映射到子画布的参数。
 */
export interface InputMapping {
  /** 父画布中的源路径（支持点号分隔的嵌套路径，如 "params.data"） */
  from: string
  /** 子画布中的目标参数名 */
  to: string
}

/**
 * 输出映射条目
 *
 * 将子画布的输出映射回父画布。
 */
export interface OutputMapping {
  /** 子画布输出中的源路径（支持点号分隔的嵌套路径，如 "output.result"） */
  from: string
  /** 父画布中的目标键名 */
  to: string
}

/**
 * 子画布定义
 *
 * 定义一个嵌套的子画布，包括画布 ID、输入/输出映射。
 * 子画布执行时创建独立的执行上下文，
 * 通过 inputMappings 从父画布获取输入，
 * 通过 outputMappings 将结果映射回父画布。
 *
 * 这是 EvoForge 独特价值：
  Claude Code 无法可视化编排组合，EvoForge 可以。
  compose 节点可以嵌套子画布 → 工作流可组合、可复用、可递归。
 */
export interface SubCanvasDefinition {
  /** 子画布唯一标识 */
  canvasId: string
  /** 子画布的 SkillComposeConfig（内联定义） */
  config: SkillComposeConfig
  /** 输入映射：父画布 → 子画布 */
  inputMappings?: InputMapping[]
  /** 输出映射：子画布 → 父画布 */
  outputMappings?: OutputMapping[]
}

/**
 * 子画布步骤
 *
 * 嵌套执行一个子画布，创建独立的执行上下文。
 * 子画布的输出通过 outputMappings 映射回父画布。
 *
 * 支持递归嵌套：子画布中可以包含更深层的子画布步骤。
 */
export interface SubCanvasStep {
  /** 步骤类型 */
  type: 'subCanvas'
  /** 子画布定义 */
  subCanvas: SubCanvasDefinition
  /** 错误策略，默认 'fail-fast' */
  errorStrategy?: ErrorStrategy
}

/**
 * 组合步骤
 *
 * 五种组合步骤的联合类型。
 */
export type ComposeStep = SequentialStep | ParallelStep | ConditionalStep | PipelineStep | SubCanvasStep

// ─── 组合配置 ────────────────────────────────────────────────

/**
 * Skill Compose 配置
 *
 * 定义一个完整的 Skill 组合管道。
 */
export interface SkillComposeConfig {
  /** 组合 Skill 的唯一标识 */
  id: string
  /** 人类可读的描述 */
  description: string
  /** 组合步骤列表（按顺序执行） */
  steps: ComposeStep[]
  /** 全局错误策略，默认 'fail-fast' */
  errorStrategy?: ErrorStrategy
  /** 回退 Skill 映射（errorStrategy 为 'fallback' 时使用） */
  fallbacks?: Map<SkillId, SkillId>
}

// ─── 组合执行结果 ────────────────────────────────────────────

/**
 * 单个步骤的执行结果
 */
export interface StepResult {
  /** 步骤索引 */
  stepIndex: number
  /** 步骤类型 */
  stepType: ComposeStepType
  /** 各 Skill 的执行结果（SkillId → SkillResult） */
  skillResults: Map<SkillId, SkillResult>
  /** 步骤是否成功 */
  success: boolean
  /** 步骤执行耗时（毫秒） */
  duration: number
  /** 错误信息（如果有） */
  error?: SkillError
}

/**
 * Skill Compose 执行结果
 */
export interface ComposeResult {
  /** 组合 Skill ID */
  composeId: string
  /** 是否整体成功 */
  success: boolean
  /** 各步骤的执行结果 */
  stepResults: StepResult[]
  /** 合并后的输出 */
  output: Record<string, unknown>
  /** 总执行耗时（毫秒） */
  duration: number
  /** 错误信息（如果有） */
  error?: SkillError
}

// ─── SkillComposer 类 ────────────────────────────────────────

/**
 * Skill 组合器
 *
 * 将多个 Skill 按照组合配置组装成一个复合执行管道，
 * 支持串行、并行、条件分支和管道传递四种组合模式。
 *
 * 使用方式：
 * ```typescript
 * const composer = new SkillComposer(skillRegistry)
 * const config: SkillComposeConfig = {
 *   id: 'compress-and-checkpoint',
 *   description: '先压缩上下文，再触发 Checkpoint',
 *   steps: [
 *     { type: 'pipeline', skillIds: ['compression', 'system-prompt'] },
 *   ],
 * }
 * const composedSkill = composer.compose(config)
 * ```
 */
export class SkillComposer {
  /** Skill 注册表 */
  private registry: Map<SkillId, StrategySkill>

  constructor(skills: Map<SkillId, StrategySkill> | Array<{ id: SkillId } & StrategySkill>) {
    if (Array.isArray(skills)) {
      this.registry = new Map()
      for (const skill of skills) {
        this.registry.set(skill.id, skill)
      }
    } else {
      this.registry = skills
    }
  }

  /**
   * 组合多个 Skill 为一个复合 Skill
   *
   * 根据配置创建一个实现了 StrategySkill 接口的复合 Skill，
   * 按照步骤列表执行，合并结果。
   *
   * @param config - 组合配置
   * @returns 复合 Skill 实例
   */
  compose(config: SkillComposeConfig): StrategySkill {
    const composer = this

    const composedSkill: StrategySkill = {
      id: config.id as SkillId,
      version: 1,
      description: config.description,
      subResources: [],

      async execute(context: SkillContext): Promise<SkillResult> {
        const startTime = Date.now()
        const stepResults: StepResult[] = []
        const mergedOutput: Record<string, unknown> = {}
        let pipelineInput: unknown = undefined

        for (let i = 0; i < config.steps.length; i++) {
          const step = config.steps[i]!

          // 如果是管道模式，注入前序输出
          if (step.type === 'pipeline' && pipelineInput !== undefined) {
            context = {
              ...context,
              params: {
                ...context.params,
                [step.inputKey ?? '_pipelineInput']: pipelineInput,
              },
            }
          }

          const stepResult = await composer.executeStep(
            step,
            context,
            config.errorStrategy ?? 'fail-fast',
            config.fallbacks,
          )

          stepResults.push(stepResult)

          // 合并输出
          for (const [skillId, result] of stepResult.skillResults) {
            if (result.success && result.output) {
              mergedOutput[skillId] = result.output
            }
          }

          // 管道模式：保存最后一个 Skill 的输出作为管道输入
          // 检测 MarkdownSkill 的元数据输出，跳过管道传递
          if (step.type === 'pipeline') {
            const lastSkillId = step.skillIds[step.skillIds.length - 1]
            if (lastSkillId) {
              const lastResult = stepResult.skillResults.get(lastSkillId)
              if (lastResult?.success && lastResult.output) {
                const isMarkdownMetadata = typeof lastResult.output === 'object'
                  && lastResult.output !== null
                  && (lastResult.output as Record<string, unknown>).action === 'loaded-from-markdown'
                if (!isMarkdownMetadata) {
                  pipelineInput = lastResult.output
                }
              }
            }
          }

          // 错误处理
          if (!stepResult.success) {
            const strategy = step.errorStrategy ?? config.errorStrategy ?? 'fail-fast'
            if (strategy === 'fail-fast') {
              return {
                skillId: config.id as SkillId,
                success: false,
                output: mergedOutput,
                duration: Date.now() - startTime,
                error: stepResult.error,
              }
            }
            // fail-safe 和 fallback 继续执行
          }
        }

        return {
          skillId: config.id as SkillId,
          // P1-D 修复：fail-safe 模式下，只要有至少一个步骤成功就视为整体成功
          // fail-fast 模式下，失败步骤已在循环中提前返回，能到达这里说明全部成功
          success: (config.errorStrategy ?? 'fail-fast') === 'fail-safe'
            ? stepResults.some(r => r.success)
            : stepResults.every(r => r.success),
          output: mergedOutput,
          duration: Date.now() - startTime,
        }
      },
    }

    return composedSkill
  }

  /**
   * 执行单个组合步骤
   *
   * 根据步骤类型分发到对应的执行方法。
   *
   * @param step - 组合步骤
   * @param context - 执行上下文
   * @param defaultErrorStrategy - 默认错误策略
   * @param fallbacks - 回退 Skill 映射
   * @returns 步骤执行结果
   */
  private async executeStep(
    step: ComposeStep,
    context: SkillContext,
    defaultErrorStrategy: ErrorStrategy,
    fallbacks?: Map<SkillId, SkillId>,
  ): Promise<StepResult> {
    const startTime = Date.now()
    const strategy = step.errorStrategy ?? defaultErrorStrategy

    switch (step.type) {
      case 'sequential':
        return this.executeSequential(step, context, strategy, fallbacks, startTime)
      case 'parallel':
        return this.executeParallel(step, context, strategy, fallbacks, startTime)
      case 'conditional':
        return this.executeConditional(step, context, strategy, fallbacks, startTime)
      case 'pipeline':
        return this.executePipeline(step, context, strategy, fallbacks, startTime)
      case 'subCanvas':
        return this.executeSubCanvas(step, context, strategy, fallbacks, startTime)
    }
  }

  /**
   * 执行串行步骤
   *
   * 按顺序依次执行每个 Skill。
   */
  private async executeSequential(
    step: SequentialStep,
    context: SkillContext,
    strategy: ErrorStrategy,
    fallbacks: Map<SkillId, SkillId> | undefined,
    startTime: number,
  ): Promise<StepResult> {
    const skillResults = new Map<SkillId, SkillResult>()
    let stepSuccess = true
    let stepError: SkillError | undefined

    for (const skillId of step.skillIds) {
      const result = await this.executeSingleSkill(skillId, context, strategy, fallbacks)
      skillResults.set(skillId, result)

      if (!result.success) {
        stepSuccess = false
        stepError = result.error
        if (strategy === 'fail-fast') break
      }
    }

    return {
      stepIndex: 0,
      stepType: 'sequential',
      skillResults,
      success: stepSuccess,
      duration: Date.now() - startTime,
      error: stepError,
    }
  }

  /**
   * 执行并行步骤
   *
   * 同时执行所有 Skill，等待全部完成。
   */
  private async executeParallel(
    step: ParallelStep,
    context: SkillContext,
    strategy: ErrorStrategy,
    fallbacks: Map<SkillId, SkillId> | undefined,
    startTime: number,
  ): Promise<StepResult> {
    const skillResults = new Map<SkillId, SkillResult>()
    let stepSuccess = true
    let stepError: SkillError | undefined

    const promises = step.skillIds.map(async (skillId) => {
      return { skillId, result: await this.executeSingleSkill(skillId, context, strategy, fallbacks) }
    })

    const results = await Promise.all(promises)

    for (const { skillId, result } of results) {
      skillResults.set(skillId, result)
      if (!result.success) {
        stepSuccess = false
        if (!stepError) stepError = result.error
      }
    }

    return {
      stepIndex: 0,
      stepType: 'parallel',
      skillResults,
      success: stepSuccess,
      duration: Date.now() - startTime,
      error: stepError,
    }
  }

  /**
   * 执行条件分支步骤
   *
   * 根据谓词结果选择执行路径。
   */
  private async executeConditional(
    step: ConditionalStep,
    context: SkillContext,
    strategy: ErrorStrategy,
    fallbacks: Map<SkillId, SkillId> | undefined,
    startTime: number,
  ): Promise<StepResult> {
    const skillResults = new Map<SkillId, SkillResult>()
    const condition = await step.predicate(context)
    const targetSkillId = condition ? step.ifBranch : step.elseBranch

    let stepSuccess = true
    let stepError: SkillError | undefined

    if (targetSkillId) {
      const result = await this.executeSingleSkill(targetSkillId, context, strategy, fallbacks)
      skillResults.set(targetSkillId, result)
      stepSuccess = result.success
      stepError = result.error
    }

    return {
      stepIndex: 0,
      stepType: 'conditional',
      skillResults,
      success: stepSuccess,
      duration: Date.now() - startTime,
      error: stepError,
    }
  }

  /**
   * 执行管道步骤
   *
   * 按顺序执行 Skill，前序输出注入后序参数。
   */
  private async executePipeline(
    step: PipelineStep,
    context: SkillContext,
    strategy: ErrorStrategy,
    fallbacks: Map<SkillId, SkillId> | undefined,
    startTime: number,
  ): Promise<StepResult> {
    const skillResults = new Map<SkillId, SkillResult>()
    const inputKey = step.inputKey ?? '_pipelineInput'
    let currentContext = context
    let stepSuccess = true
    let stepError: SkillError | undefined

    for (const skillId of step.skillIds) {
      const result = await this.executeSingleSkill(skillId, currentContext, strategy, fallbacks)
      skillResults.set(skillId, result)

      if (!result.success) {
        stepSuccess = false
        stepError = result.error
        if (strategy === 'fail-fast') break
      }

      // 管道传递：将前序 Skill 的输出注入后序 Skill 的参数
      // 检测 MarkdownSkill 的元数据输出，跳过管道传递
      if (result.success && result.output) {
        const isMarkdownMetadata = typeof result.output === 'object'
          && result.output !== null
          && (result.output as Record<string, unknown>).action === 'loaded-from-markdown'

        if (!isMarkdownMetadata) {
          currentContext = {
            ...currentContext,
            params: {
              ...currentContext.params,
              [inputKey]: result.output,
            },
          }
        }
      }
    }

    return {
      stepIndex: 0,
      stepType: 'pipeline',
      skillResults,
      success: stepSuccess,
      duration: Date.now() - startTime,
      error: stepError,
    }
  }

  /**
   * 执行子画布步骤
   *
   * 创建独立的执行上下文，执行子画布中的所有步骤。
   * 子画布的输出通过 outputMappings 映射回父画布。
   *
   * 这是 EvoForge 独特价值：
   * - compose 节点可以嵌套子画布 → 工作流可组合、可复用、可递归
   * - Claude Code 无法可视化编排组合，EvoForge 可以
   */
  private async executeSubCanvas(
    step: SubCanvasStep,
    context: SkillContext,
    _strategy: ErrorStrategy,
    _fallbacks: Map<SkillId, SkillId> | undefined,
    startTime: number,
  ): Promise<StepResult> {
    const skillResults = new Map<SkillId, SkillResult>()
    const { subCanvas } = step

    // 1. 构建子画布的独立执行上下文
    const subContext = this.buildSubCanvasContext(context, subCanvas)

    // 2. 创建子画布的 SkillComposer（递归复用）
    const subComposer = new SkillComposer(this.registry)

    // 3. 组合子画布的配置
    const composedSubSkill = subComposer.compose(subCanvas.config)

    // 4. 执行子画布
    let stepSuccess = true
    let stepError: SkillError | undefined

    try {
      const subResult = await composedSubSkill.execute(subContext)

      // 将子画布结果记录到 skillResults
      skillResults.set(subCanvas.canvasId as SkillId, subResult)

      if (!subResult.success) {
        stepSuccess = false
        stepError = subResult.error
      }

      // 5. 将子画布输出映射回父画布
      if (subResult.success && subResult.output && subCanvas.outputMappings) {
        this.applyOutputMappings(
          context,
          subResult.output as Record<string, unknown>,
          subCanvas.outputMappings,
        )
      }
    } catch (error) {
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      stepSuccess = false
      stepError = {
        code: 'SUBCANVAS_EXECUTION_ERROR',
        message: `子画布 "${subCanvas.canvasId}" 执行失败: ${error instanceof Error ? error.message : String(error)}`,
        recoverable: true,
      }
    }

    return {
      stepIndex: 0,
      stepType: 'subCanvas',
      skillResults,
      success: stepSuccess,
      duration: Date.now() - startTime,
      error: stepError,
    }
  }

  /**
   * 构建子画布的独立执行上下文
   *
   * 从父画布上下文创建子画布的执行上下文，
   * 通过 inputMappings 映射输入参数。
   */
  private buildSubCanvasContext(
    parentContext: SkillContext,
    subCanvas: SubCanvasDefinition,
  ): SkillContext {
    // 基础上下文：复制父画布的非参数部分
    const subContext: SkillContext = {
      messages: parentContext.messages,
      tokenUsage: parentContext.tokenUsage,
      modelConfig: parentContext.modelConfig,
      tools: parentContext.tools,
      workingDirectory: parentContext.workingDirectory,
      sessionId: parentContext.sessionId,
      turnIndex: parentContext.turnIndex,
      logger: parentContext.logger,
      params: {}, // 子画布参数独立
      securityParams: parentContext.securityParams, // 安全参数继承
    }

    // 应用输入映射
    if (subCanvas.inputMappings) {
      for (const mapping of subCanvas.inputMappings) {
        const value = this.resolveNestedPath(parentContext as unknown as Record<string, unknown>, mapping.from)
        if (value !== undefined) {
          subContext.params[mapping.to] = value
        }
      }
    }

    return subContext
  }

  /**
   * 将子画布输出映射回父画布
   *
   * 通过 outputMappings 将子画布的输出值注入父画布的 params。
   */
  private applyOutputMappings(
    parentContext: SkillContext,
    subOutput: Record<string, unknown>,
    outputMappings: OutputMapping[],
  ): void {
    for (const mapping of outputMappings) {
      const value = this.resolveNestedPath({ output: subOutput }, mapping.from)
      if (value !== undefined) {
        parentContext.params[mapping.to] = value
      }
    }
  }

  /**
   * 解析嵌套路径
   *
   * 支持点号分隔的嵌套路径，如 "params.data.value"。
   */
  private resolveNestedPath(obj: Record<string, unknown>, path: string): unknown {
    const parts = path.split('.')
    let current: unknown = obj

    for (const part of parts) {
      if (current === null || current === undefined) {
        return undefined
      }

      if (typeof current === 'object') {
        current = (current as Record<string, unknown>)[part]
      } else {
        return undefined
      }
    }

    return current
  }

  /**
   * 执行单个 Skill
   *
   * 从注册表获取 Skill 实例并执行，支持回退策略。
   *
   * @param skillId - Skill ID
   * @param context - 执行上下文
   * @param strategy - 错误策略
   * @param fallbacks - 回退映射
   * @returns Skill 执行结果
   */
  private async executeSingleSkill(
    skillId: SkillId,
    context: SkillContext,
    strategy: ErrorStrategy,
    fallbacks?: Map<SkillId, SkillId>,
  ): Promise<SkillResult> {
    const skill = this.registry.get(skillId)
    if (!skill) {
      return {
        skillId,
        success: false,
        output: null,
        duration: 0,
        error: {
          code: 'SKILL_NOT_FOUND',
          message: `Skill "${skillId}" 未在注册表中找到`,
          recoverable: false,
        },
      }
    }

    try {
      const result = await skill.execute(context)

      // 如果执行失败且策略为 fallback，尝试使用回退 Skill
      if (!result.success && strategy === 'fallback' && fallbacks?.has(skillId)) {
        const fallbackId = fallbacks.get(skillId)!
        const fallbackSkill = this.registry.get(fallbackId)
        if (fallbackSkill) {
          return await fallbackSkill.execute(context)
        }
      }

      return result
    } catch (error) {
      // 执行异常处理
      const skillError: SkillError = {
        code: 'SKILL_EXECUTION_ERROR',
        message: error instanceof Error ? error.message : String(error),
        recoverable: true,
      }

      // 尝试回退
      if (strategy === 'fallback' && fallbacks?.has(skillId)) {
        const fallbackId = fallbacks.get(skillId)!
        const fallbackSkill = this.registry.get(fallbackId)
        if (fallbackSkill) {
          try {
            return await fallbackSkill.execute(context)
          } catch (error) {
            // 回退也失败，返回原始错误
            logger.error('fallback execution failed:', error)
          }
        }
      }

      return {
        skillId,
        success: false,
        output: null,
        duration: 0,
        error: skillError,
      }
    }
  }
}

// ─── SkillComposeExecutor 类 ──────────────────────────────────

/**
 * Skill 组合执行器
 *
 * 在 SkillComposer 的基础上，提供定时执行支持。
 * 复用 Dream 的间隔检查模式（基于 lastRunAt + interval），
 * 判断组合是否应该执行。
 *
 * 使用方式：
 * ```typescript
 * const executor = new SkillComposeExecutor(skillComposer)
 *
 * // 检查是否应该执行
 * if (executor.shouldExecute({ lastRunAt: null, interval: 60000 })) {
 *   const result = await skillComposer.compose(config).execute(context)
 * }
 * ```
 */
export class SkillComposeExecutor {
  /** Skill 组合器 */
  private readonly composer: SkillComposer

  constructor(composer: SkillComposer) {
    this.composer = composer
  }

  /**
   * 定时执行组合
   *
   * 根据 schedule 配置的间隔，检查是否应该执行组合。
   * 复用 Dream 的间隔检查模式：Date.now() - lastRunAt >= interval。
   *
   * @param schedule - 调度配置，包含 lastRunAt 和 interval
   * @returns 是否应该执行组合
   */
  shouldExecute(schedule: { lastRunAt: number | null; interval: number }): boolean {
    const now = Date.now()
    const lastRunAt = schedule.lastRunAt ?? 0
    return now - lastRunAt >= schedule.interval
  }

  /**
   * 异步执行组合 Skill
   *
   * 根据配置创建复合 Skill 并异步执行，返回执行结果。
   * 适用于定时调度等需要异步执行的场景。
   *
   * @param config - 组合配置
   * @param context - 执行上下文
   * @returns 组合执行结果
   */
  async execute(
    config: SkillComposeConfig,
    context: SkillContext,
  ): Promise<SkillResult> {
    // EN-4/5: 校验空 skillIds，防止占位模板执行时无实际 Skill 调用
    for (let i = 0; i < config.steps.length; i++) {
      const step = config.steps[i]!
      if ('skillIds' in step && Array.isArray(step.skillIds) && step.skillIds.length === 0) {
        logger.warn(
          `ComposeTemplates: step ${i} (type: ${step.type}) has empty skillIds - ` +
          'this is a placeholder template, please fill in actual Skill IDs before execution'
        )
      }
    }

    const composedSkill = this.composer.compose(config)
    return composedSkill.execute(context)
  }

  /**
   * 获取内部 SkillComposer 实例
   */
  getComposer(): SkillComposer {
    return this.composer
  }
}

// ─── 预定义组合模板 ──────────────────────────────────────────

/**
 * 预定义组合模板
 *
 * 提供常用的 Skill 组合配置模板，方便快速创建组合 Skill。
 */
export const ComposeTemplates = {
  /**
   * 压缩 + 系统提示词管道
   *
   * 先执行上下文压缩，再将压缩结果传递给系统提示词组装。
   */
  compressAndPrompt: (): SkillComposeConfig => ({
    id: 'compress-and-prompt',
    description: '先压缩上下文，再组装系统提示词（管道传递）',
    steps: [
      {
        type: 'pipeline',
        skillIds: ['compression', 'system-prompt'],
        inputKey: '_pipelineInput',
      },
    ],
    errorStrategy: 'fail-fast',
  }),

  /**
   * 权限检查 + 工具执行管道
   *
   * 先检查权限，再执行工具。
   */
  permissionAndExecution: (): SkillComposeConfig => ({
    id: 'permission-and-execution',
    description: '先检查权限，再执行工具（管道传递）',
    steps: [
      {
        type: 'pipeline',
        skillIds: ['permission', 'tool-execution'],
        inputKey: '_pipelineInput',
      },
    ],
    errorStrategy: 'fail-fast',
  }),

  /**
   * 压缩 + 提示词并行，然后权限 + 执行串行
   *
   * 压缩和提示词组装并行执行（互不依赖），
   * 然后权限检查和工具执行串行执行。
   */
  fullPipeline: (): SkillComposeConfig => ({
    id: 'full-pipeline',
    description: '压缩+提示词并行，权限+执行串行',
    steps: [
      {
        type: 'parallel',
        skillIds: ['compression', 'system-prompt'],
        errorStrategy: 'fail-safe',
      },
      {
        type: 'pipeline',
        skillIds: ['permission', 'tool-execution'],
      },
    ],
    errorStrategy: 'fail-fast',
  }),

  /**
   * 错误恢复条件分支
   *
   * 如果上下文中有错误，执行错误恢复；否则跳过。
   */
  conditionalRecovery: (): SkillComposeConfig => ({
    id: 'conditional-recovery',
    description: '有错误时执行恢复，无错误时跳过',
    steps: [
      {
        type: 'conditional',
        predicate: (ctx) => ctx.params.error != null,
        ifBranch: 'error-recovery',
      },
    ],
    errorStrategy: 'fail-safe',
  }),

  /**
   * 并行分工组合
   *
   * 并行执行多个子任务，结果合并。
   * 适用于子任务之间无依赖关系的场景。
   * 默认并行执行 compression 和 permission（互不依赖）。
   */
  teamParallel: (): SkillComposeConfig => ({
    id: 'team-parallel',
    description: '并行分工执行，结果合并',
    steps: [
      {
        type: 'parallel',
        skillIds: ['compression', 'permission'],
        errorStrategy: 'fail-safe',
      },
    ],
    errorStrategy: 'fail-safe',
  }),

  /**
   * 串行分工组合
   *
   * 按顺序执行多个步骤，前一步的结果传递给后一步。
   * 适用于步骤之间有依赖关系的场景。
   * 默认管道式执行 system-prompt → compression → tool-execution。
   */
  teamPipeline: (): SkillComposeConfig => ({
    id: 'team-pipeline',
    description: '串行分工，逐步传递结果',
    steps: [
      {
        type: 'pipeline',
        skillIds: ['system-prompt', 'compression', 'tool-execution'],
      },
    ],
    errorStrategy: 'fail-fast',
  }),

  // ─── Claude Code 工程化核心技能组合模板 ──────────────────────

  /** 工具运行时管道 */
  toolRuntimePipeline: (): SkillComposeConfig => ({
    id: 'tool-runtime-pipeline',
    description: '工具调用完整运行时管道：验证→钩子→权限→执行→后处理',
    steps: [
      { type: 'pipeline', skillIds: ['tool-runtime-pipeline', 'permission', 'tool-execution'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** 上下文卫生流水线 */
  contextHygienePipeline: (): SkillComposeConfig => ({
    id: 'context-hygiene-pipeline',
    description: '上下文卫生流水线：预取→预算→压缩→恢复→刷新',
    steps: [
      { type: 'pipeline', skillIds: ['context-hygiene-system', 'compression'] },
    ],
    errorStrategy: 'fail-safe',
  }),

  /** 多智能体编排 */
  multiAgentOrchestration: (): SkillComposeConfig => ({
    id: 'multi-agent-orchestration',
    description: '多智能体编排：委托决策→合约→上下文→权限→预加载→记录→停止→清理',
    steps: [
      { type: 'pipeline', skillIds: ['multi-agent-orchestration', 'agent-lifecycle-management'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** 提示词组装 + 缓存 */
  promptAssemblyWithCache: (): SkillComposeConfig => ({
    id: 'prompt-assembly-with-cache',
    description: '提示词组装与缓存优化：组装架构→缓存经济学',
    steps: [
      { type: 'pipeline', skillIds: ['prompt-assembly-architecture', 'prompt-cache-economics'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** 安全执行管道 */
  secureExecutionPipeline: (): SkillComposeConfig => ({
    id: 'secure-execution-pipeline',
    description: '安全执行管道：爆炸半径权限→钩子治理→工具运行时',
    steps: [
      { type: 'pipeline', skillIds: ['blast-radius-permission', 'hook-governance-layer', 'tool-runtime-pipeline'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** 行为治理 + 验证 */
  behaviorAndVerification: (): SkillComposeConfig => ({
    id: 'behavior-and-verification',
    description: '行为治理与验证：行为制度化→验证智能体',
    steps: [
      { type: 'pipeline', skillIds: ['behavior-institutionalization', 'verification-agent'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** MCP 集成 + 技能打包 */
  mcpAndSkillPackaging: (): SkillComposeConfig => ({
    id: 'mcp-and-skill-packaging',
    description: 'MCP 集成与技能打包：MCP 集成平面→技能工作流打包',
    steps: [
      { type: 'pipeline', skillIds: ['mcp-integration-plane', 'skill-workflow-packaging'] },
    ],
    errorStrategy: 'fail-safe',
  }),

  /** 完整 Claude Code 管道 */
  fullClaudeCodePipeline: (): SkillComposeConfig => ({
    id: 'full-claude-code-pipeline',
    description: '完整 Claude Code 工程化管道',
    steps: [
      // 并行：提示词组装 + 上下文卫生
      { type: 'parallel', skillIds: ['prompt-assembly-architecture', 'context-hygiene-system'], errorStrategy: 'fail-safe' },
      // 串行：行为制度化 → 安全执行
      { type: 'pipeline', skillIds: ['behavior-institutionalization', 'blast-radius-permission', 'hook-governance-layer', 'tool-runtime-pipeline'] },
      // 条件：有错误时恢复
      { type: 'conditional', predicate: (ctx) => ctx.params.error != null, ifBranch: 'error-recovery' },
      // 条件：非平凡实现时验证
      { type: 'conditional', predicate: (ctx) => ctx.params.requiresVerification === true, ifBranch: 'verification-agent' },
    ],
    errorStrategy: 'fail-fast',
  }),

  // ─── Compose Skill 组合模板 ──────────────────────────────────

  /** 完整流水线：探索→计划→执行→验证→报告 */
  composeFullPipeline: (): SkillComposeConfig => ({
    id: 'compose-full-pipeline',
    description: '完整流水线：探索→计划→执行→验证→报告',
    steps: [
      { type: 'pipeline', skillIds: ['compose-brainstorm', 'compose-plan', 'compose-execute', 'compose-verify', 'compose-report'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** TDD 流水线：计划→TDD循环→验证→合并 */
  composeTddPipeline: (): SkillComposeConfig => ({
    id: 'compose-tdd-pipeline',
    description: 'TDD 流水线：计划→TDD循环→验证→合并',
    steps: [
      { type: 'pipeline', skillIds: ['compose-plan', 'compose-tdd', 'compose-verify', 'compose-merge'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** 调试流水线：调试→验证→报告 */
  composeDebugPipeline: (): SkillComposeConfig => ({
    id: 'compose-debug-pipeline',
    description: '调试流水线：调试→验证→报告',
    steps: [
      { type: 'pipeline', skillIds: ['compose-debug', 'compose-verify', 'compose-report'] },
    ],
    errorStrategy: 'fail-fast',
  }),

  /** 子代理流水线：计划→并行子代理→审查→合并 */
  composeSubagentPipeline: (): SkillComposeConfig => ({
    id: 'compose-subagent-pipeline',
    description: '子代理流水线：计划→并行子代理→审查→合并',
    steps: [
      { type: 'pipeline', skillIds: ['compose-plan', 'compose-parallel', 'compose-review', 'compose-merge'] },
    ],
    errorStrategy: 'fail-fast',
  }),
} as const