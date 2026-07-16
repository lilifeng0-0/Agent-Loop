/**
 * Engine 模块导出
 *
 * @module engine
 */

export { SkillLoader } from './skill-loader.js'
export { ExecutionLogger } from './execution-logger.js'
export type { ExecutionLoggerConfig } from './execution-logger.js'

export { AgentLoop } from './agent-loop.js'
export type { AgentLoopConfig, AgentLoopResult } from './agent-loop.js'

// Skill Compose 协议
export { SkillComposer } from './skill-compose.js'
export { SkillComposeExecutor } from './skill-compose.js'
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
} from './skill-compose.js'

// 确认管理器
export { ConfirmManager } from './confirm-manager.js'

// MessageBus
export { MessageBus } from './message-bus.js'
export type { BusMessage, MessageHandler } from './message-bus.js'

// LLM 模块
export type {
  LLMProvider,
  LLMCallConfig,
  LLMCallResult,
  LLMStreamEvent,
  LLMClient,
} from './llm/types.js'
export { AnthropicClient } from './llm/anthropic-client.js'
export { OpenAIClient } from './llm/openai-client.js'
export { createLLMClient } from './llm/client-factory.js'

// PromptComposer — Cache-First 提示词组装器
export { PromptComposer } from './prompt-composer.js'
export type { CacheMode, PromptComposerOptions, ComposeOptions } from './prompt-composer.js'

// Session Resume + Agent Transcript
export { SessionResume, AgentTranscript } from './session-resume.js'
export type {
  ActorSnapshot,
  RebuildConfig,
  RebuildResult,
  BoundaryResult,
  TranscriptEntry,
  AgentStateSnapshot,
} from './session-resume.js'