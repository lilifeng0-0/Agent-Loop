/**
 * EvoForge 全局状态管理
 * 使用 zustand 管理画布节点/边、对话消息、Agent Loop 状态
 *
 * 动态布局改造：
 * - createDefaultNodes() 动态生成节点布局
 * - 保留三层布局策略（提示词与上下文层 / 核心执行层 / 协作与验证层）
 * - 用户 Skill 追加到第三层末尾
 * - createDefaultEdges() 基于动态节点 ID 生成默认连线
 *
 * @deprecated P2-43: 此 store 承担过多职责（3700+ 行），需要拆分。
 * TODO 拆分计划：
 *   1. useCanvasStore — 画布节点/边/对齐/工作流/撤销重做
 *   2. useChatStore — 对话消息/会话管理/Agent Loop 状态
 *   3. useAgentStore — Agent Loop 运行时状态/权限/确认
 *   4. useWorkflowStore — 工作流模板/导入导出/多画布
 *   拆分原则：按领域边界拆分，保持 store 间松耦合，
 *   跨 store 通信通过 zustand 的 getState() 或事件总线。
 *   参考：https://docs.pmnd.rs/zustand/guides/flux-pattern
 */

import { create } from 'zustand'
import {
  type Node,
  type Edge,
  type OnNodesChange,
  type OnEdgesChange,
  type OnConnect,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  MarkerType,
} from '@xyflow/react'
import { wsClient } from '../services/ws-client'
import { cleanupFlowEngineListeners } from '../services/flowEngine'
import type {
  CustomNodeData,
  ChatMessage,
  AgentLoopState,
  PendingConfirmation,
  SkillNodeData,
  FunctionNodeData,
  EntryNodeData,
  ExitNodeData,
  InterceptionPointNodeData,
  InterceptionPointRuntimeState,
  InterceptionPointLogEntry,
  EdgeFlowSummary,
  WorkflowTemplate,
  TemplateApplyResult,
  AgentInfo,
  WorkflowExport,
  InterceptionPointPerformance,
  ContextUsageDataPoint,
  FeedbackAction,
  CLINodeData,
  CLIExecuteRequest,
  CLIExecuteResponse,
} from '../types'
import { getSkillDefaults } from '../config/skill-configs'

// P3-47: store 间同步机制 — 当 useFlowStore 关键状态变更时，
// 通知其他 store 进行同步更新，确保多 store 状态一致性
type StoreSyncListener = (action: string, payload: unknown) => void
const storeSyncListeners: Set<StoreSyncListener> = new Set()

/** 注册 store 间同步监听器 */
export function onStoreSync(listener: StoreSyncListener): () => void {
  storeSyncListeners.add(listener)
  return () => storeSyncListeners.delete(listener)
}

/** 触发 store 间同步通知 */
function emitStoreSync(action: string, payload: unknown): void {
  for (const listener of storeSyncListeners) {
    try {
      listener(action, payload)
    } catch (error) {
      console.warn('[StoreSync] 同步监听器执行失败:', error)
    }
  }
}
import type { AlignmentConfig, AlignmentGuide } from '../utils/alignment-utils'
import { DEFAULT_ALIGNMENT_CONFIG, isValidAlignmentConfig } from '../utils/alignment-utils'

import { useSkillRegistryStore, INTERCEPTION_POINTS, INTERCEPTION_POINT_ORDER, PHASE_CONFIGS, type InterceptionPointId } from '../store/useSkillRegistryStore'

// ===== 权限模式类型 =====

/** 权限模式：控制 LLM 工具调用的权限级别 */
export type PermissionMode = 'strict' | 'default' | 'auto' | 'bypassPermissions'

// ===== 轮次索引计算 =====

/**
 * 为消息列表计算轮次索引
 *
 * 规则：
 * - 用户消息：roundCounter++，roundIndex = roundCounter
 * - assistant 消息：roundIndex = roundCounter（跟随前一条用户消息）
 * - system 消息：roundIndex = roundCounter（跟随前一条用户消息）
 * - 压缩摘要：roundIndex = 0（特殊标记）
 *
 * @param messages - 消息列表
 * @returns 带 roundIndex 的消息列表（新数组）
 */
export function computeRoundIndices(messages: ChatMessage[]): ChatMessage[] {
  let roundCounter = 0
  // 第一遍：计算所有非压缩摘要消息的 roundIndex
  const indexed = messages.map((msg) => {
    if (msg.isCompressionSummary) {
      // 压缩摘要暂不分配 roundIndex，第二遍处理
      return { ...msg, roundIndex: undefined as number | undefined }
    }
    if (msg.role === 'user') {
      roundCounter++
      return { ...msg, roundIndex: roundCounter }
    }
    // assistant / system 消息跟随前一条用户消息的 roundIndex
    return { ...msg, roundIndex: roundCounter }
  })

  // 第二遍：压缩摘要获取其后面第一条用户消息的 roundIndex
  // 这样压缩摘要的 roundIndex 表示其覆盖的最早轮次，
  // 撤销到该轮次时压缩摘要应被一并移除
  for (let i = 0; i < indexed.length; i++) {
    const msg = indexed[i]!
    if (msg.isCompressionSummary && msg.roundIndex === undefined) {
      // 向后查找第一条用户消息的 roundIndex
      let summaryRoundIndex = 0
      for (let j = i + 1; j < indexed.length; j++) {
        const nextMsg = indexed[j]!
        if (nextMsg.role === 'user' && nextMsg.roundIndex !== undefined && nextMsg.roundIndex > 0) {
          summaryRoundIndex = nextMsg.roundIndex
          break
        }
      }
      indexed[i] = { ...msg, roundIndex: summaryRoundIndex }
    }
  }

  return indexed as ChatMessage[]
}

// ===== 拦截点流程图布局配置 =====

/**
 * Agent Loop 拦截点流程图布局
 *
 * 7 个拦截点按流程顺序水平排列：
 *   入口 → 预处理 → LLM → 执行 → 后处理 → 判定 → 输出 → 出口
 *   错误恢复节点在下方，从执行拦截点跳入
 *
 * 每个拦截点节点内挂载对应的 Skill 列表
 */

/** 拦截点节点水平间距（节点最大宽度280px + 最小间距128px） */
const IP_NODE_SPACING_X = 380
/** 拦截点节点起始 X 坐标 */
const IP_START_X = 200
/** 第1行 Y 坐标 */
const IP_ROW_1_Y = 150
/** 第2行 Y 坐标 */
const IP_ROW_2_Y = 400
/** 第3行 Y 坐标 */
const IP_ROW_3_Y = 650
/** 拦截点节点重叠偏移量（用于 adjustNodePositionsForOverlap） */
const IP_NODE_OFFSET_Y = 80

// ===== 连线重叠检测 =====

interface LineSegment {
  x1: number
  y1: number
  x2: number
  y2: number
}

function getNodeCenterX(nodeId: string, nodes: Node[]): number {
  const node = nodes.find(n => n.id === nodeId)
  return node?.position.x ?? 0
}

function getNodeCenterY(nodeId: string, nodes: Node[]): number {
  const node = nodes.find(n => n.id === nodeId)
  return node?.position.y ?? 0
}

function createLineSegment(sourceId: string, targetId: string, nodes: Node[]): LineSegment {
  return {
    x1: getNodeCenterX(sourceId, nodes),
    y1: getNodeCenterY(sourceId, nodes),
    x2: getNodeCenterX(targetId, nodes),
    y2: getNodeCenterY(targetId, nodes),
  }
}

function linesOverlap(line1: LineSegment, line2: LineSegment): boolean {
  const [x1a, y1a, x2a, y2a] = [line1.x1, line1.y1, line1.x2, line1.y2]
  const [x1b, y1b, x2b, y2b] = [line2.x1, line2.y1, line2.x2, line2.y2]

  const minXa = Math.min(x1a, x2a)
  const maxXa = Math.max(x1a, x2a)
  const minXb = Math.min(x1b, x2b)
  const maxXb = Math.max(x1b, x2b)

  const minYa = Math.min(y1a, y2a)
  const maxYa = Math.max(y1a, y2a)
  const minYb = Math.min(y1b, y2b)
  const maxYb = Math.max(y1b, y2b)

  const xOverlap = maxXa >= minXb && maxXb >= minXa
  const yOverlap = maxYa >= minYb && maxYb >= minYa

  if (!xOverlap || !yOverlap) {
    return false
  }

  const avgYa = (y1a + y2a) / 2
  const avgYb = (y1b + y2b) / 2

  if (Math.abs(avgYa - avgYb) > 100) {
    return false
  }

  return true
}

function findOverlappingEdges(edges: Edge[], nodes: Node[]): string[] {
  const overlappingEdgeIds: Set<string> = new Set()

  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const edge1 = edges[i]
      const edge2 = edges[j]

      // 数组索引访问在 strict 模式下可能为 undefined，需显式守卫
      if (!edge1 || !edge2) continue

      if (edge1.source === edge2.source && edge1.target === edge2.target) {
        continue
      }

      const line1 = createLineSegment(edge1.source, edge1.target, nodes)
      const line2 = createLineSegment(edge2.source, edge2.target, nodes)

      if (linesOverlap(line1, line2)) {
        overlappingEdgeIds.add(edge1.id)
        overlappingEdgeIds.add(edge2.id)
      }
    }
  }

  return Array.from(overlappingEdgeIds)
}

function adjustNodePositionsForOverlap(nodes: Node[], edges: Edge[]): Node[] {
  const overlappingEdgeIds = findOverlappingEdges(edges, nodes)

  if (overlappingEdgeIds.length === 0) {
    return nodes
  }

  const excludedNodeIds = new Set(['entry', 'exit', 'ip-error-recovery'])

  const nodeIdsWithOverlap: Set<string> = new Set()
  for (const edgeId of overlappingEdgeIds) {
    const edge = edges.find(e => e.id === edgeId)
    if (edge) {
      if (!excludedNodeIds.has(edge.source)) {
        nodeIdsWithOverlap.add(edge.source)
      }
      if (!excludedNodeIds.has(edge.target)) {
        nodeIdsWithOverlap.add(edge.target)
      }
    }
  }

  if (nodeIdsWithOverlap.size === 0) {
    return nodes
  }

  const sortedNodeIds = [...nodeIdsWithOverlap].sort((a, b) => {
    const x1 = getNodeCenterX(a, nodes)
    const x2 = getNodeCenterX(b, nodes)
    return x1 - x2
  })

  const adjustedNodes = nodes.map(node => {
    if (!nodeIdsWithOverlap.has(node.id)) {
      return node
    }

    const index = sortedNodeIds.indexOf(node.id)
    const offset = (index % 2 === 0 ? 1 : -1) * (IP_NODE_OFFSET_Y / 2)

    return {
      ...node,
      position: {
        ...node.position,
        y: node.position.y + offset,
      },
    }
  })

  return adjustedNodes
}

function createDefaultLayout(): { nodes: Node[], edges: Edge[] } {
  const nodes = createDefaultNodes()
  const edges = createDefaultEdges(nodes)
  return { nodes, edges }
}

// ===== 默认节点布局 =====

/**
 * 创建默认的 Agent Loop 拦截点流程节点
 *
 * 布局策略：
 *   - entry 节点在最左侧
 *   - 6 个主流程拦截点水平排列（preprocess → llm → execute → postprocess → decide → output）
 *   - error-recovery 拦截点在 execute 下方
 *   - exit 节点在最右侧
 *
 */
function createDefaultNodes(): Node[] {
  const nodes: Node[] = []

  const preprocessX = IP_START_X
  const llmX = IP_START_X
  const securityX = IP_START_X + IP_NODE_SPACING_X
  const executeX = IP_START_X + IP_NODE_SPACING_X * 2
  const postprocessX = IP_START_X + IP_NODE_SPACING_X * 3
  const decideX = IP_START_X + IP_NODE_SPACING_X * 4
  const outputX = IP_START_X + IP_NODE_SPACING_X * 5

  // ===== 第2行 =====
  // entry 节点（第2行最左侧）
  nodes.push({
    id: 'entry',
    type: 'entryNode',
    position: { x: IP_START_X - 350, y: IP_ROW_2_Y },
    data: {
      label: '入口',
      description: '接收用户消息',
      category: 'entry',
      icon: 'entry',
      color: 'var(--color-orange)',
      isActive: false,
      status: 'idle',
    } satisfies EntryNodeData,
  })

  // 预处理（第2行）
  const preprocessConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'preprocess')!
  nodes.push({
    id: 'ip-preprocess',
    type: 'interceptionPointNode',
    position: { x: preprocessX, y: IP_ROW_2_Y },
    data: {
      label: preprocessConfig.label,
      description: preprocessConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'preprocess',
      mountedSkills: preprocessConfig.defaultSkillIds,
      isExpanded: false,
      icon: preprocessConfig.icon,
      color: preprocessConfig.color,
      isActive: false,
      status: 'idle',
    } satisfies InterceptionPointNodeData,
  })

  // ===== 第3行 =====
  // LLM调用（第3行）
  const llmConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'llm')!
  nodes.push({
    id: 'ip-llm',
    type: 'interceptionPointNode',
    position: { x: llmX, y: IP_ROW_3_Y },
    data: {
      label: llmConfig.label,
      description: llmConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'llm',
      mountedSkills: llmConfig.defaultSkillIds,
      isExpanded: false,
      icon: llmConfig.icon,
      color: llmConfig.color,
      isActive: false,
      status: 'idle',
      modelName: null,
    } satisfies InterceptionPointNodeData,
  })

  // 权限与安全（第3行）
  const securityConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'security')!
  nodes.push({
    id: 'ip-security',
    type: 'interceptionPointNode',
    position: { x: securityX, y: IP_ROW_3_Y },
    data: {
      label: securityConfig.label,
      description: securityConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'security',
      mountedSkills: securityConfig.defaultSkillIds,
      isExpanded: false,
      icon: securityConfig.icon,
      color: securityConfig.color,
      isActive: false,
      status: 'idle',
    } satisfies InterceptionPointNodeData,
  })

  // 执行（第3行）
  const executeConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'execute')!
  nodes.push({
    id: 'ip-execute',
    type: 'interceptionPointNode',
    position: { x: executeX, y: IP_ROW_3_Y },
    data: {
      label: executeConfig.label,
      description: executeConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'execute',
      mountedSkills: executeConfig.defaultSkillIds,
      isExpanded: false,
      icon: executeConfig.icon,
      color: executeConfig.color,
      isActive: false,
      status: 'idle',
    } satisfies InterceptionPointNodeData,
  })

  // 后处理（第3行）
  const postprocessConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'postprocess')!
  nodes.push({
    id: 'ip-postprocess',
    type: 'interceptionPointNode',
    position: { x: postprocessX, y: IP_ROW_3_Y },
    data: {
      label: postprocessConfig.label,
      description: postprocessConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'postprocess',
      mountedSkills: postprocessConfig.defaultSkillIds,
      isExpanded: false,
      icon: postprocessConfig.icon,
      color: postprocessConfig.color,
      isActive: false,
      status: 'idle',
    } satisfies InterceptionPointNodeData,
  })

  // ===== 第1行 =====
  // 错误恢复（第1行，与执行横向居中对齐）
  const errorRecoveryConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'error-recovery')!
  nodes.push({
    id: 'ip-error-recovery',
    type: 'interceptionPointNode',
    position: { x: executeX, y: IP_ROW_1_Y },
    data: {
      label: errorRecoveryConfig.label,
      description: errorRecoveryConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'error-recovery',
      mountedSkills: errorRecoveryConfig.defaultSkillIds,
      isExpanded: false,
      icon: errorRecoveryConfig.icon,
      color: errorRecoveryConfig.color,
      isActive: false,
      status: 'idle',
    } satisfies InterceptionPointNodeData,
  })

  // 判定（第1行）
  const decideConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'decide')!
  nodes.push({
    id: 'ip-decide',
    type: 'interceptionPointNode',
    position: { x: decideX, y: IP_ROW_1_Y },
    data: {
      label: decideConfig.label,
      description: decideConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'decide',
      mountedSkills: decideConfig.defaultSkillIds,
      isExpanded: false,
      icon: decideConfig.icon,
      color: decideConfig.color,
      isActive: false,
      status: 'idle',
      ...(decideConfig.loopCondition !== undefined ? { loopCondition: decideConfig.loopCondition } : {}),
      ...(decideConfig.maxIterations !== undefined ? { maxIterations: decideConfig.maxIterations } : {}),
    } satisfies InterceptionPointNodeData,
  })

  // ===== 第2行 =====
  // 输出（第2行）
  const outputConfig = INTERCEPTION_POINTS.find((ip) => ip.id === 'output')!
  nodes.push({
    id: 'ip-output',
    type: 'interceptionPointNode',
    position: { x: outputX, y: IP_ROW_2_Y },
    data: {
      label: outputConfig.label,
      description: outputConfig.description,
      category: 'interceptionPoint',
      interceptionPointId: 'output',
      mountedSkills: outputConfig.defaultSkillIds,
      isExpanded: false,
      icon: outputConfig.icon,
      color: outputConfig.color,
      isActive: false,
      status: 'idle',
    } satisfies InterceptionPointNodeData,
  })

  // 出口（第2行）
  nodes.push({
    id: 'exit',
    type: 'exitNode',
    position: { x: outputX + 350, y: IP_ROW_2_Y },
    data: {
      label: '出口',
      description: '输出到对话框',
      category: 'exit',
      icon: 'exit',
      color: 'var(--color-orange)',
      isActive: false,
      status: 'idle',
    } satisfies ExitNodeData,
  })

  return nodes
}

