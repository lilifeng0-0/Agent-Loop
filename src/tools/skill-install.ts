/**
 * SkillInstallTool — 技能安装工具
 *
 * 让 LLM 可以在对话中为用户安装新技能。
 * 技能只能安装到 user-skills/ 目录下，不会修改内置技能。
 *
 * 安装流程：
 * 1. 校验技能名称（kebab-case，非 system- 前缀）
 * 2. 检查技能是否已存在
 * 3. 写入 SKILL.md 到 user-skills/<name>/ 目录
 * 4. 扫描并注册到 SkillRegistryImpl
 *
 * 安全设计：
 * - concurrentSafe = false（写文件操作）
 * - 只能写入 user-skills/ 目录
 * - 不允许覆盖内置技能（除非 override 已配置）
 * - 路径安全校验：消除 .. 路径遍历
 *
 * @module tools/skill-install
 */

import * as path from 'node:path'
import { mkdir, writeFile, stat } from 'node:fs/promises'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types'
import type { SkillRegistryImpl } from '../skills/skill-registry'
import { SkillScannerImpl } from '../skills/skill-scanner'
import { MarkdownStrategySkill } from '../skills/markdown-strategy-skill'
import { ScriptSkill } from '../skills/script-skill'
import { isValidSkillId } from '../skills/skill-id-utils'
import { SYSTEM_RESERVED_PREFIX } from '../types/skill'
import { isUrlAllowed } from '../utils/ssrf-protection'
import { createLogger } from '../utils/logger'

async function fetchSkillContent(url: string): Promise<string> {
  const headers = {
    'User-Agent': 'skill-canvas/1.0',
    'Accept': 'text/markdown, text/plain, application/json',
  }

  const ssrfResult = await isUrlAllowed(url)
  if (!ssrfResult.allowed) {
    throw new Error(`SSRF 防护：${ssrfResult.reason}`)
  }

  let targetUrl = url

  // URL 转换：GitHub/Gist 地址转换为 raw 地址
  // 注意：SSRF 检查只针对用户输入的原始 URL，转换后的 targetUrl 不重新检查
  // 这是安全的，因为转换逻辑硬编码指向已知安全的域名（raw.githubusercontent.com, gist.githubusercontent.com）
  // 如果后续添加新的转换规则，必须确保目标域名是安全的，或添加额外的 SSRF 检查
  if (url.startsWith('https://github.com/')) {
    const match = url.match(/^https:\/\/github\.com\/([^\/]+)\/([^\/]+)(?:\/tree\/([^\/]+))?(?:\/(.+))?$/)
    if (match) {
      const [, owner, repo, branch, filePath] = match
      const defaultBranch = branch || 'main'
      let contentPath = filePath || 'SKILL.md'

      if (!contentPath.endsWith('.md')) {
        contentPath = `${contentPath}/SKILL.md`
      }

      targetUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${contentPath}`
    }
  } else if (url.startsWith('https://gist.github.com/')) {
    const match = url.match(/^https:\/\/gist\.github\.com\/([^\/]+)\/([^\/]+)(?:\/raw)?$/)
    if (match) {
      const [, owner, id] = match
      targetUrl = `https://gist.githubusercontent.com/${owner}/${id}/raw`
    }
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 30000)

  try {
    const response = await fetch(targetUrl, { headers, signal: controller.signal })

    if (!response.ok) {
      throw new Error(`HTTP 请求失败: ${response.status} ${response.statusText}`)
    }

    const content = await response.text()

    if (!content || content.trim().length === 0) {
      throw new Error('获取的 SKILL.md 内容为空')
    }

    return content
  } finally {
    clearTimeout(timeoutId)
  }
}

function extractSkillNameFromUrl(url: string): string | null {
  const githubMatch = url.match(/^https:\/\/github\.com\/[^\/]+\/([^\/]+)/)
  if (githubMatch) {
    return githubMatch[1].toLowerCase().replace(/_/g, '-')
  }

  const gistMatch = url.match(/^https:\/\/gist\.github\.com\/[^\/]+\/([^\/]+)/)
  if (gistMatch) {
    return `gist-${gistMatch[1]}`
  }

  try {
    const parsedUrl = new URL(url)
    const pathParts = parsedUrl.pathname.split('/').filter(p => p)
    if (pathParts.length > 0) {
      return pathParts[pathParts.length - 1].toLowerCase().replace(/_/g, '-').replace(/\.[^.]+$/, '')
    }
  } catch {
    // URL 解析失败
  }

  return null
}

