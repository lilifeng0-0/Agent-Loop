/**
 * Engine 模块导出
 *
 * @module engine
 */

export { SkillLoader } from './skill-loader'
export { ExecutionLogger } from './execution-logger'
export type { ExecutionLoggerConfig } from './execution-logger'

export { AgentLoop } from './agent-loop'
export type { AgentLoopConfig, AgentLoopResult } from './agent-loop'

// Skill Compose 协议
export { SkillComposer } from './skill-compose'
export { SkillComposeExecutor } from './skill-compose'
export type {
  ComposeStepType,
  ErrorStrategy,
  SequentialStep,
  ParallelStep,
  ConditionalStep,
  PipelineStep,
  SubCanvasStep,
  SubCanvasDefinition,
  InputMapping,
  OutputMapping,
  ComposeStep,
  SkillComposeConfig,
  StepResult,
  ComposeResult,
  ComposeTemplates,
} from './skill-compose'

// 确认管理器
export { ConfirmManager } from './confirm-manager'

// MessageBus
export { MessageBus } from './message-bus'
export type { BusMessage, MessageHandler } from './message-bus'

// LLM 模块
export type {
  LLMProvider,
  LLMCallConfig,
  LLMCallResult,
  LLMStreamEvent,
  LLMClient,
} from './llm/types'
export { AnthropicClient } from './llm/anthropic-client'
export { OpenAIClient } from './llm/openai-client'
export { createLLMClient } from './llm/client-factory'

// Session Resume + Agent Transcript
export { SessionResume, AgentTranscript } from './session-resume'
export type {
  ActorSnapshot,
  RebuildConfig,
  RebuildResult,
  BoundaryResult,
  TranscriptEntry,
  AgentStateSnapshot,
} from './session-resume'