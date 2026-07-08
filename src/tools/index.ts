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
} from './types'

// ─── Todo 存储 ────────────────────────────────────────────

export { TodoStore } from './todo-store'
export type { TodoItem, TodoStatus, TodoPriority } from './todo-store'

// ─── 工具执行器 ───────────────────────────────────────────

export { BashTool } from './bash'
export { ReadTool } from './read'
export { WriteTool } from './write'
export { EditTool } from './edit'
export type { EditOperation } from './edit'
export { GlobTool } from './glob'
export { GrepTool } from './grep'
export { TodoTool } from './todo'
export { WebFetchTool } from './web-fetch'
export { WebSearchTool } from './web-search'
export type { SearchBackend, SearchResult } from './web-search'
export { DuckDuckGoSearchBackend } from './duckduckgo-search-backend'

export { AgentTool } from './agent-tool'
export type { AgentToolDeps } from './agent-tool'
export { ActorRegistry } from './actor-registry'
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
} from './actor-registry'
export { LspQueryTool } from './lsp-query'
export type { LspQueryInput } from './lsp-query'
export { PlanModeTool } from './plan-mode'
export type { PlanModeInput } from './plan-mode'
export { HistoryQueryTool } from './history-query'
export type { HistoryQueryInput } from './history-query'

export { SkillTool } from './skill-tool'
export { SkillInstallTool } from './skill-install'

// ─── 会话全文搜索 ──────────────────────────────────────────

export { SessionSearchTool } from './session-search-tool'

// ─── A14: Agent 定义系统 ──────────────────────────────────

export { AgentDefinitionRegistry } from './agent-definition'
export type {
  AgentDefinition,
  AgentPermissionMode,
  AgentIsolation,
  AgentEffort,
} from './agent-definition'
export {
  GENERAL_PURPOSE_AGENT,
  EXPLORE_AGENT,
  PLAN_AGENT,
  VERIFY_AGENT,
  BUILTIN_AGENT_DEFINITIONS,
} from './agent-definition'

// ─── S11: 内置 Agent 类型 ─────────────────────────────────

export { BUILTIN_GENERAL_PURPOSE, BUILTIN_EXPLORE, BUILTIN_PLAN, BUILTIN_VERIFY, BUILTIN_AGENT_CONFIGS, getBuiltInAgentConfig, getBuiltInAgentPrompt } from './built-in-agents'
export type { BuiltInAgentConfig } from './built-in-agents'

// ─── S11: Agent 目录加载 ──────────────────────────────────

export { AgentDirectoryLoader, loadAgentsFromDirectory, AGENT_DIRECTORY } from './agent-directory-loader'

// ─── S6: Team 系统 ────────────────────────────────────────

export { TeamRegistry } from './team-registry'
export type {
  TeamType,
  TeamMember,
  TeamTask,
  TeamMemberRole,
  TeamTaskStatus,
  TeamCreateOptions,
  TeamQueryOptions,
} from './team-types'

// ─── S8+A11: 结构化协议 ──────────────────────────────────

export { ActorInbox } from './actor-inbox'
export type {
  InboxMessage,
  InboxMessageType,
  TaskNotificationPayload,
  ShutdownRequestPayload,
  ShutdownResponsePayload,
  PlanApprovalPayload,
  AgentMessage,
} from './actor-inbox'
export {
  formatTaskNotificationXml,
  extractStructuredContent,
  parseTaskNotificationXml,
} from './actor-inbox'

// ─── A11: ActorOutcome ────────────────────────────────────

export type {
  ActorCompletionStatus,
  ActorOutcome,
  ActorStructuredOutput,
} from './actor-outcome'

// ─── 子 Agent 执行器 ──────────────────────────────────────

export { SubAgentRunner } from './sub-agent-runner'
export type { SubAgentConfig, SubAgentResult } from './sub-agent-runner'

// ─── 后台任务工具 ─────────────────────────────────────────

export { TaskOutputTool } from './task-output'

// ─── Agent 恢复机制 ──────────────────────────────────────

export { AgentResume } from './agent-resume'
export type { AgentResumeResult, AgentResumeConfig } from './agent-resume'

// ─── 工具注册表 ───────────────────────────────────────────

export { ToolRegistry } from './registry'

// ─── 定时调度器 ───────────────────────────────────────────

export { CronScheduler, parseCronExpression, getNextRunTime } from './cron-scheduler'
export type {
  CronTask,
  CronMode,
  CronTaskStatus,
  CronExecutionResult,
  ParsedCronExpression,
  CronSchedulerConfig,
  CronTaskStore,
} from './cron-types'