/**
 * 创建默认的拦截点流程图连线
 *
 * 连线策略：
 *   1. 数据流连线（实线）：entry → preprocess → llm → execute → postprocess → decide → output → exit
 *   2. 循环回边（虚线 + 动画）：decide → preprocess（"继续循环"）
 *   3. 错误恢复分支（红色虚线）：execute → error-recovery，error-recovery → execute
 *   4. 输出连线（实线）：decide → output → exit
 *
 * @param _nodes - 节点列表（保留参数以兼容接口，实际不使用）
 */
function createDefaultEdges(_nodes: Node[] = []): Edge[] {
  const edges: Edge[] = []

  // 辅助函数：创建数据流连线（实线）
  const createFlowEdge = (source: string, target: string, color: string, label?: string): Edge => ({
    id: `e-${source}-${target}`,
    source,
    target,
    type: 'dataFlowEdge',
    markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color },
    style: { stroke: color, strokeWidth: 2 },
    ...(label ? { label } : {}),
  })

  // 辅助函数：创建循环回边（虚线 + 动画）
  const createLoopEdge = (source: string, target: string, color: string, label: string): Edge => ({
    id: `e-${source}-${target}-loop`,
    source,
    target,
    type: 'dataFlowEdge',
    animated: true,
    markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color },
    style: { stroke: color, strokeWidth: 2, strokeDasharray: '5 5' },
    label,
  })

  // 辅助函数：创建错误恢复分支（红色虚线）
  const createErrorEdge = (source: string, target: string, label?: string): Edge => ({
    id: `e-${source}-${target}-error`,
    source,
    target,
    type: 'dataFlowEdge',
    markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: 'var(--color-danger)' },
    style: { stroke: 'var(--color-danger)', strokeWidth: 2, strokeDasharray: '5 5' },
    ...(label ? { label } : {}),
  })

  // 1. 数据流连线：entry → 预处理 → LLM → 执行 → 后处理 → 判定 → 输出 → exit
  edges.push(createFlowEdge('entry', 'ip-preprocess', 'var(--color-purple)', '用户消息'))
  edges.push(createFlowEdge('ip-preprocess', 'ip-llm', 'var(--color-purple)', '组装完成'))
  edges.push(createFlowEdge('ip-llm', 'ip-security', 'var(--color-green-light)', 'LLM 响应'))
  edges.push(createFlowEdge('ip-security', 'ip-execute', 'var(--color-warning)', '权限通过'))
  edges.push(createFlowEdge('ip-execute', 'ip-postprocess', 'var(--color-blue)', '执行完成'))
  edges.push(createFlowEdge('ip-postprocess', 'ip-decide', 'var(--color-emerald)', '后处理完成'))
  edges.push(createFlowEdge('ip-decide', 'ip-output', 'var(--color-warning)', '停止循环'))
  edges.push(createFlowEdge('ip-output', 'exit', 'var(--color-pink)', '验证通过'))

  // 2. 循环回边：判定 → 预处理（"继续循环"）
  edges.push(createLoopEdge('ip-decide', 'ip-preprocess', 'var(--color-warning)', '继续循环'))

  // 3. 错误恢复分支：execute → error-recovery → execute
  edges.push(createErrorEdge('ip-execute', 'ip-error-recovery', '错误'))
  edges.push(createErrorEdge('ip-error-recovery', 'ip-execute', '重试'))

  return edges
}

// ===== 拓扑排序 =====

/**
 * 基于当前边进行拓扑排序，返回节点 ID 的执行顺序
 * 使用 Kahn 算法，检测循环依赖
 */
function topologicalSort(nodes: Node[], edges: Edge[]): string[] {
  const nodeIds = new Set(nodes.map((n) => n.id))
  // 构建邻接表和入度表
  const adjacency = new Map<string, string[]>()
  const inDegree = new Map<string, number>()

  for (const id of nodeIds) {
    adjacency.set(id, [])
    inDegree.set(id, 0)
  }

  for (const edge of edges) {
    if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
      adjacency.get(edge.source)!.push(edge.target)
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
    }
  }

  // 入度为 0 的节点入队
  const queue: string[] = []
  for (const [id, degree] of inDegree) {
    if (degree === 0) queue.push(id)
  }

  const result: string[] = []
  while (queue.length > 0) {
    const current = queue.shift()!
    result.push(current)
    for (const neighbor of adjacency.get(current) ?? []) {
      const newDegree = (inDegree.get(neighbor) ?? 1) - 1
      inDegree.set(neighbor, newDegree)
      if (newDegree === 0) queue.push(neighbor)
    }
  }

  // 如果存在循环依赖，返回部分排序结果（不包含环中节点）
  return result
}

// ===== 多画布 Workflow 类型定义 =====

/** 单个 Workflow 画布的完整状态 */
interface Workflow {
  id: string
  name: string
  nodes: Node[]
  edges: Edge[]
  pipelineOrder: string[]
  messages: ChatMessage[]
  agentLoop: AgentLoopState
  pendingConfirmation: PendingConfirmation | null
}

// ===== Skill 内容版本历史类型 =====

/** 单个 Skill 文件项 */
export interface SkillFileVersion {
  path: string
  content: string
}

/** 版本历史条目 */
export interface SkillContentVersion {
  timestamp: number
  files: SkillFileVersion[]
}

// ===== Store 类型定义 =====

interface FlowStore {
  // 画布状态
  nodes: Node[]
  edges: Edge[]
  onNodesChange: OnNodesChange
  onEdgesChange: OnEdgesChange
  onConnect: OnConnect

  // 执行顺序（拓扑排序）
  pipelineOrder: string[]
  /** 重新计算 pipelineOrder（基于当前 edges 拓扑排序） */
  getPipelineOrder: () => string[]

  // 对话消息
  messages: ChatMessage[]
  addMessage: (msg: ChatMessage) => void
  updateMessage: (id: string, updates: Partial<ChatMessage>) => void

  // Agent Loop 状态
  agentLoop: AgentLoopState
  setAgentLoop: (updates: Partial<AgentLoopState>) => void
  resetAgentLoop: () => void
  /** 取消当前执行（将 isRunning 设为 false） */
  cancelExecution: () => void
  /**
   * 强制重置 Agent Loop 状态（P0 #21 修复）
   *
   * 在 WebSocket 重连场景下使用：
   * 1. 清理所有 flowEngine 监听器（防止监听器泄漏）
   * 2. 重置 agentLoop 状态（isRunning=false, currentNodeId=null）
   * 3. 不丢失已接收的消息（重连前收到的消息保留）
   *
   * 与 cancelExecution 的区别：
   * - cancelExecution 仅重置 store 状态，不清理 flowEngine 监听器
   * - forceResetAgentLoop 同时清理 flowEngine 监听器，确保重连后 UI 可正常发送新消息
   */
  forceResetAgentLoop: () => void

  // 确认请求状态
  pendingConfirmation: PendingConfirmation | null
  /** 收到确认请求时设置状态 */
  setPendingConfirmation: (confirmation: PendingConfirmation | null) => void
  /** 用户确认/拒绝操作，发送 confirm_response 到后端 */
  confirmAction: (requestId: string, approved: boolean) => void

  // 节点状态更新
  setNodeStatus: (nodeId: string, status: 'idle' | 'running' | 'success' | 'error') => void
  setNodeActive: (nodeId: string, isActive: boolean) => void
  resetAllNodeStatus: () => void

  // 边流动状态
  setEdgeFlowing: (edgeId: string, isFlowing: boolean) => void
  /** 设置指定节点之前的所有边的流动状态（BFS 反向遍历） */
  setPrecedingEdgesFlowing: (targetNodeId: string, isFlowing: boolean) => void

  // 添加节点（从工具栏拖拽）
  addNodeFromTemplate: (type: string, position: { x: number; y: number }, data: CustomNodeData) => void

  /** 替换占位节点为具体 Skill 节点 */
  replacePlaceholderNode: (placeholderId: string, replacement: { skillType: string; modelName: string | null }) => void
  /** 移除指定节点 */
  removeNode: (nodeId: string) => void
  /** 更新节点数据 */
  setNodeData: (nodeId: string, data: Record<string, unknown>) => void

  /** 执行 CLI 命令（调用后端 /api/cli/execute，更新节点状态） */
  executeCLI: (nodeId: string) => Promise<void>

  /** 按拓扑顺序运行工作流中的 CLI 节点 */
  runWorkflow: () => Promise<void>

  // 节点配置
  /** 更新节点自定义配置 */
  updateNodeConfig: (nodeId: string, config: Record<string, unknown>) => void
  /** 切换节点启用/禁用状态 */
  toggleNodeEnabled: (nodeId: string) => void
  /** 重置节点配置为默认值 */
  resetNodeConfig: (nodeId: string) => void

  // 多画布 Workflow 管理
  /** 所有 workflow 列表 */
  workflows: Workflow[]
  /** 当前选中的 workflow ID */
  activeWorkflowId: string
  /** 创建新 workflow，返回新 workflow ID */
  createWorkflow: (name?: string) => string
  /** 切换到指定 workflow */
  switchWorkflow: (id: string) => void
  /** 删除指定 workflow（至少保留一个） */
  deleteWorkflow: (id: string) => void
  /** 重命名 workflow */
  renameWorkflow: (id: string, name: string) => void
  /** 导出当前画布为 JSON 文件 */
  exportWorkflow: (id: string) => void
  /** 导入 JSON 为新 workflow，返回 ID 或 null */
  importWorkflow: (json: string) => string | null
  /** 获取当前活跃的 workflow 对象 */
  getActiveWorkflow: () => Workflow | undefined

  // Workflow 管理（兼容旧接口）
  /** 新建 Workflow（创建新画布） */
  newWorkflow: () => void
  /** 保存 Workflow（到 localStorage，保存所有 workflows） */
  saveWorkflow: () => void
  /** 恢复默认 Workflow（重置当前画布为默认） */
  loadDefaultWorkflow: () => void

  // 发送消息（触发 Agent Loop）
  sendMessage: (content: string) => void

  // 当前选中的模型
  /** 当前选中的模型名称 */
  activeModelName: string | null
  /** 设置当前选中的模型名称 */
  setActiveModelName: (name: string | null) => void
  /** 模型连接测试结果 */
  modelTestResult: { success: boolean; message: string } | null
  /** 设置模型连接测试结果 */
  setModelTestResult: (result: { success: boolean; message: string } | null) => void
  /** 模型连接测试中 */
  modelTesting: boolean
  /** 设置模型连接测试中状态 */
  setModelTesting: (testing: boolean) => void

  // 当前活跃会话 ID（用于会话隔离，传递给后端）
  /** 当前活跃会话 ID */
  activeSessionId: string
  /** 设置当前活跃会话 ID */
  setActiveSessionId: (id: string) => void

  // 权限模式（控制 LLM 工具调用权限级别，传递给后端）
  /** 当前权限模式（持久化到 localStorage） */
  permissionMode: PermissionMode
  /** 设置权限模式，同步写入 localStorage */
  setPermissionMode: (mode: PermissionMode) => void

  // 角色选择（发送消息时携带 roleId，后端注入角色 prompt）
  /** 当前选中的角色 ID（空字符串表示默认无角色） */
  selectedRoleId: string
  /** 设置当前选中的角色 ID */
  setSelectedRoleId: (roleId: string) => void

  // 拦截点运行时状态
  /** 拦截点运行时状态映射（key = 拦截点 ID，如 'preprocess'） */
  interceptionPointStates: Record<string, InterceptionPointRuntimeState>
  /** 更新指定拦截点的运行时状态（部分更新） */
  updateInterceptionPointState: (id: string, partial: Partial<InterceptionPointRuntimeState>) => void
  /** 重置所有拦截点运行时状态 */
  resetAllInterceptionPointStates: () => void

  // 拦截点 Skill 拖拽挂载
  /** 将 Skill 添加到指定拦截点的 mountedSkills 列表 */
  addSkillToInterceptionPoint: (interceptionPointId: string, skillId: string) => void
  /** 从指定拦截点的 mountedSkills 列表移除 Skill */
  removeSkillFromInterceptionPoint: (interceptionPointId: string, skillId: string) => void

  // 拦截点执行日志
  /** 拦截点执行日志映射（key = 拦截点 ID） */
  interceptionPointLogs: Record<string, InterceptionPointLogEntry[]>
  /** 添加拦截点执行日志条目 */
  addInterceptionPointLog: (interceptionPointId: string, entry: InterceptionPointLogEntry) => void
  /** 清空拦截点执行日志（不传参则清空所有） */
  clearInterceptionPointLogs: (interceptionPointId?: string) => void

  // 连线数据流摘要
  /** 连线数据流摘要映射（key = edge ID） */
  edgeFlowSummaries: Record<string, EdgeFlowSummary>
  /** 更新连线数据流摘要 */
  updateEdgeFlowSummary: (edgeId: string, summary: EdgeFlowSummary) => void

  // 工作流模板
  /** 当前激活的模板 ID（持久化到 localStorage） */
  activeTemplateId: string | null
  /** 设置当前激活的模板 ID，同步写入 localStorage */
  setActiveTemplateId: (id: string | null) => void
  /** 应用工作流模板，返回应用结果 */
  applyWorkflowTemplate: (template: WorkflowTemplate) => TemplateApplyResult
  /** 用户自定义模板列表（持久化到 localStorage） */
  userTemplates: WorkflowTemplate[]
  /** 添加用户自定义模板 */
  addUserTemplate: (template: WorkflowTemplate) => void
  /** 删除用户自定义模板 */
  removeUserTemplate: (templateId: string) => void

  // Skill 参数编辑
  skillParams: Record<string, Record<string, unknown>>
  /** 获取指定 Skill 的参数（调用 GET /api/skills/:id/params） */
  fetchSkillParams: (skillId: string) => Promise<void>
  /** 更新指定 Skill 的参数（调用 PUT /api/skills/:id/params） */
  updateSkillParams: (skillId: string, params: Record<string, unknown>) => Promise<void>

  // Skill 内容覆盖
  /** 用户编辑的 Skill 内容覆盖映射（skillId → 自定义内容，JSON 字符串包含所有文件） */
  skillContentOverrides: Record<string, string>
  /** 获取指定 Skill 的内容覆盖（返回 undefined 表示未覆盖） */
  getSkillContent: (skillId: string) => string | undefined
  /** 保存指定 Skill 的内容覆盖（本地 store + 尝试同步后端） */
  updateSkillContent: (skillId: string, content: string) => void
  /** 移除指定 Skill 的内容覆盖（恢复默认） */
  removeSkillContentOverride: (skillId: string) => void

  // Skill 内容版本历史
  /** Skill 内容版本历史映射（skillId → 版本列表，最多 20 个） */
  skillContentHistory: Record<string, SkillContentVersion[]>
  /** 保存当前内容到版本历史 */
  saveSkillContentVersion: (skillId: string) => void
  /** 获取指定 Skill 的版本历史 */
  getSkillContentHistory: (skillId: string) => SkillContentVersion[]
  /** 恢复到指定版本 */
  restoreSkillContentVersion: (skillId: string, timestamp: number) => void

  // Agent 编排
  /** Agent 信息列表 */
  agents: AgentInfo[]
  /** 获取 Agent 列表（调用 GET /api/agents） */
  fetchAgents: () => Promise<void>
  /** 配置 Agent 拦截点绑定（调用 POST /api/agents/:id/config） */
  configureAgent: (agentId: string, bindings: Record<string, string[]>) => Promise<void>
  /** 创建 Agent（调用 POST /api/agents，API 不可达时仅本地操作） */
  createAgent: (agent: Omit<AgentInfo, 'id'>) => string
  /** 删除 Agent（调用 DELETE /api/agents/:id，API 不可达时仅本地操作） */
  deleteAgent: (id: string) => void
  /** 更新 Agent（部分更新，仅本地操作） */
  updateAgent: (id: string, partial: Partial<AgentInfo>) => void

  // 工作流 API 导出/导入
  /** 通过 API 导出工作流（调用 GET /api/workflow/export） */
  exportWorkflowToApi: () => Promise<void>
  /** 通过 API 导入工作流（调用 POST /api/workflow/import） */
  importWorkflowFromApi: (data: WorkflowExport) => Promise<boolean>

  // 性能监控
  /** 拦截点性能统计列表 */
  performanceStats: InterceptionPointPerformance[]
  /** 上下文使用趋势数据 */
  contextUsageTrend: ContextUsageDataPoint[]
  /** 从 interceptionPointLogs 和 interceptionPointStates 计算性能统计 */
  computePerformanceStats: () => void

  // 自定义连线管理
  /** 用户自定义连线列表 */
  customEdges: Edge[]
  /** 添加自定义连线 */
  addCustomEdge: (source: string, target: string, label?: string, type?: 'dataFlow' | 'conditional', sourceHandleId?: string, targetHandleId?: string) => void
  /** 移除自定义连线 */
  removeCustomEdge: (edgeId: string) => void
  /** 更新连线标签 */
  updateEdgeLabel: (edgeId: string, label: string) => void

  // 动画演示
  /** 演示动画效果（无需运行工作流），按管道顺序逐个节点设为 running + 前置边 isFlowing */
  demoAnimations: () => void

  // ===== 新增：消息反馈 =====

  /** 消息反馈映射（messageId → 'positive' | 'negative' | null） */
  messageFeedbacks: Record<string, FeedbackAction>
  /** 设置消息反馈 */
  setMessageFeedback: (messageId: string, feedback: FeedbackAction) => void

  // ===== 新增：话题分离状态 =====

  /** 话题分离进行中 */
  isTopicSplitting: boolean
  /** 设置话题分离状态 */
  setTopicSplitting: (splitting: boolean) => void

  // ===== 新增：撤销 =====

