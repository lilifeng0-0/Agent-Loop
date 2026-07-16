/**
 * CLAUDE.md 加载器
 *
 * 从项目目录加载 CLAUDE.md 文件，支持从 CWD 向上遍历查找多个 CLAUDE.md，
 * 解析 YAML frontmatter，检查文件大小限制（50KB）。
 * 子目录 CLAUDE.md 仅在操作该子目录下的文件时生效（通过 frontmatter paths 字段控制）。
 *
 * P2-38 修复：截断时优先保留安全关键内容（nonCompressible 标记段落）。
 * 使用 `<!-- nonCompressible -->` 或 `<!-- security -->` 标记的段落不会被截断丢弃。
 *
 * @module context/claude-md-loader
 */

import * as path from 'node:path'
import { parseFrontmatter } from './frontmatter-parser.js'
import type { ContextFileContent } from './types.js'
import { MAX_CONTEXT_FILE_SIZE } from './types.js'
import { traverseUp, loadFileWithLimit } from '../utils/file-utils.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ClaudeMdLoader')

/**
 * P2-38 修复：安全关键内容标记模式
 *
 * 匹配以 `<!-- nonCompressible -->` 或 `<!-- security -->` 开头的段落，
 * 这些段落包含安全策略等关键指令，截断时必须保留。
 */
const NON_COMPRESSIBLE_START = /<!--\s*(nonCompressible|security)\s*-->/i
const NON_COMPRESSIBLE_END = /<!--\s*\/(nonCompressible|security)\s*-->/i

/**
 * P2-38 修复：安全关键内容提取
 *
 * 从 CLAUDE.md 内容中提取标记为 nonCompressible/security 的段落。
 * 这些段落包含安全策略等关键指令，截断时必须优先保留。
 *
 * 标记格式：
 * ```markdown
 * <!-- nonCompressible -->
 * 安全策略内容...
 * <!-- /nonCompressible -->
 * ```
 *
 * @param content - CLAUDE.md 正文内容
 * @returns 提取的安全关键段落列表
 */
function extractNonCompressibleSections(content: string): string[] {
  const sections: string[] = []
  const lines = content.split('\n')
  let inSection = false
  let currentSection: string[] = []

  for (const line of lines) {
    if (!inSection && NON_COMPRESSIBLE_START.test(line)) {
      inSection = true
      currentSection = [line]
      continue
    }
    if (inSection) {
      currentSection.push(line)
      if (NON_COMPRESSIBLE_END.test(line)) {
        sections.push(currentSection.join('\n'))
        inSection = false
        currentSection = []
      }
    }
  }

  // 未闭合的段落也保留
  if (inSection && currentSection.length > 0) {
    sections.push(currentSection.join('\n'))
  }

  return sections
}

/**
 * P2-38 修复：智能截断
 *
 * 截断时优先保留安全关键内容（nonCompressible/security 标记段落），
 * 然后从剩余内容中按顺序填充，直到达到大小限制。
 *
 * @param content - 原始内容
 * @param maxBytes - 最大字节数
 * @returns 截断后的内容
 */
function smartTruncate(content: string, maxBytes: number): string {
  // 1. 提取安全关键段落
  const criticalSections = extractNonCompressibleSections(content)

  // 2. 从原始内容中移除安全关键段落，得到普通内容
  let normalContent = content
  for (const section of criticalSections) {
    normalContent = normalContent.replace(section, '')
  }
  // 清理多余空行
  normalContent = normalContent.replace(/\n{3,}/g, '\n\n').trim()

  // 3. 先放入安全关键内容
  const resultParts: string[] = []
  let currentBytes = 0

  for (const section of criticalSections) {
    const sectionBytes = Buffer.byteLength(section, 'utf-8')
    if (currentBytes + sectionBytes <= maxBytes) {
      resultParts.push(section)
      currentBytes += sectionBytes + 2 // 加上 \n\n 的字节数
    } else {
      // 安全关键内容本身超过限制，仍然保留（安全优先）
      resultParts.push(section)
      currentBytes += sectionBytes
      logger.warn(
        `P2-38: 安全关键内容段落超过截断限制，仍强制保留（${sectionBytes} 字节）`
      )
    }
  }

  // 4. 用普通内容填充剩余空间
  const remainingBytes = maxBytes - currentBytes
  if (remainingBytes > 0) {
    const normalBytes = Buffer.byteLength(normalContent, 'utf-8')
    if (normalBytes <= remainingBytes) {
      resultParts.push(normalContent)
    } else {
      // 按字符截断（确保不截断到多字节字符中间）
      let charIndex = 0
      let bytesUsed = 0
      while (charIndex < normalContent.length && bytesUsed < remainingBytes) {
        const char = normalContent[charIndex]!
        const charBytes = Buffer.byteLength(char, 'utf-8')
        if (bytesUsed + charBytes > remainingBytes) break
        bytesUsed += charBytes
        charIndex++
      }
      resultParts.push(normalContent.slice(0, charIndex))
    }
  }

  return resultParts.join('\n\n')
}


