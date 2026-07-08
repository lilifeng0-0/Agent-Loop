/**
 * V2 面板全局状态管理
 *
 * 使用 zustand 管理 MCP、Rules、Hooks、Checkpoint 四个 V2 面板的状态。
 * 通过 WebSocket 事件实时更新状态。
 *
 * @module store/useV2Store
 */

import { create } from 'zustand'
import { DEFAULT_PIPELINE_BASE_URL, DEFAULT_PIPELINE_MODEL } from '../config/env'
import type {
  MCPServerInfo,
  MCPToolDef,
  MCPConnectionStatus,
  ParsedRule,
  SkippedRule,
  HookConfig,
  HookExecutionLog,
  CheckpointProgress,
  CheckpointRecord,
  CheckpointError,
  CheckpointArtifacts,
  ContextGroupStatus,
} from '../types/v2'

// ===== Store 类型定义 =====

interface V2Store {
  // ─── MCP 状态 ────────────────────────────────────────
  /** 服务器列表 */
  mcpServers: MCPServerInfo[]
  /** 各服务器的工具列表 */
  mcpServerTools: Record<string, MCPToolDef[]>
  /** MCP 是否正在加载 */
  mcpLoading: boolean
  /** 是否显示添加 MCP 服务器对话框 */
  mcpShowAddDialog: boolean
  /** 当前展开的 MCP 服务器名称 */
  mcpExpandedServer: string | null
  /** MCP 全局是否启用 */
  mcpEnabled: boolean
  /** 当前正在编辑的 MCP 服务器名称（null 表示无编辑） */
  mcpEditingServer: string | null

  // MCP 操作
  setMcpServers: (servers: MCPServerInfo[]) => void
  updateMcpServerStatus: (serverName: string, status: MCPConnectionStatus, toolCount?: number, resourceCount?: number, promptCount?: number) => void
  setMcpServerTools: (serverName: string, tools: MCPToolDef[]) => void
  addMcpServer: (server: MCPServerInfo) => void
  removeMcpServer: (serverName: string) => void
  setMcpLoading: (loading: boolean) => void
  setMcpShowAddDialog: (show: boolean) => void
  setMcpExpandedServer: (serverName: string | null) => void
  setMcpEnabled: (enabled: boolean) => void
  setMcpEditingServer: (serverName: string | null) => void

  // ─── Rules 状态 ──────────────────────────────────────
  /** 已加载的规则列表 */
  rulesLoaded: ParsedRule[]
  /** 跳过的规则列表 */
  rulesSkipped: SkippedRule[]
  /** Rules 是否正在加载 */
  rulesLoading: boolean
  /** 当前展开的规则文件路径 */
  rulesExpandedPath: string | null

  // Rules 操作
  setRulesLoaded: (rules: ParsedRule[]) => void
  setRulesSkipped: (rules: SkippedRule[]) => void
  setRulesLoading: (loading: boolean) => void
  setRulesExpandedPath: (path: string | null) => void
  addRule: (rule: ParsedRule) => void

  // ─── Hooks 状态 ──────────────────────────────────────
  /** Hook 配置列表 */
  hookConfigs: HookConfig[]
  /** 执行日志 */
  hookLogs: HookExecutionLog[]
  /** Hooks 是否正在加载 */
  hooksLoading: boolean
  /** 当前展开的 Hook 索引 */
  hooksExpandedIndex: number | null
  /** Hook 运行模式 */
  hookRunMode: 'sandbox' | 'local'
  /** Hooks 功能是否可用（后端 501 后设为 false） */
  hooksAvailable: boolean

  // Hooks 操作
  setHookConfigs: (configs: HookConfig[]) => void
  addHookConfig: (config: HookConfig) => void
  addHookLog: (log: HookExecutionLog) => void
  setHooksLoading: (loading: boolean) => void
  setHooksExpandedIndex: (index: number | null) => void
  setHookRunMode: (mode: 'sandbox' | 'local') => void
  setHooksAvailable: (available: boolean) => void

