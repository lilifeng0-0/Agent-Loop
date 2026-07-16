import { useCallback, useEffect, useRef, useState, type DragEvent, type CSSProperties, type MouseEvent as ReactMouseEvent, Component, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  BackgroundVariant,
  useReactFlow,

  type ReactFlowInstance,
  type Node,
  type NodeChange,
  type Edge,
  type Connection,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Plus, FloppyDisk, ArrowCounterClockwise, DownloadSimple, UploadSimple, SquaresFour, GitBranch, ChartBar, Play } from '@phosphor-icons/react'

import { useFlowStore } from '../store/useFlowStore'
import { useSkillRegistryStore, type InterceptionPointId } from '../store/useSkillRegistryStore'
import { AlignmentGuides } from './AlignmentGuides'
import { getNodeBounds, computeAlignment } from '../utils/alignment-utils'
import type { NodeBounds } from '../utils/alignment-utils'
import { SkillNode } from './nodes/SkillNode'
import { FunctionNode } from './nodes/FunctionNode'
import { EntryNode } from './nodes/EntryNode'
import { ExitNode } from './nodes/ExitNode'
import { InterceptionPointNode } from './nodes/InterceptionPointNode'
import { CLINode } from './nodes/CLINode'
import { MessageEdge } from './edges/MessageEdge'
import { DataFlowEdge } from './edges/DataFlowEdge'
import { SharedSvgDefs } from './edges/shared-edge-animations'
import { SkillConfigPanel } from './SkillConfigPanel'
import { InterceptionPointConfigPanel } from './InterceptionPointConfigPanel'
import { NodeContextMenu } from './NodeContextMenu'
import { PaneContextMenu } from './PaneContextMenu'
import { EdgeContextMenu } from './EdgeContextMenu'
import { SkillSelectorModal } from './SkillSelectorModal'
import { WorkflowTemplates } from './WorkflowTemplates'
import { MultiAgentPanel } from './MultiAgentPanel'
import { PerformancePanel } from './PerformancePanel'
import { performanceMonitor } from '../services/performance-monitor'
import type { NodeTemplate, CustomNodeData, WorkflowTemplate } from '../types'

/** P3-40: FlowCanvas 错误边界 — 防止节点渲染错误导致整个画布崩溃 */
interface FlowErrorBoundaryState {
  hasError: boolean
  error: Error | null
}
class FlowErrorBoundary extends Component<{ children: ReactNode }, FlowErrorBoundaryState> {
  constructor(props: { children: ReactNode }) {
    super(props)
    this.state = { hasError: false, error: null }
  }
  static getDerivedStateFromError(error: Error): FlowErrorBoundaryState {
    return { hasError: true, error }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          height: '100%', gap: 12, color: 'var(--color-danger)', padding: 32,
        }}>
          <span style={{ fontSize: 32 }}>⚠️</span>
          <span style={{ fontSize: 16, fontWeight: 600 }}>画布渲染错误</span>
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)', textAlign: 'center', maxWidth: 400 }}>
            {this.state.error?.message ?? '未知错误'}
          </span>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
            style={{
              padding: '8px 16px', borderRadius: 6, border: '1px solid var(--color-border)',
              background: 'var(--color-surface)', color: 'var(--color-text)', cursor: 'pointer', fontSize: 14,
            }}
          >
            重试
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

const nodeTypes = { skillNode: SkillNode, functionNode: FunctionNode, entryNode: EntryNode, exitNode: ExitNode, interceptionPointNode: InterceptionPointNode, cliNode: CLINode }
const edgeTypes = { messageEdge: MessageEdge, dataFlowEdge: DataFlowEdge }

/** P2-48: 节点数量上限警告阈值 */
const NODE_COUNT_WARNING_THRESHOLD = 100
/** P2-48: 节点数量硬上限（超过此数量拒绝添加新节点） */
const NODE_COUNT_HARD_LIMIT = 200

/** 节点右键菜单状态 */
interface ContextMenuState {
  x: number
  y: number
  nodeId: string
  nodeType: string
}

/** Tab 右键菜单状态 */
interface TabContextMenuState {
  x: number
  y: number
  workflowId: string
  workflowName: string
}

/** 画布空白处右键菜单状态 */
interface PaneContextMenuState {
  x: number
  y: number
}

/** Skill 选择器状态 */
interface SelectorState {
  visible: boolean
  placeholderNodeId: string
  position: { x: number; y: number }
}

/** 粒子特效持续时间 */
const PARTICLE_DURATION = 500

/** 生成随机数（min~max之间） */
const rand = (min: number, max: number) => Math.random() * (max - min) + min

/** 在指定屏幕位置创建粒子特效 */
function createDeleteParticles(screenX: number, screenY: number, nodeWidth: number, nodeHeight: number) {
  const container = document.createElement('div')
  container.style.cssText = 'position:fixed;pointer-events:none;z-index:1000;'
  document.body.appendChild(container)

  const centerX = screenX + nodeWidth / 2
  const centerY = screenY + nodeHeight / 2
  const particleCount = 14
  const colors = ['#615fff', '#7c7fff', '#615fff80', '#615fff40']

  for (let i = 0; i < particleCount; i++) {
    const particle = document.createElement('div')
    particle.className = 'node-delete-particle'

    // 随机起始位置（在节点范围内）
    const startX = centerX + rand(-nodeWidth / 3, nodeWidth / 3)
    const startY = centerY + rand(-nodeHeight / 3, nodeHeight / 3)

    // 随机飞散方向（从中心向外）
    const angle = (Math.PI * 2 * i) / particleCount + rand(-0.3, 0.3)
    const distance = rand(40, 100)
    const dx = Math.cos(angle) * distance
    const dy = Math.sin(angle) * distance

    particle.style.left = `${startX}px`
    particle.style.top = `${startY}px`
    particle.style.background = colors[Math.floor(Math.random() * colors.length)]
    particle.style.width = `${rand(3, 8)}px`
    particle.style.height = particle.style.width
    particle.style.setProperty('--px', `${dx}px`)
    particle.style.setProperty('--py', `${dy}px`)

    container.appendChild(particle)
  }

  // 动画完成后清理
  setTimeout(() => {
    container.remove()
  }, PARTICLE_DURATION + 50)
}

/** 播放粒子特效后移除节点 */
const dissolveAndRemoveNode = (nodeId: string, onNodesChange: (changes: NodeChange[]) => void) => {
  const nodeEl = document.querySelector(`.react-flow__node[data-id="${nodeId}"]`) as HTMLElement | null
  if (nodeEl) {
    // 获取节点在屏幕上的位置和尺寸
    const rect = nodeEl.getBoundingClientRect()

    // 先隐藏节点（立即消失，不干扰粒子效果）
    nodeEl.style.opacity = '0'
    nodeEl.style.transition = 'opacity 100ms ease'

    // 在节点位置创建粒子特效
    createDeleteParticles(rect.left, rect.top, rect.width, rect.height)

    // 粒子动画完成后实际移除节点
    setTimeout(() => {
      onNodesChange([{ type: 'remove', id: nodeId }])
    }, PARTICLE_DURATION)
  } else {
    // 找不到 DOM 元素时直接移除（降级处理）
    onNodesChange([{ type: 'remove', id: nodeId }])
  }
}

/** 电弧闪烁时长（ms） */
const ARC_FLICKER_DURATION = 250

