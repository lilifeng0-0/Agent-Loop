/**
 * skill-canvas — 画布工作流 + Skill 离线进化系统
 *
 * 核心思路：
 * - Agent Loop 执行任务时，6 个策略节点由 Skill 实现
 * - 流式管道（SSE解析→内容块累积→yield→渲染）保持直连，不经过工作流
 * - Skill 在每轮 Agent Loop 迭代顶部加载，任务后根据反馈离线进化
 * - Skill 存储为结构化 markdown 文件，采用 Progressive Disclosure 组织
 *
 * @module skill-canvas
 */

// ─── 核心类型 ───────────────────────────────────────────────

export type {
  SkillId,
  StrategySkill,
  SkillRegistry,
} from './types/skill'

export type {
  SkillContext,
  SkillResult,
  TokenUsage,
  ModelConfig,
  SkillError,

  ExecutionEvent,
} from './types/context'

export type {
  FeedbackSignal,
  FeedbackContext,
  FeedbackType,

} from './types/feedback'

export type {
  AttributionResult,
  EvidenceType,
  AttributionEvidence,

} from './types/attribution'

export type {
  Diagnosis,
  DiagnosisCategory,
  FailureLog,

} from './types/diagnosis'

export type {
  SkillPatch,
  PatchType,
  PatchChange,
  PatchValidation,
  PatchValidationDetails,
  ReplayResult,

} from './types/patch'

export type {
  SkillVersion,
  EvolutionTrigger,
  SkillMetrics,
  DecisionHistory,
  DecisionEntry,

} from './types/version'

export type {
  MessageRole,
  Message,
  MessageContent,
  TextContent,
  ToolUseContent,
  ToolResultContent,
  ThinkingContent,
  ToolDefinition,
} from './types/message'

// ─── Skill 实现 ─────────────────────────────────────────────

export { CompressionSkill } from './skills/compression'
export { ErrorRecoverySkill } from './skills/error-recovery'
export type { RecoveryStrategy } from './skills/error-recovery'
export { ToolExecutionSkill } from './skills/tool-execution'
export { SystemPromptSkill } from './skills/system-prompt'
export { PermissionSkill } from './skills/permission'
export { MessagePostprocessSkill } from './skills/message-postprocess'

// Workflow Skill 扩展类型
export { WorkflowSkillInstance } from './skills/workflow-skill'
export type {
  WorkflowStepType,
  WorkflowState,
  WorkflowStepContext,
  SkillWorkflowStep,
  ConditionWorkflowStep,
  LoopWorkflowStep,
  SubWorkflowStep,
  ComposeWorkflowStep,
  TransformWorkflowStep,
  WorkflowStep,
  WorkflowConfig,
  WorkflowStepRecord,
  WorkflowResult,
} from './skills/workflow-skill'

// ─── 引擎模块 ─────────────────────────────────────────────

export { SkillLoader } from './engine/skill-loader'
export { ExecutionLogger } from './engine/execution-logger'
export type { ExecutionLoggerConfig } from './engine/execution-logger'

export { AgentLoop } from './engine/agent-loop'
export type { AgentLoopConfig, AgentLoopResult } from './engine/agent-loop'

// Skill Compose 协议
export { SkillComposer } from './engine/skill-compose'
export { SkillComposeExecutor } from './engine/skill-compose'
export type {
  ComposeStepType,
  ErrorStrategy,
  SequentialStep,
  ParallelStep,
  ConditionalStep,
  PipelineStep,
  ComposeStep,
  SkillComposeConfig,
  StepResult,
  ComposeResult,
} from './engine/skill-compose'

// 确认管理器
export { ConfirmManager } from './engine/confirm-manager'

// MessageBus
export { MessageBus } from './engine/message-bus'
export type { BusMessage, MessageHandler } from './engine/message-bus'

// LLM 客户端模块
export type {
  LLMProvider,
  LLMCallConfig,
  LLMCallResult,
  LLMStreamEvent,
  LLMClient,
} from './engine/llm/types'
export { AnthropicClient } from './engine/llm/anthropic-client'
export { OpenAIClient } from './engine/llm/openai-client'
export { createLLMClient } from './engine/llm/client-factory'

// ─── 进化引擎 ─────────────────────────────────────────────

// 反馈收集
export { FeedbackCollector } from './evolution/feedback/feedback-collector'
export {
  detectRepeatQuestion,
  detectRepeatedEdit,
  detectToolRejected,
  detectExcessiveRetries,
  detectContextLost,
  detectUserInterrupted,
  detectDoomLoop,
  detectPositiveSignals,
} from './evolution/feedback/implicit-collector'

// 归因分类
export { AttributionClassifier } from './evolution/attribution/classifier'
export { LLMAttributionClassifier } from './evolution/attribution/llm-classifier'
export type { LLMClassifierConfig } from './evolution/attribution/llm-classifier'

// 失败诊断
export { FailureDiagnostician } from './evolution/diagnosis/diagnostician'
export { LLMFailureDiagnostician } from './evolution/diagnosis/llm-diagnostician'
export type { LLMDiagnosticianConfig } from './evolution/diagnosis/llm-diagnostician'

