/**
 * ToolRuntimePipelineSkill — 工具调用完整运行时管道
 *
 * 将工具调用建模为完整的运行时链：
 * 解析工具 → 验证输入 → 前置钩子 → 解析权限 → 执行工具 →
 * 标准化输出 → 后置钩子 → 分类错误
 *
 * 使用 MarkdownStrategySkill 从策略文件读取管道规则，
 * 增强现有 tool-execution Skill，保持输出兼容。
 *
 * 核心不变量：
 * - 钩子 allow 不绕过基于规则的 deny/ask 决策
 * - 钩子被视为治理层而非特权执行层
 * - 当执行被拒绝时返回结构化错误结果
 * - 使用遥测安全的错误名称
 *
 * @module skills/tool-runtime-pipeline-skill
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'

import type { ToolUseContent, ToolResultContent } from '../types/message.js'
import type { ToolRegistry } from '../tools/registry.js'
import type { ToolExecutionContext, ToolExecutionResult as ToolExecResult } from '../tools/types.js'
import type { TodoStore } from '../tools/todo-store.js'
import type { MessageBus } from '../engine/message-bus.js'
import { MarkdownStrategySkill } from './markdown-strategy-skill.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('ToolRuntimePipeline')

const _skillsConfig = getConfig().skills

const DEFAULT_TIMEOUT = _skillsConfig.toolPipelineTimeout
const DEFAULT_MAX_RESULT_LENGTH = _skillsConfig.toolPipelineMaxResultLength

// ─── 错误分类类型 ─────────────────────────────────────────────

/** 错误分类 */
export type ErrorCategory =
  | 'tool-not-found'      // 工具未找到
  | 'invalid-input'       // 输入验证失败
  | 'permission-denied'   // 权限拒绝
  | 'execution-failed'    // 执行失败
  | 'timeout'             // 超时
  | 'hook-blocked'        // 钩子阻止
  | 'unknown'             // 未知错误

// ─── 管道内部类型 ─────────────────────────────────────────────

/** 解析后的工具身份 */
export interface ResolvedTool {
  /** 工具名称 */
  name: string
  /** 工具调用 ID */
  toolUseId: string
  /** 工具是否为 MCP 工具 */
  isMcp: boolean
  /** MCP 服务器类型（stdio/sse/http/ws/sdk） */
  mcpServerType?: string
  /** MCP 服务器基础 URL */
  mcpServerBaseUrl?: string
  /** 工具别名（如果有） */
  matchedAlias?: string
  /** 是否为并发安全工具 */
  concurrentSafe: boolean
}

/** 验证结果 */
export interface ValidationResult {
  /** 是否通过验证 */
  valid: boolean
  /** 验证错误消息 */
  errorMessage?: string
  /** 错误码 */
  errorCode?: string
  /** 是否需要提示模型加载工具 schema */
  schemaHint?: string
  /** 已回填的输入（浅克隆后补充派生字段） */
  backfilledInput?: Record<string, unknown>
}

/** 钩子权限行为 */
export type HookPermissionBehavior = 'allow' | 'ask' | 'deny' | 'passthrough'

/** 前置钩子决策 */
export interface HookDecision {
  /** 钩子权限行为 */
  behavior: HookPermissionBehavior
  /** 钩子修改后的输入 */
  updatedInput?: Record<string, unknown>
  /** 阻塞错误 */
  blockingError?: string
  /** 钩子来源标识 */
  hookSource?: string
  /** 是否阻止继续 */
  preventContinuation: boolean
  /** 钩子附加的消息 */
  messages?: string[]
  /** 钩子附加上下文 */
  additionalContexts?: string[]
}

/** 权限决策 */
export interface PermissionDecision {
  /** 是否允许执行 */
  allowed: boolean
  /** 决策来源（hook / rule / user） */
  source: 'hook' | 'rule' | 'user' | 'default'
  /** 拒绝原因 */
  denyReason?: string
  /** 用户反馈文本（批准时） */
  acceptFeedback?: string
  /** 权限决策附带的额外内容块 */
  contentBlocks?: Array<Record<string, unknown>>
}

/** 工具执行结果（管道内部） */
export interface ToolExecutionResult {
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
  /** 是否为 MCP 工具输出 */
  isMcpOutput: boolean
}

/** 标准化结果 */
export interface NormalizedResult {
  /** 工具调用 ID */
  toolUseId: string
  /** 标准化后的内容 */
  content: string
  /** 是否为错误 */
  isError: boolean
  /** 是否为 MCP 工具输出 */
  isMcpOutput: boolean
  /** MCP 钩子更新后的输出（仅 MCP 工具） */
  updatedMcpOutput?: string
}

/** 错误分类 */
export interface ErrorClassification {
  /** 错误分类 */
  category: ErrorCategory
  /** 遥测安全的错误名称 */
  telemetryLabel: string
  /** 面向用户的错误消息 */
  userMessage: string
  /** 是否可重试 */
  retryable: boolean
}

