import { useCallback, useRef, useState, type DragEvent, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  BackgroundVariant,
  type ReactFlowInstance,
  type Edge,
  type Connection,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Plus, FloppyDisk, ArrowCounterClockwise, DownloadSimple, UploadSimple, SquaresFour, GitBranch, ChartBar } from '@phosphor-icons/react'

import { useFlowStore } from '../store/useFlowStore'
import { useSkillRegistryStore } from '../store/useSkillRegistryStore'
import { SkillNode } from './nodes/SkillNode'
import { FunctionNode } from './nodes/FunctionNode'
import { EntryNode } from './nodes/EntryNode'
import { ExitNode } from './nodes/ExitNode'
import { InterceptionPointNode } from './nodes/InterceptionPointNode'
import { MessageEdge } from './edges/MessageEdge'
import { DataFlowEdge } from './edges/DataFlowEdge'
import { SkillConfigPanel } from './SkillConfigPanel'
import { InterceptionPointConfigPanel } from './InterceptionPointConfigPanel'
import { NodeContextMenu } from './NodeContextMenu'
import { SkillSelectorModal } from './SkillSelectorModal'
import { WorkflowTemplates } from './WorkflowTemplates'
import { MultiAgentPanel } from './MultiAgentPanel'
import { PerformancePanel } from './PerformancePanel'
import { performanceMonitor } from '../services/performance-monitor'
import type { NodeTemplate, CustomNodeData } from '../types'

const nodeTypes = { skillNode: SkillNode, functionNode: FunctionNode, entryNode: EntryNode, exitNode: ExitNode, interceptionPointNode: InterceptionPointNode }
const edgeTypes = { messageEdge: MessageEdge, dataFlowEdge: DataFlowEdge }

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

/** Skill 选择器状态 */
interface SelectorState {
  visible: boolean
  placeholderNodeId: string
  position: { x: number; y: number }
}

export function FlowCanvas() {
  const reactFlowWrapper = useRef<HTMLDivElement>(null)
  const reactFlowInstance = useRef<ReactFlowInstance | null>(null)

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

      if (!template || !reactFlowInstance.current || !reactFlowWrapper.current) return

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
    setActiveConfigNodeId(null)
    setActiveConfigSkillType('')
    setActiveIpConfigNodeId(null)
    setSelectedEdgeId(null)
    setEditingEdgeId(null)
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

  // 确认连线标签编辑
  const confirmEdgeLabel = useCallback(() => {
    if (editingEdgeId && editingEdgeLabel.trim()) {
      updateEdgeLabel(editingEdgeId, editingEdgeLabel.trim())
    }
    setEditingEdgeId(null)
    setEditingEdgeLabel('')
  }, [editingEdgeId, editingEdgeLabel, updateEdgeLabel])

  // 删除选中的连线
  const handleDeleteEdge = useCallback(() => {
    if (selectedEdgeId) {
      removeCustomEdge(selectedEdgeId)
      setSelectedEdgeId(null)
    }
  }, [selectedEdgeId, removeCustomEdge])

  // 键盘事件：Delete 键删除选中的连线
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Delete' && selectedEdgeId) {
      handleDeleteEdge()
    }
  }, [selectedEdgeId, handleDeleteEdge])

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
    transition: 'all 150ms ease',
  }

  return (
    <div className="w-full h-full" ref={reactFlowWrapper}>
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
              transition: 'all 150ms ease',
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
        {/* 隐藏的文件选择器 */}
        <input
          ref={importInputRef}
          type="file"
          accept=".json"
          onChange={handleImportFileChange}
          style={{ display: 'none' }}
        />
      </div>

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
        onEdgeClick={onEdgeClick}
        onEdgeDoubleClick={onEdgeDoubleClick}
        onKeyDown={onKeyDown}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        defaultEdgeOptions={{ type: 'messageEdge', animated: false }}
        proOptions={{ hideAttribution: true }}
        selectionOnDrag={false}
        selectionKeyCode="Shift"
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
      </ReactFlow>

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
              transition: 'background 100ms ease',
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
              transition: 'background 100ms ease',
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
              transition: 'all 150ms ease',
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
              transition: 'all 150ms ease',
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
