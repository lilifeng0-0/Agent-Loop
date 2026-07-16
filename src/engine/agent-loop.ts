/**
 * AgentLoop — 核心代理循环
 *
 * 实现 Agent Loop 的核心 while(true) 循环：
 * 1. 获取最新 Skill 配置
 * 2. 上下文压缩 / 上下文卫生（V3）
 * 3. System Prompt 组装（V3: 注入行为规则）
 * 4. LLM 调用（通过 LLMClient 接入真实 API）
 * 5. 权限检查 + 工具执行 + 错误恢复
 * 6. 消息后处理
 * 7. 检查 stop_reason 是否继续循环
 *
 * V2 扩展：在关键位置插入 MCP/Rules/Hooks/Context/Fork 集成调用点，
 * 通过配置开关独立启用/禁用，V2 功能未启用时按原有逻辑运行。
 *
 * V3 扩展：通过 PipelineStrategy 策略模式注入 V1/V3 管道差异：
 * - V3: context-hygiene + behavior-institution + blast-radius-permission
 *       + hook-governance + tool-runtime-pipeline + verification-agent
 * - V1: compression + permission + tool-execution
 * 公共逻辑完全共享，enableNewPipeline 配置仍然有效。
 *
 * 支持通过 LLMClient 接入真实的 Anthropic / OpenAI API。
 *
 * 重构：已拆分为独立模块：
 * - prompt-sanitizer.ts — Prompt 净化
 * - skill-pipeline.ts — Skill 管道（输出校验、权限解析）
 * - llm-caller.ts — LLM 调用封装 + P2-26 费用控制
 * - tool-executor.ts — 工具执行辅助
 *
 * @module engine/agent-loop
 */

import type { SkillId, StrategySkill, SkillRegistry } from '../types/skill.js'
import type { SkillContext, SkillResult, TokenUsage, ModelConfig } from '../types/context.js'
import type { Message, MessageContent, ToolUseContent, ToolDefinition } from '../types/message.js'
import type { AdvisorReviewOutcome } from '../types/advisor.js'
import * as path from 'node:path'
import { ExecutionLogger } from './execution-logger.js'
import { createLogger } from '../utils/logger.js'
import { AGENT_LOOP_THRESHOLDS } from '../config/thresholds.js'

const logger = createLogger('AgentLoop')
import type { InterceptionPointId } from '../server/types.js'

import type { LLMClient } from './llm/types.js'
import { SkillLoader } from './skill-loader.js'
import type { MCPServerConfig } from '../mcp/types.js'
import type { CheckpointConfig } from '../fork/types.js'
import type { HookDecision } from '../hooks/types.js'
import { SkillMCPIntegration } from '../integration/skill-mcp.js'
import { SkillHooksIntegration } from '../integration/skill-hooks.js'
import { SkillRulesIntegration } from '../integration/skill-rules.js'
import { RulesLoader } from '../rules/loader.js'
import { ContextInjector } from '../context/injector.js'
import { ForkAgentManager } from '../fork/agent-manager.js'
import { MCPClientManager } from '../mcp/client-manager.js'
import { MCPToolDiscovery } from '../mcp/tool-discovery.js'
import { ToolRegistry } from '../tools/registry.js'
import { AgentTool } from '../tools/agent-tool.js'
import { AgentDefinitionRegistry } from '../tools/agent-definition.js'
import { TodoStore } from '../tools/todo-store.js'
import { MessageBus } from './message-bus.js'
import { HookRegistry } from '../hooks/registry.js'
import { HookExecutor } from '../hooks/executor.js'
import type { RulesLoadResult } from '../rules/types.js'
import type { ContextInjectionResult } from '../context/types.js'
import type { MemoryExtractionConfig } from '../context/extract-memories.js'
import { MemoryExtractor } from '../context/extract-memories.js'
import { AgentMemory } from '../context/agent-memory.js'
import { ConversationRoundCounter } from './conversation-round-counter.js'
import { ProjectProfileUpdater } from '../context/project-profile-updater.js'
import type { ConfirmManager } from './confirm-manager.js'
import type { EvolutionOrchestrator } from '../evolution/evolution-orchestrator.js'
import type { ExecutionLogStore } from '../evolution/execution-log-store.js'
import { mapToLogStoreEntry } from './execution-log-mapper.js'

// ─── 拆分模块导入 ─────────────────────────────────────────
import { validateSkillOutput, isPermissionOutput, isValidToolOutput, resolvePermissionAndFilterCalls, isEnforcementOutput, type EnforcementOutput } from './skill-pipeline.js'
import type { PermissionResolverDeps } from './skill-pipeline.js'
import { LLMCaller, CostLimitExceededError, CircuitBreakerOpenError, InputTooLargeError } from './llm-caller.js'
import type { LLMCallerConfig } from './llm-caller.js'
import { extractToolCalls, findParseErrorCalls, buildParseErrorResults, buildToolResultContents, buildPlanModeResults, shouldVerify, getChangedFiles, getLastUserMessage } from './tool-executor.js'
import { SkillRegistryImpl } from '../skills/skill-registry.js'
import { PromptComposer } from './prompt-composer.js'

/** AgentLoop 配置 */
export interface AgentLoopConfig {
  /** 模型配置 */
  modelConfig: ModelConfig
  /** 工作目录 */
  workingDirectory: string
  /** 最大迭代次数（默认 50） */
  maxIterations?: number
  /** 最大累计 token 预算（默认 100000），超过时停止循环 */
  maxTotalTokens?: number

  /** skills/ 目录路径 */
  skillsDir?: string
  /** LLM Provider（设置后使用真实 LLM） */
  provider?: 'anthropic' | 'openai'
  /** API Key（覆盖环境变量） */
  apiKey?: string
  /** 自定义端点 URL */
  baseURL?: string
  /** 是否使用流式输出（默认 true） */
  stream?: boolean

  // ─── 流式回调 ─────────────────────────────────────────
  /** 流式 token 回调（可选，LLM 返回流式 token 时触发） */
  onToken?: (token: string) => void

  /** Skill 执行状态回调（可选，管道步骤开始/完成时触发） */
  onSkillStatus?: (skillId: string, status: 'running' | 'success' | 'error', description: string) => void

  /** 工具调用回调（可选，LLM 发起工具调用时触发，用于推送 chat:tool_call 事件） */
  onToolCall?: (toolCallId: string, toolName: string, toolArgs: string, result?: string) => void

  // ─── V2 扩展字段 ───────────────────────────────
  /** MCP 服务器配置列表（V2，可选） */
  mcpServers?: MCPServerConfig[]
  /** Checkpoint 配置（V2，可选） */
  checkpointConfig?: CheckpointConfig
  /** hooks.json 文件路径（V2，可选） */
  hooksConfigPath?: string
  /** 是否启用 Rules 系统（V2，默认 true） */
  enableRules?: boolean
  /** 是否启用 CLAUDE.md/DESIGN.md（V2，默认 true） */
  enableClaudeMd?: boolean
  /** settings.json 中的 deny 规则（V2，可选） */
  settingsDeny?: string[]
  /** 确认管理器（V2，交互式确认） */
  confirmManager?: ConfirmManager
  /** 是否启用 Plan Mode（仅规划不执行，V2，默认 false） */
  planMode?: boolean
  /** EvolutionOrchestrator 引用（V2，WorkflowSchedule 触发） */
  evolutionOrchestrator?: EvolutionOrchestrator
  /** ExecutionLogStore（用于 Dream/Distill 查询历史执行数据，可选） */
  executionLogStore?: ExecutionLogStore
  /** 是否启用输出质量评估（默认 true，需要 EvolutionOrchestrator） */
  enableOutputEvaluation?: boolean

  /** 执行事件回调（可选，cleanup 时触发，用于推模式收集日志） */
  onLogsAvailable?: (events: import('../types/context.js').ExecutionEvent[]) => void

  // ─── V3 分层管道字段 ─────────────────────────────
  /** 是否启用新管道（12+ Skill 分层管道，V3，默认 true）
   *
   * 默认启用 V3 安全增强管道，提供更完善的权限控制和执行治理。
   * 启用后使用三层管道：
   * - 提示词层：prompt-assembly → context-hygiene → behavior-institution
   * - 执行层：LLM → blast-radius-permission → hook-governance → tool-runtime-pipeline
   * - 协作层：verification-agent → error-recovery → post-process
   *
   * 未启用时保持旧 6 Skill 线性管道，确保向后兼容。
   */
  enableNewPipeline?: boolean

  /** 拦截点绑定：拦截点 ID → Skill ID 列表（由前端画布配置） */
  interceptionPointBindings?: Record<string, string[]>

  // ─── 外部注入的共享依赖 ─────────────────────────────
  /** 外部注入的 SkillRegistry（可选，支持 SkillLoader 或 SkillRegistryImpl） */
  injectedSkillLoader?: SkillRegistry
  /** 外部注入的 ToolRegistry（可选，避免重复创建） */
  injectedToolRegistry?: ToolRegistry
  /** 外部注入的 ConfirmManager（可选，避免重复创建） */
  injectedConfirmManager?: ConfirmManager
  /** 外部注入的 MCPClientManager（可选，避免重复创建） */
  injectedMCPClientManager?: MCPClientManager

  // ─── P2-26: 费用控制字段 ─────────────────────────────
  /** P2-26: 单次 LLM 调用费用上限（美元，默认 2） */
  maxCostPerCall?: number
  /** P2-26: 会话累计费用上限（美元，默认 10） */
  maxTotalCost?: number

  // ─── 熔断器字段 ─────────────────────────────────────────
  /** 熔断器配置（可选，不传则使用默认值） */
  circuitBreaker?: import('./llm/circuit-breaker.js').CircuitBreakerConfig

  /** 安全参数（注入到 SkillContext.securityParams） */
  securityParams?: Record<string, unknown>

  // ─── 记忆提取字段 ─────────────────────────────────────
  /** 是否启用记忆提取（默认 true） */
  enableMemoryExtraction?: boolean
  /** 记忆提取配置（可选） */
  memoryExtractionConfig?: MemoryExtractionConfig
  /** Agent 类型标识（用于记忆提取，默认 'main'） */
  agentType?: string

  // ─── 用户设置字段 ─────────────────────────────────────
  /** 用户设置服务（可选，用于检查开关状态控制后端功能） */
  userSettingsService?: import('../server/services/user-settings.js').UserSettingsService

  // ─── Cache-First 字段 ─────────────────────────────────────
  /** 缓存策略模式：'balanced'（平衡，允许低频重建）| 'aggressive'（积极缓存，系统提示词完全不可变），默认 'balanced' */
  cacheMode?: import('./prompt-composer.js').CacheMode

  // ─── 角色字段 ─────────────────────────────────────────────
  /** 角色 ID（可选，用户选择的角色标识，用于 system-prompt Skill 注入角色 prompt） */
  roleId?: string
  /** 外部注入的角色注册表（可选，供 system-prompt Skill 查询角色定义） */
  injectedRoleRegistry?: import('../agent/role-loader.js').AgentRoleRegistryImpl
}

/** AgentLoop 运行结果 */
export interface AgentLoopResult {
  /** 最终消息列表 */
  messages: Message[]
  /** 总迭代次数 */
  iterations: number
  /** 是否正常结束 */
  completed: boolean
  /** 结束原因 */
  stopReason: string
  /** 执行日志 */
  logger: ExecutionLogger
  /** token 使用总计 */
  totalUsage: TokenUsage
  /** P2-26: 会话累计费用（美元） */
  totalCost?: number
}

/**
 * AgentLoop 实现
 *
 * 核心代理循环，协调策略 Skill 完成任务。
 * Skill 在每轮迭代顶部加载，确保使用最新配置。
 *
 * V2 扩展：在关键位置插入 MCP/Rules/Hooks/Context/Fork 集成调用点，
 * 通过配置开关独立启用/禁用，V2 功能未启用时按原有逻辑运行。
 *
 * V3 扩展：通过 PipelineStrategy 策略模式注入 V1/V3 管道差异：
 * - V3: context-hygiene + behavior-institution + blast-radius-permission
 *       + hook-governance + tool-runtime-pipeline + verification-agent
 * - V1: compression + permission + tool-execution
 * 公共逻辑（LLM 调用、Token 累计、Hook 执行、交互式确认等）完全共享。
 * enableNewPipeline 配置仍然有效，内部实现从 if-else 改为策略选择。
 *
 * 支持通过 LLMClient 接入真实的 Anthropic / OpenAI API。
 * 当 LLM 客户端未配置时，将抛出明确的错误提示。
 *
 * 重构：LLM 调用委托给 LLMCaller，工具执行辅助委托给 tool-executor，
 * Skill 管道校验委托给 skill-pipeline，Prompt 净化委托给 prompt-sanitizer。
 */
/** AgentLoop 内部使用的已解析配置（maxIterations 和 maxTotalTokens 已填充默认值） */
interface ResolvedAgentLoopConfig extends Omit<AgentLoopConfig, 'maxIterations' | 'maxTotalTokens'> {
  maxIterations: number
  maxTotalTokens: number
}

// ═══════════════════════════════════════════════════════════════
// 管道策略模式 — 消除 V1/V3 双路径重复代码
//
// V3 与 V1 管道的核心差异仅在 Skill 选择和部分步骤是否启用，
// 公共逻辑（LLM 调用、Token 累计、Hook 执行、交互式确认等）完全相同。
// 通过策略模式将差异注入，合并双路径为单路径。
// ═══════════════════════════════════════════════════════════════

/** 管道前置处理结果 */
interface PreProcessingResult {
  /** 行为规则文本（注入到 System Prompt） */
  behaviorRules: string
  /** EnforcementOutput 的 modifiedData（由脚本 Skill 返回，需合并到 promptParams） */
  modifiedData?: Record<string, unknown>
  /** 是否被 EnforcementOutput deny（应跳过后续操作） */
  denied?: boolean
}

/**
 * 管道策略接口 — 定义 V1/V3 管道的差异点
 *
 * 每个方法对应 V3 与 V1 管道的一个差异步骤，
 * 公共逻辑由 AgentLoop.run() 统一处理。
 */
interface PipelineStrategy {
  /** 管道标识（用于日志） */
  readonly label: 'V3' | 'V1'

  /**
   * 执行前置处理（提示词层差异）
   *
   * V3: context-hygiene-system + behavior-institutionalization
   * V1: compression
   *
   * @returns PreProcessingResult — 包含行为规则、EnforcementOutput modifiedData、deny 标记
   */
  executePreProcessing(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
  ): Promise<PreProcessingResult>

  /**
   * 获取权限 Skill（执行层差异）
   *
   * V3: blast-radius-permission（爆炸半径感知）
   * V1: permission（简单权限）
   *
   * @returns 权限 Skill，如果不可用则返回 undefined（此时应默认拒绝所有工具调用）
   */
  getPermissionSkill(skills: Record<SkillId, StrategySkill>): StrategySkill | undefined

  /**
   * 执行钩子治理（V3 独有步骤）
   *
   * V3: 执行 hook-governance-layer，可能过滤 allowedCalls
   * V1: 不执行，直接返回原 allowedCalls
   *
   * @returns 过滤后的 allowedCalls
   */
  executeHookGovernance(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    allowedCalls: ToolUseContent[],
  ): Promise<ToolUseContent[]>

  /**
   * 获取工具执行 Skill（执行层差异）
   *
   * V3: tool-runtime-pipeline（参数验证、超时控制、错误分类）
   * V1: tool-execution（简单工具执行）
   *
   * @returns 工具执行 Skill，如果不可用则返回 undefined（此时应跳过工具执行）
   */
  getToolSkill(skills: Record<SkillId, StrategySkill>): StrategySkill | undefined

  /**
   * 执行工具后验证（V3 协作层独有）
   *
   * V3: verification-agent — 对非平凡变更自动触发验证
   * V1: 不执行验证
   */
  executePostToolVerification(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    toolResult: SkillResult,
  ): Promise<void>

  /**
   * 执行 Advisor 审查（V3 独有步骤）
   *
   * V3: 在 LLM 响应后、blast-radius-permission 前执行策略审查
   * V1: 不执行审查
   *
   * @param loop - AgentLoop 实例
   * @param skills - 当前加载的 Skill 集合
   * @param toolCalls - 待审查的工具调用列表
   * @returns 审查结果，如果审查建议 revise/abort 则可能修改 toolCalls
   */
  executeAdvisorReview(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    toolCalls: ToolUseContent[],
  ): Promise<AdvisorReviewOutcome>
}

/**
 * V3 管道策略 — 12+ Skill 分层管道
 *
 * 提示词层：context-hygiene + behavior-institution
 * 执行层：blast-radius-permission + hook-governance + tool-runtime-pipeline
 * 协作层：verification-agent
 */
class V3PipelineStrategy implements PipelineStrategy {
  readonly label = 'V3' as const

  async executePreProcessing(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
  ): Promise<PreProcessingResult> {
    const result: PreProcessingResult = { behaviorRules: '' }

    // 性能优化：当 token 使用量低于 50% 时，跳过上下文卫生/压缩检查
    // 上下文压缩只在 token 接近上限时才有必要，低负载时跳过可减少每轮迭代开销
    const tokenUsageRatio = loop['tokenUsage'].totalTokens / loop.config.maxTotalTokens
    const shouldSkipCompression = tokenUsageRatio < 0.5 && loop['messages'].length > 2

    // 步骤 2a: 上下文卫生（替代简单 compression）
    if (shouldSkipCompression) {
      logger.debug(`跳过上下文卫生检查（token 使用率 ${(tokenUsageRatio * 100).toFixed(0)}% < 50%）`)
    } else {
      const hygieneSkill = skills['context-hygiene-system'] ?? skills.compression
      if (!hygieneSkill) {
        logger.warn('Skill context-hygiene-system and compression not available, skipping context hygiene step')
      } else {
        const hygieneResult = await loop.executeSkill(hygieneSkill, { params: {} })
        if (hygieneResult.success && hygieneResult.output) {
          // 检查 EnforcementOutput（脚本 Skill 返回）
          if (isEnforcementOutput(hygieneResult.output)) {
            if (!loop.handleEnforcementOutput('context-hygiene-system', hygieneResult)) {
              result.denied = true
              return result
            }
            // modify 决策的 modifiedData 需要合并到 promptParams
            const enforcement = hygieneResult.output as EnforcementOutput
            if (enforcement.decision === 'modify' && enforcement.modifiedData && typeof enforcement.modifiedData === 'object') {
              result.modifiedData = enforcement.modifiedData as Record<string, unknown>
            }
          } else {
            // 非 EnforcementOutput：处理消息更新（与 executeMessageSkill 相同的逻辑）
            const output = validateSkillOutput('context-hygiene-system', hygieneResult.output)
            if (!isPermissionOutput(output) && output.messages) {
              // 安全保护：确保替换后的消息列表仍包含最新的用户消息
              // 防止 context-hygiene/compression Skill 的输出丢失用户输入导致"答非所问"
              const lastUserMsg = loop['messages'].filter(m => m.role === 'user').pop()
              if (lastUserMsg) {
                const lastUserText = lastUserMsg.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')
                const replacementHasLastUserMsg = output.messages.some(m => {
                  if (m.role !== 'user') return false
                  const mText = m.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')
                  return mText === lastUserText && m.timestamp === lastUserMsg.timestamp
                })
                if (!replacementHasLastUserMsg) {
                  logger.warn('context-hygiene 输出丢失了最新用户消息，自动追加保护')
                  output.messages.push(lastUserMsg)
                }
              }
              loop['messages'] = output.messages
            }
          }
        }
      }
    }

    // 步骤 2b: 行为制度化（注入行为规则到系统提示词参数）
    if (skills['behavior-institutionalization']) {
      const behaviorResult = await loop.executeSkill(
        skills['behavior-institutionalization'],
        { params: {} },
      )
      if (behaviorResult.success && behaviorResult.output) {
        // 检查 EnforcementOutput（脚本 Skill 返回）
        if (isEnforcementOutput(behaviorResult.output)) {
          if (!loop.handleEnforcementOutput('behavior-institutionalization', behaviorResult)) {
            result.denied = true
            return result
          }
        } else {
          const output = validateSkillOutput('behavior-institutionalization', behaviorResult.output)
          if (!isPermissionOutput(output)) {
            result.behaviorRules = (output as { hardRulesText?: string }).hardRulesText ?? ''
          }
        }
      }
    }

    return result
  }

  getPermissionSkill(skills: Record<SkillId, StrategySkill>): StrategySkill | undefined {
    const skill = skills['blast-radius-permission'] ?? skills.permission
    if (!skill) {
      logger.warn('Skill blast-radius-permission and permission not available')
    }
    return skill
  }

  async executeHookGovernance(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    allowedCalls: ToolUseContent[],
  ): Promise<ToolUseContent[]> {
    if (!skills['hook-governance-layer'] || !loop['hooksIntegration']) {
      return allowedCalls
    }

    try {
      const hookGovResult = await loop.executeSkill(skills['hook-governance-layer'], {
        params: { event: 'PreToolUse', toolCalls: allowedCalls },
      })
      if (hookGovResult.success && hookGovResult.output) {
        const govRaw = hookGovResult.output
        const govDeniedIds = (typeof govRaw === 'object' && govRaw !== null && 'deniedIds' in govRaw && Array.isArray((govRaw as Record<string, unknown>).deniedIds))
          ? (govRaw as Record<string, unknown>).deniedIds as string[]
          : []
        if (govDeniedIds.length > 0) {
          const govDeniedSet = new Set(govDeniedIds)
          return allowedCalls.filter(call => !govDeniedSet.has(call.id))
        }
      }
    } catch (error) {
      logger.warn('HookGovernance 执行失败:', error instanceof Error ? error.message : String(error))
    }

    return allowedCalls
  }