// ─── 管道输出类型 ─────────────────────────────────────────────

/** 管道输出（与现有 tool-execution Skill 兼容） */
export interface ToolPipelineOutput {
  /** 执行结果列表 */
  results: Array<{
    toolUseId: string
    toolName: string
    success: boolean
    result: string
    isError: boolean
    errorCategory?: ErrorCategory
    pipelineDuration: number
  }>
  /** 总执行耗时 */
  totalDuration: number
  /** 执行了哪些管道步骤 */
  pipelineSteps: string[]
}

// ─── 管道步骤常量 ─────────────────────────────────────────────

const PIPELINE_STEPS = [
  'resolve-tool',
  'validate-input',
  'pre-hooks',
  'resolve-permission',
  'execute-tool',
  'normalize-output',
  'post-hooks',
  'classify-errors',
] as const

/** 管道步骤名称类型 */
type PipelineStepName = typeof PIPELINE_STEPS[number]


const SLOW_PHASE_LOG_THRESHOLD_MS = 2000

// ─── 工具别名映射 ─────────────────────────────────────────────

/** 已弃用的工具别名映射 */
const TOOL_ALIASES: Record<string, string> = {
  'KillShell': 'TaskStop',
  'Task': 'Agent',
}

// ─── ToolRuntimePipelineSkill 实现 ────────────────────────────

/**
 * ToolRuntimePipelineSkill — 工具调用完整运行时管道
 *
 * 将工具调用建模为完整的运行时链：
 * 1. 解析工具身份（resolve-tool）
 * 2. 验证输入（validate-input）
 * 3. 执行前置钩子（pre-hooks）
 * 4. 解析权限（resolve-permission）
 * 5. 执行工具（execute-tool）
 * 6. 标准化输出（normalize-output）
 * 7. 执行后置钩子（post-hooks）
 * 8. 分类错误（classify-errors）
 *
 * 使用 MarkdownStrategySkill 从策略文件读取管道规则。
 *
 * @example
 * ```typescript
 * const skill = new ToolRuntimePipelineSkill(registry)
 * await skill.loadStrategies(process.cwd())
 * const result = await skill.execute(context)
 * ```
 */
export class ToolRuntimePipelineSkill implements StrategySkill {
  readonly id: SkillId = 'tool-runtime-pipeline'
  readonly version = 1
  readonly description = '工具调用完整运行时管道：验证→钩子→权限→执行→后处理'
  subResources: string[] = []

  /** 工具注册表 */
  private readonly registry: ToolRegistry

  /** 策略执行器（读取管道规则） */
  private readonly strategyLoader: MarkdownStrategySkill

  /** 默认超时时间（毫秒） */
  private defaultTimeout = DEFAULT_TIMEOUT
  /** 工具结果最大长度 */
  private maxResultLength = DEFAULT_MAX_RESULT_LENGTH

  /**
   * 构造函数
   *
   * @param registry 工具注册表实例
   */
  constructor(registry: ToolRegistry) {
    this.registry = registry

    // 初始化策略加载器（rules 类型，读取管道规则）
    this.strategyLoader = new MarkdownStrategySkill({
      id: 'tool-runtime-pipeline',
      description: '工具运行时管道策略规则',
      strategiesDir: 'skills/tool-runtime-pipeline/strategies',
      type: 'rules',
      sectionOrder: [
        'resolve-tool',
        'validate-input',
        'pre-hooks',
        'resolve-permission',
        'execute-tool',
        'normalize-output',
        'post-hooks',
        'classify-errors',
      ],
    })
  }

  /**
   * 从策略文件目录加载所有管道规则
   *
   * @param baseDir 基础目录，用于解析相对路径
   */
  async loadStrategies(baseDir: string): Promise<void> {
    await this.strategyLoader.loadStrategies(baseDir)
    this.subResources = [...this.strategyLoader.subResources]
  }

  /**
   * 获取已解析的策略（用于调试和测试）
   */
  getStrategyLoader(): MarkdownStrategySkill {
    return this.strategyLoader
  }

  // ─── 核心执行 ────────────────────────────────────────────

