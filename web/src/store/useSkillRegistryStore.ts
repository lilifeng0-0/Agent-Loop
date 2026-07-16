/**
 * 前端 Skill 注册状态管理
 *
 * 使用 zustand 管理前端 Skill 注册状态，提供动态获取
 * nodeTemplates、SkillConfig、nodeToSkillId 映射等能力。
 *
 * 数据源从后端 REST API 动态加载（GET /api/skills），
 * API 不可达时降级为空列表，确保前端不白屏。
 *
 * @module store/useSkillRegistryStore
 */

import { create } from 'zustand'
import type { NodeTemplate } from '../types'
import type { SkillConfig, ConfigField } from '../config/skill-configs'
import { DEFAULT_SKILL_IDS } from '../config/interception-point-defaults'
import { API_BASE_URL } from '../config/env'

// ===== 阶段映射数据模型（T9） =====

/** Agent Loop 阶段枚举 */
export type AgentLoopPhase = 'preprocess' | 'security' | 'tool-execution' | 'postprocess' | 'collaboration'

/** 阶段配置 */
export interface PhaseConfig {
  /** 阶段标识 */
  phase: AgentLoopPhase
  /** 阶段显示名称 */
  label: string
  /** 阶段颜色 */
  color: string
  /** 阶段 X 坐标起始值 */
  startX: number
  /** 阶段 Y 坐标 */
  y: number
}

/** 五阶段布局配置 */
export const PHASE_CONFIGS: PhaseConfig[] = [
  { phase: 'preprocess',      label: '请求预处理', color: 'var(--color-purple)', startX: 100,  y: 80  },
  { phase: 'security',        label: '权限与安全', color: 'var(--color-warning)', startX: 100,  y: 280 },
  { phase: 'tool-execution',  label: '工具执行',   color: 'var(--color-blue-light)', startX: 100,  y: 480 },
  { phase: 'postprocess',     label: '后处理',     color: 'var(--color-emerald)', startX: 100,  y: 680 },
  { phase: 'collaboration',   label: '协作与验证', color: 'var(--color-pink)', startX: 100,  y: 880 },
]

/** 阶段排列顺序 */
export const PHASE_ORDER: AgentLoopPhase[] = [
  'preprocess', 'security', 'tool-execution', 'postprocess', 'collaboration',
]

// ===== 拦截点数据模型 =====

/** 拦截点 ID 类型 */
export type InterceptionPointId = 'preprocess' | 'security' | 'llm' | 'execute' | 'postprocess' | 'decide' | 'output' | 'error-recovery'

/** 拦截点配置 */
export interface InterceptionPointConfig {
  /** 拦截点唯一标识 */
  id: InterceptionPointId
  /** 显示名称 */
  label: string
  /** 功能描述 */
  description: string
  /** 主题颜色 */
  color: string
  /** 图标标识 */
  icon: string
  /** 默认挂载的 Skill ID 列表 */
  defaultSkillIds: string[]
  /** 判定条件（仅 decide 拦截点） */
  loopCondition?: string
  /** 最大迭代次数（仅 decide 拦截点） */
  maxIterations?: number
}

/** 8 个拦截点固定配置 */
export const INTERCEPTION_POINTS: InterceptionPointConfig[] = [
  {
    id: 'preprocess',
    label: '预处理',
    description: '组装 prompt、注入上下文、压缩',
    color: 'var(--color-purple)',
    icon: 'filter',
    defaultSkillIds: DEFAULT_SKILL_IDS['preprocess'] ?? [],
  },
  {
    id: 'llm',
    label: 'LLM 调用',
    description: '发送请求、接收响应',
    color: 'var(--color-green-light)',
    icon: 'brain',
    defaultSkillIds: DEFAULT_SKILL_IDS['llm'] ?? [],
  },
  {
    id: 'security',
    label: '权限与安全',
    description: '权限检查、安全防护',
    color: 'var(--color-warning)',
    icon: 'shield',
    defaultSkillIds: DEFAULT_SKILL_IDS['security'] ?? [],
  },
  {
    id: 'execute',
    label: '执行',
    description: '工具调用、权限检查',
    color: 'var(--color-blue)',
    icon: 'wrench',
    defaultSkillIds: DEFAULT_SKILL_IDS['execute'] ?? [],
  },
  {
    id: 'postprocess',
    label: '后处理',
    description: '格式化、消息处理',
    color: 'var(--color-emerald)',
    icon: 'sparkle',
    defaultSkillIds: DEFAULT_SKILL_IDS['postprocess'] ?? [],
  },
  {
    id: 'decide',
    label: '判定',
    description: '决定是否继续循环',
    color: 'var(--color-warning)',
    icon: 'fork',
    defaultSkillIds: DEFAULT_SKILL_IDS['decide'] ?? [],
  },
  {
    id: 'output',
    label: '输出',
    description: '多 Agent 协作、验证',
    color: 'var(--color-pink)',
    icon: 'users',
    defaultSkillIds: DEFAULT_SKILL_IDS['output'] ?? [],
  },
  {
    id: 'error-recovery',
    label: '错误恢复',
    description: '错误检测、重试、降级',
    color: 'var(--color-danger)',
    icon: 'arrow-clockwise',
    defaultSkillIds: DEFAULT_SKILL_IDS['error-recovery'] ?? [],
  },
]

