/**
 * 画布-对话框联动引擎
 *
 * 核心联动逻辑：
 * - 用户在对话框输入消息 → 消息注入入口节点
 * - 消息沿画布节点链路流动（按连线顺序）
 * - 每经过一个节点，在对话框中显示该节点的处理状态
 * - 消息到达出口节点 → 完整回复在对话框中吐出
 *
 * 通过 WebSocket 连接后端 API 服务，实时接收流式响应。
 * 当后端未启动时，显示明确的错误提示。
 *
 * 动态映射改造：
 * - 删除硬编码 nodeToSkillId 映射，从 useSkillRegistryStore 动态获取
 */

import { useFlowStore } from '../store/useFlowStore'

import { useSkillRegistryStore, INTERCEPTION_POINTS } from '../store/useSkillRegistryStore'
import { useCompressionStore } from '../store/compressionStore'
import { ContextBoundaryManager } from '../services/context-boundary-manager'
import { wsClient } from './ws-client'


/** Chat 相关事件类型（与后端协议对齐） */
const ChatEvents = {
  MESSAGE: 'chat:message',
  STREAM: 'chat:stream',
  TOOL_CALL: 'chat:tool_call',
  SKILL_STATUS: 'chat:skill_status',
  DONE: 'chat:done',
} as const

// ===== P1-2 修复：WebSocket 消息运行时类型校验 =====

/**
 * 运行时类型校验：检查 data 对象是否包含必需的字段
 *
 * P1-2 修复：所有 `data as T` 断言无校验，后端格式变更时静默失败。
 * 此函数对 WebSocket 消息进行简单的字段存在性检查，校验失败时
 * 通过 console.warn 输出上下文信息，并返回 false。
 *
 * @param data - 待校验的数据（unknown 类型）
 * @param requiredFields - 必需的字段名列表
 * @param eventName - 事件名称，用于错误日志上下文
 * @returns 校验是否通过
 */
function validateWsMessage(
  data: unknown,
  requiredFields: string[],
  eventName: string,
): data is Record<string, unknown> {
  if (data === null || data === undefined || typeof data !== 'object' || Array.isArray(data)) {
    console.warn(
      `[FlowEngine] P1-2 校验失败 [${eventName}]: 期望对象，实际为 ${data === null ? 'null' : typeof data}`,
    )
    return false
  }
  const obj = data as Record<string, unknown>
  const missingFields = requiredFields.filter((f) => obj[f] === undefined && obj[f] !== null)
  if (missingFields.length > 0) {
    console.warn(
      `[FlowEngine] P1-2 校验失败 [${eventName}]: 缺少必需字段 ${missingFields.join(', ')}`,
      { received: Object.keys(obj) },
    )
    return false
  }
  return true
}

// ===== 动态 nodeToSkillId 映射 =====

/**
 * 获取 nodeToSkillId 映射
 *
 * 从 useSkillRegistryStore 动态获取映射，替代硬编码映射。
 * 包含非 Skill 节点（entry/exit/llm 等）的固定映射。
 */
function getNodeToSkillIdMap(): Record<string, string> {
  return useSkillRegistryStore.getState().getNodeToSkillIdMap()
}

/**
 * 将 skillId 映射到画布节点 ID
 *
 * 画布上的拦截点节点 ID 格式为 "ip-{interceptionPointId}"，
 * 而 nodeToSkillId 中的 key 是 interceptionPointId（如 "preprocess"）。
 * 此函数确保返回正确的画布节点 ID。
 */
function skillIdToCanvasNodeId(skillId: string): string {
  const nodeToSkillId = getNodeToSkillIdMap()
  const subType = Object.entries(nodeToSkillId).find(([, v]) => v === skillId)?.[0] ?? skillId
  const interceptionPointIds: string[] = INTERCEPTION_POINTS.map((ip) => ip.id)
  if (interceptionPointIds.includes(subType)) {
    return `ip-${subType}`
  }
  return subType
}

// ===== P0 #19 修复：Agent Loop 卡死恢复 =====

/**
 * flowEngine 事件监听器取消函数数组
 *
 * 存储到模块级变量，以便超时/断连/重连时能从外部清理。
 * 每次 startFlowExecutionWS 调用时会重置此数组。
 */
