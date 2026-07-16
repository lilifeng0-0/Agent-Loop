/**
 * 项目画像路由
 *
 * 提供项目画像（Snapshot.md）的 CRUD API：
 * - GET    /api/profile       — 获取项目画像内容
 * - POST   /api/profile       — 保存项目画像内容
 * - DELETE /api/profile       — 删除项目画像文件
 * - GET    /api/profile/config — 获取画像更新配置
 * - POST   /api/profile/config — 更新画像更新配置
 * - GET    /api/profile/status — 获取画像状态（轮次、更新历史）
 * - POST   /api/profile/regenerate — 重新生成画像
 *
 * @module server/routes/project-profile
 */

import { Router } from 'express'
import { readFile, writeFile, unlink, stat, mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import { createLogger } from '../../utils/logger.js'
import { getConfig, type ProjectProfileConfig } from '../../config/loader.js'
import { ProjectProfileUpdater } from '../../context/project-profile-updater.js'
import type { LLMClient } from '../../engine/llm/types.js'

const logger = createLogger('ProfileRoute')

export interface ProfileRouterDeps {
  workingDirectory?: string
  /** LLM 客户端（可选，用于 regenerate 操作） */
  llmClient?: LLMClient
}

export function createProfileRouter(deps: ProfileRouterDeps): Router {
  const router = Router()
  const { workingDirectory } = deps

  function getProfilePath(): string | null {
    if (!workingDirectory) return null
    const config = getConfig()
    return path.join(workingDirectory, config.projectProfile.filename)
  }

  // ─── GET /api/profile — 获取项目画像内容 ──────────────
  router.get('/', async (_req, res) => {
    try {
      const profilePath = getProfilePath()
      if (!profilePath) {
        res.status(501).json({ error: '项目画像功能未启用：未设置工作目录' })
        return
      }

      try {
        const content = await readFile(profilePath, 'utf-8')
        const fileStat = await stat(profilePath)
        res.json({
          exists: true,
          content,
          filePath: profilePath,
          size: fileStat.size,
          lastModified: fileStat.mtime.toISOString(),
        })
      } catch {
        res.json({
          exists: false,
          content: null,
          filePath: profilePath,
          size: 0,
          lastModified: null,
        })
      }
    } catch (error) {
      logger.error('获取项目画像失败:', error)
      res.status(500).json({
        error: `获取项目画像失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/profile — 保存项目画像内容 ──────────────
  router.post('/', async (req, res) => {
    try {
      const profilePath = getProfilePath()
      if (!profilePath) {
        res.status(501).json({ error: '项目画像功能未启用：未设置工作目录' })
        return
      }

      const { content } = req.body as { content?: string }
      if (content === undefined) {
        res.status(400).json({ error: 'content 为必填字段' })
        return
      }

      const dir = path.dirname(profilePath)
      await mkdir(dir, { recursive: true })
      await writeFile(profilePath, content, 'utf-8')

      res.json({
        success: true,
        message: '项目画像已保存',
        filePath: profilePath,
        size: Buffer.byteLength(content, 'utf-8'),
      })
    } catch (error) {
      logger.error('保存项目画像失败:', error)
      res.status(500).json({
        error: `保存项目画像失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── DELETE /api/profile — 删除项目画像文件 ────────────
  router.delete('/', async (_req, res) => {
    try {
      const profilePath = getProfilePath()
      if (!profilePath) {
        res.status(501).json({ error: '项目画像功能未启用：未设置工作目录' })
        return
      }

      await unlink(profilePath)
      res.json({ success: true, message: '项目画像已删除' })
    } catch (error) {
      // 文件不存在也返回成功（幂等删除）
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        res.json({ success: true, message: '项目画像文件不存在，无需删除' })
        return
      }
      logger.error('删除项目画像失败:', error)
      res.status(500).json({
        error: `删除项目画像失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/profile/config — 获取画像更新配置 ──────
  router.get('/config', (_req, res) => {
    const config = getConfig()
    const profileConfig = config.projectProfile
    res.json({
      enabled: profileConfig.enabled,
      incrementalUpdateInterval: profileConfig.incrementalUpdateInterval,
      fullUpdateInterval: profileConfig.fullUpdateInterval,
      filename: profileConfig.filename,
      profileModel: profileConfig.profileModel,
      profileProvider: profileConfig.profileProvider,
    })
  })

  // ─── POST /api/profile/config — 更新画像更新配置 ──────
  router.post('/config', async (req, res) => {
    try {
      const updates = req.body as Partial<ProjectProfileConfig>
      // 配置更新需要修改 config.json 文件
      const configPath = path.resolve(workingDirectory ?? process.cwd(), 'config.json')
      let existingConfig: Record<string, unknown> = {}
      try {
        const raw = await readFile(configPath, 'utf-8')
        existingConfig = JSON.parse(raw) as Record<string, unknown>
      } catch {
        // 文件不存在，使用空对象
      }

      const currentProfile = (existingConfig.projectProfile as Record<string, unknown>) ?? {}
      existingConfig.projectProfile = { ...currentProfile, ...updates }

      await writeFile(configPath, JSON.stringify(existingConfig, null, 2), 'utf-8')

      res.json({
        success: true,
        message: '项目画像配置已更新（重启服务后生效）',
        config: existingConfig.projectProfile,
      })
    } catch (error) {
      logger.error('更新项目画像配置失败:', error)
      res.status(500).json({
        error: `更新配置失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── GET /api/profile/status — 获取画像状态 ──────────
  router.get('/status', async (_req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '项目画像功能未启用：未设置工作目录' })
        return
      }

      const profilePath = getProfilePath()
      const counterPath = path.join(workingDirectory, '.evo-forge', 'round-counter.json')
      const metaPath = path.join(workingDirectory, 'skills', 'dynamic-agent', 'meta.json')

      // 读取轮次计数器
      let roundCounter = { sessions: {}, lastIncrementalRound: 0, lastFullRound: 0 }
      try {
        const raw = await readFile(counterPath, 'utf-8')
        roundCounter = JSON.parse(raw) as typeof roundCounter
      } catch { /* 文件不存在 */ }

      // 读取 Dynamic Agent 元数据
      let dynamicMeta = null
      try {
        const raw = await readFile(metaPath, 'utf-8')
        dynamicMeta = JSON.parse(raw) as Record<string, unknown>
      } catch { /* 文件不存在 */ }

      // 检查画像文件
      let profileExists = false
      let profileSize = 0
      try {
        const fileStat = await stat(profilePath!)
        profileExists = fileStat.isFile()
        profileSize = fileStat.size
      } catch { /* 文件不存在 */ }

      res.json({
        profileExists,
        profileSize,
        profilePath,
        roundCounter: {
          totalRounds: Object.values(roundCounter.sessions as Record<string, number>).reduce((a, b) => a + b, 0),
          lastIncrementalRound: roundCounter.lastIncrementalRound,
          lastFullRound: roundCounter.lastFullRound,
        },
        dynamicAgents: dynamicMeta,
      })
    } catch (error) {
      logger.error('获取画像状态失败:', error)
      res.status(500).json({
        error: `获取画像状态失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  // ─── POST /api/profile/regenerate — 重新生成画像 ──────

  router.post('/regenerate', async (_req, res) => {
    try {
      if (!workingDirectory) {
        res.status(501).json({ error: '项目画像功能未启用：未设置工作目录' })
        return
      }

      const llmClient = deps.llmClient
      if (!llmClient) {
        res.status(503).json({ error: 'LLM 客户端不可用' })
        return
      }

      // 创建独立的更新器实例执行重新检索
      const updater = new ProjectProfileUpdater(workingDirectory, llmClient)
      const result = await updater.regenerate(llmClient)

      if (result.success) {
        res.json({ success: true, message: '项目画像已重新生成' })
      } else {
        res.status(500).json({ error: result.error ?? '重新生成失败' })
      }
    } catch (error) {
      logger.error('重新生成画像失败:', error)
      res.status(500).json({
        error: `重新生成画像失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}