/** 拦截点排列顺序（流程图从左到右） */
export const INTERCEPTION_POINT_ORDER: InterceptionPointId[] = [
  'preprocess', 'llm', 'security', 'execute', 'postprocess', 'decide', 'output', 'error-recovery',
]

// ===== API 响应类型（T8） =====

/** 后端 API Skill 列表条目响应类型 */
export interface SkillListItemResponse {
  /** Skill 唯一标识（kebab-case） */
  id: string
  /** 版本号 */
  version?: number
  /** 策略类型 */
  type?: 'prompt' | 'rules' | 'script'
  /** 前端显示名称 */
  label: string
  /** 功能描述 */
  description: string
  /** 节点分类 */
  category?: 'strategy' | 'function' | 'entry' | 'exit'
  /** 图标标识 */
  icon?: string
  /** Skill 来源 */
  source: 'builtin' | 'user' | 'mcp'
  /** 是否被禁用 */
  disabled: boolean
  /** Agent Loop 阶段 */
  phase?: AgentLoopPhase
  /** 阶段内排序 */
  orderInPhase?: number
  /** 后端计算的 subType（camelCase 格式） */
  subType?: string
  /** MCP 服务器名称（source='mcp' 时） */
  mcpServerName?: string
  /** 脚本入口文件（type='script' 时） */
  script?: string
  /** 脚本运行时（type='script' 时） */
  runtime?: string
  /** 脚本超时（type='script' 时） */
  timeout?: number
}

// ===== 前端 Skill 元数据 =====

/** Skill 配置面板字段定义 */
export interface SkillConfigField {
  key: string
  label: string
  type: 'toggle' | 'select' | 'slider' | 'text' | 'textarea' | 'number'
  defaultValue: unknown
  description?: string
  options?: Array<{ label: string; value: unknown }>
  min?: number
  max?: number
  step?: number
  unit?: string
}

/** 前端 Skill 元数据清单 — 对应后端 SkillManifest 的前端子集 */
export interface SkillManifest {
  /** Skill 唯一标识（kebab-case） */
  id: string
  /** 版本号 */
  version: number
  /** 策略类型 */
  type: 'prompt' | 'rules' | 'script'
  /** 前端显示名称 */
  label: string
  /** 功能描述 */
  description: string
  /** 节点分类 */
  category: 'strategy' | 'function' | 'entry' | 'exit'
  /** 图标标识（对应 iconMap 中的 key） */
  icon?: string
  /** 配置面板字段定义 */
  fields?: SkillConfigField[]
  /** Agent Loop 阶段 */
  phase?: AgentLoopPhase
  /** 阶段内排序 */
  orderInPhase?: number
  /** 脚本入口文件（type='script' 时） */
  script?: string
  /** 脚本运行时（type='script' 时） */
  runtime?: string
  /** 脚本超时（type='script' 时） */
  timeout?: number
}

/** 前端 Skill 注册条目 */
export interface SkillEntry {
  /** 元数据清单 */
  manifest: SkillManifest
  /** Skill 来源 */
  source: 'builtin' | 'user' | 'mcp'
  /** 是否被禁用 */
  disabled: boolean
  /** 后端计算的 subType（camelCase 格式） */
  subType?: string
  /** MCP 服务器名称（source='mcp' 时） */
  mcpServerName?: string
}

