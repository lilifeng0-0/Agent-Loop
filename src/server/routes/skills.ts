/**
 * REST API 路由 — Skill 相关（V2 重构）
 *
 * 对接真实 SkillRegistry，返回包含 phase/subType/source 的完整 Skill 列表。
 * 替代原有的 mock 数据实现。
 *
 * API 端点：
 * - GET  /api/skills              — 返回所有 Skill 列表（支持 ?source= 过滤）
 * - GET  /api/skills/phases       — 返回阶段定义和 Skill 映射
 * - GET  /api/skills/:id          — 返回指定 Skill 详情
 * - PUT  /api/skills/:id/toggle   — 切换 Skill 启用/禁用状态
 * - POST /api/skills/install      — 从 URL 安装远程 Skill
 *
 * @module server/routes/skills
 */

import { Router } from 'express'
import { mkdir, rm, writeFile, readFile, stat, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import type { SkillRegistryImpl, SkillEntry } from '../../skills/skill-registry.js'
import { computeSubType } from '../../skills/skill-id-utils.js'
import { PHASE_DISPLAY_CONFIGS } from '../../skills/builtin-phase-map.js'
import type { AgentLoopPhase } from '../../skills/skill-manifest.js'
import { SkillScannerImpl } from '../../skills/skill-scanner.js'
import { MarkdownStrategySkill } from '../../skills/markdown-strategy-skill.js'
import { ScriptSkill } from '../../skills/script-skill.js'
import { createLogger } from '../../utils/logger.js'
import { buildGitHubCandidateUrls } from '../../tools/skill-install.js'

const logger = createLogger('SkillsRoute')

// ─── API 响应类型 ──────────────────────────────────────────

/** Skill 列表项响应 */
export interface SkillListItemResponse {
  /** Skill ID */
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
  /** Skill 来源 */
  source: 'builtin' | 'user' | 'mcp'
  /** Agent Loop 阶段 */
  phase: AgentLoopPhase
  /** 阶段内排序位置 */
  orderInPhase: number
  /** 后端计算的 subType（camelCase 格式） */
  subType: string
  /** 是否被禁用 */
  disabled: boolean
  /** 图标标识 */
  icon?: string
  /** MCP 服务器名称（仅 source='mcp' 时有值） */
  mcpServerName?: string
}

/** Skill 详情响应 */
export interface SkillDetailResponse extends SkillListItemResponse {
  /** 配置面板字段定义 */
  fields?: import('../../skills/skill-manifest.js').SkillConfigField[]
}

/** 阶段定义响应 */
export interface PhaseDefinitionResponse {
  /** 阶段标识 */
  phase: AgentLoopPhase
  /** 阶段显示名称 */
  label: string
  /** 阶段颜色 */
  color: string
  /** 该阶段下的 Skill 列表 */
  skills: Array<{
    /** Skill ID */
    id: string
    /** 前端显示名称 */
    label: string
    /** subType */
    subType: string
    /** Skill 来源 */
    source: 'builtin' | 'user' | 'mcp'
  }>
}

/** Skill 安装请求体 */
export interface SkillInstallRequest {
  /** 远程 Skill 的 URL（http/https） */
  url: string
  /** 可选的 Skill 名称（覆盖从 URL 推断的名称） */
  name?: string
}

/** Skill 安装成功响应 */
export interface SkillInstallSuccessResponse {
  /** 是否成功 */
  success: true
  /** 安装后的 Skill ID */
  skillId: string
  /** 安装结果消息 */
  message: string
}

/** Skill 安装失败响应 */
export interface SkillInstallErrorResponse {
  /** 是否成功 */
  success: false
  /** 错误消息 */
  error: string
  /** 详细信息 */
  detail?: string
}

// ─── 辅助函数 ──────────────────────────────────────────────

/**
 * 将 SkillEntry 转换为 API 列表项响应
 */
function toSkillListItem(entry: SkillEntry): SkillListItemResponse {
  return {
    id: entry.manifest.id,
    version: entry.manifest.version,
    type: entry.manifest.type,
    label: entry.manifest.label,
    description: entry.manifest.description,
    category: entry.manifest.category,
    source: entry.source,
    phase: entry.manifest.phase ?? 'postprocess',
    orderInPhase: entry.manifest.orderInPhase ?? 0,
    subType: computeSubType(entry.manifest.id),
    disabled: entry.disabled,
    icon: entry.manifest.icon,
    mcpServerName: entry.mcpServerName,
  }
}

// ─── 多文件读取辅助函数 ──────────────────────────────────────

/** Skill 文件项 */
interface SkillFileItem {
  /** 相对于 skill 目录的路径 */
  path: string
  /** 文件内容 */
  content: string
  /** 是否为主文件（SKILL.md） */
  isMain: boolean
}

/**
 * 递归读取目录下的 Skill 文件
 *
 * 对于脚本类型（script），读取 .md/.py/.yaml/.yml/.json/.txt 文件；
 * 对于其他类型，仅读取 .md 文件。
 *
 * @param dir - 要读取的目录绝对路径
 * @param basePath - 相对于 skill 根目录的路径前缀（用于递归拼接）
 * @param skillType - Skill 类型（prompt/rules/script），决定允许的文件扩展名
 * @returns 文件项列表
 */
async function readSkillFiles(dir: string, basePath: string = '', skillType?: string): Promise<SkillFileItem[]> {
  const results: SkillFileItem[] = []
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return results
  }

  // 根据技能类型确定允许的文件扩展名
  const allowedExtensions = skillType === 'script'
    ? ['.md', '.py', '.yaml', '.yml', '.json', '.txt']
    : ['.md']

  for (const entry of entries) {
    const fullPath = path.join(dir, entry)
    const relativePath = basePath ? `${basePath}/${entry}` : entry
    let fileStat: Awaited<ReturnType<typeof stat>>
    try {
      fileStat = await stat(fullPath)
    } catch {
      continue
    }

    if (fileStat.isDirectory()) {
      // 递归读取子目录
      const subResults = await readSkillFiles(fullPath, relativePath, skillType)
      results.push(...subResults)
    } else if (allowedExtensions.some(ext => entry.endsWith(ext))) {
      const content = await readFile(fullPath, 'utf-8')
      results.push({
        path: relativePath,
        content,
        isMain: relativePath === 'SKILL.md',
      })
    }
  }

  return results
}