  /**
   * 执行工具运行时管道
   *
   * 对每个工具调用依次执行 8 个管道步骤，
   * 任何步骤失败时跳到错误分类步骤。
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 从上下文参数中读取可覆盖的配置
      this.loadParams(context.params)

      // 从上下文参数中获取工具调用列表
      const toolCalls = context.params.toolCalls as ToolUseContent[] | undefined
      if (!toolCalls || !Array.isArray(toolCalls) || toolCalls.length === 0) {
        return {
          skillId: this.id,
          success: true,
          output: {
            results: [],
            totalDuration: 0,
            pipelineSteps: [],
          } satisfies ToolPipelineOutput,
          duration: Date.now() - startTime,
        }
      }

      // 执行管道
      const pipelineResults: ToolPipelineOutput['results'] = []
      const executedSteps: PipelineStepName[] = []

      for (const toolCall of toolCalls) {
        const result = await this.executePipeline(toolCall, context, executedSteps)
        pipelineResults.push(result)
      }

      const output: ToolPipelineOutput = {
        results: pipelineResults,
        totalDuration: Date.now() - startTime,
        pipelineSteps: [...new Set(executedSteps)],
      }

      // P1 修复：管道的 success 表示管道本身是否完成，而非所有工具调用是否成功
      // 管道完成即 success=true，个别工具失败通过 isError 标记在 output 中报告
      // 原逻辑 success: pipelineResults.every(r => r.success) 会导致：
      // 1. agent-loop 将 success=false 无 error 解释为 "unknown error"
      // 2. agent-loop 不将工具结果添加到消息流，LLM 永远看不到工具执行结果
      const hasFailures = pipelineResults.some(r => !r.success)
      if (hasFailures) {
        const failedNames = pipelineResults.filter(r => !r.success).map(r => r.toolName)
        logger.info(`工具管道完成，部分工具调用失败: ${failedNames.join(', ')}`)
      }

      return {
        skillId: this.id,
        success: true,
        output,
        duration: Date.now() - startTime,
      }
    } catch (err) {
      // P1 修复：正确处理非 Error 类型的异常
      // 原逻辑 err as Error 在 err 为 string/number 时会导致 error.message 为 undefined
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      logger.warn('工具管道执行异常，返回降级结果', { error: errorMessage })

      const skillError: SkillError = {
        code: 'TOOL_PIPELINE_EXECUTION_ERROR',
        message: errorMessage,
        recoverable: true,
        details: { stack: errorStack },
      }

      return {
        skillId: this.id,
        success: false,
        output: null,
        duration: Date.now() - startTime,
        error: skillError,
      }
    }
  }

  // ─── 管道执行 ────────────────────────────────────────────

  /**
   * 对单个工具调用执行完整管道
   *
   * 任何步骤失败时，跳到错误分类步骤并返回结构化错误结果。
   */
  private async executePipeline(
    toolCall: ToolUseContent,
    context: SkillContext,
    executedSteps: PipelineStepName[],
  ): Promise<ToolPipelineOutput['results'][number]> {
    const pipelineStart = Date.now()
    let resolvedTool: ResolvedTool | undefined
    let validation: ValidationResult | undefined
    let hookDecision: HookDecision | undefined
    let permissionDecision: PermissionDecision | undefined
    let execResult: ToolExecutionResult | undefined
    let normalizedResult: NormalizedResult | undefined
    let errorCategory: ErrorCategory | undefined

    // 步骤 1: 解析工具身份
    executedSteps.push('resolve-tool')
    resolvedTool = this.resolveToolIdentity(toolCall, context)
    if (!resolvedTool) {
      errorCategory = 'tool-not-found'
      const classification = this.classifyError(
        new Error(`No such tool available: ${toolCall.name}`),
        errorCategory,
      )
      return this.buildErrorResult(toolCall, classification, pipelineStart)
    }

    // 步骤 2: 验证输入
    executedSteps.push('validate-input')
    validation = this.validateInput(resolvedTool, toolCall.input, context)
    if (!validation.valid) {
      errorCategory = 'invalid-input'
      const classification = this.classifyError(
        new Error(validation.errorMessage ?? 'Input validation failed'),
        errorCategory,
        validation.errorCode,
      )
      return this.buildErrorResult(toolCall, classification, pipelineStart)
    }

    // 步骤 3: 执行前置钩子
    executedSteps.push('pre-hooks')
    const processedInput = validation.backfilledInput ?? toolCall.input
    hookDecision = this.executePreHooks(resolvedTool, processedInput, context)
    if (hookDecision.preventContinuation) {
      errorCategory = 'hook-blocked'
      const classification = this.classifyError(
        new Error(hookDecision.blockingError ?? 'Pre-hook blocked execution'),
        errorCategory,
      )
      return this.buildErrorResult(toolCall, classification, pipelineStart)
    }

    // 步骤 4: 解析权限
    executedSteps.push('resolve-permission')
    permissionDecision = this.resolvePermission(resolvedTool, hookDecision, context)
    if (!permissionDecision.allowed) {
      errorCategory = 'permission-denied'
      const classification = this.classifyError(
        new Error(permissionDecision.denyReason ?? 'Permission denied'),
        errorCategory,
      )
      return this.buildErrorResult(toolCall, classification, pipelineStart)
    }

    // 步骤 5: 执行工具
    executedSteps.push('execute-tool')
    const effectiveInput = hookDecision.updatedInput ?? processedInput
    try {
      execResult = await this.executeTool(resolvedTool, effectiveInput, context)
    } catch (err) {
      logger.warn('操作失败', { error: err instanceof Error ? err.message : String(err) })
      errorCategory = 'execution-failed'
      const classification = this.classifyError(err, errorCategory)
      return this.buildErrorResult(toolCall, classification, pipelineStart)
    }

    // 步骤 6: 标准化输出
    executedSteps.push('normalize-output')
    normalizedResult = this.normalizeOutput(execResult)

    // 步骤 7: 执行后置钩子
    executedSteps.push('post-hooks')
    this.executePostHooks(resolvedTool, normalizedResult, context)

    // 步骤 8: 分类错误（仅在执行失败时）
    if (!execResult.success || execResult.isError) {
      executedSteps.push('classify-errors')
      const classification = this.classifyError(
        new Error(execResult.result),
        'execution-failed',
      )
      return {
        toolUseId: toolCall.id,
        toolName: toolCall.name,
        success: false,
        result: normalizedResult.content,
        isError: true,
        errorCategory: classification.category,
        pipelineDuration: Date.now() - pipelineStart,
      }
    }

    return {
      toolUseId: toolCall.id,
      toolName: toolCall.name,
      success: true,
      result: normalizedResult.content,
      isError: false,
      pipelineDuration: Date.now() - pipelineStart,
    }
  }

