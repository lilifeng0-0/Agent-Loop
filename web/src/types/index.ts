/**
 * Skill Canvas 类型定义
 * 定义节点、边、消息等核心数据结构
 * 
 * 注意：@xyflow/react v12 中 Node<T> 的 T 约束为 Record<string, unknown>
 * 所以所有节点数据类型都需要添加索引签名
 */

import type { Node, Edge } from '@xyflow/react'

// ===== 节点类型枚举 =====

/** 节点分类：策略 Skill / 功能节点 / 入口出口 */
export type NodeCategory = 'strategy' | 'function' | 'entry' | 'exit'

/** 策略 Skill 类型 — 改为 string 以支持动态注册 */
export type StrategySkillType = string

/** 功能节点类型 */
export type FunctionNodeType =
  | 'llm'       // LLM 调用
  | 'toolSet'   // 工具集
  | 'evolution' // 进化引擎

/** 入口出口类型 */
export type EntryExitType = 'entry' | 'exit'

// ===== 节点数据 =====
// 所有节点数据都需要 [key: string]: unknown 索引签名以满足 @xyflow/react 的约束

/** 策略 Skill 节点数据 */
export interface SkillNodeData {
  [key: string]: unknown
  label: string
  description: string
  category: 'strategy'
  /** Skill 类型标识（camelCase 格式，如 promptAssembly、errorRecovery） */
  skillType: string
  icon: string
  color: string
  isActive: boolean
  status: 'idle' | 'running' | 'success' | 'error'
  /** 自定义配置（key-value 对，存储用户修改后的参数） */
  config?: Record<string, unknown>
  /** 是否启用（禁用后灰显） */
  enabled?: boolean
  /** Agent Loop 阶段 */
  phase?: string
  /** 选中的模型名称（null 表示使用系统默认模型） */
  modelName?: string | null
  /** 是否为占位节点（拖拽通用 Skill 节点后等待选择） */
  isPlaceholder?: boolean
  /** 是否为用户自定义 Skill（显示"用户"角标） */
  isUserSkill?: boolean
  /** Skill 分类类型：prompt / rules / script（注意：与 skillType 标识符不同，此字段表示 Skill 的分类） */
  skillKind?: 'prompt' | 'rules' | 'script'
  /** 脚本入口文件名（仅 script 类型） */
  scriptFile?: string
  /** 脚本运行时（仅 script 类型） */
  runtime?: string
}

/** 功能节点数据 */
export interface FunctionNodeData {
  [key: string]: unknown
  label: string
  description: string
  category: 'function'
  funcType: FunctionNodeType
  icon: string
  color: string
  isActive: boolean
  status: 'idle' | 'running' | 'success' | 'error'
}

/** 入口节点数据 */
export interface EntryNodeData {
  [key: string]: unknown
  label: string
  description: string
  category: 'entry'
  icon: string
  color: string
  isActive: boolean
  status: 'idle' | 'running' | 'success' | 'error'
}

/** 出口节点数据 */
export interface ExitNodeData {
  [key: string]: unknown
  label: string
  description: string
  category: 'exit'
  icon: string
  color: string
  isActive: boolean
  status: 'idle' | 'running' | 'success' | 'error'
}

/** 拦截点运行时状态 */
export interface InterceptionPointRuntimeState {
  /** 当前状态：idle/running/success/error */
  status: 'idle' | 'running' | 'success' | 'error'
  /** 循环迭代次数（仅 decide 拦截点） */
  iterationCount: number
  /** 上下文窗口使用量（仅 preprocess 拦截点） */
  contextWindowUsage: number | null  // 百分比 0-100
  /** 工具调用次数（仅 execute 拦截点） */
  toolCallCount: number
  /** 错误次数（仅 error-recovery 拦截点） */
  errorCount: number
  /** 最后执行时间戳 */
  lastExecutedAt: number | null
  /** checkpoint 状态（仅 postprocess 拦截点） */
  checkpointStatus: 'idle' | 'pending' | 'writing' | 'completed' | 'failed' | null
  /** fork agent 状态（仅 error-recovery 拦截点） */
  forkAgentStatus: 'idle' | 'running' | 'completed' | 'failed' | null
}