// ─── 安装辅助函数 ──────────────────────────────────────────

/** 远程文件下载大小限制（1 MB） */
const MAX_DOWNLOAD_SIZE = 1 * 1024 * 1024

/** 网络请求超时时间（15 秒） */
const FETCH_TIMEOUT_MS = 15_000

/**
 * 从 URL 推断 Skill 名称
 *
 * 支持以下 URL 格式：
 * - https://github.com/user/skill-repo → skill-repo
 * - https://raw.githubusercontent.com/user/skill-repo/main/SKILL.md → skill-repo
 * - https://example.com/path/to/SKILL.md → path 的上一级目录名
 * - https://example.com/my-skill/SKILL.md → my-skill
 *
 * @param url - 远程 URL
 * @returns 推断的 Skill 名称（kebab-case）
 */
function inferSkillNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url)

    // GitHub 仓库 URL：https://github.com/user/skill-repo
    if (parsed.hostname === 'github.com') {
      const parts = parsed.pathname.split('/').filter(Boolean)
      // /user/repo → repo
      if (parts.length >= 2) return parts[1]!
      if (parts.length === 1) return parts[0]!
    }

    // GitHub raw URL：https://raw.githubusercontent.com/user/skill-repo/main/SKILL.md
    if (parsed.hostname === 'raw.githubusercontent.com') {
      const parts = parsed.pathname.split('/').filter(Boolean)
      // /user/repo/branch/file → repo
      if (parts.length >= 2) return parts[1]!
    }

    // 通用 URL：取路径中 SKILL.md 的上一级目录
    const pathParts = parsed.pathname.split('/').filter(Boolean)
    const lastPart = pathParts[pathParts.length - 1]
    if (lastPart?.toLowerCase() === 'skill.md' && pathParts.length >= 2) {
      return pathParts[pathParts.length - 2]!
    }

    // 兜底：取路径最后一段（去掉扩展名）
    if (pathParts.length > 0) {
      const last = pathParts[pathParts.length - 1]!
      return last.replace(/\.[^.]+$/, '')
    }

    return parsed.hostname.replace(/\./g, '-')
  } catch {
    return 'downloaded-skill'
  }
}

/**
 * 解析安装 URL，返回实际要下载的 SKILL.md URL
 *
 * 处理逻辑：
 * 1. 如果 URL 直接指向 SKILL.md 文件（路径以 /SKILL.md 结尾），直接使用
 * 2. 如果 URL 是 GitHub 仓库，使用 buildGitHubCandidateUrls 生成候选链接（含 master 分支回退）
 * 3. 其他 URL 尝试在路径后追加 /SKILL.md
 *
 * @param url - 用户提供的 URL
 * @returns 实际下载 URL 列表（按优先级排序，第一个成功即可）
 */