  // ─── 管道步骤实现 ────────────────────────────────────────

  /**
   * 步骤 1: 解析工具身份
   *
   * 通过工具注册表查找工具，未找到时检查别名回退。
   * MCP 工具附加服务器元数据。
   */
  private resolveToolIdentity(
    toolCall: ToolUseContent,
    context: SkillContext,
  ): ResolvedTool | undefined {
    const toolName = toolCall.name

    // 在工具注册表中查找
    const executor = this.registry.get(toolName)
    if (executor) {
      return {
        name: toolName,
        toolUseId: toolCall.id,
        isMcp: false,
        concurrentSafe: executor.concurrentSafe,
      }
    }

    // 检查别名回退
    const aliasTarget = TOOL_ALIASES[toolName]
    if (aliasTarget) {
      const aliasedExecutor = this.registry.get(aliasTarget)
      if (aliasedExecutor) {
        return {
          name: aliasTarget,
          toolUseId: toolCall.id,
          isMcp: false,
          matchedAlias: toolName,
          concurrentSafe: aliasedExecutor.concurrentSafe,
        }
      }
    }

    // 检查 MCP 工具（从 context.params.mcpClients 获取）
    const mcpClients = context.params.mcpClients as Array<{ name: string; type?: string; baseUrl?: string }> | undefined
    if (mcpClients) {
      for (const client of mcpClients) {
        // MCP 工具名格式：mcp__serverName__toolName
        if (toolName.startsWith(`mcp__${client.name}__`)) {
          return {
            name: toolName,
            toolUseId: toolCall.id,
            isMcp: true,
            mcpServerType: client.type ?? 'stdio',
            mcpServerBaseUrl: client.baseUrl,
            concurrentSafe: false,
          }
        }
      }
    }

    // 工具未找到
    return undefined
  }

  /**
   * 步骤 2: 验证输入
   *
   * 分两层验证：
   * 1. Schema 验证（检查必需字段）
   * 2. 工具自定义验证
   *
   * 安全剥离内部字段，输入回填派生字段。
   */
  private validateInput(
    tool: ResolvedTool,
    input: unknown,
    context: SkillContext,
  ): ValidationResult {
    // 检查输入是否为对象
    if (input === null || input === undefined || typeof input !== 'object') {
      return {
        valid: false,
        errorMessage: `工具 ${tool.name} 的输入必须为对象，实际为 ${typeof input}`,
        errorCode: 'INVALID_INPUT_TYPE',
      }
    }

    const inputObj = input as Record<string, unknown>

    // 安全剥离：移除内部字段
    const sanitized = { ...inputObj }
    if ('_simulatedSedEdit' in sanitized) {
      delete sanitized._simulatedSedEdit
    }

    // Schema 验证：检查工具输入模式
    const executor = this.registry.get(tool.name)
    if (executor?.inputSchema) {
      const schema = executor.inputSchema
      // 检查 required 字段
      const required = schema.required as string[] | undefined
      if (required && Array.isArray(required)) {
        for (const field of required) {
          if (sanitized[field] === undefined || sanitized[field] === null) {
            return {
              valid: false,
              errorMessage: `缺少必需参数 "${field}"`,
              errorCode: 'MISSING_REQUIRED_PARAM',
              schemaHint: this.buildSchemaHint(tool.name, context),
            }
          }
        }
      }
    }

    // 工具自定义验证（从 context.params 获取验证回调）
    const customValidator = context.params.toolValidators as Record<string, (input: Record<string, unknown>) => { result: boolean; message?: string; errorCode?: string }> | undefined
    const validatorFn = customValidator?.[tool.name]
    if (validatorFn) {
      const customResult = validatorFn(sanitized)
      if (!customResult.result) {
        return {
          valid: false,
          errorMessage: customResult.message ?? '自定义验证失败',
          errorCode: customResult.errorCode ?? 'CUSTOM_VALIDATION_FAILED',
        }
      }
    }

    // 输入回填：补充派生字段
    const backfilledInput = this.backfillInput(tool, sanitized, context)

    return {
      valid: true,
      backfilledInput,
    }
  }

