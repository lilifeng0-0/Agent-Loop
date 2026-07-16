/**
 * REST API 路由 — Skill 参数查询/修改
 *
 * 提供指定 Skill 的可配置参数列表查询和更新端点。
 *
 * 端点：
 * - GET  /api/skills/:id/params        — 返回指定 Skill 的可配置参数列表
 * - GET  /api/skills/:id/params/schema — 返回指定 Skill 的参数 JSON Schema 定义
 * - PUT  /api/skills/:id/params        — 更新指定 Skill 的参数
 *
 * @module server/routes/skill-params
 */

import { Router } from 'express'
import type { SkillRegistryImpl } from '../../skills/skill-registry.js'
import type { SkillConfigField } from '../../skills/skill-manifest.js'
import { ConfigMergerImpl, type SkillRegistryConfig } from '../../skills/config-merger.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('SkillParamsRoute')

// ─── API 响应类型 ──────────────────────────────────────────

/**
 * Skill 参数定义
 *
 * 描述 Skill 在配置面板中暴露的可配置参数，
 * 包含参数类型、显示名、说明、默认值、当前值等信息。
 */
export interface SkillParamDef {
  /** 参数名 */
  name: string
  /** 参数类型 */
  type: 'string' | 'number' | 'boolean' | 'select' | 'json'
  /** 显示名 */
  label: string
  /** 说明 */
  description: string
  /** 默认值 */
  defaultValue: unknown
  /** 当前值 */
  currentValue: unknown
  /** 是否必填 */
  required: boolean
  /** select 类型的选项列表 */
  options?: Array<{ label: string; value: string }>
}

/** 参数列表响应 */
interface SkillParamsResponse {
  params: SkillParamDef[]
}

/** 参数更新请求 */
interface UpdateParamsRequest {
  params: Record<string, unknown>
}

/** 参数更新响应 */
interface UpdateParamsResponse {
  success: boolean
  message: string
}

// ─── 辅助函数 ──────────────────────────────────────────────

/**
 * 将 SkillConfigField 类型映射为 API 参数类型
 *
 * SkillConfigField.type 是前端控件类型（toggle/select/slider 等），
 * 需要转换为 API 层面的语义类型（boolean/select/number 等）。
 */
function mapFieldType(fieldType: SkillConfigField['type']): SkillParamDef['type'] {
  switch (fieldType) {
    case 'toggle':
      return 'boolean'
    case 'select':
      return 'select'
    case 'slider':
    case 'number':
      return 'number'
    case 'text':
    case 'textarea':
      return 'string'
    default:
      return 'string'
  }
}

/**
 * 将 SkillConfigField 转换为 SkillParamDef
 *
 * @param field - Skill 配置面板字段定义
 * @param currentValue - 当前配置值（可能来自 ConfigMerger 覆盖）
 */
function toSkillParamDef(field: SkillConfigField, currentValue: unknown): SkillParamDef {
  return {
    name: field.key,
    type: mapFieldType(field.type),
    label: field.label,
    description: field.description ?? '',
    defaultValue: field.defaultValue,
    currentValue: currentValue ?? field.defaultValue,
    required: false, // SkillConfigField 未定义 required，默认非必填
    options: field.options?.map(opt => ({
      label: String(opt.label),
      value: String(opt.value),
    })),
  }
}

// ─── 运行时参数值存储 ──────────────────────────────────────

/**
 * 运行时参数值存储
 *
 * 保存通过 API 更新的 Skill 参数值，
 * 在查询时与 SkillConfigField 的 defaultValue 合并生成 currentValue。
 * 后续迭代可持久化到 skill-registry.json。
 */
const runtimeParams: Record<string, Record<string, unknown>> = {}

/**
 * 获取指定 Skill 的运行时参数值
 */
function getRuntimeParams(skillId: string): Record<string, unknown> {
  return runtimeParams[skillId] ?? {}
}

/**
 * 设置指定 Skill 的运行时参数值
 */
function setRuntimeParams(skillId: string, params: Record<string, unknown>): void {
  runtimeParams[skillId] = {
    ...getRuntimeParams(skillId),
    ...params,
  }
}

// ─── 路由创建 ──────────────────────────────────────────────

/**
 * 创建 Skill 参数路由
 *
 * @param registry - SkillRegistryImpl 实例
 * @returns Express Router
 */