  /** 撤销到指定轮次（链式回退），返回被回退的用户消息内容 */
  undoToRound: (targetRound: number) => string | null

  // ===== 新增：D-021 WebSocket 事件状态 =====

  /** MCP 服务器状态映射（serverName → status） */
  mcpServerStatuses: Record<string, 'disconnected' | 'connecting' | 'connected' | 'error'>
  /** 更新指定 MCP 服务器的状态 */
  updateMcpServerStatus: (serverName: string, status: 'disconnected' | 'connecting' | 'connected' | 'error') => void
  /** MCP 工具列表是否需要刷新 */
  mcpToolsStale: boolean
  /** 设置 MCP 工具列表是否需要刷新 */
  setMcpToolsStale: (stale: boolean) => void
  /** Checkpoint 进度信息（0-100） */
  checkpointProgress: number | null
  /** 设置 Checkpoint 进度 */
  setCheckpointProgress: (progress: number | null) => void
  /** Checkpoint 错误信息 */
  checkpointError: string | null
  /** 设置 Checkpoint 错误信息 */
  setCheckpointError: (error: string | null) => void

  // 画布撤销/重做历史栈
  /** 画布撤销/重做历史栈 */
  canvasHistory: {
    past: Array<{ nodes: Node[], edges: Edge[] }>
    future: Array<{ nodes: Node[], edges: Edge[] }>
  }
  /** 将当前 nodes/edges 快照推入 past，清空 future（限制 past 最大长度 50） */
  pushCanvasHistory: () => void
  /** 将外部传入的快照推入 past，清空 future（用于拖拽场景，保存拖拽前状态） */
  pushCanvasSnapshot: (snapshot: { nodes: Node[], edges: Edge[] }) => void
  /** 撤销：从 past 弹出最近状态，将当前状态推入 future，恢复 nodes/edges */
  undo: () => void
  /** 重做：从 future 弹出最近状态，将当前状态推入 past，恢复 nodes/edges */
  redo: () => void

  // 画布对齐配置
  /** 对齐配置（持久化到 localStorage） */
  alignmentConfig: AlignmentConfig
  /** 设置对齐配置（同步写入 localStorage） */
  setAlignmentConfig: (config: Partial<AlignmentConfig>) => void
  /** 切换网格对齐开关 */
  toggleGridSnap: () => void
  /** 切换 Smart Guides 开关 */
  toggleSmartGuides: () => void

  // 对齐辅助线状态
  /** 当前显示的对齐辅助线列表（拖拽时实时更新） */
  alignmentGuides: AlignmentGuide[]
  /** 设置当前对齐辅助线 */
  setAlignmentGuides: (guides: AlignmentGuide[]) => void
  /** 清除对齐辅助线 */
  clearAlignmentGuides: () => void
}

// ===== 初始状态 =====

const initialAgentLoop: AgentLoopState = {
  isRunning: false,
  currentNodeId: null,
  completedNodeIds: [],
  flowingEdgeIds: [],
}

/** 拦截点运行时状态默认值 */
const defaultInterceptionPointState: InterceptionPointRuntimeState = {
  status: 'idle',
  iterationCount: 0,
  contextWindowUsage: null,
  toolCallCount: 0,
  errorCount: 0,
  lastExecutedAt: null,
  checkpointStatus: null,
  forkAgentStatus: null,
}

/** 将当前画布状态保存到对应的 workflow 对象中，返回更新后的 workflows 数组 */
function saveCurrentToWorkflows(state: FlowStore): Workflow[] {
  const updated = [...state.workflows]
  const currentIdx = updated.findIndex((w) => w.id === state.activeWorkflowId)
  if (currentIdx >= 0) {
    const current = updated[currentIdx]!
    updated[currentIdx] = {
      id: current.id,
      name: current.name,
      // 清除 selected 状态后再保存 — selected 是瞬态 UI 状态，不应持久化到 localStorage
      // 同时清除运行时状态（isActive/status/isFlowing）— 运行时状态不应持久化
      nodes: state.nodes.map((n) => ({
        ...n,
        selected: false,
        data: {
          ...n.data,
          isActive: false,     // 运行时状态不应持久化
          status: 'idle',      // 运行时状态不应持久化
        },
      })),
      edges: state.edges.map((e) => ({
        ...e,
        data: {
          ...(e.data as Record<string, unknown> ?? {}),
          isFlowing: false,    // 运行时状态不应持久化
        },
      })),
      pipelineOrder: state.pipelineOrder,
      messages: [],
      agentLoop: initialAgentLoop,
      pendingConfirmation: null,
    }
  }
  return updated
}

// ===== 创建 Store =====