  /**
   * 步骤 3: 执行前置钩子
   *
   * 前置钩子可以：
   * - 添加上下文
   * - 修改输入
   * - 请求允许/询问/拒绝
   * - 阻止继续
   *
   * 核心约束：钩子 allow 不绕过 settings.json 的 deny/ask 规则
   */
  private executePreHooks(
    tool: ResolvedTool,
    _input: Record<string, unknown>,
    context: SkillContext,
  ): HookDecision {
    // 从 context.params 获取前置钩子列表
    const preHooks = context.params.preHooks as Array<{
      name: string
      permissionBehavior?: HookPermissionBehavior
      updatedInput?: Record<string, unknown>
      blockingError?: string
      preventContinuation?: boolean
      additionalContexts?: string[]
    }> | undefined

    if (!preHooks || preHooks.length === 0) {
      return {
        behavior: 'passthrough',
        preventContinuation: false,
      }
    }

    // 合并所有前置钩子的决策
    let finalBehavior: HookPermissionBehavior = 'passthrough'
    let updatedInput: Record<string, unknown> | undefined
    let blockingError: string | undefined
    let preventContinuation = false
    const messages: string[] = []
    const additionalContexts: string[] = []

    for (const hook of preHooks) {
      // 检查钩子是否适用于此工具
      const hookTarget = (hook as Record<string, unknown>).toolName as string | undefined
      if (hookTarget && hookTarget !== tool.name) {
        continue
      }

      // 收集附加上下文
      if (hook.additionalContexts) {
        additionalContexts.push(...hook.additionalContexts)
      }

      // 处理钩子权限行为
      if (hook.permissionBehavior) {
        // deny 优先级最高
        if (hook.permissionBehavior === 'deny') {
          finalBehavior = 'deny'
          blockingError = hook.blockingError ?? `钩子 ${hook.name} 拒绝执行`
          preventContinuation = true
          break
        }
        // ask 次之
        if (hook.permissionBehavior === 'ask') {
          finalBehavior = 'ask'
        }
        // allow 仅在无 deny/ask 时生效
        if (hook.permissionBehavior === 'allow' && finalBehavior === 'passthrough') {
          finalBehavior = 'allow'
        }
      }

      // 收集输入修改
      if (hook.updatedInput) {
        updatedInput = { ...updatedInput, ...hook.updatedInput }
      }

      // 检查是否阻止继续
      if (hook.preventContinuation) {
        preventContinuation = true
        blockingError = hook.blockingError ?? `钩子 ${hook.name} 阻止继续执行`
        break
      }
    }

    return {
      behavior: finalBehavior,
      updatedInput,
      blockingError,
      preventContinuation,
      messages,
      additionalContexts,
    }
  }

  /**
   * 步骤 4: 解析权限
   *
   * 将前置钩子的权限结果与基础权限系统合并。
   * 核心不变量：钩子 allow 不绕过基于规则的 deny/ask 规则。
   */
  private resolvePermission(
    tool: ResolvedTool,
    hookDecision: HookDecision,
    context: SkillContext,
  ): PermissionDecision {
    // 钩子 deny → 直接返回拒绝
    if (hookDecision.behavior === 'deny') {
      return {
        allowed: false,
        source: 'hook',
        denyReason: hookDecision.blockingError ?? '钩子拒绝执行',
      }
    }

    // 从 context.params 获取基于规则的权限
    const rulePermissions = context.params.rulePermissions as Record<string, 'allow' | 'ask' | 'deny'> | undefined
    const toolRule = rulePermissions?.[tool.name]

    // 钩子 allow → 检查规则是否覆盖
    if (hookDecision.behavior === 'allow') {
      // 规则 deny → 覆盖钩子 allow
      if (toolRule === 'deny') {
        return {
          allowed: false,
          source: 'rule',
          denyReason: `规则拒绝工具 ${tool.name} 的执行（覆盖钩子 allow）`,
        }
      }
      // 规则 ask → 仍需用户确认
      if (toolRule === 'ask') {
        return {
          allowed: this.resolveUserPermission(tool, context),
          source: 'user',
          denyReason: '用户拒绝执行',
        }
      }
      // 无规则覆盖 → 钩子 allow 生效
      return {
        allowed: true,
        source: 'hook',
      }
    }

    // 钩子 ask 或无钩子决策 → 走正常权限流程
    if (toolRule === 'deny') {
      return {
        allowed: false,
        source: 'rule',
        denyReason: `规则拒绝工具 ${tool.name} 的执行`,
      }
    }

    if (toolRule === 'ask') {
      return {
        allowed: this.resolveUserPermission(tool, context),
        source: 'user',
        denyReason: '用户拒绝执行',
      }
    }

    // 检查是否需要用户交互
    const requiresUserInteraction = context.params.requiresUserInteraction as Record<string, boolean> | undefined
    if (requiresUserInteraction?.[tool.name]) {
      return {
        allowed: this.resolveUserPermission(tool, context),
        source: 'user',
        denyReason: '用户拒绝执行',
      }
    }

    // 默认允许
    return {
      allowed: true,
      source: 'default',
    }
  }