// ===== 非 Skill 节点模板 =====

/** 非 Skill 节点模板（entry / exit / llm / toolSet / evolution） */
const NON_SKILL_TEMPLATES: NodeTemplate[] = [
  { type: 'functionNode', label: 'LLM', description: '大语言模型调用', category: 'function', icon: 'llm', color: 'var(--color-success)', nodeType: 'functionNode', subType: 'llm' },
  { type: 'functionNode', label: '工具集', description: '工具集合管理', category: 'function', icon: 'toolSet', color: 'var(--color-success)', nodeType: 'functionNode', subType: 'toolSet' },
  { type: 'functionNode', label: '进化引擎', description: '自我进化与优化', category: 'function', icon: 'evolution', color: 'var(--color-success)', nodeType: 'functionNode', subType: 'evolution' },
  { type: 'entryNode', label: '入口', description: '接收用户消息', category: 'entry', icon: 'entry', color: 'var(--color-warning)', nodeType: 'entryNode', subType: 'entry' },
  { type: 'exitNode', label: '出口', description: '输出到对话框', category: 'entry', icon: 'exit', color: 'var(--color-warning)', nodeType: 'exitNode', subType: 'exit' },
]

/** 非 Skill 节点的 nodeToSkillId 映射 */
const NON_SKILL_NODE_MAP: Record<string, string> = {
  entry: 'entry',
  exit: 'exit',
  llm: 'llm',
  toolSet: 'toolSet',
  evolution: 'evolution',
}

// ===== 配置生成函数 =====

/**
 * 从 SkillEntry 列表生成 NodePanel 节点模板数组
 *
 * 每个 Skill 生成一个 skillNode 模板，额外保留 entry/exit/llm 等非 Skill 节点。
 */
function generateNodeTemplatesFromEntries(entries: SkillEntry[]): NodeTemplate[] {
  const skillTemplates: NodeTemplate[] = entries
    .filter((e) => !e.disabled)
    .map((entry) => {
      const { manifest } = entry
      // subType: 优先使用后端计算的 entry.subType，兜底使用 manifest.id
      const subType = entry.subType ?? manifest.id
      return {
        type: 'skillNode',
        label: manifest.label || manifest.id,
        description: manifest.description || '',
        category: manifest.category,
        icon: manifest.icon || subType,
        color: 'var(--color-accent)',
        nodeType: 'skillNode' as const,
        subType,
      }
    })

  return [...skillTemplates, ...NON_SKILL_TEMPLATES]
}

/**
 * 从 SkillEntry 列表生成 nodeToSkillId 映射表
 *
 * 每个 Skill 的 subType（camelCase）映射到 manifest.id（kebab-case），
 * 额外保留 entry/exit 等非 Skill 映射。
 */
function generateNodeToSkillIdMapFromEntries(entries: SkillEntry[]): Record<string, string> {
  const map: Record<string, string> = { ...NON_SKILL_NODE_MAP }

  for (const entry of entries) {
    if (entry.disabled) continue
    const subType = entry.subType ?? entry.manifest.id
    map[subType] = entry.manifest.id
  }

  return map
}

// ===== Store 类型定义 =====

interface SkillRegistryStore {
  /** 所有已注册的 Skill 条目 */
  entries: SkillEntry[]
  /** 加载状态 */
  loadingStatus: 'idle' | 'loading' | 'success' | 'error'
  /** 错误信息 */
  error: string | null
  /** 用户 Skill 内容映射（skillId → markdown 内容） */
  userSkillContents: Record<string, string>
  /** P3-39: 从后端 API 获取的拦截点配置（null 表示使用硬编码降级） */
  remoteInterceptionPoints: InterceptionPointConfig[] | null