let activeUnsubs: Array<() => void> = []

/**
 * 当前执行中的助手消息 ID
 *
 * P0 修复：存储当前执行中的助手消息 ID，供重连后恢复监听器时使用。
 */
let activeAssistantMsgId: string | null = null

/**
 * 当前执行中的助手内容累积器
 *
 * P0 修复：存储当前流式累积的内容，供重连后恢复监听器时使用。
 */
let activeAssistantContent = ''

/**
 * 超时定时器引用
 *
 * 5 分钟超时兜底，防止 chat:done 事件丢失导致 isRunning 永久为 true。
 */
let timeoutTimer: ReturnType<typeof setTimeout> | null = null

/** Agent Loop 超时阈值（5 分钟） */
const AGENT_LOOP_TIMEOUT_MS = 5 * 60 * 1000

/** P3-48: 已处理消息 ID 集合（用于重连后去重） */
const processedMessageIds = new Set<string>()
const MAX_PROCESSED_IDS = 1000

/**
 * 清理 flowEngine 的所有事件监听器并重置状态
 *
 * P0 #19 修复：在以下场景调用：
 * 1. 5 分钟超时兜底
 * 2. WebSocket 断连
 * 3. WebSocket 重连（由 useFlowStore 调用）
 *
 * 清理后确保 UI 可以正常发送新消息。
 */
export function cleanupFlowEngineListeners(): void {
  // 清理所有事件监听器
  for (const unsub of activeUnsubs) {
    try {
      unsub()
    } catch (err) {
      console.warn('[FlowEngine] 清理监听器时出错:', err)
    }
  }
  activeUnsubs = []

  // 清除超时定时器
  if (timeoutTimer) {
    clearTimeout(timeoutTimer)
    timeoutTimer = null
  }

  // 重置 agentLoop.isRunning 状态
  const store = useFlowStore.getState()
  if (store.agentLoop.isRunning) {
    console.warn('[FlowEngine] 强制重置 agentLoop.isRunning = false（监听器清理）')
    store.setAgentLoop({
      isRunning: false,
      currentNodeId: null,
    })

    // 发送 chat:done 事件确保 UI 恢复
    // 注意：这里不通过 wsClient 发送（可能已断连），而是直接重置 store 状态
    // chat:done 的监听器在 useFlowStore 中会处理 UI 恢复
    setTimeout(() => {
      useFlowStore.getState().resetAllNodeStatus()
    }, 1000)
  }

  // P0 修复：重置执行中的消息状态
  activeAssistantMsgId = null
  activeAssistantContent = ''

  // P3-48: 清理去重集合
  processedMessageIds.clear()
}


/**
 * P0 修复：重绑定 flowEngine 的事件监听器
 *
 * 在 WebSocket 重连成功后调用，重新注册所有事件监听器，
 * 确保 Agent Loop 执行中的流程在重连后能继续接收事件。
 *
 * 仅在当前有活跃执行（agentLoop.isRunning === true）时重绑定。
 * 重绑定后，流式内容从 activeAssistantContent 继续累积。
 *
 * @param wsClientRef - WebSocket 客户端实例（用于注册事件监听器）
 */
