/**
 * 服务端统一类型定义
 *
 * 定义 WebSocket 消息格式、API 请求/响应类型，
 * 前后端共享的消息协议。
 *
 * @module server/types
 */

// ===== WebSocket 消息格式 =====

/** 统一 WebSocket 消息封装 */
export interface WsMessage<T = unknown> {
  /** 消息类型 */
  type: string
  /** 消息数据 */
  data: T
}

// ===== Chat 相关 =====

/** 用户发送消息请求 */
export interface ChatRequest {
  /** 用户消息内容 */
  content: string
  /** 会话 ID（可选，用于恢复上下文） */
  sessionId?: string
  /** 权限模式（可选，用户选择的权限级别） */
  permissionMode?: 'strict' | 'default' | 'auto' | 'bypassPermissions'
}

/** 流式响应数据 */
export interface ChatStreamData {
  /** 流式 token 文本 */
  token: string
  /** 会话 ID */
  sessionId: string
}

/** 工具调用通知数据 */
export interface ToolCallData {
  /** 工具调用 ID */
  id: string
  /** 工具名称 */
  name: string
  /** 工具参数（JSON 字符串） */
  arguments: string
  /** 执行结果 */
  result?: string
}

/** Skill 执行状态数据 */
export interface SkillStatusData {
  /** Skill ID */
  skillId: string
  /** 当前状态 */
  status: 'idle' | 'running' | 'success' | 'error'
  /** 状态描述 */
  description: string
}

/** Agent Loop 完成数据 */
export interface ChatDoneData {
  /** 会话 ID */
  sessionId: string
  /** 完整回复内容 */
  fullContent: string
  /** 总迭代次数 */
  iterations: number
  /** 是否正常完成 */
  completed: boolean
  /** 流式推送是否成功（前端据此判断是否使用 fullContent 覆盖） */
  streamed?: boolean
}

// ===== Evolution 相关 =====

/** 进化开始数据 */
export interface EvolveStartData {
  /** 目标 Skill ID */
  skillId: string
  /** 进化模式 */
  mode: string
}

/** 归因结果数据 */
export interface AttributionData {
  /** 归因类型 */
  type: 'skill-changing' | 'execution-lapse'
  /** 置信度 */
  confidence: number
  /** 推理过程 */
  reasoning: string
  /** 目标 Skill ID */
  targetSkillId?: string
  /** 建议修复方向 */
  suggestedFix?: string
}

/** 诊断结果数据 */
export interface DiagnosisData {
  /** 诊断 ID */
  id: string
  /** 目标 Skill ID */
  skillId: string
  /** 问题描述 */
  problem: string
  /** 问题分类 */
  category: string
  /** 严重程度 1-5 */
  severity: number
  /** 建议修复方向 */
  suggestedFix: string
}

/** Patch 生成数据 */
export interface PatchData {
  /** Patch ID */
  id: string
  /** 目标 Skill ID */
  skillId: string
  /** 基于版本 */
  baseVersion: number
  /** 修改类型 */
  type: string
  /** 修改内容 */
  changes: Array<{
    path: string
    operation: 'add' | 'delete' | 'replace'
    oldValue?: unknown
    newValue: unknown
    description: string
  }>
  /** 修改幅度 */
  editMagnitude: number
  /** 完整的原始 SKILL.md 内容（供全文对比使用） */
  fullOriginalContent?: string
  /** 完整的进化后 SKILL.md 内容（供全文对比使用） */
  fullEvolvedContent?: string
}

/** 验证结果数据 */
export interface ValidationData {
  /** 是否通过 */
  passed: boolean
  /** 验证分数 */
  score: number
  /** 失败原因 */
  failureReason?: string
  /** 是否引入回退 */
  hasRegression: boolean
}

/** 进化完成数据 */
export interface EvolveDoneData {
  /** 目标 Skill ID */
  skillId: string
  /** 是否触发了进化 */
  evolved: boolean
  /** 新版本号 */
  newVersion?: number
  /** 跳过进化的原因（样本不足等） */
  skipReason?: string
  /** 进化过程中的错误列表 */
  errors?: Array<{ stage: string; error: string }>
  /** 是否有归因结果 */
  hasAttributions?: boolean
  /** 是否有诊断结果 */
  hasDiagnoses?: boolean
  /** 是否有 Patch */
  hasPatches?: boolean
  /** 是否有验证结果 */
  hasValidations?: boolean
  /** Self-Harness 聚类分析证据包 */
  evidenceBundle?: import('../evolution/mining/failure-clusterer.js').EvidenceBundle | null
}