  /** 初始化：从后端 API 加载 Skill 列表 */
  initialize(): Promise<void>
  /** 获取可用 Skill 列表（不含 disabled 的） */
  getAvailableSkills(): SkillEntry[]
  /** 按 ID 查找 Skill */
  getSkillById(id: string): SkillEntry | undefined
  /** 生成 NodePanel 模板 */
  getNodeTemplates(): NodeTemplate[]
  /** 生成 SkillConfig 数组 */
  getSkillConfigs(): SkillConfig[]
  /** 生成 nodeToSkillId 映射 */
  getNodeToSkillIdMap(): Record<string, string>
  /** 动态注册新 Skill（如用户通过 UI 安装第三方 Skill） */
  registerSkill(entry: SkillEntry): void
  /** 禁用指定 Skill */
  disableSkill(id: string): void
  /** 启用指定 Skill */
  enableSkill(id: string): void
  /** 切换 Skill 启用/禁用状态（乐观更新 + 后端持久化） */
  toggleSkill(id: string, enabled: boolean): Promise<void>
  /** 按阶段获取 Skill 列表 */
  getSkillsByPhase(phase: AgentLoopPhase): SkillEntry[]
  /** 获取按阶段分组的 Skill 映射 */
  getPhaseGroups(): Map<AgentLoopPhase, SkillEntry[]>
  /** 获取用户自定义 Skill 列表（source='user' 且未禁用） */
  getUserSkills(): SkillEntry[]
  /** 更新用户 Skill 内容 */
  updateUserSkillContent(id: string, content: string): void
  /** 获取用户 Skill 内容 */
  getUserSkillContent(id: string): string | undefined
  /** 删除用户 Skill */
  removeUserSkill(id: string): void
}

// ===== 创建 Store =====