export function rebindEventListeners(wsClientRef: typeof wsClient): void {
  const store = useFlowStore.getState()

  // 仅在当前有活跃执行时重绑定
  if (!store.agentLoop.isRunning) {
    return
  }

  // 如果没有活跃的助手消息，无需重绑定
  if (!activeAssistantMsgId) {
    return
  }


  // 清理旧的监听器（可能已失效）
  for (const unsub of activeUnsubs) {
    try {
      unsub()
    } catch (err) {
      console.warn('[FlowEngine] 清理旧监听器时出错:', err)
    }
  }
  activeUnsubs = []

  const assistantMsgId = activeAssistantMsgId
  // 使用模块级的 activeAssistantContent 作为累积内容的起点
  let assistantContent = activeAssistantContent

  // 记录每个节点的 running 系统消息 ID
  const nodeRunningMsgIds: Record<string, string> = {}

  // Skill 执行状态
  activeUnsubs.push(wsClientRef.on(ChatEvents.SKILL_STATUS, (data) => {
    if (!validateWsMessage(data, ['skillId', 'status', 'description'], ChatEvents.SKILL_STATUS)) {
      return
    }
    const d = data as { skillId: string; status: string; description: string }
    const nodeId = skillIdToCanvasNodeId(d.skillId)
    const interceptionPointId = nodeId.startsWith('ip-') ? nodeId.slice(3) : null

    if (d.status === 'running') {
      // 重置所有其他 running 节点 — 确保同一时刻只有一个节点显示呼吸灯
      const runningNodes = store.nodes.filter(
        (n) => (n.data as Record<string, unknown>).status === 'running' && n.id !== nodeId
      )
      for (const rn of runningNodes) {
        store.setNodeStatus(rn.id, 'success')
        store.setNodeActive(rn.id, false)
        // 不需要重置前置边 — 当前节点的 setPrecedingEdgesFlowing 会重新设置正确的边
      }

      store.setNodeActive(nodeId, true)
      store.setNodeStatus(nodeId, 'running')
      store.setAgentLoop({ currentNodeId: nodeId })

      if (interceptionPointId) {
        store.updateInterceptionPointState(interceptionPointId, {
          status: 'running',
          lastExecutedAt: Date.now(),
        })
      }

      store.setPrecedingEdgesFlowing(nodeId, true)

      // 入口节点不需要单独激活 — 第一个拦截点的 setPrecedingEdgesFlowing 会自动覆盖 entry→第一个拦截点 的边
      // 移除 entry 节点激活代码，避免 entry 与第一个拦截点同时显示呼吸灯

      const msgId = `msg-sys-${nodeId}-${crypto.randomUUID()}`
      nodeRunningMsgIds[nodeId] = msgId
      store.addMessage({
        id: msgId,
        role: 'system',
        content: `⏳ ${getNodeLabel(nodeId)}: ${d.description}`,
        timestamp: Date.now(),
        currentNodeId: nodeId,
      })
    } else if (d.status === 'success') {
      store.setNodeStatus(nodeId, 'success')
      store.setNodeActive(nodeId, false)

      if (interceptionPointId) {
        store.updateInterceptionPointState(interceptionPointId, {
          status: 'success',
          lastExecutedAt: Date.now(),
        })
      }

      store.setPrecedingEdgesFlowing(nodeId, false)

      // 当输出拦截点完成时，激活出口节点和输出→出口的连线
      if (interceptionPointId === 'output') {
        const exitNode = store.nodes.find((n) => n.id === 'exit')
        if (exitNode) {
          store.setNodeStatus('exit', 'running')
          store.setNodeActive('exit', true)
          // 只激活 output→exit 这一条直接入边，不使用 BFS 反向遍历
          // 因为 output 的前置边已经在 step-complete 中被正确设置为流动状态
          store.setEdgeFlowing('e-ip-output-exit', true)
        }
      }

      const currentCompleted = useFlowStore.getState().agentLoop.completedNodeIds
      if (!currentCompleted.includes(nodeId)) {
        store.setAgentLoop({
          completedNodeIds: [...currentCompleted, nodeId],
        })
      }

      const runningMsgId = nodeRunningMsgIds[nodeId]
      if (runningMsgId) {
        store.updateMessage(runningMsgId, {
          content: `✔ ${getNodeLabel(nodeId)}: ${d.description}`,
        })
        delete nodeRunningMsgIds[nodeId]
      }
    } else if (d.status === 'error') {
      store.setNodeStatus(nodeId, 'error')
      store.setNodeActive(nodeId, false)

      if (interceptionPointId) {
        const prevState = useFlowStore.getState().interceptionPointStates[interceptionPointId]
        store.updateInterceptionPointState(interceptionPointId, {
          status: 'error',
          errorCount: (prevState?.errorCount ?? 0) + 1,
          lastExecutedAt: Date.now(),
        })
      }

      store.setPrecedingEdgesFlowing(nodeId, false)

      const runningMsgId = nodeRunningMsgIds[nodeId]
      if (runningMsgId) {
        store.updateMessage(runningMsgId, {
          content: `❌ ${getNodeLabel(nodeId)}: ${d.description}`,
        })
        delete nodeRunningMsgIds[nodeId]
      }
    }
  }))

  // 流式 token
  activeUnsubs.push(wsClientRef.on(ChatEvents.STREAM, (data) => {
    if (!validateWsMessage(data, ['token'], ChatEvents.STREAM)) {
      return
    }
    const d = data as { token: string; sessionId: string }
    assistantContent += d.token
    activeAssistantContent = assistantContent
    store.updateMessage(assistantMsgId, {
      content: assistantContent,
      isStreaming: true,
    })
  }))

  // 工具调用通知
  activeUnsubs.push(wsClientRef.on(ChatEvents.TOOL_CALL, (data) => {
    if (!validateWsMessage(data, ['id', 'name', 'arguments'], ChatEvents.TOOL_CALL)) {
      return
    }
    const d = data as { id: string; name: string; arguments: string; result?: string }
    const msg = useFlowStore.getState().messages.find((m) => m.id === assistantMsgId)
    if (msg) {
      store.updateMessage(assistantMsgId, {
        toolCalls: [
          ...(msg.toolCalls ?? []),
          {
            id: d.id,
            name: d.name,
            arguments: d.arguments,
            result: d.result,
            isExpanded: false,
          },
        ],
      })
    }
  }))

  // 完成事件
  activeUnsubs.push(wsClientRef.on(ChatEvents.DONE, (data) => {
    if (!validateWsMessage(data, [], ChatEvents.DONE)) {
      return
    }
    const d = data as { fullContent: string; iterations: number; completed: boolean; streamed?: boolean }
    if (d.streamed && assistantContent) {
      store.updateMessage(assistantMsgId, { isStreaming: false })
    } else if (d.fullContent) {
      store.updateMessage(assistantMsgId, {
        content: d.fullContent,
        isStreaming: false,
      })
    } else {
      store.updateMessage(assistantMsgId, { isStreaming: false })
    }

    store.setAgentLoop({
      isRunning: false,
      currentNodeId: null,
    })

    setTimeout(() => {
      useFlowStore.getState().resetAllNodeStatus()
    }, 1000)

    for (const unsub of activeUnsubs) unsub()
    activeUnsubs = []

    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }

    // 清理执行中消息状态
    activeAssistantMsgId = null
    activeAssistantContent = ''
  }))

  // 重新注册断连监听
  const disconnectUnsub = wsClientRef.on('disconnected', () => {
    const currentState = useFlowStore.getState()
    if (currentState.agentLoop.isRunning) {
      console.warn('[FlowEngine] WebSocket 断连，强制清理监听器并重置状态')
      cleanupFlowEngineListeners()

      store.updateMessage(assistantMsgId, {
        content: assistantContent
          ? `${assistantContent}\n\n⚠️ WebSocket 连接断开，已自动恢复。请等待重连后继续。`
          : '⚠️ WebSocket 连接断开，已自动恢复。请等待重连后继续。',
        isStreaming: false,
      })
    }
  })
  activeUnsubs.push(disconnectUnsub)

  // 重置超时定时器
  if (timeoutTimer) {
    clearTimeout(timeoutTimer)
  }
  timeoutTimer = setTimeout(() => {
    const currentState = useFlowStore.getState()
    if (currentState.agentLoop.isRunning) {
      console.warn('[FlowEngine] Agent Loop 超时（5 分钟），强制清理监听器并重置状态')
      cleanupFlowEngineListeners()

      store.updateMessage(assistantMsgId, {
        content: assistantContent
          ? `${assistantContent}\n\n⚠️ 响应超时（5 分钟无完成事件），已自动恢复。您可以继续发送新消息。`
          : '⚠️ 响应超时（5 分钟无完成事件），已自动恢复。您可以继续发送新消息。',
        isStreaming: false,
      })
    }
  }, AGENT_LOOP_TIMEOUT_MS)
}