function resolveSkillUrls(url: string): string[] {
  const urls: string[] = []

  // 1. 直接使用原始 URL（如果已经是 SKILL.md 链接）
  if (url.endsWith('/SKILL.md') || url.endsWith('/skill.md')) {
    urls.push(url)
    return urls
  }

  // 2. 如果是 GitHub 仓库，使用 buildGitHubCandidateUrls 生成候选链接
  if (url.startsWith('https://github.com/')) {
    try {
      const parsed = new URL(url)
      const parts = parsed.pathname.split('/').filter(Boolean)
      if (parts.length >= 2) {
        const owner = parts[0]!
        const repo = parts[1]!
        // 检查是否指定了分支：/user/repo/tree/branch
        const hasBranch = parts.length >= 4 && parts[2] === 'tree'
        const branch = hasBranch ? parts[3] : undefined
        const filePath = hasBranch ? parts.slice(4).join('/') || undefined : parts.slice(2).join('/') || undefined
        // 用户指定分支时只尝试该分支，否则默认回退 main + master
        const branches = branch ? [branch] : ['main', 'master']
        const candidateUrls = buildGitHubCandidateUrls(owner, repo, filePath, branches)
        urls.push(...candidateUrls)
      }
    } catch {
      // URL 解析失败，忽略
    }
    return urls
  }

  // 3. 其他 URL：尝试追加 /SKILL.md
  const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url
  urls.push(`${baseUrl}/SKILL.md`)

  return urls
}

/**
 * 从远程 URL 下载 SKILL.md 内容
 *
 * 包含安全限制：
 * - 文件大小不超过 MAX_DOWNLOAD_SIZE
 * - 网络超时 FETCH_TIMEOUT_MS
 * - 只接受 text/* 和 application/octet-stream 内容类型
 *
 * @param url - 远程文件 URL
 * @returns 文件内容字符串
 * @throws 网络错误、超时、文件过大等异常
 */
