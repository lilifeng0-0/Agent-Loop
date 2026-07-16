/**
 * REST API 路由 — 多 Agent 编排 + Agent 角色管理
 *
 * 提供当前可用 Agent 列表查询和 Agent 拦截点绑定配置端点，
 * 支持主 Agent 和 Fork Agent 的统一编排管理。
 * 同时提供 Agent 角色定义的 CRUD 管理端点。
 *
 * 端点：
 * - GET  /api/agents           — 返回当前可用的 Agent 列表
 * - POST /api/agents/:id/config — 配置指定 Agent 的拦截点绑定
 *
 * 角色管理端点（独立路由 /api/agent-roles）：
 * - GET    /api/agent-roles           — 返回所有角色列表
 * - GET    /api/agent-roles/presets   — 返回预设角色列表
 * - GET    /api/agent-roles/:id       — 返回指定角色详情
 * - POST   /api/agent-roles           — 创建新角色
 * - PUT    /api/agent-roles/:id       — 更新角色定义
 * - DELETE /api/agent-roles/:id       — 删除角色
 *
 * @module server/routes/agents
 */

import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import type { SkillRegistryImpl } from '../../skills/skill-registry.js'
import type { ForkAgentManager } from '../../fork/agent-manager.js'
import type { SubSessionInfo } from '../../fork/types.js'

import { PHASE_DISPLAY_CONFIGS } from '../../skills/builtin-phase-map.js'
import type { AgentRoleDefinition, PresetRoleInfo } from '../../agent/role-types.js'
import { AgentRoleRegistryImpl, AgentRoleLoader } from '../../agent/role-loader.js'
import { createLogger } from '../../utils/logger.js'

/** Agent 默认主题颜色 */
const DEFAULT_AGENT_COLOR = '#615fff'

const logger = createLogger('AgentsRoute')

// ─── API 类型定义 ──────────────────────────────────────────

/**
 * Agent 信息
 *
 * 描述一个 Agent 的基本信息，包括 ID、名称、类型、状态和拦截点绑定。
 */
export interface AgentInfo {
  /** Agent 唯一标识 */
  id: string
  /** Agent 显示名称 */
  name: string
  /** Agent 类型：main（主 Agent）/ fork（Fork Agent）/ sub（子 Agent） */
  type: 'main' | 'fork' | 'sub'
  /** Agent 当前状态 */
  status: 'idle' | 'running' | 'completed' | 'failed'
  /** 父 Agent ID（仅 fork/sub 类型有值） */
  parentId?: string
  /** 拦截点绑定：拦截点 ID → Skill ID 列表 */
  interceptionPointBindings: Record<string, string[]>
}

/** Agent 列表响应 */
interface AgentListResponse {
  agents: AgentInfo[]
}

/** Agent 配置请求体 */
interface AgentConfigRequest {
  /** 拦截点绑定：拦截点 ID → Skill ID 列表 */
  interceptionPointBindings: Record<string, string[]>
}

/** Agent 配置响应 */
interface AgentConfigResponse {
  success: boolean
  message: string
}

// ─── 运行时 Agent 绑定存储 ──────────────────────────────────

/**
 * 各 Agent 的拦截点绑定配置
 *
 * key: agentId, value: interceptionPointId → skillId[]
 * 主 Agent 的绑定默认从 SkillRegistry 的 phase 分配推断，
 * Fork Agent 的绑定可独立配置。
 */
const agentBindings: Record<string, Record<string, string[]>> = {}

/**
 * 获取指定 Agent 的拦截点绑定
 */
function getAgentBindings(agentId: string): Record<string, string[]> {
  return agentBindings[agentId] ?? {}
}

/**
 * 设置指定 Agent 的拦截点绑定
 */
function setAgentBindings(agentId: string, bindings: Record<string, string[]>): void {
  agentBindings[agentId] = bindings
}

/**
 * 从 SkillRegistry 推断主 Agent 的默认拦截点绑定
 *
 * 根据 Skill 的 phase 字段将 Skill 分配到对应的拦截点。
 */
