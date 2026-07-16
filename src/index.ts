/**
 * evo-forge — 画布工作流 + Skill 离线进化系统
 *
 * 核心思路：
 * - Agent Loop 执行任务时，6 个策略节点由 Skill 实现
 * - 流式管道（SSE解析→内容块累积→yield→渲染）保持直连，不经过工作流
 * - Skill 在每轮 Agent Loop 迭代顶部加载，任务后根据反馈离线进化
 * - Skill 存储为结构化 markdown 文件，采用 Progressive Disclosure 组织
 *
 * @module evo-forge
 */

// ─── 核心类型 ───────────────────────────────────────────────

export type {
  SkillId,
  StrategySkill,
  SkillRegistry,
  TunableParameter,
  TunableSkill,
} from './types/skill.js'

export type {
  SkillContext,
  SkillResult,
  TokenUsage,
  ModelConfig,
  SkillError,

  ExecutionEvent,
} from './types/context.js'

export type {
  FeedbackSignal,
  FeedbackContext,
  FeedbackType,

} from './types/feedback.js'

export type {
  AttributionResult,
  EvidenceType,
  AttributionEvidence,

} from './types/attribution.js'

export type {
  Diagnosis,
  DiagnosisCategory,
  FailureLog,
  ConfigUpdateDiagnosis,
  ParameterTuningDiagnosis,

} from './types/diagnosis.js'

export type {
  SkillPatch,
  PatchType,
  PatchChange,
  ConfigPatchChange,
  ParameterTuningChange,
  PatchValidation,
  PatchValidationDetails,
  ReplayResult,

} from './types/patch.js'

export type {
  SkillVersion,
  EvolutionTrigger,
  SkillMetrics,
  DecisionHistory,
  DecisionEntry,

} from './types/version.js'

export type {
  ViewName,
  UpdateAssessmentLabel,
  UpdateAssessment,
  ViewEvaluation,
  EvolutionCostRecord,
  HarnessDiff,
  EvaluationPoint,
  CollapseReport,
  IntegrityReport,
  OverConstraintReport,
  EvolutionScheduleConfig,
  EvolutionAssessmentConfig,

} from './types/evaluation-point.js'

export type {
  MessageRole,
  Message,
  MessageContent,
  TextContent,
  ToolUseContent,
  ToolResultContent,
  ThinkingContent,
  ToolDefinition,
} from './types/message.js'

// ─── Skill 实现 ─────────────────────────────────────────────

export { CompressionSkill } from './skills/compression.js'
export { ErrorRecoverySkill } from './skills/error-recovery.js'
export type { RecoveryStrategy } from './skills/error-recovery.js'
export { ToolExecutionSkill } from './skills/tool-execution.js'
export { SystemPromptSkill } from './skills/system-prompt.js'
export { PermissionSkill } from './skills/permission.js'
export { MessagePostprocessSkill } from './skills/message-postprocess.js'

// Workflow Skill 扩展类型
export { WorkflowSkillInstance } from './skills/workflow-skill.js'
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
} from './skills/workflow-skill.js'

// ─── 引擎模块 ─────────────────────────────────────────────

export { SkillLoader } from './engine/skill-loader.js'
export { ExecutionLogger } from './engine/execution-logger.js'
export type { ExecutionLoggerConfig } from './engine/execution-logger.js'

export { AgentLoop } from './engine/agent-loop.js'
export type { AgentLoopConfig, AgentLoopResult } from './engine/agent-loop.js'

// Skill Compose 协议
export { SkillComposer } from './engine/skill-compose.js'
export { SkillComposeExecutor } from './engine/skill-compose.js'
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
} from './engine/skill-compose.js'

// 确认管理器
export { ConfirmManager } from './engine/confirm-manager.js'

// MessageBus
export { MessageBus } from './engine/message-bus.js'
export type { BusMessage, MessageHandler } from './engine/message-bus.js'

// LLM 客户端模块
export type {
  LLMProvider,
  LLMCallConfig,
  LLMCallResult,
  LLMStreamEvent,
  LLMClient,
} from './engine/llm/types.js'
export { AnthropicClient } from './engine/llm/anthropic-client.js'
export { OpenAIClient } from './engine/llm/openai-client.js'
export { createLLMClient } from './engine/llm/client-factory.js'

// ─── 进化引擎 ─────────────────────────────────────────────

// 反馈收集
export { FeedbackCollector } from './evolution/feedback/feedback-collector.js'
export {
  detectRepeatQuestion,
  detectRepeatedEdit,
  detectToolRejected,
  detectExcessiveRetries,
  detectContextLost,
  detectUserInterrupted,
  detectDoomLoop,
  detectPositiveSignals,
} from './evolution/feedback/implicit-collector.js'

// 归因分类
export { AttributionClassifier } from './evolution/attribution/classifier.js'
export { LLMAttributionClassifier } from './evolution/attribution/llm-classifier.js'
export type { LLMClassifierConfig } from './evolution/attribution/llm-classifier.js'