/** 拦截点节点数据 — Agent Loop 拦截点，Skill 挂载其上 */
export interface InterceptionPointNodeData {
  [key: string]: unknown
  label: string
  description: string
  category: 'interceptionPoint'
  /** 拦截点 ID */
  interceptionPointId: string
  /** 挂载的 Skill ID 列表 */
  mountedSkills: string[]
  /** 是否展开显示 Skill 列表 */
  isExpanded: boolean
  icon: string
  color: string
  isActive: boolean
  status: 'idle' | 'running' | 'success' | 'error'
  /** LLM 拦截点的模型名称（仅 llm 拦截点使用） */
  modelName?: string | null
  /** 判定条件（仅 decide 拦截点） */
  loopCondition?: string
  /** 最大迭代次数（仅 decide 拦截点） */
  maxIterations?: number
  /** 拖拽悬停高亮状态 */
  isDragOver?: boolean
  /** 最近继续循环原因（仅 decide 拦截点） */
  lastContinueReason?: string | null
  /** 错误历史列表（仅 error-recovery 拦截点） */
  errorHistory?: Array<{ message: string; timestamp: number }>
  /** 是否启用（禁用后灰显 + 遮罩） */
  enabled?: boolean
}

/** 所有节点数据联合类型 */
export type CustomNodeData = SkillNodeData | FunctionNodeData | EntryNodeData | ExitNodeData | InterceptionPointNodeData

// ===== 自定义节点类型 =====

export type SkillNode = Node<SkillNodeData, 'skillNode'>
export type FunctionNode = Node<FunctionNodeData, 'functionNode'>
export type EntryNode = Node<EntryNodeData, 'entryNode'>
export type ExitNode = Node<ExitNodeData, 'exitNode'>
export type InterceptionPointNode = Node<InterceptionPointNodeData, 'interceptionPointNode'>

export type CustomNode = SkillNode | FunctionNode | EntryNode | ExitNode | InterceptionPointNode

// ===== 自定义边类型 =====

/** 消息流动边数据 */
export interface MessageEdgeData {
  [key: string]: unknown
  isFlowing: boolean
  label?: string
}

export type MessageEdge = Edge<MessageEdgeData, 'messageEdge'>

// ===== 对话消息 =====

export type MessageRole = 'user' | 'assistant' | 'system'

/** 对话消息 */
export interface ChatMessage {
  id: string
  role: MessageRole
  content: string
  timestamp: number
  /** 当前消息关联的节点 ID（Agent Loop 状态指示） */
  currentNodeId?: string
  /** 工具调用信息 */
  toolCalls?: ToolCallInfo[]
  /** 是否正在流式输出 */
  isStreaming?: boolean
}

/** 工具调用信息 */
export interface ToolCallInfo {
  id: string
  name: string
  arguments: string
  result?: string
  isExpanded?: boolean
}

// ===== Agent Loop 状态 =====

export interface AgentLoopState {
  /** 是否正在运行 */
  isRunning: boolean
  /** 当前执行的节点 ID */
  currentNodeId: string | null
  /** 已完成的节点 ID 列表 */
  completedNodeIds: string[]
  /** 消息流经的边 ID 列表 */
  flowingEdgeIds: string[]
}

// ===== 确认请求状态 =====

/** 待处理的确认请求 */
export interface PendingConfirmation {
  /** 确认请求 ID */
  requestId: string
  /** 确认消息内容 */
  message: string
  /** 可选项（如允许的操作列表） */
  options?: string[]
}

// ===== 拦截点执行日志 =====

/** 拦截点执行日志条目 */
export interface InterceptionPointLogEntry {
  /** 时间戳 */
  timestamp: number
  /** 事件类型 */
  type: 'step-start' | 'step-complete' | 'step-error' | 'skill-execute' | 'skill-complete' | 'skill-error'
  /** Skill ID（仅 skill-* 类型） */
  skillId?: string
  /** 持续时间（ms，仅 complete 类型） */
  duration?: number
  /** 摘要文本 */
  summary: string
  /** 详细数据 */
  details?: Record<string, unknown>
}

// ===== 连线数据流摘要 =====

/** 连线数据流摘要 */
export interface EdgeFlowSummary {
  /** 数据类型 */
  dataType: 'prompt' | 'llm-response' | 'tool-call' | 'tool-result' | 'message' | 'error'
  /** 摘要文本（最多 100 字符） */
  summary: string
  /** 数据大小（字节） */
  size?: number
  /** 时间戳 */
  timestamp: number
}

