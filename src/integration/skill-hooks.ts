/**
 * Skill 与 Hooks 集成
 *
 * 在 Agent Loop 的关键生命周期点集成 Hooks 执行，
 * 并实现安全不变式：Hook 决策与 Permission Skill 决策的合并。
 *
 * 安全不变式优先级（从高到低）：
 * 1. settings.json deny — 最高优先级，不可绕过
 * 2. Permission deny — 优先于 Hook allow
 * 3. Hook deny — 优先于 Permission allow
 * 4. Hook allow + Permission allow → 最终 allow
 * 5. 任一方 confirm/modify → 最终 confirm
 * 6. 默认拒绝
 *
 * 生命周期集成点：
 * - SessionStart：Agent Loop 首次迭代前
 * - PreToolUse：Tool Execution Skill 执行工具前
 * - PostToolUse：Tool Execution Skill 完成工具执行后
 * - SessionEnd：Agent Loop 正常结束后
 *
 * @module integration/skill-hooks
 */

import type {
  HookEvent,
  HookDecision,
  HookExecutionContext,
  MergedDecision,
  PermissionDecision,
} from '../hooks/types.js'

import type { HookExecutor } from '../hooks/executor.js'
import { mergeDecisionsWithPermission } from '../hooks/executor.js'
import type { HookRegistry } from '../hooks/registry.js'

// ─── 类型定义 ─────────────────────────────────────────────────

/**
 * Hook 执行结果
 *
 * 包含 Hook 执行后的合并决策和执行上下文。
 */
export interface HookIntegrationResult {
  /** 合并后的最终决策 */
  decision: MergedDecision
  /** Hook 执行上下文 */
  context: HookExecutionContext
}

/**
 * createContext 方法的参数
 */
export interface HookContextParams {
  /** 触发事件 */
  event: HookEvent
  /** 工具名称（PreToolUse/PostToolUse 事件） */
  toolName?: string
  /** 工具输入参数（PreToolUse/PostToolUse 事件） */
  toolInput?: Record<string, unknown>
  /** 工具执行结果（PostToolUse 事件） */
  toolResult?: string
  /** 用户消息（UserPromptSubmit 事件） */
  userMessage?: string
  /** Agent 响应（AgentResponseComplete 事件） */
  agentResponse?: string
  /** 错误信息（ErrorOccurred 事件） */
  error?: string
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
}

// ─── SkillHooksIntegration ────────────────────────────────────

/**
 * Skill 与 Hooks 集成类
 *
 * 在 Agent Loop 的关键生命周期点集成 Hooks 执行，
 * 并实现安全不变式，确保 Hook allow 不能绕过 settings.json 的 deny 规则。
 */
export class SkillHooksIntegration {
  /** Hook 执行引擎 */
  private readonly hookExecutor: HookExecutor
  /** Hook 注册表 */
  private readonly hookRegistry: HookRegistry

  constructor(hookExecutor: HookExecutor, hookRegistry: HookRegistry) {
    this.hookExecutor = hookExecutor
    this.hookRegistry = hookRegistry
  }

  /**
   * 执行指定事件的 Hooks
   *
   * 根据事件类型获取匹配的 Hook 列表，依次执行，
   * 返回合并后的 Hook 决策。
   *
   * @param event - 生命周期事件
   * @param context - 部分执行上下文（会补全为完整的 HookExecutionContext）
   * @returns 合并后的 Hook 决策
   */
  async executeHooks(
    event: HookEvent,
    context: Partial<HookExecutionContext>,
  ): Promise<HookDecision> {
    // 补全执行上下文
    const fullContext: HookExecutionContext = {
      event,
      toolName: context.toolName,
      toolInput: context.toolInput,
      toolResult: context.toolResult,
      userMessage: context.userMessage,
      agentResponse: context.agentResponse,
      error: context.error,
      sessionId: context.sessionId ?? '',
      workingDirectory: context.workingDirectory ?? '',
    }

    return this.hookExecutor.executeHooks(event, fullContext)
  }

  /**
   * 合并 Hook 决策与 Permission Skill 决策（安全不变式）
   *
   * P2-13 修复：委托给共享函数 mergeDecisionsWithPermission，
   * 避免与 HookExecutor.mergeDecisions 逻辑重复。
   */
  mergeDecisions(
    hookDecision: HookDecision,
    permissionDecision: PermissionDecision,
    settingsDeny: Set<string>,
    toolName: string,
  ): MergedDecision {
    return mergeDecisionsWithPermission(hookDecision, permissionDecision, settingsDeny, toolName)
  }

  /**
   * 创建 HookExecutionContext
   *
   * 根据参数构建完整的 Hook 执行上下文，
   * 供 Agent Loop 在各生命周期点调用。
   *
   * @param params - 上下文参数
   * @returns 完整的 Hook 执行上下文
   */
  createContext(params: HookContextParams): HookExecutionContext {
    return {
      event: params.event,
      toolName: params.toolName,
      toolInput: params.toolInput,
      toolResult: params.toolResult,
      userMessage: params.userMessage,
      agentResponse: params.agentResponse,
      error: params.error,
      sessionId: params.sessionId,
      workingDirectory: params.workingDirectory,
    }
  }

  /**
   * 获取 Hook 注册表
   *
   * 供外部模块查询已注册的 Hook 配置。
   */
  getRegistry(): HookRegistry {
    return this.hookRegistry
  }

  /**
   * 获取 Hook 执行引擎
   *
   * 供外部模块访问执行日志等。
   */
  getExecutor(): HookExecutor {
    return this.hookExecutor
  }
}