// 失败诊断
export { FailureDiagnostician } from './evolution/diagnosis/diagnostician.js'
export { LLMFailureDiagnostician } from './evolution/diagnosis/llm-diagnostician.js'
export type { LLMDiagnosticianConfig } from './evolution/diagnosis/llm-diagnostician.js'

// Patch 生成
export { PatchGenerator } from './evolution/patch/generator.js'
export { RejectedEditBuffer } from './evolution/patch/rejected-buffer.js'
export { LLMPatchGenerator } from './evolution/patch/llm-generator.js'
export type { LLMPatchGeneratorConfig } from './evolution/patch/llm-generator.js'

// 参数调优
export { ParameterTuner } from './evolution/patch/parameter-tuner.js'
export type { ParameterTuningResult } from './evolution/patch/parameter-tuner.js'

// 版本管理
export { VersionManager } from './evolution/version/manager.js'

// 进化引擎编排器
export { EvolutionOrchestrator } from './evolution/evolution-orchestrator.js'
export type { EvolutionOrchestratorConfig, EvolutionMode, EvolutionResult } from './evolution/evolution-orchestrator.js'

// Dream / Distill
export { DreamAgent } from './evolution/dream/dream-agent.js'
export type {
  DreamConfig,
  DreamResult,
  AutoTriggerGateResult,
  DreamPhase,
  DreamTask,
} from './evolution/dream/dream-agent.js'
export { DistillAgent } from './evolution/distill/distill-agent.js'
export type { DistillConfig, DistillResult, Pattern, PendingSkill } from './evolution/distill/distill-agent.js'

// WorkflowSchedule
export type { WorkflowScheduleConfig, WorkflowScheduleResult } from './evolution/evolution-orchestrator.js'

// ─── 存储层 ───────────────────────────────────────────────

export { SkillReader } from './storage/skill-reader.js'
export type { ParsedSkill, ParsedSubResource } from './storage/skill-reader.js'
export { SkillWriter } from './storage/skill-writer.js'
export { VersionStore } from './storage/version-store.js'

// ─── 工具执行器 ─────────────────────────────────────────────

export type {
  ToolExecutionResult,
  ToolExecutor,
  ToolExecutionContext,
} from './tools/types.js'

export { BashTool } from './tools/bash.js'
export { ReadTool } from './tools/read.js'
export { WriteTool } from './tools/write.js'
export { EditTool } from './tools/edit.js'
export type { EditOperation } from './tools/edit.js'
export { GlobTool } from './tools/glob.js'
export { GrepTool } from './tools/grep.js'
export { ToolRegistry } from './tools/registry.js'
export { TodoTool } from './tools/todo.js'
export { TodoStore } from './tools/todo-store.js'
export type { TodoItem, TodoStatus, TodoPriority } from './tools/todo-store.js'
export { AgentTool } from './tools/agent-tool.js'
export type { AgentToolDeps } from './tools/agent-tool.js'
export { ActorRegistry } from './tools/actor-registry.js'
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
} from './tools/actor-registry.js'
export { SubAgentRunner } from './tools/sub-agent-runner.js'
export type { SubAgentConfig, SubAgentResult } from './tools/sub-agent-runner.js'
export { WebFetchTool } from './tools/web-fetch.js'
export { WebSearchTool } from './tools/web-search.js'
export type { SearchBackend, SearchResult } from './tools/web-search.js'

export { LspQueryTool } from './tools/lsp-query.js'
export type { LspQueryInput } from './tools/lsp-query.js'
export { PlanModeTool } from './tools/plan-mode.js'
export type { PlanModeInput } from './tools/plan-mode.js'
export { HistoryQueryTool } from './tools/history-query.js'
export type { HistoryQueryInput } from './tools/history-query.js'
export { TaskOutputTool } from './tools/task-output.js'
export { SessionSearchTool } from './tools/session-search-tool.js'

// ─── A14: Agent 定义系统 ──────────────────────────────────

export { AgentDefinitionRegistry } from './tools/agent-definition.js'
export type {
  AgentDefinition,
  AgentPermissionMode,
  AgentIsolation,
  AgentEffort,
} from './tools/agent-definition.js'
export {
  GENERAL_PURPOSE_AGENT,
  EXPLORE_AGENT,
  PLAN_AGENT,
  VERIFY_AGENT,
  BUILTIN_AGENT_DEFINITIONS,
} from './tools/agent-definition.js'

// ─── S11: 内置 Agent 类型 + 目录加载 ─────────────────────

export {
  BUILTIN_GENERAL_PURPOSE,
  BUILTIN_EXPLORE,
  BUILTIN_PLAN,
  BUILTIN_VERIFY,
  BUILTIN_AGENT_CONFIGS,
  getBuiltInAgentConfig,
  getBuiltInAgentPrompt,
} from './tools/built-in-agents.js'
export type { BuiltInAgentConfig } from './tools/built-in-agents.js'

export { AgentDirectoryLoader, loadAgentsFromDirectory } from './tools/agent-directory-loader.js'