// ===== 工作流模板 =====

/** 模板应用结果 */
export interface TemplateApplyResult {
  /** 应用状态：success（全部成功）/ partial（部分 Skill 跳过）/ failure（画布初始化异常） */
  status: 'success' | 'partial' | 'failure'
  /** 已应用的拦截点数量 */
  appliedPoints: number
  /** 已挂载的 Skill 数量 */
  mountedSkills: number
  /** 跳过的 Skill 数量（不存在于 SkillRegistry） */
  skippedSkills: number
}

/** 工作流模板 */
export interface WorkflowTemplate {
  id: string
  name: string
  description: string
  /** 拦截点配置：每个拦截点挂载哪些 Skill */
  interceptionPoints: {
    id: import('../store/useSkillRegistryStore').InterceptionPointId
    mountedSkills: string[]
    loopCondition?: string
    maxIterations?: number
  }[]
}

// ===== 节点模板（工具栏用） =====

export interface NodeTemplate {
  type: string
  label: string
  description: string
  category: NodeCategory
  icon: string
  color: string
  /** 对应的 ReactFlow 节点类型 */
  nodeType: 'skillNode' | 'functionNode' | 'entryNode' | 'exitNode' | 'interceptionPointNode'
  /** 策略 Skill 或功能节点的子类型（动态 string，支持用户 Skill 注册） */
  subType?: string
  /** 是否为用户自定义 Skill */
  isUserSkill?: boolean
  /** Skill 类型：script 时显示"脚本"角标 */
  skillKind?: 'prompt' | 'rules' | 'script'
}

// ===== Agent 编排 =====

/** Agent 信息 */
export interface AgentInfo {
  /** Agent ID */
  id: string
  /** Agent 名称 */
  name: string
  /** Agent 类型：main（主 Agent）/ fork（分叉 Agent）/ sub（子 Agent） */
  type: 'main' | 'fork' | 'sub'
  /** Agent 状态 */
  status: 'idle' | 'running' | 'completed' | 'failed'
  /** 父 Agent ID（fork/sub 类型时存在） */
  parentId?: string
  /** 拦截点绑定映射：interceptionPointId → skillId[] */
  interceptionPointBindings: Record<string, string[]>
}

// ===== Skill 参数编辑 =====

/** Skill 参数定义 */
export interface SkillParamDef {
  /** 参数 key */
  key: string
  /** 显示标签 */
  label: string
  /** 参数类型 */
  type: 'string' | 'number' | 'boolean' | 'select' | 'json'
  /** 默认值 */
  defaultValue: unknown
  /** 参数说明 */
  description?: string
  /** select 类型的选项 */
  options?: Array<{ label: string; value: unknown }>
  /** number 类型的范围 */
  min?: number
  max?: number
  step?: number
}

// ===== 工作流导出/导入 =====

/** 工作流导出数据格式 */
export interface WorkflowExport {
  /** 导出版本号 */
  version: number
  /** 导出时间戳 */
  exportedAt: number
  /** Workflow 名称 */
  name: string
  /** 节点列表 */
  nodes: Node[]
  /** 连线列表 */
  edges: Edge[]
  /** 执行顺序 */
  pipelineOrder: string[]
  /** 拦截点 Skill 参数 */
  skillParams?: Record<string, Record<string, unknown>>
  /** Agent 编排信息 */
  agents?: AgentInfo[]
}

// ===== 性能监控 =====

/** 拦截点性能统计 */
export interface InterceptionPointPerformance {
  /** 拦截点 ID */
  interceptionPointId: string
  /** 总执行时间（ms） */
  totalDuration: number
  /** 执行次数 */
  executionCount: number
  /** 平均执行时间（ms） */
  avgDuration: number
  /** 错误次数 */
  errorCount: number
  /** 错误率（0-100） */
  errorRate: number
  /** 占总时间百分比 */
  timePercentage: number
}

/** 上下文使用趋势数据点 */
export interface ContextUsageDataPoint {
  /** 迭代序号 */
  iteration: number
  /** 使用百分比 0-100 */
  usage: number
  /** 时间戳 */
  timestamp: number
}