// ===== WebSocket 模式 =====

/**
 * 通过 WebSocket 启动流程执行
 *
 * 连接后端 Agent Loop 服务，实时接收：
 * - Skill 执行状态
 * - 流式 token
 * - 工具调用通知
 * - 完成事件
 */
async function startFlowExecutionWS(userContent: string): Promise<void> {
  const store = useFlowStore.getState()

  // P0 #19 修复：如果上一次执行未正常结束（isRunning 仍为 true），先强制清理
  if (store.agentLoop.isRunning) {
    console.warn('[FlowEngine] 检测到上一次执行未正常结束，先强制清理')
    cleanupFlowEngineListeners()
  }

  // ===== 发送前检测并触发压缩 =====
  // 在添加用户消息之前，检查当前消息列表是否超过压缩阈值。
  // 如果超过阈值且开启了自动压缩，则触发压缩流程，用摘要替换历史消息。
  // 压缩失败不阻塞消息发送，仅记录警告日志。
  const compressionStore = useCompressionStore.getState()
  if (compressionStore.config.autoCompress) {
    const currentMessages = store.messages
    if (ContextBoundaryManager.shouldCompress(
      currentMessages,
      compressionStore.config.roundThreshold,
      compressionStore.config.charThreshold,
    )) {
      try {
        const sessionId = store.activeSessionId
        const newMessages = await compressionStore.triggerCompression(sessionId, currentMessages)
        if (newMessages !== currentMessages) {
          useFlowStore.setState({ messages: newMessages })
        }
      } catch (err) {
        console.warn('[FlowEngine] 发送前压缩失败，继续发送消息:', err)
        // 压缩失败不阻塞消息发送
      }
    }
  }

  // 1. 添加用户消息
  store.addMessage({
    id: `msg-user-${crypto.randomUUID()}`,
    role: 'user',
    content: userContent,
    timestamp: Date.now(),
  })

  // 2. 初始化 Agent Loop 状态
  store.setAgentLoop({
    isRunning: true,
    currentNodeId: 'entry',
    completedNodeIds: [],
    flowingEdgeIds: [],
  })

  // 3. 创建助手消息（流式输出容器）
  const assistantMsgId = `msg-assistant-${crypto.randomUUID()}`
  let assistantContent = ''
  // P0 修复：存储当前执行中的消息状态，供重连后恢复监听器时使用
  activeAssistantMsgId = assistantMsgId
  activeAssistantContent = ''
  store.addMessage({
    id: assistantMsgId,
    role: 'assistant',
    content: '',
    timestamp: Date.now(),
    isStreaming: true,
  })

  // 4. 注册 WebSocket 事件监听
  // P0 #19 修复：使用模块级 activeUnsubs，以便超时/断连/重连时能清理
  activeUnsubs = []

  // 记录每个节点的 running 系统消息 ID，用于 success 时更新
  const nodeRunningMsgIds: Record<string, string> = {}

  // Skill 执行状态
  activeUnsubs.push(wsClient.on(ChatEvents.SKILL_STATUS, (data) => {
    // P1-2 修复：添加运行时类型校验
    if (!validateWsMessage(data, ['skillId', 'status', 'description'], ChatEvents.SKILL_STATUS)) {
      return
    }
    const d = data as { skillId: string; status: string; description: string }
    const nodeId = skillIdToCanvasNodeId(d.skillId)

    // 从 nodeId 提取 interceptionPointId（如 "ip-preprocess" → "preprocess"）
    const interceptionPointId = nodeId.startsWith('ip-') ? nodeId.slice(3) : null

    if (d.status === 'running') {
      // 重置所有其他 running 节点 — 确保同一时刻只有一个节点显示呼吸灯
      const runningNodes = store.nodes.filter(
        (n) => (n.data as Record<string, unknown>).status === 'running' && n.id !== nodeId
      )
      for (const rn of runningNodes) {
        store.setNodeStatus(rn.id, 'success')
        store.setNodeActive(rn.id, false)
        // 不需要重置前置边 — 当前节点的 setPrecedingEdgesFlowing 会重新设置正确的边
      }

      // 激活节点
      store.setNodeActive(nodeId, true)
      store.setNodeStatus(nodeId, 'running')
      store.setAgentLoop({ currentNodeId: nodeId })

      // 同步更新 interceptionPointStates（InterceptionPointNode 呼吸灯依赖此状态）
      if (interceptionPointId) {
        store.updateInterceptionPointState(interceptionPointId, {
          status: 'running',
          lastExecutedAt: Date.now(),
        })
      }

      // 激活入边 + 前置边电子流动画
      store.setPrecedingEdgesFlowing(nodeId, true)

      // 入口节点不需要单独激活 — 第一个拦截点的 setPrecedingEdgesFlowing 会自动覆盖 entry→第一个拦截点 的边
      // 移除 entry 节点激活代码，避免 entry 与第一个拦截点同时显示呼吸灯

      // 添加系统消息（⏳ 进行中）
      const msgId = `msg-sys-${nodeId}-${crypto.randomUUID()}`
      nodeRunningMsgIds[nodeId] = msgId
      store.addMessage({
        id: msgId,
        role: 'system',
        content: `⏳ ${getNodeLabel(nodeId)}: ${d.description}`,
        timestamp: Date.now(),
        currentNodeId: nodeId,
      })
    } else if (d.status === 'success') {
      // 完成节点
      store.setNodeStatus(nodeId, 'success')
      store.setNodeActive(nodeId, false)

      // 同步更新 interceptionPointStates
      if (interceptionPointId) {
        store.updateInterceptionPointState(interceptionPointId, {
          status: 'success',
          lastExecutedAt: Date.now(),
        })
      }

      // 停止前置边流动
      store.setPrecedingEdgesFlowing(nodeId, false)

      // 当输出拦截点完成时，激活出口节点和输出→出口的连线
      if (interceptionPointId === 'output') {
        const exitNode = store.nodes.find((n) => n.id === 'exit')
        if (exitNode) {
          store.setNodeStatus('exit', 'running')
          store.setNodeActive('exit', true)
          // 只激活 output→exit 这一条直接入边，不使用 BFS 反向遍历
          // 因为 output 的前置边已经在 step-complete 中被正确设置为流动状态
          store.setEdgeFlowing('e-ip-output-exit', true)
        }
      }

      // 更新已完成列表
      const currentCompleted = useFlowStore.getState().agentLoop.completedNodeIds
      if (!currentCompleted.includes(nodeId)) {
        store.setAgentLoop({
          completedNodeIds: [...currentCompleted, nodeId],
        })
      }

      // 更新系统消息：⏳ → ✅
      const runningMsgId = nodeRunningMsgIds[nodeId]
      if (runningMsgId) {
        store.updateMessage(runningMsgId, {
          content: `✔ ${getNodeLabel(nodeId)}: ${d.description}`,
        })
        delete nodeRunningMsgIds[nodeId]
      }
    } else if (d.status === 'error') {
      // 错误节点
      store.setNodeStatus(nodeId, 'error')
      store.setNodeActive(nodeId, false)

      // 同步更新 interceptionPointStates
      if (interceptionPointId) {
        const prevState = useFlowStore.getState().interceptionPointStates[interceptionPointId]
        store.updateInterceptionPointState(interceptionPointId, {
          status: 'error',
          errorCount: (prevState?.errorCount ?? 0) + 1,
          lastExecutedAt: Date.now(),
        })
      }

      // 停止前置边流动
      store.setPrecedingEdgesFlowing(nodeId, false)

      // 更新系统消息：⏳ → ❌
      const runningMsgId = nodeRunningMsgIds[nodeId]
      if (runningMsgId) {
        store.updateMessage(runningMsgId, {
          content: `❌ ${getNodeLabel(nodeId)}: ${d.description}`,
        })
        delete nodeRunningMsgIds[nodeId]
      }
    }
  }))

  // 流式 token
  activeUnsubs.push(wsClient.on(ChatEvents.STREAM, (data) => {
    // P1-2 修复：添加运行时类型校验
    if (!validateWsMessage(data, ['token'], ChatEvents.STREAM)) {
      return
    }
    const d = data as { token: string; sessionId: string }
    assistantContent += d.token
    // P0 修复：同步更新模块级变量，供重连后恢复监听器时使用
    activeAssistantContent = assistantContent
    store.updateMessage(assistantMsgId, {
      content: assistantContent,
      isStreaming: true,
    })
  }))

  // 工具调用通知
  activeUnsubs.push(wsClient.on(ChatEvents.TOOL_CALL, (data) => {
    // P1-2 修复：添加运行时类型校验
    if (!validateWsMessage(data, ['id', 'name', 'arguments'], ChatEvents.TOOL_CALL)) {
      return
    }
    const d = data as { id: string; name: string; arguments: string; result?: string }
    // P3-48: 去重 — 重连后可能收到重复的工具调用事件
    if (processedMessageIds.has(d.id)) return
    processedMessageIds.add(d.id)
    if (processedMessageIds.size > MAX_PROCESSED_IDS) {
      // 清理最旧的一半
      const ids = [...processedMessageIds]
      for (let i = 0; i < ids.length / 2; i++) processedMessageIds.delete(ids[i]!)
    }
    const msg = useFlowStore.getState().messages.find((m) => m.id === assistantMsgId)
    if (msg) {
      store.updateMessage(assistantMsgId, {
        toolCalls: [
          ...(msg.toolCalls ?? []),
          {
            id: d.id,
            name: d.name,
            arguments: d.arguments,
            result: d.result,
            isExpanded: false,
          },
        ],
      })
    }
  }))

  // 完成事件
  activeUnsubs.push(wsClient.on(ChatEvents.DONE, (data) => {
    // P1-2 修复：添加运行时类型校验（fullContent 可选，completed 可选）
    if (!validateWsMessage(data, [], ChatEvents.DONE)) {
      return
    }
    const d = data as { fullContent: string; iterations: number; completed: boolean; streamed?: boolean }
    // P1 修复：如果流式推送成功（streamed=true），不使用 fullContent 覆盖已有流式内容
    // 仅标记 isStreaming: false，避免内容重复或回退
    if (d.streamed && assistantContent) {
      store.updateMessage(assistantMsgId, { isStreaming: false })
    } else if (d.fullContent) {
      // 流式未成功或内容为空时，使用 fullContent 作为兜底
      store.updateMessage(assistantMsgId, {
        content: d.fullContent,
        isStreaming: false,
      })
    } else {
      store.updateMessage(assistantMsgId, { isStreaming: false })
    }

    // 重置 Agent Loop
    store.setAgentLoop({
      isRunning: false,
      currentNodeId: null,
    })

    // 延迟后重置所有节点状态
    setTimeout(() => {
      useFlowStore.getState().resetAllNodeStatus()
    }, 1000)

    // 清理监听器
    for (const unsub of activeUnsubs) unsub()
    activeUnsubs = []

    // 清除超时定时器
    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }

    // P0 修复：清理执行中消息状态
    activeAssistantMsgId = null
    activeAssistantContent = ''
  }))

  // P0 #19 修复：5 分钟超时兜底
  // 如果 chat:done 事件丢失（如 WebSocket 断连），超时后强制清理
  timeoutTimer = setTimeout(() => {
    const currentState = useFlowStore.getState()
    if (currentState.agentLoop.isRunning) {
      console.warn('[FlowEngine] Agent Loop 超时（5 分钟），强制清理监听器并重置状态')
      cleanupFlowEngineListeners()

      // 更新助手消息为超时状态
      store.updateMessage(assistantMsgId, {
        content: assistantContent
          ? `${assistantContent}\n\n⚠️ 响应超时（5 分钟无完成事件），已自动恢复。您可以继续发送新消息。`
          : '⚠️ 响应超时（5 分钟无完成事件），已自动恢复。您可以继续发送新消息。',
        isStreaming: false,
      })
    }
  }, AGENT_LOOP_TIMEOUT_MS)

  // P0 #19 修复：监听 WebSocket 断连事件
  // 当连接断开时，立即清理 flowEngine 的监听器
  const disconnectUnsub = wsClient.on('disconnected', () => {
    const currentState = useFlowStore.getState()
    if (currentState.agentLoop.isRunning) {
      console.warn('[FlowEngine] WebSocket 断连，强制清理监听器并重置状态')
      cleanupFlowEngineListeners()

      // 更新助手消息为断连状态
      store.updateMessage(assistantMsgId, {
        content: assistantContent
          ? `${assistantContent}\n\n⚠️ WebSocket 连接断开，已自动恢复。请等待重连后继续。`
          : '⚠️ WebSocket 连接断开，已自动恢复。请等待重连后继续。',
        isStreaming: false,
      })
    }
  })
  activeUnsubs.push(disconnectUnsub)

  // 6. 通过 WebSocket 发送消息（携带当前模型名称、会话 ID 和权限模式）
  const activeModelName = useFlowStore.getState().activeModelName
  const activeSessionId = useFlowStore.getState().activeSessionId
  const permissionMode = useFlowStore.getState().permissionMode
  const selectedRoleId = useFlowStore.getState().selectedRoleId
  wsClient.send(ChatEvents.MESSAGE, { content: userContent, model: activeModelName, sessionId: activeSessionId, permissionMode, roleId: selectedRoleId || undefined })
}