export function createSkillParamsRouter(registry: SkillRegistryImpl): Router {
  const router = Router()

  /**
   * GET /api/skills/:id/params
   * 返回指定 Skill 的可配置参数列表
   *
   * 从 SkillManifest 的 fields 字段获取参数定义，
   * 从运行时参数存储获取当前配置值。
   */
  router.get('/:id/params', (req, res) => {
    const { id } = req.params

    // 查找 Skill 条目
    const entry = registry.listEntries().get(id)
    if (!entry) {
      res.status(404).json({ error: `Skill "${id}" 未找到` })
      return
    }

    // 从 manifest.fields 获取参数定义
    const fields = entry.manifest.fields ?? []
    const currentOverrides = getRuntimeParams(id)

    // 转换为 API 响应格式
    const params: SkillParamDef[] = fields.map(field => {
      const currentValue = field.key in currentOverrides
        ? currentOverrides[field.key]
        : field.defaultValue
      return toSkillParamDef(field, currentValue)
    })

    const response: SkillParamsResponse = { params }
      res.json(response)
  })

  /**
   * GET /api/skills/:id/params/schema
   * 返回指定 Skill 的参数 JSON Schema 定义
   *
   * D-005 修复：前端 SkillParamEditor 需要此端点获取参数的 JSON Schema，
   * 用于动态渲染参数编辑表单。从 SkillManifest 的 fields 字段提取参数类型信息，
   * 构建为 JSON Schema 格式返回。
   *
   * 如果 Skill 没有 fields 定义，返回空数组。
   */
  router.get('/:id/params/schema', (req, res) => {
    const { id } = req.params

    // 查找 Skill 条目
    const entry = registry.listEntries().get(id)
    if (!entry) {
      res.status(404).json({ error: `Skill "${id}" 未找到` })
      return
    }

    // 从 manifest.fields 获取参数定义
    const fields = entry.manifest.fields ?? []

    // 将 SkillParamDef 列表转换为前端期望的格式
    // 前端 SkillParamDef 类型：{ key, label, type, defaultValue, description?, options?, min?, max?, step? }
    const schema = fields.map(field => {
      const currentOverrides = getRuntimeParams(id)
      const currentValue = field.key in currentOverrides
        ? currentOverrides[field.key]
        : field.defaultValue

      return {
        key: field.key,
        label: field.label,
        type: mapFieldType(field.type),
        defaultValue: field.defaultValue,
        description: field.description ?? undefined,
        options: field.options?.map(opt => ({
          label: String(opt.label),
          value: opt.value,
        })),
        // slider/number 类型的范围约束
        ...(field.min !== undefined ? { min: field.min } : {}),
        ...(field.max !== undefined ? { max: field.max } : {}),
        ...(field.step !== undefined ? { step: field.step } : {}),
        // 包含当前值，方便前端直接使用
        currentValue,
      }
    })

    res.json(schema)
  })

  /**
   * PUT /api/skills/:id/params
   * 更新指定 Skill 的参数
   *
   * 更新时写入运行时参数存储，
   * 并尝试通过 ConfigMerger 写入配置文件（后续迭代可扩展持久化）。
   */
  router.put('/:id/params', (req, res) => {
    const { id } = req.params
    const body = req.body as UpdateParamsRequest

    // 校验请求体
    if (!body.params || typeof body.params !== 'object') {
      res.status(400).json({
        success: false,
        message: '请求体必须包含 params 字段（对象类型）',
      })
      return
    }

    // 查找 Skill 条目
    const entry = registry.listEntries().get(id)
    if (!entry) {
      res.status(404).json({
        success: false,
        message: `Skill "${id}" 未找到`,
      })
      return
    }

    // 校验参数名是否在 fields 定义中
    const fields = entry.manifest.fields ?? []
    const validKeys = new Set(fields.map(f => f.key))
    const invalidKeys = Object.keys(body.params).filter(k => !validKeys.has(k))

    if (invalidKeys.length > 0) {
      res.status(400).json({
        success: false,
        message: `未知的参数名: ${invalidKeys.join(', ')}`,
      })
      return
    }

    // 写入运行时参数存储
    setRuntimeParams(id, body.params)

    // 尝试通过 ConfigMerger 更新配置（合并到 SkillEntry）
    try {
      applyParamsToRegistry(registry, id, body.params)
    } catch (error) {
      logger.warn(
        `应用参数到 Registry 失败: ${error instanceof Error ? error.message : String(error)}`,
      )
      // 参数已写入运行时存储，即使 Registry 合并失败也不阻断
    }

    const response: UpdateParamsResponse = {
      success: true,
      message: `Skill "${id}" 参数已更新`,
    }
    res.json(response)
  })

  return router
}

// ─── 内部辅助：应用参数到 Registry ──────────────────────────

/**
 * 将参数更新应用到 SkillRegistry
 *
 * 通过 ConfigMerger 的 applyConfig 机制将参数覆盖合并到 SkillEntry。
 * 由于 applyConfig 是不可变模式（返回新 Map），需要通过 replaceEntries 写回。
 */
function applyParamsToRegistry(
  registry: SkillRegistryImpl,
  skillId: string,
  params: Record<string, unknown>,
): void {
  // 获取当前 SkillEntry 的 fields 定义
  const currentEntry = registry.listEntries().get(skillId)
  if (!currentEntry) {
    logger.warn(`applyParamsToRegistry: Skill "${skillId}" 不在 Registry 中，跳过`)
    return
  }

  // 将参数值合并到现有 fields：更新匹配 key 的 defaultValue
  const currentFields = currentEntry.manifest.fields ?? []
  const updatedFields: SkillConfigField[] = currentFields.map(field => {
    if (field.key in params) {
      return { ...field, defaultValue: params[field.key] }
    }
    return field
  })

  // 如果参数中有不在 fields 定义中的 key，记录警告
  const fieldKeys = new Set(currentFields.map(f => f.key))
  for (const paramKey of Object.keys(params)) {
    if (!fieldKeys.has(paramKey)) {
      logger.warn(`applyParamsToRegistry: 参数 "${paramKey}" 不在 Skill "${skillId}" 的 fields 定义中，忽略`)
    }
  }

  // 构建 ConfigMerger 格式的配置覆盖，将更新后的 fields 传入
  const configOverride: SkillRegistryConfig = {
    version: 1,
    skills: {
      [skillId]: {
        fields: updatedFields,
      },
    },
  }

  // 使用 ConfigMerger 合并配置
  const merger = new ConfigMergerImpl()
  const currentEntries = registry.listEntries()
  const mergedEntries = merger.applyConfig(currentEntries, configOverride, registry)

  // 写回 Registry
  registry.replaceEntries(mergedEntries)
}