/**
 * 沿连接线路径创建电弧消散动画
 * 两阶段：1) 连线短路闪烁 2) 从两端向中间消融 + 电火花飞溅
 * 视觉上像电线被切断时的电弧熄灭
 * @param edgeId - 连接线 ID
 * @param onFlickerDone - 闪烁结束后的回调（用于实际移除连线）
 */
function createEdgeArcDissolve(edgeId: string, onFlickerDone: () => void): void {
  // 阶段1：给连线 DOM 元素添加闪烁 class
  const edgeElement = document.querySelector(
    `.react-flow__edge[data-id="${edgeId}"]`
  ) as HTMLElement | null

  if (edgeElement) {
    edgeElement.classList.add('edge-arc-dissolve')
  }

  // 阶段2：闪烁结束后，采样路径生成电火花，然后移除连线
  setTimeout(() => {
    // 在移除连线前采样路径点（移除后 DOM 就没了）
    const edgePath = document.querySelector(
      `.react-flow__edge[data-id="${edgeId}"] path`
    ) as SVGPathElement | null

    if (edgePath) {
      const pathLength = edgePath.getTotalLength()
      const svgElement = edgePath.closest('svg')
      const ctm = svgElement?.getScreenCTM()

      // 每 12px 一个火花，至少 20 个，最多 50 个
      const sparkCount = Math.min(50, Math.max(20, Math.floor(pathLength / 12)))

      for (let i = 0; i < sparkCount; i++) {
        const distance = (i / sparkCount) * pathLength
        const point = edgePath.getPointAtLength(distance)

        let screenX: number
        let screenY: number
        if (ctm) {
          screenX = ctm.a * point.x + ctm.c * point.y + ctm.e
          screenY = ctm.b * point.x + ctm.d * point.y + ctm.f
        } else {
          const svgRect = svgElement?.getBoundingClientRect()
          screenX = (svgRect?.left ?? 0) + point.x
          screenY = (svgRect?.top ?? 0) + point.y
        }

        createSingleSpark(screenX, screenY, i, sparkCount)
      }
    }

    // 实际移除连线
    onFlickerDone()
  }, ARC_FLICKER_DURATION)
}

/**
 * 在指定屏幕位置创建单个电火花
 * 火花从连线位置向四周飞溅，模拟电弧断开时的火花
 */
function createSingleSpark(x: number, y: number, index: number, total: number): void {
  const spark = document.createElement('div')
  spark.className = 'edge-delete-spark'

  // 火花大小 (1.5-3px)
  const size = 1.5 + Math.random() * 1.5

  // 从两端向中间消融：两端火花先出现，中间后出现
  const distFromStart = index / total
  const distFromEnd = 1 - distFromStart
  const distFromNearestEnd = Math.min(distFromStart, distFromEnd)
  // 两端延迟 0ms，中间延迟 200ms
  const delay = distFromNearestEnd * 200 + Math.random() * 40

  // 火花飞散方向：垂直于路径 + 随机扰动
  const angle = Math.random() * Math.PI * 2
  const flyDistance = 4 + Math.random() * 10
  const sparkX = Math.cos(angle) * flyDistance
  const sparkY = Math.sin(angle) * flyDistance

  spark.style.cssText = `
    position: fixed;
    left: ${x - size / 2}px;
    top: ${y - size / 2}px;
    width: ${size}px;
    height: ${size}px;
    animation-delay: ${delay}ms;
    --spark-x: ${sparkX}px;
    --spark-y: ${sparkY}px;
    pointer-events: none;
    z-index: 1000;
  `

  document.body.appendChild(spark)
  spark.addEventListener('animationend', () => spark.remove())
  setTimeout(() => spark.remove(), 800)
}