/** 进化错误数据 */
export interface EvolveErrorData {
  /** 目标 Skill ID */
  skillId: string
  /** 错误阶段 */
  stage: string
  /** 错误消息 */
  error: string
}

/** 进化状态 */
export interface EvolveStatusData {
  /** 目标 Skill ID */
  skillId: string
  /** 当前阶段 */
  stage: 'idle' | 'attribution' | 'diagnosis' | 'patch' | 'validation' | 'done'
  /** 是否正在运行 */
  isRunning: boolean
  /** 进度百分比 */
  progress: number
}

/** 单个 Skill 的进化就绪状态 */
export interface SkillEvolutionReadiness {
  /** Skill ID */
  skillId: string
  /** Skill 来源 */
  source: 'builtin' | 'user'
  /** 是否有有效反馈信号（可进化） */
  canEvolve: boolean
  /** 不可进化原因 */
  reason?: string
  /** 执行事件总数 */
  totalEvents: number
  /** 原始反馈信号数量 */
  rawSignalCount: number
  /** 矛盾处理后的有效信号数量 */
  effectiveSignalCount: number
  /** 正反馈数量 */
  positiveSignalCount: number
  /** 负反馈数量 */
  negativeSignalCount: number
  /** 主要反馈类型（按数量降序排列，最多 3 个） */
  dominantSignalTypes: Array<{ type: string; count: number }>
  /** 最高置信度 */
  maxConfidence: number
  /** 平均置信度 */
  avgConfidence: number
}

/** 进化检查结果 */
export interface EvolutionCheckResult {
  /** 检查时间戳 */
  checkedAt: number
  /** 总 Skill 数量 */
  totalSkills: number
  /** 可进化的 Skill 数量 */
  evolvableCount: number
  /** 各 Skill 的进化就绪状态 */
  skills: SkillEvolutionReadiness[]
}

// ===== Dream 相关 =====

/** Dream 开始数据 */
export interface DreamStartData {
  /** 扫描的 Skill 数量 */
  skillCount: number
}

/** Dream 进度数据 */
export interface DreamProgressData {
  /** 当前正在处理的 Skill ID */
  currentSkillId: string
  /** 已处理的 Skill 数量 */
  processedCount: number
  /** 总 Skill 数量 */
  totalCount: number
  /** 当前阶段 */
  stage: 'scanning' | 'deduplicating' | 'validating' | 'compressing' | 'writing'
}

/** Dream 完成数据 */
export interface DreamDoneData {
  /** 扫描的 Skill 数量 */
  scannedCount: number
  /** 发现的重复条目数 */
  duplicatesFound: number
  /** 发现的无效路径数 */
  invalidPathsFound: number
  /** 压缩的字节数 */
  bytesCompressed: number
  /** 更新的 Skill 列表 */
  updatedSkills: string[]
  /** 执行耗时（毫秒） */
  duration: number
}

// ===== Distill 相关 =====

/** Distill 开始数据 */
export interface DistillStartData {
  /** 输入的执行日志数量 */
  logCount: number
}

/** Distill 模式发现数据 */
export interface DistillPatternData {
  /** 模式 ID */
  patternId: string
  /** 模式描述 */
  description: string
  /** 出现次数 */
  occurrenceCount: number
  /** 涉及的 Skill 组合 */
  skillSequence: string[]
  /** 涉及的工具组合 */
  toolSequence: string[]
}

/** Distill 完成数据 */
export interface DistillDoneData {
  /** 发现的模式数量 */
  patternsFound: number
  /** 固化为 Skill 的数量 */
  skillsCreated: number
  /** 新创建的 Skill ID 列表 */
  newSkillIds: string[]
  /** 执行耗时（毫秒） */
  duration: number
}

// ===== A/B Test 相关 =====

/** A/B 测试变体信息 */
export interface ABTestVariantInfo {
  /** 版本号 */
  version: number
  /** 标签，如 "v1 (对照组)" */
  label: string
  /** 成功率 */
  successRate: number
  /** 平均 Token 用量 */
  avgTokenUsage: number
  /** 平均执行时间（毫秒） */
  avgExecutionTime: number
  /** 错误率 */
  errorRate: number
  /** 工具调用准确率 */
  toolCallAccuracy: number
  /** 修改摘要，如 "原始版本" */
  changesSummary: string
}

