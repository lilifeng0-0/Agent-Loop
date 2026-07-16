/**
 * V2 面板全局状态管理
 *
 * 使用 zustand 管理 MCP、Rules、Hooks、Checkpoint 四个 V2 面板的状态。
 * 通过 WebSocket 事件实时更新状态。
 *
 * @module store/useV2Store
 */

import { create } from 'zustand'
import { API_BASE_URL, DEFAULT_PIPELINE_BASE_URL, DEFAULT_PIPELINE_MODEL } from '../config/env'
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
  SandboxStatusState,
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
  /** 是否导入 Claude 用户级 MCP 配置 */
  importClaudeMcp: boolean
  /** 是否导入项目级 MCP 配置 */
  importProjectMcp: boolean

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
  setImportClaudeMcp: (enabled: boolean) => void
  setImportProjectMcp: (enabled: boolean) => void

  // ─── Rules 状态 ──────────────────────────────────────
  /** 已加载的规则列表 */
  rulesLoaded: ParsedRule[]
  /** 跳过的规则列表 */
  rulesSkipped: SkippedRule[]
  /** Rules 是否正在加载 */
  rulesLoading: boolean
  /** 当前展开的规则文件路径 */
  rulesExpandedPath: string | null
  /** Rules - 全局 scope：是否包含 CLAUDE.md */
  rulesGlobalIncludeClaudeMd: boolean
  /** Rules - 全局 scope：是否包含 DESIGN.md */
  rulesGlobalIncludeDesignMd: boolean
  /** Rules - 全局 scope：是否包含 DEVELOP.md */
  rulesGlobalIncludeDevelopMd: boolean
  /** Rules - 全局 scope：是否包含 Snapshot.md */
  rulesGlobalIncludeSnapshotMd: boolean
  /** Rules - 项目 scope：是否包含 CLAUDE.md */
  rulesProjectIncludeClaudeMd: boolean
  /** Rules - 项目 scope：是否包含 DESIGN.md */
  rulesProjectIncludeDesignMd: boolean
  /** Rules - 项目 scope：是否包含 DEVELOP.md */
  rulesProjectIncludeDevelopMd: boolean
  /** Rules - 项目 scope：是否包含 Snapshot.md */
  rulesProjectIncludeSnapshotMd: boolean

  // Rules 操作
  setRulesLoaded: (rules: ParsedRule[]) => void
  setRulesSkipped: (rules: SkippedRule[]) => void
  setRulesLoading: (loading: boolean) => void
  setRulesExpandedPath: (path: string | null) => void
  addRule: (rule: ParsedRule) => void
  setRulesGlobalIncludeClaudeMd: (enabled: boolean) => void
  setRulesGlobalIncludeDesignMd: (enabled: boolean) => void
  setRulesGlobalIncludeDevelopMd: (enabled: boolean) => void
  setRulesGlobalIncludeSnapshotMd: (enabled: boolean) => void
  setRulesProjectIncludeClaudeMd: (enabled: boolean) => void
  setRulesProjectIncludeDesignMd: (enabled: boolean) => void
  setRulesProjectIncludeDevelopMd: (enabled: boolean) => void
  setRulesProjectIncludeSnapshotMd: (enabled: boolean) => void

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
  /** Hooks - 全局 scope：是否导入 Claude 用户级 Hooks 配置 */
  hooksGlobalImportClaude: boolean
  /** Hooks - 全局 scope：是否启用 */
  hooksGlobalEnabled: boolean
  /** Hooks - 项目 scope：是否导入 Claude 用户级 Hooks 配置 */
  hooksProjectImportClaude: boolean
  /** Hooks - 项目 scope：是否启用 */
  hooksProjectEnabled: boolean

  // Hooks 操作
  setHookConfigs: (configs: HookConfig[]) => void
  addHookConfig: (config: HookConfig) => void
  addHookLog: (log: HookExecutionLog) => void
  /** D-008 修复：批量设置 Hook 执行日志（从后端获取） */
  setHookLogs: (logs: HookExecutionLog[]) => void
  setHooksLoading: (loading: boolean) => void
  setHooksExpandedIndex: (index: number | null) => void
  setHookRunMode: (mode: 'sandbox' | 'local') => void
  setHooksAvailable: (available: boolean) => void
  setHooksGlobalImportClaude: (enabled: boolean) => void
  setHooksGlobalEnabled: (enabled: boolean) => void
  setHooksProjectImportClaude: (enabled: boolean) => void
  setHooksProjectEnabled: (enabled: boolean) => void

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
  /** Checkpoint 诊断信息（初始化失败原因等） */
  checkpointDiagnostic: string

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

  // ─── Sandbox 状态 ────────────────────────────────────
  /** 沙箱实例状态 */
  sandboxStatus: SandboxStatusState | null

  // Sandbox 操作
  updateSandboxStatus: (status: SandboxStatusState) => void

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

  // ─── Animation 状态 ──────────────────────────────────
  /** 动效是否启用（对应 CSS --animation-enabled 变量） */
  animationEnabled: boolean

  // Animation 操作
  setAnimationEnabled: (enabled: boolean) => void

  // ─── User Settings 操作 ──────────────────────────────
  /** 用户设置是否已加载（防止重复请求） */
  userSettingsLoaded: boolean
  /** 从后端加载用户设置 */
  fetchUserSettings: () => Promise<void>
  /** 保存指定分组的设置到后端（支持嵌套路径如 "hooks.global"） */
  saveUserSettings: (section: string, values: Record<string, boolean>) => Promise<void>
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
  importClaudeMcp: true,
  importProjectMcp: true,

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
  setImportClaudeMcp: (enabled) => set({ importClaudeMcp: enabled }),
  setImportProjectMcp: (enabled) => set({ importProjectMcp: enabled }),

  // ─── Rules 初始状态 ──────────────────────────────────
  rulesLoaded: [],
  rulesSkipped: [],
  rulesLoading: true,
  rulesExpandedPath: null,
  rulesGlobalIncludeClaudeMd: true,
  rulesGlobalIncludeDesignMd: true,
  rulesGlobalIncludeDevelopMd: true,
  rulesGlobalIncludeSnapshotMd: true,
  rulesProjectIncludeClaudeMd: true,
  rulesProjectIncludeDesignMd: true,
  rulesProjectIncludeDevelopMd: true,
  rulesProjectIncludeSnapshotMd: true,

  setRulesLoaded: (rules) => set({ rulesLoaded: rules }),
  setRulesSkipped: (rules) => set({ rulesSkipped: rules }),
  setRulesLoading: (loading) => set({ rulesLoading: loading }),
  setRulesExpandedPath: (path) => set({ rulesExpandedPath: path }),
  addRule: (rule) => set((state) => ({ rulesLoaded: [...state.rulesLoaded, rule] })),
  setRulesGlobalIncludeClaudeMd: (enabled) => set({ rulesGlobalIncludeClaudeMd: enabled }),
  setRulesGlobalIncludeDesignMd: (enabled) => set({ rulesGlobalIncludeDesignMd: enabled }),
  setRulesGlobalIncludeDevelopMd: (enabled) => set({ rulesGlobalIncludeDevelopMd: enabled }),
  setRulesGlobalIncludeSnapshotMd: (enabled) => set({ rulesGlobalIncludeSnapshotMd: enabled }),
  setRulesProjectIncludeClaudeMd: (enabled) => set({ rulesProjectIncludeClaudeMd: enabled }),
  setRulesProjectIncludeDesignMd: (enabled) => set({ rulesProjectIncludeDesignMd: enabled }),
  setRulesProjectIncludeDevelopMd: (enabled) => set({ rulesProjectIncludeDevelopMd: enabled }),
  setRulesProjectIncludeSnapshotMd: (enabled) => set({ rulesProjectIncludeSnapshotMd: enabled }),

  // ─── Hooks 初始状态 ──────────────────────────────────
  hookConfigs: [],
  hookLogs: [],
  hooksLoading: true,
  hooksExpandedIndex: null,
  hookRunMode: 'sandbox',
  hooksAvailable: false,
  hooksGlobalImportClaude: true,
  hooksGlobalEnabled: true,
  hooksProjectImportClaude: true,
  hooksProjectEnabled: true,

  setHookConfigs: (configs) => set({ hookConfigs: configs }),
  addHookConfig: (config) => set((state) => ({ hookConfigs: [...state.hookConfigs, config] })),
  // P2-45: 日志上限 500 条，超出时丢弃最旧的
  addHookLog: (log) => set((state) => {
    const MAX_HOOK_LOGS = 500
    const newLogs = [...state.hookLogs, log]
    return { hookLogs: newLogs.length > MAX_HOOK_LOGS ? newLogs.slice(-MAX_HOOK_LOGS) : newLogs }
  }),
  setHookLogs: (logs) => set({ hookLogs: logs }),
  setHooksLoading: (loading) => set({ hooksLoading: loading }),
  setHooksExpandedIndex: (index) => set({ hooksExpandedIndex: index }),
  setHookRunMode: (mode) => set({ hookRunMode: mode }),
  setHooksAvailable: (available) => set({ hooksAvailable: available }),
  setHooksGlobalImportClaude: (enabled) => set({ hooksGlobalImportClaude: enabled }),
  setHooksGlobalEnabled: (enabled) => set({ hooksGlobalEnabled: enabled }),
  setHooksProjectImportClaude: (enabled) => set({ hooksProjectImportClaude: enabled }),
  setHooksProjectEnabled: (enabled) => set({ hooksProjectEnabled: enabled }),

  // ─── Checkpoint 初始状态 ─────────────────────────────
  checkpointProgress: null,
  checkpointRecords: [],
  checkpointErrors: [],
  checkpointWriting: false,
  checkpointLoading: true,
  checkpointExpandedSessionId: null,
  checkpointAvailable: false,
  checkpointDiagnostic: '',

  setCheckpointProgress: (progress) => set({ checkpointProgress: progress }),
  // P2-45 同类修复：checkpointRecords 上限 200 条
  addCheckpointRecord: (record) =>
    set((state) => {
      const MAX_CHECKPOINT_RECORDS = 200
      const newRecords = [...state.checkpointRecords, record]
      return {
        checkpointRecords: newRecords.length > MAX_CHECKPOINT_RECORDS ? newRecords.slice(-MAX_CHECKPOINT_RECORDS) : newRecords,
        checkpointWriting: false,
        checkpointProgress: null,
      }
    }),
  // P2-45 同类修复：checkpointErrors 上限 100 条
  addCheckpointError: (error) =>
    set((state) => {
      const MAX_CHECKPOINT_ERRORS = 100
      const newErrors = [...state.checkpointErrors, error]
      return {
        checkpointErrors: newErrors.length > MAX_CHECKPOINT_ERRORS ? newErrors.slice(-MAX_CHECKPOINT_ERRORS) : newErrors,
        checkpointWriting: false,
        checkpointProgress: null,
      }
    }),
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
          checkpointDiagnostic: data.diagnostics?.checkpoint ?? '',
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

  // ─── Sandbox 初始状态 ────────────────────────────────
  sandboxStatus: null,

  updateSandboxStatus: (status) => set({ sandboxStatus: status }),

  // ─── Pipeline 初始状态 ────────────────────────────────
  pipelineBaseUrl: DEFAULT_PIPELINE_BASE_URL,
  pipelineApiKey: '',
  pipelineModelName: DEFAULT_PIPELINE_MODEL,

  setPipelineBaseUrl: (url) => set({ pipelineBaseUrl: url }),
  setPipelineApiKey: (key) => set({ pipelineApiKey: key }),
  setPipelineModelName: (name) => set({ pipelineModelName: name }),

  // ─── Animation 初始状态 ──────────────────────────────
  animationEnabled: true,

  setAnimationEnabled: (enabled) => {
    set({ animationEnabled: enabled })
    // 同步更新 CSS 变量
    document.documentElement.style.setProperty('--animation-enabled', enabled ? '1' : '0')
  },

  // ─── User Settings 操作 ──────────────────────────────
  userSettingsLoaded: false,

  fetchUserSettings: async () => {
    if (get().userSettingsLoaded) return

    try {
      const res = await fetch(`${API_BASE_URL}/settings`)
      if (res.ok) {
        const data = await res.json()
        // MCP 设置
        if (data.mcp) {
          if (typeof data.mcp.importClaude === 'boolean') set({ importClaudeMcp: data.mcp.importClaude })
          if (typeof data.mcp.importProject === 'boolean') set({ importProjectMcp: data.mcp.importProject })
        }
        // Hooks 设置（scope-aware）
        if (data.hooks) {
          if (data.hooks.global) {
            if (typeof data.hooks.global.importClaude === 'boolean') set({ hooksGlobalImportClaude: data.hooks.global.importClaude })
            if (typeof data.hooks.global.enabled === 'boolean') set({ hooksGlobalEnabled: data.hooks.global.enabled })
          }
          if (data.hooks.project) {
            if (typeof data.hooks.project.importClaude === 'boolean') set({ hooksProjectImportClaude: data.hooks.project.importClaude })
            if (typeof data.hooks.project.enabled === 'boolean') set({ hooksProjectEnabled: data.hooks.project.enabled })
          }
          // D-007 修复：从后端加载 hookRunMode
          if (typeof data.hooks.runMode === 'string' && (data.hooks.runMode === 'sandbox' || data.hooks.runMode === 'local')) {
            set({ hookRunMode: data.hooks.runMode })
          }
        }
        // Rules 设置（scope-aware）
        if (data.rules) {
          if (data.rules.global) {
            if (typeof data.rules.global.includeClaudeMd === 'boolean') set({ rulesGlobalIncludeClaudeMd: data.rules.global.includeClaudeMd })
            if (typeof data.rules.global.includeDesignMd === 'boolean') set({ rulesGlobalIncludeDesignMd: data.rules.global.includeDesignMd })
            if (typeof data.rules.global.includeDevelopMd === 'boolean') set({ rulesGlobalIncludeDevelopMd: data.rules.global.includeDevelopMd })
            if (typeof data.rules.global.includeSnapshotMd === 'boolean') set({ rulesGlobalIncludeSnapshotMd: data.rules.global.includeSnapshotMd })
          }
          if (data.rules.project) {
            if (typeof data.rules.project.includeClaudeMd === 'boolean') set({ rulesProjectIncludeClaudeMd: data.rules.project.includeClaudeMd })
            if (typeof data.rules.project.includeDesignMd === 'boolean') set({ rulesProjectIncludeDesignMd: data.rules.project.includeDesignMd })
            if (typeof data.rules.project.includeDevelopMd === 'boolean') set({ rulesProjectIncludeDevelopMd: data.rules.project.includeDevelopMd })
            if (typeof data.rules.project.includeSnapshotMd === 'boolean') set({ rulesProjectIncludeSnapshotMd: data.rules.project.includeSnapshotMd })
          }
        }
        set({ userSettingsLoaded: true })
      } else {
        console.warn('[V2Store] 获取用户设置失败: HTTP', res.status)
      }
    } catch (err) {
      console.warn('[V2Store] 获取用户设置失败:', err)
    }
  },

  saveUserSettings: async (section, values) => {
    try {
      const res = await fetch(`${API_BASE_URL}/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ section, values }),
      })
      if (!res.ok) {
        console.warn('[V2Store] 保存用户设置失败: HTTP', res.status)
      }
    } catch (err) {
      console.warn('[V2Store] 保存用户设置失败:', err)
    }
  },
}))