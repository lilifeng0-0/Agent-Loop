/**
 * Skill Canvas 全局状态管理
 * 使用 zustand 管理画布节点/边、对话消息、Agent Loop 状态
 *
 * 动态布局改造：
 * - createDefaultNodes() 动态生成节点布局
 * - 保留三层布局策略（提示词与上下文层 / 核心执行层 / 协作与验证层）
 * - 用户 Skill 追加到第三层末尾
 * - createDefaultEdges() 基于动态节点 ID 生成默认连线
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
} from '../types'
import { getSkillDefaults } from '../config/skill-configs'

import { useSkillRegistryStore, INTERCEPTION_POINTS, INTERCEPTION_POINT_ORDER, PHASE_CONFIGS, type InterceptionPointId } from '../store/useSkillRegistryStore'

// ===== 权限模式类型 =====

/** 权限模式：控制 LLM 工具调用的权限级别 */
export type PermissionMode = 'strict' | 'default' | 'auto' | 'bypassPermissions'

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
      nodes: state.nodes,
      edges: state.edges,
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
  const savedMulti = localStorage.getItem('skill-canvas-workflows')
  if (savedMulti) {
    try {
      const parsed = JSON.parse(savedMulti)
      if (parsed.workflows && Array.isArray(parsed.workflows) && parsed.workflows.length > 0) {
        const cleanedWorkflows = parsed.workflows.map((w: Workflow) => ({
          ...w,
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
      console.warn('[FlowStore] 解析 skill-canvas-workflows 失败:', err)
    }
  }

  // 向后兼容：尝试旧的单画布格式
  const savedSingle = localStorage.getItem('skill-canvas-workflow')
  if (savedSingle) {
    try {
      const parsed = JSON.parse(savedSingle)
      if (parsed.nodes && parsed.edges) {
        const defaultWorkflow: Workflow = {
          id: 'workflow-default',
          name: 'Claude Code 管道',
          nodes: parsed.nodes,
          edges: parsed.edges,
          pipelineOrder: parsed.pipelineOrder || topologicalSort(parsed.nodes, parsed.edges),
          messages: [],
          agentLoop: initialAgentLoop,
          pendingConfirmation: null,
        }
        return { workflows: [defaultWorkflow], activeWorkflowId: defaultWorkflow.id }
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 解析旧格式 skill-canvas-workflow 失败:', err)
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
    return localStorage.getItem('skill-canvas-active-template')
  } catch (err) {
    // P1-3 修复：空 catch 块添加日志
    console.warn('[FlowStore] 读取 skill-canvas-active-template 失败:', err)
    return null
  }
}

/** 从 localStorage 读取用户自定义模板 */
function loadUserTemplates(): WorkflowTemplate[] {
  try {
    const raw = localStorage.getItem('skill-canvas-user-templates')
    if (!raw) return []
    return JSON.parse(raw) as WorkflowTemplate[]
  } catch (err) {
    // P1-3 修复：空 catch 块添加日志
    console.warn('[FlowStore] 读取 skill-canvas-user-templates 失败:', err)
    return []
  }
}

/** 保存用户自定义模板到 localStorage */
function saveUserTemplates(templates: WorkflowTemplate[]): void {
  try {
    localStorage.setItem('skill-canvas-user-templates', JSON.stringify(templates))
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
    set({ nodes: newNodes })
    // P2-13 修复：仅在节点增删/类型变化时重算拓扑排序，位置变化跳过
    const needsTopologyUpdate = changes.some(
      (c) => c.type === 'add' || c.type === 'remove' || c.type === 'replace'
    )
    if (needsTopologyUpdate) {
      const newOrder = topologicalSort(newNodes, get().edges)
      set({ pipelineOrder: newOrder })
    }

    // 检测是否有位置变化，触发防抖保存到 localStorage
    const hasPositionChange = changes.some(
      (c) => c.type === 'position' && c.position !== undefined
    )
    if (hasPositionChange) {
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
  },

  // 多画布状态
  workflows: initialWorkflows,
  activeWorkflowId: initialActiveId,

  // 对话消息（不从 Workflow 恢复，由 ChatPanel 从 skill-canvas-sessions 统一管理）
  // P1-6 修复说明：消息的唯一数据源是 ChatPanel 的 skill-canvas-sessions (localStorage)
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
    console.log('[FlowStore] 执行已取消')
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

    console.log('[FlowStore] Agent Loop 已强制重置（WebSocket 重连恢复）')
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
    const id = `${type}-${Date.now()}`
    const newNode: Node = {
      id,
      type,
      position,
      data,
    }
    const newNodes = [...get().nodes, newNode]
    set({ nodes: newNodes })
    // 新节点可能影响拓扑排序
    const newOrder = topologicalSort(newNodes, get().edges)
    set({ pipelineOrder: newOrder })
  },

  // 替换占位节点为具体 Skill 节点
  replacePlaceholderNode: (placeholderId, replacement) => {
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
      nodes: target.nodes,
      edges: target.edges,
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
        nodes: first.nodes,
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
          nodes: state.nodes,
          edges: state.edges,
          pipelineOrder: state.pipelineOrder,
          messages: state.messages,
        }
      : workflow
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
        nodes: data.nodes,
        edges: data.edges,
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
      nodes: state.nodes,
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
      localStorage.setItem('skill-canvas-workflows', JSON.stringify({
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
          localStorage.setItem('skill-canvas-workflows', JSON.stringify({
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
      id: `msg-${Date.now()}`,
      role: 'user',
      content,
      timestamp: Date.now(),
    })
  },

  // 当前选中的模型（从 localStorage 恢复）
  activeModelName: (() => {
    try {
      const saved = localStorage.getItem('skill-canvas-active-model-name')
      if (saved) return saved
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[FlowStore] 读取 skill-canvas-active-model-name 失败:', err)
    }
    return null
  })(),

  setActiveModelName: (name) => {
    set({ activeModelName: name })
    try {
      if (name) {
        localStorage.setItem('skill-canvas-active-model-name', name)
      } else {
        localStorage.removeItem('skill-canvas-active-model-name')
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
      const saved = localStorage.getItem('skill-canvas-permission-mode')
      if (saved === 'strict' || saved === 'default' || saved === 'auto' || saved === 'bypassPermissions') {
        return saved
      }
    } catch (err) {
      console.warn('[FlowStore] 读取 skill-canvas-permission-mode 失败:', err)
    }
    return 'default' as PermissionMode
  })(),

  setPermissionMode: (mode) => {
    set({ permissionMode: mode })
    try {
      localStorage.setItem('skill-canvas-permission-mode', mode)
    } catch (err) {
      console.warn('[FlowStore] 保存 permissionMode 到 localStorage 失败:', err)
    }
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
        localStorage.setItem('skill-canvas-active-template', id)
      } else {
        localStorage.removeItem('skill-canvas-active-template')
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
        try { localStorage.removeItem('skill-canvas-active-template') } catch (err) { console.warn('[FlowStore] 移除 active-template 失败:', err) }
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
          console.log('[FlowStore] 动画演示结束')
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

      console.log(`[FlowStore] 动画演示: ${nodeId} running...`)

      currentIndex++
      setTimeout(runNext, 1500)
    }

    console.log('[FlowStore] 开始动画演示... 顺序:', executionOrder.join(' → '))
    runNext()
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
        body: JSON.stringify(params),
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

  // ===== Skill 内容版本历史 =====

  // P2-16 修复：从 localStorage 恢复版本历史
  skillContentHistory: (() => {
    try {
      const raw = localStorage.getItem('skill-canvas-skill-content-history')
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
      localStorage.setItem('skill-canvas-skill-content-history', JSON.stringify(allHistory))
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
      const data = await response.json() as WorkflowExport
      // 保存为文件下载
      const json = JSON.stringify(data, null, 2)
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
        body: JSON.stringify(data),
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
        nodes: result.nodes,
        edges: result.edges,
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
    set((state) => {
      const newEdges = state.edges.filter((e) => e.id !== edgeId)
      const newCustomEdges = state.customEdges.filter((e) => e.id !== edgeId)
      const newOrder = topologicalSort(state.nodes, newEdges)
      return { edges: newEdges, customEdges: newCustomEdges, pipelineOrder: newOrder }
    })
  },

  updateEdgeLabel: (edgeId, label) => {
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

// ===== WebSocket 事件监听初始化 =====
// P2-11 修复：将模块级 WS 监听器注册移到初始化函数中，支持按需清理

/** Agent Loop 运行超时阈值（5 分钟） */
const RUNNING_TIMEOUT_MS = 5 * 60 * 1000
/** 上次收到消息的时间戳 */
let lastMessageTimestamp = 0
/** 超时检测定时器 */
let runningTimeoutTimer: ReturnType<typeof setInterval> | null = null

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
      console.log('[FlowStore] WebSocket 重连，强制重置运行状态并清理 flowEngine 监听器')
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
      details: { contextWindowUsage, toolCallCount },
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
    if (elapsed > RUNNING_TIMEOUT_MS) {
      console.warn('[FlowStore] 运行超时（5 分钟无新消息），自动取消')
      store.cancelExecution()
    }
  }
}, 30_000) // 每 30 秒检查一次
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

  // P2-11 修复：重置初始化标志
  wsListenersInitialized = false
}

// P2-14 修复：仅在 DEV 模式 + 特定 flag 下暴露动画演示方法到 window
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as any).__demoAnimations = () => useFlowStore.getState().demoAnimations()
}
