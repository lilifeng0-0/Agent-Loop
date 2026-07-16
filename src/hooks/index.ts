/**
 * Hooks 子系统模块导出
 *
 * 统一导出 Hooks 子系统的所有公共 API。
 *
 * @module hooks
 */

// ─── 类型定义 ───────────────────────────────────────────────

export type {
  HookEvent,
  HookType,
  HookExecutionMode,
  HookDecision,
  HookDecisionSimple,
  HookCommandConfig,
  HookPromptConfig,
  HookHttpConfig,
  HookAgentConfig,
  HookConfig,
  HookExecutionContext,
  HookResult,
  HookExecutionLog,
  HooksConfigFile,
  PermissionDecision,
  MergedDecision,
  HookExecutorConfig,
  ActorLifecycleContext,
  ActorReActConfig,
  PreCompactContext,
  PreCompactHookResult,
  PostCompactContext,
  PostCompactHookResult,
} from './types.js'

// ─── 核心组件 ───────────────────────────────────────────────

export { HookRegistry } from './registry.js'
export { HookExecutor } from './executor.js'

// ─── 执行器 ─────────────────────────────────────────────────

export { CommandHookExecutor } from './executors/command-hook.js'
export { PromptHookExecutor } from './executors/prompt-hook.js'
export { HttpHookExecutor } from './executors/http-hook.js'
export { AgentHookExecutor } from './executors/agent-hook.js'