const logger = createLogger('SkillInstallTool')

/** SKILL.md 内容最大长度（100KB） */
const MAX_CONTENT_LENGTH = 100 * 1024

export class SkillInstallTool implements ToolExecutor {
  name = 'skill_install'
  description =
    '安装一个新技能到用户技能目录。支持两种安装方式：' +
    '1. 提供技能名称和 SKILL.md 的完整内容；' +
    '2. 提供 URL（支持 GitHub 仓库、GitHub Gist、或直接指向 SKILL.md 文件的链接）。' +
    '技能只能安装到 user-skills/ 目录，不会修改内置技能。' +
    '安装后技能立即可用，无需重启。'
  concurrentSafe = false
  inputSchema = {
    type: 'object' as const,
    properties: {
      name: {
        type: 'string',
        description: '技能名称，必须为 kebab-case 格式（小写字母、数字、连字符），如 my-custom-skill。使用 URL 安装时可省略，系统会自动从 URL 提取名称。',
      },
      content: {
        type: 'string',
        description: 'SKILL.md 文件的完整内容，包含 YAML front matter（--- 包裹）和 Markdown 正文。与 url 参数二选一。',
      },
      url: {
        type: 'string',
        description: '技能的 URL 地址，支持：GitHub 仓库（如 https://github.com/owner/repo）、GitHub Gist（如 https://gist.github.com/owner/id）、或直接指向 SKILL.md 的链接。与 content 参数二选一。',
      },
    },
    required: [],
  }

  private skillRegistry: SkillRegistryImpl