  // ─── Checkpoint 状态 ─────────────────────────────────
  /** 当前进度 */
  checkpointProgress: CheckpointProgress | null
  /** 历史完成记录 */
  checkpointRecords: CheckpointRecord[]
  /** 错误记录 */
  checkpointErrors: CheckpointError[]
  /** 是否正在写入 */
  checkpointWriting: boolean
  /** Checkpoint 是否正在加载 */
  checkpointLoading: boolean
  /** 当前展开的记录 Session ID */
  checkpointExpandedSessionId: string | null
  /** Checkpoint 功能是否可用（后端 501 后设为 false） */
  checkpointAvailable: boolean

  // Checkpoint 操作
  setCheckpointProgress: (progress: CheckpointProgress | null) => void
  addCheckpointRecord: (record: CheckpointRecord) => void
  addCheckpointError: (error: CheckpointError) => void
  setCheckpointWriting: (writing: boolean) => void
  setCheckpointLoading: (loading: boolean) => void
  setCheckpointExpandedSessionId: (sessionId: string | null) => void
  setCheckpointAvailable: (available: boolean) => void

  // ─── Capabilities 状态 ────────────────────────────────
  /** Capabilities 是否已加载（用于避免组件在探测前发起请求） */
  capabilitiesLoaded: boolean

  // Capabilities 操作
  fetchCapabilities: () => Promise<void>
  setCapabilitiesLoaded: (loaded: boolean) => void

  // ─── Context 状态 ────────────────────────────────────
  /** 上下文文件分组 */
  contextGroups: ContextGroupStatus[]
  /** Context 是否正在加载 */
  contextLoading: boolean

  // Context 操作
  setContextGroups: (groups: ContextGroupStatus[]) => void
  setContextLoading: (loading: boolean) => void

  // ─── Pipeline 状态 ────────────────────────────────────
  /** Pipeline API Base URL */
  pipelineBaseUrl: string
  /** Pipeline API Key */
  pipelineApiKey: string
  /** Pipeline 模型名称 */
  pipelineModelName: string

  // Pipeline 操作
  setPipelineBaseUrl: (url: string) => void
  setPipelineApiKey: (key: string) => void
  setPipelineModelName: (name: string) => void
}

// ===== 创建 Store =====