function inferMainAgentBindings(registry: SkillRegistryImpl): Record<string, string[]> {
  const entries = registry.listAvailable()
  const bindings: Record<string, string[]> = {}

  // 初始化所有阶段
  for (const config of PHASE_DISPLAY_CONFIGS) {
    bindings[config.phase] = []
  }

  // 按 phase 分组
  for (const entry of entries) {
    const phase = entry.manifest.phase ?? 'postprocess'
    if (!bindings[phase]) {
      bindings[phase] = []
    }
    bindings[phase].push(entry.manifest.id)
  }

  return bindings
}

/**
 * 将 Fork Agent 的 SubSessionInfo 状态映射为 AgentInfo 状态
 */
function mapSubSessionStatus(status: SubSessionInfo['status']): AgentInfo['status'] {
  switch (status) {
    case 'running':
      return 'running'
    case 'completed':
      return 'completed'
    case 'error':
    case 'timeout':
      return 'failed'
    default:
      return 'idle'
  }
}

// ─── 路由依赖项 ──────────────────────────────────────────────

/** Agents 路由依赖项 */
export interface AgentsRouterDeps {
  /** SkillRegistryImpl 实例 */
  registry: SkillRegistryImpl
  /** ForkAgentManager 实例（可选，不可用时仅返回主 Agent） */
  forkAgentManager?: ForkAgentManager
  /** AgentLoopService 实例（可选，用于将绑定传导到 AgentLoop） */
  agentLoopService?: import('../services/agent-loop-service.js').AgentLoopService
}

// ─── 路由创建 ──────────────────────────────────────────────

/**
 * 创建多 Agent 编排路由
 *
 * @param deps - 路由依赖项
 * @returns Express Router
 */
