/**
 * SkillWriter — 写入 SKILL.md
 *
 * 负责将结构化数据写回 SKILL.md 文件。
 * 支持写入子资源文件和应用 patch。
 *
 * 安全机制（路径穿越防护）：
 * - writeSubResource 方法使用 validateFilePath 校验路径
 * - 确保写入路径在 skills 目录内，防止路径穿越攻击
 *
 * @module storage/skill-writer
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SkillPatch, PatchChange } from '../types/patch'

import type { ParsedSkill } from './skill-reader'
import { validateFilePath } from '../tools/path-validator.js'
import { createLogger } from '../utils/logger'

const logger = createLogger('SkillWriter')

/**
 * Skill 写入器
 *
 * 将结构化数据写回 SKILL.md 文件，
 * 支持写入子资源文件和应用 patch。
 */
export class SkillWriter {
  /** skills/ 目录的绝对路径 */
  private skillsDir: string

  /**
   * @param skillsDir - skills/ 目录的路径
   */
  constructor(skillsDir: string) {
    this.skillsDir = skillsDir
  }

  /**
   * 写入 SKILL.md
   *
   * 将 ParsedSkill 对象序列化为 markdown 并写入文件。
   *
   * @param skillDir - Skill 目录名
   * @param skill - 要写入的 Skill 数据
   */
  async write(skillDir: string, skill: ParsedSkill): Promise<void> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    // 确保目录存在
    await this.ensureDir(path.dirname(skillMdPath))

    // 序列化为 markdown
    const markdown = this.serializeToMarkdown(skill)

