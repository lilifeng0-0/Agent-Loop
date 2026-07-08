/**
 * Rules 文件解析器
 *
 * 解析 Markdown 格式的规则文件，提取 YAML frontmatter 和正文内容。
 * 使用 context/frontmatter-parser 的通用解析函数。
 * 支持提取 @include 引用的文件路径列表。
 *
 * @module rules/parser
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { parseFrontmatter } from '../context/frontmatter-parser.js'
import type { RuleFrontmatter, ParsedRule, RulePriority } from './types.js'
import { DEFAULT_RULES_CONFIG } from './types.js'
import { createLogger } from '../utils/logger'

const logger = createLogger('RuleParser')

/** @include 指令正则表达式 */
const INCLUDE_REGEX = /@include\s+(.+)/g

/**
 * 规则文件解析器
 *
 * 负责读取规则文件、解析 YAML frontmatter、提取 @include 引用路径，
 * 并构建 ParsedRule 对象。
 */
export class RuleParser {
  /** 单文件大小上限（字节） */
  private readonly maxFileSize: number

  constructor(maxFileSize: number = DEFAULT_RULES_CONFIG.maxFileSize) {
    this.maxFileSize = maxFileSize
  }

  /**
   * 解析规则文件
   *
   * 读取文件内容，解析 YAML frontmatter，提取 @include 引用路径，
   * 构建并返回 ParsedRule 对象。
   *
   * @param filePath - 规则文件路径
   * @param priority - 规则优先级
   * @returns 解析后的规则，解析失败返回 null
   */
  async parse(filePath: string, priority: RulePriority): Promise<ParsedRule | null> {
    try {
      // 读取文件内容
      const rawContent = await fs.readFile(filePath, 'utf-8')
      const stat = await fs.stat(filePath)
      const size = stat.size

      // 检查文件大小，超过限制时截断
      let content = rawContent
      if (size > this.maxFileSize) {
        content = rawContent.slice(0, this.maxFileSize)
        logger.warn(
          `规则文件超过大小限制（${size} > ${this.maxFileSize}），已截断：${filePath}`
        )
      }

      // 解析 YAML frontmatter
      const parseResult = parseFrontmatter(content)

      if (parseResult.parseError) {
        logger.warn(
          `规则文件 frontmatter 解析错误，跳过：${filePath} - ${parseResult.parseError}`
        )
        return null
      }

      // 构建 RuleFrontmatter
      const frontmatter = this.extractFrontmatter(parseResult.frontmatter)

      // 提取 @include 引用路径
      const includes = this.extractIncludes(parseResult.content, filePath)

      return {
        filePath,
        priority,
        frontmatter,
        body: parseResult.content,
        size,
        includes,
      }
    } catch (error) {
      logger.warn(
        `规则文件读取失败，跳过：${filePath} - ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    }
  }

  /**
   * 从解析结果中提取并验证 RuleFrontmatter
   *
   * @param raw - 原始 frontmatter 键值对
   * @returns 规范化的 RuleFrontmatter
   */
  private extractFrontmatter(raw: Record<string, unknown> | undefined): RuleFrontmatter {
    const frontmatter: RuleFrontmatter = {}

    if (!raw) {
      return frontmatter
    }

    // 解析 paths 字段
    if (raw.paths !== undefined) {
      frontmatter.paths = this.normalizePaths(raw.paths)
    }

    // 解析 description 字段
    if (typeof raw.description === 'string') {
      frontmatter.description = raw.description
    }

    // 解析 enabled 字段
    if (typeof raw.enabled === 'boolean') {
      frontmatter.enabled = raw.enabled
    }

    return frontmatter
  }

  /**
   * 规范化 paths 字段
   *
   * 将 paths 值统一为 string | string[] 格式。
   * 支持的输入格式：
   * - 字符串：glob 模式
   * - 字符串数组：glob 模式数组
   * - 逗号分隔字符串：多个 glob 模式
   *
   * @param value - 原始 paths 值
   * @returns 规范化后的 paths
   */
  private normalizePaths(value: unknown): string | string[] {
    if (typeof value === 'string') {
      // 检查是否是逗号分隔的多值
      if (value.includes(',')) {
        return value.split(',').map(s => s.trim()).filter(s => s.length > 0)
      }
      return value
    }

    if (Array.isArray(value)) {
      return value.filter((v): v is string => typeof v === 'string')
    }

    // 其他类型，转为字符串
    return String(value)
  }

  /**
   * 从规则正文中提取 @include 引用的文件路径
   *
   * @param body - 规则正文
   * @param basePath - 当前规则文件所在目录（用于解析相对路径）
   * @returns 引用的文件绝对路径列表
   */
  private extractIncludes(body: string, basePath: string): string[] {
    const includes: string[] = []
    const baseDir = path.dirname(basePath)
    let match: RegExpExecArray | null

    // 重置正则 lastIndex
    INCLUDE_REGEX.lastIndex = 0

    while ((match = INCLUDE_REGEX.exec(body)) !== null) {
      const includePath = match[1].trim()
      // 解析为绝对路径
      const resolvedPath = path.resolve(baseDir, includePath)
      includes.push(resolvedPath)
    }

    return includes
  }
}