export function createAgentsRouter(deps: AgentsRouterDeps): Router {
  const router = Router()
  const { registry, forkAgentManager } = deps

  /**
   * GET /api/agents
   * 返回当前可用的 Agent 列表
   *
   * 主 Agent 的信息从 SkillRegistry 推断，
   * Fork Agent 的信息从 ForkAgentManager 获取。
   */
  router.get('/', (_req, res) => {
    try {
      const agents: AgentInfo[] = []

      // 1. 添加主 Agent
      const mainBindings = Object.keys(getAgentBindings('main')).length > 0
        ? getAgentBindings('main')
        : inferMainAgentBindings(registry)

      agents.push({
        id: 'main',
        name: '主 Agent',
        type: 'main',
        status: 'idle', // 主 Agent 状态由 AgentLoop 管理，默认 idle
        interceptionPointBindings: mainBindings,
      })

      // 2. 添加 Fork Agent（如果 ForkAgentManager 可用）
      if (forkAgentManager) {
        const subSessions = forkAgentManager.getActiveSubSessions()

        for (const session of subSessions) {
          const agentId = session.sessionId
          const bindings = Object.keys(getAgentBindings(agentId)).length > 0
            ? getAgentBindings(agentId)
            : inferMainAgentBindings(registry) // Fork Agent 默认继承主 Agent 绑定

          agents.push({
            id: agentId,
            name: `Fork Agent (${agentId.slice(0, 8)})`,
            type: 'fork',
            status: mapSubSessionStatus(session.status),
            parentId: session.parentId,
            interceptionPointBindings: bindings,
          })
        }
      }

      const response: AgentListResponse = { agents }
      res.json(response)
    } catch (error) {
      logger.error('获取 Agent 列表失败:', error)
      res.status(500).json({
        error: `获取 Agent 列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * POST /api/agents
   * 创建新 Agent
   *
   * 请求体：
   * {
   *   name: string,
   *   type?: 'sub',
   *   interceptionPointBindings?: Record<string, string[]>
   * }
   */
  router.post('/', (req, res) => {
    try {
      const { name, type, interceptionPointBindings } = req.body as {
        name?: string
        type?: string
        interceptionPointBindings?: Record<string, string[]>
      }

      if (!name || typeof name !== 'string') {
        res.status(400).json({
          success: false,
          message: 'Agent 名称（name）为必填字段',
        })
        return
      }

      const agentId = `agent-${randomUUID().slice(0, 8)}`
      const bindings = interceptionPointBindings ?? inferMainAgentBindings(registry)

      setAgentBindings(agentId, bindings)

      const agent: AgentInfo = {
        id: agentId,
        name,
        type: type === 'sub' ? 'sub' : 'fork',
        status: 'idle',
        interceptionPointBindings: bindings,
      }

      res.status(201).json({ success: true, agent })
    } catch (error) {
      logger.error('创建 Agent 失败:', error)
      res.status(500).json({
        success: false,
        message: `创建 Agent 失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * POST /api/agents/:id/config
   * 配置指定 Agent 的拦截点绑定
   *
   * 更新指定 Agent 的拦截点绑定配置，
   * 支持主 Agent 和 Fork Agent 的独立配置。
   */
  router.post('/:id/config', (req, res) => {
    try {
      const { id } = req.params
      const body = req.body as AgentConfigRequest

      // 校验请求体
      if (!body.interceptionPointBindings || typeof body.interceptionPointBindings !== 'object') {
        res.status(400).json({
          success: false,
          message: '请求体必须包含 interceptionPointBindings 字段（对象类型）',
        })
        return
      }

      // 校验拦截点 ID 是否有效
      // 同时接受前端拦截点 ID（preprocess/llm/execute/postprocess/decide/output/error-recovery）
      // 和后端阶段 ID（preprocess/security/tool-execution/postprocess/collaboration）
      const validPhaseIds = new Set(PHASE_DISPLAY_CONFIGS.map(c => c.phase))
      const validInterceptionPointIds = new Set([
        'preprocess', 'llm', 'security', 'execute', 'postprocess', 'decide', 'output', 'error-recovery',
      ])
      const allValidIds = new Set([...validPhaseIds, ...validInterceptionPointIds])
      const invalidPointIds = Object.keys(body.interceptionPointBindings).filter(
        pid => !allValidIds.has(pid),
      )

      if (invalidPointIds.length > 0) {
        res.status(400).json({
          success: false,
          message: `未知的拦截点 ID: ${invalidPointIds.join(', ')}`,
        })
        return
      }

      // 校验 Skill ID 是否存在于 Registry
      const allEntries = registry.listEntries()
      for (const [_pointId, skillIds] of Object.entries(body.interceptionPointBindings)) {
        for (const skillId of skillIds) {
          if (!allEntries.has(skillId)) {
            logger.warn(`Skill "${skillId}" 不在 Registry 中，仍允许绑定（可能是延迟加载）`)
          }
        }
      }

      // 更新 Agent 绑定
      setAgentBindings(id, body.interceptionPointBindings)

      // 将绑定传导到 AgentLoopService
      if (deps.agentLoopService && id === 'main') {
        deps.agentLoopService.updateInterceptionPointBindings(body.interceptionPointBindings)
      }

      const response: AgentConfigResponse = {
        success: true,
        message: `Agent "${id}" 的拦截点绑定已更新`,
      }
      res.json(response)
    } catch (error) {
      logger.error('配置 Agent 失败:', error)
      res.status(500).json({
        success: false,
        message: `配置 Agent 失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * DELETE /api/agents/:id
   * 删除指定 Agent
   *
   * 不允许删除主 Agent（id === 'main'）。
   */
  router.delete('/:id', (req, res) => {
    try {
      const { id } = req.params

      if (id === 'main') {
        res.status(403).json({
          success: false,
          message: '不允许删除主 Agent',
        })
        return
      }

      if (!getAgentBindings(id) || Object.keys(getAgentBindings(id)).length === 0) {
        const agents = []
        const mainBindings = inferMainAgentBindings(registry)
        agents.push({ id: 'main', name: '主 Agent', type: 'main', status: 'idle', interceptionPointBindings: mainBindings })

        if (forkAgentManager) {
          const subSessions = forkAgentManager.getActiveSubSessions()
          for (const session of subSessions) {
            agents.push({ id: session.sessionId, name: `Fork Agent`, type: 'fork', status: mapSubSessionStatus(session.status) })
          }
        }

        const exists = agents.some((a) => a.id === id)
        if (!exists) {
          res.status(404).json({
            success: false,
            message: `Agent "${id}" 未找到`,
          })
          return
        }
      }

      delete agentBindings[id]

      res.json({
        success: true,
        message: `Agent "${id}" 已删除`,
      })
    } catch (error) {
      logger.error('删除 Agent 失败:', error)
      res.status(500).json({
        success: false,
        message: `删除 Agent 失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}

// ─── Agent 角色管理 API 类型定义 ──────────────────────────────

/** 角色创建/更新请求体 */
interface AgentRoleCreateRequest {
  /** 角色唯一标识（kebab-case） */
  id: string
  /** 角色显示名称 */
  name: string
  /** 角色描述 */
  description: string
  /** 运行模式 */
  mode?: 'primary' | 'subagent'
  /** 是否在 UI 中隐藏 */
  hidden?: boolean
  /** 指定使用的模型 */
  model?: string
  /** 主题颜色（HEX 格式） */
  color?: string
  /** 工具权限配置 */
  toolPermissions?: Record<string, boolean>
  /** 角色提示词 */
  prompt: string
}

/** 角色更新请求体（所有字段可选） */
interface AgentRoleUpdateRequest {
  /** 角色显示名称 */
  name?: string
  /** 角色描述 */
  description?: string
  /** 运行模式 */
  mode?: 'primary' | 'subagent'
  /** 是否在 UI 中隐藏 */
  hidden?: boolean
  /** 指定使用的模型 */
  model?: string
  /** 主题颜色（HEX 格式） */
  color?: string
  /** 工具权限配置 */
  toolPermissions?: Record<string, boolean>
  /** 角色提示词 */
  prompt?: string
}

/** 角色列表响应 */
interface AgentRoleListResponse {
  roles: AgentRoleDefinition[]
}

/** 角色操作响应 */
interface AgentRoleActionResponse {
  success: boolean
  message: string
  role?: AgentRoleDefinition
}

// ─── Agent 角色路由依赖项 ──────────────────────────────────────

/** Agent 角色路由依赖项 */
export interface AgentRolesRouterDeps {
  /** AgentRoleRegistryImpl 实例 */
  roleRegistry: AgentRoleRegistryImpl
  /** AgentRoleLoader 实例 */
  roleLoader: AgentRoleLoader
}

// ─── Agent 角色路由创建 ──────────────────────────────────────

/**
 * 创建 Agent 角色管理路由
 *
 * 提供 Agent 角色定义的 CRUD 管理端点。
 * 内置角色（builtin）不允许删除，只能删除用户角色。
 *
 * @param deps - 路由依赖项
 * @returns Express Router
 */
export function createAgentRolesRouter(deps: AgentRolesRouterDeps): Router {
  const router = Router()
  const { roleRegistry, roleLoader } = deps

  /**
   * GET /api/agent-roles
   * 返回所有角色列表
   */
  router.get('/', (_req, res) => {
    try {
      const roles = roleRegistry.list()
      const response: AgentRoleListResponse = { roles }
      res.json(response)
    } catch (error) {
      logger.error('获取角色列表失败:', error)
      res.status(500).json({
        error: `获取角色列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * GET /api/agent-roles/presets
   * 返回预设角色列表（从 dynamic-agent/agents/ 目录加载）
   *
   * 预设角色是系统提供的角色模板，用户可以基于预设角色创建自定义角色。
   * 与 GET /api/agent-roles 不同，预设角色不会被注册到角色注册表。
   */
  router.get('/presets', async (_req, res) => {
    try {
      const presets = await roleLoader.loadPresets()
      res.json({ presets })
    } catch (error) {
      logger.error('获取预设角色列表失败:', error)
      res.status(500).json({
        error: `获取预设角色列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * GET /api/agent-roles/:id
   * 返回指定角色详情
   */
  router.get('/:id', (req, res) => {
    try {
      const { id } = req.params
      const role = roleRegistry.get(id)

      if (!role) {
        res.status(404).json({
          error: `角色 "${id}" 未找到`,
        })
        return
      }

      res.json(role)
    } catch (error) {
      logger.error('获取角色详情失败:', error)
      res.status(500).json({
        error: `获取角色详情失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * POST /api/agent-roles
   * 创建新角色（写入 .evo-forge/agents/ 目录）
   */
  router.post('/', async (req, res) => {
    try {
      const body = req.body as AgentRoleCreateRequest

      // 校验必填字段
      if (!body.id || typeof body.id !== 'string') {
        res.status(400).json({
          success: false,
          message: '角色 ID（id）为必填字段',
        })
        return
      }

      if (!body.name || typeof body.name !== 'string') {
        res.status(400).json({
          success: false,
          message: '角色名称（name）为必填字段',
        })
        return
      }

      if (!body.prompt || typeof body.prompt !== 'string') {
        res.status(400).json({
          success: false,
          message: '角色提示词（prompt）为必填字段',
        })
        return
      }

      // 校验 ID 格式（kebab-case）
      if (!/^[a-z][a-z0-9-]*$/.test(body.id)) {
        res.status(400).json({
          success: false,
          message: '角色 ID 必须为 kebab-case 格式（小写字母开头，仅含小写字母、数字和连字符）',
        })
        return
      }

      // 检查 ID 是否已存在
      if (roleRegistry.get(body.id)) {
        res.status(409).json({
          success: false,
          message: `角色 "${body.id}" 已存在`,
        })
        return
      }

      // 构建角色定义
      const role: AgentRoleDefinition = {
        id: body.id,
        name: body.name,
        description: body.description || '',
        mode: body.mode ?? 'primary',
        hidden: body.hidden ?? false,
        model: body.model,
        color: body.color ?? DEFAULT_AGENT_COLOR,
        toolPermissions: body.toolPermissions ?? { '*': true },
        prompt: body.prompt,
        source: 'user',
      }

      // 写入文件
      const filePath = await roleLoader.writeRoleMarkdown(role)
      role.filePath = filePath

      // 注册到内存
      roleRegistry.register(role)

      const response: AgentRoleActionResponse = {
        success: true,
        message: `角色 "${role.id}" 创建成功`,
        role,
      }
      res.status(201).json(response)
    } catch (error) {
      logger.error('创建角色失败:', error)
      res.status(500).json({
        success: false,
        message: `创建角色失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * PUT /api/agent-roles/:id
   * 更新角色定义
   */
  router.put('/:id', async (req, res) => {
    try {
      const { id } = req.params
      const body = req.body as AgentRoleUpdateRequest

      const existingRole = roleRegistry.get(id)
      if (!existingRole) {
        res.status(404).json({
          success: false,
          message: `角色 "${id}" 未找到`,
        })
        return
      }

      // 合并更新
      const updatedRole: AgentRoleDefinition = {
        ...existingRole,
        ...(body.name !== undefined && { name: body.name }),
        ...(body.description !== undefined && { description: body.description }),
        ...(body.mode !== undefined && { mode: body.mode }),
        ...(body.hidden !== undefined && { hidden: body.hidden }),
        ...(body.model !== undefined && { model: body.model }),
        ...(body.color !== undefined && { color: body.color }),
        ...(body.toolPermissions !== undefined && { toolPermissions: body.toolPermissions }),
        ...(body.prompt !== undefined && { prompt: body.prompt }),
      }

      // 如果是用户角色，同步更新文件
      if (updatedRole.source === 'user') {
        const filePath = await roleLoader.writeRoleMarkdown(updatedRole)
        updatedRole.filePath = filePath
      }

      // 更新注册表
      roleRegistry.register(updatedRole)

      const response: AgentRoleActionResponse = {
        success: true,
        message: `角色 "${id}" 更新成功`,
        role: updatedRole,
      }
      res.json(response)
    } catch (error) {
      logger.error('更新角色失败:', error)
      res.status(500).json({
        success: false,
        message: `更新角色失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * DELETE /api/agent-roles/:id
   * 删除角色
   *
   * 内置角色（builtin）不允许删除，只能删除用户角色。
   */
  router.delete('/:id', async (req, res) => {
    try {
      const { id } = req.params

      const role = roleRegistry.get(id)
      if (!role) {
        res.status(404).json({
          success: false,
          message: `角色 "${id}" 未找到`,
        })
        return
      }

      // 内置角色不允许删除
      if (role.source === 'builtin') {
        res.status(403).json({
          success: false,
          message: `内置角色 "${id}" 不允许删除`,
        })
        return
      }

      // 删除文件
      if (role.filePath) {
        try {
          await roleLoader.deleteRoleMarkdown(role)
        } catch (err) {
          logger.warn(
            `删除角色文件失败: ${role.filePath}:`,
            err instanceof Error ? err.message : String(err),
          )
          // 文件删除失败不阻止内存注销
        }
      }

      // 从注册表注销
      const unregistered = roleRegistry.unregister(id)

      const response: AgentRoleActionResponse = {
        success: unregistered,
        message: unregistered
          ? `角色 "${id}" 已删除`
          : `角色 "${id}" 注销失败`,
      }
      res.json(response)
    } catch (error) {
      logger.error('删除角色失败:', error)
      res.status(500).json({
        success: false,
        message: `删除角色失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}