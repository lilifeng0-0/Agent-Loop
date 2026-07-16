/**
 * Tool Execution Skill — 工具执行策略
 *
 * 管理工具调用的执行流程，包括参数验证、
 * 超时控制、结果处理和并发控制。
 *
 * 执行逻辑：
 * 1. 从 context.params.toolCalls 获取工具调用
 * 2. 分类为并发安全(Read/Grep/Glob)和非安全
 * 3. 生成执行计划 { concurrent: [...], serial: [...] }
 * 4. 通过 ToolRegistry 执行真实工具
 *
 * @module skills/tool-execution
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult } from '../types/context.js'
import type { ToolUseContent, ToolResultContent } from '../types/message.js'
import type { ToolRegistry } from '../tools/registry.js'
import type { ToolExecutionContext, ToolExecutionResult as ToolExecResult } from '../tools/types.js'
import type { TodoStore } from '../tools/todo-store.js'
import type { MessageBus } from '../engine/message-bus.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ToolExecution')

/** 工具执行计划 */
interface ExecutionPlan {
  /** 可并发执行的工具调用 */
  concurrent: ToolUseContent[]
  /** 需串行执行的工具调用 */
  serial: ToolUseContent[]
}

/** 单个工具的执行结果 */
interface ToolExecutionResult {
  /** 工具调用 ID */
  toolUseId: string
  /** 工具名称 */
  toolName: string
  /** 执行是否成功 */
  success: boolean
  /** 执行结果内容 */
  result: string
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否为错误结果 */
  isError: boolean
  /** 超时阈值（毫秒） */
  timeout: number
}

/** 工具执行输出 */
interface ToolExecutionOutput {
  /** 执行计划 */
  plan: ExecutionPlan
  /** 执行结果列表 */
  results: ToolExecutionResult[]
  /** 总执行耗时 */
  totalDuration: number
  /** 成功数 */
  successCount: number
  /** 失败数 */
  failureCount: number
}

/**
 * Tool Execution Skill 实现
 *
 * 将工具调用分类为并发安全和串行执行两类，
 * 生成执行计划并通过 ToolRegistry 执行真实工具。
 */
export class ToolExecutionSkill implements StrategySkill {
  id: SkillId = 'tool-execution'
  version = 2
  description = '管理工具调用的执行流程，包括参数验证、超时控制和结果处理。'
  subResources = [
    'strategies/validation.md',
    'strategies/timeout.md',
    'strategies/truncation.md',
    'strategies/concurrency.md',
  ]

  /** 工具注册表 */
  private registry: ToolRegistry

  /** 默认超时时间（毫秒） */
  private defaultTimeout = 30000
  /** 工具结果最大长度 */
  private maxResultLength = 50000

  /**
   * 构造函数
   *
   * @param registry 工具注册表实例
   */
  constructor(registry: ToolRegistry) {
    this.registry = registry
  }

  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    this.loadParams(context.params)

    // 从上下文参数中获取工具调用列表
    const toolCalls = context.params.toolCalls as ToolUseContent[] | undefined
    if (!toolCalls || !Array.isArray(toolCalls) || toolCalls.length === 0) {
      return {
        skillId: this.id,
        success: true,
        output: {
          plan: { concurrent: [], serial: [] },
          results: [],
          totalDuration: 0,
          successCount: 0,
          failureCount: 0,
        } satisfies ToolExecutionOutput,
        duration: Date.now() - startTime,
      }
    }

    // 步骤 1: 参数验证
    const validatedCalls = this.validateToolCalls(toolCalls)

    // 步骤 2: 分类为并发安全和串行
    const plan = this.classifyToolCalls(validatedCalls)

    // 步骤 3: 执行真实工具
    const results = await this.executeTools(plan, context)

    const output: ToolExecutionOutput = {
      plan,
      results,
      totalDuration: Date.now() - startTime,
      successCount: results.filter(r => r.success).length,
      failureCount: results.filter(r => !r.success).length,
    }

    // P1 修复：success 表示工具执行流程本身是否完成，而非所有工具调用是否成功
    // 原逻辑 success: output.failureCount === 0 会导致 agent-loop 将部分工具失败
    // 误解为 Skill 执行失败（"unknown error"），且不将工具结果添加到消息流
    // 个别工具失败通过 isError 标记在 output.results 中报告
    if (output.failureCount > 0) {
      const failedNames = results.filter(r => !r.success).map(r => r.toolName)
      logger.info(`工具执行完成，部分工具调用失败: ${failedNames.join(', ')}`)
    }