/** A/B 测试结果数据 */
export interface ABTestResultData {
  /** 测试 ID */
  testId: string
  /** 对照组成功率 */
  variantASuccessRate: number
  /** 实验组成功率 */
  variantBSuccessRate: number
  /** p 值 */
  pValue: number
  /** 效应量 */
  effectSize: number
  /** 建议行动 */
  recommendation: 'adopt' | 'reject' | 'inconclusive'
  /** 置信度 */
  confidence: number
  /** 对照组变体信息 */
  variantA: ABTestVariantInfo
  /** 实验组变体信息 */
  variantB: ABTestVariantInfo
  /** 对照组内容（SKILL.md 原文） */
  contentA?: string
  /** 实验组内容（进化后 SKILL.md） */
  contentB?: string
  /** 是否为模拟数据 */
  isSimulated?: boolean
  /** 测试失败原因（区分文件未找到和 LLM 未配置） */
  failureReason?: 'file-not-found' | 'llm-not-configured'
}

// ===== REST API 响应 =====

/** Skill 列表项 */
export interface SkillListItem {
  /** Skill ID */
  id: string
  /** 当前版本 */
  version: number
  /** 描述 */
  description: string
  /** 状态 */
  status: 'active' | 'superseded' | 'rejected'
}

/** Skill 详情 */
export interface SkillDetail {
  /** Skill ID */
  id: string
  /** 当前版本 */
  version: number
  /** 描述 */
  description: string
  /** 子资源路径 */
  subResources: string[]
  /** 运行指标 */
  metrics: {
    successRate: number
    avgDuration: number
    avgTokenCost: number
    sampleSize: number
    lastUpdated: number
  }
  /** 状态 */
  status: 'active' | 'superseded' | 'rejected'
}

/** 版本历史项 */
export interface VersionHistoryItem {
  /** 版本号 */
  version: number
  /** 父版本 */
  parentVersion?: number
  /** 创建时间 */
  createdAt: number
  /** 状态 */
  status: 'active' | 'superseded' | 'rejected'
  /** 运行指标 */
  metrics: {
    successRate: number
    avgDuration: number
    avgTokenCost: number
    sampleSize: number
    lastUpdated: number
  }
  /** 进化触发信息（可选） */
  evolutionTrigger?: {
    attributionType: string
    diagnosisProblem: string
    patchType: string
  }
}

// ===== WebSocket 事件类型常量 =====

/** Chat 相关事件 */
export const ChatEvents = {
  MESSAGE: 'chat:message',
  STREAM: 'chat:stream',
  TOOL_CALL: 'chat:tool_call',
  SKILL_STATUS: 'chat:skill_status',
  DONE: 'chat:done',
  /** BUG-005 修复：连接就绪确认，前端收到后可发送聊天消息 */
  READY: 'chat:ready',
  /** BUG-005 修复：消息接收确认，前端收到后知道请求已被服务端接收 */
  ACK: 'chat:ack',
  /** 请求上下文压缩 */
  COMPACT: 'chat:compact',
  /** 上下文压缩结果 */
  COMPACT_RESULT: 'chat:compact_result',
} as const

/** Evolution 相关事件 */
export const EvolveEvents = {
  START: 'evolve:start',
  ATTRIBUTION: 'evolve:attribution',
  DIAGNOSIS: 'evolve:diagnosis',
  PATCH: 'evolve:patch',
  VALIDATION: 'evolve:validation',
  DONE: 'evolve:done',
  ERROR: 'evolve:error',
} as const

/** Dream 相关事件 */
export const DreamEvents = {
  /** Dream 开始 */
  START: 'dream:start',
  /** Dream 进度更新 */
  PROGRESS: 'dream:progress',
  /** Dream 完成 */
  DONE: 'dream:done',
} as const

/** Distill 相关事件 */
export const DistillEvents = {
  /** Distill 开始 */
  START: 'distill:start',
  /** 发现新模式 */
  PATTERN: 'distill:pattern',
  /** Distill 完成 */
  DONE: 'distill:done',
} as const

/** A/B Test 相关事件 */
export const ABTestEvents = {
  RESULT: 'abtest:result',
} as const

/** Sandbox 相关事件 */
export const SandboxEvents = {
  /** 沙箱状态变更 */
  STATUS: 'sandbox:status',
} as const

// ===== V2 WebSocket 事件 =====

