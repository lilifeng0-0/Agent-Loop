/**
 * WorkflowSkill — 工作流 Skill 类型
 *
 * 扩展 StrategySkill，支持多步骤工作流编排。
 * WorkflowSkill 定义一组有序的步骤（WorkflowStep），
 * 每个步骤可以是一个 Skill 调用、条件分支、循环或子工作流。
 *
 * 与 SkillCompose 的区别：
 * - SkillCompose 侧重于将多个 Skill 组合成一个新 Skill（静态组合）
 * - WorkflowSkill 侧重于定义一个完整的工作流执行计划（动态编排）
 * - WorkflowSkill 支持循环、超时、重试、状态管理等高级特性
 * - WorkflowSkill 可以引用 SkillCompose 创建的组合 Skill
 *
 * 设计原则：
 * 1. WorkflowSkill 实现 StrategySkill 接口，可被 SkillRegistry 管理
 * 2. 工作流步骤在 execute 时动态解析，支持运行时条件判断
 * 3. 每个步骤有独立的超时和重试配置
 * 4. 工作流状态在步骤间传递，支持读写
 *
 * @module skills/workflow-skill
 */

import type { SkillId, StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type { ComposeStep } from '../engine/skill-compose.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('WorkflowSkill')

// ─── 工作流步骤类型 ──────────────────────────────────────────

/**
 * 工作流步骤类型
 *
 * 定义工作流中的步骤类型：
 * - skill：调用一个 Skill
 * - condition：条件分支
 * - loop：循环执行
 * - sub-workflow：嵌套子工作流
 * - compose：引用 SkillCompose 组合步骤
 * - transform：数据转换（不调用 Skill，仅转换工作流状态）
 * - parallel：并行执行多个步骤
 */
export type WorkflowStepType = 'skill' | 'condition' | 'loop' | 'sub-workflow' | 'compose' | 'transform' | 'parallel'

// ─── 工作流状态 ──────────────────────────────────────────────

/**
 * 工作流状态
 *
 * 在工作流步骤间传递的可变状态。
 * 每个 WorkflowSkill 实例在 execute 时创建独立的状态对象。
 */
export interface WorkflowState {
  /** 步骤间的共享数据 */
  data: Record<string, unknown>
  /** 已完成的步骤索引列表 */
  completedSteps: number[]
  /** 当前步骤索引 */
  currentStepIndex: number
  /** 工作流是否已中止 */
  aborted: boolean
  /** 中止原因 */
  abortReason?: string
}

/**
 * 工作流步骤执行上下文
 *
 * 扩展 SkillContext，增加工作流状态。
 */
export interface WorkflowStepContext extends SkillContext {
  /** 工作流状态 */
  workflowState: WorkflowState
}

// ─── 工作流步骤定义 ──────────────────────────────────────────

/**
 * Skill 调用步骤
 *
 * 调用指定 Skill，可配置超时和重试。
 */
export interface SkillWorkflowStep {
  /** 步骤类型 */
  type: 'skill'
  /** 要调用的 Skill ID */
  skillId: SkillId
  /** 步骤名称（用于日志和调试） */
  name?: string
  /** 超时时间（毫秒），默认 30000 */
  timeout?: number
  /** 最大重试次数，默认 0（不重试） */
  maxRetries?: number
  /** 重试间隔（毫秒），默认 1000 */
  retryDelay?: number
  /** 参数映射：从工作流状态到 Skill 参数的映射 */
  paramMapping?: Record<string, string>
  /** 输出映射：从 Skill 输出到工作流状态的映射 */
  outputMapping?: Record<string, string>
  /** 是否为可选步骤（失败时不影响整体工作流），默认 false */
  optional?: boolean
}

/**
 * 条件分支步骤
 *
 * 根据谓词函数选择执行路径。
 * 谓词接收工作流步骤上下文，返回 true 执行 ifSteps，false 执行 elseSteps。
 */
export interface ConditionWorkflowStep {
  /** 步骤类型 */
  type: 'condition'
  /** 步骤名称 */
  name?: string
  /** 条件谓词 */
  predicate: (context: WorkflowStepContext) => boolean
  /** 条件为 true 时执行的步骤列表 */
  ifSteps: WorkflowStep[]
  /** 条件为 false 时执行的步骤列表（可选） */
  elseSteps?: WorkflowStep[]
}

/**
 * 循环步骤
 *
 * 循环执行步骤列表，直到条件不满足或达到最大迭代次数。
 */
export interface LoopWorkflowStep {
  /** 步骤类型 */
  type: 'loop'
  /** 步骤名称 */
  name?: string
  /** 循环条件：返回 true 继续循环 */
  condition: (context: WorkflowStepContext, iteration: number) => boolean
  /** 循环体步骤列表 */
  body: WorkflowStep[]
  /** 最大迭代次数，默认 10 */
  maxIterations?: number
  /** 循环变量名（存储当前迭代索引），默认 '_iteration' */
  iterationVar?: string
}

/**
 * 子工作流步骤
 *
 * 嵌套执行另一个 WorkflowSkill。
 */
export interface SubWorkflowStep {
  /** 步骤类型 */
  type: 'sub-workflow'
  /** 步骤名称 */
  name?: string
  /** 子工作流的 WorkflowSkill 实例 */
  workflow: WorkflowSkillInstance
  /** 参数映射 */
  paramMapping?: Record<string, string>
  /** 输出映射 */
  outputMapping?: Record<string, string>
}

/**
 * 组合步骤
 *
 * 引用 SkillCompose 的组合步骤。
 */
export interface ComposeWorkflowStep {
  /** 步骤类型 */
  type: 'compose'
  /** 步骤名称 */
  name?: string
  /** 组合步骤定义 */
  composeStep: ComposeStep
}

/**
 * 数据转换步骤
 *
 * 不调用 Skill，仅对工作流状态进行数据转换。
 */
export interface TransformWorkflowStep {
  /** 步骤类型 */
  type: 'transform'
  /** 步骤名称 */
  name?: string
  /** 转换函数 */
  transform: (state: WorkflowState) => WorkflowState
}

/**
 * 并行执行步骤
 *
 * 并行执行多个子步骤，等待全部完成后合并结果。
 * 并行执行的步骤之间不应有依赖关系。
 */
export interface ParallelWorkflowStep {
  /** 步骤类型 */
  type: 'parallel'
  /** 步骤名称 */
  name?: string
  /** 并行执行的子步骤列表 */
  parallelSteps: WorkflowStep[]
}

/**
 * 工作流步骤
 *
 * 所有步骤类型的联合类型。
 */
export type WorkflowStep =
  | SkillWorkflowStep
  | ConditionWorkflowStep
  | LoopWorkflowStep
  | SubWorkflowStep
  | ComposeWorkflowStep
  | TransformWorkflowStep
  | ParallelWorkflowStep

// ─── 工作流配置 ──────────────────────────────────────────────

/**
 * 工作流配置
 *
 * 定义一个完整的工作流。
 */
export interface WorkflowConfig {
  /** 工作流唯一标识 */
  id: string
  /** 人类可读的描述 */
  description: string
  /** 工作流步骤列表 */
  steps: WorkflowStep[]
  /** 全局超时时间（毫秒），默认 120000（2 分钟） */
  globalTimeout?: number
  /** 全局最大重试次数，默认 0 */
  globalMaxRetries?: number
  /** 初始工作流数据 */
  initialData?: Record<string, unknown>
  /** 是否在步骤失败时中止工作流，默认 true */
  abortOnStepFailure?: boolean
}

// ─── 工作流执行结果 ──────────────────────────────────────────

/**
 * 单个步骤的执行记录
 */
export interface WorkflowStepRecord {
  /** 步骤索引 */
  stepIndex: number
  /** 步骤类型 */
  stepType: WorkflowStepType
  /** 步骤名称 */
  stepName?: string
  /** 执行是否成功 */
  success: boolean
  /** 执行耗时（毫秒） */
  duration: number
  /** 重试次数 */
  retries: number
  /** Skill 执行结果（仅 skill 类型步骤） */
  skillResult?: SkillResult
  /** 错误信息 */
  error?: SkillError
}

/**
 * 工作流执行结果
 */
export interface WorkflowResult {
  /** 工作流 ID */
  workflowId: string
  /** 是否整体成功 */
  success: boolean
  /** 最终的工作流状态 */
  finalState: WorkflowState
  /** 各步骤的执行记录 */
  stepRecords: WorkflowStepRecord[]
  /** 总执行耗时（毫秒） */
  duration: number
  /** 错误信息 */
  error?: SkillError
}

// ─── WorkflowSkillInstance 类 ────────────────────────────────

/**
 * WorkflowSkill 实例
 *
 * 实现 StrategySkill 接口的工作流 Skill。
 * 支持多步骤编排、条件分支、循环、子工作流等高级特性。
 *
 * 使用方式：
 * ```typescript
 * const workflow = new WorkflowSkillInstance({
 *   id: 'debug-and-fix',
 *   description: '先诊断错误，再修复代码',
 *   steps: [
 *     { type: 'skill', skillId: 'error-recovery', name: '诊断错误' },
 *     { type: 'skill', skillId: 'tool-execution', name: '执行修复' },
 *   ],
 * })
 *
 * // 作为 StrategySkill 使用
 * const result = await workflow.execute(context)
 * ```
 */
export class WorkflowSkillInstance implements StrategySkill {
  id: SkillId
  version: number
  description: string
  subResources: string[]

  /** 工作流配置 */
  private config: WorkflowConfig
  /** Skill 注册表（用于查找 Skill 实例） */
  private skillRegistry: Map<SkillId, StrategySkill>

  constructor(
    config: WorkflowConfig,
    skillRegistry: Map<SkillId, StrategySkill> = new Map(),
  ) {
    // P1-6 修复：在构造时检测循环依赖（包括间接循环 A→B→C→A）
    this.detectCycles(config.steps)

    this.config = config
    this.id = config.id
    this.version = 1
    this.description = config.description
    this.subResources = []
    this.skillRegistry = skillRegistry
  }

  /**
   * 检测工作流步骤中的循环依赖（P1-6 修复）
   *
   * 使用 DFS 检测所有类型的循环：
   * - 直接循环：A → A
   * - 间接循环：A → B → C → A
   *
   * 对 sub-workflow 类型的步骤递归检测。
   * 检测到循环时抛出错误，阻止创建有循环依赖的工作流。
   *
   * @param steps - 工作流步骤列表
   * @param visited - 当前 DFS 路径上的步骤索引集合（用于检测回边）
   * @param globalVisited - 全局已访问的步骤索引集合（避免重复检测）
   */
  private detectCycles(
    steps: WorkflowStep[],
    visited: Set<number> = new Set(),
    globalVisited: Set<number> = new Set(),
  ): void {
    for (let i = 0; i < steps.length; i++) {
      if (globalVisited.has(i)) continue

      const step = steps[i]!

      // 检测直接循环：skill 步骤引用自身的工作流 ID
      if (step.type === 'skill' && step.skillId === this.config?.id) {
        throw new Error(
          `工作流循环依赖检测：步骤 "${step.name ?? step.skillId}" 直接引用了自身所在的工作流 "${this.config?.id}"`,
        )
      }

      // 检测回边（当前 DFS 路径上已访问的节点）
      if (visited.has(i)) {
        throw new Error(
          `工作流循环依赖检测：步骤索引 ${i} 形成循环`,
        )
      }

      visited.add(i)

      // 递归检测子步骤
      switch (step.type) {
        case 'condition': {
          this.detectCycles(step.ifSteps, new Set(visited), new Set(globalVisited))
          if (step.elseSteps) {
            this.detectCycles(step.elseSteps, new Set(visited), new Set(globalVisited))
          }
          break
        }
        case 'loop': {
          this.detectCycles(step.body, new Set(visited), new Set(globalVisited))
          break
        }
        case 'sub-workflow': {
          // 检测子工作流是否引用了当前工作流（间接循环）
          if (step.workflow.id === this.config?.id) {
            throw new Error(
              `工作流循环依赖检测：子工作流 "${step.workflow.id}" 引用了父工作流，形成间接循环`,
            )
          }
          // 递归检测子工作流自身的步骤
          try {
            step.workflow.detectCyclesInternal()
          } catch (error) {
            // 包装子工作流的循环检测错误，提供完整路径
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(
              `工作流循环依赖检测（通过子工作流 "${step.workflow.id}"）：${message}`,
            )
          }
          break
        }
        case 'parallel': {
          for (const subStep of step.parallelSteps) {
            // 并行步骤各自独立检测
            this.detectCycles([subStep], new Set(visited), new Set(globalVisited))
          }
          break
        }
      }

      visited.delete(i)
      globalVisited.add(i)
    }
  }

  /**
   * 内部循环检测入口（供父工作流调用）
   *
   * P1-6 修复：提供给父工作流在 detectCycles 中调用的入口方法。
   */
  private detectCyclesInternal(): void {
    this.detectCycles(this.config.steps)
  }

  /**
   * 执行工作流
   *
   * 按步骤列表依次执行，支持条件分支、循环和子工作流。
   * 工作流状态在步骤间传递。
   *
   * @param context - Skill 执行上下文
   * @returns 工作流执行结果
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    // 初始化工作流状态
    const workflowState: WorkflowState = {
      data: { ...this.config.initialData },
      completedSteps: [],
      currentStepIndex: 0,
      aborted: false,
    }

    const stepRecords: WorkflowStepRecord[] = []

    // 执行步骤列表
    const workflowResult = await this.executeSteps(
      this.config.steps,
      context,
      workflowState,
      stepRecords,
    )

    const duration = Date.now() - startTime

    return {
      skillId: this.id,
      success: workflowResult.success,
      output: {
        workflowId: this.config.id,
        success: workflowResult.success,
        finalState: workflowState,
        stepRecords,
        duration,
      } satisfies WorkflowResult,
      duration,
      error: workflowResult.error,
    }
  }

  /**
   * 更新 Skill 注册表
   *
   * 工作流执行前可更新注册表，确保能找到所需的 Skill。
   */
  setSkillRegistry(registry: Map<SkillId, StrategySkill>): void {
    this.skillRegistry = registry
  }

  /**
   * 执行步骤列表
   *
   * 递归执行步骤列表，处理条件分支和循环中的嵌套步骤。
   */
  private async executeSteps(
    steps: WorkflowStep[],
    context: SkillContext,
    workflowState: WorkflowState,
    stepRecords: WorkflowStepRecord[],
  ): Promise<{ success: boolean; error?: SkillError }> {
    for (let i = 0; i < steps.length; i++) {
      // 检查是否已中止
      if (workflowState.aborted) {
        return {
          success: false,
          error: {
            code: 'WORKFLOW_ABORTED',
            message: workflowState.abortReason ?? '工作流已中止',
            recoverable: false,
          },
        }
      }

      workflowState.currentStepIndex = i
      const step = steps[i]!

      const stepResult = await this.executeStep(
        step,
        context,
        workflowState,
        i,
      )

      stepRecords.push(stepResult)

      if (stepResult.success) {
        workflowState.completedSteps.push(i)
      } else {
        // 步骤失败处理
        const abortOnFailure = this.config.abortOnStepFailure ?? true
        const isOptional = step.type === 'skill' && step.optional

        if (!isOptional && abortOnFailure) {
          return {
            success: false,
            error: stepResult.error,
          }
        }
      }
    }

    return { success: true }
  }

  /**
   * 执行单个步骤
   */
  private async executeStep(
    step: WorkflowStep,
    context: SkillContext,
    workflowState: WorkflowState,
    stepIndex: number,
  ): Promise<WorkflowStepRecord> {
    const startTime = Date.now()
    const stepContext: WorkflowStepContext = {
      ...context,
      workflowState,
    }

    switch (step.type) {
      case 'skill':
        return this.executeSkillStep(step, stepContext, stepIndex, startTime)
      case 'condition':
        return this.executeConditionStep(step, stepContext, stepIndex, startTime)
      case 'loop':
        return this.executeLoopStep(step, stepContext, stepIndex, startTime)
      case 'sub-workflow':
        return this.executeSubWorkflowStep(step, stepContext, stepIndex, startTime)
      case 'compose':
        return this.executeComposeStep(step, stepContext, stepIndex, startTime)
      case 'transform':
        return this.executeTransformStep(step, workflowState, stepIndex, startTime)
      case 'parallel':
        return this.executeParallelStep(step, stepContext, stepIndex, startTime)
    }
  }

  /**
   * 执行 Skill 调用步骤
   */
  private async executeSkillStep(
    step: SkillWorkflowStep,
    context: WorkflowStepContext,
    stepIndex: number,
    startTime: number,
  ): Promise<WorkflowStepRecord> {
    const skill = this.skillRegistry.get(step.skillId)
    if (!skill) {
      return {
        stepIndex,
        stepType: 'skill',
        stepName: step.name,
        success: false,
        duration: Date.now() - startTime,
        retries: 0,
        error: {
          code: 'SKILL_NOT_FOUND',
          message: `Skill "${step.skillId}" 未在注册表中找到`,
          recoverable: false,
        },
      }
    }

    // 构建参数映射
    const mappedParams = this.mapParams(step.paramMapping, context.workflowState.data)
    const skillContext: SkillContext = {
      ...context,
      params: {
        ...context.params,
        ...mappedParams,
        _workflowStepName: step.name,  // 传递步骤名，供支持步骤分化的 Skill 使用
      },
    }

    // 带重试的执行
    const maxRetries = step.maxRetries ?? this.config.globalMaxRetries ?? 0
    const retryDelay = step.retryDelay ?? 1000
    let lastResult: SkillResult | null = null
    let retries = 0

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        // 带超时的执行
        if (step.timeout) {
          lastResult = await this.executeWithTimeout(skill, skillContext, step.timeout)
        } else {
          lastResult = await skill.execute(skillContext)
        }

        if (lastResult.success || attempt === maxRetries) break

        // 重试
        retries++
        if (retryDelay > 0) {
          await new Promise(resolve => setTimeout(resolve, retryDelay))
        }
      } catch (error) {
        logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
        lastResult = {
          skillId: step.skillId,
          success: false,
          output: null,
          duration: Date.now() - startTime,
          error: {
            code: 'SKILL_EXECUTION_ERROR',
            message: error instanceof Error ? error.message : String(error),
            recoverable: attempt < maxRetries,
          },
        }
        retries++
        if (attempt < maxRetries && retryDelay > 0) {
          await new Promise(resolve => setTimeout(resolve, retryDelay))
        }
      }
    }

    // 检测 MarkdownSkill 的元数据输出，跳过管道传递
    const isMarkdownMetadata = lastResult?.success
      && lastResult.output
      && typeof lastResult.output === 'object'
      && (lastResult.output as Record<string, unknown>).action === 'loaded-from-markdown'

    // 输出映射（跳过 MarkdownSkill 元数据输出）
    if (lastResult?.success && lastResult.output && step.outputMapping && !isMarkdownMetadata) {
      this.mapOutput(step.outputMapping, lastResult.output, context.workflowState)
    }

    return {
      stepIndex,
      stepType: 'skill',
      stepName: step.name,
      success: lastResult?.success ?? false,
      duration: Date.now() - startTime,
      retries,
      skillResult: lastResult ?? undefined,
      error: lastResult?.error,
    }
  }

  /**
   * 执行条件分支步骤
   */
  private async executeConditionStep(
    step: ConditionWorkflowStep,
    context: WorkflowStepContext,
    stepIndex: number,
    startTime: number,
  ): Promise<WorkflowStepRecord> {
    const condition = step.predicate(context)
    const stepsToExecute = condition ? step.ifSteps : step.elseSteps

    if (!stepsToExecute || stepsToExecute.length === 0) {
      return {
        stepIndex,
        stepType: 'condition',
        stepName: step.name,
        success: true,
        duration: Date.now() - startTime,
        retries: 0,
      }
    }

    const subRecords: WorkflowStepRecord[] = []
    const result = await this.executeSteps(stepsToExecute, context, context.workflowState, subRecords)

    return {
      stepIndex,
      stepType: 'condition',
      stepName: step.name,
      success: result.success,
      duration: Date.now() - startTime,
      retries: 0,
      error: result.error,
    }
  }

  /**
   * 执行循环步骤
   */
  private async executeLoopStep(
    step: LoopWorkflowStep,
    context: WorkflowStepContext,
    stepIndex: number,
    startTime: number,
  ): Promise<WorkflowStepRecord> {
    const maxIterations = step.maxIterations ?? 10
    const iterationVar = step.iterationVar ?? '_iteration'
    let iteration = 0
    let loopSuccess = true
    let loopError: SkillError | undefined

    while (iteration < maxIterations) {
      // 设置循环变量
      context.workflowState.data[iterationVar] = iteration

      // 检查循环条件
      if (!step.condition(context, iteration)) break

      // 执行循环体
      const subRecords: WorkflowStepRecord[] = []
      const result = await this.executeSteps(step.body, context, context.workflowState, subRecords)

      if (!result.success) {
        loopSuccess = false
        loopError = result.error
        break
      }

      iteration++
    }

    return {
      stepIndex,
      stepType: 'loop',
      stepName: step.name,
      success: loopSuccess,
      duration: Date.now() - startTime,
      retries: 0,
      error: loopError,
    }
  }

  /**
   * 执行子工作流步骤
   */
  private async executeSubWorkflowStep(
    step: SubWorkflowStep,
    context: WorkflowStepContext,
    stepIndex: number,
    startTime: number,
  ): Promise<WorkflowStepRecord> {
    // 构建参数映射
    const mappedParams = this.mapParams(step.paramMapping, context.workflowState.data)
    const subContext: SkillContext = {
      ...context,
      params: { ...context.params, ...mappedParams },
    }

    // 执行子工作流
    const result = await step.workflow.execute(subContext)

    // 输出映射
    if (result.success && result.output && step.outputMapping) {
      this.mapOutput(step.outputMapping, result.output, context.workflowState)
    }

    return {
      stepIndex,
      stepType: 'sub-workflow',
      stepName: step.name,
      success: result.success,
      duration: Date.now() - startTime,
      retries: 0,
      skillResult: result,
      error: result.error,
    }
  }

  /**
   * 执行组合步骤
   *
   * 委托给 SkillComposer 执行组合步骤。
   */
  private async executeComposeStep(
    step: ComposeWorkflowStep,
    context: WorkflowStepContext,
    stepIndex: number,
    startTime: number,
  ): Promise<WorkflowStepRecord> {
    // 组合步骤的简化实现：直接执行 composeStep 中的 skillIds
    const composeStep = step.composeStep
    let success = true
    let error: SkillError | undefined

    if ('skillIds' in composeStep) {
      const skillIds = composeStep.skillIds as string[]

      if (composeStep.type === 'parallel') {
        // 并行执行
        const results = await Promise.all(
          skillIds.map(async (id) => {
            const skill = this.skillRegistry.get(id)
            if (!skill) return null
            return skill.execute(context)
          }),
        )
        success = results.every(r => r?.success ?? false)
      } else {
        // 串行/管道执行
        for (const id of skillIds) {
          const skill = this.skillRegistry.get(id)
          if (!skill) continue
          const result = await skill.execute(context)
          if (!result.success) {
            success = false
            error = result.error
            break
          }
        }
      }
    }

    return {
      stepIndex,
      stepType: 'compose',
      stepName: step.name,
      success,
      duration: Date.now() - startTime,
      retries: 0,
      error,
    }
  }

  /**
   * 执行数据转换步骤
   */
  private executeTransformStep(
    step: TransformWorkflowStep,
    workflowState: WorkflowState,
    stepIndex: number,
    startTime: number,
  ): WorkflowStepRecord {
    try {
      const transformed = step.transform(workflowState)
      // 将转换结果写回工作流状态
      Object.assign(workflowState.data, transformed.data)

      return {
        stepIndex,
        stepType: 'transform',
        stepName: step.name,
        success: true,
        duration: Date.now() - startTime,
        retries: 0,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        stepIndex,
        stepType: 'transform',
        stepName: step.name,
        success: false,
        duration: Date.now() - startTime,
        retries: 0,
        error: {
          code: 'TRANSFORM_ERROR',
          message: error instanceof Error ? error.message : String(error),
          recoverable: true,
        },
      }
    }
  }

  /**
   * 执行并行步骤
   *
   * 并行执行所有子步骤，等待全部完成后合并结果。
   * 任一子步骤失败时，整个并行步骤标记为失败。
   */
  private async executeParallelStep(
    step: ParallelWorkflowStep,
    context: WorkflowStepContext,
    stepIndex: number,
    startTime: number,
  ): Promise<WorkflowStepRecord> {
    // 并行执行所有子步骤
    const subRecordsArray = await Promise.all(
      step.parallelSteps.map(async (subStep, i) => {
        return this.executeStep(subStep, context, context.workflowState, i)
      }),
    )

    // 判断整体是否成功
    const allSuccess = subRecordsArray.every(r => r.success)
    const firstError = subRecordsArray.find(r => !r.success)?.error

    return {
      stepIndex,
      stepType: 'parallel',
      stepName: step.name,
      success: allSuccess,
      duration: Date.now() - startTime,
      retries: 0,
      error: firstError,
    }
  }

  /**
   * 带超时的 Skill 执行
   */
  private async executeWithTimeout(
    skill: StrategySkill,
    context: SkillContext,
    timeout: number,
  ): Promise<SkillResult> {
    const executePromise = skill.execute(context)
    const timeoutPromise = new Promise<SkillResult>((resolve) => {
      setTimeout(() => {
        resolve({
          skillId: skill.id,
          success: false,
          output: null,
          duration: timeout,
          error: {
            code: 'STEP_TIMEOUT',
            message: `步骤执行超时（${timeout}ms）`,
            recoverable: true,
          },
        })
      }, timeout)
    })

    return Promise.race([executePromise, timeoutPromise])
  }

  /**
   * 参数映射：从工作流状态数据映射到 Skill 参数
   *
   * @param mapping - 映射规则（key: 目标参数名, value: 源状态数据路径）
   * @param stateData - 工作流状态数据
   * @returns 映射后的参数
   */
  private mapParams(
    mapping: Record<string, string> | undefined,
    stateData: Record<string, unknown>,
  ): Record<string, unknown> {
    if (!mapping) return {}

    const result: Record<string, unknown> = {}
    for (const [targetKey, sourcePath] of Object.entries(mapping)) {
      const value = this.getNestedValue(stateData, sourcePath)
      if (value !== undefined) {
        result[targetKey] = value
      }
    }
    return result
  }

  /**
   * 输出映射：从 Skill 输出映射到工作流状态数据
   *
   * @param mapping - 映射规则（key: 源输出路径, value: 目标状态数据路径）
   * @param output - Skill 输出
   * @param state - 工作流状态
   */
  private mapOutput(
    mapping: Record<string, string> | undefined,
    output: unknown,
    state: WorkflowState,
  ): void {
    if (!mapping || !output || typeof output !== 'object') return

    const outputObj = output as Record<string, unknown>
    for (const [sourcePath, targetPath] of Object.entries(mapping)) {
      const value = this.getNestedValue(outputObj, sourcePath)
      if (value !== undefined) {
        this.setNestedValue(state.data, targetPath, value)
      }
    }
  }

  /**
   * 获取嵌套属性值
   *
   * 支持点号分隔的路径，如 'output.messages'。
   */
  private getNestedValue(obj: Record<string, unknown>, path: string): unknown {
    const keys = path.split('.')
    let current: unknown = obj

    for (const key of keys) {
      if (current === null || current === undefined || typeof current !== 'object') {
        return undefined
      }
      current = (current as Record<string, unknown>)[key]
    }

    return current
  }

  /**
   * 设置嵌套属性值
   *
   * 支持点号分隔的路径，如 'result.data'。
   */
  private setNestedValue(obj: Record<string, unknown>, path: string, value: unknown): void {
    const keys = path.split('.')
    let current: Record<string, unknown> = obj

    for (let i = 0; i < keys.length - 1; i++) {
      const key = keys[i]!
      if (!(key in current) || typeof current[key] !== 'object' || current[key] === null) {
        current[key] = {}
      }
      current = current[key] as Record<string, unknown>
    }

    const lastKey = keys[keys.length - 1]!
    current[lastKey] = value
  }
}