  constructor(skillRegistry: SkillRegistryImpl) {
    this.skillRegistry = skillRegistry
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const name = input.name as string | undefined
    const content = input.content as string | undefined
    const url = input.url as string | undefined

    if (!url && !content) {
      return { success: false, output: '必须提供 url 或 content 参数', isError: true, duration: Date.now() - startTime }
    }

    if (url && content) {
      return { success: false, output: 'url 和 content 参数不能同时提供，请选择其中一种安装方式', isError: true, duration: Date.now() - startTime }
    }

    let trimmedName = name?.trim() || ''
    let skillContent = content?.trim() || ''

    if (url) {
      const trimmedUrl = url.trim()
      if (!trimmedUrl.startsWith('http://') && !trimmedUrl.startsWith('https://')) {
        return { success: false, output: 'URL 必须以 http:// 或 https:// 开头', isError: true, duration: Date.now() - startTime }
      }

      if (!trimmedName) {
        trimmedName = extractSkillNameFromUrl(trimmedUrl) || ''
      }

      if (!trimmedName) {
        return { success: false, output: '无法从 URL 自动提取技能名称，请手动指定 name 参数', isError: true, duration: Date.now() - startTime }
      }

      try {
        logger.info(`从 URL 下载技能内容: ${trimmedUrl}`)
        skillContent = await fetchSkillContent(trimmedUrl)
        logger.info(`技能内容下载成功，长度: ${skillContent.length} 字节`)
      } catch (error) {
        return {
          success: false,
          output: `从 URL 获取技能内容失败: ${error instanceof Error ? error.message : String(error)}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
    }

    if (!trimmedName || trimmedName.length === 0) {
      return { success: false, output: '缺少技能名称（name 参数）', isError: true, duration: Date.now() - startTime }
    }

    if (!skillContent || skillContent.length === 0) {
      return { success: false, output: '缺少 SKILL.md 内容（content 参数）', isError: true, duration: Date.now() - startTime }
    }

    if (!isValidSkillId(trimmedName)) {
      return {
        success: false,
        output: `技能名称 "${trimmedName}" 格式不合法。必须为 kebab-case 格式：小写字母或数字开头，只允许小写字母、数字和连字符，最长 64 字符。`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (trimmedName.startsWith(SYSTEM_RESERVED_PREFIX)) {
      return {
        success: false,
        output: `技能名称不允许使用 "${SYSTEM_RESERVED_PREFIX}" 前缀，这是系统保留前缀。`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (skillContent.length > MAX_CONTENT_LENGTH) {
      return {
        success: false,
        output: `SKILL.md 内容过长（${skillContent.length} 字节），最大允许 ${MAX_CONTENT_LENGTH} 字节。`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    const userSkillsDir = path.resolve(context.workingDirectory, 'user-skills')
    const skillDir = path.resolve(userSkillsDir, trimmedName)
    const skillFilePath = path.resolve(skillDir, 'SKILL.md')

    const relativePath = path.relative(userSkillsDir, skillDir)
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      return { success: false, output: '路径安全校验失败：技能目录不在 user-skills/ 范围内', isError: true, duration: Date.now() - startTime }
    }

    try {
      const existingStat = await stat(skillFilePath).catch(() => null)
      if (existingStat) {
        return {
          success: false,
          output: `技能 "${trimmedName}" 已存在于 user-skills/${trimmedName}/SKILL.md。如需更新，请先删除旧技能或使用编辑工具修改。`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
    } catch {
      // stat 失败说明文件不存在，继续安装
    }

    try {
      await mkdir(skillDir, { recursive: true })
      await writeFile(skillFilePath, skillContent, 'utf-8')
      logger.info(`SKILL.md 已写入: ${skillFilePath}`)
    } catch (error) {
      return {
        success: false,
        output: `写入 SKILL.md 失败: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      const scanner = new SkillScannerImpl()
      const scanned = await scanner.scanSingleUserSkill(skillDir, context.workingDirectory)

      if (!scanned) {
        return {
          success: false,
          output: `技能文件已写入，但扫描解析失败。请检查 SKILL.md 格式是否正确（需要包含 YAML front matter 或有效的 Markdown 标题）。文件位置: user-skills/${trimmedName}/SKILL.md`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      const skill = await createSkillFromScanned(scanned)

      const entry = {
        skill,
        manifest: scanned.manifest,
        source: 'user' as const,
        disabled: false,
      }

      const result = this.skillRegistry.register(entry)

      if (!result.success) {
        const reason = result.reason === 'conflict'
          ? `与内置技能 "${trimmedName}" 冲突。如需覆盖，请在 skill-registry.json 中配置 override: true。`
          : result.message ?? '未知原因'
        return {
          success: false,
          output: `技能注册失败: ${reason}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      const action = result.action === 'override' ? '覆盖注册' : '注册'
      logger.info(`用户技能 "${trimmedName}" ${action}成功`)

      return {
        success: true,
        output: `技能 "${trimmedName}" 安装成功！\n` +
          `- 位置: user-skills/${trimmedName}/SKILL.md\n` +
          `- 类型: ${scanned.manifest.type}\n` +
          `- 描述: ${scanned.manifest.description}\n` +
          `- 注册: ${action}\n` +
          `技能已立即可用，可通过 skill 工具加载。`,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      return {
        success: false,
        output: `技能扫描/注册失败: ${error instanceof Error ? error.message : String(error)}。文件已保存到 user-skills/${trimmedName}/SKILL.md，重启后可能生效。`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }
}

async function createSkillFromScanned(scanned: import('../skills/skill-scanner').ScannedSkill): Promise<import('../types/skill').StrategySkill> {
  if (scanned.manifest.type === 'script') {
    const scriptRelPath = scanned.manifest.script
    if (!scriptRelPath) {
      throw new Error(`脚本 Skill "${scanned.manifest.id}" 缺少 script 字段`)
    }
    const scriptAbsPath = path.resolve(scanned.dirPath, scriptRelPath)
    return new ScriptSkill({
      id: scanned.manifest.id,
      description: scanned.manifest.description,
      scriptPath: scriptAbsPath,
      runtime: scanned.manifest.runtime,
      timeout: scanned.manifest.timeout,
    })
  }

  const skill = new MarkdownStrategySkill({
    id: scanned.manifest.id,
    description: scanned.manifest.description,
    strategiesDir: scanned.strategiesDirPath ?? scanned.manifest.strategiesDir ?? '',
    type: scanned.manifest.type,
    sectionOrder: scanned.manifest.sectionOrder,
    boundaryMarker: scanned.manifest.boundaryMarker,
  })

  if (scanned.strategiesDirPath) {
    try {
      await skill.loadStrategies(scanned.dirPath)
    } catch (err) {
      logger.warn(`Skill "${scanned.manifest.id}" 策略加载失败: ${(err as Error).message}`)
    }
  }

  return skill
}