// ─── S6: Team 系统 ────────────────────────────────────────

export { TeamRegistry } from './tools/team-registry.js'
export type {
  TeamType,
  TeamMember,
  TeamTask,
  TeamMemberRole,
  TeamTaskStatus,
  TeamCreateOptions,
  TeamQueryOptions,
} from './tools/team-types.js'

// ─── S8+A11: 结构化协议 ──────────────────────────────────

export { ActorInbox } from './tools/actor-inbox.js'
export type {
  InboxMessage,
  InboxMessageType,
  TaskNotificationPayload,
  ShutdownRequestPayload,
  ShutdownResponsePayload,
  PlanApprovalPayload,
  AgentMessage,
} from './tools/actor-inbox.js'
export {
  formatTaskNotificationXml,
  extractStructuredContent,
  parseTaskNotificationXml,
} from './tools/actor-inbox.js'

// ─── A11: ActorOutcome ────────────────────────────────────

export type {
  ActorCompletionStatus,
  ActorOutcome,
  ActorStructuredOutput,
} from './tools/actor-outcome.js'

// ─── 上下文注入 ─────────────────────────────────────────────

export { ContextInjector } from './context/injector.js'
export type { ContextInjectorConfig } from './context/injector.js'
export { ClaudeMdLoader } from './context/claude-md-loader.js'
export { DesignMdLoader } from './context/design-md-loader.js'
export { DevelopMdLoader } from './context/develop-md-loader.js'
export type { DevelopMdLoaderConfig } from './context/develop-md-loader.js'
export { MemoryReader } from './context/memory-reader.js'
export type { MemoryReaderConfig, MemoryReadResult } from './context/memory-reader.js'
export type { MemoryScope, MemoryFile } from './context/types.js'

// Agent 级记忆管理（A3）
export { AgentMemory } from './context/agent-memory.js'
export type {
  AgentMemoryScope,
  AgentMemoryEntry,
  AgentMemoryReadResult,
  AgentMemoryWriteOptions,
  AgentMemoryConfig,
} from './context/agent-memory.js'

// Agent 记忆快照同步（A3）
export { AgentMemorySnapshot } from './context/agent-memory-snapshot.js'
export type {
  SnapshotSyncState,
  SnapshotSyncResult,
  AgentMemorySnapshotConfig,
} from './context/agent-memory-snapshot.js'

// 记忆提取器（A4）
export { MemoryExtractor } from './context/extract-memories.js'
export type {
  MemoryExtractionResult,
  MemoryExtractionConfig,
  MemoryCursor,
} from './context/extract-memories.js'

// 会话级记忆持久化（A7）
export { SessionMemory } from './context/session-memory.js'
export type {
  SessionMemoryConfig,
  SessionMemoryState,
  SessionMemoryUpdateResult,
} from './context/session-memory.js'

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
} from './fork/types.js'

export { ForkContextBuilder } from './fork/context-builder.js'
export { SubSessionIsolator } from './fork/sub-session-isolator.js'
export { CheckpointWriterAgent } from './fork/checkpoint-writer.js'
export { ForkAgentManager } from './fork/agent-manager.js'

// ─── Session Resume / Agent Transcript（A12） ──────────────

export { SessionResume, AgentTranscript } from './engine/session-resume.js'
export type {
  ActorSnapshot as ResumeActorSnapshot,
  RebuildConfig,
  RebuildResult,
  BoundaryResult,
  TranscriptEntry,
  AgentStateSnapshot,
} from './engine/session-resume.js'

// Agent 恢复机制（A12）
export { AgentResume } from './tools/agent-resume.js'
export type { AgentResumeResult, AgentResumeConfig } from './tools/agent-resume.js'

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
} from './ab-test/types.js'

export { DEFAULT_METRIC_META } from './ab-test/types.js'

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
} from './ab-test/statistics.js'

// 测试运行器
export { ABTestRunner, DefaultSkillExecutor } from './ab-test/runner.js'
export type { SkillExecutor, SkillExecutionOutput } from './ab-test/runner.js'

// 进化验证器
export {
  EvolutionValidator,
  InMemoryHistoryProvider,
  DEFAULT_VALIDATOR_CONFIG,
} from './ab-test/evolution-validator.js'
export type {
  ExecutionHistoryEntry,
  HistoryProvider,
  EvolutionValidatorConfig,
} from './ab-test/evolution-validator.js'

// 报告生成器
export { ABTestReporter } from './ab-test/reporter.js'
export type { ReportFormat } from './ab-test/reporter.js'

// ─── MCP 集成 ─────────────────────────────────────────────

export { MCPClientManager } from './mcp/client-manager.js'
export { SkillMCPIntegration } from './integration/skill-mcp.js'

// ─── CLI 入口 ───────────────────────────────────────────────

// CLI 入口不作为库导出，直接通过 npx tsx src/cli.ts 运行

// ─── 端到端集成示例 ─────────────────────────────────────────

// 端到端演示不作为库导出，直接通过 npx tsx src/examples/e2e-demo.ts 运行
