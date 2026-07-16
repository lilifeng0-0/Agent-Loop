/**
 * SkillReader — 从 SKILL.md 读取和解析 Skill
 *
 * 负责从磁盘读取 SKILL.md 文件并解析为结构化数据。
 * 支持读取子资源文件。
 *
 * @module storage/skill-reader
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SkillId } from '../types/skill.js'
import { validateFilePath } from '../tools/path-validator.js'
import { createLogger } from '../utils/logger.js'
import { CONTEXT_TRAVERSAL_THRESHOLDS } from '../config/thresholds.js'

const logger = createLogger('SkillReader')

/** SKILL.md 解析结果 */
export interface ParsedSkill {
  /** Skill ID */
  id: SkillId
  /** 版本号 */
  version: number
  /** 描述 */
  description: string
  /** 子资源路径列表 */
  subResources: string[]
  /** 参数映射 */
  params: Record<string, unknown>
  /** 策略内容（原始 markdown） */
  strategyContent: string
  /** 原始 markdown 内容 */
  rawContent: string
}

/** Skill 内容校验结果 */
export interface SkillValidationResult {
  /** 内容是否有效（无致命错误） */
  valid: boolean
  /** 警告列表（非致命问题，内容仍可使用） */
  warnings: string[]
  /** 错误列表（致命问题，内容不应使用） */
  errors: string[]
}

/** 子资源解析结果 */
export interface ParsedSubResource {
  /** 资源路径 */
  path: string
  /** 资源内容 */
  content: string
}

/**
 * Skill 读取器
 *
 * 从 skills/ 目录读取 SKILL.md 文件并解析为结构化数据。
 * 支持读取子资源文件（如 strategies/xxx.md）。
 */
export class SkillReader {
  /** skills/ 目录的绝对路径 */
  private skillsDir: string

  /**
   * @param skillsDir - skills/ 目录的路径
   */
  constructor(skillsDir: string) {
    this.skillsDir = skillsDir
  }

  /**
   * 读取并解析 SKILL.md
   *
   * 从 skills/{skillId}/SKILL.md 读取文件内容，
   * 解析为结构化的 ParsedSkill 对象。
   * 读取后自动进行内容校验，格式严重错误时抛出异常。
   *
   * P2-15 修复：解析失败时返回最小 Skill 对象而非抛出异常
   * P2-17 修复：直接读取文件内容后解析，不做 stat+read 两步操作
   *
   * @param skillDir - Skill 目录名（即 Skill ID）
   * @returns 解析后的 Skill 数据
   * @throws 如果文件不存在
   */
  async read(skillDir: string): Promise<ParsedSkill> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    // P2-17 修复：直接读取文件内容，不做 stat+read 两步操作
    // 原因：stat 和 read 之间存在 TOCTOU 时间窗口，文件可能被修改
    let rawContent: string
    try {
      rawContent = await fs.promises.readFile(skillMdPath, 'utf-8')
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      throw new Error(`无法读取文件 "${skillMdPath}"：${err.message}`)
    }

    // 内容校验
    const validation = this.validateSkillContent(rawContent, skillDir)

    // 输出警告
    for (const warning of validation.warnings) {
      logger.warn(`校验警告 (${skillDir}): ${warning}`)
    }

    // 致命错误时抛出异常
    if (!validation.valid) {
      const errorDetail = validation.errors.join('; ')
      throw new Error(`Skill "${skillDir}" 内容校验失败：${errorDetail}`)
    }

