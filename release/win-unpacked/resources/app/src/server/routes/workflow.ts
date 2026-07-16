/**
 * REST API 路由 — 工作流导出/导入
 *
 * 提供工作流配置的导出和导入端点，支持完整的拦截点、
 * Skill 挂载、参数配置和边线关系的序列化与反序列化。
 *
 * 端点：
 * - GET  /api/workflow/export — 导出当前工作流配置为 JSON
 * - POST /api/workflow/import — 导入工作流配置
 *
 * @module server/routes/workflow
 */

import { Router } from 'express'
import type { SkillRegistryImpl, SkillEntry } from '../../skills/skill-registry.js'
import type { AgentLoopPhase } from '../../skills/skill-manifest.js'

import { ConfigMergerImpl, type SkillRegistryConfig, type SkillConfigOverride } from '../../skills/config-merger.js'
import { PHASE_DISPLAY_CONFIGS } from '../../skills/builtin-phase-map.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('WorkflowRoute')

// ─── API 类型定义 ──────────────────────────────────────────

/**
 * 工作流导出数据格式
 *
 * 包含完整的拦截点配置、Skill 挂载关系、边线连接和元数据。
 */
export interface WorkflowExport {
  /** 工作流格式版本 */
  version: string
  /** 工作流名称 */
  name: string
  /** 工作流描述 */
  description: string
  /** 拦截点列表 */
  interceptionPoints: Array<{
    /** 拦截点 ID */
    id: string
    /** 挂载的 Skill ID 列表 */
    mountedSkills: string[]
    /** 循环条件（可选） */
    loopCondition?: string
    /** 最大迭代次数（可选） */
    maxIterations?: number
    /** 各 Skill 的参数配置（skillId → { param: value }） */
    skillParams?: Record<string, Record<string, unknown>>
  }>
  /** 边线连接列表 */
  edges: Array<{
    /** 源拦截点 ID */
    source: string
    /** 目标拦截点 ID */
    target: string
    /** 边线类型 */
    type: string
  }>
  /** 元数据 */
  metadata: {
    /** 导出时间戳 */
    exportedAt: string
    /** 来源模板（可选） */
    template?: string
  }
}

/** 导入请求体 */
interface WorkflowImportRequest {
  workflow: WorkflowExport
}

/** 导入响应体 */
interface WorkflowImportResponse {
  success: boolean
  message: string
  appliedPoints: number
}

// ─── 运行时工作流状态 ──────────────────────────────────────

/**
 * 运行时拦截点绑定存储
 *
 * 记录每个拦截点挂载的 Skill 列表，
 * 由导入 API 或前端画布操作更新。
 */
const interceptionPointBindings: Record<string, string[]> = {}

/**
 * 运行时边线连接存储
 */
const workflowEdges: Array<{ source: string; target: string; type: string }> = []

/**
 * 运行时 Skill 参数存储（工作流级别）
 */
const workflowSkillParams: Record<string, Record<string, unknown>> = {}

/**
 * 获取指定拦截点挂载的 Skill 列表
 */
function getMountedSkills(pointId: string): string[] {
  return interceptionPointBindings[pointId] ?? []
}

/**
 * 设置指定拦截点挂载的 Skill 列表
 */
function setMountedSkills(pointId: string, skills: string[]): void {
  interceptionPointBindings[pointId] = skills
}

// ─── 辅助函数 ──────────────────────────────────────────────

/**
 * 从 SkillRegistry 中收集拦截点与 Skill 的映射关系
 *
 * 根据 Skill 的 phase 字段将 Skill 分配到对应的拦截点。
 * 如果运行时绑定存储中有覆盖，优先使用运行时绑定。
 */