    // 写入文件
    await fs.promises.writeFile(skillMdPath, markdown, 'utf-8')
  }

  /**
   * 同步写入 SKILL.md
   */
  writeSync(skillDir: string, skill: ParsedSkill): void {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    fs.mkdirSync(path.dirname(skillMdPath), { recursive: true })
    const markdown = this.serializeToMarkdown(skill)
    fs.writeFileSync(skillMdPath, markdown, 'utf-8')
  }

  /**
   * 写入子资源文件
   *
   * @param skillDir - Skill 目录名
   * @param resourcePath - 子资源相对路径
   * @param content - 子资源内容
   */
  async writeSubResource(
    skillDir: string,
    resourcePath: string,
    content: string,
  ): Promise<void> {
    const fullPath = path.join(this.skillsDir, skillDir, resourcePath)

    // 路径安全校验：确保解析后的路径在 skills 目录内，防止路径穿越攻击
    const validation = validateFilePath(fullPath, this.skillsDir)
    if (!validation.valid) {
      throw new Error(`安全错误：子资源路径校验失败 — ${validation.error}`)
    }

    // 确保目录存在
    await this.ensureDir(path.dirname(fullPath))

    // 写入文件
    await fs.promises.writeFile(fullPath, content, 'utf-8')
  }

  /**
   * 应用 Patch 到 SKILL.md
   *
   * 读取当前的 SKILL.md，应用 patch 中的修改，然后写回。
   *
   * @param skillDir - Skill 目录名
   * @param patch - 要应用的 patch
   * @returns 应用后的 Skill 数据
   */
  async applyPatch(skillDir: string, patch: SkillPatch): Promise<ParsedSkill> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    // 读取当前内容
    let content: string
    try {
      content = await fs.promises.readFile(skillMdPath, 'utf-8')
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      if (err.code === 'ENOENT') {
        // 文件不存在，使用空内容（首次创建）
        content = ''
      } else {
        // 其他读取错误（权限、磁盘等），应报错而非静默使用空内容
        throw new Error(`读取 SKILL.md 失败 (${skillMdPath}): ${err.message}`)
      }
    }

    // 应用修改
    let modified = content
    for (const change of patch.changes) {
      modified = this.applyChange(modified, change)
    }

    // 更新版本号
    modified = this.updateVersionInMarkdown(modified, patch.baseVersion + 1)

    // 写回文件
    await fs.promises.writeFile(skillMdPath, modified, 'utf-8')

    // 返回更新后的 ParsedSkill（简化：只更新基本字段）
    return {
      id: patch.skillId,
      version: patch.baseVersion + 1,
      description: '',
      subResources: [],
      params: {},
      strategyContent: '',
      rawContent: modified,
    }
  }

  /**
   * 确保目录存在
   */
  private async ensureDir(dirPath: string): Promise<void> {
    try {
      await fs.promises.mkdir(dirPath, { recursive: true })
    } catch (error) {
      // 目录可能已存在，忽略错误
      logger.error('ensureDir failed', error)
    }
  }

  /**
   * 将 ParsedSkill 序列化为 markdown
   */
  private serializeToMarkdown(skill: ParsedSkill): string {
    const lines: string[] = []

    // 标题
    lines.push(`# ${this.formatTitle(skill.id)}`)
    lines.push('')

    // ID
    lines.push('## ID')
    lines.push(skill.id)
    lines.push('')

    // Version
    lines.push('## Version')
    lines.push(String(skill.version))
    lines.push('')

    // Description
    lines.push('## Description')
    lines.push(skill.description)
    lines.push('')

    // Strategy
    if (skill.strategyContent) {
      lines.push('## Strategy')
      lines.push('')
      lines.push(skill.strategyContent)
      lines.push('')
    }

    // 参数
    if (Object.keys(skill.params).length > 0) {
      lines.push('### 参数')
      for (const [key, value] of Object.entries(skill.params)) {
        const valueStr = typeof value === 'string' ? value : JSON.stringify(value)
        lines.push(`- ${key}: ${valueStr}`)
      }
      lines.push('')
    }

    // Sub-Resources
    if (skill.subResources.length > 0) {
      lines.push('## Sub-Resources')
      for (const resource of skill.subResources) {
        lines.push(`- ${resource}`)
      }
      lines.push('')
    }

    return lines.join('\n')
  }

  /**
   * 格式化标题
   *
   * 将 kebab-case 转换为 Title Case
   */
  private formatTitle(id: string): string {
    return id
      .split('-')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  }

  /**
   * 应用单个修改到 markdown 内容
   */
  private applyChange(content: string, change: PatchChange): string {
    switch (change.operation) {
      case 'add': {
        // 在文件末尾添加内容
        const addition = typeof change.newValue === 'string'
          ? change.newValue
          : JSON.stringify(change.newValue, null, 2)
        return content + '\n\n' + addition
      }

      case 'delete': {
        // 删除匹配的内容
        // P2-14 修复：使用 replaceAll 替代 replace，确保删除所有匹配项
        // 原 content.replace(oldValue, '') 只替换第一个匹配，
        // 如果 oldValue 在文件中出现多次，会导致部分匹配未被删除
        if (typeof change.oldValue === 'string') {
          return content.replaceAll(change.oldValue, '')
        }
        return content
      }

      case 'replace': {
        // 替换匹配的内容
        // P2-14 修复：使用 replaceAll 替代 replace，确保替换所有匹配项
        if (typeof change.oldValue === 'string' && typeof change.newValue === 'string') {
          return content.replaceAll(change.oldValue, change.newValue)
        }

        // 如果路径指向参数区域，更新参数值
        if (change.path.includes('参数') || change.path.includes('parameter')) {
          return this.updateParameterInMarkdown(content, change)
        }

        // 如果路径指向策略区域，追加策略说明
        if (change.path.includes('策略') || change.path.includes('strategy')) {
          const addition = typeof change.newValue === 'string'
            ? change.newValue
            : change.description
          return this.appendToSection(content, 'Strategy', addition)
        }

        return content
      }

      default:
        return content
    }
  }

  /**
   * 在 markdown 中更新参数值
   */
  private updateParameterInMarkdown(content: string, change: PatchChange): string {
    // 简化实现：在参数区域末尾追加新参数
    const newValue = typeof change.newValue === 'object' && change.newValue !== null
      ? Object.entries(change.newValue as Record<string, unknown>)
          .map(([k, v]) => `- ${k}: ${v}`)
          .join('\n')
      : `- ${change.description}`

    return this.appendToSection(content, '参数', newValue)
  }

  /**
   * 在指定区域追加内容
   */
  private appendToSection(content: string, sectionName: string, addition: string): string {
    const lines = content.split('\n')

    let insertIndex = -1

    // 找到区域的位置
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.trim().toLowerCase().includes(sectionName.toLowerCase())) {
        // 找到区域末尾（下一个标题之前）
        insertIndex = i + 1
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j]!.startsWith('#') || lines[j]!.startsWith('## ')) {
            insertIndex = j
            break
          }
          insertIndex = j + 1
        }
        break
      }
    }

    if (insertIndex === -1) {
      // 区域不存在，在文件末尾追加
      return content + '\n\n### ' + sectionName + '\n' + addition + '\n'
    }

    // 在区域末尾插入
    lines.splice(insertIndex, 0, addition)
    return lines.join('\n')
  }

  /**
   * 更新 markdown 中的版本号
   */
  private updateVersionInMarkdown(content: string, newVersion: number): string {
    return content.replace(
      /## Version\n+\d+/,
      `## Version\n\n${newVersion}`,
    )
  }
}