/** ClaudeMdLoader 配置 */
export interface ClaudeMdLoaderConfig {
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
}

/**
 * CLAUDE.md 加载器
 *
 * 从 CWD 向上遍历到项目根目录，查找所有 CLAUDE.md 文件。
 * 加载时解析 YAML frontmatter，检查文件大小限制。
 * CLAUDE.md 不存在时返回空数组，不阻塞系统运行。
 */
export class ClaudeMdLoader {
  /** 单文件大小上限（字节） */
  private readonly maxFileSize: number

  constructor(config?: ClaudeMdLoaderConfig) {
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
  }

  /**
   * 从 CWD 向上遍历加载 CLAUDE.md
   *
   * 从指定工作目录向上遍历到文件系统根目录，
   * 收集路径上所有存在的 CLAUDE.md 文件。
   * 越靠近 CWD 的文件在数组中越靠前（优先级越高）。
   *
   * @param cwd - 当前工作目录
   * @returns CLAUDE.md 文件内容列表（按距离 CWD 由近到远排序）
   */
  async load(cwd: string): Promise<ContextFileContent[]> {
    const results: ContextFileContent[] = []
    const directories = traverseUp(cwd)

    for (const dir of directories) {
      const filePath = path.join(dir, 'CLAUDE.md')
      const content = await this.loadFile(filePath)
      if (content) {
        results.push(content)
      }
    }

    return results
  }

  /**
   * 加载单个 CLAUDE.md 文件
   *
   * 读取文件内容，解析 YAML frontmatter，检查大小限制。
   * 文件不存在时返回 null，不抛出异常。
   * 文件大小超过限制时截断内容并标记 truncated=true。
   *
   * P2-38 修复：截断时优先保留安全关键内容（nonCompressible/security 标记段落）。
   * 使用 `<!-- nonCompressible -->` 或 `<!-- security -->` 标记的段落不会被截断丢弃。
   *
   * @param filePath - 文件绝对路径
   * @returns 文件内容，文件不存在或读取失败时返回 null
   */
  private async loadFile(filePath: string): Promise<ContextFileContent | null> {
    const result = await loadFileWithLimit(filePath, this.maxFileSize)

    if (!result) {
      return null
    }

    const { body, size, truncated } = result

    // 解析 YAML frontmatter
    const { frontmatter, content, parseError } = parseFrontmatter(body)

    // frontmatter 解析错误时仍加载正文，仅记录警告
    if (parseError) {
      // 注意：此处不抛出异常，系统正常运行
      // 调用方可通过 frontmatter === undefined 判断解析是否成功
    }

    // P2-38 修复：截断时使用智能截断，优先保留安全关键内容
    let finalContent = content
    if (truncated) {
      const contentBytes = Buffer.byteLength(content, 'utf-8')
      if (contentBytes > this.maxFileSize) {
        finalContent = smartTruncate(content, this.maxFileSize)
        logger.warn(
          `P2-38: CLAUDE.md 截断时优先保留安全关键内容：${filePath}`
        )
      }
    }

    return {
      type: 'CLAUDE.md',
      filePath,
      frontmatter,
      body: finalContent,
      size,
      truncated,
    }
  }
}