/** V2 WebSocket 事件常量 */
export const V2_WS_EVENTS = {
  /** MCP 服务器状态变更 */
  MCP_STATUS: 'mcp:status',
  /** MCP 工具列表更新 */
  MCP_TOOLS_UPDATED: 'mcp:tools_updated',
  /** Hook 执行结果 */
  HOOK_EXECUTED: 'hook:executed',
  /** 上下文文件加载完成 */
  CONTEXT_LOADED: 'context:loaded',
  /** Checkpoint 写入进度 */
  CHECKPOINT_PROGRESS: 'checkpoint:progress',
  /** Checkpoint 写入完成 */
  CHECKPOINT_COMPLETE: 'checkpoint:complete',
  /** Checkpoint 写入失败 */
  CHECKPOINT_ERROR: 'checkpoint:error',
  /** 后台任务进度 */
  BACKGROUND_PROGRESS: 'background:progress',
  /** 后台任务完成 */
  BACKGROUND_COMPLETE: 'background:complete',
  /** 后台任务失败 */
  BACKGROUND_ERROR: 'background:error',
  /** 沙箱状态变更 */
  SANDBOX_STATUS: 'sandbox:status',
} as const

// ===== Agent Loop 步骤事件 =====

/** Agent Loop 步骤事件常量 */
export const AgentLoopStepEvents = {
  /** 步骤开始 */
  STEP_START: 'agent-loop:step-start',
  /** 步骤完成 */
  STEP_COMPLETE: 'agent-loop:step-complete',
  /** 步骤错误 */
  STEP_ERROR: 'agent-loop:step-error',
  /** 循环迭代 */
  ITERATION: 'agent-loop:iteration',
} as const

/** Checkpoint 状态事件常量 */
export const CheckpointStatusEvents = {
  /** Checkpoint 状态变更 */
  STATUS: 'checkpoint:status',
} as const

/** Fork Agent 状态事件常量 */
export const ForkStatusEvents = {
  /** Fork Agent 状态变更 */
  STATUS: 'fork:status',
} as const

/** 拦截点 ID 类型 */
export type InterceptionPointId =
  | 'preprocess'
  | 'llm'
  | 'security'
  | 'execute'
  | 'postprocess'
  | 'decide'
  | 'output'
  | 'error-recovery'

/** 步骤开始事件数据 */
export interface StepStartEventData {
  /** 拦截点 ID */
  interceptionPointId: InterceptionPointId
  /** 时间戳 */
  timestamp: number
}

/** 步骤完成事件数据 */
export interface StepCompleteEventData {
  /** 拦截点 ID */
  interceptionPointId: InterceptionPointId
  /** 时间戳 */
  timestamp: number
  /** 执行耗时（毫秒） */
  duration: number
  /** 统计数据 */
  stats: Record<string, unknown>
}

/** 步骤错误事件数据 */
export interface StepErrorEventData {
  /** 拦截点 ID */
  interceptionPointId: InterceptionPointId
  /** 时间戳 */
  timestamp: number
  /** 错误信息 */
  error: string
}

/** 循环迭代事件数据 */
export interface IterationEventData {
  /** 当前迭代次数 */
  iterationCount: number
  /** 继续原因 */
  continueReason: string
}

/** Checkpoint 状态变更事件数据 */
export interface CheckpointStatusEventData {
  /** 状态：pending | writing | completed | failed */
  status: 'pending' | 'writing' | 'completed' | 'failed'
  /** 时间戳 */
  timestamp: number
}

/** Fork Agent 状态变更事件数据 */
export interface ForkAgentStatusEventData {
  /** 状态：idle | running | completed | failed */
  status: 'idle' | 'running' | 'completed' | 'failed'
  /** Agent ID */
  agentId: string
  /** 时间戳 */
  timestamp: number
}

/** 交互式确认事件常量 */
export const InteractiveEvents = {
  /** 请求用户确认 */
  CONFIRM_REQUEST: 'interactive:confirm_request',
  /** 用户确认响应 */
  CONFIRM_RESPONSE: 'interactive:confirm_response',
  /** P1-15: 确认超时通知 */
  CONFIRM_TIMEOUT: 'interactive:confirm_timeout',
} as const

// ===== V2 事件数据类型 =====

/** MCP 服务器状态变更事件数据 */
export interface MCPStatusEventData {
  /** 服务器名称 */
  serverName: string
  /** 连接状态 */
  status: string
  /** 已发现的工具数量 */
  toolCount: number
  /** 已发现的资源数量 */
  resourceCount: number
  /** 已发现的 Prompt 模板数量 */
  promptCount: number
}