export const useSkillRegistryStore = create<SkillRegistryStore>((set, get) => ({
  entries: [],
  loadingStatus: 'idle',
  error: null,
  userSkillContents: {},
  remoteInterceptionPoints: null,

  initialize: async () => {
    const state = get()
    if (state.loadingStatus === 'success' || state.loadingStatus === 'loading') return

    set({ loadingStatus: 'loading', error: null })

    // P3-45: 指数退避重试（最多 3 次，基础间隔 1s）
    const MAX_RETRIES = 3
    const BASE_DELAY_MS = 1000
    let lastError: string | null = null

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        // 从后端 REST API 动态加载 Skill 列表
        const response = await fetch('/api/skills')
        if (!response.ok) throw new Error(`API 返回 ${response.status}`)

        const apiEntries: SkillListItemResponse[] = await response.json()

        // 将 API 响应转换为前端 SkillEntry
        const entries: SkillEntry[] = apiEntries.map((apiEntry) => ({
          manifest: {
            id: apiEntry.id,
            version: apiEntry.version ?? 1,
            type: apiEntry.type ?? 'prompt',
            label: apiEntry.label,
            description: apiEntry.description,
            category: apiEntry.category ?? 'strategy',
            icon: apiEntry.icon,
            phase: apiEntry.phase,
            orderInPhase: apiEntry.orderInPhase,
            script: apiEntry.script,
            runtime: apiEntry.runtime,
            timeout: apiEntry.timeout,
          },
          source: apiEntry.source,
          disabled: apiEntry.disabled,
          subType: apiEntry.subType,
          mcpServerName: apiEntry.mcpServerName,
        }))

        set({ entries, loadingStatus: 'success' })

        // P3-39: 拦截点配置暂使用硬编码 INTERCEPTION_POINTS
        // 后端 /api/interception-points 路由尚未实现，待后端支持后启用远程加载
        // try {
        //   const ipRes = await fetch('/api/interception-points')
        //   if (ipRes.ok) {
        //     const ipData = await ipRes.json()
        //     if (Array.isArray(ipData) && ipData.length > 0) {
        //       set({ remoteInterceptionPoints: ipData as InterceptionPointConfig[] })
        //     }
        //   }
        // } catch {
        //   console.warn('[useSkillRegistryStore] 拦截点 API 不可用，使用硬编码配置')
        // }

        return // 成功，退出重试循环
      } catch (err) {
        lastError = err instanceof Error ? err.message : '加载 Skill 列表失败'
        if (attempt < MAX_RETRIES - 1) {
          const delay = BASE_DELAY_MS * Math.pow(2, attempt)
          console.warn(`[useSkillRegistryStore] 加载失败，${delay}ms 后重试 (${attempt + 1}/${MAX_RETRIES}): ${lastError}`)
          await new Promise((resolve) => setTimeout(resolve, delay))
        }
      }
    }

    // 所有重试都失败
    console.warn(`[useSkillRegistryStore] API 加载失败（已重试 ${MAX_RETRIES} 次），降级使用空列表: ${lastError}`)
    set({ entries: [], loadingStatus: 'error', error: lastError })
  },

  getAvailableSkills: () => {
    return get().entries.filter((e) => !e.disabled)
  },

  getSkillById: (id) => {
    return get().entries.find((e) => e.manifest.id === id)
  },

  getNodeTemplates: () => {
    return generateNodeTemplatesFromEntries(get().entries)
  },

  getSkillConfigs: () => {
    const entries = get().entries.filter((e) => !e.disabled)
    return entries.map((entry) => {
      const { manifest } = entry
      const skillType = entry.subType ?? manifest.id
      return {
        skillType,
        label: manifest.label || manifest.id,
        description: manifest.description || '',
        fields: (manifest.fields && manifest.fields.length > 0) ? manifest.fields : [],
      }
    })
  },

  getNodeToSkillIdMap: () => {
    return generateNodeToSkillIdMapFromEntries(get().entries)
  },

  registerSkill: (entry) => {
    set((state) => {
      // 检查是否已存在同 ID 的 Skill
      const existingIdx = state.entries.findIndex((e) => e.manifest.id === entry.manifest.id)
      if (existingIdx >= 0) {
        // 用户 Skill 覆盖同名内置 Skill
        const updated = [...state.entries]
        updated[existingIdx] = entry
        return { entries: updated }
      }
      return { entries: [...state.entries, entry] }
    })
  },

  disableSkill: (id) => {
    set((state) => ({
      entries: state.entries.map((e) =>
        e.manifest.id === id ? { ...e, disabled: true } : e
      ),
    }))
  },

  enableSkill: (id) => {
    set((state) => ({
      entries: state.entries.map((e) =>
        e.manifest.id === id ? { ...e, disabled: false } : e
      ),
    }))
  },

  toggleSkill: async (id, enabled) => {
    const state = get()
    const prevEntries = [...state.entries]

    // 乐观更新：立即在本地 store 中更新 entries 状态
    set({
      entries: state.entries.map((e) =>
        e.manifest.id === id ? { ...e, disabled: !enabled } : e
      ),
    })

    // 持久化到后端
    try {
      const res = await fetch(`${API_BASE_URL}/skills/${encodeURIComponent(id)}/toggle`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      if (!res.ok) {
        // 回滚本地状态
        set({ entries: prevEntries })
        console.warn(`[useSkillRegistryStore] 切换 Skill 状态失败: HTTP ${res.status}`)
      }
    } catch (err) {
      // 回滚本地状态
      set({ entries: prevEntries })
      console.warn('[useSkillRegistryStore] 切换 Skill 状态失败:', err)
    }
  },

  getSkillsByPhase: (phase) => {
    return get().entries
      .filter((e) => !e.disabled && (e.manifest.phase ?? 'postprocess') === phase)
      .sort((a, b) => (a.manifest.orderInPhase ?? 0) - (b.manifest.orderInPhase ?? 0))
  },

  getPhaseGroups: () => {
    const groups = new Map<AgentLoopPhase, SkillEntry[]>()
    const available = get().entries.filter((e) => !e.disabled)

    for (const phase of PHASE_ORDER) {
      groups.set(phase, [])
    }

    for (const entry of available) {
      const phase = entry.manifest.phase ?? 'postprocess'
      const group = groups.get(phase) ?? []
      group.push(entry)
      groups.set(phase, group)
    }

    // 对每个阶段内按 orderInPhase 排序
    for (const [phase, group] of groups) {
      group.sort((a, b) => (a.manifest.orderInPhase ?? 0) - (b.manifest.orderInPhase ?? 0))
      groups.set(phase, group)
    }

    return groups
  },

  getUserSkills: () => {
    return get().entries.filter((e) => !e.disabled && e.source === 'user')
  },

  updateUserSkillContent: (id, content) => {
    set((state) => ({
      userSkillContents: { ...state.userSkillContents, [id]: content },
    }))
  },

  getUserSkillContent: (id) => {
    return get().userSkillContents[id]
  },

  removeUserSkill: (id) => {
    set((state) => ({
      entries: state.entries.filter((e) => !(e.source === 'user' && e.manifest.id === id)),
      userSkillContents: Object.fromEntries(
        Object.entries(state.userSkillContents).filter(([key]) => key !== id)
      ),
    }))
  },
}))