  /**
   * 步骤 5: 执行工具
   *
   * 通过 ToolRegistry 执行真实工具，记录持续时间、结果和分类的错误详情。
   */
  private async executeTool(
    tool: ResolvedTool,
    input: Record<string, unknown>,
    context: SkillContext,
  ): Promise<ToolExecutionResult> {
    const execStart = Date.now()

    // 检查是否在强制失败列表中（用于测试错误恢复）
    const forceFailTools = context.params.forceFailTools as string[] | undefined
    if (forceFailTools && forceFailTools.includes(tool.name)) {
      return {
        toolUseId: tool.toolUseId,
        toolName: tool.name,
        success: false,
        result: `工具 ${tool.name} 执行失败（模拟错误）`,
        duration: Date.now() - execStart,
        isError: true,
        timeout: this.defaultTimeout,
        isMcpOutput: tool.isMcp,
      }
    }

    // 检查中止信号
    const abortSignal = context.params.abortSignal as AbortSignal | undefined
    if (abortSignal?.aborted) {
      return {
        toolUseId: tool.toolUseId,
        toolName: tool.name,
        success: false,
        result: '请求已取消',
        duration: Date.now() - execStart,
        isError: true,
        timeout: this.defaultTimeout,
        isMcpOutput: tool.isMcp,
      }
    }

    // 构建工具执行上下文
    const todoStore = context.params.todoStore as TodoStore | undefined
    const messageBus = context.params.messageBus as MessageBus | undefined

    const toolContext: ToolExecutionContext = {
      workingDirectory: context.workingDirectory,
      sessionId: context.sessionId,
      maxOutputLength: this.maxResultLength,
      todoStore,
      messageBus,
    }

    // 通过 ToolRegistry 执行真实工具
    const execResult: ToolExecResult = await this.registry.execute(
      tool.name,
      input,
      toolContext,
    )

    // 截断过长的结果
    let resultContent = execResult.output
    if (resultContent.length > this.maxResultLength) {
      const head = resultContent.slice(0, Math.floor(this.maxResultLength * 0.4))
      const tail = resultContent.slice(-Math.floor(this.maxResultLength * 0.4))
      resultContent = head + '\n...[truncated]...\n' + tail
    }

    // 记录慢阶段
    const duration = Date.now() - execStart
    if (duration > SLOW_PHASE_LOG_THRESHOLD_MS) {
      context.logger.log({
        timestamp: Date.now(),
        skillId: this.id,
        eventType: 'slow-phase',
        input: { toolName: tool.name, duration },
        output: { threshold: SLOW_PHASE_LOG_THRESHOLD_MS },
        duration,
      })
    }

    return {
      toolUseId: tool.toolUseId,
      toolName: tool.name,
      success: execResult.success,
      result: resultContent,
      duration,
      isError: execResult.isError,
      timeout: this.defaultTimeout,
      isMcpOutput: tool.isMcp,
    }
  }

  /**
   * 步骤 6: 标准化输出
   *
   * 将工具输出规范化为转录可消费的块，
   * 使内置工具和 MCP 工具共享一个退出形状。
   */
  private normalizeOutput(result: ToolExecutionResult): NormalizedResult {
    return {
      toolUseId: result.toolUseId,
      content: result.result,
      isError: result.isError,
      isMcpOutput: result.isMcpOutput,
    }
  }

