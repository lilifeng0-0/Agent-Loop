import { Router } from 'express'
import { writeFile, mkdir } from 'node:fs/promises'
import * as path from 'node:path'

import { DesignMdLoader } from '../../context/design-md-loader.js'
import { DevelopMdLoader } from '../../context/develop-md-loader.js'
import { ClaudeMdLoader } from '../../context/claude-md-loader.js'
import { ProjectProfileLoader } from '../../context/project-profile-loader.js'
import type { ContextFileContent } from '../../context/types.js'
import { createLogger } from '../../utils/logger.js'
import { PATHS } from '../../config/index.js'
import type { UserSettingsService } from '../services/user-settings.js'
import { validatePathInput, isBlockedExtension } from '../middleware/input-validator.js'

const logger = createLogger('ContextRoute')

export interface ContextRouterDeps {
  workingDirectory?: string
  userSettingsService?: UserSettingsService
}

interface ContextFileStatus {
  type: string
  exists: boolean
  filePath: string | null
  scope: 'global' | 'project'
  size: number
  truncated: boolean
  body: string | null
  frontmatter: Record<string, unknown> | undefined
}

interface ContextGroupStatus {
  type: string
  files: ContextFileStatus[]
}

interface ContextStatusResponse {
  groups: ContextGroupStatus[]
  duration: number
}

export function createContextRouter(deps: ContextRouterDeps): Router {
  const router = Router()
  const { workingDirectory, userSettingsService } = deps
  const claudeMdLoader = new ClaudeMdLoader()
  const designMdLoader = new DesignMdLoader()
  const developMdLoader = new DevelopMdLoader()
  const snapshotLoader = new ProjectProfileLoader()

  router.get('/', async (_req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: 'Context 功能未启用：未设置工作目录' })
        return
      }

      const startTime = Date.now()


      const claudeMdFiles = await claudeMdLoader.load(workingDirectory)
      const designMdFiles = await designMdLoader.load(workingDirectory)
      const developMdFiles = await developMdLoader.load(workingDirectory)
      const snapshotMdFile = await snapshotLoader.load(workingDirectory)
      const snapshotMdFiles = snapshotMdFile ? [snapshotMdFile] : []

      const groups: ContextGroupStatus[] = [
        {
          type: 'CLAUDE.md',
          files: buildFileStatuses(claudeMdFiles, 'CLAUDE.md'),
        },
        {
          type: 'DESIGN.md',
          files: buildFileStatuses(designMdFiles, 'DESIGN.md'),
        },
        {
          type: 'DEVELOP.md',
          files: buildFileStatuses(developMdFiles, 'DEVELOP.md'),
        },
        {
          type: 'Snapshot.md',
          files: buildFileStatuses(snapshotMdFiles, 'Snapshot.md'),
        },
      ]

      const response: ContextStatusResponse = {
        groups,
        duration: Date.now() - startTime,
      }

      res.json(response)
    } catch (error) {
      logger.error('获取上下文状态失败:', error)
      res.status(500).json({
        error: `获取上下文状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/context — 保存上下文文件内容 ──────────────

  router.post('/', async (req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: 'Context 功能未启用：未设置工作目录' })
        return
      }

      const { filePath, content } = req.body as { filePath?: string; content?: string }

      if (!filePath || content === undefined) {
        res.status(400).json({ error: 'filePath 和 content 为必填字段' })
        return
      }

      // P0 修复：使用统一的路径校验函数，拒绝绝对路径和路径遍历
      // 不再允许 path.isAbsolute() 直接使用绝对路径
      const validation = validatePathInput(filePath, workingDirectory)
      if (!validation.valid) {
        res.status(400).json({ error: validation.error })
        return
      }

      const fullPath = validation.resolvedPath!

      // 文件类型限制：阻止写入敏感文件
      if (isBlockedExtension(fullPath)) {
        logger.warn(`阻止写入敏感文件: ${fullPath}`)
        res.status(403).json({ error: '不允许写入此类型的文件' })
        return
      }

      const dir = path.dirname(fullPath)
      await mkdir(dir, { recursive: true })
      await writeFile(fullPath, content, 'utf-8')

      res.json({ success: true, message: `文件已保存: ${filePath}` })
    } catch (error) {
      logger.error('保存上下文文件失败:', error)
      res.status(500).json({
        error: `保存上下文文件失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/context/toggle — 切换上下文文件启用状态 ──────

  router.post('/toggle', async (req, res) => {
    try {
      const { type, enabled, scope } = req.body as { type?: string; enabled?: boolean; scope?: 'global' | 'project' }

      if (!type) {
        res.status(400).json({ error: 'type 为必填字段' })
        return
      }

      if (enabled === undefined) {
        res.status(400).json({ error: 'enabled 为必填字段' })
        return
      }

      // 将 type 映射到 RulesScopeSettings 的对应字段
      const typeToSettingKey: Record<string, string> = {
        'CLAUDE.md': 'includeClaudeMd',
        'DESIGN.md': 'includeDesignMd',
        'DEVELOP.md': 'includeDevelopMd',
        'Snapshot.md': 'includeSnapshotMd',
      }

      const settingKey = typeToSettingKey[type]
      if (!settingKey) {
        res.status(400).json({ error: `不支持的上下文类型: ${type}` })
        return
      }

      // 调用 UserSettingsService 更新设置（支持 scope 分离）
      if (userSettingsService) {
        if (scope === 'global' || scope === 'project') {
          // 更新指定 scope
          userSettingsService.updateSection(`rules.${scope}`, { [settingKey]: enabled })
        } else {
          // 未指定 scope 时，同时更新两个 scope（向后兼容）
          userSettingsService.updateSection('rules.global', { [settingKey]: enabled })
          userSettingsService.updateSection('rules.project', { [settingKey]: enabled })
        }
      }

      res.json({ success: true, message: `${type} 已${enabled ? '启用' : '禁用'}` })
    } catch (error) {
      logger.error('切换上下文文件状态失败:', error)
      res.status(500).json({
        error: `切换上下文文件状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}

function buildFileStatuses(
  files: ContextFileContent[],
  type: string,

): ContextFileStatus[] {
  if (files.length === 0) {
    // Snapshot.md 不存在全局级（仅项目根目录）
    if (type === 'Snapshot.md') {
      return [
        { type, exists: false, filePath: null, scope: 'project', size: 0, truncated: false, body: null, frontmatter: undefined },
      ]
    }
    return [
      { type, exists: false, filePath: null, scope: 'global', size: 0, truncated: false, body: null, frontmatter: undefined },
      { type, exists: false, filePath: null, scope: 'project', size: 0, truncated: false, body: null, frontmatter: undefined },
    ]
  }

  return files.map((file) => {
    const isGlobal = file.filePath.startsWith(PATHS.CLAUDE_DIR)
    return {
      type: file.type,
      exists: true,
      filePath: file.filePath,
      scope: isGlobal ? 'global' as const : 'project' as const,
      size: file.size,
      truncated: file.truncated,
      body: file.body,
      frontmatter: file.frontmatter,
    }
  })
}