async function downloadSkillFile(url: string): Promise<string> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'Accept': 'text/plain, text/markdown, application/octet-stream',
      },
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`)
    }

    // 检查内容长度
    const contentLength = response.headers.get('content-length')
    if (contentLength && parseInt(contentLength, 10) > MAX_DOWNLOAD_SIZE) {
      throw new Error(`文件过大（${contentLength} 字节），限制 ${MAX_DOWNLOAD_SIZE} 字节`)
    }

    const text = await response.text()

    // 二次检查实际内容大小
    if (text.length > MAX_DOWNLOAD_SIZE) {
      throw new Error(`文件过大（${text.length} 字节），限制 ${MAX_DOWNLOAD_SIZE} 字节`)
    }

    // 基本内容检查：SKILL.md 应该是 markdown 文本
    if (text.length === 0) {
      throw new Error('下载的文件内容为空')
    }

    return text
  } catch (err) {
    // 处理 AbortController 超时
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`请求超时（${FETCH_TIMEOUT_MS}ms）`)
    }
    // 处理 Node.js fetch 网络错误（TypeError: fetch failed）
    // 根因：DNS 解析失败、连接超时、网络不可达等场景下 Node.js 的 fetch 会抛出 TypeError，
    // 如果不在此处捕获并转换为 Error，异常可能穿透路由的 try-catch 导致进程崩溃
    if (err instanceof TypeError) {
      const cause = (err as TypeError & { cause?: Error }).cause
      throw new Error(`网络请求失败: ${cause?.message ?? err.message}`)
    }
    // 处理其他错误
    if (err instanceof Error) {
      throw new Error(`下载失败: ${err.message}`)
    }
    throw new Error(`下载失败: ${String(err)}`)
  } finally {
    clearTimeout(timeoutId)
  }
}

// ─── 路由创建 ──────────────────────────────────────────────

/**
 * 创建 Skill 路由（对接真实 SkillRegistry）
 *
 * @param registry - SkillRegistryImpl 实例
 * @returns Express Router
 */
export function createSkillsRouter(registry: SkillRegistryImpl, userSettingsService?: import('../services/user-settings.js').UserSettingsService): Router {
  const router = Router()

  /**
   * POST /api/skills/install
   * 从 URL 安装远程 Skill
   *
   * 请求体：
   * - url: 远程 Skill 的 URL（http/https）
   * - name: 可选的 Skill 名称（覆盖从 URL 推断的名称）
   *
   * 安装流程：
   * 1. 验证 URL 格式
   * 2. 解析 URL 获取实际下载地址
   * 3. 下载 SKILL.md 内容
   * 4. 保存到 user-skills/<skill-name>/SKILL.md
   * 5. 扫描并注册到 SkillRegistry
   */
  router.post('/install', async (req, res) => {
    try {
      const { url, name } = req.body as SkillInstallRequest

      // ─── 1. 验证 URL 格式 ────────────────────────────
      if (!url || typeof url !== 'string') {
        res.status(400).json({
          success: false,
          error: '缺少 url 参数',
        } satisfies SkillInstallErrorResponse)
        return
      }

      // 验证 URL 格式：必须是 http/https
      let parsedUrl: URL
      try {
        parsedUrl = new URL(url)
      } catch {
        res.status(400).json({
          success: false,
          error: 'URL 格式无效',
          detail: `"${url}" 不是合法的 URL`,
        } satisfies SkillInstallErrorResponse)
        return
      }

      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        res.status(400).json({
          success: false,
          error: 'URL 格式无效',
          detail: '仅支持 http/https 协议',
        } satisfies SkillInstallErrorResponse)
        return
      }

      // ─── 2. 确定 Skill 名称 ──────────────────────────
      const skillName = name || inferSkillNameFromUrl(url)

      // 基本校验名称格式（kebab-case）
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(skillName)) {
        res.status(400).json({
          success: false,
          error: 'Skill 名称格式不合法',
          detail: `名称 "${skillName}" 不符合 kebab-case 格式（小写字母/数字开头，允许连字符，最长 64 字符）`,
        } satisfies SkillInstallErrorResponse)
        return
      }

      // ─── 3. 检查 Skill 是否已存在 ────────────────────
      const existingEntry = registry.listEntries().get(skillName)
      if (existingEntry) {
        res.status(409).json({
          success: false,
          error: `Skill "${skillName}" 已存在`,
          detail: `来源: ${existingEntry.source}，请先删除再安装`,
        } satisfies SkillInstallErrorResponse)
        return
      }

      // ─── 4. 下载远程 SKILL.md ────────────────────────
      const candidateUrls = resolveSkillUrls(url)
      let skillContent: string | null = null
      let downloadError: string | null = null

      for (const candidateUrl of candidateUrls) {
        try {
          skillContent = await downloadSkillFile(candidateUrl)
          break
        } catch (err) {
          logger.warn('操作失败', { error: err instanceof Error ? err.message : String(err) })
          const msg = err instanceof Error ? err.message : String(err)
          downloadError = msg
          // 继续尝试下一个候选 URL
        }
      }

      if (!skillContent) {
        res.status(502).json({
          success: false,
          error: '远程文件获取失败',
          detail: downloadError ?? '所有候选 URL 均无法访问',
        } satisfies SkillInstallErrorResponse)
        return
      }

      // ─── 5. 保存到 user-skills/<skill-name>/SKILL.md ──
      const baseDir = process.cwd()
      const userSkillsDir = path.join(baseDir, 'user-skills')
      const skillDir = path.join(userSkillsDir, skillName)
      const skillFilePath = path.join(skillDir, 'SKILL.md')

      // 创建目录
      await mkdir(skillDir, { recursive: true })

      // 写入 SKILL.md
      await writeFile(skillFilePath, skillContent, 'utf-8')

      // ─── 6. 扫描并注册到 SkillRegistry ───────────────
      const scanner = new SkillScannerImpl()
      const scanned = await scanner.scanSingleUserSkill(skillDir, baseDir)

      if (!scanned) {
        // 扫描失败，删除已写入的文件
        try {

          await rm(skillDir, { recursive: true, force: true })
        } catch {
          // 清理失败不影响错误返回
        }

        res.status(500).json({
          success: false,
          error: 'Skill 安装后扫描失败',
          detail: '下载的 SKILL.md 解析失败，请检查文件内容格式',
        } satisfies SkillInstallErrorResponse)
        return
      }

      // 创建 StrategySkill 实例并注册
      let skill: import('../../types/skill.js').StrategySkill
      if (scanned.manifest.type === 'script') {
        const scriptRelPath = scanned.manifest.script
        if (!scriptRelPath) {
          res.status(400).json({
            success: false,
            error: '脚本 Skill 缺少 script 字段',
          })
          return
        }
        const scriptAbsPath = path.resolve(scanned.dirPath, scriptRelPath)
        skill = new ScriptSkill({
          id: scanned.manifest.id,
          description: scanned.manifest.description,
          scriptPath: scriptAbsPath,
          runtime: scanned.manifest.runtime,
          timeout: scanned.manifest.timeout,
        })
      } else {
        skill = new MarkdownStrategySkill({
          id: scanned.manifest.id,
          description: scanned.manifest.description,
          strategiesDir: scanned.strategiesDirPath ?? scanned.manifest.strategiesDir ?? '',
          type: scanned.manifest.type,
          sectionOrder: scanned.manifest.sectionOrder,
          boundaryMarker: scanned.manifest.boundaryMarker,
        })

        // 加载策略文件（如果有 strategies 目录）
        if (scanned.strategiesDirPath) {
          try {
            await (skill as MarkdownStrategySkill).loadStrategies(scanned.dirPath)
          } catch (err) {
            logger.warn(`Skill "${scanned.manifest.id}" 策略加载失败: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }

      const entry: SkillEntry = {
        skill,
        manifest: scanned.manifest,
        source: 'user',
        disabled: false,
      }

      const result = registry.register(entry)

      if (!result.success) {
        // 注册失败（冲突等），删除已写入的文件
        try {

          await rm(skillDir, { recursive: true, force: true })
        } catch {
          // 清理失败不影响错误返回
        }

        res.status(409).json({
          success: false,
          error: result.message ?? 'Skill 注册失败',
          detail: result.reason,
        } satisfies SkillInstallErrorResponse)
        return
      }

      logger.info(`Skill "${scanned.manifest.id}" 安装成功 (${result.action})`)

      res.json({
        success: true,
        skillId: scanned.manifest.id,
        message: 'Skill 安装成功',
      } satisfies SkillInstallSuccessResponse)
    } catch (error) {
      logger.error('POST /install 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        success: false,
        error: 'Skill 安装失败',
        detail: error instanceof Error ? error.message : String(error),
      } satisfies SkillInstallErrorResponse)
    }
  })

  /**
   * POST /api/skills/upload
   * 本地上传 Skill（前端上传 SKILL.md 内容）
   *
   * 请求体：
   * - id: Skill ID（kebab-case）
   * - label: 显示名称
   * - description: 功能描述
   * - content: SKILL.md 文件内容
   *
   * 流程：
   * 1. 验证必填字段
   * 2. 检查 Skill 是否已存在
   * 3. 保存到 user-skills/<id>/SKILL.md
   * 4. 扫描并注册到 SkillRegistry
   */
  router.post('/upload', async (req, res) => {
    try {
      const { id, label, description, content } = req.body as {
        id?: string
        label?: string
        description?: string
        content?: string
      }

      // ─── 1. 验证必填字段 ────────────────────────────
      if (!id || typeof id !== 'string') {
        res.status(400).json({ success: false, error: '缺少 id 参数' })
        return
      }

      if (!content || typeof content !== 'string') {
        res.status(400).json({ success: false, error: '缺少 content 参数' })
        return
      }

      // 基本校验 ID 格式（kebab-case）
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
        res.status(400).json({
          success: false,
          error: 'Skill ID 格式不合法',
          detail: `ID "${id}" 不符合 kebab-case 格式（小写字母/数字开头，允许连字符，最长 64 字符）`,
        })
        return
      }

      // ─── 2. 检查 Skill 是否已存在 ────────────────────
      const existingEntry = registry.listEntries().get(id)
      if (existingEntry) {
        res.status(409).json({
          success: false,
          error: `Skill "${id}" 已存在`,
          detail: `来源: ${existingEntry.source}，请先删除再上传`,
        })
        return
      }

      // ─── 3. 保存到 user-skills/<id>/SKILL.md ────────
      const baseDir = process.cwd()
      const userSkillsDir = path.join(baseDir, 'user-skills')
      const skillDir = path.join(userSkillsDir, id)
      const skillFilePath = path.join(skillDir, 'SKILL.md')

      // 创建目录
      await mkdir(skillDir, { recursive: true })

      // 写入 SKILL.md
      await writeFile(skillFilePath, content, 'utf-8')

      // ─── 4. 扫描并注册到 SkillRegistry ───────────────
      const scanner = new SkillScannerImpl()
      const scanned = await scanner.scanSingleUserSkill(skillDir, baseDir)

      if (!scanned) {
        // 扫描失败，删除已写入的文件
        try {
          await rm(skillDir, { recursive: true, force: true })
        } catch {
          // 清理失败不影响错误返回
        }

        res.status(500).json({
          success: false,
          error: 'Skill 上传后扫描失败',
          detail: 'SKILL.md 解析失败，请检查文件内容格式',
        })
        return
      }

      // 创建 StrategySkill 实例并注册
      let skill: import('../../types/skill.js').StrategySkill
      if (scanned.manifest.type === 'script') {
        const scriptRelPath = scanned.manifest.script
        if (!scriptRelPath) {
          res.status(400).json({
            success: false,
            error: '脚本 Skill 缺少 script 字段',
          })
          return
        }
        const scriptAbsPath = path.resolve(scanned.dirPath, scriptRelPath)
        skill = new ScriptSkill({
          id: scanned.manifest.id,
          description: scanned.manifest.description,
          scriptPath: scriptAbsPath,
          runtime: scanned.manifest.runtime,
          timeout: scanned.manifest.timeout,
        })
      } else {
        skill = new MarkdownStrategySkill({
          id: scanned.manifest.id,
          description: scanned.manifest.description,
          strategiesDir: scanned.strategiesDirPath ?? scanned.manifest.strategiesDir ?? '',
          type: scanned.manifest.type,
          sectionOrder: scanned.manifest.sectionOrder,
          boundaryMarker: scanned.manifest.boundaryMarker,
        })

        // 加载策略文件（如果有 strategies 目录）
        if (scanned.strategiesDirPath) {
          try {
            await (skill as MarkdownStrategySkill).loadStrategies(scanned.dirPath)
          } catch (err) {
            logger.warn(`Skill "${scanned.manifest.id}" 策略加载失败: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }

      const entry: SkillEntry = {
        skill,
        manifest: scanned.manifest,
        source: 'user',
        disabled: false,
      }

      const result = registry.register(entry)

      if (!result.success) {
        // 注册失败，删除已写入的文件
        try {
          await rm(skillDir, { recursive: true, force: true })
        } catch {
          // 清理失败不影响错误返回
        }

        res.status(409).json({
          success: false,
          error: result.message ?? 'Skill 注册失败',
          detail: result.reason,
        })
        return
      }

      logger.info(`Skill "${scanned.manifest.id}" 上传成功 (${result.action})`)

      res.json({
        success: true,
        skillId: scanned.manifest.id,
        message: 'Skill 上传成功',
      })
    } catch (error) {
      logger.error('POST /upload 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        success: false,
        error: 'Skill 上传失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * GET /api/skills
   * 列出所有 Skill（含 phase/subType/source）
   *
   * 查询参数：
   * - source: 按来源过滤（builtin/user/mcp）
   */
  router.get('/', (req, res) => {
    try {
      const source = req.query.source as string | undefined
      // 使用 listEntries() 返回所有 Skill（含禁用的），前端根据 disabled 字段自行过滤
      // 这样设置页面可以展示禁用状态的 Skill 并允许重新启用
      let entries = Array.from(registry.listEntries().values())

      // 按来源过滤
      if (source) {
        entries = entries.filter(e => e.source === source)
      }

      const items = entries.map(entry => toSkillListItem(entry))
      res.json(items)
    } catch (error) {
      logger.error('GET / 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '获取 Skill 列表失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * GET /api/skills/phases
   * 返回阶段定义和 Skill 映射
   */
  router.get('/phases', (_req, res) => {
    try {
      const entries = registry.listAvailable()

      const phases: PhaseDefinitionResponse[] = PHASE_DISPLAY_CONFIGS.map(config => ({
        phase: config.phase,
        label: config.label,
        color: config.color,
        skills: entries
          .filter(e => (e.manifest.phase ?? 'postprocess') === config.phase)
          .sort((a, b) => (a.manifest.orderInPhase ?? 0) - (b.manifest.orderInPhase ?? 0))
          .map(e => ({
            id: e.manifest.id,
            label: e.manifest.label,
            subType: computeSubType(e.manifest.id),
            source: e.source,
          })),
      }))

      res.json(phases)
    } catch (error) {
      logger.error('GET /phases 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '获取阶段定义失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * GET /api/skills/:id/content
   * 获取指定 Skill 目录下的文件内容
   *
   * 脚本类型读取 .md/.py/.yaml/.yml/.json/.txt 文件，
   * 其他类型仅读取 .md 文件。
   *
   * 返回格式：
   * {
   *   type: 'prompt' | 'rules' | 'script',
   *   source: 'file' | 'generated',
   *   files: [{ path, content, isMain }]
   * }
   */
  router.get('/:id/content', async (req, res) => {
    try {
      const { id } = req.params
      const entry = registry.listEntries().get(id)

      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      const baseDir = process.cwd()
      const skillDir = entry.source === 'user'
        ? path.join(baseDir, 'user-skills', id)
        : path.join(baseDir, 'skills', id)

      // 读取所有 Skill 文件（根据类型过滤扩展名）
      const allFiles = await readSkillFiles(skillDir, '', entry.manifest.type)

      if (allFiles.length === 0) {
        // 没有找到任何文件，返回基本信息
        res.json({
          type: entry.manifest.type,
          files: [{
            path: 'SKILL.md',
            content: `# ${entry.manifest.label || id}\n\n${entry.manifest.description || ''}`,
            isMain: true,
          }],
          source: 'generated',
        })
        return
      }

      // 确保 SKILL.md 排在最前面，其余按路径排序
      allFiles.sort((a, b) => {
        if (a.isMain) return -1
        if (b.isMain) return 1
        return a.path.localeCompare(b.path)
      })

      res.json({
        type: entry.manifest.type,
        files: allFiles,
        source: 'file',
      })
    } catch (error) {
      logger.error('GET /:id/content 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '获取 Skill 内容失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * PUT /api/skills/:id/toggle
   * 切换 Skill 的启用/禁用状态
   *
   * 请求体：
   * - enabled: true=启用, false=禁用（布尔值）
   *
   * 响应格式：
   * { success: true, id: string, enabled: boolean, message: string }
   */
  router.put('/:id/toggle', async (req, res) => {
    try {
      const { id } = req.params
      const { enabled } = req.body as { enabled?: unknown }

      // 验证 enabled 必须为布尔值
      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled 必须为布尔值（true 或 false）' })
        return
      }

      // 检查 Skill 是否存在
      const entry = registry.listEntries().get(id)
      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      // 执行启用或禁用操作
      if (enabled) {
        registry.enable(id)
      } else {
        registry.disable(id)
      }

      // 持久化 disabled 状态到 user-settings.json
      if (userSettingsService) {
        try {
          const settings = userSettingsService.getSettings()
          let disabledIds = [...settings.skills.disabledIds]
          if (enabled) {
            // 启用：从 disabledIds 中移除
            disabledIds = disabledIds.filter(sid => sid !== id)
          } else {
            // 禁用：添加到 disabledIds（去重）
            if (!disabledIds.includes(id)) {
              disabledIds.push(id)
            }
          }
          userSettingsService.updateSection('skills', { disabledIds })
        } catch (persistErr) {
          logger.warn('持久化 Skill 禁用状态失败:', persistErr instanceof Error ? persistErr.message : String(persistErr))
        }
      }

      const actionLabel = enabled ? '已启用' : '已禁用'
      res.json({
        success: true,
        id,
        enabled,
        message: `Skill "${id}" ${actionLabel}`,
      })
    } catch (error) {
      logger.error('PUT /:id/toggle 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '切换 Skill 状态失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * PUT /api/skills/:id/content
   * 保存指定 Skill 的单个文件内容
   *
   * 请求体：
   * - filePath: 相对于 skill 目录的文件路径
   * - content: 文件内容
   */
  router.put('/:id/content', async (req, res) => {
    try {
      const { id } = req.params
      const { filePath, content } = req.body as { filePath: string; content: string }

      if (!filePath || typeof content !== 'string') {
        res.status(400).json({ error: '缺少 filePath 或 content 参数' })
        return
      }

      // 安全检查：防止路径遍历攻击
      if (filePath.includes('..') || path.isAbsolute(filePath)) {
        res.status(400).json({ error: '非法文件路径' })
        return
      }

      const entry = registry.listEntries().get(id)
      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      const baseDir = process.cwd()
      const skillDir = entry.source === 'user'
        ? path.join(baseDir, 'user-skills', id)
        : path.join(baseDir, 'skills', id)

      const fullPath = path.join(skillDir, filePath)

      // 确保目标路径在 skillDir 内（防止路径遍历）
      const resolvedSkillDir = path.resolve(skillDir)
      const resolvedFullPath = path.resolve(fullPath)
      if (!resolvedFullPath.startsWith(resolvedSkillDir + path.sep) && resolvedFullPath !== resolvedSkillDir) {
        res.status(400).json({ error: '非法文件路径' })
        return
      }

      // 确保目录存在
      await mkdir(path.dirname(fullPath), { recursive: true })

      // 写入文件
      await writeFile(fullPath, content, 'utf-8')

      res.json({ success: true, message: `文件 "${filePath}" 保存成功` })
    } catch (error) {
      logger.error('PUT /:id/content 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '保存 Skill 内容失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * DELETE /api/skills/:id
   * 删除指定用户 Skill
   */
  router.delete('/:id', async (req, res) => {
    try {
      const { id } = req.params
      const entry = registry.listEntries().get(id)

      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      if (entry.source !== 'user') {
        res.status(403).json({ error: '不允许删除内置 Skill' })
        return
      }

      const baseDir = process.cwd()
      const skillDir = path.join(baseDir, 'user-skills', id)

      try {
        await rm(skillDir, { recursive: true, force: true })
      } catch {
        // 目录可能不存在
      }

      registry.unregister(id)

      res.json({ success: true, message: `Skill "${id}" 已删除` })
    } catch (error) {
      logger.error('DELETE /:id 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '删除 Skill 失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * GET /api/skills/:id/versions
   * 获取 Skill 版本历史
   */
  router.get('/:id/versions', async (req, res) => {
    try {
      const { id } = req.params
      const entry = registry.listEntries().get(id)

      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      const baseDir = process.cwd()
      const skillDir = entry.source === 'user'
        ? path.join(baseDir, 'user-skills', id)
        : path.join(baseDir, 'skills', id)

      const versionsDir = path.join(skillDir, '.versions')
      let versions: Array<{ version: number; timestamp: string; description?: string }> = []

      try {
        const entries = await readdir(versionsDir)
        const versionFiles = entries.filter(f => f.endsWith('.md')).sort()
        versions = await Promise.all(versionFiles.map(async (f, i) => {
          const filePath = path.join(versionsDir, f)
          let timestamp: string
          try {
            const fileStat = await stat(filePath)
            timestamp = fileStat.mtime.toISOString()
          } catch {
            timestamp = new Date().toISOString()
          }
          return {
            version: i + 1,
            timestamp,
            description: `Version ${i + 1} (${timestamp.split('T')[0]})`,
          }
        }))
      } catch {
        // .versions 目录不存在
      }

      res.json({ versions, currentVersion: entry.manifest.version ?? 1 })
    } catch (error) {
      logger.error('GET /:id/versions 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '获取版本历史失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * POST /api/skills/:id/restore
   * 恢复 Skill 到指定版本
   */
  router.post('/:id/restore', async (req, res) => {
    try {
      const { id } = req.params
      const { version } = req.body as { version?: number }

      if (!version || version < 1) {
        res.status(400).json({ error: 'version 必须为正整数' })
        return
      }

      const entry = registry.listEntries().get(id)
      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      const baseDir = process.cwd()
      const skillDir = entry.source === 'user'
        ? path.join(baseDir, 'user-skills', id)
        : path.join(baseDir, 'skills', id)

      const versionsDir = path.join(skillDir, '.versions')
      const versionFiles = (await readdir(versionsDir).catch(() => [])).filter(_f => _f.endsWith('.md')).sort()
      const targetFile = versionFiles[version - 1]

      if (!targetFile) {
        res.status(404).json({ error: `版本 ${version} 不存在` })
        return
      }

      const versionContent = await readFile(path.join(versionsDir, targetFile), 'utf-8')
      const skillMdPath = path.join(skillDir, 'SKILL.md')
      await writeFile(skillMdPath, versionContent, 'utf-8')

      res.json({ success: true, message: `Skill "${id}" 已恢复到版本 ${version}` })
    } catch (error) {
      logger.error('POST /:id/restore 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '恢复版本失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  /**
   * GET /api/skills/:id
   * 获取指定 Skill 详情
   */
  router.get('/:id', (req, res) => {
    try {
      const { id } = req.params
      const entry = registry.listEntries().get(id)

      if (!entry) {
        res.status(404).json({ error: `Skill "${id}" 未找到` })
        return
      }

      const detail: SkillDetailResponse = {
        ...toSkillListItem(entry),
        fields: entry.manifest.fields,
      }

      res.json(detail)
    } catch (error) {
      logger.error('GET /:id 处理失败:', error instanceof Error ? error.message : String(error))
      res.status(500).json({
        error: '获取 Skill 详情失败',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  })

  return router
}