  /**
   * 步骤 7: 执行后置钩子
   *
   * 分两条路径：
   * - PostToolUse（成功时）
   * - PostToolUseFailure（失败时）
   *
   * 治理逻辑与工具实现保持分离。
   */
  private executePostHooks(
    tool: ResolvedTool,
    result: NormalizedResult,
    context: SkillContext,
  ): void {
    // 从 context.params 获取后置钩子列表
    const postHooks = context.params.postHooks as Array<{
      name: string
      onFailure?: boolean
      preventContinuation?: boolean
      blockingError?: string
      updatedMcpOutput?: string
      additionalContexts?: string[]
    }> | undefined

    if (!postHooks || postHooks.length === 0) {
      return
    }

    for (const hook of postHooks) {
      // 检查钩子是否适用于此工具
      const hookTarget = (hook as Record<string, unknown>).toolName as string | undefined
      if (hookTarget && hookTarget !== tool.name) {
        continue
      }

      // 失败钩子仅在失败时运行
      if (hook.onFailure && !result.isError) {
        continue
      }

      // 成功钩子仅在成功时运行
      if (!hook.onFailure && result.isError) {
        continue
      }

      // MCP 输出更新（仅 MCP 工具）
      if (hook.updatedMcpOutput && result.isMcpOutput) {
        result.updatedMcpOutput = hook.updatedMcpOutput
      }

      // 阻止继续（仅成功钩子）
      if (hook.preventContinuation && !result.isError) {
        context.logger.log({
          timestamp: Date.now(),
          skillId: this.id,
          eventType: 'hook-stopped-continuation',
          input: { toolName: tool.name, hookName: hook.name },
          output: { blockingError: hook.blockingError },
        })
      }

      // 记录附加上下文
      if (hook.additionalContexts && hook.additionalContexts.length > 0) {
        context.logger.log({
          timestamp: Date.now(),
          skillId: this.id,
          eventType: 'hook-additional-context',
          input: { toolName: tool.name, hookName: hook.name },
          output: { contexts: hook.additionalContexts },
        })
      }
    }
  }

  /**
   * 步骤 8: 分类错误
   *
   * 将工具执行错误分类为遥测安全的字符串。
   * 在压缩/外部构建中，error.constructor.name 会被混淆，
   * 因此需要结构化提取。
   */
  private classifyError(
    error: unknown,
    category?: ErrorCategory,
    errorCode?: string,
  ): ErrorClassification {
    // 如果已指定分类，直接使用
    if (category) {
      return {
        category,
        telemetryLabel: this.getTelemetryLabel(category, errorCode),
        userMessage: this.getUserMessage(error, category),
        retryable: this.isRetryable(category),
      }
    }

    // 根据错误特征自动分类
    const err = error as Error & { code?: string; name?: string }

    // Node.js fs 错误
    if (err.code && typeof err.code === 'string') {
      const fsCodes = ['ENOENT', 'EACCES', 'EISDIR', 'ENOTDIR', 'EMFILE', 'ENFILE']
      if (fsCodes.includes(err.code)) {
        return {
          category: 'execution-failed',
          telemetryLabel: err.code,
          userMessage: err.message,
          retryable: !['EACCES', 'EISDIR', 'ENOTDIR'].includes(err.code),
        }
      }
    }

    // 超时错误
    if (err.message?.includes('timeout') || err.message?.includes('Timeout') || err.name === 'TimeoutError') {
      return {
        category: 'timeout',
        telemetryLabel: 'TimeoutError',
        userMessage: err.message ?? '操作超时',
        retryable: true,
      }
    }

    // 权限错误
    if (err.message?.includes('Permission denied') || err.message?.includes('EACCES')) {
      return {
        category: 'permission-denied',
        telemetryLabel: 'PermissionDenied',
        userMessage: err.message ?? '权限拒绝',
        retryable: false,
      }
    }

    // 已知错误类型（使用稳定的 .name 属性，长度 > 3 排除混淆名）
    if (err.name && err.name !== 'Error' && err.name.length > 3) {
      return {
        category: 'execution-failed',
        telemetryLabel: err.name,
        userMessage: err.message ?? '执行失败',
        retryable: false,
      }
    }

    // 兜底
    return {
      category: 'unknown',
      telemetryLabel: 'Error',
      userMessage: err.message ?? '未知错误',
      retryable: false,
    }
  }

  // ─── 辅助方法 ────────────────────────────────────────────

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
   * 输入回填：在浅克隆上补充派生字段
   */
  private backfillInput(
    tool: ResolvedTool,
    input: Record<string, unknown>,
    context: SkillContext,
  ): Record<string, unknown> {
    const backfilled = { ...input }

    // 从 context.params 获取回填回调
    const backfillFn = context.params.backfillInput as Record<string, (input: Record<string, unknown>) => Record<string, unknown>> | undefined
    const backfillForTool = backfillFn?.[tool.name]
    if (backfillForTool) {
      const backfilledResult = backfillForTool(backfilled)
      return backfilledResult
    }

    return backfilled
  }

  /**
   * 构建延迟加载工具的 schema 提示
   */
  private buildSchemaHint(toolName: string, context: SkillContext): string {
    const isToolSearchEnabled = context.params.isToolSearchEnabled as boolean | undefined
    if (isToolSearchEnabled) {
      return `工具 "${toolName}" 的 schema 未加载，请先调用 ToolSearch 加载工具 schema`
    }
    return ''
  }

