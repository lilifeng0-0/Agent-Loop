/**
 * @include 指令解析器
 *
 * 处理规则文件中的 @include 指令，将引用的文件内容内联到规则正文中。
 * 支持循环引用检测和自引用检测，防止无限递归。
 *
 * @include 指令格式：`@include <path>`
 * - 路径相对于当前规则文件所在目录解析
 * - 支持嵌套 @include（递归解析）
 * - 循环引用检测：A @include B，B @include A → 加载 A 和 B 各一次，记录循环引用警告
 * - 自引用检测：@include 引用自身 → 跳过，记录警告
 * - 引用文件不存在时跳过该引用，记录警告
 *
 * @module rules/include-resolver
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/index.js'

const logger = createLogger('IncludeResolver')

/** @include 指令正则表达式（不含 /g，每次调用时创建局部副本） */
const INCLUDE_PATTERN = /@include\s+(.+)/

/** P0 修复 + P2-35 增强：@include 最大嵌套深度（默认 10 层） */
const DEFAULT_MAX_INCLUDE_DEPTH = 10

/**
 * @include 指令解析器
 *
 * 递归解析规则正文中的 @include 指令，将引用文件内容内联替换。
 * 使用 Set 追踪正在解析的文件路径，防止循环引用。
 *
 * P0 #6 修复：路径沙箱防护
 * - @include 只能引用规则目录及其子目录下的文件
 * - 使用 path.resolve + startsWith 校验解析后的绝对路径
 * - 拒绝符号链接指向目录外的文件
 */
export class IncludeResolver {
  /** 正在解析的文件路径集合（用于循环引用检测） */
  private resolving: Set<string> = new Set()

  /**
   * 路径沙箱根目录列表
   *
   * @include 引用的文件必须在这些目录或其子目录下。
   * 默认为全局规则目录和项目规则目录。
   */
  private readonly sandboxDirs: string[]

  /** P2-35 增强：@include 最大嵌套深度（可配置，默认 10） */
  private readonly maxIncludeDepth: number

  /**
   * @param sandboxDirs - 可选的沙箱目录列表，默认为全局规则目录
   * @param maxIncludeDepth - 可选的最大嵌套深度，默认 10
   */
  constructor(sandboxDirs?: string[], maxIncludeDepth?: number) {
    if (sandboxDirs && sandboxDirs.length > 0) {
      this.sandboxDirs = sandboxDirs.map(d => path.resolve(d))
    } else {
      // 默认沙箱：全局规则目录
      this.sandboxDirs = [path.resolve(PATHS.GLOBAL_RULES_DIR)]
    }
    this.maxIncludeDepth = maxIncludeDepth ?? DEFAULT_MAX_INCLUDE_DEPTH
  }

  /**
   * 解析正文中的 @include 指令
   *
   * 递归处理所有 @include 指令，将引用文件的内容替换到正文中。
   * 每次调用创建新的 resolving 集合，确保独立的解析操作互不影响。
   *
   * @param body - 规则正文
   * @param basePath - 当前规则文件路径（用于解析相对路径）
   * @returns 展开后的正文（所有 @include 已替换为实际内容）
   */
  async resolve(body: string, basePath: string): Promise<string> {
    // 每次顶层调用重置 resolving 集合
    this.resolving = new Set()
    // 将当前文件路径加入追踪集合，确保循环引用检测能正确工作
    // 例如：A @include B，B @include A → B 解析时发现 A 在 resolving 中，跳过
    const resolvedBasePath = path.resolve(basePath)
    this.resolving.add(resolvedBasePath)
    try {
      // P0 修复：从深度 0 开始递归解析
      return await this.resolveInternal(body, basePath, 0)
    } finally {
      this.resolving.delete(resolvedBasePath)
    }
  }