// Patch 生成
export { PatchGenerator } from './evolution/patch/generator'
export { RejectedEditBuffer } from './evolution/patch/rejected-buffer'
export { LLMPatchGenerator } from './evolution/patch/llm-generator'
export type { LLMPatchGeneratorConfig } from './evolution/patch/llm-generator'

// 版本管理
export { VersionManager } from './evolution/version/manager'

// 进化引擎编排器
export { EvolutionOrchestrator } from './evolution/evolution-orchestrator'
export type { EvolutionOrchestratorConfig, EvolutionMode, EvolutionResult } from './evolution/evolution-orchestrator'

// Dream / Distill
export { DreamAgent } from './evolution/dream/dream-agent'
export type {
  DreamConfig,
  DreamResult,
  AutoTriggerGateResult,
  DreamPhase,
  DreamTask,
} from './evolution/dream/dream-agent'
export { DistillAgent } from './evolution/distill/distill-agent'
export type { DistillConfig, DistillResult, Pattern, PendingSkill } from './evolution/distill/distill-agent'

// WorkflowSchedule
export type { WorkflowScheduleConfig, WorkflowScheduleResult } from './evolution/evolution-orchestrator'

// ─── 存储层 ───────────────────────────────────────────────

export { SkillReader } from './storage/skill-reader'
export type { ParsedSkill, ParsedSubResource } from './storage/skill-reader'
export { SkillWriter } from './storage/skill-writer'
export { VersionStore } from './storage/version-store'

// ─── 工具执行器 ─────────────────────────────────────────────

export type {
  ToolExecutionResult,
  ToolExecutor,
  ToolExecutionContext,
} from './tools/types'

export { BashTool } from './tools/bash'
export { ReadTool } from './tools/read'
export { WriteTool } from './tools/write'
export { EditTool } from './tools/edit'
export type { EditOperation } from './tools/edit'
export { GlobTool } from './tools/glob'
export { GrepTool } from './tools/grep'
export { ToolRegistry } from './tools/registry'
export { TodoTool } from './tools/todo'
export { TodoStore } from './tools/todo-store'
export type { TodoItem, TodoStatus, TodoPriority } from './tools/todo-store'
export { AgentTool } from './tools/agent-tool'
export type { AgentToolDeps } from './tools/agent-tool'
export { ActorRegistry } from './tools/actor-registry'
export type {
  ActorState,
  ActorRecord,
  ActorSnapshot,
  ActorListOptions,
  Task,
  TaskStateBase,
  TaskProgress,
  TaskActivity,
  TaskSummary,
  TaskStateChangeCallback,
} from './tools/actor-registry'
export { SubAgentRunner } from './tools/sub-agent-runner'
export type { SubAgentConfig, SubAgentResult } from './tools/sub-agent-runner'
export { WebFetchTool } from './tools/web-fetch'
export { WebSearchTool } from './tools/web-search'
export type { SearchBackend, SearchResult } from './tools/web-search'

export { LspQueryTool } from './tools/lsp-query'
export type { LspQueryInput } from './tools/lsp-query'
export { PlanModeTool } from './tools/plan-mode'
export type { PlanModeInput } from './tools/plan-mode'
export { HistoryQueryTool } from './tools/history-query'
export type { HistoryQueryInput } from './tools/history-query'
export { TaskOutputTool } from './tools/task-output'
export { SessionSearchTool } from './tools/session-search-tool'

// ─── A14: Agent 定义系统 ──────────────────────────────────

export { AgentDefinitionRegistry } from './tools/agent-definition'
export type {
  AgentDefinition,
  AgentPermissionMode,
  AgentIsolation,
  AgentEffort,
} from './tools/agent-definition'
export {
  GENERAL_PURPOSE_AGENT,
  EXPLORE_AGENT,
  PLAN_AGENT,
  VERIFY_AGENT,
  BUILTIN_AGENT_DEFINITIONS,
} from './tools/agent-definition'

// ─── S11: 内置 Agent 类型 + 目录加载 ─────────────────────

export {
  BUILTIN_GENERAL_PURPOSE,
  BUILTIN_EXPLORE,
  BUILTIN_PLAN,
  BUILTIN_VERIFY,
  BUILTIN_AGENT_CONFIGS,
  getBuiltInAgentConfig,
  getBuiltInAgentPrompt,
} from './tools/built-in-agents'
export type { BuiltInAgentConfig } from './tools/built-in-agents'

export { AgentDirectoryLoader, loadAgentsFromDirectory } from './tools/agent-directory-loader'

// ─── S6: Team 系统 ────────────────────────────────────────

export { TeamRegistry } from './tools/team-registry'
export type {
  TeamType,
  TeamMember,
  TeamTask,
  TeamMemberRole,
  TeamTaskStatus,
  TeamCreateOptions,
  TeamQueryOptions,
} from './tools/team-types'

// ─── S8+A11: 结构化协议 ──────────────────────────────────