    return {
      skillId: this.id,
      success: true,
      output,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    if (typeof params.defaultTimeout === 'number') {
      this.defaultTimeout = params.defaultTimeout
    }
    if (typeof params.maxResultLength === 'number') {
      this.maxResultLength = params.maxResultLength
    }
  }

  /**
   * 验证工具调用参数
   *
   * 检查必需字段是否存在，过滤无效的工具调用。
   */
  private validateToolCalls(toolCalls: ToolUseContent[]): ToolUseContent[] {
    return toolCalls.filter(call => {
      // 检查必需字段
      if (!call.id || !call.name) {
        return false
      }
      // 检查 input 是否为对象
      if (call.input === null || call.input === undefined) {
        return false
      }
      return true
    })
  }

  /**
   * 将工具调用分类为并发安全和串行执行
   *
   * 并发安全工具（Read/Grep/Glob 等）可以同时执行，
   * 其他工具需要串行执行以避免冲突。
   */
  private classifyToolCalls(toolCalls: ToolUseContent[]): ExecutionPlan {
    const concurrent: ToolUseContent[] = []
    const serial: ToolUseContent[] = []

    for (const call of toolCalls) {
      if (this.registry.isConcurrentSafe(call.name)) {
        concurrent.push(call)
      } else {
        serial.push(call)
      }
    }

    return { concurrent, serial }
  }

  /**
   * 执行工具调用
   *
   * 并发安全工具使用 Promise.all 并行执行，
   * 非安全工具串行执行。
   */
  private async executeTools(plan: ExecutionPlan, context: SkillContext): Promise<ToolExecutionResult[]> {
    const results: ToolExecutionResult[] = []

    // 从 context.params 获取共享的 TodoStore 和 MessageBus 实例
    const todoStore = context.params.todoStore as TodoStore | undefined
    const messageBus = context.params.messageBus as MessageBus | undefined

    // 构建工具执行上下文
    const toolContext: ToolExecutionContext = {
      workingDirectory: context.workingDirectory,
      sessionId: context.sessionId,
      maxOutputLength: this.maxResultLength,
      todoStore,
      messageBus,
    }

    // 并发执行安全工具
    if (plan.concurrent.length > 0) {
      const concurrentResults = await Promise.all(
        plan.concurrent.map(call => this.executeSingleTool(call, toolContext, context)),
      )
      results.push(...concurrentResults)
    }

    // 串行执行非安全工具
    for (const call of plan.serial) {
      const result = await this.executeSingleTool(call, toolContext, context)
      results.push(result)
    }

    return results
  }

  /**
   * 执行单个工具调用
   *
   * 通过 ToolRegistry 执行真实工具，收集结果。
   */
  private async executeSingleTool(
    call: ToolUseContent,
    toolContext: ToolExecutionContext,
    context: SkillContext,
  ): Promise<ToolExecutionResult> {
    const execStart = Date.now()
    const toolName = call.name

    // 检查是否在强制失败列表中（用于测试错误恢复）
    const forceFailTools = context.params.forceFailTools as string[] | undefined
    if (forceFailTools && forceFailTools.includes(toolName)) {
      return {
        toolUseId: call.id,
        toolName,
        success: false,
        result: `工具 ${toolName} 执行失败（模拟错误）`,
        duration: Date.now() - execStart,
        isError: true,
        timeout: this.defaultTimeout,
      }
    }

    // 通过 ToolRegistry 执行真实工具
    const execResult: ToolExecResult = await this.registry.execute(
      toolName,
      call.input,
      toolContext,
    )

    // 截断过长的结果
    let resultContent = execResult.output
    if (resultContent.length > this.maxResultLength) {
      const head = resultContent.slice(0, Math.floor(this.maxResultLength * 0.4))
      const tail = resultContent.slice(-Math.floor(this.maxResultLength * 0.4))
      resultContent = head + '\n...[truncated]...\n' + tail
    }

    return {
      toolUseId: call.id,
      toolName,
      success: execResult.success,
      result: resultContent,
      duration: execResult.duration,
      isError: execResult.isError,
      timeout: this.defaultTimeout,
    }
  }

  /**
   * 将执行结果转换为 ToolResultContent 列表
   *
   * 用于将执行结果附加到消息流中。
   */
  static resultsToToolResults(results: ToolExecutionResult[]): ToolResultContent[] {
    return results.map(r => ({
      type: 'tool_result' as const,
      toolUseId: r.toolUseId,
      content: r.result,
      isError: r.isError,
    }))
  }
}