function buildInterceptionPointsFromRegistry(registry: SkillRegistryImpl): WorkflowExport['interceptionPoints'] {
  const entries = registry.listAvailable()

  // 按 phase 分组 Skill
    const phaseToSkills = new Map<AgentLoopPhase, SkillEntry[]>()
  for (const entry of entries) {
    const phase = entry.manifest.phase ?? 'postprocess'
    if (!phaseToSkills.has(phase)) {
      phaseToSkills.set(phase, [])
    }
    const skillsList = phaseToSkills.get(phase)
    if (skillsList) {
      skillsList.push(entry)
    }
  }

  // 从 PHASE_DISPLAY_CONFIGS 获取所有阶段定义
  const points: WorkflowExport['interceptionPoints'] = PHASE_DISPLAY_CONFIGS.map(config => {
    const phase = config.phase
    const phaseSkills = phaseToSkills.get(phase) ?? []

    // 排序
    phaseSkills.sort((a, b) => (a.manifest.orderInPhase ?? 0) - (b.manifest.orderInPhase ?? 0))

    // 检查运行时绑定覆盖
    const mountedSkills = getMountedSkills(phase).length > 0
      ? getMountedSkills(phase)
      : phaseSkills.map(s => s.manifest.id)

    // 收集各 Skill 的参数配置
    const skillParams: Record<string, Record<string, unknown>> = {}
    for (const skill of phaseSkills) {
      const fields = skill.manifest.fields ?? []
      if (fields.length > 0) {
        const params: Record<string, unknown> = {}
        for (const field of fields) {
          // 优先使用工作流级别的参数覆盖
          const workflowParam = workflowSkillParams[skill.manifest.id]?.[field.key]
          params[field.key] = workflowParam ?? field.defaultValue
        }
        skillParams[skill.manifest.id] = params
      }
    }

    return {
      id: phase,
      mountedSkills,
      skillParams: Object.keys(skillParams).length > 0 ? skillParams : undefined,
    }
  })

  return points
}

/**
 * 构建默认边线连接
 *
 * 根据 PHASE_DISPLAY_CONFIGS 的顺序生成拦截点之间的线性连接。
 */
function buildDefaultEdges(): WorkflowExport['edges'] {
  const edges: WorkflowExport['edges'] = []
  for (let i = 0; i < PHASE_DISPLAY_CONFIGS.length - 1; i++) {
    const source = PHASE_DISPLAY_CONFIGS[i]
    const target = PHASE_DISPLAY_CONFIGS[i + 1]
    if (!source || !target) continue
    edges.push({
      source: source.phase,
      target: target.phase,
      type: 'sequential',
    })
  }
  return edges
}

/**
 * 验证导入的工作流数据格式
 *
 * @returns 验证错误信息，null 表示验证通过
 */
function validateWorkflowImport(workflow: WorkflowExport): string | null {
  // 检查版本
  if (!workflow.version) {
    return '缺少 version 字段'
  }

  // 检查 interceptionPoints
  if (!Array.isArray(workflow.interceptionPoints)) {
    return 'interceptionPoints 必须是数组'
  }

  for (const point of workflow.interceptionPoints) {
    if (!point.id) {
      return '拦截点缺少 id 字段'
    }
    if (!Array.isArray(point.mountedSkills)) {
      return `拦截点 "${point.id}" 的 mountedSkills 必须是数组`
    }
  }

  // 检查 edges
  if (!Array.isArray(workflow.edges)) {
    return 'edges 必须是数组'
  }

  for (const edge of workflow.edges) {
    if (!edge.source || !edge.target) {
      return '边线缺少 source 或 target 字段'
    }
  }

  return null
}

// ─── 路由创建 ──────────────────────────────────────────────

/**
 * 创建工作流导出/导入路由
 *
 * @param registry - SkillRegistryImpl 实例
 * @returns Express Router
 */