  getToolSkill(skills: Record<SkillId, StrategySkill>): StrategySkill | undefined {
    const skill = skills['tool-runtime-pipeline'] ?? skills['tool-execution']
    if (!skill) {
      logger.warn('Skill tool-runtime-pipeline and tool-execution not available')
    }
    return skill
  }

  async executePostToolVerification(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    toolResult: SkillResult,
  ): Promise<void> {
    if (!skills['verification-agent'] || !shouldVerify(toolResult)) {
      return
    }

    try {
      const verifyResult = await loop.executeSkill(skills['verification-agent'], {
        params: {
          taskDescription: getLastUserMessage(loop.getMessages()),
          changedFiles: getChangedFiles(toolResult),
        },
      })
      if (verifyResult.success && verifyResult.output) {
        const verifyRaw = verifyResult.output
        const verifyPassed = (typeof verifyRaw === 'object' && verifyRaw !== null && 'passed' in verifyRaw)
          ? (verifyRaw as Record<string, unknown>).passed
          : undefined
        const verifyFeedback = (typeof verifyRaw === 'object' && verifyRaw !== null && 'feedback' in verifyRaw && typeof (verifyRaw as Record<string, unknown>).feedback === 'string')
          ? (verifyRaw as Record<string, unknown>).feedback as string
          : undefined
        if (verifyPassed === false && verifyFeedback) {
          const feedbackText = `[Verification Agent] 验证未通过：${verifyFeedback}\n请根据反馈修复问题。`
          // 使用公共方法注入消息，自动处理连续 user 消息的边界情况
          loop.injectAdvisorMessage(feedbackText)
        }
      }
    } catch (error) {
      logger.warn('VerificationAgent 执行失败:', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 执行 Advisor 审查（V3 独有步骤）
   *
   * 在 LLM 响应后、blast-radius-permission 前执行策略审查。
   * 审查失败不阻塞主流程，降级为 proceed。
   *
   * @param loop - AgentLoop 实例
   * @param skills - 当前加载的 Skill 集合
   * @param toolCalls - 待审查的工具调用列表
   * @returns 审查结果
   */
  async executeAdvisorReview(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    toolCalls: ToolUseContent[],
  ): Promise<AdvisorReviewOutcome> {
    const advisorSkill = skills['advisor-review']
    if (!advisorSkill) {
      return { toolCalls, shouldAbortIteration: false }
    }

    try {
      const advisorResult = await loop.executeSkill(advisorSkill, {
        params: {
          triggerType: 'preCommit',
          toolCalls,
        },
      })

      if (!advisorResult.success || !advisorResult.output) {
        return { toolCalls, shouldAbortIteration: false }
      }

      const advice = advisorResult.output as import('../types/advisor.js').AdvisorAdvice

      switch (advice.verdict) {
        case 'proceed':
          return { toolCalls, advice, shouldAbortIteration: false }
        case 'revise':
          // 将修正方案注入消息流，让 LLM 重新生成
          if (advice.revisedPlan) {
            // 使用公共方法注入消息，自动处理连续 user 消息的边界情况
            loop.injectAdvisorMessage(`[Advisor] 建议修正方案：${advice.revisedPlan}`)
          }
          return { toolCalls: [], advice, shouldAbortIteration: true }
        case 'abort':
          // 中止当前迭代
          {
            // 使用公共方法注入消息，自动处理连续 user 消息的边界情况
            loop.injectAdvisorMessage(`[Advisor] 建议中止：${advice.reasoning}`)
          }
          return { toolCalls: [], advice, shouldAbortIteration: true }
        case 'escalate':
          // 上报用户，正常继续
          return { toolCalls, advice, shouldAbortIteration: false }
      }
    } catch (error) {
      // Advisor 审查失败不阻塞主流程
      logger.warn('Advisor 审查执行失败:', error instanceof Error ? error.message : String(error))
      return { toolCalls, shouldAbortIteration: false }
    }
  }
}

/**
 * V1 管道策略 — 6 Skill 线性管道（向后兼容）
 *
 * 提示词层：仅 compression
 * 执行层：permission + tool-execution
 * 协作层：无 verification-agent
 */
class V1PipelineStrategy implements PipelineStrategy {
  readonly label = 'V1' as const

  async executePreProcessing(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
  ): Promise<PreProcessingResult> {
    const result: PreProcessingResult = { behaviorRules: '' }

    // 性能优化：当 token 使用量低于 50% 时，跳过上下文压缩检查
    const tokenUsageRatio = loop['tokenUsage'].totalTokens / loop.config.maxTotalTokens
    const shouldSkipCompression = tokenUsageRatio < 0.5 && loop['messages'].length > 2

    // V1: 仅执行上下文压缩
    if (shouldSkipCompression) {
      logger.debug(`跳过上下文压缩检查（token 使用率 ${(tokenUsageRatio * 100).toFixed(0)}% < 50%）`)
    } else if (!skills.compression) {
      logger.warn('Skill compression not available, skipping compression step')
    } else {
      const compressionResult = await loop.executeSkill(skills.compression, { params: {} })
      if (compressionResult.success && compressionResult.output) {
        // 检查 EnforcementOutput（脚本 Skill 返回）
        if (isEnforcementOutput(compressionResult.output)) {
          if (!loop.handleEnforcementOutput('compression', compressionResult)) {
            result.denied = true
            return result
          }
          // modify 决策的 modifiedData 需要合并到 promptParams
          const enforcement = compressionResult.output as EnforcementOutput
          if (enforcement.decision === 'modify' && enforcement.modifiedData && typeof enforcement.modifiedData === 'object') {
            result.modifiedData = enforcement.modifiedData as Record<string, unknown>
          }
        } else {
          // 非 EnforcementOutput：处理消息更新
          const output = validateSkillOutput('compression', compressionResult.output)
          if (!isPermissionOutput(output) && output.messages) {
            // 安全保护：确保替换后的消息列表仍包含最新的用户消息
            const lastUserMsg = loop['messages'].filter(m => m.role === 'user').pop()
            if (lastUserMsg) {
              const lastUserText = lastUserMsg.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')
              const replacementHasLastUserMsg = output.messages.some(m => {
                if (m.role !== 'user') return false
                const mText = m.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')
                return mText === lastUserText && m.timestamp === lastUserMsg.timestamp
              })
              if (!replacementHasLastUserMsg) {
                logger.warn('compression 输出丢失了最新用户消息，自动追加保护')
                output.messages.push(lastUserMsg)
              }
            }
            loop['messages'] = output.messages
          }
        }
      }
    }

    // V1 无行为规则注入
    return result
  }

  getPermissionSkill(skills: Record<SkillId, StrategySkill>): StrategySkill | undefined {
    const skill = skills.permission
    if (!skill) {
      logger.warn('Skill permission not available')
    }
    return skill
  }

  async executeHookGovernance(
    _loop: AgentLoop,
    _skills: Record<SkillId, StrategySkill>,
    allowedCalls: ToolUseContent[],
  ): Promise<ToolUseContent[]> {
    // V1 无钩子治理
    return allowedCalls
  }

  getToolSkill(skills: Record<SkillId, StrategySkill>): StrategySkill | undefined {
    const skill = skills['tool-execution']
    if (!skill) {
      logger.warn('Skill tool-execution not available')
    }
    return skill
  }

  async executePostToolVerification(
    _loop: AgentLoop,
    _skills: Record<SkillId, StrategySkill>,
    toolResult: SkillResult,
  ): Promise<void> {
    // V1 基础验证：检查工具执行结果是否包含错误
    if (!toolResult.success) {
      logger.warn(`V1PipelineStrategy: tool execution failed for skill "${toolResult.skillId}": ${toolResult.error ?? 'unknown error'}`)
      return
    }
    if (toolResult.output && typeof toolResult.output === 'object' && 'error' in toolResult.output) {
      logger.warn(`V1PipelineStrategy: tool execution produced error output for skill "${toolResult.skillId}": ${String((toolResult.output as Record<string, unknown>).error)}`)
    }
    logger.debug('V1PipelineStrategy: post-tool verification passed')
  }

  /**
   * 执行 Advisor 审查（V1 空操作）
   *
   * V1 管道不执行 Advisor 审查，直接返回原始 toolCalls。
   *
   * @param _loop - AgentLoop 实例（V1 不使用）
   * @param _skills - 当前加载的 Skill 集合（V1 不使用）
   * @param toolCalls - 原始工具调用列表
   * @returns 直接返回原始 toolCalls，不中止迭代
   */
  async executeAdvisorReview(
    _loop: AgentLoop,
    _skills: Record<SkillId, StrategySkill>,
    toolCalls: ToolUseContent[],
  ): Promise<AdvisorReviewOutcome> {
    return { toolCalls, shouldAbortIteration: false }
  }
}

export class AgentLoop {
  /** 配置 */
  private config: ResolvedAgentLoopConfig
  /** Skill 注册表 */
  private skillRegistry: SkillRegistry
  /** 执行日志收集器 */
  private logger: ExecutionLogger

  /** LLM 调用封装（P2-26: 含费用控制） */
  private llmCaller: LLMCaller | null = null
  /** 真实 LLM 客户端（可选，用于 V2 组件初始化） */
  private llmClient: LLMClient | null
  /** 当前消息列表 */
  private messages: Message[] = []
  /** 当前 token 使用情况 */
  private tokenUsage: TokenUsage
  /** 会话 ID */
  private sessionId: string
  /** 是否正在运行 */
  private running = false

  // ─── WebSocket 广播 ─────────────────────────────────
  /** WebSocket 广播回调（可选，由外部注入） */
  private wsBroadcast?: (event: string, data: unknown) => void

  /**
   * P1-20 修复：工作流状态同步追踪
   *
   * 流式管道绕过工作流节点直连输出，但错误恢复依赖工作流状态。
   * 此字段记录当前工作流步骤状态，确保流式输出时状态一致。
   *
   * 状态同步点：
   * - emitStepStart：记录当前步骤为 'running'
   * - emitStepComplete：记录当前步骤为 'completed'
   * - emitStepError：记录当前步骤为 'error'
   * - 流式 token 输出时：同步更新 'streaming' 状态
   */
  private workflowStepState: Map<InterceptionPointId, 'running' | 'completed' | 'error' | 'streaming'> = new Map()

  /** P1-20 修复：当前活跃的工作流步骤（最近一个处于 running/streaming 状态的步骤） */
  private activeWorkflowStep: InterceptionPointId | null = null

  // ─── V2 集成组件 ─────────────────────────────────
  /** MCP 集成（V2，可选） */
  private mcpIntegration: SkillMCPIntegration | null = null
  /** Hooks 集成（V2，可选） */
  private hooksIntegration: SkillHooksIntegration | null = null
  /** Rules 集成（V2，可选） */
  private rulesIntegration: SkillRulesIntegration | null = null
  /** Rules 加载器（V2，可选） */
  private rulesLoader: RulesLoader | null = null
  /** 上下文注入器（V2，可选） */
  private contextInjector: ContextInjector | null = null
  /** Fork Agent 管理器（V2，可选） */
  private forkManager: ForkAgentManager | null = null
  /** 工具注册表（V2，MCP 工具注册用） */
  private toolRegistry: ToolRegistry | null = null
  /** settings.json deny 规则集合（V2，安全不变式） */
  private settingsDenySet: Set<string> = new Set()
  /** 确认管理器（V2，交互式确认） */
  private confirmManager: ConfirmManager | null = null
  /** V2 是否已初始化 */
  private v2Initialized = false
  /** 当前 system prompt（供 AgentTool 使用） */
  private currentSystemPrompt = ''
  /** EvolutionOrchestrator 引用（V2，WorkflowSchedule 触发） */
  private evolutionOrchestrator: EvolutionOrchestrator | null = null
  /** 是否启用输出质量评估 */
  private enableOutputEvaluation: boolean
  /** ExecutionLogStore（用于 Dream/Distill 查询历史执行数据，可选） */
  private readonly executionLogStore?: ExecutionLogStore
  /** TodoStore 共享实例（V2，供 TodoTool 使用） */
  private todoStore: TodoStore = new TodoStore()
  /** MessageBus 实例（V2，Agent 间通信） */
  private messageBus: MessageBus = new MessageBus()

  /** 拦截点绑定（由前端画布配置） */
  private interceptionPointBindings: Record<string, string[]> = {}

  /** 禁用的 Skill ID 集合（由 Pipeline 配置） */
  private disabledSkills: Set<string> = new Set()

  /** 管道状态注入：记录每个脚本 Skill 的决策摘要，供后续脚本读取 */
  private pipelineState: Record<string, { decision: string; reason: string; timestamp: number }> = {}

  // ─── 性能优化：Skill 加载缓存 ──────────────────────────────────────────
  /** 缓存的 Skill 集合（避免每轮迭代重复从 skillRegistry 获取） */
  private cachedSkills: Record<SkillId, StrategySkill> | null = null
  /** 缓存对应的 interceptionPointBindings 快照（用于判断缓存是否失效） */
  private cachedSkillsBindingsSnapshot: string = ''
  /** 缓存对应的 disabledSkills 快照（用于判断缓存是否失效） */
  private cachedSkillsDisabledSnapshot: string = ''

  // ─── 性能优化：Rules/Context 加载缓存 ──────────────────────────────────
  /** 缓存的 Rules 加载结果（避免每轮迭代重复加载 Rules 文件） */
  private _cachedRulesResult: RulesLoadResult | null = null
  /** 缓存的上下文注入结果（避免每轮迭代重复加载 CLAUDE.md/DESIGN.md） */
  private _cachedContextResult: ContextInjectionResult | null = null

  /** 记忆提取器（可选，循环结束后提取记忆） */
  private memoryExtractor: MemoryExtractor | null = null
  /** Agent 记忆管理（可选，供记忆提取器使用） */
  private agentMemory: AgentMemory | null = null
  /** 是否启用记忆提取 */
  private enableMemoryExtraction: boolean
  /** 用户设置服务（可选，用于检查开关状态控制后端功能） */
  private userSettingsService?: import('../server/services/user-settings.js').UserSettingsService
  /** Agent 类型标识 */
  private agentType: string

  // ─── Cache-First 字段 ──────────────────────────────────────────
  /** PromptComposer 实例（Cache-First 提示词组装器） */
  private promptComposer: import('./prompt-composer.js').PromptComposer | null = null

  // ─── 项目画像字段 ──────────────────────────────────────────
  /** 对话轮次计数器（V2，可选） */
  private roundCounter: ConversationRoundCounter | null = null
  /** 项目画像更新器（V2，可选） */
  private profileUpdater: ProjectProfileUpdater | null = null

  // P1 修复：AgentLoop 无限空转 — 空响应计数器和最大重试次数
  /** 连续空响应计数（LLM 返回无文本且无工具调用时递增） */
  private consecutiveEmptyResponses = 0
  /** 连续空响应最大次数（超过此值终止循环） */
  private static readonly MAX_EMPTY_RESPONSES = 5
  /** Token 预算预留比例（为最终文本生成预留的预算比例，默认 20%） */
  private static readonly TOKEN_BUDGET_RESERVE_RATIO = 0.2
  /** content_filter 连续检测计数（超过此值终止循环） */
  private static readonly MAX_CONTENT_FILTER_HITS = 3
  /** content_filter 连续检测计数 */
  private consecutiveContentFilterHits = 0
  /** 连续工具执行失败计数 */
  private consecutiveToolFailures = 0
  /** 连续工具执行失败最大次数（超过此值终止循环） */
  private static readonly MAX_TOOL_FAILURES = 10

  // BUG-003 修复：连续 LLM 错误快速失败机制
  /** 连续 LLM 错误计数（stopReason === 'error' 时递增） */
  private consecutiveLlmErrors = 0
  /** 连续 LLM 错误最大次数（超过此值立即终止循环，避免长时间无响应） */
  private static readonly MAX_LLM_ERRORS = 3

  // P0 修复：重复工具调用检测 — 防止 LLM 无限循环调用相同工具
  /** 最近工具调用记录（工具名+参数摘要），用于检测重复调用 */
  private recentToolCalls: Array<{ name: string; argsDigest: string }> = []
  /** 保留最近 N 次工具调用记录 */
  private static readonly RECENT_TOOL_CALLS_WINDOW = 3
  /** 连续工具调用后仍未生成文字内容的迭代次数 */
  private consecutiveToolOnlyIterations = 0
  /**
   * 连续仅工具调用（无文字输出）基础阈值（超过此值终止循环）
   *
   * 根因设计：此阈值配合 diversity bonus 使用，而非固定值。
   * - 重复调用相同工具：有效阈值 = 基础值（3），快速终止卡死循环
   * - 调用不同工具（工具链）：有效阈值 = 基础值 + 多样性奖励，允许合法链完成
   *
   * 场景示例（基础值=3, 最大奖励=3）：
   * - search→search→search：3次相同工具，阈值=3，终止 ✅
   * - search→fetch→text：2次不同工具后生成文本，正常 ✅
   * - search→fetch→bash→read：4次不同工具，阈值=3+3=6，继续 ✅
   */
  private static readonly MAX_TOOL_ONLY_ITERATIONS = 3
  /** 工具多样性奖励上限（每种新工具 +1，最多加此值） */
  private static readonly MAX_DIVERSITY_BONUS = 3
  /** 软提醒阈值：连续仅工具调用达到此次数时注入提醒消息（在强制终止阈值之前） */
  private static readonly SOFT_NUDGE_THRESHOLD = 2
  /** 连续工具调用期间已使用的不同工具名集合（用于多样性感知） */
  private toolOnlyIterationUniqueTools: Set<string> = new Set()
  /** 软提醒是否已注入（每次循环中只注入一次，避免重复注入） */
  private softNudgeInjected = false
  /** system-prompt Skill 列表是否已记录（首次记录包含完整列表，后续用引用替代） */
  private skillListLogged = false

  constructor(config: AgentLoopConfig, llmClient?: LLMClient) {
    // 安全：maxIterations 和 maxTotalTokens 已通过 ?? 填充默认值，满足 ResolvedAgentLoopConfig 接口
    this.config = { ...config, maxIterations: config.maxIterations ?? AGENT_LOOP_THRESHOLDS.MAX_ITERATIONS, maxTotalTokens: config.maxTotalTokens ?? AGENT_LOOP_THRESHOLDS.MAX_TOTAL_TOKENS } as ResolvedAgentLoopConfig
    // 优先使用外部注入的 SkillLoader，避免重复创建
    this.skillRegistry = config.injectedSkillLoader ?? new SkillLoader(config.skillsDir)
    this.sessionId = `session-${Date.now()}`
    this.logger = new ExecutionLogger({
      enablePersistence: true,
      sessionId: this.sessionId,
    })

    this.llmClient = llmClient ?? null

    // 初始化 LLMCaller（如果有 LLM 客户端）
    if (this.llmClient) {
      const llmCallerConfig: LLMCallerConfig = {
        provider: this.config.provider,
        modelConfig: this.config.modelConfig,
        apiKey: this.config.apiKey,
        baseURL: this.config.baseURL,
        stream: this.config.stream,
        onToken: this.config.onToken,
        // P1 修复：费用保护默认值 — 防止无限制费用消耗
        // 使用条件展开避免 exactOptionalPropertyTypes 下 number 不可赋给 number? 的问题
        ...(this.config.maxCostPerCall !== undefined
          ? { maxCostPerCall: this.config.maxCostPerCall }
          : { maxCostPerCall: 2 }),
        ...(this.config.maxTotalCost !== undefined
          ? { maxTotalCost: this.config.maxTotalCost }
          : { maxTotalCost: 10 }),
        // 熔断器配置
        circuitBreaker: this.config.circuitBreaker,
      }
      this.llmCaller = new LLMCaller(this.llmClient, llmCallerConfig, this.logger)
    }

    this.tokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }


    // 初始化 settingsDeny 集合
    if (config.settingsDeny && config.settingsDeny.length > 0) {
      this.settingsDenySet = new Set(config.settingsDeny)
    }

    // 优先使用外部注入的 ConfirmManager，避免重复创建
    if (config.injectedConfirmManager) {
      this.confirmManager = config.injectedConfirmManager
    } else if (config.confirmManager) {
      this.confirmManager = config.confirmManager
    }

    // 初始化 EvolutionOrchestrator
    if (config.evolutionOrchestrator) {
      this.evolutionOrchestrator = config.evolutionOrchestrator
    }

    // 初始化输出质量评估
    this.enableOutputEvaluation = config.enableOutputEvaluation !== false && !!config.evolutionOrchestrator

    // 初始化 ExecutionLogStore（供 Dream/Distill 查询历史执行数据）
    if (config.executionLogStore) {
      this.executionLogStore = config.executionLogStore
    }

    // 优先使用外部注入的 ToolRegistry，避免重复创建
    if (config.injectedToolRegistry) {
      this.toolRegistry = config.injectedToolRegistry
      // P1 修复：确保 SkillTool 和 SkillInstallTool 在注入的 ToolRegistry 中已注册
      // 外部注入的 ToolRegistry 可能只注册了默认工具，未注册 SkillTool
      try {
        const skillsDir = config.skillsDir ?? path.resolve(config.workingDirectory, 'skills')
        this.toolRegistry.registerSkillTool(this.skillRegistry, skillsDir)
      } catch (error) {
        logger.warn('注入 ToolRegistry 中注册 SkillTool 失败:', error instanceof Error ? error.message : String(error))
      }
      try {
        if (this.skillRegistry instanceof SkillRegistryImpl) {
          this.toolRegistry.registerSkillInstallTool(this.skillRegistry as SkillRegistryImpl)
        }
      } catch (error) {
        logger.warn('注入 ToolRegistry 中注册 SkillInstallTool 失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // 保存外部注入的 MCPClientManager 引用，供 initializeV2Components 使用
    if (config.injectedMCPClientManager) {
      this._injectedMCPClientManager = config.injectedMCPClientManager
    }

    // 初始化拦截点绑定
    if (config.interceptionPointBindings) {
      this.interceptionPointBindings = config.interceptionPointBindings
    }

    // 初始化记忆提取
    this.enableMemoryExtraction = config.enableMemoryExtraction !== false
    this.agentType = config.agentType ?? 'main'
    if (this.enableMemoryExtraction) {
      this.agentMemory = new AgentMemory()
      this.memoryExtractor = new MemoryExtractor(this.agentMemory, config.memoryExtractionConfig)
    }

    // 保存用户设置服务引用
    if (config.userSettingsService) {
      this.userSettingsService = config.userSettingsService
    }
  }

  /** 外部注入的 MCPClientManager 引用（供 initializeV2Components 使用） */
  private _injectedMCPClientManager: MCPClientManager | null = null

  /**
   * 运行 Agent Loop
   *
   * 执行核心 while(true) 循环，直到满足停止条件。
   * V2 扩展：在关键位置插入 MCP/Rules/Hooks/Context/Fork 集成调用点。
   * V3 扩展：通过 PipelineStrategy 策略模式注入 V1/V3 管道差异，
   * 公共逻辑（LLM 调用、Token 累计、Hook 执行等）完全共享，消除重复代码。
   *
   * @param initialMessages - 初始消息列表
   * @returns Agent Loop 运行结果
   */
  async run(initialMessages?: Message[]): Promise<AgentLoopResult> {
    // 检查 LLM 客户端是否可用
    if (!this.llmCaller) {
      throw new Error('LLM 客户端未配置，无法运行 Agent Loop。请先在设置中配置模型。')
    }

    this.running = true
    this.messages = initialMessages ?? []
    let iterations = 0

    // P1 修复：AgentLoop 无限空转 — 重置计数器
    this.consecutiveEmptyResponses = 0
    this.consecutiveContentFilterHits = 0
    this.consecutiveToolFailures = 0
    // BUG-003 修复：重置连续 LLM 错误计数器
    this.consecutiveLlmErrors = 0
    // P0 修复：重置重复工具调用检测计数器
    this.recentToolCalls = []
    this.consecutiveToolOnlyIterations = 0
    this.toolOnlyIterationUniqueTools = new Set()
    this.softNudgeInjected = false

    // ─── Cache-First: 初始化 PromptComposer ──────────────────
    const cacheMode = this.config.cacheMode ?? 'balanced'
    this.promptComposer = new PromptComposer({
      cacheMode,
      initialSystemPrompt: '', // 将在首次系统提示词生成后设置
    })

    // 加载所有 Skill
    // 安全：this.skillRegistry 在构造函数中赋值为 SkillLoader 实例或注入的 SkillLoader
    if (this.skillRegistry instanceof SkillLoader) {
      await this.skillRegistry.loadAll()
    }

    // 累计 token 使用
    const totalUsage: TokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }

    // ─── V2: 初始化集成组件 ───────────────────────────
    await this.initializeV2Components()

    // ─── V2: 执行 SessionStart Hook ──────────────────
    if (this.hooksIntegration) {
      try {
        await this.hooksIntegration.executeHooks('SessionStart', {
          event: 'SessionStart',
          sessionId: this.sessionId,
          workingDirectory: this.config.workingDirectory,
        })
      } catch (error) {
        // Hook 执行失败不阻塞 Agent Loop
        logger.warn('SessionStart Hook 执行失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // ─── 项目画像：递增轮次并检查是否需要更新 ──────────
    let shouldProfileUpdate: { incremental: boolean; full: number } = { incremental: false, full: 0 }
    if (this.roundCounter && this.profileUpdater) {
      try {
        const roundCheck = await this.roundCounter.incrementAndCheck(this.sessionId)
        shouldProfileUpdate = {
          incremental: roundCheck.shouldIncrementalUpdate,
          full: roundCheck.shouldFullUpdate,
        }
        if (shouldProfileUpdate.incremental || shouldProfileUpdate.full > 0) {
          logger.info(`轮次 ${roundCheck.currentRound}: 触发项目画像更新 (增量=${shouldProfileUpdate.incremental}, 全量=${shouldProfileUpdate.full > 0})`)
        }
      } catch (error) {
        logger.warn('轮次计数器失败:', error instanceof Error ? error.message : String(error))
      }
    }

    try {
      while (this.running && iterations < this.config.maxIterations) {
        iterations++

        // 每轮迭代重置管道状态，确保前序决策在当前迭代内累积
        this.pipelineState = {}

        // 步骤 1: 获取最新 Skill 配置
        // P0-25: 包裹 try-catch，Skill 加载失败时使用空列表降级执行
        let skills: Record<SkillId, StrategySkill>
        try {
          skills = this.loadCurrentSkills()
        } catch (error) {
          logger.error('loadCurrentSkills() 失败，使用空 Skill 列表降级执行:', error instanceof Error ? error.message : String(error))
          // 降级：空 Skill 列表，后续代码通过可选链和默认值安全处理
          skills = {} as Record<SkillId, StrategySkill>
        }

        // ─── Advisor onUserDissatisfaction 触发：检测用户不满信号 ───
        // 在每轮迭代开始时检查用户最新消息是否包含不满信号
        // 如果检测到不满，调用 AdvisorSkill.execute({ triggerType: 'onUserDissatisfaction' })
        try {
          const advisorSkill = skills['advisor-review']
          if (advisorSkill && this.messages.length > 0) {
            // 查找最后一条 user 消息
            const lastUserMsg = [...this.messages].reverse().find(m => m.role === 'user')
            if (lastUserMsg) {
              const userText = lastUserMsg.content
                .filter(b => b.type === 'text')
                .map(b => (b as { text: string }).text)
                .join('')
              // 简单启发式：检测不满关键词
              const dissatisfactionKeywords = ['不对', '错了', '不好', '不满意', '重新', '不行', '不是这样', '搞错了', '完全错误', '太差了']
              const hasDissatisfaction = dissatisfactionKeywords.some(kw => userText.includes(kw))
              if (hasDissatisfaction) {
                const advisorResult = await this.executeSkill(advisorSkill, {
                  params: { triggerType: 'onUserDissatisfaction' },
                })
                if (advisorResult.success && advisorResult.output) {
                  const advice = advisorResult.output as import('../types/advisor.js').AdvisorAdvice
                  if (advice.verdict === 'revise' && advice.revisedPlan) {
                    this.injectAdvisorMessage(`[Advisor] 用户不满审查：建议修正方案：${advice.revisedPlan}`)
                  } else if (advice.verdict === 'abort') {
                    this.injectAdvisorMessage(`[Advisor] 用户不满审查：建议中止：${advice.reasoning}`)
                  }
                  // proceed / escalate → 正常继续
                }
              }
            }
          }
        } catch (advisorError) {
          // Advisor onUserDissatisfaction 审查失败不阻塞主流程
          logger.warn('Advisor onUserDissatisfaction 审查失败:', advisorError instanceof Error ? advisorError.message : String(advisorError))
        }

        // ─── V2: 刷新 MCP 工具 ───────────────────────
        // 性能优化：MCP 工具刷新不需要每轮迭代都执行，每 3 轮刷新一次即可
        if (this.mcpIntegration && iterations % 3 === 1) {
          try {
            await this.mcpIntegration.refreshTools()
            // MCP 工具同步注册保障：显式检查 MCP 工具是否已在 ToolRegistry 中注册
            // 如果 refreshTools 内部注册失败（被 catch 静默跳过），
            // MCP 工具定义可见但调用时返回"未知工具"，需要重新注册
            await this.mcpIntegration.ensureToolsRegistered()
          } catch (error) {
            // MCP 工具刷新失败不阻塞 Agent Loop
            logger.warn('MCP 工具刷新失败:', error instanceof Error ? error.message : String(error))
          }
        }

        // ─── V2: 加载 Rules ──────────────────────────
        // 性能优化：Rules 文件通常不会在运行中变化，每 5 轮加载一次即可
        // 非加载轮次复用上次缓存的结果
        if (this.rulesLoader && this.config.enableRules !== false && iterations % 5 === 1) {
          try {
            this._cachedRulesResult = await this.rulesLoader.loadRules(this.config.workingDirectory)
          } catch (error) {
            // Rules 加载失败不阻塞 Agent Loop
            logger.warn('Rules 加载失败:', error instanceof Error ? error.message : String(error))
          }
        }
        const rulesResult = this._cachedRulesResult

        // ─── V2: 加载 CLAUDE.md / DESIGN.md ──────────
        // 性能优化：上下文文件通常不会在运行中变化，每 5 轮加载一次即可
        // 非加载轮次复用上次缓存的结果
        if (this.contextInjector && this.config.enableClaudeMd !== false && iterations % 5 === 1) {
          try {
            this._cachedContextResult = await this.contextInjector.loadContext(
              this.config.workingDirectory,
              getLastUserMessage(this.messages),
            )
          } catch (error) {
            // 上下文加载失败不阻塞 Agent Loop
            logger.warn('上下文加载失败:', error instanceof Error ? error.message : String(error))
          }
        }
        const contextResult = this._cachedContextResult

        // ═══════════════════════════════════════════════════════════
        // 步骤 2-7: 统一管道（策略模式消除 V1/V3 重复代码）
        //
        // V1/V3 差异通过 PipelineStrategy 注入：
        // - V3: context-hygiene + behavior-institution + blast-radius-permission
        //       + hook-governance + tool-runtime-pipeline + verification-agent
        // - V1: compression + permission + tool-execution
        // 公共逻辑（LLM 调用、Token 累计、Hook、交互式确认等）完全共享。
        // ═══════════════════════════════════════════════════════════

        const strategy: PipelineStrategy = this.config.enableNewPipeline !== false
          ? new V3PipelineStrategy()
          : new V1PipelineStrategy()

        // ─── 执行 preprocess 拦截点绑定的 Skill ──────────────────
        const preprocessSkillIds = this.interceptionPointBindings['preprocess'] ?? []
        for (const skillId of preprocessSkillIds) {
          // 跳过已有专门执行路径的 Skill（它们会在后续步骤中被执行）
          const dedicatedSkillIds = [
            'context-hygiene-system', 'behavior-institutionalization',
            'compression', 'system-prompt',
            // 模板行为规则 Skill 在行为规则注入步骤中单独执行
            'claude-code-behavior', 'mimo-code-behavior', 'open-code-behavior',
            'hermes-agent',
          ]
          if (dedicatedSkillIds.includes(skillId)) continue

          // 跳过不存在的 Skill
          const preprocessSkill = skills[skillId as SkillId]
          if (!preprocessSkill) continue

          try {
            this.notifySkillStatus(skillId, 'running', `预处理 Skill: ${skillId}`)
            await this.executeMessageSkill(preprocessSkill, skillId)
            this.notifySkillStatus(skillId, 'success', `预处理 Skill 完成: ${skillId}`)
          } catch (error) {
            logger.warn(`预处理 Skill "${skillId}" 执行失败:`, error instanceof Error ? error.message : String(error))
            // 预处理 Skill 失败不阻塞主流程
          }
        }

        // ─── 提示词层（策略差异：V3 context-hygiene+behavior-institution / V1 compression）───
        const preprocessStartTime = Date.now()
        this.emitStepStart('preprocess')
        let behaviorRules = ''
        let preprocessModifiedData: Record<string, unknown> | undefined
        let preprocessDenied = false
        if (strategy.label === 'V3') {
          // V3: 分步推送 context-hygiene 和 behavior-institution
          this.notifySkillStatus('context-hygiene-system', 'running', '上下文卫生')
          this.notifySkillStatus('behavior-institutionalization', 'running', '行为制度化')
          const preprocessResult = await strategy.executePreProcessing(this, skills)
          behaviorRules = preprocessResult.behaviorRules
          preprocessModifiedData = preprocessResult.modifiedData
          preprocessDenied = preprocessResult.denied ?? false
          this.notifySkillStatus('context-hygiene-system', 'success', '上下文卫生完成')
          this.notifySkillStatus('behavior-institutionalization', 'success', '行为制度化完成')
        } else {
          // V1: 仅 compression
          this.notifySkillStatus('compression', 'running', '上下文压缩')
          const preprocessResult = await strategy.executePreProcessing(this, skills)
          behaviorRules = preprocessResult.behaviorRules
          preprocessModifiedData = preprocessResult.modifiedData
          preprocessDenied = preprocessResult.denied ?? false
          this.notifySkillStatus('compression', 'success', '上下文压缩完成')
        }
        this.emitStepComplete('preprocess', preprocessStartTime, {
          contextWindowUsage: Math.round((totalUsage.totalTokens / this.config.maxTotalTokens) * 100),
          skillCount: Object.keys(skills).length,
          loadedSkillIds: Object.keys(skills),
          compressionTriggered: totalUsage.totalTokens > this.config.maxTotalTokens * 0.8,
          denied: preprocessDenied ?? false,
        })

        // 如果前置处理被 EnforcementOutput deny，跳过本轮后续操作
        if (preprocessDenied) {
          this.emitIteration(iterations, '前置处理被脚本 Skill 拒绝')
          continue
        }

        // 步骤 3: System Prompt 组装（V3: 注入 Rules + CLAUDE.md + 行为规则）
        const promptParams: Record<string, unknown> = {
          loadedSkills: this.getSkillDescriptions(skills),
          availableSkills: this.getAvailableSkillDescriptions(),
          tools: this.getAvailableTools(),  // 根因修复：传递工具列表给 SystemPromptSkill
          // 角色相关：传递 roleId 和 roleRegistry，供 system-prompt Skill 注入角色 prompt
          roleId: this.config.roleId,
          roleRegistry: this.config.injectedRoleRegistry,
        }
        // V3: 注入 hermes-agent 行为规则（仅在当前模板绑定了 hermes-agent 时）
        const hermesSkill = skills['hermes-agent' as SkillId]
        if (hermesSkill) {
          try {
            this.notifySkillStatus('hermes-agent', 'running', 'Hermes Agent 行为规则')
            const hermesResult = await this.executeSkill(hermesSkill, { params: {} })
            if (hermesResult.success && hermesResult.output) {
              const hermesOutput = hermesResult.output as { assembledPrompt?: string; prompt?: string }
              const hermesRules = hermesOutput.assembledPrompt || hermesOutput.prompt || ''
              if (hermesRules) {
                // hermes-agent 规则前置（优先级最高）
                behaviorRules = hermesRules + '\n\n' + (behaviorRules || '')
              }
            }
            this.notifySkillStatus('hermes-agent', 'success', 'Hermes Agent 行为规则注入完成')
          } catch {
            // hermes-agent 执行失败时不阻塞主流程
          }
        }

        // ─── 通用模板行为规则注入 ──────────────────────────
        // 除 hermes-agent 外，其他模板也可能有行为规则需要注入
        // 检查 preprocess 绑定中是否有模板特定的行为规则 Skill
        const templateBehaviorSkillIds = [
          'claude-code-behavior',
          'mimo-code-behavior',
          'open-code-behavior',
        ]
        for (const behaviorSkillId of templateBehaviorSkillIds) {
          const behaviorSkill = skills[behaviorSkillId as SkillId]
          if (behaviorSkill) {
            try {
              this.notifySkillStatus(behaviorSkillId, 'running', `模板行为规则: ${behaviorSkillId}`)
              const behaviorResult = await this.executeSkill(behaviorSkill, { params: {} })
              if (behaviorResult.success && behaviorResult.output) {
                const output = behaviorResult.output as { assembledPrompt?: string; prompt?: string }
                const rules = output.assembledPrompt || output.prompt || ''
                if (rules) {
                  behaviorRules = rules + '\n\n' + (behaviorRules || '')
                }
              }
              this.notifySkillStatus(behaviorSkillId, 'success', `模板行为规则注入完成: ${behaviorSkillId}`)
            } catch {
              // 行为规则注入失败不阻塞主流程
            }
          }
        }

        // V3: 行为规则注入（V1 时 behaviorRules 为空字符串）
        if (behaviorRules) {
          promptParams.behaviorRules = behaviorRules
        }

        // EnforcementOutput modify 决策的 modifiedData 合并到 promptParams
        // （由 context-hygiene-system / compression 等前置处理脚本 Skill 返回）
        if (preprocessModifiedData) {
          Object.assign(promptParams, preprocessModifiedData)
        }

        // V2: 通过 SkillRulesIntegration 注入 Rules + CLAUDE.md
        if (this.rulesIntegration && rulesResult && contextResult) {
          const extendedParams = this.rulesIntegration.injectRulesToPrompt(
            rulesResult,
            contextResult,
            promptParams,
          )
          Object.assign(promptParams, extendedParams)
        } else {
          // V2 未启用时，如果有单独的 Rules 或 Context 结果，也注入
          if (rulesResult) {
            promptParams.rules = rulesResult.mergedText
          }
          if (contextResult) {
            promptParams.claudeMd = contextResult.injectionText
          }
        }

        // P0 修复：在异步上下文中预先调用 setProvider 和 loadStrategies
        // 确保 SystemPromptSkill 的策略文件在 execute 之前已正确加载
        const systemPromptSkill = skills['system-prompt']
        if (systemPromptSkill && typeof (systemPromptSkill as any).setProvider === 'function') {
          try {
            const currentProvider = this.config.provider ?? 'default'
            if ((systemPromptSkill as any).getProvider() !== currentProvider) {
              await (systemPromptSkill as any).setProvider(currentProvider)
            }
            if (!(systemPromptSkill as any).isLoaded?.()) {
              await (systemPromptSkill as any).loadStrategies(this.config.workingDirectory)
            }
          } catch (error) {
            logger.warn('SystemPromptSkill setProvider/loadStrategies 失败:', error instanceof Error ? error.message : String(error))
          }
        }

        this.notifySkillStatus('system-prompt', 'running', '注入系统提示词')
        let promptResult: SkillResult
        if (!systemPromptSkill) {
          // system-prompt Skill 不可用 → 使用兜底提示词
          logger.warn('Skill system-prompt not available, using fallback system prompt')
          promptResult = { success: false, skillId: 'system-prompt', output: null, duration: 0, error: { code: 'SKILL_NOT_AVAILABLE', message: 'system-prompt skill not registered', recoverable: false } }
        } else {
          promptResult = await this.executeSkill(
            systemPromptSkill,
            { params: promptParams },
          )
        }
        let systemPrompt = ''
        // 诊断日志：记录 SystemPromptSkill 执行结果
        logger.info(`SystemPromptSkill 执行结果: success=${promptResult.success}, hasOutput=${!!promptResult.output}, outputKeys=${promptResult.output ? Object.keys(promptResult.output as object).join(',') : 'none'}, error=${promptResult.error?.code ?? 'none'}`)
        if (promptResult.success && promptResult.output && isEnforcementOutput(promptResult.output)) {
          // 脚本 Skill 返回 EnforcementOutput，由 handleEnforcementOutput 处理通知
          this.handleEnforcementOutput('system-prompt', promptResult)
        } else {
          if (promptResult.success && promptResult.output) {
            // 通过类型守卫检查输出键名
            // SystemPromptSkill 输出键为 prompt，MarkdownStrategySkill 输出键为 assembledPrompt
            // prompt 优先（SystemPromptSkill 是主要消费方），assembledPrompt 兼容回退
            const output = promptResult.output
            if (typeof output === 'object' && output !== null) {
              const record = output as Record<string, unknown>
              if ('prompt' in record && typeof record.prompt === 'string') {
                systemPrompt = record.prompt
              } else if ('assembledPrompt' in record && typeof record.assembledPrompt === 'string') {
                systemPrompt = record.assembledPrompt
              } else {
                systemPrompt = ''
              }
            } else {
              systemPrompt = ''
            }
          }
          this.notifySkillStatus('system-prompt', 'success', '系统提示词注入完成')
        }

        // 兜底机制：如果系统提示词为空，生成默认提示词（含工具描述和技能列表）
        // 这确保即使 SystemPromptSkill 执行失败，LLM 也能获得基本的角色指引
        if (!systemPrompt || systemPrompt.trim().length === 0) {
          logger.warn(`系统提示词为空（success=${promptResult.success}, error=${promptResult.error?.code ?? 'none'}），使用兜底提示词`)
          systemPrompt = this.buildFallbackSystemPrompt()
        }

        // ─── Cache-First: 系统提示词稳定性处理 ──────────────────
        if (this.promptComposer) {
          if (this.promptComposer.getSystemPrompt() === '') {
            // 首次：设置初始系统提示词
            this.promptComposer = new PromptComposer({
              cacheMode: this.config.cacheMode ?? 'balanced',
              initialSystemPrompt: systemPrompt,
            })
          } else {
            // 后续：尝试重建（aggressive 模式下通常被拒绝）
            const rebuilt = this.promptComposer.requestRebuild(systemPrompt)
            if (!rebuilt) {
              // aggressive 模式拒绝重建，使用缓存的系统提示词
              systemPrompt = this.promptComposer.getSystemPrompt()
            }
          }
        }

        // V2: Plan Mode 指令注入
        if (this.config.planMode) {
          if ((this.config.cacheMode ?? 'balanced') === 'aggressive' && this.promptComposer) {
            // aggressive 模式：通过 PromptComposer 注入到用户消息
            this.promptComposer.setPlanMode(true)
          } else {
            // balanced 模式：追加到系统提示词（当前行为）
            systemPrompt += '\n\n你当前处于 Plan Mode（计划模式）。在此模式下：\n- 只分析和规划，不实际执行工具\n- 对每个工具调用，描述你计划做什么，但不执行\n- 输出完整的执行计划供用户确认\n- 用户确认后退出 Plan Mode 再实际执行'
          }
        }

        // 保存当前 system prompt 供 AgentTool 使用
        this.currentSystemPrompt = systemPrompt

        // ─── Cache-First: 动态内容注入到用户消息前缀 ──────────
        if (this.promptComposer && (this.config.cacheMode ?? 'balanced') === 'aggressive') {
          // 将 Plan Mode、记忆更新等动态内容注入到用户消息
          const lastUserMsg = [...this.messages].reverse().find(m => m.role === 'user')
          if (lastUserMsg) {
            const originalText = lastUserMsg.content
              .filter((b): b is Extract<MessageContent, { type: 'text' }> => b.type === 'text')
              .map(b => b.text)
              .join('')
            const composedText = this.promptComposer.compose({
              text: originalText,
              planMode: this.config.planMode,
              // 排队的记忆更新会在 compose 时自动注入并清空
            })
            // 更新用户消息的文本内容（不可变更新，避免直接 mutation）
            if (composedText !== originalText) {
              const textBlocks = lastUserMsg.content.filter(b => b.type === 'text')
              if (textBlocks.length > 0) {
                this.messages = this.messages.map(m => {
                  if (m !== lastUserMsg) return m
                  return {
                    ...m,
                    content: [
                      { type: 'text' as const, text: composedText },
                      ...lastUserMsg.content.filter(b => b.type !== 'text'),
                    ],
                  }
                })
              }
            }
          }
        }

        // ─── 执行层 ─────────────────────────────────────────

        // 步骤 4: LLM 调用（V2: getAvailableTools 包含 MCP 工具）
        const llmStartTime = Date.now()
        this.emitStepStart('llm')
        this.notifySkillStatus('llm', 'running', '调用大语言模型')
        if (!this.llmCaller) {
          throw new Error('LLM 客户端未配置，无法调用大语言模型。请先在设置中配置模型。')
        }

        // P2-26: 检查累计费用是否超限
        if (this.llmCaller.isTotalCostExceeded()) {
          logger.warn('会话累计费用超限，停止循环')
          break
        }

        let llmResult: { message: Message; usage: TokenUsage; stopReason: string; errorCategory?: 'deterministic' | 'transient' }
        try {
          llmResult = await this.llmCaller.call(systemPrompt, this.messages, this.getAvailableTools())
        } catch (error) {
          // P2-26: 费用超限错误 — 停止循环
          if (error instanceof CostLimitExceededError) {
            logger.warn(`${error.message}，停止循环`)
            break
          }
          // 熔断器打开错误 — 停止循环，等待冷却期
          if (error instanceof CircuitBreakerOpenError) {
            logger.warn(`LLM 熔断器已打开 (provider=${error.provider})，停止循环，等待冷却期后重试`)
            break
          }
          // P2-9 根因修复：输入过长错误 — 停止循环，返回用户友好的错误消息
          // 根因：超长输入导致 LLM API 调用必然失败或超时，不应重试
          if (error instanceof InputTooLargeError) {
            logger.warn(`输入过长：估算 ${error.estimatedInputTokens} tokens 超过模型 ${error.model} 上下文窗口 ${error.maxContextTokens} tokens，停止循环`)
            // 向消息流追加用户友好的错误提示
            this.messages.push({
              role: 'assistant',
              content: [{
                type: 'text',
                text: `抱歉，您的输入过长（约 ${error.estimatedInputTokens} tokens），超过了模型 ${error.model} 的处理能力（上下文窗口 ${error.maxContextTokens} tokens）。请缩短消息或分多次发送。`
              }],
              timestamp: Date.now(),
            })
            break
          }
          throw error
        }

        this.notifySkillStatus('llm', 'success', '模型推理完成')

        // 提前计算 LLM 响应分析数据（供 emitStepComplete stats 使用）
        const llmTextLength = llmResult.message.content
          .filter(b => b.type === 'text')
          .reduce((sum, b) => sum + ((b as { text: string }).text?.length ?? 0), 0)
        const llmToolCount = llmResult.message.content.filter(b => b.type === 'tool_use').length
        let toolCalls = extractToolCalls(llmResult.message)

        this.emitStepComplete('llm', llmStartTime, {
          model: this.config.modelConfig.model,
          inputTokens: llmResult.usage.promptTokens,
          outputTokens: llmResult.usage.completionTokens,
          duration: Date.now() - llmStartTime,
          stopReason: llmResult.message.stopReason ?? llmResult.stopReason ?? 'unknown',
          responseType: llmToolCount > 0 ? (llmTextLength > 0 ? 'text+tool_use' : 'tool_use') : 'text',
          textPreview: llmResult.message.content
            .filter(b => b.type === 'text')
            .map(b => (b as { text: string }).text)
            .join('')
            .slice(0, 200) || undefined,
          toolCalls: toolCalls.length > 0
            ? toolCalls.map(tc => ({
                name: tc.name,
                inputPreview: (typeof tc.input === 'string' ? tc.input : JSON.stringify(tc.input ?? {}))
                  .replace(/\s+/g, ' ').trim().slice(0, 150),
              }))
            : undefined,
        })
        this.messages.push(llmResult.message)
        this.tokenUsage = llmResult.usage

        // P0 修复：content_filter 检测 — 清理被污染的历史消息，防止会话永久失效
        // 当 LLM API 返回 content_filter 时，消息历史中的 tool_result 内容可能触发了过滤
        // 移除这些被污染的消息，替换为安全提示，让 LLM 能继续工作
        const currentStopReason = llmResult.message.stopReason ?? llmResult.stopReason ?? ''
        if (currentStopReason === 'content_filter') {
          this.consecutiveContentFilterHits++
          logger.warn(
            `检测到 content_filter（连续第 ${this.consecutiveContentFilterHits} 次），` +
            `清理被污染的历史消息`
          )

          if (this.consecutiveContentFilterHits > AgentLoop.MAX_CONTENT_FILTER_HITS) {
            logger.error(`连续 ${AgentLoop.MAX_CONTENT_FILTER_HITS} 次 content_filter，终止循环`)
            break
          }

          // 清理策略：从消息历史末尾向前查找并移除最近的 tool_result 消息
          // 以及对应的 assistant tool_use 消息
          const removedInfo = this.removeLastToolResultPair()
          if (removedInfo.removed) {
            // 替换为安全提示，让 LLM 知道搜索结果不可用
            this.messages.push({
              role: 'user',
              content: [{
                type: 'text',
                text: removedInfo.toolName
                  ? `工具 "${removedInfo.toolName}" 的返回内容被内容安全过滤器拦截，无法使用该结果。请基于已有信息直接回答用户的问题，或换一种方式获取信息。`
                  : '部分工具返回内容被内容安全过滤器拦截，无法使用该结果。请基于已有信息直接回答用户的问题。',
              }],
              timestamp: Date.now(),
            })
          } else {
            // 没有找到可移除的 tool_result，直接注入提示
            this.messages.push({
              role: 'user',
              content: [{
                type: 'text',
                text: '内容安全过滤器被触发，请基于已有信息直接回答用户的问题，不要再调用可能触发过滤的工具。',
              }],
              timestamp: Date.now(),
            })
          }

          // 重置空响应计数器，因为 content_filter 不应计入空响应
          this.consecutiveEmptyResponses = 0
          continue
        } else {
          // 非 content_filter 时重置计数器
          this.consecutiveContentFilterHits = 0
        }

        // BUG-003 根因修复：LLM 错误分类处理
        // 根因：Agent Loop 不区分确定性错误（429/401/403/404/400）和瞬态错误（500/502/503/超时）。
        // 确定性错误无论重试多少次都不会成功，应该立即失败；
        // 瞬态错误可能自行恢复，可以有限重试。
        if (currentStopReason === 'error') {
          const errorCategory = llmResult.errorCategory

          // 确定性错误：立即终止循环，不重试
          if (errorCategory === 'deterministic') {
            logger.error(
              `LLM 返回确定性错误（不可恢复），立即终止循环。` +
              `错误类型：速率限制(429)/认证失败(401)/权限不足(403)/模型不存在(404)/请求格式错误(400)`
            )
            // 向消息流追加用户友好的错误提示
            let errorHint = 'LLM 服务返回了不可恢复的错误。'
            if (llmResult.message.content.some(b => b.type === 'text')) {
              const errorText = llmResult.message.content
                .filter(b => b.type === 'text')
                .map(b => (b as { text: string }).text)
                .join('')
              if (errorText.includes('429') || errorText.includes('rate limit') || errorText.includes('速率')) {
                errorHint = 'LLM API 速率限制已触发，请稍后重试。如果问题持续，请检查 API 配额或切换到其他模型。'
              } else if (errorText.includes('401') || errorText.includes('unauthorized') || errorText.includes('认证')) {
                errorHint = 'LLM API 认证失败，请检查 API Key 是否正确配置。'
              } else if (errorText.includes('403') || errorText.includes('forbidden') || errorText.includes('权限')) {
                errorHint = 'LLM API 权限不足，请检查 API Key 是否有访问该模型的权限。'
              } else if (errorText.includes('404') || errorText.includes('not found') || errorText.includes('模型')) {
                errorHint = 'LLM 模型不存在，请检查模型名称是否正确。'
              } else if (errorText.includes('400') || errorText.includes('bad request') || errorText.includes('invalid')) {
                errorHint = 'LLM 请求格式错误，请检查模型配置是否正确。'
              }
            }
            this.messages.push({
              role: 'assistant',
              content: [{
                type: 'text',
                text: errorHint
              }],
              timestamp: Date.now(),
            })
            break
          }

          // 瞬态错误：保持现有的 consecutiveLlmErrors 计数器逻辑，连续 3 次后 break
          this.consecutiveLlmErrors++
          logger.warn(
            `LLM 返回瞬态错误响应（连续第 ${this.consecutiveLlmErrors} 次，` +
            `stopReason=error），可能是服务暂时不可用或网络超时`
          )

          if (this.consecutiveLlmErrors >= AgentLoop.MAX_LLM_ERRORS) {
            // 连续瞬态错误达到阈值，终止循环
            logger.error(
              `连续 ${AgentLoop.MAX_LLM_ERRORS} 次 LLM 瞬态错误，终止循环。` +
              `LLM 服务暂时不可用，请稍后重试。`
            )
            // 向消息流追加用户友好的错误提示
            this.messages.push({
              role: 'assistant',
              content: [{
                type: 'text',
                text: 'LLM 服务暂时不可用（连续多次返回错误），请稍后重试。如果问题持续，请检查模型配置或切换到其他模型。'
              }],
              timestamp: Date.now(),
            })
            break
          }

          // 未达阈值时，注入简短提示让 LLM 重试，但不走空响应的冗长重试逻辑
          this.messages.push({
            role: 'user',
            content: [{
              type: 'text',
              text: '上一次 LLM 调用返回了错误。请重新尝试回答用户的问题。'
            }],
            timestamp: Date.now(),
          })
          // 重置空响应计数器，避免 LLM 错误被重复计入空响应
          this.consecutiveEmptyResponses = 0
          continue
        } else {
          // LLM 正常返回，重置连续错误计数器
          this.consecutiveLlmErrors = 0
        }

        // P1 修复：AgentLoop 无限空转 — 检测空响应（无文本且无工具调用）
        if (llmTextLength === 0 && llmToolCount === 0) {
          this.consecutiveEmptyResponses++
          logger.warn(`LLM 返回空响应（连续第 ${this.consecutiveEmptyResponses} 次）`)
          
          // 修复：空响应时追加引导消息，而非直接终止
          if (this.consecutiveEmptyResponses < AgentLoop.MAX_EMPTY_RESPONSES) {
            // 追加引导消息，让LLM在下一轮生成回复或调用工具
            this.messages.push({
              role: 'user',
              content: [{
                type: 'text',
                text: '你的上一次回复为空。请根据用户的问题，要么直接回答，要么使用可用的工具来获取信息。不要返回空回复。'
              }],
              timestamp: Date.now(),
            })
            // 继续循环，让LLM重新尝试
            continue
          }
          
          // 超过最大空响应次数，终止循环
          logger.error(`连续 ${AgentLoop.MAX_EMPTY_RESPONSES} 次空响应，终止循环防止无限空转`)
          break
        } else {
          this.consecutiveEmptyResponses = 0
        }

        // 累计 token
        totalUsage.promptTokens += llmResult.usage.promptTokens
        totalUsage.completionTokens += llmResult.usage.completionTokens
        totalUsage.totalTokens += llmResult.usage.totalTokens

        // P0-23: Token 预算检查
        // 预留机制：当 Token 使用量接近预算上限时，触发 generateFinalReply 生成最终回复
        // 避免工具调用阶段把预算用完导致无文本输出
        const tokenReserveThreshold = Math.floor(this.config.maxTotalTokens * (1 - AgentLoop.TOKEN_BUDGET_RESERVE_RATIO))
        if (totalUsage.totalTokens >= tokenReserveThreshold && totalUsage.totalTokens < this.config.maxTotalTokens) {
          // 接近预算上限但未完全耗尽，尝试生成最终回复
          logger.warn(
            `Token 预算接近上限: ${totalUsage.totalTokens} >= ${tokenReserveThreshold}（预留 ${Math.round(AgentLoop.TOKEN_BUDGET_RESERVE_RATIO * 100)}%），触发最终回复生成`
          )
          await this.generateFinalReply(systemPrompt)
          break
        }
        if (totalUsage.totalTokens >= this.config.maxTotalTokens) {
          // 预算完全耗尽，直接终止
          logger.warn(`Token 预算耗尽: ${totalUsage.totalTokens} >= ${this.config.maxTotalTokens}，停止循环`)
          break
        }

        // 步骤 5: 检查是否有工具调用（toolCalls 已在 LLM 步骤提前计算）

        // 诊断日志：记录LLM响应中的工具调用情况
        const llmContentTypes = llmResult.message.content.map(b => b.type).join(',')
        logger.info(
          `LLM响应内容分析: contentTypes=[${llmContentTypes}]` +
          `, toolCalls=${toolCalls.length}个` +
          `, textLength=${llmTextLength}字符` +
          `, stopReason=${llmResult.message.stopReason ?? llmResult.stopReason ?? 'unknown'}`
        )
        if (toolCalls.length === 0 && llmTextLength > 0) {
          // LLM生成了文本但没有发起工具调用 — 检查是否本应调用工具
          const textPreview = llmResult.message.content
            .filter(b => b.type === 'text')
            .map(b => (b as { text: string }).text)
            .join('')
            .slice(0, 200)
          logger.warn(`LLM生成了文本但未发起工具调用，文本预览: "${textPreview}"`)
        }

        if (toolCalls.length > 0) {
          // P0 修复：重复工具调用检测 — 防止 LLM 无限循环调用相同工具
          const currentCallDigests = toolCalls.map(tc => {
            const argsStr = typeof tc.input === 'string' ? tc.input : JSON.stringify(tc.input ?? {})
            // 参数摘要：取前100字符，忽略空白差异
            const digest = argsStr.replace(/\s+/g, ' ').trim().slice(0, 100)
            return { name: tc.name, argsDigest: digest }
          })
          this.recentToolCalls.push(...currentCallDigests)
          // 只保留最近 N 次调用记录
          if (this.recentToolCalls.length > AgentLoop.RECENT_TOOL_CALLS_WINDOW * 2) {
            this.recentToolCalls = this.recentToolCalls.slice(-AgentLoop.RECENT_TOOL_CALLS_WINDOW * 2)
          }

          // 检测：连续3次调用相同工具且参数相似 → 强制终止
          if (this.recentToolCalls.length >= AgentLoop.RECENT_TOOL_CALLS_WINDOW) {
            const lastN = this.recentToolCalls.slice(-AgentLoop.RECENT_TOOL_CALLS_WINDOW)
            const allSame = lastN.every(call =>
              call.name === lastN[0]!.name && call.argsDigest === lastN[0]!.argsDigest
            )
            if (allSame) {
              logger.error(`检测到连续 ${AgentLoop.RECENT_TOOL_CALLS_WINDOW} 次重复工具调用（${lastN[0]!.name}），强制终止循环防止死循环`)
              // 向消息流追加一条提示，让 LLM 在下次有机会时生成文字回复
              this.messages.push({
                role: 'user',
                content: [{ type: 'text', text: '你已多次调用相同的工具但未获得有效结果。请停止调用工具，直接根据已有信息回复用户，或告知用户无法完成该请求。' }],
                timestamp: Date.now(),
              })
              // P0 修复：在终止循环前调用 LLM 生成最终文字回复，避免直接 break 导致空响应
              await this.generateFinalReply(systemPrompt)
              break
            }
          }

          // P0 修复：连续仅工具调用（无文字输出）检测
          // 根因设计：区分「工具链」（不同工具，在推进任务）和「工具循环」（相同工具，卡住了）
          // - 工具链（search→fetch→bash）：多样性高，允许更多迭代
          // - 工具循环（search→search→search）：多样性低，快速终止
          // 有效阈值 = 基础阈值 + 多样性奖励（每种新工具 +1，上限 MAX_DIVERSITY_BONUS）
          if (llmTextLength === 0) {
            this.consecutiveToolOnlyIterations++

            // 软提醒机制：在强制终止阈值之前，注入提醒消息引导 LLM 综合结果回复
            // 不增加 consecutiveToolOnlyIterations 计数，避免加速触发强制终止
            if (
              this.consecutiveToolOnlyIterations >= AgentLoop.SOFT_NUDGE_THRESHOLD &&
              !this.softNudgeInjected
            ) {
              logger.info(
                `连续 ${this.consecutiveToolOnlyIterations} 次工具调用后仍未生成文字内容，注入软提醒`
              )
              this.messages.push({
                role: 'user',
                content: [{ type: 'text', text: '你已经收集了足够的信息，请基于已有的搜索结果直接回复用户的问题，而不是继续调用工具。' }],
                timestamp: Date.now(),
              })
              this.softNudgeInjected = true
              // 注入后 continue，让 LLM 在下一轮有机会生成文字回复
              continue
            }

            // 硬提醒机制：软提醒被忽略后，强制生成最终文本回复
            // 防止 LLM 持续调用工具消耗 Token 预算
            if (this.softNudgeInjected && this.consecutiveToolOnlyIterations > AgentLoop.SOFT_NUDGE_THRESHOLD) {
              logger.warn(
                `LLM 忽略软提醒继续调用工具（连续 ${this.consecutiveToolOnlyIterations} 次），强制生成最终回复`
              )
              this.messages.push({
                role: 'user',
                content: [{ type: 'text', text: '你已经多次调用工具但未生成文字回复。请立即停止调用工具，基于已有信息直接回答用户的问题。' }],
                timestamp: Date.now(),
              })
              await this.generateFinalReply(systemPrompt)
              break
            }

            // 追踪本轮调用的工具名到多样性集合
            for (const tc of toolCalls) {
              this.toolOnlyIterationUniqueTools.add(tc.name)
            }

            // 计算多样性奖励：不同工具数 - 1（至少1种工具不算奖励），上限 MAX_DIVERSITY_BONUS
            const diversityBonus = Math.min(
              Math.max(0, this.toolOnlyIterationUniqueTools.size - 1),
              AgentLoop.MAX_DIVERSITY_BONUS,
            )
            const effectiveLimit = AgentLoop.MAX_TOOL_ONLY_ITERATIONS + diversityBonus

            if (this.consecutiveToolOnlyIterations >= effectiveLimit) {
              logger.error(
                `连续 ${this.consecutiveToolOnlyIterations} 次工具调用后仍未生成文字内容，` +
                `强制终止循环（工具多样性=${this.toolOnlyIterationUniqueTools.size}，` +
                `有效阈值=${effectiveLimit}=${AgentLoop.MAX_TOOL_ONLY_ITERATIONS}+${diversityBonus}）`
              )
              this.messages.push({
                role: 'user',
                content: [{ type: 'text', text: '你已多次调用工具但未生成任何文字回复。请立即停止调用工具，基于已有搜索结果和工具返回的信息，直接回答用户的问题。如果信息不足，请明确告知用户你知道什么和不知道什么。' }],
                timestamp: Date.now(),
              })
              // P0 修复：在终止循环前调用 LLM 生成最终文字回复，避免直接 break 导致空响应
              await this.generateFinalReply(systemPrompt)
              break
            }
          } else {
            // LLM 生成了文字内容，重置计数器和多样性追踪
            this.consecutiveToolOnlyIterations = 0
            this.toolOnlyIterationUniqueTools = new Set()
            this.softNudgeInjected = false
          }

          // P1-4: 检测 tool_use.input 解析错误，向 LLM 返回错误消息让它重新生成
          const parseErrorCalls = findParseErrorCalls(toolCalls)
          if (parseErrorCalls.length > 0) {
            const errorResults = buildParseErrorResults(parseErrorCalls)
            this.messages.push({
              role: 'user',
              content: errorResults,
              timestamp: Date.now(),
            })
            // 跳过本次工具执行，让 LLM 在下一轮重新生成参数
            continue
          }

          // ─── Advisor 审查（策略差异：V3 执行 advisor-review / V1 跳过）───
          if (strategy.label === 'V3') {
            this.notifySkillStatus('advisor-review', 'running', '策略审查')
          }
          const advisorOutcome = await strategy.executeAdvisorReview(this, skills, toolCalls)
          if (strategy.label === 'V3') {
            this.notifySkillStatus('advisor-review', 'success', '策略审查完成')
          }
          if (advisorOutcome.shouldAbortIteration) {
            // Advisor 建议中止或修正，跳过本轮工具执行
            continue
          }
          // 使用审查后的工具调用列表
          toolCalls = advisorOutcome.toolCalls
          if (toolCalls.length === 0) {
            // 审查后无工具调用可执行，继续下一轮
            continue
          }

          // ─── V2: PreToolUse Hook ───────────────────
          const hookDecision = await this.executePreToolUseHooks(toolCalls)

          // 步骤 5a: 权限检查（策略差异：V3 blast-radius-permission / V1 permission）
          const permSkill = strategy.getPermissionSkill(skills)
          const permSkillId = strategy.label === 'V3' ? 'blast-radius-permission' : 'permission'
          if (!permSkill) {
            // 权限 Skill 不可用 → 安全优先：默认拒绝所有工具调用
            logger.warn(`Skill ${permSkillId} not available, denying all tool calls for safety`)
            const deniedResults: import('../types/message.js').ToolResultContent[] = toolCalls.map(tc => ({
              type: 'tool_result' as const,
              toolUseId: tc.id,
              content: `工具 "${tc.name}" 被拒绝执行：权限检查 Skill (${permSkillId}) 不可用。`,
              isError: true,
            }))
            this.messages.push({
              role: 'user',
              content: deniedResults,
              timestamp: Date.now(),
            })
            continue
          }
          this.notifySkillStatus(permSkillId, 'running', strategy.label === 'V3' ? '爆炸半径权限检查' : '权限检查')
          const permissionResult = await this.executeSkill(
            permSkill,
            { params: { toolCalls } },
          )
          this.notifySkillStatus(permSkillId, 'success', strategy.label === 'V3' ? '爆炸半径权限检查完成' : '权限检查完成')

          // 委托给 skill-pipeline 的 resolvePermissionAndFilterCalls
          const permDeps: PermissionResolverDeps = {
            hooksIntegration: this.hooksIntegration,
            settingsDenySet: this.settingsDenySet,
            confirmManager: this.confirmManager,
            sessionId: this.sessionId,
            // 传递权限模式，bypassPermissions 模式下跳过交互式确认
            permissionMode: this.config.securityParams?.mode as PermissionResolverDeps['permissionMode'],
          }
          let allowedCalls: ToolUseContent[]
          try {
            allowedCalls = await resolvePermissionAndFilterCalls(
              permDeps, permSkillId, permissionResult, toolCalls, hookDecision,
            )
          } catch (permError) {
            // P1-A 修复：权限检查失败时应默认拒绝，而非默认允许
            // bypassPermissions 模式下可保留允许（用户显式跳过权限检查），
            // 其他模式下权限过滤异常意味着无法确认安全性，应拒绝所有工具调用
            const permissionMode = this.config.securityParams?.mode as string | undefined
            if (permissionMode === 'bypassPermissions') {
              logger.warn(`权限过滤异常，但当前为 bypassPermissions 模式，允许所有工具: ${permError instanceof Error ? permError.message : String(permError)}`)
              allowedCalls = toolCalls
            } else {
              logger.error(`权限过滤异常，默认拒绝所有工具调用: ${permError instanceof Error ? permError.message : String(permError)}`)
              allowedCalls = []
            }
          }

          // 诊断日志：权限过滤结果
          logger.info(
            `权限过滤结果: toolCalls=${toolCalls.length}个, allowedCalls=${allowedCalls.length}个` +
            `, 被拒绝=${toolCalls.length - allowedCalls.length}个` +
            `, 工具名=[${toolCalls.map(tc => tc.name).join(',')}]` +
            `, 允许名=[${allowedCalls.map(tc => tc.name).join(',')}]` +
            `, 权限Skill=${permSkillId}`
          )

          // P0 修复：向 LLM 反馈被拒绝的工具调用，避免 LLM 凭空编造结果
          // 被拒绝的工具调用没有对应的 tool_result，LLM 下一轮会困惑并可能编造结果
          const rejectedCalls = toolCalls.filter(tc => !allowedCalls.includes(tc))
          if (rejectedCalls.length > 0) {
            const rejectedResults: import('../types/message.js').ToolResultContent[] = rejectedCalls.map(tc => ({
              type: 'tool_result' as const,
              toolUseId: tc.id,
              content: `工具 "${tc.name}" 被权限系统拒绝执行。请勿再次调用此工具，应基于已有信息直接回复用户，或明确告知用户该操作未被授权、无法完成。`,
              isError: true,
            }))
            this.messages.push({
              role: 'user',
              content: rejectedResults,
              timestamp: Date.now(),
            })
            logger.info(`已向 LLM 反馈 ${rejectedCalls.length} 个被拒绝的工具调用: ${rejectedCalls.map(tc => tc.name).join(',')}`)
          }

          // 步骤 5b: 钩子治理（策略差异：V3 执行 hook-governance-layer / V1 跳过）
          if (strategy.label === 'V3') {
            this.notifySkillStatus('hook-governance', 'running', '钩子治理')
          }
          allowedCalls = await strategy.executeHookGovernance(this, skills, allowedCalls)
          if (strategy.label === 'V3') {
            this.notifySkillStatus('hook-governance', 'success', '钩子治理完成')
          }

          // V2: Plan Mode — 不执行工具，生成计划描述
          if (this.config.planMode && allowedCalls.length > 0) {
            const planResultContents = buildPlanModeResults(allowedCalls)
            this.messages.push({
              role: 'user',
              content: planResultContents,
              timestamp: Date.now(),
            })

            // Plan Mode 下跳过实际工具执行，继续下一轮迭代
            continue
          }

          // 步骤 5c: 工具执行（策略差异：V3 tool-runtime-pipeline / V1 tool-execution）
          const toolSkill = strategy.getToolSkill(skills)
          const toolSkillId = strategy.label === 'V3' ? 'tool-runtime-pipeline' : 'tool-execution'
          if (!toolSkill) {
            // 工具执行 Skill 不可用 → 跳过工具执行，向 LLM 反馈
            logger.warn(`Skill ${toolSkillId} not available, skipping tool execution`)
            const skippedResults: import('../types/message.js').ToolResultContent[] = allowedCalls.map(tc => ({
              type: 'tool_result' as const,
              toolUseId: tc.id,
              content: `工具 "${tc.name}" 无法执行：工具执行 Skill (${toolSkillId}) 不可用。请基于已有信息直接回复用户。`,
              isError: true,
            }))
            this.messages.push({
              role: 'user',
              content: skippedResults,
              timestamp: Date.now(),
            })
            continue
          }
          if (allowedCalls.length > 0) {
            // P0 修复：在工具执行前推送 chat:tool_call 事件（通知前端 LLM 正在调用工具）
            for (const call of allowedCalls) {
              this.notifyToolCall(call.id, call.name, typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {}))
            }
            const executeStartTime = Date.now()
            this.emitStepStart('execute')
            this.notifySkillStatus(toolSkillId, 'running', strategy.label === 'V3' ? '工具管道执行' : '工具执行')
            const toolResult = await this.executeSkill(
              toolSkill,
              { params: { toolCalls: allowedCalls, todoStore: this.todoStore, messageBus: this.messageBus } },
            )
            // 检查 EnforcementOutput（脚本 Skill 返回）
            const toolIsEnforcement = toolResult.success && toolResult.output != null && isEnforcementOutput(toolResult.output)
            if (toolIsEnforcement) {
              this.handleEnforcementOutput(toolSkillId, toolResult)
            } else {
              this.notifySkillStatus(toolSkillId, 'success', strategy.label === 'V3' ? '工具管道执行完成' : '工具执行完成')
            }
            this.emitStepComplete('execute', executeStartTime, {
              toolCallCount: allowedCalls.length,
              toolNames: allowedCalls.map(c => c.name),
              duration: Date.now() - executeStartTime,
              toolInputs: allowedCalls.map(c => ({
                name: c.name,
                inputPreview: (typeof c.input === 'string' ? c.input : JSON.stringify(c.input ?? {}))
                  .replace(/\s+/g, ' ').trim().slice(0, 150),
              })),
              rejectedTools: rejectedCalls.length > 0
                ? rejectedCalls.map(c => c.name)
                : undefined,
              executionResult: toolResult.success ? 'success' : 'failed',
              resultPreview: toolResult.success && toolResult.output
                ? JSON.stringify(toolResult.output).replace(/\s+/g, ' ').trim().slice(0, 200)
                : (toolResult.error?.message ?? undefined),
            })

            // 将工具结果附加到消息流（EnforcementOutput 不包含工具执行结果，跳过附加）
            if (toolResult.success && toolResult.output && !toolIsEnforcement) {
              // P1 修复：AgentLoop 无限空转 — 工具执行成功，重置失败计数器
              this.consecutiveToolFailures = 0
              if (!isValidToolOutput(toolResult.output)) {
                logger.warn(`工具执行输出格式无效，跳过结果附加，工具执行输出: ${JSON.stringify(toolResult.output, null, 2)}`)
              } else {
                const toolOutput = toolResult.output
                const toolResultContents = buildToolResultContents(toolOutput)

                this.messages.push({
                  role: 'user',
                  content: toolResultContents,
                  timestamp: Date.now(),
                })

                // ─── V2: PostToolUse Hook ───────────────
                await this.executePostToolUseHooks(allowedCalls, toolOutput)

                // ─── 协作层（策略差异：V3 verification-agent / V1 跳过）───
                if (strategy.label === 'V3') {
                  this.notifySkillStatus('verification-agent', 'running', '验证智能体检查')
                }
                await strategy.executePostToolVerification(this, skills, toolResult)
                if (strategy.label === 'V3') {
                  this.notifySkillStatus('verification-agent', 'success', '验证智能体检查完成')
                }
              }
            }

            // ─── V2: 输出质量评估 ────────────────────────────────
            if (this.enableOutputEvaluation && this.evolutionOrchestrator && toolResult) {
              try {
                const lastUserMsg = getLastUserMessage(this.messages)
                if (lastUserMsg) {
                  const qualityScore = await this.evolutionOrchestrator.evaluateOutput(
                    lastUserMsg,
                    toolResult,
                  )

                  if (qualityScore) {
                    // 将质量评分写入执行日志
                    this.logger.log({
                      timestamp: Date.now(),
                      skillId: toolResult.skillId,
                      eventType: 'quality-evaluated',
                      input: { task: lastUserMsg },
                      output: {
                        composite: qualityScore.composite,
                        structure: qualityScore.structure,
                        llmScore: qualityScore.llmScore,
                      },
                      duration: qualityScore.duration,
                    })

                    // 异步写入 ExecutionLogStore（供 Dream/Distill 查询）
                    if (this.executionLogStore) {
                      await this.executionLogStore.log(mapToLogStoreEntry(
                        {
                          timestamp: Date.now(),
                          skillId: toolResult.skillId,
                          eventType: 'quality-evaluated',
                          input: { task: lastUserMsg },
                          output: {
                            composite: qualityScore.composite,
                            structure: qualityScore.structure,
                            llmScore: qualityScore.llmScore,
                          },
                          duration: qualityScore.duration,
                        },
                        this.sessionId,
                      ))
                    }

                    // 如果质量过低，记录警告
                    if (qualityScore.composite < 0.5) {
                      logger.warn(
                        `输出质量评估: ${qualityScore.composite.toFixed(2)} (低于阈值 0.5)`,
                      )
                    }
                  }
                }
              } catch (error) {
                // 输出质量评估失败不阻塞 Agent Loop
                logger.warn('输出质量评估失败:', error instanceof Error ? error.message : String(error))
              }
            }
          }

          // 步骤 5d: 错误恢复（如果有错误）
          if (!permissionResult.success || permissionResult.error) {
            // P1 修复：AgentLoop 无限空转 — 工具执行失败，递增失败计数器
            this.consecutiveToolFailures++
            if (this.consecutiveToolFailures >= AgentLoop.MAX_TOOL_FAILURES) {
              logger.error(`连续 ${AgentLoop.MAX_TOOL_FAILURES} 次工具执行失败，终止循环防止无限空转`)
              break
            }

            // ─── Advisor onError 触发：遇到错误时审查策略 ───
            // 在错误恢复前触发，评估是否需要调整策略而非简单重试
            try {
              const advisorSkill = skills['advisor-review']
              if (advisorSkill) {
                const advisorResult = await this.executeSkill(advisorSkill, {
                  params: {
                    triggerType: 'onError',
                    error: permissionResult.error,
                    consecutiveFailures: this.consecutiveToolFailures,
                  },
                })
                if (advisorResult.success && advisorResult.output) {
                  const advice = advisorResult.output as import('../types/advisor.js').AdvisorAdvice
                  if (advice.verdict === 'revise' && advice.revisedPlan) {
                    this.injectAdvisorMessage(`[Advisor] 错误策略审查：建议修正方案：${advice.revisedPlan}`)
                  } else if (advice.verdict === 'abort') {
                    this.injectAdvisorMessage(`[Advisor] 错误策略审查：建议中止：${advice.reasoning}`)
                  }
                }
              }
            } catch (advisorError) {
              // Advisor onError 审查失败不阻塞错误恢复流程
              logger.warn('Advisor onError 审查失败:', advisorError instanceof Error ? advisorError.message : String(advisorError))
            }

            // ─── Advisor 条件触发：工具反复失败时触发 onToolFailure 审查 ───
            if (this.consecutiveToolFailures >= 3) {
              try {
                const advisorSkill = skills['advisor-review']
                if (advisorSkill) {
                  const advisorResult = await this.executeSkill(advisorSkill, {
                    params: {
                      triggerType: 'onToolFailure',
                      consecutiveFailures: this.consecutiveToolFailures,
                    },
                  })
                  if (advisorResult.success && advisorResult.output) {
                    const advice = advisorResult.output as import('../types/advisor.js').AdvisorAdvice
                    if (advice.verdict === 'revise' && advice.revisedPlan) {
                      // 使用公共方法注入消息，自动处理连续 user 消息的边界情况
                      this.injectAdvisorMessage(`[Advisor] 工具反复失败，建议修正方案：${advice.revisedPlan}`)
                    } else if (advice.verdict === 'abort') {
                      // 使用公共方法注入消息，自动处理连续 user 消息的边界情况
                      this.injectAdvisorMessage(`[Advisor] 工具反复失败，建议中止：${advice.reasoning}`)
                    }
                  }
                }
              } catch (advisorError) {
                // Advisor 条件触发失败不阻塞错误恢复流程
                logger.warn('Advisor onToolFailure 审查失败:', advisorError instanceof Error ? advisorError.message : String(advisorError))
              }
            }

            const errorRecoveryStartTime = Date.now()
            this.emitStepStart('error-recovery')
            this.notifySkillStatus('error-recovery', 'running', '错误检测与恢复')
            const errorRecoverySkill = skills['error-recovery']
            if (!errorRecoverySkill) {
              // error-recovery Skill 不可用 → 使用简单重试逻辑（记录错误，继续循环）
              logger.warn('Skill error-recovery not available, using simple retry logic (logging error and continuing)')
              this.emitStepComplete('error-recovery', errorRecoveryStartTime, {
                errorCount: 1,
                recoveryStrategy: 'simple-retry',
                errorMessage: permissionResult.error?.message ?? String(permissionResult.error ?? '未知错误'),
              })
            } else {
              try {
                await this.executeSkill(
                  errorRecoverySkill,
                  { params: { error: permissionResult.error } },
                )
                this.notifySkillStatus('error-recovery', 'success', '错误恢复完成')
                this.emitStepComplete('error-recovery', errorRecoveryStartTime, {
                  errorCount: 1,
                  recoveryStrategy: 'skill-based',
                  errorMessage: permissionResult.error?.message ?? String(permissionResult.error ?? '未知错误'),
                })
              } catch (recoveryError) {
                logger.warn('操作失败', { error: recoveryError instanceof Error ? recoveryError.message : String(recoveryError) })
                this.emitStepError('error-recovery', recoveryError instanceof Error ? recoveryError.message : String(recoveryError))
                this.notifySkillStatus('error-recovery', 'error', '错误恢复失败')
              }
            }
          }
        }

        // ─── V2: Checkpoint 触发检查 ──────────────────
        if (this.forkManager && this.llmClient) {
          try {
            await this.forkManager.triggerCheckpoint(
              this.getCurrentState(),
              this.llmClient,
            )
          } catch (error) {
            // Checkpoint 触发失败不阻塞 Agent Loop
            logger.warn('Checkpoint 触发失败:', error instanceof Error ? error.message : String(error))
          }
        }

        // ─── 输出/协作步骤 ──────────────────────────────
        this.emitStepStart('output')
        this.emitStepComplete('output', Date.now(), {
          agentCount: this.forkManager?.getActiveForkCount() ?? 0,
          verificationResult: 'pending',
        })

        // ─── V2: WorkflowSchedule 定时触发 ──────────────
        if (this.evolutionOrchestrator) {
          try {
            await this.evolutionOrchestrator.checkScheduledWorkflows()
          } catch (error) {
            // WorkflowSchedule 检查失败，不阻塞主循环
            logger.warn('WorkflowSchedule 检查失败:', error instanceof Error ? error.message : String(error))
          }

          // P0-2 修复：金丝雀部署观察
          // 在每次迭代后，检查活跃的金丝雀 Patch 并记录观察结果
          // 基于当前迭代的工具执行结果判断成功/失败
          try {
            const canaryStates = this.evolutionOrchestrator.getCanaryStates()
            if (canaryStates.length > 0) {
              // 判断本次迭代是否成功：无错误且工具执行成功
              const iterationSuccess = this.consecutiveToolFailures === 0
              for (const state of canaryStates) {
                if (!state.fullyDeployed) {
                  this.evolutionOrchestrator.observeCanaryPatches(state.skillId, iterationSuccess)
                }
              }
            }
          } catch (error) {
            // 金丝雀观察失败不阻塞主循环
            logger.warn('金丝雀观察失败:', error instanceof Error ? error.message : String(error))
          }
        }

        // 步骤 6: 消息后处理
        const postprocessStartTime = Date.now()
        this.emitStepStart('postprocess')
        const postprocessSkill = skills['message-postprocess']
        if (!postprocessSkill) {
          // message-postprocess Skill 不可用 → 跳过后处理步骤
          logger.warn('Skill message-postprocess not available, skipping post-processing step')
          this.emitStepComplete('postprocess', postprocessStartTime, {
            checkpointStatus: this.forkManager ? 'available' : 'disabled',
            skipped: true,
          })
        } else {
          this.notifySkillStatus('message-postprocess', 'running', '消息后处理')
          await this.executeMessageSkill(postprocessSkill, 'message-postprocess')
          this.notifySkillStatus('message-postprocess', 'success', '消息后处理完成')
          this.emitStepComplete('postprocess', postprocessStartTime, {
            checkpointStatus: this.forkManager ? 'available' : 'disabled',
          })
        }

        // 步骤 7: 检查停止条件
        const decideStartTime = Date.now()
        this.emitStepStart('decide')
        // P0 修复：查找最后一条 assistant 消息，而非简单取 messages 数组末尾
        // 原因：被拒绝工具反馈会在 assistant 消息之后追加 user 消息（tool_result），
        // 此时 messages 末尾是 user 消息，无 stopReason 字段，会被默认为 'end_turn' 导致循环提前结束
        const lastAssistantMsg = [...this.messages].reverse().find(m => m.role === 'assistant')
        const stopReason = lastAssistantMsg?.stopReason ?? 'end_turn'
        if (stopReason === 'end_turn' || stopReason === 'stop' || stopReason === 'error') {
          // ─── Advisor preComplete 触发：任务完成前审查 ───
          // 在 break 之前检查 Advisor 是否认为任务真正完成
          // 如果 verdict 为 revise/abort，注入修正消息并 continue（而非 break）
          let preCompleteAbort = false
          try {
            const advisorSkill = skills['advisor-review']
            if (advisorSkill) {
              const advisorResult = await this.executeSkill(advisorSkill, {
                params: { triggerType: 'preComplete' },
              })
              if (advisorResult.success && advisorResult.output) {
                const advice = advisorResult.output as import('../types/advisor.js').AdvisorAdvice
                if (advice.verdict === 'revise' && advice.revisedPlan) {
                  this.injectAdvisorMessage(`[Advisor] 任务完成前审查：建议修正方案：${advice.revisedPlan}`)
                  preCompleteAbort = true
                } else if (advice.verdict === 'abort') {
                  this.injectAdvisorMessage(`[Advisor] 任务完成前审查：建议中止：${advice.reasoning}`)
                  preCompleteAbort = true
                }
                // proceed / escalate → 正常 break
              }
            }
          } catch (advisorError) {
            // Advisor preComplete 审查失败不阻塞主流程
            logger.warn('Advisor preComplete 审查失败:', advisorError instanceof Error ? advisorError.message : String(advisorError))
          }

          if (preCompleteAbort) {
            // Advisor 建议修正或中止，继续循环让 LLM 重新生成
            this.emitStepComplete('decide', decideStartTime, {
              iterationCount: iterations,
              continueReason: 'Advisor preComplete 建议修正',
            })
            this.emitIteration(iterations, 'Advisor preComplete 建议修正')
            continue
          }

          this.emitStepComplete('decide', decideStartTime, {
            iterationCount: iterations,
            continueReason: 'LLM 无工具调用',
          })
          this.emitIteration(iterations, 'LLM 无工具调用')
          break
        }

        // 如果 LLM 没有发起工具调用，也停止
        const lastToolCalls = lastAssistantMsg ? extractToolCalls(lastAssistantMsg) : []
        if (lastToolCalls.length === 0) {
          this.emitStepComplete('decide', decideStartTime, {
            iterationCount: iterations,
            continueReason: 'LLM 无工具调用',
          })
          this.emitIteration(iterations, 'LLM 无工具调用')
          break
        }

        // 循环继续：LLM 请求调用工具
        this.emitStepComplete('decide', decideStartTime, {
          iterationCount: iterations,
          continueReason: 'LLM 请求调用工具',
        })
        this.emitIteration(iterations, 'LLM 请求调用工具')
      }
    } finally {
      // ─── V2: 执行 SessionEnd Hook ──────────────────
      if (this.hooksIntegration) {
        try {
          await this.hooksIntegration.executeHooks('SessionEnd', {
            event: 'SessionEnd',
            sessionId: this.sessionId,
            workingDirectory: this.config.workingDirectory,
          })
        } catch (error) {
          // Hook 执行失败不阻塞
          logger.warn('SessionEnd Hook 执行失败:', error instanceof Error ? error.message : String(error))
        }
      }

      // ─── 记忆提取：循环结束后从对话中提取记忆 ──────────
      if (this.memoryExtractor && this.enableMemoryExtraction && this.messages.length > 0) {
        try {
          // 加载 cursor 状态
          await this.memoryExtractor.loadCursor(this.config.workingDirectory)

          const extractionResult = await this.memoryExtractor.extractMemories(
            this.messages,
            this.agentType,
            this.config.workingDirectory,
          )

          if (extractionResult.extracted) {
            logger.info(
              `记忆提取完成: ${extractionResult.entryCount} 条, 耗时 ${extractionResult.duration}ms`,
            )

            // 持久化 cursor 状态
            await this.memoryExtractor.saveCursor(this.config.workingDirectory)
          } else if (extractionResult.skipReason) {
            logger.debug(`记忆提取跳过: ${extractionResult.skipReason}`)
          }
        } catch (error) {
          // 记忆提取是离线操作，失败不影响主结果
          logger.warn('记忆提取失败:', error instanceof Error ? error.message : String(error))
        }
      }

      // ─── 项目画像：触发异步更新（不阻塞） ──────────
      if (this.profileUpdater && this.llmClient && this.messages.length > 0) {
        if (shouldProfileUpdate.full > 0) {
          // 全量更新周期到达：优先使用代码扫描同步（确保结构化数据准确）
          // 增量观察由 LLM 处理，但结构化数据必须从代码库生成
          this.profileUpdater.update('sync-from-codebase', this.messages, this.llmClient).catch((error) => {
            logger.warn('项目画像代码扫描同步失败:', error instanceof Error ? error.message : String(error))
          })
        } else if (shouldProfileUpdate.incremental) {
          // 增量更新：LLM 分析对话历史，只追加到动态区域
          this.profileUpdater.update('incremental', this.messages, this.llmClient).catch((error) => {
            logger.warn('项目画像增量更新失败:', error instanceof Error ? error.message : String(error))
          })
        }
      }

      // ─── V2: 清理 MCP/Fork 资源 ──────────────────
      await this.cleanupV2Components()

      this.running = false
    }

    // P0-23: 判断是否因 token 预算耗尽而停止
    const tokenBudgetExceeded = totalUsage.totalTokens >= this.config.maxTotalTokens

    // P2-26: 获取累计费用
    const totalCost = this.llmCaller?.totalCost

    return {
      messages: this.messages,
      iterations,
      completed: this.messages.length > 0
        ? (() => {
            // P0 修复：查找最后一条 assistant 消息的 stopReason（与步骤7一致）
            const lastAssistant = [...this.messages].reverse().find(m => m.role === 'assistant')
            return lastAssistant?.stopReason === 'end_turn' || lastAssistant?.stopReason === 'stop'
          })()
        : false,
      stopReason: tokenBudgetExceeded
        ? 'token_budget_exceeded'
        : (this.messages.length > 0
            ? ([...this.messages].reverse().find(m => m.role === 'assistant')?.stopReason ?? 'completed')
            : 'no_messages'),
      logger: this.logger,
      totalUsage,
      totalCost,
    }
  }

  /**
   * 停止 Agent Loop
   */
  stop(): void {
    this.running = false
  }

  /**
   * 重置 LLMCaller 的所有熔断器
   *
   * 当 LLM 客户端动态更新时调用，确保新配置下的请求
   * 不受旧配置失败导致的熔断器状态影响。
   */
  resetCircuitBreaker(): void {
    if (this.llmCaller) {
      this.llmCaller.resetCircuitBreakers()
    }
  }

  /**
   * 注入 Advisor 消息到消息流
   *
   * 安全地将 Advisor 的审查建议注入到消息流中。
   * 自动处理"最后一条消息是 user"的边界情况，
   * 避免连续 user 消息导致 API 400 错误。
   *
   * @param text - 要注入的消息文本
   */
  injectAdvisorMessage(text: string): void {
    const content = { type: 'text' as const, text }
    const lastMsg = this.messages[this.messages.length - 1]
    if (lastMsg && lastMsg.role === 'user') {
      // 不可变更新：替换整个消息对象，避免 mutation 导致持有旧引用的代码看到被修改的内容
      this.messages = this.messages.map(m =>
        m === lastMsg
          ? { ...m, content: [...m.content, content] }
          : m
      )
    } else {
      this.messages = [...this.messages, {
        role: 'user',
        content: [content],
        timestamp: Date.now(),
      }]
    }
  }

  /**
   * 获取当前消息列表的只读副本
   *
   * @returns 消息列表的浅拷贝
   */
  getMessages(): Message[] {
    return this.messages
  }

  /**
   * 更新拦截点绑定（运行时动态更新）
   */
  updateInterceptionPointBindings(bindings: Record<string, string[]>): void {
    this.interceptionPointBindings = { ...bindings }
    // 性能优化：使 Skill 缓存失效
    this.cachedSkills = null
  }

  /**
   * 更新禁用 Skill 列表
   */
  updateDisabledSkills(disabledSkills: string[]): void {
    this.disabledSkills = new Set(disabledSkills)
    // 性能优化：使 Skill 缓存失效
    this.cachedSkills = null
  }

  /**
   * 设置 WebSocket 广播回调
   *
   * 由外部（如 AgentLoopService）注入 WebSocket 广播方法，
   * Agent Loop 在关键步骤的开始/完成时推送事件。
   * 未设置时不影响 Agent Loop 正常运行（向后兼容）。
   *
   * @param fn - 广播回调函数 (event, data) => void
   */
  setWsBroadcast(fn: (event: string, data: unknown) => void): void {
    this.wsBroadcast = fn
  }

  /**
   * 设置执行路由器
   *
   * 将 ExecutionRouter 注入到 Hooks 集成的 CommandHookExecutor，
   * 使 Command 类型 Hook 的命令执行支持沙箱分流。
   * 未设置时保持原有直接执行行为。
   *
   * @param router - 执行路由器实例，传入 null 关闭沙箱分流
   */
  setExecutionRouter(router: import('../sandbox/execution-router.js').ExecutionRouter | null): void {
    if (this.hooksIntegration) {
      this.hooksIntegration.getExecutor().setExecutionRouter(router)
    }
  }

  /**
   * P2-26: 获取会话累计费用
   */
  getTotalCost(): number {
    return this.llmCaller?.totalCost ?? 0
  }

  /**
   * 推送步骤开始事件
   *
   * P1-20 修复：同步更新工作流状态，确保流式管道与工作流状态一致。
   * 错误恢复 Skill 依赖工作流状态来决定恢复策略，
   * 如果流式管道绕过工作流但状态未同步，错误恢复可能基于过时状态做出错误决策。
   *
   * @param interceptionPointId - 拦截点 ID
   */
  private emitStepStart(interceptionPointId: InterceptionPointId): void {
    // P1-20 修复：同步工作流状态
    this.workflowStepState.set(interceptionPointId, 'running')
    this.activeWorkflowStep = interceptionPointId

    this.wsBroadcast?.('agent-loop:step-start', {
      interceptionPointId,
      timestamp: Date.now(),
    })
  }

  /**
   * 推送步骤完成事件
   *
   * P1-20 修复：同步更新工作流状态为 'completed'。
   *
   * @param interceptionPointId - 拦截点 ID
   * @param startTime - 步骤开始时间戳
   * @param stats - 统计数据
   */
  private emitStepComplete(
    interceptionPointId: InterceptionPointId,
    startTime: number,
    stats: Record<string, unknown> = {},
  ): void {
    // P1-20 修复：同步工作流状态
    this.workflowStepState.set(interceptionPointId, 'completed')
    if (this.activeWorkflowStep === interceptionPointId) {
      this.activeWorkflowStep = null
    }

    this.wsBroadcast?.('agent-loop:step-complete', {
      interceptionPointId,
      timestamp: Date.now(),
      duration: Date.now() - startTime,
      stats,
    })
  }

  /**
   * 推送步骤错误事件
   *
   * P1-20 修复：同步更新工作流状态为 'error'。
   *
   * @param interceptionPointId - 拦截点 ID
   * @param error - 错误信息
   */
  private emitStepError(interceptionPointId: InterceptionPointId, error: string): void {
    // P1-20 修复：同步工作流状态
    this.workflowStepState.set(interceptionPointId, 'error')

    this.wsBroadcast?.('agent-loop:step-error', {
      interceptionPointId,
      timestamp: Date.now(),
      error,
    })
  }

  /**
   * 推送循环迭代事件
   *
   * @param iterationCount - 当前迭代次数
   * @param continueReason - 继续原因
   */
  private emitIteration(iterationCount: number, continueReason: string): void {
    this.wsBroadcast?.('agent-loop:iteration', {
      iterationCount,
      continueReason,
    })
  }

  /** 安全调用 onSkillStatus 回调 */
  private notifySkillStatus(skillId: string, status: 'running' | 'success' | 'error', description: string): void {
    if (this.config.onSkillStatus) {
      try {
        this.config.onSkillStatus(skillId, status, description)
      } catch (error) {
        logger.warn('onSkillStatus 回调执行失败:', error instanceof Error ? error.message : String(error))
      }
    }
  }

  /**
   * P1-20 修复：获取当前工作流步骤状态
   *
   * 供错误恢复 Skill 查询当前工作流状态，避免基于过时状态做出错误决策。
   * 流式管道绕过工作流时，此方法仍能返回正确的状态。
   *
   * @param stepId - 步骤 ID（拦截点 ID）
   * @returns 步骤状态，如果步骤未执行过则返回 undefined
   */
  getWorkflowStepState(stepId: InterceptionPointId): 'running' | 'completed' | 'error' | 'streaming' | undefined {
    return this.workflowStepState.get(stepId)
  }

  /**
   * P1-20 修复：获取当前活跃的工作流步骤
   *
   * @returns 当前处于 running/streaming 状态的步骤 ID，如果没有则返回 null
   */
  getActiveWorkflowStep(): InterceptionPointId | null {
    return this.activeWorkflowStep
  }

  /**
   * P1-20 修复：标记流式输出状态同步点
   *
   * 当流式管道输出 token 时，将当前活跃步骤标记为 'streaming'，
   * 确保错误恢复能感知到流式输出正在进行。
   * 应在 onToken 回调首次触发时调用。
   */
  markStreamingActive(): void {
    if (this.activeWorkflowStep) {
      this.workflowStepState.set(this.activeWorkflowStep, 'streaming')
    }
  }


  /** 安全调用 onToolCall 回调（P0 修复：推送工具调用事件到 WebSocket） */
  private notifyToolCall(toolCallId: string, toolName: string, toolArgs: string, result?: string): void {
    logger.info(`notifyToolCall 被调用: toolName=${toolName}, onToolCall=${typeof this.config.onToolCall}, toolCallId=${toolCallId}`)
    if (this.config.onToolCall) {
      try {
        this.config.onToolCall(toolCallId, toolName, toolArgs, result)
        logger.info(`notifyToolCall 回调执行成功: toolName=${toolName}`)
      } catch (error) {
        logger.warn('onToolCall 回调执行失败:', error instanceof Error ? error.message : String(error))
      }
    } else {
      logger.warn(`notifyToolCall: onToolCall 回调未配置！toolName=${toolName}, toolCallId=${toolCallId}`)
    }
  }

  /**
   * 加载当前所有 Skill 的最新配置
   *
   * V3 扩展：支持 12+ Skill 分层管道，新 Skill 不存在时降级到旧 Skill。
   * 降级映射：
   * - context-hygiene-system → compression（上下文卫生降级到简单压缩）
   * - blast-radius-permission → permission（爆炸半径权限降级到简单权限）
   * - tool-runtime-pipeline → tool-execution（工具运行时管道降级到简单工具执行）
   */
  private loadCurrentSkills(): Record<SkillId, StrategySkill> {
    // 性能优化：Skill 加载缓存
    // 如果 interceptionPointBindings 和 disabledSkills 未变化，复用上一次的结果
    // 避免每轮迭代重复从 skillRegistry 获取所有 Skill（约 20+ 次 get() 调用）
    const bindingsSnapshot = JSON.stringify(this.interceptionPointBindings)
    const disabledSnapshot = JSON.stringify([...this.disabledSkills].sort())
    if (
      this.cachedSkills !== null &&
      this.cachedSkillsBindingsSnapshot === bindingsSnapshot &&
      this.cachedSkillsDisabledSnapshot === disabledSnapshot
    ) {
      return this.cachedSkills
    }

    const bindings = this.interceptionPointBindings

    // 如果没有绑定配置，使用硬编码默认
    if (!bindings || Object.keys(bindings).length === 0) {
      const skills = this.loadDefaultSkills()
      // 更新缓存
      this.cachedSkills = skills
      this.cachedSkillsBindingsSnapshot = bindingsSnapshot
      this.cachedSkillsDisabledSnapshot = disabledSnapshot
      return skills
    }

    // 根据绑定动态加载
    const skills: Record<SkillId, StrategySkill> = {}
    const loadedIds = new Set<SkillId>()

    for (const [_pointId, skillIds] of Object.entries(bindings)) {
      for (const skillId of skillIds) {
        if (loadedIds.has(skillId as SkillId)) continue
        // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
        const skill = this.skillRegistry.get(skillId as SkillId)
        if (skill) {
          skills[skillId as SkillId] = skill
          loadedIds.add(skillId as SkillId)
        } else {
          // Skill 不存在或已禁用时尝试降级
          const fallback = this.getFallbackSkill(skillId)
          if (fallback) {
            skills[skillId as SkillId] = fallback
            loadedIds.add(skillId as SkillId)
            logger.warn(`Skill 降级：${skillId} → ${fallback.id}`)
          }
        }
      }
    }

    // 确保核心 Skill 始终存在（即使绑定中没有）
    const coreSkillIds: SkillId[] = [
      'system-prompt', 'error-recovery', 'message-postprocess',
      'compression', 'permission', 'tool-execution',
    ]
    for (const id of coreSkillIds) {
      if (!skills[id]) {
        // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
        const coreSkill = this.skillRegistry.get(id)
        if (coreSkill) {
          skills[id] = coreSkill
        } else {
          // 核心 Skill 不可用时使用空 Skill
          skills[id] = this.createNoOpSkill(id)
        }
      }
    }

    // V3 降级映射
    if (!skills['context-hygiene-system']) {
      skills['context-hygiene-system'] = skills.compression ?? this.createNoOpSkill('context-hygiene-system')
    }
    if (!skills['blast-radius-permission']) {
      skills['blast-radius-permission'] = skills.permission ?? this.createNoOpSkill('blast-radius-permission')
    }
    if (!skills['tool-runtime-pipeline']) {
      skills['tool-runtime-pipeline'] = skills['tool-execution'] ?? this.createNoOpSkill('tool-runtime-pipeline')
    }

    // 过滤禁用的 Skill
    for (const disabledId of this.disabledSkills) {
      delete skills[disabledId as SkillId]
    }

    // 更新缓存
    this.cachedSkills = skills
    this.cachedSkillsBindingsSnapshot = bindingsSnapshot
    this.cachedSkillsDisabledSnapshot = disabledSnapshot

    return skills
  }

  /** 加载默认硬编码 Skill（绑定为空时的降级路径） */
  private loadDefaultSkills(): Record<SkillId, StrategySkill> {
    const skills: Record<SkillId, StrategySkill> = {}

    const tryGet = (id: SkillId): StrategySkill | undefined => {
      // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
      return this.skillRegistry.get(id) ?? undefined
    }

    const coreOrNoOp = (id: SkillId): StrategySkill => tryGet(id) ?? this.createNoOpSkill(id)

    const compression = tryGet('compression')
    const permission = tryGet('permission')
    const toolExecution = tryGet('tool-execution')

    if (compression) skills.compression = compression
    skills['system-prompt'] = coreOrNoOp('system-prompt')
    if (permission) skills.permission = permission
    if (toolExecution) skills['tool-execution'] = toolExecution
    skills['error-recovery'] = coreOrNoOp('error-recovery')
    skills['message-postprocess'] = coreOrNoOp('message-postprocess')
    skills['context-hygiene-system'] = tryGet('context-hygiene-system') ?? compression ?? this.createNoOpSkill('context-hygiene-system')
    if (tryGet('behavior-institutionalization')) skills['behavior-institutionalization'] = tryGet('behavior-institutionalization')!
    skills['blast-radius-permission'] = tryGet('blast-radius-permission') ?? permission ?? this.createNoOpSkill('blast-radius-permission')
    if (tryGet('hook-governance-layer')) skills['hook-governance-layer'] = tryGet('hook-governance-layer')!
    skills['tool-runtime-pipeline'] = tryGet('tool-runtime-pipeline') ?? toolExecution ?? this.createNoOpSkill('tool-runtime-pipeline')
    if (tryGet('verification-agent')) skills['verification-agent'] = tryGet('verification-agent')!
    if (tryGet('agent-lifecycle-management')) skills['agent-lifecycle-management'] = tryGet('agent-lifecycle-management')!
    if (tryGet('mcp-integration-plane')) skills['mcp-integration-plane'] = tryGet('mcp-integration-plane')!
    if (tryGet('multi-agent-orchestration')) skills['multi-agent-orchestration'] = tryGet('multi-agent-orchestration')!
    if (tryGet('prompt-assembly-architecture')) skills['prompt-assembly-architecture'] = tryGet('prompt-assembly-architecture')!
    if (tryGet('prompt-cache-economics')) skills['prompt-cache-economics'] = tryGet('prompt-cache-economics')!
    if (tryGet('skill-workflow-packaging')) skills['skill-workflow-packaging'] = tryGet('skill-workflow-packaging')!

    for (const disabledId of this.disabledSkills) {
      delete skills[disabledId as SkillId]
    }

    return skills
  }

  /** 获取降级 Skill */
  private getFallbackSkill(skillId: string): StrategySkill | null {
    const fallbackMap: Record<string, string> = {
      'context-hygiene-system': 'compression',
      'blast-radius-permission': 'permission',
      'tool-runtime-pipeline': 'tool-execution',
    }
    const fallbackId = fallbackMap[skillId]
    if (!fallbackId) return null
    try {
      return this.skillRegistry.get(fallbackId as SkillId)
    } catch {
      return null
    }
  }

  /** 创建空操作 Skill（核心 Skill 不可用时的兜底） */
  private createNoOpSkill(id: SkillId): StrategySkill {
    const noopId = id
    return {
      id,
      version: 0,
      description: `NoOp Skill: ${id}`,
      subResources: [],
      execute(context) {
        // P2 修复（D78）：NoOp Skill 必须返回与真实 Skill 兼容的输出格式
        // 对于工具执行类 Skill（tool-runtime-pipeline / tool-execution），
        // 输出必须包含 results 数组，否则 isValidToolOutput 返回 false，
        // 导致工具结果被静默丢弃，LLM 永远看不到工具执行结果
        const toolCalls = context.params.toolCalls as Array<{ id: string; name: string }> | undefined
        if (toolCalls && toolCalls.length > 0 && (id === 'tool-runtime-pipeline' || id === 'tool-execution')) {
          return {
            skillId: id,
            success: true,
            output: {
              results: toolCalls.map(tc => ({
                toolUseId: tc.id,
                toolName: tc.name,
                success: false,
                result: `工具 "${tc.name}" 无法执行：Skill ${noopId} 不可用（降级为 NoOp）。请基于已有信息直接回复用户。`,
                isError: true,
              })),
              totalDuration: 0,
              pipelineSteps: [],
            },
            duration: 0,
          }
        }
        return {
          skillId: id,
          success: true,
          output: { action: 'noop', skillId: id },
          duration: 0,
        }
      },
    }
  }

  /**
   * 检查 Skill 是否处于降级模式
   *
   * 当 V3 Skill 不可用而降级到 V1 Skill 时返回 true。
   * 降级时使用最保守的默认值，确保关键功能仍然可用。
   */
  private isDegradedSkill(skillId: SkillId): boolean {
    // 检查 V3 Skill 是否降级到 V1 Skill
    const v3ToV1Map: Record<string, string> = {
      'context-hygiene-system': 'compression',
      'blast-radius-permission': 'permission',
      'tool-runtime-pipeline': 'tool-execution',
    }
    const v1Fallback = v3ToV1Map[skillId]
    if (!v1Fallback) return false
    // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
    const skill = this.skillRegistry.get(skillId as SkillId)
    if (!skill) return true
    return skill.id !== skillId
  }

  /**
   * 执行单个 Skill
   *
   * 构建执行上下文，调用 Skill 的 execute 方法，并记录日志。
   *
   * 注意：非 private 以便同文件的 PipelineStrategy 策略类访问。
   */
  async executeSkill(
    skill: StrategySkill,
    extraParams: { params: Record<string, unknown> },
  ): Promise<SkillResult> {
    const context: SkillContext = {
      messages: this.messages,
      tokenUsage: this.tokenUsage,
      modelConfig: this.config.modelConfig,
      tools: this.getAvailableTools(),
      workingDirectory: this.config.workingDirectory,
      sessionId: this.sessionId,
      turnIndex: this.messages.length,
      logger: this.logger,
      params: {
        ...extraParams.params,
        pipelineState: this.pipelineState,
      },
      // 注入安全参数到 SkillContext，供 blast-radius-permission 等安全 Skill 读取
      securityParams: this.config.securityParams as import('../types/context.js').SecurityParams | undefined,
    }

    // 检查 Skill 是否需要执行（shouldExecute 可选方法）
    if (skill.shouldExecute) {
      const shouldRun = await skill.shouldExecute(context)
      if (!shouldRun) {
        // Skill 不需要执行，直接返回空结果
        return {
          skillId: skill.id,
          success: true,
          output: { skipped: true, reason: 'shouldExecute returned false' },
          duration: 0,
          meaningful: false,
        }
      }
    }

    const result = await skill.execute(context)

    // EN-1: Skill 执行失败时优雅降级
    if (!result.success) {
      const errorMsg = result.error
        ? (typeof result.error === 'string' ? result.error : (result.error as { message?: string }).message ?? String(result.error))
        : 'unknown error'
      logger.warn(`Skill "${skill.id}" execution failed: ${errorMsg}`)

      // 检测 fallback 输出（SKILL.md 未找到的降级场景）
      if (result.output && typeof result.output === 'object' && (result.output as Record<string, unknown>).action === 'fallback') {
        logger.warn(`Skill "${skill.id}" is in fallback mode - SKILL.md not found, skill execution skipped`)
      }

      // 将失败信息添加到消息流，让 LLM 知道某个 Skill 不可用
      const failureNotice = `[System] Skill "${skill.id}" is unavailable: ${errorMsg}. Continuing without this skill.`
      const lastMsg = this.messages[this.messages.length - 1]
      if (lastMsg && lastMsg.role === 'assistant') {
        // 不可变更新：替换整个消息对象，避免 mutation 导致持有旧引用的代码看到被修改的内容
        this.messages = this.messages.map(m =>
          m === lastMsg
            ? { ...m, content: [...m.content, { type: 'text' as const, text: failureNotice }] }
            : m
        )
      } else {
        // 添加新的 assistant 消息
        this.messages = [...this.messages, {
          role: 'assistant',
          content: [{ type: 'text', text: failureNotice }],
          timestamp: Date.now(),
        }]
      }

      // 不中断 Agent Loop 主循环，继续执行后续步骤
    }

    // P1-13: 降级标记 — 当 Skill 处于降级模式时设置 degraded: true
    if (this.isDegradedSkill(skill.id)) {
      result.degraded = true
    }

    // 判断是否为无意义输出：Skill 自声明 meaningful === false，或失败执行
    // meaningful === false：Skill 自己说"我的输出没意义"，不记录
    // meaningful === undefined：Skill 没声明，默认视为有意义，记录
    // meaningful === true：Skill 明确说"我的输出有意义"，记录
    // success === false：失败总是记录（不管 meaningful 值）
    const shouldLog = !result.success || result.meaningful !== false

    // 只在有意义的执行时记录 skill-execute 事件（合并原 start+end 为单条）
    if (shouldLog) {
      // system-prompt 去重：首次记录包含完整 Skill 列表，后续用引用替代
      let eventInput: Record<string, unknown> = { params: extraParams.params }
      if (skill.id === 'system-prompt') {
        if (!this.skillListLogged) {
          // 首次：保留完整列表（loadedSkills 和 availableSkills 已在 params 中）
          this.skillListLogged = true
        } else {
          // 后续：从 input 中移除 loadedSkills 和 availableSkills，用引用替代
          const filteredParams = { ...extraParams.params }
          delete filteredParams.loadedSkills
          delete filteredParams.availableSkills
          eventInput = { params: filteredParams, skillListRef: 'see-first-iteration' }
        }
      }

      // 记录合并后的单条 skill-execute 事件
      this.logger.log({
        timestamp: Date.now(),
        skillId: skill.id,
        eventType: 'skill-execute',
        input: eventInput,
        output: { success: result.success },
        duration: result.duration,
      })

      // 异步写入 ExecutionLogStore（供 Dream/Distill 查询）— 只写一次
      if (this.executionLogStore) {
        await this.executionLogStore.log(mapToLogStoreEntry(
          { timestamp: Date.now(), skillId: skill.id, eventType: 'skill-execute', input: eventInput, output: { success: result.success }, duration: result.duration },
          this.sessionId,
        ))
      }
    }

    return result
  }

  /**
   * 处理脚本 Skill 的强制执行输出
   *
   * 脚本 Skill 可以返回 EnforcementOutput，包含 allow/deny/confirm/modify 决策。
   * 此方法根据决策类型执行相应的操作。
   *
   * 注意：非 private 以便同文件的 PipelineStrategy 策略类访问。
   *
   * @param skillId - Skill ID（用于日志）
   * @param result - Skill 执行结果
   * @returns 是否应该继续执行（true=继续，false=被阻止）
   */
  handleEnforcementOutput(skillId: string, result: SkillResult): boolean {
    if (!result.success || !result.output) return true

    if (!isEnforcementOutput(result.output)) return true

    const enforcement = result.output as EnforcementOutput

    // 将决策摘要注入到 pipelineState，供后续脚本读取
    this.pipelineState[skillId] = {
      decision: enforcement.decision,
      reason: enforcement.reason,
      timestamp: Date.now(),
    }

    switch (enforcement.decision) {
      case 'deny': {
        // 阻止当前操作，将 reason 注入消息流
        logger.warn(`脚本 Skill "${skillId}" 拒绝操作: ${enforcement.reason}`)
        this.notifySkillStatus(skillId, 'error', enforcement.reason)
        // 如果有被阻止的项目，记录到日志
        if (enforcement.blockedItems && Array.isArray(enforcement.blockedItems)) {
          for (const item of enforcement.blockedItems) {
            logger.info(`  阻止: ${typeof item === 'object' ? JSON.stringify(item) : item}`)
          }
        }
        return false
      }

      case 'modify': {
        // 修改当前上下文参数
        logger.info(`脚本 Skill "${skillId}" 修改上下文: ${enforcement.reason}`)
        if (enforcement.modifiedData && typeof enforcement.modifiedData === 'object') {
          // 将修改数据合并到 promptParams（需要从调用方传入）
          // 具体合并逻辑在调用点处理
        }
        this.notifySkillStatus(skillId, 'success', enforcement.reason)
        return true
      }

      case 'confirm': {
        // 升级为需要用户确认
        logger.info(`脚本 Skill "${skillId}" 要求确认: ${enforcement.reason}`)
        this.notifySkillStatus(skillId, 'running', enforcement.reason)
        // confirm 决策由权限系统处理，这里只记录
        return true
      }

      case 'allow': {
        // 放行，可能附带警告
        if (enforcement.reason) {
          this.notifySkillStatus(skillId, 'success', enforcement.reason)
        }
        return true
      }

      default:
        // P0 #9 修复：未知 decision 值默认拒绝（安全默认值），而非放行
        // 防止攻击者构造非法 decision 值绕过决策逻辑
        logger.warn(`脚本 Skill "${skillId}" 返回未知决策值 "${enforcement.decision}"，默认拒绝`)
        this.notifySkillStatus(skillId, 'error', `未知决策值: ${enforcement.decision}`)
        return false
    }
  }

  /**
   * 执行消息处理类 Skill 并更新消息列表
   *
   * 公共模式：执行 Skill → 检查 EnforcementOutput → validateSkillOutput → 若输出包含 messages 则更新 this.messages。
   * 被 V3/V1 策略的 executePreProcessing 和消息后处理步骤共享。
   *
   * @param skill - 要执行的 Skill
   * @param skillId - 用于 validateSkillOutput 的 Skill ID
   */
  async executeMessageSkill(
    skill: StrategySkill,
    skillId: string,
  ): Promise<void> {
    const result = await this.executeSkill(skill, { params: {} })
    // 检查 EnforcementOutput（脚本 Skill 返回）
    if (result.success && result.output && isEnforcementOutput(result.output)) {
      this.handleEnforcementOutput(skillId, result)
      return
    }
    if (result.success && result.output) {
      const output = validateSkillOutput(skillId, result.output)
      if (!isPermissionOutput(output) && output.messages) {
        // 安全保护：确保替换后的消息列表仍包含最新的用户消息
        const lastUserMsg = this.messages.filter(m => m.role === 'user').pop()
        if (lastUserMsg) {
          const lastUserText = lastUserMsg.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')
          const replacementHasLastUserMsg = output.messages.some(m => {
            if (m.role !== 'user') return false
            const mText = m.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')
            return mText === lastUserText && m.timestamp === lastUserMsg.timestamp
          })
          if (!replacementHasLastUserMsg) {
            logger.warn(`Skill "${skillId}" 输出丢失了最新用户消息，自动追加保护`)
            output.messages.push(lastUserMsg)
          }
        }
        this.messages = output.messages
      }
    }
  }

  /**
   * 执行 PreToolUse Hook 并返回合并决策
   *
   * 对每个工具调用执行 PreToolUse Hook，合并决策（deny 优先）。
   * V1/V3 管道共享此逻辑。
   *
   * @param toolCalls - 工具调用列表
   * @returns Hook 合并决策
   */
  private async executePreToolUseHooks(toolCalls: ToolUseContent[]): Promise<HookDecision> {
    let hookDecision: HookDecision = { action: 'none' }
    if (!this.hooksIntegration) return hookDecision

    try {
      for (const call of toolCalls) {
        const decision = await this.hooksIntegration.executeHooks('PreToolUse', {
          event: 'PreToolUse',
          toolName: call.name,
          toolInput: call.input,
          sessionId: this.sessionId,
          workingDirectory: this.config.workingDirectory,
        })
        // 合并多个工具调用的 Hook 决策（deny 优先）
        const action = typeof decision === 'string' ? decision : decision.action
        if (action === 'deny') {
          hookDecision = { action: 'deny', reason: 'Hook denied' }
          break
        }
        if (action === 'allow' && (typeof hookDecision === 'string' ? hookDecision : hookDecision.action) === 'none') {
          hookDecision = { action: 'allow' }
        }
        if (action === 'modify') {
          hookDecision = decision.action === 'modify' ? decision : { action: 'modify', modifiedInput: {} }
        }
      }
    } catch (error) {
      logger.warn('PreToolUse Hook 执行失败:', error instanceof Error ? error.message : String(error))
    }

    return hookDecision
  }

  /**
   * 执行 PostToolUse Hook
   *
   * 对每个已执行的工具调用执行 PostToolUse Hook。
   * V1/V3 管道共享此逻辑。
   *
   * @param allowedCalls - 已执行的工具调用列表
   * @param toolOutput - 工具执行输出
   */
  private async executePostToolUseHooks(
    allowedCalls: ToolUseContent[],
    toolOutput: { results: import('./skill-pipeline.js').ToolResultItem[] },
  ): Promise<void> {
    if (!this.hooksIntegration) return

    for (const call of allowedCalls) {
      try {
        const matchedResult = toolOutput.results.find(r => r.toolUseId === call.id)
        await this.hooksIntegration.executeHooks('PostToolUse', {
          event: 'PostToolUse',
          toolName: call.name,
          toolInput: call.input,
          toolResult: matchedResult?.result,
          sessionId: this.sessionId,
          workingDirectory: this.config.workingDirectory,
        })
      } catch (error) {
        logger.warn('PostToolUse Hook 执行失败:', error instanceof Error ? error.message : String(error))
      }
    }
  }

  /**
   * 获取所有 Skill 的描述列表
   *
   * 用于注入到系统提示词中。
   */
  private getSkillDescriptions(
    skills: Record<SkillId, StrategySkill>,
  ): Array<{ id: string; description: string }> {
    return Object.values(skills).map(skill => ({
      id: skill.id,
      description: skill.description,
    }))
  }

  /**
   * 获取可用技能描述列表
   *
   * 从 SkillRegistry 中获取所有已注册技能的描述，
   * 用于系统提示词中的"可用技能"区块，
   * 让 LLM 知道可以通过 skill 工具加载哪些技能。
   */
  private getAvailableSkillDescriptions(): Array<{ id: string; description: string; source?: 'builtin' | 'user' | 'mcp' }> {
    // P0 修复：优先使用 SkillRegistryImpl.listEntries() 获取 source 字段，区分内置/用户/MCP 技能
    // 使用 duck typing 检测 listEntries 方法，避免硬依赖 SkillRegistryImpl 类型
    const registry = this.skillRegistry as SkillRegistry & {
      listEntries?: () => Map<string, {
        skill: { id: string; description: string }
        source: 'builtin' | 'user' | 'mcp'
        disabled: boolean
      }>
    }
    if (typeof registry.listEntries === 'function') {
      const entries = registry.listEntries()
      return Array.from(entries.values())
        .filter(e => !e.disabled)
        .map(e => ({
          id: e.skill.id,
          description: e.skill.description,
          source: e.source,
        }))
    }
    // 降级：SkillLoader 不支持 source 字段
    const skills = this.skillRegistry.list()
    return Array.from(skills.values()).map(skill => ({
      id: skill.id,
      description: skill.description,
    }))
  }

  /**
   * 获取可用工具列表
   *
   * 从 Skill 注册表中获取所有工具定义。
   * V2 扩展：合并 MCP 工具定义。
   */
  private getAvailableTools(): ToolDefinition[] {
    const tools: ToolDefinition[] = []

    // ToolRegistry 已包含所有注册的工具（内置 + MCP + AgentTool 等）
    if (this.toolRegistry) {
      tools.push(...this.toolRegistry.getToolDefinitions())
    }

    // 注意：不再从 mcpIntegration.getMCPToolDefinitions() 单独添加 MCP 工具，
    // 因为 MCP 工具已通过 MCPToolDiscovery 注册到 ToolRegistry 中，
    // 重复添加会导致 LLM 看到重复的工具定义

    return tools
  }

  /**
   * 构建兜底系统提示词
   *
   * 当 SystemPromptSkill 执行失败或返回空提示词时使用。
   * 包含基本的角色指引、工具描述和技能列表，
   * 确保 LLM 即使在异常情况下也能获得足够的上下文信息。
   */
  private buildFallbackSystemPrompt(): string {
    let prompt = '你是一个智能助手，帮助用户完成各种任务。你应该简洁、准确地回答用户的问题。\n\n'
    // P0 修复：注入当前日期，避免 LLM 凭空编造日期
    const now = new Date()
    const dateStr = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`
    const weekDays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
    const weekDay = weekDays[now.getDay()]
    prompt += `## 当前日期与时间\n\n今天是 ${dateStr} ${weekDay}。\n当用户询问"今天是几号"、"星期几"、"日期"等问题时，请直接使用此信息回复，不要调用工具，也不要基于训练数据编造日期。\n\n`
    prompt += '## 重要能力\n\n'
    prompt += '当用户的问题需要使用工具时，你必须调用对应的工具来获取信息，不要仅用文字描述你打算做什么。例如：\n'
    prompt += '- 当用户询问天气、新闻等实时信息时，调用 web_search 工具\n'
    prompt += '- 当用户询问技能相关问题时，调用 skill 工具（不要用 bash 搜索技能目录）\n'
    prompt += '- 当用户需要执行命令时，调用 bash 工具\n'
    prompt += '- 当用户需要读取文件时，调用 read 工具\n'
    prompt += '- 当用户需要搜索文件时，调用 glob 或 grep 工具\n\n'
    prompt += '重要：不要说"我来查看"或"让我搜索一下"然后停止，你必须实际调用工具。\n\n'
    prompt += '重要：如果某个工具被权限系统拒绝（返回 isError=true 的 tool_result），请勿再次调用该工具，应基于已有信息直接回复用户，或明确告知用户该操作未被授权。\n\n'
    // XSS 防护：禁止 LLM 原样回显用户输入中的 HTML 标签
    prompt += '## 安全规则\n\n'
    prompt += '禁止原样回显 HTML 标签：如果用户消息中包含 HTML 标签（如 <script>、<img>、<iframe>、<style> 等），绝不要在你的回复中包含这些原始标签。如果需要引用用户输入，请使用代码块（反引号包裹）或转义尖括号（例如写 &lt;script&gt; 而非 <script>）。这可以防止你的回复被渲染时发生跨站脚本攻击（XSS）。\n\n'

    // 添加工具描述
    const tools = this.getAvailableTools()
    if (tools.length > 0) {
      prompt += '## 可用工具\n\n'
      for (const tool of tools) {
        prompt += `- ${tool.name}: ${tool.description}\n`
      }
      prompt += '\n'
    }

    // 添加技能列表（含路径信息）
    const skills = this.getAvailableSkillDescriptions()
    // 诊断日志：记录技能列表内容
    logger.info(`兜底提示词技能列表: 数量=${skills.length}, 技能IDs=${skills.map(s => s.id).join(',')}, sources=${skills.map(s => s.source ?? 'unknown').join(',')}`)
    if (skills.length > 0) {
      prompt += '## 可用技能\n\n'
      prompt += '以下技能可以通过 skill 工具按需加载（使用 skill 工具的 name 参数传入技能名称）：\n'
      // P0 修复：区分内置/用户/MCP 技能，避免 LLM 自相矛盾
      const builtinSkills = skills.filter(s => !s.source || s.source === 'builtin')
      const userSkills = skills.filter(s => s.source === 'user')
      const mcpSkills = skills.filter(s => s.source === 'mcp')

      if (builtinSkills.length > 0) {
        prompt += `\n### 内置技能（${builtinSkills.length}个）\n`
        for (const skill of builtinSkills) {
          prompt += `- ${skill.id}: ${skill.description}\n`
        }
      }
      if (userSkills.length > 0) {
        prompt += `\n### 用户技能（${userSkills.length}个）\n`
        for (const skill of userSkills) {
          prompt += `- ${skill.id}: ${skill.description}\n`
        }
      }
      if (mcpSkills.length > 0) {
        prompt += `\n### MCP 技能（${mcpSkills.length}个）\n`
        for (const skill of mcpSkills) {
          prompt += `- ${skill.id}: ${skill.description}\n`
        }
      }
      prompt += '\n'
      prompt += '注意：查看技能请直接使用 skill 工具，不要用 bash/glob 搜索技能目录。\n'
      prompt += `技能统计：内置 ${builtinSkills.length} 个、用户 ${userSkills.length} 个、MCP ${mcpSkills.length} 个。当用户询问"安装了哪些技能"或"有哪些技能"时，请按上述分类分别列出，不要遗漏用户技能，也不要说"没有用户技能"。\n`
    }

    // 添加技能目录信息
    prompt += `\n## 技能目录\n\n`
    prompt += `- 内置技能目录：skills/（项目内置，不可修改）\n`
    prompt += `- 用户技能目录：user-skills/（用户自定义技能，可通过 skill_install 工具安装）\n`
    prompt += `- 当前工作目录：${this.config.workingDirectory}\n`

    // P3 修复（D工作流超时）：添加工作流操作效率引导
    prompt += '\n## 工作流操作效率指导\n\n'
    prompt += '当执行工作流相关操作时，请遵循以下效率原则：\n'
    prompt += '1. 优先使用专用工具而非 bash 命令来操作工作流（如使用 skill 工具查看技能、使用 API 工具管理工作流节点）\n'
    prompt += '2. 批量操作优于逐个操作：如果需要修改多个工作流节点，一次性描述所有修改而非逐个调用\n'
    prompt += '3. 避免不必要的工具调用：如果已有足够信息回答用户问题，直接回答而非再次调用工具确认\n'
    prompt += '4. 工作流执行时，不要反复查询状态——执行后等待结果，而非轮询\n'
    prompt += '5. 如果某个操作连续 2 次超时或失败，停止重试并告知用户，建议替代方案\n'

    return prompt
  }

  /**
   * 移除消息历史中最后一对 tool_use + tool_result 消息
   *
   * 当 content_filter 被触发时，搜索结果等工具返回内容可能包含被过滤的内容。
   * 此方法从消息历史末尾向前查找，移除最近的 tool_result 用户消息
   * 以及对应的 assistant tool_use 消息，防止被过滤内容污染后续请求。
   *
   * @returns 移除信息（是否成功移除、工具名称）
   */
  private removeLastToolResultPair(): { removed: boolean; toolName?: string } {
    let toolResultIndex = -1
    let toolUseIndex = -1
    let toolName: string | undefined

    // 从末尾向前查找最近的包含 tool_result 的用户消息
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const msg = this.messages[i]!
      if (msg.role === 'user') {
        const hasToolResult = msg.content.some(b => b.type === 'tool_result')
        if (hasToolResult) {
          toolResultIndex = i
          // 提取工具名（从 tool_result 关联的 toolUseId 找对应的 tool_use）
          const toolResultBlock = msg.content.find(b => b.type === 'tool_result') as
            | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean }
            | undefined
          const toolUseId = toolResultBlock?.toolUseId

          // 向前查找对应的 assistant tool_use 消息
          for (let j = i - 1; j >= 0; j--) {
            const prevMsg = this.messages[j]!
            if (prevMsg.role === 'assistant') {
              const toolUseBlock = prevMsg.content.find(b =>
                b.type === 'tool_use' && (b as { id: string }).id === toolUseId
              ) as { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> } | undefined
              if (toolUseBlock) {
                toolUseIndex = j
                toolName = toolUseBlock.name
              }
              break
            }
          }
          break
        }
      }
    }

    if (toolResultIndex === -1) {
      return { removed: false }
    }

    // 先移除 tool_result 消息（从后往前移除，避免索引偏移）
    const removedMessages: string[] = []
    if (toolUseIndex !== -1) {
      const useMsg = this.messages[toolUseIndex]!
      removedMessages.push(`assistant tool_use at index ${toolUseIndex}`)
      this.messages.splice(toolUseIndex, 1)
      // tool_result 索引需要调整（因为前面删了一条）
      toolResultIndex--
    }
    this.messages.splice(toolResultIndex, 1)
    removedMessages.push(`user tool_result at index ${toolResultIndex}`)

    logger.info(`removeLastToolResultPair: 已移除 ${removedMessages.join(', ')}${toolName ? ` (toolName=${toolName})` : ''}`)

    return { removed: true, toolName }
  }

  /**
   * 生成最终回复（P0 修复：避免空响应）
   *
   * 在 Agent Loop 异常终止（如连续重复工具调用、连续空工具调用）时，
   * 调用 LLM（不传入工具）生成最终文字回复，避免直接 break 导致的空响应。
   *
   * P0-B 修复：
   * 1. 如果 LLM 返回包含工具调用的响应（某些 API 即使未传 tools 也可能返回），
   *    过滤掉工具调用只保留文本，避免未执行的工具调用残留在消息历史中
   * 2. 如果生成失败（CostLimitExceededError/CircuitBreakerOpenError 等），
   *    添加兜底消息确保用户不会看到空响应，且循环能正常退出
   *
   * @param systemPrompt - 当前系统提示词
   */
  private async generateFinalReply(systemPrompt: string): Promise<void> {
    if (!this.llmCaller) {
      logger.warn('generateFinalReply: llmCaller 未配置，跳过最终回复生成')
      // 兜底：添加提示消息避免空响应
      this.messages = [...this.messages, {
        role: 'assistant',
        content: [{ type: 'text' as const, text: '抱歉，由于系统配置问题无法生成回复。请检查 LLM 配置后重试。' }],
        timestamp: Date.now(),
      }]
      return
    }
    try {
      logger.info('generateFinalReply: 调用 LLM 生成最终回复（不带工具）')

      const result = await this.llmCaller.call(systemPrompt, this.messages, undefined)

      // P0-B 修复：过滤掉工具调用，只保留文本内容
      // 某些 API 即使未传 tools 也可能返回工具调用，这些调用不会被执行，
      // 如果残留在消息历史中会导致后续 API 调用因缺少 tool_result 而 400
      const textOnlyContent = result.message.content.filter(
        (block): block is Extract<MessageContent, { type: 'text' }> => block.type === 'text'
      )
      const toolUseCount = result.message.content.filter(b => b.type === 'tool_use').length
      if (toolUseCount > 0) {
        logger.warn(`generateFinalReply: LLM 返回了 ${toolUseCount} 个工具调用（未传 tools），已过滤掉只保留文本`)
      }

      // 只在有文本内容时才添加消息
      if (textOnlyContent.length > 0) {
        this.messages = [...this.messages, {
          ...result.message,
          content: textOnlyContent,
        }]
      }

      this.tokenUsage = result.usage
      const textLen = textOnlyContent.reduce((sum, b) => sum + (b.text?.length ?? 0), 0)
      logger.info(`generateFinalReply: 已生成最终回复，文本长度=${textLen}`)
    } catch (error) {
      logger.error(`generateFinalReply: 生成最终回复失败: ${error instanceof Error ? error.message : String(error)}`)
      // P0-B 修复：生成失败时添加兜底消息，确保循环能正常退出且用户不会看到空响应
      // 不重新抛出异常，避免异常向上传播导致 chat:done 事件未发送
      this.messages = [...this.messages, {
        role: 'assistant',
        content: [{ type: 'text' as const, text: '抱歉，生成最终回复时遇到问题。请尝试重新描述您的需求。' }],
        timestamp: Date.now(),
      }]
    }
  }

  // ─── V2 私有方法 ─────────────────────────────────────────

  /**
   * 初始化 V2 集成组件
   *
   * 根据配置创建并初始化 MCP/Rules/Hooks/Context/Fork 集成组件。
   * 如果配置未提供，V2 功能不启用。
   * 初始化失败时降级为 V1 模式，不阻塞 Agent Loop。
   */
  private async initializeV2Components(): Promise<void> {
    if (this.v2Initialized) return

    // 初始化 MCP 集成
    // 条件：mcpServers 配置非空，或外部注入了 MCPClientManager
    const hasMcpConfig = (this.config.mcpServers && this.config.mcpServers.length > 0)
    const hasInjectedMcp = !!this._injectedMCPClientManager
    if (hasMcpConfig || hasInjectedMcp) {
      try {
        if (!this.toolRegistry) {
          this.toolRegistry = new ToolRegistry()
          this.toolRegistry.registerDefaults()
          // 非注入路径：registerDefaults 不包含 SkillTool，需要显式注册
          try {
            const skillsDir = this.config.skillsDir ?? path.resolve(this.config.workingDirectory, 'skills')
            this.toolRegistry.registerSkillTool(this.skillRegistry, skillsDir)
          } catch (skillToolError) {
            logger.warn('MCP 分支 SkillTool 注册失败:', skillToolError instanceof Error ? skillToolError.message : String(skillToolError))
          }
          // P1 修复（D36）：非注入路径也需注册 SkillInstallTool
          try {
            const { SkillRegistryImpl } = await import('../skills/skill-registry.js')
            if (this.skillRegistry instanceof SkillRegistryImpl) {
              this.toolRegistry.registerSkillInstallTool(this.skillRegistry as SkillRegistryImpl)
            }
          } catch (skillInstallError) {
            logger.warn('MCP 分支 SkillInstallTool 注册失败:', skillInstallError instanceof Error ? skillInstallError.message : String(skillInstallError))
          }
        }
        const mcpManager = this._injectedMCPClientManager ?? new MCPClientManager({
          servers: this.config.mcpServers ?? [],
        })
        const toolDiscovery = new MCPToolDiscovery(mcpManager, this.toolRegistry)
        const mcpServers = this.config.mcpServers ?? []
        this.mcpIntegration = new SkillMCPIntegration(
          mcpManager,
          this.toolRegistry,
          toolDiscovery,
          { servers: mcpServers },
        )
        await this.mcpIntegration.initialize()
      } catch (error) {
        logger.warn('MCP 集成初始化失败，降级为 V1 模式:', error instanceof Error ? error.message : String(error))
        this.mcpIntegration = null
        if (!this._injectedMCPClientManager) {
          this.toolRegistry = null
        }
      }
    }

    // ─── 注册 AgentTool（通用子 Agent） ───────────────────
    // AgentTool 需要 toolRegistry，确保它存在
    if (!this.toolRegistry) {
      this.toolRegistry = new ToolRegistry()
      this.toolRegistry.registerDefaults()
      // 非注入路径：registerDefaults 不包含 SkillTool，需要显式注册
      try {
        const skillsDir = this.config.skillsDir ?? path.resolve(this.config.workingDirectory, 'skills')
        this.toolRegistry.registerSkillTool(this.skillRegistry, skillsDir)
      } catch (skillToolError) {
        logger.warn('AgentTool 分支 SkillTool 注册失败:', skillToolError instanceof Error ? skillToolError.message : String(skillToolError))
      }
      // P1 修复（D36）：非注入路径也需注册 SkillInstallTool
      try {
        const { SkillRegistryImpl } = await import('../skills/skill-registry.js')
        if (this.skillRegistry instanceof SkillRegistryImpl) {
          this.toolRegistry.registerSkillInstallTool(this.skillRegistry as SkillRegistryImpl)
        }
      } catch (skillInstallError) {
        logger.warn('AgentTool 分支 SkillInstallTool 注册失败:', skillInstallError instanceof Error ? skillInstallError.message : String(skillInstallError))
      }
    }
    try {
      if (!this.llmClient) {
        throw new Error('LLM 客户端不可用，无法注册 AgentTool')
      }
      // 创建共享的 AgentDefinitionRegistry，供 AgentTool 和 DynamicAgentManager 使用
      const agentDefRegistry = new AgentDefinitionRegistry()
      agentDefRegistry.registerBuiltinDefinitions()
      const agentTool = new AgentTool({
        systemPrompt: this.currentSystemPrompt,
        toolRegistry: this.toolRegistry,
        llmClient: this.llmClient,
        agentDefinitionRegistry: agentDefRegistry,

        workingDirectory: this.config.workingDirectory,
        modelConfig: this.config.modelConfig,
        provider: this.config.provider,
        apiKey: this.config.apiKey,
        baseURL: this.config.baseURL,
        stream: this.config.stream,
      })
      this.toolRegistry.register(agentTool)

      // ─── 初始化 Dynamic Agent Manager ──────────────
      try {
        const { getConfig: getCfg } = await import('../config/loader.js')
        const dynamicCfg = getCfg().dynamicAgent
        const agentsDir = path.resolve(this.config.workingDirectory, 'skills', 'dynamic-agent', 'agents')
        const metaFilePath = path.resolve(this.config.workingDirectory, 'skills', 'dynamic-agent', 'meta.json')
        const { DynamicAgentManager } = await import('../skills/dynamic-agent-manager.js')
        const dynamicManager = new DynamicAgentManager(agentDefRegistry, {
          sourceUrl: dynamicCfg.sourceUrl,
          agentsDir,
          metaFilePath,
          updateCheckInterval: dynamicCfg.updateCheckInterval,
        })
        // 异步初始化，不阻塞 Agent Loop
        dynamicManager.initialize().catch((err) => {
          logger.warn('Dynamic Agent Manager 初始化失败:', err instanceof Error ? err.message : String(err))
        })
      } catch (error) {
        logger.warn('Dynamic Agent Manager 加载失败:', error instanceof Error ? error.message : String(error))
      }
    } catch (error) {
      // AgentTool 注册失败（可能已注册），不阻塞
      logger.warn('AgentTool 注册失败:', error instanceof Error ? error.message : String(error))
    }

    // ─── 注册 LspQueryTool（LSP 查询工具） ──────────────────
    try {
      const mcpManager = this.mcpIntegration?.getMCPClientManager()
      this.toolRegistry.registerLspQueryTool(mcpManager ?? null)
    } catch (error) {
      logger.warn('LspQueryTool 注册失败:', error instanceof Error ? error.message : String(error))
    }


    // ─── 注册 PlanModeTool（计划模式切换） ──────────────────
    try {
      const { PlanModeTool } = await import('../tools/plan-mode.js')
      const planModeTool = new PlanModeTool(
        (mode: boolean) => { this.config.planMode = mode },
        () => this.config.planMode ?? false,
      )
      this.toolRegistry.register(planModeTool)
    } catch (error) {
      logger.warn('PlanModeTool 注册失败:', error instanceof Error ? error.message : String(error))
    }

    // 初始化 Hooks 集成
    if (this.config.hooksConfigPath) {
      try {
        const hookRegistry = new HookRegistry()
        // 传入 userSettingsService 以检查 importClaude 开关
        if (this.userSettingsService) {
          hookRegistry.setUserSettingsService(this.userSettingsService)
        }
        await hookRegistry.loadFromFile(this.config.hooksConfigPath)
        const hookExecutor = new HookExecutor(hookRegistry)
        // 传入 userSettingsService 以检查 hooks.enabled 开关
        if (this.userSettingsService) {
          hookExecutor.setUserSettingsService(this.userSettingsService)
        }
        this.hooksIntegration = new SkillHooksIntegration(hookExecutor, hookRegistry)
      } catch (error) {
        // Hooks 初始化失败，降级为 V1 模式
        logger.warn('Hooks 集成初始化失败，降级为 V1 模式:', error instanceof Error ? error.message : String(error))
        this.hooksIntegration = null
      }
    }

    // 初始化 Rules 集成
    if (this.config.enableRules !== false) {
      try {
        this.rulesLoader = new RulesLoader({
          workingDirectory: this.config.workingDirectory,
        })
        this.rulesIntegration = new SkillRulesIntegration()
      } catch (error) {
        // Rules 初始化失败，降级为 V1 模式
        logger.warn('Rules 集成初始化失败，降级为 V1 模式:', error instanceof Error ? error.message : String(error))
        this.rulesLoader = null
        this.rulesIntegration = null
      }
    }

    // 初始化 Context 注入器
    if (this.config.enableClaudeMd !== false) {
      try {
        this.contextInjector = new ContextInjector()
        // 传入 userSettingsService 以检查 include*Md 开关
        if (this.userSettingsService) {
          this.contextInjector.setUserSettingsService(this.userSettingsService)
        }
      } catch (error) {
        // Context 注入器初始化失败，降级为 V1 模式
        logger.warn('Context 注入器初始化失败，降级为 V1 模式:', error instanceof Error ? error.message : String(error))
        this.contextInjector = null
      }
    }

    // ─── 初始化项目画像组件 ────────────────────────────
    if (this.config.enableClaudeMd !== false) {
      try {
        const { getConfig } = await import('../config/loader.js')
        const profileConfig = getConfig().projectProfile
        if (profileConfig.enabled) {
          this.roundCounter = new ConversationRoundCounter({
            projectRoot: this.config.workingDirectory,
            incrementalInterval: profileConfig.incrementalUpdateInterval,
            fullInterval: profileConfig.fullUpdateInterval,
          })
          this.profileUpdater = new ProjectProfileUpdater(
            this.config.workingDirectory,
            this.llmClient,
            {
              filename: profileConfig.filename,
              profileModel: profileConfig.profileModel || undefined,
              profileProvider: profileConfig.profileProvider || undefined,
            },
          )

          // 自动同步：确保每个会话开始时画像与代码库一致
          this.profileUpdater.syncFromCodebase().catch((error) => {
            logger.warn('项目画像自动同步失败:', error instanceof Error ? error.message : String(error))
          })
        }
      } catch (error) {
        logger.warn('项目画像组件初始化失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // 初始化 Fork Agent 管理器
    if (this.config.checkpointConfig) {
      try {
        this.forkManager = new ForkAgentManager({
          checkpointConfig: this.config.checkpointConfig,
        })
        // 注入 WebSocket 广播回调到 ForkAgentManager，推送 checkpoint/fork 状态事件
        if (this.wsBroadcast) {
          this.forkManager.setWsBroadcast(this.wsBroadcast)
        }
      } catch (error) {
        // Fork 初始化失败，降级为 V1 模式
        logger.warn('Fork Agent 管理器初始化失败，降级为 V1 模式:', error instanceof Error ? error.message : String(error))
        this.forkManager = null
      }
    }

    // ─── 注册 TaskOutputTool（后台任务输出查询） ────────────
    if (this.forkManager) {
      try {
        this.toolRegistry.registerTaskOutputTool(this.forkManager)
      } catch (error) {
        logger.warn('TaskOutputTool 注册失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // ─── 注册 SkillTool（技能按需加载） ──────────────────────
    try {
      const skillsDir = this.config.skillsDir ?? path.resolve(this.config.workingDirectory, 'skills')
      this.toolRegistry.registerSkillTool(this.skillRegistry, skillsDir)
    } catch (error) {
      logger.warn('SkillTool 注册失败:', error instanceof Error ? error.message : String(error))
    }

    // ─── 注册 SkillInstallTool（技能安装，仅 SkillRegistryImpl 支持） ──
    try {
      const { SkillRegistryImpl } = await import('../skills/skill-registry.js')
      if (this.skillRegistry instanceof SkillRegistryImpl) {
        this.toolRegistry.registerSkillInstallTool(this.skillRegistry)
      }
    } catch (error) {
      logger.warn('SkillInstallTool 注册失败:', error instanceof Error ? error.message : String(error))
    }

    this.v2Initialized = true
  }

  /**
   * 清理 V2 集成组件资源
   *
   * Agent Loop 结束后清理 MCP 连接和 Fork 资源。
   */
  private async cleanupV2Components(): Promise<void> {
    // 关闭 MCP 集成
    if (this.mcpIntegration) {
      try {
        await this.mcpIntegration.close()
      } catch (error) {
        logger.warn('MCP 集成关闭失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // 清理 ConfirmManager 的 pending 请求
    if (this.confirmManager) {
      try {
        this.confirmManager.cleanup()
      } catch (error) {
        logger.warn('ConfirmManager 清理失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // 清理 MessageBus
    if (this.messageBus) {
      try {
        this.messageBus.cleanup()
      } catch (error) {
        logger.warn('MessageBus 清理失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // 刷新 ExecutionLogger 持久化缓冲区
    try {
      await this.logger.flush()
    } catch (error) {
      logger.warn('ExecutionLogger flush 失败:', error instanceof Error ? error.message : String(error))
    }

    // 推模式：cleanup 时推送执行事件给 EvolutionService
    if (this.config.onLogsAvailable && this.logger.count > 0) {
      try {
        this.config.onLogsAvailable(this.logger.getEvents())
      } catch (error) {
        logger.warn('onLogsAvailable 回调失败:', error instanceof Error ? error.message : String(error))
      }
    }

    // Fork Manager 无需显式清理，子 Session 会自动超时清理
    this.v2Initialized = false
  }

  /**
   * 获取最后一条用户消息
   *
   * 用于 ContextInjector 判断是否加载 DESIGN.md。
   *
   * 注意：非 private 以便同文件的 PipelineStrategy 策略类访问。
   * 委托给 tool-executor 模块的 getLastUserMessage。
   */
  getLastUserMessage(): string | undefined {
    return getLastUserMessage(this.messages)
  }

  /**
   * 获取当前会话的执行事件（用于进化反馈）
   *
   * 返回 ExecutionLogger 中所有已记录的事件，供 EvolutionService
   * 在进化时收集真实的执行数据。
   */
  getExecutionEvents(): import('../types/context.js').ExecutionEvent[] {
    return this.logger.getEvents()
  }

  /**
   * 判断工具执行结果是否需要验证
   *
   * 委托给 tool-executor 模块的 shouldVerify。
   *
   * 注意：非 private 以便同文件的 PipelineStrategy 策略类访问。
   */
  shouldVerify(toolResult: SkillResult): boolean {
    return shouldVerify(toolResult)
  }

  /**
   * 从工具执行结果中提取变更文件列表
   *
   * 委托给 tool-executor 模块的 getChangedFiles。
   *
   * 注意：非 private 以便同文件的 PipelineStrategy 策略类访问。
   */
  getChangedFiles(toolResult: SkillResult): string[] {
    return getChangedFiles(toolResult)
  }

  /**
   * 获取当前 Agent Loop 状态
   *
   * 构建 AgentLoopState 快照，供 ForkAgentManager 使用。
   */
  private getCurrentState(): import('../fork/types.js').AgentLoopState {
    // 从 Permission Skill 获取权限列表（简化实现）
    const allowList: string[] = []
    const denyList: string[] = [...this.settingsDenySet]
    const confirmList: string[] = []

    return {
      systemPrompt: this.currentSystemPrompt,
      availableTools: this.getAvailableTools(),
      allowList,
      denyList,
      confirmList,
      messages: this.messages,
      modelConfig: {
        provider: this.config.provider ?? 'anthropic',
        model: this.config.modelConfig.model,
      },
      sessionId: this.sessionId,
      workingDirectory: this.config.workingDirectory,
      tokenUsage: {
        totalTokens: this.tokenUsage.totalTokens,
      },
      llmClient: this.llmClient,
    }
  }
}