/** MCP 工具列表更新事件数据 */
export interface MCPToolsUpdatedEventData {
  /** 服务器名称 */
  serverName: string
  /** 更新后的工具列表 */
  tools: Array<{ name: string; description: string }>
  /** 操作类型：registered（注册）、unregistered（注销）或 degraded（降级） */
  action: 'registered' | 'unregistered' | 'degraded'
}

/** Hook 执行结果事件数据 */
export interface HookExecutedEventData {
  /** 触发的生命周期事件 */
  event: string
  /** Hook 决策结果 */
  decision: string
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否超时 */
  timedOut: boolean
}

/** 上下文文件加载完成事件数据 */
export interface ContextLoadedEventData {
  /** CLAUDE.md 文件数量 */
  claudeMdCount: number
  /** 是否加载了 DESIGN.md */
  designMdLoaded: boolean
}

/** Checkpoint 写入进度事件数据 */
export interface CheckpointProgressEventData {
  /** 子 Session ID */
  sessionId: string
  /** 进度百分比 */
  progress: number
}

/** Checkpoint 写入完成事件数据 */
export interface CheckpointCompleteEventData {
  /** 子 Session ID */
  sessionId: string
  /** Checkpoint 产出物 */
  artifacts: {
    /** checkpoint.md 内容 */
    checkpointMd: string
    /** MEMORY.md 内容 */
    memoryMd: string
    /** notes.md 内容 */
    notesMd: string
  }
}

/** Checkpoint 写入失败事件数据 */
export interface CheckpointErrorEventData {
  /** 子 Session ID */
  sessionId: string
  /** 错误信息 */
  error: string
}

/** 后台任务进度事件数据 */
export interface BackgroundProgressEventData {
  /** 任务 ID */
  taskId: string
  /** 当前状态 */
  status: 'running' | 'completed' | 'error' | 'timeout'
  /** 进度百分比（0-100） */
  progress: number
}

/** 后台任务完成事件数据 */
export interface BackgroundCompleteEventData {
  /** 任务 ID */
  taskId: string
  /** Checkpoint 产出物 */
  artifacts: {
    /** checkpoint.md 内容 */
    checkpointMd: string
    /** MEMORY.md 内容 */
    memoryMd: string
    /** notes.md 内容 */
    notesMd: string
  }
}

/** 后台任务失败事件数据 */
export interface BackgroundErrorEventData {
  /** 任务 ID */
  taskId: string
  /** 错误信息 */
  error: string
}

/** 沙箱状态变更事件数据 */
export interface SandboxStatusEventData {
  /** 沙箱实例状态 */
  status: import('../sandbox/types.js').SandboxInstanceStatus
  /** 沙箱实例 ID（无实例时为 null） */
  instanceId: string | null
  /** 运行时间（毫秒） */
  uptime: number
  /** 已执行命令数 */
  commandCount: number
  /** 内存使用量 */
  memoryUsage: number
  /** 事件时间戳 */
  timestamp: string
}

// ===== 交互式确认相关 =====

/** 请求确认事件数据 */
export interface ConfirmRequestData {
  /** 请求 ID（用于匹配响应） */
  requestId: string
  /** 会话 ID */
  sessionId: string
  /** 工具名称 */
  toolName: string
  /** 工具输入参数 */
  toolInput: Record<string, unknown>
  /** 确认原因 */
  reason: string
  /** 超时时间（毫秒） */
  timeout: number
}

/** 用户确认响应数据 */
export interface ConfirmResponseData {
  /** 请求 ID（匹配 ConfirmRequestData.requestId） */
  requestId: string
  /** 用户决策：allow / deny */
  decision: 'allow' | 'deny'
  /** 用户备注（可选） */
  comment?: string
}

/** P1-15: 确认超时通知数据 */
export interface ConfirmTimeoutData {
  /** 请求 ID */
  requestId: string
  /** 工具名称 */
  toolName: string
  /** 超时提示消息 */
  message: string
}

// ===== 上下文压缩相关 =====

/** 上下文压缩请求数据 */
export interface ChatCompactRequestData {
  /** 会话 ID */
  sessionId: string
  /** 保留最近 N 轮不压缩（默认 20） */
  tailKeepCount?: number
}

/** 上下文压缩结果数据 */
export interface ChatCompactResultData {
  /** 压缩批次 ID */
  batchId: string
  /** 压缩摘要 */
  summary: string
  /** 被压缩的消息数 */
  compactedCount: number
  /** 压缩前 token 数 */
  tokensBefore: number
  /** 压缩后 token 数 */
  tokensAfter: number
  /** 是否跳过压缩 */
  skipped?: boolean
  /** 跳过原因 */
  skipReason?: string
}