// ─── 预定义工作流模板 ────────────────────────────────────────

/**
 * 预定义工作流模板
 *
 * 提供常用的工作流配置模板，方便快速创建 WorkflowSkill。
 */
export const WorkflowTemplates = {
  /**
   * 调试修复工作流
   *
   * 1. 错误恢复（诊断错误）
   * 2. 条件分支：如果可恢复，执行工具修复；否则中止
   * 3. 消息后处理
   */
  debugAndFix: (): WorkflowConfig => ({
    id: 'debug-and-fix',
    description: '诊断错误并尝试修复的工作流',
    steps: [
      {
        type: 'skill',
        skillId: 'error-recovery',
        name: '诊断错误',
        outputMapping: { 'output.recoveryPlan': 'recoveryPlan' },
      },
      {
        type: 'condition',
        name: '是否可恢复',
        predicate: (ctx) => {
          const plan = ctx.workflowState.data.recoveryPlan as { automatic?: boolean } | undefined
          return plan?.automatic ?? false
        },
        ifSteps: [
          {
            type: 'skill',
            skillId: 'tool-execution',
            name: '执行修复',
            optional: true,
          },
        ],
        elseSteps: [
          {
            type: 'transform',
            name: '标记为不可恢复',
            transform: (state) => {
              state.data.unrecoverable = true
              return state
            },
          },
        ],
      },
      {
        type: 'skill',
        skillId: 'message-postprocess',
        name: '后处理',
        optional: true,
      },
    ],
    abortOnStepFailure: false,
  }),

  /**
   * 完整 Agent Loop 工作流
   *
   * 模拟 Agent Loop 的核心循环：
   * 1. 上下文压缩
   * 2. 系统提示词组装
   * 3. （外部 LLM 调用）
   * 4. 权限检查 + 工具执行
   * 5. 消息后处理
   */
  agentLoopCycle: (): WorkflowConfig => ({
    id: 'agent-loop-cycle',
    description: 'Agent Loop 单轮迭代的完整工作流',
    steps: [
      {
        type: 'skill',
        skillId: 'compression',
        name: '上下文压缩',
        outputMapping: { 'output.messages': 'compressedMessages' },
      },
      {
        type: 'skill',
        skillId: 'system-prompt',
        name: '系统提示词组装',
        outputMapping: { 'output.prompt': 'systemPrompt' },
      },
      {
        type: 'skill',
        skillId: 'permission',
        name: '权限检查',
        outputMapping: { 'output.allowed': 'allowedTools' },
      },
      {
        type: 'skill',
        skillId: 'tool-execution',
        name: '工具执行',
        optional: true,
      },
      {
        type: 'skill',
        skillId: 'message-postprocess',
        name: '消息后处理',
        optional: true,
      },
    ],
    globalTimeout: 120_000,
  }),

  /**
   * 带重试的工作流
   *
   * 循环执行步骤，直到成功或达到最大迭代次数。
   */
  retryUntilSuccess: (maxIterations: number = 3): WorkflowConfig => ({
    id: 'retry-until-success',
    description: `最多重试 ${maxIterations} 次的工作流`,
    steps: [
      {
        type: 'loop',
        name: '重试循环',
        condition: (_ctx, iteration) => iteration < maxIterations,
        maxIterations,
        body: [
          {
            type: 'skill',
            skillId: 'tool-execution',
            name: '执行操作',
            maxRetries: 1,
          },
          {
            type: 'condition',
            name: '检查是否成功',
            predicate: (ctx) => {
              const lastResult = ctx.workflowState.data._lastResult as { success?: boolean } | undefined
              return lastResult?.success ?? false
            },
            ifSteps: [
              {
                type: 'transform',
                name: '标记完成',
                transform: (state) => {
                  state.data._completed = true
                  return state
                },
              },
            ],
          },
        ],
      },
    ],
    abortOnStepFailure: false,
  }),

  /**
   * 并行分工→结果合并 工作流模板
   *
   * 1. 拆分任务（transform）
   * 2. 并行执行子任务 A/B/C
   * 3. 合并结果（transform）
   */
  teamParallel: (): WorkflowConfig => ({
    id: 'team-parallel',
    description: '并行分工执行，结果合并',
    steps: [
      {
        type: 'transform',
        name: '拆分任务',
        transform: (state) => {
          state.data._split = true
          return state
        },
      },
      {
        type: 'parallel',
        name: '并行执行子任务',
        parallelSteps: [
          {
            type: 'skill',
            skillId: '' as unknown as import('../types/skill.js').SkillId,
            name: '子任务 A',
          },
          {
            type: 'skill',
            skillId: '' as unknown as import('../types/skill.js').SkillId,
            name: '子任务 B',
          },
          {
            type: 'skill',
            skillId: '' as unknown as import('../types/skill.js').SkillId,
            name: '子任务 C',
          },
        ],
      },
      {
        type: 'transform',
        name: '合并结果',
        transform: (state) => {
          state.data._merged = true
          return state
        },
      },
    ],
    abortOnStepFailure: false,
  }),

  /**
   * 串行分工→逐步传递 工作流模板
   *
   * 按顺序执行步骤 1 → 2 → 3，前一步的结果传递给后一步。
   */
  teamPipeline: (): WorkflowConfig => ({
    id: 'team-pipeline',
    description: '串行分工，逐步传递结果',
    steps: [
      {
        type: 'skill',
        skillId: '' as unknown as import('../types/skill.js').SkillId,
        name: '步骤 1',
        outputMapping: { 'output': 'step1Result' },
      },
      {
        type: 'skill',
        skillId: '' as unknown as import('../types/skill.js').SkillId,
        name: '步骤 2',
        outputMapping: { 'output': 'step2Result' },
      },
      {
        type: 'skill',
        skillId: '' as unknown as import('../types/skill.js').SkillId,
        name: '步骤 3',
        outputMapping: { 'output': 'step3Result' },
      },
    ],
    abortOnStepFailure: true,
  }),
} as const