export { ActorInbox } from './tools/actor-inbox'
export type {
  InboxMessage,
  InboxMessageType,
  TaskNotificationPayload,
  ShutdownRequestPayload,
  ShutdownResponsePayload,
  PlanApprovalPayload,
  AgentMessage,
} from './tools/actor-inbox'
export {
  formatTaskNotificationXml,
  extractStructuredContent,
  parseTaskNotificationXml,
} from './tools/actor-inbox'

// ─── A11: ActorOutcome ────────────────────────────────────

export type {
  ActorCompletionStatus,
  ActorOutcome,
  ActorStructuredOutput,
} from './tools/actor-outcome'

// ─── 上下文注入 ─────────────────────────────────────────────

export { ContextInjector } from './context/injector'
export type { ContextInjectorConfig } from './context/injector'
export { ClaudeMdLoader } from './context/claude-md-loader'
export { DesignMdLoader } from './context/design-md-loader'
export { DevelopMdLoader } from './context/develop-md-loader'
export type { DevelopMdLoaderConfig } from './context/develop-md-loader'
export { MemoryReader } from './context/memory-reader'
export type { MemoryReaderConfig, MemoryReadResult } from './context/memory-reader'
export type { MemoryScope, MemoryFile } from './context/types'

// Agent 级记忆管理（A3）
export { AgentMemory } from './context/agent-memory'
export type {
  AgentMemoryScope,
  AgentMemoryEntry,
  AgentMemoryReadResult,
  AgentMemoryWriteOptions,
  AgentMemoryConfig,
} from './context/agent-memory'

// Agent 记忆快照同步（A3）
export { AgentMemorySnapshot } from './context/agent-memory-snapshot'
export type {
  SnapshotSyncState,
  SnapshotSyncResult,
  AgentMemorySnapshotConfig,
} from './context/agent-memory-snapshot'

// 记忆提取器（A4）
export { MemoryExtractor } from './context/extract-memories'
export type {
  MemoryExtractionResult,
  MemoryExtractionConfig,
  MemoryCursor,
} from './context/extract-memories'

// 会话级记忆持久化（A7）
export { SessionMemory } from './context/session-memory'
export type {
  SessionMemoryConfig,
  SessionMemoryState,
  SessionMemoryUpdateResult,
} from './context/session-memory'

// ─── Fork / Checkpoint 子系统 ───────────────────────────────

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
  // A8: Worktree 隔离
  ForkIsolationMode,
  WorktreeInfo,
  WorktreeCreateResult,
  WorktreeMergeResult,
} from './fork/types'

export { ForkContextBuilder } from './fork/context-builder'
export { SubSessionIsolator } from './fork/sub-session-isolator'
export { CheckpointWriterAgent } from './fork/checkpoint-writer'
export { ForkAgentManager } from './fork/agent-manager'

// ─── Session Resume / Agent Transcript（A12） ──────────────

export { SessionResume, AgentTranscript } from './engine/session-resume'
export type {
  ActorSnapshot as ResumeActorSnapshot,
  RebuildConfig,
  RebuildResult,
  BoundaryResult,
  TranscriptEntry,
  AgentStateSnapshot,
} from './engine/session-resume'

// Agent 恢复机制（A12）
export { AgentResume } from './tools/agent-resume'
export type { AgentResumeResult, AgentResumeConfig } from './tools/agent-resume'

// ─── A/B 测试框架 ───────────────────────────────────────────

// A/B 测试类型
export type {
  MetricType,
  MetricDirection,
  MetricMeta,
  TestTask,
  RunMode,
  ABTestConfig,
  TaskResult,
  VariantResult,
  StatisticalResult,
  TestRecommendation,
  ABTestResult,
  ValidationResult,
} from './ab-test/types'

export { DEFAULT_METRIC_META } from './ab-test/types'

// 统计分析
export {
  mean,
  variance,
  standardDeviation,
  standardError,
  welchTTest,
  cohensD,
  confidenceInterval,
  bonferroniCorrection,
  multiMetricTest,
  makeRecommendation,
  computeConfidence,
} from './ab-test/statistics'

// 测试运行器
export { ABTestRunner, DefaultSkillExecutor } from './ab-test/runner'
export type { SkillExecutor, SkillExecutionOutput } from './ab-test/runner'

// 进化验证器
export {
  EvolutionValidator,
  InMemoryHistoryProvider,
  DEFAULT_VALIDATOR_CONFIG,
} from './ab-test/evolution-validator'
export type {
  ExecutionHistoryEntry,
  HistoryProvider,
  EvolutionValidatorConfig,
} from './ab-test/evolution-validator'

// 报告生成器
export { ABTestReporter } from './ab-test/reporter'
export type { ReportFormat } from './ab-test/reporter'

// ─── MCP 集成 ─────────────────────────────────────────────

export { MCPClientManager } from './mcp/client-manager'
export { SkillMCPIntegration } from './integration/skill-mcp'

// ─── CLI 入口 ───────────────────────────────────────────────

// CLI 入口不作为库导出，直接通过 npx tsx src/cli.ts 运行

// ─── 端到端集成示例 ─────────────────────────────────────────

// 端到端演示不作为库导出，直接通过 npx tsx src/examples/e2e-demo.ts 运行