export function FlowCanvas() {
  const reactFlowWrapper = useRef<HTMLDivElement>(null)
  const reactFlowInstance = useRef<ReactFlowInstance | null>(null)
  const { getNodes } = useReactFlow()


  // 拖拽前快照（用于撤销/重做：保存拖拽开始时的画布状态）
  const dragStartSnapshot = useRef<{ nodes: Node[], edges: Edge[] } | null>(null)

  // 剪贴板状态（用于复制/粘贴节点）
  const [clipboardNodes, setClipboardNodes] = useState<Array<{ type: string; position: { x: number; y: number }; data: CustomNodeData }>>([])

  // 画布核心状态
  const nodes = useFlowStore((s) => s.nodes)
  const edges = useFlowStore((s) => s.edges)
  const onNodesChange = useFlowStore((s) => s.onNodesChange)
  const onEdgesChange = useFlowStore((s) => s.onEdgesChange)
  const onConnect = useFlowStore((s) => s.onConnect)
  const addNodeFromTemplate = useFlowStore((s) => s.addNodeFromTemplate)
  const addCustomEdge = useFlowStore((s) => s.addCustomEdge)
  const removeCustomEdge = useFlowStore((s) => s.removeCustomEdge)
  const updateEdgeLabel = useFlowStore((s) => s.updateEdgeLabel)
  const agentLoopIsRunning = useFlowStore((s) => s.agentLoop.isRunning)

  // 对齐功能状态
  const alignmentConfig = useFlowStore((s) => s.alignmentConfig)
  const alignmentGuides = useFlowStore((s) => s.alignmentGuides)
  const setAlignmentGuides = useFlowStore((s) => s.setAlignmentGuides)
  const clearAlignmentGuides = useFlowStore((s) => s.clearAlignmentGuides)

  // React Flow viewport 状态（用于对齐辅助线坐标转换）
  const [viewport, setViewport] = useState({ x: 0, y: 0, zoom: 1 })

  // 多画布状态
  const workflows = useFlowStore((s) => s.workflows)
  const activeWorkflowId = useFlowStore((s) => s.activeWorkflowId)
  const createWorkflow = useFlowStore((s) => s.createWorkflow)
  const switchWorkflow = useFlowStore((s) => s.switchWorkflow)
  const deleteWorkflow = useFlowStore((s) => s.deleteWorkflow)
  const exportWorkflow = useFlowStore((s) => s.exportWorkflow)
  const importWorkflow = useFlowStore((s) => s.importWorkflow)
  const exportWorkflowToApi = useFlowStore((s) => s.exportWorkflowToApi)
  const importWorkflowFromApi = useFlowStore((s) => s.importWorkflowFromApi)

  // 导入文件选择器 ref
  const importInputRef = useRef<HTMLInputElement>(null)

  // 配置面板状态
  const [activeConfigNodeId, setActiveConfigNodeId] = useState<string | null>(null)
  const [activeConfigSkillType, setActiveConfigSkillType] = useState<string>('')
  const [activeIpConfigNodeId, setActiveIpConfigNodeId] = useState<string | null>(null)

  // 右键菜单状态
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)

  // Tab 右键菜单状态
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null)

  // 画布空白处右键菜单状态
  const [paneContextMenu, setPaneContextMenu] = useState<PaneContextMenuState | null>(null)

  // 连线右键菜单状态
  const [edgeContextMenu, setEdgeContextMenu] = useState<{ x: number; y: number; edgeId: string } | null>(null)

  // Skill 选择器状态
  const [selectorState, setSelectorState] = useState<SelectorState>({
    visible: false,
    placeholderNodeId: '',
    position: { x: 0, y: 0 },
  })


  // 工作流模板面板状态
  const [showTemplates, setShowTemplates] = useState(false)

  // 多 Agent 编排面板状态
  const [showMultiAgentPanel, setShowMultiAgentPanel] = useState(false)

  // 性能监控面板状态
  const [showPerformancePanel, setShowPerformancePanel] = useState(false)

  // P2-48: 节点数量警告
  const [nodeCountWarning, setNodeCountWarning] = useState<string | null>(null)

  // P2-48: 监控节点数量，超过阈值时显示警告
  useEffect(() => {
    if (nodes.length > NODE_COUNT_HARD_LIMIT) {
      setNodeCountWarning(`节点数 (${nodes.length}) 已超过上限 ${NODE_COUNT_HARD_LIMIT}，画布性能可能严重下降。建议删除不必要的节点。`)
    } else if (nodes.length > NODE_COUNT_WARNING_THRESHOLD) {
      setNodeCountWarning(`节点数 (${nodes.length}) 超过 ${NODE_COUNT_WARNING_THRESHOLD}，画布性能可能受影响。`)
    } else {
      setNodeCountWarning(null)
    }
  }, [nodes.length])

  // 选中的连线（用于删除和编辑标签）
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null)
  const [editingEdgeLabel, setEditingEdgeLabel] = useState('')


  // 获取当前配置面板对应的 skillType
  const configNode = activeConfigNodeId
    ? nodes.find((n) => n.id === activeConfigNodeId)
    : null
  const configSkillType = activeConfigSkillType || ((configNode?.data as Record<string, unknown>)?.skillType as string) || ''

  // 初始化 ReactFlow 实例
  const onInit = useCallback((instance: ReactFlowInstance) => {
    reactFlowInstance.current = instance
    // 确保初始化时没有节点被选中（防止 localStorage 残留 selected 状态）
    // 使用 onNodesChange 发送 select 类型变更，避免 setNodes() 产生 replace 变更
    // 导致内部节点属性泄漏到 Zustand store（与 onNodeDragStop 修复同理）
    const currentNodes = instance.getNodes()
    if (currentNodes.some(n => n.selected)) {
      useFlowStore.getState().onNodesChange(
        currentNodes.filter(n => n.selected).map(n => ({
          id: n.id,
          type: 'select' as const,
          selected: false,
        }))
      )
    }
    // 同步初始 viewport（fitView 后实际 viewport 与默认值 {0,0,1} 不同）
    const initialViewport = instance.getViewport()
    setViewport(initialViewport)
  }, [])

  // 拖拽经过时允许放置（阻止浏览器默认行为，否则会打开新网页）
  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }, [])

  // 从侧栏拖拽放置节点到画布
  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      performanceMonitor.startMeasure('canvas:render-drop')
      const dataStr = event.dataTransfer.getData('application/reactflow') || event.dataTransfer.getData('text/plain')
      if (!dataStr) return

      let template: NodeTemplate
      try {
        template = JSON.parse(dataStr)
      } catch {
        // 非 JSON 拖拽数据（如从外部拖入文本），忽略
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      // P2-46: 拖拽数据格式校验 — 确保必需字段存在且类型正确
      if (
        !template ||
        typeof template !== 'object' ||
        typeof template.label !== 'string' ||
        typeof template.nodeType !== 'string' ||
        typeof template.category !== 'string'
      ) {
        console.warn('[FlowCanvas] 拖拽数据格式校验失败，缺少必需字段 (label/nodeType/category):', template)
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      // P2-46: 校验 nodeType 是否为已知类型
      const validNodeTypes = ['skillNode', 'functionNode', 'entryNode', 'exitNode', 'interceptionPointNode', 'cliNode']
      if (!validNodeTypes.includes(template.nodeType)) {
        console.warn(`[FlowCanvas] 拖拽数据包含未知的 nodeType: ${template.nodeType}`)
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      // P2-46: 校验 category 是否为已知分类
      const validCategories = ['strategy', 'function', 'entry', 'exit']
      if (!validCategories.includes(template.category)) {
        console.warn(`[FlowCanvas] 拖拽数据包含未知的 category: ${template.category}`)
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      // P2-48: 节点数量硬上限检查
      const currentNodes = useFlowStore.getState().nodes
      if (currentNodes.length >= NODE_COUNT_HARD_LIMIT) {
        console.warn(`[FlowCanvas] 节点数量已达上限 ${NODE_COUNT_HARD_LIMIT}，拒绝添加新节点`)
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      if (!reactFlowInstance.current || !reactFlowWrapper.current) return

      // 检查是否拖拽到了拦截点节点上方
      // 通过 React Flow 的 getNodes 查找鼠标位置下方的节点
      const bounds = reactFlowWrapper.current.getBoundingClientRect()
      const flowPosition = reactFlowInstance.current.screenToFlowPosition({
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      })

      // 查找鼠标位置下方的拦截点节点
      const nodes = useFlowStore.getState().nodes
      const interceptionPointNode = nodes.find((n) => {
        if (n.type !== 'interceptionPointNode') return false
        // 简单的矩形碰撞检测
        const nodeWidth = 260
        const nodeHeight = 80
        const nx = n.position.x
        const ny = n.position.y
        return (
          flowPosition.x >= nx &&
          flowPosition.x <= nx + nodeWidth &&
          flowPosition.y >= ny &&
          flowPosition.y <= ny + nodeHeight
        )
      })

      if (interceptionPointNode) {
        // 拖拽到拦截点节点上 → 添加 Skill 到该拦截点
        const ipData = interceptionPointNode.data as Record<string, unknown>
        const ipId = ipData.interceptionPointId as string
        if (ipId && template.subType) {
          // subType 是 camelCase，需要查找对应的 manifest.id（kebab-case）
          const entry = useSkillRegistryStore.getState().entries.find(
            (e) => (e.subType ?? e.manifest.id) === template.subType
          )
          const skillId = entry?.manifest.id ?? template.subType
          useFlowStore.getState().addSkillToInterceptionPoint(ipId, skillId)
        }
        // 清除所有拦截点的高亮状态
        for (const node of nodes) {
          if (node.type === 'interceptionPointNode') {
            useFlowStore.getState().setNodeData(node.id, { isDragOver: false })
          }
        }
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      // 通用 Skill 节点（占位节点）→ 创建占位节点 + 弹出选择器
      if (template.category === 'strategy' && template.subType === 'skillPlaceholder') {
        const placeholderId = `skill-placeholder-${Date.now()}`
        const nodeData: CustomNodeData = {
          label: 'Skill',
          description: '选择一个 Skill',
          category: 'strategy',
          skillType: 'skillPlaceholder',
          icon: 'skillPlaceholder',
          color: 'var(--color-accent)',
          isActive: false,
          status: 'idle',
          isPlaceholder: true,
        } as CustomNodeData
        addNodeFromTemplate('skillNode', flowPosition, nodeData)

        // 弹出 Skill 选择器
        setSelectorState({
          visible: true,
          placeholderNodeId: placeholderId,
          position: { x: event.clientX, y: event.clientY },
        })
        performanceMonitor.endMeasure('canvas:render-drop')
        return
      }

      // 其他节点正常创建
      const nodeData: CustomNodeData = {
        label: template.label,
        description: template.description,
        category: template.category as CustomNodeData['category'],
        icon: template.icon,
        color: template.color,
        isActive: false,
        status: 'idle',
        ...(template.category === 'strategy'
          ? { skillType: template.subType as string, isUserSkill: template.isUserSkill, skillKind: template.skillKind }
          : template.category === 'function'
            ? { funcType: template.subType as string }
            : {}),
      } as CustomNodeData
      addNodeFromTemplate(template.nodeType, flowPosition, nodeData)
      performanceMonitor.endMeasure('canvas:render-drop')
    },
    [addNodeFromTemplate],
  )

  // Skill 选择确认回调
  const handleSkillSelect = useCallback((skillType: string, modelName: string | null) => {
    const { placeholderNodeId } = selectorState
    if (placeholderNodeId) {
      useFlowStore.getState().replacePlaceholderNode(placeholderNodeId, { skillType, modelName })
    }
    setSelectorState({ visible: false, placeholderNodeId: '', position: { x: 0, y: 0 } })
  }, [selectorState])

  // Skill 选择取消回调
  const handleSkillSelectCancel = useCallback(() => {
    const { placeholderNodeId } = selectorState
    if (placeholderNodeId) {
      // 移除占位节点
      useFlowStore.getState().removeNode(placeholderNodeId)
    }
    setSelectorState({ visible: false, placeholderNodeId: '', position: { x: 0, y: 0 } })
  }, [selectorState])

  // 节点单击：打开 SkillConfigPanel 或拦截点配置面板
  const onNodeClick = useCallback((_event: React.MouseEvent, node: { id: string; type?: string; data: unknown }) => {
    const data = node.data as Record<string, unknown>
    const skillType = data.skillType as string | undefined
    if (skillType) {
      // Skill 节点：打开 SkillConfigPanel
      setActiveConfigNodeId(node.id)
      setActiveConfigSkillType(skillType)
    } else if (node.type === 'interceptionPointNode') {
      // 拦截点节点：打开 InterceptionPointConfigPanel
      setActiveIpConfigNodeId(node.id)
      // 同时展开节点
      useFlowStore.getState().setNodeData(node.id, { isExpanded: true })
    }
  }, [])

  // 节点拖拽中：实时计算对齐辅助线和吸附偏移
  const onNodeDrag = useCallback((_event: MouseEvent | TouchEvent, node: { id: string; position: { x: number; y: number } }) => {
    const store = useFlowStore.getState()
    const config = store.alignmentConfig

    // 如果两种对齐都未启用，跳过计算
    if (!config.gridSnapEnabled && !config.smartGuidesEnabled) {
      store.clearAlignmentGuides()
      return
    }

    // 获取所有节点的边界信息
    const allNodes = store.nodes
    const allBounds = getNodeBounds(allNodes)

    // 找到当前拖拽节点的边界
    const draggingBounds = allBounds.find((b) => b.id === node.id)
    if (!draggingBounds) return

    // 更新拖拽节点的位置（使用最新的 node.position）
    const updatedDragging: NodeBounds = {
      ...draggingBounds,
      x: node.position.x,
      y: node.position.y,
    }

    // 其它节点（排除当前拖拽节点）
    const otherBounds = allBounds.filter((b) => b.id !== node.id)

    // 计算对齐结果
    const result = computeAlignment(updatedDragging, otherBounds, config)

    // 更新对齐辅助线
    store.setAlignmentGuides(result.guides)
  }, [])

  // 节点拖拽开始：清除旧的对齐辅助线 + 保存拖拽前快照
  const onNodeDragStart = useCallback(() => {
    useFlowStore.getState().clearAlignmentGuides()
    // 保存拖拽开始时的画布状态快照（用于撤销/重做）
    const { nodes, edges } = useFlowStore.getState()
    dragStartSnapshot.current = {
      nodes: JSON.parse(JSON.stringify(nodes)),
      edges: JSON.parse(JSON.stringify(edges)),
    }
    // 拖拽开始时，为被拖拽节点添加拖拽样式
    document.body.style.cursor = 'grabbing'
  }, [])

  // 节点拖拽结束：应用吸附偏移并清除辅助线 + 推入撤销历史
  const onNodeDragStop = useCallback((_event: MouseEvent | TouchEvent, node: { id: string; position: { x: number; y: number } }) => {
    const store = useFlowStore.getState()
    const config = store.alignmentConfig

    // 检查拖拽是否真正改变了位置，如果是则将拖拽前快照推入历史
    if (dragStartSnapshot.current) {
      const startNode = dragStartSnapshot.current.nodes.find(n => n.id === node.id)
      if (startNode && (startNode.position.x !== node.position.x || startNode.position.y !== node.position.y)) {
        // 位置确实变了，将拖拽前状态推入历史
        store.pushCanvasSnapshot(dragStartSnapshot.current)
      }
      dragStartSnapshot.current = null
    }

    if (config.gridSnapEnabled || config.smartGuidesEnabled) {
      // 重新计算吸附偏移（最终位置）
      const allNodes = store.nodes
      const allBounds = getNodeBounds(allNodes)
      const draggingBounds = allBounds.find((b) => b.id === node.id)

      if (draggingBounds) {
        const updatedDragging: NodeBounds = {
          ...draggingBounds,
          x: node.position.x,
          y: node.position.y,
        }
        const otherBounds = allBounds.filter((b) => b.id !== node.id)
        const result = computeAlignment(updatedDragging, otherBounds, config)

        // 如果有吸附偏移，更新节点位置
        if (result.snapOffset.dx !== 0 || result.snapOffset.dy !== 0) {
          const newX = node.position.x + result.snapOffset.dx
          const newY = node.position.y + result.snapOffset.dy
          // 直接更新 Zustand store，而非通过 reactFlowInstance.setNodes()
          // 原因：setNodes() 会产生 replace 类型变更，携带内部节点属性（internals/measured），
          // 导致 Zustand store 中的节点数据被内部节点数据覆盖，造成 measured 丢失，
          // 进而使 adoptUserNodes > parseHandles 返回 undefined 的 handleBounds，
          // 触发 getNodesInside 的 forceInitialRender=true，导致框选误选 bug。
          useFlowStore.getState().onNodesChange([{
            id: node.id,
            type: 'position',
            position: { x: newX, y: newY },
            dragging: false,
          }])
        }
      }
    }

    // 清除辅助线
    store.clearAlignmentGuides()
    // 拖拽结束时恢复光标
    document.body.style.cursor = ''
  }, [])

  // 画布移动/缩放时更新 viewport（用于对齐辅助线坐标转换）
  const onMove = useCallback((_event: MouseEvent | TouchEvent | null, viewport: { x: number; y: number; zoom: number }) => {
    setViewport(viewport)
  }, [])

  // 节点右键：弹出上下文菜单
  const onNodeContextMenu = useCallback((event: React.MouseEvent, node: { id: string; type?: string }) => {
    event.preventDefault()
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      nodeId: node.id,
      nodeType: node.type ?? 'skillNode',
    })
  }, [])

  // 画布点击：关闭右键菜单 + 关闭配置面板 + 清除选中连线
  const onPaneClick = useCallback(() => {
    setContextMenu(null)
    setTabContextMenu(null)
    setPaneContextMenu(null)
    setEdgeContextMenu(null)
    setActiveConfigNodeId(null)
    setActiveConfigSkillType('')
    setActiveIpConfigNodeId(null)
    setSelectedEdgeId(null)
    setEditingEdgeId(null)
  }, [])

  // 画布空白处右键：弹出上下文菜单
  const onPaneContextMenu = useCallback((event: MouseEvent | ReactMouseEvent<Element, MouseEvent>) => {
    event.preventDefault()
    setPaneContextMenu({ x: event.clientX, y: event.clientY })
  }, [])

  // 连线连接回调：用户从输出端口拖拽到输入端口时触发
  const handleConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target) return
    // 判断是否为条件分支连线（从 decide 拦截点出发）
    const sourceNode = nodes.find((n) => n.id === connection.source)
    const sourceData = sourceNode?.data as Record<string, unknown> | undefined
    const isConditional = sourceData?.interceptionPointId === 'decide'
    addCustomEdge(
      connection.source,
      connection.target,
      undefined,
      isConditional ? 'conditional' : 'dataFlow',
      connection.sourceHandle ?? undefined,
      connection.targetHandle ?? undefined,
    )
  }, [nodes, addCustomEdge])

  // 连线点击：选中连线
  const onEdgeClick = useCallback((event: ReactMouseEvent, edge: Edge) => {
    event.stopPropagation()
    setSelectedEdgeId(edge.id)
  }, [])

  // 连线双击：编辑标签
  const onEdgeDoubleClick = useCallback((event: ReactMouseEvent, edge: Edge) => {
    event.stopPropagation()
    setEditingEdgeId(edge.id)
    setEditingEdgeLabel((edge.label as string) ?? '')
  }, [])

  // 连线右键：弹出上下文菜单
  const onEdgeContextMenu = useCallback((event: ReactMouseEvent, edge: Edge) => {
    event.preventDefault()
    setEdgeContextMenu({ x: event.clientX, y: event.clientY, edgeId: edge.id })
  }, [])

  // 连线右键菜单：删除连线（先播放电弧消散动画再移除）
  const handleContextMenuDeleteEdge = useCallback((edgeId: string) => {
    createEdgeArcDissolve(edgeId, () => {
      removeCustomEdge(edgeId)
      setSelectedEdgeId(null)
    })
  }, [removeCustomEdge])

  // 连线右键菜单：编辑标签
  const handleContextMenuEditLabel = useCallback((edgeId: string) => {
    const edge = edges.find((e) => e.id === edgeId)
    setEditingEdgeId(edgeId)
    setEditingEdgeLabel((edge?.label as string) ?? '')
  }, [edges])

  // 确认连线标签编辑
  const confirmEdgeLabel = useCallback(() => {
    if (editingEdgeId && editingEdgeLabel.trim()) {
      updateEdgeLabel(editingEdgeId, editingEdgeLabel.trim())
    }
    setEditingEdgeId(null)
    setEditingEdgeLabel('')
  }, [editingEdgeId, editingEdgeLabel, updateEdgeLabel])

  // 删除选中的连线（先播放电弧消散动画再移除）
  const handleDeleteEdge = useCallback(() => {
    if (selectedEdgeId) {
      const edgeId = selectedEdgeId
      createEdgeArcDissolve(edgeId, () => {
        removeCustomEdge(edgeId)
        setSelectedEdgeId(null)
      })
    }
  }, [selectedEdgeId, removeCustomEdge])

  // 全局键盘事件：撤销/重做快捷键（使用 window 监听，不依赖 React Flow 焦点）
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      // 排除输入框焦点场景，避免编辑文本时误触发
      const target = event.target as HTMLElement
      const isEditable = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
      if (isEditable) return

      const isMod = event.ctrlKey || event.metaKey
      if (isMod && event.key === 'z' && !event.shiftKey) {
        // Ctrl+Z / Cmd+Z：撤销
        event.preventDefault()
        useFlowStore.getState().undo()
        return
      }
      if (isMod && event.key === 'z' && event.shiftKey) {
        // Ctrl+Shift+Z / Cmd+Shift+Z：重做
        event.preventDefault()
        useFlowStore.getState().redo()
        return
      }
      if (isMod && event.key === 'y') {
        // Ctrl+Y / Cmd+Y：重做
        event.preventDefault()
        useFlowStore.getState().redo()
        return
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [])

  // 键盘事件：Delete 键删除选中的连线 + 对齐快捷键
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Delete' && selectedEdgeId) {
      handleDeleteEdge()
    }
    // Delete 键删除选中的节点（带消散动画）
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const selectedNodes = nodes.filter((n) => n.selected)
      if (selectedNodes.length > 0) {
        const store = useFlowStore.getState()
        for (const node of selectedNodes) {
          dissolveAndRemoveNode(node.id, store.onNodesChange)
        }
      }
    }
    // 对齐快捷键（排除输入框焦点场景，避免编辑文本时误触发）
    const target = event.target as HTMLElement
    const isEditable = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
    if (isEditable) return

    if (event.key === 'g' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      useFlowStore.getState().toggleGridSnap()
    }
    if (event.key === 'S' && event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      useFlowStore.getState().toggleSmartGuides()
    }
  }, [selectedEdgeId, handleDeleteEdge, nodes])

  // 关闭配置面板
  const closeConfigPanel = useCallback(() => {
    setActiveConfigNodeId(null)
    setActiveConfigSkillType('')
  }, [])

  // 关闭拦截点配置面板
  const closeIpConfigPanel = useCallback(() => {
    setActiveIpConfigNodeId(null)
  }, [])

  // 从右键菜单打开配置面板
  const openConfigFromContextMenu = useCallback(() => {
    if (contextMenu) {
      const node = nodes.find((n) => n.id === contextMenu.nodeId)
      const data = node?.data as Record<string, unknown> | undefined
      const skillType = data?.skillType as string | undefined
      if (skillType) {
        setActiveConfigNodeId(contextMenu.nodeId)
        setActiveConfigSkillType(skillType)
      }
    }
  }, [contextMenu, nodes])

  // 从右键菜单打开拦截点配置（展开节点）
  const openInterceptionPointConfig = useCallback((nodeId: string) => {
    useFlowStore.getState().setNodeData(nodeId, { isExpanded: true })
  }, [])

  // 复制节点到剪贴板
  const handleCopyNode = useCallback((nodeId: string) => {
    const node = useFlowStore.getState().nodes.find((n) => n.id === nodeId)
    if (!node) return
    setClipboardNodes([{
      type: node.type ?? 'skillNode',
      position: node.position,
      data: { ...node.data } as CustomNodeData,
    }])
  }, [])

  // 粘贴节点（从剪贴板读取，在右键菜单位置偏移创建新节点）
  const handlePasteNode = useCallback(() => {
    if (clipboardNodes.length === 0) return
    const store = useFlowStore.getState()
    for (const item of clipboardNodes) {
      // 生成新节点 ID，偏移位置避免重叠
      const newPosition = {
        x: item.position.x + 50,
        y: item.position.y + 50,
      }
      // 如果有右键菜单位置，使用该位置作为基准
      if (paneContextMenu) {
        const bounds = reactFlowWrapper.current?.getBoundingClientRect()
        if (bounds && reactFlowInstance.current) {
          const flowPos = reactFlowInstance.current.screenToFlowPosition({
            x: paneContextMenu.x - bounds.left,
            y: paneContextMenu.y - bounds.top,
          })
          newPosition.x = flowPos.x + 50
          newPosition.y = flowPos.y + 50
        }
      }
      // 重置运行时状态
      const newData = {
        ...item.data,
        isActive: false,
        status: 'idle',
      } as CustomNodeData
      store.addNodeFromTemplate(item.type, newPosition, newData)
    }
  }, [clipboardNodes, paneContextMenu])

  // 全选节点
  const handleSelectAll = useCallback(() => {
    if (!reactFlowInstance.current) return
    // 使用 onNodesChange 发送 select 类型变更，避免 setNodes() 产生 replace 变更
    // 导致内部节点属性泄漏到 Zustand store（与 onNodeDragStop 修复同理）
    const allNodes = useFlowStore.getState().nodes
    useFlowStore.getState().onNodesChange(
      allNodes.filter(n => !n.selected).map(n => ({
        id: n.id,
        type: 'select' as const,
        selected: true,
      }))
    )
    // 可选：调整视图以显示所有节点
    reactFlowInstance.current.fitView({ padding: 0.2, duration: 300 })
  }, [])

  // 画布空白处右键菜单：保存为模板
  const handleSaveAsTemplate = useCallback(() => {
    const store = useFlowStore.getState()
    const activeWf = store.workflows.find(w => w.id === store.activeWorkflowId)
    if (!activeWf) return

    // 从当前画布节点提取拦截点配置
    const interceptionPoints = store.nodes
      .filter(n => n.type === 'interceptionPointNode')
      .map(n => {
        const data = n.data as Record<string, unknown>
        return {
          id: (data.interceptionPointId ?? 'preprocess') as InterceptionPointId,
          mountedSkills: (data.mountedSkills as string[]) ?? [],
          ...(data.loopCondition ? { loopCondition: data.loopCondition as string } : {}),
          ...(data.maxIterations ? { maxIterations: data.maxIterations as number } : {}),
        }
      })

    const template: WorkflowTemplate = {
      id: `user-${Date.now()}`,
      name: activeWf.name,
      description: `从工作流"${activeWf.name}"保存的模板`,
      interceptionPoints,
    }

    store.addUserTemplate(template)
    setPaneContextMenu(null)
  }, [])

  // 画布空白处右键菜单：刷新页面（浏览器页面级刷新）
  const handleRefreshWorkflow = useCallback(() => {
    window.location.reload()
  }, [])

  // 工具栏：新建 Workflow
  const handleNewWorkflow = useCallback(() => {
    useFlowStore.getState().newWorkflow()
  }, [])

  // 工具栏：保存 Workflow
  const handleSaveWorkflow = useCallback(() => {
    useFlowStore.getState().saveWorkflow()
  }, [])

  // 工具栏：恢复默认 Workflow
  const handleDefaultWorkflow = useCallback(() => {
    useFlowStore.getState().loadDefaultWorkflow()
  }, [])

  // 工具栏：导出当前 Workflow（优先使用 API，降级使用本地导出）
  const handleExportWorkflow = useCallback(() => {
    useFlowStore.getState().exportWorkflowToApi()
  }, [])

  // 工具栏：导入 Workflow
  const handleImportWorkflow = useCallback(() => {
    importInputRef.current?.click()
  }, [])

  // 处理导入文件选择（优先使用 API，降级使用本地导入）
  const handleImportFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async (ev) => {
      const json = ev.target?.result as string
      try {
        const data = JSON.parse(json)
        // 尝试使用 API 导入
        const success = await useFlowStore.getState().importWorkflowFromApi(data)
        if (!success) {
          console.warn('[FlowCanvas] API 导入失败，尝试本地导入')
          // 降级：使用本地导入
          const result = useFlowStore.getState().importWorkflow(json)
          if (!result) {
            console.warn('[FlowCanvas] 本地导入也失败：JSON 格式无效')
          }
        }
      } catch {
        // JSON 解析失败，尝试本地导入
        const result = useFlowStore.getState().importWorkflow(json)
        if (!result) {
          console.warn('[FlowCanvas] 导入失败：JSON 格式无效')
        }
      }
    }
    reader.readAsText(file)
    // 重置 input 以允许重复选择同一文件
    e.target.value = ''
  }, [])

  // Tab 栏：双击重命名
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingTabName, setEditingTabName] = useState('')

  const handleTabDoubleClick = useCallback((id: string, currentName: string) => {
    setEditingTabId(id)
    setEditingTabName(currentName)
  }, [])

  // Tab 右键：弹出上下文菜单
  const handleTabContextMenu = useCallback((e: ReactMouseEvent, workflowId: string, workflowName: string) => {
    e.preventDefault()
    e.stopPropagation()
    setTabContextMenu({ x: e.clientX, y: e.clientY, workflowId, workflowName })
  }, [])

  const handleTabNameConfirm = useCallback(() => {
    if (editingTabId && editingTabName.trim()) {
      useFlowStore.getState().renameWorkflow(editingTabId, editingTabName.trim())
    }
    setEditingTabId(null)
    setEditingTabName('')
  }, [editingTabId, editingTabName])

  const handleTabNameKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleTabNameConfirm()
    } else if (e.key === 'Escape') {
      setEditingTabId(null)
      setEditingTabName('')
    }
  }, [handleTabNameConfirm])

  /** 工具栏按钮样式 */
  const toolbarBtnStyle: CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 32, height: 32, borderRadius: 6,
    background: 'var(--color-panel)', border: '1px solid var(--color-border)',
    color: 'var(--color-text-secondary)', cursor: 'pointer',
    transition: 'all var(--transition-base)',
  }

  return (
    <div className="w-full h-full" ref={reactFlowWrapper} onContextMenu={(e) => e.preventDefault()}>
      {/* Workflow Tab 栏 */}
      <div style={{
        position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10,
        display: 'flex', alignItems: 'center',
        background: 'var(--color-panel)', borderBottom: '1px solid var(--color-border)',
        height: 36, paddingLeft: 8, paddingRight: 8,
      }}>
        {workflows.map((wf) => (
          <div
            key={wf.id}
            onClick={() => switchWorkflow(wf.id)}
            onDoubleClick={() => handleTabDoubleClick(wf.id, wf.name)}
            onContextMenu={(e) => handleTabContextMenu(e, wf.id, wf.name)}
            style={{
              display: 'flex', alignItems: 'center', gap: 6,
              padding: '4px 12px', borderRadius: '6px 6px 0 0',
              fontSize: 13, cursor: 'pointer',
              background: wf.id === activeWorkflowId ? 'var(--color-canvas)' : 'transparent',
              color: wf.id === activeWorkflowId ? 'var(--color-text)' : 'var(--color-text-tertiary)',
              border: wf.id === activeWorkflowId ? '1px solid var(--color-border)' : '1px solid transparent',
              borderBottom: 'none',
              transition: 'all var(--transition-base)',
              maxWidth: 160,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {editingTabId === wf.id ? (
              <input
                value={editingTabName}
                onChange={(e) => setEditingTabName(e.target.value)}
                onBlur={handleTabNameConfirm}
                onKeyDown={handleTabNameKeyDown}
                autoFocus
                style={{
                  fontSize: 13,
                  background: 'var(--color-input)',
                  border: '1px solid var(--color-accent)',
                  borderRadius: 3,
                  color: 'var(--color-text)',
                  padding: '0 4px',
                  width: 100,
                  outline: 'none',
                }}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span>{wf.name}</span>
            )}
            {workflows.length > 1 && editingTabId !== wf.id && (
              <span
                onClick={(e) => { e.stopPropagation(); deleteWorkflow(wf.id) }}
                style={{ fontSize: 11, opacity: 0.5, cursor: 'pointer', lineHeight: 1 }}
                title="关闭"
              >
                ×
              </span>
            )}
          </div>
        ))}
        {/* 新建 Tab 按钮 */}
        <button
          onClick={() => createWorkflow()}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 28, height: 28, borderRadius: 4,
            border: '1px dashed var(--color-border)', cursor: 'pointer',
            background: 'transparent', color: 'var(--color-text-tertiary)',
            fontSize: 16, marginLeft: 4, flexShrink: 0,
          }}
          title="新建 Workflow"
        >
          +
        </button>
      </div>

      {/* 画布工具栏 */}
      <div style={{
        position: 'absolute', top: 48, left: 12, zIndex: 10,
        display: 'flex', gap: 6,
      }}>
        <button onClick={handleNewWorkflow} title="新建 Workflow" style={toolbarBtnStyle}>
          <Plus size={16} />
        </button>
        <button onClick={handleSaveWorkflow} title="保存 Workflow" style={toolbarBtnStyle}>
          <FloppyDisk size={16} />
        </button>
        <button onClick={handleDefaultWorkflow} title="恢复默认 Workflow" style={toolbarBtnStyle}>
          <ArrowCounterClockwise size={16} />
        </button>
        <button onClick={handleExportWorkflow} title="导出 Workflow" style={toolbarBtnStyle}>
          <DownloadSimple size={16} />
        </button>
        <button onClick={handleImportWorkflow} title="导入 Workflow" style={toolbarBtnStyle}>
          <UploadSimple size={16} />
        </button>
        <button onClick={() => setShowTemplates(true)} title="工作流模板" style={toolbarBtnStyle}>
          <SquaresFour size={16} />
        </button>
        <button onClick={() => setShowMultiAgentPanel(true)} title="多 Agent 编排" style={toolbarBtnStyle}>
          <GitBranch size={16} />
        </button>
        <button onClick={() => setShowPerformancePanel(true)} title="性能监控" style={toolbarBtnStyle}>
          <ChartBar size={16} />
        </button>
        <button
          onClick={() => useFlowStore.getState().runWorkflow()}
          title="运行工作流"
          style={{
            ...toolbarBtnStyle,
            opacity: agentLoopIsRunning ? 0.5 : 1,
            cursor: agentLoopIsRunning ? 'not-allowed' : 'pointer',
          }}
          disabled={agentLoopIsRunning}
        >
          <Play size={16} />
        </button>
        {/* 对齐功能按钮 */}
        <button
          onClick={() => useFlowStore.getState().toggleGridSnap()}
          title={alignmentConfig.gridSnapEnabled ? '关闭网格对齐 (G)' : '开启网格对齐 (G)'}
          style={{
            ...toolbarBtnStyle,
            background: alignmentConfig.gridSnapEnabled ? 'var(--color-accent-subtle)' : 'var(--color-panel)',
            color: alignmentConfig.gridSnapEnabled ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            border: alignmentConfig.gridSnapEnabled ? '1px solid var(--color-accent-muted)' : '1px solid var(--color-border)',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <line x1="2" y1="2" x2="14" y2="2" />
            <line x1="2" y1="6" x2="14" y2="6" />
            <line x1="2" y1="10" x2="14" y2="10" />
            <line x1="2" y1="14" x2="14" y2="14" />
          </svg>
        </button>
        <button
          onClick={() => useFlowStore.getState().toggleSmartGuides()}
          title={alignmentConfig.smartGuidesEnabled ? '关闭智能对齐 (Shift+S)' : '开启智能对齐 (Shift+S)'}
          style={{
            ...toolbarBtnStyle,
            background: alignmentConfig.smartGuidesEnabled ? 'var(--color-accent-subtle)' : 'var(--color-panel)',
            color: alignmentConfig.smartGuidesEnabled ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            border: alignmentConfig.smartGuidesEnabled ? '1px solid var(--color-accent-muted)' : '1px solid var(--color-border)',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <line x1="8" y1="2" x2="8" y2="14" />
            <line x1="2" y1="8" x2="14" y2="8" />
            <circle cx="8" cy="8" r="2" />
          </svg>
        </button>
        {/* 隐藏的文件选择器 */}
        <input
          ref={importInputRef}
          type="file"
          accept=".json"
          onChange={handleImportFileChange}
          style={{ display: 'none' }}
        />
      </div>

      {/* P2-48: 节点数量警告 */}
      {nodeCountWarning && (
        <div style={{
          position: 'absolute', top: 84, left: '50%', transform: 'translateX(-50%)', zIndex: 20,
          padding: '6px 14px', borderRadius: 6, fontSize: 12,
          background: nodes.length > NODE_COUNT_HARD_LIMIT ? 'rgba(239, 68, 68, 0.15)' : 'rgba(251, 191, 36, 0.15)',
          border: `1px solid ${nodes.length > NODE_COUNT_HARD_LIMIT ? 'rgba(239, 68, 68, 0.3)' : 'rgba(251, 191, 36, 0.3)'}`,
          color: nodes.length > NODE_COUNT_HARD_LIMIT ? 'var(--color-danger)' : 'var(--color-warning)',
          pointerEvents: 'none', whiteSpace: 'nowrap',
        }}>
          {nodeCountWarning}
        </div>
      )}

      {/* 全局共享 SVG 定义（边动画的 filter/marker） */}
      <svg style={{ position: 'absolute', width: 0, height: 0, pointerEvents: 'none' }}>
        <SharedSvgDefs />
      </svg>

      {/* P3-40: 错误边界包裹 ReactFlow */}
      <FlowErrorBoundary>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={handleConnect}
        onInit={onInit}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onNodeClick={onNodeClick}
        onNodeContextMenu={onNodeContextMenu}
        onPaneClick={onPaneClick}

        onPaneContextMenu={onPaneContextMenu}
        onEdgeClick={onEdgeClick}
        onEdgeDoubleClick={onEdgeDoubleClick}
        onEdgeContextMenu={onEdgeContextMenu}
        onKeyDown={onKeyDown}
        onNodeDrag={onNodeDrag}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onMove={onMove}
        snapToGrid={alignmentConfig.gridSnapEnabled && !alignmentConfig.smartGuidesEnabled}
        snapGrid={[alignmentConfig.gridSize, alignmentConfig.gridSize]}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        defaultEdgeOptions={{ type: 'messageEdge', animated: false }}
        proOptions={{ hideAttribution: true }}
        selectionOnDrag={true}

        panOnDrag={[1]}
        panOnScroll={true}
        panActivationKeyCode="Space"
        connectOnClick={true}
        className="bg-[var(--color-canvas)]"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--color-border)" />
        <Controls showInteractive={false} />
        <MiniMap
          nodeColor={(node) => {
            const data = node.data as CustomNodeData | undefined
            return data?.color ?? 'var(--color-accent)'
          }}
          maskColor="rgba(13, 13, 13, 0.85)"
        />
        <AlignmentGuides guides={alignmentGuides} viewport={viewport} />
      </ReactFlow>
      </FlowErrorBoundary>

      {/* 配置面板 */}
      {activeConfigNodeId && (
        <SkillConfigPanel
          nodeId={activeConfigNodeId}
          skillType={configSkillType}
          onClose={closeConfigPanel}
        />
      )}

      {/* 拦截点配置面板 */}
      {activeIpConfigNodeId && (
        <InterceptionPointConfigPanel
          nodeId={activeIpConfigNodeId}
          onClose={closeIpConfigPanel}
        />
      )}

      {/* 右键菜单 */}
      {contextMenu && (
        <NodeContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          nodeId={contextMenu.nodeId}
          nodeType={contextMenu.nodeType}
          onClose={() => setContextMenu(null)}
          onOpenConfig={openConfigFromContextMenu}
          onOpenInterceptionPointConfig={openInterceptionPointConfig}
          onCopyNode={handleCopyNode}
        />
      )}

      {/* 画布空白处右键菜单 */}
      {paneContextMenu && (
        <PaneContextMenu
          x={paneContextMenu.x}
          y={paneContextMenu.y}
          onClose={() => setPaneContextMenu(null)}
          onSaveAsTemplate={handleSaveAsTemplate}
          onPasteNode={handlePasteNode}
          onSelectAll={handleSelectAll}
          isClipboardEmpty={clipboardNodes.length === 0}
          onRefresh={handleRefreshWorkflow}
        />
      )}

      {/* 连线右键菜单 */}
      {edgeContextMenu && (
        <EdgeContextMenu
          x={edgeContextMenu.x}
          y={edgeContextMenu.y}
          edgeId={edgeContextMenu.edgeId}
          onClose={() => setEdgeContextMenu(null)}
          onDeleteEdge={handleContextMenuDeleteEdge}
          onEditLabel={handleContextMenuEditLabel}
        />
      )}

      {/* Tab 右键菜单 */}
      {tabContextMenu && createPortal(
        <div
          style={{
            position: 'fixed',
            left: tabContextMenu.x,
            top: tabContextMenu.y,
            zIndex: 100,
            minWidth: 140,
            background: 'var(--color-surface-alt)',
            border: '1px solid var(--color-border-hover-alt)',
            borderRadius: 6,
            boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
            padding: '4px 0',
            overflow: 'hidden',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 重命名 */}
          <button
            onClick={() => {
              handleTabDoubleClick(tabContextMenu.workflowId, tabContextMenu.workflowName)
              setTabContextMenu(null)
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 14px',
              border: 'none',
              background: 'transparent',
              color: 'var(--color-text)',
              fontSize: 13,
              cursor: 'pointer',
              transition: 'background var(--transition-fast)',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'var(--color-border-hover-alt)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'transparent'
            }}
          >
            重命名
          </button>
          {/* D-013 修复：Tab 右键菜单增加"导出工作流"选项 */}
          <button
            onClick={() => {
              // 先切换到目标 workflow，再导出
              if (tabContextMenu.workflowId !== activeWorkflowId) {
                switchWorkflow(tabContextMenu.workflowId)
              }
              exportWorkflowToApi()
              setTabContextMenu(null)
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 14px',
              border: 'none',
              background: 'transparent',
              color: 'var(--color-text)',
              fontSize: 13,
              cursor: 'pointer',
              transition: 'background var(--transition-fast)',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'var(--color-border-hover-alt)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'transparent'
            }}
          >
            导出工作流
          </button>
          {/* 关闭 */}
          <button
            disabled={workflows.length <= 1}
            onClick={() => {
              if (workflows.length > 1) {
                deleteWorkflow(tabContextMenu.workflowId)
              }
              setTabContextMenu(null)
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 14px',
              border: 'none',
              background: 'transparent',
              color: workflows.length <= 1 ? 'var(--color-text-tertiary)' : 'var(--color-text)',
              fontSize: 13,
              cursor: workflows.length <= 1 ? 'not-allowed' : 'pointer',
              transition: 'background var(--transition-fast)',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => {
              if (workflows.length > 1) {
                (e.currentTarget as HTMLElement).style.background = 'var(--color-border-hover-alt)'
              }
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'transparent'
            }}
          >
            关闭
          </button>
        </div>,
        document.body,
      )}

      {/* Skill 选择器弹窗 */}
      {selectorState.visible && (
        <SkillSelectorModal
          placeholderNodeId={selectorState.placeholderNodeId}
          position={selectorState.position}
          onClose={handleSkillSelectCancel}
          onSelect={handleSkillSelect}
        />
      )}


      {/* 工作流模板面板 */}
      {showTemplates && (
        <WorkflowTemplates onClose={() => setShowTemplates(false)} />
      )}

      {/* 多 Agent 编排面板 */}
      {showMultiAgentPanel && (
        <MultiAgentPanel onClose={() => setShowMultiAgentPanel(false)} />
      )}

      {/* 性能监控面板 */}
      {showPerformancePanel && (
        <PerformancePanel onClose={() => setShowPerformancePanel(false)} />
      )}

      {/* 选中连线的操作按钮 */}
      {selectedEdgeId && !editingEdgeId && (
        <div style={{
          position: 'absolute',
          bottom: 60,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 20,
          display: 'flex',
          gap: 6,
          padding: '6px 10px',
          background: 'var(--color-panel)',
          border: '1px solid var(--color-border)',
          borderRadius: 6,
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
        }}>
          <button
            onClick={handleDeleteEdge}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid var(--color-danger)',
              background: 'transparent',
              color: 'var(--color-danger)',
              fontSize: 12,
              cursor: 'pointer',
              transition: 'all var(--transition-base)',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-danger)'
              ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-on-accent)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
              ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-danger)'
            }}
          >
            删除连线
          </button>
          <button
            onClick={() => {
              const edge = edges.find((e) => e.id === selectedEdgeId)
              setEditingEdgeId(selectedEdgeId)
              setEditingEdgeLabel((edge?.label as string) ?? '')
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid var(--color-border)',
              background: 'transparent',
              color: 'var(--color-text-secondary)',
              fontSize: 12,
              cursor: 'pointer',
              transition: 'all var(--transition-base)',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-surface)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
            }}
          >
            编辑标签
          </button>
        </div>
      )}

      {/* 连线标签编辑弹窗 */}
      {editingEdgeId && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 30,
          padding: '12px 16px',
          background: 'var(--color-panel)',
          border: '1px solid var(--color-border)',
          borderRadius: 8,
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          minWidth: 200,
        }}>
          <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>连线标签</span>
          <input
            value={editingEdgeLabel}
            onChange={(e) => setEditingEdgeLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') confirmEdgeLabel()
              else if (e.key === 'Escape') {
                setEditingEdgeId(null)
                setEditingEdgeLabel('')
              }
            }}
            autoFocus
            style={{
              fontSize: 12,
              padding: '4px 8px',
              borderRadius: 4,
              border: '1px solid var(--color-border)',
              background: 'var(--color-input)',
              color: 'var(--color-text)',
              outline: 'none',
            }}
          />
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button
              onClick={() => {
                setEditingEdgeId(null)
                setEditingEdgeLabel('')
              }}
              style={{
                padding: '4px 10px',
                borderRadius: 4,
                border: '1px solid var(--color-border)',
                background: 'transparent',
                color: 'var(--color-text-secondary)',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              取消
            </button>
            <button
              onClick={confirmEdgeLabel}
              style={{
                padding: '4px 10px',
                borderRadius: 4,
                border: '1px solid var(--color-accent)',
                background: 'var(--color-accent)',
                color: 'var(--color-text-on-accent)',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              确认
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