  /**
   * 内部递归解析方法
   *
   * @param body - 当前正文
   * @param basePath - 当前文件路径
   * @param depth - 当前嵌套深度
   * @returns 展开后的正文
   */
  private async resolveInternal(body: string, basePath: string, depth: number): Promise<string> {
    const replacements: Array<{ match: string; replacement: string }> = []
    let match: RegExpExecArray | null

    // 为每次调用创建局部正则副本，避免递归调用之间共享 lastIndex 状态
    // 这是修复循环引用 bug 的关键：模块级 /g 正则在递归时重置 lastIndex
    // 会导致外层 while 循环重复匹配同一 @include 指令，造成无限循环
    const includeRegex = new RegExp(INCLUDE_PATTERN.source, 'g')

    // 收集所有 @include 指令及其替换内容
    while ((match = includeRegex.exec(body)) !== null) {
      const fullMatch = match[0]
      const rawPath = match[1]
      if (!rawPath) {
        logger.warn(`@include 指令缺少路径参数，跳过（在 ${basePath} 中）`)
        replacements.push({ match: fullMatch, replacement: '' })
        continue
      }
      const includePath = rawPath.trim()

      // P0 修复：拒绝包含 .. 的 include 路径（路径遍历攻击防护）
      if (includePath.includes('..')) {
        logger.warn(
          `@include 路径包含 ".."，拒绝路径遍历：${includePath}（在 ${basePath} 中）`
        )
        replacements.push({ match: fullMatch, replacement: '' })
        continue
      }

      // P0 修复 + P2-35 增强：include 深度限制（可配置，默认 10）
      if (depth >= this.maxIncludeDepth) {
        logger.warn(
          `@include 嵌套深度超过限制 (${this.maxIncludeDepth})，跳过：${includePath}（在 ${basePath} 中）`
        )
        replacements.push({ match: fullMatch, replacement: '' })
        continue
      }

      const baseDir = path.dirname(basePath)
      const resolvedPath = path.resolve(baseDir, includePath)

      // P0 #6 修复：路径沙箱校验 — @include 只能引用规则目录及其子目录下的文件
      const sandboxCheck = await this.isWithinSandbox(resolvedPath)
      if (!sandboxCheck.allowed) {
        logger.warn(
          `@include 路径沙箱拒绝：${includePath}（在 ${basePath} 中）— ${sandboxCheck.reason}`
        )
        replacements.push({ match: fullMatch, replacement: '' })
        continue
      }

      // 自引用检测：@include 引用自身
      if (resolvedPath === path.resolve(basePath)) {
        logger.warn(
          `检测到自引用，跳过：${includePath}（在 ${basePath} 中）`
        )
        replacements.push({ match: fullMatch, replacement: '' })
        continue
      }

      // 循环引用检测：正在解析链中已包含该文件
      if (this.resolving.has(resolvedPath)) {
        logger.warn(
          `检测到循环引用，跳过：${includePath}（在 ${basePath} 中）`
        )
        replacements.push({ match: fullMatch, replacement: '' })
        continue
      }

      // 标记为正在解析
      this.resolving.add(resolvedPath)

      try {
        // 检查引用文件是否存在
        const fileContent = await this.readFileContent(resolvedPath)

        if (fileContent !== null) {
          // 递归解析嵌套的 @include（P0 修复：传入递增的深度）
          const resolvedContent = await this.resolveInternal(fileContent, resolvedPath, depth + 1)
          replacements.push({ match: fullMatch, replacement: resolvedContent })
        } else {
          // 文件不存在，跳过该引用
          logger.warn(
            `@include 引用的文件不存在，跳过：${resolvedPath}（在 ${basePath} 中）`
          )
          replacements.push({ match: fullMatch, replacement: '' })
        }
      } catch (error) {
        logger.warn(
          `@include 引用文件读取失败，跳过：${resolvedPath} - ${error instanceof Error ? error.message : String(error)}`
        )
        replacements.push({ match: fullMatch, replacement: '' })
      } finally {
        // 解析完成，从追踪集合中移除
        this.resolving.delete(resolvedPath)
      }
    }

    // 执行替换
    let result = body
    for (const { match, replacement } of replacements) {
      result = result.replace(match, replacement)
    }

    return result
  }

  /**
   * 校验路径是否在沙箱目录内
   *
   * P0 #6 修复：使用 path.resolve + startsWith 校验解析后的绝对路径是否在规则目录内。
   * 同时检测符号链接，拒绝指向沙箱外的符号链接。
   *
   * @param filePath - 待校验的文件绝对路径
   * @returns 校验结果，包含是否允许和拒绝原因
   */
  private async isWithinSandbox(filePath: string): Promise<{ allowed: boolean; reason?: string }> {
    const resolvedPath = path.resolve(filePath)

    // 校验路径是否在任一沙箱目录下
    const isWithinAnySandbox = this.sandboxDirs.some(sandboxDir => {
      // 确保路径以沙箱目录开头（加路径分隔符，避免 /rules 匹配 /rules2）
      return resolvedPath === sandboxDir ||
        resolvedPath.startsWith(sandboxDir + path.sep)
    })

    if (!isWithinAnySandbox) {
      return {
        allowed: false,
        reason: `路径 "${resolvedPath}" 不在允许的规则目录内（允许的目录: ${this.sandboxDirs.join(', ')}）`,
      }
    }

    // 符号链接检测：解析符号链接后再次校验
    try {
      const realPath = await fs.realpath(filePath)
      const realResolvedPath = path.resolve(realPath)

      const isRealWithinSandbox = this.sandboxDirs.some(sandboxDir => {
        return realResolvedPath === sandboxDir ||
          realResolvedPath.startsWith(sandboxDir + path.sep)
      })

      if (!isRealWithinSandbox) {
        return {
          allowed: false,
          reason: `符号链接 "${resolvedPath}" 指向沙箱外的路径 "${realResolvedPath}"`,
        }
      }
    } catch {
      // 文件不存在时无法解析符号链接，这是正常的（后续 readFileContent 会处理）
      // 但我们仍然允许继续，因为路径本身已在沙箱内
    }

    return { allowed: true }
  }

  /**
   * 读取文件内容
   *
   * @param filePath - 文件路径
   * @returns 文件内容，文件不存在时返回 null
   */
  private async readFileContent(filePath: string): Promise<string | null> {
    try {
      await fs.access(filePath, fs.constants.R_OK)
      return await fs.readFile(filePath, 'utf-8')
    } catch (error) {
      logger.error('include file read failed:', error)
      return null
    }
  }
}