/**
 * REST API 路由 — Rules 规则
 *
 * 提供当前加载的规则列表查询 REST API。
 * V2 功能可选：当 RulesLoader 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/rules
 */

import { Router } from 'express'
import { writeFile, mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import type { RulesLoader } from '../../rules/loader.js'
import type { ParsedRule, RulesLoadResult } from '../../rules/types.js'
import { RULE_PRIORITY_LABELS } from '../../rules/types.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('RulesRoute')

/** Rules 路由依赖项 */
export interface RulesRouterDeps {
  /** Rules 加载器实例（可选，不可用时返回 501） */
  rulesLoader?: RulesLoader
  /** 工作目录 */
  workingDirectory?: string
}

/** 规则列表项（API 响应格式） */
interface RuleListItem {
  /** 规则文件路径 */
  filePath: string
  /** 优先级数值 */
  priority: number
  /** 优先级标签 */
  priorityLabel: string
  /** 规则描述 */
  description: string | undefined
  /** 是否启用 */
  enabled: boolean
  /** 文件大小（字节） */
  size: number
  /** @include 引用的文件路径列表 */
  includes: string[]
}

/** Rules 列表响应格式 */
interface RulesListResponse {
  /** 已加载的规则列表 */
  rules: RuleListItem[]
  /** 跳过的规则及原因 */
  skippedRules: Array<{
    filePath: string | undefined
    priority: number | undefined
    reason: string
  }>
  /** 加载耗时（毫秒） */
  duration: number
  /** 规则总大小（字节） */
  totalSize: number
  /** 合并后的规则文本长度 */
  mergedTextLength: number
}

/** 创建 Rules 路由 */
export function createRulesRouter(deps: RulesRouterDeps): Router {
  const router = Router()
  const { rulesLoader, workingDirectory } = deps

  // ─── GET /api/rules — 获取当前加载的规则列表 ──────────────

  router.get('/', async (_req, res) => {
    try {
      if (!rulesLoader) {
        res.status(501).json({ error: 'Rules 功能未启用' })
        return
      }

      // 加载规则
      const result: RulesLoadResult = await rulesLoader.loadRules(workingDirectory)

      // 转换为 API 响应格式
      const rules: RuleListItem[] = result.loadedRules.map((rule: ParsedRule) => ({
        filePath: rule.filePath,
        priority: rule.priority,
        priorityLabel: RULE_PRIORITY_LABELS[rule.priority],
        description: rule.frontmatter.description,
        enabled: rule.frontmatter.enabled !== false,
        size: rule.size,
        includes: rule.includes,
      }))

      const skippedRules = result.skippedRules.map(skipped => ({
        filePath: skipped.rule.filePath,
        priority: skipped.rule.priority,
        reason: skipped.reason,
      }))

      const response: RulesListResponse = {
        rules,
        skippedRules,
        duration: result.duration,
        totalSize: result.totalSize,
        mergedTextLength: result.mergedText.length,
      }

      res.json(response)
    } catch (error) {
      logger.error('获取规则列表失败:', error)
      res.status(500).json({
        error: `获取规则列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/rules — 创建规则 ──────────────────

  router.post('/', async (req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '工作目录未配置' })
        return
      }

      const { filePath, body, description, priority, enabled } = req.body as {
        filePath?: string
        body?: string
        description?: string
        priority?: number
        enabled?: boolean
      }

      if (!filePath || !body) {
        res.status(400).json({ error: 'filePath 和 body 为必填字段' })
        return
      }

      const fullPath = path.resolve(workingDirectory, filePath.replace(/^\//, ''))
      const dir = path.dirname(fullPath)
      await mkdir(dir, { recursive: true })

      const frontmatter = [
        '---',
        `priority: ${priority ?? 2}`,
        description ? `description: ${description}` : '',
        enabled !== undefined ? `enabled: ${enabled}` : '',
        '---',
      ].filter(Boolean).join('\n')

      const content = `${frontmatter}\n\n${body}`
      await writeFile(fullPath, content, 'utf-8')

      res.json({ success: true, message: `规则已保存到 ${filePath}` })
    } catch (error) {
      logger.error('创建规则失败:', error)
      res.status(500).json({
        error: `创建规则失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}