// ===== 统一入口 =====

/**
 * 启动流程执行
 *
 * 核心联动入口：用户消息 → 画布节点链路 → 对话框输出
 *
 * 通过 WebSocket 连接后端服务，实时接收流式响应。
 * 当后端未启动时，显示明确的错误提示。
 */
export async function startFlowExecution(userContent: string): Promise<void> {
  if (!wsClient.connected) {
    // 未连接后端时，显示错误提示
    useFlowStore.getState().addMessage({
      id: `msg-error-${crypto.randomUUID()}`,
      role: 'assistant',
      content: '⚠️ 无法连接到后端服务。请确保后端服务已启动。\n\n启动方式：`npm run dev` 或 `npm run server`',
      timestamp: Date.now(),
    })
    return
  }
  await startFlowExecutionWS(userContent)
}

/**
 * 获取节点执行顺序
 *
 * 从 SkillRegistry 动态获取阶段顺序，按阶段排列节点。
 * 不再区分"经典管道"和"完整管道"，节点由后端 SkillRegistry 决定。
 */
function getExecutionOrder(existingNodeIds: string[]): string[] {
  const phaseGroups = useSkillRegistryStore.getState().getPhaseGroups()

  // 按阶段顺序收集节点
  const orderedIds: string[] = []

  // entry 始终在最前
  if (existingNodeIds.includes('entry')) {
    orderedIds.push('entry')
  }

  // 按阶段顺序添加 Skill 节点
  for (const phase of ['preprocess', 'security', 'tool-execution', 'postprocess', 'collaboration'] as const) {
    const skills = phaseGroups.get(phase) ?? []
    for (const skill of skills) {
      const subType = skill.subType ?? skill.manifest.id
      if (existingNodeIds.includes(subType)) {
        orderedIds.push(subType)
      }
    }
  }

  // 非阶段节点（llm 等）
  const nonPhaseNodes = ['llm', 'toolSet', 'evolution']
  for (const id of nonPhaseNodes) {
    if (existingNodeIds.includes(id) && !orderedIds.includes(id)) {
      orderedIds.push(id)
    }
  }

  // exit 始终在最后
  if (existingNodeIds.includes('exit')) {
    orderedIds.push('exit')
  }

  // 添加剩余未分类节点
  for (const id of existingNodeIds) {
    if (!orderedIds.includes(id)) {
      orderedIds.push(id)
    }
  }

  return orderedIds
}

/**
 * 获取节点标签
 *
 * 动态从 useSkillRegistryStore 获取标签，兜底使用通用标签映射
 */
function getNodeLabel(nodeId: string): string {
  const lookupKey = nodeId.startsWith('ip-') ? nodeId.slice(3) : nodeId

  const nodeToSkillId = getNodeToSkillIdMap()
  const skillId = nodeToSkillId[lookupKey]
  if (skillId) {
    const entry = useSkillRegistryStore.getState().getSkillById(skillId)
    if (entry) {
      return entry.manifest.label
    }
  }

  const ipConfig = INTERCEPTION_POINTS.find((ip) => ip.id === lookupKey)
  if (ipConfig) {
    return ipConfig.label
  }

  const fallbackLabels: Record<string, string> = {
    entry: '入口',
    exit: '出口',
    llm: 'LLM',
    toolSet: '工具集',
    evolution: '进化引擎',
  }

  return fallbackLabels[lookupKey] ?? fallbackLabels[nodeId] ?? nodeId
}

// ===== P0 修复：注册 WebSocket 重连回调 =====
// 当 WebSocket 重连成功后，自动重新绑定 flowEngine 的事件监听器
wsClient.addReconnectCallback(() => {
  rebindEventListeners(wsClient)
})