export const useV2Store = create<V2Store>((set, get) => ({
  // ─── MCP 初始状态 ────────────────────────────────────
  mcpServers: [],
  mcpServerTools: {},
  mcpLoading: true,
  mcpShowAddDialog: false,
  mcpExpandedServer: null,
  mcpEnabled: true,
  mcpEditingServer: null,

  setMcpServers: (servers) => set({ mcpServers: servers }),

  updateMcpServerStatus: (serverName, status, toolCount, resourceCount, promptCount) =>
    set((state) => ({
      mcpServers: state.mcpServers.map((s) =>
        s.serverName === serverName
          ? {
              ...s,
              status,
              ...(toolCount !== undefined && { toolCount }),
              ...(resourceCount !== undefined && { resourceCount }),
              ...(promptCount !== undefined && { promptCount }),
              ...(status === 'connected' && { lastConnectedAt: Date.now() }),
            }
          : s
      ),
    })),

  setMcpServerTools: (serverName, tools) =>
    set((state) => ({
      mcpServerTools: { ...state.mcpServerTools, [serverName]: tools },
    })),

  addMcpServer: (server) =>
    set((state) => ({
      mcpServers: [...state.mcpServers, server],
    })),

  removeMcpServer: (serverName) =>
    set((state) => ({
      mcpServers: state.mcpServers.filter((s) => s.serverName !== serverName),
      mcpServerTools: Object.fromEntries(
        Object.entries(state.mcpServerTools).filter(([k]) => k !== serverName)
      ),
    })),

  setMcpLoading: (loading) => set({ mcpLoading: loading }),
  setMcpShowAddDialog: (show) => set({ mcpShowAddDialog: show }),
  setMcpExpandedServer: (serverName) => set({ mcpExpandedServer: serverName }),
  setMcpEnabled: (enabled) => set({ mcpEnabled: enabled }),
  setMcpEditingServer: (serverName) => set({ mcpEditingServer: serverName }),

  // ─── Rules 初始状态 ──────────────────────────────────
  rulesLoaded: [],
  rulesSkipped: [],
  rulesLoading: true,
  rulesExpandedPath: null,

  setRulesLoaded: (rules) => set({ rulesLoaded: rules }),
  setRulesSkipped: (rules) => set({ rulesSkipped: rules }),
  setRulesLoading: (loading) => set({ rulesLoading: loading }),
  setRulesExpandedPath: (path) => set({ rulesExpandedPath: path }),
  addRule: (rule) => set((state) => ({ rulesLoaded: [...state.rulesLoaded, rule] })),

  // ─── Hooks 初始状态 ──────────────────────────────────
  hookConfigs: [],
  hookLogs: [],
  hooksLoading: true,
  hooksExpandedIndex: null,
  hookRunMode: 'sandbox',
  hooksAvailable: false,

  setHookConfigs: (configs) => set({ hookConfigs: configs }),
  addHookConfig: (config) => set((state) => ({ hookConfigs: [...state.hookConfigs, config] })),
  addHookLog: (log) => set((state) => ({ hookLogs: [...state.hookLogs, log] })),
  setHooksLoading: (loading) => set({ hooksLoading: loading }),
  setHooksExpandedIndex: (index) => set({ hooksExpandedIndex: index }),
  setHookRunMode: (mode) => set({ hookRunMode: mode }),
  setHooksAvailable: (available) => set({ hooksAvailable: available }),

  // ─── Checkpoint 初始状态 ─────────────────────────────
  checkpointProgress: null,
  checkpointRecords: [],
  checkpointErrors: [],
  checkpointWriting: false,
  checkpointLoading: true,
  checkpointExpandedSessionId: null,
  checkpointAvailable: false,

  setCheckpointProgress: (progress) => set({ checkpointProgress: progress }),
  addCheckpointRecord: (record) =>
    set((state) => ({
      checkpointRecords: [...state.checkpointRecords, record],
      checkpointWriting: false,
      checkpointProgress: null,
    })),
  addCheckpointError: (error) =>
    set((state) => ({
      checkpointErrors: [...state.checkpointErrors, error],
      checkpointWriting: false,
      checkpointProgress: null,
    })),
  setCheckpointWriting: (writing) => set({ checkpointWriting: writing }),
  setCheckpointLoading: (loading) => set({ checkpointLoading: loading }),
  setCheckpointExpandedSessionId: (sessionId) => set({ checkpointExpandedSessionId: sessionId }),
  setCheckpointAvailable: (available) => set({ checkpointAvailable: available }),

  // ─── Capabilities 初始状态 ────────────────────────────
  capabilitiesLoaded: false,

  fetchCapabilities: async () => {
    // 如果已经加载过，直接返回
    if (get().capabilitiesLoaded) return

    try {
      const res = await fetch('/api/capabilities')
      if (res.ok) {
        const data = await res.json()
        set({
          hooksAvailable: data.hooks === true,
          checkpointAvailable: data.checkpoint === true,
          capabilitiesLoaded: true,
        })
      } else {
        // 后端不可用，保持默认 false，标记已加载
        set({ capabilitiesLoaded: true })
      }
    } catch {
      // 网络错误，保持默认 false，标记已加载
      set({ capabilitiesLoaded: true })
    }
  },

  setCapabilitiesLoaded: (loaded) => set({ capabilitiesLoaded: loaded }),

  // ─── Context 初始状态 ────────────────────────────────
  contextGroups: [],
  contextLoading: true,

  setContextGroups: (groups) => set({ contextGroups: groups }),
  setContextLoading: (loading) => set({ contextLoading: loading }),

  // ─── Pipeline 初始状态 ────────────────────────────────
  pipelineBaseUrl: DEFAULT_PIPELINE_BASE_URL,
  pipelineApiKey: '',
  pipelineModelName: DEFAULT_PIPELINE_MODEL,

  setPipelineBaseUrl: (url) => set({ pipelineBaseUrl: url }),
  setPipelineApiKey: (key) => set({ pipelineApiKey: key }),
  setPipelineModelName: (name) => set({ pipelineModelName: name }),
}))