// 从 localStorage 恢复已保存的 Workflows（优先使用新 key，向后兼容旧 key）
function loadInitialWorkflows(): { workflows: Workflow[]; activeWorkflowId: string } {
  const savedMulti = localStorage.getItem('evo-forge-workflows')
  if (savedMulti) {
    try {
      const parsed = JSON.parse(savedMulti)
      if (parsed.workflows && Array.isArray(parsed.workflows) && parsed.workflows.length > 0) {
        const cleanedWorkflows = parsed.workflows.map((w: Workflow) => ({
          ...w,
          // 清除节点的 selected 状态，避免页面刷新后节点仍被选中
          // 同时清除运行时状态（isActive/status/isFlowing）— 刷新后不应残留
          nodes: w.nodes.map((n: Node) => ({
            ...n,
            selected: false,
            data: {
              ...n.data,
              isActive: false,     // 清除运行时激活状态 — 刷新后不应残留
              status: 'idle',      // 清除运行时执行状态 — 刷新后不应残留
            },
          })),
          edges: w.edges.map((e: Edge) => ({
            ...e,
            data: {
              ...(e.data as Record<string, unknown> ?? {}),
              isFlowing: false,    // 清除运行时流动状态 — 刷新后不应残留
            },
          })),
          messages: [],
          agentLoop: initialAgentLoop,
          pendingConfirmation: null,
        }))
        return {
          workflows: cleanedWorkflows,
          activeWorkflowId: parsed.activeWorkflowId || parsed.workflows[0].id,
        }
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 解析 evo-forge-workflows 失败:', err)
    }
  }

  // 向后兼容：尝试旧的单画布格式
  const savedSingle = localStorage.getItem('evo-forge-workflow')
  if (savedSingle) {
    try {
      const parsed = JSON.parse(savedSingle)
      if (parsed.nodes && parsed.edges) {
        const defaultWorkflow: Workflow = {
          id: 'workflow-default',
          name: 'Claude Code 管道',
          // 清除节点的 selected 状态，避免页面刷新后节点仍被选中
          // 同时清除运行时状态（isActive/status）— 刷新后不应残留
          nodes: parsed.nodes.map((n: Node) => ({
            ...n,
            selected: false,
            data: {
              ...n.data,
              isActive: false,     // 清除运行时激活状态 — 刷新后不应残留
              status: 'idle',      // 清除运行时执行状态 — 刷新后不应残留
            },
          })),
          // 清除边的运行时流动状态 — 刷新后不应残留
          edges: (parsed.edges as Edge[]).map((e: Edge) => ({
            ...e,
            data: {
              ...(e.data as Record<string, unknown> ?? {}),
              isFlowing: false,    // 清除运行时流动状态 — 刷新后不应残留
            },
          })),
          pipelineOrder: parsed.pipelineOrder || topologicalSort(parsed.nodes, parsed.edges),
          messages: [],
          agentLoop: initialAgentLoop,
          pendingConfirmation: null,
        }
        return { workflows: [defaultWorkflow], activeWorkflowId: defaultWorkflow.id }
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 解析旧格式 evo-forge-workflow 失败:', err)
    }
  }

  // 没有任何保存数据，使用默认画布（动态生成）
  const { nodes: defaultNodes, edges: defaultEdges } = createDefaultLayout()
  const defaultWorkflow: Workflow = {
    id: 'workflow-default',
    name: 'Claude Code 管道',
    nodes: defaultNodes,
    edges: defaultEdges,
    pipelineOrder: topologicalSort(defaultNodes, defaultEdges),
    messages: [],
    agentLoop: initialAgentLoop,
    pendingConfirmation: null,
  }
  return { workflows: [defaultWorkflow], activeWorkflowId: defaultWorkflow.id }
}

const { workflows: initialWorkflows, activeWorkflowId: initialActiveId } = loadInitialWorkflows()
const activeWorkflow = initialWorkflows.find((w) => w.id === initialActiveId) ?? initialWorkflows[0]!

/** 从 localStorage 读取持久化的模板 ID */
function loadActiveTemplateId(): string | null {
  try {
    return localStorage.getItem('evo-forge-active-template')
  } catch (err) {
    // P1-3 修复：空 catch 块添加日志
    console.warn('[FlowStore] 读取 evo-forge-active-template 失败:', err)
    return null
  }
}

/** 从 localStorage 读取用户自定义模板 */
function loadUserTemplates(): WorkflowTemplate[] {
  try {
    const raw = localStorage.getItem('evo-forge-user-templates')
    if (!raw) return []
    return JSON.parse(raw) as WorkflowTemplate[]
  } catch (err) {
    // P1-3 修复：空 catch 块添加日志
    console.warn('[FlowStore] 读取 evo-forge-user-templates 失败:', err)
    return []
  }
}

/** 保存用户自定义模板到 localStorage */
function saveUserTemplates(templates: WorkflowTemplate[]): void {
  try {
    localStorage.setItem('evo-forge-user-templates', JSON.stringify(templates))
  } catch (err) {
    // P1-3 修复：空 catch 块添加日志 + localStorage 满时提示
    if (err instanceof DOMException && err.name === 'QuotaExceededError') {
      console.warn('[FlowStore] localStorage 已满，保存用户模板失败。请清理浏览器存储空间。')
    } else {
      console.warn('[FlowStore] 保存用户模板到 localStorage 失败:', err)
    }
  }
}

/** 节点位置变化防抖保存定时器 */
let nodeChangeSaveTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 降级构建本地主 Agent 信息
 *
 * 当 API 不可达或返回错误时，从当前画布的拦截点节点构建主 Agent 信息，
 * 确保面板始终至少显示主 Agent 卡片。
 */
function buildLocalMainAgent(
  get: () => FlowStore,
  set: (partial: Partial<FlowStore> | ((state: FlowStore) => Partial<FlowStore>)) => void,
): void {
  const state = get()
  // 从当前画布节点中提取拦截点绑定信息
  const interceptionPointBindings: Record<string, string[]> = {}
  for (const node of state.nodes) {
    const data = node.data as InterceptionPointNodeData
    if (data.category === 'interceptionPoint' && data.interceptionPointId) {
      interceptionPointBindings[data.interceptionPointId] = data.mountedSkills ?? []
    }
  }

  const mainAgent: AgentInfo = {
    id: 'main',
    name: '主 Agent',
    type: 'main',
    status: state.agentLoop.isRunning ? 'running' : 'idle',
    interceptionPointBindings,
  }

  set({ agents: [mainAgent] })
}

export const useFlowStore = create<FlowStore>((set, get) => ({
  // 画布状态（从活跃 workflow 派生）
  nodes: activeWorkflow.nodes,
  edges: activeWorkflow.edges,

  // 执行顺序（初始化时从活跃 workflow 恢复）
  pipelineOrder: activeWorkflow.pipelineOrder,

  getPipelineOrder: () => {
    const { nodes, edges } = get()
    const order = topologicalSort(nodes, edges)
    set({ pipelineOrder: order })
    return order
  },

  onNodesChange: (changes) => {
    const newNodes = applyNodeChanges(changes, get().nodes)

    // � 修复框选误选 bug（UI-8 根因修复）：
    // 根因：在受控模式下，React Flow 的 resetSelectedElements 使用内部 store 的 nodes
    // 来判断哪些节点需要取消选中，但内部 store 的 nodes 可能没有及时更新
    // （因为 StoreUpdater 的 useEffect 是异步的）。
    // 同时，getSelectionChanges 中 item.selected === undefined && !willBeSelected 条件
    // 会跳过 selected=undefined 的节点的 deselect 变更。
    // 修复：确保所有节点都有明确的 selected 属性（true 或 false，而不是 undefined），
    // 这样 adoptUserNodes 重建 nodeLookup 时，internalNode.selected 就不会是 undefined，
    // getSelectionChanges 就能正确地生成 deselect 变更。
    // Ensure ALL nodes always have explicit selected (true|false), not undefined.
    // This prevents getSelectionChanges from skipping deselection changes
    // when item.selected === undefined && !willBeSelected.
    for (let i = 0; i < newNodes.length; i++) {
      const node = newNodes[i]!
      if (node.selected === undefined) {
        newNodes[i] = { ...node, selected: false }
      }
    }

    // 🔧 修复框选误选 bug（UI-8 补充）：确保节点保留完整的 measured 属性
    // React Flow v12 的 getNodesInside 中 forceInitialRender = !node.internals.handleBounds
    // 当 handleBounds 为 undefined 时，节点被强制视为"在选区内"
    // handleBounds 在 adoptUserNodes > parseHandles 中设置：
    // parseHandles 在 !userNode.handles && !userNode.measured 时返回 undefined
    // 因此必须确保 measured 及其 width/height 始终有效
    // Ensure measured/width/height are always preserved from previous node state.
    // This prevents handleBounds from becoming undefined in adoptUserNodes > parseHandles,
    // which would cause forceInitialRender=true in getNodesInside, making the node
    // always included in box selection regardless of position.
    const prevNodes = get().nodes
    const isAddChange = new Set(changes.filter(c => c.type === 'add').map(c => (c as { type: 'add'; item: { id: string } }).item.id))
    for (let i = 0; i < newNodes.length; i++) {
      const newNode = newNodes[i]!
      // 新增节点尚未测量，跳过
      if (isAddChange.has(newNode.id)) continue
      const prevNode = prevNodes.find((n) => n.id === newNode.id)
      if (!prevNode) continue

      const needsMeasuredFix = !newNode.measured ||
        !newNode.measured.width || !newNode.measured.height
      const needsDimensionFix = !newNode.width || !newNode.height

      if ((needsMeasuredFix || needsDimensionFix) &&
          prevNode.measured?.width && prevNode.measured?.height) {
        newNodes[i] = {
          ...newNode,
          measured: newNode.measured && !needsMeasuredFix
            ? newNode.measured
            : prevNode.measured,
          width: newNode.width ?? prevNode.measured.width,
          height: newNode.height ?? prevNode.measured.height,
        }
      }
    }

    // Clear stale dragging property — nodes with dragging=true are always included
    // in getNodesInside selection results, causing incorrect box selection.
    const positionChanges = new Map(
      changes
        .filter(c => c.type === 'position')
        .map(c => [c.id, c])
    )
    for (let i = 0; i < newNodes.length; i++) {
      const node = newNodes[i]!
      if (node.dragging) {
        const posChange = positionChanges.get(node.id)
        // Only clear dragging when there's an explicit dragging=false in the position change.
        // Using === false (not !== true) to avoid clearing during active drags where
        // dragging might be undefined (not yet set to true for this frame).
        if (!posChange || posChange.dragging === false) {
          newNodes[i] = { ...node, dragging: false }
        }
      }
    }

    set({ nodes: newNodes })
    // P2-13 修复：仅在节点增删/类型变化时重算拓扑排序，位置变化跳过
    const needsTopologyUpdate = changes.some(
      (c) => c.type === 'add' || c.type === 'remove' || c.type === 'replace'
    )
    if (needsTopologyUpdate) {
      const newOrder = topologicalSort(newNodes, get().edges)
      set({ pipelineOrder: newOrder })
    }

    // 检测是否有需要持久化的变化，触发防抖保存到 localStorage
    // position: 节点拖拽；add/remove: 节点增删；select 不保存（瞬态 UI 状态）
    const needsSave = changes.some(
      (c) => c.type === 'position' || c.type === 'add' || c.type === 'remove'
    )
    if (needsSave) {
      if (nodeChangeSaveTimer) {
        clearTimeout(nodeChangeSaveTimer)
      }
      nodeChangeSaveTimer = setTimeout(() => {
        get().saveWorkflow()
        nodeChangeSaveTimer = null
      }, 500)
    }
  },

  onEdgesChange: (changes) => {
    const newEdges = applyEdgeChanges(changes, get().edges)
    set({ edges: newEdges })
    // 边变化更新拓扑排序
    const newOrder = topologicalSort(get().nodes, newEdges)
    set({ pipelineOrder: newOrder })
    // 边增删也需要持久化
    const needsSave = changes.some((c) => c.type === 'add' || c.type === 'remove')
    if (needsSave) {
      get().saveWorkflow()
    }
  },

  onConnect: (connection) => {
    const newEdges = addEdge(
      {
        ...connection,
        type: 'messageEdge',
        markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: '#4a9eff' },
        style: { stroke: '#4a9eff', strokeWidth: 2 },
      },
      get().edges,
    )
    set({ edges: newEdges })
    // 新连线更新拓扑排序
    const newOrder = topologicalSort(get().nodes, newEdges)
    set({ pipelineOrder: newOrder })
    // 新连线需要持久化
    get().saveWorkflow()
  },

  // 多画布状态
  workflows: initialWorkflows,
  activeWorkflowId: initialActiveId,

  // 对话消息（不从 Workflow 恢复，由 ChatPanel 从 evo-forge-sessions 统一管理）
  // P1-6 修复说明：消息的唯一数据源是 ChatPanel 的 evo-forge-sessions (localStorage)
  // useFlowStore.messages 仅作为运行时缓存，由 ChatPanel 在初始化/切换会话时同步
  // flowEngine 通过 addMessage/updateMessage 写入 store，ChatPanel 监听 messages 变化写回 localStorage
  messages: [],

  addMessage: (msg) => {
    set((state) => ({ messages: [...state.messages, msg] }))
  },

  updateMessage: (id, updates) => {
    set((state) => ({
      messages: state.messages.map((m) =>
        m.id === id ? { ...m, ...updates } : m,
      ),
    }))
  },

  // Agent Loop 状态（不从 Workflow 恢复，运行时状态不应跨会话持久化）
  agentLoop: initialAgentLoop,

  setAgentLoop: (updates) => {
    set((state) => ({
      agentLoop: { ...state.agentLoop, ...updates },
    }))
  },

  resetAgentLoop: () => {
    set({ agentLoop: initialAgentLoop })
  },

  // 取消当前执行
  cancelExecution: () => {
    const state = get()
    if (!state.agentLoop.isRunning) return
    // 重置运行状态
    set({
      agentLoop: {
        ...state.agentLoop,
        isRunning: false,
        currentNodeId: null,
      },
    })
    // 重置所有节点状态
    state.resetAllNodeStatus()
    console.info('[FlowStore] 执行已取消')
  },

  // P0 #21 修复：强制重置 Agent Loop 状态（WebSocket 重连场景）
  forceResetAgentLoop: () => {
    const state = get()
    if (!state.agentLoop.isRunning) return

    // 1. 清理所有 flowEngine 监听器（防止监听器泄漏）
    cleanupFlowEngineListeners()

    // 2. 重置 agentLoop 状态（不丢失已接收的消息）
    set({
      agentLoop: {
        isRunning: false,
        currentNodeId: null,
        completedNodeIds: [],
        flowingEdgeIds: [],
      },
    })

    // 3. 重置所有节点状态
    state.resetAllNodeStatus()

    console.info('[FlowStore] Agent Loop 已强制重置（WebSocket 重连恢复）')
  },

  // 确认请求状态（不从 Workflow 恢复，运行时状态不应跨会话持久化）
  pendingConfirmation: null,

  setPendingConfirmation: (confirmation) => {
    set({ pendingConfirmation: confirmation })
  },

  confirmAction: (requestId, approved) => {
    // 通过 WebSocket 发送确认响应
    // 格式需与后端一致：{ requestId, decision: 'allow' | 'deny' }
    wsClient.send('interactive:confirm_response', { requestId, decision: approved ? 'allow' : 'deny' })
    // 清除待确认状态
    set({ pendingConfirmation: null })
  },

  // 节点状态更新
  setNodeStatus: (nodeId, status) => {
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, data: { ...n.data, status } }
          : n,
      ),
    }))
  },

  setNodeActive: (nodeId, isActive) => {
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, data: { ...n.data, isActive } }
          : n,
      ),
    }))
  },

  resetAllNodeStatus: () => {
    set((state) => ({
      nodes: state.nodes.map((n) => ({
        ...n,
        selected: false,
        data: { ...n.data, isActive: false, status: 'idle' },
      })),
      edges: state.edges.map((e) => ({
        ...e,
        data: { ...(e.data as Record<string, unknown> ?? {}), isFlowing: false },
        style: {
          ...(e.style ?? {}),
          stroke: 'var(--color-text-tertiary)',
          strokeWidth: 1.5,
        },
      })),
      interceptionPointStates: {},
    }))
  },

  // 边流动状态
  setEdgeFlowing: (edgeId, isFlowing) => {
    set((state) => ({
      edges: state.edges.map((e) => {
        if (e.id !== edgeId) return e
        const prevStyle = e.style ?? {}
        return {
          ...e,
          data: { ...(e.data as Record<string, unknown> ?? {}), isFlowing },
          style: {
            ...prevStyle,
            stroke: isFlowing ? '#fbbf24' : (prevStyle.stroke as string | undefined) ?? '#4a9eff',
            strokeWidth: isFlowing ? 3 : 2,
          },
        }
      }),
    }))
  },

  /** 设置指定节点之前的所有边的流动状态（BFS 反向遍历，批量更新）
   *  仅沿主流程边回溯，跳过循环回边（-loop）和错误恢复边（-error），
   *  避免因回溯穿越循环/分支导致整张图所有边都被点亮。
   */
  setPrecedingEdgesFlowing: (targetNodeId, isFlowing) => {
    const state = get()
    const visited = new Set<string>()
    const flowingEdgeIds = new Set<string>()

    // 判断是否为主流程边：排除循环回边和错误恢复边
    const isMainFlowEdge = (edgeId: string): boolean => {
      return !edgeId.endsWith('-loop') && !edgeId.endsWith('-error')
    }

    // BFS：从 targetNodeId 反向遍历，仅沿主流程边收集前置边 ID
    const queue = [targetNodeId]
    while (queue.length > 0) {
      const currentId = queue.shift()!
      if (visited.has(currentId)) continue
      visited.add(currentId)

      for (const edge of state.edges) {
        if (edge.target === currentId && isMainFlowEdge(edge.id)) {
          flowingEdgeIds.add(edge.id)
          if (!visited.has(edge.source)) {
            queue.push(edge.source)
          }
        }
      }
    }

    // 批量更新所有前置边的 isFlowing 状态
    if (flowingEdgeIds.size > 0) {
      set((s) => ({
        edges: s.edges.map((e) => {
          if (!flowingEdgeIds.has(e.id)) return e
          const prevStyle = e.style ?? {}
          return {
            ...e,
            data: { ...(e.data as Record<string, unknown> ?? {}), isFlowing },
            style: {
              ...prevStyle,
              stroke: isFlowing ? 'var(--color-accent)' : (prevStyle.stroke as string | undefined) ?? 'var(--color-text-tertiary)',
              strokeWidth: isFlowing ? 2 : 1.5,
            },
          }
        }),
      }))
    }
  },

  // 添加节点
  addNodeFromTemplate: (type, position, data) => {
    get().pushCanvasHistory()
    const id = `${type}-${Date.now()}`

    // CLI 节点使用专用默认数据
    const nodeData = type === 'cliNode'
      ? {
          label: 'CLI 工具',
          description: '执行外部 CLI 命令',
          category: 'function' as const,
          funcType: 'cli' as const,
          icon: 'terminal',
          color: 'var(--color-success)',
          isActive: false,
          status: 'idle' as const,
          command: '',
          args: [] as string[],
          workingDir: '',
          env: {} as Record<string, string>,
          output: '',
          isOutputExpanded: false,
        } satisfies CLINodeData
      : data

    const newNode: Node = {
      id,
      type,
      position,
      data: nodeData,
    }
    const newNodes = [...get().nodes, newNode]
    set({ nodes: newNodes })
    // 新节点可能影响拓扑排序
    const newOrder = topologicalSort(newNodes, get().edges)
    set({ pipelineOrder: newOrder })
  },

  // 替换占位节点为具体 Skill 节点
  replacePlaceholderNode: (placeholderId, replacement) => {
    get().pushCanvasHistory()
    set((state) => {
      const nodeIdx = state.nodes.findIndex((n) => n.id === placeholderId)
      if (nodeIdx < 0) return state

      const oldNode = state.nodes[nodeIdx]!
      const oldData = oldNode.data as SkillNodeData

      // 从 useSkillRegistryStore 获取 Skill 信息
      const skillEntry = useSkillRegistryStore.getState().getSkillById(
        useSkillRegistryStore.getState().entries.find(
          (e) => (e.subType ?? e.manifest.id) === replacement.skillType
        )?.manifest.id ?? replacement.skillType
      )

      // 获取阶段颜色
      const phase = skillEntry?.manifest.phase ?? oldData.phase
      const phaseConfig = PHASE_CONFIGS.find((c) => c.phase === phase)
      const color = phaseConfig?.color ?? oldData.color

      const newNode: Node = {
        ...oldNode,
        data: {
          ...oldData,
          label: skillEntry?.manifest.label ?? replacement.skillType,
          description: skillEntry?.manifest.description ?? '',
          skillType: replacement.skillType,
          icon: skillEntry?.manifest.icon ?? replacement.skillType,
          color,
          isPlaceholder: false,
          modelName: replacement.modelName,
          phase,
        },
      }

      const newNodes = [...state.nodes]
      newNodes[nodeIdx] = newNode
      const newOrder = topologicalSort(newNodes, state.edges)
      return { nodes: newNodes, pipelineOrder: newOrder }
    })
  },

  // 移除指定节点
  removeNode: (nodeId) => {
    get().pushCanvasHistory()
    set((state) => {
      const newNodes = state.nodes.filter((n) => n.id !== nodeId)
      const newEdges = state.edges.filter((e) => e.source !== nodeId && e.target !== nodeId)
      const newOrder = topologicalSort(newNodes, newEdges)
      return { nodes: newNodes, edges: newEdges, pipelineOrder: newOrder }
    })
  },

  // 更新节点数据
  setNodeData: (nodeId, data) => {
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, ...data } } : n
      ),
    }))
  },

  // 执行 CLI 命令
  executeCLI: async (nodeId) => {
    const node = get().nodes.find(n => n.id === nodeId)
    if (!node || node.type !== 'cliNode') return

    const data = node.data as CLINodeData

    // 更新节点状态为 running
    get().setNodeData(nodeId, { status: 'running', output: '' })

    try {
      const response = await fetch('/api/cli/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({

          command: data.command,
          args: data.args,
          workingDir: data.workingDir,
          env: data.env,
        } as CLIExecuteRequest),
      })

      const result: CLIExecuteResponse = await response.json()

      if (result.success) {
        get().setNodeData(nodeId, {
          status: 'success',
          output: result.output,
        })
      } else {
        get().setNodeData(nodeId, {
          status: 'error',
          output: result.error ?? result.output,
        })
      }
    } catch (error) {
      get().setNodeData(nodeId, {
        status: 'error',
        output: `CLI 执行失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  },

  // 按拓扑顺序运行工作流中的节点
  // D-012 修复：扩展执行逻辑，支持 CLI 节点 + LLM 节点 + 条件节点
  runWorkflow: async () => {
    const state = get()
    const { nodes, edges, pipelineOrder } = state

    // 从 pipelineOrder 中筛选出可执行节点：
    // 1. cliNode — CLI 工具节点
    // 2. skillNode（带 skillType）— LLM/Skill 节点
    // 3. interceptionPointNode（interceptionPointId==='decide'）— 条件判断节点
    const executableNodeIds = pipelineOrder.filter(id => {
      const node = nodes.find(n => n.id === id)
      if (!node) return false
      if (node.type === 'cliNode') return true
      // skillNode 带 skillType 的视为 LLM 节点
      if (node.type === 'skillNode') {
        const data = node.data as SkillNodeData
        return !!data.skillType
      }
      // interceptionPointNode 中 decide 拦截点视为条件节点
      if (node.type === 'interceptionPointNode') {
        const data = node.data as InterceptionPointNodeData
        return data.interceptionPointId === 'decide'
      }
      return false
    })

    if (executableNodeIds.length === 0) return

    // 设置 Agent Loop 为运行中
    get().setAgentLoop({
      isRunning: true,
      currentNodeId: null,
      completedNodeIds: [],
      flowingEdgeIds: [],
    })

    // 按拓扑顺序逐个执行节点
    for (const nodeId of executableNodeIds) {
      const node = nodes.find(n => n.id === nodeId)
      if (!node) continue

      // 设置当前节点为活跃
      get().setAgentLoop({ currentNodeId: nodeId })
      get().setNodeActive(nodeId, true)
      // 设置前驱边为流动状态
      get().setPrecedingEdgesFlowing(nodeId, true)

      // 根据节点类型执行不同逻辑
      if (node.type === 'cliNode') {
        // ===== CLI 节点执行 =====
        const data = node.data as CLINodeData

        // 跳过没有配置命令的节点
        if (!data.command || data.command.trim() === '') {
          get().setNodeData(nodeId, {
            status: 'error',
            output: '未配置 CLI 命令，请双击节点编辑命令',
          })
          // 标记完成
          get().setNodeActive(nodeId, false)
          get().setPrecedingEdgesFlowing(nodeId, false)
          const completedIds = get().agentLoop.completedNodeIds
          if (!completedIds.includes(nodeId)) {
            get().setAgentLoop({ completedNodeIds: [...completedIds, nodeId] })
          }
          // 执行失败，停止后续节点
          console.warn(`[runWorkflow] CLI 节点 ${nodeId} 未配置命令，停止后续执行`)
          break
        }

        // 执行 CLI 命令
        await get().executeCLI(nodeId)

        // 检查执行结果
        const updatedNode = get().nodes.find(n => n.id === nodeId)
        const updatedData = updatedNode?.data as CLINodeData

        // 标记完成
        get().setNodeActive(nodeId, false)
        get().setPrecedingEdgesFlowing(nodeId, false)
        const completedIds = get().agentLoop.completedNodeIds
        if (!completedIds.includes(nodeId)) {
          get().setAgentLoop({ completedNodeIds: [...completedIds, nodeId] })
        }

        // 如果执行失败，停止后续节点执行
        if (updatedData?.status === 'error') {
          console.warn(`[runWorkflow] CLI 节点 ${nodeId} 执行失败，停止后续执行`)
          break
        }
      } else if (node.type === 'skillNode') {
        // ===== LLM/Skill 节点执行 =====
        // 通过 WebSocket 发送 chat 消息触发 Agent Loop
        const data = node.data as SkillNodeData
        const skillType = data.skillType
        if (!skillType) continue

        get().setNodeStatus(nodeId, 'running')

        try {
          // 构造触发 Agent Loop 的消息
          const prompt = data.config?.prompt as string | undefined
            || `执行 Skill: ${data.label || skillType}`
          wsClient.send('chat:message', {
            sessionId: get().activeSessionId,
            content: prompt,
            skillType,
            permissionMode: get().permissionMode,
          })
          // LLM 节点执行是异步的，由 WebSocket 事件驱动状态更新
          // 等待一小段时间让后端处理
          await new Promise(resolve => setTimeout(resolve, 500))
          get().setNodeStatus(nodeId, 'success')
        } catch (error) {
          console.warn(`[runWorkflow] LLM 节点 ${nodeId} 执行失败:`, error)
          get().setNodeStatus(nodeId, 'error')
        }

        // 标记完成
        get().setNodeActive(nodeId, false)
        get().setPrecedingEdgesFlowing(nodeId, false)
        const completedIds = get().agentLoop.completedNodeIds
        if (!completedIds.includes(nodeId)) {
          get().setAgentLoop({ completedNodeIds: [...completedIds, nodeId] })
        }
      } else if (node.type === 'interceptionPointNode') {
        // ===== 条件节点执行 =====
        const data = node.data as InterceptionPointNodeData
        if (data.interceptionPointId !== 'decide') continue

        get().setNodeStatus(nodeId, 'running')

        try {
          // 评估条件：根据 loopCondition 和当前迭代次数判断是否继续循环
          const maxIterations = data.maxIterations ?? 50
          const currentState = get().interceptionPointStates['decide']
          const currentIteration = currentState?.iterationCount ?? 0
          const loopCondition = data.loopCondition ?? 'max_iterations'

          let shouldContinue = false
          if (loopCondition === 'max_iterations') {
            shouldContinue = currentIteration < maxIterations
          } else if (loopCondition === 'always') {
            shouldContinue = true
          } else if (loopCondition === 'never') {
            shouldContinue = false
          } else {
            // 自定义条件：默认按 max_iterations 处理
            shouldContinue = currentIteration < maxIterations
          }

          // 更新 decide 拦截点状态
          get().updateInterceptionPointState('decide', {
            status: shouldContinue ? 'running' : 'success',
            iterationCount: currentIteration + 1,
            lastExecutedAt: Date.now(),
          })

          // 更新节点数据中的继续原因
          get().setNodeData(nodeId, {
            lastContinueReason: shouldContinue
              ? `继续循环（迭代 ${currentIteration + 1}/${maxIterations}）`
              : `停止循环（已达到 ${maxIterations} 次迭代）`,
          })

          get().setNodeStatus(nodeId, shouldContinue ? 'success' : 'success')
        } catch (error) {
          console.warn(`[runWorkflow] 条件节点 ${nodeId} 执行失败:`, error)
          get().setNodeStatus(nodeId, 'error')
        }

        // 标记完成
        get().setNodeActive(nodeId, false)
        get().setPrecedingEdgesFlowing(nodeId, false)
        const completedIds = get().agentLoop.completedNodeIds
        if (!completedIds.includes(nodeId)) {
          get().setAgentLoop({ completedNodeIds: [...completedIds, nodeId] })
        }
      }
    }

    // 完成
    get().setAgentLoop({
      isRunning: false,
      currentNodeId: null,
    })

    // 1 秒后重置所有节点状态
    setTimeout(() => {
      get().resetAllNodeStatus()
    }, 1000)
  },

  // 更新节点配置
  updateNodeConfig: (nodeId, config) => {
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, data: { ...n.data, config } }
          : n,
      ),
    }))
    // 传导到后端
    const node = get().nodes.find((n) => n.id === nodeId)
    if (node) {
      const skillType = (node.data as SkillNodeData).skillType
      if (skillType) {
        wsClient.updateSkillConfig(skillType, config).catch((err) => {
          console.warn('[FlowStore] 更新 Skill 配置到后端失败:', err)
        })
      }
    }
  },

  // 切换节点启用/禁用
  toggleNodeEnabled: (nodeId) => {
    set((state) => ({
      nodes: state.nodes.map((n) => {
        if (n.id !== nodeId) return n
        const currentEnabled = (n.data as Record<string, unknown>).enabled !== false
        return { ...n, data: { ...n.data, enabled: !currentEnabled } }
      }),
    }))
    // 传导到后端：更新禁用列表
    const node = get().nodes.find((n) => n.id === nodeId)
    if (node) {
      const skillType = (node.data as SkillNodeData).skillType
      if (skillType) {
        const isEnabled = (node.data as Record<string, unknown>).enabled !== false
        // 切换后状态取反
        const willBeEnabled = !isEnabled
        const currentDisabled = get().nodes
          .filter((n) => {
            const data = n.data as Record<string, unknown>
            return data.enabled === false && (data as SkillNodeData).skillType
          })
          .map((n) => (n.data as SkillNodeData).skillType!)
        const newDisabled = willBeEnabled
          ? currentDisabled.filter((s) => s !== skillType)
          : [...currentDisabled, skillType]
        wsClient.updatePipelineConfig({ disabledSkills: newDisabled }).catch((err) => {
          console.warn('[FlowStore] 更新禁用列表到后端失败:', err)
        })
      }
    }
  },

  // 重置节点配置为默认值
  resetNodeConfig: (nodeId) => {
    set((state) => ({
      nodes: state.nodes.map((n) => {
        if (n.id !== nodeId) return n
        const data = n.data as Record<string, unknown>
        const skillType = data.skillType as string | undefined
        const defaults = skillType ? getSkillDefaults(skillType) : {}
        return { ...n, data: { ...n.data, config: defaults } }
      }),
    }))
    // 传导到后端
    const node = get().nodes.find((n) => n.id === nodeId)
    if (node) {
      const skillType = (node.data as SkillNodeData).skillType
      const defaults = skillType ? getSkillDefaults(skillType) : {}
      if (skillType) {
        wsClient.updateSkillConfig(skillType, defaults).catch((err) => {
          console.warn('[FlowStore] 重置 Skill 配置到后端失败:', err)
        })
      }
    }
  },

  // ===== 多画布 Workflow 管理 =====

  // 创建新 workflow，返回新 workflow ID
  createWorkflow: (name?: string) => {
    const id = `workflow-${Date.now()}`
    const newWorkflow: Workflow = {
      id,
      name: name || `Workflow ${get().workflows.length + 1}`,
      nodes: [],
      edges: [],
      pipelineOrder: [],
      messages: [],
      agentLoop: initialAgentLoop,
      pendingConfirmation: null,
    }
    // 保存当前画布状态到当前 workflow
    const state = get()
    const updated = saveCurrentToWorkflows(state)
    updated.push(newWorkflow)
    set({
      workflows: updated,
      activeWorkflowId: id,
      nodes: [],
      edges: [],
      pipelineOrder: [],
      messages: [],
      agentLoop: initialAgentLoop,
      pendingConfirmation: null,
    })
    return id
  },

  // 切换到指定 workflow
  switchWorkflow: (id: string) => {
    const state = get()
    if (id === state.activeWorkflowId) return
    const updated = saveCurrentToWorkflows(state)
    const targetIdx = updated.findIndex((w) => w.id === id)
    if (targetIdx < 0) return
    const target = updated[targetIdx]!
    set({
      workflows: updated,
      activeWorkflowId: id,
      // 清除 selected 状态 — selected 是瞬态 UI 状态，切换 workflow 时不应带入
      // 同时清除运行时状态（isActive/status/isFlowing）— 切换时不应带入残留运行时状态
      nodes: target.nodes.map((n: Node) => ({
        ...n,
        selected: false,
        data: {
          ...n.data,
          isActive: false,
          status: 'idle',
        },
      })),
      // 清除边的运行时流动状态 — 切换时不应带入残留运行时状态
      edges: target.edges.map((e: Edge) => ({
        ...e,
        data: {
          ...(e.data as Record<string, unknown> ?? {}),
          isFlowing: false,
        },
      })),
      pipelineOrder: target.pipelineOrder,
      messages: [],
      agentLoop: initialAgentLoop,
      pendingConfirmation: null,
    })
  },

  // 删除指定 workflow（至少保留一个）
  deleteWorkflow: (id: string) => {
    const state = get()
    if (state.workflows.length <= 1) return // 至少保留一个
    const updated = saveCurrentToWorkflows(state)
    const targetIdx = updated.findIndex((w) => w.id === id)
    if (targetIdx < 0) return
    updated.splice(targetIdx, 1)
    // 如果删除的是当前活跃的 workflow，切换到第一个
    if (id === state.activeWorkflowId) {
      const first = updated[0]!
      set({
        workflows: updated,
        activeWorkflowId: first.id,
        // 清除 selected — 切换 workflow 时不应残留前一个画布的选中状态
        nodes: first.nodes.map((n: Node) => ({ ...n, selected: false })),
        edges: first.edges,
        pipelineOrder: first.pipelineOrder,
        messages: [],
        agentLoop: initialAgentLoop,
        pendingConfirmation: null,
      })
    } else {
      set({ workflows: updated })
    }
  },

  // 重命名 workflow
  renameWorkflow: (id: string, name: string) => {
    set((state) => ({
      workflows: state.workflows.map((w) =>
        w.id === id ? { ...w, name } : w,
      ),
    }))
  },

  // 导出当前画布为 JSON 文件
  exportWorkflow: (id: string) => {
    const state = get()
    const workflow = state.workflows.find((w) => w.id === id)
    if (!workflow) return
    // 如果是当前活跃的 workflow，使用当前状态
    const data = id === state.activeWorkflowId
      ? {
          ...workflow,
          // 清除 selected 状态 — selected 是瞬态 UI 状态，不应出现在导出文件中
          // 同时清除运行时状态（isActive/status/isFlowing）— 导出文件不应包含运行时状态
          nodes: state.nodes.map((n) => ({
            ...n,
            selected: false,
            data: {
              ...n.data,
              isActive: false,
              status: 'idle',
            },
          })),
          // 清除边的运行时流动状态 — 导出文件不应包含运行时状态
          edges: state.edges.map((e) => ({
            ...e,
            data: {
              ...(e.data as Record<string, unknown> ?? {}),
              isFlowing: false,
            },
          })),
          pipelineOrder: state.pipelineOrder,
          messages: state.messages,
        }
      : {
          ...workflow,
          // 清除 selected 状态 — selected 是瞬态 UI 状态，不应出现在导出文件中
          // 同时清除运行时状态（isActive/status/isFlowing）— 导出文件不应包含运行时状态
          nodes: workflow.nodes.map((n: Node) => ({
            ...n,
            selected: false,
            data: {
              ...n.data,
              isActive: false,
              status: 'idle',
            },
          })),
          // 清除边的运行时流动状态 — 导出文件不应包含运行时状态
          edges: workflow.edges.map((e: Edge) => ({
            ...e,
            data: {
              ...(e.data as Record<string, unknown> ?? {}),
              isFlowing: false,
            },
          })),
        }
    const json = JSON.stringify(data, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${workflow.name.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_')}.json`
    a.click()
    URL.revokeObjectURL(url)
  },

  // 导入 JSON 为新 workflow，返回 ID 或 null
  importWorkflow: (json: string) => {
    try {
      const data = JSON.parse(json) as Partial<Workflow>
      if (!data.nodes || !data.edges) return null
      const id = `workflow-${Date.now()}`
      const newWorkflow: Workflow = {
        id,
        name: data.name || `Imported ${get().workflows.length + 1}`,
        // 清除 selected 状态 — selected 是瞬态 UI 状态，导入时不应带入
        // 同时清除运行时状态（isActive/status/isFlowing）— 导入数据不应包含运行时状态
        nodes: data.nodes.map((n: Node) => ({
          ...n,
          selected: false,
          data: {
            ...n.data,
            isActive: false,
            status: 'idle',
          },
        })),
        // 清除边的运行时流动状态 — 导入数据不应包含运行时状态
        edges: data.edges.map((e: Edge) => ({
          ...e,
          data: {
            ...(e.data as Record<string, unknown> ?? {}),
            isFlowing: false,
          },
        })),
        pipelineOrder: data.pipelineOrder || topologicalSort(data.nodes, data.edges),
        messages: [],
        agentLoop: initialAgentLoop,
        pendingConfirmation: null,
      }
      // 保存当前画布状态
      const state = get()
      const updated = saveCurrentToWorkflows(state)
      updated.push(newWorkflow)
      set({
        workflows: updated,
        activeWorkflowId: id,
        nodes: newWorkflow.nodes,
        edges: newWorkflow.edges,
        pipelineOrder: newWorkflow.pipelineOrder,
        messages: [],
        agentLoop: initialAgentLoop,
        pendingConfirmation: null,
      })
      return id
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 导入 Workflow JSON 解析失败:', err)
      return null
    }
  },

  // 获取当前活跃的 workflow 对象
  getActiveWorkflow: () => {
    const state = get()
    const workflow = state.workflows.find((w) => w.id === state.activeWorkflowId)
    if (!workflow) return undefined
    // 如果是当前活跃的 workflow，返回包含最新状态的对象
    return {
      ...workflow,
      // 清除 selected 状态 — 返回的 workflow 数据不应包含瞬态 UI 状态
      nodes: state.nodes.map((n) => ({ ...n, selected: false })),
      edges: state.edges,
      pipelineOrder: state.pipelineOrder,
      messages: state.messages,
      agentLoop: state.agentLoop,
      pendingConfirmation: state.pendingConfirmation,
    }
  },

  // ===== 兼容旧接口 =====

  // 新建 Workflow（创建新画布）
  newWorkflow: () => {
    get().createWorkflow()
  },

  // 保存 Workflow（到 localStorage，保存所有 workflows）
  saveWorkflow: () => {
    const state = get()
    // 先保存当前画布到对应 workflow
    const updated = saveCurrentToWorkflows(state)
    try {
      localStorage.setItem('evo-forge-workflows', JSON.stringify({
        workflows: updated,
        activeWorkflowId: state.activeWorkflowId,
      }))
    } catch (err) {
      // P1-7 修复：检测 QuotaExceededError，提示用户清理或自动裁剪旧数据
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        console.warn('[FlowStore] localStorage 已满！尝试裁剪旧数据后重试...')
        // 尝试裁剪：移除非活跃 workflow 的消息数据
        try {
          const trimmed = updated.map((w) => ({
            ...w,
            messages: w.id === state.activeWorkflowId ? w.messages : [],
          }))
          localStorage.setItem('evo-forge-workflows', JSON.stringify({
            workflows: trimmed,
            activeWorkflowId: state.activeWorkflowId,
          }))
          console.warn('[FlowStore] 已裁剪非活跃 workflow 的消息数据，保存成功')
        } catch (retryErr) {
          console.error('[FlowStore] localStorage 裁剪后仍无法保存，请手动清理浏览器存储空间:', retryErr)
        }
      } else {
        console.warn('[FlowStore] 保存 workflow 到 localStorage 失败:', err)
      }
    }
  },

  // 恢复默认 Workflow（重置当前画布为默认）
  loadDefaultWorkflow: () => {
    const { nodes: defaultNodes, edges: defaultEdges } = createDefaultLayout()
    set({
      nodes: defaultNodes,
      edges: defaultEdges,
      pipelineOrder: topologicalSort(defaultNodes, defaultEdges),
    })
  },

  // 发送消息（由 flowEngine 处理实际逻辑）
  sendMessage: (content) => {
    const { addMessage } = get()
    // 添加用户消息
    addMessage({
      id: `msg-${crypto.randomUUID()}`,
      role: 'user',
      content,
      timestamp: Date.now(),
    })
  },

  // 当前选中的模型（从 localStorage 恢复）
  activeModelName: (() => {
    try {
      const saved = localStorage.getItem('evo-forge-active-model-name')
      if (saved) return saved
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 读取 evo-forge-active-model-name 失败:', err)
    }
    return null
  })(),

  setActiveModelName: (name) => {
    set({ activeModelName: name })
    try {
      if (name) {
        localStorage.setItem('evo-forge-active-model-name', name)
      } else {
        localStorage.removeItem('evo-forge-active-model-name')
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 保存 activeModelName 到 localStorage 失败:', err)
    }
  },

  modelTestResult: null,
  setModelTestResult: (result) => {
    set({ modelTestResult: result })
  },
  modelTesting: false,
  setModelTesting: (testing) => {
    set({ modelTesting: testing })
  },

  // 当前活跃会话 ID
  activeSessionId: 'session-1',

  setActiveSessionId: (id) => {
    set({ activeSessionId: id })
  },

  // 权限模式（从 localStorage 恢复，默认 'default'）
  permissionMode: (() => {
    try {
      const saved = localStorage.getItem('evo-forge-permission-mode')
      if (saved === 'strict' || saved === 'default' || saved === 'auto' || saved === 'bypassPermissions') {
        return saved
      }
    } catch (err) {
      console.warn('[FlowStore] 读取 evo-forge-permission-mode 失败:', err)
    }
    return 'default' as PermissionMode
  })(),

  setPermissionMode: (mode) => {
    set({ permissionMode: mode })
    try {
      localStorage.setItem('evo-forge-permission-mode', mode)
    } catch (err) {
      console.warn('[FlowStore] 保存 permissionMode 到 localStorage 失败:', err)
    }
  },

  // 角色选择
  selectedRoleId: '',

  setSelectedRoleId: (roleId) => {
    set({ selectedRoleId: roleId })
  },

  // 拦截点运行时状态
  interceptionPointStates: {},

  updateInterceptionPointState: (id, partial) => {
    set((state) => {
      const prev = state.interceptionPointStates[id] ?? { ...defaultInterceptionPointState }
      return {
        interceptionPointStates: {
          ...state.interceptionPointStates,
          [id]: { ...prev, ...partial },
        },
      }
    })
  },

  resetAllInterceptionPointStates: () => {
    set({ interceptionPointStates: {} })
  },

  // 拦截点 Skill 拖拽挂载
  addSkillToInterceptionPoint: (interceptionPointId, skillId) => {
    get().pushCanvasHistory()
    set((state) => {
      // 找到对应的拦截点节点
      const node = state.nodes.find(
        (n) => (n.data as InterceptionPointNodeData).interceptionPointId === interceptionPointId
      )
      if (!node) return state

      const data = node.data as InterceptionPointNodeData
      // 避免重复添加
      if (data.mountedSkills.includes(skillId)) return state

      return {
        nodes: state.nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                data: {
                  ...n.data,
                  mountedSkills: [...data.mountedSkills, skillId],
                  isExpanded: true,
                },
              }
            : n
        ),
      }
    })
  },

  removeSkillFromInterceptionPoint: (interceptionPointId, skillId) => {
    get().pushCanvasHistory()
    set((state) => {
      const node = state.nodes.find(
        (n) => (n.data as InterceptionPointNodeData).interceptionPointId === interceptionPointId
      )
      if (!node) return state

      const data = node.data as InterceptionPointNodeData
      return {
        nodes: state.nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                data: {
                  ...n.data,
                  mountedSkills: data.mountedSkills.filter((s) => s !== skillId),
                },
              }
            : n
        ),
      }
    })
  },

  // 拦截点执行日志
  interceptionPointLogs: {},

  // P2-12 修复：每个拦截点最多保留 100 条日志，防止无限增长
  addInterceptionPointLog: (interceptionPointId, entry) => {
    set((state) => {
      const prev = state.interceptionPointLogs[interceptionPointId] ?? []
      const MAX_LOGS_PER_POINT = 100
      const updated = [...prev, entry]
      // 超过上限时裁剪最旧的日志
      const trimmed = updated.length > MAX_LOGS_PER_POINT
        ? updated.slice(updated.length - MAX_LOGS_PER_POINT)
        : updated
      return {
        interceptionPointLogs: {
          ...state.interceptionPointLogs,
          [interceptionPointId]: trimmed,
        },
      }
    })
  },

  clearInterceptionPointLogs: (interceptionPointId) => {
    if (interceptionPointId) {
      set((state) => {
        const updated = { ...state.interceptionPointLogs }
        delete updated[interceptionPointId]
        return { interceptionPointLogs: updated }
      })
    } else {
      set({ interceptionPointLogs: {} })
    }
  },

  // 连线数据流摘要
  edgeFlowSummaries: {},

  updateEdgeFlowSummary: (edgeId, summary) => {
    set((state) => ({
      edgeFlowSummaries: {
        ...state.edgeFlowSummaries,
        [edgeId]: summary,
      },
    }))
  },

  // 工作流模板
  /** 当前激活的模板 ID（从 localStorage 恢复） */
  activeTemplateId: loadActiveTemplateId(),

  /** 设置当前激活的模板 ID，同步写入 localStorage */
  setActiveTemplateId: (id) => {
    set({ activeTemplateId: id })
    try {
      if (id) {
        localStorage.setItem('evo-forge-active-template', id)
      } else {
        localStorage.removeItem('evo-forge-active-template')
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 保存 activeTemplateId 到 localStorage 失败:', err)
    }
  },

  userTemplates: loadUserTemplates(),

  /** 添加用户自定义模板 */
  addUserTemplate: (template) => {
    set((state) => {
      const existing = state.userTemplates.findIndex((t) => t.id === template.id)
      let updated: WorkflowTemplate[]
      if (existing >= 0) {
        updated = [...state.userTemplates]
        updated[existing] = template
      } else {
        updated = [...state.userTemplates, template]
      }
      saveUserTemplates(updated)
      return { userTemplates: updated }
    })
  },

  /** 删除用户自定义模板 */
  removeUserTemplate: (templateId) => {
    set((state) => {
      const updated = state.userTemplates.filter((t) => t.id !== templateId)
      saveUserTemplates(updated)
      if (state.activeTemplateId === templateId) {
        try { localStorage.removeItem('evo-forge-active-template') } catch (err) { console.warn('[FlowStore] 移除 active-template 失败:', err) }
        return { userTemplates: updated, activeTemplateId: null }
      }
      return { userTemplates: updated }
    })
  },

  applyWorkflowTemplate: (template) => {
    const state = get()

    // 检查画布中是否有拦截点节点
    const hasInterceptionPoints = state.nodes.some(
      (n) => (n.data as InterceptionPointNodeData).category === 'interceptionPoint'
    )

    // 如果画布为空（没有拦截点节点），先创建默认节点
    if (!hasInterceptionPoints) {
      const { nodes: defaultNodes, edges: defaultEdges } = createDefaultLayout()
      set({
        nodes: defaultNodes,
        edges: defaultEdges,
        pipelineOrder: topologicalSort(defaultNodes, defaultEdges),
      })
    }

    // 获取可用的 Skill ID 集合
    const availableSkills = useSkillRegistryStore.getState().getAvailableSkills()
    const availableIds = new Set(availableSkills.map((s) => s.manifest.id))

    let appliedPoints = 0
    let mountedSkills = 0
    let skippedSkills = 0

    set((currentState) => {
      const updatedNodes = currentState.nodes.map((n) => {
        const data = n.data as InterceptionPointNodeData
        if (data.category !== 'interceptionPoint') return n

        // 在模板中查找该拦截点的配置
        const templateIp = template.interceptionPoints.find(
          (ip) => ip.id === data.interceptionPointId
        )
        if (!templateIp) return n

        // 过滤掉不存在的 Skill ID
        const validSkills = templateIp.mountedSkills.filter((skillId) => {
          if (!availableIds.has(skillId)) {
            skippedSkills++
            return false
          }
          return true
        })

        appliedPoints++
        mountedSkills += validSkills.length

        return {
          ...n,
          data: {
            ...n.data,
            mountedSkills: validSkills,
            ...(templateIp.loopCondition !== undefined
              ? { loopCondition: templateIp.loopCondition }
              : {}),
            ...(templateIp.maxIterations !== undefined
              ? { maxIterations: templateIp.maxIterations }
              : {}),
          },
        }
      })

      return { nodes: updatedNodes }
    })

    // 判断应用结果状态
    const status: 'success' | 'partial' | 'failure' =
      appliedPoints === 0 ? 'failure'
        : skippedSkills > 0 ? 'partial'
          : 'success'

    // 成功应用后持久化模板 ID 并保存画布状态
    if (status !== 'failure') {
      get().setActiveTemplateId(template.id)
      // 只将用户自定义模板保存到 localStorage，内置模板不需要重复保存
      const BUILTIN_TEMPLATE_IDS = ['claude-code', 'mimo-code', 'open-code', 'minimal']
      if (!BUILTIN_TEMPLATE_IDS.includes(template.id)) {
        get().addUserTemplate(template)
      }
      get().saveWorkflow()

      // 将拦截点绑定传导到后端 AgentLoopService
      const bindings: Record<string, string[]> = {}
      for (const node of get().nodes) {
        const data = node.data as InterceptionPointNodeData
        if (data.category === 'interceptionPoint' && data.interceptionPointId) {
          bindings[data.interceptionPointId] = data.mountedSkills ?? []
        }
      }
      get().configureAgent('main', bindings)
    }

    return { status, appliedPoints, mountedSkills, skippedSkills }
  },

  // ===== 动画演示 =====

  demoAnimations: () => {
    const state = get()
    const { nodes, edges } = state

    if (nodes.length === 0) {
      console.warn('[FlowStore] 画布中没有节点，无法演示动画')
      return
    }

    // 从 entry 节点出发，沿主流程边（非循环回边、非错误恢复边）BFS 遍历
    // 得到与画布连线视觉顺序一致的执行序列
    const visited = new Set<string>()
    const executionOrder: string[] = []

    // 排除循环回边（decide→preprocess）和错误恢复边（error-recovery→execute）
    // 这些边的 edge.id 包含 '-loop' 或 '-error' 后缀
    const mainFlowEdges = edges.filter((e) => {
      const id = e.id
      return !id.endsWith('-loop') && !id.endsWith('-error')
    })

    // 找到 entry 节点作为起点
    const entryNode = nodes.find((n) => n.type === 'entryNode')
    if (!entryNode) {
      console.warn('[FlowStore] 画布中没有入口节点，无法演示动画')
      return
    }

    // BFS 遍历主流程
    const queue = [entryNode.id]
    while (queue.length > 0) {
      const currentId = queue.shift()!
      if (visited.has(currentId)) continue
      visited.add(currentId)
      executionOrder.push(currentId)

      // 找到从当前节点出发的主流程边，按 target 加入队列
      const outEdges = mainFlowEdges.filter((e) => e.source === currentId)
      for (const edge of outEdges) {
        if (!visited.has(edge.target)) {
          queue.push(edge.target)
        }
      }
    }

    // 将未被主流程覆盖的节点追加到末尾（如 error-recovery）
    for (const node of nodes) {
      if (!visited.has(node.id)) {
        executionOrder.push(node.id)
      }
    }

    if (executionOrder.length === 0) {
      console.warn('[FlowStore] 无法确定执行顺序')
      return
    }

    // 先重置所有状态
    get().resetAllNodeStatus()

    let currentIndex = 0

    const runNext = () => {
      if (currentIndex >= executionOrder.length) {
        // 全部完成，3秒后重置
        setTimeout(() => {
          get().resetAllNodeStatus()
          // 重置所有拦截点的运行时状态
          const states = get().interceptionPointStates
          for (const ipId of Object.keys(states)) {
            get().updateInterceptionPointState(ipId, { status: 'idle' })
          }

        }, 3000)
        return
      }

      const nodeId = executionOrder[currentIndex]!

      // 将前一个节点设为 success
      if (currentIndex > 0) {
        const prevNodeId = executionOrder[currentIndex - 1]!
        get().setNodeStatus(prevNodeId, 'success')
        get().setNodeActive(prevNodeId, false)
        // 如果是拦截点节点，同时更新 interceptionPointStates
        const prevNode = get().nodes.find((n) => n.id === prevNodeId)
        const prevData = prevNode?.data as Record<string, unknown> | undefined
        if (prevData?.category === 'interceptionPoint' && prevData?.interceptionPointId) {
          get().updateInterceptionPointState(prevData.interceptionPointId as string, {
            status: 'success',
            lastExecutedAt: Date.now(),
          })
        }
      }

      // 将当前节点设为 running
      get().setNodeStatus(nodeId, 'running')
      get().setNodeActive(nodeId, true)
      // 如果是拦截点节点，同时更新 interceptionPointStates
      const node = get().nodes.find((n) => n.id === nodeId)
      const nodeData = node?.data as Record<string, unknown> | undefined
      if (nodeData?.category === 'interceptionPoint' && nodeData?.interceptionPointId) {
        get().updateInterceptionPointState(nodeData.interceptionPointId as string, {
          status: 'running',
          lastExecutedAt: Date.now(),
        })
      }
      // 设置前置边的电子流动画
      get().setPrecedingEdgesFlowing(nodeId, true)


      currentIndex++
      setTimeout(runNext, 1500)
    }


    runNext()
  },

  // ===== 消息反馈 =====

  messageFeedbacks: {},

  setMessageFeedback: (messageId, feedback) => {
    set((state) => {
      const currentFeedback = state.messageFeedbacks[messageId]
      // 若再次点击已选中的反馈，取消反馈
      const newFeedback = currentFeedback === feedback ? null : feedback
      return {
        messageFeedbacks: {
          ...state.messageFeedbacks,
          [messageId]: newFeedback,
        },
      }
    })
  },

  // ===== 话题分离状态 =====

  isTopicSplitting: false,

  setTopicSplitting: (splitting) => {
    set({ isTopicSplitting: splitting })
  },

  // ===== 撤销 =====

  undoToRound: (targetRound) => {
    const state = get()
    const messages = state.messages

    // 找到 roundIndex === targetRound 的用户消息，提取其 content（用于回填）
    let undoContent: string | null = null
    for (const msg of messages) {
      if (msg.role === 'user' && msg.roundIndex === targetRound) {
        undoContent = msg.content
        break
      }
    }

    // 计算每条消息的 roundIndex（如果尚未计算）
    const messagesWithRounds = computeRoundIndices(messages)

    // 过滤消息：保留 roundIndex < targetRound 的消息
    // 压缩摘要的 roundIndex 表示其覆盖的最早轮次，
    // 若该轮次 >= targetRound，则压缩摘要应被移除
    const remainingMessages = messagesWithRounds.filter((msg) => {
      if (msg.roundIndex === undefined) return true
      return msg.roundIndex < targetRound
    })

    // 收集被移除的消息 ID 列表
    const removedMessageIds = messagesWithRounds
      .filter((msg) => !remainingMessages.includes(msg))
      .map((msg) => msg.id)

    // 发送 WebSocket 通知
    if (removedMessageIds.length > 0) {
      wsClient.send('chat:undo', {
        sessionId: state.activeSessionId,
        targetRound,
        removedMessageIds,
      })
    }

    // 更新 messages，同时清理 messageFeedbacks 中已移除消息 ID 的条目
    const removedIdSet = new Set(removedMessageIds)
    const cleanedFeedbacks: Record<string, FeedbackAction> = {}
    for (const [id, feedback] of Object.entries(state.messageFeedbacks)) {
      if (!removedIdSet.has(id)) {
        cleanedFeedbacks[id] = feedback
      }
    }
    set({ messages: remainingMessages, messageFeedbacks: cleanedFeedbacks })

    return undoContent
  },

  // ===== D-021: WebSocket 事件状态 =====

  mcpServerStatuses: {},

  updateMcpServerStatus: (serverName, status) => {
    set((state) => ({
      mcpServerStatuses: {
        ...state.mcpServerStatuses,
        [serverName]: status,
      },
    }))
  },

  mcpToolsStale: false,

  setMcpToolsStale: (stale) => {
    set({ mcpToolsStale: stale })
  },

  checkpointProgress: null,

  setCheckpointProgress: (progress) => {
    set({ checkpointProgress: progress })
  },

  checkpointError: null,

  setCheckpointError: (error) => {
    set({ checkpointError: error })
  },

  // ===== Skill 参数编辑 =====

  skillParams: {},

  fetchSkillParams: async (skillId) => {
    try {
      const response = await fetch(`/api/skills/${encodeURIComponent(skillId)}/params`)
      if (!response.ok) {
        console.warn(`[FlowStore] 获取 Skill 参数失败: ${response.status}`)
        return
      }
      const data = await response.json() as Record<string, unknown>
      set((state) => ({
        skillParams: {
          ...state.skillParams,
          [skillId]: data,
        },
      }))
    } catch (err) {
      console.warn('[FlowStore] 获取 Skill 参数失败（API 不可达）:', err)
    }
  },

  updateSkillParams: async (skillId, params) => {
    try {
      const response = await fetch(`/api/skills/${encodeURIComponent(skillId)}/params`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ params }),
      })
      if (!response.ok) {
        console.warn(`[FlowStore] 更新 Skill 参数失败: ${response.status}`)
        return
      }
      // 更新本地缓存
      set((state) => ({
        skillParams: {
          ...state.skillParams,
          [skillId]: params,
        },
      }))
    } catch (err) {
      console.warn('[FlowStore] 更新 Skill 参数失败（API 不可达）:', err)
      // 降级：仍然更新本地状态
      set((state) => ({
        skillParams: {
          ...state.skillParams,
          [skillId]: params,
        },
      }))
    }
  },

  // ===== Skill 内容覆盖 =====

  skillContentOverrides: {},

  // 画布撤销/重做历史栈
  canvasHistory: { past: [], future: [] },

  pushCanvasHistory: () => {
    const state = get()
    const snapshot = {
      // 清除 selected — 快照不应保留瞬态 UI 状态，防止撤销/重做时 selected 残留
      nodes: (JSON.parse(JSON.stringify(state.nodes)) as Node[]).map((n) => ({ ...n, selected: false })),
      edges: JSON.parse(JSON.stringify(state.edges)) as Edge[],
    }
    const newPast = [...state.canvasHistory.past, snapshot]
    // 限制 past 最大长度为 50
    if (newPast.length > 50) {
      newPast.shift()
    }
    set({
      canvasHistory: {
        past: newPast,
        future: [],
      },
    })
  },

  pushCanvasSnapshot: (snapshot) => {
    const state = get()
    // 深拷贝快照，避免引用问题；清除 selected 防止撤销/重做时残留
    const deepSnapshot = {
      nodes: (JSON.parse(JSON.stringify(snapshot.nodes)) as Node[]).map((n) => ({ ...n, selected: false })),
      edges: JSON.parse(JSON.stringify(snapshot.edges)) as Edge[],
    }
    const newPast = [...state.canvasHistory.past, deepSnapshot]
    if (newPast.length > 50) {
      newPast.shift()
    }
    set({
      canvasHistory: {
        past: newPast,
        future: [],
      },
    })
  },

  undo: () => {
    const state = get()
    if (state.canvasHistory.past.length === 0) return

    // 保存当前状态到 future（深拷贝，清除 selected）
    const currentSnapshot = {
      nodes: (JSON.parse(JSON.stringify(state.nodes)) as Node[]).map((n) => ({ ...n, selected: false })),
      edges: JSON.parse(JSON.stringify(state.edges)) as Edge[],
    }

    // 从 past 弹出最近状态
    const newPast = [...state.canvasHistory.past]
    const previousState = newPast.pop()!

    set({
      // 恢复时清除 selected — 防止撤销后节点残留选中状态
      nodes: (JSON.parse(JSON.stringify(previousState.nodes)) as Node[]).map((n) => ({ ...n, selected: false })),
      edges: JSON.parse(JSON.stringify(previousState.edges)) as Edge[],
      pipelineOrder: topologicalSort(previousState.nodes, previousState.edges),
      canvasHistory: {
        past: newPast,
        future: [currentSnapshot, ...state.canvasHistory.future],
      },
    })
  },

  redo: () => {
    const state = get()
    if (state.canvasHistory.future.length === 0) return

    // 保存当前状态到 past（深拷贝，清除 selected）
    const currentSnapshot = {
      nodes: (JSON.parse(JSON.stringify(state.nodes)) as Node[]).map((n) => ({ ...n, selected: false })),
      edges: JSON.parse(JSON.stringify(state.edges)) as Edge[],
    }

    // 从 future 弹出最近状态
    const newFuture = [...state.canvasHistory.future]
    const nextState = newFuture.shift()!

    set({
      // 恢复时清除 selected — 防止重做后节点残留选中状态
      nodes: (JSON.parse(JSON.stringify(nextState.nodes)) as Node[]).map((n) => ({ ...n, selected: false })),
      edges: JSON.parse(JSON.stringify(nextState.edges)) as Edge[],
      pipelineOrder: topologicalSort(nextState.nodes, nextState.edges),
      canvasHistory: {
        past: [...state.canvasHistory.past, currentSnapshot],
        future: newFuture,
      },
    })
  },

  // 画布对齐配置
  alignmentConfig: (() => {
    const STORAGE_KEY = 'evo-forge-alignment-config'
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (isValidAlignmentConfig(parsed)) {
          return parsed
        }
        // 数据结构不合法（被篡改或格式损坏），清理损坏条目防止每次加载都失败
        localStorage.removeItem(STORAGE_KEY)
      }
    } catch {
      // JSON.parse 失败（数据损坏）或 localStorage.getItem 不可用，
      // 清理损坏条目防止下次加载重复失败
      try { localStorage.removeItem(STORAGE_KEY) } catch { /* localStorage 完全不可用，无法清理 */ }
    }
    return { ...DEFAULT_ALIGNMENT_CONFIG } satisfies AlignmentConfig
  })(),
  alignmentGuides: [],

  getSkillContent: (skillId) => get().skillContentOverrides[skillId],

  updateSkillContent: (skillId, content) => {
    set((state) => ({
      skillContentOverrides: {
        ...state.skillContentOverrides,
        [skillId]: content,
      },
    }))
    // 尝试同步到后端（逐文件保存）
    try {
      const files = JSON.parse(content) as SkillFileVersion[]
      for (const f of files) {
        fetch(`/api/skills/${encodeURIComponent(skillId)}/content`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: f.path, content: f.content }),
        }).catch((err) => {
          // P1-3 修复：空 catch 块添加日志
          console.warn('[FlowStore] 同步 Skill 内容到后端失败:', err)
        })
      }
    } catch (err) {
      // content 不是 JSON 格式（旧格式兼容），尝试旧的单文件保存
      console.warn('[FlowStore] Skill 内容非 JSON 格式，尝试单文件保存:', err)
      fetch(`/api/skills/${encodeURIComponent(skillId)}/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: 'SKILL.md', content }),
      }).catch((err2) => {
        // P1-3 修复：空 catch 块添加日志
        console.warn('[FlowStore] 同步 Skill 内容（旧格式）到后端失败:', err2)
      })
    }
  },

  removeSkillContentOverride: (skillId) => {
    set((state) => {
      const { [skillId]: _, ...rest } = state.skillContentOverrides
      return { skillContentOverrides: rest }
    })
  },

  // ===== 画布对齐配置 =====

  setAlignmentConfig: (config) => {
    const newConfig = { ...useFlowStore.getState().alignmentConfig, ...config }
    try {
      localStorage.setItem('evo-forge-alignment-config', JSON.stringify(newConfig))
    } catch (e) {
      console.warn('[useFlowStore] Failed to save alignment config to localStorage:', e)
    }
    set({ alignmentConfig: newConfig })
  },
  toggleGridSnap: () => {
    const current = useFlowStore.getState().alignmentConfig.gridSnapEnabled
    useFlowStore.getState().setAlignmentConfig({ gridSnapEnabled: !current })
  },
  toggleSmartGuides: () => {
    const current = useFlowStore.getState().alignmentConfig.smartGuidesEnabled
    useFlowStore.getState().setAlignmentConfig({ smartGuidesEnabled: !current })
  },
  setAlignmentGuides: (guides) => set({ alignmentGuides: guides }),
  clearAlignmentGuides: () => set({ alignmentGuides: [] }),

  // ===== Skill 内容版本历史 =====

  // P2-16 修复：从 localStorage 恢复版本历史
  skillContentHistory: (() => {
    try {
      const raw = localStorage.getItem('evo-forge-skill-content-history')
      if (raw) return JSON.parse(raw) as Record<string, SkillContentVersion[]>
    } catch (err) {
      console.warn('[FlowStore] 恢复 Skill 内容版本历史失败:', err)
    }
    return {}
  })(),

  saveSkillContentVersion: (skillId) => {
    const state = get()
    const currentContent = state.skillContentOverrides[skillId]
    if (!currentContent) return

    const history = state.skillContentHistory[skillId] ?? []
    let files: SkillFileVersion[]
    try {
      files = JSON.parse(currentContent) as SkillFileVersion[]
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 解析 Skill 内容 JSON 失败，跳过版本保存:', err)
      return
    }

    // 最多保留 20 个版本
    const newHistory = [...history, { timestamp: Date.now(), files }]
    if (newHistory.length > 20) {
      newHistory.splice(0, newHistory.length - 20)
    }

    set({
      skillContentHistory: {
        ...state.skillContentHistory,
        [skillId]: newHistory,
      },
    })
    // P2-16 修复：持久化版本历史到 localStorage
    try {
      const allHistory = { ...state.skillContentHistory, [skillId]: newHistory }
      localStorage.setItem('evo-forge-skill-content-history', JSON.stringify(allHistory))
    } catch (err) {
      // localStorage 不可用或已满时忽略
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        console.warn('[FlowStore] localStorage 已满，Skill 版本历史保存失败')
      } else {
        console.warn('[FlowStore] 保存 Skill 版本历史到 localStorage 失败:', err)
      }
    }
  },

  getSkillContentHistory: (skillId) => {
    return get().skillContentHistory[skillId] ?? []
  },

  restoreSkillContentVersion: (skillId, timestamp) => {
    const state = get()
    const history = state.skillContentHistory[skillId] ?? []
    const version = history.find((v) => v.timestamp === timestamp)
    if (!version) return

    set({
      skillContentOverrides: {
        ...state.skillContentOverrides,
        [skillId]: JSON.stringify(version.files),
      },
    })
  },

  // ===== Agent 编排 =====

  agents: [],

  fetchAgents: async () => {
    try {
      const response = await fetch('/api/agents')
      if (!response.ok) {
        console.warn(`[FlowStore] 获取 Agent 列表失败: ${response.status}`)
        // API 返回错误时，降级构建本地主 Agent 信息
        buildLocalMainAgent(get, set)
        return
      }
      const data = await response.json() as { agents: AgentInfo[] }
      // 后端返回格式为 { agents: AgentInfo[] }，需提取 agents 字段
      const agents = Array.isArray(data.agents) ? data.agents : []
      set({ agents })
    } catch (err) {
      console.warn('[FlowStore] 获取 Agent 列表失败（API 不可达）:', err)
      // API 不可达时，降级构建本地主 Agent 信息
      buildLocalMainAgent(get, set)
    }
  },

  configureAgent: async (agentId, bindings) => {
    try {
      const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interceptionPointBindings: bindings }),
      })
      if (!response.ok) {
        console.warn(`[FlowStore] 配置 Agent 失败: ${response.status}`)
        return
      }
      // 更新本地 agents 列表
      set((state) => ({
        agents: state.agents.map((a) =>
          a.id === agentId ? { ...a, interceptionPointBindings: bindings } : a
        ),
      }))
    } catch (err) {
      console.warn('[FlowStore] 配置 Agent 失败（API 不可达）:', err)
      // 降级：仍然更新本地状态
      set((state) => ({
        agents: state.agents.map((a) =>
          a.id === agentId ? { ...a, interceptionPointBindings: bindings } : a
        ),
      }))
    }
  },

  createAgent: (agent) => {
    const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const newAgent: AgentInfo = { id, ...agent }

    // 尝试调用后端 API
    fetch('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newAgent),
    }).then((response) => {
      if (!response.ok) {
        console.warn(`[FlowStore] 创建 Agent API 返回: ${response.status}，已本地创建`)
      }
    }).catch((err) => {
      console.warn('[FlowStore] 创建 Agent API 不可达，已本地创建:', err)
    })

    // 立即更新本地状态（不等 API 响应）
    set((state) => ({ agents: [...state.agents, newAgent] }))
    return id
  },

  deleteAgent: (id) => {
    // 不允许删除主 Agent
    const agent = get().agents.find((a) => a.id === id)
    if (!agent || agent.type === 'main') {
      console.warn('[FlowStore] 无法删除主 Agent 或不存在的 Agent')
      return
    }

    // 尝试调用后端 API
    fetch(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }).then((response) => {
      if (!response.ok) {
        console.warn(`[FlowStore] 删除 Agent API 返回: ${response.status}，已本地删除`)
      }
    }).catch((err) => {
      console.warn('[FlowStore] 删除 Agent API 不可达，已本地删除:', err)
    })

    // 立即更新本地状态
    set((state) => ({
      agents: state.agents.filter((a) => a.id !== id),
    }))
  },

  updateAgent: (id, partial) => {
    set((state) => ({
      agents: state.agents.map((a) =>
        a.id === id ? { ...a, ...partial } : a
      ),
    }))
  },

  // ===== 工作流 API 导出/导入 =====

  exportWorkflowToApi: async () => {
    try {
      const response = await fetch('/api/workflow/export')
      if (!response.ok) {
        console.warn(`[FlowStore] API 导出工作流失败: ${response.status}`)
        return
      }
      const rawData = await response.json() as Record<string, unknown>

      // D-004 修复：后端返回格式与前端 WorkflowExport 类型不完全匹配，需要字段映射
      // 后端 WorkflowExport 格式：
      //   version: string, name: string, description: string,
      //   interceptionPoints: [{ id, mountedSkills, skillParams?, loopCondition?, maxIterations? }],
      //   edges: [{ source, target, type }],
      //   metadata: { exportedAt, template? }
      // 前端 WorkflowExport 格式：
      //   version: number, exportedAt: number, name: string,
      //   nodes: Node[], edges: Edge[], pipelineOrder: string[],
      //   skillParams?: Record<string, Record<string, unknown>>, agents?: AgentInfo[]
      const adaptedData: WorkflowExport = {
        version: typeof rawData.version === 'string' ? 1 : (rawData.version as number),
        exportedAt: typeof rawData.metadata === 'object' && rawData.metadata !== null
          ? new Date((rawData.metadata as Record<string, unknown>).exportedAt as string || Date.now()).getTime()
          : Date.now(),
        name: (rawData.name as string) || '未命名工作流',
        // 后端不返回 ReactFlow Node[] 格式，保留空数组
        // 拦截点信息通过 interceptionPoints 字段传递，前端可从 WorkflowTemplate 中恢复
        nodes: (rawData.nodes as Node[]) || [],
        edges: (rawData.edges as Edge[]) || [],
        pipelineOrder: (rawData.pipelineOrder as string[]) || [],
        // 将后端 interceptionPoints 中的 skillParams 合并到顶层 skillParams
        skillParams: (() => {
          const params: Record<string, Record<string, unknown>> = {}
          const points = rawData.interceptionPoints as Array<{ skillParams?: Record<string, Record<string, unknown>> }> | undefined
          if (Array.isArray(points)) {
            for (const point of points) {
              if (point.skillParams) {
                for (const [skillId, skillParamValues] of Object.entries(point.skillParams)) {
                  params[skillId] = { ...(params[skillId] ?? {}), ...skillParamValues }
                }
              }
            }
          }
          return Object.keys(params).length > 0 ? params : undefined
        })(),
        agents: (rawData.agents as AgentInfo[]) || undefined,
      }

      // 保存为文件下载
      const json = JSON.stringify(adaptedData, null, 2)
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      a.download = `workflow-${timestamp}.json`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      console.warn('[FlowStore] API 导出工作流失败（API 不可达）:', err)
      // 降级：使用本地导出
      const state = get()
      state.exportWorkflow(state.activeWorkflowId)
    }
  },

  importWorkflowFromApi: async (data) => {
    try {
      const response = await fetch('/api/workflow/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // D-003 修复：后端期望 { workflow: data } 包装格式
        body: JSON.stringify({ workflow: data }),
      })
      if (!response.ok) {
        console.warn(`[FlowStore] API 导入工作流失败: ${response.status}`)
        return false
      }
      const result = await response.json() as { nodes: Node[]; edges: Edge[]; pipelineOrder: string[] }
      // 刷新画布
      const id = `workflow-${Date.now()}`
      const newWorkflow: Workflow = {
        id,
        name: data.name || `Imported ${get().workflows.length + 1}`,
        // 清除 selected 状态 — selected 是瞬态 UI 状态，API 返回数据不应带入
        // 同时清除运行时状态（isActive/status/isFlowing）— API 返回数据不应包含运行时状态
        nodes: result.nodes.map((n: Node) => ({
          ...n,
          selected: false,
          data: {
            ...n.data,
            isActive: false,
            status: 'idle',
          },
        })),
        // 清除边的运行时流动状态 — API 返回数据不应包含运行时状态
        edges: result.edges.map((e: Edge) => ({
          ...e,
          data: {
            ...(e.data as Record<string, unknown> ?? {}),
            isFlowing: false,
          },
        })),
        pipelineOrder: result.pipelineOrder || topologicalSort(result.nodes, result.edges),
        messages: [],
        agentLoop: initialAgentLoop,
        pendingConfirmation: null,
      }
      const state = get()
      const updated = saveCurrentToWorkflows(state)
      updated.push(newWorkflow)
      set({
        workflows: updated,
        activeWorkflowId: id,
        nodes: newWorkflow.nodes,
        edges: newWorkflow.edges,
        pipelineOrder: newWorkflow.pipelineOrder,
        messages: [],
        agentLoop: initialAgentLoop,
        pendingConfirmation: null,
      })
      return true
    } catch (err) {
      console.warn('[FlowStore] API 导入工作流失败（API 不可达）:', err)
      // 降级：使用本地导入
      const json = JSON.stringify(data)
      const result = get().importWorkflow(json)
      return result !== null
    }
  },

  // ===== 性能监控 =====

  performanceStats: [],
  contextUsageTrend: [],

  computePerformanceStats: () => {
    const state = get()
    const logs = state.interceptionPointLogs
    const ipStates = state.interceptionPointStates

    // 计算每个拦截点的性能统计
    const stats: InterceptionPointPerformance[] = []
    let totalDuration = 0

    // 先计算总时间
    for (const ipId of INTERCEPTION_POINT_ORDER) {
      const ipLogs = logs[ipId] ?? []
      const completeLogs = ipLogs.filter((l) => l.type === 'step-complete' && l.duration !== undefined)
      const durationSum = completeLogs.reduce((sum, l) => sum + (l.duration ?? 0), 0)
      totalDuration += durationSum
    }

    // 计算每个拦截点的统计
    for (const ipId of INTERCEPTION_POINT_ORDER) {
      const ipLogs = logs[ipId] ?? []
      const completeLogs = ipLogs.filter((l) => l.type === 'step-complete' && l.duration !== undefined)
      const errorLogs = ipLogs.filter((l) => l.type === 'step-error')
      const durationSum = completeLogs.reduce((sum, l) => sum + (l.duration ?? 0), 0)
      const executionCount = completeLogs.length
      const errorCount = errorLogs.length

      stats.push({
        interceptionPointId: ipId,
        totalDuration: durationSum,
        executionCount,
        avgDuration: executionCount > 0 ? durationSum / executionCount : 0,
        errorCount,
        errorRate: executionCount + errorCount > 0
          ? Math.round((errorCount / (executionCount + errorCount)) * 100)
          : 0,
        timePercentage: totalDuration > 0
          ? Math.round((durationSum / totalDuration) * 100)
          : 0,
      })
    }

    // 计算上下文使用趋势
    const trend: ContextUsageDataPoint[] = []
    const decideState = ipStates['decide']
    const iterationCount = decideState?.iterationCount ?? 0
    const preprocessState = ipStates['preprocess']
    const currentUsage = preprocessState?.contextWindowUsage

    // 从日志中提取每次迭代的上下文使用量
    const preprocessLogs = logs['preprocess'] ?? []
    const stepCompleteLogs = preprocessLogs.filter((l) => l.type === 'step-complete')
    for (let i = 0; i < stepCompleteLogs.length; i++) {
      const log = stepCompleteLogs[i]!
      const usage = (log.details?.contextWindowUsage as number) ?? currentUsage ?? 0
      trend.push({
        iteration: i + 1,
        usage: Math.round(usage),
        timestamp: log.timestamp,
      })
    }

    // 如果没有日志但有状态，添加当前数据点
    if (trend.length === 0 && iterationCount > 0 && currentUsage !== null && currentUsage !== undefined) {
      for (let i = 1; i <= iterationCount; i++) {
        trend.push({
          iteration: i,
          usage: Math.round(currentUsage),
          timestamp: Date.now(),
        })
      }
    }

    set({ performanceStats: stats, contextUsageTrend: trend })
  },

  // ===== 自定义连线管理 =====

  customEdges: [],

  addCustomEdge: (source, target, label, type = 'dataFlow', sourceHandleId, targetHandleId) => {
    get().pushCanvasHistory()
    const id = `custom-${source}-${target}-${Date.now()}`
    const isConditional = type === 'conditional'
    const newEdge: Edge = {
      id,
      source,
      target,
      sourceHandle: sourceHandleId ?? 'source-right',
      targetHandle: targetHandleId ?? 'target-left',
      type: 'dataFlowEdge',
      markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: isConditional ? '#f59e0b' : '#8b5cf6' },
      style: {
        stroke: isConditional ? '#f59e0b' : '#8b5cf6',
        strokeWidth: 2,
        ...(isConditional ? { strokeDasharray: '5 5' } : {}),
      },
      ...(label ? { label } : {}),
      data: { isCustom: true, edgeType: type },
    }
    set((state) => {
      const newEdges = [...state.edges, newEdge]
      const newCustomEdges = [...state.customEdges, newEdge]
      const newOrder = topologicalSort(state.nodes, newEdges)
      return { edges: newEdges, customEdges: newCustomEdges, pipelineOrder: newOrder }
    })
  },

  removeCustomEdge: (edgeId) => {
    get().pushCanvasHistory()
    set((state) => {
      const newEdges = state.edges.filter((e) => e.id !== edgeId)
      const newCustomEdges = state.customEdges.filter((e) => e.id !== edgeId)
      const newOrder = topologicalSort(state.nodes, newEdges)
      return { edges: newEdges, customEdges: newCustomEdges, pipelineOrder: newOrder }
    })
  },

  updateEdgeLabel: (edgeId, label) => {
    get().pushCanvasHistory()
    set((state) => ({
      edges: state.edges.map((e) =>
        e.id === edgeId ? { ...e, label } : e
      ),
      customEdges: state.customEdges.map((e) =>
        e.id === edgeId ? { ...e, label } : e
      ),
    }))
  },
}))

// 在 store 创建后注册 beforeunload 处理器，防止防抖期间刷新丢失数据
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    if (nodeChangeSaveTimer) {
      clearTimeout(nodeChangeSaveTimer)
      nodeChangeSaveTimer = null
      useFlowStore.getState().saveWorkflow()
    }
  })
}

// ===== WebSocket 事件监听初始化 =====
// P2-11 修复：将模块级 WS 监听器注册移到初始化函数中，支持按需清理

/** Agent Loop 运行超时阈值（5 分钟） */
// P3-37: 可配置超时时间（默认 5 分钟），可通过 localStorage 覆盖
const RUNNING_TIMEOUT_CONFIG_KEY = 'evo-forge-running-timeout-ms'
function getRunningTimeoutMs(): number {
  try {
    const stored = localStorage.getItem(RUNNING_TIMEOUT_CONFIG_KEY)
    if (stored) {
      const parsed = Number(stored)
      if (!isNaN(parsed) && parsed >= 30_000) return parsed
    }
  } catch { /* ignore */ }
  return 5 * 60 * 1000
}
let RUNNING_TIMEOUT_MS = getRunningTimeoutMs()
/** 上次收到消息的时间戳 */
let lastMessageTimestamp = 0
/** 超时检测定时器 */
let runningTimeoutTimer: ReturnType<typeof setInterval> | null = null
/** P3-37: 超时后是否自动重试（默认 false，可通过 localStorage 配置） */
const AUTO_RETRY_ON_TIMEOUT_KEY = 'evo-forge-auto-retry-on-timeout'
function shouldAutoRetryOnTimeout(): boolean {
  try {
    return localStorage.getItem(AUTO_RETRY_ON_TIMEOUT_KEY) === 'true'
  } catch { return false }
}

// P3-46: 心跳检测 — 如果 WebSocket 连接正常但长时间无消息，
// 定期检查 agentLoop.isRunning 是否与实际状态一致
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
const HEARTBEAT_INTERVAL_MS = 60_000 // 每 60 秒检查一次
const HEARTBEAT_STALE_THRESHOLD_MS = 10 * 60 * 1000 // 10 分钟无消息视为卡死

/** 保存取消监听函数，用于组件卸载时清理 */
const unsubscribeFns: Array<() => void> = []

/** P2-11 修复：是否已初始化监听器，防止重复注册 */
let wsListenersInitialized = false

/**
 * 初始化 WebSocket 事件监听器
 *
 * P2-11 修复：将模块级 WS 监听器注册移到此函数中，
 * 由 App 组件在 mount 时调用，支持按需清理。
 * 如果未调用此函数，监听器不会注册（避免 import 副作用）。
 */
export function initWsListeners(): void {
  if (wsListenersInitialized) return
  wsListenersInitialized = true

// 监听 confirm_request 事件（兼容后端两种事件名格式）
// 后端 V2 格式：interactive:confirm_request
// 旧格式：confirm_request
const handleConfirmRequest = (data: unknown) => {
  const d = data as { requestId: string; toolName: string; toolInput: Record<string, unknown>; reason: string }
  const message = d.reason || `工具「${d.toolName}」需要您的确认`
  useFlowStore.getState().setPendingConfirmation({
    requestId: d.requestId,
    message: message,
    options: undefined,
  })
}
unsubscribeFns.push(wsClient.on('confirm_request', handleConfirmRequest))
unsubscribeFns.push(wsClient.on('interactive:confirm_request', handleConfirmRequest))

// 监听 WebSocket 重连事件，重置 isRunning 状态
// P0 #21 修复：重连时调用 forceResetAgentLoop，同时清理 flowEngine 监听器
unsubscribeFns.push(
  wsClient.on('reconnected', () => {
    const store = useFlowStore.getState()
    if (store.agentLoop.isRunning) {
      console.info('[FlowStore] WebSocket 重连，强制重置运行状态并清理 flowEngine 监听器')
      store.forceResetAgentLoop()
    }
  }),
)

// ─── Agent Loop 拦截点运行时状态事件监听 ───

// agent-loop:step-start → 更新对应拦截点 status=running
unsubscribeFns.push(
  wsClient.on('agent-loop:step-start', (data) => {
    const d = data as { interceptionPointId: string }
    const store = useFlowStore.getState()
    store.updateInterceptionPointState(d.interceptionPointId, {
      status: 'running',
      lastExecutedAt: Date.now(),
    })
    // 添加执行日志
    store.addInterceptionPointLog(d.interceptionPointId, {
      timestamp: Date.now(),
      type: 'step-start',
      summary: `拦截点 ${d.interceptionPointId} 开始执行`,
    })
    // 同步更新节点视觉状态
    const node = store.nodes.find(
      (n) => (n.data as InterceptionPointNodeData).interceptionPointId === d.interceptionPointId
    )
    if (node) {
      // 重置所有其他 running 节点 — 确保同一时刻只有一个节点显示呼吸灯
      const runningNodes = store.nodes.filter(
        (n) => (n.data as Record<string, unknown>).status === 'running' && n.id !== node.id
      )
      for (const rn of runningNodes) {
        store.setNodeStatus(rn.id, 'success')
        store.setNodeActive(rn.id, false)
        // 不需要重置前置边 — 当前节点的 setPrecedingEdgesFlowing 会重新设置正确的边
      }
      store.setNodeStatus(node.id, 'running')
      store.setNodeActive(node.id, true)
      // 设置前置边的电子流动画
      store.setPrecedingEdgesFlowing(node.id, true)
    }
    // 同步更新 agentLoop 状态（驱动 AgentStatusBar 和画布联动）
    store.setAgentLoop({
      isRunning: true,
      currentNodeId: node ? node.id : d.interceptionPointId,
    })
    // 入口节点不需要单独激活 — 第一个拦截点的 setPrecedingEdgesFlowing 会自动覆盖 entry→第一个拦截点 的边
    // 移除 entry 节点激活代码，避免 entry 与第一个拦截点同时显示呼吸灯
  }),
)

// agent-loop:step-complete → 更新对应拦截点 status=success + 统计数据
//
// 后端推送格式：{ interceptionPointId, timestamp, duration, stats: { contextWindowUsage, toolCallCount, ... } }
// stats 中的字段取决于拦截点类型，前端需要从 stats 对象中提取
unsubscribeFns.push(
  wsClient.on('agent-loop:step-complete', (data) => {
    const d = data as {
      interceptionPointId: string
      timestamp?: number
      duration?: number
      stats?: Record<string, unknown>
      // 兼容旧格式：部分字段可能直接在顶层
      contextWindowUsage?: number
      toolCallCount?: number
    }
    const store = useFlowStore.getState()
    const partial: Partial<InterceptionPointRuntimeState> = {
      status: 'success',
      lastExecutedAt: Date.now(),
    }
    // 从 stats 对象中提取统计数据（后端 V3 格式），同时兼容顶层字段（旧格式）
    const stats = d.stats ?? {}
    const contextWindowUsage = (stats.contextWindowUsage as number | undefined) ?? d.contextWindowUsage
    const toolCallCount = (stats.toolCallCount as number | undefined) ?? d.toolCallCount
    if (contextWindowUsage !== undefined) {
      partial.contextWindowUsage = contextWindowUsage
    }
    if (toolCallCount !== undefined) {
      partial.toolCallCount = toolCallCount
    }
    store.updateInterceptionPointState(d.interceptionPointId, partial)
    // 添加执行日志
    store.addInterceptionPointLog(d.interceptionPointId, {
      timestamp: Date.now(),
      type: 'step-complete',
      duration: d.duration,
      summary: `拦截点 ${d.interceptionPointId} 执行完成${d.duration ? ` (${d.duration}ms)` : ''}`,
      details: { ...stats, duration: d.duration },
    })
    // 同步更新节点视觉状态
    const node = store.nodes.find(
      (n) => (n.data as InterceptionPointNodeData).interceptionPointId === d.interceptionPointId
    )
    if (node) {
      store.setNodeStatus(node.id, 'success')
      store.setNodeActive(node.id, false)
      // 清除前置边的流动状态
      store.setPrecedingEdgesFlowing(node.id, false)
    }
    // 同步更新 agentLoop 状态（更新已完成节点列表）
    const nodeId = node ? node.id : d.interceptionPointId
    const currentCompleted = store.agentLoop.completedNodeIds
    if (!currentCompleted.includes(nodeId)) {
      store.setAgentLoop({
        completedNodeIds: [...currentCompleted, nodeId],
      })
    }
    // 更新性能统计数据
    store.computePerformanceStats()
    // 当输出拦截点完成时，激活出口节点和输出→出口的连线
    if (d.interceptionPointId === 'output') {
      const exitNode = store.nodes.find((n) => n.id === 'exit')
      if (exitNode) {
        store.setNodeStatus('exit', 'running')
        store.setNodeActive('exit', true)
        // 只激活 output→exit 这一条直接入边，不使用 BFS 反向遍历
        // 因为 output 的前置边已经在 step-complete 中被正确设置为流动状态
        store.setEdgeFlowing('e-ip-output-exit', true)
      }
    }
  }),
)

// agent-loop:step-error → 更新对应拦截点 status=error + errorCount++
//
// 后端推送格式：{ interceptionPointId, timestamp, error: string }
// 前端兼容 errorMessage（旧格式）和 error（新格式）
unsubscribeFns.push(
  wsClient.on('agent-loop:step-error', (data) => {
    const d = data as { interceptionPointId: string; error?: string; errorMessage?: string }
    const errorMsg = d.error ?? d.errorMessage ?? '未知错误'
    const store = useFlowStore.getState()
    const prevState = store.interceptionPointStates[d.interceptionPointId]
    store.updateInterceptionPointState(d.interceptionPointId, {
      status: 'error',
      errorCount: (prevState?.errorCount ?? 0) + 1,
      lastExecutedAt: Date.now(),
    })
    // 添加执行日志
    store.addInterceptionPointLog(d.interceptionPointId, {
      timestamp: Date.now(),
      type: 'step-error',
      summary: `拦截点 ${d.interceptionPointId} 执行错误: ${errorMsg}`,
      details: { errorMessage: errorMsg },
    })
    // 同步更新节点视觉状态
    const node = store.nodes.find(
      (n) => (n.data as InterceptionPointNodeData).interceptionPointId === d.interceptionPointId
    )
    if (node) {
      store.setNodeStatus(node.id, 'error')
      // 错误时也清除前置边的流动状态
      store.setPrecedingEdgesFlowing(node.id, false)
    }
    // 更新性能统计数据
    store.computePerformanceStats()
  }),
)

// agent-loop:iteration → 更新 decide 拦截点 iterationCount++
unsubscribeFns.push(
  wsClient.on('agent-loop:iteration', (data) => {
    const d = data as { continueReason?: string }
    const store = useFlowStore.getState()
    const prevState = store.interceptionPointStates['decide']
    store.updateInterceptionPointState('decide', {
      iterationCount: (prevState?.iterationCount ?? 0) + 1,
    })
    // 更新节点数据中的继续原因
    const node = store.nodes.find(
      (n) => (n.data as InterceptionPointNodeData).interceptionPointId === 'decide'
    )
    if (node) {
      store.setNodeData(node.id, { lastContinueReason: d.continueReason ?? null })
    }
  }),
)

// checkpoint:status → 更新 postprocess 拦截点 checkpointStatus
unsubscribeFns.push(
  wsClient.on('checkpoint:status', (data) => {
    const d = data as { status: 'idle' | 'pending' | 'writing' | 'completed' | 'failed' }
    useFlowStore.getState().updateInterceptionPointState('postprocess', {
      checkpointStatus: d.status,
    })
  }),
)

// fork:status → 更新 error-recovery 拦截点 forkAgentStatus
unsubscribeFns.push(
  wsClient.on('fork:status', (data) => {
    const d = data as { status: 'idle' | 'running' | 'completed' | 'failed' }
    useFlowStore.getState().updateInterceptionPointState('error-recovery', {
      forkAgentStatus: d.status,
    })
  }),
)

// ─── D-021 修复：补全缺失的 WebSocket 事件监听 ───

// chat:feedback_ack → 更新反馈状态为已确认
unsubscribeFns.push(
  wsClient.on('chat:feedback_ack', (data) => {
    const d = data as { messageId: string; feedbackType: 'user-positive' | 'user-negative' | null; acknowledged: boolean }
    const store = useFlowStore.getState()
    if (d.acknowledged && d.messageId) {
      // 后端确认收到反馈，更新本地反馈状态
      const feedback: FeedbackAction = d.feedbackType === 'user-positive' ? 'positive'
        : d.feedbackType === 'user-negative' ? 'negative' : null
      store.setMessageFeedback(d.messageId, feedback)
      console.info(`[FlowStore] 反馈已确认: ${d.messageId} → ${d.feedbackType}`)
    }
  }),
)

// chat:undo_ack → 更新撤销状态为已确认
unsubscribeFns.push(
  wsClient.on('chat:undo_ack', (data) => {
    const d = data as { sessionId: string; targetRound: number; acknowledged: boolean }
    if (d.acknowledged) {
      console.info(`[FlowStore] 撤销已确认: session=${d.sessionId}, round=${d.targetRound}`)
    }
  }),
)

// interactive:confirm_timeout → 关闭确认对话框并提示超时
unsubscribeFns.push(
  wsClient.on('interactive:confirm_timeout', (data) => {
    const d = data as { requestId: string; reason?: string }
    const store = useFlowStore.getState()
    // 如果当前待确认请求匹配，清除确认状态
    if (store.pendingConfirmation?.requestId === d.requestId) {
      store.setPendingConfirmation(null)
      console.warn(`[FlowStore] 确认请求已超时: ${d.requestId}${d.reason ? ` (${d.reason})` : ''}`)
    }
  }),
)

// mcp:status → 更新 MCP 服务器状态
unsubscribeFns.push(
  wsClient.on('mcp:status', (data) => {
    const d = data as { serverName: string; status: 'disconnected' | 'connecting' | 'connected' | 'error'; error?: string }
    const store = useFlowStore.getState()
    store.updateMcpServerStatus(d.serverName, d.status)
    if (d.status === 'error' && d.error) {
      console.warn(`[FlowStore] MCP 服务器 ${d.serverName} 错误: ${d.error}`)
    }
  }),
)

// mcp:tools_updated → 刷新 MCP 工具列表
unsubscribeFns.push(
  wsClient.on('mcp:tools_updated', (data) => {
    const d = data as { serverName: string; toolsCount?: number }
    const store = useFlowStore.getState()
    store.setMcpToolsStale(true)
    console.info(`[FlowStore] MCP 工具列表已更新: ${d.serverName}${d.toolsCount !== undefined ? ` (${d.toolsCount} 工具)` : ''}`)
  }),
)

// checkpoint:progress → 更新 Checkpoint 进度
unsubscribeFns.push(
  wsClient.on('checkpoint:progress', (data) => {
    const d = data as { progress: number; message?: string }
    const store = useFlowStore.getState()
    store.setCheckpointProgress(Math.min(100, Math.max(0, d.progress)))
    // 同时更新 postprocess 拦截点的 checkpointStatus
    store.updateInterceptionPointState('postprocess', {
      checkpointStatus: 'writing',
    })
  }),
)

// checkpoint:complete → 更新 Checkpoint 完成状态
unsubscribeFns.push(
  wsClient.on('checkpoint:complete', (data) => {
    const d = data as { checkpointId: string; timestamp?: number }
    const store = useFlowStore.getState()
    store.setCheckpointProgress(100)
    store.setCheckpointError(null)
    // 更新 postprocess 拦截点的 checkpointStatus
    store.updateInterceptionPointState('postprocess', {
      checkpointStatus: 'completed',
    })
    console.info(`[FlowStore] Checkpoint 完成: ${d.checkpointId}`)
  }),
)

// checkpoint:error → 更新 Checkpoint 错误状态
unsubscribeFns.push(
  wsClient.on('checkpoint:error', (data) => {
    const d = data as { error: string; checkpointId?: string }
    const store = useFlowStore.getState()
    store.setCheckpointProgress(null)
    store.setCheckpointError(d.error)
    // 更新 postprocess 拦截点的 checkpointStatus
    store.updateInterceptionPointState('postprocess', {
      checkpointStatus: 'failed',
    })
    console.warn(`[FlowStore] Checkpoint 错误: ${d.error}`)
  }),
)

// agent-loop:edge-flow → 更新连线数据流摘要
unsubscribeFns.push(
  wsClient.on('agent-loop:edge-flow', (data) => {
    const d = data as {
      edgeId: string
      dataType: 'prompt' | 'llm-response' | 'tool-call' | 'tool-result' | 'message' | 'error'
      summary: string
      size?: number
    }
    useFlowStore.getState().updateEdgeFlowSummary(d.edgeId, {
      dataType: d.dataType,
      summary: d.summary,
      size: d.size,
      timestamp: Date.now(),
    })
  }),
)

// 监听所有消息，更新时间戳（用于超时检测）
unsubscribeFns.push(
  wsClient.on('message', () => {
    lastMessageTimestamp = Date.now()
  }),
)

// 监听 chat:done 事件，重置 agentLoop 运行状态
unsubscribeFns.push(
  wsClient.on('chat:done', () => {
    const store = useFlowStore.getState()
    if (store.agentLoop.isRunning) {
      store.setAgentLoop({ isRunning: false, currentNodeId: null })
      setTimeout(() => {
        useFlowStore.getState().resetAllNodeStatus()
      }, 1000)
    }
  }),
)

// 启动超时检测定时器
runningTimeoutTimer = setInterval(() => {
  const store = useFlowStore.getState()
  if (store.agentLoop.isRunning && lastMessageTimestamp > 0) {
    const elapsed = Date.now() - lastMessageTimestamp
    // P3-37: 使用可配置超时时间
    RUNNING_TIMEOUT_MS = getRunningTimeoutMs()
    if (elapsed > RUNNING_TIMEOUT_MS) {
      const timeoutMin = Math.round(RUNNING_TIMEOUT_MS / 60_000)
      console.warn(`[FlowStore] 运行超时（${timeoutMin} 分钟无新消息），自动取消`)
      store.cancelExecution()
      // P3-37: 超时后自动重试选项
      if (shouldAutoRetryOnTimeout()) {
        console.info('[FlowStore] 自动重试已启用，将在 2 秒后重新发送最后一条用户消息')
        setTimeout(() => {
          const currentMessages = useFlowStore.getState().messages
          const lastUserMsg = [...currentMessages].reverse().find(m => m.role === 'user')
          if (lastUserMsg) {
            store.sendMessage(lastUserMsg.content)
          }
        }, 2000)
      }
    }
  }
}, 30_000) // 每 30 秒检查一次

// P3-46: 心跳检测 — 定期检查 agentLoop.isRunning 是否卡死
heartbeatTimer = setInterval(() => {
  const store = useFlowStore.getState()
  if (store.agentLoop.isRunning && lastMessageTimestamp > 0) {
    const elapsed = Date.now() - lastMessageTimestamp
    if (elapsed > HEARTBEAT_STALE_THRESHOLD_MS) {
      console.warn(`[FlowStore] 心跳检测：Agent Loop 已运行 ${Math.round(elapsed / 60_000)} 分钟无消息，可能卡死，自动取消`)
      store.cancelExecution()
    }
  }
}, HEARTBEAT_INTERVAL_MS)
}

/**
 * 清理所有 WebSocket 事件监听器和定时器
 *
 * 在应用卸载（如 Electron 窗口关闭）时调用，防止内存泄漏。
 * P2-11 修复：重置初始化标志，允许重新初始化
 */
export function cleanupWsListeners(): void {
  // 取消所有事件监听
  for (const unsubscribe of unsubscribeFns) {
    unsubscribe()
  }
  unsubscribeFns.length = 0

  // 清除超时检测定时器
  if (runningTimeoutTimer) {
    clearInterval(runningTimeoutTimer)
    runningTimeoutTimer = null
  }

  // P3-46: 清除心跳检测定时器
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }

  // P2-11 修复：重置初始化标志
  wsListenersInitialized = false
}

// P2-14 修复：仅在 DEV 模式 + 特定 flag 下暴露动画演示方法到 window
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as any).__demoAnimations = () => useFlowStore.getState().demoAnimations()
}
