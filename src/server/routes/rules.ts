/**
 * REST API 路由 — Rules 规则
 *
 * 提供当前加载的规则列表查询 REST API。
 * V2 功能可选：当 RulesLoader 不可用时返回 501 Not Implemented。
 *
 * @module server/routes/rules
 */

import { Router } from 'express'
import { writeFile, mkdir, readFile, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import type { RulesLoader } from '../../rules/loader.js'
import type { ParsedRule, RulesLoadResult } from '../../rules/types.js'
import { RULE_PRIORITY_LABELS } from '../../rules/types.js'
import { RuleConditionMatcher } from '../../rules/condition-matcher.js'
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

  // ─── PUT /api/rules/:filePath — 更新规则内容 ──────────────

  router.put('/{*filePath}', async (req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '工作目录未配置' })
        return
      }

      const paramValue = req.params.filePath
      const rawFilePath = Array.isArray(paramValue) ? paramValue.join('/') : String(paramValue ?? '')
      const { body, description, priority, enabled } = req.body as {
        body?: string
        description?: string
        priority?: number
        enabled?: boolean
      }

      if (!rawFilePath) {
        res.status(400).json({ error: 'filePath 为必填参数' })
        return
      }

      // 安全处理路径：防止路径遍历攻击
      const fullPath = path.resolve(workingDirectory, rawFilePath.replace(/^\//, ''))
      if (!fullPath.startsWith(path.resolve(workingDirectory))) {
        res.status(403).json({ error: '路径不允许访问工作目录之外的文件' })
        return
      }

      // 读取现有文件内容
      let existingContent: string
      try {
        existingContent = await readFile(fullPath, 'utf-8')
      } catch {
        res.status(404).json({ error: `规则文件不存在: ${rawFilePath}` })
        return
      }

      // 解析现有 frontmatter
      const fmMatch = existingContent.match(/^---\n([\s\S]*?)\n---/)
      const existingBody = fmMatch ? existingContent.slice(fmMatch[0].length).trim() : existingContent

      // 解析现有 frontmatter 字段
      let existingPriority = 2
      let existingDescription: string | undefined
      let existingEnabled: boolean | undefined

      if (fmMatch) {
        const fmText = fmMatch[1]!
        const priorityMatch = fmText.match(/^priority:\s*(\d+)/m)
        if (priorityMatch?.[1]) existingPriority = parseInt(priorityMatch[1], 10)
        const descMatch = fmText.match(/^description:\s*(.+)$/m)
        if (descMatch?.[1]) existingDescription = descMatch[1].trim()
        const enabledMatch = fmText.match(/^enabled:\s*(true|false)/m)
        if (enabledMatch?.[1]) existingEnabled = enabledMatch[1] === 'true'
      }

      // 合并更新字段
      const finalPriority = priority ?? existingPriority
      const finalDescription = description !== undefined ? description : existingDescription
      const finalEnabled = enabled !== undefined ? enabled : existingEnabled
      const finalBody = body ?? existingBody

      // 重建文件内容
      const frontmatterLines = [
        '---',
        `priority: ${finalPriority}`,
      ]
      if (finalDescription) {
        frontmatterLines.push(`description: ${finalDescription}`)
      }
      if (finalEnabled !== undefined) {
        frontmatterLines.push(`enabled: ${finalEnabled}`)
      }
      frontmatterLines.push('---')

      const content = `${frontmatterLines.join('\n')}\n\n${finalBody}`
      await writeFile(fullPath, content, 'utf-8')

      logger.info(`规则已更新: ${rawFilePath}`)
      res.json({ success: true, message: '规则已更新' })
    } catch (error) {
      logger.error('更新规则失败:', error)
      res.status(500).json({
        error: `更新规则失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── DELETE /api/rules/:filePath — 删除规则文件 ──────────────

  router.delete('/{*filePath}', async (req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '工作目录未配置' })
        return
      }

      const paramValue = req.params.filePath
      const rawFilePath = Array.isArray(paramValue) ? paramValue.join('/') : String(paramValue ?? '')

      if (!rawFilePath) {
        res.status(400).json({ error: 'filePath 为必填参数' })
        return
      }

      // 安全处理路径：防止路径遍历攻击
      const fullPath = path.resolve(workingDirectory, rawFilePath.replace(/^\//, ''))
      if (!fullPath.startsWith(path.resolve(workingDirectory))) {
        res.status(403).json({ error: '路径不允许访问工作目录之外的文件' })
        return
      }

      // 检查文件是否存在
      try {
        await readFile(fullPath, 'utf-8')
      } catch {
        res.status(404).json({ error: `规则文件不存在: ${rawFilePath}` })
        return
      }

      // 删除文件
      await unlink(fullPath)

      logger.info(`规则已删除: ${rawFilePath}`)
      res.json({ success: true, message: '规则已删除' })
    } catch (error) {
      logger.error('删除规则失败:', error)
      res.status(500).json({
        error: `删除规则失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/rules/verify/*filePath — 验证规则是否生效 ──────

  router.get('/verify/{*filePath}', async (req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '工作目录未配置' })
        return
      }

      const paramValue = req.params.filePath
      const rawFilePath = Array.isArray(paramValue) ? paramValue.join('/') : String(paramValue ?? '')

      if (!rawFilePath) {
        res.status(400).json({ error: 'filePath 为必填参数' })
        return
      }

      // 安全处理路径：防止路径遍历攻击
      const fullPath = path.resolve(workingDirectory, rawFilePath.replace(/^\//, ''))
      if (!fullPath.startsWith(path.resolve(workingDirectory))) {
        res.status(403).json({ error: '路径不允许访问工作目录之外的文件' })
        return
      }

      const errors: string[] = []
      let loaded = false
      let enabled = false
      let matched = false
      let bodyPreview = ''

      // 1. 读取规则文件内容
      let fileContent: string
      try {
        fileContent = await readFile(fullPath, 'utf-8')
      } catch {
        res.json({
          filePath: rawFilePath,
          loaded: false,
          enabled: false,
          matched: false,
          bodyPreview: '',
          errors: ['规则文件不存在或无法读取'],
        })
        return
      }

      // 提取正文预览（去掉 frontmatter 后的前 200 字符）
      const fmMatch = fileContent.match(/^---\n([\s\S]*?)\n---/)
      const bodyText = fmMatch ? fileContent.slice(fmMatch[0].length).trim() : fileContent.trim()
      bodyPreview = bodyText.substring(0, 200)

      // 2. 检查规则是否在 RulesLoader 中被正确加载
      if (!rulesLoader) {
        // RulesLoader 不可用时，直接解析文件做基本检查
        const isEnabled = fmMatch
          ? !/enabled:\s*false/m.test(fmMatch[1]!)
          : true

        res.json({
          filePath: rawFilePath,
          loaded: false,
          enabled: isEnabled,
          matched: isEnabled,
          bodyPreview,
          errors: ['RulesLoader 未启用，无法验证规则加载状态'],
        })
        return
      }

      // 通过 RulesLoader 加载规则并查找目标规则
      const result: RulesLoadResult = await rulesLoader.loadRules(workingDirectory)

      // 在已加载规则中查找
      const foundRule: ParsedRule | undefined = result.loadedRules.find(
        (rule: ParsedRule) => rule.filePath === fullPath || rule.filePath === rawFilePath
      )

      // 在跳过规则中查找
      const skippedRule = result.skippedRules.find(
        (skipped) => skipped.rule.filePath === fullPath || skipped.rule.filePath === rawFilePath
      )

      if (foundRule) {
        loaded = true
        enabled = foundRule.frontmatter.enabled !== false
        matched = true
        bodyPreview = foundRule.body.substring(0, 200)
      } else if (skippedRule) {
        // 规则被跳过，说明已被解析但未通过某项检查
        loaded = true
        enabled = skippedRule.rule.frontmatter?.enabled !== false
        matched = false

        // 使用条件匹配器检查条件匹配情况
        if (skippedRule.rule.filePath && skippedRule.rule.frontmatter) {
          const matcher = new RuleConditionMatcher()
          const partialRule: ParsedRule = {
            filePath: skippedRule.rule.filePath ?? fullPath,
            priority: skippedRule.rule.priority ?? 2,
            frontmatter: skippedRule.rule.frontmatter ?? {},
            body: '',
            size: 0,
            includes: [],
          }
          matched = matcher.match(partialRule, workingDirectory)
        }

        errors.push(skippedRule.reason)
      } else {
        // 规则未被加载器发现
        loaded = false
        enabled = fmMatch ? !/enabled:\s*false/m.test(fmMatch[1]!) : true
        matched = false
        errors.push('规则未被 RulesLoader 加载，可能不在规则扫描目录中')
      }

      logger.info(`规则验证完成: ${rawFilePath} - loaded=${loaded}, enabled=${enabled}, matched=${matched}`)

      res.json({
        filePath: rawFilePath,
        loaded,
        enabled,
        matched,
        bodyPreview,
        errors,
      })
    } catch (error) {
      logger.error('验证规则失败:', error)
      res.status(500).json({
        error: `验证规则失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── PUT /api/rules/toggle/*filePath — 切换规则启用/禁用 ──────

  router.put('/toggle/{*filePath}', async (req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '工作目录未配置' })
        return
      }

      const paramValue = req.params.filePath
      const rawFilePath = Array.isArray(paramValue) ? paramValue.join('/') : String(paramValue ?? '')

      if (!rawFilePath) {
        res.status(400).json({ error: 'filePath 为必填参数' })
        return
      }

      // 安全处理路径：防止路径遍历攻击
      const fullPath = path.resolve(workingDirectory, rawFilePath.replace(/^\//, ''))
      if (!fullPath.startsWith(path.resolve(workingDirectory))) {
        res.status(403).json({ error: '路径不允许访问工作目录之外的文件' })
        return
      }

      // 读取现有文件内容
      let existingContent: string
      try {
        existingContent = await readFile(fullPath, 'utf-8')
      } catch {
        res.status(404).json({ error: `规则文件不存在: ${rawFilePath}` })
        return
      }

      // 解析现有 frontmatter
      const fmMatch = existingContent.match(/^---\n([\s\S]*?)\n---/)
      const existingBody = fmMatch ? existingContent.slice(fmMatch[0].length).trim() : existingContent

      // 解析现有 frontmatter 字段
      let existingPriority = 2
      let existingDescription: string | undefined
      let currentEnabled = true

      if (fmMatch) {
        const fmText = fmMatch[1]!
        const priorityMatch = fmText.match(/^priority:\s*(\d+)/m)
        if (priorityMatch?.[1]) existingPriority = parseInt(priorityMatch[1], 10)
        const descMatch = fmText.match(/^description:\s*(.+)$/m)
        if (descMatch?.[1]) existingDescription = descMatch[1].trim()
        const enabledMatch = fmText.match(/^enabled:\s*(true|false)/m)
        if (enabledMatch?.[1]) currentEnabled = enabledMatch[1] === 'true'
      }

      // 切换 enabled 状态
      const newEnabled = !currentEnabled

      // 重建文件内容
      const frontmatterLines = [
        '---',
        `priority: ${existingPriority}`,
      ]
      if (existingDescription) {
        frontmatterLines.push(`description: ${existingDescription}`)
      }
      frontmatterLines.push(`enabled: ${newEnabled}`)
      frontmatterLines.push('---')

      const content = `${frontmatterLines.join('\n')}\n\n${existingBody}`
      await writeFile(fullPath, content, 'utf-8')

      logger.info(`规则 ${rawFilePath} 已${newEnabled ? '启用' : '禁用'}`)
      res.json({ success: true, enabled: newEnabled, message: `规则已${newEnabled ? '启用' : '禁用'}` })
    } catch (error) {
      logger.error('切换规则状态失败:', error)
      res.status(500).json({
        error: `切换规则状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}