    // P2-15 修复：解析失败时返回最小 Skill 对象而非抛出异常
    try {
      return this.parseSkillMarkdown(rawContent, skillDir)
    } catch (error) {
      logger.error(
        `P2-15: Skill "${skillDir}" 解析异常，返回最小 Skill 对象: ${error instanceof Error ? error.message : String(error)}`
      )
      return {
        id: skillDir as SkillId,
        version: 1,
        description: `（解析失败的 Skill: ${error instanceof Error ? error.message : String(error)}）`,
        subResources: [],
        params: {},
        strategyContent: '',
        rawContent,
      }
    }
  }

  /**
   * 同步读取并解析 SKILL.md
   *
   * 读取后自动进行内容校验，格式严重错误时抛出异常。
   *
   * P2-15 修复：解析失败时返回最小 Skill 对象
   * P2-17 修复：直接读取文件内容，不做 stat+read 两步操作
   *
   * @param skillDir - Skill 目录名
   * @returns 解析后的 Skill 数据
   */
  readSync(skillDir: string): ParsedSkill {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    // P2-17 修复：直接读取文件内容
    let rawContent: string
    try {
      rawContent = fs.readFileSync(skillMdPath, 'utf-8')
    } catch (error) {
      throw new Error(`无法读取文件 "${skillMdPath}"：${error instanceof Error ? error.message : String(error)}`)
    }

    // 内容校验
    const validation = this.validateSkillContent(rawContent, skillDir)

    // 输出警告
    for (const warning of validation.warnings) {
      logger.warn(`校验警告 (${skillDir}): ${warning}`)
    }

    // 致命错误时抛出异常
    if (!validation.valid) {
      const errorDetail = validation.errors.join('; ')
      throw new Error(`Skill "${skillDir}" 内容校验失败：${errorDetail}`)
    }

    // P2-15 修复：解析失败时返回最小 Skill 对象
    try {
      return this.parseSkillMarkdown(rawContent, skillDir)
    } catch (error) {
      logger.error(
        `P2-15: Skill "${skillDir}" 同步解析异常，返回最小 Skill 对象: ${error instanceof Error ? error.message : String(error)}`
      )
      return {
        id: skillDir as SkillId,
        version: 1,
        description: `（解析失败的 Skill: ${error instanceof Error ? error.message : String(error)}）`,
        subResources: [],
        params: {},
        strategyContent: '',
        rawContent,
      }
    }
  }

  /**
   * 读取子资源文件
   *
   * 从 skills/{skillId}/{resourcePath} 读取子资源文件。
   * 包含路径校验，防止路径穿越攻击。
   *
   * @param skillDir - Skill 目录名
   * @param resourcePath - 子资源相对路径（如 strategies/budget.md）
   * @returns 子资源内容
   * @throws 如果路径校验失败（路径穿越到 skills 目录外）
   */
  async readSubResource(skillDir: string, resourcePath: string): Promise<ParsedSubResource> {
    const fullPath = path.join(this.skillsDir, skillDir, resourcePath)

    // 路径安全校验：确保解析后的路径在 skills 目录内
    const validation = validateFilePath(fullPath, this.skillsDir)
    if (!validation.valid) {
      throw new Error(`安全错误：子资源路径校验失败 — ${validation.error}`)
    }

    const content = await this.readFile(fullPath)

    return {
      path: resourcePath,
      content,
    }
  }

  /**
   * 同步读取子资源文件
   *
   * 包含路径校验，防止路径穿越攻击。
   */
  readSubResourceSync(skillDir: string, resourcePath: string): ParsedSubResource {
    const fullPath = path.join(this.skillsDir, skillDir, resourcePath)

    // 路径安全校验：确保解析后的路径在 skills 目录内
    const validation = validateFilePath(fullPath, this.skillsDir)
    if (!validation.valid) {
      throw new Error(`安全错误：子资源路径校验失败 — ${validation.error}`)
    }

    const content = fs.readFileSync(fullPath, 'utf-8')

    return {
      path: resourcePath,
      content,
    }
  }

  /**
   * 检查 Skill 目录是否存在
   */
  async exists(skillDir: string): Promise<boolean> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')
    try {
      await fs.promises.access(skillMdPath, fs.constants.R_OK)
      return true
    } catch (error) {
      logger.error('exists check failed', error)
      return false
    }
  }

  /**
   * 列出所有 Skill 目录
   */
  async listSkills(): Promise<string[]> {
    try {
      const entries = await fs.promises.readdir(this.skillsDir, { withFileTypes: true })
      return entries
        .filter(e => e.isDirectory())
        .map(e => e.name)
    } catch (error) {
      logger.error('listSkills failed', error)
      return []
    }
  }

  /**
   * 读取文件内容
   */
  private async readFile(filePath: string): Promise<string> {
    try {
      return await fs.promises.readFile(filePath, 'utf-8')
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      throw new Error(`无法读取文件 "${filePath}"：${err.message}`)
    }
  }

  /**
   * 校验 SKILL.md 内容格式
   *
   * 检查内容是否包含基本的 Skill 结构：
   * - 内容不为空
   * - 包含至少一个二级标题（##）作为 section
   * - 包含关键 section（ID、Description、Strategy）
   * - frontmatter 格式检查（如果存在）
   *
   * 校验失败时返回警告而非崩溃，仅严重错误标记为 invalid。
   *
   * @param content - SKILL.md 文件内容
   * @param skillDir - Skill 目录名（用于日志）
   * @returns 校验结果
   */
  validateSkillContent(content: string, _skillDir: string): SkillValidationResult {
    const warnings: string[] = []
    const errors: string[] = []

    // 1. 空内容检查
    if (!content || content.trim().length === 0) {
      errors.push('SKILL.md 内容为空')
      return { valid: false, warnings, errors }
    }

    const trimmedContent = content.trim()

    // 2. 检查是否包含至少一个二级标题（## section）
    const h2Matches = trimmedContent.match(/^##\s+.+$/gm)
    if (!h2Matches || h2Matches.length === 0) {
      errors.push('SKILL.md 缺少任何二级标题（## section），无法解析 Skill 结构')
      return { valid: false, warnings, errors }
    }

    // 3. 检查关键 section 是否存在
    const sectionNames = h2Matches.map(h2 => {
      const match = h2.match(/^##\s+(.+)$/)
      return match?.[1]?.toLowerCase() ?? ''
    })

    const requiredSections = ['id', 'description', 'strategy']
    for (const required of requiredSections) {
      if (!sectionNames.includes(required)) {
        warnings.push(`缺少推荐的 section "## ${required.charAt(0).toUpperCase() + required.slice(1)}"`)
      }
    }

    // 4. 检查 frontmatter（如果存在，校验格式）
    if (trimmedContent.startsWith('---')) {
      const frontmatterEnd = trimmedContent.indexOf('---', 3)
      if (frontmatterEnd < 0) {
        warnings.push('frontmatter 开始标记 "---" 存在，但缺少结束标记 "---"，格式可能不正确')
      }
    }

    // 5. 检查内容长度是否异常短
    if (trimmedContent.length < CONTEXT_TRAVERSAL_THRESHOLDS.MIN_SKILL_CONTENT_LENGTH) {
      warnings.push(`SKILL.md 内容过短（< ${CONTEXT_TRAVERSAL_THRESHOLDS.MIN_SKILL_CONTENT_LENGTH} 字符），可能缺少有效内容`)
    }

    // 6. 检查是否存在可能的编码问题（非 UTF-8 替换字符）
    if (trimmedContent.includes('\uFFFD')) {
      warnings.push('内容包含 Unicode 替换字符（U+FFFD），可能存在编码问题')
    }

    return {
      valid: errors.length === 0,
      warnings,
      errors,
    }
  }

  /**
   * 解析 SKILL.md 为结构化数据
   *
   * 解析规则：
   * - ## ID → id
   * - ## Version → version
   * - ## Description → description
   * - ## Sub-Resources → subResources
   * - ## Strategy → strategyContent
   * - ### 参数 → params
   */
  private parseSkillMarkdown(markdown: string, defaultId: string): ParsedSkill {
    const lines = markdown.split('\n')
    const result: ParsedSkill = {
      id: defaultId as SkillId,
      version: 1,
      description: '',
      subResources: [],
      params: {},
      strategyContent: '',
      rawContent: markdown,
    }

    let currentSection = ''
    let inParamSection = false
    let strategyLines: string[] = []

    for (const line of lines) {
      const trimmed = line.trim()

      // 解析二级标题
      const h2Match = trimmed.match(/^##\s+(.+)$/)
      if (h2Match) {
        currentSection = h2Match[1]!.toLowerCase()
        inParamSection = false

        // 如果进入 Strategy 区域，开始收集策略内容
        if (currentSection === 'strategy') {
          strategyLines = []
        }
        continue
      }

      // 解析三级标题
      const h3Match = trimmed.match(/^###\s+(.+)$/)
      if (h3Match) {
        const sectionName = h3Match[1]!.toLowerCase()
        inParamSection = sectionName.includes('参数') || sectionName.includes('parameter')

        // 策略区域的子标题也收集
        if (currentSection === 'strategy') {
          strategyLines.push(line)
        }
        continue
      }

      // 根据 currentSection 解析内容
      switch (currentSection) {
        case 'id':
          if (trimmed && !trimmed.startsWith('#')) {
            result.id = trimmed as SkillId
          }
          break

        case 'version':
          if (trimmed && !trimmed.startsWith('#')) {
            const version = parseInt(trimmed, 10)
            if (!isNaN(version)) {
              result.version = version
            }
          }
          break

        case 'description':
          if (trimmed && !trimmed.startsWith('#')) {
            result.description = result.description
              ? result.description + ' ' + trimmed
              : trimmed
          }
          break

        case 'sub-resources':
          if (trimmed.startsWith('- ')) {
            const resource = trimmed.slice(2).trim()
            if (resource) {
              result.subResources.push(resource)
            }
          }
          break

        case 'strategy':
          // 收集策略区域的所有内容
          strategyLines.push(line)
          break
      }

      // 解析参数
      if (inParamSection && trimmed.startsWith('- ')) {
        const paramLine = trimmed.slice(2).trim()
        const parsed = this.parseParamLine(paramLine)
        if (parsed) {
          result.params[parsed.key] = parsed.value
        }
      }
    }

    // 保存策略内容
    result.strategyContent = strategyLines.join('\n').trim()

    return result
  }

  /**
   * 解析单行参数
   */
  private parseParamLine(line: string): { key: string; value: unknown } | null {
    // 去除行尾注释
    const commentIdx = line.indexOf('#')
    const cleanLine = commentIdx >= 0 ? line.slice(0, commentIdx).trim() : line.trim()

    if (!cleanLine) return null

    const colonIdx = cleanLine.indexOf(':')
    if (colonIdx < 0) return null

    const key = cleanLine.slice(0, colonIdx).trim()
    const rawValue = cleanLine.slice(colonIdx + 1).trim()

    if (!key) return null
    if (!rawValue) return { key, value: '' }

    const value = this.parseValue(rawValue)
    return { key, value }
  }

  /**
   * 解析参数值
   */
  private parseValue(raw: string): unknown {
    if (raw.toLowerCase() === 'true') return true
    if (raw.toLowerCase() === 'false') return false
    if (raw.toLowerCase() === 'null') return null

    const num = Number(raw)
    if (!isNaN(num) && raw !== '') return num

    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'"))
    ) {
      return raw.slice(1, -1)
    }

    return raw
  }
}