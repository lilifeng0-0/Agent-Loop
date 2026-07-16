/**
 * 工具模块导出
 *
 * 统一导出所有工具相关的类型、执行器和注册表。
 *
 * @module tools
 */

// ─── 类型 ─────────────────────────────────────────────────

export type {
  ToolExecutionResult,
  ToolExecutor,
  ToolExecutionContext,
} from './types.js'

// ─── Todo 存储 ────────────────────────────────────────────

export { TodoStore } from './todo-store.js'
export type { TodoItem, TodoStatus, TodoPriority } from './todo-store.js'

// ─── 工具执行器 ───────────────────────────────────────────

export { BashTool } from './bash.js'
export { ReadTool } from './read.js'
export { WriteTool } from './write.js'
export { EditTool } from './edit.js'
export type { EditOperation } from './edit.js'
export { GlobTool } from './glob.js'
export { GrepTool } from './grep.js'
export { TodoTool } from './todo.js'
export { WebFetchTool } from './web-fetch.js'
export { WebSearchTool } from './web-search.js'
export type { SearchBackend, SearchResult } from './web-search.js'
export { DuckDuckGoSearchBackend } from './duckduckgo-search-backend.js'
export { ParallelSearchBackend } from './parallel-search-backend.js'
export type { SearchSourceAdapter, SearchOptions } from './parallel-search-backend.js'

export { AgentTool } from './agent-tool.js'
export type { AgentToolDeps } from './agent-tool.js'
export { ActorRegistry } from './actor-registry.js'
export type {
  ActorState,
  ActorRecord,
  ActorSnapshot,
  ActorListOptions,
  // A1/A10: Task 生命周期框架
  Task,
  TaskStateBase,
  TaskProgress,
  TaskActivity,
  TaskSummary,
  TaskStateChangeCallback,
} from './actor-registry.js'
export { LspQueryTool } from './lsp-query.js'
export type { LspQueryInput } from './lsp-query.js'
export { PlanModeTool } from './plan-mode.js'
export type { PlanModeInput } from './plan-mode.js'
export { HistoryQueryTool } from './history-query.js'
export type { HistoryQueryInput } from './history-query.js'

export { SkillTool } from './skill-tool.js'
export { SkillInstallTool } from './skill-install.js'

// ─── 会话全文搜索 ──────────────────────────────────────────

export { SessionSearchTool } from './session-search-tool.js'

// ─── A14: Agent 定义系统 ──────────────────────────────────

export { AgentDefinitionRegistry } from './agent-definition.js'
export type {
  AgentDefinition,
  AgentPermissionMode,
  AgentIsolation,
  AgentEffort,
} from './agent-definition.js'
export {
  GENERAL_PURPOSE_AGENT,
  EXPLORE_AGENT,
  PLAN_AGENT,
  VERIFY_AGENT,
  BUILTIN_AGENT_DEFINITIONS,
} from './agent-definition.js'

// ─── S11: 内置 Agent 类型 ─────────────────────────────────

export { BUILTIN_GENERAL_PURPOSE, BUILTIN_EXPLORE, BUILTIN_PLAN, BUILTIN_VERIFY, BUILTIN_AGENT_CONFIGS, getBuiltInAgentConfig, getBuiltInAgentPrompt } from './built-in-agents.js'
export type { BuiltInAgentConfig } from './built-in-agents.js'

// ─── S11: Agent 目录加载 ──────────────────────────────────

export { AgentDirectoryLoader, loadAgentsFromDirectory, AGENT_DIRECTORY } from './agent-directory-loader.js'

// ─── S6: Team 系统 ────────────────────────────────────────

export { TeamRegistry } from './team-registry.js'
export type {
  TeamType,
  TeamMember,
  TeamTask,
  TeamMemberRole,
  TeamTaskStatus,
  TeamCreateOptions,
  TeamQueryOptions,
} from './team-types.js'

// ─── S8+A11: 结构化协议 ──────────────────────────────────

export { ActorInbox } from './actor-inbox.js'
export type {
  InboxMessage,
  InboxMessageType,
  TaskNotificationPayload,
  ShutdownRequestPayload,
  ShutdownResponsePayload,
  PlanApprovalPayload,
  AgentMessage,
} from './actor-inbox.js'
export {
  formatTaskNotificationXml,
  extractStructuredContent,
  parseTaskNotificationXml,
} from './actor-inbox.js'

// ─── A11: ActorOutcome ────────────────────────────────────

export type {
  ActorCompletionStatus,
  ActorOutcome,
  ActorStructuredOutput,
} from './actor-outcome.js'

// ─── 子 Agent 执行器 ──────────────────────────────────────

export { SubAgentRunner } from './sub-agent-runner.js'
export type { SubAgentConfig, SubAgentResult } from './sub-agent-runner.js'

// ─── 后台任务工具 ─────────────────────────────────────────

export { TaskOutputTool } from './task-output.js'

// ─── Agent 恢复机制 ──────────────────────────────────────

export { AgentResume } from './agent-resume.js'
export type { AgentResumeResult, AgentResumeConfig } from './agent-resume.js'

// ─── 工具注册表 ───────────────────────────────────────────

export { ToolRegistry } from './registry.js'

// ─── 定时调度器 ───────────────────────────────────────────

export { CronScheduler, parseCronExpression, getNextRunTime } from './cron-scheduler.js'
export type {
  CronTask,
  CronMode,
  CronTaskStatus,
  CronExecutionResult,
  ParsedCronExpression,
  CronSchedulerConfig,
  CronTaskStore,
} from './cron-types.js'