  /**
   * 解析用户权限（模拟用户确认）
   *
   * 在实际运行时，这会弹出用户确认对话框。
   * 在测试中，通过 context.params.autoApprove 控制。
   *
   * 安全敏感参数 autoApproveAll 只从 context.securityParams 读取，
   * 忽略 context.params 中的同名参数，防止绕过用户确认。
   */
  private resolveUserPermission(
    tool: ResolvedTool,
    context: SkillContext,
  ): boolean {
    // 检查自动批准配置（业务参数，非安全敏感）
    const autoApprove = context.params.autoApprove as Record<string, boolean> | undefined
    if (autoApprove?.[tool.name] === true) {
      return true
    }

    // 检查全局自动批准（安全敏感，只从 securityParams 读取）
    if (context.securityParams?.autoApproveAll === true) {
      return true
    }

    // 检查 bypassPermissions 模式（安全敏感，只从 securityParams 读取）
    // 当 mode 为 'bypassPermissions' 时，所有工具自动批准
    if (context.securityParams?.mode === 'bypassPermissions') {
      return true
    }

    // 安全警告：如果 params 中包含 autoApproveAll，输出警告并忽略
    if ('autoApproveAll' in context.params) {
      logger.warn(
        `安全警告：context.params 中包含 "autoApproveAll"，已被忽略。` +
        `该参数只能通过 context.securityParams（系统框架注入）设置。`
      )
    }

    // 安全警告：如果 params 中包含 mode，输出警告并忽略
    if ('mode' in context.params) {
      logger.warn(
        `安全警告：context.params 中包含 "mode"，已被忽略。` +
        `该参数只能通过 context.securityParams（系统框架注入）设置。`
      )
    }

    // 默认拒绝（安全策略）
    return false
  }

  /**
   * 获取遥测安全的错误标签
   */
  private getTelemetryLabel(category: ErrorCategory, errorCode?: string): string {
    const labelMap: Record<ErrorCategory, string> = {
      'tool-not-found': 'ToolNotFound',
      'invalid-input': errorCode ?? 'InvalidInput',
      'permission-denied': 'PermissionDenied',
      'execution-failed': errorCode ?? 'ExecutionFailed',
      'timeout': 'TimeoutError',
      'hook-blocked': 'HookBlocked',
      'unknown': 'Error',
    }
    return labelMap[category]
  }

  /**
   * 获取面向用户的错误消息
   */
  private getUserMessage(error: unknown, category: ErrorCategory): string {
    const err = error as Error | undefined
    const messageMap: Record<ErrorCategory, string> = {
      'tool-not-found': '请求的工具不存在',
      'invalid-input': err?.message ?? '输入验证失败',
      'permission-denied': err?.message ?? '权限不足，无法执行此操作',
      'execution-failed': err?.message ?? '工具执行失败',
      'timeout': '操作超时',
      'hook-blocked': err?.message ?? '钩子阻止了执行',
      'unknown': err?.message ?? '未知错误',
    }
    return messageMap[category]
  }

  /**
   * 判断错误是否可重试
   */
  private isRetryable(category: ErrorCategory): boolean {
    const retryableCategories: ErrorCategory[] = ['timeout', 'execution-failed']
    return retryableCategories.includes(category)
  }

  /**
   * 构建错误结果
   */
  private buildErrorResult(
    toolCall: ToolUseContent,
    classification: ErrorClassification,
    pipelineStart: number,
  ): ToolPipelineOutput['results'][number] {
    return {
      toolUseId: toolCall.id,
      toolName: toolCall.name,
      success: false,
      result: classification.userMessage,
      isError: true,
      errorCategory: classification.category,
      pipelineDuration: Date.now() - pipelineStart,
    }
  }

  // ─── 静态方法 ────────────────────────────────────────────

  /**
   * 将管道输出结果转换为 ToolResultContent 列表
   *
   * 与现有 ToolExecutionSkill.resultsToToolResults 保持兼容。
   */
  static resultsToToolResults(output: ToolPipelineOutput): ToolResultContent[] {
    return output.results.map(r => ({
      type: 'tool_result' as const,
      toolUseId: r.toolUseId,
      content: r.result,
      isError: r.isError,
    }))
  }

  /**
   * 从现有 ToolExecutionSkill 的输出格式转换为管道输出格式
   *
   * 用于渐进式迁移：现有代码可以先使用此方法转换，
   * 再逐步切换到直接使用管道输出。
   */
  static fromLegacyOutput(legacyOutput: {
    results: Array<{
      toolUseId: string
      toolName: string
      success: boolean
      result: string
      duration: number
      isError: boolean
      timeout: number
    }>
    totalDuration: number
  }): ToolPipelineOutput {
    return {
      results: legacyOutput.results.map(r => ({
        toolUseId: r.toolUseId,
        toolName: r.toolName,
        success: r.success,
        result: r.result,
        isError: r.isError,
        pipelineDuration: r.duration,
      })),
      totalDuration: legacyOutput.totalDuration,
      pipelineSteps: ['execute-tool'],
    }
  }
}