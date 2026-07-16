/**
 * Fork 子系统模块导出
 *
 * 统一导出 Fork Agent / Checkpoint Writer 子系统的所有公共 API。
 *
 * @module fork
 */

// ─── 类型定义 ───────────────────────────────────────────────

export type {
  PermissionRuleSet,
  ModelIdentifier,
  CacheBreakpointConfig,
  ForkContext,
  CheckpointConfig,
  CheckpointArtifacts,
  CheckpointTriggerEvaluation,
  EarlyTriggerSignal,
  EarlyTriggerWeights,
  EarlyTriggerConfig,
  SubSessionInfo,
  ForkAgentManagerConfig,
  ForkStatusEvent,
  AgentLoopState,
  BackgroundTaskInfo,
} from './types.js'

// ─── 核心组件 ───────────────────────────────────────────────

export { ForkContextBuilder } from './context-builder.js'
export { SubSessionIsolator } from './sub-session-isolator.js'
export { CheckpointWriterAgent } from './checkpoint-writer.js'
export { ForkAgentManager } from './agent-manager.js'