export function createWorkflowRouter(registry: SkillRegistryImpl): Router {
  const router = Router()

  /**
   * GET /api/workflow/export
   * 导出当前工作流配置为 JSON
   *
   * 从 SkillRegistry 和当前配置中收集数据，
   * 生成完整的工作流导出文件。
   */
  router.get('/export', (_req, res) => {
    try {
      const interceptionPoints = buildInterceptionPointsFromRegistry(registry)
      const edges = workflowEdges.length > 0 ? workflowEdges : buildDefaultEdges()

      const exportData: WorkflowExport = {
        version: '1.0.0',
        name: '当前工作流',
        description: '从 Skill Canvas 导出的工作流配置',
        interceptionPoints,
        edges,
        metadata: {
          exportedAt: new Date().toISOString(),
        },
      }

      res.json(exportData)
    } catch (error) {
      logger.error('导出失败:', error)
      res.status(500).json({
        error: `工作流导出失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * POST /api/workflow/import
   * 导入工作流配置
   *
   * 验证导入数据的版本和格式，
   * 更新 SkillRegistry 和运行时配置。
   */
  router.post('/import', (req, res) => {
    try {
      const body = req.body as WorkflowImportRequest

      // 校验请求体
      if (!body.workflow) {
        res.status(400).json({
          success: false,
          message: '请求体必须包含 workflow 字段',
          appliedPoints: 0,
        })
        return
      }

      // 验证格式
      const validationError = validateWorkflowImport(body.workflow)
      if (validationError) {
        res.status(400).json({
          success: false,
          message: `工作流格式验证失败: ${validationError}`,
          appliedPoints: 0,
        })
        return
      }

      const { workflow } = body
      let appliedPoints = 0

      // 1. 更新拦截点绑定
      for (const point of workflow.interceptionPoints) {
        setMountedSkills(point.id, point.mountedSkills)
        appliedPoints++

        // 更新 Skill 参数
        if (point.skillParams) {
          for (const [skillId, params] of Object.entries(point.skillParams)) {
            workflowSkillParams[skillId] = {
              ...(workflowSkillParams[skillId] ?? {}),
              ...params,
            }
          }
        }
      }

      // 2. 更新边线连接
      workflowEdges.length = 0
      workflowEdges.push(...workflow.edges)

      // 3. 通过 ConfigMerger 更新 Registry
      try {
        applyWorkflowToRegistry(registry, workflow)
      } catch (error) {
        logger.warn(
          `应用工作流到 Registry 失败: ${error instanceof Error ? error.message : String(error)}`,
        )
        // 运行时状态已更新，Registry 合并失败不阻断
      }

      const response: WorkflowImportResponse = {
        success: true,
        message: `工作流导入成功，已应用 ${appliedPoints} 个拦截点配置`,
        appliedPoints,
      }
      res.json(response)
    } catch (error) {
      logger.error('导入失败:', error)
      res.status(500).json({
        success: false,
        message: `工作流导入失败: ${error instanceof Error ? error.message : String(error)}`,
        appliedPoints: 0,
      })
    }
  })

  return router
}

// ─── 内部辅助：应用工作流到 Registry ────────────────────────

/**
 * 将工作流配置应用到 SkillRegistry
 *
 * 通过 ConfigMerger 的 applyConfig 机制将拦截点绑定和参数覆盖
 * 合并到 SkillEntry。对于不在当前 Registry 中的 Skill ID，
 * 记录警告但不阻断导入流程。
 */
function applyWorkflowToRegistry(registry: SkillRegistryImpl, workflow: WorkflowExport): void {
  // 构建 ConfigMerger 格式的配置覆盖
  const skillsOverride: Record<string, SkillConfigOverride> = {}

  for (const point of workflow.interceptionPoints) {
    for (const skillId of point.mountedSkills) {
      // 检查 Skill 是否存在于 Registry
      const entry = registry.listEntries().get(skillId)
      if (!entry) {
        logger.warn(`Skill "${skillId}" 不在 Registry 中，跳过配置覆盖`)
        continue
      }

      // 构建 Skill 配置覆盖
      const override: SkillConfigOverride = {}

      // 覆盖 phase（将 Skill 分配到对应拦截点）
      override.phase = point.id

      // 应用 Skill 参数覆盖（如果有）
      const params = point.skillParams?.[skillId]
      if (params && entry.manifest.fields) {
        // 将参数值合并到 fields 的 defaultValue 中
        override.fields = entry.manifest.fields.map(field => ({
          ...field,
          defaultValue: field.key in params ? params[field.key] : field.defaultValue,
        }))
      }

      skillsOverride[skillId] = override
    }
  }

  // 使用 ConfigMerger 合并配置
  if (Object.keys(skillsOverride).length > 0) {
    const config: SkillRegistryConfig = {
      version: 1,
      skills: skillsOverride,
    }

    const merger = new ConfigMergerImpl()
    const currentEntries = registry.listEntries()
    const mergedEntries = merger.applyConfig(currentEntries, config, registry)
    registry.replaceEntries(mergedEntries)
  }
}